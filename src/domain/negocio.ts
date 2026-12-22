// Reglas de negocio puras (sin base de datos). Ver docs/MVP.md, sección 1.

export type TipoParticipe = "SALON" | "INVERSOR";
export type TipoIngreso = "COMPRA" | "PERMUTA" | "CONSIGNACION";

export const MARGEN_BASE = 0.15;
export const UMBRAL_MARGEN_USD = 0.1;

/** Redondea a centavos. */
export const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export interface GastoCosto {
  importe: number;
  extraordinario: boolean;
}

/** R1: costo = valor de compra (o monto pactado en consignación) + gastos no extraordinarios. */
export function costoTotal(valorCompraArs: number, gastos: GastoCosto[]): number {
  return r2(valorCompraArs + gastos.filter((g) => !g.extraordinario).reduce((s, g) => s + g.importe, 0));
}

/** R2: precio sugerido = costo × (1 + margen) + ajuste. */
export function precioSugerido(costo: number, ajuste = 0, margen = MARGEN_BASE): number {
  return r2(costo * (1 + margen) + ajuste);
}

/** V8: convierte el precio de compra cargado en USD a pesos con el TC fijado. */
export function compraEnPesos(valor: number, moneda: "ARS" | "USD", tcIngreso: number): { ars: number; usd: number } {
  if (tcIngreso <= 0) throw new Error("El tipo de cambio debe ser mayor a cero");
  return moneda === "USD" ? { ars: r2(valor * tcIngreso), usd: r2(valor) } : { ars: r2(valor), usd: r2(valor / tcIngreso) };
}

export interface Liquidacion {
  regla: "INVERSOR_BASE" | "INVERSOR_MITADES" | "SALON_TOTAL";
  costo: number;
  precio: number;
  ganancia: number;
  gananciaBase: number;
  sobreprecio: number;
  parteInversor: number;
  parteSalon: number;
  /**
   * K10: lo que de más (o de menos, si es negativo) se le devuelve al inversor por devolverle el
   * capital dolarizado al dólar del cierre. Ya está restado de `ganancia`, y el reparto (R3) se hace
   * sobre esa ganancia que queda: si no llega al 15 % del costo, la diferencia se reparte mitad y mitad.
   */
  diferenciaCambio?: number;
}

/**
 * R3/R4: reparto de la ganancia.
 * - Financia un inversor y G ≥ 15 % de C → inversor 7,5 % de C; salón el resto (incluye sobreprecio).
 * - Financia un inversor y G < 15 % de C (incluida pérdida) → mitad y mitad.
 * - Financia el salón o es consignación → 100 % salón.
 */
export function liquidar(input: {
  costo: number;
  precio: number;
  financista: TipoParticipe;
  tipoIngreso: TipoIngreso;
  margen?: number;
}): Liquidacion {
  const margen = input.margen ?? MARGEN_BASE;
  const costo = r2(input.costo);
  const precio = r2(input.precio);
  const ganancia = r2(precio - costo);
  const gananciaBase = r2(costo * margen);
  const sobreprecio = r2(Math.max(0, ganancia - gananciaBase));

  if (input.financista === "SALON" || input.tipoIngreso === "CONSIGNACION") {
    return { regla: "SALON_TOTAL", costo, precio, ganancia, gananciaBase, sobreprecio, parteInversor: 0, parteSalon: ganancia };
  }
  if (ganancia >= gananciaBase) {
    const parteInversor = r2(gananciaBase / 2);
    return { regla: "INVERSOR_BASE", costo, precio, ganancia, gananciaBase, sobreprecio, parteInversor, parteSalon: r2(ganancia - parteInversor) };
  }
  const parteInversor = r2(ganancia / 2);
  return { regla: "INVERSOR_MITADES", costo, precio, ganancia, gananciaBase, sobreprecio, parteInversor, parteSalon: r2(ganancia - parteInversor) };
}

/**
 * K10: el capital de la compra se le devuelve al inversor dolarizado: los pesos de la compra se
 * pasan a dólares al dólar de la compra y se devuelven al dólar del cierre de la venta. Vale igual si
 * el auto se compró en pesos o en dólares, y si el dólar bajó el inversor recibe menos pesos.
 */
export function compraDolarizada(valorCompraArs: number, tcIngreso: number, tcVenta: number): number {
  return r2((valorCompraArs / tcIngreso) * tcVenta);
}

