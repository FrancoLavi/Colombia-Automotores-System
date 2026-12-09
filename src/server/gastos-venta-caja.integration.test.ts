import { beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, schema as s } from "@/db";
import { prepararBase } from "@/test/db";
import { autoDisponible, baseContacto, fondear, INVERSOR, U } from "@/test/fabricas";
import * as con from "./contactos";
import * as ven from "./ventas";
import * as caja from "./caja";
import { fotoFondos } from "./fondos";

beforeAll(async () => {
  await prepararBase();
  await fondear(50_000_000);
});

describe("los gastos de venta a pagar no son del salón (K11, K13)", () => {
  it("la gestoría que pagó el cliente no infla la caja del salón hasta que se le paga al gestor", async () => {
    // El caso de la V-0026: precio 27.600.000 + gestoría 1.350.000, todo en efectivo, auto de un inversor.
    const id = await autoDisponible("GV0001", { participeId: INVERSOR, valorCompra: 21_000_275 });
    const cliente = await con.crearContacto(U, { ...baseContacto, nombre: "Cliente", telefono: "2915559001" });
    const op = await ven.crearOperacion(U, { contactoId: cliente, vehiculoId: id, precioVenta: 27_600_000, observaciones: null });
    await ven.agregarGastoVenta(U, op, "Gestoría", 1_350_000);
    // La foto de antes, sin la plata de esta venta: entran 28.950.000 y sale lo que es de otros.
    const antes = await caja.patrimonio();
    await ven.agregarPago(U, op, { tipo: "EFECTIVO", importe: 28_950_000, fecha: "2026-12-09", medio: "EFECTIVO", banco: null, vence: null, cobradoAhora: true });
    await ven.cerrarOperacion(U, op, 1_660);
    const despues = await caja.patrimonio();
    const liq = (await db.query.liquidaciones.findFirst({ where: eq(s.liquidaciones.operacionId, op) }))!;

    // Al salón le queda su parte de la venta, no su parte más la gestoría.
    expect(liq.parteSalon).toBe(5_024_704.37);
    expect(despues.deudaGastosVenta - antes.deudaGastosVenta).toBe(1_350_000);
    expect(Math.round((despues.cajaSalon - antes.cajaSalon) * 100) / 100).toBe(5_024_704.37);
    // El patrimonio del salón ya la restaba como cuenta a pagar, y la conciliación sigue cerrando.
    const c = despues.conciliacion;
    expect(Math.round((c.cajaSalon + c.autos + c.aCobrar - c.aPagar) * 100) / 100).toBe(despues.salon);

    // K13: el freno también la cuenta como plata ajena.
    const fondos = await db.transaction((t) => fotoFondos(t));
    expect(fondos.ajena).toBeGreaterThanOrEqual(1_350_000);

    // Al pagarle al gestor sale de la caja y de lo ajeno a la vez: la caja del salón no se mueve.
    const cuenta = (await db.query.cuentasPendientes.findFirst({
      where: and(eq(s.cuentasPendientes.operacionId, op), eq(s.cuentasPendientes.origen, "GASTO")),
    }))!;
    await caja.registrarPagoCuenta(U, cuenta.id, 1_350_000, "EFECTIVO");
    const pagada = await caja.patrimonio();
    expect(pagada.cajaSalon).toBe(despues.cajaSalon);
    expect(pagada.deudaGastosVenta).toBe(antes.deudaGastosVenta);
  });

  it("un gasto a pagar de un auto (taller) sigue siendo deuda del salón, no plata ajena", async () => {
    const antes = await caja.patrimonio();
    await db.insert(s.cuentasPendientes).values({ tipo: "A_PAGAR", origen: "GASTO", contraparte: "Taller", importe: 500_000, saldo: 500_000 });
    const despues = await caja.patrimonio();
    expect(despues.cajaSalon).toBe(antes.cajaSalon);
    expect(despues.deudaGastosVenta).toBe(antes.deudaGastosVenta);
  });
});
