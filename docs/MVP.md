# MVP — Especificación funcional (v1)

Sistema de gestión para un salón de compra-venta de autos usados: **contactos, stock, ventas, caja, patrimonio y reparto de ganancias**. Lo usan 3 personas con el mismo rol (más, a futuro, inversores con acceso de consulta). Es web, responsive (se usa también desde el celular) y está en la nube.

Mockup de referencia: [`docs/mockup/index.html`](mockup/index.html).

---

## 1. Reglas de negocio confirmadas

### 1.1 Vehículos
| ID | Regla |
|---|---|
| V1 | El auto se identifica por **patente (dominio)**. Si no tiene (0 km), por chasis. |
| V2 | **Tipos de ingreso:** `COMPRA` (el salón o un inversor pone la plata), `PERMUTA` (entra como parte de pago de una venta) y `CONSIGNACION` (un particular deja el auto para que el salón lo venda **sin comprarlo**; el salón le hace una diferencia). |
| V3 | Al ingresar queda **POR_INGRESAR**. Pasa a **DISPONIBLE** solo con los papeles obligatorios recibidos y el **peritaje APTO**. Si el peritaje es NO_APTO, queda **RECHAZADO**. |
| V4 | **Papeles obligatorios:** título, formulario 08 firmado, cédula, informe de dominio, VTV, verificación policial y libre deuda de patentes y multas. VTV y verificación policial tienen **vencimiento**. Cada papel registra quién lo recibió y cuándo, y puede llevar un **comprobante adjunto** (opcional). |
| V9 | **Auto prendado:** se marca como tal y se registra el detalle de la prenda. Suma un papel obligatorio, **cancelación de prenda**, que solo se le pide a los prendados. Sin ese papel no pasa a DISPONIBLE. |
| V5 | **Estados:** POR_INGRESAR → DISPONIBLE → RESERVADO → VENDIDO → ENTREGADO, más RECHAZADO y BAJA. La **ubicación** (salón, chapista, alistaje, mecánico, otro) va aparte del estado. |
| V6 | Cada auto tiene un **financista**: un inversor o el propio salón. También se registra **"lo ingresó"**, la persona o empresa que trajo el negocio. Es un dato informativo y no cobra comisión. |
| V7 | **Tipo de cambio:** se usa siempre el **dólar blue**, que **se fija al ingresar el auto**. Ese valor vale para toda la operación, incluidos los gastos. Al vender se registra el blue del día: es la referencia del margen en dólares (R5) y, en los autos de un inversor, el dólar al que se le devuelve el capital (K10); sin él no se puede cerrar esa venta. El blue del día se trae solo de dolarapi.com y se puede cargar o corregir a mano; **un valor cargado a mano no se pisa**. **El dólar fijado es el del día de la compra, no el de la carga:** si un auto se carga con una fecha de ingreso pasada, el formulario propone el blue de esa fecha (histórico de argentinadatos.com) y avisa para que se revise. |
| V8 | El precio de compra puede cargarse en **USD o en $**. El sistema guarda los dos valores con el TC fijado. |

### 1.2 Costo, precio y reparto
Sea **C** el costo total en $, **P** el precio de venta y **G = P − C** la ganancia.

