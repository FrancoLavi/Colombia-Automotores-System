import { describe, it, expect } from "vitest";
import { costoTotal, precioSugerido, compraEnPesos, compraDolarizada, conDiferenciaCambio, liquidar, deudasPorVenta, reliquidarPorCompra, cambiosDeDistribucion, margenUsd, cobertura, patrimonio, diasEnStock } from "./negocio";

describe("costo y precio", () => {
  it("suma compra y gastos, sin los extraordinarios", () => {
    expect(costoTotal(10_000_000, [
      { importe: 600_000, extraordinario: false },
      { importe: 400_000, extraordinario: false },
      { importe: 90_000, extraordinario: true },
    ])).toBe(11_000_000);
  });

  it("precio sugerido = costo + 15 % + ajuste", () => {
    expect(precioSugerido(11_000_000)).toBe(12_650_000);
    expect(precioSugerido(11_000_000, 250_000)).toBe(12_900_000);
  });

  it("convierte compra en USD con el blue fijado", () => {
    // Logan del Excel: USD 8.910 a 1.515
    expect(compraEnPesos(8_910, "USD", 1_515)).toEqual({ ars: 13_498_650, usd: 8_910 });
    expect(compraEnPesos(15_000_000, "ARS", 1_500)).toEqual({ ars: 15_000_000, usd: 10_000 });
    expect(() => compraEnPesos(1, "USD", 0)).toThrow();
  });
});

describe("reparto (R3/R4)", () => {
  it("inversor: ganancia ≥ 15 % → 7,5 % al inversor, resto al salón", () => {
    const l = liquidar({ costo: 11_000_000, precio: 12_900_000, financista: "INVERSOR", tipoIngreso: "COMPRA" });
    expect(l.regla).toBe("INVERSOR_BASE");
    expect(l.parteInversor).toBe(825_000);
    expect(l.parteSalon).toBe(1_075_000);
    expect(l.sobreprecio).toBe(250_000);
  });

  it("caso del Excel (Gol 2017): costo 13,5 M, venta 16 M", () => {
    const l = liquidar({ costo: 13_500_000, precio: 16_000_000, financista: "INVERSOR", tipoIngreso: "PERMUTA" });
    expect(l.parteInversor).toBe(1_012_500);
    expect(l.parteSalon).toBe(1_487_500);
    expect(l.parteInversor + l.parteSalon).toBe(l.ganancia);
  });

  it("inversor: ganancia < 15 % → mitad y mitad (ejemplo de los socios: 10 M → 10,5 M)", () => {
    const l = liquidar({ costo: 10_000_000, precio: 10_500_000, financista: "INVERSOR", tipoIngreso: "COMPRA" });
    expect(l.regla).toBe("INVERSOR_MITADES");
    expect(l.parteInversor).toBe(250_000);
    expect(l.parteSalon).toBe(250_000);
  });

  it("venta con pérdida → mitad y mitad de la pérdida", () => {
    const l = liquidar({ costo: 10_000_000, precio: 9_600_000, financista: "INVERSOR", tipoIngreso: "COMPRA" });
    expect(l.parteInversor).toBe(-200_000);
    expect(l.parteSalon).toBe(-200_000);
  });

  it("financia el salón → 100 % salón", () => {
    const l = liquidar({ costo: 21_470_000, precio: 24_000_000, financista: "SALON", tipoIngreso: "COMPRA" });
    expect(l.regla).toBe("SALON_TOTAL");
    expect(l.parteSalon).toBe(2_530_000);
    expect(l.parteInversor).toBe(0);
  });

  it("consignación → 100 % salón aunque figure un inversor", () => {
    const l = liquidar({ costo: 8_000_000, precio: 9_000_000, financista: "INVERSOR", tipoIngreso: "CONSIGNACION" });
    expect(l.parteSalon).toBe(1_000_000);
    expect(l.parteInversor).toBe(0);
  });
});

