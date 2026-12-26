'use client'

import Link from 'next/link'
import ModelPicker from '@/components/ModelPicker'
import FormConResultado from '@/components/FormConResultado'
import PendingButton from '@/components/PendingButton'
import type { ActionResult } from '@/lib/action-result'

interface Props {
  action: (formData: FormData) => Promise<ActionResult>
  submitLabel: string
  cancelHref: string
  defaultValues?: {
    nameEs?: string | null
    nameEn?: string | null
    sourceUrl?: string | null
    models?: readonly string[]
  }
}

// Un ensamble es identidad: nombre, moto y de dónde salió. Sin precio, medidas ni stock — eso
// vive en sus piezas (ver el modelo Ensamble). Por eso este formulario es tan corto.
export default function EnsambleForm({ action, submitLabel, cancelHref, defaultValues: d = {} }: Props) {
  return (
    <FormConResultado action={action} className="bg-white rounded-xl shadow-sm border border-gray-100 p-6 space-y-6">
      <section>
        <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide mb-3">Identificación</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <label className="block">
            <span className="block text-sm font-medium text-gray-700 mb-1">Nombre (español)</span>
            <input name="nameEs" defaultValue={d.nameEs ?? ''} placeholder="Ej: Freno trasero"
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500" />
            <p className="text-xs text-gray-500 mt-1">Opcional. Se usa en presupuestos; si falta, se muestra el nombre en inglés.</p>
          </label>
          <label className="block">
            <span className="block text-sm font-medium text-gray-700 mb-1">Nombre (inglés) <span className="text-red-600">*</span></span>
            <input name="nameEn" required defaultValue={d.nameEn ?? ''} placeholder="Ej: Rear Brake Assembly"
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500" />
            <p className="text-xs text-gray-500 mt-1">Obligatorio: el nombre del catálogo Bajaj / 99rpm</p>
          </label>
          <div role="group" aria-labelledby="ef-moto" aria-describedby="ef-moto-ayuda" className="sm:col-span-2">
            <p id="ef-moto" className="block text-sm font-medium text-gray-700 mb-1">Moto <span className="text-red-600">*</span></p>
            <ModelPicker value={d.models ?? []} />
            <p id="ef-moto-ayuda" className="text-xs text-gray-500 mt-1">
              Es lo que distingue dos ensambles con el mismo nombre. Casi siempre es una sola.
            </p>
          </div>
          <label className="sm:col-span-2">
            <span className="block text-sm font-medium text-gray-700 mb-1">URL fuente (99rpm)</span>
            <input name="sourceUrl" type="url" defaultValue={d.sourceUrl ?? ''} placeholder="https://..."
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500" />
          </label>
        </div>
      </section>

      <div className="flex justify-end gap-3 pt-2 border-t border-gray-100">
        <Link href={cancelHref} className="px-4 py-2 text-sm text-gray-700 bg-gray-100 rounded-lg hover:bg-gray-200 transition-colors">
          Cancelar
        </Link>
        <PendingButton
          pendingLabel="Guardando..."
          className="px-4 py-2 text-sm bg-brand-600 text-white rounded-lg hover:bg-brand-700 transition-colors font-medium disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {submitLabel}
        </PendingButton>
      </div>
    </FormConResultado>
  )
}
