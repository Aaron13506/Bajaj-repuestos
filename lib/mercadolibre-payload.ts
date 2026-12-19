// ─────────────────────────────────────────────────────────────────────────────
// Construcción pura de payloads y reglas para la API oficial de MercadoLibre
// Venezuela (MLV). Sin red ni DB — testeado en `scripts/check-costeo.ts`.
//
// Reglas aplicadas:
//  - Moneda: USD (`currency_id: 'USD'`), precio en USD BCV con comisión ya cargada.
//  - Tipo de publicación: Premium (`gold_pro`, 12%) o Clásica (`gold_special`, 10%).
//  - Sin Mercado Envíos ni Envío Gratis por ahora (`mode: 'not_specified'`, `local_pick_up: true`).
//  - Descripciones en texto plano estricto (ML rechaza HTML y emojis).
//  - Pausar envía `{ status: 'paused' }` (no `available_quantity: 0` porque algunas
//    categorías MLV rechazan 0 en PUT).
// ─────────────────────────────────────────────────────────────────────────────

import { TIPO_ML_API_ID, type TipoPublicacionMl } from './canales-precio'
import { formatModels, toModelIds } from './modelo'
import { recortarTitulo, TITULO_MAX_CHARS } from './plantilla-publicacion'
import type { CambioDetectado } from './reconciliar-publicaciones'
import {
  analizarCodigoSku,
  esCodigoBajajOem,
  marcaDefaultPorTipo,
  resolverTipoProducto,
  type TipoProductoVenta,
} from './tipo-producto'

export const ML_SITE_ID = 'MLV'
export const ML_CURRENCY_ID = 'USD'
export const ML_MAX_FOTOS = 10
export const ML_TOLERANCIA_COMISION_PTS = 0.5

const round2 = (n: number) => Math.round(n * 100) / 100

export interface MlAtributo {
  id: string
  value_id?: string
  value_name?: string
}

export interface PayloadCrearItemMl {
  title: string
  category_id: string
  price: number
  currency_id: typeof ML_CURRENCY_ID
  available_quantity: number
  buying_mode: 'buy_it_now'
  condition: 'new' | 'used'
  listing_type_id: 'gold_pro' | 'gold_special'
  pictures: { source: string }[]
  shipping: {
    mode: 'not_specified'
    local_pick_up: boolean
    free_shipping: boolean
  }
  attributes: MlAtributo[]
}

export interface InputCrearItemMl {
  titulo: string
  categoryId: string
  precioBcv: number
  stock: number
  condicion: string
  tipoMl: TipoPublicacionMl
  urlsFotos: string[]
  marca: string
  tipoProducto?: TipoProductoVenta | string | null
  bajajCode: string | null
  altSku: string | null
  sourceUrl?: string | null
  compatibleModels: string | null
  ensambles?: readonly (string | null | undefined)[] | null
}

/**
 * Limpia una descripción para cumplir las reglas estrictas de `plain_text` de ML:
 * sin etiquetas HTML, sin emojis/símbolos fuera de BMP, saltos de línea UNIX.
 */