/**
 * K10 + R3: aplica a la liquidación la diferencia de cambio del capital y rehace el reparto sobre la
 * ganancia que queda. Si sigue llegando al 15 % del costo, el inversor cobra su 7,5 % y la diferencia
 * sale de la parte del salón (de su sobreprecio). Si no llega, se reparte mitad y mitad, igual que
 * cualquier venta que no llega a la base: el salón no absorbe solo la diferencia.
 */
export function conDiferenciaCambio(l: Liquidacion, diferencia: number): Liquidacion {
  const d = r2(diferencia);
  const ganancia = r2(l.ganancia - d);
  if (l.regla === "SALON_TOTAL") return { ...l, diferenciaCambio: d, ganancia, parteSalon: ganancia };
  const llega = ganancia >= l.gananciaBase;
  const parteInversor = llega ? r2(l.gananciaBase / 2) : r2(ganancia / 2);
  return { ...l, regla: llega ? "INVERSOR_BASE" : "INVERSOR_MITADES", diferenciaCambio: d, ganancia, parteInversor, parteSalon: r2(ganancia - parteInversor) };
}

export interface DeudaVenta {
  /** CAPITAL: la plata que puso el inversor. GANANCIA: la parte del reparto (R3). */
  tipo: "CAPITAL" | "GANANCIA";
  destino: TipoParticipe;
  importe: number;
}

/**
 * K10: lo que queda por pagar al cerrar la venta.
 * Al inversor se le devuelve el capital que puso —el valor de compra del auto, sin los gastos,
 * que los puso el salón (K9)— además de su parte de la ganancia (R3). Si la venta dio pérdida,
 * su parte es negativa y la reintegra: cobra el capital menos su mitad de la pérdida.
 *
 * K12: si en esta venta se tomó un usado en parte de pago y quedó a nombre del inversor, ese
 * valor ya es capital suyo puesto en el auto nuevo: se descuenta de la devolución en plata. Sin
 * esto cobraría dos veces lo mismo —el auto y la plata— y el salón quedaría corto por el valor
 * de toma. Si el usado vale más que el capital que tenía puesto, la diferencia se la queda
 * debiendo al salón y la devolución sale negativa: la reintegra, igual que una pérdida.
 */
export function deudasPorVenta(
  l: Liquidacion,
  input: { financista: TipoParticipe; capitalInversor: number; capitalReinvertido?: number },
): DeudaVenta[] {
  const deudas: DeudaVenta[] = [];
  if (input.financista === "INVERSOR") {
    const capital = r2(input.capitalInversor - (input.capitalReinvertido ?? 0));
    if (capital !== 0) deudas.push({ tipo: "CAPITAL", destino: "INVERSOR", importe: capital });
    if (l.parteInversor !== 0) deudas.push({ tipo: "GANANCIA", destino: "INVERSOR", importe: l.parteInversor });
  }
  if (l.parteSalon !== 0) deudas.push({ tipo: "GANANCIA", destino: "SALON", importe: l.parteSalon });
  return deudas;
}

/**
 * R6 (excepción por error de carga): rehace la liquidación congelada cuando la compra del auto
 * estaba mal cargada —típicamente el dólar fijado (V7)—. Solo cambia el valor de compra: el precio,
 * los gastos que entraron al costo y el margen que valía al cerrar quedan como estaban.
 */
export function reliquidarPorCompra(
  l: Liquidacion,
  input: { valorAnterior: number; valorNuevo: number; financista: TipoParticipe; tipoIngreso: TipoIngreso },
): Liquidacion {
  // El margen no se guarda: se recupera de la liquidación (redondeado, son valores como 0,15).
  const margen = l.costo > 0 ? Math.round((l.gananciaBase / l.costo) * 10_000) / 10_000 : MARGEN_BASE;
  return liquidar({
    costo: r2(l.costo - input.valorAnterior + input.valorNuevo),
    precio: l.precio,
    financista: input.financista,
    tipoIngreso: input.tipoIngreso,
    margen,
  });
}

export interface DistribucionExistente {
  id: number;
  tipo: DeudaVenta["tipo"];
  destino: TipoParticipe;
  importe: number;
  /** Ya se le pagó al inversor (la del salón figura pagada siempre, K5: no cuenta). */
  pagada: boolean;
}

export type CambioDistribucion =
  | { accion: "MODIFICAR"; id: number; importe: number }
  | { accion: "AGREGAR"; tipo: DeudaVenta["tipo"]; destino: TipoParticipe; importe: number }
  | { accion: "QUITAR"; id: number };

