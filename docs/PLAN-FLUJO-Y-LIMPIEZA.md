# Plan de corrección: flujo de envíos, tiempos por ruta, costo real de stock express y limpieza de UI

Estado: **listo para implementar** · Sin cambios de esquema SQL (`MovimientoStock.costoUnitUsd`, `Envio.llegadaAt`/`entregadoAt` y `PedidoItemEtapa` ya existen; se despliega sin `--migrar`).

Antes de escribir código en la sesión ejecutora:
1. Leer `AGENTS.md` (consultar `node_modules/next/dist/docs/` si se toca alguna API de Next 16).
2. Leer `.claude/skills/costeo/SKILL.md`, `.claude/skills/envios/SKILL.md` y `.claude/skills/clarify/SKILL.md`.
3. Ejecutar un commit limpio por fase y correr al final de cada una: `pnpm typecheck && pnpm lint && pnpm check:costeo`.

---

## Fase 1 — Unificar la creación de envíos en `/envios`

### Problema actual
En `app/(pages)/envios/page.tsx` (líneas 192–314) hay **3 formularios fijos en grilla** (`Envío aéreo`, `Embarque marítimo`, `Envío express`) siempre abiertos encima del listado, además de un párrafo introductorio de 4 líneas explicando qué es cada ruta. Para ver las cajas en curso hay que hacer scroll por media pantalla de formularios repetidos.

### Qué hacer

1. **Nuevo componente cliente `components/CrearEnvioModal.tsx`** usando `components/Modal.tsx`, `components/PendingButton.tsx` y `components/useEnviarAccion.ts` (igual que `AperturaCajaForm.tsx` o `RegistrarPagoProveedorForm.tsx`):
   - Recibe `action: typeof createEnvio`, `suppliers: { id: number; name: string; origen: string; inbound: string; fobUsd: number | null }[]`, y `reenvioDefault: Reenvio` (`'shoppre' | 'por_kilo'`).
   - Renderiza en la cabecera de `/envios` un único botón primario: **`+ Nuevo envío`**.
   - Al abrir el `<Modal titulo="Nuevo envío">`, muestra un único formulario unificado:
     1. **Tipo de envío** (`name="modo"`): selector segmentado de 3 botones/radios accesibles (`role="radiogroup"` o radios estilizados):
        - `✈️ Aéreo` (`aereo`, por defecto)
        - `⚡ Express` (`express`)
        - `🚢 Marítimo` (`maritimo_cbm`)
     2. **Nombre (opcional)** (`name="nombre"`, con `data-autofocus`): placeholder corto dinámico (`Ej: Caja #12`, `Ej: Express María`, `Ej: Embarque mayo`).
     3. **Proveedor** (`name="supplierId"`):
        - Opción vacía: `99rpm (precio base ₹)`.
        - Si `modo === 'express'`, filtrar fuera los proveedores cuyo `inboundDe(sp.origen, sp.inbound) !== 'shoppre'` (si el proveedor seleccionado deja de ser válido al cambiar a `express`, resetear el estado a `""`).
        - Texto de cada opción limpio:
          - En `maritimo_cbm`: `{sp.name} · FOB $${fob}` (o `· FOB por defecto`).
          - En `aereo` / `express`: `{sp.name}` + (`· despacha directo` solo si `cotizado`).
     4. **Ruta / Reenvío** (`name="reenvio"`), visible **solo** cuando corresponde:
        - Si `modo === 'maritimo_cbm'`: oculto.
        - Si `modo === 'aereo'` y el proveedor elegido es `cotizado`: oculto (el servidor ya fuerza `'shoppre'` e ignora reenvío en `createEnvio`).
        - Si `modo === 'aereo'` (depósito): `<select>` con `REENVIOS` (`Shoppre` / `Por kilo`), preseleccionado en `reenvioDefault`. Sin párrafo largo debajo.
        - Si `modo === 'express'`: `<select>` con:
          - `shoppre`: `Directo a Venezuela (tope $100)`
          - `por_kilo`: `Por USA · DDP + One Way (sin tope)`
     5. Pie del modal: `Cancelar` + `PendingButton` (`Crear envío`).
   - Nota sobre `redirect`: `createEnvio` en `app/(pages)/envios/actions.ts` termina en `redirect('/envios/' + envio.id)`, lo cual `useEnviarAccion` ya propaga correctamente (no atrapa `NEXT_REDIRECT`).

