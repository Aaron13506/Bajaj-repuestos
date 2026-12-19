'use server'

import { revalidatePath } from 'next/cache'
import { db } from '@/lib/db'
import { conErrorDeNegocio, ErrorDeNegocio, type ActionResult } from '@/lib/action-result'
import { toConfigMap } from '@/lib/config'
import {
  calcPrecioCanal,
  esCanalVenta,
  esTipoMl,
  mlTipoDefault,
  type CanalVenta,
  type TipoPublicacionMl,
} from '@/lib/canales-precio'
import {
  hashContenidoPublicacion,
  renderDescripcionCanal,
  TITULO_MAX_CHARS,
} from '@/lib/plantilla-publicacion'
import { estadoConexionMl } from '@/lib/mercadolibre'
import { sincronizarColaMl, sincronizarPublicacionMl } from '@/lib/mercadolibre-sync'
import { esTipoProductoVenta, inferirTipoProducto, marcaDefaultPorTipo } from '@/lib/tipo-producto'

const ETIQUETAS_FOTO = new Set(['portada', 'empaque', 'detalle', 'diagrama'])

function revalidarProductoYPublicaciones(productId: number) {
  revalidatePath(`/products/${productId}`)
  revalidatePath('/publicaciones')
  revalidatePath('/products')
}

async function sincronizarPortada(tx: Parameters<Parameters<typeof db.$transaction>[0]>[0], productId: number) {
  const primera = await tx.productImage.findFirst({
    where: { productId },
    orderBy: [{ orden: 'asc' }, { id: 'asc' }],
    select: { url: true },
  })
  await tx.product.update({
    where: { id: productId },
    data: { imageUrl: primera?.url ?? null },
  })
}

function parsearComisionOverride(raw: string): number | null {
  const limpio = raw.trim().replace(',', '.')
  if (limpio === '') return null
  const n = Number(limpio)
  if (!Number.isFinite(n) || n < 0 || n >= 100) {
    throw new ErrorDeNegocio('La comisión manual tiene que ser un porcentaje entre 0 y 99,99 (o dejarse vacía).')
  }
  return Math.round(n * 100) / 100
}

function validarUrlOpcional(raw: string, etiqueta: string): string | null {
  const limpio = raw.trim()
  if (!limpio) return null
  let u: URL
  try { u = new URL(limpio) } catch { throw new ErrorDeNegocio(`${etiqueta} no es una URL válida.`) }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    throw new ErrorDeNegocio(`${etiqueta} debe empezar con https://.`)
  }
  return limpio
}

/** Agrega una imagen ya subida al bucket S3 a la galería del producto y sincroniza portada si es la primera. */
export async function agregarFotoProducto(
  productId: number,
  url: string,
  etiqueta?: string | null,
): Promise<ActionResult> {
  return conErrorDeNegocio(async () => {
    const limpia = url.trim()
    if (!limpia) throw new ErrorDeNegocio('Falta la URL de la foto.')
    const etiq = etiqueta?.trim() || null
    if (etiq && !ETIQUETAS_FOTO.has(etiq)) throw new ErrorDeNegocio('Etiqueta de foto inválida.')

    await db.$transaction(async tx => {
      const existe = await tx.product.findUnique({ where: { id: productId }, select: { id: true } })
      if (!existe) throw new ErrorDeNegocio('La pieza no existe.')

      const duplicada = await tx.productImage.findFirst({
        where: { productId, url: limpia },
        select: { id: true },
      })
      if (duplicada) throw new ErrorDeNegocio('Esa foto ya está en la galería de esta pieza.')

      const ultima = await tx.productImage.findFirst({
        where: { productId },
        orderBy: [{ orden: 'desc' }, { id: 'desc' }],
        select: { orden: true },
      })
      const orden = ultima ? ultima.orden + 1 : 0
      await tx.productImage.create({
        data: { productId, url: limpia, orden, etiqueta: etiq ?? (orden === 0 ? 'portada' : null) },
      })
      await sincronizarPortada(tx, productId)
    })

    revalidarProductoYPublicaciones(productId)
  })
}

