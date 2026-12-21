"use client";

import { useActionState, useRef, useState } from "react";
import { BotonConfirmar } from "@/components/dialogo";
import { InputMoneda, textoMoneda } from "@/components/input-moneda";
import { INICIAL, type Resultado } from "@/lib/form";
import { Bandera } from "@/components/banderas";
import { BotonEnviar, Mensaje, ErrorLinea } from "@/components/ui";
import { compraEnPesos } from "@/domain/negocio";
import { interpretarImporte } from "@/domain/importar";
import { hoyIso, pesos } from "@/lib/formato";
import * as a from "../actions";

function useFormReset(accion: (r: Resultado, fd: FormData) => Promise<Resultado>) {
  const form = useRef<HTMLFormElement>(null);
  const [r, enviar] = useActionState(async (prev: Resultado, fd: FormData) => {
    const res = await accion(prev, fd);
    if (res.ok) form.current?.reset();
    return res;
  }, INICIAL);
  return { form, r, enviar };
}

export function FormPago({ id, faltante, haySena }: { id: number; faltante: number; haySena: boolean }) {
  const { form, r, enviar } = useFormReset(a.pagoAccion.bind(null, id));
  const [tipo, setTipo] = useState(haySena ? "EFECTIVO" : "SENIA");
  const [cobrado, setCobrado] = useState("SI");
  return (
    <form action={enviar} ref={form} className="flex flex-col gap-3 rounded-lg bg-fondo p-3">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="campo">
          Forma de pago
          <select name="tipo" value={tipo} onChange={(e) => setTipo(e.target.value)}>
            <option value="SENIA">Seña</option>
            <option value="EFECTIVO">Efectivo</option>
            <option value="TRANSFERENCIA">Transferencia</option>
            <option value="CREDITO">Crédito bancario</option>
            <option value="CHEQUE">Cheque</option>
            <option value="OTRO">Otro</option>
          </select>
        </label>
        <label className="campo">
          Importe ($)
          <InputMoneda name="importe" placeholder={faltante > 0 ? `Falta ${pesos(faltante)}` : ""} required />
        </label>
        <label className="campo">
          Fecha
          <input type="date" name="fecha" defaultValue={hoyIso()} />
        </label>
        {tipo === "CREDITO" && (
          <label className="campo">
            Banco *
            <input name="banco" list="bancos" placeholder="Provincia, Patagonia…" required />
            <datalist id="bancos">
              <option value="Provincia" />
              <option value="Patagonia" />
              <option value="Nación" />
              <option value="Galicia" />
              <option value="Santander" />
            </datalist>
          </label>
        )}
        {tipo === "CHEQUE" && (
          <>
            <label className="campo">
              Banco
              <input name="banco" list="bancos" placeholder="Nación, Provincia…" />
              <datalist id="bancos">
                <option value="Provincia" />
                <option value="Nación" />
                <option value="Galicia" />
                <option value="Santander" />
              </datalist>
            </label>
            <label className="campo">
              Paga el *
              <input type="date" name="chequeFechaPago" required />
            </label>
            <label className="campo">
              N° de cheque
              <input name="chequeNumero" placeholder="00123456" />
            </label>
            <label className="campo">
              Librador (quién lo firma)
              <input name="chequeLibrador" placeholder="Si no es el comprador" />
            </label>
            <label className="campo">
              CUIT del librador
              <input name="chequeLibradorCuit" placeholder="30-12345678-9" />
            </label>
            <label className="campo">
              Fecha de emisión
              <input type="date" name="chequeFechaEmision" />
            </label>
          </>
        )}
        {tipo === "SENIA" && (
          <label className="campo">
            Reserva hasta
            <input type="date" name="vence" defaultValue={hoyIso(new Date(Date.now() + 7 * 86_400_000))} />
          </label>
        )}
        {(tipo === "EFECTIVO" || tipo === "OTRO") && (
          <label className="campo">
            Medio
            <select name="medio" defaultValue="EFECTIVO">
              <option value="EFECTIVO">Efectivo</option>
              <option value="BANCO">Banco</option>
            </select>
          </label>
        )}
        {tipo === "SENIA" && (
          <label className="campo">
            Medio
            <select name="medio" defaultValue="EFECTIVO">
              <option value="EFECTIVO">Efectivo</option>
              <option value="BANCO">Banco</option>
            </select>
          </label>
        )}
        {(tipo === "EFECTIVO" || tipo === "TRANSFERENCIA" || tipo === "OTRO") && (
          <label className="campo">
            ¿Ya se cobró?
            <select name="cobradoAhora" value={cobrado} onChange={(e) => setCobrado(e.target.value)}>
              <option value="SI">Sí, entra a caja ahora</option>
              <option value="NO">No, se cobra después</option>
            </select>
          </label>
        )}
      </div>
      {tipo === "SENIA" && <p className="text-sm text-suave">La seña entra a caja y deja el auto reservado.</p>}
      {tipo === "CREDITO" && <p className="text-sm text-suave">El crédito no entra a caja: queda a cobrar hasta que el banco liquide.</p>}
      <div className="flex items-center justify-between gap-3">
        <Mensaje r={r} />
        <BotonEnviar className="btn-primario ml-auto">Agregar</BotonEnviar>
      </div>
    </form>
  );
}

