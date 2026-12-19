// ─────────────────────────────────────────────────────────────────────────────
// Orquestación en servidor de la cola de Facebook Marketplace.
//
// Usado por los endpoints `/api/worker/estado`, `/api/worker/facebook/pendientes`
// y `/api/worker/facebook/[id]/resultado`.
// ─────────────────────────────────────────────────────────────────────────────

import type { PrismaClient } from '@prisma/client'
import { escalonBcvVigente } from './calc'
import { calcPrecioCanal } from './canales-precio'
import { toConfigMap } from './config'
import {
  accionSyncEsEjecutableFb,
  calcularEstadoDespuesResultadoFb,
  etiquetasParaFb,
  extraerExternalIdFacebook,
  filtrarAccionPorModoFb,
  limpiarTextoParaFb,
  normalizarUrlItemFacebook,
  ordenarTareasFb,
  type ModoWorkerFb,
  type ResultadoWorkerFbInput,
  type TareaFacebookDTO,
} from './facebook-worker'
import {
  hashContenidoPublicacion,
  renderDescripcionCanal,
} from './plantilla-publicacion'
import { nombreCliente } from './nombres'
import {
  evaluarSyncCanal,
  resumirColaCanal,
  type EstadoExterno,
  type PublicacionParaSync,
  type ResumenColaCanal,
} from './reconciliar-publicaciones'
import { marcaDefaultPorTipo, resolverTipoProducto } from './tipo-producto'

function nombresEnsamblesDe(
  assemblies: { ensamble: { nameEs: string | null; nameEn: string } }[],
): string[] {
  return assemblies.flatMap(a => [a.ensamble.nameEs, a.ensamble.nameEn]).filter((s): s is string => Boolean(s))
}

export interface ConsultaColaFbResult {
  escalonPct: number | null
  resumen: ResumenColaCanal
  totalPendientes: number
  totalEnCola: number
  tareas: TareaFacebookDTO[]
}

