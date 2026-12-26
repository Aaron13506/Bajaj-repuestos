'use client'

import Link from 'next/link'
import { useMemo, useState, useTransition } from 'react'
import { registrarEstadoManualCanal, sincronizarProductoMlAction } from '@/app/(pages)/publicaciones/actions'
import type { CanalVenta, TipoPublicacionMl } from '@/lib/canales-precio'
import { coincideNombre, nombreCliente, parseEtiquetas } from '@/lib/nombres'
import type { AccionSync, CambioDetectado } from '@/lib/reconciliar-publicaciones'
import { TIPO_PRODUCTO_CORTO, type TipoProductoVenta } from '@/lib/tipo-producto'
import { useAccionDirecta } from './useEnviarAccion'

export interface CanalFilaDTO {
  canal: CanalVenta
  accion: AccionSync
  cambios: CambioDetectado[]
  bloqueos: string[]
  precioCanalBcv: number | null
  precioPublicado: number | null
  escalonPublicado: number | null
  comisionPct: number
  pisoDivisasReal: number | null
  tipoMl: TipoPublicacionMl | null
  externalUrl: string | null
  ultimoError: string | null
  tituloFinal: string | null
  descripcionFinal: string | null
}

export interface FilaPublicacionDTO {
  productId: number
  nameEs: string
  nameEn: string | null
  etiquetas: string | null
  bajajCode: string | null
  altSku: string | null
  compatibleModels: string | null
  tipoProducto: TipoProductoVenta
  skuEtiqueta: string
  esCodigoBajajOem: boolean
  sinTraducir: boolean
  portadaUrl: string | null
  totalFotos: number
  stock: number
  priceReal: number
  discontinued: boolean
  tieneFicha: boolean
  listoParaPublicar: boolean
  ml: CanalFilaDTO
  fb: CanalFilaDTO
}

type Filtro = 'todas' | 'publicar' | 'actualizar' | 'pausar' | 'activas' | 'sin_ficha' | 'sin_traducir'

const FILTROS: { id: Filtro; label: string }[] = [
  { id: 'todas', label: 'Todas (en stock / con anuncio)' },
  { id: 'actualizar', label: 'Por actualizar (brecha / precio)' },
  { id: 'pausar', label: 'Por pausar (sin stock)' },
  { id: 'publicar', label: 'Listas por publicar' },
  { id: 'activas', label: 'Activas' },
  { id: 'sin_ficha', label: 'Falta ficha / fotos' },
  { id: 'sin_traducir', label: 'Sin traducir' },
]

function chipCanal(c: CanalFilaDTO) {
  switch (c.accion) {
    case 'al_dia':
      return { cls: 'bg-green-100 text-green-800', texto: 'Al día' }
    case 'publicar':
      return { cls: 'bg-blue-100 text-blue-800', texto: 'Por publicar' }
    case 'actualizar':
      return { cls: 'bg-amber-100 text-amber-900', texto: `Actualizar (${c.cambios.join('+')})` }
    case 'pausar':
      return { cls: 'bg-red-100 text-red-800', texto: 'Pausar' }
    case 'reactivar':
      return { cls: 'bg-indigo-100 text-indigo-800', texto: 'Reactivar' }
    case 'pausada':
      return { cls: 'bg-gray-100 text-gray-600', texto: 'Pausada' }
    case 'bloqueada':
      return { cls: 'bg-orange-100 text-orange-800', texto: 'Incompleta' }
    default:
      return { cls: 'bg-gray-100 text-gray-400', texto: 'Apagado' }
  }
}