export function sanitizarTextoPlanoMl(texto: string): string {
  return texto
    .replace(/\r\n?/g, '\n')
    .replace(/<[^>]+>/g, ' ')
    // Surrogate pairs (emojis modernos), dingbats/misc symbols y selectores de variación.
    .replace(/[\uD800-\uDFFF]/g, '')
    .replace(/[\u2600-\u27BF\uFE00-\uFE0F\u200D]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * Construye los atributos base del anuncio para MLV.
 * Solo envía `PART_NUMBER` y `OEM` cuando es repuesto original Bajaj con código OEM real;
 * los SKUs internos (ej. `AMZD4002`, `MEGN2502`) van como `SELLER_SKU`.
 */
export function construirAtributosMl(input: {
  marca: string
  condicion: string
  tipoProducto?: TipoProductoVenta | string | null
  bajajCode: string | null
  altSku: string | null
  sourceUrl?: string | null
  compatibleModels: string | null
  ensambles?: readonly (string | null | undefined)[] | null
}): MlAtributo[] {
  const attrs: MlAtributo[] = []
  const tipo = resolverTipoProducto(input.tipoProducto, {
    bajajCode: input.bajajCode,
    sourceUrl: input.sourceUrl,
    ensambles: input.ensambles,
  })
  const marca = input.marca.trim() || marcaDefaultPorTipo(tipo)
  attrs.push({ id: 'BRAND', value_name: marca })

  const skuInfo = analizarCodigoSku(input.bajajCode, input.sourceUrl)
  if (skuInfo.codigo) {
    // SELLER_SKU siempre se envía para orden interno del vendedor.
    attrs.push({ id: 'SELLER_SKU', value_name: skuInfo.codigo })
    // PART_NUMBER y OEM públicos solo para repuestos originales Bajaj con código OEM real.
    if (tipo === 'original_bajaj' && skuInfo.esCodigoBajajOem) {
      const altOem = esCodigoBajajOem(input.altSku) ? input.altSku?.trim() : null
      attrs.push({ id: 'PART_NUMBER', value_name: skuInfo.codigo })
      attrs.push({ id: 'OEM', value_name: altOem ? `${skuInfo.codigo} / ${altOem}` : skuInfo.codigo })
    }
  }

  const modelosIds = toModelIds(input.compatibleModels)
  const modeloTexto = modelosIds.length > 0
    ? formatModels(modelosIds)
    : (input.compatibleModels?.trim() ?? '')
  if (modeloTexto) {
    attrs.push({ id: 'MODEL', value_name: recortarTitulo(modeloTexto, 60) })
  }

  attrs.push({
    id: 'ITEM_CONDITION',
    value_id: input.condicion === 'usado' ? '2230581' : '2230284',
  })

  return attrs
}

/** Arma el JSON exacto para `POST /items` en MLV. */
export function construirPayloadCrearItemMl(input: InputCrearItemMl): PayloadCrearItemMl {
  const fotos = input.urlsFotos
    .map(u => u.trim())
    .filter(Boolean)
    .slice(0, ML_MAX_FOTOS)
    .map(source => ({ source }))

  return {
    title: recortarTitulo(input.titulo, TITULO_MAX_CHARS),
    category_id: input.categoryId.trim(),
    price: round2(input.precioBcv),
    currency_id: ML_CURRENCY_ID,
    available_quantity: Math.max(1, Math.floor(input.stock)),
    buying_mode: 'buy_it_now',
    condition: input.condicion === 'usado' ? 'used' : 'new',
    listing_type_id: TIPO_ML_API_ID[input.tipoMl],
    pictures: fotos,
    shipping: {
      mode: 'not_specified',
      local_pick_up: true,
      free_shipping: false,
    },
    attributes: construirAtributosMl({
      marca: input.marca,
      condicion: input.condicion,
      tipoProducto: input.tipoProducto,
      bajajCode: input.bajajCode,
      altSku: input.altSku,
      sourceUrl: input.sourceUrl,
      compatibleModels: input.compatibleModels,
      ensambles: input.ensambles,
    }),
  }
}

export interface PayloadActualizarItemMl {
  status?: 'active' | 'paused'
  price?: number
  available_quantity?: number
  title?: string
  pictures?: { source: string }[]
}

export interface PlanUpdateMl {
  body: PayloadActualizarItemMl
  actualizarDescripcion: boolean
}

/**
 * Construye el `PUT /items/{id}` mínimo necesario según la acción de sincronización.
 * Para `pausar`, solo cambia `status: 'paused'` para evitar rechazos por stock 0.
 */
export function construirPayloadActualizarItemMl(input: {
  accion: 'pausar' | 'reactivar' | 'actualizar'
  cambios: CambioDetectado[]
  precioBcv: number | null
  stock: number
  titulo: string | null
  urlsFotos: string[]
  contenidoCambio?: boolean
}): PlanUpdateMl {
  if (input.accion === 'pausar') {
    return {
      body: { status: 'paused' },
      actualizarDescripcion: false,
    }
  }

  const fotos = input.urlsFotos
    .map(u => u.trim())
    .filter(Boolean)
    .slice(0, ML_MAX_FOTOS)
    .map(source => ({ source }))

  if (input.accion === 'reactivar') {
    const body: PayloadActualizarItemMl = {
      status: 'active',
      available_quantity: Math.max(1, Math.floor(input.stock)),
    }
    if (input.precioBcv != null && input.precioBcv > 0) body.price = round2(input.precioBcv)
    if (fotos.length > 0 && input.contenidoCambio) body.pictures = fotos
    return {
      body,
      actualizarDescripcion: Boolean(input.contenidoCambio),
    }
  }

  // Acción 'actualizar' sobre publicación activa: solo enviamos los campos modificados.
  const body: PayloadActualizarItemMl = {}
  if (input.cambios.includes('precio') && input.precioBcv != null && input.precioBcv > 0) {
    body.price = round2(input.precioBcv)
  }
  if (input.cambios.includes('stock')) {
    body.available_quantity = Math.max(1, Math.floor(input.stock))
  }
  const cambioContenido = input.cambios.includes('contenido')
  if (cambioContenido) {
    if (input.titulo?.trim()) body.title = recortarTitulo(input.titulo, TITULO_MAX_CHARS)
    if (fotos.length > 0) body.pictures = fotos
  }

  return {
    body,
    actualizarDescripcion: cambioContenido,
  }
}

export interface MlListingPriceItem {
  listing_type_id?: string
  sale_fee_amount?: number
  sale_fee_details?: {
    percentage_fee?: number
    fixed_fee?: number
    gross_amount?: number
  }
}

export interface AnalisisComisionMl {
  comisionRealPct: number
  cargoEstimadoUsd: number
  diferenciaPts: number
  alerta: string | null
}

/**
 * Contrasta la comisión real devuelta por `/sites/MLV/listing_prices` contra el %
 * configurado en `/config` para avisar si una categoría cobra distinto.
 */
export function analizarComisionRealMl(
  listingPrices: MlListingPriceItem[],
  tipoMl: TipoPublicacionMl,
  comisionEsperadaPct: number,
  precioPublicado: number,
): AnalisisComisionMl | null {
  if (!Array.isArray(listingPrices) || precioPublicado <= 0) return null
  const apiId = TIPO_ML_API_ID[tipoMl]
  const match = listingPrices.find(x => x.listing_type_id === apiId)
  if (!match) return null

  const fee = typeof match.sale_fee_amount === 'number' && Number.isFinite(match.sale_fee_amount)
    ? match.sale_fee_amount
    : typeof match.sale_fee_details?.gross_amount === 'number'
      ? match.sale_fee_details.gross_amount
      : null
  if (fee == null) return null

  const pctEfectivo = round2((fee / precioPublicado) * 100)
  const diff = round2(pctEfectivo - comisionEsperadaPct)
  const alerta = Math.abs(diff) > ML_TOLERANCIA_COMISION_PTS
    ? `Comisión MLV real (${pctEfectivo.toFixed(2)}%) difiere de la configurada (${comisionEsperadaPct.toFixed(2)}%)`
    : null

  return {
    comisionRealPct: pctEfectivo,
    cargoEstimadoUsd: round2(fee),
    diferenciaPts: diff,
    alerta,
  }
}

export interface MlErrorBody {
  message?: string
  error?: string
  status?: number
  cause?: { code?: string; message?: string; type?: string }[]
}

/** Resume una respuesta de error de la API de MercadoLibre en un mensaje claro para logs/UI. */
export function formatearErrorMl(status: number, body: unknown): string {
  if (body && typeof body === 'object') {
    const e = body as MlErrorBody
    const causas = Array.isArray(e.cause)
      ? e.cause
          .filter(c => c && (c.type === 'error' || !c.type))
          .map(c => c.message || c.code)
          .filter(Boolean)
      : []
    const base = e.message || e.error || `HTTP ${status}`
    if (causas.length > 0) {
      return `ML (${status}): ${base} — ${causas.slice(0, 3).join('; ')}`
    }
    return `ML (${status}): ${base}`
  }
  if (typeof body === 'string' && body.trim()) {
    return `ML (${status}): ${body.trim().slice(0, 240)}`
  }
  return `ML (${status}): Error inesperado de la API`
}

/**
 * Detecta el error clásico de ML al intentar cambiar `title` en un anuncio que ya tiene ventas
 * (`item.title.not_modifiable` o mensaje equivalente), para reintentar sin bloquear precio/stock.
 */
export function esErrorTituloInmutableMl(status: number, body: unknown): boolean {
  if (status !== 400 || !body || typeof body !== 'object') return false
  const e = body as MlErrorBody
  const texto = [
    e.message ?? '',
    ...(Array.isArray(e.cause) ? e.cause.map(c => `${c.code ?? ''} ${c.message ?? ''}`) : []),
  ].join(' ').toLowerCase()
  return texto.includes('title') && (texto.includes('not_modifiable') || texto.includes('not modifiable') || texto.includes('cannot be modified') || texto.includes('bids'))
}
