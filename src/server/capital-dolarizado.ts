import "server-only";
import { and, asc, eq, ne } from "drizzle-orm";
import { db, schema as s, type Tx } from "@/db";
import { auditar } from "@/lib/auditoria";
import { compraDolarizada, r2 } from "@/domain/negocio";
import { numeroOperacion } from "@/domain/ventas";
import { fotoFondos } from "./fondos";

export interface AjusteCapital {
  venta: string;
  operacionId: number;
  dominio: string | null;
  inversor: string;
  compra: number;
  tcIngreso: number;
  tcVenta: number;
  /** Diferencia de cambio que ya tenía la liquidación y la que le corresponde (K10). */
  antes: number;
  despues: number;
  /** Lo que cambia ahora: positivo, se le debe más al inversor; negativo, lo reintegra él. */
  ajuste: number;
  /** Cómo se refleja en lo que se le debe: se suma a lo pendiente o queda un saldo nuevo. */
  como: "PENDIENTE_AJUSTADO" | "SALDO_NUEVO";
}

export interface ResultadoDolarizacion {
  aplicado: boolean;
  ajustes: AjusteCapital[];
  aFavorInversores: number;
  aFavorSalon: number;
  neto: number;
  /** K11: caja del salón (caja − lo que es de inversores y consignantes) antes y después. */
  cajaSalonAntes: number;
  cajaSalonDespues: number;
}

/**
 * K10/K12: suma un ajuste a lo que se le debe al inversor de capital por una venta. Si todavía no
 * se le pagó, se ajusta lo pendiente; si ya se le pagó, queda un saldo nuevo en Cuentas pendientes
 * (a pagarle si es positivo, a que lo reintegre si es negativo).
 */
export async function ajustarCapitalDelInversor(t: Tx, liquidacionId: number, participeId: number, ajuste: number): Promise<"PENDIENTE_AJUSTADO" | "SALDO_NUEVO"> {
  const [pendiente] = await t
    .select()
    .from(s.distribuciones)
    .where(
      and(
        eq(s.distribuciones.liquidacionId, liquidacionId),
        eq(s.distribuciones.participeId, participeId),
        eq(s.distribuciones.tipo, "CAPITAL"),
        eq(s.distribuciones.estado, "PENDIENTE"),
      ),
    );
  if (pendiente) {
    await t.update(s.distribuciones).set({ importe: r2(pendiente.importe + ajuste) }).where(eq(s.distribuciones.id, pendiente.id));
    return "PENDIENTE_AJUSTADO";
  }
  await t.insert(s.distribuciones).values({ liquidacionId, participeId, tipo: "CAPITAL", importe: r2(ajuste), estado: "PENDIENTE" });
  return "SALDO_NUEVO";
}

class Simulacion extends Error {
  constructor(public resultado: ResultadoDolarizacion) {
    super("simulación");
  }
}

const cajaSalon = (f: { efectivo: number; banco: number; ajena: number }) => r2(f.efectivo + f.banco - f.ajena);

/**
 * K10 para atrás: lleva las ventas ya cerradas de autos de inversores a la regla del capital
 * dolarizado. A cada una le calcula la diferencia de cambio que le corresponde (compra ÷ dólar de la
 * compra × dólar del cierre − compra) y la aplica igual que el cierre: sale de la parte del salón
 * y de la ganancia, y se suma a lo que se le debe al inversor. Si el capital ya se le pagó, queda un
 * saldo nuevo en Cuentas pendientes por la diferencia: a cobrar por él si es positiva, a reintegrar
 * si es negativa. Los usados a cuenta (K12) y los gastos que pagó él (R8) no cambian.
 *
 * Se puede correr más de una vez: solo aplica lo que falte. Sin `aplicar`, hace todo y lo deshace.
 */
