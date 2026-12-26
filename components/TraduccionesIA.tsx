'use client'

import { useActionState, useId, useMemo, useState } from 'react'
import { useFormStatus } from 'react-dom'
import { updateTraducciones } from '@/app/(pages)/products/[id]/traduccion-actions'
import type { TraduccionesResult } from '@/lib/traducciones'
import { TRANSLATION_PROMPT } from '@/lib/prompts'
import {
  coincideNombre,
  necesitaTraduccionEnsamble,
  necesitaTraduccionPieza,
  nombreEnsambleInterno,
  nombreInterno,
  parseEtiquetas,
} from '@/lib/nombres'

// ─────────────────────────────────────────────────────────────────────────────
// Traductor a español (venezolano principal + universal/etiquetas) con IA — espejo de MedidasIA.
//
// Mismo circuito de 3 pasos: elegir grupo (o todo el presupuesto de una vez), copiar
// la lista + el prompt a la IA y pegar el JSON de vuelta. Actualiza `nameEs` (venezolano,
// para presupuestos/PDF) y `etiquetas` (nombre universal + sinónimos para búsquedas);
// `nameEn` no se toca jamás.
// ─────────────────────────────────────────────────────────────────────────────

export interface PiezaTraducible {
  id: number
  bajajCode: string | null
  nameEs: string
  nameEn: string | null
  etiquetas?: string | null
  compatibleModels?: string | null
  /** Subgrupo del despiece si viene dentro de un conjunto (contexto para la IA). */
  groupName?: string | null
}

export interface EnsambleTraducible {
  id: number
  nameEs: string | null
  nameEn: string
  compatibleModels?: string | null
}

export interface GrupoTraduccion {
  key: string
  titulo: string
  ensamble?: EnsambleTraducible | null
  piezas: PiezaTraducible[]
}

interface Props {
  grupos: GrupoTraduccion[]
  revalidate?: string
  titulo?: string
  /** Etiqueta de contexto para los textos (default: "este presupuesto"). */
  contexto?: string
  defaultOpen?: boolean
}

const ALL_KEY = '__todo__'

const emptyResult: TraduccionesResult = {
  ok: false,
  productosActualizados: 0,
  ensamblesActualizados: 0,
  notFound: [],
  errors: [],
  warnings: [],
}

function SubmitButton() {
  const { pending } = useFormStatus()
  return (
    <button
      type="submit"
      disabled={pending}
      className="px-4 py-2 text-sm bg-brand-600 text-white rounded-lg hover:bg-brand-700 transition-colors font-medium disabled:opacity-50"
    >
      {pending ? 'Guardando...' : 'Cargar traducciones'}
    </button>
  )
}

