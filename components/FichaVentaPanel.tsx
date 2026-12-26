'use client'

import { useRef, useState, useTransition, type ChangeEvent, type ClipboardEvent } from 'react'
import { copiarImagenPegada, subirImagenPegada, type ResultadoImagen } from '@/app/(pages)/products/imagen-actions'
import {
  agregarFotoProducto,
  eliminarFotoProducto,
  guardarFichaYCanales,
  hacerPortadaFoto,
  registrarEstadoManualCanal,
  sincronizarProductoMlAction,
} from '@/app/(pages)/publicaciones/actions'
import {
  calcPrecioCanal,
  TIPO_ML_LABEL,
  type CanalVenta,
  type TipoPublicacionMl,
} from '@/lib/canales-precio'
import type { ConfigMap } from '@/lib/config'
import {
  generarBorradorFicha,
  renderDescripcionCanal,
  TITULO_MAX_CHARS,
  type ProductoParaFicha,
} from '@/lib/plantilla-publicacion'
import { formatModels, toModelIds } from '@/lib/modelo'
import { necesitaTraduccionPieza, nombreCliente, parseEtiquetas } from '@/lib/nombres'
import { evaluarSyncCanal, type EstadoExterno, type PublicacionParaSync } from '@/lib/reconciliar-publicaciones'
import {
  analizarCodigoSku,
  esCodigoBajajOem,
  esMarcaDefaultAutomatica,
  marcaDefaultPorTipo,
  resolverTipoProducto,
  TIPO_PRODUCTO_LABEL,
  TIPOS_PRODUCTO_VENTA,
  type TipoProductoVenta,
} from '@/lib/tipo-producto'
import FichaVentaIA from './FichaVentaIA'
import { useAccionDirecta, useEnviarAccion } from './useEnviarAccion'

const LADO_MAX = 1600

async function achicarImagen(imagen: Blob): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(imagen)
    const escala = Math.min(1, LADO_MAX / Math.max(bmp.width, bmp.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(bmp.width * escala)
    canvas.height = Math.round(bmp.height * escala)
    canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height)
    bmp.close()
    const out = await new Promise<Blob | null>(res => canvas.toBlob(res, 'image/webp', 0.85))
    return out && out.size < imagen.size ? out : imagen
  } catch {
    return imagen
  }
}

function direccionPegada(e: ClipboardEvent): string | null {
  const html = e.clipboardData.getData('text/html')
  const src = html && new DOMParser().parseFromString(html, 'text/html').querySelector('img')?.getAttribute('src')
  const texto = src || e.clipboardData.getData('text/plain').trim()
  return /^https?:\/\/\S+$/i.test(texto) ? texto : null
}

export interface FotoProductoDTO {
  id: number
  url: string
  orden: number
  etiqueta: string | null
}

export interface FichaVentaDTO {
  titulo: string
  descripcion: string
  tipoProducto: string
  marca: string
  condicion: string
  listoParaPublicar: boolean
}

export interface PublicacionCanalDTO extends PublicacionParaSync {
  id: number
  categoriaExterna: string | null
  ultimoSyncAt: string | null
}

export interface FichaVentaPanelProps {
  productId: number
  producto: ProductoParaFicha & {
    price: number
    stock: number
    discontinuedAt: string | null
  }
  fotos: FotoProductoDTO[]
  ficha: FichaVentaDTO | null
  mlPub: PublicacionCanalDTO | null
  fbPub: PublicacionCanalDTO | null
  cfg: ConfigMap
  mlTipoDefault: TipoPublicacionMl
  mlConectado?: boolean
}

function badgeAccion(accion: string, cambios: string[]) {
  switch (accion) {
    case 'al_dia':
      return { cls: 'bg-green-100 text-green-800', texto: 'Al día' }
    case 'publicar':
      return { cls: 'bg-blue-100 text-blue-800', texto: 'Lista para publicar' }
    case 'actualizar':
      return { cls: 'bg-amber-100 text-amber-800', texto: `Actualizar (${cambios.join(', ')})` }
    case 'pausar':
      return { cls: 'bg-red-100 text-red-800', texto: 'Pausar (sin stock/inactiva)' }
    case 'reactivar':
      return { cls: 'bg-indigo-100 text-indigo-800', texto: 'Reactivar (volvió stock)' }
    case 'pausada':
      return { cls: 'bg-gray-100 text-gray-700', texto: 'Pausada' }
    case 'bloqueada':
      return { cls: 'bg-orange-100 text-orange-800', texto: 'Faltan datos' }
    default:
      return { cls: 'bg-gray-100 text-gray-500', texto: 'Deshabilitada' }
  }
}

