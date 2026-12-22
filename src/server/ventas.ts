import "server-only";
import { and, asc, desc, eq, gte, inArray, isNotNull, lt, ne, sql } from "drizzle-orm";
import { db, schema as s, type Tx } from "@/db";
import { auditar } from "@/lib/auditoria";
import { hoyIso, fechaHora } from "@/lib/formato";
import { cambiosDeDistribucion, cobertura, compraDolarizada, compraEnPesos, conDiferenciaCambio, costoTotal, deudasPorVenta, liquidar, margenUsd, precioSugerido, r2, reliquidarPorCompra, type Liquidacion } from "@/domain/negocio";
import { capitalDelInversor, deudaConConsignante, gastosDelDueno } from "@/domain/caja";
import type { TipoParticipe } from "@/domain/negocio";
import { ABIERTAS, ajusteValorDeToma, faltantesParaCerrar, numeroOperacion, seCobraAlRegistrar, totalOperacion, validarPagoNuevo, ETIQUETA_PAGO, type EstadoOperacion, type TipoPago } from "@/domain/ventas";
import { alarmaEntrega, pendientesParaEntregar } from "@/domain/entregas";
import { registrarValorDeVenta } from "./valores";
import { ajustarCapitalDelInversor } from "./capital-dolarizado";
import { ErrorNegocio } from "./errores";
import { exigirFondos, fotoFondos } from "./fondos";
import { obtenerParametros } from "./parametros";
import { crearVehiculo, tcHoy, type DatosVehiculo } from "./vehiculos";

const ENTIDAD = "operacion";
type Medio = "EFECTIVO" | "BANCO";

// ---------- Utilidades internas ----------

async function cargarOperacion(t: Tx, id: number) {
  const op = await t.query.operaciones.findFirst({ where: eq(s.operaciones.id, id) });
  if (!op) throw new ErrorNegocio("La operación no existe");
  return op;
}

async function costoVehiculo(t: Tx | typeof db, vehiculoId: number, valorCompraArs: number) {
  return (await costoYGastosDelDueno(t, vehiculoId, valorCompraArs)).costo;
}

/** R1 + R8: el costo del auto y, de sus gastos, los que pagó el dueño (se le devuelven al vender). */
async function costoYGastosDelDueno(t: Tx | typeof db, vehiculoId: number, valorCompraArs: number) {
  const gastos = await t
    .select({ importe: s.gastos.importe, extraordinario: s.gastos.extraordinario, pagadoPor: s.gastos.pagadoPor })
    .from(s.gastos)
    .where(eq(s.gastos.vehiculoId, vehiculoId));
  return { costo: costoTotal(valorCompraArs, gastos), gastosDelDueno: gastosDelDueno(gastos) };
}

async function gastosVentaDe(t: Tx | typeof db, ids: number[]) {
  if (!ids.length) return [];
  return t.select().from(s.gastosVenta).where(inArray(s.gastosVenta.operacionId, ids)).orderBy(asc(s.gastosVenta.id));
}

/** Precio del auto + gastos de venta de la operación. */
async function totalDe(t: Tx | typeof db, op: { id: number; precioVenta: number }) {
  return totalOperacion(op.precioVenta, await gastosVentaDe(t, [op.id]));
}

const etiquetaAuto = (v: { marca: string; modelo: string; dominio: string | null }) => `${v.marca} ${v.modelo}${v.dominio ? ` ${v.dominio}` : ""}`;
const nombre = (c: { nombre: string; apellido: string | null }) => `${c.nombre} ${c.apellido ?? ""}`.trim();

/** El contacto pasa a PREVENTA si tiene una operación abierta, o vuelve a DATO / queda CLIENTE si no. */
async function sincronizarEtapa(t: Tx, contactoId: number, usuarioId: number) {
  const c = await t.query.contactos.findFirst({ where: eq(s.contactos.id, contactoId) });
  if (!c) return;
  const ops = await t.select({ estado: s.operaciones.estado }).from(s.operaciones).where(eq(s.operaciones.contactoId, contactoId));
  const etapa = ops.some((o) => ABIERTAS.includes(o.estado))
    ? "PREVENTA"
    : ops.some((o) => o.estado === "CERRADA" || o.estado === "ENTREGADA")
      ? "CLIENTE"
      : c.etapa === "PREVENTA"
        ? "DATO"
        : c.etapa;
  if (etapa === c.etapa) return;
  await t.update(s.contactos).set({ etapa }).where(eq(s.contactos.id, contactoId));
  await auditar(t, { usuarioId, entidad: "contacto", entidadId: contactoId, accion: "CAMBIO_ESTADO", antes: { etapa: c.etapa }, despues: { etapa }, descripcion: `Etapa automática: ${etapa.toLowerCase()}` });
}

async function cambiarEstadoVehiculo(t: Tx, vehiculoId: number, estado: "DISPONIBLE" | "RESERVADO" | "VENDIDO" | "ENTREGADO" | "BAJA", usuarioId: number, motivo: string) {
  const v = await t.query.vehiculos.findFirst({ where: eq(s.vehiculos.id, vehiculoId) });
  if (!v || v.estado === estado) return;
  await t.update(s.vehiculos).set({ estado }).where(eq(s.vehiculos.id, vehiculoId));
  await auditar(t, { usuarioId, entidad: "vehiculo", entidadId: vehiculoId, accion: "CAMBIO_ESTADO", antes: { estado: v.estado }, despues: { estado }, descripcion: motivo });
}

// ---------- Consultas ----------

export async function listarOperaciones(filtro: "ABIERTAS" | "CERRADAS" | "ENTREGADAS" | "CAIDAS" | "TODAS" = "ABIERTAS") {
  const estados: Record<string, EstadoOperacion[]> = {
    ABIERTAS: ["PREVENTA", "SENIADA"],
    CERRADAS: ["CERRADA"],
    ENTREGADAS: ["ENTREGADA"],
    CAIDAS: ["CAIDA"],
    TODAS: ["PREVENTA", "SENIADA", "CERRADA", "ENTREGADA", "CAIDA"],
  };
  const ops = await db
    .select({
      op: s.operaciones,
      contacto: { id: s.contactos.id, nombre: s.contactos.nombre, apellido: s.contactos.apellido, telefono: s.contactos.telefono },
      auto: { id: s.vehiculos.id, marca: s.vehiculos.marca, modelo: s.vehiculos.modelo, version: s.vehiculos.version, anio: s.vehiculos.anio, dominio: s.vehiculos.dominio },
    })
    .from(s.operaciones)
    .innerJoin(s.contactos, eq(s.contactos.id, s.operaciones.contactoId))
    .innerJoin(s.vehiculos, eq(s.vehiculos.id, s.operaciones.vehiculoId))
    .where(inArray(s.operaciones.estado, estados[filtro]))
    .orderBy(desc(s.operaciones.id));
  const ids = ops.map((o) => o.op.id);
  const pagos = ids.length ? await db.select().from(s.pagosOperacion).where(inArray(s.pagosOperacion.operacionId, ids)) : [];
  const gastos = await gastosVentaDe(db, ids);
  const conteo = await db.select({ estado: s.operaciones.estado, n: sql<number>`count(*)::int` }).from(s.operaciones).groupBy(s.operaciones.estado);
  return {
    operaciones: ops.map((o) => {
      const p = pagos.filter((x) => x.operacionId === o.op.id);
      const sena = p.find((x) => x.tipo === "SENIA" && x.estado === "COBRADO" && x.vence);
      const total = totalOperacion(o.op.precioVenta, gastos.filter((g) => g.operacionId === o.op.id));
      return {
        ...o,
        numero: numeroOperacion(o.op.id),
        total,
        cobertura: cobertura(total, p),
        aCobrar: r2(p.filter((x) => x.estado === "PENDIENTE" && x.tipo !== "PERMUTA").reduce((a, x) => a + x.importe, 0)),
        venceSena: sena?.vence ?? null,
      };
    }),
    conteo: Object.fromEntries(conteo.map((c) => [c.estado, c.n])) as Partial<Record<EstadoOperacion, number>>,
  };
}

/**
 * K10: el capital de la compra que se le devuelve al inversor, dolarizado al dólar del cierre, y la
 * diferencia de cambio contra los pesos de la compra (se descuenta de la ganancia antes de repartir, R3). Sin dólar del cierre, o
 * si el auto no es de un inversor, es el valor de compra en pesos.
 */
