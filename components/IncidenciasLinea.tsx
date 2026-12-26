'use client'

import Link from 'next/link'
import { useState } from 'react'
import { useEnviarAccion } from '@/components/useEnviarAccion'
import CamposDevolucion from '@/components/CamposDevolucion'
import { CamposNoVino } from '@/components/MarcarNoVino'
import type { ActionResult } from '@/lib/action-result'
import {
  RESOLUCION_LABELS, TIPO_AYUDA, TIPO_LABELS, admitePieza, perdidaSugerida, perdidaTrasDevolucion, sinEnviarDe, resolucionesPara, planReembolso,
  type OrigenIncidencia, type Resolucion, type TipoIncidencia,
} from '@/lib/incidencias'

// Los problemas de UNA línea de un pedido: los que están anotados (abiertos y resueltos) y los
// formularios para anotar uno nuevo o cerrar uno abierto. Ver lib/incidencias.ts para qué hace cada
// resolución con la plata — acá solo se ofrece, y el servidor lo vuelve a verificar todo.

export interface IncidenciaVista {
  id: number
  tipo: TipoIncidencia
  origen: OrigenIncidencia
  cantidad: number
  nota: string | null
  estado: 'abierta' | 'resuelta'
  resolucion: Resolucion | null
  perdidaUsd: number | null
  reposicionId: number | null
  creadaAt: string
  /** La pieza del conjunto que es el problema (null = la línea entera). */
  pieza: string | null
}

/** Una pieza del conjunto de la línea, para poder señalar cuál es la que falla. */
export interface PiezaVista {
  etiqueta: string
  /** Unidades por set. */
  quantity: number
}

interface Props {
  itemId: number
  /** Qué se puede anotar en la etapa en que está la línea (vacío si el pedido no admite incidencias). */
  tipos: TipoIncidencia[]
  /** Si la línea es un conjunto: sus piezas (casi nunca falta todo, falta un SKU). */
  piezas?: PiezaVista[]
  /** A dónde ir a editar el pedido (quitar la pieza que no hay cierra el problema). */
  editarHref?: string
  /** La línea, para proponer cifras al reembolsar. */
  linea: { quantity: number; salePrice: number; costRealUsd: number | null }
  /** Lo que vale el pedido entero y lo que tiene cobrado (reales), para saber cuánto le sobraría al cliente. */
  pedido: { totalReal: number; depositUsd: number }
  tasaSugerida: number
  /** Pedido de stock propio: no hay cliente (ni venta, ni devolución, ni reposición). */
  propio?: boolean
  /** Por dónde te puede devolver la plata el proveedor (al reembolsar algo que no mandó). */
  metodosProveedor?: readonly string[]
  incidencias: IncidenciaVista[]
  reportar: (itemId: number, formData: FormData) => Promise<ActionResult>
  resolver: (incidenciaId: number, formData: FormData) => Promise<ActionResult>
}

const cls = 'w-full border border-gray-300 rounded-lg px-2.5 py-1 text-xs focus:ring-2 focus:ring-brand-500 focus:border-brand-500'
const fecha = (iso: string) => new Date(iso).toLocaleDateString('es-VE', { day: '2-digit', month: 'short' })

