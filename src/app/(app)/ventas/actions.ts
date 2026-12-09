"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requerirUsuario } from "@/lib/auth";
import { ejecutar } from "@/lib/acciones";
import { entero, ErrorValidacion, fechaIso, importe, importeRequerido, opcion, requerido, texto, type Resultado } from "@/lib/form";
import { normalizarDominio } from "@/domain/importar";
import { hoyIso } from "@/lib/formato";
import { desdeArgentina } from "@/domain/entregas";
import * as svc from "@/server/ventas";

const MEDIOS = ["EFECTIVO", "BANCO"] as const;

function revalidar(id: number) {
  revalidatePath(`/ventas/${id}`);
  revalidatePath("/ventas");
  revalidatePath("/stock");
  revalidatePath("/caja");
  revalidatePath("/ventas/entregas");
  revalidatePath("/");
}

/** R6 (excepción) + V7: corrige la compra del auto de una venta cerrada y rehace su reparto. */
export async function corregirCompraAccion(id: number, vehiculoId: number, _: Resultado, fd: FormData): Promise<Resultado> {
  const u = await requerirUsuario();
  const r = await ejecutar(async () => {
    await svc.corregirCompraVendido(u.id, vehiculoId, {
      monedaCompra: opcion(fd, "monedaCompra", ["ARS", "USD"] as const, "ARS"),
      valorCompra: importeRequerido(fd, "valorCompra", "Valor de compra"),
      tcIngreso: importeRequerido(fd, "tcIngreso", "Dólar blue fijado"),
    });
    return "Compra corregida: se rehízo el reparto de la venta.";
  });
  revalidar(id);
  revalidatePath(`/stock/${vehiculoId}`);
  revalidatePath("/patrimonio", "layout");
  revalidatePath("/caja", "layout");
  return r;
}

export async function crearVentaAccion(_: Resultado, fd: FormData): Promise<Resultado> {
  const u = await requerirUsuario();
  let id = 0;
  const r = await ejecutar(async () => {
    id = await svc.crearOperacion(u.id, {
      contactoId: Number(requerido(fd, "contactoId", "Cliente")),
      vehiculoId: Number(requerido(fd, "vehiculoId", "Auto")),
      precioVenta: importeRequerido(fd, "precioVenta", "Precio de venta"),
      observaciones: texto(fd, "observaciones"),
    });
  });
  if (!r.ok) return r;
  revalidatePath("/ventas");
  redirect(`/ventas/${id}`);
}

export async function precioAccion(id: number, _: Resultado, fd: FormData): Promise<Resultado> {
  const u = await requerirUsuario();
  const r = await ejecutar(async () => {
    await svc.cambiarPrecio(u.id, id, importeRequerido(fd, "precioVenta", "Precio"), texto(fd, "observaciones"));
    return "Guardado.";
  });
  revalidar(id);
  return r;
}

export async function pagoAccion(id: number, _: Resultado, fd: FormData): Promise<Resultado> {
  const u = await requerirUsuario();
  const r = await ejecutar(async () => {
    const tipo = opcion(fd, "tipo", ["SENIA", "EFECTIVO", "TRANSFERENCIA", "CREDITO", "CHEQUE", "OTRO"] as const);
    await svc.agregarPago(u.id, id, {
      tipo,
      importe: importeRequerido(fd, "importe", "Importe"),
      fecha: fechaIso(fd, "fecha") ?? hoyIso(),
      medio: opcion(fd, "medio", MEDIOS, "EFECTIVO"),
      banco: texto(fd, "banco"),
      vence: fechaIso(fd, "vence"),
      cobradoAhora: fd.get("cobradoAhora") !== "NO",
      // T7: los datos del papel, para que quede en Tesorería.
      cheque:
        tipo === "CHEQUE"
          ? {
              numero: texto(fd, "chequeNumero"),
              librador: texto(fd, "chequeLibrador"),
              libradorCuit: texto(fd, "chequeLibradorCuit"),
              fechaEmision: fechaIso(fd, "chequeFechaEmision"),
              fechaPago: requerido(fd, "chequeFechaPago", "Fecha de pago del cheque"),
            }
          : null,
    });
    if (tipo === "SENIA") return "Seña registrada: el auto quedó reservado.";
    return tipo === "CHEQUE" ? "Cheque registrado: queda en Tesorería hasta que acredite." : "Pago registrado.";
  });
  revalidar(id);
  return r;
}

export async function permutaAccion(id: number, _: Resultado, fd: FormData): Promise<Resultado> {
  const u = await requerirUsuario();
  const r = await ejecutar(async () => {
    const anio = entero(fd, "anio");
    if (!anio || anio < 1950 || anio > 2100) throw new ErrorValidacion("Año inválido");
    await svc.tomarUsado(u.id, id, {
      dominio: normalizarDominio(fd.get("dominio")),
      chasis: null,
      marca: requerido(fd, "marca", "Marca"),
      modelo: requerido(fd, "modelo", "Modelo"),
      version: texto(fd, "version"),
      anio,
      km: entero(fd, "km"),
      color: texto(fd, "color"),
      combustible: null,
      transmision: null,
      participeId: Number(requerido(fd, "participeId", "Quién financia")),
      ingresadoPor: null,
      fechaIngreso: hoyIso(),
      monedaCompra: opcion(fd, "monedaCompra", ["ARS", "USD"] as const, "ARS"),
      valorCompra: importeRequerido(fd, "valorCompra", "Valor de toma"),
      tcIngreso: importeRequerido(fd, "tcIngreso", "Dólar blue"),
      ubicacion: "SALON",
      observaciones: texto(fd, "observaciones"),
    });
    return "Usado tomado: quedó en stock como \"por ingresar\" para cargarle papeles y peritaje.";
  });
  revalidar(id);
  return r;
}

