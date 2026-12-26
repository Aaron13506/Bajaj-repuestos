'use client'

import { useActionState, useId, useMemo, useState } from 'react'
import { useFormStatus } from 'react-dom'
import { updateMeasures } from '@/app/(pages)/products/[id]/measure-actions'
import type { MeasuresResult } from '@/lib/measures'
import { MEASURES_PROMPT } from '@/lib/prompts'
import { coincideNombre } from '@/lib/nombres'

// ─────────────────────────────────────────────────────────────────────────────
// Cargador de peso y medidas con IA, trabajado DE A UN ENSAMBLE.
//
// El tamaño de la tanda es la decisión de diseño de este componente. Pieza por pieza es
// insoportable (un presupuesto tiene 30 SKU); todo el presupuesto de una vez satura a la
// IA y la respuesta se degrada justo donde más cuesta auditarla. El ensamble es el punto
// medio natural: son piezas que van juntas, del mismo tamaño y familia, y se investigan
// mejor en contexto.
//
// Peso y dimensiones se piden SIEMPRE juntos, aunque falte uno solo: el dato que ya está
// sirve para contrastar el que devuelve la IA.
// ─────────────────────────────────────────────────────────────────────────────

export interface PiezaMedible {
  id: number
  bajajCode: string | null
  nameEs: string
  nameEn?: string | null
  etiquetas?: string | null
  compatibleModels?: string | null
  quantity: number
  weightGrams: number | null
  dimL: number | null
  dimA: number | null
  dimH: number | null
  /** Pesada y medida a mano (Product.medidoAt). No se le pasa a la IA: el server no la pisaría. */
  medido?: boolean
}

export interface GrupoMedidas {
  /** Identificador estable del grupo (id de la línea o del ensamble). */
  key: string
  titulo: string
  subtitulo?: string | null
  piezas: PiezaMedible[]
}

interface Props {
  grupos: GrupoMedidas[]
  /** Rutas a revalidar además del catálogo — la pantalla desde la que se está cargando. */
  revalidate?: string
  /** Ficha de ensamble: se revalida esa página puntual. */
  ensambleId?: number
  titulo?: string
  /** Abierto de entrada (útil cuando faltan medidas y sin ellas no hay costo posible). */
  defaultOpen?: boolean
}

const emptyResult: MeasuresResult = {
  ok: false, updated: 0, priced: 0, rejected: 0, protegidas: 0, notFound: [], errors: [], warnings: [],
}

// Qué le falta a la pieza. El volumen es lo que se factura por mar, así que "dims" es
// tan bloqueante como el peso — y en la práctica casi siempre faltan los dos juntos.
function faltante(p: PiezaMedible): 'peso' | 'dims' | 'peso+dims' | null {
  const sinPeso = p.weightGrams == null
  const sinDims = !(p.dimL && p.dimA && p.dimH)
  if (sinPeso && sinDims) return 'peso+dims'
  if (sinPeso) return 'peso'
  if (sinDims) return 'dims'
  return null
}

function SubmitButton() {
  const { pending } = useFormStatus()
  return (
    <button
      type="submit"
      disabled={pending}
      className="px-4 py-2 text-sm bg-brand-600 text-white rounded-lg hover:bg-brand-700 transition-colors font-medium disabled:opacity-50"
    >
      {pending ? 'Actualizando...' : 'Cargar medidas'}
    </button>
  )
}