| ID | Regla |
|---|---|
| R1 | **Costo** = valor de compra + Σ gastos del auto. En consignación, valor de compra = **monto pactado con el dueño**. El **costo del peritaje** entra como un gasto más del auto. Cada gasto dice **quién lo paga** (R8). |
| R2 | **Precio sugerido** = C × 1,15 + ajuste comercial (±). Se publica en $ y no se actualiza con el dólar. |
| R3 | **Financiado por un inversor:** si G ≥ 15 % de C, el inversor cobra **7,5 % de C** y el salón cobra el resto (su 7,5 % más el sobreprecio). Si G < 15 % de C, incluida una venta con pérdida, **mitad y mitad**. Esto reparte **solo la ganancia**, y C y el 15 % no cambian con el dólar. El capital que puso el inversor se le devuelve aparte y dolarizado (K10): esa **diferencia de cambio se descuenta de G antes de repartir**. Si lo que queda sigue llegando al 15 % de C, el inversor cobra su 7,5 % y la diferencia sale de la parte del salón; si no llega, se reparte **mitad y mitad** lo que queda (ej.: costo $ 25.500.445, vendido a $ 30.000.000, diferencia de cambio $ 2.459.850 → quedan $ 2.039.705, menos del 15 %: $ 1.019.852,50 para cada uno). |
| R4 | **Financiado por el salón** o **consignación:** el salón se queda con el **100 %** de G. |
| R5 | La comparación en dólares (C en USD al TC fijado contra P en USD al blue de la venta) es **solo informativa**. **Alerta** cuando el margen en USD de un auto en stock baja a ≤ 10 %. |
| R6 | Al cerrar la venta, la **liquidación se congela**. Los gastos que aparezcan después son **gastos extraordinarios del salón** y no la modifican. **Única excepción, para corregir un error de carga:** en un auto vendido de un inversor o en consignación se puede **corregir la compra** (valor de compra y dólar fijado, V7) desde la ficha de la venta (cerrada o entregada). Se rehace la liquidación con el mismo precio, gastos y margen, y se ajusta lo que se le debe al inversor (K10) o al consignante (S7). Si ya se le pagó, primero se anula ese pago en Caja (K16). Queda en el historial del auto y de la venta (T1). Los autos del salón y los que entraron por permuta no se corrigen así: su compra ya movió la caja o es parte de otra venta. |
| R7 | **Gastos de venta** (transferencia, gestoría, sellado, flete…): se suman a **lo que paga el cliente**, no al costo del auto ni a la ganancia, así que **no entran en el reparto**. Al cerrar quedan como cuentas a pagar. |
| R8 | **Quién paga cada gasto del auto.** Al cargar un gasto se elige quién pone la plata: el **salón** (sale de su caja, o queda a pagar) o el **dueño del auto**: el **inversor** que lo financia o, en consignación, el **cliente que lo dejó**. El que paga el dueño **no pasa por la caja del salón** ni queda como deuda; suma al costo igual que cualquier gasto (R1), y **al vender se le devuelve**: al inversor junto con su capital (K10), al consignante junto con lo pactado (S7). Se ve en la ficha del auto ("Lo pagó …"), en la subcaja del inversor y en Consignaciones. Un auto del salón solo admite gastos del salón, y un gasto extraordinario es siempre del salón (R6). |

### 1.3 Venta
| ID | Regla |
|---|---|
| S1 | **Embudo:** DATO → PREVENTA (tiene una operación abierta) → CLIENTE (compró). |
| S2 | La operación pasa por PREVENTA → SEÑADA → CERRADA → ENTREGADA, o CAÍDA. |
| S3 | **Seña:** pone el auto en RESERVADO. Si la operación se cae, la seña se **devuelve** (egreso de caja) o **queda para el salón** (ingreso del salón, no se reparte). |
| S4 | **Formas de pago combinables:** efectivo, transferencia, crédito bancario (queda a cobrar hasta que el banco liquida), **cheque** (igual que el crédito: queda a cobrar hasta que acredita, y se administra desde Tesorería, T7) y usado en permuta (crea un auto nuevo POR_INGRESAR y **no pasa por caja**). |
| S5 | La operación se **cierra** cuando Σ formas de pago = **total de la operación** (precio del auto + gastos de venta, R7). Al cerrar se genera la liquidación y el reparto pendiente de pago. En el resumen de la venta, un pago en plata que todavía no se cobró cuenta como **a cobrar**, no como caja. |
| S6 | La **fecha y hora de entrega** define desde cuándo multas y patentes son del comprador. |
| S7 | **Consignación:** un cliente deja su auto y **pide un monto** (el pactado); todo lo que se venda arriba de eso, menos los gastos, es ganancia del salón (100 %). No es inversor: no pone plata ni cobra ganancia, y el auto no suma al patrimonio (K3). **Al venderse** se genera una **cuenta a pagar al dueño** por el monto pactado, más los gastos que haya pagado él (R8); hasta que se le paga, esa plata está en la caja pero no es del salón (K11). Se ven todos en Patrimonio → Consignaciones (HU-5.9). |
| S8 | **Entrega programada:** se puede comprometer fecha, hora y lugar de entrega. Salta una alerta **3 días antes** con lo que falte terminar (venta sin cerrar, saldo sin cubrir, plata a cobrar, papeles faltantes o auto sin ingresar). Mientras la operación esté abierta se puede **quitar una forma de pago** ya cargada; una vez cerrada no, por R6. |
| S9 | **Una sola venta abierta por auto:** mientras un auto tiene una venta en PREVENTA o SEÑADA no se puede abrir otra; hay que seguir esa o darla de baja. Al dar de baja una venta, el auto vuelve a DISPONIBLE solo si esa venta lo tenía tomado (si otra venta ya lo vendió, no se toca), y la caja solo se mueve si había cobros que se devuelven (S3). |