export async function quitarPagoAccion(id: number, pagoId: number): Promise<Resultado> {
  const u = await requerirUsuario();
  const r = await ejecutar(() => svc.quitarPago(u.id, id, pagoId));
  revalidar(id);
  return r;
}

export async function corregirUsadoAccion(id: number, vehiculoId: number, _: Resultado, fd: FormData): Promise<Resultado> {
  const u = await requerirUsuario();
  const r = await ejecutar(async () => {
    await svc.corregirUsadoTomado(u.id, id, vehiculoId, {
      monedaCompra: opcion(fd, "monedaCompra", ["ARS", "USD"] as const, "ARS"),
      valorCompra: importeRequerido(fd, "valorCompra", "Valor de toma"),
      tcIngreso: importeRequerido(fd, "tcIngreso", "Dólar blue fijado"),
    });
    return "Valor de toma corregido.";
  });
  revalidar(id);
  revalidatePath(`/stock/${vehiculoId}`);
  revalidatePath("/patrimonio", "layout");
  revalidatePath("/caja", "layout");
  return r;
}

export async function cerrarAccion(id: number, _: Resultado, fd: FormData): Promise<Resultado> {
  const u = await requerirUsuario();
  const r = await ejecutar(async () => {
    await svc.cerrarOperacion(u.id, id, importe(fd, "tcVenta"));
    return "Venta cerrada.";
  });
  revalidar(id);
  return r;
}

export async function entregarAccion(id: number, _: Resultado, fd: FormData): Promise<Resultado> {
  const u = await requerirUsuario();
  const r = await ejecutar(async () => {
    const f = fechaIso(fd, "fecha") ?? hoyIso();
    const h = texto(fd, "hora") ?? "12:00";
    if (!/^\d{2}:\d{2}$/.test(h)) throw new ErrorValidacion("Hora inválida");
    await svc.entregarOperacion(u.id, id, desdeArgentina(f, h));
    return "Entrega registrada.";
  });
  revalidar(id);
  return r;
}

export async function caerAccion(id: number, _: Resultado, fd: FormData): Promise<Resultado> {
  const u = await requerirUsuario();
  const r = await ejecutar(async () => {
    await svc.caerOperacion(u.id, id, requerido(fd, "motivo", "Motivo"), opcion(fd, "sena", ["DEVOLVER", "RETENER"] as const, "DEVOLVER"), opcion(fd, "medio", MEDIOS, "EFECTIVO"));
    return "Operación dada de baja.";
  });
  revalidar(id);
  return r;
}

export async function cobrarAccion(id: number, pagoId: number, _: Resultado, fd: FormData): Promise<Resultado> {
  const u = await requerirUsuario();
  const r = await ejecutar(async () => {
    await svc.cobrarPagoPendiente(u.id, id, pagoId, opcion(fd, "medio", MEDIOS, "EFECTIVO"));
    return "Cobrado.";
  });
  revalidar(id);
  return r;
}

export async function gastoVentaAccion(id: number, _: Resultado, fd: FormData): Promise<Resultado> {
  const u = await requerirUsuario();
  const r = await ejecutar(async () => {
    await svc.agregarGastoVenta(u.id, id, requerido(fd, "concepto", "Concepto"), importeRequerido(fd, "importe", "Importe"));
    return "Gasto sumado al total.";
  });
  revalidar(id);
  return r;
}

export async function quitarGastoVentaAccion(id: number, gastoId: number): Promise<Resultado> {
  const u = await requerirUsuario();
  const r = await ejecutar(() => svc.quitarGastoVenta(u.id, id, gastoId));
  revalidar(id);
  return r;
}

export async function programarEntregaAccion(id: number, _: Resultado, fd: FormData): Promise<Resultado> {
  const u = await requerirUsuario();
  const r = await ejecutar(async () => {
    if (fd.get("quitar")) {
      await svc.programarEntrega(u.id, id, null, null);
      return "Entrega sin programar.";
    }
    const f = fechaIso(fd, "fecha");
    if (!f) throw new ErrorValidacion("Completá: Fecha de entrega");
    const h = texto(fd, "hora") ?? "12:00";
    if (!/^\d{2}:\d{2}$/.test(h)) throw new ErrorValidacion("Hora inválida");
    await svc.programarEntrega(u.id, id, desdeArgentina(f, h), texto(fd, "lugar"));
    return "Entrega programada. Te avisamos en el inicio 3 días antes.";
  });
  revalidar(id);
  return r;
}