export default function FichaVentaPanel({
  productId,
  producto,
  fotos,
  ficha,
  mlPub,
  fbPub,
  cfg,
  mlTipoDefault,
  mlConectado = false,
}: FichaVentaPanelProps) {
  const tipoInicial: TipoProductoVenta = resolverTipoProducto(ficha?.tipoProducto, producto)
  const skuInfo = analizarCodigoSku(producto.bajajCode, producto.sourceUrl)
  const sinTraducir = necesitaTraduccionPieza(producto)
  const etiquetasLista = parseEtiquetas(producto.etiquetas)

  const [tipoProducto, setTipoProducto] = useState<TipoProductoVenta>(tipoInicial)
  const [titulo, setTitulo] = useState(ficha?.titulo ?? '')
  const [descripcion, setDescripcion] = useState(ficha?.descripcion ?? '')
  const [marca, setMarca] = useState(ficha?.marca ?? marcaDefaultPorTipo(tipoInicial))
  const [condicion, setCondicion] = useState(ficha?.condicion ?? 'nuevo')
  const [listo, setListo] = useState(ficha?.listoParaPublicar ?? false)

  const [mlHabilitada, setMlHabilitada] = useState(mlPub?.habilitada ?? true)
  const [mlTipo, setMlTipo] = useState<TipoPublicacionMl>(mlPub?.tipoPublicacion ?? mlTipoDefault)
  const [mlComisionOverride, setMlComisionOverride] = useState(
    mlPub?.comisionPctOverride != null ? String(mlPub.comisionPctOverride) : '',
  )
  const [mlCategoriaExterna, setMlCategoriaExterna] = useState(mlPub?.categoriaExterna ?? '')
  const [mlExternalId, setMlExternalId] = useState(mlPub?.externalId ?? '')
  const [mlExternalUrl, setMlExternalUrl] = useState(mlPub?.externalUrl ?? '')

  const [fbHabilitada, setFbHabilitada] = useState(fbPub?.habilitada ?? true)
  const [fbExternalId, setFbExternalId] = useState(fbPub?.externalId ?? '')
  const [fbExternalUrl, setFbExternalUrl] = useState(fbPub?.externalUrl ?? '')

  const [previewCanal, setPreviewCanal] = useState<CanalVenta>('mercadolibre')
  const [guardadoOk, setGuardadoOk] = useState(false)
  const [copiado, setCopiado] = useState<string | null>(null)
  const [subiendoFoto, setSubiendoFoto] = useState(false)
  const [errorFoto, setErrorFoto] = useState<string | null>(null)
  const [mlSyncPending, startMlSync] = useTransition()
  const [mlSyncMsg, setMlSyncMsg] = useState<string | null>(null)
  const [mlSyncErr, setMlSyncErr] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const { enviar, isPending: guardando, error: errorGuardar } = useEnviarAccion(
    fd => guardarFichaYCanales(productId, fd),
    () => {
      setGuardadoOk(true)
      setTimeout(() => setGuardadoOk(false), 3000)
    },
  )
  const accionFoto = useAccionDirecta()
  const accionCanal = useAccionDirecta()

  function sincronizarMlAhora() {
    setMlSyncMsg(null)
    setMlSyncErr(null)
    startMlSync(async () => {
      try {
        const r = await sincronizarProductoMlAction(productId)
        if (r.ok) {
          setMlSyncMsg(r.aviso ? `${r.mensaje} (${r.aviso})` : r.mensaje)
        } else {
          setMlSyncErr(r.error)
        }
      } catch {
        setMlSyncErr('No se pudo sincronizar con MercadoLibre.')
      }
    })
  }

  const comisionOverrideNum = mlComisionOverride.trim() === ''
    ? null
    : Number(mlComisionOverride.trim().replace(',', '.'))

  const precioFb = calcPrecioCanal(producto.price, 'facebook', cfg)
  const precioMl = calcPrecioCanal(producto.price, 'mercadolibre', cfg, {
    tipoMl: mlTipo,
    comisionPctOverride: Number.isFinite(comisionOverrideNum) ? comisionOverrideNum : null,
  })

  const fichaActual = { titulo, descripcion, tipoProducto, marca, condicion, listoParaPublicar: listo }
  const descMl = renderDescripcionCanal('mercadolibre', fichaActual, producto, cfg)
  const descFb = renderDescripcionCanal('facebook', fichaActual, producto, cfg)
  const urlsFotos = fotos.map(f => f.url)

  const prodSync = {
    id: productId,
    ...producto,
    discontinuedAt: producto.discontinuedAt ? new Date(producto.discontinuedAt) : null,
  }
  const mlEval = evaluarSyncCanal(
    mlPub ?? {
      canal: 'mercadolibre',
      habilitada: mlHabilitada,
      estadoExterno: 'no_publicada' as EstadoExterno,
      externalId: null,
      externalUrl: null,
      tipoPublicacion: mlTipo,
      comisionPctOverride: Number.isFinite(comisionOverrideNum) ? comisionOverrideNum : null,
      precioPublicado: null,
      escalonPublicado: null,
      stockPublicado: null,
      contenidoHash: null,
      ultimoError: null,
    },
    prodSync,
    ficha,
    urlsFotos,
    cfg,
  )
  const fbEval = evaluarSyncCanal(
    fbPub ?? {
      canal: 'facebook',
      habilitada: fbHabilitada,
      estadoExterno: 'no_publicada' as EstadoExterno,
      externalId: null,
      externalUrl: null,
      tipoPublicacion: null,
      comisionPctOverride: null,
      precioPublicado: null,
      escalonPublicado: null,
      stockPublicado: null,
      contenidoHash: null,
      ultimoError: null,
    },
    prodSync,
    ficha,
    urlsFotos,
    cfg,
  )

  async function subirArchivos(archivos: File[]) {
    if (archivos.length === 0 || subiendoFoto) return
    setErrorFoto(null)
    setSubiendoFoto(true)
    try {
      for (const archivo of archivos) {
        const blob = await achicarImagen(archivo)
        const fd = new FormData()
        fd.append('imagen', new File([blob], archivo.name || 'foto', { type: blob.type || archivo.type }))
        const r: ResultadoImagen = await subirImagenPegada(fd)
        if (!r.ok) {
          setErrorFoto(r.error)
          break
        }
        const guardada = await agregarFotoProducto(productId, r.url)
        if (!guardada.ok) {
          setErrorFoto(guardada.error)
          break
        }
      }
    } catch {
      setErrorFoto('No se pudo subir la foto. Probá de nuevo.')
    } finally {
      setSubiendoFoto(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  async function onPasteFoto(e: ClipboardEvent<HTMLDivElement>) {
    e.preventDefault()
    if (subiendoFoto) return
    const archivos = [...e.clipboardData.files].filter(f => f.type.startsWith('image/'))
    if (archivos.length > 0) {
      await subirArchivos(archivos)
      return
    }
    const url = direccionPegada(e)
    if (!url) {
      setErrorFoto('Lo pegado no es una imagen. Copiá una foto o subí archivos desde tu equipo.')
      return
    }
    setErrorFoto(null)
    setSubiendoFoto(true)
    try {
      const r = await copiarImagenPegada(url)
      if (!r.ok) { setErrorFoto(r.error); return }
      const guardada = await agregarFotoProducto(productId, r.url)
      if (!guardada.ok) setErrorFoto(guardada.error)
    } catch {
      setErrorFoto('No se pudo copiar la imagen al bucket.')
    } finally {
      setSubiendoFoto(false)
    }
  }

  function onFileChange(e: ChangeEvent<HTMLInputElement>) {
    const lista = e.target.files ? [...e.target.files].filter(f => f.type.startsWith('image/')) : []
    void subirArchivos(lista)
  }

  function autogenerarBorrador() {
    const b = generarBorradorFicha(producto, tipoProducto)
    setTitulo(b.titulo)
    setDescripcion(b.descripcion)
    if (esMarcaDefaultAutomatica(marca)) setMarca(b.marca)
  }

  function onCambiarTipoProducto(nuevo: TipoProductoVenta) {
    setTipoProducto(nuevo)
    if (esMarcaDefaultAutomatica(marca)) {
      setMarca(marcaDefaultPorTipo(nuevo))
    }
  }

  async function copiar(clave: string, texto: string) {
    try {
      await navigator.clipboard.writeText(texto)
      setCopiado(clave)
      setTimeout(() => setCopiado(c => (c === clave ? null : c)), 1800)
    } catch {
      // Sin permiso de clipboard en contexto inseguro
    }
  }

  const mlBadge = badgeAccion(mlEval.accion, mlEval.cambios)
  const fbBadge = badgeAccion(fbEval.accion, fbEval.cambios)
  const largoTitulo = titulo.trim().length
  const tituloPasado = largoTitulo > TITULO_MAX_CHARS

  return (
    <section id="venta" className="bg-white rounded-xl shadow-sm border border-gray-100 p-6 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold text-gray-900">Sistema de venta (MercadoLibre y Facebook)</h2>
          <p className="text-xs text-gray-500 mt-0.5">
            Solo se publican piezas con stock físico ({producto.stock} uds. actuales). Precio público en USD BCV limpio.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className={`px-2.5 py-1 rounded-full font-medium ${mlBadge.cls}`}>
            ML: {mlBadge.texto}
          </span>
          <span className={`px-2.5 py-1 rounded-full font-medium ${fbBadge.cls}`}>
            FB: {fbBadge.texto}
          </span>
        </div>
      </div>

      {/* Tabla de precios por canal */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-lg border border-gray-200 bg-gray-50/70 p-3">
          <p className="text-[11px] uppercase tracking-wide text-gray-500">Divisas directo (interno)</p>
          <p className="text-lg font-bold font-mono text-gray-900 mt-0.5">${producto.price.toFixed(2)}</p>
          <p className="text-[11px] text-gray-500">Precio catálogo en USD reales</p>
        </div>
        <div className="rounded-lg border border-amber-200 bg-amber-50/50 p-3">
          <p className="text-[11px] uppercase tracking-wide text-amber-800">Piso divisas ML (interno)</p>
          <p className="text-lg font-bold font-mono text-amber-900 mt-0.5">
            {precioMl ? `$${precioMl.pisoDivisasReal.toFixed(2)}` : '—'}
          </p>
          <p className="text-[11px] text-amber-700">
            {precioMl ? `Cubre comisión ML (${precioMl.comisionPct}%)` : 'Sin tasa BCV'}
          </p>
        </div>
        <div className="rounded-lg border border-brand-200 bg-brand-50/50 p-3">
          <p className="text-[11px] uppercase tracking-wide text-brand-800">Facebook Marketplace (BCV)</p>
          <p className="text-lg font-bold font-mono text-brand-900 mt-0.5">
            {precioFb ? `$${precioFb.precioCanalBcv}` : '—'}
          </p>
          <p className="text-[11px] text-brand-700">
            {precioFb
              ? `Entero ↑ · escalón ${precioFb.escalonPct}% · Bs. ${precioFb.precioCanalBs.toLocaleString('es-VE', { maximumFractionDigits: 0 })}`
              : 'Sin tasa BCV'}
          </p>
        </div>
        <div className="rounded-lg border border-yellow-300 bg-yellow-50/60 p-3">
          <p className="text-[11px] uppercase tracking-wide text-yellow-900">
            MercadoLibre ({mlTipo === 'clasica' ? 'Clásica' : 'Premium'} {precioMl?.comisionPct ?? '—'}%)
          </p>
          <p className="text-lg font-bold font-mono text-yellow-950 mt-0.5">
            {precioMl ? `$${precioMl.precioCanalBcv.toFixed(2)}` : '—'}
          </p>
          <p className="text-[11px] text-yellow-800">
            {precioMl
              ? `Neto $${precioMl.netoReal.toFixed(2)} real · Bs. ${precioMl.precioCanalBs.toLocaleString('es-VE', { maximumFractionDigits: 0 })}`
              : 'Sin tasa BCV'}
          </p>
        </div>
      </div>

      {/* Galería multi-foto S3 */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-gray-800">
            Galería de fotos ({fotos.length})
          </h3>
          <div className="flex items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              onChange={onFileChange}
              className="hidden"
            />
            <button
              type="button"
              disabled={subiendoFoto}
              onClick={() => fileInputRef.current?.click()}
              className="px-3 py-1.5 text-xs font-medium border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50"
            >
              {subiendoFoto ? 'Subiendo…' : 'Subir fotos'}
            </button>
          </div>
        </div>

        <div
          tabIndex={0}
          role="group"
          aria-label="Zona para pegar fotos: enfocá y apretá Ctrl+V"
          onPaste={onPasteFoto}
          className="rounded-lg border-2 border-dashed border-gray-300 px-4 py-3 text-center text-xs text-gray-500 outline-none focus:border-brand-500 focus:bg-brand-50/30 cursor-text"
        >
          {subiendoFoto
            ? 'Subiendo imagen a S3…'
            : <>Hacé clic acá y pegá una foto con <kbd className="rounded border border-gray-300 bg-gray-50 px-1 font-mono">Ctrl+V</kbd> o usá <strong>Subir fotos</strong>. La primera foto es la portada del producto.</>}
        </div>

        {(errorFoto || accionFoto.error) && (
          <p role="alert" className="text-xs text-red-600">{errorFoto || accionFoto.error}</p>
        )}

        {fotos.length > 0 && (
          <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 gap-3">
            {fotos.map((foto, idx) => (
              <div key={foto.id} className="rounded-lg border border-gray-200 p-2 bg-gray-50/50 flex flex-col gap-1.5">
                <div className="relative aspect-square bg-white rounded overflow-hidden border border-gray-100">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={foto.url} alt="" className="w-full h-full object-contain" />
                  {idx === 0 && (
                    <span className="absolute top-1 left-1 text-[10px] font-semibold bg-brand-600 text-white px-1.5 py-0.5 rounded">
                      Portada
                    </span>
                  )}
                </div>
                <div className="flex items-center justify-between gap-1 text-[11px]">
                  {idx > 0 ? (
                    <button
                      type="button"
                      disabled={accionFoto.pending}
                      onClick={() => accionFoto.ejecutar(() => hacerPortadaFoto(productId, foto.id))}
                      className="text-brand-600 hover:underline disabled:opacity-50"
                    >
                      Portada
                    </button>
                  ) : (
                    <span className="text-gray-400">#{idx + 1}</span>
                  )}
                  <button
                    type="button"
                    disabled={accionFoto.pending}
                    onClick={() => accionFoto.ejecutar(() => eliminarFotoProducto(productId, foto.id))}
                    className="text-red-600 hover:underline disabled:opacity-50"
                  >
                    Quitar
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Formulario de ficha comercial y canales */}
      <form onSubmit={enviar} className="space-y-4 pt-4 border-t border-gray-100">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-gray-800">Ficha comercial universal</h3>
            {skuInfo.codigo && (
              <span
                className={`text-[11px] font-medium px-2 py-0.5 rounded-full ${
                  skuInfo.esCodigoBajajOem
                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                    : 'bg-purple-50 text-purple-700 border border-purple-200'
                }`}
                title={
                  skuInfo.esCodigoBajajOem
                    ? 'Se envía como OEM y PART_NUMBER en MercadoLibre y se muestra en la descripción.'
                    : 'SKU interno: NO se publica como código de parte Bajaj OEM. En MercadoLibre va como SELLER_SKU.'
                }
              >
                {skuInfo.codigo} · {skuInfo.etiqueta}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={autogenerarBorrador}
            className="text-xs font-medium text-brand-600 hover:text-brand-700 hover:underline"
          >
            Generar borrador desde el catálogo
          </button>
        </div>

        {sinTraducir && (
          <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs text-amber-900">
            <strong>Catálogo sin traducir al español:</strong> el nombre actual todavía coincide con el original en inglés de 99rpm (
            <span className="font-mono">{producto.nameEn}</span>). Traducilo arriba con <strong>Traducciones IA</strong> antes de generar el borrador para que el título y la descripción salgan en español venezolano.
          </div>
        )}

        {skuInfo.origen === 'interno' && (
          <p className="text-[11px] text-purple-800 bg-purple-50/60 border border-purple-100 rounded-lg px-3 py-1.5">
            El código <span className="font-mono font-semibold">{skuInfo.codigo}</span> se detectó como{' '}
            <strong>{skuInfo.etiqueta}</strong>: no se anunciará como «repuesto original Bajaj» ni como código OEM Bajaj (en MercadoLibre se guarda solo como referencia interna <span className="font-mono">SELLER_SKU</span>).
          </p>
        )}

        <FichaVentaIA
          contexto={{
            nombre: nombreCliente(producto),
            nameEn: producto.nameEn,
            tipoProducto,
            marcaActual: marca,
            codigoBajajOem: tipoProducto === 'original_bajaj' && skuInfo.esCodigoBajajOem ? skuInfo.codigo : null,
            codigoAlternoOem: tipoProducto === 'original_bajaj' && esCodigoBajajOem(producto.altSku) ? producto.altSku : null,
            modelos: (() => {
              const ids = toModelIds(producto.compatibleModels)
              return ids.length > 0 ? formatModels(ids) : (producto.compatibleModels?.trim() || null)
            })(),
            descripcionCatalogo: producto.description,
          }}
          skuInternoProhibido={skuInfo.origen === 'interno' ? skuInfo.codigo : null}
          aplicar={valores => {
            const llenados: string[] = []
            if (valores.titulo) {
              setTitulo(valores.titulo)
              llenados.push('título')
            }
            if (valores.marca) {
              setMarca(valores.marca)
              llenados.push('marca')
            }
            if (valores.descripcion) {
              setDescripcion(valores.descripcion)
              llenados.push('descripción')
            }
            return llenados
          }}
        />

        <div className="grid gap-4 sm:grid-cols-4">
          <div className="sm:col-span-2">
            <div className="flex items-center justify-between mb-1">
              <label htmlFor="ficha-titulo" className="text-xs font-medium text-gray-700">
                Título comercial (máx. {TITULO_MAX_CHARS} caracteres)
              </label>
              <span className={`text-xs font-mono ${tituloPasado ? 'text-red-600 font-semibold' : 'text-gray-500'}`}>
                {largoTitulo}/{TITULO_MAX_CHARS}
              </span>
            </div>
            <input
              id="ficha-titulo"
              name="titulo"
              type="text"
              maxLength={80}
              value={titulo}
              onChange={e => setTitulo(e.target.value)}
              placeholder={
                tipoProducto === 'accesorio'
                  ? 'Ej. Elevador de Manubrio Para Bajaj Dominar 400'
                  : tipoProducto === 'alternativo'
                    ? 'Ej. Bomba de Gasolina Para Bajaj Pulsar N250'
                    : 'Ej. Pastillas Freno Delantero Pulsar N250 Bajaj Original'
              }
              className={`w-full rounded-lg border px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 ${
                tituloPasado ? 'border-red-400' : 'border-gray-300'
              }`}
            />
          </div>

          <div>
            <label htmlFor="ficha-tipo" className="block text-xs font-medium text-gray-700 mb-1">
              Tipo de producto
            </label>
            <select
              id="ficha-tipo"
              name="tipoProducto"
              value={tipoProducto}
              onChange={e => onCambiarTipoProducto(e.target.value as TipoProductoVenta)}
              className="w-full rounded-lg border border-gray-300 px-2.5 py-2 text-sm bg-white focus:ring-2 focus:ring-brand-500"
            >
              {TIPOS_PRODUCTO_VENTA.map(t => (
                <option key={t} value={t}>
                  {TIPO_PRODUCTO_LABEL[t]}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="ficha-marca" className="block text-xs font-medium text-gray-700 mb-1">
              Marca
            </label>
            <input
              id="ficha-marca"
              name="marca"
              type="text"
              value={marca}
              onChange={e => setMarca(e.target.value)}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500"
            />
            <input type="hidden" name="condicion" value={condicion} />
          </div>
        </div>

        <div>
          <label htmlFor="ficha-desc" className="block text-xs font-medium text-gray-700 mb-1">
            Descripción base (sin mencionar descuentos en divisas; el pie de cada canal se añade solo)
          </label>
          <textarea
            id="ficha-desc"
            name="descripcion"
            rows={4}
            value={descripcion}
            onChange={e => setDescripcion(e.target.value)}
            placeholder="Descripción sencilla del producto (qué es, para qué sirve). Las etiquetas y compatibilidad van en sus secciones aparte…"
            className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm leading-relaxed focus:ring-2 focus:ring-brand-500"
          />
        </div>

        <label className="inline-flex items-center gap-2 text-sm text-gray-800">
          <input type="hidden" name="listoParaPublicar" value={listo ? 'true' : 'false'} />
          <input
            type="checkbox"
            checked={listo}
            onChange={e => setListo(e.target.checked)}
            className="h-4 w-4 accent-brand-600"
          />
          <span className="font-medium">Ficha revisada y lista para publicar</span>
        </label>

        {/* Configuración por canal */}
        <div className="grid gap-4 lg:grid-cols-2 pt-2">
          {/* MercadoLibre */}
          <div className="rounded-lg border border-gray-200 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <label className="inline-flex items-center gap-2 text-sm font-semibold text-gray-900">
                <input type="hidden" name="mlHabilitada" value={mlHabilitada ? 'true' : 'false'} />
                <input
                  type="checkbox"
                  checked={mlHabilitada}
                  onChange={e => setMlHabilitada(e.target.checked)}
                  className="h-4 w-4 accent-brand-600"
                />
                MercadoLibre Venezuela
              </label>
              {mlPub?.precioPublicado != null && (
                <span className="text-xs font-mono text-gray-500">
                  Publicado: ${mlPub.precioPublicado.toFixed(2)} ({mlPub.escalonPublicado ?? '?'}%)
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-gray-600 mb-1">Tipo publicación</label>
                <select
                  name="mlTipo"
                  value={mlTipo}
                  onChange={e => setMlTipo(e.target.value as TipoPublicacionMl)}
                  className="w-full rounded-lg border border-gray-300 px-2.5 py-1.5 text-xs bg-white"
                >
                  <option value="premium">{TIPO_ML_LABEL.premium}</option>
                  <option value="clasica">{TIPO_ML_LABEL.clasica}</option>
                </select>
              </div>
              <div>
                <label className="block text-xs text-gray-600 mb-1">Comisión manual (%)</label>
                <input
                  name="mlComisionOverride"
                  type="text"
                  inputMode="decimal"
                  value={mlComisionOverride}
                  onChange={e => setMlComisionOverride(e.target.value)}
                  placeholder="Vacío = global"
                  className="w-full rounded-lg border border-gray-300 px-2.5 py-1.5 text-xs"
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block text-xs text-gray-600 mb-1">Categoría MLV</label>
                <input
                  name="mlCategoriaExterna"
                  type="text"
                  value={mlCategoriaExterna}
                  onChange={e => setMlCategoriaExterna(e.target.value)}
                  placeholder="Auto (MLV…)"
                  className="w-full rounded-lg border border-gray-300 px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-xs text-gray-600 mb-1">ID MLV (opcional)</label>
                <input
                  name="mlExternalId"
                  type="text"
                  value={mlExternalId}
                  onChange={e => setMlExternalId(e.target.value)}
                  placeholder="MLV123456789"
                  className="w-full rounded-lg border border-gray-300 px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-xs text-gray-600 mb-1">URL publicación</label>
                <input
                  name="mlExternalUrl"
                  type="url"
                  value={mlExternalUrl}
                  onChange={e => setMlExternalUrl(e.target.value)}
                  placeholder="https://articulo.mercadolibre.com.ve/…"
                  className="w-full rounded-lg border border-gray-300 px-2.5 py-1.5 text-xs"
                />
              </div>
            </div>

            {mlPub?.ultimoError && (
              <p className="text-[11px] text-red-700 bg-red-50 border border-red-200 rounded-md px-2.5 py-1.5">
                Último error ML: {mlPub.ultimoError}
              </p>
            )}

            {mlConectado && (mlEval.accion === 'publicar' || mlEval.accion === 'actualizar' || mlEval.accion === 'pausar' || mlEval.accion === 'reactivar') && (
              <div className="pt-1 space-y-1.5">
                <button
                  type="button"
                  disabled={mlSyncPending || guardando}
                  onClick={sincronizarMlAhora}
                  className="px-3 py-1.5 rounded-lg bg-yellow-400 text-gray-900 text-xs font-semibold hover:bg-yellow-500 disabled:opacity-50 transition-colors"
                >
                  {mlSyncPending
                    ? 'Sincronizando con MercadoLibre…'
                    : mlEval.accion === 'publicar'
                      ? 'Publicar en MercadoLibre ahora'
                      : mlEval.accion === 'pausar'
                        ? 'Pausar en MercadoLibre ahora'
                        : mlEval.accion === 'reactivar'
                          ? 'Reactivar en MercadoLibre ahora'
                          : 'Actualizar en MercadoLibre ahora'}
                </button>
                {mlSyncMsg && <p role="status" className="text-xs text-green-700 font-medium">{mlSyncMsg}</p>}
                {mlSyncErr && <p role="alert" className="text-xs text-red-600">{mlSyncErr}</p>}
              </div>
            )}
          </div>

          {/* Facebook Marketplace */}
          <div className="rounded-lg border border-gray-200 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <label className="inline-flex items-center gap-2 text-sm font-semibold text-gray-900">
                <input type="hidden" name="fbHabilitada" value={fbHabilitada ? 'true' : 'false'} />
                <input
                  type="checkbox"
                  checked={fbHabilitada}
                  onChange={e => setFbHabilitada(e.target.checked)}
                  className="h-4 w-4 accent-brand-600"
                />
                Facebook Marketplace
              </label>
              {fbPub?.precioPublicado != null && (
                <span className="text-xs font-mono text-gray-500">
                  Publicado: ${fbPub.precioPublicado.toFixed(0)} ({fbPub.escalonPublicado ?? '?'}%)
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-gray-600 mb-1">ID anuncio FB (opcional)</label>
                <input
                  name="fbExternalId"
                  type="text"
                  value={fbExternalId}
                  onChange={e => setFbExternalId(e.target.value)}
                  placeholder="123456789012345"
                  className="w-full rounded-lg border border-gray-300 px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-xs text-gray-600 mb-1">URL Marketplace (opcional)</label>
                <input
                  name="fbExternalUrl"
                  type="url"
                  value={fbExternalUrl}
                  onChange={e => setFbExternalUrl(e.target.value)}
                  placeholder="https://www.facebook.com/marketplace/item/…"
                  className="w-full rounded-lg border border-gray-300 px-2.5 py-1.5 text-xs"
                />
              </div>
            </div>

            <p className="text-[11px] text-gray-500">
              Se publica en USD BCV redondeado hacia arriba al entero (0% comisión). Se actualiza vía worker local en Windows.
            </p>
          </div>
        </div>

        {errorGuardar && <p role="alert" className="text-xs text-red-600">{errorGuardar}</p>}
        {guardadoOk && <p role="status" className="text-xs text-green-700 font-medium">Ficha y canales guardados.</p>}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="submit"
            disabled={guardando || tituloPasado}
            className="bg-brand-600 text-white px-4 py-2 rounded-lg text-sm font-medium hover:bg-brand-700 disabled:opacity-50 transition-colors"
          >
            {guardando ? 'Guardando…' : 'Guardar ficha de venta'}
          </button>

          {(mlEval.bloqueos.length > 0 || fbEval.bloqueos.length > 0) && (
            <p className="text-xs text-orange-700">
              Pendiente: {[...new Set([...mlEval.bloqueos, ...fbEval.bloqueos])].join(' · ')}
            </p>
          )}
        </div>
      </form>

      {/* Vista previa exacta por canal + copiar 1 clic + registro manual Fase 1 */}
      <div className="pt-4 border-t border-gray-100 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex rounded-lg border border-gray-200 p-0.5 bg-gray-50 text-xs">
            <button
              type="button"
              onClick={() => setPreviewCanal('mercadolibre')}
              className={`px-3 py-1 rounded-md font-medium ${
                previewCanal === 'mercadolibre' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-600'
              }`}
            >
              Vista MercadoLibre
            </button>
            <button
              type="button"
              onClick={() => setPreviewCanal('facebook')}
              className={`px-3 py-1 rounded-md font-medium ${
                previewCanal === 'facebook' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-600'
              }`}
            >
              Vista Facebook
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button
              type="button"
              onClick={() => copiar('titulo', titulo.trim())}
              disabled={!titulo.trim()}
              className="px-2.5 py-1 border border-gray-300 rounded-md hover:bg-gray-50 disabled:opacity-40"
            >
              {copiado === 'titulo' ? 'Título copiado ✓' : 'Copiar título'}
            </button>
            <button
              type="button"
              onClick={() => {
                const p = previewCanal === 'mercadolibre'
                  ? precioMl?.precioCanalBcv.toFixed(2)
                  : precioFb ? String(precioFb.precioCanalBcv) : undefined
                if (p) copiar('precio', p)
              }}
              disabled={previewCanal === 'mercadolibre' ? !precioMl : !precioFb}
              className="px-2.5 py-1 border border-gray-300 rounded-md hover:bg-gray-50 disabled:opacity-40"
            >
              {copiado === 'precio' ? 'Precio copiado ✓' : 'Copiar precio'}
            </button>
            <button
              type="button"
              onClick={() => copiar('desc', previewCanal === 'mercadolibre' ? descMl : descFb)}
              className="px-2.5 py-1 border border-gray-300 rounded-md hover:bg-gray-50"
            >
              {copiado === 'desc' ? 'Descripción copiada ✓' : 'Copiar descripción'}
            </button>
            {etiquetasLista.length > 0 && (
              <button
                type="button"
                onClick={() => copiar('tags', etiquetasLista.join(', '))}
                className="px-2.5 py-1 border border-gray-300 rounded-md hover:bg-gray-50"
              >
                {copiado === 'tags' ? 'Etiquetas copiadas ✓' : 'Copiar etiquetas'}
              </button>
            )}
            <button
              type="button"
              disabled={accionCanal.pending}
              onClick={() => accionCanal.ejecutar(() => registrarEstadoManualCanal(productId, previewCanal, 'activa'))}
              className="px-2.5 py-1 bg-green-600 text-white rounded-md hover:bg-green-700 disabled:opacity-50"
            >
              Marcar publicada / al día
            </button>
            <button
              type="button"
              disabled={accionCanal.pending}
              onClick={() => accionCanal.ejecutar(() => registrarEstadoManualCanal(productId, previewCanal, 'pausada'))}
              className="px-2.5 py-1 border border-gray-300 text-gray-700 rounded-md hover:bg-gray-50 disabled:opacity-50"
            >
              Marcar pausada
            </button>
          </div>
        </div>

        {accionCanal.error && <p role="alert" className="text-xs text-red-600">{accionCanal.error}</p>}

        <pre className="whitespace-pre-wrap font-sans text-xs text-gray-700 bg-gray-50 border border-gray-200 rounded-lg p-3 max-h-56 overflow-auto">
          {previewCanal === 'mercadolibre' ? descMl : descFb}
        </pre>

        {etiquetasLista.length > 0 && (
          <div className="rounded-lg border border-gray-200 bg-gray-50/70 px-3 py-2 space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-[11px] text-gray-600">
              <span>Etiquetas (van en la sección aparte de ML / Facebook, no en la descripción)</span>
              <span className="font-mono text-gray-400">{etiquetasLista.length}</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {etiquetasLista.map(tag => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => copiar(`tag-${tag}`, tag)}
                  title="Clic para copiar esta etiqueta"
                  className="px-2 py-0.5 rounded-full bg-white border border-gray-300 text-[11px] text-gray-700 hover:border-brand-400 hover:text-brand-700"
                >
                  {copiado === `tag-${tag}` ? `${tag} ✓` : tag}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  )
}