describe("margen en USD (R5)", () => {
  it("alerta cuando baja al 10 %", () => {
    const ok = margenUsd(12_650_000, 11_000_000, 1_500, 1_500);
    expect(ok.margen).toBeCloseTo(0.15, 5);
    expect(ok.alerta).toBe(false);
    const subio = margenUsd(12_650_000, 11_000_000, 1_500, 1_570);
    expect(subio.margen).toBeLessThanOrEqual(0.1);
    expect(subio.alerta).toBe(true);
  });
});

describe("cobertura de la venta (S5)", () => {
  it("separa caja, a cobrar y permuta; ignora señas devueltas", () => {
    const c = cobertura(10_000_000, [
      { tipo: "SENIA", importe: 300_000, estado: "COBRADO" },
      { tipo: "EFECTIVO", importe: 2_700_000, estado: "PENDIENTE" },
      { tipo: "CREDITO", importe: 3_000_000, estado: "PENDIENTE" },
      { tipo: "PERMUTA", importe: 4_000_000, estado: "PENDIENTE" },
      { tipo: "SENIA", importe: 100_000, estado: "DEVUELTA" },
    ]);
    // El efectivo que todavía no se cobró no está en la caja: va a cobrar, como el crédito.
    expect(c).toEqual({ caja: 300_000, aCobrar: 5_700_000, permuta: 4_000_000, cubierto: 10_000_000, faltante: 0, completo: true });
  });
});

describe("patrimonio y días", () => {
  it("patrimonio = caja + stock + a cobrar − a pagar", () => {
    expect(patrimonio({ caja: 36_780_000, stockAlCosto: 368_000_000, aCobrar: 9_000_000, aPagar: 1_780_000 })).toBe(412_000_000);
  });
  it("días en stock desde la fecha de disponible", () => {
    expect(diasEnStock("2026-09-01", "2026-09-06", new Date(2026, 9, 14))).toBe(38);
    expect(diasEnStock("2026-10-14", null, new Date(2026, 9, 14))).toBe(0);
  });
});

describe("devolución del capital al inversor (K10)", () => {
  // Auto de Juan: compró en 10.000.000 y el salón le puso 500.000 de gastos.
  const costo = 10_500_000;
  const capitalInversor = 10_000_000;

  it("le devuelve lo que puso más su parte de la ganancia", () => {
    const l = liquidar({ costo, precio: 13_000_000, financista: "INVERSOR", tipoIngreso: "COMPRA" });
    expect(l.regla).toBe("INVERSOR_BASE");
    expect(deudasPorVenta(l, { financista: "INVERSOR", capitalInversor })).toEqual([
      { tipo: "CAPITAL", destino: "INVERSOR", importe: 10_000_000 },
      { tipo: "GANANCIA", destino: "INVERSOR", importe: 787_500 },
      { tipo: "GANANCIA", destino: "SALON", importe: 1_712_500 },
    ]);
  });

  it("no le devuelve los gastos: esos los puso el salón y los recupera en su parte", () => {
    const l = liquidar({ costo, precio: 13_000_000, financista: "INVERSOR", tipoIngreso: "COMPRA" });
    const deudas = deudasPorVenta(l, { financista: "INVERSOR", capitalInversor });
    const alInversor = deudas.filter((d) => d.destino === "INVERSOR").reduce((a, d) => a + d.importe, 0);
    const alSalon = deudas.filter((d) => d.destino === "SALON").reduce((a, d) => a + d.importe, 0);
    // Lo cobrado alcanza para pagarle al inversor, al salón y reponer los gastos.
    expect(alInversor + alSalon + 500_000).toBe(13_000_000);
  });

  it("con pérdida cobra el capital menos su mitad (R4)", () => {
    const l = liquidar({ costo, precio: 9_500_000, financista: "INVERSOR", tipoIngreso: "COMPRA" });
    expect(l.regla).toBe("INVERSOR_MITADES");
    expect(deudasPorVenta(l, { financista: "INVERSOR", capitalInversor })).toEqual([
      { tipo: "CAPITAL", destino: "INVERSOR", importe: 10_000_000 },
      { tipo: "GANANCIA", destino: "INVERSOR", importe: -500_000 },
      { tipo: "GANANCIA", destino: "SALON", importe: -500_000 },
    ]);
  });

  it("si financia el salón no hay capital que devolver: toda la ganancia es suya", () => {
    const l = liquidar({ costo, precio: 13_000_000, financista: "SALON", tipoIngreso: "COMPRA" });
    expect(deudasPorVenta(l, { financista: "SALON", capitalInversor: 0 })).toEqual([
      { tipo: "GANANCIA", destino: "SALON", importe: 2_500_000 },
    ]);
  });

  it("si la venta no dejó nada, no deja deudas", () => {
    const l = liquidar({ costo, precio: costo, financista: "SALON", tipoIngreso: "COMPRA" });
    expect(deudasPorVenta(l, { financista: "SALON", capitalInversor: 0 })).toEqual([]);
  });
});

