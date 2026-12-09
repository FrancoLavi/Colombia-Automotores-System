// Reglas de la operación de venta. Ver docs/MVP.md (S2–S7).
import { cobertura, r2, type PagoCobertura } from "./negocio";

export type EstadoOperacion = "PREVENTA" | "SENIADA" | "CERRADA" | "ENTREGADA" | "CAIDA";
export type TipoPago = PagoCobertura["tipo"];

export const ETIQUETA_OPERACION: Record<EstadoOperacion, string> = {
  PREVENTA: "Preventa",
  SENIADA: "Señada",
  CERRADA: "Cerrada",
  ENTREGADA: "Entregada",
  CAIDA: "Caída",
};

export const ETIQUETA_PAGO: Record<TipoPago, string> = {
  SENIA: "Seña",
  EFECTIVO: "Efectivo",
  TRANSFERENCIA: "Transferencia",
  CREDITO: "Crédito bancario",
  CHEQUE: "Cheque",
  PERMUTA: "Usado en parte de pago",
  OTRO: "Otro",
};

export const ABIERTAS: EstadoOperacion[] = ["PREVENTA", "SENIADA"];

/** "V-0042" */
export const numeroOperacion = (id: number) => `V-${String(id).padStart(4, "0")}`;

/** Un pago nuevo no puede hacer que lo cubierto supere el precio. */
export function validarPagoNuevo(precio: number, pagos: PagoCobertura[], importe: number): string | null {
  if (!(importe > 0)) return "El importe debe ser mayor a cero";
  const { cubierto } = cobertura(precio, pagos);
  if (r2(cubierto + importe) > r2(precio) + 0.005) return `Supera el precio: faltan cubrir solo $ ${r2(precio - cubierto).toLocaleString("es-AR")}`;
  return null;
}

/** S5: motivos que impiden cerrar (vacío = se puede cerrar). */
export function faltantesParaCerrar(
  estado: EstadoOperacion,
  precio: number,
  pagos: PagoCobertura[],
  estadoVehiculo: string,
): string[] {
  const m: string[] = [];
  if (!ABIERTAS.includes(estado)) m.push(`La operación está ${ETIQUETA_OPERACION[estado].toLowerCase()}`);
  if (estadoVehiculo !== "DISPONIBLE" && estadoVehiculo !== "RESERVADO") m.push("El auto no está disponible para vender");
  const c = cobertura(precio, pagos);
  if (!c.completo) m.push(c.faltante > 0 ? `Faltan cubrir $ ${c.faltante.toLocaleString("es-AR")}` : "Los pagos superan el precio");
  return m;
}

/** Al registrar un pago antes del cierre: ¿entra a caja ya? */
export function seCobraAlRegistrar(tipo: TipoPago, cobradoAhora: boolean): boolean {
  if (tipo === "SENIA") return true;
  // T7: el cheque entra a la caja recién cuando el banco lo acredita, no al registrarlo.
  if (tipo === "PERMUTA" || tipo === "CREDITO" || tipo === "CHEQUE") return false;
  return cobradoAhora;
}

/** Gastos que se le suman al cliente sobre el precio del auto (no cambian el costo ni la ganancia). */
export const CONCEPTOS_GASTO_VENTA = [
  "Transferencia (formularios 08)",
  "Gestoría",
  "Sellado",
  "Informe de dominio",
  "Verificación policial",
  "Patentes adeudadas",
  "Flete",
  "Alistaje / lavado",
] as const;

/** Total de la operación = precio del auto + gastos de venta. Es lo que tiene que cubrir el cliente. */
export function totalOperacion(precio: number, gastos: { importe: number }[]): number {
  return r2(precio + gastos.reduce((a, g) => a + g.importe, 0));
}

export interface AjusteValorDeToma {
  /** Valor nuevo − valor que se le reconoció al cliente en la venta. */
  diferencia: number;
  /** HU-4.4: con el precio y lo que pagó fijos, el cliente entregó más (le debemos) o menos (nos debe). */
  cliente: { tipo: "A_PAGAR" | "A_COBRAR"; importe: number } | null;
  /** K12: si el usado quedó a cuenta del inversor, su capital en efectivo de esa venta cambia al revés. */
  capitalInversor: number;
}

/**
 * HU-4.4 + K12: corregir el valor de toma de un usado después de cerrar la venta. El valor del usado
 * es lo que se le reconoció al cliente, así que si cambia, cambia lo que el cliente cubrió: la
 * diferencia queda como cuenta con él. Si el usado quedó a nombre del inversor que financiaba el
 * auto vendido, es capital suyo puesto en el usado: lo que se le devuelve en plata se mueve al revés.
 * Así no aparece ni desaparece plata.
 *
 * Expresado en dólares, el valor redondeado a centavos (o a dólares enteros) no vuelve exacto a los
 * mismos pesos: una diferencia de menos de medio dólar (`tolerancia` = dólar ÷ 2) es el mismo valor.
 */
export function ajusteValorDeToma(a: { anterior: number; nuevo: number; aCuentaDelInversor: boolean; tolerancia?: number }): AjusteValorDeToma {
  const cruda = Math.round((a.nuevo - a.anterior) * 100) / 100;
  const diferencia = Math.abs(cruda) < (a.tolerancia ?? 0) ? 0 : cruda;
  return {
    diferencia,
    cliente: diferencia === 0 ? null : { tipo: diferencia > 0 ? "A_PAGAR" : "A_COBRAR", importe: Math.abs(diferencia) },
    capitalInversor: a.aCuentaDelInversor && diferencia !== 0 ? -diferencia : 0,
  };
}
