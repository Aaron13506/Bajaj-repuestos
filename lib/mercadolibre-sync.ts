// ─────────────────────────────────────────────────────────────────────────────
// Orquestador de sincronización con MercadoLibre Venezuela (MLV).
//
// Compartido por:
//  - `scripts/ml-sync.ts` (CLI `pnpm ml:sync [--dry] [--solo=id]`)
//  - `scripts/update-fx-rates.ts` (cron horario cuando `ml_auto_sync = true`)
//  - Server Actions de `/publicaciones` y `/products/[id]`
//
// La acción a ejecutar SIEMPRE nace de `evaluarSyncCanal` (regla pura). Si la API
// falla, el snapshot viejo no se pisa: se guarda `ultimoError` y un `PublicacionLog`.
// ─────────────────────────────────────────────────────────────────────────────

import type { PrismaClient } from '@prisma/client'
import { ErrorDeNegocio } from './action-result'
import { esTipoMl, mlTipoDefault, type TipoPublicacionMl } from './canales-precio'
import { toConfigMap, type ConfigMap } from './config'
import {
  actualizarDescripcionMlv,
  actualizarItemMlv,
  consultarComisionMlv,
  predecirCategoriaMlv,
  publicarItemMlv,
} from './mercadolibre'
import {
  construirPayloadActualizarItemMl,
  construirPayloadCrearItemMl,
} from './mercadolibre-payload'
import { nombreCliente } from './nombres'
import {
  evaluarSyncCanal,
  type AccionSync,
  type CambioDetectado,
  type EstadoExterno,
  type PublicacionParaSync,
} from './reconciliar-publicaciones'

const PAUSA_ENTRE_ITEMS_MS = 350

const PRIORIDAD_ACCION: Record<AccionSync, number> = {
  pausar: 0,
  actualizar: 1,
  reactivar: 2,
  publicar: 3,
  al_dia: 9,
  pausada: 9,
  bloqueada: 9,
  inactiva: 9,
}

export interface ResultadoSyncItemMl {
  productId: number
  nombre: string
  bajajCode: string | null
  accion: AccionSync
  cambios: CambioDetectado[]
  ok: boolean
  omitida?: boolean
  dryRun?: boolean
  externalId?: string | null
  externalUrl?: string | null
  categoriaId?: string | null
  precioAntes?: number | null
  precioDespues?: number | null
  stockAntes?: number | null
  stockDespues?: number | null
  aviso?: string | null
  error?: string | null
}

export interface ResumenSyncMl {
  dryRun: boolean
  totalEvaluados: number
  publicadas: number
  actualizadas: number
  pausadas: number
  reactivadas: number
  omitidas: number
  errores: number
  avisos: string[]
  resultados: ResultadoSyncItemMl[]
}

export interface OpcionesSyncMl {
  dryRun?: boolean
  /** Si true, solo procesa anuncios ya vivos (`pausar` y `actualizar`): no publica nuevos ni reactiva. */
  soloActivas?: boolean
  limite?: number
  cfg?: ConfigMap
}