function capitalDeCompra(v: { tipoIngreso: string; valorCompraArs: number; tcIngreso: number }, financista: TipoParticipe | undefined, tcVenta: number | null) {
  if (financista !== "INVERSOR" || v.tipoIngreso === "CONSIGNACION" || !tcVenta) return { capital: v.valorCompraArs, diferencia: 0 };
  const capital = compraDolarizada(v.valorCompraArs, v.tcIngreso, tcVenta);
  return { capital, diferencia: r2(capital - v.valorCompraArs) };
}

export async function fichaOperacion(id: number) {
  const op = await db.query.operaciones.findFirst({ where: eq(s.operaciones.id, id) });
  if (!op) return null;
  const [contacto, v, pagos, liq, historial, tc, gastosVenta] = await Promise.all([
    db.query.contactos.findFirst({ where: eq(s.contactos.id, op.contactoId) }),
    db.query.vehiculos.findFirst({ where: eq(s.vehiculos.id, op.vehiculoId) }),
    db
      .select({
        p: s.pagosOperacion,
        permuta: {
          id: s.vehiculos.id,
          marca: s.vehiculos.marca,
          modelo: s.vehiculos.modelo,
          anio: s.vehiculos.anio,
          dominio: s.vehiculos.dominio,
          estado: s.vehiculos.estado,
          tipoIngreso: s.vehiculos.tipoIngreso,
          participeId: s.vehiculos.participeId,
          valorCompraArs: s.vehiculos.valorCompraArs,
          valorCompraUsd: s.vehiculos.valorCompraUsd,
          monedaCompra: s.vehiculos.monedaCompra,
          tcIngreso: s.vehiculos.tcIngreso,
        },
      })
      .from(s.pagosOperacion)
      .leftJoin(s.vehiculos, eq(s.vehiculos.id, s.pagosOperacion.vehiculoPermutaId))
      .where(eq(s.pagosOperacion.operacionId, id))
      .orderBy(asc(s.pagosOperacion.id)),
    db.query.liquidaciones.findFirst({ where: eq(s.liquidaciones.operacionId, id) }),
    db
      .select({ a: s.auditoria, usuario: s.usuarios.nombre })
      .from(s.auditoria)
      .leftJoin(s.usuarios, eq(s.usuarios.id, s.auditoria.usuarioId))
      .where(and(eq(s.auditoria.entidad, ENTIDAD), eq(s.auditoria.entidadId, id)))
      .orderBy(desc(s.auditoria.fecha), desc(s.auditoria.id)),
    tcHoy(),
    gastosVentaDe(db, [id]),
  ]);
  if (!contacto || !v) return null;
  const financista = await db.query.participes.findFirst({ where: eq(s.participes.id, liq?.participeId ?? v.participeId) });
  const distribuciones = liq
    ? await db
        .select({ d: s.distribuciones, participe: s.participes.nombre, tipo: s.participes.tipo })
        .from(s.distribuciones)
        .innerJoin(s.participes, eq(s.participes.id, s.distribuciones.participeId))
        .where(eq(s.distribuciones.liquidacionId, liq.id))
    : [];

  // Liquidación prevista (antes del cierre) con el costo actual del auto.
  const actual = await costoYGastosDelDueno(db, v.id, v.valorCompraArs);
  const costo = liq?.costo ?? actual.costo;
  const p = await obtenerParametros();
  const tcRef = op.tcVenta ?? tc?.valor ?? null;
  // K10: cerrada, vale lo que quedó en la liquidación (las ventas cerradas antes de dolarizar el
  // capital tienen diferencia 0 hasta que se corrijan); abierta, se prevé con el dólar de hoy.
  const compra = liq
    ? { capital: r2(v.valorCompraArs + liq.diferenciaCambio), diferencia: liq.diferenciaCambio }
    : capitalDeCompra(v, financista?.tipo, tcRef);
  const prevista = conDiferenciaCambio(
    liquidar({ costo, precio: op.precioVenta, financista: financista?.tipo ?? "SALON", tipoIngreso: v.tipoIngreso, margen: p.margenBase }),
    compra.diferencia,
  );
  const usd = tcRef ? margenUsd(op.precioVenta, costo, v.tcIngreso, tcRef, p.umbralMargenUsd) : null;
  const total = totalOperacion(op.precioVenta, gastosVenta);
  // K12: los usados de esta venta que quedaron a nombre del inversor van a cuenta de su capital.
  const capitalReinvertido = r2(
    pagos.reduce(
      (a, { permuta: u }) =>
        a +
        (u && financista?.tipo === "INVERSOR" && u.participeId === financista.id
          ? capitalDelInversor({ tipoIngreso: u.tipoIngreso, financista: "INVERSOR", valorCompraArs: u.valorCompraArs })
          : 0),
      0,
    ),
  );

  return {
    op,
    /** R8: lo que pagó el dueño en gastos de su bolsillo (se le devuelve al vender). */
    gastosDelDueno: actual.gastosDelDueno,
    /** K10: el valor de compra que se le devuelve al inversor, dolarizado al dólar del cierre. */
    capitalCompra: compra.capital,
    numero: numeroOperacion(op.id),
    contacto,
    v,
    financista,
    pagos,
    gastosVenta,
    total,
    cobertura: cobertura(total, pagos.map((x) => x.p)),
    faltantes: faltantesParaCerrar(op.estado, total, pagos.map((x) => x.p), v.estado),
    liquidacion: liq ?? null,
    distribuciones,
    prevista,
    capitalReinvertido,
    usd,
    tcRef,
    historial,
  };
}

export async function datosNuevaVenta() {
  const [contactos, vehiculos] = await Promise.all([
    db
      .select({ id: s.contactos.id, nombre: s.contactos.nombre, apellido: s.contactos.apellido, telefono: s.contactos.telefono, etapa: s.contactos.etapa })
      .from(s.contactos)
      .where(ne(s.contactos.etapa, "DESCARTADO"))
      .orderBy(asc(s.contactos.nombre)),
    db.select().from(s.vehiculos).where(eq(s.vehiculos.estado, "DISPONIBLE")).orderBy(asc(s.vehiculos.marca), asc(s.vehiculos.modelo)),
  ]);
  // S9: un auto con una venta abierta no se ofrece para otra.
  const tomados = new Set(
    (await db.select({ v: s.operaciones.vehiculoId }).from(s.operaciones).where(inArray(s.operaciones.estado, ABIERTAS))).map((x) => x.v),
  );
  const p = await obtenerParametros();
  const conPrecio = await Promise.all(
    vehiculos.filter((v) => !tomados.has(v.id)).map(async (v) => ({
      id: v.id,
      etiqueta: `${v.marca} ${v.modelo} ${v.version ?? ""} ${v.anio}${v.dominio ? ` · ${v.dominio}` : ""}`.replace(/\s+/g, " "),
      precio: v.precioPublicado ?? precioSugerido(await costoVehiculo(db, v.id, v.valorCompraArs), v.ajustePrecio, p.margenBase),
      participeId: v.participeId,
    })),
  );
  return { contactos, vehiculos: conPrecio };
}

export async function operacionesDeContacto(contactoId: number) {
  const ops = await db
    .select({ op: s.operaciones, auto: { marca: s.vehiculos.marca, modelo: s.vehiculos.modelo, anio: s.vehiculos.anio } })
    .from(s.operaciones)
    .innerJoin(s.vehiculos, eq(s.vehiculos.id, s.operaciones.vehiculoId))
    .where(eq(s.operaciones.contactoId, contactoId))
    .orderBy(desc(s.operaciones.id));
  return ops.map((o) => ({ ...o, numero: numeroOperacion(o.op.id) }));
}

export async function operacionAbiertaDeVehiculo(vehiculoId: number) {
  const op = await db.query.operaciones.findFirst({
    where: and(eq(s.operaciones.vehiculoId, vehiculoId), inArray(s.operaciones.estado, ["PREVENTA", "SENIADA", "CERRADA", "ENTREGADA"])),
    orderBy: desc(s.operaciones.id),
  });
  return op ? { id: op.id, numero: numeroOperacion(op.id), estado: op.estado } : null;
}

// ---------- Ciclo de la operación ----------