export function FormPermuta({
  id,
  participes,
  financistaDefecto,
  tcSugerido,
  usado,
}: {
  id: number;
  participes: { id: number; nombre: string; tipo: string }[];
  financistaDefecto: number;
  tcSugerido: number | null;
  /** El usado que el cliente dijo que entrega, cargado en su ficha. Viene precompletado. */
  usado?: { marca: string | null; modelo: string | null; anio: number | null; detalle: string | null };
}) {
  const { form, r, enviar } = useFormReset(a.permutaAccion.bind(null, id));
  const [moneda, setMoneda] = useState<"ARS" | "USD">("ARS");
  const [valor, setValor] = useState("");
  const [tc, setTc] = useState(textoMoneda(tcSugerido));
  const nV = interpretarImporte(valor) ?? 0;
  const nT = interpretarImporte(tc) ?? 0;
  const conv = nV > 0 && nT > 0 ? compraEnPesos(nV, moneda, nT) : null;
  return (
    <form action={enviar} ref={form} className="flex flex-col gap-3 rounded-lg bg-fondo p-3">
      {(usado?.marca || usado?.modelo || usado?.anio) && (
        <p className="text-xs text-apagado">
          Precompletado con el usado que figura en la ficha del cliente
          {usado.detalle ? ` (${usado.detalle})` : ""}. Si no es ese, cambialo.
        </p>
      )}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="campo">
          Patente
          <input name="dominio" autoCapitalize="characters" />
        </label>
        <label className="campo">
          Marca *
          <input name="marca" defaultValue={usado?.marca ?? ""} required />
        </label>
        <label className="campo">
          Modelo *
          <input name="modelo" defaultValue={usado?.modelo ?? ""} required />
        </label>
        <label className="campo">
          Versión
          <input name="version" />
        </label>
        <label className="campo">
          Año *
          <input name="anio" inputMode="numeric" defaultValue={usado?.anio ?? ""} required />
        </label>
        <label className="campo">
          Km
          <InputMoneda name="km" />
        </label>
        <label className="campo">
          Color
          <input name="color" />
        </label>
        <label className="campo">
          Quién financia
          <select name="participeId" defaultValue={financistaDefecto}>
            {participes.map((p) => (
              <option key={p.id} value={p.id}>
                {p.nombre}
              </option>
            ))}
          </select>
          <span className="text-xs font-normal text-apagado">
            Si el usado queda a nombre del inversor dueño del auto que se vende, se le devuelve la diferencia entre los dos autos más su ganancia (K12).
          </span>
        </label>
        <label className="campo">
          Moneda
          <span className="flex items-center gap-2">
            <Bandera moneda={moneda} />
            <select name="monedaCompra" value={moneda} onChange={(e) => setMoneda(e.target.value as "ARS" | "USD")}>
              <option value="ARS">ARS</option>
              <option value="USD">USD</option>
            </select>
          </span>
        </label>
        <label className="campo">
          Valor de toma *
          <InputMoneda name="valorCompra" value={valor} onChange={setValor} required />
        </label>
        <label className="campo">
          Dólar blue fijado *
          <InputMoneda name="tcIngreso" value={tc} onChange={setTc} required />
        </label>
        <label className="campo">
          Observaciones
          <input name="observaciones" />
        </label>
      </div>
      {conv && <p className="text-sm text-suave">Cubre {pesos(conv.ars)} del precio. El usado queda en stock como &quot;por ingresar&quot; hasta tener papeles y peritaje.</p>}
      <div className="flex items-center justify-between gap-3">
        <Mensaje r={r} />
        <BotonEnviar className="btn-primario ml-auto">Tomar usado</BotonEnviar>
      </div>
    </form>
  );
}