describe("el usado que se lleva el inversor va a cuenta de su capital (K12)", () => {
  // El caso que trajo el cliente: Amarok de Mariano, compra 31,3 M y 500.000 de gastos del salón.
  // Se vende en 34 M y se toma un Cruze de 16,5 M que queda a nombre de Mariano.
  const capitalInversor = 31_300_000;
  const costo = 31_800_000;
  const l = liquidar({ costo, precio: 34_000_000, financista: "INVERSOR", tipoIngreso: "COMPRA" });
  const usado = 16_500_000;

  it("le devuelve el capital menos el valor de toma del usado", () => {
    expect(deudasPorVenta(l, { financista: "INVERSOR", capitalInversor, capitalReinvertido: usado })).toEqual([
      { tipo: "CAPITAL", destino: "INVERSOR", importe: 14_800_000 },
      { tipo: "GANANCIA", destino: "INVERSOR", importe: l.parteInversor },
      { tipo: "GANANCIA", destino: "SALON", importe: l.parteSalon },
    ]);
  });

  it("entre el auto y la plata, el inversor recupera justo lo que había puesto", () => {
    const deudas = deudasPorVenta(l, { financista: "INVERSOR", capitalInversor, capitalReinvertido: usado });
    const capital = deudas.find((d) => d.tipo === "CAPITAL")!.importe;
    expect(capital + usado).toBe(capitalInversor);
  });

  it("al salón le queda su parte de la ganancia y nada más", () => {
    const deudas = deudasPorVenta(l, { financista: "INVERSOR", capitalInversor, capitalReinvertido: usado });
    const aPagar = deudas.filter((d) => d.destino === "INVERSOR").reduce((a, d) => a + d.importe, 0);
    // De los 34 M, 16,5 M entraron como auto: por caja entran 17,5 M. El salón puso 500.000 de gastos.
    const enPlata = 34_000_000 - usado;
    expect(enPlata - aPagar - 500_000).toBe(l.parteSalon);
  });

  it("si el usado queda a nombre del salón, el capital se devuelve completo", () => {
    // El salón se queda el auto, así que la plata del inversor sale toda de la caja.
    expect(deudasPorVenta(l, { financista: "INVERSOR", capitalInversor, capitalReinvertido: 0 })[0]).toEqual({
      tipo: "CAPITAL",
      destino: "INVERSOR",
      importe: capitalInversor,
    });
  });

  it("si el usado vale más que el capital, la diferencia la reintegra", () => {
    const deudas = deudasPorVenta(l, { financista: "INVERSOR", capitalInversor, capitalReinvertido: 35_000_000 });
    expect(deudas.find((d) => d.tipo === "CAPITAL")).toEqual({ tipo: "CAPITAL", destino: "INVERSOR", importe: -3_700_000 });
  });
});