### 1.4 Caja y patrimonio
| ID | Regla |
|---|---|
| K1 | **Una sola caja, en pesos**, con dos medios: efectivo y banco. No hay caja en dólares. **Caja y Patrimonio son pantallas separadas:** Caja muestra solo la plata líquida; Patrimonio, lo invertido en autos, las cuentas y los inversores. La caja puede tener plata que no es del salón (K11). |
| K2 | En la caja solo entra **plata líquida**. |
| K3 | **Patrimonio total** = caja + autos propios en stock al costo (los financiados por el salón y por inversores; **no** los consignados) + cuentas a cobrar − cuentas a pagar. Es todo lo que hay, sea del salón o de los inversores, y se muestra **abierto por dueño** (K11). |
| K4 | **Arranque:** se importa el stock (patrimonio inicial). La caja inicial se carga después como **ingreso extraordinario**. Las deudas y créditos con terceros se cargan más adelante como cuentas pendientes. |
| K5 | Los **pagos a inversores** (su ganancia y la devolución de su capital) se registran **por venta**. La **parte del salón** no queda pendiente: al cerrar la venta ya está en la caja del salón. Lo que se lleva cada socio se carga aparte como **retiro** (Caja → Registrar movimiento), a nombre de la persona (K7). |
| K6 | La **subcaja del inversor** muestra, por inversor: lo que puso en los autos que tiene en stock (al **valor de compra**, más los gastos que pagó él, R8; los del salón no), el **capital por cobrar** de autos ya vendidos, y las ganancias pendientes y cobradas. El inversor ve solo lo suyo (T2). |
| K7 | **Personas (socios y empleados):** los **sueldos** y los **retiros** se atribuyen a una persona. El sueldo la exige; los retiros y aportes la admiten. No necesitan usuario en el sistema. Un **aporte de capital** es siempre de un **socio** y es plata del salón; la plata de un inversor no entra como aporte: va atada a un auto, al comprarlo (K9) o al quedarse con uno del salón (K15). |
| K8 | **Vista en dólares:** un botón convierte todos los importes de pantalla al blue del día. Es **solo presentación**: los datos siguen guardados en pesos, los formularios se cargan en pesos y el dólar fijado en cada compra (V7) no cambia. |
| K9 | **La compra del auto de un inversor no pasa por la caja del salón.** La paga el inversor directo al vendedor, así que no genera egreso ni cuenta a pagar: es plata suya, no un gasto del salón. Los **gastos** del auto (chapa, alistaje, gestoría) los pone normalmente el salón y los recupera al vender; si alguno lo paga el inversor de su bolsillo, suma a su capital (R8, K10). |
| K10 | **El capital del inversor en un auto suyo es el valor de compra**, más los gastos que haya pagado él (R8); los que pagó el salón no. **El valor de compra se le devuelve dolarizado:** los pesos de la compra se pasan a dólares al dólar fijado (V7) y se devuelven al dólar del cierre de la venta, se haya comprado en pesos o en dólares (ej.: USD 13.505 comprados a 1.555 = $ 21.000.275; vendido con el dólar a 1.660 se le devuelven $ 22.418.300). Si el dólar bajó, recibe menos. La diferencia contra los pesos de la compra queda en la liquidación como **diferencia de cambio** y se descuenta de la ganancia antes de repartirla (R3): sale de la parte del salón mientras la venta siga llegando al 15 %; si no llega, se reparte mitad y mitad. Los gastos que pagó él se le devuelven en pesos. Las ventas cerradas antes de esta regla se llevan a ella con `npm run db:dolarizar-capital` (simula; con `--aplicar` guarda): si el capital ya se había pagado, la diferencia queda como saldo en Cuentas pendientes, a pagarle o a que la reintegre. Cuenta igual si el auto entró **por permuta**: el usado que se toma en parte de pago de un auto del inversor se le acredita a él al valor de toma, porque es plata suya que volvía de esa venta y quedó puesta en otro auto. Si el usado es del salón, al cargarlo se le pone el salón como financista. La **consignación** nunca cuenta: ese auto no es de nadie del salón (K3). **Al cerrar la venta se le devuelve ese capital** —menos lo que se haya llevado en usados de esa misma venta (K12)— además de su parte de la ganancia (R3). Son dos cosas separadas: una **devolución de capital** y un **pago de ganancia**, cada una con su movimiento de caja. Si la venta dio pérdida, su parte es negativa: **cobra el capital menos su mitad de la pérdida, en un solo pago** (R3). Si su mitad de la pérdida (o un usado que se llevó, K12) supera lo que tenía puesto, no cobra nada y **devuelve la diferencia**: un **reintegro** que entra a la caja. En Cuentas pendientes cada venta muestra el desglose (capital, su ganancia o su mitad de la pérdida) y se salda con un solo botón. La devolución de capital **no es ganancia de nadie** y no aparece en el reporte de ganancias. |
| K11 | **Hay que distinguir lo que hay de lo que es del salón**, en Caja y en Patrimonio. **Caja del salón** = caja − lo que se les debe a los inversores por autos **ya vendidos** (capital + ganancia) − lo pactado con los dueños de consignaciones ya vendidas (S7). Mientras el auto sigue en stock su capital **no** se descuenta de la caja, porque no está en la caja: está en el auto. **Patrimonio del salón** = patrimonio total − el capital de los inversores en stock − lo que se les debe. Lo que queda en la caja del salón es el profit de los dueños. **Por qué dan distinto:** la caja del salón es solo plata líquida; el patrimonio del salón = caja del salón + lo que el salón tiene en autos (sus autos al costo y los gastos que les puso a los de inversores) + a cobrar − a pagar a terceros. Las dos pantallas muestran esa cuenta. |
| K12 | **El usado que se lleva el inversor va a cuenta de su capital, no además.** Si en la venta de un auto de un inversor se toma un usado en parte de pago y ese usado queda **a nombre del inversor** (K10), su valor de toma se **descuenta de la devolución de capital** de esa venta: ya recuperó esa parte en auto, no en plata. Entre el auto y la plata recupera exactamente lo que había puesto. Si el usado queda a nombre del **salón**, no se descuenta nada: el salón se queda el auto y le devuelve el capital completo en plata. Si el usado vale **más** que el capital que tenía puesto, la diferencia se la queda debiendo al salón y la devolución sale negativa: la reintegra, igual que una pérdida (R3). Sin esta regla el inversor cobraría dos veces lo mismo —el auto y la plata— y la caja del salón quedaría corta por el valor de toma. **El valor de toma de un usado no se cambia desde Stock**: es lo que se le reconoció al cliente y, si es del inversor, su capital puesto en él. Los demás datos del usado se editan libremente. Con la venta abierta, se quita el usado de los pagos y se vuelve a tomar. Con la venta cerrada y el usado todavía en stock, se corrige desde la ficha de la venta: si cambia el importe en pesos, la diferencia queda como cuenta con el cliente (le debemos si valía más, nos debe si valía menos) y, si el usado es del inversor, se ajusta al revés lo que se le devuelve en plata. Expresarlo en dólares con el mismo importe en pesos no cambia nada más; menos de medio dólar de diferencia se toma como redondeo. |
| K13 | **Ni el efectivo, ni el banco, ni la caja del salón pueden quedar en negativo**: no puede salir plata que no hay, ni gastar plata que es de inversores o consignantes (K11). Si se paga en efectivo con plata que estaba en el banco, primero se registra la **extracción** (pase Banco → Efectivo) y después el pago; lo mismo al revés. El sistema rechaza, con una alerta que dice de qué medio no alcanza y cuánto falta, cualquier egreso, pago, devolución o anulación que deje alguno de los tres por debajo de cero. Si ya venían en negativo (datos viejos), no frena lo que no los empeora, como pagarle a un inversor lo que se le debe. |
| K14 | **Al pagar, el medio viene sugerido según el saldo.** El formulario preselecciona efectivo, que es como opera el salón; si el efectivo no alcanza para ese importe y el banco sí, preselecciona banco y lo avisa debajo del botón. Es una sugerencia: el que paga siempre puede cambiarla, y la que decide es K13. Sin esto el pago se rechaza por K13 y hay que adivinar con qué medio reintentar. En los cobros no se sugiere nada: es plata que entra y no hay nada que cubrir. |
| K15 | **Cambiar quién financia un auto en stock mueve la caja.** El nuevo dueño le devuelve al anterior lo que tenía puesto: si el auto era del **salón** y pasa a un **inversor**, el inversor le devuelve al salón lo que pagó (compra o valor de toma, menos lo que todavía se le debía al vendedor, que pasa a pagarlo el inversor directo) → **ingreso** en la caja. Si era de un **inversor** y pasa al **salón**, el salón le devuelve su capital (compra + gastos que pagó él, R8) → **egreso**, que respeta K13. Entre dos inversores se pagan entre ellos y la caja no se entera. Antes de guardar, una alerta explica qué va a pasar y se elige el medio. Si fue un **error de carga**, se marca como **corrección** y no se mueve nada. Una permuta cuya venta sigue abierta se resuelve al cerrarla (K12). Un auto ya vendido no cambia de financista (R6). Todo queda en el historial del auto. |
| K16 | **Todo cobro o pago se puede deshacer, sin perder el rastro.** Un movimiento cargado a mano se anula desde su ficha. Un cobro o pago hecho desde Cuentas pendientes, o lo que se le pagó (o reintegró) a un inversor por una venta, también: se anula desde la ficha del movimiento y **lo que había saldado vuelve a quedar pendiente** (la cuenta se reabre por ese importe, el gasto vuelve a "a pagar", la venta vuelve a deberle al inversor), para cargarlo de nuevo bien. Nada se borra: queda tachado con el motivo. Lo que generó otra operación (un gasto pagado al cargarlo, un cobro de una venta abierta, la compra de un auto) se corrige desde su origen. Respeta K13. |

