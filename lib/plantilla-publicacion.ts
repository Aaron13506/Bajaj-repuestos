// ─────────────────────────────────────────────────────────────────────────────
// Plantillas comerciales y hash de contenido para publicaciones multicanal.
//
// Módulo PURO (sin DB ni node:crypto): lo usan tanto el servidor como el editor cliente.
//
// Política de texto:
//  - Ambos canales publican precio BCV limpio, SIN mencionar descuentos por divisas.
//  - MercadoLibre prohíbe teléfonos, links o menciones de descuentos fuera de la plataforma.
//  - El título tiene techo estricto de 60 caracteres (límite de MercadoLibre, válido en FB).
// ─────────────────────────────────────────────────────────────────────────────

import type { CanalVenta } from './canales-precio'
import type { ConfigMap } from './config'
import { formatModels, toModelIds } from './modelo'
import { nombreCliente } from './nombres'
import {
  analizarCodigoSku,
  esCodigoBajajOem,
  esTipoProductoVenta,
  inferirTipoProducto,
  MARCA_ORIGINAL_BAJAJ,
  marcaDefaultPorTipo,
  resolverTipoProducto,
  type TipoProductoVenta,
} from './tipo-producto'

export const TITULO_MAX_CHARS = 60

export const MARCA_DEFAULT = MARCA_ORIGINAL_BAJAJ

// Pie neutro compartido por todos los anuncios del canal (originales, accesorios y alternativos).
// La condición de "repuesto 100% original Bajaj" va en el cuerpo de cada pieza original, no en el pie global.
export const PIE_PUBLICACION_DEFAULTS: Record<string, string> = {
  ml_pie_publicacion: [
    '• Producto nuevo disponible para entrega inmediata.',
    '• Entregas personales en zonas céntricas de Caracas y envíos a nivel nacional (cobro en destino).',
    '• Métodos de pago: Pago Móvil y transferencias a tasa oficial BCV, efectivo y Binance.',
    '• Consulte disponibilidad antes de ofertar.',
  ].join('\n'),
  fb_pie_publicacion: [
    '• Disponible en stock para entrega inmediata.',
    '• Entregas personales en zonas céntricas de Caracas y envíos a todo el país.',
    '• Precio publicado en USD. Aceptamos Pago Móvil y transferencias a tasa oficial BCV, efectivo y Binance.',
  ].join('\n'),
}

export interface ProductoParaFicha {
  nameEs: string
  nameEn?: string | null
  etiquetas?: string | null
  bajajCode: string | null
  altSku: string | null
  sourceUrl?: string | null
  compatibleModels: string | null
  description: string | null
  /** Nombres de ensambles del producto (opcional) para detectar grupos de accesorios. */
  ensambles?: readonly (string | null | undefined)[] | null
}

export interface FichaComercialInput {
  titulo: string
  descripcion: string
  marca: string
  condicion: string
  tipoProducto?: TipoProductoVenta | string | null
}

export interface BorradorFicha extends FichaComercialInput {
  tipoProducto: TipoProductoVenta
}

/** Recorta un texto limpio a `max` caracteres sin cortar palabras a la mitad cuando sea posible. */
export function recortarTitulo(texto: string, max = TITULO_MAX_CHARS): string {
  const limpio = texto.replace(/\s+/g, ' ').trim()
  if (limpio.length <= max) return limpio
  const corte = limpio.slice(0, max)
  const ultimoEspacio = corte.lastIndexOf(' ')
  return (ultimoEspacio >= Math.floor(max * 0.6) ? corte.slice(0, ultimoEspacio) : corte).trim()
}

/**
 * Arma un borrador comercial inicial en español a partir de los datos del catálogo,
 * respetando si es repuesto original Bajaj, accesorio o repuesto alternativo.
 * Siempre respeta el techo de 60 caracteres para el título.
 */
