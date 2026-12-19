// ─────────────────────────────────────────────────────────────────────────────
// Clasificación comercial de productos y análisis de códigos (Bajaj OEM vs SKU interno).
//
// No todo lo que se vende es repuesto original Bajaj: el catálogo también incluye
// accesorios y repuestos alternativos/genéricos traídos de Amazon, Meg Deals u otros
// canales, cargados con SKUs internos propios:
//   - AMZD4002 → AMZ (Amazon) + D400 (Dominar 400) + 2 (orden en que se añadió)
//   - AMZN2503 → AMZ (Amazon) + N250 (Pulsar N250) + 3
//   - MEGN2502 → MEG (Meg Deals) + N250 (Pulsar N250) + 2
//   - WSP12345 → WSP (externo) + 12345
//
// Módulo PURO (sin DB): lo usan plantillas de publicación, MercadoLibre, Facebook
// Marketplace, fichas de producto y tests unitarios.
// ─────────────────────────────────────────────────────────────────────────────

export const TIPOS_PRODUCTO_VENTA = ['original_bajaj', 'accesorio', 'alternativo'] as const
export type TipoProductoVenta = (typeof TIPOS_PRODUCTO_VENTA)[number]

export const TIPO_PRODUCTO_LABEL: Record<TipoProductoVenta, string> = {
  original_bajaj: 'Repuesto original Bajaj',
  accesorio: 'Accesorio',
  alternativo: 'Repuesto alternativo / genérico',
}

export const TIPO_PRODUCTO_CORTO: Record<TipoProductoVenta, string> = {
  original_bajaj: 'Original Bajaj',
  accesorio: 'Accesorio',
  alternativo: 'Alternativo',
}

export const MARCA_ORIGINAL_BAJAJ = 'Bajaj'

export const MARCA_DEFAULT_POR_TIPO: Record<TipoProductoVenta, string> = {
  original_bajaj: MARCA_ORIGINAL_BAJAJ,
  accesorio: 'Genérico',
  alternativo: 'Alternativo',
}

export function esTipoProductoVenta(v: unknown): v is TipoProductoVenta {
  return typeof v === 'string' && (TIPOS_PRODUCTO_VENTA as readonly string[]).includes(v)
}

export function marcaDefaultPorTipo(tipo: TipoProductoVenta): string {
  return MARCA_DEFAULT_POR_TIPO[tipo]
}

/** True si la marca actual coincide con alguno de los valores automáticos por defecto. */
export function esMarcaDefaultAutomatica(marca: string): boolean {
  const m = marca.trim().toLowerCase()
  if (!m || m === 'bajaj original') return true
  return Object.values(MARCA_DEFAULT_POR_TIPO).some(d => d.toLowerCase() === m)
}

// Prefijos de 3 letras usados para SKUs internos propios (ninguno coincide con códigos OEM Bajaj).
const PREFIJOS_SKU_INTERNO: Record<string, string> = {
  AMZ: 'Amazon',
  MEG: 'Meg Deals',
  WSP: 'Externo',
  ALI: 'AliExpress',
  CHN: 'China',
  ACC: 'Accesorio',
  GEN: 'Genérico',
  ALT: 'Alternativo',
  UNI: 'Universal',
  EXT: 'Externo',
}

// Tokens de modelo que aparecen tras el prefijo en SKUs propios (ordenados del más largo al más corto).
const MODELOS_EN_SKU: readonly [string, string][] = [
  ['NS200', 'Pulsar NS200'],
  ['NS160', 'Pulsar NS160'],
  ['BM150', 'Boxer BM150'],
  ['RS200', 'Pulsar RS200'],
  ['D400', 'Dominar 400'],
  ['D250', 'Dominar 250'],
  ['N250', 'Pulsar N250'],
  ['N160', 'Pulsar N160'],
  ['P180', 'Pulsar 180'],
  ['P150', 'Pulsar 150'],
  ['UNI', 'Universal'],
]

