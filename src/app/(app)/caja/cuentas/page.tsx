import Link from "next/link";
import { requerirUsuario } from "@/lib/auth";
import { vistaMoneda } from "@/lib/moneda";
import { listarCuentas, pendientesPorPagar, saldosActuales, ultimosCobrosYPagos } from "@/server/caja";
import { fecha, hoyIso } from "@/lib/formato";
import { NavCaja } from "../nav";
import { FormCuenta, FormLiquidarInversor, FormPagoCuenta } from "../formularios";
import { Ayuda } from "@/components/ui";
import { Icono } from "@/components/iconos-caja";
import { FormFiltros } from "@/components/filtros";
import { AutoEnLinea, CamposFiltroAuto, TdAuto, ThAuto } from "@/components/auto";
import { coincideAuto, hayFiltroAuto, leerFiltroAuto, opcionesAuto } from "@/domain/autos";

export const metadata = { title: "Cuentas pendientes · Colombia Automotores" };

const ORIGEN: Record<string, string> = {
  CREDITO_BANCARIO: "Crédito bancario",
  SALDO_COMPRA: "Saldo de compra",
  CONSIGNANTE: "Consignación",
  GASTO: "Gasto de auto",
  MANUAL: "Manual",
};

export default async function CuentasPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requerirUsuario();
  const { m } = await vistaMoneda();
  const filtro = leerFiltroAuto(await searchParams);
  const [cobrarTodas, pagarTodas, inversoresTodos, recientes, saldos] = await Promise.all([
    listarCuentas({ tipo: "A_COBRAR" }),
    listarCuentas({ tipo: "A_PAGAR" }),
    pendientesPorPagar(),
    ultimosCobrosYPagos(),
    saldosActuales(),
  ]);
  // Filtro por auto: las cuentas que no son de un auto (ej. una deuda del salón) solo se ven sin filtro.
  const aCobrar = cobrarTodas.filter((x) => coincideAuto(x.auto, filtro));
  const aPagarTodo = pagarTodas.filter((x) => coincideAuto(x.auto, filtro));
  // Los dueños de autos en consignación van aparte, como los inversores: esa plata ya está en la caja.
  const aConsignantes = aPagarTodo.filter((x) => x.c.origen === "CONSIGNANTE");
  const aPagar = aPagarTodo.filter((x) => x.c.origen !== "CONSIGNANTE");
  const inversores = inversoresTodos.filter((g) => coincideAuto(g.auto, filtro));
  const { marcas, modelos } = opcionesAuto([...[...cobrarTodas, ...pagarTodas].map((x) => x.auto), ...inversoresTodos.map((g) => g.auto)]);
  const totalInversores = inversores.reduce((a, g) => a + g.d.importe, 0);
  // K10/R3: lo de cada venta con cada inversor va junto (capital y ganancia, o capital menos su parte de la pérdida).
  const porVenta = [...Map.groupBy(inversores, (g) => `${g.d.liquidacionId}-${g.participe.id}`).values()].map((gs) => {
    const suma = (tipo: string) => gs.filter((g) => g.d.tipo === tipo).reduce((a, g) => a + g.d.importe, 0);
    const capital = suma("CAPITAL");
    const ganancia = suma("GANANCIA");
    // K10: saldo por dolarizar para atrás el capital de una venta que ya se había pagado.
    const difCambio = ganancia === 0 && capital !== 0 && capital === gs[0].diferenciaCambio;
    return { ...gs[0], capital, ganancia, difCambio };
  });
  const hoy = hoyIso();
  const total = (xs: typeof aCobrar) => xs.reduce((a, x) => a + x.c.saldo, 0);

  const Tabla = ({ filas, tipo }: { filas: typeof aCobrar; tipo: "A_COBRAR" | "A_PAGAR" }) =>
    filas.length === 0 ? (
      <p className="p-4 text-sm text-apagado">No hay cuentas {tipo === "A_COBRAR" ? "a cobrar" : "a pagar"}.</p>
    ) : (
      <div className="relative md:overflow-x-auto">
        <table className="tabla tabla-tarjetas">
          <thead>
            <tr>
              <th>{tipo === "A_COBRAR" ? "Nos debe" : "Le debemos a"}</th>
              <th>Origen</th>
              <ThAuto />
              <th>Detalle</th>
              <th>Vence</th>
              <th className="text-right">Saldo</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {filas.map(({ c, auto }) => (
              <tr key={c.id}>
                <td className="font-semibold max-md:order-1">{c.contraparte}</td>
                <td className="max-md:order-3 max-md:text-xs max-md:text-apagado">{ORIGEN[c.origen]}</td>
                <TdAuto auto={auto?.id ? auto : null} href={auto?.id ? `/stock/${auto.id}` : undefined} clase="max-md:order-3 max-md:text-xs" />
                <td className="max-w-xs whitespace-normal text-sm max-md:order-4 max-md:max-w-none max-md:basis-full">
                  {c.operacionId ? <Link href={`/ventas/${c.operacionId}`}>{c.notas}</Link> : c.notas}
                </td>
                <td data-etiqueta="Vence" className={`num max-md:order-3 max-md:text-xs ${c.vencimiento ? "" : "max-md:hidden"} ${c.vencimiento && c.vencimiento < hoy ? "font-semibold text-aviso-texto" : ""}`}>{fecha(c.vencimiento)}</td>
                <td className="num text-right max-md:order-2 max-md:ml-auto max-md:font-semibold">
                  {m(c.saldo)}
                  {c.saldo !== c.importe && <span className="block text-xs text-apagado">de {m(c.importe)}</span>}
                </td>
                <td className="max-md:order-5 max-md:basis-full">
                  <FormPagoCuenta id={c.id} saldo={c.saldo} tipo={c.tipo} deVenta={c.origen === "CREDITO_BANCARIO" || (c.origen === "MANUAL" && c.operacionId != null)} saldos={saldos} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );

  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-col gap-3">
        <h1 className="text-3xl font-bold">Cuentas pendientes</h1>
        <NavCaja actual="/caja/cuentas" />
        <p className="max-w-3xl text-suave max-md:hidden">
          Todo lo que todavía hay que cobrar o pagar, en un solo lugar: lo que nos deben (créditos que el banco no liquidó, saldos de clientes), lo que les
          debemos a terceros (vendedores, consignantes, proveedores) y lo que les debemos a los inversores por sus autos ya vendidos.
        </p>
      </header>

      <FormFiltros plegable className="tarjeta grid gap-3.5 p-4 sm:grid-cols-3">
        <CamposFiltroAuto valores={filtro} marcas={marcas} modelos={modelos} />
      </FormFiltros>
      {hayFiltroAuto(filtro) && <p className="-mt-2 text-sm text-apagado">Los totales de abajo son solo de los autos filtrados.</p>}

      <section aria-label="Resumen" className="grid gap-2 sm:grid-cols-2 sm:gap-4 xl:grid-cols-4">
        {[
          { t: "A cobrar", v: total(aCobrar), href: "#cobrar", tono: "ok" as const, pie: "Entra a la caja cuando se cobra", icono: "cuenta" as const },
          { t: "A pagar a inversores", v: totalInversores, href: "#inversores", tono: "aviso" as const, pie: "Ya está en la caja, pero es de ellos", icono: "inversor" as const },
          { t: "A pagar a consignantes", v: total(aConsignantes), href: "#consignantes", tono: "aviso" as const, pie: "Ya está en la caja, pero es de los dueños", icono: "persona" as const },
          { t: "A pagar a terceros", v: total(aPagar), href: "#terceros", tono: "aviso" as const, pie: "Sale de la caja cuando se paga", icono: "cuenta" as const },
        ].map((x) => (
          <a key={x.t} href={x.href} className="tarjeta flex flex-col gap-1.5 text-tinta no-underline transition-colors hover:border-tinta max-sm:flex-row max-sm:items-center max-sm:justify-between max-sm:py-3">
            <span className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-apagado">
              <span className={`inline-flex size-8 items-center justify-center rounded-lg ${x.tono === "ok" ? "bg-ok-fondo text-ok-texto" : "bg-aviso-fondo text-aviso-texto"}`}>
                <Icono nombre={x.icono} className="size-[18px]" />
              </span>
              {x.t}
            </span>
            <span className="num text-xl sm:text-3xl">{m(x.v)}</span>
            <span className="text-[13px] text-apagado max-sm:hidden">{x.pie}</span>
          </a>
        ))}
      </section>

      <section id="cobrar" className="tarjeta scroll-mt-4 p-0">
        <div className="flex flex-wrap items-baseline justify-between gap-2 p-4 pb-2">
          <h2 className="text-lg font-semibold">A cobrar</h2>
          <span className="num font-semibold text-ok-texto">{m(total(aCobrar))}</span>
        </div>
        <Tabla filas={aCobrar} tipo="A_COBRAR" />
      </section>

      <section id="inversores" className="tarjeta flex scroll-mt-4 flex-col p-0">
        <div className="flex flex-wrap items-baseline justify-between gap-2 p-4 pb-2">
          <h2 className="text-lg font-semibold">
            A pagar a inversores por autos vendidos
            <Ayuda>
              Al cerrar la venta de un auto de un inversor entra toda la plata a la caja, pero una parte es de él: lo que puso para comprarlo (su capital, que
              no es ganancia) y su parte de la ganancia. Hasta que se le paga, está en la caja pero no es del salón. La parte del salón no figura acá: queda
              directo en su caja (K5).
            </Ayuda>
          </h2>
          <span className="num font-semibold text-aviso-texto">{m(totalInversores)}</span>
        </div>
        {inversores.length === 0 && <p className="p-4 pt-0 text-sm text-apagado">No se les debe nada a los inversores.</p>}
        {porVenta.map((g) => (
          <div key={g.d.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-linea px-4 py-2.5 text-sm">
            <span className="flex min-w-48 items-center gap-2.5">
              <span className="inline-flex size-8 items-center justify-center rounded-full bg-aviso-fondo text-aviso-texto">
                <Icono nombre="inversor" className="size-4" />
              </span>
              <span>
                <b>{g.participe.nombre}</b>
                <span className="block text-apagado">
                  Venta{" "}
                  <Link href={`/ventas/${g.operacionId}`} className="num">
                    {g.numero}
                  </Link>{" "}
                  {g.fechaCierre && ` · cerrada el ${fecha(g.fechaCierre)}`}
                  <span className="mt-1 block text-tinta">
                    <AutoEnLinea auto={g.auto} anio />
                  </span>
                </span>
              </span>
            </span>
            <span className="flex flex-col items-end gap-1.5">
              {/* El desglose: qué se le debe por esta venta y cuánto plata cambia de manos. */}
              <span className="grid grid-cols-[auto_auto] gap-x-4 text-right text-xs text-apagado">
                {g.capital !== 0 && (
                  <>
                    <span>{g.difCambio ? "Diferencia de cambio del capital" : g.capital > 0 ? "Capital que puso" : "Se llevó en usados de más"}</span>
                    <span className="num">{m(g.capital)}</span>
                  </>
                )}
                {g.ganancia !== 0 && (
                  <>
                    <span>{g.ganancia > 0 ? "Su ganancia" : "Su mitad de la pérdida"}</span>
                    <span className={`num ${g.ganancia < 0 ? "text-aviso-texto" : ""}`}>{m(g.ganancia)}</span>
                  </>
                )}
              </span>
              <span className={`num font-semibold ${g.capital + g.ganancia < 0 ? "text-ok-texto" : ""}`}>
                {g.capital + g.ganancia < 0 ? `Nos devuelve ${m(-(g.capital + g.ganancia))}` : `Se le paga ${m(g.capital + g.ganancia)}`}
              </span>
              <FormLiquidarInversor liquidacionId={g.d.liquidacionId} participeId={g.participe.id} nombre={g.participe.nombre} capital={g.capital} ganancia={g.ganancia} saldos={saldos} />
            </span>
          </div>
        ))}
      </section>

      <section id="consignantes" className="tarjeta scroll-mt-4 p-0">
        <div className="flex flex-wrap items-baseline justify-between gap-2 p-4 pb-2">
          <h2 className="text-lg font-semibold">
            A pagar a consignantes por autos vendidos
            <Ayuda>
              Al vender un auto en consignación entra todo el precio a la caja, pero lo que pidió el dueño es de él. Lo que se sacó arriba es del salón.
              Ver todos los consignados en <Link href="/patrimonio/consignaciones">Patrimonio → Consignaciones</Link>.
            </Ayuda>
          </h2>
          <span className="num font-semibold text-aviso-texto">{m(total(aConsignantes))}</span>
        </div>
        <Tabla filas={aConsignantes} tipo="A_PAGAR" />
      </section>

      <section id="terceros" className="tarjeta scroll-mt-4 p-0">
        <div className="flex flex-wrap items-baseline justify-between gap-2 p-4 pb-2">
          <h2 className="text-lg font-semibold">A pagar a terceros</h2>
          <span className="num font-semibold text-aviso-texto">{m(total(aPagar))}</span>
        </div>
        <Tabla filas={aPagar} tipo="A_PAGAR" />
      </section>

      {recientes.length > 0 && (
        <section className="tarjeta flex flex-col p-0">
          <h2 className="p-4 pb-1 text-lg font-semibold">Últimos cobros y pagos</h2>
          <p className="px-4 pb-2 text-sm text-apagado">Lo que ya se marcó como cobrado o pagado. De cada uno se puede volver a sacar el comprobante.</p>
          <div className="relative md:overflow-x-auto">
            <table className="tabla tabla-tarjetas">
              <thead>
                <tr>
                  <th>Fecha</th>
                  <th>Tipo</th>
                  <th>Concepto</th>
                  <ThAuto />
                  <th>Medio</th>
                  <th className="text-right">Importe</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {recientes.map(({ m: x, auto }) => (
                  <tr key={x.id} className={x.anulado ? "text-apagado line-through" : ""}>
                    <td className="num max-md:order-3 max-md:text-xs max-md:text-apagado">{fecha(x.fecha)}</td>
                    <td className="max-md:order-1">
                      <span className={`chip ${x.sentido === "INGRESO" ? "bg-ok-fondo text-ok-texto" : "bg-aviso-fondo text-aviso-texto"}`}>{x.sentido === "INGRESO" ? "Cobrado" : "Pagado"}</span>
                    </td>
                    <td className="max-w-xs whitespace-normal text-sm max-md:order-3 max-md:max-w-none max-md:basis-full">
                      <Link href={`/caja/movimiento/${x.id}`}>{x.concepto}</Link>
                    </td>
                    <TdAuto auto={auto?.id ? auto : null} href={auto?.id ? `/stock/${auto.id}` : undefined} clase="max-md:order-4 max-md:text-xs" />
                    <td className="max-md:order-4 max-md:text-xs max-md:text-apagado">{x.medio === "EFECTIVO" ? "Efectivo" : "Banco"}</td>
                    <td className="num text-right max-md:order-2 max-md:ml-auto max-md:font-semibold">{m(x.importe)}</td>
                    <td className="max-md:order-4 max-md:ml-auto">
                      <a href={`/caja/movimiento/${x.id}/comprobante`} target="_blank" rel="noreferrer" className="whitespace-nowrap text-sm font-semibold">
                        PDF
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <details className="tarjeta">
        <summary className="cursor-pointer text-lg font-semibold">+ Registrar deuda o crédito con un tercero</summary>
        <p className="mb-3 mt-1 text-sm text-apagado">Para cargar lo que hoy está anotado aparte (por ejemplo, lo que se le debe a Arias).</p>
        <FormCuenta />
      </details>
    </div>
  );
}