2. **Limpiar `app/(pages)/envios/page.tsx`**:
   - Eliminar la grilla `grid-cols-1 md:grid-cols-3` de los 3 formularios (líneas 190–314).
   - Eliminar el párrafo explicativo debajo de `<h1>Envíos</h1>` (líneas 101–105).
   - Poner en la cabecera flex: `<h1>Envíos</h1>` a la izquierda (con el conteo discreto `{sinAsignar} ítems sin caja` si `sinAsignar > 0`) y `<CrearEnvioModal ... />` a la derecha.
   - En el estado vacío (`envios.length === 0`), dejar solo `Sin envíos` en una línea sin mandarlo «arriba a elegir ruta».

---

## Fase 2 — Separar «Tiempos reales» por tipo de envío (y excluir stock local)

### Problemas actuales
1. En `app/(pages)/envios/page.tsx` (líneas 57–61 y 82–83), `db.pedidoItemEtapa.findMany` consulta etapas **sin filtrar ni separar por ruta**: mezcla cajas `express` (10–15 d) con `aereo` vía marítimo Miami→CCS (35–50 d).
2. **Bug de contaminación con 0 días:** `servirDesdeStock` (`app/(pages)/presupuestos/flujos-actions.ts:286`) inserta `PedidoItemEtapa` `pendiente → en_venezuela` para líneas con `desdeStock: true` y `envioId: null`. Esas líneas entran hoy en `tiempoDeCompraA(etapas, 'en_venezuela')` como viajes de **0 días**, deformando el mínimo, el promedio y la mediana. También podrían entrar líneas `isLanded: true`.
3. **Falta el carril marítimo (`maritimo_cbm`):** como usa `EnvioLinea` y no `PedidoItem`, nunca aparece en los tiempos reales aunque `Envio` tiene `createdAt`, `llegadaAt` y `entregadoAt`.

### Qué hacer

1. **En `lib/etapas.ts` (puro, testeado en `scripts/check-costeo.ts`):**
   - Definir las rutas de medición:
     ```ts
     export type RutaTiempo = 'express_directo' | 'express_usa' | 'aereo' | 'maritimo_cbm'
     ```
   - Crear una función pura `rutaTiempoDeEnvio(envio: { modo: string; reenvio: string }): RutaTiempo`:
     - `modo === 'maritimo_cbm'` → `'maritimo_cbm'`
     - `modo === 'express' && reenvio === 'por_kilo'` → `'express_usa'`
     - `modo === 'express'` → `'express_directo'`
     - resto (`'aereo'`) → `'aereo'`
   - Crear una función pura `tiemposPorRuta`:
     - Recibe:
       1. `eventos`: `(EventoEtapa & { ruta: Exclude<RutaTiempo, 'maritimo_cbm'> })[]` (ya filtrados a líneas que viajaron de verdad en caja).
       2. `embarquesMaritimos`: `{ createdAt: Date; llegadaAt: Date | null; entregadoAt: Date | null }[]` (solo embarques confirmados/entregados cuya fecha de llegada `llegadaAt ?? entregadoAt` exista y sea posterior a `createdAt`).
     - Devuelve una lista ordenada de resúmenes por ruta (solo las rutas que tengan datos `total !== null || tramos.length > 0`):
       ```ts
       export interface ResumenTiempoRuta {
         ruta: RutaTiempo
         label: string // 'Express directo', 'Express por USA', 'Aéreo (vía USA)', 'Marítimo'
         /** De compra a en_venezuela (o de creación a llegada/recepción en marítimo). */
         total: TramoStat | null
         /** Desglose por tramo intermedio (vacío en marítimo). */
         tramos: TramoStat[]
       }
       ```
   - Agregar tests unitarios en `scripts/check-costeo.ts` verificando:
     - Que un evento de `express_directo` (12 d) y uno de `aereo` (42 d) no se promedian juntos, sino que salen cada uno en su `ResumenTiempoRuta`.
     - Que `maritimo_cbm` calcula mediana/min/max usando `llegadaAt ?? entregadoAt` menos `createdAt` (ignorando fechas inválidas donde llegada < creación).