const DOMINIOS_EXTERNOS_NO_OEM = [
  /(?:^|\.)amzn\.in$/i,
  /(?:^|\.)amazon\.[a-z.]+$/i,
  /(?:^|\.)meg\.deals$/i,
  /(?:^|\.)aliexpress\.[a-z.]+$/i,
  /(?:^|\.)alibaba\.com$/i,
  /(?:^|\.)temu\.com$/i,
  /(?:^|\.)ebay\.[a-z.]+$/i,
  /(?:^|\.)mercadolibre\.[a-z.]+$/i,
]

function hostDeUrl(url: string | null | undefined): string | null {
  if (!url?.trim()) return null
  try {
    return new URL(url.trim()).hostname.toLowerCase()
  } catch {
    return null
  }
}

export function esFuente99rpm(sourceUrl: string | null | undefined): boolean {
  const host = hostDeUrl(sourceUrl)
  return host != null && /(?:^|\.)99rpm\.com$/i.test(host)
}

function fuenteDesdeUrlExterna(sourceUrl: string | null | undefined): string | null {
  const host = hostDeUrl(sourceUrl)
  if (!host) return null
  if (/(?:^|\.)(amzn\.in|amazon\.[a-z.]+)$/i.test(host)) return 'Amazon'
  if (/(?:^|\.)meg\.deals$/i.test(host)) return 'Meg Deals'
  if (/(?:^|\.)aliexpress\.[a-z.]+$/i.test(host)) return 'AliExpress'
  if (/(?:^|\.)alibaba\.com$/i.test(host)) return 'Alibaba'
  if (/(?:^|\.)temu\.com$/i.test(host)) return 'Temu'
  if (/(?:^|\.)ebay\.[a-z.]+$/i.test(host)) return 'eBay'
  if (/(?:^|\.)mercadolibre\.[a-z.]+$/i.test(host)) return 'MercadoLibre'
  return DOMINIOS_EXTERNOS_NO_OEM.some(re => re.test(host)) ? 'Externo' : null
}

export type OrigenSku = 'bajaj_oem' | 'interno' | 'sin_codigo'

export interface AnalisisSku {
  codigo: string | null
  origen: OrigenSku
  /** True solo cuando el código corresponde a un número de parte OEM real de Bajaj. */
  esCodigoBajajOem: boolean
  /** Prefijo interno reconocido (ej. 'AMZ', 'MEG', 'WSP') si aplica. */
  prefijoInterno: string | null
  /** Proveedor/origen legible inferido del prefijo o URL (ej. 'Amazon', 'Meg Deals'). */
  fuente: string | null
  /** Moto decodificada del SKU interno (ej. 'Dominar 400' en AMZD4002). */
  modeloSku: string | null
  /** Correlativo final del SKU interno (ej. 2 en AMZD4002). */
  correlativo: number | null
  /** Etiqueta legible para mostrar en la UI. */
  etiqueta: string
}

/**
 * Analiza un código de catálogo (`Product.bajajCode`) y su `sourceUrl` opcional para
 * distinguir un número de parte OEM Bajaj real de un SKU interno propio (`AMZD4002`,
 * `MEGN2502`, `WSP12345`, etc.).
 */
