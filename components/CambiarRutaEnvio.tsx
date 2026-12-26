'use client'

import { useState } from 'react'
import PendingButton from '@/components/PendingButton'
import { useEnviarAccion } from '@/components/useEnviarAccion'
import type { ActionResult } from '@/lib/action-result'
import { RUTAS_CAJA, type RutaCajaKey } from '@/lib/reenvio'

// Cambia el tipo de envío (aéreo/express + Shoppre/por kilo) de una caja mientras no se haya
// comprado ninguna pieza (ver motivoRutaCajaFija y cambiarRutaEnvio).
export default function CambiarRutaEnvio({ actual, action }: {
  actual: RutaCajaKey
  action: (formData: FormData) => Promise<ActionResult>
}) {
  const [ruta, setRuta] = useState<RutaCajaKey>(actual)
  const { enviar, isPending, error, limpiarError } = useEnviarAccion(action, form => {
    form.closest('details')?.removeAttribute('open')
  })
  const sinCambios = ruta === actual

  return (
    <form onSubmit={enviar} className="space-y-1.5 border-b border-gray-100 pb-3">
      <label className="block">
        <span className="block text-xs font-medium text-gray-600 mb-1">Tipo de envío</span>
        <select
          name="ruta"
          value={ruta}
          onChange={e => { limpiarError(); setRuta(e.target.value as RutaCajaKey) }}
          className="w-full border border-gray-300 rounded-md px-2 py-1.5 text-xs bg-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500"
        >
          {RUTAS_CAJA.map(op => (
            <option key={op.key} value={op.key}>{op.label}</option>
          ))}
        </select>
      </label>
      <PendingButton
        disabled={sinCambios || isPending}
        pendingLabel="Cambiando…"
        className="w-full px-2.5 py-1.5 rounded-md bg-brand-600 text-white text-xs font-medium hover:bg-brand-700 disabled:opacity-40 transition-colors"
      >
        {isPending ? 'Cambiando…' : 'Cambiar tipo de envío'}
      </PendingButton>
      {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
    </form>
  )
}