### 1.5 Transversales
| ID | Regla |
|---|---|
| T1 | **Auditoría:** toda alta, modificación, baja y cambio de estado guarda usuario, fecha y hora, y valor anterior y nuevo. Se puede consultar por fecha, usuario o registro. |
| T2 | Todos los usuarios tienen el mismo rol (ADMIN). Rol **INVERSOR** de solo lectura: ve únicamente sus autos y su subcaja. |
| T3 | Se puede usar desde el celular. |
| T4 | **Seguridad de acceso.** La sesión se cierra tras **8 horas sin uso** y, aunque se use todos los días, a los **7 días** pide la contraseña de nuevo; al volver a ingresar sigue en la pantalla donde estaba. **Cambiar la contraseña cierra todas las sesiones** de ese usuario, y desde Configuración → Mi cuenta se puede **cerrar sesión en todos los dispositivos**. Tras **5 intentos fallidos** el ingreso de ese usuario queda bloqueado **15 minutos**. **Recuperar contraseña:** se pide con el mail y llega un link de **un solo uso que vence en 30 minutos** (como mucho 3 pedidos por hora); la pantalla responde siempre lo mismo, exista o no el mail, para no revelar quién tiene usuario. Usar el link cierra las sesiones abiertas y levanta el bloqueo. Los mails salen por **SMTP** (hoy una casilla de Gmail con contraseña de aplicación) y llegan a la casilla personal que cada usuario tenga cargada. Todo queda en la auditoría (T1). |
| T6 | **Alertas:** los errores que el usuario tiene que leer (por ejemplo, que no alcanza la plata) y las confirmaciones de acciones que no se deshacen (pagar, cerrar una venta, anular, eliminar) se muestran como **alertas emergentes** (SweetAlert2); lo que se guardó bien avisa con un cartelito que se va solo. |
| T5 | **Un auto siempre se muestra desglosado:** marca, modelo y patente, cada uno por separado (ej.: Ford · Ranger · AC456EF), con la patente dibujada como chapa. Donde haya una lista de autos o de cosas de autos (stock, ventas, caja, cuentas pendientes, patrimonio, reportes) se puede **filtrar por marca, por modelo y por patente**, cada uno con su campo; la búsqueda no distingue mayúsculas ni tildes y la patente se compara sin espacios ni guiones. |
| T7 | **Tesorería (cheques y pagarés recibidos).** Un cheque es **plata a cobrar, no plata en la caja** (K2): se respalda en una cuenta a cobrar común, y por eso el patrimonio (K3) lo suma sin reglas nuevas. Estados: **en cartera → depositado → acreditado**, y también **rechazado**, **endosado** o **incobrable**. **Acreditar** es el único camino por el que entra a la caja. **Endosar** (pagarle a un tercero con el cheque) **nunca toca la caja**: cancela la cuenta a cobrar del cheque y la cuenta a pagar que salda, y el patrimonio queda igual, porque se pagó una deuda con un activo del mismo valor. Un cheque se endosa **entero**: no sirve para pagar menos de lo que vale. **Un cheque rechazado sigue contando como algo por cobrar**, con su aviso en pantalla; recién al confirmarlo como **incobrable** se cancela la cuenta y el patrimonio baja: esa es la pérdida. El **vencimiento** se calcula, no se guarda: son 30 días contados **desde la fecha de pago** (no desde la de emisión), y el plazo es un parámetro porque la norma puede cambiar. Un cheque vencido no deja de valer: ya no se cobra por ventanilla pero se le sigue reclamando al librador. El **librador puede no ser el comprador** (cheque de un tercero), así que se guarda aparte. El límite de endosos **se avisa pero no se bloquea**: las fuentes no coinciden y es peor impedir algo legal que mostrar un cartel de más. |