function FormReportar({
  itemId, tipos, cantidadLinea, piezas, abiertas, reportar, cerrar,
}: { itemId: number; tipos: TipoIncidencia[]; cantidadLinea: number; piezas: PiezaVista[]; abiertas: IncidenciaVista[]; reportar: Props['reportar']; cerrar: () => void }) {
  const [tipo, setTipo] = useState<TipoIncidencia>(tipos[0])
  const [pieza, setPieza] = useState('')
  const porPieza = admitePieza(tipo) && piezas.length > 0
  const noVino = tipo === 'sin_enviar'
  const faltante = tipo === 'faltante'
  const piezasPorEtiqueta = new Map<string, number>()
  for (const p of piezas) {
    piezasPorEtiqueta.set(p.etiqueta, (piezasPorEtiqueta.get(p.etiqueta) ?? 0) + p.quantity)
  }
  const cantidadMaxima = (faltante ? piezasPorEtiqueta.get(pieza) ?? 1 : 1) * cantidadLinea
  const muestraCantidad = !noVino && (faltante || !porPieza || !pieza)
  const { enviar, isPending, error } = useEnviarAccion(fd => reportar(itemId, fd), cerrar)
  // "No la mandó" se anota SKU por SKU, con unidades (CamposNoVino), descontando lo ya anotado.
  const ya = sinEnviarDe(abiertas.map(i => ({ ...i, estado: 'abierta' })))
  const setsYa = Math.min(cantidadLinea, ya.lineaEntera)
  return (
    <form onSubmit={enviar} className="mt-1.5 p-2.5 bg-amber-50 border border-amber-200 rounded-lg space-y-2">
      <div className={muestraCantidad ? 'grid grid-cols-[1fr_5rem] gap-2' : ''}>
        <select name="tipo" value={tipo} onChange={e => {
          setTipo(e.target.value as TipoIncidencia)
          setPieza('')
        }} className={cls}>
          {tipos.map(t => <option key={t} value={t}>{TIPO_LABELS[t]}</option>)}
        </select>
        {muestraCantidad && (
          <input
            key={`${tipo}:${pieza}`}
            type="number" name="cantidad" min={1} max={cantidadMaxima} defaultValue={faltante ? 1 : cantidadLinea} required
            aria-label="Cuántas unidades" className={`${cls} text-center`}
          />
        )}
      </div>
      {noVino && (
        <CamposNoVino
          cantidad={cantidadLinea}
          yaAnotadasLinea={ya.lineaEntera}
          piezas={piezas.map(p => ({ etiqueta: p.etiqueta, quantity: p.quantity, yaAnotadas: p.quantity * setsYa + (ya.porPieza.get(p.etiqueta) ?? 0) }))}
        />
      )}
      {porPieza && !noVino && (
        <div>
          <label className="block text-[11px] font-medium text-amber-900 mb-0.5">¿Cuál pieza del conjunto?</label>
          <select name="pieza" value={pieza} onChange={e => setPieza(e.target.value)} required={faltante} className={cls}>
            {faltante && <option value="" disabled>Elegí qué faltó</option>}
            <option value={faltante ? '__conjunto__' : ''}>Todo el conjunto</option>
            {[...piezasPorEtiqueta].map(([etiqueta, quantity]) => <option key={etiqueta} value={etiqueta}>{quantity}× {etiqueta}</option>)}
          </select>
          {pieza && tipo === 'no_disponible' && <p className="text-[10px] text-amber-700 mt-0.5">Las demás piezas siguen su curso: al editar el pedido quitás solo esta.</p>}
        </div>
      )}
      <p className="text-[11px] text-amber-800">{TIPO_AYUDA[tipo]}</p>
      <input type="text" name="nota" placeholder="Nota (opcional)" className={cls} />
      {error && <p role="alert" className="text-[11px] text-red-600">{error}</p>}
      <div className="flex gap-2">
        <button type="submit" disabled={isPending} className="px-2.5 py-1 rounded-lg text-xs font-medium bg-amber-600 text-white hover:bg-amber-700 disabled:opacity-40">
          {isPending ? 'Guardando…' : 'Anotar problema'}
        </button>
        <button type="button" onClick={cerrar} className="px-2 py-1 text-xs text-gray-500 hover:bg-white rounded-lg">Cancelar</button>
      </div>
    </form>
  )
}