/** S9: la otra venta abierta (preventa o señada) del auto, si la hay. */
async function ventaAbiertaDelAuto(t: Tx | typeof db, vehiculoId: number, salvo?: number) {
  const [o] = await t
    .select({ id: s.operaciones.id, contactoId: s.operaciones.contactoId })
    .from(s.operaciones)
    .where(and(eq(s.operaciones.vehiculoId, vehiculoId), inArray(s.operaciones.estado, ABIERTAS), salvo ? ne(s.operaciones.id, salvo) : undefined))
    .limit(1);
  return o ?? null;
}

export async function crearOperacion(usuarioId: number, d: { contactoId: number; vehiculoId: number; precioVenta: number; observaciones: string | null }) {
  if (!(d.precioVenta > 0)) throw new ErrorNegocio("Indicá el precio de venta");
  return db.transaction(async (t) => {
    const v = await t.query.vehiculos.findFirst({ where: eq(s.vehiculos.id, d.vehiculoId) });
    if (!v) throw new ErrorNegocio("El auto no existe");
    if (v.estado !== "DISPONIBLE") throw new ErrorNegocio(`El auto no está disponible (está ${v.estado.toLowerCase().replace("_", " ")})`);
    const c = await t.query.contactos.findFirst({ where: eq(s.contactos.id, d.contactoId) });
    if (!c) throw new ErrorNegocio("El contacto no existe");
    // S9: una sola venta abierta por auto. La anterior se sigue o se da de baja primero.
    const otra = await ventaAbiertaDelAuto(t, v.id);
    if (otra) {
      const de = await t.query.contactos.findFirst({ where: eq(s.contactos.id, otra.contactoId) });
      throw new ErrorNegocio(
        `El auto ya tiene la venta ${numeroOperacion(otra.id)} abierta${de ? ` a ${nombre(de)}` : ""}. Seguí desde esa o dala de baja antes de abrir otra.`,
      );
    }
    const [op] = await t
      .insert(s.operaciones)
      .values({ ...d, vendedorId: usuarioId, estado: "PREVENTA", fechaPreventa: hoyIso() })
      .returning();
    await auditar(t, { usuarioId, entidad: ENTIDAD, entidadId: op.id, accion: "CREAR", despues: op, descripcion: `Preventa: ${nombre(c)} · ${etiquetaAuto(v)}` });
    await sincronizarEtapa(t, c.id, usuarioId);
    return op.id;
  });
}

export async function cambiarPrecio(usuarioId: number, id: number, precioVenta: number, observaciones: string | null) {
  await db.transaction(async (t) => {
    const op = await cargarOperacion(t, id);
    if (!ABIERTAS.includes(op.estado)) throw new ErrorNegocio("Solo se puede cambiar el precio antes de cerrar");
    const pagos = await t.select().from(s.pagosOperacion).where(eq(s.pagosOperacion.operacionId, id));
    const total = await totalDe(t, { id, precioVenta });
    if (cobertura(total, pagos).cubierto > total) throw new ErrorNegocio("Los pagos cargados superan el nuevo total");
    await t.update(s.operaciones).set({ precioVenta, observaciones }).where(eq(s.operaciones.id, id));
    await auditar(t, { usuarioId, entidad: ENTIDAD, entidadId: id, accion: "MODIFICAR", antes: { precioVenta: op.precioVenta, observaciones: op.observaciones }, despues: { precioVenta, observaciones }, descripcion: "Precio u observaciones modificados" });
  });
}

export interface PagoNuevo {
  tipo: Exclude<TipoPago, "PERMUTA">;
  importe: number;
  fecha: string;
  medio: Medio;
  banco: string | null;
  vence: string | null;
  cobradoAhora: boolean;
  /** T7: si el pago es un cheque, los datos del papel. */
  cheque?: { numero: string | null; librador: string | null; libradorCuit: string | null; fechaEmision: string | null; fechaPago: string } | null;
}

/** S3/S4: seña, efectivo, transferencia, crédito u otro. La seña reserva el auto. */
export async function agregarPago(usuarioId: number, id: number, p: PagoNuevo) {
  await db.transaction(async (t) => {
    const op = await cargarOperacion(t, id);
    if (!ABIERTAS.includes(op.estado)) throw new ErrorNegocio("La operación ya está cerrada o caída");
    const pagos = await t.select().from(s.pagosOperacion).where(eq(s.pagosOperacion.operacionId, id));
    const error = validarPagoNuevo(await totalDe(t, op), pagos, p.importe);
    if (error) throw new ErrorNegocio(error);
    if (p.tipo === "CREDITO" && !p.banco) throw new ErrorNegocio("Indicá el banco del crédito");
    if (p.tipo === "CHEQUE" && !p.cheque?.fechaPago) throw new ErrorNegocio("Indicá la fecha de pago del cheque");
    const v = (await t.query.vehiculos.findFirst({ where: eq(s.vehiculos.id, op.vehiculoId) }))!;
    const c = (await t.query.contactos.findFirst({ where: eq(s.contactos.id, op.contactoId) }))!;

    const cobrado = seCobraAlRegistrar(p.tipo, p.cobradoAhora);
    const medio: Medio = p.tipo === "TRANSFERENCIA" ? "BANCO" : p.medio;
    let movimientoId: number | null = null;
    if (cobrado) {
      const [m] = await t
        .insert(s.movimientosCaja)
        .values({
          sentido: "INGRESO",
          medio,
          categoria: p.tipo === "SENIA" ? "SENIA" : "COBRO_VENTA",
          importe: p.importe,
          concepto: `${ETIQUETA_PAGO[p.tipo]} ${numeroOperacion(id)} · ${nombre(c)} · ${etiquetaAuto(v)}`,
          operacionId: id,
          vehiculoId: v.id,
          usuarioId,
        })
        .returning();
      movimientoId = m.id;
    }
    const [pagoFila] = await t
      .insert(s.pagosOperacion)
      .values({
        operacionId: id,
        tipo: p.tipo,
        importe: p.importe,
        fecha: p.fecha,
        medio: p.tipo === "CREDITO" || p.tipo === "CHEQUE" ? null : medio,
        banco: p.banco,
        vence: p.tipo === "SENIA" ? p.vence : null,
        estado: cobrado ? "COBRADO" : "PENDIENTE",
        movimientoId,
      })
      .returning();
    // T7: el cheque queda registrado como valor en cartera. Su cuenta a cobrar nace al cerrar
    // la venta, igual que la de un crédito bancario.
    if (p.tipo === "CHEQUE" && p.cheque) {
      await registrarValorDeVenta(t, usuarioId, pagoFila.id, id, {
        tipo: "CHEQUE",
        numero: p.cheque.numero,
        banco: p.banco,
        librador: p.cheque.librador,
        libradorCuit: p.cheque.libradorCuit,
        importe: p.importe,
        fechaEmision: p.cheque.fechaEmision,
        fechaPago: p.cheque.fechaPago,
        recibidoDe: nombre(c),
        contactoId: c.id,
        notas: null,
      });
    }
    if (p.tipo === "SENIA" && op.estado === "PREVENTA") {
      await t.update(s.operaciones).set({ estado: "SENIADA" }).where(eq(s.operaciones.id, id));
      await cambiarEstadoVehiculo(t, v.id, "RESERVADO", usuarioId, `Reservado por seña (${numeroOperacion(id)})`);
    }
    await auditar(t, {
      usuarioId, entidad: ENTIDAD, entidadId: id, accion: "CREAR",
      descripcion: `${ETIQUETA_PAGO[p.tipo]} $ ${p.importe.toLocaleString("es-AR")}${p.banco ? ` (${p.banco})` : ""}${cobrado ? " · cobrado" : " · a cobrar"}`,
    });
  });
}

/** HU-4.4: toma un usado como parte de pago. Crea el auto POR_INGRESAR y el pago tipo PERMUTA (no pasa por caja). */
export async function tomarUsado(usuarioId: number, id: number, datos: Omit<DatosVehiculo, "tipoIngreso" | "contactoOrigenId">) {
  return db.transaction(async (t) => {
    const op = await cargarOperacion(t, id);
    if (!ABIERTAS.includes(op.estado)) throw new ErrorNegocio("La operación ya está cerrada o caída");
    const pagos = await t.select().from(s.pagosOperacion).where(eq(s.pagosOperacion.operacionId, id));
    const valorArs = datos.monedaCompra === "USD" ? r2(datos.valorCompra * datos.tcIngreso) : datos.valorCompra;
    const error = validarPagoNuevo(await totalDe(t, op), pagos, valorArs);
    if (error) throw new ErrorNegocio(error);
    const vehiculoId = await crearVehiculo(usuarioId, { ...datos, tipoIngreso: "PERMUTA", contactoOrigenId: op.contactoId }, { modo: "SIN_REGISTRO" }, t);
    await t.update(s.vehiculos).set({ operacionOrigenId: id }).where(eq(s.vehiculos.id, vehiculoId));
    await t.insert(s.pagosOperacion).values({ operacionId: id, tipo: "PERMUTA", importe: valorArs, fecha: hoyIso(), vehiculoPermutaId: vehiculoId, estado: "PENDIENTE" });
    await auditar(t, { usuarioId, entidad: ENTIDAD, entidadId: id, accion: "CREAR", descripcion: `Toma de usado ${datos.marca} ${datos.modelo} ${datos.anio} por $ ${valorArs.toLocaleString("es-AR")}` });
    return vehiculoId;
  });
}