---

## 2. Módulos e historias de usuario

### M1 · Acceso y usuarios
- **HU-1.1** Como usuario quiero ingresar con mail y contraseña. *Criterio:* una sesión inválida redirige al login; la contraseña se guarda con hash.
- **HU-1.2** Como admin quiero crear usuarios (admin o inversor) y desactivarlos.

### M2 · Contactos y agenda
- **HU-2.1** Cargar un dato en menos de 30 segundos: nombre, teléfono, origen, **qué busca** (marca, modelo, años y presupuesto: se guarda como pedido, HU-2.4), **usado a entregar** (marca, modelo y año, más un detalle libre), calificación crediticia (monto y **banco elegido de una lista configurable**, con opción "Otro"), observaciones y próximo contacto. El próximo contacto **no es obligatorio**.
- **HU-2.2** Ver el embudo (datos, preventa, clientes) y filtrar por texto, origen, **marca y modelo** (lo que busca o lo que entrega), **banco que lo califica** y **monto que califica desde**.
- **HU-2.3** Registrar actividades (llamada, WhatsApp, visita) y ver la **agenda**: todo lo pendiente, con búsqueda por nombre, teléfono o nota, tipo y fechas. Una cita pendiente se puede **editar** (tipo, fecha, hora y nota) o **eliminar**, y el "volver a contactar" cambiar de fecha o quitar; todo queda en la auditoría (T1). Las ya hechas son historial y no se tocan.
- **HU-2.4** Registrar **pedidos** (marca, modelo, rango de años, presupuesto) y ver **qué autos del stock coinciden**. Un pedido se puede **editar** (marca, modelo, años, presupuesto y notas) o **eliminar**, desde la ficha del contacto o desde la lista de pedidos; todo queda en la auditoría (T1).
- **HU-2.5** Importar contactos desde Excel o CSV.
- **HU-2.6** No se puede guardar un **seguimiento sin nota** ni un **pedido en blanco**: un pedido necesita al menos marca, modelo, año o presupuesto.