function FormResolver({
  inc, linea, pedido, tasaSugerida, propio = false, metodosProveedor = [], resolver, cerrar,
}: { inc: IncidenciaVista } & Pick<Props, 'linea' | 'pedido' | 'tasaSugerida' | 'propio' | 'metodosProveedor' | 'resolver'> & { cerrar: () => void }) {
  const opciones = resolucionesPara(inc.tipo, inc.origen, propio)
    .filter(r => !inc.pieza || (r !== 'reposicion' && r !== 'reembolso') ||
      (r === 'reposicion' && inc.tipo === 'faltante') || (r === 'reembolso' && inc.tipo === 'sin_enviar'))
  const [resolucion, setResolucion] = useState<Resolucion>(opciones[0])
  // Lo que devolvió el proveedor (solo "no la mandó"): baja la pérdida propuesta.
  const [devuelto, setDevuelto] = useState('')
  const { enviar, isPending, error } = useEnviarAccion(fd => resolver(inc.id, fd), cerrar)
  const sinEnviar = inc.tipo === 'sin_enviar'

  // Lo que va a pasar si se reembolsa: cuánto sale del pedido, cuánto se pierde y cuánto le sobra al cliente.
  const costoUnidades = perdidaSugerida(linea.costRealUsd, linea.quantity, inc.cantidad)
  const devueltoNum = Number(devuelto.replace(',', '.'))
  const sugerida = sinEnviar && devuelto.trim() !== '' && Number.isFinite(devueltoNum)
    ? perdidaTrasDevolucion(costoUnidades, devueltoNum)
    : costoUnidades
  const plan = planReembolso({ ...linea }, Math.min(inc.cantidad, linea.quantity), sugerida)
  const nuevoTotal = Math.max(0, pedido.totalReal - plan.bajaVentaUsd)
  const leSobra = Math.min(pedido.depositUsd, Math.max(0, pedido.depositUsd - nuevoTotal))

  return (
    <form onSubmit={enviar} className="mt-1.5 p-2.5 bg-gray-50 border border-gray-200 rounded-lg space-y-2">
      <select name="resolucion" value={resolucion} onChange={e => setResolucion(e.target.value as Resolucion)} className={cls}>
        {opciones.map(r => <option key={r} value={r}>{RESOLUCION_LABELS[r]}</option>)}
      </select>

      {resolucion === 'reposicion' && (
        <p className="text-[11px] text-gray-600">
          Se crea un pedido nuevo a <strong>$0</strong> con {inc.cantidad}× {inc.pieza ?? 'la línea completa'}. Lo que cuesta
          comprarlas otra vez queda como margen negativo de ese pedido.
        </p>
      )}
      {resolucion === 'llego' && sinEnviar && (
        <p className="text-[11px] text-gray-600">
          Ya la tenés: la caja la vuelve a esperar. Si la caja ya se recibió, pasá la línea a «Recibido» desde la caja.
        </p>
      )}
      {resolucion === 'reembolso' && (
        <div className="space-y-2">
          {inc.pieza ? (
            <p className="text-[11px] text-gray-600">
              El conjunto deja de llevar {inc.cantidad}× {inc.pieza}: ya no se espera ni suma al stock. Lo que te devolvió
              el proveedor sale del costo de la línea; lo que no, queda en el costo de lo que sí llegó.
              {!propio && ' El precio de venta no cambia: si corresponde, ajustalo editando el pedido.'}
            </p>
          ) : (
            <p className="text-[11px] text-gray-600">
              {propio
                ? <>Bajan {inc.cantidad} unidad(es) de la línea: ya no se esperan. </>
                : <>Bajan {inc.cantidad} unidad(es) del pedido (${plan.bajaVentaUsd.toFixed(2)}). </>}
              Lo que se pagó por ellas sale de la línea{sinEnviar ? '; lo que el proveedor no devolvió' : ''} queda como pérdida del pedido.
            </p>
          )}
          {sinEnviar && (
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] font-medium text-gray-600 mb-0.5">El proveedor te devolvió (USD)</label>
                <input
                  type="number" name="devueltoProveedorUsd" min={0} step="0.01" required
                  value={devuelto} onChange={e => setDevuelto(e.target.value)}
                  placeholder={costoUnidades.toFixed(2)} className={`${cls} font-mono`}
                />
                <p className="text-[10px] text-gray-400 mt-0.5">0 si no te devolvió nada. Entra a la caja como ingreso.</p>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-gray-600 mb-0.5">Por dónde</label>
                <select name="metodoDevuelto" defaultValue="" required={(parseFloat(devuelto.replace(',', '.')) || 0) > 0} className={cls}>
                  <option value="">Elegí…</option>
                  {metodosProveedor.map(m => <option key={m} value={m}>{m}</option>)}
                </select>
              </div>
            </div>
          )}
          {!inc.pieza && <div>
            <label className="block text-[11px] font-medium text-gray-600 mb-0.5">Pérdida (USD)</label>
            <input key={sugerida.toFixed(2)} type="number" name="perdidaUsd" min={0} step="0.01" defaultValue={sugerida.toFixed(2)} className={`${cls} font-mono`} />
            <p className="text-[10px] text-gray-400 mt-0.5">
              {sinEnviar ? 'Lo que costaron esas unidades menos lo que te devolvió el proveedor.' : 'Lo que costaron esas unidades. Bajalo si el proveedor te devolvió parte.'}
            </p>
          </div>}
          {!propio && pedido.depositUsd > 0.005 && (
            <CamposDevolucion sugerido={leSobra} maximo={pedido.depositUsd} tasaSugerida={tasaSugerida} etiqueta="Devolverle al cliente (USD reales)" />
          )}
        </div>
      )}
      <input type="text" name="nota" placeholder="Nota (opcional)" className={cls} />
      {error && <p role="alert" className="text-[11px] text-red-600">{error}</p>}
      <div className="flex gap-2">
        <button type="submit" disabled={isPending} className="px-2.5 py-1 rounded-lg text-xs font-medium bg-brand-600 text-white hover:bg-brand-700 disabled:opacity-40">
          {isPending ? 'Guardando…' : 'Resolver'}
        </button>
        <button type="button" onClick={cerrar} className="px-2 py-1 text-xs text-gray-500 hover:bg-white rounded-lg">Cancelar</button>
      </div>
    </form>
  )
}

