'use client'
import ModelPicker from '@/components/ModelPicker'
import FormConResultado from '@/components/FormConResultado'
import FichaProductoIA from '@/components/FichaProductoIA'
import PegarImagen from '@/components/PegarImagen'
import type { ActionResult } from '@/lib/action-result'

import Link from 'next/link'
import { useRef, useState } from 'react'
import { useFormStatus } from 'react-dom'
import { calcLanded, type ConfigMap } from '@/lib/calc'
import { formatModels, toModelIds } from '@/lib/modelo'
import { fechaMedido } from '@/lib/medido'
import CamposBaseMedida from './CamposBaseMedida'
import type { FichaProductoIA as Ficha } from '@/lib/producto-ia'
import { coincideNombre, nombreInterno } from '@/lib/nombres'

// Un ensamble al que se puede asignar la pieza. La moto va junto al nombre porque es lo único
// que distingue dos ensambles homónimos.
interface Group {
  id: number
  nameEs: string
  nameEn?: string | null
  compatibleModels: string
}

interface ProductFormValues {
  bajajCode?: string | null
  altSku?: string | null
  sourceUrl?: string | null
  imageUrl?: string | null
  nameEs?: string
  nameEn?: string | null
  etiquetas?: string | null
  description?: string | null
  notes?: string | null
  models?: readonly string[]
  weightGrams?: number | null
  dimL?: number | null
  dimA?: number | null
  dimH?: number | null
  medidaBase?: string | null
  priceInr?: number | null
  landedCostUsd?: number | null
  margin?: number | null
  price?: number | string
  priceLocked?: boolean
  stock?: number
  /** Product.medidoAt en ISO: peso y medidas tomados a mano. */
  medidoAt?: string | null
}

interface Props {
  action: (formData: FormData) => Promise<ActionResult>
  groups?: Group[]
  defaultValues?: ProductFormValues
  submitLabel: string
  cfg?: ConfigMap
}

// El submit va deshabilitado mientras la accion corre. Sin esto cada click repetido
// —la accion tarda: recalcula el landed contra la config y despues escribe— mandaba
// otro POST, y como `bajajCode` no es unico la DB creaba un producto por click.
function SubmitButton({ label }: { label: string }) {
  const { pending } = useFormStatus()
  return (
    <button
      type="submit"
      disabled={pending}
      className="px-4 py-2 text-sm bg-brand-600 text-white rounded-lg hover:bg-brand-700 transition-colors font-medium disabled:opacity-50 disabled:cursor-not-allowed"
    >
      {pending ? 'Guardando...' : label}
    </button>
  )
}