2. **En `app/(pages)/envios/page.tsx`:**
   - Actualizar la consulta de `pedidoItemEtapa.findMany`:
     ```ts
     db.pedidoItemEtapa.findMany({
       where: {
         item: {
           desdeStock: false,
           isLanded: false,
           envioId: { not: null },
         },
       },
       select: {
         itemId: true, desde: true, hacia: true, at: true,
         item: { select: { envio: { select: { modo: true, reenvio: true } } } },
       },
       orderBy: { at: 'desc' },
       take: 5000,
     })
     ```
   - Para `maritimo_cbm`, reusar el array `envios` que ya se carga arriba en el mismo `Promise.all` (agregando `llegadaAt: true, entregadoAt: true` al query de `envios` si no están) filtrando `e.modo === 'maritimo_cbm' && e.estado !== 'borrador'`.
   - **UI compacta de Tiempos reales:**
     - Si hay al menos una ruta con datos, renderizar una tarjeta compacta (1 fila por ruta con datos):
       - Ejemplo de fila: `✈️ Aéreo (vía USA)` — **`41 d`** mediana (`36–49 d · n=18`) + `<details>` discreto `Ver tramos` si `tramos.length > 0`.
     - Nada de texto de relleno.

---

## Fase 3 — Stock propio en Express: inventario en camino, costo real en kardex y piso de margen al vender

### Problemas actuales detectados en el código
1. **No figura «En camino»:** `lib/inventario.ts` filtra `envio: { modo: 'aereo', estado: 'confirmado' }` en `posicionesStock` (línea 78) y `resumenInventario` (línea 193), olvidando `modo: 'express'` (`MODOS_CON_PEDIDOS`). El stock propio en una caja express confirmada desaparece del inventario hasta que llega.
2. **Al cerrar recepción no guarda el costo unitario:** `lib/recepcion-db.ts` calcula `costoUnitMaritimo` para `maritimo_cbm`, pero para cajas aéreas y express `planCierre` (`lib/recepcion.ts:289`) inserta `MovimientoStock` con `costoUnitUsd: null`. Lo mismo ocurre en `lib/mover-etapas.ts:87` para `entrega_propio`.
3. **Al vender del depósito o servir a pedido usa siempre el costo aéreo teórico:**
   - `app/(pages)/ventas/actions.ts` (`aPiezaEnStock`) precarga `costoUnitUsd = Product.landedCostUsd` y `price = Product.price` (ambos calculados siempre en modo `'aereo'` normal por `lib/reprice.ts`).
   - `servirDesdeStock` (`app/(pages)/presupuestos/flujos-actions.ts:262`) también usa `Product.landedCostUsd`.
   - Resultado: si una pieza vino por express costando \$18 (catálogo aéreo \$11, venta catálogo \$16), venderla en `/ventas/new` precarga costo \$11 y precio \$16: puedes venderla perdiendo plata sin enterarte y `/resultados` reporta \$5 de ganancia ficticia. Y si vino por barco a \$7, `/resultados` subestima tu ganancia real.

### Regla de negocio acordada
- **`Product.price` y `Product.landedCostUsd` del catálogo NO se tocan:** siguen siendo la referencia aérea normal para cotizar presupuestos por encargo.
- **El costo de lo que está en el depósito (`costoStockUsd`) sale de las entradas reales del kardex (capas FIFO vigentes):** lo que costaron las últimas entradas que cubren el `stock` actual (con fallback a `Product.landedCostUsd` para unidades sin `costoUnitUsd` en el kardex, como `saldo_inicial` o recepciones viejas).
- **En Venta directa (`/ventas/new`), piso automático de margen sobre el precio sugerido:** el precio inicial de cada línea es `max(Product.price, round2(costoStockUsd / (1 - margenEfectivo)))`. Si el piso supera a `Product.price` (caso típico de stock traído por express puro), se precarga el precio ajustado y se muestra un aviso corto en la línea; el usuario sigue pudiendo editar el precio si decide absorber flete.

### Qué hacer paso a paso