export default function IncidenciasLinea({ itemId, tipos, piezas = [], editarHref, linea, pedido, tasaSugerida, propio = false, metodosProveedor, incidencias, reportar, resolver }: Props) {
  const [reportando, setReportando] = useState(false)
  const [resolviendo, setResolviendo] = useState<number | null>(null)
  const abiertas = incidencias.filter(i => i.estado === 'abierta')
  const cerradas = incidencias.filter(i => i.estado === 'resuelta')

  return (
    <div className="mt-1.5">
      <div className="flex items-center gap-1.5 flex-wrap">
        {abiertas.map(i => (
          <button
            key={i.id}
            type="button"
            onClick={() => setResolviendo(resolviendo === i.id ? null : i.id)}
            title={i.nota ?? TIPO_AYUDA[i.tipo]}
            className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800 hover:bg-amber-200"
          >
            ⚠ {TIPO_LABELS[i.tipo]}{i.pieza ? ` · ${i.tipo === 'sin_enviar' || i.tipo === 'faltante' ? `${i.cantidad}× ` : ''}${i.pieza}` : ` · ${i.cantidad}×`} {i.origen === 'cliente' ? '(reclamo)' : ''} — resolver
          </button>
        ))}
        {cerradas.map(i => (
          <span
            key={i.id}
            title={[i.nota, i.perdidaUsd != null ? `Pérdida $${i.perdidaUsd.toFixed(2)}` : null].filter(Boolean).join(' · ') || undefined}
            className="text-[10px] px-1.5 py-0.5 rounded-full bg-gray-100 text-gray-500"
          >
            ✓ {TIPO_LABELS[i.tipo]}{i.pieza ? ` · ${i.tipo === 'sin_enviar' || i.tipo === 'faltante' ? `${i.cantidad}× ` : ''}${i.pieza}` : ` · ${i.cantidad}×`} → {i.resolucion ? RESOLUCION_LABELS[i.resolucion] : ''} ({fecha(i.creadaAt)})
            {i.reposicionId != null && (
              <> · <Link href={`/presupuestos/${i.reposicionId}`} className="text-brand-600 hover:underline">pedido #{i.reposicionId}</Link></>
            )}
          </span>
        ))}
        {tipos.length > 0 && !reportando && (
          <button type="button" onClick={() => setReportando(true)} className="text-[10px] text-gray-500 hover:text-amber-700">
            ⚠ Reportar problema
          </button>
        )}
      </div>
      {editarHref && abiertas.some(i => i.tipo === 'no_disponible' && i.pieza) && (
        <p className="mt-1 text-[11px] text-amber-800">
          Para seguir sin esa pieza, <Link href={editarHref} className="text-brand-600 hover:underline">editá el pedido</Link> y quitala del conjunto:
          el problema se cierra solo y las demás piezas se compran igual.
        </p>
      )}
      {reportando && (
        <FormReportar itemId={itemId} tipos={tipos} cantidadLinea={linea.quantity} piezas={piezas} abiertas={abiertas} reportar={reportar} cerrar={() => setReportando(false)} />
      )}
      {abiertas.map(i =>
        resolviendo === i.id ? (
          <FormResolver key={i.id} inc={i} linea={linea} pedido={pedido} tasaSugerida={tasaSugerida} propio={propio} metodosProveedor={metodosProveedor} resolver={resolver} cerrar={() => setResolviendo(null)} />
        ) : null,
      )}
    </div>
  )
}