/** Quita un pago antes del cierre. Si ya había entrado a caja, se anula el movimiento. La permuta da de baja el usado. */
export async function quitarPago(usuarioId: number, id: number, pagoId: number) {
  await db.transaction(async (t) => {
    const antesFondos = await fotoFondos(t); // K13: para comparar al final
    const op = await cargarOperacion(t, id);
    if (!ABIERTAS.includes(op.estado)) throw new ErrorNegocio("No se pueden quitar pagos de una operación cerrada");
    const p = await t.query.pagosOperacion.findFirst({ where: and(eq(s.pagosOperacion.id, pagoId), eq(s.pagosOperacion.operacionId, id)) });
    if (!p) throw new ErrorNegocio("El pago no existe");
    if (p.estado === "DEVUELTA" || p.estado === "RETENIDA") throw new ErrorNegocio("Ese pago ya fue resuelto");
    if (p.movimientoId) {
      await t.update(s.movimientosCaja).set({ anulado: true, motivoAnulacion: `Pago quitado de ${numeroOperacion(id)}` }).where(eq(s.movimientosCaja.id, p.movimientoId));
      await exigirFondos(t, antesFondos);
    }
    if (p.vehiculoPermutaId) await cambiarEstadoVehiculo(t, p.vehiculoPermutaId, "BAJA", usuarioId, `Permuta quitada de ${numeroOperacion(id)}`);
    await t.delete(s.pagosOperacion).where(eq(s.pagosOperacion.id, pagoId));
    // Sin señas vigentes, la operación vuelve a preventa y el auto a disponible.
    const quedan = await t.select().from(s.pagosOperacion).where(and(eq(s.pagosOperacion.operacionId, id), eq(s.pagosOperacion.tipo, "SENIA"), eq(s.pagosOperacion.estado, "COBRADO")));
    if (op.estado === "SENIADA" && !quedan.length) {
      await t.update(s.operaciones).set({ estado: "PREVENTA" }).where(eq(s.operaciones.id, id));
      await cambiarEstadoVehiculo(t, op.vehiculoId, "DISPONIBLE", usuarioId, `Sin seña (${numeroOperacion(id)})`);
    }
    await auditar(t, { usuarioId, entidad: ENTIDAD, entidadId: id, accion: "ELIMINAR", antes: p, descripcion: `Quitó ${ETIQUETA_PAGO[p.tipo].toLowerCase()} $ ${p.importe.toLocaleString("es-AR")}${p.movimientoId ? " (movimiento de caja anulado)" : ""}` });
  });
}

/** S5: cierra la venta, congela la liquidación y genera reparto, cuentas a cobrar y a pagar. */
export async function cerrarOperacion(usuarioId: number, id: number, tcVenta: number | null) {
  // Se leen antes de la transacción: con PGlite no se puede consultar por fuera de una transacción abierta.
  const { margenBase } = await obtenerParametros();
  await db.transaction(async (t) => {
    const op = await cargarOperacion(t, id);
    const v = (await t.query.vehiculos.findFirst({ where: eq(s.vehiculos.id, op.vehiculoId) }))!;
    const c = (await t.query.contactos.findFirst({ where: eq(s.contactos.id, op.contactoId) }))!;
    const pagos = await t.select().from(s.pagosOperacion).where(eq(s.pagosOperacion.operacionId, id));
    const gastosVenta = await gastosVentaDe(t, [id]);
    const faltan = faltantesParaCerrar(op.estado, totalOperacion(op.precioVenta, gastosVenta), pagos, v.estado);
    if (faltan.length) throw new ErrorNegocio(faltan.join(" · "));

    const financista = (await t.query.participes.findFirst({ where: eq(s.participes.id, v.participeId) }))!;
    const { costo, gastosDelDueno: gastosDueno } = await costoYGastosDelDueno(t, v.id, v.valorCompraArs);
    // K10: el capital del inversor se devuelve dolarizado, así que sin el dólar del día no se puede cerrar.
    if (financista.tipo === "INVERSOR" && v.tipoIngreso !== "CONSIGNACION" && !(tcVenta && tcVenta > 0)) {
      throw new ErrorNegocio(`Cargá el dólar blue del día para cerrar: el capital de ${financista.nombre} se le devuelve en dólares al dólar del cierre.`);
    }
    const compra = capitalDeCompra(v, financista.tipo, tcVenta);
    const l = conDiferenciaCambio(
      liquidar({ costo, precio: op.precioVenta, financista: financista.tipo, tipoIngreso: v.tipoIngreso, margen: margenBase }),
      compra.diferencia,
    );
    const [liq] = await t
      .insert(s.liquidaciones)
      .values({
        operacionId: id,
        participeId: financista.id,
        regla: l.regla,
        costo: l.costo,
        precio: l.precio,
        ganancia: l.ganancia,
        gananciaBase: l.gananciaBase,
        sobreprecio: l.sobreprecio,
        parteInversor: l.parteInversor,
        parteSalon: l.parteSalon,
        diferenciaCambio: l.diferenciaCambio ?? 0,
        tcIngreso: v.tcIngreso,
        tcVenta,
        costoUsd: r2(costo / v.tcIngreso),
        ventaUsd: tcVenta ? r2(op.precioVenta / tcVenta) : null,
      })
      .returning();

    const salon = (await t.query.participes.findFirst({ where: eq(s.participes.tipo, "SALON") }))!;
    // K12: los usados que se tomaron en esta venta y quedaron a nombre del inversor son capital
    // suyo que no sale de la caja: se descuenta de la devolución para no pagarle dos veces.
    const usadosDelInversor =
      financista.tipo === "INVERSOR"
        ? await t
            .select({ tipoIngreso: s.vehiculos.tipoIngreso, valorCompraArs: s.vehiculos.valorCompraArs })
            .from(s.vehiculos)
            .where(and(eq(s.vehiculos.operacionOrigenId, id), eq(s.vehiculos.participeId, financista.id)))
        : [];
    // K10: al inversor se le devuelve el capital que puso (K9) además de su parte de la ganancia.
    const deudas = deudasPorVenta(l, {
      financista: financista.tipo,
      // R8: con lo que puso en gastos de su bolsillo.
      capitalInversor: capitalDelInversor({ tipoIngreso: v.tipoIngreso, financista: financista.tipo, valorCompraArs: compra.capital, gastosDelDueno: gastosDueno }),
      capitalReinvertido: usadosDelInversor.reduce(
        (a, x) => a + capitalDelInversor({ tipoIngreso: x.tipoIngreso, financista: financista.tipo, valorCompraArs: x.valorCompraArs }),
        0,
      ),
    });
    if (deudas.length) {
      await t.insert(s.distribuciones).values(
        deudas.map((x) => ({
          liquidacionId: liq.id,
          participeId: x.destino === "INVERSOR" ? financista.id : salon.id,
          tipo: x.tipo,
          importe: x.importe,
          // K5: la parte del salón ya está en su caja; no queda pendiente. Lo que se lleva cada socio
          // se registra aparte, como retiro. Solo queda pendiente lo que se les debe a los inversores.
          estado: x.destino === "INVERSOR" ? ("PENDIENTE" as const) : ("PAGADO" as const),
        })),
      );
    }

    // Lo que no entró a caja queda a cobrar (crédito bancario o saldo del cliente). La permuta ya es stock.
    for (const p of pagos) {
      if (p.estado !== "PENDIENTE") continue;
      if (p.tipo === "PERMUTA") {
        await t.update(s.pagosOperacion).set({ estado: "COBRADO" }).where(eq(s.pagosOperacion.id, p.id));
        continue;
      }
      // T7: el cheque ya está cargado como valor; su cuenta es la que se cobra desde Tesorería.
      const valor = p.tipo === "CHEQUE" ? await t.query.valores.findFirst({ where: eq(s.valores.pagoOperacionId, p.id) }) : null;
      const [cta] = await t
        .insert(s.cuentasPendientes)
        .values({
          tipo: "A_COBRAR",
          origen: p.tipo === "CREDITO" ? "CREDITO_BANCARIO" : p.tipo === "CHEQUE" ? "VALOR" : "MANUAL",
          contraparte:
            p.tipo === "CREDITO"
              ? `Banco ${p.banco ?? ""}`.trim()
              : p.tipo === "CHEQUE"
                ? (valor?.librador?.trim() || nombre(c))
                : nombre(c),
          contactoId: c.id,
          vehiculoId: v.id,
          operacionId: id,
          importe: p.importe,
          saldo: p.importe,
          vencimiento: p.tipo === "CHEQUE" ? (valor?.fechaPago ?? null) : null,
          notas: `${ETIQUETA_PAGO[p.tipo]} ${numeroOperacion(id)}`,
        })
        .returning();
      await t.update(s.pagosOperacion).set({ cuentaPendienteId: cta.id }).where(eq(s.pagosOperacion.id, p.id));
      if (valor) await t.update(s.valores).set({ cuentaPendienteId: cta.id }).where(eq(s.valores.id, valor.id));
    }

    // S7: consignación → se le debe al dueño el monto pactado, más los gastos que pagó él (R8).
    if (v.tipoIngreso === "CONSIGNACION") {
      const seLeDebe = deudaConConsignante(v.valorCompraArs, gastosDueno);
      const duenio = v.contactoOrigenId ? await t.query.contactos.findFirst({ where: eq(s.contactos.id, v.contactoOrigenId) }) : null;
      await t.insert(s.cuentasPendientes).values({
        tipo: "A_PAGAR",
        origen: "CONSIGNANTE",
        contraparte: duenio ? nombre(duenio) : "Dueño (consignación)",
        contactoId: v.contactoOrigenId,
        vehiculoId: v.id,
        operacionId: id,
        importe: seLeDebe,
        saldo: seLeDebe,
        notas: `Consignación ${etiquetaAuto(v)} · ${numeroOperacion(id)}`,
      });
    }

    // Los gastos de venta los paga el cliente pero no son ganancia: quedan a pagar (gestoría, registro, etc.).
    if (gastosVenta.length) {
      await t.insert(s.cuentasPendientes).values(
        gastosVenta.map((g) => ({
          tipo: "A_PAGAR" as const,
          origen: "GASTO" as const,
          contraparte: g.concepto,
          contactoId: c.id,
          vehiculoId: v.id,
          operacionId: id,
          importe: g.importe,
          saldo: g.importe,
          notas: `Gasto de venta ${numeroOperacion(id)} · ${etiquetaAuto(v)}`,
        })),
      );
    }

    await t.update(s.operaciones).set({ estado: "CERRADA", fechaCierre: hoyIso(), tcVenta }).where(eq(s.operaciones.id, id));
    await cambiarEstadoVehiculo(t, v.id, "VENDIDO", usuarioId, `Vendido (${numeroOperacion(id)})`);
    await sincronizarEtapa(t, c.id, usuarioId);
    await auditar(t, {
      usuarioId, entidad: ENTIDAD, entidadId: id, accion: "CAMBIO_ESTADO",
      antes: { estado: op.estado }, despues: { estado: "CERRADA" },
      descripcion:
        `Venta cerrada · ganancia $ ${l.ganancia.toLocaleString("es-AR")} (${l.regla === "INVERSOR_BASE" ? "7,5 % inversor" : l.regla === "INVERSOR_MITADES" ? "mitad y mitad" : "100 % salón"})` +
        (compra.diferencia ? ` · capital dolarizado $ ${compra.capital.toLocaleString("es-AR")} (diferencia de cambio $ ${compra.diferencia.toLocaleString("es-AR")})` : ""),
    });
  });
}

