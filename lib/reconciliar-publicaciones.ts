// ─────────────────────────────────────────────────────────────────────────────
// Reconciliación pura de publicaciones por canal.
//
// En vez de repartir banderas "pendiente_actualizar" por cada pantalla que toca el stock
// o los precios, derivamos SIEMPRE la acción pendiente comparando la verdad actual
// (Product.stock, Product.price, brecha BCV, FichaVenta, ProductImage) contra el último
// snapshot confirmado en `PublicacionCanal`. Así es imposible quedar desincronizado.
// ─────────────────────────────────────────────────────────────────────────────

import { calcPrecioCanal, type CanalVenta, type PrecioCanalResult, type TipoPublicacionMl } from './canales-precio'
import type { ConfigMap } from './config'
import { necesitaTraduccionPieza } from './nombres'
import {
  hashContenidoPublicacion,
  renderDescripcionCanal,
  TITULO_MAX_CHARS,
  type FichaComercialInput,
  type ProductoParaFicha,
} from './plantilla-publicacion'

export const ESTADOS_EXTERNOS = ['no_publicada', 'activa', 'pausada'] as const
export type EstadoExterno = (typeof ESTADOS_EXTERNOS)[number]

export type CambioDetectado = 'precio' | 'stock' | 'contenido'

export type AccionSync =
  | 'inactiva'     // canal deshabilitado y no está publicado afuera
  | 'bloqueada'    // habilitada, pero faltan requisitos para publicar/actualizar
  | 'publicar'     // lista para primera publicación
  | 'al_dia'       // activa y 100% sincronizada con precio/stock/contenido actuales
  | 'actualizar'   // activa, pero cambió precio (brecha/costo), stock (ML) o contenido
  | 'pausar'       // activa afuera, pero se quedó sin stock, descontinuó o se apagó
  | 'reactivar'    // pausada afuera y volvió a tener stock + requisitos completos
  | 'pausada'      // pausada afuera y debe seguir pausada

export interface ProductoParaSync extends ProductoParaFicha {
  id: number
  price: number
  stock: number
  discontinuedAt: Date | null
}

export interface FichaParaSync extends FichaComercialInput {
  listoParaPublicar: boolean
}

export interface PublicacionParaSync {
  canal: CanalVenta
  habilitada: boolean
  estadoExterno: EstadoExterno
  externalId: string | null
  externalUrl: string | null
  tipoPublicacion: TipoPublicacionMl | null
  comisionPctOverride: number | null
  precioPublicado: number | null
  escalonPublicado: number | null
  stockPublicado: number | null
  contenidoHash: string | null
  ultimoError: string | null
}

export interface EvaluacionSync {
  canal: CanalVenta
  accion: AccionSync
  cambios: CambioDetectado[]
  bloqueos: string[]
  /** True si el producto en catálogo sigue con el nombre crudo en inglés de 99rpm (`nameEs === nameEn`). */
  sinTraducir: boolean
  precio: PrecioCanalResult | null
  tituloFinal: string | null
  descripcionFinal: string | null
  contenidoHashActual: string | null
}

/**
 * Motivos por los cuales una pieza NO puede publicarse (o reactivarse) en un canal.
 * Regla de negocio: solo se publica stock físico (`stock > 0`) y piezas no descontinuadas.
 */
export function motivosBloqueoPublicacion(
  producto: ProductoParaSync,
  ficha: FichaParaSync | null,
  urlsFotos: string[],
  precio: PrecioCanalResult | null,
): string[] {
  const motivos: string[] = []
  if (producto.discontinuedAt != null) motivos.push('Pieza descontinuada')
  if (producto.stock <= 0) motivos.push('Sin stock físico')
  if (producto.price <= 0) motivos.push('Sin precio de venta válido')
  if (!precio) motivos.push('Falta tasa BCV vigente en /config')
  if (urlsFotos.length === 0) motivos.push('Falta al menos una foto en S3')
  if (!ficha) {
    motivos.push('Falta completar la ficha de venta')
  } else {
    const t = ficha.titulo.trim()
    if (!t) motivos.push('Falta título comercial')
    else if (t.length > TITULO_MAX_CHARS) motivos.push(`Título supera ${TITULO_MAX_CHARS} caracteres`)
    if (!ficha.descripcion.trim()) motivos.push('Falta descripción comercial')
    if (!ficha.listoParaPublicar) motivos.push('Ficha marcada como borrador (no lista)')
  }
  return motivos
}

/**
 * Compara la verdad actual contra el último snapshot publicado y devuelve la acción exacta.
 */
