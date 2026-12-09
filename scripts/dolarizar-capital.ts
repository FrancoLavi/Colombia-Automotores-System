// K10 para atrás: lleva las ventas ya cerradas de autos de inversores al capital dolarizado al
// dólar del cierre (ver dolarizarCapitalVentasCerradas en src/server/capital-dolarizado.ts).
//
//   npm run db:dolarizar-capital              → simulación: muestra qué cambiaría y no toca nada
//   npm run db:dolarizar-capital -- --aplicar → lo aplica (en una sola transacción, auditado)
//
// Usa la base de DATABASE_URL o, sin ella, la PGlite local. Contra producción se corre a mano y por
// el session pooler (5432), igual que las migraciones. Se puede correr más de una vez.

export {}; // módulo propio: sin esto, su main() choca con el de los otros scripts

const aplicar = process.argv.includes("--aplicar");
const pesos = (n: number) => `$ ${n.toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

async function main() {
  const { db, schema: s } = await import("../src/db");
  const { and, asc, eq } = await import("drizzle-orm");
  const { dolarizarCapitalVentasCerradas } = await import("../src/server/capital-dolarizado");

  // El historial (T1) queda a nombre del primer administrador activo.
  const admin = await db.query.usuarios.findFirst({ where: and(eq(s.usuarios.rol, "ADMIN"), eq(s.usuarios.activo, true)), orderBy: asc(s.usuarios.id) });
  if (!admin) throw new Error("No hay ningún usuario administrador activo");

  console.log(`\nBase: ${process.env.DATABASE_URL ? "DATABASE_URL" : (process.env.PGLITE_DIR ?? "./.data/pglite")}`);
  console.log(aplicar ? "APLICANDO la corrección.\n" : "SIMULACIÓN: no se guarda nada. Para aplicarla, agregá --aplicar.\n");

  const r = await dolarizarCapitalVentasCerradas(admin.id, aplicar);
  if (!r.ajustes.length) {
    console.log("No hay ventas para corregir: todas tienen ya el capital dolarizado.");
  } else {
    console.table(
      r.ajustes.map((a) => ({
        venta: a.venta,
        patente: a.dominio,
        inversor: a.inversor,
        compra: pesos(a.compra),
        "dólar compra": a.tcIngreso,
        "dólar cierre": a.tcVenta,
        ajuste: pesos(a.ajuste),
        queda: a.como === "SALDO_NUEVO" ? (a.ajuste > 0 ? "se le paga" : "nos reintegra") : "se suma a lo pendiente",
      })),
    );
  }
  console.log(`A favor de inversores: ${pesos(r.aFavorInversores)}`);
  console.log(`A favor del salón:     ${pesos(r.aFavorSalon)}`);
  console.log(`Neto que sale del salón: ${pesos(r.neto)}`);
  console.log(`Caja del salón: ${pesos(r.cajaSalonAntes)} → ${pesos(r.cajaSalonDespues)}`);
  console.log(r.aplicado ? "\nListo: los saldos quedaron en Caja → Cuentas pendientes." : "\nNo se guardó nada.");
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