export interface CorreccionCompra {
  monedaCompra: "USD" | "ARS";
  valorCompra: number;
  tcIngreso: number;
}

/**
 * R6 (excepción) + V7: corrige el valor de compra o el dólar fijado de un auto que ya se vendió,
 * cuando estaban mal cargados, y rehace la liquidación de su venta con lo que se le debe a cada uno.
 * Solo para autos de un inversor o en consignación: su compra no pasó por la caja (K9, S7). Lo que ya
 * se le pagó al inversor o al consignante hay que anularlo antes en Caja (K16).
 */
export async function corregirCompraVendido(usuarioId: number, vehiculoId: number, d: CorreccionCompra) {
  await db.transaction(async (t) => {
    const antesFondos = await fotoFondos(t); // K13: más deuda con el inversor achica la caja del salón
    const v = await t.query.vehiculos.findFirst({ where: eq(s.vehiculos.id, vehiculoId) });
    if (!v) throw new ErrorNegocio("El auto no existe");
    if (v.estado !== "VENDIDO" && v.estado !== "ENTREGADO") {
      throw new ErrorNegocio("El auto todavía no se vendió: corregí la compra desde Editar datos");
    }
    const op = await t.query.operaciones.findFirst({
      where: and(eq(s.operaciones.vehiculoId, vehiculoId), inArray(s.operaciones.estado, ["CERRADA", "ENTREGADA"])),
    });
    const liq = op ? await t.query.liquidaciones.findFirst({ where: eq(s.liquidaciones.operacionId, op.id) }) : null;
    if (!op || !liq) throw new ErrorNegocio("No se encontró la venta cerrada de este auto");
    const financista = (await t.query.participes.findFirst({ where: eq(s.participes.id, liq.participeId) }))!;
    if (v.tipoIngreso === "PERMUTA") {
      throw new ErrorNegocio("Este auto entró como parte de pago de otra venta: su valor es lo que se le reconoció al cliente y no se corrige desde acá");
    }
    if (v.tipoIngreso === "COMPRA" && financista.tipo === "SALON") {
      throw new ErrorNegocio("La compra de este auto la pagó el salón y ya está en la caja: esta corrección es solo para autos de un inversor o en consignación");
    }

    const compra = compraEnPesos(d.valorCompra, d.monedaCompra, d.tcIngreso);
    const valorAnterior = v.valorCompraArs;
    const etiqueta = `${v.marca} ${v.modelo}${v.dominio ? ` ${v.dominio}` : ""}`;
    const { gastosDelDueno: gastosDueno } = await costoYGastosDelDueno(t, v.id, compra.ars);
    // K10: el capital se vuelve a dolarizar con la compra corregida y el dólar con que se cerró la venta.
    const capitalCompra = capitalDeCompra({ tipoIngreso: v.tipoIngreso, valorCompraArs: compra.ars, tcIngreso: d.tcIngreso }, financista.tipo, liq.tcVenta);
    const l = conDiferenciaCambio(
      reliquidarPorCompra({ ...liq, regla: liq.regla as Liquidacion["regla"] }, { valorAnterior, valorNuevo: compra.ars, financista: financista.tipo, tipoIngreso: v.tipoIngreso }),
      capitalCompra.diferencia,
    );

    // K10/K12: lo que se le debe al inversor con el valor corregido.
    if (financista.tipo === "INVERSOR" && v.tipoIngreso !== "CONSIGNACION") {
      const usados = await t
        .select({ tipoIngreso: s.vehiculos.tipoIngreso, valorCompraArs: s.vehiculos.valorCompraArs })
        .from(s.vehiculos)
        .where(and(eq(s.vehiculos.operacionOrigenId, op.id), eq(s.vehiculos.participeId, financista.id)));
      const nuevas = deudasPorVenta(l, {
        financista: financista.tipo,
        capitalInversor: capitalDelInversor({ tipoIngreso: v.tipoIngreso, financista: financista.tipo, valorCompraArs: capitalCompra.capital, gastosDelDueno: gastosDueno }),
        capitalReinvertido: usados.reduce((a, x) => a + capitalDelInversor({ tipoIngreso: x.tipoIngreso, financista: financista.tipo, valorCompraArs: x.valorCompraArs }), 0),
      });
      const salon = (await t.query.participes.findFirst({ where: eq(s.participes.tipo, "SALON") }))!;
      const actuales = await t.select().from(s.distribuciones).where(eq(s.distribuciones.liquidacionId, liq.id));
      const { cambios, bloqueadas } = cambiosDeDistribucion(
        actuales.map((x) => ({
          id: x.id,
          tipo: x.tipo,
          destino: x.participeId === salon.id ? ("SALON" as const) : ("INVERSOR" as const),
          importe: x.importe,
          // K5: la parte del salón figura pagada desde el cierre; solo cuenta lo pagado al inversor.
          pagada: x.participeId !== salon.id && x.estado === "PAGADO",
        })),
        nuevas,
      );
      if (bloqueadas.length) {
        throw new ErrorNegocio(`A ${financista.nombre} ya se le pagó lo de esta venta: anulá ese pago en Caja y después corregí la compra (K16).`);
      }
      for (const c of cambios) {
        if (c.accion === "MODIFICAR") await t.update(s.distribuciones).set({ importe: c.importe }).where(eq(s.distribuciones.id, c.id));
        else if (c.accion === "QUITAR") await t.delete(s.distribuciones).where(eq(s.distribuciones.id, c.id));
        else {
          await t.insert(s.distribuciones).values({
            liquidacionId: liq.id,
            participeId: c.destino === "INVERSOR" ? financista.id : salon.id,
            tipo: c.tipo,
            importe: c.importe,
            estado: c.destino === "INVERSOR" ? "PENDIENTE" : "PAGADO",
          });
        }
      }
    }

    // S7 + R8: al consignante se le debe lo pactado (el valor de compra) más sus gastos.
    if (v.tipoIngreso === "CONSIGNACION") {
      const cta = await t.query.cuentasPendientes.findFirst({
        where: and(eq(s.cuentasPendientes.operacionId, op.id), eq(s.cuentasPendientes.origen, "CONSIGNANTE")),
      });
      if (cta && (cta.estado !== "ABIERTA" || Math.abs(cta.saldo - cta.importe) >= 0.005)) {
        throw new ErrorNegocio(`Al consignante ya se le pagó parte de esta venta: anulá ese pago en Caja y después corregí la compra (K16).`);
      }
      const seLeDebe = deudaConConsignante(compra.ars, gastosDueno);
      if (cta) await t.update(s.cuentasPendientes).set({ importe: seLeDebe, saldo: seLeDebe }).where(eq(s.cuentasPendientes.id, cta.id));
    }

    await t
      .update(s.liquidaciones)
      .set({
        regla: l.regla, costo: l.costo, ganancia: l.ganancia, gananciaBase: l.gananciaBase, sobreprecio: l.sobreprecio,
        parteInversor: l.parteInversor, parteSalon: l.parteSalon, diferenciaCambio: l.diferenciaCambio ?? 0, tcIngreso: d.tcIngreso, costoUsd: r2(l.costo / d.tcIngreso),
      })
      .where(eq(s.liquidaciones.id, liq.id));
    const [despues] = await t
      .update(s.vehiculos)
      .set({ monedaCompra: d.monedaCompra, valorCompraUsd: d.monedaCompra === "USD" ? compra.usd : null, valorCompraArs: compra.ars, tcIngreso: d.tcIngreso })
      .where(eq(s.vehiculos.id, vehiculoId))
      .returning();

    const detalle = `compra $ ${valorAnterior.toLocaleString("es-AR")} → $ ${compra.ars.toLocaleString("es-AR")} (dólar $ ${v.tcIngreso.toLocaleString("es-AR")} → $ ${d.tcIngreso.toLocaleString("es-AR")})`;
    await auditar(t, {
      usuarioId, entidad: "vehiculo", entidadId: vehiculoId, accion: "MODIFICAR",
      antes: { monedaCompra: v.monedaCompra, valorCompraUsd: v.valorCompraUsd, valorCompraArs: v.valorCompraArs, tcIngreso: v.tcIngreso },
      despues: { monedaCompra: despues.monedaCompra, valorCompraUsd: despues.valorCompraUsd, valorCompraArs: despues.valorCompraArs, tcIngreso: despues.tcIngreso },
      descripcion: `Compra corregida después de vendido · ${detalle}`,
    });
    await auditar(t, {
      usuarioId, entidad: ENTIDAD, entidadId: op.id, accion: "MODIFICAR",
      antes: { regla: liq.regla, costo: liq.costo, ganancia: liq.ganancia, parteInversor: liq.parteInversor, parteSalon: liq.parteSalon },
      despues: { regla: l.regla, costo: l.costo, ganancia: l.ganancia, parteInversor: l.parteInversor, parteSalon: l.parteSalon },
      descripcion: `Liquidación rehecha por corrección de la compra del ${etiqueta} · ganancia $ ${liq.ganancia.toLocaleString("es-AR")} → $ ${l.ganancia.toLocaleString("es-AR")}`,
    });
    await exigirFondos(t, antesFondos);
  });
}