export default function PublicacionesTabla({
  filas,
  filtroInicial = 'todas',
  mlConectado = false,
}: {
  filas: FilaPublicacionDTO[]
  filtroInicial?: string
  mlConectado?: boolean
}) {
  const filtroValido: Filtro = FILTROS.some(f => f.id === filtroInicial)
    ? (filtroInicial as Filtro)
    : 'todas'
  const [filtro, setFiltro] = useState<Filtro>(filtroValido)
  const [busqueda, setBusqueda] = useState('')
  const [modal, setModal] = useState<{ fila: FilaPublicacionDTO; canal: CanalVenta } | null>(null)
  const [copiado, setCopiado] = useState<string | null>(null)
  const [syncingId, setSyncingId] = useState<number | null>(null)
  const [mlMensaje, setMlMensaje] = useState<string | null>(null)
  const [mlError, setMlError] = useState<string | null>(null)
  const [syncPending, startSync] = useTransition()
  const accion = useAccionDirecta()

  function sincronizarFilaMl(productId: number) {
    setMlMensaje(null)
    setMlError(null)
    setSyncingId(productId)
    startSync(async () => {
      try {
        const r = await sincronizarProductoMlAction(productId)
        if (r.ok) {
          setMlMensaje(r.aviso ? `${r.mensaje} (${r.aviso})` : r.mensaje)
        } else {
          setMlError(r.error)
        }
      } catch {
        setMlError('No se pudo sincronizar la pieza con MercadoLibre.')
      } finally {
        setSyncingId(null)
      }
    })
  }

  const sinTraducirTotal = useMemo(() => filas.filter(f => f.sinTraducir).length, [filas])

  const filtradas = useMemo(() => {
    const q = busqueda.trim()
    const qLower = q.toLowerCase()
    return filas.filter(f => {
      if (q) {
        const matchNombre = coincideNombre(
          { nameEs: f.nameEs, nameEn: f.nameEn, etiquetas: f.etiquetas },
          q,
        )
        const matchExtra = [f.bajajCode ?? '', f.altSku ?? '', f.compatibleModels ?? '', f.skuEtiqueta]
          .join(' ')
          .toLowerCase()
          .includes(qLower)
        if (!matchNombre && !matchExtra) return false
      }
      switch (filtro) {
        case 'publicar':
          return f.ml.accion === 'publicar' || f.fb.accion === 'publicar' || f.ml.accion === 'reactivar' || f.fb.accion === 'reactivar'
        case 'actualizar':
          return f.ml.accion === 'actualizar' || f.fb.accion === 'actualizar'
        case 'pausar':
          return f.ml.accion === 'pausar' || f.fb.accion === 'pausar'
        case 'activas':
          return f.ml.accion === 'al_dia' || f.fb.accion === 'al_dia' || f.ml.accion === 'actualizar' || f.fb.accion === 'actualizar'
        case 'sin_ficha':
          return f.stock > 0 && (!f.tieneFicha || !f.listoParaPublicar || f.totalFotos === 0)
        case 'sin_traducir':
          return f.sinTraducir
        default:
          return true
      }
    })
  }, [filas, filtro, busqueda])

  async function copiar(clave: string, texto: string) {
    try {
      await navigator.clipboard.writeText(texto)
      setCopiado(clave)
      setTimeout(() => setCopiado(c => (c === clave ? null : c)), 1800)
    } catch {
      // Sin permiso de clipboard
    }
  }

  return (
    <div className="space-y-4">
      {/* Filtros + buscador */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          {FILTROS.filter(f => f.id !== 'sin_traducir' || sinTraducirTotal > 0 || filtro === 'sin_traducir').map(f => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFiltro(f.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                filtro === f.id
                  ? 'bg-brand-600 text-white'
                  : f.id === 'sin_traducir'
                    ? 'bg-amber-50 border border-amber-200 text-amber-900 hover:bg-amber-100'
                    : 'bg-white border border-gray-200 text-gray-700 hover:bg-gray-50'
              }`}
            >
              {f.id === 'sin_traducir' ? `${f.label} (${sinTraducirTotal})` : f.label}
            </button>
          ))}
        </div>
        <input
          type="search"
          value={busqueda}
          onChange={e => setBusqueda(e.target.value)}
          placeholder="Buscar (español, inglés, sinónimo, SKU, moto)…"
          className="w-full sm:w-72 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm focus:ring-2 focus:ring-brand-500"
        />
      </div>

      {accion.error && (
        <p role="alert" className="text-xs text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
          {accion.error}
        </p>
      )}
      {mlMensaje && (
        <p role="status" className="text-xs text-green-800 bg-green-50 border border-green-200 rounded-lg px-3 py-2 font-medium">
          {mlMensaje}
        </p>
      )}
      {mlError && (
        <p role="alert" className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
          {mlError}
        </p>
      )}

      {/* Tabla */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-x-auto">
        {filtradas.length === 0 ? (
          <div className="p-8 text-center text-sm text-gray-500">
            No hay piezas que coincidan con este filtro.
          </div>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100 text-left text-xs uppercase tracking-wide text-gray-500">
                <th scope="col" className="py-3 px-4 font-medium">Pieza</th>
                <th scope="col" className="py-3 px-3 font-medium text-right">Stock</th>
                <th scope="col" className="py-3 px-3 font-medium text-right">Divisas</th>
                <th scope="col" className="py-3 px-3 font-medium text-right" title="Mínimo en divisas reales por MercadoLibre para cubrir la comisión ML">
                  Piso ML
                </th>
                <th scope="col" className="py-3 px-3 font-medium text-right">FB (BCV)</th>
                <th scope="col" className="py-3 px-3 font-medium text-right">ML (BCV)</th>
                <th scope="col" className="py-3 px-3 font-medium">MercadoLibre</th>
                <th scope="col" className="py-3 px-3 font-medium">Facebook</th>
                <th scope="col" className="py-3 px-4 font-medium text-right">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {filtradas.map(f => {
                const mlChip = chipCanal(f.ml)
                const fbChip = chipCanal(f.fb)
                const mlEjecutable = f.ml.accion === 'publicar' || f.ml.accion === 'actualizar' || f.ml.accion === 'pausar' || f.ml.accion === 'reactivar'
                return (
                  <tr key={f.productId} className="hover:bg-gray-50/70">
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-3 min-w-[220px]">
                        <div className="h-10 w-10 shrink-0 rounded-lg border border-gray-200 bg-white overflow-hidden flex items-center justify-center">
                          {f.portadaUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={f.portadaUrl} alt="" className="h-full w-full object-contain" />
                          ) : (
                            <span className="text-[10px] text-gray-400">Sin foto</span>
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Link
                              href={`/products/${f.productId}#venta`}
                              className="font-medium text-gray-900 hover:text-brand-600 line-clamp-1"
                            >
                              {nombreCliente(f)}
                            </Link>
                            {f.tipoProducto !== 'original_bajaj' && (
                              <span className={`text-[10px] font-medium px-1.5 py-0.5 rounded-full ${
                                f.tipoProducto === 'accesorio'
                                  ? 'bg-purple-100 text-purple-800'
                                  : 'bg-slate-100 text-slate-700'
                              }`}>
                                {TIPO_PRODUCTO_CORTO[f.tipoProducto]}
                              </span>
                            )}
                            {f.sinTraducir && (
                              <span
                                className="text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800"
                                title={`Sin traducir al español (99rpm: ${f.nameEn ?? f.nameEs})`}
                              >
                                Sin traducir
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-gray-500 flex flex-wrap gap-x-2">
                            {f.bajajCode && (
                              <span
                                className={`font-mono ${f.esCodigoBajajOem ? '' : 'text-purple-700'}`}
                                title={f.skuEtiqueta}
                              >
                                {f.bajajCode}
                              </span>
                            )}
                            <span>{f.totalFotos} foto{f.totalFotos === 1 ? '' : 's'}</span>
                            {!f.tieneFicha && <span className="text-orange-700">sin ficha</span>}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="py-3 px-3 text-right whitespace-nowrap">
                      <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${
                        f.stock === 0 ? 'bg-red-100 text-red-700'
                          : f.stock < 5 ? 'bg-yellow-100 text-yellow-700'
                          : 'bg-green-100 text-green-700'
                      }`}>
                        {f.stock}
                      </span>
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-gray-900 whitespace-nowrap">
                      ${f.priceReal.toFixed(2)}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-amber-800 whitespace-nowrap">
                      {f.ml.pisoDivisasReal != null ? `$${f.ml.pisoDivisasReal.toFixed(2)}` : '—'}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-brand-900 font-semibold whitespace-nowrap">
                      {f.fb.precioCanalBcv != null ? `$${f.fb.precioCanalBcv}` : '—'}
                      {f.fb.precioPublicado != null && f.fb.precioCanalBcv != null && Math.abs(f.fb.precioPublicado - f.fb.precioCanalBcv) >= 0.01 && (
                        <span className="block text-[10px] font-normal text-amber-700">
                          vivo: ${f.fb.precioPublicado.toFixed(0)}
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-yellow-950 font-semibold whitespace-nowrap">
                      {f.ml.precioCanalBcv != null ? `$${f.ml.precioCanalBcv.toFixed(2)}` : '—'}
                      {f.ml.precioPublicado != null && f.ml.precioCanalBcv != null && Math.abs(f.ml.precioPublicado - f.ml.precioCanalBcv) >= 0.01 && (
                        <span className="block text-[10px] font-normal text-amber-700">
                          vivo: ${f.ml.precioPublicado.toFixed(2)}
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      <div className="flex flex-col gap-1">
                        <span
                          className={`inline-block w-fit text-[11px] font-medium px-2 py-0.5 rounded-full ${mlChip.cls}`}
                          title={f.ml.bloqueos.join(' · ') || f.ml.ultimoError || undefined}
                        >
                          {mlChip.texto}
                        </span>
                        {f.ml.externalUrl && (
                          <a href={f.ml.externalUrl} target="_blank" rel="noopener noreferrer" className="text-[11px] text-brand-600 hover:underline">
                            Abrir ML ↗
                          </a>
                        )}
                        {f.ml.ultimoError && (
                          <span className="text-[10px] text-red-600 max-w-[180px] truncate" title={f.ml.ultimoError}>
                            ⚠ {f.ml.ultimoError}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      <div className="flex flex-col gap-1">
                        <span
                          className={`inline-block w-fit text-[11px] font-medium px-2 py-0.5 rounded-full ${fbChip.cls}`}
                          title={f.fb.bloqueos.join(' · ') || f.fb.ultimoError || undefined}
                        >
                          {fbChip.texto}
                        </span>
                        {f.fb.externalUrl && (
                          <a href={f.fb.externalUrl} target="_blank" rel="noopener noreferrer" className="text-[11px] text-brand-600 hover:underline">
                            Abrir FB ↗
                          </a>
                        )}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5 text-xs">
                        {mlConectado && mlEjecutable && (
                          <button
                            type="button"
                            disabled={syncPending}
                            onClick={() => sincronizarFilaMl(f.productId)}
                            className="px-2.5 py-1 bg-yellow-400 text-gray-900 rounded-md font-medium hover:bg-yellow-500 disabled:opacity-50"
                          >
                            {syncPending && syncingId === f.productId ? 'Sync…' : 'Sync ML'}
                          </button>
                        )}
                        {f.tieneFicha && (
                          <button
                            type="button"
                            onClick={() => setModal({ fila: f, canal: 'mercadolibre' })}
                            className="px-2.5 py-1 border border-gray-300 rounded-md text-gray-700 hover:bg-gray-50"
                          >
                            Copiar
                          </button>
                        )}
                        <Link
                          href={`/products/${f.productId}#venta`}
                          className="px-2.5 py-1 bg-brand-50 text-brand-700 rounded-md font-medium hover:bg-brand-100"
                        >
                          Editar ficha
                        </Link>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Modal rápido para copiar ficha y registrar estado manual */}
      {modal && (() => {
        const datos = modal.canal === 'mercadolibre' ? modal.fila.ml : modal.fila.fb
        const precioTexto = datos.precioCanalBcv != null
          ? (modal.canal === 'facebook' ? String(datos.precioCanalBcv) : datos.precioCanalBcv.toFixed(2))
          : ''
        return (
          <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={() => setModal(null)}>
            <div className="bg-white rounded-xl shadow-xl max-w-xl w-full p-5 space-y-4" onClick={e => e.stopPropagation()}>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <h3 className="font-semibold text-gray-900">{nombreCliente(modal.fila)}</h3>
                    {modal.fila.tipoProducto !== 'original_bajaj' && (
                      <span className={`text-[10px] font-medium px-1.5 py-0.5 rounded-full ${
                        modal.fila.tipoProducto === 'accesorio'
                          ? 'bg-purple-100 text-purple-800'
                          : 'bg-slate-100 text-slate-700'
                      }`}>
                        {TIPO_PRODUCTO_CORTO[modal.fila.tipoProducto]}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-gray-500">
                    Divisas: ${modal.fila.priceReal.toFixed(2)} · Stock: {modal.fila.stock} uds.
                    {modal.fila.bajajCode ? ` · ${modal.fila.bajajCode} (${modal.fila.skuEtiqueta})` : ''}
                  </p>
                </div>
                <button type="button" onClick={() => setModal(null)} className="text-gray-400 hover:text-gray-700 text-lg leading-none">
                  ×
                </button>
              </div>

              <div className="inline-flex rounded-lg border border-gray-200 p-0.5 bg-gray-50 text-xs">
                <button
                  type="button"
                  onClick={() => setModal({ ...modal, canal: 'mercadolibre' })}
                  className={`px-3 py-1 rounded-md font-medium ${modal.canal === 'mercadolibre' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-600'}`}
                >
                  MercadoLibre (${modal.fila.ml.precioCanalBcv?.toFixed(2) ?? '—'})
                </button>
                <button
                  type="button"
                  onClick={() => setModal({ ...modal, canal: 'facebook' })}
                  className={`px-3 py-1 rounded-md font-medium ${modal.canal === 'facebook' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-600'}`}
                >
                  Facebook (${modal.fila.fb.precioCanalBcv ?? '—'})
                </button>
              </div>

              <div className="space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2 bg-gray-50 rounded-lg px-3 py-2 border border-gray-200">
                  <div className="min-w-0">
                    <span className="text-gray-500 block">Título</span>
                    <span className="font-medium text-gray-900 break-words">{datos.tituloFinal ?? '—'}</span>
                  </div>
                  <button
                    type="button"
                    disabled={!datos.tituloFinal}
                    onClick={() => datos.tituloFinal && copiar('m-titulo', datos.tituloFinal)}
                    className="shrink-0 px-2.5 py-1 border border-gray-300 bg-white rounded hover:bg-gray-50 disabled:opacity-40"
                  >
                    {copiado === 'm-titulo' ? 'Copiado ✓' : 'Copiar'}
                  </button>
                </div>

                <div className="flex items-center justify-between gap-2 bg-gray-50 rounded-lg px-3 py-2 border border-gray-200">
                  <div>
                    <span className="text-gray-500 block">Precio a publicar (USD BCV)</span>
                    <span className="font-mono font-bold text-base text-gray-900">{precioTexto ? `$${precioTexto}` : '—'}</span>
                  </div>
                  <button
                    type="button"
                    disabled={!precioTexto}
                    onClick={() => precioTexto && copiar('m-precio', precioTexto)}
                    className="shrink-0 px-2.5 py-1 border border-gray-300 bg-white rounded hover:bg-gray-50 disabled:opacity-40"
                  >
                    {copiado === 'm-precio' ? 'Copiado ✓' : 'Copiar'}
                  </button>
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-gray-500">Descripción renderizada</span>
                    <button
                      type="button"
                      disabled={!datos.descripcionFinal}
                      onClick={() => datos.descripcionFinal && copiar('m-desc', datos.descripcionFinal)}
                      className="px-2.5 py-1 border border-gray-300 bg-white rounded hover:bg-gray-50 disabled:opacity-40"
                    >
                      {copiado === 'm-desc' ? 'Copiada ✓' : 'Copiar descripción'}
                    </button>
                  </div>
                  <pre className="whitespace-pre-wrap font-sans text-xs text-gray-700 bg-gray-50 border border-gray-200 rounded-lg p-3 max-h-52 overflow-auto">
                    {datos.descripcionFinal ?? '—'}
                  </pre>
                </div>

                {(() => {
                  const tags = parseEtiquetas(modal.fila.etiquetas)
                  if (tags.length === 0) return null
                  return (
                    <div className="space-y-1.5 bg-gray-50 rounded-lg px-3 py-2 border border-gray-200">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-gray-500">Etiquetas (sección aparte en ML / Facebook)</span>
                        <button
                          type="button"
                          onClick={() => copiar('m-tags', tags.join(', '))}
                          className="shrink-0 px-2.5 py-1 border border-gray-300 bg-white rounded hover:bg-gray-50"
                        >
                          {copiado === 'm-tags' ? 'Copiadas ✓' : 'Copiar etiquetas'}
                        </button>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {tags.map(tag => (
                          <button
                            key={tag}
                            type="button"
                            onClick={() => copiar(`m-tag-${tag}`, tag)}
                            title="Clic para copiar esta etiqueta"
                            className="px-2 py-0.5 rounded-full bg-white border border-gray-300 text-[11px] text-gray-700 hover:border-brand-400 hover:text-brand-700"
                          >
                            {copiado === `m-tag-${tag}` ? `${tag} ✓` : tag}
                          </button>
                        ))}
                      </div>
                    </div>
                  )
                })()}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-gray-100 text-xs">
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={accion.pending}
                    onClick={() => accion.ejecutar(async () => {
                      const r = await registrarEstadoManualCanal(modal.fila.productId, modal.canal, 'activa')
                      if (r.ok) setModal(null)
                      return r
                    })}
                    className="px-3 py-1.5 bg-green-600 text-white rounded-lg font-medium hover:bg-green-700 disabled:opacity-50"
                  >
                    Marcar publicada / precio al día
                  </button>
                  <button
                    type="button"
                    disabled={accion.pending}
                    onClick={() => accion.ejecutar(async () => {
                      const r = await registrarEstadoManualCanal(modal.fila.productId, modal.canal, 'pausada')
                      if (r.ok) setModal(null)
                      return r
                    })}
                    className="px-3 py-1.5 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 disabled:opacity-50"
                  >
                    Marcar pausada
                  </button>
                </div>
                <Link href={`/products/${modal.fila.productId}#venta`} className="text-brand-600 hover:underline">
                  Abrir ficha completa →
                </Link>
              </div>
            </div>
          </div>
        )
      })()}
    </div>
  )
}