### M3 · Stock
- **HU-3.1** Ingresar un auto: patente, marca, modelo, versión, año, km, color, tipo de ingreso, financista, "lo ingresó", contacto de origen, valor de compra (USD o $), TC blue fijado y fecha.
- **HU-3.2** Checklist de papeles con quién y cuándo, y vencimientos.
- **HU-3.3** Peritaje: resultado, observaciones, 5 a 6 fotos comprimidas y **costo** (entra como gasto del auto, R1).
- **HU-3.4** Cargar gastos por categoría (chapa y pintura, alistaje, mecánica, gestoría, patente, multa, VTV, verificación, otros), pagados (salen de caja) o pendientes (cuenta a pagar), diciendo **quién los paga**: el salón, el inversor o el consignante (R8).
- **HU-3.5** Ver el costo total, el precio sugerido, el ajuste, el precio publicado y el margen en USD.
- **HU-3.6** Listado con filtros (texto, marca, estado, ubicación, precio, días) y contadores por estado.
- **HU-3.7** Cambiar la ubicación y el estado, con historial.
- **HU-3.8** Importar el stock inicial desde el Excel "GENERAL".
- **HU-3.9** Marcar un auto como **prendado**, con su detalle, y exigirle la cancelación de prenda (V9).
- **HU-3.10** Cambiar quién financia un auto en stock, con una alerta que dice cuánta plata entra o sale de la caja y por qué medio, o marcarlo como corrección de carga (K15).