/**
 * HU-4.4 + K12: corrige el valor de toma (y su moneda o dólar) de un usado recibido en una venta ya
 * cerrada, mientras el usado sigue en stock. El valor del usado es lo que se le reconoció al cliente:
 * se corrige el pago de la venta y, si cambia el importe, la diferencia queda como cuenta con el
 * cliente y, si el usado es del inversor que financiaba, se ajusta su capital en plata (K12). Con la
 * venta abierta se quita el usado y se vuelve a tomar.
 */
export async function corregirUsadoTomado(usuarioId: number, operacionId: number, vehiculoId: number, d: CorreccionCompra) {
  await db.transaction(async (t) => {
    const antesFondos = await fotoFondos(t);
    const op = await t.query.operaciones.findFirst({ where: eq(s.operaciones.id, operacionId) });
    if (!op) throw new ErrorNegocio("La venta no existe");
    if (op.estado !== "CERRADA" && op.estado !== "ENTREGADA") {
      throw new ErrorNegocio("Con la venta abierta, quitá el usado de los pagos y volvé a tomarlo con el valor correcto");
    }
    const pago = await t.query.pagosOperacion.findFirst({
      where: and(eq(s.pagosOperacion.operacionId, operacionId), eq(s.pagosOperacion.vehiculoPermutaId, vehiculoId), eq(s.pagosOperacion.tipo, "PERMUTA")),
    });
    const u = await t.query.vehiculos.findFirst({ where: eq(s.vehiculos.id, vehiculoId) });
    if (!pago || !u) throw new ErrorNegocio("Ese usado no se tomó en esta venta");
    if (!["POR_INGRESAR", "DISPONIBLE", "RESERVADO"].includes(u.estado)) {
      throw new ErrorNegocio("Ese usado ya no está en stock: su valor quedó en la liquidación de su propia venta");
    }
    const liq = (await t.query.liquidaciones.findFirst({ where: eq(s.liquidaciones.operacionId, operacionId) }))!;
    const financista = (await t.query.participes.findFirst({ where: eq(s.participes.id, liq.participeId) }))!;
    const cliente = (await t.query.contactos.findFirst({ where: eq(s.contactos.id, op.contactoId) }))!;

    const compra = compraEnPesos(d.valorCompra, d.monedaCompra, d.tcIngreso);
    const ajuste = ajusteValorDeToma({
      anterior: pago.importe,
      nuevo: compra.ars,
      aCuentaDelInversor: financista.tipo === "INVERSOR" && u.participeId === financista.id,
      tolerancia: d.monedaCompra === "USD" ? d.tcIngreso / 2 : 0,
    });
    // Mismo valor expresado en dólares: se conservan los pesos que se le reconocieron al cliente.
    const ars = ajuste.diferencia === 0 ? pago.importe : compra.ars;
    const venta = numeroOperacion(operacionId);
    const etiqueta = `${u.marca} ${u.modelo}${u.dominio ? ` ${u.dominio}` : ""}`;

    const [despues] = await t
      .update(s.vehiculos)
      .set({ monedaCompra: d.monedaCompra, valorCompraUsd: d.monedaCompra === "USD" ? compra.usd : null, valorCompraArs: ars, tcIngreso: d.tcIngreso })
      .where(eq(s.vehiculos.id, vehiculoId))
      .returning();
    if (ajuste.diferencia !== 0) {
      await t.update(s.pagosOperacion).set({ importe: ars }).where(eq(s.pagosOperacion.id, pago.id));
    }
    if (ajuste.cliente) {
      await t.insert(s.cuentasPendientes).values({
        tipo: ajuste.cliente.tipo,
        origen: "MANUAL",
        contraparte: nombre(cliente),
        contactoId: cliente.id,
        vehiculoId: op.vehiculoId,
        operacionId,
        importe: ajuste.cliente.importe,
        saldo: ajuste.cliente.importe,
        notas: `${venta}: el ${etiqueta} se tomó por $ ${pago.importe.toLocaleString("es-AR")} y se corrigió a $ ${ars.toLocaleString("es-AR")}`,
      });
    }
    if (ajuste.capitalInversor !== 0) await ajustarCapitalDelInversor(t, liq.id, financista.id, ajuste.capitalInversor);

    await auditar(t, {
      usuarioId, entidad: "vehiculo", entidadId: vehiculoId, accion: "MODIFICAR",
      antes: { monedaCompra: u.monedaCompra, valorCompraUsd: u.valorCompraUsd, valorCompraArs: u.valorCompraArs, tcIngreso: u.tcIngreso },
      despues: { monedaCompra: despues.monedaCompra, valorCompraUsd: despues.valorCompraUsd, valorCompraArs: despues.valorCompraArs, tcIngreso: despues.tcIngreso },
      descripcion: `Valor de toma corregido desde ${venta}`,
    });
    const partes = [`Valor de toma del ${etiqueta}: $ ${pago.importe.toLocaleString("es-AR")} → $ ${ars.toLocaleString("es-AR")} (dólar $ ${d.tcIngreso.toLocaleString("es-AR")})`];
    if (ajuste.cliente) partes.push(ajuste.cliente.tipo === "A_PAGAR" ? `se le debe al cliente $ ${ajuste.cliente.importe.toLocaleString("es-AR")}` : `el cliente debe $ ${ajuste.cliente.importe.toLocaleString("es-AR")}`);
    if (ajuste.capitalInversor) partes.push(`capital de ${financista.nombre} ${ajuste.capitalInversor > 0 ? "+" : "−"}$ ${Math.abs(ajuste.capitalInversor).toLocaleString("es-AR")}`);
    await auditar(t, { usuarioId, entidad: ENTIDAD, entidadId: operacionId, accion: "MODIFICAR", descripcion: partes.join(" · ") });
    await exigirFondos(t, antesFondos);
  });
}