/** Elimina una foto de la galería, compacta el orden y resincroniza `Product.imageUrl`. */
export async function eliminarFotoProducto(productId: number, imageId: number): Promise<ActionResult> {
  return conErrorDeNegocio(async () => {
    await db.$transaction(async tx => {
      const borradas = await tx.productImage.deleteMany({ where: { id: imageId, productId } })
      if (borradas.count === 0) throw new ErrorDeNegocio('La foto ya no existía.')

      const restantes = await tx.productImage.findMany({
        where: { productId },
        orderBy: [{ orden: 'asc' }, { id: 'asc' }],
        select: { id: true },
      })
      for (let i = 0; i < restantes.length; i++) {
        await tx.productImage.update({ where: { id: restantes[i].id }, data: { orden: i } })
      }
      await sincronizarPortada(tx, productId)
    })

    revalidarProductoYPublicaciones(productId)
  })
}

/** Mueve una foto a la posición 0 (portada) y actualiza `Product.imageUrl`. */
export async function hacerPortadaFoto(productId: number, imageId: number): Promise<ActionResult> {
  return conErrorDeNegocio(async () => {
    await db.$transaction(async tx => {
      const fotos = await tx.productImage.findMany({
        where: { productId },
        orderBy: [{ orden: 'asc' }, { id: 'asc' }],
        select: { id: true },
      })
      if (!fotos.some(f => f.id === imageId)) throw new ErrorDeNegocio('La foto no pertenece a esta pieza.')

      const ordenadas = [imageId, ...fotos.filter(f => f.id !== imageId).map(f => f.id)]
      for (let i = 0; i < ordenadas.length; i++) {
        await tx.productImage.update({ where: { id: ordenadas[i] }, data: { orden: i } })
      }
      await sincronizarPortada(tx, productId)
    })

    revalidarProductoYPublicaciones(productId)
  })
}