#### 3.1 Incluir `express` en el inventario en camino (`lib/inventario.ts` y vistas)
1. En `lib/inventario.ts`:
   - Importar `MODOS_CON_PEDIDOS` de `./modo`.
   - Ampliar `CajaDePieza['modo']` y `ResumenInventario['cajas'][number]['modo']` a `'aereo' | 'express' | 'maritimo_cbm'`.
   - En `posicionesStock` (línea 78): cambiar `envio: { modo: 'aereo', estado: 'confirmado' }` por `envio: { modo: { in: [...MODOS_CON_PEDIDOS] }, estado: 'confirmado' }`.
   - En `sumarEnCaja` (línea 109):
     ```ts
     const modo: CajaDePieza['modo'] =
       envio.modo === 'maritimo_cbm' ? 'maritimo_cbm' : envio.modo === 'express' ? 'express' : 'aereo'
     if (modo === 'maritimo_cbm') p.caminoMaritimo += unidades
     else p.caminoAereo += unidades
     ```
     (`caminoAereo` agrupa aéreo + express para no romper `StockBadge.tsx` ni `inventario-vista.ts`, pero cada caja conserva su `modo` real).
   - En `resumenInventario` (línea 193): cambiar `{ modo: 'aereo', items: ... }` por `{ modo: { in: [...MODOS_CON_PEDIDOS] }, items: ... }`. `costearAereo(e, ctx)` ya soporta `modo === 'express'` nativamente (`modoDeEnvio(e.modo)`). Guardar el `modo` real de la caja en `porCaja.push(...)`.
2. Donde se pinte el ícono de `caja.modo` (`app/(pages)/inventario/page.tsx:118` y `app/(escaneo)/escanear/consultar/` si aplica): mostrar `'⚡'` cuando `modo === 'express'`, `'🚢'` cuando `'maritimo_cbm'`, `'✈️'` cuando `'aereo'`.

#### 3.2 Guardar `costoUnitUsd` real al recibir cajas aéreas y express (`lib/recepcion.ts` + `lib/recepcion-db.ts`)
1. En `lib/recepcion-db.ts`, junto a `costoUnitMaritimo(envioId)`, crear `costoUnitAereo(envioId: number): Promise<Map<string, number | null>>`:
   - Carga la caja con `ENVIO_COSTEO_INCLUDE` y ejecuta `costearAereo(e, await contextoCosteo([e]))`.
   - Recorre `calc.lines` junto con `itemIdDeLinea`:
     - Clave `${itemId}:${productId}` (acumulando `landedUsd` y `quantity` por si una misma pieza aparece dos veces en un conjunto de la misma línea, y marcando incompleto si `l.missingWeight` o `l.productCostUsd <= 0`).
     - Valor: `incompleto || qty <= 0 ? null : Math.round((landedTotal / qty) * 100) / 100`.
     - Además guarda un fallback por `*:productId` (promedio ponderado en la caja para ese `productId`) por si en la recepción se enlazó el `productId` en `RecepcionLinea`.
2. En `lib/recepcion.ts`:
   - Extender el parámetro `caja` de `planCierre`:
     ```ts
     caja:
       | { modo: 'aereo'; lineas: LineaCaja[]; costoUnit?: Map<string, number | null> }
       | { modo: 'maritimo'; costoUnit: Map<number, number | null> }
     ```
     (`costoUnit` opcional en `'aereo'` para no romper llamadas existentes en tests, y agregar un test nuevo que sí lo pase).
   - En la rama `if (l.propio)` (línea 289): resolver el costo unitario como:
     `caja.costoUnit?.get(`${l.itemId}:${productId}`) ?? caja.costoUnit?.get(`*:${productId}`) ?? null`
     y asignarlo a `costoUnitUsd` del movimiento `'recepcion'`.
3. En `cerrarRecepcion` (`lib/recepcion-db.ts:406-414`): calcular `costoUnitAereo(envio.id)` cuando `!maritimo` y pasarlo a `planCierre`.

