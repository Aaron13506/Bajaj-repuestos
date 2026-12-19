'use client'

import { useState } from 'react'
import { leerFichaVentaIA, type FichaVentaIAValores } from '@/lib/ficha-venta-ia'
import { fichaVentaPrompt, type ContextoFichaVentaPrompt } from '@/lib/prompts'

// ─────────────────────────────────────────────────────────────────────────────
// "Redactar título y descripción con IA" dentro de FichaVentaPanel.
//
// Mismo flujo de 2 pasos que FichaProductoIA / MedidasIA / TraduccionesIA:
//  1) Copiar prompt (ya viene armado con los datos reales del producto, respetando si es
//     original Bajaj, accesorio o alternativo, sin filtrar SKUs internos).
//  2) Pegar la respuesta de la IA (JSON o texto plano) para llenar título, marca y
//     descripción base en el formulario sin guardar todavía.
// ─────────────────────────────────────────────────────────────────────────────

interface Props {
  contexto: ContextoFichaVentaPrompt
  /** Si el producto usa un SKU interno (ej. AMZD4002), avisa si la IA lo coló en la descripción. */
  skuInternoProhibido?: string | null
  aplicar: (valores: FichaVentaIAValores) => string[]
}

export default function FichaVentaIA({ contexto, skuInternoProhibido, aplicar }: Props) {
  const [respuesta, setRespuesta] = useState('')
  const [copiado, setCopiado] = useState(false)
  const [resultado, setResultado] = useState<{ error?: string; llenados?: string[]; avisos?: string[] } | null>(null)

  function copiar() {
    navigator.clipboard.writeText(fichaVentaPrompt(contexto)).then(() => {
      setCopiado(true)
      setTimeout(() => setCopiado(false), 1800)
    }).catch(() => {
      // Sin permiso de clipboard en contexto inseguro
    })
  }

  function llenar() {
    const r = leerFichaVentaIA(respuesta, { skuInternoProhibido })
    if (!r.ok) {
      setResultado({ error: r.error })
      return
    }
    const llenados = aplicar(r.ficha)
    setResultado({ llenados, avisos: r.avisos })
  }

  return (
    <details className="rounded-lg border border-violet-200 bg-violet-50/40">
      <summary className="cursor-pointer select-none px-4 py-2.5 text-xs font-semibold text-violet-900">
        Redactar título y descripción con IA (Caracas + métodos de pago + ficha básica)
      </summary>
      <div className="space-y-3 px-4 pb-4 pt-1">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <ol className="list-decimal space-y-0.5 pl-5 text-xs text-gray-600">
            <li>Copiá el prompt (ya lleva el nombre, tipo de producto, moto y código OEM si aplica) y pegalo en tu IA.</li>
            <li>Pegá abajo la respuesta (el bloque <code className="font-mono">```json</code> o el texto plano) y aplicá.</li>
            <li>Revisá la vista previa de ML/FB y guardá con el botón de abajo.</li>
          </ol>
          <button
            type="button"
            onClick={copiar}
            className="shrink-0 rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-violet-700"
          >
            {copiado ? '¡Prompt copiado!' : 'Copiar prompt'}
          </button>
        </div>

        <textarea
          value={respuesta}
          onChange={e => setRespuesta(e.target.value)}
          rows={5}
          aria-label="Respuesta de la IA para ficha de venta"
          placeholder="Pegá acá la respuesta de la IA (bloque ```json o texto plano de la descripción)…"
          className="w-full resize-y rounded-lg border border-gray-300 bg-white px-3 py-2 font-mono text-xs focus:border-violet-500 focus:ring-2 focus:ring-violet-500"
        />
        <div className="flex justify-end">
          <button
            type="button"
            onClick={llenar}
            disabled={!respuesta.trim()}
            className="rounded-lg border border-violet-300 bg-white px-3 py-1.5 text-xs font-medium text-violet-800 hover:bg-violet-50 disabled:opacity-50"
          >
            Aplicar a la ficha
          </button>
        </div>

        {resultado?.error && <p role="alert" className="text-xs text-red-600">{resultado.error}</p>}
        {resultado?.llenados && (
          <div role="status" className="space-y-1 text-xs">
            <p className="text-green-700">
              {resultado.llenados.length
                ? <>Llené: {resultado.llenados.join(', ')}. Revisá y guardá — todavía no se guardó nada.</>
                : 'La respuesta no traía campos para llenar.'}
            </p>
            {resultado.avisos && resultado.avisos.length > 0 && (
              <ul className="list-disc space-y-0.5 pl-5 text-amber-700">
                {resultado.avisos.map((a, i) => <li key={i}>{a}</li>)}
              </ul>
            )}
          </div>
        )}
      </div>
    </details>
  )
}
