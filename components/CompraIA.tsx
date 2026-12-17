'use client'

import { useEffect, useId, useMemo, useRef, useState, useTransition } from 'react'
import type { ActionResult } from '@/lib/action-result'
import {
  conciliarCompra,
  construirPendientesPrompt,
  parseCompraIa,
  resumirFaltantesTrasSeleccion,
  type FaltanteSku,
  type LineaConciliada,
  type LineaParaCompra,
} from '@/lib/compra-ia'
import { compraEnvioPrompt } from '@/lib/prompts'

// ─────────────────────────────────────────────────────────────────────────────
// Selector rápido con IA dentro de «Registrar lo que pagaste».
//
// La IA NO toca precios ni registra pagos: solo cruza tu carrito/factura/lista contra lo
// pendiente de esta caja y TILDA automáticamente las líneas que compraste en el selector de
// abajo. Vos ponés el monto real pagado y guardás como siempre.
//
// Si compraste solo algunos SKU dentro de un conjunto (bundle con varias piezas), ofrece
// separarlos en 1 clic para marcar únicamente lo comprado y dejar el resto pendiente.
// ─────────────────────────────────────────────────────────────────────────────

interface Props {
  envioId: number
  envioNombre: string
  proveedor: string
  lineas: LineaParaCompra[]
  /** Selección actual de RegistrarCompraPicker (se mantiene sincronizada en vivo). */
  selected: ReadonlySet<number>
  /** Reemplaza la selección en RegistrarCompraPicker y despliega pedidos con selección parcial. */
  onSeleccionar: (ids: number[], pedidosADesplegar: number[]) => void
  /** Separa las piezas compradas de un conjunto pendiente en líneas propias del mismo pedido. */
  separarConjunto: (
    envioId: number,
    itemId: number,
    piezas: { etiqueta: string; unidades: number }[],
  ) => Promise<ActionResult>
}

// La app corre también en red local por HTTP donde navigator.clipboard puede faltar.
async function copiarTexto(texto: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(texto)
    return true
  } catch {
    try {
      const ta = document.createElement('textarea')
      ta.value = texto
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      const ok = document.execCommand('copy')
      document.body.removeChild(ta)
      return ok
    } catch {
      return false
    }
  }
}

function faltantesComoTexto(faltan: FaltanteSku[]): string {
  return faltan.map(f => `${f.qty}× ${f.sku ?? 's/código'} — ${f.nombre}`).join('\n')
}