export function evaluarSyncCanal(
  pub: PublicacionParaSync,
  producto: ProductoParaSync,
  ficha: FichaParaSync | null,
  urlsFotos: string[],
  cfg: ConfigMap,
): EvaluacionSync {
  const precio = calcPrecioCanal(producto.price, pub.canal, cfg, {
    tipoMl: pub.tipoPublicacion,
    comisionPctOverride: pub.comisionPctOverride,
  })
  const tituloFinal = ficha?.titulo.trim() || null
  const descripcionFinal = ficha ? renderDescripcionCanal(pub.canal, ficha, producto, cfg) : null
  const contenidoHashActual =
    tituloFinal && descripcionFinal ? hashContenidoPublicacion(tituloFinal, descripcionFinal, urlsFotos) : null
  const sinTraducir = necesitaTraduccionPieza(producto)

  const bloqueos = motivosBloqueoPublicacion(producto, ficha, urlsFotos, precio)

  // 1. Nunca se publicó en el canal
  if (pub.estadoExterno === 'no_publicada') {
    if (!pub.habilitada) {
      return { canal: pub.canal, accion: 'inactiva', cambios: [], bloqueos: [], sinTraducir, precio, tituloFinal, descripcionFinal, contenidoHashActual }
    }
    if (bloqueos.length > 0) {
      return { canal: pub.canal, accion: 'bloqueada', cambios: [], bloqueos, sinTraducir, precio, tituloFinal, descripcionFinal, contenidoHashActual }
    }
    return { canal: pub.canal, accion: 'publicar', cambios: [], bloqueos: [], sinTraducir, precio, tituloFinal, descripcionFinal, contenidoHashActual }
  }

  // 2. Está ACTIVA en la plataforma externa
  if (pub.estadoExterno === 'activa') {
    // Regla dura: si se agotó el stock, se descontinuó, se deshabilitó o volvió a borrador → PAUSAR.
    if (producto.stock <= 0 || producto.discontinuedAt != null || !pub.habilitada || !ficha?.listoParaPublicar) {
      return { canal: pub.canal, accion: 'pausar', cambios: [], bloqueos, sinTraducir, precio, tituloFinal, descripcionFinal, contenidoHashActual }
    }
    if (bloqueos.length > 0 || !precio) {
      return { canal: pub.canal, accion: 'bloqueada', cambios: [], bloqueos, sinTraducir, precio, tituloFinal, descripcionFinal, contenidoHashActual }
    }

    const cambios: CambioDetectado[] = []
    if (pub.precioPublicado == null || Math.abs(precio.precioCanalBcv - pub.precioPublicado) >= 0.01) {
      cambios.push('precio')
    }
    // En MercadoLibre el stock numérico vive en el anuncio (`available_quantity`);
    // en Facebook Marketplace solo importa disponible (>0) vs agotado (0, manejado arriba como 'pausar').
    if (pub.canal === 'mercadolibre' && pub.stockPublicado !== producto.stock) {
      cambios.push('stock')
    }
    if (contenidoHashActual != null && pub.contenidoHash != null && pub.contenidoHash !== contenidoHashActual) {
      cambios.push('contenido')
    }

    return {
      canal: pub.canal,
      accion: cambios.length > 0 ? 'actualizar' : 'al_dia',
      cambios,
      bloqueos: [],
      sinTraducir,
      precio,
      tituloFinal,
      descripcionFinal,
      contenidoHashActual,
    }
  }

  // 3. Está PAUSADA en la plataforma externa
  if (pub.habilitada && bloqueos.length === 0) {
    return { canal: pub.canal, accion: 'reactivar', cambios: [], bloqueos: [], sinTraducir, precio, tituloFinal, descripcionFinal, contenidoHashActual }
  }
  return { canal: pub.canal, accion: 'pausada', cambios: [], bloqueos, sinTraducir, precio, tituloFinal, descripcionFinal, contenidoHashActual }
}

export interface ResumenColaCanal {
  activas: number
  porPublicar: number
  porActualizarPrecio: number
  porActualizarOtros: number
  porPausar: number
  porReactivar: number
  bloqueadas: number
  conError: number
}

export function resumirColaCanal(
  items: { eval: EvaluacionSync; ultimoError: string | null }[],
): ResumenColaCanal {
  const r: ResumenColaCanal = {
    activas: 0,
    porPublicar: 0,
    porActualizarPrecio: 0,
    porActualizarOtros: 0,
    porPausar: 0,
    porReactivar: 0,
    bloqueadas: 0,
    conError: 0,
  }
  for (const { eval: ev, ultimoError } of items) {
    if (ultimoError) r.conError++
    switch (ev.accion) {
      case 'al_dia':
        r.activas++
        break
      case 'publicar':
        r.porPublicar++
        break
      case 'actualizar':
        r.activas++
        if (ev.cambios.includes('precio')) r.porActualizarPrecio++
        else r.porActualizarOtros++
        break
      case 'pausar':
        r.porPausar++
        break
      case 'reactivar':
        r.porReactivar++
        break
      case 'bloqueada':
        r.bloqueadas++
        break
      default:
        break
    }
  }
  return r
}
