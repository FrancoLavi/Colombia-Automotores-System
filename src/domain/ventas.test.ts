import { describe, it, expect } from "vitest";
import { ajusteValorDeToma, faltantesParaCerrar, numeroOperacion, seCobraAlRegistrar, validarPagoNuevo } from "./ventas";

describe("operación de venta", () => {
  it("numera las operaciones", () => {
    expect(numeroOperacion(42)).toBe("V-0042");
  });

  it("no deja cargar pagos por encima del precio", () => {
    const pagos = [{ tipo: "SENIA" as const, importe: 300_000, estado: "COBRADO" as const }];
    expect(validarPagoNuevo(10_000_000, pagos, 9_700_000)).toBeNull();
    expect(validarPagoNuevo(10_000_000, pagos, 9_800_000)).toMatch(/Supera el precio/);
    expect(validarPagoNuevo(10_000_000, pagos, 0)).toMatch(/mayor a cero/);
  });

  it("las señas devueltas no cuentan para la cobertura", () => {
    const pagos = [{ tipo: "SENIA" as const, importe: 300_000, estado: "DEVUELTA" as const }];
    expect(validarPagoNuevo(10_000_000, pagos, 10_000_000)).toBeNull();
  });

  it("se cierra solo con el 100 % cubierto y el auto disponible o reservado", () => {
    const completo = [
      { tipo: "SENIA" as const, importe: 300_000, estado: "COBRADO" as const },
      { tipo: "CREDITO" as const, importe: 5_700_000, estado: "PENDIENTE" as const },
      { tipo: "PERMUTA" as const, importe: 4_000_000, estado: "PENDIENTE" as const },
    ];
    expect(faltantesParaCerrar("SENIADA", 10_000_000, completo, "RESERVADO")).toEqual([]);
    expect(faltantesParaCerrar("PREVENTA", 10_000_000, completo.slice(0, 2), "DISPONIBLE")).toEqual(["Faltan cubrir $ 4.000.000"]);
    expect(faltantesParaCerrar("CERRADA", 10_000_000, completo, "VENDIDO")).toHaveLength(2);
  });

  it("qué pagos entran a caja al registrarlos", () => {
    expect(seCobraAlRegistrar("SENIA", false)).toBe(true);
    expect(seCobraAlRegistrar("EFECTIVO", true)).toBe(true);
    expect(seCobraAlRegistrar("EFECTIVO", false)).toBe(false);
    expect(seCobraAlRegistrar("CREDITO", true)).toBe(false);
    expect(seCobraAlRegistrar("PERMUTA", true)).toBe(false);
  });
});

describe("corregir el valor de toma de un usado (HU-4.4, K12)", () => {
  it("el mismo valor no cambia nada: solo se corrige cómo está expresado", () => {
    expect(ajusteValorDeToma({ anterior: 11_000_000, nuevo: 11_000_000, aCuentaDelInversor: true })).toEqual({ diferencia: 0, cliente: null, capitalInversor: 0 });
  });
  it("en dólares, menos de medio dólar de diferencia es el mismo valor redondeado", () => {
    // USD 7.074 al dólar 1.555 = 11.000.070: el mismo auto de 11 M redondeado a dólares enteros.
    expect(ajusteValorDeToma({ anterior: 11_000_000, nuevo: 11_000_070, aCuentaDelInversor: true, tolerancia: 1_555 / 2 }).diferencia).toBe(0);
    expect(ajusteValorDeToma({ anterior: 11_000_000, nuevo: 11_001_555, aCuentaDelInversor: true, tolerancia: 1_555 / 2 }).diferencia).toBe(1_555);
  });
  it("si valía más, le debemos la diferencia al cliente y el inversor cobra menos en plata", () => {
    expect(ajusteValorDeToma({ anterior: 11_000_000, nuevo: 11_700_624, aCuentaDelInversor: true })).toEqual({
      diferencia: 700_624, cliente: { tipo: "A_PAGAR", importe: 700_624 }, capitalInversor: -700_624,
    });
  });
  it("si valía menos, el cliente nos debe; con el usado del salón, el inversor no cambia", () => {
    expect(ajusteValorDeToma({ anterior: 11_000_000, nuevo: 10_500_000, aCuentaDelInversor: false })).toEqual({
      diferencia: -500_000, cliente: { tipo: "A_COBRAR", importe: 500_000 }, capitalInversor: 0,
    });
  });
});