### M4 · Ventas
- **HU-4.1** Crear una preventa desde un contacto y un auto DISPONIBLE.
- **HU-4.2** Registrar, devolver o retener una seña.
- **HU-4.3** Agregar formas de pago y ver la cobertura en tiempo real.
- **HU-4.4** Tomar un usado en permuta desde la operación (crea el auto POR_INGRESAR).
- **HU-4.5** Cerrar la venta y ver la liquidación (ganancia, base 15 %, sobreprecio, reparto y resultado en USD).
- **HU-4.6** Registrar la entrega con fecha y hora.
- **HU-4.7** Marcar la operación como caída, con motivo.
- **HU-4.8** Cargar **gastos de venta** que se suman a lo que paga el cliente (R7).
- **HU-4.9** Emitir la **preventa en PDF** para el cliente, con los datos del salón y la ficha de la unidad.
- **HU-4.10** Programar la entrega (fecha, hora y lugar) y ver el **calendario de entregas** (S8).

### M5 · Caja, patrimonio e inversores
- **HU-5.1** Registrar ingresos y egresos (gasto del salón, retiro de socio, pago a inversor, ingreso extraordinario, ajuste) por medio (efectivo o banco).
- **HU-5.2** Ver el saldo por medio, **cuánto de ese saldo es del salón** (K11) y la planilla de movimientos con filtros. Al tocar cada saldo (efectivo, banco, total, del salón) se ve **de dónde sale**: todos los movimientos desde el principio, **del más nuevo al más viejo**, con el saldo acumulado y un resumen por tipo, y filtros por fecha, tipo, concepto y rango de importe; o, para el del salón, el total menos cada cosa que se les debe a los inversores. Cada movimiento abre su **ficha**, que dice qué trámite lo generó (venta, gasto de un auto, cuenta pendiente, compra) con el enlace para corregirlo ahí. Los cargados a mano se **corrigen** (fecha, medio, importe, concepto, persona) o se **anulan** desde la ficha; un pase entre efectivo y banco solo se anula. Todo queda en la auditoría (T1).
- **HU-5.3** Ver el patrimonio desglosado, en pantalla aparte de Caja (K1), con **el total y lo que es del salón** y abierto por dueño (K11). Al tocar cada número (total, del salón, invertido en autos, disponible en caja) se ve **qué lo compone**, línea por línea y con enlace a cada parte, hasta llegar al resultado.
- **HU-5.4** Ver y pagar lo que se les debe a los **inversores** por cada venta cerrada: su ganancia y la devolución de su capital (K10), con el usado que se haya llevado descontado y a la vista (K12). Está en **Cuentas pendientes**, junto con lo demás a cobrar y a pagar (HU-5.6); en Caja queda solo un aviso con el total.
- **HU-5.5** Registrar el cobro de un crédito bancario (cancela la cuenta a cobrar e ingresa a caja).
- **HU-5.6** Cuentas pendientes: **un solo lugar** con todo lo que falta cobrar o pagar: a cobrar, a pagar a terceros (alta manual, pagos parciales y saldo) y a pagar a inversores por autos vendidos (HU-5.4). Cada una se marca **"Cobrado"** o **"Pagado"** cuando la plata ya está imputada (entró o salió de la caja), por el total o en parte.
- **HU-5.7** Subcaja por inversor: lo que puso en autos, el capital por cobrar y sus ganancias (K6).
- **HU-5.10** **Comprobante de cobro o pago en PDF** (N° C-000123): sale de cada movimiento de caja con el salón, la fecha, con quién, el concepto, el auto (marca, modelo, patente), el medio, el importe y, si era una cuenta, cuánto queda. Se ofrece apenas se marca algo como cobrado o pagado, está en la ficha de cada movimiento y en "Últimos cobros y pagos" de Cuentas pendientes. Si el movimiento se anula, el comprobante lo dice.
- **HU-5.9** Consignaciones: por dueño, sus autos en consignación con lo que pide, los gastos, el precio y lo que le queda al salón; de los vendidos, lo que se le debe y el pago (S7). En Cuentas pendientes van aparte, como los inversores.
- **HU-5.8** Administrar **personas** (socios y empleados) y registrar sueldos y retiros a nombre de cada una (K7).