/** Guarda la ficha comercial universal (`FichaVenta`) y la configuración por canal (ML y FB). */
export async function guardarFichaYCanales(productId: number, formData: FormData): Promise<ActionResult> {
  return conErrorDeNegocio(async () => {
    const titulo = String(formData.get('titulo') ?? '').replace(/\s+/g, ' ').trim()
    const descripcion = String(formData.get('descripcion') ?? '').trim()
    const tipoRaw = String(formData.get('tipoProducto') ?? '').trim()
    const marcaRaw = String(formData.get('marca') ?? '').trim()
    const condicionRaw = String(formData.get('condicion') ?? 'nuevo').trim()
    const condicion = condicionRaw === 'usado' ? 'usado' : 'nuevo'
    const listoParaPublicar = formData.getAll('listoParaPublicar').includes('true')

    if (titulo.length > TITULO_MAX_CHARS) {
      throw new ErrorDeNegocio(`El título tiene ${titulo.length} caracteres; el máximo es ${TITULO_MAX_CHARS}.`)
    }
    if (listoParaPublicar && (!titulo || !descripcion)) {
      throw new ErrorDeNegocio('Para marcar la ficha como lista para publicar, completá el título y la descripción.')
    }

    const mlHabilitada = formData.getAll('mlHabilitada').includes('true')
    const mlTipoRaw = String(formData.get('mlTipo') ?? '').trim()
    const mlTipo: TipoPublicacionMl = esTipoMl(mlTipoRaw) ? mlTipoRaw : 'premium'
    const mlComisionOverride = parsearComisionOverride(String(formData.get('mlComisionOverride') ?? ''))
    const mlCategoriaRaw = String(formData.get('mlCategoriaExterna') ?? '').trim().toUpperCase()
    if (mlCategoriaRaw && !/^MLV\d+$/.test(mlCategoriaRaw)) {
      throw new ErrorDeNegocio('La categoría de MercadoLibre debe tener formato MLV seguido de números (ej. MLV12345), o dejarse vacía para predicción automática.')
    }
    const mlCategoriaExterna = mlCategoriaRaw || null
    const mlExternalId = String(formData.get('mlExternalId') ?? '').trim() || null
    const mlExternalUrl = validarUrlOpcional(String(formData.get('mlExternalUrl') ?? ''), 'El link de MercadoLibre')

    const fbHabilitada = formData.getAll('fbHabilitada').includes('true')
    const fbExternalId = String(formData.get('fbExternalId') ?? '').trim() || null
    const fbExternalUrl = validarUrlOpcional(String(formData.get('fbExternalUrl') ?? ''), 'El link de Facebook')

    await db.$transaction(async tx => {
      const prod = await tx.product.findUnique({
        where: { id: productId },
        select: {
          id: true,
          bajajCode: true,
          sourceUrl: true,
          assemblies: { select: { ensamble: { select: { nameEs: true, nameEn: true } } } },
        },
      })
      if (!prod) throw new ErrorDeNegocio('La pieza no existe.')

      const ensambles = prod.assemblies
        .flatMap(a => [a.ensamble.nameEs, a.ensamble.nameEn])
        .filter((s): s is string => Boolean(s))
      const tipoProducto = esTipoProductoVenta(tipoRaw)
        ? tipoRaw
        : inferirTipoProducto({ bajajCode: prod.bajajCode, sourceUrl: prod.sourceUrl, ensambles })
      const marca = marcaRaw || marcaDefaultPorTipo(tipoProducto)

      await tx.fichaVenta.upsert({
        where: { productId },
        create: { productId, titulo, descripcion, tipoProducto, marca, condicion, listoParaPublicar },
        update: { titulo, descripcion, tipoProducto, marca, condicion, listoParaPublicar },
      })

      await tx.publicacionCanal.upsert({
        where: { productId_canal: { productId, canal: 'mercadolibre' } },
        create: {
          productId,
          canal: 'mercadolibre',
          habilitada: mlHabilitada,
          tipoPublicacion: mlTipo,
          categoriaExterna: mlCategoriaExterna,
          comisionPctOverride: mlComisionOverride,
          externalId: mlExternalId,
          externalUrl: mlExternalUrl,
        },
        update: {
          habilitada: mlHabilitada,
          tipoPublicacion: mlTipo,
          categoriaExterna: mlCategoriaExterna,
          comisionPctOverride: mlComisionOverride,
          externalId: mlExternalId,
          externalUrl: mlExternalUrl,
        },
      })

      await tx.publicacionCanal.upsert({
        where: { productId_canal: { productId, canal: 'facebook' } },
        create: {
          productId,
          canal: 'facebook',
          habilitada: fbHabilitada,
          externalId: fbExternalId,
          externalUrl: fbExternalUrl,
        },
        update: {
          habilitada: fbHabilitada,
          externalId: fbExternalId,
          externalUrl: fbExternalUrl,
        },
      })
    })

    revalidarProductoYPublicaciones(productId)
  })
}

/**
 * Registra una sincronización manual (útil en Fase 1 cuando se publica o actualiza a mano):
 * congela el snapshot de precio BCV, escalón, stock y hash de contenido para detectar
 * automáticamente futuros desfases de brecha o stock.
 */