export function FormPrecio({ id, precio, observaciones }: { id: number; precio: number; observaciones: string | null }) {
  const [r, enviar] = useActionState(a.precioAccion.bind(null, id), INICIAL);
  return (
    <form action={enviar} className="flex flex-wrap items-end gap-3">
      <label className="campo">
        Precio de venta ($)
        <InputMoneda name="precioVenta" defaultValue={precio} required />
      </label>
      <label className="campo min-w-48 flex-1">
        Observaciones
        <input name="observaciones" defaultValue={observaciones ?? ""} />
      </label>
      <BotonEnviar className="btn-secundario">Guardar</BotonEnviar>
      <Mensaje r={r} />
    </form>
  );
}

export function FormCerrar({ id, tcSugerido, faltantes }: { id: number; tcSugerido: number | null; faltantes: string[] }) {
  const [r, enviar] = useActionState(a.cerrarAccion.bind(null, id), INICIAL);
  return (
    <form action={enviar} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-3">
        <label className="campo">
          Dólar blue de hoy
          <InputMoneda name="tcVenta" defaultValue={tcSugerido} />
        </label>
        {faltantes.length > 0 ? (
          <button type="button" className="btn-primario" disabled title="Primero completá lo que falta (abajo)">
            Cerrar venta
          </button>
        ) : (
          <BotonConfirmar
            pendiente="Cerrando…"
            titulo="¿Cerrar la venta?"
            detalle={
              <>
                <p>Se congela la liquidación: la ganancia y el reparto ya no cambian, aunque después aparezcan gastos.</p>
                <p>El auto pasa a vendido y lo que falte cobrar queda en Cuentas pendientes. No se puede deshacer.</p>
              </>
            }
          >
            Cerrar venta
          </BotonConfirmar>
        )}
      </div>
      {faltantes.length > 0 && (
        <ul className="list-disc pl-5 text-sm text-aviso-texto">
          {faltantes.map((f) => (
            <li key={f}>{f}</li>
          ))}
        </ul>
      )}
      <Mensaje r={r} />
    </form>
  );
}

export function FormEntregar({ id, aCobrar }: { id: number; aCobrar: number }) {
  const [r, enviar] = useActionState(a.entregarAccion.bind(null, id), INICIAL);
  const ahora = new Date();
  return (
    <form action={enviar} className="flex flex-col gap-3">
      {aCobrar > 0 && <p className="text-sm text-aviso-texto">Todavía quedan {pesos(aCobrar)} a cobrar. Se puede entregar igual.</p>}
      <div className="flex flex-wrap items-end gap-3">
        <label className="campo">
          Fecha de entrega
          <input type="date" name="fecha" defaultValue={hoyIso()} />
        </label>
        <label className="campo">
          Hora
          <input type="time" name="hora" defaultValue={`${String(ahora.getHours()).padStart(2, "0")}:${String(ahora.getMinutes()).padStart(2, "0")}`} />
        </label>
        <BotonConfirmar
          titulo="¿Registrar la entrega?"
          detalle="Desde la fecha y hora indicadas, multas y patentes corren por cuenta del comprador. La operación queda entregada."
        >
          Registrar entrega
        </BotonConfirmar>
      </div>
      <p className="text-xs text-apagado">Desde esta fecha y hora, multas y patentes corren por cuenta del comprador.</p>
      <Mensaje r={r} />
    </form>
  );
}

/**
 * S3: dar de baja la venta. Dice antes de confirmar si la caja se mueve: solo sale plata si había
 * cobros (la seña, si se devuelve, y lo demás que ya entró).
 */