/**
 * R6 + K16: qué cambia en lo que se le debe a cada uno al corregir una venta cerrada. Lo que ya se
 * le pagó al inversor no se toca: si cambiaría, vuelve en `bloqueadas` y hay que anular ese pago
 * en Caja primero (K16), para no dejar un pago hecho con números viejos.
 */
export function cambiosDeDistribucion(existentes: DistribucionExistente[], nuevas: DeudaVenta[]) {
  const cambios: CambioDistribucion[] = [];
  const bloqueadas: DistribucionExistente[] = [];
  const clave = (x: { tipo: string; destino: string }) => `${x.tipo}|${x.destino}`;
  const porClave = new Map(nuevas.map((n) => [clave(n), n]));
  for (const e of existentes) {
    const n = porClave.get(clave(e));
    porClave.delete(clave(e));
    const importe = n ? r2(n.importe) : 0;
    if (Math.abs(importe - e.importe) < 0.005) continue;
    if (e.pagada) {
      bloqueadas.push(e);
      continue;
    }
    cambios.push(importe === 0 ? { accion: "QUITAR", id: e.id } : { accion: "MODIFICAR", id: e.id, importe });
  }
  for (const n of porClave.values()) {
    if (r2(n.importe) !== 0) cambios.push({ accion: "AGREGAR", tipo: n.tipo, destino: n.destino, importe: r2(n.importe) });
  }
  return { cambios, bloqueadas };
}

/**
 * R5: margen en dólares (informativo). El costo en USD usa el TC fijado al ingreso (V7);
 * el precio se convierte con el blue de hoy (o el de la venta).
 */
export function margenUsd(precio: number, costo: number, tcIngreso: number, tcActual: number, umbral = UMBRAL_MARGEN_USD) {
  const costoUsd = r2(costo / tcIngreso);
  const ventaUsd = r2(precio / tcActual);
  const margen = costoUsd > 0 ? (ventaUsd - costoUsd) / costoUsd : 0;
  return { costoUsd, ventaUsd, gananciaUsd: r2(ventaUsd - costoUsd), margen, alerta: margen <= umbral };
}

export interface PagoCobertura {
  tipo: "SENIA" | "EFECTIVO" | "TRANSFERENCIA" | "CREDITO" | "CHEQUE" | "PERMUTA" | "OTRO";
  importe: number;
  estado: "PENDIENTE" | "COBRADO" | "DEVUELTA" | "RETENIDA";
}

/** S5: cuánto del precio está cubierto y cómo impacta (caja / a cobrar / stock). */
export function cobertura(precio: number, pagos: PagoCobertura[]) {
  const vigentes = pagos.filter((p) => p.estado !== "DEVUELTA" && p.estado !== "RETENIDA");
  const suma = (f: (p: PagoCobertura) => boolean) => r2(vigentes.filter(f).reduce((s, p) => s + p.importe, 0));
  const enPlata = (p: PagoCobertura) => p.tipo === "SENIA" || p.tipo === "EFECTIVO" || p.tipo === "TRANSFERENCIA" || p.tipo === "OTRO";
  // Un pago en plata que todavía no se cobró no está en la caja: cuenta como a cobrar, igual que un crédito.
  const caja = suma((p) => enPlata(p) && p.estado !== "PENDIENTE");
  // T7: un cheque tampoco está en la caja hasta que el banco lo acredita.
  const aCobrar = suma((p) => p.tipo === "CREDITO" || p.tipo === "CHEQUE" || (enPlata(p) && p.estado === "PENDIENTE"));
  const permuta = suma((p) => p.tipo === "PERMUTA");
  const cubierto = r2(caja + aCobrar + permuta);
  return { caja, aCobrar, permuta, cubierto, faltante: r2(precio - cubierto), completo: Math.abs(precio - cubierto) < 0.005 };
}

/** K3: patrimonio. */
export function patrimonio(input: { caja: number; stockAlCosto: number; aCobrar: number; aPagar: number }) {
  return r2(input.caja + input.stockAlCosto + input.aCobrar - input.aPagar);
}

/** Días en stock: desde que quedó disponible (o desde el ingreso). */
export function diasEnStock(fechaIngreso: string, fechaDisponible: string | null, hoy: Date = new Date()): number {
  const desde = new Date(`${fechaDisponible ?? fechaIngreso}T00:00:00`);
  const h = new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate());
  return Math.max(0, Math.round((h.getTime() - desde.getTime()) / 86_400_000));
}
