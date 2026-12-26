'use client'

import { useState, useEffect } from 'react'
import { buscarPiezas } from '@/app/(pages)/ensambles/component-actions'
import PendingButton from '@/components/PendingButton'
import FormConResultado from '@/components/FormConResultado'
import type { ActionResult } from '@/lib/action-result'

interface Product {
  id: number
  nameEs: string
  bajajCode: string | null
}

interface Props {
  ensambleId: number
  existingGroups: string[]
  action: (ensambleId: number, formData: FormData) => Promise<ActionResult>
}

export default function AddComponentForm({ ensambleId, existingGroups, action }: Props) {
  const [search, setSearch] = useState('')
  const [found, setFound] = useState<Product[]>([])
  // Término de la última búsqueda que volvió (para decir "no hay" solo cuando ya respondió).
  const [buscado, setBuscado] = useState('')
  const [errorBusqueda, setErrorBusqueda] = useState(false)
  const q = search.trim()
  // Con el término corto no hay resultados: se deriva al renderizar en vez de vaciar el
  // estado desde el efecto.
  const filtered = q.length < 2 ? [] : found

  // Búsqueda contra la DB (debounce 250ms); no se cargan todos los productos.
  useEffect(() => {
    if (q.length < 2) return
    let cancelled = false
    const t = setTimeout(async () => {
      try {
        const rows = await buscarPiezas(q)
        if (!cancelled) { setFound(rows); setBuscado(q); setErrorBusqueda(false) }
      } catch {
        if (!cancelled) setErrorBusqueda(true)
      }
    }, 250)
    return () => { cancelled = true; clearTimeout(t) }
  }, [q])

  const bound = action.bind(null, ensambleId)

  return (
    <FormConResultado action={bound} className="bg-gray-50 rounded-lg border border-gray-200 p-4 space-y-3">
      <p className="text-sm font-medium text-gray-700">Agregar componente</p>

      <div>
        <input
          type="search"
          aria-label="Buscar pieza"
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="Buscar pieza por nombre o código (2+ letras)..."
          className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500 mb-1"
        />
        <select
          name="productId"
          aria-label="Pieza"
          required
          className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500"
        >
          <option value="">Seleccionar pieza...</option>
          {filtered.map(p => (
            <option key={p.id} value={p.id}>
              {p.bajajCode ? `[${p.bajajCode}] ` : ''}{p.nameEs}
            </option>
          ))}
        </select>
        <p role="status" className="text-xs text-gray-500 mt-1">
          {errorBusqueda
            ? <span className="text-red-600">No se pudo buscar. Probá de nuevo.</span>
            : q.length >= 2 && buscado === q && found.length === 0 ? `Ninguna pieza coincide con "${q}".` : ''}
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <label className="block">
          <span className="block text-xs font-medium text-gray-600 mb-1">Grupo</span>
          <input
            name="groupName"
            list="existing-groups"
            placeholder="Ej: Fasteners, Spring..."
            className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500"
          />
          <datalist id="existing-groups">
            {existingGroups.map(g => <option key={g} value={g} />)}
          </datalist>
        </label>
        <label className="block">
          <span className="block text-xs font-medium text-gray-600 mb-1">Cantidad</span>
          <input
            name="quantity"
            type="number"
            min="1"
            defaultValue="1"
            className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500"
          />
        </label>
      </div>

      <PendingButton
        className="w-full bg-brand-600 text-white px-4 py-2 rounded-lg text-sm font-medium hover:bg-brand-700 transition-colors"
      >
        + Agregar
      </PendingButton>
    </FormConResultado>
  )
}