#### 3.3 Función pura de costo real en depósito y precio con piso de margen (`lib/venta-stock.ts` + helper DB)
1. **En `lib/venta-stock.ts` (puro):**
   - Agregar `costoEnDepositoPuro`:
     ```ts
     export interface EntradaStockCosto {
       /** Unidades positivas de una entrada de compra/recepción/alta/saldo_inicial (de más reciente a más vieja). */
       cantidad: number
       /** null = entrada vieja sin costo registrado; usa fallbackCatalogoUsd. */
       costoUnitUsd: number | null
       motivo: string
     }

     /**
      * Costo unitario promedio ponderado de las `stockActual` unidades que hoy están en el depósito,
      * tomando las entradas de adquisición más recientes (FIFO: lo viejo ya se vendió).
      * - Ignora entradas que son reversas de salidas ('anulacion_venta', 'devuelto_deposito').
      * - Una entrada sin costoUnitUsd (o sobrante en 0) usa `fallbackCatalogoUsd` para esas unidades;
      *   si tampoco hay fallback o el resultado no es > 0, devuelve `fallbackCatalogoUsd` (o null).
      */
     export function costoStockActual(
       stockActual: number,
       entradasRecientesPrimero: EntradaStockCosto[],
       fallbackCatalogoUsd: number | null,
     ): number | null
     ```
     Detalle exacto del cálculo para evitar bordes raros:
     - Si `stockActual <= 0`, devolver `fallbackCatalogoUsd != null && fallbackCatalogoUsd > 0 ? round2(fallbackCatalogoUsd) : null`.
     - Filtrar `entradasRecientesPrimero` dejando solo motivos de entrada real (`'recepcion'`, `'entrega_propio'`, `'alta'`, `'saldo_inicial'`, `'ajuste'`, `'conteo'`, `'edicion_pedido'`) con `cantidad > 0`.
     - Recorrer en orden (más reciente primero) tomando `tomar = Math.min(restante, e.cantidad)`:
       - Costo efectivo de esa capa: `e.costoUnitUsd != null && e.costoUnitUsd > 0 ? e.costoUnitUsd : fallbackCatalogoUsd`.
       - Si ese costo efectivo es `null` o `<= 0`, no se puede valorar esa capa → devolver `fallbackCatalogoUsd != null && fallbackCatalogoUsd > 0 ? round2(fallbackCatalogoUsd) : null`.
       - Sumar `tomar * costoCapa` y restar `tomar` de `restante`.
     - Si al terminar `restante > 0` (faltan entradas históricas), cubrir `restante` con `fallbackCatalogoUsd` (si existe y `> 0`; si no, usar el promedio de lo cubierto si hubo algo).
     - Redondear a 2 decimales (`round2`).
   - Agregar `precioVentaDeposito`:
     ```ts
     export interface PrecioDeposito {
       precioSugeridoUsd: number
       /** true cuando el costo real en depósito obligó a subir sobre el precio de catálogo para cuidar el margen. */
       ajustadoPorCosto: boolean
       pisoMargenUsd: number | null
     }

     export function precioVentaDeposito(opts: {
       precioCatalogoUsd: number
       costoStockUsd: number | null
       /** Fracción [0, 1), ej. 0.30. */
       margen: number
     }): PrecioDeposito
     ```
     - Si `costoStockUsd != null && costoStockUsd > 0 && opts.margen >= 0 && opts.margen < 0.95`:
       `piso = round2(costoStockUsd / (1 - opts.margen))`
       Si `piso > opts.precioCatalogoUsd + 0.01`, devolver `{ precioSugeridoUsd: piso, ajustadoPorCosto: true, pisoMargenUsd: piso }`.
     - En caso contrario: `{ precioSugeridoUsd: round2(opts.precioCatalogoUsd), ajustadoPorCosto: false, pisoMargenUsd: piso ?? null }`.
   - Agregar casos exhaustivos en `scripts/check-costeo.ts` para `costoStockActual` (1 unidad express \$18 tras haber vendido 2 marítimas \$8 da \$18; mezcla 1 marítima \$8 + 1 express \$18 con `stock=2` da \$13; entrada con `null` usa fallback de catálogo; `anulacion_venta` no contamina) y `precioVentaDeposito` (relleno express barato respeta `Product.price`; express caro sube al piso de margen).

2. **Nuevo helper DB `costosEnDepositoDb(productIds, client = db)` en `lib/stock.ts` (o `lib/costo-stock.ts`):**
   - En una sola query trae `Product` (`id`, `stock`, `landedCostUsd`, `margin`, `price`) + sus `MovimientoStock` con `cantidad > 0` ordenados por `createdAt desc, id desc` para `productIds`.
   - Devuelve `Map<number, { costoUnitUsd: number | null; precioSugeridoUsd: number; precioCatalogoUsd: number; ajustadoPorCosto: boolean }>`.