export async function registrarEstadoManualCanal(
  productId: number,
  canalRaw: string,
  nuevoEstado: 'activa' | 'pausada',
): Promise<ActionResult> {
  return conErrorDeNegocio(async () => {
    if (!esCanalVenta(canalRaw)) throw new ErrorDeNegocio('Canal desconocido.')
    const canal: CanalVenta = canalRaw

    const [product, configRows] = await Promise.all([
      db.product.findUnique({
        where: { id: productId },
        include: {
          fichaVenta: true,
          imagenes: { orderBy: [{ orden: 'asc' }, { id: 'asc' }], select: { url: true } },
          publicaciones: { where: { canal } },
          assemblies: { select: { ensamble: { select: { nameEs: true, nameEn: true } } } },
        },
      }),
      db.config.findMany({ select: { key: true, value: true } }),
    ])
    if (!product) throw new ErrorDeNegocio('La pieza no existe.')

    const cfg = toConfigMap(configRows)
    const pubExistente = product.publicaciones[0] ?? null
    const tipoMl: TipoPublicacionMl | null = canal === 'mercadolibre'
      ? (esTipoMl(pubExistente?.tipoPublicacion) ? pubExistente!.tipoPublicacion : mlTipoDefault(cfg))
      : null

    if (nuevoEstado === 'activa') {
      if (product.stock <= 0) throw new ErrorDeNegocio('No se puede marcar activa una pieza sin stock físico.')
      if (product.discontinuedAt) throw new ErrorDeNegocio('No se puede publicar una pieza descontinuada.')
      if (!product.fichaVenta?.titulo.trim() || !product.fichaVenta?.descripcion.trim()) {
        throw new ErrorDeNegocio('Guardá primero el título y la descripción en la ficha de venta.')
      }
      const fotos = product.imagenes.length > 0
        ? product.imagenes.map(i => i.url)
        : product.imageUrl ? [product.imageUrl] : []
      if (fotos.length === 0) throw new ErrorDeNegocio('Agregá al menos una foto antes de marcarla activa.')

      const precio = calcPrecioCanal(Number(product.price), canal, cfg, {
        tipoMl,
        comisionPctOverride: pubExistente?.comisionPctOverride != null ? Number(pubExistente.comisionPctOverride) : null,
      })
      if (!precio) throw new ErrorDeNegocio('Falta un precio de venta válido o la tasa BCV en /config.')

      const ensambles = product.assemblies
        .flatMap(a => [a.ensamble.nameEs, a.ensamble.nameEn])
        .filter((s): s is string => Boolean(s))
      const descRender = renderDescripcionCanal(canal, product.fichaVenta, { ...product, ensambles }, cfg)
      const hash = hashContenidoPublicacion(product.fichaVenta.titulo, descRender, fotos)
      const accion = pubExistente?.estadoExterno === 'activa'
        ? 'precio'
        : pubExistente?.estadoExterno === 'pausada'
          ? 'reactivar'
          : 'publicar'

      await db.$transaction(async tx => {
        const pub = await tx.publicacionCanal.upsert({
          where: { productId_canal: { productId, canal } },
          create: {
            productId,
            canal,
            habilitada: true,
            estadoExterno: 'activa',
            tipoPublicacion: tipoMl,
            precioPublicado: precio.precioCanalBcv,
            escalonPublicado: precio.escalonPct,
            stockPublicado: product.stock,
            contenidoHash: hash,
            ultimoSyncAt: new Date(),
            ultimoError: null,
          },
          update: {
            estadoExterno: 'activa',
            tipoPublicacion: tipoMl,
            precioPublicado: precio.precioCanalBcv,
            escalonPublicado: precio.escalonPct,
            stockPublicado: product.stock,
            contenidoHash: hash,
            ultimoSyncAt: new Date(),
            ultimoError: null,
          },
        })
        await tx.publicacionLog.create({
          data: {
            publicacionId: pub.id,
            accion,
            estado: 'ok',
            precioAntes: pubExistente?.precioPublicado ?? null,
            precioDespues: precio.precioCanalBcv,
            stockAntes: pubExistente?.stockPublicado ?? null,
            stockDespues: product.stock,
            detalle: `Sincronización manual (${precio.escalonPct}% escalón BCV)`,
          },
        })
      })
    } else {
      await db.$transaction(async tx => {
        const pub = await tx.publicacionCanal.upsert({
          where: { productId_canal: { productId, canal } },
          create: {
            productId,
            canal,
            habilitada: true,
            estadoExterno: 'pausada',
            tipoPublicacion: tipoMl,
            ultimoSyncAt: new Date(),
            ultimoError: null,
          },
          update: {
            estadoExterno: 'pausada',
            ultimoSyncAt: new Date(),
            ultimoError: null,
          },
        })
        await tx.publicacionLog.create({
          data: {
            publicacionId: pub.id,
            accion: 'pausar',
            estado: 'ok',
            precioAntes: pubExistente?.precioPublicado ?? null,
            precioDespues: pubExistente?.precioPublicado ?? null,
            stockAntes: pubExistente?.stockPublicado ?? null,
            stockDespues: product.stock,
            detalle: 'Pausada manualmente',
          },
        })
      })
    }

    revalidarProductoYPublicaciones(productId)
  })
}