export default function ProductForm({ action, groups = [], defaultValues: d = {}, submitLabel, cfg = {} }: Props) {
  const priceInrRef = useRef<HTMLInputElement>(null)
  const weightRef   = useRef<HTMLInputElement>(null)
  const dimLRef     = useRef<HTMLInputElement>(null)
  const dimARef     = useRef<HTMLInputElement>(null)
  const dimHRef     = useRef<HTMLInputElement>(null)
  const landedRef   = useRef<HTMLInputElement>(null)
  const marginRef   = useRef<HTMLInputElement>(null)
  const priceRef    = useRef<HTMLInputElement>(null)
  const lockRef     = useRef<HTMLInputElement>(null)
  const [groupSearch, setGroupSearch] = useState('')
  const rootRef = useRef<HTMLDivElement>(null)
  // Las motos se pueden llenar desde la IA, así que dejan de ser defaultValue puro: el
  // selector se remonta con la lista nueva (`pickerKey`).
  const [models, setModels] = useState<readonly string[]>(d.models ?? [])
  const [pickerKey, setPickerKey] = useState(0)

  // El resto de los campos son no controlados: se escriben directo en el DOM, igual que
  // hacen los recálculos de costo con sus refs.
  function campo(name: string) {
    return rootRef.current?.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name="${name}"]`) ?? null
  }

  function aplicarFicha(f: Ficha): { llenados: string[]; avisos: string[] } {
    const llenados: string[] = []
    const avisos: string[] = []
    const poner = (name: string, v: string | number | null, etiqueta: string) => {
      const el = campo(name)
      if (v == null || !el) return
      el.value = String(v)
      llenados.push(etiqueta)
    }
    poner('bajajCode', f.sku, 'código')
    poner('nameEs', f.nameEs, 'nombre')
    poner('nameEn', f.nameEn, 'nombre en inglés')
    poner('description', f.description, 'descripción')
    if (f.models) {
      setModels(f.models)
      setPickerKey(k => k + 1)
      llenados.push(f.models.length ? 'motos' : 'motos (universal: ninguna marcada)')
    }
    poner('priceInr', f.priceInr, 'precio ₹')
    if (f.weightGrams != null) {
      // Lo pesado a mano no lo pisa una estimación (misma regla que applyMeasures).
      if ((campo('medido') as HTMLInputElement | null)?.checked) {
        avisos.push('Peso y medidas no se tocaron: está tildado "Pesada y medida a mano".')
      } else {
        poner('weightGrams', f.weightGrams, 'peso')
        poner('dimL', f.dimL, 'medidas')
        poner('dimA', f.dimA, 'medidas')
        poner('dimH', f.dimH, 'medidas')
        // La IA estima una unidad con su empaque (lib/prompts.ts).
        const base = rootRef.current?.querySelector<HTMLSelectElement>('[name="medidaBase"]')
        if (base) base.value = 'empaque'
      }
    }
    recalcFromCost()
    return { llenados: [...new Set(llenados)], avisos }
  }

  // Costo landed calculado en vivo desde INR + peso + dims + config (mismo
  // cálculo que el catálogo). Devuelve null si falta INR o peso.
  function computeLanded(): number | null {
    const num = (r: React.RefObject<HTMLInputElement | null>) => {
      const v = parseFloat(r.current?.value ?? '')
      return isNaN(v) ? null : v
    }
    const b = calcLanded({
      priceInr:    num(priceInrRef),
      weightGrams: num(weightRef),
      dimL:        num(dimLRef),
      dimA:        num(dimARef),
      dimH:        num(dimHRef),
      margin:      null,
    }, cfg)
    return b ? b.landedCostUsd : null
  }

  // Cambió un insumo de costo (INR/peso/dims): recalcula landed y, con el
  // margen vigente, deriva el precio.
  function recalcFromCost() {
    const landed = computeLanded()
    if (landedRef.current) landedRef.current.value = landed != null ? landed.toFixed(2) : ''
    const margin = parseFloat(marginRef.current?.value ?? '')
    if (landed != null && !isNaN(margin) && margin < 100 && priceRef.current) {
      priceRef.current.value = (landed / (1 - margin / 100)).toFixed(2)
    }
  }

  // Cambió el margen → recalcula el precio.
  function recalcFromMargin() {
    const landed = parseFloat(landedRef.current?.value ?? '')
    const margin = parseFloat(marginRef.current?.value ?? '')
    if (!isNaN(landed) && !isNaN(margin) && margin < 100 && priceRef.current) {
      priceRef.current.value = (landed / (1 - margin / 100)).toFixed(2)
    }
  }

  // Cambió el precio manualmente → recalcula el margen y lo marca como fijo.
  function recalcFromPrice() {
    if (lockRef.current) lockRef.current.checked = true
    const landed = parseFloat(landedRef.current?.value ?? '')
    const price  = parseFloat(priceRef.current?.value ?? '')
    if (!isNaN(landed) && !isNaN(price) && price > 0 && marginRef.current) {
      // Margen con precisión suficiente para que el precio fijo cuadre al recalcular.
      marginRef.current.value = String(+((1 - landed / price) * 100).toFixed(4))
    }
  }

  const filteredGroups = groupSearch.length > 0
    ? groups.filter(g =>
        coincideNombre(g, groupSearch) ||
        g.compatibleModels.toLowerCase().includes(groupSearch.toLowerCase())
      )
    : groups

  return (
    <div ref={rootRef}>
    <FormConResultado action={action} className="bg-white rounded-xl shadow-sm border border-gray-100 p-6 space-y-6">

      <FichaProductoIA aplicar={aplicarFicha} />

      {/* Identificación */}
      <section>
        <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide mb-3">Identificación</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <label className="block">
            <span className="block text-sm font-medium text-gray-700 mb-1">Nombre (español · Venezuela) <span className="text-red-600">*</span></span>
            <input name="nameEs" required defaultValue={d.nameEs ?? ''} placeholder="Ej: Estopera de barra delantera"
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500" />
            <p className="text-xs text-gray-500 mt-1">Nombre principal en presupuestos, PDF y publicaciones (ML/FB)</p>
          </label>
          <label className="block">
            <span className="block text-sm font-medium text-gray-700 mb-1">Nombre (inglés)</span>
            <input name="nameEn" defaultValue={d.nameEn ?? ''} placeholder="Ej: Oil Seal Fork"
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500" />
            <p className="text-xs text-gray-500 mt-1">Referencia interna / catálogo Bajaj</p>
          </label>
          <label className="sm:col-span-2 block">
            <span className="block text-sm font-medium text-gray-700 mb-1">Etiquetas / otros nombres en español</span>
            <input name="etiquetas" defaultValue={d.etiquetas ?? ''} placeholder="Ej: Retén de horquilla delantera, Sello de aceite de barra, Retén telescópico"
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500" />
            <p className="text-xs text-gray-500 mt-1">Nombre universal primero y sinónimos separados por comas; se usan en búsquedas y publicaciones</p>
          </label>
          <label className="block">
            <span className="block text-sm font-medium text-gray-700 mb-1">Código Bajaj / SKU</span>
            <input name="bajajCode" defaultValue={d.bajajCode ?? ''} placeholder="Ej: JR161036 o AMZD4002"
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm font-mono focus:ring-2 focus:ring-brand-500 focus:border-brand-500" />
            <p className="text-xs text-gray-500 mt-1">Código OEM Bajaj (ej. JR161036) o SKU interno (ej. AMZD4002 para accesorio Amazon)</p>
          </label>
          <label className="block">
            <span className="block text-sm font-medium text-gray-700 mb-1">Código alterno</span>
            <input name="altSku" defaultValue={d.altSku ?? ''} placeholder="Ej: JR233069"
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm font-mono focus:ring-2 focus:ring-brand-500 focus:border-brand-500" />
            <p className="text-xs text-gray-500 mt-1">El otro número con que la cotiza algún proveedor; se busca por los dos</p>
          </label>
          <div role="group" aria-labelledby="pf-motos" className="sm:col-span-2">
            <p id="pf-motos" className="block text-sm font-medium text-gray-700 mb-1">Motos</p>
            <ModelPicker key={pickerKey} value={models} />
          </div>
          <label className="sm:col-span-2">
            <span className="block text-sm font-medium text-gray-700 mb-1">URL fuente</span>
            <input name="sourceUrl" type="url" defaultValue={d.sourceUrl ?? ''} placeholder="https://..."
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500" />
          </label>
          <div role="group" aria-labelledby="pf-foto" className="sm:col-span-2">
            <p id="pf-foto" className="block text-sm font-medium text-gray-700 mb-1">Foto</p>
            <PegarImagen inicial={d.imageUrl} />
          </div>
        </div>
      </section>

      {/* Asignar a grupo */}
      {groups.length > 0 && (
        <section>
          <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide mb-3">Asignar a un ensamble</h2>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="sm:col-span-2">
              <label htmlFor="pf-ensamble" className="block text-sm font-medium text-gray-700 mb-1">Ensamble padre</label>
              <input
                type="search"
                aria-label="Filtrar ensambles"
                value={groupSearch}
                onChange={e => setGroupSearch(e.target.value)}
                placeholder="Filtrar ensambles..."
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500 mb-1"
              />
              <select id="pf-ensamble" name="ensambleId"
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500">
                <option value="">Sin ensamble padre</option>
                {filteredGroups.map(g => (
                  <option key={g.id} value={g.id}>
                    {nombreInterno(g)} — {formatModels(toModelIds(g.compatibleModels))}
                  </option>
                ))}
              </select>
            </div>
            <label className="block">
              <span className="block text-sm font-medium text-gray-700 mb-1">Sub-grupo</span>
              <input name="parentGroupName" placeholder="Ej: Fasteners, Spring..."
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500" />
              <p className="text-xs text-gray-500 mt-1">El grupo dentro del ensamble</p>
            </label>
          </div>
        </section>
      )}

      {/* Descripción */}
      <section>
        <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide mb-3">Descripción</h2>
        <div className="space-y-3">
          <label className="block">
            <span className="block text-sm font-medium text-gray-700 mb-1">Descripción</span>
            <textarea name="description" rows={2} defaultValue={d.description ?? ''}
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500 resize-none" />
          </label>
          <label className="block">
            <span className="block text-sm font-medium text-gray-700 mb-1">Notas / variantes</span>
            <textarea name="notes" rows={2} defaultValue={d.notes ?? ''} placeholder="Variantes, observaciones..."
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500 resize-none" />
          </label>
        </div>
      </section>

      {/* Precios */}
      <section>
        <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide mb-3">Precios</h2>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          <label className="block">
            <span className="block text-sm font-medium text-gray-700 mb-1">Precio India (₹)</span>
            <input ref={priceInrRef} name="priceInr" type="number" min="0" step="1" defaultValue={d.priceInr ?? ''}
              onChange={recalcFromCost}
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500" />
          </label>
          <label className="block">
            <span className="block text-sm font-medium text-gray-700 mb-1">Costo landed (USD)</span>
            <input ref={landedRef} name="landedCostUsd" type="number" min="0" step="0.01" readOnly tabIndex={-1}
              defaultValue={d.landedCostUsd ?? ''}
              className="w-full border border-gray-200 bg-gray-50 text-gray-600 rounded-lg px-3 py-2 text-sm cursor-not-allowed" />
            <p className="text-xs text-gray-500 mt-1">Auto: INR + envío + seguro</p>
          </label>
          <label className="block">
            <span className="block text-sm font-medium text-gray-700 mb-1">Margen (%)</span>
            <input ref={marginRef} name="margin" type="number" min="0" max="99" step="any"
              defaultValue={d.margin != null ? +(d.margin * 100).toFixed(4) : ''} onChange={recalcFromMargin}
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500" />
          </label>
          <label className="block">
            <span className="block text-sm font-medium text-gray-700 mb-1">Precio venta (USD) <span className="text-red-600">*</span></span>
            <input ref={priceRef} name="price" type="number" min="0" step="0.01" required
              defaultValue={d.price != null ? parseFloat(d.price.toString()) : ''} onChange={recalcFromPrice}
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500" />
          </label>
        </div>
        <label className="flex items-center gap-2 mt-3 cursor-pointer">
          <input ref={lockRef} type="checkbox" name="priceLocked" value="true" defaultChecked={d.priceLocked ?? false}
            className="w-4 h-4 rounded border-gray-300 text-brand-600 accent-brand-600 focus:ring-brand-500" />
          <span className="text-xs text-gray-600">
            Precio fijo — no recalcular al cargar medidas/costos (el margen se ajusta solo)
          </span>
        </label>
        <p className="text-xs text-gray-500 mt-2">
          El precio se calcula solo desde el costo y el margen. Podés sobrescribir el margen o el precio y el otro se ajusta.
        </p>
      </section>

      {/* Físico */}
      <section>
        <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide mb-3">Medidas y stock</h2>
        {/* La convención va escrita acá porque este es uno de los dos lugares donde el dato
            se tipea a mano, sin la IA ni el prompt de por medio. */}
        <p className="text-xs text-gray-500 mb-3">
          Peso y medidas del <strong>bulto</strong>: la pieza con su caja o bolsa, como se despacha.
          Es lo que pesa el transportista — con la pieza pelada el flete siempre sale de menos.
        </p>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          <label className="block">
            <span className="block text-sm font-medium text-gray-700 mb-1">Peso del bulto (g)</span>
            <input ref={weightRef} name="weightGrams" type="number" min="0" step="0.1" defaultValue={d.weightGrams ?? ''}
              onChange={recalcFromCost}
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500" />
          </label>
          <label className="block">
            <span className="block text-sm font-medium text-gray-700 mb-1">Largo (cm)</span>
            <input ref={dimLRef} name="dimL" type="number" min="0" step="0.01" defaultValue={d.dimL ?? ''}
              onChange={recalcFromCost}
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500" />
          </label>
          <label className="block">
            <span className="block text-sm font-medium text-gray-700 mb-1">Ancho (cm)</span>
            <input ref={dimARef} name="dimA" type="number" min="0" step="0.01" defaultValue={d.dimA ?? ''}
              onChange={recalcFromCost}
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500" />
          </label>
          <label className="block">
            <span className="block text-sm font-medium text-gray-700 mb-1">Alto (cm)</span>
            <input ref={dimHRef} name="dimH" type="number" min="0" step="0.01" defaultValue={d.dimH ?? ''}
              onChange={recalcFromCost}
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500" />
          </label>
          {/* Pieza nueva: el stock con que nace. Editando: un ajuste + / − con su motivo, que queda
              en el kardex (lib/stock.ts); nunca el absoluto. */}
          {d.stock == null ? (
            <label className="block">
              <span className="block text-sm font-medium text-gray-700 mb-1">Stock inicial</span>
              <input name="stock" type="number" min="0" step="1" defaultValue={0}
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500" />
            </label>
          ) : (
            <label className="block">
              <span className="block text-sm font-medium text-gray-700 mb-1">Ajustar stock (hay {d.stock})</span>
              <input name="stockAjuste" type="number" step="1" placeholder="+3 o −2"
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500" />
            </label>
          )}
        </div>
        {d.stock != null && (
          <label className="block mt-3">
            <span className="block text-sm font-medium text-gray-700 mb-1">Motivo del ajuste</span>
            <input name="stockNota" type="text" placeholder="Obligatorio si ajustás: rota, conteo, regalo…"
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500" />
          </label>
        )}
        <label className="flex items-center gap-2 mt-3 cursor-pointer">
          <input type="checkbox" name="medido" value="true" defaultChecked={d.medidoAt != null}
            className="w-4 h-4 rounded border-gray-300 accent-green-600" />
          <span className="text-xs text-gray-600">
            Pesada y medida a mano
            {d.medidoAt
              ? <span className="text-gray-500"> — el {fechaMedido(d.medidoAt)}</span>
              : <span className="text-gray-500"> — sin tildar, peso y medidas son estimados</span>}
          </span>
        </label>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mt-3">
          <CamposBaseMedida base={d.medidaBase}
            labelClass="block text-sm font-medium text-gray-700 mb-1"
            inputClass="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500" />
        </div>
        <p className="text-xs text-gray-500 mt-1">
          Tildala cuando la pieza pasó por la balanza y la cinta. La carga de medidas con IA no pisa
          una pieza medida.
        </p>
      </section>

      <div className="flex justify-end gap-3 pt-2 border-t border-gray-100">
        <Link href="/products" className="px-4 py-2 text-sm text-gray-700 bg-gray-100 rounded-lg hover:bg-gray-200 transition-colors">
          Cancelar
        </Link>
        <SubmitButton label={submitLabel} />
      </div>
    </FormConResultado>
    </div>
  )
}