3. **Conectar en los 3 puntos donde sale o se valúa stock del depósito:**
   - **`app/(pages)/ventas/actions.ts`** (`buscarEnStock`, `piezasEnStock`, `getComponentesEnStock`) y **`components/VentaDirectaForm.tsx`**:
     - `PiezaEnStock` pasa a incluir `precioCatalogo: number` y `ajustadoPorCosto: boolean`, con `costoUnitUsd` y `price` calculados vía `costosEnDepositoDb` (usando `product.margin ?? margenPorDefecto(cfg)`).
     - En `VentaDirectaForm.tsx`, si `linea.pieza.ajustadoPorCosto` es `true`, mostrar debajo del precio de la línea una nota compacta de 1 renglón: `Ajustado por costo de entrada (catálogo $${pieza.precioCatalogo.toFixed(2)})`.
   - **`servirDesdeStock`** (`app/(pages)/presupuestos/flujos-actions.ts:262`):
     - Usar el `costoUnitUsd` real de `costosEnDepositoDb([l.productId!], tx)` en vez de `l.product?.landedCostUsd` pelado.
   - **`resumenInventario`** (`lib/inventario.ts:275-285`):
     - Para las piezas con `pos.aqui > 0`, valorar `valorAquiUsd` con `costoUnitUsd` de `costosEnDepositoDb` (que ya cae a `landedCostUsd` si no hay costo de entrada en kardex). Así el valor «Aquí» en `/inventario` e `Inicio` coincide con el costo al que se venden esas unidades.

---

## Fase 4 — Reducción de sobrecarga visual, menús y textos largos tipo IA

### Reglas editoriales estrictas para toda la pasada (aplicar `.claude/skills/clarify/SKILL.md`)
1. **Cero párrafos «manual de usuario» bajo los `<h1>`:** Si el título dice `Inventario`, `Envíos`, `Ventas`, `Proveedores` o `Clientes`, el usuario (que es el dueño y usa el panel todos los días) **no necesita** un subtítulo de 3 renglones explicándole qué es un inventario o que lo que no tiene en stock se cotiza como presupuesto.
   - **Acción:** Borrar los subtítulos explicativos debajo del `<h1>` cuando solo describen cómo funciona el módulo. Dejar únicamente datos vivos (ej. fecha/tasa BCV en `Inicio`, conteos o links de acción como `Conteo cíclico · Etiquetas de estante`).
2. **Avisos y consejos en 1 línea de datos, nunca prosa conversacional:**
   - Prohibido el tono ensayístico con guiones largos (`—`), explicaciones redundantes («Partir encarece siempre —los primeros kilos de cada caja son los más caros—, así que conviene una sola caja llena antes que dos a medio llenar»).
   - Reemplazar por datos directos: `<métrica actual> · <límite o referencia>`.
3. **Hints de formularios y configuración de máximo 1 frase corta:**
   - Si el `label` ya lo dice, borrar el `hint`. Si hay una unidad o default no obvio, dejar solo eso (`Vacío = 100`, `0.03 = 3%`, `Default: 10%`).

### Cambios concretos obligatorios en esta fase

#### 4.1 Agrupar y acortar `components/Sidebar.tsx`
Hoy hay **14 ítems planos** en una sola tira vertical con nombres largos.
- En escritorio (`md:flex-col`), agruparlos en **3 secciones** con encabezado chico discreto (`text-[11px] uppercase tracking-wider text-gray-500 px-3 pt-3 pb-1`, ocultos en la barra horizontal móvil `hidden md:block` para que en teléfono siga siendo una fila limpia):
  1. **Operación**
     - `Inicio` (`/`)
     - `Presupuestos` (`/presupuestos`)
     - `Ventas` (`/ventas`)
     - `Envíos` (`/envios` — antes «Envíos y embarques»)
  2. **Stock y catálogo**
     - `Inventario` (`/inventario`)
     - `Productos` (`/products`)
     - `Ensambles` (`/groups`)
     - `Espera` (`/esperas` — antes «Lista de espera»)
  3. **Gestión**
     - `Contabilidad` (`/contabilidad`)
     - `Resultados` (`/resultados`)
     - `Clientes` (`/clientes`)
     - `Proveedores` (`/suppliers`)
     - `Simulador` (`/simular` — antes «Simular aéreo», ya que también simula express y marítimo)
     - `Ajustes` (`/config` — antes «Configuración»)
- Quitar el subtítulo `Panel de administración` debajo de `Motokira` y el pie `v0.1.0` que solo ocupan alto vertical.

#### 4.2 Limpiar textos largos en pantallas principales
Revisar y recortar específicamente estos archivos (sin cambiar su lógica ni accesibilidad):

