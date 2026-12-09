import { beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, schema as s } from "@/db";
import { prepararBase } from "@/test/db";
import { autoDisponible, baseAuto, baseContacto, fondear, INVERSOR, SALON, U } from "@/test/fabricas";
import * as con from "./contactos";
import * as ven from "./ventas";
import * as veh from "./vehiculos";
import * as caja from "./caja";

beforeAll(async () => {
  await prepararBase();
  await fondear(100_000_000);
});

let telefono = 2915556000;
/** Venta de un auto de Mariano con un usado de 11 M que queda a su nombre (K12), cerrada y pagada. */
async function ventaConUsado(dominio: string, usadoDe: number) {
  const id = await autoDisponible(dominio, { participeId: INVERSOR, valorCompra: 30_000_000, tcIngreso: 1_565 });
  const cliente = await con.crearContacto(U, { ...baseContacto, nombre: "Cliente", telefono: String(telefono++) });
  const op = await ven.crearOperacion(U, { contactoId: cliente, vehiculoId: id, precioVenta: 38_000_000, observaciones: null });
  const usado = await ven.tomarUsado(U, op, {
    ...baseAuto, dominio: `U${dominio}`, marca: "Chevrolet", modelo: "Prisma", anio: 2018, participeId: usadoDe, monedaCompra: "ARS", valorCompra: 11_000_000, tcIngreso: 1_635,
  });
  await ven.agregarPago(U, op, { tipo: "EFECTIVO", importe: 27_000_000, fecha: "2026-11-19", medio: "EFECTIVO", banco: null, vence: null, cobradoAhora: true });
  await ven.cerrarOperacion(U, op, 1_635);
  const liq = (await db.query.liquidaciones.findFirst({ where: eq(s.liquidaciones.operacionId, op) }))!;
  if (usadoDe === INVERSOR) await caja.liquidarAlInversor(U, liq.id, INVERSOR, "EFECTIVO");
  return { op, usado, liq: liq.id };
}

const datosUsado = async (id: number) => {
  const v = (await db.query.vehiculos.findFirst({ where: eq(s.vehiculos.id, id) }))!;
  return { ...baseAuto, dominio: v.dominio, marca: v.marca, modelo: v.modelo, anio: v.anio, tipoIngreso: v.tipoIngreso, participeId: v.participeId, contactoOrigenId: v.contactoOrigenId };
};
const capitalPendiente = (liquidacionId: number) =>
  db
    .select({ importe: s.distribuciones.importe })
    .from(s.distribuciones)
    .where(and(eq(s.distribuciones.liquidacionId, liquidacionId), eq(s.distribuciones.participeId, INVERSOR), eq(s.distribuciones.estado, "PENDIENTE")));

describe("el valor de un usado tomado en una venta (HU-4.4, K12)", () => {
  it("en Stock no se puede cambiar: se corrige desde la venta", async () => {
    const { op, usado } = await ventaConUsado("UT0001", INVERSOR);
    const d = await datosUsado(usado);
    await expect(veh.actualizarVehiculo(U, usado, { ...d, monedaCompra: "USD", valorCompra: 7_072, tcIngreso: 1_654.5 })).rejects.toThrow(/V-\d+.*desde esa venta/);
    // El resto de los datos sí.
    await veh.actualizarVehiculo(U, usado, { ...d, monedaCompra: "ARS", valorCompra: 11_000_000, tcIngreso: 1_635, color: "Blanco" });
    expect((await db.query.vehiculos.findFirst({ where: eq(s.vehiculos.id, usado) }))!.color).toBe("Blanco");
    expect(op).toBeGreaterThan(0);
  });

  it("mismo importe en pesos expresado en dólares: no cambia nada más", async () => {
    const { op, usado, liq } = await ventaConUsado("UT0002", INVERSOR);
    // 11.000.000 al dólar 1.635 = USD 6.727,83.
    await ven.corregirUsadoTomado(U, op, usado, { monedaCompra: "USD", valorCompra: 6_727.83, tcIngreso: 1_635 });
    // 6.727,83 × 1.635 = 11.000.002,05: es el mismo valor redondeado, se conservan los 11 M.
    expect(await db.query.vehiculos.findFirst({ where: eq(s.vehiculos.id, usado) })).toMatchObject({ monedaCompra: "USD", valorCompraUsd: 6_727.83, valorCompraArs: 11_000_000 });
    expect(await capitalPendiente(liq)).toEqual([]);
    expect(await db.select().from(s.cuentasPendientes).where(eq(s.cuentasPendientes.operacionId, op))).toEqual([]);
    // Editar otro dato en Stock reenvía USD 6.727,83 (= 11.000.002,05): no lo rechaza y conserva los 11 M.
    await veh.actualizarVehiculo(U, usado, { ...(await datosUsado(usado)), monedaCompra: "USD", valorCompra: 6_727.83, tcIngreso: 1_635, km: 90_000 });
    expect(await db.query.vehiculos.findFirst({ where: eq(s.vehiculos.id, usado) })).toMatchObject({ km: 90_000, valorCompraArs: 11_000_000 });
  });

  it("si valía más: le debemos la diferencia al cliente y Mariano la reintegra de su capital", async () => {
    const { op, usado, liq } = await ventaConUsado("UT0003", INVERSOR);
    await ven.corregirUsadoTomado(U, op, usado, { monedaCompra: "ARS", valorCompra: 11_700_624, tcIngreso: 1_635 });

    const pago = (await db.query.pagosOperacion.findFirst({ where: and(eq(s.pagosOperacion.operacionId, op), eq(s.pagosOperacion.tipo, "PERMUTA")) }))!;
    expect(pago.importe).toBe(11_700_624);
    const [cta] = await db.select().from(s.cuentasPendientes).where(eq(s.cuentasPendientes.operacionId, op));
    expect(cta).toMatchObject({ tipo: "A_PAGAR", importe: 700_624, saldo: 700_624, estado: "ABIERTA" });
    // K12: puso 700.624 más en el usado, así que en plata le correspondían 700.624 menos.
    expect(await capitalPendiente(liq)).toEqual([{ importe: -700_624 }]);
  });

  it("con el usado del salón, solo queda la cuenta con el cliente", async () => {
    const { op, usado, liq } = await ventaConUsado("UT0004", SALON);
    await ven.corregirUsadoTomado(U, op, usado, { monedaCompra: "ARS", valorCompra: 10_500_000, tcIngreso: 1_635 });
    const [cta] = await db.select().from(s.cuentasPendientes).where(eq(s.cuentasPendientes.operacionId, op));
    expect(cta).toMatchObject({ tipo: "A_COBRAR", importe: 500_000 });
    expect((await capitalPendiente(liq)).map((d) => d.importe)).not.toContain(500_000);
  });
});
