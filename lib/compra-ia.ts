// ─────────────────────────────────────────────────────────────────────────────
// Conciliación rápida de compras con IA para una caja (/envios/[id]).
//
// Puro, sin Prisma ni DB: corre en el navegador (vista previa inmediata al pegar la
// respuesta de la IA) y se verifica con `pnpm check:costeo`.
//
// El flujo divide responsabilidades a propósito:
//   · La IA lee el documento desordenado (captura de 99rpm, PDF, WhatsApp, lista) y lo
//     cruza contra lo que falta comprar en esta caja para devolver `{ comprados: [{ sku, qty }] }`
//     más monto/fecha/nota opcionales.
//   · Este módulo aplica las reglas deterministas del negocio: cruce por SKU y alternos,
//     expansión de conjuntos (bundleItems), prioridad cliente → stock propio y pedido más
//     viejo primero (espejo de repartirSinStock / repartirConteo), detección de líneas
//     parciales, sobrantes y cálculo exacto de lo que todavía falta comprar.
// ─────────────────────────────────────────────────────────────────────────────

import { extractJson } from './json-ia'
import { toStr } from './parse'
import { normSku } from './sin-stock'

export interface PiezaParaCompra {
  /** Código principal del catálogo (o null si la pieza no tiene código). */
  sku: string | null
  /** Otros códigos equivalentes de la misma pieza (altSku / confirmados). */
  altSkus: string[]
  /** Etiqueta exacta de la pieza dentro de bundleItems (etiquetaPieza); null si es pieza suelta. */
  etiqueta: string | null
  nombre: string
  /** Unidades físicas que exige esta línea (pieza suelta = quantity; conjunto = bp.quantity * quantity). */
  unidades: number
}

export interface LineaParaCompra {
  itemId: number
  pedidoId: number
  clientName: string
  propio: boolean
  nombre: string
  sku: string | null
  quantity: number
  esConjunto: boolean
  estimadoUsd: number
  shippingStatus: string
  /** Etapa siguiente si está en 'pendiente' (camino_shoppre / camino_usa / en_venezuela); null si ya avanzó. */
  siguienteEtapa: string | null
  /** Bloqueada por incidencia 'no_disponible' abierta: no se compra hasta resolverla. */
  bloqueada: boolean
  piezas: PiezaParaCompra[]
}

export interface PendientePromptItem {
  sku: string | null
  altSkus?: string[]
  /** Solo presente cuando sku es null, para referenciar la línea sin ambigüedad. */
  itemId?: number
  nombre: string
  qtyPendiente: number
}

export interface CompraIaFila {
  sku: string | null
  skuAlt: string | null
  itemId: number | null
  qty: number
  nombre: string | null
}

export interface CompraIaEntrada {
  comprados: CompraIaFila[]
  noReconocidos: { texto: string; qty: number; motivo: string | null }[]
  errores: string[]
  avisos: string[]
}

export interface PiezaEstadoCompra {
  sku: string | null
  etiqueta: string | null
  nombre: string
  pedidas: number
  compradas: number
  faltan: number
}

export interface LineaConciliada {
  linea: LineaParaCompra
  estado: 'completa' | 'parcial' | 'pendiente'
  piezas: PiezaEstadoCompra[]
}

export interface SobranteCompra {
  sku: string | null
  nombre: string
  compradas: number
  necesarias: number
  sobran: number
}

export interface NoEnCajaCompra {
  sku: string | null
  itemId: number | null
  nombre: string | null
  qty: number
  motivo: 'no_en_caja' | 'bloqueada'
}

export interface FaltanteSku {
  clave: string
  sku: string | null
  nombre: string
  qty: number
  pedidos: number[]
}

export interface ConciliacionCompra {
  completas: LineaConciliada[]
  parciales: LineaConciliada[]
  pendientes: LineaConciliada[]
  sobrantes: SobranteCompra[]
  noEnCaja: NoEnCajaCompra[]
  faltanPorSku: FaltanteSku[]
}