describe("corregir la compra de un auto ya vendido (R6, V7)", () => {
  // USD 10.000 cargados con el blue de hoy ($ 1.555) cuando el auto se compró con el de hace un año ($ 1.000).
  const mal = liquidar({ costo: 15_550_000, precio: 12_000_000, financista: "INVERSOR", tipoIngreso: "COMPRA" });

  it("rehace el reparto con el valor de compra correcto, mismo precio y margen", () => {
    const bien = reliquidarPorCompra(mal, { valorAnterior: 15_550_000, valorNuevo: 10_000_000, financista: "INVERSOR", tipoIngreso: "COMPRA" });
    expect(mal.regla).toBe("INVERSOR_MITADES");
    expect(bien).toMatchObject({ regla: "INVERSOR_BASE", costo: 10_000_000, precio: 12_000_000, ganancia: 2_000_000, gananciaBase: 1_500_000, parteInversor: 750_000, parteSalon: 1_250_000 });
  });

  it("mantiene los gastos que ya estaban en el costo y el margen de ese momento", () => {
    const conGastos = liquidar({ costo: 10_500_000, precio: 12_000_000, financista: "INVERSOR", tipoIngreso: "COMPRA", margen: 0.2 });
    const bien = reliquidarPorCompra(conGastos, { valorAnterior: 10_000_000, valorNuevo: 9_000_000, financista: "INVERSOR", tipoIngreso: "COMPRA" });
    expect(bien.costo).toBe(9_500_000);
    expect(bien.gananciaBase).toBe(1_900_000);
  });

  it("ajusta lo que se le debe al inversor si todavía no se le pagó", () => {
    const antes = deudasPorVenta(mal, { financista: "INVERSOR", capitalInversor: 15_550_000 });
    const existentes = antes.map((d, i) => ({ id: i + 1, ...d, pagada: false }));
    const bien = reliquidarPorCompra(mal, { valorAnterior: 15_550_000, valorNuevo: 10_000_000, financista: "INVERSOR", tipoIngreso: "COMPRA" });
    const { cambios, bloqueadas } = cambiosDeDistribucion(existentes, deudasPorVenta(bien, { financista: "INVERSOR", capitalInversor: 10_000_000 }));
    expect(bloqueadas).toEqual([]);
    expect(cambios).toEqual([
      { accion: "MODIFICAR", id: 1, importe: 10_000_000 },
      { accion: "MODIFICAR", id: 2, importe: 750_000 },
      { accion: "MODIFICAR", id: 3, importe: 1_250_000 },
    ]);
  });

  it("no toca lo que ya se le pagó al inversor: lo devuelve como bloqueado", () => {
    const existentes = [
      { id: 1, tipo: "CAPITAL" as const, destino: "INVERSOR" as const, importe: 15_550_000, pagada: true },
      { id: 2, tipo: "GANANCIA" as const, destino: "SALON" as const, importe: -1_775_000, pagada: false },
    ];
    const { cambios, bloqueadas } = cambiosDeDistribucion(existentes, [
      { tipo: "CAPITAL", destino: "INVERSOR", importe: 10_000_000 },
      { tipo: "GANANCIA", destino: "INVERSOR", importe: 750_000 },
      { tipo: "GANANCIA", destino: "SALON", importe: 1_250_000 },
    ]);
    expect(bloqueadas.map((b) => b.id)).toEqual([1]);
    expect(cambios).toEqual([
      { accion: "MODIFICAR", id: 2, importe: 1_250_000 },
      { accion: "AGREGAR", tipo: "GANANCIA", destino: "INVERSOR", importe: 750_000 },
    ]);
  });

  it("quita lo que pasa a cero y no cambia lo que da igual", () => {
    const { cambios } = cambiosDeDistribucion(
      [
        { id: 1, tipo: "CAPITAL", destino: "INVERSOR", importe: 10_000_000, pagada: false },
        { id: 2, tipo: "GANANCIA", destino: "INVERSOR", importe: -100_000, pagada: false },
      ],
      [{ tipo: "CAPITAL", destino: "INVERSOR", importe: 10_000_000 }],
    );
    expect(cambios).toEqual([{ accion: "QUITAR", id: 2 }]);
  });
});