export function generarBorradorFicha(
  p: ProductoParaFicha,
  tipoOverride?: TipoProductoVenta | null,
): BorradorFicha {
  const tipo: TipoProductoVenta = esTipoProductoVenta(tipoOverride)
    ? tipoOverride
    : inferirTipoProducto(p)

  const modelosIds = toModelIds(p.compatibleModels)
  const modelosCorto = modelosIds.length > 0 ? formatModels(modelosIds) : ''

  // Usamos siempre el nombre para el cliente (español venezolano cuando está traducido).
  const nombre = nombreCliente(p).replace(/\s+/g, ' ').trim()
  const esOriginal = tipo === 'original_bajaj'

  let titulo = nombre
  if (modelosCorto) {
    const primero = modelosCorto.split(/\s*[·,]\s*/)[0]?.trim() ?? ''
    const candidatos = esOriginal
      ? [`${nombre} ${modelosCorto}`, primero ? `${nombre} ${primero}` : '']
      : [
          `${nombre} para ${modelosCorto}`,
          `${nombre} ${modelosCorto}`,
          primero ? `${nombre} para ${primero}` : '',
          primero ? `${nombre} ${primero}` : '',
        ]
    const mejor = candidatos.find(c => c && c.length <= TITULO_MAX_CHARS)
    if (mejor) titulo = mejor
  }

  if (esOriginal) {
    const contieneBajaj = /\bbajaj\b/i.test(titulo)
    if (!contieneBajaj && `${titulo} Bajaj`.length <= TITULO_MAX_CHARS) {
      titulo = `${titulo} Bajaj`
    }
    if (!/\boriginal\b/i.test(titulo) && `${titulo} Original`.length <= TITULO_MAX_CHARS) {
      titulo = `${titulo} Original`
    }
  }
  titulo = recortarTitulo(titulo, TITULO_MAX_CHARS)

  const encabezado =
    tipo === 'original_bajaj'
      ? `${nombre} — repuesto 100% original Bajaj.`
      : tipo === 'accesorio'
        ? `${nombre} — accesorio para motocicleta.`
        : `${nombre} — repuesto alternativo compatible.`

  const lineas: string[] = [encabezado]
  if (p.description?.trim()) {
    lineas.push('', p.description.trim())
  }

  // Las etiquetas/sinónimos NO van dentro de la descripción: ML y Facebook tienen su propia sección aparte.

  // Solo emitimos "Código de parte Bajaj" cuando es repuesto original Y el código es OEM Bajaj real
  // (nunca para SKUs internos como AMZD4002, MEGN2502 o WSP12345).
  const skuInfo = analizarCodigoSku(p.bajajCode, p.sourceUrl)
  if (esOriginal && skuInfo.esCodigoBajajOem && skuInfo.codigo) {
    const altOem = esCodigoBajajOem(p.altSku) ? p.altSku?.trim() : null
    const codigos = [skuInfo.codigo, altOem].filter(Boolean).join(' / ')
    lineas.push('', `Código de parte Bajaj: ${codigos}`)
  }

  return {
    titulo,
    descripcion: lineas.join('\n').trim(),
    marca: marcaDefaultPorTipo(tipo),
    condicion: 'nuevo',
    tipoProducto: tipo,
  }
}

export function pieDeCanal(canal: CanalVenta, cfg: ConfigMap): string {
  const key = canal === 'mercadolibre' ? 'ml_pie_publicacion' : 'fb_pie_publicacion'
  const raw = cfg[key]?.trim()
  return raw || PIE_PUBLICACION_DEFAULTS[key]
}

/** True si el cuerpo ya incluye explícitamente los métodos de pago (evita duplicar el pie). */
export function cuerpoYaIncluyePie(cuerpo: string): boolean {
  return /\b(pago\s+m[oó]vil|m[eé]todos?\s+de\s+pago)\b/i.test(cuerpo)
}

/**
 * Compone la descripción final lista para publicar en el canal elegido.
 * Solo en repuestos originales con código OEM real agrega el código Bajaj si faltara en
 * el cuerpo, más el pie del canal (salvo que el cuerpo ya incluya entregas/pagos).
 */
export function renderDescripcionCanal(
  canal: CanalVenta,
  ficha: FichaComercialInput,
  p: ProductoParaFicha,
  cfg: ConfigMap,
): string {
  const cuerpo = ficha.descripcion.trim()
  const bloques: string[] = []
  if (cuerpo) bloques.push(cuerpo)

  const tipo = resolverTipoProducto(ficha.tipoProducto, p)
  const skuInfo = analizarCodigoSku(p.bajajCode, p.sourceUrl)

  // Si es repuesto original Bajaj con código OEM real y el cuerpo no lo menciona, lo agregamos
  // para mejorar búsquedas por número de parte. Nunca inyectamos SKUs internos (AMZ…, MEG…, WSP…).
  if (tipo === 'original_bajaj' && skuInfo.esCodigoBajajOem && skuInfo.codigo) {
    if (!cuerpo.toUpperCase().includes(skuInfo.codigo)) {
      const altOem = esCodigoBajajOem(p.altSku) ? p.altSku?.trim() : null
      const codigos = [skuInfo.codigo, altOem].filter(Boolean).join(' / ')
      bloques.push(`Código Bajaj: ${codigos}`)
    }
  }

  if (!cuerpoYaIncluyePie(cuerpo)) {
    const pie = pieDeCanal(canal, cfg)
    if (pie) bloques.push(pie)
  }

  return bloques.join('\n\n').trim()
}

/**
 * Hash determinista puro (FNV-1a 64-bit en 2 carriles → 16 hex chars) de título + descripción
 * renderizada + URLs de fotos en orden. Funciona idéntico en Node y navegador sin `node:crypto`.
 */
export function hashContenidoPublicacion(titulo: string, descripcion: string, urlsFotos: string[]): string {
  const payload = JSON.stringify([titulo.trim(), descripcion.trim(), urlsFotos.map(u => u.trim())])
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < payload.length; i++) {
    const c = payload.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')
}