const CLAVES_SKU = ['sku', 'bajajCode', 'code', 'codigo', 'código', 'partNumber', 'part_number']
const CLAVES_ALT = ['skuAlt', 'altSku', 'codigoAlt', 'sku2', 'alt']
const CLAVES_ITEM_ID = ['itemId', 'item_id', 'lineaId', 'linea_id', 'id']
const CLAVES_QTY = ['qty', 'quantity', 'cantidad', 'cant', 'unidades', 'compradas', 'bought']
const CLAVES_NOM = ['nombre', 'name', 'descripcion', 'descripción', 'description', 'detalle', 'texto']
const CLAVES_MOTIVO = ['motivo', 'reason', 'nota', 'note']

const NO_ES_PIEZA = /^(shipping|freight|env[ií]o|flete|total|subtotal|tax|taxes|impuesto|gst|igst|handling|packing|discount|descuento|comisi[óo]n|commission)$/i
const PARECE_CODIGO = /^[A-Za-z0-9][A-Za-z0-9./\- ]{2,23}$/

function primero(o: Record<string, unknown>, claves: string[]): unknown {
  for (const k of claves) if (o[k] !== undefined && o[k] !== null && o[k] !== '') return o[k]
  return undefined
}

function parseEnteroPositivo(v: unknown): number | null {
  if (v == null || v === '') return null
  const n = typeof v === 'string' ? Number(v.trim()) : Number(v)
  return Number.isInteger(n) && n > 0 ? n : null
}

// Distingue explícitamente 0 (no se compró → ignorar) de ausente (asumir 1) y de ilegible.
function parseQtyComprada(v: unknown): { kind: 'ok'; qty: number } | { kind: 'cero' } | { kind: 'invalido' } {
  if (v === undefined || v === null || v === '') return { kind: 'ok', qty: 1 }
  const n = typeof v === 'string'
    ? Number(v.trim().replace(/^x/i, '').replace(/,/g, '.'))
    : Number(v)
  if (!Number.isFinite(n)) return { kind: 'invalido' }
  if (n === 0) return { kind: 'cero' }
  if (n < 0) return { kind: 'invalido' }
  const q = Math.round(n)
  return q >= 1 ? { kind: 'ok', qty: q } : { kind: 'cero' }
}

function esMarcadaNoComprada(o: Record<string, unknown>): boolean {
  if (o.comprado === false || o.comprada === false || o.bought === false) return true
  const st = toStr(o.estado ?? o.status)?.toLowerCase()
  if (st && /^(faltante|falta|pendiente|no_comprado|no comprado|sin_stock|sin stock|out_of_stock|agotado|cancelado|missing)$/.test(st)) {
    return true
  }
  return false
}

const entradaVacia = (): CompraIaEntrada => ({
  comprados: [],
  noReconocidos: [],
  errores: [],
  avisos: [],
})