export function FormCaer({ id, sena: importeSena, otrosCobros, hayUsado }: { id: number; sena: number; otrosCobros: number; hayUsado: boolean }) {
  const [r, enviar] = useActionState(a.caerAccion.bind(null, id), INICIAL);
  const [sena, setSena] = useState("DEVOLVER");
  const haySena = importeSena > 0;
  const devolver = otrosCobros + (sena === "DEVOLVER" ? importeSena : 0);
  const efecto =
    devolver > 0
      ? `Se le devuelven ${pesos(devolver)} al cliente: sale de la caja.${haySena && sena === "RETENER" ? ` La seña (${pesos(importeSena)}) queda para el salón.` : ""}`
      : haySena
        ? `La seña (${pesos(importeSena)}) queda para el salón: la caja no se toca.`
        : "No hay nada cobrado: la caja no se toca.";
  return (
    <form action={enviar} className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="campo sm:col-span-3">
          Motivo *
          <input name="motivo" placeholder="Ej: no le aprobaron el crédito" required />
        </label>
        {haySena && (
          <label className="campo">
            La seña
            <select name="sena" value={sena} onChange={(e) => setSena(e.target.value)}>
              <option value="DEVOLVER">Se devuelve</option>
              <option value="RETENER">Queda para el salón</option>
            </select>
          </label>
        )}
        {devolver > 0 && (
          <label className="campo">
            Devolver por
            <select name="medio" defaultValue="EFECTIVO">
              <option value="EFECTIVO">Efectivo</option>
              <option value="BANCO">Banco</option>
            </select>
          </label>
        )}
      </div>
      <p className="text-sm font-semibold">{efecto}</p>
      <p className="text-xs text-apagado">
        El auto vuelve a estar disponible{hayUsado ? " y el usado tomado se da de baja" : ""}. Si otra venta ya lo vendió, el auto no se toca.
      </p>
      <Mensaje r={r} />
      <div>
        <BotonConfirmar
          peligro
          className="btn border border-aviso-texto text-aviso-texto hover:bg-aviso-fondo"
          titulo="¿Dar de baja la operación?"
          detalle={`${efecto} El auto vuelve a disponible${hayUsado ? " y el usado tomado se da de baja" : ""}. No se puede deshacer.`}
          confirmar="Dar de baja"
        >
          Dar de baja la operación
        </BotonConfirmar>
      </div>
    </form>
  );
}

export function FormCobrar({ id, pagoId, tipo }: { id: number; pagoId: number; tipo: string }) {
  const [r, enviar] = useActionState(a.cobrarAccion.bind(null, id, pagoId), INICIAL);
  if (r.ok) return <span className="chip bg-ok-fondo text-ok-texto">Cobrado</span>;
  return (
    <form action={enviar} className="flex flex-wrap items-center gap-2">
      {tipo !== "CREDITO" && tipo !== "TRANSFERENCIA" && (
        <select name="medio" aria-label="Medio de cobro" defaultValue="EFECTIVO" className="min-h-11 rounded-lg border border-campo-borde px-2 text-sm">
          <option value="EFECTIVO">Efectivo</option>
          <option value="BANCO">Banco</option>
        </select>
      )}
      <BotonEnviar className="btn-secundario" pendiente="…">
        {tipo === "CREDITO" ? "El banco liquidó" : "Cobrar"}
      </BotonEnviar>
      <ErrorLinea r={r} className="text-xs text-aviso-texto" />
    </form>
  );
}

