'use client'

import { useId, useState } from 'react'
import VisorEnsamble from './VisorEnsamble'
import type { ReferenciaLamina } from '@/lib/despieces-n160'
import { laminaOriginalDe } from '@/lib/originales-despiece'
import { pendienteDeCotejo, referenciasDelModelo } from '@/lib/orden-despiece'

export function ReferenciaPieza({ referencias, codigo, modelo }: {
  referencias: ReferenciaLamina[]
  codigo: string | null
  modelo?: string
}) {
  const refs = referenciasDelModelo(referencias, modelo)
  const primera = refs[0]
  if (!primera) return <span className="font-mono text-xs text-slate-600">{codigo ?? '—'}</span>
  const posiciones = [...new Set(refs.map(ref => ref.posicion))]
  const pendiente = pendienteDeCotejo(refs)
  return (
    <span className="inline-flex max-w-full flex-wrap items-center gap-x-2 gap-y-1">
      <span
        className="inline-flex min-w-6 justify-center rounded border border-slate-200 bg-slate-50 px-1.5 font-mono text-xs font-semibold text-slate-800"
        title={refs.map(ref => `${ref.documento ?? ref.fuente}, pág. ${ref.pagina}, posición ${ref.posicion}`).join(' · ')}
      >
        {posiciones.join(' / ')}
      </span>
      <span className="font-mono text-xs font-semibold text-slate-800">{primera.codigo}</span>
      {codigo && codigo !== primera.codigo && <span className="font-mono text-[11px] text-slate-500" title="Código de la ficha de inventario">{codigo}</span>}
      {pendiente && <span className="text-xs font-medium text-amber-800">Código por cotejar</span>}
    </span>
  )
}

interface FilaLamina {
  id: number
  referencias: ReferenciaLamina[]
}