export default function TraduccionesIA({
  grupos,
  revalidate,
  titulo = 'Traducir a español para el cliente',
  contexto = 'este presupuesto',
  defaultOpen = false,
}: Props) {
  const [state, formAction] = useActionState(updateTraducciones, emptyResult)
  const [open, setOpen] = useState(defaultOpen)
  const [copied, setCopied] = useState<'prompt' | 'list' | null>(null)
  const [copyError, setCopyError] = useState(false)
  const idBase = useId()
  const [onlyMissing, setOnlyMissing] = useState(true)
  const [buscar, setBuscar] = useState('')

  const q = buscar.trim()

  const resumen = useMemo(() => {
    return grupos.map(g => {
      const faltaEns = g.ensamble ? necesitaTraduccionEnsamble(g.ensamble) : false
      const faltanPiezas = g.piezas.filter(necesitaTraduccionPieza).length
      return {
        ...g,
        faltaEns,
        faltanPiezas,
        faltan: (faltaEns ? 1 : 0) + faltanPiezas,
        total: (g.ensamble ? 1 : 0) + g.piezas.length,
      }
    })
  }, [grupos])

  // Conteo deduplicado del presupuesto entero (una misma pieza puede aparecer en dos conjuntos).
  const totales = useMemo(() => {
    const ensVistos = new Map<number, EnsambleTraducible>()
    const pVistas = new Map<number, PiezaTraducible>()
    for (const g of grupos) {
      if (g.ensamble && !ensVistos.has(g.ensamble.id)) ensVistos.set(g.ensamble.id, g.ensamble)
      for (const p of g.piezas) if (!pVistas.has(p.id)) pVistas.set(p.id, p)
    }
    const ensList = [...ensVistos.values()]
    const pList = [...pVistas.values()]
    const faltanEns = ensList.filter(necesitaTraduccionEnsamble).length
    const faltanPiezas = pList.filter(necesitaTraduccionPieza).length
    return {
      totalEns: ensList.length,
      totalPiezas: pList.length,
      total: ensList.length + pList.length,
      faltanEns,
      faltanPiezas,
      faltan: faltanEns + faltanPiezas,
    }
  }, [grupos])

  const coincidePieza = (p: PiezaTraducible) =>
    (p.bajajCode ?? '').toLowerCase().includes(q.toLowerCase()) || coincideNombre(p, q)

  const todos = resumen.map(g => ({
    ...g,
    hits:
      q.length > 0
        ? (g.ensamble && coincideNombre(g.ensamble, q) ? 1 : 0) + g.piezas.filter(coincidePieza).length
        : 0,
  }))
  const conHits = todos.filter(g => g.hits > 0)
  const visibles = q.length > 0 ? conHits : todos
  const gruposPendientes = resumen.filter(g => g.faltan > 0)

  // Con varios grupos y una tanda manejable (<= 40 pendientes), arranca en "Todo" para
  // traducir el presupuesto completo en una sola pasada; si es enorme, arranca en el primer grupo.
  const [activeKey, setActiveKey] = useState<string>(() => {
    if (grupos.length > 1 && totales.faltan > 0 && totales.faltan <= 40) return ALL_KEY
    return gruposPendientes[0]?.key ?? resumen[0]?.key ?? ALL_KEY
  })

  const modoTodo = grupos.length > 1 && activeKey === ALL_KEY && q.length === 0
  const elegido = resumen.find(g => g.key === activeKey) ?? resumen[0]
  const activo =
    q.length > 0 && !conHits.some(g => g.key === elegido?.key) ? (conHits[0] ?? elegido) : elegido

  // Arma el payload JSON del grupo activo (o de todo el presupuesto deduplicado).
  const origen = modoTodo ? resumen : activo ? [activo] : []
  const ensamblesOut: {
    id: number
    nameEn: string
    compatibleModels: string | null
    nameEsActual?: string
  }[] = []
  const piezasOut: {
    id: number
    bajajCode: string | null
    nameEn: string
    ensamble: string | null
    subgrupo: string | null
    compatibleModels: string | null
    nameEsActual?: string
    etiquetasActuales?: string[]
  }[] = []

  const ensVistos = new Set<number>()
  const pVistas = new Set<number>()

  for (const g of origen) {
    if (g.ensamble && !ensVistos.has(g.ensamble.id)) {
      ensVistos.add(g.ensamble.id)
      const falta = necesitaTraduccionEnsamble(g.ensamble)
      if (!onlyMissing || falta) {
        ensamblesOut.push({
          id: g.ensamble.id,
          nameEn: nombreEnsambleInterno(g.ensamble),
          compatibleModels: g.ensamble.compatibleModels ?? null,
          ...(!falta && g.ensamble.nameEs ? { nameEsActual: g.ensamble.nameEs } : {}),
        })
      }
    }
    const ctxEnsamble = g.ensamble ? nombreEnsambleInterno(g.ensamble) : null
    for (const p of g.piezas) {
      if (pVistas.has(p.id)) continue
      pVistas.add(p.id)
      const falta = necesitaTraduccionPieza(p)
      if (!onlyMissing || falta) {
        const etiquetasActuales = parseEtiquetas(p.etiquetas)
        piezasOut.push({
          id: p.id,
          bajajCode: p.bajajCode,
          nameEn: nombreInterno(p),
          ensamble: ctxEnsamble,
          subgrupo: p.groupName && p.groupName !== '—' ? p.groupName : null,
          compatibleModels: p.compatibleModels ?? null,
          ...(!falta ? { nameEsActual: p.nameEs } : {}),
          ...(!falta && etiquetasActuales.length > 0 ? { etiquetasActuales } : {}),
        })
      }
    }
  }

  const payload = {
    ensambles: ensamblesOut,
    piezas: piezasOut,
  }

  const cantidadVisible = payload.ensambles.length + payload.piezas.length
  const listJson = JSON.stringify(payload, null, 2)

  function copy(text: string, which: 'prompt' | 'list') {
    setCopyError(false)
    navigator.clipboard.writeText(text).then(
      () => {
        setCopied(which)
        setTimeout(() => setCopied(null), 1500)
      },
      () => setCopyError(true),
    )
  }

  if (totales.total === 0) return null

  return (
    <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-6">
      <h2>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(o => !o)}
          className="w-full flex items-center justify-between text-left"
        >
          <span className="block">
            <span className="font-semibold text-gray-900 flex flex-wrap items-center gap-2">
              {titulo}
              {totales.faltan > 0 && (
                <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800">
                  {totales.faltan} sin traducir
                </span>
              )}
            </span>
            <span className="block text-xs font-normal text-gray-500 mt-0.5">
              {totales.faltan === 0
                ? `Los ${totales.total} nombres de ${contexto} ya están traducidos al español.`
                : `Español venezolano para presupuestos, PDFs y publicaciones (ML/FB), más etiquetas (universal + sinónimos) para búsquedas. El inglés interno no cambia.`}
            </span>
          </span>
          <span aria-hidden="true" className="text-gray-500 text-sm">
            {open ? '▲' : '▼'}
          </span>
        </button>
      </h2>

      {open && activo && (
        <div className="mt-5 space-y-5">
          <p className="text-sm text-gray-500">
            <strong>1)</strong> Elegí qué traducir ({resumen.length > 1 ? 'todo junto o de a un grupo' : 'las piezas de abajo'}).{' '}
            <strong>2)</strong> Copiale la lista y el prompt a la IA. <strong>3)</strong> Pegá acá el JSON que
            devuelve. Actualiza el nombre en español venezolano (<span className="font-mono">nameEs</span>) y las
            etiquetas en español universal / sinónimos (<span className="font-mono">etiquetas</span>); el inglés
            interno no se toca.
          </p>

          {resumen.length > 1 && (
            <div>
              <input
                type="search"
                aria-label="Buscar una pieza o ensamble para traducir"
                value={buscar}
                onChange={e => setBuscar(e.target.value)}
                placeholder="Buscar pieza o ensamble por código o nombre…"
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500"
              />
              {q.length > 0 && (
                <p role="status" className="text-xs mt-1.5">
                  {conHits.length === 0 ? (
                    <span className="text-amber-700">Ninguna pieza de {contexto} coincide con «{q}».</span>
                  ) : (
                    <span className="text-gray-500">
                      {conHits.reduce((s, g) => s + g.hits, 0)} coincidencia
                      {conHits.reduce((s, g) => s + g.hits, 0) === 1 ? '' : 's'} en {conHits.length}{' '}
                      {conHits.length === 1 ? 'grupo' : 'grupos'}.{' '}
                      <button type="button" onClick={() => setBuscar('')} className="text-brand-600 hover:underline">
                        Ver todos
                      </button>
                    </span>
                  )}
                </p>
              )}
            </div>
          )}

          {resumen.length > 1 && (
            <div className="flex flex-wrap gap-2">
              {q.length === 0 && (
                <button
                  type="button"
                  onClick={() => setActiveKey(ALL_KEY)}
                  aria-pressed={modoTodo}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                    modoTodo
                      ? 'bg-brand-600 text-white border-brand-600'
                      : totales.faltan === 0
                        ? 'bg-green-50 text-green-700 border-green-200 hover:bg-green-100'
                        : 'bg-white text-gray-600 border-gray-300 hover:bg-gray-50'
                  }`}
                >
                  {totales.faltan === 0 ? '✓ ' : ''}Todo ({contexto})
                  <span className={`ml-1.5 ${modoTodo ? 'text-brand-100' : 'text-gray-500'}`}>
                    {totales.faltan > 0 ? `${totales.faltan}/${totales.total}` : totales.total}
                  </span>
                </button>
              )}
              {visibles.map(g => {
                const seleccionado = !modoTodo && g.key === activo?.key
                return (
                  <button
                    key={g.key}
                    type="button"
                    onClick={() => setActiveKey(g.key)}
                    aria-pressed={seleccionado}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                      seleccionado
                        ? 'bg-brand-600 text-white border-brand-600'
                        : g.faltan === 0
                          ? 'bg-green-50 text-green-700 border-green-200 hover:bg-green-100'
                          : 'bg-white text-gray-600 border-gray-300 hover:bg-gray-50'
                    }`}
                  >
                    {g.faltan === 0 ? '✓ ' : ''}
                    {g.titulo}
                    <span className={`ml-1.5 ${seleccionado ? 'text-brand-100' : 'text-gray-500'}`}>
                      {g.faltan > 0 ? `${g.faltan}/${g.total}` : g.total}
                    </span>
                  </button>
                )
              })}
            </div>
          )}

          <p role="status" className="sr-only">
            {copied ? 'Copiado' : ''}
          </p>
          {copyError && (
            <p role="alert" className="text-sm text-red-600">
              No se pudo copiar: seleccioná el texto y copialo a mano (Ctrl+C).
            </p>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-gray-50 rounded-lg border border-gray-100 p-3">
              <div className="flex items-center justify-between mb-2 gap-2">
                <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wide truncate">
                  {modoTodo ? 'Todo el presupuesto' : activo.titulo}
                  <span className="ml-2 font-normal normal-case text-gray-500">
                    {payload.ensambles.length > 0 &&
                      `${payload.ensambles.length} ${payload.ensambles.length === 1 ? 'ensamble' : 'ensambles'} · `}
                    {payload.piezas.length} {payload.piezas.length === 1 ? 'pieza' : 'piezas'}
                  </span>
                </h3>
                <div className="flex items-center gap-3 shrink-0">
                  <label className="flex items-center gap-1 text-xs text-gray-500">
                    <input
                      type="checkbox"
                      checked={onlyMissing}
                      onChange={e => setOnlyMissing(e.target.checked)}
                      className="accent-brand-600"
                    />
                    solo sin traducir
                  </label>
                  <button
                    type="button"
                    onClick={() => copy(listJson, 'list')}
                    disabled={cantidadVisible === 0}
                    className="-my-1 px-2 py-1 rounded text-xs text-brand-600 hover:underline hover:bg-brand-50 disabled:opacity-40"
                  >
                    {copied === 'list' ? '¡Copiado!' : 'Copiar'}
                  </button>
                </div>
              </div>
              {cantidadVisible === 0 ? (
                <p className="text-xs text-gray-500 py-2">
                  Todo en este grupo ya está traducido. Destildá &quot;solo sin traducir&quot; si querés revisar o
                  re-traducir los nombres existentes.
                </p>
              ) : (
                <pre className="text-xs text-gray-600 whitespace-pre-wrap bg-white rounded-lg p-3 max-h-64 overflow-auto font-mono">
                  {listJson}
                </pre>
              )}
            </div>

            <div className="bg-gray-50 rounded-lg border border-gray-100 p-3">
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Prompt para la IA</h3>
                <button
                  type="button"
                  onClick={() => copy(TRANSLATION_PROMPT, 'prompt')}
                  className="-my-1 px-2 py-1 rounded text-xs text-brand-600 hover:underline hover:bg-brand-50"
                >
                  {copied === 'prompt' ? '¡Copiado!' : 'Copiar'}
                </button>
              </div>
              <pre className="text-xs text-gray-600 whitespace-pre-wrap bg-white rounded-lg p-3 max-h-64 overflow-auto">
                {TRANSLATION_PROMPT}
              </pre>
            </div>
          </div>

          <form action={formAction} className="space-y-3">
            {revalidate && <input type="hidden" name="revalidate" value={revalidate} />}
            <label htmlFor={`${idBase}-json`} className="block text-sm font-medium text-gray-700">
              Pegá la respuesta de la IA
            </label>
            <p className="text-xs text-gray-500 -mt-1">
              Podés pegar la respuesta completa (tabla de revisión + JSON); se extrae el bloque{' '}
              <span className="font-mono">json</span> solo. Actualiza los ensambles por{' '}
              <span className="font-mono">id</span> y las piezas por <span className="font-mono">id</span> o{' '}
              <span className="font-mono">bajajCode</span>.
            </p>
            <textarea
              id={`${idBase}-json`}
              name="json"
              rows={8}
              placeholder="Pegá acá la respuesta de la IA (o solo el bloque JSON)"
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm font-mono focus:ring-2 focus:ring-brand-500 focus:border-brand-500 resize-y"
            />
            <div className="flex justify-end">
              <SubmitButton />
            </div>
          </form>

          {state.message && (
            <div
              role="status"
              className={`rounded-lg border p-3 ${state.ok ? 'bg-green-50 border-green-200' : 'bg-yellow-50 border-yellow-200'}`}
            >
              <p className={`text-sm font-medium ${state.ok ? 'text-green-800' : 'text-yellow-800'}`}>
                {state.message}
              </p>
              {state.notFound.length > 0 && (
                <p className="text-xs text-gray-600 font-mono break-words mt-2">
                  No encontrados: {state.notFound.join(', ')}
                </p>
              )}
              {state.errors.length > 0 && (
                <ul className="mt-2 space-y-1 text-sm text-gray-700">
                  {state.errors.map((err, i) => (
                    <li key={i} className="flex gap-2">
                      <span className="text-red-600 shrink-0">•</span>
                      <span>
                        <span className="font-medium">{err.name}</span> — {err.message}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {state.warnings.length > 0 && (
                <ul className="mt-2 space-y-1 text-sm text-gray-600 border-t border-yellow-200 pt-2">
                  {state.warnings.map((w, i) => (
                    <li key={i} className="flex gap-2">
                      <span className="text-amber-500 shrink-0">⚠</span>
                      <span>
                        <span className="font-medium">{w.name}</span> — {w.message}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
