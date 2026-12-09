// Vender del depósito (puro, sin DB: lo usan el server, el formulario y check:costeo).
//
// Todo lo que se arma para stock propio terminaba en un callejón sin salida: entraba a
// `Product.stock` y no había forma de sacarlo vendiéndolo. Anotar un `otro_ingreso` y bajar el
// stock a mano dejaba la venta sin costo, sin margen y con el inventario valuado de más.
//
// Una venta directa es un Pedido de tipo 'venta' que nace confirmado y entregado: no hay
// presupuesto que aprobar, ni compra, ni caja. Cada línea es una pieza suelta del depósito (un
// conjunto no tiene stock propio: lo que se guarda son sus piezas) y congela lo que costó, para
// que el margen real de esa venta se pueda leer después sin reconstruirlo. El costo se guarda
// en `PedidoItem.costRealUsd`, que ya significa "lo que costó esta línea": una línea que llegó
// del depósito no tiene compra pendiente, y así ninguna lista de "falta cargar el costo" la
// confunde con una.

const round2 = (n: number) => Math.round(n * 100) / 100

export interface LineaVenta {
  productId: number
  quantity: number
  /** Precio de venta por unidad, en dólares reales. */
  salePrice: number
  /** Lo que costó cada unidad que se saca del depósito. */
  costoUnitUsd: number
}

export interface PiezaEnDeposito {
  id: number
  stock: number
  nameEs: string
  bajajCode: string | null
}

const nombre = (p: PiezaEnDeposito) => p.bajajCode ?? p.nameEs

// Lo que impide hacer esta venta, o null si se puede. Es el chequeo de pantalla; el definitivo
// es el UPDATE con condición sobre el stock, que es el que aguanta dos ventas a la vez.
export function motivoNoVendible(lineas: LineaVenta[], piezas: PiezaEnDeposito[]): string | null {
  if (lineas.length === 0) return 'Agregá al menos una pieza.'
  const porId = new Map(piezas.map(p => [p.id, p]))
  const vistos = new Set<number>()
  for (const l of lineas) {
    const p = porId.get(l.productId)
    if (!p) return `La pieza ${l.productId} ya no existe.`
    if (vistos.has(l.productId)) return `${nombre(p)} aparece dos veces: sumá las cantidades en una sola línea.`
    vistos.add(l.productId)
    if (!Number.isInteger(l.quantity) || l.quantity < 1) return `${nombre(p)}: la cantidad tiene que ser un entero de 1 o más.`
    if (!Number.isFinite(l.salePrice) || l.salePrice < 0) return `${nombre(p)}: el precio de venta no es un número válido.`
    // Sin costo no hay margen, y vacío no es cero: un costo en 0 pasaría por ganancia pura.
    if (!Number.isFinite(l.costoUnitUsd) || l.costoUnitUsd <= 0) {
      return `${nombre(p)}: cargá cuánto costó. Sin costo no se puede saber cuánto se ganó.`
    }
    if (p.stock < l.quantity) {
      return `${nombre(p)}: hay ${p.stock} en el depósito y se piden ${l.quantity}.`
    }
  }
  return null
}

// Lo que costó la línea entera: es lo que va a `costRealUsd`.
export function costoDeLinea(costoUnitUsd: number, quantity: number): number {
  return round2(costoUnitUsd * quantity)
}

export interface ResumenVenta {
  ventaUsd: number
  costoUsd: number
  margenUsd: number
  /** Ganancia sobre el precio de venta (la misma definición de margen que el catálogo). */
  margenPct: number
}

export function resumenVenta(lineas: LineaVenta[]): ResumenVenta {
  const ventaUsd = round2(lineas.reduce((s, l) => s + l.salePrice * l.quantity, 0))
  const costoUsd = round2(lineas.reduce((s, l) => s + costoDeLinea(l.costoUnitUsd, l.quantity), 0))
  const margenUsd = round2(ventaUsd - costoUsd)
  return { ventaUsd, costoUsd, margenUsd, margenPct: ventaUsd > 0 ? (margenUsd / ventaUsd) * 100 : 0 }
}

// ── Servir una línea de un pedido de cliente con lo del depósito ─────────────────────────────
//
// Un pedido por encargo con piezas que YA están en el depósito las mandaba igual a comprar y a
// viajar en una caja. Servir la línea desde el stock saca las piezas del depósito al momento
// (se le reservan al cliente), congela su costo como una venta del depósito (lo que valen en el
// inventario) y la deja "en Venezuela", lista para entregar desde la ficha del pedido. No pasa
// por compra ni por caja. Vale tanto para una pieza suelta como para un conjunto (ensamble)
// cuyas piezas estén todas en stock.

export interface LineaServible {
  productId: number | null
  ensambleId: number | null
  quantity: number
  envioId: number | null
  shippingStatus: string
  costRealUsd: number | null
  desdeStock: boolean
}

export interface PiezaParaServir {
  /** Código o nombre de la pieza, para los mensajes cuando el conjunto lleva varias. */
  etiqueta?: string
  /** Unidades totales que demanda la línea para esta pieza (quantity o bp.quantity × quantity). */
  unidades: number
  /** Unidades disponibles hoy en el depósito. */
  stock: number
  /** Costo unitario vigente en depósito (null = sin costo cargado). */
  costoUnitUsd: number | null
}