/** Grilla de gastos de venta: se suman al total que paga el cliente, no al costo del auto. */
export function FormGastoVenta({ id, conceptos }: { id: number; conceptos: readonly string[] }) {
  const { form, r, enviar } = useFormReset(a.gastoVentaAccion.bind(null, id));
  return (
    <form action={enviar} ref={form} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-end gap-2">
        <label className="campo min-w-52 flex-1">
          Concepto
          <input name="concepto" list={`conceptos-${id}`} placeholder="Elegí o escribí" required />
          <datalist id={`conceptos-${id}`}>
            {conceptos.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </label>
        <label className="campo w-40">
          Importe ($)
          <InputMoneda name="importe" required />
        </label>
        <BotonEnviar className="btn-secundario" pendiente="Sumando…">
          Sumar gasto
        </BotonEnviar>
      </div>
      <Mensaje r={r} />
    </form>
  );
}

/** Fecha, hora y lugar de entrega comprometidos. Montar con key: React 19 resetea el form. */
export function FormProgramarEntrega({ id, fecha, hora, lugar }: { id: number; fecha: string | null; hora: string | null; lugar: string | null }) {
  const [r, enviar] = useActionState(a.programarEntregaAccion.bind(null, id), INICIAL);
  return (
    <form action={enviar} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-3">
        <label className="campo">
          Fecha
          <input type="date" name="fecha" defaultValue={fecha ?? ""} min={fecha ? undefined : hoyIso()} />
        </label>
        <label className="campo">
          Hora
          <input type="time" name="hora" defaultValue={hora ?? "11:00"} />
        </label>
        <label className="campo min-w-48 flex-1">
          Lugar
          <input name="lugar" defaultValue={lugar ?? ""} placeholder="Salón, domicilio del cliente…" />
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <BotonEnviar className="btn-secundario">{fecha ? "Cambiar entrega" : "Programar entrega"}</BotonEnviar>
        {fecha && (
          <button name="quitar" value="1" className="min-h-11 px-2 text-sm text-apagado underline hover:text-aviso-texto">
            Quitar fecha
          </button>
        )}
        <Mensaje r={r} />
      </div>
    </form>
  );
}

export function FormCorregirCompra({ id, vehiculoId, moneda, valor, tc }: { id: number; vehiculoId: number; moneda: "USD" | "ARS"; valor: number; tc: number }) {
  const [r, enviar] = useActionState(a.corregirCompraAccion.bind(null, id, vehiculoId), INICIAL);
  const [monedaSel, setMoneda] = useState(moneda);
  return (
    <details className="mt-3 border-t border-linea pt-3">
      <summary className="cursor-pointer text-sm font-medium">Editar</summary>
      <form action={enviar} className="mt-3 flex flex-col gap-3">
        <p className="text-sm text-apagado">
          Si el valor de compra o el dólar fijado se cargaron mal, corregilos acá: se rehace el reparto de esta venta y lo que se le debe al
          inversor o al consignante. Si ya se le pagó, primero anulá ese pago en Caja.
        </p>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="campo">
            Moneda
            <select name="monedaCompra" value={monedaSel} onChange={(e) => setMoneda(e.target.value as "USD" | "ARS")}>
              <option value="USD">USD</option>
              <option value="ARS">ARS</option>
            </select>
          </label>
          <label className="campo">
            Valor de compra ({monedaSel === "USD" ? "USD" : "$"}) *
            <InputMoneda name="valorCompra" defaultValue={valor} required />
          </label>
          <label className="campo">
            Dólar blue fijado *
            <InputMoneda name="tcIngreso" defaultValue={tc} required />
          </label>
        </div>
        <div className="flex items-center justify-between gap-3">
          <Mensaje r={r} />
          <BotonConfirmar
            className="btn-secundario ml-auto"
            titulo="¿Editar la compra?"
            detalle="Cambia el costo del auto y se rehace el reparto de su venta: la ganancia y lo que se le debe al inversor o al consignante. Queda en el historial."
            confirmar="Editar"
          >
            Editar
          </BotonConfirmar>
        </div>
      </form>
    </details>
  );
}

/** HU-4.4 + K12: corrige el valor de toma de un usado recibido en esta venta, mientras sigue en stock. */
export function FormCorregirUsado({
  id, vehiculoId, auto, moneda, valor, tc, tomado,
}: { id: number; vehiculoId: number; auto: string; moneda: "USD" | "ARS"; valor: number; tc: number; tomado: number }) {
  const [r, enviar] = useActionState(a.corregirUsadoAccion.bind(null, id, vehiculoId), INICIAL);
  const [monedaSel, setMoneda] = useState(moneda);
  return (
    <details className="border-t border-linea pt-3">
      <summary className="cursor-pointer text-sm font-medium">Editar el valor del {auto}</summary>
      <form action={enviar} className="mt-3 flex flex-col gap-3">
        <p className="text-sm text-apagado">
          Se tomó por {pesos(tomado)}: es lo que se le reconoció al cliente. Si cambiás el importe, la diferencia queda como cuenta con el cliente y, si el
          usado es del inversor, se ajusta lo que se le devuelve en plata. Si solo cambiás la moneda o el dólar con el mismo importe en pesos, no cambia nada
          más.
        </p>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="campo">
            Moneda
            <select name="monedaCompra" value={monedaSel} onChange={(e) => setMoneda(e.target.value as "USD" | "ARS")}>
              <option value="USD">USD</option>
              <option value="ARS">ARS</option>
            </select>
          </label>
          <label className="campo">
            Valor de toma ({monedaSel === "USD" ? "USD" : "$"}) *
            <InputMoneda name="valorCompra" defaultValue={valor} required />
          </label>
          <label className="campo">
            Dólar blue fijado *
            <InputMoneda name="tcIngreso" defaultValue={tc} required />
          </label>
        </div>
        <div className="flex items-center justify-between gap-3">
          <Mensaje r={r} />
          <BotonConfirmar
            className="btn-secundario ml-auto"
            titulo={`¿Editar el valor del ${auto}?`}
            detalle="Cambia lo que se le reconoció al cliente por el usado. Si cambia el importe, queda la diferencia como cuenta con el cliente y se ajusta el capital del inversor. Queda en el historial."
            confirmar="Editar"
          >
            Editar
          </BotonConfirmar>
        </div>
      </form>
    </details>
  );
}