export default function MedidasIA({
  grupos,
  revalidate,
  ensambleId,
  titulo = 'Cargar peso y medidas',
  defaultOpen = false,
}: Props) {
  const [state, formAction] = useActionState(updateMeasures, emptyResult)
  const [open, setOpen] = useState(defaultOpen)
  const [copied, setCopied] = useState<'prompt' | 'list' | null>(null)
  const [copyError, setCopyError] = useState(false)
  const idBase = useId()
  const [onlyMissing, setOnlyMissing] = useState(true)
  const [buscar, setBuscar] = useState('')

  // Buscador de PIEZA, no de grupo. Un embarque puede repartirse en sesenta ensambles, y
  // ahí "¿esta pieza que compré está cargada?" no se contesta mirando la fila de pestañas:
  // la pieza aparece dentro de una sola y su nombre no está escrito en ningún chip. Se
  // busca por código o por nombre — que es lo que uno tiene a mano — y quedan a la vista
  // los grupos que la contienen.
  const q = buscar.trim().toLowerCase()
  const coincide = (p: PiezaMedible) =>
    (p.bajajCode ?? '').toLowerCase().includes(q) ||
    coincideNombre(p, buscar)

  // Cada grupo con su conteo de faltantes, para poder ir tachándolos a medida que se cargan.
  const resumen = useMemo(
    () => grupos.map(g => ({ ...g, faltan: g.piezas.filter(p => faltante(p) != null).length })),
    [grupos],
  )
  const todos = resumen.map(g => ({ ...g, hits: q.length > 0 ? g.piezas.filter(coincide).length : 0 }))
  const conHits = todos.filter(g => g.hits > 0)
  const visibles = q.length > 0 ? conHits : todos
  const totalFaltan = resumen.reduce((s, g) => s + g.faltan, 0)
  const gruposPendientes = resumen.filter(g => g.faltan > 0)
  const totalPiezas = grupos.reduce((s, g) => s + g.piezas.length, 0)

  // Arranca en el primer grupo que tenga algo pendiente: es el que se va a trabajar.
  const [activeKey, setActiveKey] = useState<string>(
    () => gruposPendientes[0]?.key ?? resumen[0]?.key ?? '',
  )
  const elegido = resumen.find(g => g.key === activeKey) ?? resumen[0]
  // Buscando, si el grupo abierto no tiene la pieza se salta al primero que sí la tiene:
  // el resultado tiene que verse sin un segundo clic.
  const activo = q.length > 0 && !conHits.some(g => g.key === elegido?.key)
    ? (conHits[0] ?? elegido)
    : elegido

  // Lo que se le pasa a la IA: identificador + nombre + modelos + cantidad + qué le falta.
  // quantity es solo contexto de búsqueda — la IA siempre estima UNA unidad (ver el prompt),
  // y eso es exactamente lo que se guarda, sin dividir ni multiplicar nada en el server.
  // Las pesadas a mano quedan afuera aun con "solo faltantes" destildado: applyMeasures no las
  // pisa, así que mandarlas a investigar sería trabajo de la IA que se descarta.
  const piezasVisibles = (activo?.piezas ?? []).filter(p => !p.medido && (!onlyMissing || faltante(p) != null))
  const medidasAMano = (activo?.piezas ?? []).filter(p => p.medido).length
  const listJson = JSON.stringify(
    piezasVisibles.map(p => ({
      bajajCode: p.bajajCode,
      id: p.id,
      nameEs: p.nameEs,
      nameEn: p.nameEn ?? null,
      compatibleModels: p.compatibleModels ?? null,
      quantity: p.quantity,
      falta: faltante(p) ?? 'nada (revisar)',
    })),
    null,
    2,
  )

  function copy(text: string, which: 'prompt' | 'list') {
    setCopyError(false)
    navigator.clipboard.writeText(text).then(
      () => {
        setCopied(which)
        setTimeout(() => setCopied(null), 1500)
      },
      // Sin permiso de portapapeles writeText rechaza: antes no pasaba nada.
      () => setCopyError(true),
    )
  }

  if (totalPiezas === 0) return null

  return (
    <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-6">
      {/* El encabezado envuelve al botón (no al revés): un <h2> dentro de un <button> no es HTML válido. */}
      <h2>
      <button type="button" aria-expanded={open} onClick={() => setOpen(o => !o)} className="w-full flex items-center justify-between text-left">
        <span className="block">
          <span className="font-semibold text-gray-900 flex flex-wrap items-center gap-2">
            {titulo}
            {totalFaltan > 0 && (
              <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">
                {totalFaltan} sin medir
              </span>
            )}
          </span>
          <span className="block text-xs font-normal text-gray-500 mt-0.5">
            {totalFaltan === 0
              ? `Las ${totalPiezas} piezas ya tienen peso y medidas.`
              : `${gruposPendientes.length} de ${resumen.length} ${resumen.length === 1 ? 'grupo' : 'grupos'} con piezas sin medir. Se trabaja de a un ensamble.`}
          </span>
        </span>
        <span aria-hidden="true" className="text-gray-500 text-sm">{open ? '▲' : '▼'}</span>
      </button>
      </h2>

      {open && activo && (
        <div className="mt-5 space-y-5">
          <p className="text-sm text-gray-500">
            <strong>1)</strong> Elegí un ensamble. <strong>2)</strong> Copiale la lista y el prompt a la IA.{' '}
            <strong>3)</strong> Pegá acá el JSON que devuelve. Solo actualiza medidas y recalcula el
            precio de esas piezas; no crea nada.
          </p>

          {/* Buscar una pieza entre todos los grupos */}
          {resumen.length > 1 && (
            <div>
              <input
                type="search"
                aria-label="Buscar una pieza"
                value={buscar}
                onChange={e => setBuscar(e.target.value)}
                placeholder="Buscar una pieza por código o nombre (ej. 52DH1531)…"
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500"
              />
              {q.length > 0 && (
                <p role="status" className="text-xs mt-1.5">
                  {conHits.length === 0 ? (
                    <span className="text-amber-700">
                      Ninguna pieza de este embarque coincide con «{buscar.trim()}». Si la compraste, todavía no
                      está guardada en la caja.
                    </span>
                  ) : (
                    <span className="text-gray-500">
                      {conHits.reduce((s, g) => s + g.hits, 0)} coincidencia
                      {conHits.reduce((s, g) => s + g.hits, 0) === 1 ? '' : 's'} en {conHits.length}{' '}
                      {conHits.length === 1 ? 'ensamble' : 'ensambles'}.{' '}
                      <button type="button" onClick={() => setBuscar('')} className="text-brand-600 hover:underline">
                        Ver todos
                      </button>
                    </span>
                  )}
                </p>
              )}
            </div>
          )}

          {/* Selector de ensamble — la tanda de trabajo */}
          {resumen.length > 1 && (
            <div className="flex flex-wrap gap-2">
              {visibles.map(g => (
                <button
                  key={g.key}
                  type="button"
                  onClick={() => setActiveKey(g.key)}
                  aria-pressed={g.key === activo?.key}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                    g.key === activo?.key
                      ? 'bg-brand-600 text-white border-brand-600'
                      : g.faltan === 0
                        ? 'bg-green-50 text-green-700 border-green-200 hover:bg-green-100'
                        : 'bg-white text-gray-600 border-gray-300 hover:bg-gray-50'
                  }`}
                  title={g.subtitulo ?? undefined}
                >
                  {g.faltan === 0 ? '✓ ' : ''}{g.titulo}
                  <span className={`ml-1.5 ${g.key === activo?.key ? 'text-brand-100' : 'text-gray-500'}`}>
                    {g.faltan > 0 ? `${g.faltan}/${g.piezas.length}` : g.piezas.length}
                  </span>
                </button>
              ))}
            </div>
          )}

          <p role="status" className="sr-only">{copied ? 'Copiado' : ''}</p>
          {copyError && (
            <p role="alert" className="text-sm text-red-600">No se pudo copiar: seleccioná el texto y copialo a mano (Ctrl+C).</p>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Lista de piezas del ensamble activo */}
            <div className="bg-gray-50 rounded-lg border border-gray-100 p-3">
              <div className="flex items-center justify-between mb-2 gap-2">
                <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wide truncate">
                  {activo.titulo}
                  <span className="ml-2 font-normal normal-case text-gray-500">
                    {piezasVisibles.length} {piezasVisibles.length === 1 ? 'pieza' : 'piezas'}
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
                    solo faltantes
                  </label>
                  <button type="button" onClick={() => copy(listJson, 'list')} className="-my-1 px-2 py-1 rounded text-xs text-brand-600 hover:underline hover:bg-brand-50">
                    {copied === 'list' ? '¡Copiado!' : 'Copiar'}
                  </button>
                </div>
              </div>
              {medidasAMano > 0 && (
                <p className="text-xs text-green-700 mb-2">
                  ✓ {medidasAMano} {medidasAMano === 1 ? 'pieza pesada y medida' : 'piezas pesadas y medidas'} a mano: no se
                  le{medidasAMano === 1 ? '' : 's'} pasa a la IA.
                </p>
              )}
              {piezasVisibles.length === 0 ? (
                <p className="text-xs text-gray-500 py-2">
                  {medidasAMano === (activo?.piezas.length ?? 0)
                    ? 'Todo este grupo está pesado y medido a mano.'
                    : <>Este grupo ya está completo. Destildá &quot;solo faltantes&quot; para recargar medidas igual.</>}
                </p>
              ) : (
                <pre className="text-xs text-gray-600 whitespace-pre-wrap bg-white rounded-lg p-3 max-h-64 overflow-auto font-mono">{listJson}</pre>
              )}
            </div>

            {/* Prompt */}
            <div className="bg-gray-50 rounded-lg border border-gray-100 p-3">
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Prompt para la IA</h3>
                <button type="button" onClick={() => copy(MEASURES_PROMPT, 'prompt')} className="-my-1 px-2 py-1 rounded text-xs text-brand-600 hover:underline hover:bg-brand-50">
                  {copied === 'prompt' ? '¡Copiado!' : 'Copiar'}
                </button>
              </div>
              <pre className="text-xs text-gray-600 whitespace-pre-wrap bg-white rounded-lg p-3 max-h-64 overflow-auto">{MEASURES_PROMPT}</pre>
            </div>
          </div>

          {/* Pegar la respuesta */}
          <form action={formAction} className="space-y-3">
            {ensambleId != null && <input type="hidden" name="ensambleId" value={ensambleId} />}
            {revalidate && <input type="hidden" name="revalidate" value={revalidate} />}
            <label htmlFor={`${idBase}-json`} className="block text-sm font-medium text-gray-700">Pegá la respuesta de la IA</label>
            <p className="text-xs text-gray-500 -mt-1">
              Podés pegar la respuesta completa (razonamiento + fuentes + JSON); se extrae el bloque{' '}
              <span className="font-mono">json</span> solo. Las piezas se buscan por{' '}
              <span className="font-mono">bajajCode</span> o <span className="font-mono">id</span>, así que no importa
              de qué ensamble vengan.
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
            <div role="status" className={`rounded-lg border p-3 ${state.ok ? 'bg-green-50 border-green-200' : 'bg-yellow-50 border-yellow-200'}`}>
              <p className={`text-sm font-medium ${state.ok ? 'text-green-800' : 'text-yellow-800'}`}>{state.message}</p>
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
                      <span><span className="font-medium">{err.name}</span> — {err.message}</span>
                    </li>
                  ))}
                </ul>
              )}
              {/* Avisos: se guardaron igual. Son para mirar, no necesariamente para
                  corregir — un plástico hueco grande dispara el de densidad baja y está
                  bien. Van debajo de los errores porque no bloquean nada. */}
              {state.warnings.length > 0 && (
                <ul className="mt-2 space-y-1 text-sm text-gray-600 border-t border-yellow-200 pt-2">
                  {state.warnings.map((w, i) => (
                    <li key={i} className="flex gap-2">
                      <span className="text-amber-500 shrink-0">⚠</span>
                      <span><span className="font-medium">{w.name}</span> — {w.message}</span>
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