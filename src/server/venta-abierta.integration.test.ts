import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema as s } from "@/db";
import { prepararBase } from "@/test/db";
import { autoDisponible, baseContacto, fondear, U } from "@/test/fabricas";
import * as con from "./contactos";
import * as ven from "./ventas";
import * as caja from "./caja";

beforeAll(async () => {
  await prepararBase();
  await fondear(50_000_000);
});

let telefono = 2915550300;
const cliente = (nombre: string) => con.crearContacto(U, { ...baseContacto, nombre, telefono: String(telefono++) });
const estadoAuto = async (id: number) => (await db.query.vehiculos.findFirst({ where: eq(s.vehiculos.id, id) }))!.estado;

describe("una sola venta abierta por auto (S9)", () => {
  it("no deja abrir otra venta del mismo auto hasta dar de baja la anterior", async () => {
    const auto = await autoDisponible("VAB001");
    const primera = await ven.crearOperacion(U, { contactoId: await cliente("Ana"), vehiculoId: auto, precioVenta: 10_000_000, observaciones: null });
    await expect(ven.crearOperacion(U, { contactoId: await cliente("Beto"), vehiculoId: auto, precioVenta: 10_000_000, observaciones: null })).rejects.toThrow(
      /ya tiene la venta V-\d+ abierta a Ana/,
    );
    expect((await ven.datosNuevaVenta()).vehiculos.some((v) => v.id === auto)).toBe(false);

    // Una preventa sin cobros se da de baja sin tocar la caja, y el auto queda libre para otra venta.
    const antes = await caja.patrimonio();
    await ven.caerOperacion(U, primera, "Se cargó dos veces", "DEVOLVER", "EFECTIVO");
    expect((await caja.patrimonio()).caja).toEqual(antes.caja);
    expect(await estadoAuto(auto)).toBe("DISPONIBLE");
    await ven.crearOperacion(U, { contactoId: await cliente("Carla"), vehiculoId: auto, precioVenta: 10_000_000, observaciones: null });
  });

  it("dar de baja una preventa vieja no libera el auto si otra venta ya lo vendió", async () => {
    // Caso de producción: dos ventas del mismo auto cargadas antes de esta regla; la segunda se cerró.
    const auto = await autoDisponible("VAB002");
    const contacto = await cliente("Maxi");
    const duplicada = await ven.crearOperacion(U, { contactoId: contacto, vehiculoId: auto, precioVenta: 15_500_000, observaciones: null });
    const [real] = await db.insert(s.operaciones).values({ contactoId: contacto, vehiculoId: auto, precioVenta: 15_500_000, vendedorId: U, estado: "PREVENTA", fechaPreventa: "2026-12-18" }).returning();
    await ven.agregarPago(U, real.id, { tipo: "TRANSFERENCIA", importe: 15_500_000, fecha: "2026-12-18", medio: "BANCO", banco: null, vence: null, cobradoAhora: true });
    await ven.cerrarOperacion(U, real.id, 1_690);
    expect(await estadoAuto(auto)).toBe("VENDIDO");

    const antes = await caja.patrimonio();
    await ven.caerOperacion(U, duplicada, "Duplicada", "DEVOLVER", "EFECTIVO");
    expect(await estadoAuto(auto)).toBe("VENDIDO");
    expect((await caja.patrimonio()).caja).toEqual(antes.caja);
  });
});