/** S6: entrega con fecha y hora (desde ahí multas y patentes son del comprador). */
export async function entregarOperacion(usuarioId: number, id: number, fechaEntrega: Date) {
  await db.transaction(async (t) => {
    const op = await cargarOperacion(t, id);
    if (op.estado !== "CERRADA") throw new ErrorNegocio("Solo se entregan operaciones cerradas");
    await t.update(s.operaciones).set({ estado: "ENTREGADA", fechaEntrega }).where(eq(s.operaciones.id, id));
    await cambiarEstadoVehiculo(t, op.vehiculoId, "ENTREGADO", usuarioId, `Entregado (${numeroOperacion(id)})`);
    await auditar(t, {
      usuarioId, entidad: ENTIDAD, entidadId: id, accion: "CAMBIO_ESTADO", antes: { estado: op.estado }, despues: { estado: "ENTREGADA", fechaEntrega },
      descripcion: `Entregado el ${fechaHora(fechaEntrega)}`,
    });
  });
}

/** S3: la operación se cae. La seña se devuelve (egreso) o queda para el salón; los demás cobros se devuelven. */
export async function caerOperacion(usuarioId: number, id: number, motivo: string, sena: "DEVOLVER" | "RETENER", medio: Medio) {
  await db.transaction(async (t) => {
    const antesFondos = await fotoFondos(t); // K13: para comparar al final
    const op = await cargarOperacion(t, id);
    if (!ABIERTAS.includes(op.estado)) throw new ErrorNegocio("Solo se pueden dar de baja operaciones abiertas");
    const pagos = await t.select().from(s.pagosOperacion).where(eq(s.pagosOperacion.operacionId, id));
    const c = (await t.query.contactos.findFirst({ where: eq(s.contactos.id, op.contactoId) }))!;
    let devuelto = 0;
    for (const p of pagos) {
      if (p.tipo === "PERMUTA" && p.vehiculoPermutaId) {
        await cambiarEstadoVehiculo(t, p.vehiculoPermutaId, "BAJA", usuarioId, `Operación caída (${numeroOperacion(id)})`);
        await t.update(s.pagosOperacion).set({ estado: "DEVUELTA" }).where(eq(s.pagosOperacion.id, p.id));
        continue;
      }
      if (p.estado !== "COBRADO") {
        await t.update(s.pagosOperacion).set({ estado: "DEVUELTA" }).where(eq(s.pagosOperacion.id, p.id));
        continue;
      }
      if (p.tipo === "SENIA" && sena === "RETENER") {
        await t.update(s.pagosOperacion).set({ estado: "RETENIDA" }).where(eq(s.pagosOperacion.id, p.id));
        continue;
      }
      await t.insert(s.movimientosCaja).values({
        sentido: "EGRESO",
        medio,
        categoria: "DEVOLUCION_SENIA",
        importe: p.importe,
        concepto: `Devolución de ${ETIQUETA_PAGO[p.tipo].toLowerCase()} (venta caída) ${numeroOperacion(id)} · ${nombre(c)}`,
        operacionId: id,
        vehiculoId: op.vehiculoId,
        usuarioId,
      });
      await t.update(s.pagosOperacion).set({ estado: "DEVUELTA" }).where(eq(s.pagosOperacion.id, p.id));
      devuelto += p.importe;
    }
    if (devuelto) await exigirFondos(t, antesFondos);
    await t.update(s.operaciones).set({ estado: "CAIDA", motivoCaida: motivo }).where(eq(s.operaciones.id, id));
    // El auto se libera solo si esta venta lo tenía tomado: si otra venta ya lo vendió (o lo tiene abierto), no se toca.
    const auto = await t.query.vehiculos.findFirst({ where: eq(s.vehiculos.id, op.vehiculoId) });
    const otraActiva = await t
      .select({ id: s.operaciones.id })
      .from(s.operaciones)
      .where(and(eq(s.operaciones.vehiculoId, op.vehiculoId), ne(s.operaciones.id, id), ne(s.operaciones.estado, "CAIDA")))
      .limit(1);
    if (auto?.estado === "RESERVADO" && !otraActiva.length) {
      await cambiarEstadoVehiculo(t, op.vehiculoId, "DISPONIBLE", usuarioId, `Liberado: operación caída (${numeroOperacion(id)})`);
    }
    await sincronizarEtapa(t, c.id, usuarioId);
    await auditar(t, {
      usuarioId, entidad: ENTIDAD, entidadId: id, accion: "CAMBIO_ESTADO", antes: { estado: op.estado }, despues: { estado: "CAIDA" },
      descripcion: `Operación caída: ${motivo}${devuelto ? ` · devuelto $ ${devuelto.toLocaleString("es-AR")}` : ""}${sena === "RETENER" && pagos.some((p) => p.tipo === "SENIA" && p.estado === "COBRADO") ? " · seña retenida" : ""}`,
    });
  });
}

/** Cobra un pago que quedó pendiente al cerrar (crédito liquidado por el banco o saldo del cliente). */
export async function cobrarPagoPendiente(usuarioId: number, id: number, pagoId: number, medio: Medio): Promise<number> {
  return db.transaction(async (t) => {
    const op = await cargarOperacion(t, id);
    const p = await t.query.pagosOperacion.findFirst({ where: and(eq(s.pagosOperacion.id, pagoId), eq(s.pagosOperacion.operacionId, id)) });
    if (!p || p.estado !== "PENDIENTE" || p.tipo === "PERMUTA") throw new ErrorNegocio("Ese pago no está pendiente de cobro");
    if (ABIERTAS.includes(op.estado) && p.tipo === "CREDITO") throw new ErrorNegocio("El crédito se cobra después de cerrar la venta");
    const c = (await t.query.contactos.findFirst({ where: eq(s.contactos.id, op.contactoId) }))!;
    const [m] = await t
      .insert(s.movimientosCaja)
      .values({
        sentido: "INGRESO",
        medio: p.tipo === "CREDITO" || p.tipo === "TRANSFERENCIA" ? "BANCO" : medio,
        categoria: p.tipo === "CREDITO" ? "COBRO_CREDITO" : "COBRO_VENTA",
        importe: p.importe,
        concepto: `${ETIQUETA_PAGO[p.tipo]} ${numeroOperacion(id)} · ${p.tipo === "CREDITO" ? `Banco ${p.banco ?? ""}` : nombre(c)}`,
        operacionId: id,
        vehiculoId: op.vehiculoId,
        cuentaPendienteId: p.cuentaPendienteId,
        usuarioId,
      })
      .returning();
    await t.update(s.pagosOperacion).set({ estado: "COBRADO", movimientoId: m.id }).where(eq(s.pagosOperacion.id, pagoId));
    if (p.cuentaPendienteId) await t.update(s.cuentasPendientes).set({ saldo: 0, estado: "CANCELADA" }).where(eq(s.cuentasPendientes.id, p.cuentaPendienteId));
    await auditar(t, { usuarioId, entidad: ENTIDAD, entidadId: id, accion: "MODIFICAR", descripcion: `Cobrado: ${ETIQUETA_PAGO[p.tipo].toLowerCase()} $ ${p.importe.toLocaleString("es-AR")}` });
    return m.id;
  });
}

