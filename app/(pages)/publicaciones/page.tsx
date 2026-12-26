import Link from 'next/link'
import { db } from '@/lib/db'
import { toConfigMap, num } from '@/lib/config'
import { escalonBcvVigente } from '@/lib/calc'
import { esTipoMl, mlAutoSyncActivo, mlComisionPct, mlTipoDefault, type CanalVenta } from '@/lib/canales-precio'
import { estadoConexionMl } from '@/lib/mercadolibre'
import { necesitaTraduccionPieza } from '@/lib/nombres'
import {
  evaluarSyncCanal,
  resumirColaCanal,
  type EstadoExterno,
  type PublicacionParaSync,
} from '@/lib/reconciliar-publicaciones'
import { analizarCodigoSku, resolverTipoProducto } from '@/lib/tipo-producto'
import MlSyncBarra from '@/components/MlSyncBarra'
import PublicacionesTabla, { type CanalFilaDTO, type FilaPublicacionDTO } from '@/components/PublicacionesTabla'
import TraduccionesIA from '@/components/TraduccionesIA'

export const metadata = { title: 'Publicaciones' }

export default async function PublicacionesPage({
  searchParams,
}: {
  searchParams: Promise<{ filtro?: string }>
}) {
  const { filtro } = await searchParams

  const [productos, configRows, mlEstado] = await Promise.all([
    db.product.findMany({
      where: {
        OR: [
          { stock: { gt: 0 } },
          { publicaciones: { some: {} } },
        ],
      },
      include: {
        imagenes: { orderBy: [{ orden: 'asc' }, { id: 'asc' }], select: { url: true } },
        assemblies: { select: { ensamble: { select: { nameEs: true, nameEn: true } } } },
        fichaVenta: true,
        publicaciones: true,
      },
      orderBy: [{ stock: 'desc' }, { nameEs: 'asc' }],
    }),
    db.config.findMany({ select: { key: true, value: true } }),
    estadoConexionMl(db),
  ])

  const cfg = toConfigMap(configRows)
  const bcvRate = num(cfg, 'bcv_usd_rate', 0)
  const brechaPct = num(cfg, 'bcv_brecha_pct', 0)
  const escalon = escalonBcvVigente(cfg)
  const tipoDefault = mlTipoDefault(cfg)
  const comisionDefault = mlComisionPct(cfg, tipoDefault)
  const autoSyncActivo = mlAutoSyncActivo(cfg)

  const evalsMl: { eval: ReturnType<typeof evaluarSyncCanal>; ultimoError: string | null }[] = []
  const evalsFb: { eval: ReturnType<typeof evaluarSyncCanal>; ultimoError: string | null }[] = []

  const filas: FilaPublicacionDTO[] = productos.map(p => {
    const fotos = p.imagenes.length > 0
      ? p.imagenes.map(i => i.url)
      : p.imageUrl ? [p.imageUrl] : []
    const ensambles = p.assemblies
      .flatMap(a => [a.ensamble.nameEs, a.ensamble.nameEn])
      .filter((s): s is string => Boolean(s))

    const prodSync = {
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
    }

    const tipoProducto = resolverTipoProducto(p.fichaVenta?.tipoProducto, prodSync)
    const skuInfo = analizarCodigoSku(p.bajajCode, p.sourceUrl)
    const sinTraducir = necesitaTraduccionPieza(p)

    const evaluar = (canal: CanalVenta): CanalFilaDTO => {
      const reg = p.publicaciones.find(x => x.canal === canal)
      const pubSync: PublicacionParaSync = reg
        ? {
            canal,
            habilitada: reg.habilitada,
            estadoExterno: reg.estadoExterno as EstadoExterno,
            externalId: reg.externalId,
            externalUrl: reg.externalUrl,
            tipoPublicacion: esTipoMl(reg.tipoPublicacion) ? reg.tipoPublicacion : null,
            comisionPctOverride: reg.comisionPctOverride != null ? Number(reg.comisionPctOverride) : null,
            precioPublicado: reg.precioPublicado != null ? Number(reg.precioPublicado) : null,
            escalonPublicado: reg.escalonPublicado != null ? Number(reg.escalonPublicado) : null,
            stockPublicado: reg.stockPublicado,
            contenidoHash: reg.contenidoHash,
            ultimoError: reg.ultimoError,
          }
        : {
            canal,
            habilitada: true,
            estadoExterno: 'no_publicada',
            externalId: null,
            externalUrl: null,
            tipoPublicacion: canal === 'mercadolibre' ? tipoDefault : null,
            comisionPctOverride: null,
            precioPublicado: null,
            escalonPublicado: null,
            stockPublicado: null,
            contenidoHash: null,
            ultimoError: null,
          }

      const ev = evaluarSyncCanal(pubSync, prodSync, p.fichaVenta, fotos, cfg)
      if (canal === 'mercadolibre') evalsMl.push({ eval: ev, ultimoError: pubSync.ultimoError })
      else evalsFb.push({ eval: ev, ultimoError: pubSync.ultimoError })

      return {
        canal,
        accion: ev.accion,
        cambios: ev.cambios,
        bloqueos: ev.bloqueos,
        precioCanalBcv: ev.precio?.precioCanalBcv ?? null,
        precioPublicado: pubSync.precioPublicado,
        escalonPublicado: pubSync.escalonPublicado,
        comisionPct: ev.precio?.comisionPct ?? 0,
        pisoDivisasReal: ev.precio?.pisoDivisasReal ?? null,
        tipoMl: ev.precio?.tipoMl ?? null,
        externalUrl: pubSync.externalUrl,
        ultimoError: pubSync.ultimoError,
        tituloFinal: ev.tituloFinal,
        descripcionFinal: ev.descripcionFinal,
      }
    }

    return {
      productId: p.id,
      nameEs: p.nameEs,
      nameEn: p.nameEn,
      etiquetas: p.etiquetas,
      bajajCode: p.bajajCode,
      altSku: p.altSku,
      compatibleModels: p.compatibleModels,
      tipoProducto,
      skuEtiqueta: skuInfo.etiqueta,
      esCodigoBajajOem: skuInfo.esCodigoBajajOem,
      sinTraducir,
      portadaUrl: fotos[0] ?? null,
      totalFotos: fotos.length,
      stock: p.stock,
      priceReal: Number(p.price),
      discontinued: p.discontinuedAt != null,
      tieneFicha: p.fichaVenta != null,
      listoParaPublicar: p.fichaVenta?.listoParaPublicar ?? false,
      ml: evaluar('mercadolibre'),
      fb: evaluar('facebook'),
    }
  })

  const resMl = resumirColaCanal(evalsMl)
  const resFb = resumirColaCanal(evalsFb)
  const enStock = filas.filter(f => f.stock > 0).length
  const porActualizarTotal = resMl.porActualizarPrecio + resFb.porActualizarPrecio + resMl.porActualizarOtros + resFb.porActualizarOtros
  const porPausarTotal = resMl.porPausar + resFb.porPausar
  const mlPendientesActivas = resMl.porPausar + resMl.porActualizarPrecio + resMl.porActualizarOtros
  const mlPendientesTotal = mlPendientesActivas + resMl.porReactivar + resMl.porPublicar

  const piezasTraducibles = productos.map(p => ({
    id: p.id,
    bajajCode: p.bajajCode,
    nameEs: p.nameEs,
    nameEn: p.nameEn,
    etiquetas: p.etiquetas,
    compatibleModels: p.compatibleModels,
    groupName: p.assemblies[0]?.ensamble.nameEs ?? p.assemblies[0]?.ensamble.nameEn ?? null,
  }))

  return (
    <div className="max-w-7xl space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Publicaciones</h1>
          <p className="text-sm text-gray-600 mt-0.5">
            Catálogo en stock para MercadoLibre ({tipoDefault === 'clasica' ? 'Clásica' : 'Premium'} {comisionDefault}%) y Facebook Marketplace (USD BCV entero).
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <div className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-gray-700">
            {escalon != null ? (
              <>
                BCV <span className="font-mono font-semibold">{bcvRate.toFixed(2)}</span> · Brecha{' '}
                <span className="font-mono">{brechaPct.toFixed(1)}%</span> → Escalón{' '}
                <span className="font-mono font-bold text-brand-700">{escalon}%</span>
              </>
            ) : (
              <span className="text-red-700 font-medium">Sin tasa BCV en /config</span>
            )}
          </div>
          <Link
            href="/config"
            className="px-3 py-2 border border-gray-300 bg-white rounded-lg text-gray-700 hover:bg-gray-50 font-medium"
          >
            Ajustes
          </Link>
        </div>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-4">
          <p className="text-xs text-gray-500">Piezas con stock</p>
          <p className="text-2xl font-bold text-gray-900 mt-1">{enStock}</p>
        </div>
        <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-4">
          <p className="text-xs text-gray-500">Activas (ML / FB)</p>
          <p className="text-2xl font-bold text-green-700 mt-1">
            {resMl.activas} <span className="text-sm font-normal text-gray-400">/</span> {resFb.activas}
          </p>
        </div>
        <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-4">
          <p className="text-xs text-gray-500">Listas por publicar</p>
          <p className="text-2xl font-bold text-brand-700 mt-1">
            {resMl.porPublicar} <span className="text-sm font-normal text-gray-400">/</span> {resFb.porPublicar}
          </p>
        </div>
        <div className={`rounded-xl border shadow-sm p-4 ${porActualizarTotal > 0 ? 'bg-amber-50 border-amber-200' : 'bg-white border-gray-100'}`}>
          <p className="text-xs text-gray-600">Por actualizar (brecha)</p>
          <p className={`text-2xl font-bold mt-1 ${porActualizarTotal > 0 ? 'text-amber-900' : 'text-gray-900'}`}>
            {porActualizarTotal}
          </p>
          {porActualizarTotal > 0 && (
            <p className="text-[11px] text-amber-800 mt-0.5">
              ML: {resMl.porActualizarPrecio + resMl.porActualizarOtros} · FB: {resFb.porActualizarPrecio + resFb.porActualizarOtros}
            </p>
          )}
        </div>
        <div className={`rounded-xl border shadow-sm p-4 ${porPausarTotal > 0 ? 'bg-red-50 border-red-200' : 'bg-white border-gray-100'}`}>
          <p className="text-xs text-gray-600">Por pausar (sin stock)</p>
          <p className={`text-2xl font-bold mt-1 ${porPausarTotal > 0 ? 'text-red-800' : 'text-gray-900'}`}>
            {porPausarTotal}
          </p>
        </div>
      </div>

      <MlSyncBarra
        conectado={mlEstado.conectado}
        envConfigurado={mlEstado.envConfigurado}
        externalUserId={mlEstado.externalUserId}
        autoSyncActivo={autoSyncActivo}
        pendientesTotal={mlPendientesTotal}
        pendientesActivas={mlPendientesActivas}
      />

      {piezasTraducibles.length > 0 && (
        <TraduccionesIA
          grupos={[{
            key: 'publicaciones',
            titulo: 'Piezas en stock / con publicación',
            piezas: piezasTraducibles,
          }]}
          revalidate="/publicaciones"
          titulo="Traducir nombres al español (venezolano + etiquetas)"
          contexto="estas publicaciones"
        />
      )}

      <PublicacionesTabla filas={filas} filtroInicial={filtro} mlConectado={mlEstado.conectado} />
    </div>
  )
}
