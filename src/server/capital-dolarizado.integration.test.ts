import { beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, schema as s } from "@/db";
import { prepararBase } from "@/test/db";
import { autoDisponible, baseContacto, fondear, INVERSOR, SALON, U } from "@/test/fabricas";
import * as con from "./contactos";
import * as ven from "./ventas";
import * as caja from "./caja";

beforeAll(async () => {
  await prepararBase();
  await fondear(50_000_000);
});

let telefono = 2915558000;
async function venta(vehiculoId: number, precio: number) {
  const cliente = await con.crearContacto(U, { ...baseContacto, nombre: "Cliente", telefono: String(telefono++) });
  const op = await ven.crearOperacion(U, { contactoId: cliente, vehiculoId, precioVenta: precio, observaciones: null });
  await ven.agregarPago(U, op, { tipo: "EFECTIVO", importe: precio, fecha: "2026-12-09", medio: "EFECTIVO", banco: null, vence: null, cobradoAhora: true });
  return op;
}

const deudasInversor = async (operacionId: number) => {
  const liq = (await db.query.liquidaciones.findFirst({ where: eq(s.liquidaciones.operacionId, operacionId) }))!;
  const ds = await db.select().from(s.distribuciones).where(and(eq(s.distribuciones.liquidacionId, liq.id), eq(s.distribuciones.participeId, INVERSOR)));
  return { liq, ds: Object.fromEntries(ds.map((d) => [d.tipo, d.importe])) };
};

describe("el capital del inversor se devuelve dolarizado al dólar del cierre (K10)", () => {
  it("V-0026: USD 13.505 comprados a 1.555, vendido en $ 27.600.000 con el dólar a 1.660", async () => {
    const id = await autoDisponible("CD0001", { participeId: INVERSOR, monedaCompra: "USD", valorCompra: 13_505, tcIngreso: 1_555 });
    const op = await venta(id, 27_600_000);
    await ven.cerrarOperacion(U, op, 1_660);

    const { liq, ds } = await deudasInversor(op);
    // El reparto, en pesos al dólar de la compra: 7,5 % de 21.000.275 para Mariano.
    expect(liq).toMatchObject({ regla: "INVERSOR_BASE", costo: 21_000_275, parteInversor: 1_575_020.63, diferenciaCambio: 1_418_025, parteSalon: 3_606_679.37, ganancia: 5_181_700 });
    // El capital, en dólares al dólar del cierre.
    expect(ds).toEqual({ CAPITAL: 22_418_300, GANANCIA: 1_575_020.63 });

    // Pagarle a Mariano: dos movimientos, y al salón le queda su parte.
    const movs = await caja.liquidarAlInversor(U, liq.id, INVERSOR, "EFECTIVO");
    const pagados = await Promise.all(movs.map((m) => db.query.movimientosCaja.findFirst({ where: eq(s.movimientosCaja.id, m) })));
    expect(pagados.map((m) => [m!.categoria, m!.importe])).toEqual([["DEVOLUCION_CAPITAL", 22_418_300], ["PAGO_INVERSOR", 1_575_020.63]]);
  });

  it("comprado en pesos también se dolariza, y si el dólar bajó recibe menos", async () => {
    const id = await autoDisponible("CD0002", { participeId: INVERSOR, monedaCompra: "ARS", valorCompra: 10_000_000, tcIngreso: 1_000 });
    const op = await venta(id, 12_000_000);
    await ven.cerrarOperacion(U, op, 900);
    const { liq, ds } = await deudasInversor(op);
    expect(ds).toEqual({ CAPITAL: 9_000_000, GANANCIA: 750_000 });
    expect(liq).toMatchObject({ diferenciaCambio: -1_000_000, parteSalon: 2_250_000 });
  });

  it("sin el dólar del día no deja cerrar la venta de un auto de inversor; la del salón sí", async () => {
    const delInversor = await autoDisponible("CD0003", { participeId: INVERSOR });
    await expect(ven.cerrarOperacion(U, await venta(delInversor, 12_000_000), null)).rejects.toThrow(/dólar blue del día/);

    const delSalon = await autoDisponible("CD0004", { participeId: SALON });
    const op = await venta(delSalon, 12_000_000);
    await ven.cerrarOperacion(U, op, null);
    const liq = (await db.query.liquidaciones.findFirst({ where: eq(s.liquidaciones.operacionId, op) }))!;
    expect(liq.diferenciaCambio).toBe(0);
  });
});