// ---------- Gastos de venta ----------

/** Suma un gasto al total de la operación (transferencia, gestoría, flete…). No toca el costo del auto ni la ganancia. */
export async function agregarGastoVenta(usuarioId: number, id: number, concepto: string, importe: number) {
  if (!concepto.trim()) throw new ErrorNegocio("Indicá el concepto del gasto");
  if (!(importe > 0)) throw new ErrorNegocio("El importe debe ser mayor a cero");
  await db.transaction(async (t) => {
    const op = await cargarOperacion(t, id);
    if (!ABIERTAS.includes(op.estado)) throw new ErrorNegocio("Los gastos de venta se cargan antes de cerrar");
    const [g] = await t.insert(s.gastosVenta).values({ operacionId: id, concepto: concepto.trim(), importe }).returning();
    await auditar(t, { usuarioId, entidad: ENTIDAD, entidadId: id, accion: "CREAR", despues: g, descripcion: `Gasto de venta: ${g.concepto} $ ${importe.toLocaleString("es-AR")}` });
  });
}

export async function quitarGastoVenta(usuarioId: number, id: number, gastoId: number) {
  await db.transaction(async (t) => {
    const op = await cargarOperacion(t, id);
    if (!ABIERTAS.includes(op.estado)) throw new ErrorNegocio("No se pueden quitar gastos de una operación cerrada");
    const g = await t.query.gastosVenta.findFirst({ where: and(eq(s.gastosVenta.id, gastoId), eq(s.gastosVenta.operacionId, id)) });
    if (!g) throw new ErrorNegocio("El gasto no existe");
    await t.delete(s.gastosVenta).where(eq(s.gastosVenta.id, gastoId));
    const pagos = await t.select().from(s.pagosOperacion).where(eq(s.pagosOperacion.operacionId, id));
    const total = await totalDe(t, op);
    if (cobertura(total, pagos).cubierto > total) throw new ErrorNegocio("Los pagos cargados superan el total sin ese gasto: quitá o ajustá un pago primero");
    await auditar(t, { usuarioId, entidad: ENTIDAD, entidadId: id, accion: "ELIMINAR", antes: g, descripcion: `Gasto de venta quitado: ${g.concepto}` });
  });
}

// ---------- Entregas ----------

/** Fecha, hora y lugar de entrega comprometidos con el cliente (null = sin programar). */
export async function programarEntrega(usuarioId: number, id: number, cuando: Date | null, lugar: string | null) {
  await db.transaction(async (t) => {
    const op = await cargarOperacion(t, id);
    if (op.estado === "ENTREGADA" || op.estado === "CAIDA") throw new ErrorNegocio(`La operación está ${op.estado === "CAIDA" ? "caída" : "entregada"}`);
    await t.update(s.operaciones).set({ entregaProgramada: cuando, lugarEntrega: lugar }).where(eq(s.operaciones.id, id));
    await auditar(t, {
      usuarioId, entidad: ENTIDAD, entidadId: id, accion: "MODIFICAR",
      antes: { entregaProgramada: op.entregaProgramada, lugarEntrega: op.lugarEntrega },
      despues: { entregaProgramada: cuando, lugarEntrega: lugar },
      descripcion: cuando
        ? `Entrega programada para el ${cuando.toLocaleString("es-AR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "America/Argentina/Buenos_Aires" })}${lugar ? ` en ${lugar}` : ""}`
        : "Entrega sin programar",
    });
  });
}

/** Entregas programadas (o hechas) en un rango, con lo que falta terminar y la alarma de 3 días antes. Sin rango: las pendientes. */
export async function entregasProgramadas(rango?: { desde: Date; hasta: Date }, hoy: Date = new Date()) {
  const filtros = [
    inArray(s.operaciones.estado, ["PREVENTA", "SENIADA", "CERRADA", "ENTREGADA"] as EstadoOperacion[]),
    isNotNull(s.operaciones.entregaProgramada),
  ];
  if (rango) filtros.push(gte(s.operaciones.entregaProgramada, rango.desde), lt(s.operaciones.entregaProgramada, rango.hasta));
  else filtros.push(ne(s.operaciones.estado, "ENTREGADA"));
  const ops = await db
    .select({
      op: s.operaciones,
      contacto: { id: s.contactos.id, nombre: s.contactos.nombre, apellido: s.contactos.apellido, telefono: s.contactos.telefono },
      auto: { id: s.vehiculos.id, marca: s.vehiculos.marca, modelo: s.vehiculos.modelo, anio: s.vehiculos.anio, dominio: s.vehiculos.dominio, estado: s.vehiculos.estado },
    })
    .from(s.operaciones)
    .innerJoin(s.contactos, eq(s.contactos.id, s.operaciones.contactoId))
    .innerJoin(s.vehiculos, eq(s.vehiculos.id, s.operaciones.vehiculoId))
    .where(and(...filtros))
    .orderBy(asc(s.operaciones.entregaProgramada));
  const ids = ops.map((o) => o.op.id);
  const autos = ops.map((o) => o.auto.id);
  const [pagos, gastos, cuentas, papeles] = await Promise.all([
    ids.length ? db.select().from(s.pagosOperacion).where(inArray(s.pagosOperacion.operacionId, ids)) : [],
    gastosVentaDe(db, ids),
    ids.length
      ? db
          .select()
          .from(s.cuentasPendientes)
          .where(and(inArray(s.cuentasPendientes.operacionId, ids), eq(s.cuentasPendientes.tipo, "A_COBRAR"), eq(s.cuentasPendientes.estado, "ABIERTA")))
      : [],
    autos.length
      ? db
          .select({ vehiculoId: s.documentosVehiculo.vehiculoId, n: sql<number>`count(*)::int` })
          .from(s.documentosVehiculo)
          .innerJoin(s.tiposDocumento, eq(s.tiposDocumento.id, s.documentosVehiculo.tipoDocumentoId))
          .where(and(inArray(s.documentosVehiculo.vehiculoId, autos), eq(s.documentosVehiculo.estado, "PENDIENTE"), eq(s.tiposDocumento.obligatorio, true)))
          .groupBy(s.documentosVehiculo.vehiculoId)
      : [],
  ]);
  return ops.map((o) => {
    const p = pagos.filter((x) => x.operacionId === o.op.id);
    const total = totalOperacion(o.op.precioVenta, gastos.filter((g) => g.operacionId === o.op.id));
    const abierta = ABIERTAS.includes(o.op.estado);
    const pendientes = {
      estadoOperacion: o.op.estado,
      faltaCubrir: abierta ? cobertura(total, p).faltante : 0,
      aCobrar: r2(
        abierta
          ? p.filter((x) => x.estado === "PENDIENTE" && x.tipo !== "PERMUTA").reduce((a, x) => a + x.importe, 0)
          : cuentas.filter((c) => c.operacionId === o.op.id).reduce((a, c) => a + c.saldo, 0),
      ),
      papelesFaltantes: papeles.find((x) => x.vehiculoId === o.auto.id)?.n ?? 0,
      estadoAuto: o.auto.estado,
    };
    return {
      ...o,
      numero: numeroOperacion(o.op.id),
      cuando: o.op.entregaProgramada!,
      total,
      falta: o.op.estado === "ENTREGADA" ? [] : pendientesParaEntregar(pendientes),
      alarma: alarmaEntrega(o.op.entregaProgramada, pendientes, hoy),
    };
  });
}