export type ResultadoSyncAction =
  | { ok: true; mensaje: string; aviso?: string | null }
  | { ok: false; error: string }

/** Sincroniza una sola pieza con la API oficial de MercadoLibre Venezuela. */
export async function sincronizarProductoMlAction(productId: number): Promise<ResultadoSyncAction> {
  try {
    const conn = await estadoConexionMl(db)
    if (!conn.conectado) {
      return { ok: false, error: 'MercadoLibre no está conectado. Conectá tu cuenta en /config.' }
    }
    const r = await sincronizarPublicacionMl(db, productId)
    revalidarProductoYPublicaciones(productId)
    if (!r.ok) {
      return { ok: false, error: r.error || 'MercadoLibre rechazó la sincronización.' }
    }
    if (r.omitida) {
      return {
        ok: true,
        mensaje: r.accion === 'al_dia'
          ? 'La publicación ya estaba al día en MercadoLibre.'
          : `Sin cambios (${r.accion})${r.aviso ? `: ${r.aviso}` : ''}.`,
      }
    }
    const verbo: Record<string, string> = {
      publicar: 'Publicada en MercadoLibre',
      actualizar: 'Actualizada en MercadoLibre',
      pausar: 'Pausada en MercadoLibre',
      reactivar: 'Reactivada en MercadoLibre',
    }
    return {
      ok: true,
      mensaje: `${verbo[r.accion] ?? 'Sincronizada'}${r.externalId ? ` (${r.externalId})` : ''}.`,
      aviso: r.aviso,
    }
  } catch (e) {
    if (e instanceof ErrorDeNegocio) return { ok: false, error: e.message }
    throw e
  }
}

/** Sincroniza toda la cola pendiente de MercadoLibre (o solo actualizaciones/pausas de activas). */
export async function sincronizarColaMlAction(soloActivas = false): Promise<ResultadoSyncAction> {
  try {
    const conn = await estadoConexionMl(db)
    if (!conn.conectado) {
      return { ok: false, error: 'MercadoLibre no está conectado. Conectá tu cuenta en /config.' }
    }
    const res = await sincronizarColaMl(db, { soloActivas })
    revalidatePath('/publicaciones')
    for (const item of res.resultados) {
      revalidatePath(`/products/${item.productId}`)
    }

    const partes = [
      res.publicadas > 0 ? `${res.publicadas} publicada(s)` : null,
      res.actualizadas > 0 ? `${res.actualizadas} actualizada(s)` : null,
      res.pausadas > 0 ? `${res.pausadas} pausada(s)` : null,
      res.reactivadas > 0 ? `${res.reactivadas} reactivada(s)` : null,
    ].filter(Boolean)

    if (res.errores > 0) {
      const primerError = res.resultados.find(x => !x.ok)
      const resumenOk = partes.length > 0 ? `Se aplicaron: ${partes.join(', ')}. ` : ''
      return {
        ok: false,
        error: `${resumenOk}${res.errores} con error${primerError ? ` (ej. #${primerError.productId}: ${primerError.error})` : ''}.`,
      }
    }

    if (partes.length === 0) {
      return { ok: true, mensaje: 'No había acciones pendientes para MercadoLibre.' }
    }
    return {
      ok: true,
      mensaje: `MercadoLibre sincronizado: ${partes.join(', ')}.`,
      aviso: res.avisos.length > 0 ? res.avisos.join(' · ') : null,
    }
  } catch (e) {
    if (e instanceof ErrorDeNegocio) return { ok: false, error: e.message }
    throw e
  }
}