describe("el capital del inversor se devuelve dolarizado (K10)", () => {
  // V-0026: compra USD 13.505 al dólar 1.555, vendida en $ 27.600.000 con el dólar a 1.660.
  const compra = 21_000_275;

  it("los pesos de la compra se pasan a dólares al dólar de la compra y vuelven al dólar del cierre", () => {
    expect(compraDolarizada(compra, 1_555, 1_660)).toBe(22_418_300);
    // Comprado en pesos: igual, se dolariza.
    expect(compraDolarizada(10_000_000, 1_000, 1_200)).toBe(12_000_000);
    // Si el dólar bajó, recibe menos pesos.
    expect(compraDolarizada(10_000_000, 1_000, 900)).toBe(9_000_000);
  });

  it("si la venta sigue llegando al 15 %, la diferencia de cambio sale de la parte del salón", () => {
    const l = liquidar({ costo: compra, precio: 27_600_000, financista: "INVERSOR", tipoIngreso: "COMPRA", margen: 0.15 });
    const d = conDiferenciaCambio(l, compraDolarizada(compra, 1_555, 1_660) - compra);
    expect(d.parteInversor).toBe(1_575_020.63); // 7,5 % del costo al dólar de la compra
    expect(d.diferenciaCambio).toBe(1_418_025);
    expect(d.parteSalon).toBe(3_606_679.37);
    expect(d.ganancia).toBe(5_181_700);
    // Todo cierra con el precio: capital dolarizado + lo del inversor + lo del salón.
    const capital = 22_418_300;
    expect(Math.round((capital + d.parteInversor + d.parteSalon) * 100) / 100).toBe(27_600_000);
    const deudas = deudasPorVenta(d, { financista: "INVERSOR", capitalInversor: capital });
    expect(deudas).toEqual([
      { tipo: "CAPITAL", destino: "INVERSOR", importe: 22_418_300 },
      { tipo: "GANANCIA", destino: "INVERSOR", importe: 1_575_020.63 },
      { tipo: "GANANCIA", destino: "SALON", importe: 3_606_679.37 },
    ]);
  });

  it("con el dólar más bajo, el salón se queda con la diferencia", () => {
    const l = liquidar({ costo: 10_000_000, precio: 12_000_000, financista: "INVERSOR", tipoIngreso: "COMPRA", margen: 0.15 });
    const d = conDiferenciaCambio(l, compraDolarizada(10_000_000, 1_000, 900) - 10_000_000);
    expect(d.diferenciaCambio).toBe(-1_000_000);
    expect(d.parteInversor).toBe(750_000);
    expect(d.parteSalon).toBe(2_250_000);
  });
  it("si con la diferencia de cambio la ganancia no llega al 15 %, se reparte mitad y mitad", () => {
    // USD 16.399 comprados a 1.555 y vendido por $ 30.000.000 con el dólar a 1.705.
    const compra = 25_500_445;
    const l = liquidar({ costo: compra, precio: 30_000_000, financista: "INVERSOR", tipoIngreso: "COMPRA", margen: 0.15 });
    expect(l.regla).toBe("INVERSOR_BASE"); // en pesos de la compra sí llegaba
    const d = conDiferenciaCambio(l, compraDolarizada(compra, 1_555, 1_705) - compra);
    expect(d.diferenciaCambio).toBe(2_459_850);
    expect(d.ganancia).toBe(2_039_705);
    expect(d.regla).toBe("INVERSOR_MITADES");
    expect(d.parteInversor).toBe(1_019_852.5);
    expect(d.parteSalon).toBe(1_019_852.5);
    // Todo cierra con el precio.
    expect(Math.round((compra + d.diferenciaCambio! + d.parteInversor + d.parteSalon) * 100) / 100).toBe(30_000_000);
  });

  it("si con el dólar más bajo la ganancia pasa a llegar al 15 %, el inversor cobra su 7,5 %", () => {
    const l = liquidar({ costo: 10_000_000, precio: 11_000_000, financista: "INVERSOR", tipoIngreso: "COMPRA", margen: 0.15 });
    expect(l.regla).toBe("INVERSOR_MITADES");
    const d = conDiferenciaCambio(l, compraDolarizada(10_000_000, 1_000, 900) - 10_000_000);
    expect(d.ganancia).toBe(2_000_000);
    expect(d.regla).toBe("INVERSOR_BASE");
    expect(d.parteInversor).toBe(750_000);
    expect(d.parteSalon).toBe(1_250_000);
  });
});