function normalizarComprados(filas: unknown[], out: CompraIaEntrada) {
  const porClave = new Map<string, CompraIaFila>()

  for (const [i, fila] of filas.entries()) {
    if (fila == null) continue
    const nFila = i + 1
    const o: Record<string, unknown> = typeof fila === 'object'
      ? (fila as Record<string, unknown>)
      : { sku: fila }

    if (esMarcadaNoComprada(o)) continue

    const nombre = toStr(primero(o, CLAVES_NOM))
    const skuRaw = toStr(primero(o, CLAVES_SKU))
    const skuAlt = toStr(primero(o, CLAVES_ALT))
    const itemId = parseEnteroPositivo(primero(o, CLAVES_ITEM_ID))

    const qtyRes = parseQtyComprada(primero(o, CLAVES_QTY))
    if (qtyRes.kind === 'cero') continue
    if (qtyRes.kind === 'invalido') {
      out.avisos.push(`Fila ${nFila} (${skuRaw ?? nombre ?? 'sin código'}): cantidad ilegible, se ignoró.`)
      continue
    }
    const qty = qtyRes.qty

    if (!skuRaw && itemId == null) {
      if (nombre) out.noReconocidos.push({ texto: nombre, qty, motivo: 'sin código SKU' })
      else out.avisos.push(`Fila ${nFila}: sin código ni descripción, se ignoró.`)
      continue
    }

    if (skuRaw && (NO_ES_PIEZA.test(skuRaw) || (nombre != null && NO_ES_PIEZA.test(nombre) && !PARECE_CODIGO.test(skuRaw)))) {
      out.avisos.push(`«${skuRaw}» no es una pieza (flete, impuesto o total): se ignoró.`)
      continue
    }

    if (skuRaw && !PARECE_CODIGO.test(skuRaw) && itemId == null) {
      out.noReconocidos.push({ texto: nombre ?? skuRaw, qty, motivo: 'no parece un código SKU' })
      continue
    }

    const sku = skuRaw && PARECE_CODIGO.test(skuRaw) ? skuRaw.trim() : null
    const clave = sku ? `sku:${normSku(sku)}` : `item:${itemId}`
    const prev = porClave.get(clave)
    if (prev) {
      prev.qty += qty
      if (!prev.skuAlt && skuAlt) prev.skuAlt = skuAlt
      if (!prev.nombre && nombre) prev.nombre = nombre
      out.avisos.push(`«${sku ?? `#${itemId}`}» aparecía repetido: se sumaron las cantidades (${prev.qty}).`)
      continue
    }
    porClave.set(clave, { sku, skuAlt, itemId: sku ? null : itemId, qty, nombre })
  }

  out.comprados = [...porClave.values()]
}

function parseTextoPlano(raw: string): CompraIaEntrada {
  const out = entradaVacia()
  const filas: unknown[] = []
  for (const cruda of raw.split(/\r?\n/)) {
    const linea = cruda.trim()
    if (!linea || linea.startsWith('#') || linea.startsWith('//')) continue
    const partes = linea.split(/[\t,;|]+|\s{2,}|\s+/).filter(Boolean)
    if (partes.length === 0) continue
    const sku = partes[0].replace(/[.:]+$/, '')
    const conCantidad = partes.slice(1).find(p => /^x?\d+$/i.test(p))
    const nombre = partes.slice(1).filter(p => p !== conCantidad).join(' ')
    filas.push({ sku, qty: conCantidad ? conCantidad.replace(/^x/i, '') : 1, nombre: nombre || null })
  }
  normalizarComprados(filas, out)
  if (out.comprados.length > 0) {
    out.avisos.unshift('No era JSON válido, así que se leyó como texto (un código por línea). Revisá las cantidades.')
  } else if (out.noReconocidos.length === 0) {
    out.errores.push('No pude leer la respuesta: pegá el bloque JSON que devolvió la IA (o una lista con un SKU por línea).')
  }
  return out
}

/**
 * Parsea la respuesta pegada de la IA (puede incluir texto/razonamiento alrededor del bloque ```json```).
 * Si no es JSON válido, intenta leer texto plano (un código por línea).
 */
export function parseCompraIa(raw: string): CompraIaEntrada {
  const texto = raw.trim()
  if (!texto) {
    const v = entradaVacia()
    v.errores.push('Pegá la respuesta de la IA para analizarla.')
    return v
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(extractJson(texto))
  } catch {
    return parseTextoPlano(texto)
  }

  const out = entradaVacia()
  let filas: unknown[] = []
  let noRecCrudo: unknown[] = []

  if (Array.isArray(parsed)) {
    filas = parsed
  } else if (parsed && typeof parsed === 'object') {
    const o = parsed as Record<string, unknown>
    for (const k of ['comprados', 'compradas', 'items', 'piezas', 'lineas', 'líneas', 'productos', 'bought']) {
      if (Array.isArray(o[k])) { filas = o[k] as unknown[]; break }
    }
    for (const k of ['noReconocidos', 'no_reconocidos', 'sinCodigo', 'sinCódigo', 'sin_codigo', 'unmatched', 'extras']) {
      if (Array.isArray(o[k])) { noRecCrudo = o[k] as unknown[]; break }
    }

    // Un objeto suelto con sku/qty (sin envoltorio de array) también se tolera.
    if (filas.length === 0 && noRecCrudo.length === 0 && (primero(o, CLAVES_SKU) != null || primero(o, CLAVES_ITEM_ID) != null)) {
      filas = [o]
    }
  }

  normalizarComprados(filas, out)

  for (const f of noRecCrudo) {
    if (f == null) continue
    const o: Record<string, unknown> = typeof f === 'object' ? (f as Record<string, unknown>) : { texto: f }
    const textoItem = toStr(primero(o, CLAVES_NOM)) ?? toStr(primero(o, CLAVES_SKU))
    if (!textoItem) continue
    const q = parseQtyComprada(primero(o, CLAVES_QTY))
    out.noReconocidos.push({
      texto: textoItem,
      qty: q.kind === 'ok' ? q.qty : 1,
      motivo: toStr(primero(o, CLAVES_MOTIVO)),
    })
  }

  if (out.comprados.length === 0 && out.noReconocidos.length === 0 && out.errores.length === 0) {
    out.errores.push('El JSON se leyó bien, pero la lista «comprados» vino vacía.')
  }
  return out
}

/**
 * Consolida las piezas pendientes de las líneas elegibles (no bloqueadas) para pasarle una lista
 * corta y exacta a la IA junto con el prompt.
 */
export function construirPendientesPrompt(lineas: LineaParaCompra[]): PendientePromptItem[] {
  const porClave = new Map<string, PendientePromptItem>()

  for (const l of lineas) {
    if (l.bloqueada) continue
    for (const p of l.piezas) {
      const nSku = p.sku ? normSku(p.sku) : null
      const clave = nSku ? `sku:${nSku}` : `item:${l.itemId}`
      const prev = porClave.get(clave)
      if (prev) {
        prev.qtyPendiente += p.unidades
        if (p.altSkus.length > 0) {
          const set = new Set(prev.altSkus ?? [])
          for (const a of p.altSkus) if (normSku(a) !== nSku) set.add(a)
          if (set.size > 0) prev.altSkus = [...set]
        }
      } else {
        const alts = p.altSkus.filter(a => !nSku || normSku(a) !== nSku)
        porClave.set(clave, {
          sku: p.sku,
          ...(alts.length > 0 ? { altSkus: [...new Set(alts)] } : {}),
          ...(nSku ? {} : { itemId: l.itemId }),
          nombre: p.nombre,
          qtyPendiente: p.unidades,
        })
      }
    }
  }

  return [...porClave.values()].sort((a, b) => (a.sku ?? a.nombre).localeCompare(b.sku ?? b.nombre))
}

// Clave canónica de una pieza física dentro de esta caja: si tiene SKU, su normSku principal;
// si no tiene SKU, el itemId de su línea (nunca colisiona con otra pieza sin código).
function clavePieza(sku: string | null, itemId: number): string {
  return sku ? `sku:${normSku(sku)}` : `item:${itemId}`
}

/**
 * Cruza la lista parseada de la IA contra las líneas pendientes de la caja.
 *
 * Prioridad de asignación (espejo de repartirSinStock / repartirConteo):
 *   1. Pedidos de clientes antes que stock propio.
 *   2. Pedido más viejo primero (pedidoId ascendente), así el que pagó primero se cubre primero.
 *
 * Pasada 1: cubre líneas COMPLETAS (en un conjunto tienen que estar TODAS sus piezas).
 * Pasada 2: asigna unidades sobrantes del pool a líneas restantes para detectar PARCIALES
 *           y calcular con precisión qué falta comprar.
 */
export function conciliarCompra(lineas: LineaParaCompra[], entrada: CompraIaEntrada): ConciliacionCompra {
  // Mapa de cualquier SKU (principal o alterno) → clave canónica en la caja.
  const aliasACanonico = new Map<string, { clave: string; sku: string; nombre: string }>()
  const bloqueadasPorAlias = new Set<string>()
  const bloqueadasPorItem = new Set<number>()
  const necesariasPorClave = new Map<string, { sku: string | null; nombre: string; qty: number }>()

  const elegibles = lineas.filter(l => !l.bloqueada)
  const bloqueadas = lineas.filter(l => l.bloqueada)

  for (const l of elegibles) {
    for (const p of l.piezas) {
      const c = clavePieza(p.sku, l.itemId)
      const prev = necesariasPorClave.get(c)
      if (prev) prev.qty += p.unidades
      else necesariasPorClave.set(c, { sku: p.sku, nombre: p.nombre, qty: p.unidades })

      if (p.sku) {
        const info = { clave: c, sku: p.sku, nombre: p.nombre }
        const n = normSku(p.sku)
        if (!aliasACanonico.has(n)) aliasACanonico.set(n, info)
        for (const alt of p.altSkus) {
          const na = normSku(alt)
          if (na && !aliasACanonico.has(na)) aliasACanonico.set(na, info)
        }
      }
    }
  }

  for (const l of bloqueadas) {
    bloqueadasPorItem.add(l.itemId)
    for (const p of l.piezas) {
      if (p.sku) {
        bloqueadasPorAlias.add(normSku(p.sku))
        for (const alt of p.altSkus) bloqueadasPorAlias.add(normSku(alt))
      }
    }
  }

  // Pool de unidades compradas, ya mapeadas a las claves canónicas de esta caja.
  const pool = new Map<string, number>()
  const compradasTotales = new Map<string, number>()
  const noEnCaja: NoEnCajaCompra[] = []

  const elegiblesPorItem = new Set(elegibles.map(l => l.itemId))

  for (const f of entrada.comprados) {
    let claveDestino: string | null = null
    if (f.sku) {
      const m = aliasACanonico.get(normSku(f.sku))
      if (m) claveDestino = m.clave
    }
    if (!claveDestino && f.skuAlt) {
      const m = aliasACanonico.get(normSku(f.skuAlt))
      if (m) claveDestino = m.clave
    }
    if (!claveDestino && f.itemId != null && elegiblesPorItem.has(f.itemId)) {
      const linea = elegibles.find(l => l.itemId === f.itemId)!
      // Si se refirió por itemId a una pieza suelta con SKU, lo sumamos a la clave de ese SKU.
      claveDestino = linea.piezas.length === 1
        ? clavePieza(linea.piezas[0].sku, linea.itemId)
        : `item:${linea.itemId}`
    }

    if (!claveDestino) {
      const esBloqueada =
        (f.sku != null && bloqueadasPorAlias.has(normSku(f.sku))) ||
        (f.skuAlt != null && bloqueadasPorAlias.has(normSku(f.skuAlt))) ||
        (f.itemId != null && bloqueadasPorItem.has(f.itemId))
      noEnCaja.push({
        sku: f.sku,
        itemId: f.itemId,
        nombre: f.nombre,
        qty: f.qty,
        motivo: esBloqueada ? 'bloqueada' : 'no_en_caja',
      })
      continue
    }

    pool.set(claveDestino, (pool.get(claveDestino) ?? 0) + f.qty)
    compradasTotales.set(claveDestino, (compradasTotales.get(claveDestino) ?? 0) + f.qty)
  }

  // Orden de prioridad: clientes antes que stock propio, pedido más viejo primero.
  const ordenadas = [...elegibles].sort((a, b) => {
    if (a.propio !== b.propio) return a.propio ? 1 : -1
    if (a.pedidoId !== b.pedidoId) return a.pedidoId - b.pedidoId
    return a.itemId - b.itemId
  })

  // Requisitos agrupados por clave dentro de una línea (un conjunto puede repetir el mismo SKU en dos subgrupos).
  const requisitosDe = (l: LineaParaCompra) => {
    const m = new Map<string, { sku: string | null; etiqueta: string | null; nombre: string; pedidas: number }>()
    for (const p of l.piezas) {
      const c = clavePieza(p.sku, l.itemId)
      const prev = m.get(c)
      if (prev) prev.pedidas += p.unidades
      else m.set(c, { sku: p.sku, etiqueta: p.etiqueta, nombre: p.nombre, pedidas: p.unidades })
    }
    return m
  }

  const completas: LineaConciliada[] = []
  const restantes: LineaParaCompra[] = []

  // Pasada 1: líneas que se cubren ENTERAS.
  for (const l of ordenadas) {
    const req = requisitosDe(l)
    // Caso especial: un conjunto matcheado directamente por `item:<itemId>` (sin SKU por pieza).
    const directItemKey = `item:${l.itemId}`
    if (l.esConjunto && (pool.get(directItemKey) ?? 0) >= l.quantity) {
      pool.set(directItemKey, (pool.get(directItemKey) ?? 0) - l.quantity)
      completas.push({
        linea: l,
        estado: 'completa',
        piezas: [...req.values()].map(r => ({ ...r, compradas: r.pedidas, faltan: 0 })),
      })
      continue
    }

    let cubreEntera = req.size > 0
    for (const [clave, r] of req) {
      if ((pool.get(clave) ?? 0) < r.pedidas) { cubreEntera = false; break }
    }
    if (cubreEntera) {
      for (const [clave, r] of req) {
        pool.set(clave, (pool.get(clave) ?? 0) - r.pedidas)
      }
      completas.push({
        linea: l,
        estado: 'completa',
        piezas: [...req.values()].map(r => ({ ...r, compradas: r.pedidas, faltan: 0 })),
      })
    } else {
      restantes.push(l)
    }
  }

  // Pasada 2: líneas parcialmente cubiertas vs totalmente pendientes.
  const parciales: LineaConciliada[] = []
  const pendientes: LineaConciliada[] = []

  for (const l of restantes) {
    const req = requisitosDe(l)
    const piezasEstado: PiezaEstadoCompra[] = []
    let algoCubierto = false

    for (const [clave, r] of req) {
      const disp = pool.get(clave) ?? 0
      const toma = Math.min(disp, r.pedidas)
      if (toma > 0) {
        pool.set(clave, disp - toma)
        algoCubierto = true
      }
      piezasEstado.push({
        sku: r.sku,
        etiqueta: r.etiqueta,
        nombre: r.nombre,
        pedidas: r.pedidas,
        compradas: toma,
        faltan: r.pedidas - toma,
      })
    }

    if (algoCubierto) parciales.push({ linea: l, estado: 'parcial', piezas: piezasEstado })
    else pendientes.push({ linea: l, estado: 'pendiente', piezas: piezasEstado })
  }

  // Sobrantes: el JSON traía más unidades de un SKU que las pendientes en la caja.
  const sobrantes: SobranteCompra[] = []
  for (const [clave, sobran] of pool) {
    if (sobran <= 0) continue
    const nec = necesariasPorClave.get(clave)
    sobrantes.push({
      sku: nec?.sku ?? null,
      nombre: nec?.nombre ?? clave,
      compradas: compradasTotales.get(clave) ?? sobran,
      necesarias: nec?.qty ?? 0,
      sobran,
    })
  }

  // Resumen consolidado de lo que falta comprar (parciales + pendientes).
  const faltanPorSku = consolidarFaltantes([...parciales, ...pendientes])

  return { completas, parciales, pendientes, sobrantes, noEnCaja, faltanPorSku }
}

function consolidarFaltantes(items: LineaConciliada[]): FaltanteSku[] {
  const mapa = new Map<string, FaltanteSku>()
  for (const c of items) {
    for (const p of c.piezas) {
      if (p.faltan <= 0) continue
      const clave = p.sku ? `sku:${normSku(p.sku)}` : `nom:${p.nombre.toLowerCase()}`
      const prev = mapa.get(clave)
      if (prev) {
        prev.qty += p.faltan
        if (!prev.pedidos.includes(c.linea.pedidoId)) prev.pedidos.push(c.linea.pedidoId)
      } else {
        mapa.set(clave, {
          clave,
          sku: p.sku,
          nombre: p.nombre,
          qty: p.faltan,
          pedidos: [c.linea.pedidoId],
        })
      }
    }
  }
  return [...mapa.values()]
    .map(f => ({ ...f, pedidos: [...f.pedidos].sort((a, b) => a - b) }))
    .sort((a, b) => (a.sku ?? a.nombre).localeCompare(b.sku ?? b.nombre))
}

/**
 * Calcula qué queda pendiente por comprar según las líneas que el usuario dejó tildadas
 * en la vista previa (en vivo al tildar/destildar).
 */
export function resumirFaltantesTrasSeleccion(
  lineas: LineaParaCompra[],
  seleccionadas: ReadonlySet<number>,
): FaltanteSku[] {
  const restantes: LineaConciliada[] = lineas
    .filter(l => !l.bloqueada && !seleccionadas.has(l.itemId))
    .map(l => ({
      linea: l,
      estado: 'pendiente',
      piezas: l.piezas.map(p => ({
        sku: p.sku,
        etiqueta: p.etiqueta,
        nombre: p.nombre,
        pedidas: p.unidades,
        compradas: 0,
        faltan: p.unidades,
      })),
    }))
  return consolidarFaltantes(restantes)
}
