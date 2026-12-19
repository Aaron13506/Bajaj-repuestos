// ─────────────────────────────────────────────────────────────────────────────
// Contrato y reglas puras del worker local de Facebook Marketplace.
//
// Compartido por:
//  - Endpoints `/api/worker/estado`, `/api/worker/facebook/pendientes` y
//    `/api/worker/facebook/[id]/resultado`
//  - Worker Playwright local en `scripts/fb/`
//  - Tests unitarios en `scripts/check-costeo.ts`
//
// Sin imports de Prisma, Next ni Playwright para mantenerlo 100% puro y testeable.
// ─────────────────────────────────────────────────────────────────────────────

import { parseEtiquetas } from './nombres'
import type { AccionSync, CambioDetectado, EstadoExterno, ResumenColaCanal } from './reconciliar-publicaciones'
import type { TipoProductoVenta } from './tipo-producto'

export const FB_MAX_ETIQUETAS = 20

export const ACCIONES_WORKER_FB = ['pausar', 'actualizar', 'reactivar', 'publicar'] as const
export type AccionWorkerFb = (typeof ACCIONES_WORKER_FB)[number]

export const MODOS_WORKER_FB = ['all', 'publish', 'sync'] as const
export type ModoWorkerFb = (typeof MODOS_WORKER_FB)[number]

export const PRIORIDAD_ACCION_FB: Record<AccionWorkerFb, number> = {
  pausar: 0,      // Primero evitar ventas sin stock
  actualizar: 1,  // Luego corregir precios desfasados por brecha
  reactivar: 2,   // Luego volver a activar piezas que recuperaron stock
  publicar: 3,    // Por último, publicaciones nuevas
}

export interface TareaFacebookDTO {
  productId: number
  bajajCode: string | null
  nombre: string
  stock: number
  accion: AccionWorkerFb
  cambios: CambioDetectado[]
  titulo: string
  precioEnteroUsd: number
  escalonPct: number
  descripcion: string
  condicion: 'nuevo' | 'usado'
  marca: string
  tipoProducto?: TipoProductoVenta
  sinTraducir?: boolean
  /** Etiquetas para la sección dedicada de Facebook Marketplace (máx. 20), fuera de la descripción. */
  etiquetas?: string[]
  fotos: string[]
  contenidoHash: string | null
  externalId: string | null
  externalUrl: string | null
  precioPublicado: number | null
  ultimoError: string | null
}

export interface EstadoColaFbDTO {
  ok: true
  canal: 'facebook'
  escalonPct: number | null
  resumen: ResumenColaCanal
  totalPendientes: number
}

export interface PendientesFbDTO {
  ok: true
  modo: ModoWorkerFb
  escalonPct: number | null
  totalEnCola: number
  tareas: TareaFacebookDTO[]
}

export interface ResultadoWorkerFbInput {
  ok: boolean
  accion: AccionWorkerFb
  externalId: string | null
  externalUrl: string | null
  precioAplicado: number | null
  detalle: string | null
  error: string | null
}

export function esAccionWorkerFb(v: unknown): v is AccionWorkerFb {
  return typeof v === 'string' && (ACCIONES_WORKER_FB as readonly string[]).includes(v)
}

export function esModoWorkerFb(v: unknown): v is ModoWorkerFb {
  return typeof v === 'string' && (MODOS_WORKER_FB as readonly string[]).includes(v)
}

export function accionSyncEsEjecutableFb(accion: AccionSync): accion is AccionWorkerFb {
  return esAccionWorkerFb(accion)
}

/** Filtra qué acciones corresponden a cada comando del worker (`fb:publish` vs `fb:sync`). */
export function filtrarAccionPorModoFb(modo: ModoWorkerFb, accion: AccionWorkerFb): boolean {
  if (modo === 'publish') return accion === 'publicar' || accion === 'reactivar'
  if (modo === 'sync') return accion === 'pausar' || accion === 'actualizar'
  return true
}

/** Orden determinista: pausar → actualizar → reactivar → publicar; desempate por stock desc y productId asc. */
export function ordenarTareasFb<T extends { accion: AccionWorkerFb; stock: number; productId: number }>(
  tareas: readonly T[],
): T[] {
  return [...tareas].sort((a, b) => {
    const p = PRIORIDAD_ACCION_FB[a.accion] - PRIORIDAD_ACCION_FB[b.accion]
    if (p !== 0) return p
    if (b.stock !== a.stock) return b.stock - a.stock
    return a.productId - b.productId
  })
}

/**
 * Extrae el ID numérico de una URL de publicación de Facebook Marketplace:
 * - https://www.facebook.com/marketplace/item/123456789012345/
 * - https://www.facebook.com/marketplace/edit/?listing_id=123456789012345
 * - "123456789012345"
 */