export function analizarCodigoSku(
  rawCode: string | null | undefined,
  sourceUrl?: string | null,
): AnalisisSku {
  const codigo = rawCode?.trim().toUpperCase() || null
  const fuenteUrl = fuenteDesdeUrlExterna(sourceUrl)

  if (!codigo) {
    return {
      codigo: null,
      origen: 'sin_codigo',
      esCodigoBajajOem: false,
      prefijoInterno: null,
      fuente: fuenteUrl,
      modeloSku: null,
      correlativo: null,
      etiqueta: fuenteUrl ? `Sin código (${fuenteUrl})` : 'Sin código',
    }
  }

  // Limpiamos separadores opcionales (guiones/espacios) solo para inspeccionar prefijo/modelo.
  const compacto = codigo.replace(/[\s_-]+/g, '')
  const prefijo = compacto.slice(0, 3)
  const fuentePrefijo = PREFIJOS_SKU_INTERNO[prefijo] ?? null

  if (fuentePrefijo && compacto.length >= 4) {
    const resto = compacto.slice(3)
    let modeloSku: string | null = null
    let cola = resto

    for (const [token, nombreModelo] of MODELOS_EN_SKU) {
      if (resto.startsWith(token) && resto.length > token.length) {
        modeloSku = nombreModelo
        cola = resto.slice(token.length)
        break
      }
    }

    const correlativo = /^\d+$/.test(cola) ? Number.parseInt(cola, 10) : null
    const fuente = fuentePrefijo
    const partes = [fuente]
    if (modeloSku) {
      partes.push(correlativo != null ? `${modeloSku} #${correlativo}` : modeloSku)
    }

    return {
      codigo,
      origen: 'interno',
      esCodigoBajajOem: false,
      prefijoInterno: prefijo,
      fuente,
      modeloSku,
      correlativo,
      etiqueta: `SKU interno (${partes.join(' · ')})`,
    }
  }

  // Si viene de una tienda aftermarket/externa (Amazon, Meg Deals, AliExpress, etc.),
  // el código tampoco es un número OEM de fábrica Bajaj.
  if (fuenteUrl) {
    return {
      codigo,
      origen: 'interno',
      esCodigoBajajOem: false,
      prefijoInterno: null,
      fuente: fuenteUrl,
      modeloSku: null,
      correlativo: null,
      etiqueta: `SKU externo (${fuenteUrl})`,
    }
  }

  return {
    codigo,
    origen: 'bajaj_oem',
    esCodigoBajajOem: true,
    prefijoInterno: null,
    fuente: esFuente99rpm(sourceUrl) ? 'Bajaj (99rpm)' : null,
    modeloSku: null,
    correlativo: null,
    etiqueta: 'Código Bajaj OEM',
  }
}

/** True solo cuando el código es un número de parte OEM real de Bajaj (nunca AMZ/MEG/WSP…). */
export function esCodigoBajajOem(
  rawCode: string | null | undefined,
  sourceUrl?: string | null,
): boolean {
  return analizarCodigoSku(rawCode, sourceUrl).esCodigoBajajOem
}

export interface ContextoTipoProducto {
  bajajCode?: string | null
  sourceUrl?: string | null
  /** Nombres de ensambles a los que pertenece (nameEs / nameEn) para detectar grupos de accesorios. */
  ensambles?: readonly (string | null | undefined)[] | null
}

/**
 * Infiere el tipo comercial por defecto de un producto a partir de su SKU, URL fuente y
 * ensambles. Regla anti-falso-positivo: las piezas de 99rpm (como "Petrol Tank Accessories"
 * con código Bajaj real) siempre se clasifican como `original_bajaj`.
 */
export function inferirTipoProducto(ctx: ContextoTipoProducto): TipoProductoVenta {
  // 99rpm solo lista despieces OEM de fábrica Bajaj.
  if (esFuente99rpm(ctx.sourceUrl)) return 'original_bajaj'

  const sku = analizarCodigoSku(ctx.bajajCode, ctx.sourceUrl)

  const enEnsambleAccesorios = (ctx.ensambles ?? []).some(
    nombre => typeof nombre === 'string' && /\bacces+ori(?:o|os|es)\b/i.test(nombre),
  )

  if (enEnsambleAccesorios && !sku.esCodigoBajajOem) {
    return 'accesorio'
  }

  if (sku.origen === 'interno') {
    if (sku.prefijoInterno === 'ACC' || sku.modeloSku != null) return 'accesorio'
    return 'alternativo'
  }

  return 'original_bajaj'
}

/** Resuelve el tipo comercial efectivo: usa el guardado en `FichaVenta` si es válido, o infiere. */
export function resolverTipoProducto(
  explicit: unknown,
  ctx: ContextoTipoProducto,
): TipoProductoVenta {
  return esTipoProductoVenta(explicit) ? explicit : inferirTipoProducto(ctx)
}