### M6 · Alertas y dashboard
- **HU-6.1** Alertas: días en stock (30 y 60), papeles faltantes, vencimientos (15 días antes), margen USD ≤ 10 %, seña por vencer y agenda.
- **HU-6.2** Dashboard: avance de objetivos (unidades y ganancia), caja, patrimonio, alertas, agenda de hoy, ventas de los últimos 12 meses y rotación por modelo. Los objetivos se pueden ver **por mes** (filtro de mes); caja, patrimonio, alertas y agenda son siempre de hoy.
- **HU-6.3** Configurar objetivos por mes (unidades y ganancia) y parámetros (margen 15 %, umbrales).
- **HU-6.4** Cargar el dólar blue del día, a mano o trayéndolo de dolarapi.com (V7).
- **HU-6.5** Ver todos los importes **en dólares** con un botón, sin cambiar lo guardado (K8).

### M7 · Auditoría
- **HU-7.1** Ver el historial por registro (en la ficha) y global, con filtros por usuario, fecha y entidad.

### M8 · Reportes
- **HU-8.1** Por año y, si se elige, **por mes**: **del salón, su balance**: una foto de lo que era del salón (K11) al empezar el período y otra al terminarlo (o hoy), y qué pasó en el medio (ganancia de ventas, gastos, sueldos de empleados, otros); el **resultado** es lo que generó el período, y aparte lo que se llevaron los socios (sueldos y retiros) y lo que pusieron. **De cada inversor, solo su ganancia** por las ventas cerradas en el período (cuánto cobró y cuánto falta; sin la devolución de capital, K10), sueldos y retiros por persona, e históricos de ventas, de movimiento de autos y de ingresos/egresos por tipo. Todos los reportes que hablan de autos se filtran también por marca, modelo y patente (T5). Cada pestaña tiene **gráficos de barras** mes por mes (ganancia del salón e inversores, autos vendidos, facturado, autos que entraron y salieron, ingresos y egresos, lo que se llevó cada persona), con el detalle al pasar el mouse.

---

## 3. Fuera del MVP
Facturación electrónica (AFIP) · publicación en portales y redes · sucursales · comisiones de vendedores · financiación propia · conciliación bancaria.

*(La integración automática del dólar estaba acá y **se implementó** igual: hoy el blue se trae de dolarapi.com, ver V7 y HU-6.4.)*

## 4. Requisitos no funcionales
- Next.js (App Router) + TypeScript + PostgreSQL (Drizzle ORM). En desarrollo, PGlite; en producción, Supabase y Vercel.
- Fotos comprimidas en el cliente (máximo unos 300 KB cada una) en almacenamiento de objetos.
- Importes en `numeric(14,2)`; nunca en float.
- Backups diarios (Supabase).
- Interfaz en español (es-AR), formato `$ 1.234.567` y fechas `dd/mm/aaaa`. El nombre del contacto se **muestra** en mayúsculas; se guarda tal cual se escribió.
- **Usabilidad** (heurísticas de Nielsen):
  - Toda acción que **no se puede deshacer** (cerrar o dar de baja una venta, registrar la entrega, pagar o retirar una ganancia, dar de baja o rechazar un auto, quitar un pago o un gasto) pide **confirmación** en un diálogo que explica qué va a pasar. El foco arranca en "Cancelar".
  - **Búsqueda global** con Ctrl+K (o "/"): autos por patente, marca o modelo; contactos por nombre o teléfono; ventas por número, cliente o modelo. No distingue tildes ni mayúsculas. Incluye accesos rápidos a las tareas más comunes.
  - Los **filtros** de los listados se aplican solos al cambiarlos, y las filas de Stock y Ventas se abren con un clic en cualquier parte.
  - Al navegar se ve una barra de carga; si una pantalla falla o un registro no existe, se explica en criollo y se ofrece reintentar o volver.
  - Los términos del negocio que no son obvios (precio sugerido, margen en USD, ganancia base, sobreprecio) tienen una **ayuda** al lado.
- **Tema claro y oscuro**, a elección de cada usuario desde Configuración → Mi cuenta. Es preferencia personal: va en cookie, no en la base, y no se audita.
- El esquema de la base **no se expone** por la API REST de Supabase: RLS activado en todas las tablas y sin permisos para los roles públicos. La app entra directo a Postgres. Ver `AGENTS.md` → Producción.

## 5. Criterio de "listo" del MVP
Un usuario puede, desde el celular o la PC: cargar un contacto, ingresar un auto con papeles y peritaje, cargarle gastos, venderlo con seña, permuta y crédito, entregarlo, ver la liquidación y el reparto, pagar al inversor y ver la caja y el patrimonio actualizados, con todo registrado en la auditoría.
