'use client'

import { useState, useRef, useTransition } from 'react'
import type { ActionResult } from '@/lib/action-result'
import CampoFecha from '@/components/CampoFecha'
import { cobraEnBolivares } from '@/lib/pagos'
import MontoBs from '@/components/MontoBs'

interface Props {
  action: (formData: FormData) => Promise<ActionResult>
  methods: readonly string[]
  /**
   * Monto a proponer según el método: al aprobar, el 50% del total; al editar, lo cobrado.
   * En un pedido a dólar BCV lo cobrado en Bs se escribe en dólares BCV (`bs`) y lo cobrado
   * en divisas en dólares reales (`divisas`); en uno en dólares reales son iguales.
   */
  montos: { bs: number; divisas: number }
  modoBcv: boolean
  /** Tasa con la que se anotan los Bs de un cobro en bolívares. */
  tasaBs: { valor: number; etiqueta: string }
  initialMethod?: string | null
  initialDate?: string | null
  mode?: 'aprobar' | 'editar'
  /** Texto y clases del botón que abre el formulario (por defecto, los de siempre). */
  etiqueta?: React.ReactNode
  claseBoton?: string
}

const money = (n: number) => n.toFixed(2)

export default function AprobarPedidoForm({
  action,
  methods,
  montos,
  modoBcv,
  tasaBs,
  initialMethod = null,
  initialDate = null,
  mode = 'aprobar',
  etiqueta,
  claseBoton,
}: Props) {
  const [open, setOpen] = useState(false)
  const [isPending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)
  const enVuelo = useRef(false)
  const formRef = useRef<HTMLFormElement>(null)

  const [metodo, setMetodo] = useState(initialMethod ?? methods[0])
  const enBs = cobraEnBolivares(metodo)
  const propuesto = enBs ? montos.bs : montos.divisas
  // Mientras no se toque, el monto sigue al método: si no, el 50% en dólares BCV quedaba
  // escrito al pasar a "Efectivo USD" y se guardaba como divisas.
  const [monto, setMonto] = useState<string | null>(null)
  const unidad = !modoBcv ? 'USD' : enBs ? 'USD a tasa BCV' : 'USD en divisas'

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (enVuelo.current) return
    const fd = new FormData(e.currentTarget)
    enVuelo.current = true
    setError(null)
    startTransition(async () => {
      try {
        const r = await action(fd)
        // Solo se cierra si se guardó: un rechazo (p. ej. dejar vacío el adelanto de un
        // pedido que ya cobró) tiene que quedar a la vista, no desaparecer con el modal.
        if (r.ok) setOpen(false)
        else setError(r.error)
      } catch {
        setError('No se pudo guardar. Revisá tu conexión y probá de nuevo.')
      } finally {
        enVuelo.current = false
      }
    })
  }

  const triggerLabel = mode === 'aprobar' ? 'Confirmar pedido' : 'Editar adelanto'
  const triggerCls =
    mode === 'aprobar'
      ? 'bg-green-600 text-white hover:bg-green-700'
      : 'border border-gray-300 text-gray-700 hover:bg-gray-50'

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={claseBoton ?? `px-4 py-1.5 rounded-lg text-sm font-medium transition-colors ${triggerCls}`}
      >
        {etiqueta ?? triggerLabel}
      </button>
    )
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-4 overflow-y-auto"
      onClick={() => setOpen(false)}
    >
      <form
        ref={formRef}
        onSubmit={handleSubmit}
        onClick={e => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={mode === 'aprobar' ? 'Registrar adelanto y confirmar' : 'Editar adelanto'}
        className="mt-24 w-80 bg-white rounded-xl shadow-xl border border-gray-200 p-4 space-y-3 text-left"
      >
        <p className="text-sm font-semibold text-gray-900">
          {mode === 'aprobar' ? 'Registrar adelanto y confirmar' : 'Editar adelanto'}
        </p>

        <div>
          {enBs ? (
            <MontoBs
              key="bs"
              etiqueta="Adelanto recibido en Bs"
              tasaSugerida={tasaBs.valor}
              etiquetaTasa={tasaBs.etiqueta}
              sugerido={propuesto}
              inicial
              unidad={modoBcv ? 'USD a tasa BCV' : 'USD'}
            />
          ) : (
            <>
              <label className="block text-xs font-medium text-gray-600 mb-1">Adelanto recibido ({unidad})</label>
              <div className="flex items-center">
                <span className="text-sm text-gray-500 mr-1">$</span>
                <input
                  type="number"
                  name="depositUsd"
                  min={0}
                  step="0.01"
                  value={monto ?? money(propuesto)}
                  onChange={e => setMonto(e.target.value)}
                  className="w-full border border-gray-300 rounded-lg px-3 py-1.5 text-sm font-mono focus:ring-2 focus:ring-brand-500 focus:border-brand-500"
                />
              </div>
            </>
          )}
          {mode === 'aprobar' && (
            <p className="text-[11px] text-gray-500 mt-1">
              Sugerido: 50% del total (${money(propuesto)}{modoBcv && (enBs ? ' a tasa BCV' : ' en divisas')}). Editable.
            </p>
          )}
          {modoBcv && (
            <p className="text-[11px] text-gray-500 mt-1">
              {enBs
                ? 'Los Bs que entraron y la tasa BCV de ese día. Se guarda su valor en divisas.'
                : 'Los dólares que entraron: el descuento por divisas ya está aplicado.'}
            </p>
          )}
        </div>

        <label className="block">
          <span className="block text-xs font-medium text-gray-600 mb-1">Método de pago</span>
          <select
            name="paymentMethod"
            value={metodo}
            onChange={e => setMetodo(e.target.value)}
            required
            className="w-full border border-gray-300 rounded-lg px-3 py-1.5 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500"
          >
            {methods.map(m => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
        </label>

        <label className="block">
          <span className="block text-xs font-medium text-gray-600 mb-1">Fecha</span>
          <CampoFecha
            name="depositAt"
            defaultValue={initialDate ?? undefined}
            className="w-full border border-gray-300 rounded-lg px-3 py-1.5 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500"
          />
        </label>

        {error && (
          <p role="alert" className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
            {error}
          </p>
        )}

        <div className="flex items-center gap-2 pt-1">
          <button
            type="submit"
            disabled={isPending}
            className="flex-1 bg-green-600 text-white px-3 py-1.5 rounded-lg text-sm font-medium hover:bg-green-700 disabled:opacity-40 transition-colors"
          >
            {isPending ? 'Guardando…' : mode === 'aprobar' ? 'Confirmar' : 'Guardar'}
          </button>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="px-3 py-1.5 rounded-lg text-sm text-gray-500 hover:bg-gray-50"
          >
            Cancelar
          </button>
        </div>
      </form>
    </div>
  )
}