// Lo que impide servirla, o null si se puede. El stock es el chequeo de pantalla; el definitivo es
// el UPDATE con condición sobre el stock (moverStock).
export function motivoNoServible(
  l: LineaServible,
  pedido: { tipo: string; status: string },
  piezas: PiezaParaServir[] | null,
  faltan: string[] = [],
): string | null {
  if (pedido.tipo !== 'cliente' || pedido.status !== 'pedido') return 'Solo se sirve una línea de un pedido de cliente confirmado.'
  if (l.desdeStock) return 'Esta línea ya se sirvió con lo del depósito.'
  if (l.costRealUsd != null || l.shippingStatus !== 'pendiente') return 'Esta línea ya se compró: no se sirve con lo del depósito.'
  if (l.envioId != null) return 'Esta línea está en una caja: sacala de la caja antes de servirla con lo del depósito.'
  if (faltan.length > 0) return `No se reconocieron en el catálogo: ${faltan.join(', ')}.`
  if (!piezas || piezas.length === 0) return 'La línea no tiene piezas identificadas en el catálogo.'
  const varias = piezas.length > 1
  for (const p of piezas) {
    const pref = varias && p.etiqueta ? `${p.etiqueta}: ` : ''
    if (p.stock < p.unidades) return `${pref}Hay ${p.stock} en el depósito y la línea lleva ${p.unidades}.`
    // Sin costo no hay margen, y vacío no es cero (igual que en una venta del depósito).
    if (p.costoUnitUsd == null || !(p.costoUnitUsd > 0)) {
      return `${pref}La pieza no tiene costo cargado: sin costo no se sabría cuánto se ganó.`
    }
  }
  return null
}

/** Costo total de una línea servida con una o varias piezas del depósito. */
export function costoDePiezas(piezas: { costoUnitUsd: number; unidades: number }[]): number {
  return round2(piezas.reduce((s, p) => s + costoDeLinea(p.costoUnitUsd, p.unidades), 0))
}

/** Cuántos juegos completos (de 1 unidad de la línea) alcanza a cubrir el depósito. */
export function juegosEnDeposito(
  piezas: { stock: number; unidades: number }[],
  cantidadLinea: number,
): number {
  if (piezas.length === 0 || cantidadLinea <= 0) return 0
  let min = Infinity
  for (const p of piezas) {
    const porJuego = p.unidades / cantidadLinea
    if (porJuego <= 0) continue
    min = Math.min(min, Math.floor(p.stock / porJuego))
  }
  return Number.isFinite(min) ? Math.max(0, min) : 0
}

// Cuánto suma al carrito de Vender (/escanear/venta) una lectura de `cantidad` unidades: lo que
// dice la etiqueta, sin pasar de lo que hay en el depósito menos lo que ya está en el carrito.
export function cuantoSumar(cantidad: number, stock: number, enCarrito: number): number {
  return Math.max(0, Math.min(cantidad, stock - enCarrito))
}

// ── Costo real en depósito (capas FIFO vigentes) y piso de margen al vender ──────────────────

export interface EntradaStockCosto {
  /** Unidades positivas de una entrada de compra/recepción/alta/saldo_inicial (de más reciente a más vieja). */
  cantidad: number
  /** null = entrada vieja sin costo registrado; usa fallbackCatalogoUsd. */
  costoUnitUsd: number | null
  motivo: string
}

const MOTIVOS_ENTRADA_COSTO = new Set([
  'recepcion', 'entrega_propio', 'alta', 'saldo_inicial', 'ajuste', 'conteo', 'edicion_pedido',
])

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
): number | null {
  const fallback =
    fallbackCatalogoUsd != null && Number.isFinite(fallbackCatalogoUsd) && fallbackCatalogoUsd > 0
      ? fallbackCatalogoUsd
      : null

  if (stockActual <= 0) return fallback != null ? round2(fallback) : null

  const entradas = entradasRecientesPrimero.filter(
    e => e.cantidad > 0 && MOTIVOS_ENTRADA_COSTO.has(e.motivo),
  )

  let restante = stockActual
  let sumaCosto = 0
  let cubierto = 0

  for (const e of entradas) {
    if (restante <= 0) break
    const tomar = Math.min(restante, e.cantidad)
    const costoCapa =
      e.costoUnitUsd != null && Number.isFinite(e.costoUnitUsd) && e.costoUnitUsd > 0
        ? e.costoUnitUsd
        : fallback
    if (costoCapa == null || !(costoCapa > 0)) {
      return fallback != null ? round2(fallback) : null
    }
    sumaCosto += tomar * costoCapa
    cubierto += tomar
    restante -= tomar
  }

  if (restante > 0) {
    if (fallback != null) {
      sumaCosto += restante * fallback
      cubierto += restante
    } else if (cubierto === 0) {
      return null
    }
  }

  const promedio = cubierto > 0 ? sumaCosto / cubierto : 0
  return promedio > 0 ? round2(promedio) : (fallback != null ? round2(fallback) : null)
}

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
}): PrecioDeposito {
  const catalogo = round2(Math.max(0, Number.isFinite(opts.precioCatalogoUsd) ? opts.precioCatalogoUsd : 0))
  const piso =
    opts.costoStockUsd != null &&
    Number.isFinite(opts.costoStockUsd) &&
    opts.costoStockUsd > 0 &&
    Number.isFinite(opts.margen) &&
    opts.margen >= 0 &&
    opts.margen < 0.95
      ? round2(opts.costoStockUsd / (1 - opts.margen))
      : null

  if (piso != null && piso > catalogo + 0.01) {
    return { precioSugeridoUsd: piso, ajustadoPorCosto: true, pisoMargenUsd: piso }
  }
  return { precioSugeridoUsd: catalogo, ajustadoPorCosto: false, pisoMargenUsd: piso }
}