export function extraerExternalIdFacebook(urlOId: string | null | undefined): string | null {
  if (!urlOId) return null
  const limpio = urlOId.trim()
  if (!limpio) return null
  if (/^\d{6,25}$/.test(limpio)) return limpio

  const matchItem = limpio.match(/\/marketplace\/item\/(\d{6,25})(?:[/?#]|$)/i)
  if (matchItem) return matchItem[1]

  try {
    const u = new URL(limpio)
    const listingId = u.searchParams.get('listing_id') ?? u.searchParams.get('item_id')
    if (listingId && /^\d{6,25}$/.test(listingId.trim())) return listingId.trim()
  } catch {
    // No es URL válida
  }
  return null
}

/** Normaliza la URL pública de un anuncio de Marketplace si tiene ID numérico reconocible. */
export function normalizarUrlItemFacebook(urlOId: string | null | undefined): string | null {
  if (!urlOId) return null
  const id = extraerExternalIdFacebook(urlOId)
  if (id) return `https://www.facebook.com/marketplace/item/${id}/`
  const limpio = urlOId.trim()
  if (!limpio) return null
  try {
    const u = new URL(limpio)
    if (u.protocol === 'https:' || u.protocol === 'http:') return limpio
  } catch {
    return null
  }
  return null
}

/** Devuelve la URL directa de edición de Marketplace cuando conocemos el ID numérico. */
export function urlEdicionFacebook(externalId: string | null | undefined, externalUrl?: string | null): string | null {
  const id = extraerExternalIdFacebook(externalId) ?? extraerExternalIdFacebook(externalUrl)
  if (!id) return null
  return `https://www.facebook.com/marketplace/edit/?listing_id=${id}`
}

/** Estado externo resultante tras reportar el worker: si falló, nunca pisa el estado previo. */
export function calcularEstadoDespuesResultadoFb(
  accion: AccionWorkerFb,
  ok: boolean,
  estadoPrevio: EstadoExterno,
): EstadoExterno {
  if (!ok) return estadoPrevio
  if (accion === 'pausar') return 'pausada'
  return 'activa'
}

export function validarResultadoWorkerFb(
  raw: unknown,
): { ok: true; data: ResultadoWorkerFbInput } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'El cuerpo debe ser un objeto JSON.' }
  }
  const obj = raw as Record<string, unknown>

  if (typeof obj.ok !== 'boolean') {
    return { ok: false, error: 'El campo "ok" (boolean) es obligatorio.' }
  }
  if (!esAccionWorkerFb(obj.accion)) {
    return { ok: false, error: `Acción inválida: debe ser una de ${ACCIONES_WORKER_FB.join(', ')}.` }
  }

  let externalUrl: string | null = null
  if (obj.externalUrl != null && obj.externalUrl !== '') {
    if (typeof obj.externalUrl !== 'string') {
      return { ok: false, error: 'El campo "externalUrl" debe ser texto.' }
    }
    const trimUrl = obj.externalUrl.trim()
    try {
      const u = new URL(trimUrl)
      if (u.protocol !== 'https:' && u.protocol !== 'http:') {
        return { ok: false, error: '"externalUrl" debe empezar con https://.' }
      }
      externalUrl = normalizarUrlItemFacebook(trimUrl) ?? trimUrl
    } catch {
      return { ok: false, error: '"externalUrl" no es una URL válida.' }
    }
  }

  let externalId: string | null = null
  if (obj.externalId != null && obj.externalId !== '') {
    if (typeof obj.externalId !== 'string') {
      return { ok: false, error: 'El campo "externalId" debe ser texto.' }
    }
    externalId = obj.externalId.trim().slice(0, 80) || null
  }
  if (!externalId && externalUrl) {
    externalId = extraerExternalIdFacebook(externalUrl)
  }
  if (!externalUrl && externalId && /^\d{6,25}$/.test(externalId)) {
    externalUrl = normalizarUrlItemFacebook(externalId)
  }

  let precioAplicado: number | null = null
  if (obj.precioAplicado != null && obj.precioAplicado !== '') {
    if (typeof obj.precioAplicado !== 'number' || !Number.isFinite(obj.precioAplicado) || obj.precioAplicado <= 0) {
      return { ok: false, error: '"precioAplicado" debe ser un número positivo.' }
    }
    precioAplicado = Math.round(obj.precioAplicado * 100) / 100
  }

  const detalle = typeof obj.detalle === 'string' && obj.detalle.trim()
    ? obj.detalle.trim().slice(0, 480)
    : null
  const error = typeof obj.error === 'string' && obj.error.trim()
    ? obj.error.trim().slice(0, 480)
    : null

  if (!obj.ok && !error) {
    return { ok: false, error: 'Cuando ok=false debés informar el campo "error".' }
  }

  return {
    ok: true,
    data: {
      ok: obj.ok,
      accion: obj.accion,
      externalId,
      externalUrl,
      precioAplicado,
      detalle,
      error,
    },
  }
}

/** Trunca/limpia texto para pegarlo en campos de Facebook Marketplace. */
export function limpiarTextoParaFb(texto: string): string {
  return texto.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

/**
 * Extrae etiquetas limpias para la sección "Etiquetas de producto" de Facebook Marketplace
 * (tope de 20 etiquetas, sin comas internas ni duplicados).
 */
export function etiquetasParaFb(raw: string | null | undefined, max = FB_MAX_ETIQUETAS): string[] {
  return parseEtiquetas(raw)
    .map(t => limpiarTextoParaFb(t))
    .filter(Boolean)
    .slice(0, Math.max(0, max))
}