1. **`app/(pages)/envios/[id]/page.tsx`:**
   - Reescribir `airTierHint` (líneas 99–145) a **1 sola línea corta (< 80 caracteres)**:
     - `cajas > 1`: `${cajas} cajas (${capKg} kg máx c/u) · ${perKg} prom. — conviene consolidar en 1 caja`
     - `chargeableKg > capKg - 1`: `Caja al tope (${chargeableKg.toFixed(1)}/${capKg} kg) · ${perKg}`
     - `< 11 kg`: `${perKg} · faltan ${(11 - chargeableKg).toFixed(1)} kg para bajar al tramo de 11 kg`
     - `< 20 kg`: `${perKg} · tramo plano${capKg ? ` (tope ${capKg} kg)` : ''}`
     - `>= 20 kg`: `${perKg}${capKg ? ` · quedan ${(capKg - chargeableKg).toFixed(1)} kg hasta el tope` : ''}`
   - Recortar el banner de borrador (líneas 1100–1102) a: `En borrador: confirmá la caja para comprar, pagar o mover etapas.`
   - Recortar notas repetitivas en `SeccionCaja` de las pestañas `Contenido`, `Comprar`, `Envío`, `Llegada` y `Plata` cuando repiten el título de la sección.

2. **`app/(pages)/envios/[id]/maritimo.tsx`:**
   - Recortar explicaciones largas de m³ mínimo, FOB y borrador a 1 línea factual.

3. **`app/(pages)/page.tsx` (`Inicio`):**
   - En `ParaHoy` (línea 283): borrar el subtítulo `Cobros, presupuestos que vencen en 2 días, cajas 14+ días quietas, clientes por avisar y compras` (los chips de cada fila ya dicen qué es cada ítem).
   - En estados vacíos (`Novedades` línea 191 y `ParaHoy` línea 287): dejar `Sin novedades de tracking.` y `Todo al día.` en vez de oraciones largas enumerando lo que no pasó.

4. **`app/(pages)/inventario/page.tsx`:**
   - Borrar el párrafo explicativo debajo de `<h1>Inventario</h1>` (líneas 127–130). Dejar solo los enlaces `Conteo cíclico · Etiquetas de estante`.

5. **`app/(pages)/ventas/page.tsx` y `app/(pages)/ventas/new/page.tsx`:**
   - Borrar el párrafo explicativo debajo del `<h1>` (ej. en `ventas/new/page.tsx` líneas 60–63).

6. **`app/(pages)/presupuestos/page.tsx`, `app/(pages)/esperas/page.tsx`, `app/(pages)/resultados/page.tsx`, `app/(pages)/contabilidad/page.tsx`, `app/(pages)/suppliers/page.tsx`:**
   - Eliminar subtítulos tipo tutorial debajo del `<h1>` y explicaciones largas en tarjetas/estados vacíos; conservar únicamente alertas accionables y datos numéricos.

7. **`app/(pages)/config/campos.ts` (`FIELD_META`) y `app/(pages)/config/page.tsx`:**
   - Acortar todos los `hint` de `FIELD_META` a **1 línea breve** (máx. ~90 caracteres). Ejemplo:
     - `bcv_brecha_pct`: `'Paralelo sobre BCV (%). Define el escalón de descuento en divisas.'`
     - `caja_sin_pesar_tolerancia_pct`: `'Margen (%) para repartir gradualmente entre peso y volumen si la caja no está pesada. Default: 10.'`
     - `reenvio_kilo_tarifa_inr`: `'JSON de tramos [{"hastaKg", "inr", "total"}] o número plano ₹/kg. Vacío = oculta ruta por kilo.'`
     - Aplicar el mismo recorte al resto de claves en `FIELD_META`.

---

## Verificación final obligatoria

1. **Tipos y lint:**
   ```bash
   pnpm typecheck
   pnpm lint
   ```
2. **Suite de reglas de negocio y costeo (incluyendo los casos nuevos de Fase 2 y Fase 3):**
   ```bash
   pnpm check:costeo
   ```
3. **Si la base local Docker está levantada (`pnpm db:up`):**
   ```bash
   pnpm check:libro
   pnpm check:etapas
   ```
4. **Actualizar documentación interna de skills (`.claude/skills/`):**
   - En `.claude/skills/envios/SKILL.md`: reflejar que `cerrarRecepcion` también graba `costoUnitUsd` real en recepciones aéreas/express de stock propio, que `/envios` separa tiempos reales por ruta y crea cajas desde un único modal.
   - En `.claude/skills/costeo/SKILL.md` (o `dinero`/`catalogo` si aplica): anotar que el stock en depósito se valúa y sugiere piso de margen en `/ventas/new` usando `costoStockActual` + `precioVentaDeposito` sin alterar `Product.price` del catálogo.
