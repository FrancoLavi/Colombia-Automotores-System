import { beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, schema as s } from "@/db";
import { prepararBase } from "@/test/db";
import { autoDisponible, baseContacto, fondear, INVERSOR, SALON, U } from "@/test/fabricas";
import * as con from "./contactos";
import * as ven from "./ventas";
import * as caja from "./caja";
import { dolarizarCapitalVentasCerradas } from "./capital-dolarizado";

beforeAll(async () => {
  await prepararBase();
  await fondear(100_000_000);
});

let telefono = 2915557000;
/**
 * Una venta cerrada antes de dolarizar el capital: se cierra al mismo dólar de la compra (sin
 * diferencia de cambio) y después se le pone el dólar del cierre que tenía, como quedaron en la base.
 */
async function ventaVieja(dominio: string, compra: { moneda: "ARS" | "USD"; valor: number; tc: number }, precio: number, tcVenta: number, pagada: boolean) {
  const id = await autoDisponible(dominio, { participeId: INVERSOR, monedaCompra: compra.moneda, valorCompra: compra.valor, tcIngreso: compra.tc });
  const cliente = await con.crearContacto(U, { ...baseContacto, nombre: "Cliente", telefono: String(telefono++) });
  const op = await ven.crearOperacion(U, { contactoId: cliente, vehiculoId: id, precioVenta: precio, observaciones: null });
  await ven.agregarPago(U, op, { tipo: "EFECTIVO", importe: precio, fecha: "2026-11-10", medio: "EFECTIVO", banco: null, vence: null, cobradoAhora: true });
  await ven.cerrarOperacion(U, op, compra.tc);
  const liq = (await db.query.liquidaciones.findFirst({ where: eq(s.liquidaciones.operacionId, op) }))!;
  await db.update(s.liquidaciones).set({ tcVenta }).where(eq(s.liquidaciones.id, liq.id));
  if (pagada) await caja.liquidarAlInversor(U, liq.id, INVERSOR, "EFECTIVO");
  return { op, liq: liq.id };
}

const pendientes = (liquidacionId: number) =>
  db
    .select({ tipo: s.distribuciones.tipo, importe: s.distribuciones.importe })
    .from(s.distribuciones)
    .where(and(eq(s.distribuciones.liquidacionId, liquidacionId), eq(s.distribuciones.participeId, INVERSOR), eq(s.distribuciones.estado, "PENDIENTE")));
const delSalon = async (liquidacionId: number) =>
  (await db.select().from(s.distribuciones).where(and(eq(s.distribuciones.liquidacionId, liquidacionId), eq(s.distribuciones.participeId, SALON))))[0].importe;

describe("dolarizar para atrás el capital de las ventas cerradas (K10)", () => {
  let subio: { op: number; liq: number };
  let bajo: { op: number; liq: number };
  let sinPagar: { op: number; liq: number };
  let igual: { op: number; liq: number };

  beforeAll(async () => {
    // V-0026: USD 13.505 a 1.555, cerrada con el dólar a 1.660 y ya pagada.
    subio = await ventaVieja("DR0001", { moneda: "USD", valor: 13_505, tc: 1_555 }, 27_600_000, 1_660, true);
    // Comprado en pesos a 1.000, cerrada con el dólar a 900 y ya pagada.
    bajo = await ventaVieja("DR0002", { moneda: "ARS", valor: 10_000_000, tc: 1_000 }, 12_000_000, 900, true);
    // Todavía no se le pagó: se ajusta lo pendiente.
    sinPagar = await ventaVieja("DR0003", { moneda: "ARS", valor: 10_000_000, tc: 1_000 }, 12_000_000, 1_100, false);
    // Mismo dólar: no cambia nada.
    igual = await ventaVieja("DR0004", { moneda: "ARS", valor: 10_000_000, tc: 1_000 }, 12_000_000, 1_000, true);
  });

  it("la simulación calcula todo y no cambia la base", async () => {
    const r = await dolarizarCapitalVentasCerradas(U, false);
    expect(r.aplicado).toBe(false);
    expect(r.ajustes.map((a) => [a.operacionId, a.ajuste, a.como])).toEqual([
      [subio.op, 1_418_025, "SALDO_NUEVO"],
      [bajo.op, -1_000_000, "SALDO_NUEVO"],
      [sinPagar.op, 1_000_000, "PENDIENTE_AJUSTADO"],
    ]);
    expect(r).toMatchObject({ aFavorInversores: 2_418_025, aFavorSalon: 1_000_000, neto: 1_418_025 });
    expect(r.cajaSalonDespues).toBe(r.cajaSalonAntes - 1_418_025);
    expect(await pendientes(subio.liq)).toEqual([]);
    expect((await db.query.liquidaciones.findFirst({ where: eq(s.liquidaciones.id, subio.liq) }))!.diferenciaCambio).toBe(0);
  });

  it("aplicada: la diferencia sale de la parte del salón y queda como saldo con el inversor", async () => {
    const r = await dolarizarCapitalVentasCerradas(U, true);
    expect(r.ajustes).toHaveLength(3);

    expect(await db.query.liquidaciones.findFirst({ where: eq(s.liquidaciones.id, subio.liq) })).toMatchObject({
      diferenciaCambio: 1_418_025, parteInversor: 1_575_020.63, parteSalon: 3_606_679.37, ganancia: 5_181_700,
    });
    expect(await delSalon(subio.liq)).toBe(3_606_679.37);
    expect(await pendientes(subio.liq)).toEqual([{ tipo: "CAPITAL", importe: 1_418_025 }]);
    expect(await pendientes(bajo.liq)).toEqual([{ tipo: "CAPITAL", importe: -1_000_000 }]);
    // Sin pagar: el capital pendiente pasa de 10 M a 11 M (10 M ÷ 1.000 × 1.100).
    expect((await pendientes(sinPagar.liq)).find((d) => d.tipo === "CAPITAL")!.importe).toBe(11_000_000);
    expect(await pendientes(igual.liq)).toEqual([]);

    // Queda en el historial de la venta (T1).
    const hist = await db.select().from(s.auditoria).where(and(eq(s.auditoria.entidad, "operacion"), eq(s.auditoria.entidadId, subio.op)));
    expect(hist.some((h) => h.descripcion?.includes("dolarizado al dólar del cierre"))).toBe(true);
  });

  it("pagar la diferencia: a favor del inversor sale de la caja; en contra, la reintegra", async () => {
    const [pago] = await caja.liquidarAlInversor(U, subio.liq, INVERSOR, "EFECTIVO");
    expect(await db.query.movimientosCaja.findFirst({ where: eq(s.movimientosCaja.id, pago) })).toMatchObject({
      sentido: "EGRESO", categoria: "DEVOLUCION_CAPITAL", importe: 1_418_025,
    });
    const [reintegro] = await caja.liquidarAlInversor(U, bajo.liq, INVERSOR, "EFECTIVO");
    const m = (await db.query.movimientosCaja.findFirst({ where: eq(s.movimientosCaja.id, reintegro) }))!;
    expect(m).toMatchObject({ sentido: "INGRESO", categoria: "REINTEGRO_INVERSOR", importe: 1_000_000 });
    expect(m.concepto).toMatch(/Diferencia de cambio del capital/);
  });

  it("correrla otra vez no cambia nada", async () => {
    const r = await dolarizarCapitalVentasCerradas(U, true);
    expect(r.ajustes).toEqual([]);
  });
});