export default function CompraIA({
  envioId,
  envioNombre,
  proveedor,
  lineas,
  selected,
  onSeleccionar,
  separarConjunto,
}: Props) {
  const idBase = useId()
  const [abierto, setAbierto] = useState(false)
  const [incluirYaEnCamino, setIncluirYaEnCamino] = useState(false)
  const [copiado, setCopiado] = useState<'prompt' | 'faltan' | null>(null)
  const [errorCopia, setErrorCopia] = useState(false)
  const [respuesta, setRespuesta] = useState('')
  const [separandoId, setSeparandoId] = useState<number | null>(null)
  const [errorSeparar, setErrorSeparar] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()
  // Guarda la última firma de selección aplicada automáticamente (para re-aplicar si se separó un conjunto
  // sin pisar tildes manuales del usuario mientras no cambie el resultado del cruce).
  const ultimaFirmaAplicada = useRef<string>('')

  const lineasPendientes = useMemo(
    () => lineas.filter(l => l.shippingStatus === 'pendiente'),
    [lineas],
  )
  const lineasYaEnCamino = useMemo(
    () => lineas.filter(l => l.shippingStatus !== 'pendiente'),
    [lineas],
  )

  const poolActivo = useMemo(() => {
    if (lineasPendientes.length === 0) return lineasYaEnCamino
    return incluirYaEnCamino ? lineas : lineasPendientes
  }, [lineas, lineasPendientes, lineasYaEnCamino, incluirYaEnCamino])

  const pendientesPrompt = useMemo(() => construirPendientesPrompt(poolActivo), [poolActivo])
  const promptCompleto = useMemo(
    () => compraEnvioPrompt({ envio: envioNombre, proveedor, pendientes: pendientesPrompt }),
    [envioNombre, proveedor, pendientesPrompt],
  )

  const analisis = useMemo(() => {
    if (!respuesta.trim()) return null
    const entrada = parseCompraIa(respuesta)
    const conciliacion = conciliarCompra(poolActivo, entrada)
    return { entrada, conciliacion }
  }, [respuesta, poolActivo])

  const faltantesLive = useMemo(
    () => resumirFaltantesTrasSeleccion(poolActivo, selected),
    [poolActivo, selected],
  )
  const unidadesFaltan = useMemo(
    () => faltantesLive.reduce((s, f) => s + f.qty, 0),
    [faltantesLive],
  )

  // Aplica automáticamente la selección en RegistrarCompraPicker cuando cambia la respuesta
  // o cuando se refrescan las líneas tras separar un conjunto.
  useEffect(() => {
    if (!analisis || analisis.entrada.errores.length > 0) {
      ultimaFirmaAplicada.current = ''
      return
    }
    const ids = analisis.conciliacion.completas.map(c => c.linea.itemId).sort((a, b) => a - b)
    const firma = `${respuesta.trim()}::${ids.join(',')}`
    if (firma === ultimaFirmaAplicada.current) return
    ultimaFirmaAplicada.current = firma

    // Pedidos donde se tildaron ALGUNAS líneas (no todas): los desplegamos para que se vea al
    // instante qué SKU de ese pedido quedó tildado y cuál no.
    const porPedido = new Map<number, { total: number; marcadas: number }>()
    const setIds = new Set(ids)
    for (const l of poolActivo) {
      const acc = porPedido.get(l.pedidoId) ?? { total: 0, marcadas: 0 }
      acc.total++
      if (setIds.has(l.itemId)) acc.marcadas++
      porPedido.set(l.pedidoId, acc)
    }
    const parcialesPedido = [...porPedido.entries()]
      .filter(([, v]) => v.marcadas > 0 && v.marcadas < v.total)
      .map(([pedidoId]) => pedidoId)

    onSeleccionar(ids, parcialesPedido)
  }, [analisis, poolActivo, respuesta, onSeleccionar])

  if (lineas.length === 0) return null

  async function handleCopiar(texto: string, cual: 'prompt' | 'faltan') {
    setErrorCopia(false)
    const ok = await copiarTexto(texto)
    if (ok) {
      setCopiado(cual)
      setTimeout(() => setCopiado(null), 1800)
    } else {
      setErrorCopia(true)
    }
  }

  function handleSeparar(item: LineaConciliada) {
    const piezasCompradas = item.piezas
      .filter(p => p.compradas > 0 && p.etiqueta != null)
      .map(p => ({ etiqueta: p.etiqueta!, unidades: p.compradas }))
    if (piezasCompradas.length === 0) return
    setErrorSeparar(null)
    setSeparandoId(item.linea.itemId)
    startTransition(async () => {
      try {
        const r = await separarConjunto(envioId, item.linea.itemId, piezasCompradas)
        if (!r.ok) setErrorSeparar(r.error)
      } catch {
        setErrorSeparar('No se pudo separar el conjunto. Revisá tu conexión y probá de nuevo.')
      } finally {
        setSeparandoId(null)
      }
    })
  }

  const bloqueadasMatch = analisis?.conciliacion.noEnCaja.filter(x => x.motivo === 'bloqueada') ?? []
  const ajenasMatch = analisis?.conciliacion.noEnCaja.filter(x => x.motivo === 'no_en_caja') ?? []

  return (
    <div className="border-b border-violet-100 bg-violet-50/40">
      <button
        type="button"
        aria-expanded={abierto}
        onClick={() => setAbierto(o => !o)}
        className="w-full px-4 sm:px-6 py-3 flex items-center justify-between gap-4 text-left hover:bg-violet-50/80 transition-colors"
      >
        <span className="min-w-0">
          <span className="text-sm font-semibold text-violet-950 flex flex-wrap items-center gap-2">
            Seleccionar rápido con IA
            <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-violet-100 text-violet-800">
              {pendientesPrompt.length} {pendientesPrompt.length === 1 ? 'SKU' : 'SKUs'}
            </span>
          </span>
          <span className="block text-xs text-gray-600 mt-0.5">
            Pegá el JSON de tu IA para tildar los ítems que compraste y ver qué falta. El precio pagado lo ponés vos abajo.
          </span>
        </span>
        <span aria-hidden="true" className="text-violet-700 text-xs shrink-0">
          {abierto ? '▲' : '▼'}
        </span>
      </button>

      {abierto && (
        <div className="px-4 sm:px-6 pb-4 pt-1 space-y-4 border-t border-violet-100">
          {/* Paso 1: copiar prompt + lista */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-gray-800">
                  1. Copiá el prompt con lo pendiente de esta caja
                </p>
                <p className="text-xs text-gray-600 mt-0.5">
                  Pegalo en tu IA junto con tu carrito, factura o lista de {proveedor} (sin precios).
                </p>
              </div>
              <button
                type="button"
                onClick={() => handleCopiar(promptCompleto, 'prompt')}
                className="shrink-0 min-h-8 rounded-lg bg-violet-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-violet-700 transition-colors"
              >
                {copiado === 'prompt' ? '✓ ¡Prompt + lista copiados!' : `Copiar prompt + lista (${pendientesPrompt.length} SKU)`}
              </button>
            </div>

            {lineasPendientes.length > 0 && lineasYaEnCamino.length > 0 && (
              <label className="inline-flex items-center gap-2 text-xs text-gray-600">
                <input
                  type="checkbox"
                  checked={incluirYaEnCamino}
                  onChange={e => setIncluirYaEnCamino(e.target.checked)}
                  className="rounded border-gray-300 accent-violet-600"
                />
                Incluir también {lineasYaEnCamino.length} {lineasYaEnCamino.length === 1 ? 'línea' : 'líneas'} que ya están en camino sin pago registrado
              </label>
            )}

            {errorCopia && (
              <p role="alert" className="text-xs text-red-600">
                No se pudo copiar automático: abrí «Ver qué se copia» y copialo con Ctrl+C.
              </p>
            )}

            <details className="rounded-lg border border-gray-200 bg-white">
              <summary className="cursor-pointer px-3 py-1.5 text-xs font-medium text-gray-600 select-none">
                Ver qué se copia ({pendientesPrompt.length} códigos pendientes)
              </summary>
              <pre className="border-t border-gray-100 p-3 text-[11px] text-gray-600 whitespace-pre-wrap max-h-48 overflow-auto font-mono">
                {promptCompleto}
              </pre>
            </details>
          </div>

          {/* Paso 2: pegar respuesta */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={`${idBase}-json`} className="block text-xs font-semibold text-gray-800">
                2. Pegá acá la respuesta de la IA (tilda las líneas de abajo automáticamente)
              </label>
              {respuesta.trim() && (
                <button
                  type="button"
                  onClick={() => { setRespuesta(''); setErrorSeparar(null); onSeleccionar([], []) }}
                  className="text-xs text-gray-500 hover:text-red-600"
                >
                  Limpiar
                </button>
              )}
            </div>
            <textarea
              id={`${idBase}-json`}
              value={respuesta}
              onChange={e => { setRespuesta(e.target.value); setErrorSeparar(null) }}
              rows={5}
              placeholder={'Pegá acá la respuesta de la IA (bloque ```json) o un listado SKU xCantidad…'}
              className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 font-mono text-xs focus:border-violet-500 focus:ring-2 focus:ring-violet-500 resize-y"
            />
          </div>

          {/* Resultado del cruce */}
          {analisis && (
            <div className="space-y-3">
              {analisis.entrada.errores.map((e, i) => (
                <p key={i} role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
                  {e}
                </p>
              ))}

              {analisis.entrada.errores.length === 0 && (
                <>
                  {/* Resumen rápido */}
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="px-2.5 py-1 rounded-full bg-green-100 text-green-800 font-semibold">
                      ✓ {selected.size} {selected.size === 1 ? 'línea tildada' : 'líneas tildadas'} abajo
                    </span>
                    {analisis.conciliacion.parciales.length > 0 && (
                      <span className="px-2.5 py-1 rounded-full bg-amber-100 text-amber-900 font-semibold">
                        ⚠ {analisis.conciliacion.parciales.length} {analisis.conciliacion.parciales.length === 1 ? 'parcial' : 'parciales'}
                      </span>
                    )}
                    <span className="px-2.5 py-1 rounded-full bg-gray-100 text-gray-700 font-medium">
                      {faltantesLive.length === 0
                        ? 'Sin faltantes'
                        : `Faltan ${faltantesLive.length} ${faltantesLive.length === 1 ? 'SKU' : 'SKUs'} (${unidadesFaltan} u.)`}
                    </span>
                    {selected.size > 0 && (
                      <span className="text-gray-600">
                        · Revisá los tildes abajo, poné el total pagado en USD y guardá.
                      </span>
                    )}
                  </div>

                  {/* Parciales (conjuntos con solo algunos SKU comprados o cantidades a medias) */}
                  {analisis.conciliacion.parciales.length > 0 && (
                    <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-3 space-y-2">
                      <p className="text-xs font-semibold text-amber-900">
                        Líneas parciales (no se tildaron automáticamente):
                      </p>
                      {errorSeparar && (
                        <p role="alert" className="text-xs text-red-700 bg-red-50 border border-red-200 rounded px-2.5 py-1.5">
                          {errorSeparar}
                        </p>
                      )}
                      <ul className="space-y-2">
                        {analisis.conciliacion.parciales.map(item => {
                          const l = item.linea
                          const compradas = item.piezas.filter(p => p.compradas > 0)
                          const faltan = item.piezas.filter(p => p.faltan > 0)
                          // Se puede separar si es un conjunto pendiente con >= 2 piezas y al menos una comprada
                          const puedeSeparar =
                            l.esConjunto &&
                            l.shippingStatus === 'pendiente' &&
                            item.piezas.length >= 2 &&
                            compradas.some(p => p.etiqueta != null)
                          return (
                            <li
                              key={l.itemId}
                              className="rounded-md border border-amber-200 bg-white px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2"
                            >
                              <div className="min-w-0">
                                <p className="font-semibold text-gray-900">
                                  #{l.pedidoId} {l.clientName} · {l.nombre}
                                </p>
                                {item.piezas.length === 1 ? (
                                  <p className="text-gray-600 mt-0.5">
                                    Pide ×{item.piezas[0].pedidas} de <span className="font-mono">{item.piezas[0].sku ?? l.nombre}</span>, compraste ×{item.piezas[0].compradas} (faltan ×{item.piezas[0].faltan}). Una misma pieza no se divide en dos filas del mismo pedido.
                                  </p>
                                ) : (
                                  <p className="text-gray-600 mt-0.5">
                                    <span className="text-green-700 font-medium">
                                      Compraste: {compradas.map(p => `${p.compradas}× ${p.sku ?? p.nombre}`).join(', ')}
                                    </span>
                                    {' · '}
                                    <span className="text-amber-800 font-medium">
                                      Faltan: {faltan.map(p => `${p.faltan}× ${p.sku ?? p.nombre}`).join(', ')}
                                    </span>
                                  </p>
                                )}
                              </div>
                              {puedeSeparar && (
                                <button
                                  type="button"
                                  disabled={isPending}
                                  onClick={() => handleSeparar(item)}
                                  title="Saca los SKU que sí compraste a sus propias líneas del mismo pedido (el total del pedido no cambia) para poder tildarlos y dejar lo demás pendiente."
                                  className="shrink-0 min-h-8 rounded-lg bg-amber-600 px-3 py-1 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
                                >
                                  {isPending && separandoId === l.itemId
                                    ? 'Separando…'
                                    : 'Separar lo comprado del conjunto'}
                                </button>
                              )}
                            </li>
                          )
                        })}
                      </ul>
                    </div>
                  )}

                  {/* Avisos */}
                  <div className="space-y-1.5">
                    {bloqueadasMatch.length > 0 && (
                      <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs text-red-800">
                        <strong>Bloqueadas por «no disponible»:</strong>{' '}
                        {bloqueadasMatch.map(x => `${x.sku ?? `#${x.itemId}`} ×${x.qty}`).join(', ')}.
                      </p>
                    )}
                    {ajenasMatch.length > 0 && (
                      <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-900">
                        <strong>No están pendientes en esta caja:</strong>{' '}
                        {ajenasMatch.map(x => `${x.sku ?? x.nombre ?? `#${x.itemId}`} ×${x.qty}`).join(', ')}.
                      </p>
                    )}
                    {analisis.entrada.noReconocidos.length > 0 && (
                      <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-900">
                        <strong>No reconocidos por la IA:</strong>{' '}
                        {analisis.entrada.noReconocidos.map(n => `${n.texto} ×${n.qty}${n.motivo ? ` (${n.motivo})` : ''}`).join(' · ')}
                      </div>
                    )}
                    {analisis.conciliacion.sobrantes.length > 0 && (
                      <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-900">
                        <strong>Sobran unidades respecto a lo pendiente:</strong>{' '}
                        {analisis.conciliacion.sobrantes
                          .map(s => `${s.sku ?? s.nombre} (compraste ${s.compradas}, faltaban ${s.necesarias})`)
                          .join(' · ')}
                      </p>
                    )}
                    {analisis.entrada.avisos.map((a, i) => (
                      <p key={i} className="rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs text-gray-600">
                        {a}
                      </p>
                    ))}
                  </div>

                  {/* Qué falta comprar */}
                  <details
                    open={faltantesLive.length > 0 && faltantesLive.length <= 12}
                    className="rounded-lg border border-gray-200 bg-white overflow-hidden"
                  >
                    <summary className="px-3 py-2 cursor-pointer flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-gray-700">
                      <span>
                        {faltantesLive.length === 0
                          ? '✓ Con lo tildado queda toda la caja cubierta'
                          : `Qué queda pendiente por comprar (${faltantesLive.length} ${faltantesLive.length === 1 ? 'SKU' : 'SKUs'} · ${unidadesFaltan} u.)`}
                      </span>
                      {faltantesLive.length > 0 && (
                        <button
                          type="button"
                          onClick={e => {
                            e.preventDefault()
                            handleCopiar(faltantesComoTexto(faltantesLive), 'faltan')
                          }}
                          className="px-2 py-0.5 rounded border border-gray-300 bg-white text-gray-700 font-medium hover:bg-gray-50"
                        >
                          {copiado === 'faltan' ? '✓ Copiado' : 'Copiar lo que falta'}
                        </button>
                      )}
                    </summary>
                    {faltantesLive.length > 0 && (
                      <div className="max-h-48 overflow-y-auto border-t border-gray-100">
                        <table className="w-full text-xs">
                          <thead>
                            <tr className="border-b border-gray-100 text-gray-500">
                              <th className="text-left px-3 py-1.5 font-semibold">SKU</th>
                              <th className="text-left px-2 py-1.5 font-semibold">Pieza</th>
                              <th className="text-right px-2 py-1.5 font-semibold">Faltan</th>
                              <th className="text-left px-3 py-1.5 font-semibold">Pedidos</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-gray-50">
                            {faltantesLive.map(f => (
                              <tr key={f.clave}>
                                <td className="px-3 py-1.5 font-mono text-gray-600 whitespace-nowrap">{f.sku ?? '—'}</td>
                                <td className="px-2 py-1.5 text-gray-900">{f.nombre}</td>
                                <td className="px-2 py-1.5 text-right font-mono font-semibold text-gray-700">×{f.qty}</td>
                                <td className="px-3 py-1.5 text-gray-500">{f.pedidos.map(n => `#${n}`).join(', ')}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </details>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