export async function dolarizarCapitalVentasCerradas(usuarioId: number, aplicar: boolean): Promise<ResultadoDolarizacion> {
  try {
    return await db.transaction(async (t) => {
      const antesFondos = await fotoFondos(t);
      const salon = (await t.query.participes.findFirst({ where: eq(s.participes.tipo, "SALON") }))!;
      const filas = await t
        .select({ liq: s.liquidaciones, op: s.operaciones, v: s.vehiculos, inversor: s.participes })
        .from(s.liquidaciones)
        .innerJoin(s.operaciones, eq(s.operaciones.id, s.liquidaciones.operacionId))
        .innerJoin(s.vehiculos, eq(s.vehiculos.id, s.operaciones.vehiculoId))
        .innerJoin(s.participes, eq(s.participes.id, s.liquidaciones.participeId))
        .where(and(eq(s.participes.tipo, "INVERSOR"), ne(s.vehiculos.tipoIngreso, "CONSIGNACION")))
        .orderBy(asc(s.operaciones.id));

      const ajustes: AjusteCapital[] = [];
      for (const { liq, op, v, inversor } of filas) {
        if (!liq.tcVenta) continue; // sin dólar del cierre no hay a qué dolarizar
        const despues = r2(compraDolarizada(v.valorCompraArs, v.tcIngreso, liq.tcVenta) - v.valorCompraArs);
        const ajuste = r2(despues - liq.diferenciaCambio);
        if (ajuste === 0) continue;

        const dists = await t.select().from(s.distribuciones).where(eq(s.distribuciones.liquidacionId, liq.id));
        const como = await ajustarCapitalDelInversor(t, liq.id, inversor.id, ajuste);
        const delSalon = dists.find((d) => d.participeId === salon.id && d.tipo === "GANANCIA");
        if (delSalon) await t.update(s.distribuciones).set({ importe: r2(delSalon.importe - ajuste) }).where(eq(s.distribuciones.id, delSalon.id));

        const nueva = { diferenciaCambio: despues, ganancia: r2(liq.ganancia - ajuste), parteSalon: r2(liq.parteSalon - ajuste) };
        await t.update(s.liquidaciones).set(nueva).where(eq(s.liquidaciones.id, liq.id));
        const venta = numeroOperacion(op.id);
        await auditar(t, {
          usuarioId, entidad: "operacion", entidadId: op.id, accion: "MODIFICAR",
          antes: { diferenciaCambio: liq.diferenciaCambio, ganancia: liq.ganancia, parteSalon: liq.parteSalon },
          despues: nueva,
          descripcion:
            `Capital de ${inversor.nombre} dolarizado al dólar del cierre (K10) · compra $ ${v.valorCompraArs.toLocaleString("es-AR")} ` +
            `(dólar $ ${v.tcIngreso.toLocaleString("es-AR")} → $ ${liq.tcVenta.toLocaleString("es-AR")}) · diferencia de cambio $ ${ajuste.toLocaleString("es-AR")}`,
        });
        ajustes.push({
          venta, operacionId: op.id, dominio: v.dominio, inversor: inversor.nombre, compra: v.valorCompraArs, tcIngreso: v.tcIngreso, tcVenta: liq.tcVenta,
          antes: liq.diferenciaCambio, despues, ajuste, como,
        });
      }

      const aFavorInversores = r2(ajustes.filter((a) => a.ajuste > 0).reduce((x, a) => x + a.ajuste, 0));
      const aFavorSalon = r2(-ajustes.filter((a) => a.ajuste < 0).reduce((x, a) => x + a.ajuste, 0));
      const resultado: ResultadoDolarizacion = {
        aplicado: aplicar, ajustes, aFavorInversores, aFavorSalon, neto: r2(aFavorInversores - aFavorSalon),
        cajaSalonAntes: cajaSalon(antesFondos), cajaSalonDespues: cajaSalon(await fotoFondos(t)),
      };
      if (!aplicar) throw new Simulacion(resultado);
      return resultado;
    });
  } catch (e) {
    if (e instanceof Simulacion) return e.resultado;
    throw e;
  }
}