export default function DespieceManual({ titulo, filas, modelo, imagen, ancla, pendientes = [] }: {
  titulo: string
  filas: FilaLamina[]
  modelo?: string
  imagen?: string | null
  ancla: string
  pendientes?: string[]
}) {
  const name = useId()
  const [paginaElegida, setPaginaElegida] = useState('')
  const [verOriginal, setVerOriginal] = useState(false)
  const laminas = new Map<string, { referencia: ReferenciaLamina; posiciones: Map<string, Map<number, string>> }>()
  for (const fila of filas) {
    for (const ref of referenciasDelModelo(fila.referencias, modelo)) {
      if (!ref.url) continue
      const lamina = laminas.get(ref.url) ?? { referencia: ref, posiciones: new Map<string, Map<number, string>>() }
      const piezas = lamina.posiciones.get(ref.posicion) ?? new Map<number, string>()
      if (!piezas.has(fila.id)) piezas.set(fila.id, ref.codigo)
      lamina.posiciones.set(ref.posicion, piezas)
      laminas.set(ref.url, lamina)
    }
  }
  const disponibles = [...laminas.entries()].sort((a, b) =>
    a[1].referencia.fuente.localeCompare(b[1].referencia.fuente) || a[1].referencia.pagina - b[1].referencia.pagina)
  const seleccion = laminas.get(paginaElegida) ?? disponibles.find(([url]) => url === imagen)?.[1] ?? disponibles[0]?.[1]
  const src = seleccion?.referencia.url ?? imagen
  const originalSrc = seleccion?.referencia.urlOriginal ?? laminaOriginalDe(src)
  const tieneOriginal = Boolean(src && originalSrc && originalSrc !== src)
  const srcVisible = verOriginal && tieneOriginal && originalSrc ? originalSrc : src
  const tablaHref = seleccion?.referencia.tablaUrl ?? (src ? (src.includes('/ba020-') ? src : src.replace(/\.webp$/, '-tabla.webp')) : null)

  if (!src && pendientes.length === 0) return null
  return (
    <section aria-label="Lámina del manual" className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">Despiece</h2>
          {seleccion && <p className="mt-0.5 text-xs text-slate-600">{seleccion.referencia.fuente} · pág. {seleccion.referencia.pagina}</p>}
        </div>
        <div className="flex max-w-full flex-wrap items-center gap-2">
        {disponibles.length > 1 && (
          <>
            <label htmlFor={name} className="sr-only">Página del manual</label>
            <select id={name} value={seleccion?.referencia.url ?? ''} onChange={e => setPaginaElegida(e.target.value)} className="max-w-full rounded-md border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-800">
              {disponibles.map(([url, { referencia: ref }]) => <option key={url} value={url}>{ref.fuente} · pág. {ref.pagina}</option>)}
            </select>
          </>
        )}
        {tieneOriginal && (
          <div
            role="group"
            aria-label="Versión de la lámina"
            className="inline-flex rounded-md border border-slate-200 bg-slate-100 p-0.5 text-xs"
          >
            <button
              type="button"
              aria-pressed={!verOriginal}
              onClick={() => setVerOriginal(false)}
              className={`rounded-[5px] px-2.5 py-1 transition-colors ${
                !verOriginal
                  ? 'bg-slate-900 font-semibold text-white shadow-xs'
                  : 'font-medium text-slate-600 hover:text-slate-900'
              }`}
            >
              Redibujo
            </button>
            <button
              type="button"
              aria-pressed={verOriginal}
              onClick={() => setVerOriginal(true)}
              className={`rounded-[5px] px-2.5 py-1 transition-colors ${
                verOriginal
                  ? 'bg-slate-900 font-semibold text-white shadow-xs'
                  : 'font-medium text-slate-600 hover:text-slate-900'
              }`}
            >
              Original
            </button>
          </div>
        )}
        {seleccion && tablaHref && <a className="rounded-md border border-slate-200 px-2 py-1.5 text-xs font-medium text-brand-800 hover:border-brand-300 hover:bg-brand-50" target="_blank" rel="noreferrer" href={tablaHref}>Tabla original <span aria-hidden="true">↗</span></a>}
        </div>
      </div>
      {srcVisible && (
        <div className="px-3 pt-3">
          <VisorEnsamble
            key={src ?? 'lamina'}
            src={srcVisible}
            nameEs={titulo}
            verOriginal={verOriginal}
            onToggleOriginal={tieneOriginal ? setVerOriginal : undefined}
          />
        </div>
      )}
      {seleccion && (
        <div className="flex flex-wrap gap-1.5 border-t border-slate-100 px-4 py-3" aria-label="Ir a una posición en la lista">
          {[...seleccion.posiciones.entries()]
            .sort(([a], [b]) => a.localeCompare(b, 'es', { numeric: true }))
            .flatMap(([pos, piezas]) => [...piezas].map(([id, codigo]) => (
              <button
                key={`${pos}-${id}`}
                type="button"
                aria-label={`Ver posición ${pos}${piezas.size > 1 ? `, ${codigo}` : ''}`}
                className="min-h-7 min-w-7 rounded-md border border-slate-200 bg-slate-50 px-1.5 font-mono text-xs font-medium text-slate-700 hover:border-brand-400 hover:bg-brand-50 focus-visible:outline-2 focus-visible:outline-brand-600"
                onClick={() => {
                  const fila = document.getElementById(`${ancla}-${id}`)
                  fila?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
                  const control = fila?.querySelector<HTMLElement>('input[type="checkbox"]:not(:disabled)')
                  const destino = control ?? fila
                  destino?.focus({ preventScroll: true })
                }}
              >
                {pos}{piezas.size > 1 && ` · ${codigo}`}
              </button>
            )))}
        </div>
      )}
      {pendientes.length > 0 && (
        <details className="border-t border-amber-100 bg-amber-50 px-4 py-3 text-xs text-amber-950">
          <summary className="cursor-pointer font-medium">Referencias pendientes de aplicación</summary>
          <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 font-mono">
            {pendientes.map(codigo => <li key={codigo}>{codigo}</li>)}
          </ul>
        </details>
      )}
    </section>
  )
}