export async function consultarColaFacebook(
  db: PrismaClient,
  opts: { modo?: ModoWorkerFb; limite?: number; soloProductId?: number } = {},
): Promise<ConsultaColaFbResult> {
  const modo: ModoWorkerFb = opts.modo ?? 'all'
  const limite = Math.min(Math.max(opts.limite ?? 10, 1), 50)

  const [productos, configRows] = await Promise.all([
    db.product.findMany({
      where: opts.soloProductId != null
        ? { id: opts.soloProductId }
        : {
            OR: [
              { stock: { gt: 0 } },
              { publicaciones: { some: { canal: 'facebook' } } },
            ],
          },
      include: {
        fichaVenta: true,
        imagenes: { orderBy: [{ orden: 'asc' }, { id: 'asc' }], select: { url: true } },
        publicaciones: { where: { canal: 'facebook' } },
        assemblies: { select: { ensamble: { select: { nameEs: true, nameEn: true } } } },
      },
      orderBy: [{ stock: 'desc' }, { id: 'asc' }],
    }),
    db.config.findMany({ select: { key: true, value: true } }),
  ])

  const cfg = toConfigMap(configRows)
  const escalonPct = escalonBcvVigente(cfg)

  const evals: { eval: ReturnType<typeof evaluarSyncCanal>; ultimoError: string | null }[] = []
  const tareasCandidatas: TareaFacebookDTO[] = []

  for (const p of productos) {
    const fotos = p.imagenes.length > 0
      ? p.imagenes.map(i => i.url)
      : p.imageUrl ? [p.imageUrl] : []
    const ensambles = nombresEnsamblesDe(p.assemblies)

    const reg = p.publicaciones[0] ?? null
    const pubSync: PublicacionParaSync = reg
      ? {
          canal: 'facebook',
          habilitada: reg.habilitada,
          estadoExterno: reg.estadoExterno as EstadoExterno,
          externalId: reg.externalId,
          externalUrl: reg.externalUrl,
          tipoPublicacion: null,
          comisionPctOverride: null,
          precioPublicado: reg.precioPublicado != null ? Number(reg.precioPublicado) : null,
          escalonPublicado: reg.escalonPublicado != null ? Number(reg.escalonPublicado) : null,
          stockPublicado: reg.stockPublicado,
          contenidoHash: reg.contenidoHash,
          ultimoError: reg.ultimoError,
        }
      : {
          canal: 'facebook',
          habilitada: true,
          estadoExterno: 'no_publicada',
          externalId: null,
          externalUrl: null,
          tipoPublicacion: null,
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

    evals.push({ eval: ev, ultimoError: pubSync.ultimoError })

    if (!accionSyncEsEjecutableFb(ev.accion)) continue
    if (!filtrarAccionPorModoFb(modo, ev.accion)) continue

    const tipoProducto = resolverTipoProducto(p.fichaVenta?.tipoProducto, {
      bajajCode: p.bajajCode,
      sourceUrl: p.sourceUrl,
      ensambles,
    })
    const nombre = nombreCliente(p)

    // Para publicar/actualizar/reactivar siempre hay precio y título; para pausar puede no haber.
    const precioEntero = ev.precio?.precioCanalBcv ?? pubSync.precioPublicado ?? 0
    const titulo = ev.tituloFinal ?? p.fichaVenta?.titulo.trim() ?? nombre
    const descripcion = limpiarTextoParaFb(ev.descripcionFinal ?? p.fichaVenta?.descripcion ?? '')

    tareasCandidatas.push({
      productId: p.id,
      bajajCode: p.bajajCode,
      nombre,
      stock: p.stock,
      accion: ev.accion,
      cambios: ev.cambios,
      titulo,
      precioEnteroUsd: Math.round(precioEntero),
      escalonPct: ev.precio?.escalonPct ?? escalonPct ?? 0,
      descripcion,
      condicion: p.fichaVenta?.condicion === 'usado' ? 'usado' : 'nuevo',
      marca: p.fichaVenta?.marca?.trim() || marcaDefaultPorTipo(tipoProducto),
      tipoProducto,
      sinTraducir: ev.sinTraducir,
      etiquetas: etiquetasParaFb(p.etiquetas),
      fotos,
      contenidoHash: ev.contenidoHashActual,
      externalId: pubSync.externalId ?? extraerExternalIdFacebook(pubSync.externalUrl),
      externalUrl: normalizarUrlItemFacebook(pubSync.externalUrl ?? pubSync.externalId),
      precioPublicado: pubSync.precioPublicado,
      ultimoError: pubSync.ultimoError,
    })
  }

  const resumen = resumirColaCanal(evals)
  const totalPendientes =
    resumen.porPausar +
    resumen.porActualizarPrecio +
    resumen.porActualizarOtros +
    resumen.porReactivar +
    resumen.porPublicar

  const ordenadas = ordenarTareasFb(tareasCandidatas)

  return {
    escalonPct,
    resumen,
    totalPendientes,
    totalEnCola: ordenadas.length,
    tareas: ordenadas.slice(0, limite),
  }
}

export type ResultadoPersistenciaWorkerFb =
  | {
      ok: true
      productId: number
      estadoExterno: EstadoExterno
      externalId: string | null
      externalUrl: string | null
      precioPublicado: number | null
    }
  | {
      ok: false
      status: number
      error: string
    }

export async function registrarResultadoWorkerFacebook(
  db: PrismaClient,
  productId: number,
  input: ResultadoWorkerFbInput,
): Promise<ResultadoPersistenciaWorkerFb> {
  const [product, configRows] = await Promise.all([
    db.product.findUnique({
      where: { id: productId },
      include: {
        fichaVenta: true,
        imagenes: { orderBy: [{ orden: 'asc' }, { id: 'asc' }], select: { url: true } },
        publicaciones: { where: { canal: 'facebook' } },
        assemblies: { select: { ensamble: { select: { nameEs: true, nameEn: true } } } },
      },
    }),
    db.config.findMany({ select: { key: true, value: true } }),
  ])

  if (!product) {
    return { ok: false, status: 404, error: `La pieza #${productId} no existe.` }
  }

  const cfg = toConfigMap(configRows)
  const prev = product.publicaciones[0] ?? null
  const estadoPrevio: EstadoExterno = (prev?.estadoExterno as EstadoExterno | undefined) ?? 'no_publicada'
  const nuevoEstado = calcularEstadoDespuesResultadoFb(input.accion, input.ok, estadoPrevio)

  const precioAntes = prev?.precioPublicado != null ? Number(prev.precioPublicado) : null
  const stockAntes = prev?.stockPublicado ?? null

  const externalIdFinal =
    input.externalId ??
    extraerExternalIdFacebook(input.externalUrl) ??
    prev?.externalId ??
    extraerExternalIdFacebook(prev?.externalUrl) ??
    null
  const externalUrlFinal =
    normalizarUrlItemFacebook(input.externalUrl ?? externalIdFinal) ??
    prev?.externalUrl ??
    null

  if (!input.ok) {
    const msg = input.error ?? 'Error reportado por el worker de Facebook.'
    await db.$transaction(async tx => {
      const pub = await tx.publicacionCanal.upsert({
        where: { productId_canal: { productId, canal: 'facebook' } },
        create: {
          productId,
          canal: 'facebook',
          habilitada: true,
          estadoExterno: estadoPrevio,
          externalId: externalIdFinal,
          externalUrl: externalUrlFinal,
          ultimoError: msg,
        },
        update: {
          externalId: externalIdFinal,
          externalUrl: externalUrlFinal,
          ultimoError: msg,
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
          detalle: `[worker:${input.accion}] ${msg}`.slice(0, 500),
        },
      })
    })

    return {
      ok: true,
      productId,
      estadoExterno: estadoPrevio,
      externalId: externalIdFinal,
      externalUrl: externalUrlFinal,
      precioPublicado: precioAntes,
    }
  }

  if (input.accion === 'pausar') {
    await db.$transaction(async tx => {
      const pub = await tx.publicacionCanal.upsert({
        where: { productId_canal: { productId, canal: 'facebook' } },
        create: {
          productId,
          canal: 'facebook',
          habilitada: true,
          estadoExterno: 'pausada',
          externalId: externalIdFinal,
          externalUrl: externalUrlFinal,
          ultimoSyncAt: new Date(),
          ultimoError: null,
        },
        update: {
          estadoExterno: 'pausada',
          externalId: externalIdFinal,
          externalUrl: externalUrlFinal,
          ultimoSyncAt: new Date(),
          ultimoError: null,
        },
      })
      await tx.publicacionLog.create({
        data: {
          publicacionId: pub.id,
          accion: 'pausar',
          estado: 'ok',
          precioAntes,
          precioDespues: precioAntes,
          stockAntes,
          stockDespues: product.stock,
          detalle: input.detalle ?? 'Marcada como agotada/pausada por worker Facebook',
        },
      })
    })

    return {
      ok: true,
      productId,
      estadoExterno: 'pausada',
      externalId: externalIdFinal,
      externalUrl: externalUrlFinal,
      precioPublicado: precioAntes,
    }
  }

  // publicar / actualizar / reactivar
  const fotos = product.imagenes.length > 0
    ? product.imagenes.map(i => i.url)
    : product.imageUrl ? [product.imageUrl] : []

  const precioCalc = calcPrecioCanal(Number(product.price), 'facebook', cfg)
  const precioFinal = input.precioAplicado ?? precioCalc?.precioCanalBcv ?? precioAntes
  const escalonFinal = precioCalc?.escalonPct ?? escalonBcvVigente(cfg) ?? (prev?.escalonPublicado != null ? Number(prev.escalonPublicado) : null)

  let contenidoHashFinal = prev?.contenidoHash ?? null
  if (product.fichaVenta?.titulo.trim()) {
    const descRender = renderDescripcionCanal(
      'facebook',
      product.fichaVenta,
      { ...product, ensambles: nombresEnsamblesDe(product.assemblies) },
      cfg,
    )
    contenidoHashFinal = hashContenidoPublicacion(product.fichaVenta.titulo, descRender, fotos)
  }

  const accionLog = input.accion === 'actualizar'
    ? (precioAntes !== precioFinal ? 'precio' : 'contenido')
    : input.accion

  await db.$transaction(async tx => {
    const pub = await tx.publicacionCanal.upsert({
      where: { productId_canal: { productId, canal: 'facebook' } },
      create: {
        productId,
        canal: 'facebook',
        habilitada: true,
        estadoExterno: 'activa',
        externalId: externalIdFinal,
        externalUrl: externalUrlFinal,
        precioPublicado: precioFinal,
        escalonPublicado: escalonFinal,
        stockPublicado: product.stock,
        contenidoHash: contenidoHashFinal,
        ultimoSyncAt: new Date(),
        ultimoError: null,
      },
      update: {
        estadoExterno: 'activa',
        externalId: externalIdFinal,
        externalUrl: externalUrlFinal,
        precioPublicado: precioFinal,
        escalonPublicado: escalonFinal,
        stockPublicado: product.stock,
        contenidoHash: contenidoHashFinal,
        ultimoSyncAt: new Date(),
        ultimoError: null,
      },
    })
    await tx.publicacionLog.create({
      data: {
        publicacionId: pub.id,
        accion: accionLog,
        estado: 'ok',
        precioAntes,
        precioDespues: precioFinal,
        stockAntes,
        stockDespues: product.stock,
        detalle:
          input.detalle ??
          `Worker Facebook (${input.accion}${escalonFinal != null ? ` · escalón ${escalonFinal}%` : ''})`,
      },
    })
  })

  return {
    ok: true,
    productId,
    estadoExterno: nuevoEstado,
    externalId: externalIdFinal,
    externalUrl: externalUrlFinal,
    precioPublicado: precioFinal,
  }
}