function esperar(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function truncarError(msg: string, max = 500): string {
  return msg.length > max ? `${msg.slice(0, max - 1)}…` : msg
}

function nombresEnsamblesDe(
  assemblies: { ensamble: { nameEs: string | null; nameEn: string } }[],
): string[] {
  return assemblies.flatMap(a => [a.ensamble.nameEs, a.ensamble.nameEn]).filter((s): s is string => Boolean(s))
}

async function cargarConfig(db: PrismaClient, cfg?: ConfigMap): Promise<ConfigMap> {
  if (cfg) return cfg
  return toConfigMap(await db.config.findMany({ select: { key: true, value: true } }))
}

async function registrarErrorSyncMl(
  db: PrismaClient,
  productId: number,
  tipoMl: TipoPublicacionMl,
  precioAntes: number | null,
  stockAntes: number | null,
  mensaje: string,
) {
  const limpio = truncarError(mensaje)
  try {
    await db.$transaction(async tx => {
      const pub = await tx.publicacionCanal.upsert({
        where: { productId_canal: { productId, canal: 'mercadolibre' } },
        create: {
          productId,
          canal: 'mercadolibre',
          habilitada: true,
          estadoExterno: 'no_publicada',
          tipoPublicacion: tipoMl,
          ultimoError: limpio,
        },
        update: {
          ultimoError: limpio,
        },
      })
      await tx.publicacionLog.create({
        data: {
          publicacionId: pub.id,
          accion: 'error',
          estado: 'error',
          precioAntes,
          precioDespues: precioAntes,
          stockAntes,
          stockDespues: stockAntes,
          detalle: limpio,
        },
      })
    })
  } catch (e) {
    console.error(`ml-sync: no se pudo registrar el error del producto #${productId}:`, e)
  }
}

/**
 * Sincroniza un único producto contra MercadoLibre Venezuela según `evaluarSyncCanal`.
 */
export async function sincronizarPublicacionMl(
  db: PrismaClient,
  productId: number,
  opts: OpcionesSyncMl = {},
): Promise<ResultadoSyncItemMl> {
  const [product, cfg] = await Promise.all([
    db.product.findUnique({
      where: { id: productId },
      include: {
        fichaVenta: true,
        imagenes: { orderBy: [{ orden: 'asc' }, { id: 'asc' }], select: { url: true } },
        publicaciones: { where: { canal: 'mercadolibre' } },
        assemblies: { select: { ensamble: { select: { nameEs: true, nameEn: true } } } },
      },
    }),
    cargarConfig(db, opts.cfg),
  ])

  if (!product) {
    throw new ErrorDeNegocio(`La pieza #${productId} no existe.`)
  }

  const fotos = product.imagenes.length > 0
    ? product.imagenes.map(i => i.url)
    : product.imageUrl ? [product.imageUrl] : []
  const ensambles = nombresEnsamblesDe(product.assemblies)

  const reg = product.publicaciones[0] ?? null
  const tipoDefault = mlTipoDefault(cfg)
  const tipoMl: TipoPublicacionMl = esTipoMl(reg?.tipoPublicacion) ? reg!.tipoPublicacion : tipoDefault

  const pubSync: PublicacionParaSync = reg
    ? {
        canal: 'mercadolibre',
        habilitada: reg.habilitada,
        estadoExterno: reg.estadoExterno as EstadoExterno,
        externalId: reg.externalId,
        externalUrl: reg.externalUrl,
        tipoPublicacion: tipoMl,
        comisionPctOverride: reg.comisionPctOverride != null ? Number(reg.comisionPctOverride) : null,
        precioPublicado: reg.precioPublicado != null ? Number(reg.precioPublicado) : null,
        escalonPublicado: reg.escalonPublicado != null ? Number(reg.escalonPublicado) : null,
        stockPublicado: reg.stockPublicado,
        contenidoHash: reg.contenidoHash,
        ultimoError: reg.ultimoError,
      }
    : {
        canal: 'mercadolibre',
        habilitada: true,
        estadoExterno: 'no_publicada',
        externalId: null,
        externalUrl: null,
        tipoPublicacion: tipoDefault,
        comisionPctOverride: null,
        precioPublicado: null,
        escalonPublicado: null,
        stockPublicado: null,
        contenidoHash: null,
        ultimoError: null,
      }

  const ev = evaluarSyncCanal(
    pubSync,
    {
      id: product.id,
      nameEs: product.nameEs,
      nameEn: product.nameEn,
      etiquetas: product.etiquetas,
      bajajCode: product.bajajCode,
      altSku: product.altSku,
      sourceUrl: product.sourceUrl,
      compatibleModels: product.compatibleModels,
      description: product.description,
      ensambles,
      price: Number(product.price),
      stock: product.stock,
      discontinuedAt: product.discontinuedAt,
    },
    product.fichaVenta,
    fotos,
    cfg,
  )

  const base: Omit<ResultadoSyncItemMl, 'ok'> = {
    productId: product.id,
    nombre: nombreCliente(product),
    bajajCode: product.bajajCode,
    accion: ev.accion,
    cambios: ev.cambios,
    externalId: pubSync.externalId,
    externalUrl: pubSync.externalUrl,
    categoriaId: reg?.categoriaExterna ?? null,
    precioAntes: pubSync.precioPublicado,
    precioDespues: ev.precio?.precioCanalBcv ?? null,
    stockAntes: pubSync.stockPublicado,
    stockDespues: product.stock,
  }

  // Sin acción ejecutable.
  if (ev.accion === 'al_dia' || ev.accion === 'inactiva' || ev.accion === 'pausada' || ev.accion === 'bloqueada') {
    return {
      ...base,
      ok: true,
      omitida: true,
      aviso: ev.accion === 'bloqueada' ? ev.bloqueos.join(' · ') : null,
    }
  }

  if (opts.soloActivas && ev.accion !== 'pausar' && ev.accion !== 'actualizar') {
    return { ...base, ok: true, omitida: true }
  }

  if (opts.dryRun) {
    return {
      ...base,
      ok: true,
      dryRun: true,
      aviso: ev.sinTraducir ? 'Sin traducir al español en catálogo (revisá título/descripción)' : null,
    }
  }

  try {
    if (ev.accion === 'publicar') {
      if (!product.fichaVenta || !ev.precio || !ev.tituloFinal || !ev.descripcionFinal || !ev.contenidoHashActual) {
        throw new ErrorDeNegocio('La ficha o el precio no están completos para publicar en MercadoLibre.')
      }

      let categoryId = reg?.categoriaExterna?.trim() || ''
      if (!categoryId) {
        const pred = await predecirCategoriaMlv(db, ev.tituloFinal)
        if (!pred) {
          throw new ErrorDeNegocio(
            'MercadoLibre no pudo predecir una categoría MLV para este título. Cargá el código de categoría manualmente en la ficha.',
          )
        }
        categoryId = pred.categoryId
      }

      const avisos: string[] = []
      try {
        const comisionCheck = await consultarComisionMlv(
          db,
          categoryId,
          ev.precio.precioCanalBcv,
          tipoMl,
          ev.precio.comisionPct,
        )
        if (comisionCheck?.alerta) avisos.push(comisionCheck.alerta)
      } catch {
        // Consulta informativa: si falla listing_prices no bloqueamos la publicación.
      }

      const payload = construirPayloadCrearItemMl({
        titulo: ev.tituloFinal,
        categoryId,
        precioBcv: ev.precio.precioCanalBcv,
        stock: product.stock,
        condicion: product.fichaVenta.condicion,
        tipoMl,
        urlsFotos: fotos,
        marca: product.fichaVenta.marca,
        tipoProducto: product.fichaVenta.tipoProducto,
        bajajCode: product.bajajCode,
        altSku: product.altSku,
        sourceUrl: product.sourceUrl,
        compatibleModels: product.compatibleModels,
        ensambles,
      })

      const { item, avisoDescripcion } = await publicarItemMlv(db, payload, ev.descripcionFinal)
      if (avisoDescripcion) avisos.push(avisoDescripcion)

      const detalle = [
        `Publicada en MLV (${item.id}, cat ${item.category_id || categoryId}, ${tipoMl}, escalón ${ev.precio.escalonPct}%)`,
        ...avisos,
      ].join(' · ')

      await db.$transaction(async tx => {
        const pub = await tx.publicacionCanal.upsert({
          where: { productId_canal: { productId: product.id, canal: 'mercadolibre' } },
          create: {
            productId: product.id,
            canal: 'mercadolibre',
            habilitada: true,
            estadoExterno: 'activa',
            externalId: item.id,
            externalUrl: item.permalink,
            tipoPublicacion: tipoMl,
            categoriaExterna: item.category_id || categoryId,
            precioPublicado: ev.precio!.precioCanalBcv,
            escalonPublicado: ev.precio!.escalonPct,
            stockPublicado: product.stock,
            contenidoHash: ev.contenidoHashActual,
            ultimoSyncAt: new Date(),
            ultimoError: avisoDescripcion ? truncarError(avisoDescripcion) : null,
          },
          update: {
            estadoExterno: 'activa',
            externalId: item.id,
            externalUrl: item.permalink,
            tipoPublicacion: tipoMl,
            categoriaExterna: item.category_id || categoryId,
            precioPublicado: ev.precio!.precioCanalBcv,
            escalonPublicado: ev.precio!.escalonPct,
            stockPublicado: product.stock,
            contenidoHash: ev.contenidoHashActual,
            ultimoSyncAt: new Date(),
            ultimoError: avisoDescripcion ? truncarError(avisoDescripcion) : null,
          },
        })
        await tx.publicacionLog.create({
          data: {
            publicacionId: pub.id,
            accion: 'publicar',
            estado: 'ok',
            precioAntes: pubSync.precioPublicado,
            precioDespues: ev.precio!.precioCanalBcv,
            stockAntes: pubSync.stockPublicado,
            stockDespues: product.stock,
            detalle: truncarError(detalle),
          },
        })
      })

      return {
        ...base,
        ok: true,
        externalId: item.id,
        externalUrl: item.permalink,
        categoriaId: item.category_id || categoryId,
        aviso: avisos.length > 0 ? avisos.join(' · ') : null,
      }
    }

    if (ev.accion === 'pausar') {
      const externalId = pubSync.externalId?.trim()
      if (!externalId) {
        throw new ErrorDeNegocio('Está marcada activa en ML, pero falta su ID externo (MLV…) para poder pausarla.')
      }

      await actualizarItemMlv(db, externalId, { status: 'paused' })

      const motivo = product.stock <= 0
        ? 'sin stock'
        : product.discontinuedAt
          ? 'descontinuada'
          : !pubSync.habilitada
            ? 'canal deshabilitado'
            : 'ficha en borrador'

      await db.$transaction(async tx => {
        const pub = await tx.publicacionCanal.update({
          where: { productId_canal: { productId: product.id, canal: 'mercadolibre' } },
          data: {
            estadoExterno: 'pausada',
            stockPublicado: product.stock,
            ultimoSyncAt: new Date(),
            ultimoError: null,
          },
        })
        await tx.publicacionLog.create({
          data: {
            publicacionId: pub.id,
            accion: 'pausar',
            estado: 'ok',
            precioAntes: pubSync.precioPublicado,
            precioDespues: pubSync.precioPublicado,
            stockAntes: pubSync.stockPublicado,
            stockDespues: product.stock,
            detalle: `Pausada automáticamente en MLV (${motivo})`,
          },
        })
      })

      return { ...base, ok: true, precioDespues: pubSync.precioPublicado }
    }

    if (ev.accion === 'reactivar') {
      const externalId = pubSync.externalId?.trim()
      if (!externalId) {
        throw new ErrorDeNegocio('Está marcada pausada en ML, pero falta su ID externo (MLV…) para reactivarla.')
      }
      if (!ev.precio || !ev.contenidoHashActual) {
        throw new ErrorDeNegocio('Faltan datos de precio o ficha para reactivar en MercadoLibre.')
      }

      const contenidoCambio = pubSync.contenidoHash != null && pubSync.contenidoHash !== ev.contenidoHashActual
      const plan = construirPayloadActualizarItemMl({
        accion: 'reactivar',
        cambios: ['precio', 'stock', ...(contenidoCambio ? (['contenido'] as CambioDetectado[]) : [])],
        precioBcv: ev.precio.precioCanalBcv,
        stock: product.stock,
        titulo: ev.tituloFinal,
        urlsFotos: fotos,
        contenidoCambio,
      })

      const { item } = await actualizarItemMlv(db, externalId, plan.body)
      if (plan.actualizarDescripcion && ev.descripcionFinal) {
        await actualizarDescripcionMlv(db, externalId, ev.descripcionFinal)
      }

      await db.$transaction(async tx => {
        const pub = await tx.publicacionCanal.update({
          where: { productId_canal: { productId: product.id, canal: 'mercadolibre' } },
          data: {
            estadoExterno: 'activa',
            externalUrl: item?.permalink ?? pubSync.externalUrl,
            precioPublicado: ev.precio!.precioCanalBcv,
            escalonPublicado: ev.precio!.escalonPct,
            stockPublicado: product.stock,
            contenidoHash: ev.contenidoHashActual,
            ultimoSyncAt: new Date(),
            ultimoError: null,
          },
        })
        await tx.publicacionLog.create({
          data: {
            publicacionId: pub.id,
            accion: 'reactivar',
            estado: 'ok',
            precioAntes: pubSync.precioPublicado,
            precioDespues: ev.precio!.precioCanalBcv,
            stockAntes: pubSync.stockPublicado,
            stockDespues: product.stock,
            detalle: `Reactivada en MLV (stock ${product.stock}, $${ev.precio!.precioCanalBcv.toFixed(2)}, escalón ${ev.precio!.escalonPct}%)`,
          },
        })
      })

      return { ...base, ok: true, externalUrl: item?.permalink ?? pubSync.externalUrl }
    }

    // Acción === 'actualizar'
    const externalId = pubSync.externalId?.trim()
    if (!externalId) {
      throw new ErrorDeNegocio('Está marcada activa en ML, pero falta su ID externo (MLV…) para actualizarla.')
    }
    if (!ev.precio || !ev.contenidoHashActual) {
      throw new ErrorDeNegocio('Faltan datos de precio o ficha para actualizar en MercadoLibre.')
    }

    const plan = construirPayloadActualizarItemMl({
      accion: 'actualizar',
      cambios: ev.cambios,
      precioBcv: ev.precio.precioCanalBcv,
      stock: product.stock,
      titulo: ev.tituloFinal,
      urlsFotos: fotos,
    })

    const { item, tituloOmitido } = await actualizarItemMlv(db, externalId, plan.body)
    if (plan.actualizarDescripcion && ev.descripcionFinal) {
      await actualizarDescripcionMlv(db, externalId, ev.descripcionFinal)
    }

    const aviso = tituloOmitido
      ? 'El título no se modificó porque la publicación ya tiene ventas en ML (precio/stock/descripción sí actualizados).'
      : null
    const accionLog = ev.cambios.includes('precio')
      ? 'precio'
      : ev.cambios.includes('stock')
        ? 'stock'
        : 'contenido'

    await db.$transaction(async tx => {
      const pub = await tx.publicacionCanal.update({
        where: { productId_canal: { productId: product.id, canal: 'mercadolibre' } },
        data: {
          externalUrl: item?.permalink ?? pubSync.externalUrl,
          precioPublicado: ev.precio!.precioCanalBcv,
          escalonPublicado: ev.precio!.escalonPct,
          stockPublicado: product.stock,
          contenidoHash: ev.contenidoHashActual,
          ultimoSyncAt: new Date(),
          ultimoError: null,
        },
      })
      await tx.publicacionLog.create({
        data: {
          publicacionId: pub.id,
          accion: accionLog,
          estado: 'ok',
          precioAntes: pubSync.precioPublicado,
          precioDespues: ev.precio!.precioCanalBcv,
          stockAntes: pubSync.stockPublicado,
          stockDespues: product.stock,
          detalle: truncarError(
            `Actualizada en MLV (${ev.cambios.join('+')}, escalón ${ev.precio!.escalonPct}%)${aviso ? ` · ${aviso}` : ''}`,
          ),
        },
      })
    })

    return { ...base, ok: true, externalUrl: item?.permalink ?? pubSync.externalUrl, aviso }
  } catch (err) {
    const mensaje = err instanceof Error ? err.message : 'Error desconocido sincronizando con MercadoLibre'
    await registrarErrorSyncMl(db, product.id, tipoMl, pubSync.precioPublicado, pubSync.stockPublicado, mensaje)
    return { ...base, ok: false, error: mensaje }
  }
}

/**
 * Sincroniza la cola completa de MercadoLibre priorizando pausar sin stock y actualizar
 * precios antes de reactivar o publicar anuncios nuevos.
 */
export async function sincronizarColaMl(
  db: PrismaClient,
  opts: OpcionesSyncMl = {},
): Promise<ResumenSyncMl> {
  const cfg = await cargarConfig(db, opts.cfg)
  const tipoDefault = mlTipoDefault(cfg)

  const productos = await db.product.findMany({
    where: opts.soloActivas
      ? { publicaciones: { some: { canal: 'mercadolibre', estadoExterno: 'activa' } } }
      : {
          OR: [
            { stock: { gt: 0 }, fichaVenta: { listoParaPublicar: true } },
            { publicaciones: { some: { canal: 'mercadolibre' } } },
          ],
        },
    include: {
      fichaVenta: true,
      imagenes: { orderBy: [{ orden: 'asc' }, { id: 'asc' }], select: { url: true } },
      publicaciones: { where: { canal: 'mercadolibre' } },
      assemblies: { select: { ensamble: { select: { nameEs: true, nameEn: true } } } },
    },
    orderBy: [{ stock: 'desc' }, { id: 'asc' }],
  })

  const candidatos: { productId: number; accion: AccionSync }[] = []

  for (const p of productos) {
    const fotos = p.imagenes.length > 0
      ? p.imagenes.map(i => i.url)
      : p.imageUrl ? [p.imageUrl] : []
    const ensambles = nombresEnsamblesDe(p.assemblies)
    const reg = p.publicaciones[0] ?? null
    const tipoMl: TipoPublicacionMl = esTipoMl(reg?.tipoPublicacion) ? reg!.tipoPublicacion : tipoDefault

    const pubSync: PublicacionParaSync = reg
      ? {
          canal: 'mercadolibre',
          habilitada: reg.habilitada,
          estadoExterno: reg.estadoExterno as EstadoExterno,
          externalId: reg.externalId,
          externalUrl: reg.externalUrl,
          tipoPublicacion: tipoMl,
          comisionPctOverride: reg.comisionPctOverride != null ? Number(reg.comisionPctOverride) : null,
          precioPublicado: reg.precioPublicado != null ? Number(reg.precioPublicado) : null,
          escalonPublicado: reg.escalonPublicado != null ? Number(reg.escalonPublicado) : null,
          stockPublicado: reg.stockPublicado,
          contenidoHash: reg.contenidoHash,
          ultimoError: reg.ultimoError,
        }
      : {
          canal: 'mercadolibre',
          habilitada: true,
          estadoExterno: 'no_publicada',
          externalId: null,
          externalUrl: null,
          tipoPublicacion: tipoDefault,
          comisionPctOverride: null,
          precioPublicado: null,
          escalonPublicado: null,
          stockPublicado: null,
          contenidoHash: null,
          ultimoError: null,
        }

    const ev = evaluarSyncCanal(
      pubSync,
      {
        id: p.id,
        nameEs: p.nameEs,
        nameEn: p.nameEn,
        etiquetas: p.etiquetas,
        bajajCode: p.bajajCode,
        altSku: p.altSku,
        sourceUrl: p.sourceUrl,
        compatibleModels: p.compatibleModels,
        description: p.description,
        ensambles,
        price: Number(p.price),
        stock: p.stock,
        discontinuedAt: p.discontinuedAt,
      },
      p.fichaVenta,
      fotos,
      cfg,
    )

    if (ev.accion === 'pausar' || ev.accion === 'actualizar') {
      candidatos.push({ productId: p.id, accion: ev.accion })
    } else if (!opts.soloActivas && (ev.accion === 'reactivar' || ev.accion === 'publicar')) {
      candidatos.push({ productId: p.id, accion: ev.accion })
    }
  }

  candidatos.sort((a, b) => PRIORIDAD_ACCION[a.accion] - PRIORIDAD_ACCION[b.accion])
  const seleccionados = opts.limite && opts.limite > 0 ? candidatos.slice(0, opts.limite) : candidatos

  const resumen: ResumenSyncMl = {
    dryRun: Boolean(opts.dryRun),
    totalEvaluados: productos.length,
    publicadas: 0,
    actualizadas: 0,
    pausadas: 0,
    reactivadas: 0,
    omitidas: 0,
    errores: 0,
    avisos: [],
    resultados: [],
  }

  for (let i = 0; i < seleccionados.length; i++) {
    const r = await sincronizarPublicacionMl(db, seleccionados[i].productId, {
      dryRun: opts.dryRun,
      soloActivas: opts.soloActivas,
      cfg,
    })
    resumen.resultados.push(r)
    if (r.aviso) resumen.avisos.push(`#${r.productId} ${r.nombre}: ${r.aviso}`)

    if (!r.ok) {
      resumen.errores++
    } else if (r.omitida) {
      resumen.omitidas++
    } else if (r.accion === 'publicar') {
      resumen.publicadas++
    } else if (r.accion === 'actualizar') {
      resumen.actualizadas++
    } else if (r.accion === 'pausar') {
      resumen.pausadas++
    } else if (r.accion === 'reactivar') {
      resumen.reactivadas++
    }

    if (!opts.dryRun && i < seleccionados.length - 1) {
      await esperar(PAUSA_ENTRE_ITEMS_MS)
    }
  }

  return resumen
}
