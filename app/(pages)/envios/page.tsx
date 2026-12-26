import { db } from '@/lib/db'
import Link from 'next/link'
import { createEnvio } from './actions'
import CrearEnvioModal from '@/components/CrearEnvioModal'
import { stageSummary, statusIndex, SHIPPING_STATUSES } from '@/lib/shipping-status'
import { inboundDe, inboundMeta } from '@/lib/inbound'
import { reenvioPorDefecto } from '@/lib/reenvio'
import { getConfig } from '@/lib/config-db'
import { costearEnvios } from '@/lib/costo-envios'
import { CATEGORIAS_FLETE, resumenFletes } from '@/lib/flete-real'
import { rutaTiempoDeEnvio, tiemposPorRuta, type RutaTiempo } from '@/lib/etapas'
import { nombreEnsamble } from '@/lib/linea-pedido'
import type { BundlePiece } from '@/lib/bundle'

const RUTA_ICONO: Record<RutaTiempo, string> = {
  express_directo: '⚡',
  express_usa: '⚡',
  aereo: '✈️',
  maritimo_cbm: '🚢',
}

// El código de la pieza, o los de las piezas de un conjunto (hasta 3).
const codigos = (it: { product: { bajajCode: string | null } | null; bundleItems: unknown }) => {
  if (it.product?.bajajCode) return it.product.bajajCode
  const cs = ((it.bundleItems as BundlePiece[] | null) ?? []).flatMap(p => (p.bajajCode ? [p.bajajCode] : []))
  return cs.length > 3 ? `${cs.slice(0, 3).join(', ')} +${cs.length - 3}` : cs.join(', ')
}
const fechaCorta = (d: Date) => d.toLocaleDateString('es-VE', { day: 'numeric', month: 'short', timeZone: 'America/Caracas' })

export const metadata = { title: 'Envíos' }

export default async function EnviosPage({ searchParams }: { searchParams: Promise<{ ver?: string }> }) {
  const verLlegaron = (await searchParams).ver === 'llegaron'
  // Una sola tanda: ninguna de las tres depende de las otras y encadenarlas costaba
  // tres veces la latencia hasta la base.
  const [envios, sinAsignar, suppliers, costos, pagosFlete, etapas, esperandoCaja, cfg] = await Promise.all([
    db.envio.findMany({
      include: {
        items: { select: { id: true, shippingStatus: true, pedidoId: true } },
        lineas: { select: { id: true, quantity: true } },
        supplier: { select: { name: true, origen: true, inbound: true } },
      },
      orderBy: { createdAt: 'desc' },
    }),
    db.pedidoItem.count({ where: { envioId: null, desdeStock: false, pedido: { tipo: { not: 'venta' }, status: { not: 'cancelado' } } } }),
    // Proveedores para las DOS rutas. El aéreo no los ofrecía porque por avión se le
    // compraba siempre a 99rpm; dejó de ser cierto cuando aparecieron proveedores que
    // despachan por su cuenta y hoy viajan cajas suyas en paralelo con las de Shoppre.
    db.supplier.findMany({
      select: { id: true, name: true, origen: true, inbound: true, fobUsd: true },
      orderBy: { name: 'asc' },
    }),
    // El costo se deriva en vivo (no se lee de una copia guardada): ver lib/costo-envios.
    costearEnvios(),
    // Lo pagado de flete por caja y tramo, del libro: alimenta el aviso "flete por pagar".
    db.movimiento.groupBy({
      by: ['envioId', 'categoria'],
      where: { tipo: 'egreso', envioId: { not: null }, categoria: { in: [...CATEGORIAS_FLETE] } },
      _sum: { monto: true },
    }),
    // Cada cambio de etapa de líneas que viajaron en una caja (excluye stock local y landed).
    db.pedidoItemEtapa.findMany({
      where: {
        item: {
          desdeStock: false,
          isLanded: false,
          envioId: { not: null },
        },
      },
      select: {
        itemId: true, desde: true, hacia: true, at: true,
        item: { select: { envio: { select: { modo: true, reenvio: true } } } },
      },
      orderBy: { at: 'desc' },
      take: 5000,
    }),
    // Pagadas que el proveedor no mandó y quedaron fuera de su caja («Dejarla para la próxima caja»):
    // no pueden perderse, viajan en la próxima.
    db.pedidoItem.findMany({
      where: {
        envioId: null, desdeStock: false, pedido: { status: 'pedido' },
        incidencias: { some: { estado: 'abierta', tipo: 'sin_enviar' } },
        OR: [{ costRealUsd: { not: null } }, { shippingStatus: { not: 'pendiente' } }],
      },
      select: {
        id: true, pedidoId: true, quantity: true, bundleItems: true,
        pedido: { select: { clientName: true } },
        product: { select: { nameEs: true, bajajCode: true } },
        ensamble: { select: { nameEs: true, nameEn: true } },
        incidencias: { where: { estado: 'abierta', tipo: 'sin_enviar' }, select: { creadaAt: true }, orderBy: { id: 'asc' }, take: 1 },
      },
      orderBy: [{ pedidoId: 'asc' }, { id: 'asc' }],
    }),
    // Con cuál reenvío nace una caja aérea nueva (el mismo default que los presupuestos).
    getConfig(),
  ])
  const eventosPorRuta = etapas.flatMap(ev => {
    const envio = ev.item.envio
    if (!envio) return []
    const ruta = rutaTiempoDeEnvio(envio)
    if (ruta === 'maritimo_cbm') return []
    return [{ itemId: ev.itemId, desde: ev.desde, hacia: ev.hacia, at: ev.at, ruta }]
  })
  const embarquesMaritimos = envios
    .filter(e => e.modo === 'maritimo_cbm' && e.estado !== 'borrador')
    .map(e => ({ createdAt: e.createdAt, llegadaAt: e.llegadaAt, entregadoAt: e.entregadoAt }))
  const resumenTiempos = tiemposPorRuta(eventosPorRuta, embarquesMaritimos)
  const pagadoFlete = new Map<string, number>(
    pagosFlete.map(p => [`${p.envioId}:${p.categoria}`, parseFloat((p._sum.monto ?? 0).toString())]),
  )
  const borradores = envios.filter(e => e.modo === 'maritimo_cbm' && e.estado === 'borrador')
  // Llegó: el marítimo cuando se recibió; el aéreo cuando todas sus líneas están en Venezuela o entregadas.
  const llego = (e: (typeof envios)[0]) =>
    e.modo === 'maritimo_cbm'
      ? e.estado === 'entregado'
      : e.items.length > 0 && e.items.every(i => statusIndex(i.shippingStatus) >= statusIndex('en_venezuela'))
  const llegaron = envios.filter(llego)
  const enCurso = envios.filter(e => !llego(e))
  const lista = verLlegaron ? llegaron : enCurso

  const proveedores = suppliers.map(s => ({
    id: s.id,
    name: s.name,
    origen: s.origen,
    inbound: s.inbound,
    fobUsd: s.fobUsd != null ? parseFloat(s.fobUsd.toString()) : null,
  }))

  return (
    <div className="max-w-5xl">
      <div className="flex items-center justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Envíos</h1>
          {sinAsignar > 0 && (
            <p className="text-xs text-gray-500 mt-0.5">
              {sinAsignar} {sinAsignar === 1 ? 'ítem sin caja' : 'ítems sin caja'}
            </p>
          )}
        </div>
        <CrearEnvioModal
          action={createEnvio}
          suppliers={proveedores}
          reenvioDefault={reenvioPorDefecto(cfg)}
        />
      </div>

      {/* Tiempos reales separados por ruta */}
      {resumenTiempos.length > 0 && (
        <div className="mb-6 bg-white rounded-xl shadow-sm border border-gray-100 px-5 py-3.5">
          <h2 className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">Tiempos reales</h2>
          <ul className="divide-y divide-gray-100">
            {resumenTiempos.map(r => (
              <li key={r.ruta} className="py-1.5 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-sm">
                  <span className="font-medium text-gray-800">
                    <span aria-hidden="true">{RUTA_ICONO[r.ruta]}</span> {r.label}
                  </span>
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-xs text-gray-600">
                    {r.total ? (
                      <span>
                        <strong className="font-mono text-sm text-gray-900">{r.total.medianaDias.toFixed(0)} d</strong>{' '}
                        mediana{' '}
                        <span className="text-gray-500">
                          ({r.total.minDias.toFixed(0)}–{r.total.maxDias.toFixed(0)} d · n={r.total.n})
                        </span>
                      </span>
                    ) : (
                      <span className="text-gray-400">Sin llegadas</span>
                    )}
                  </div>
                </div>
                {r.tramos.length > 0 && (
                  <details className="mt-1">
                    <summary className="text-xs text-gray-500 hover:text-gray-700 cursor-pointer select-none w-fit">
                      Ver tramos
                    </summary>
                    <ul className="mt-1.5 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-0.5 text-xs text-gray-500 pl-1">
                      {r.tramos.map(t => (
                        <li key={t.tramo} className="flex justify-between gap-2">
                          <span>{SHIPPING_STATUSES.find(s => s.value === t.desde)?.short} → {SHIPPING_STATUSES.find(s => s.value === t.hacia)?.short}</span>
                          <span className="font-mono">{t.medianaDias.toFixed(1)} d <span className="text-gray-400">({t.n})</span></span>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Un embarque marítimo en borrador es el planificador: se sigue llenando hasta que
          se cierra. Va arriba de todo porque es trabajo a medio terminar — si queda
          enterrado en la lista, se termina abriendo otro y partiendo la carga en dos. */}
      {borradores.length > 0 && (
        <div className="mb-6 space-y-2">
          {borradores.map(e => (
            <Link
              key={e.id}
              href={`/envios/${e.id}`}
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-xl border-2 border-cyan-300 bg-cyan-50 px-4 sm:px-5 py-4 hover:bg-cyan-100 transition-colors"
            >
              <div className="min-w-0">
                <p className="font-semibold text-cyan-900 break-words">
                  <span aria-hidden="true">🚢</span> {e.nombre ?? `Embarque #${e.id}`}
                  <span className="ml-2 text-xs font-normal text-cyan-700">en borrador · seguí llenándolo</span>
                </p>
                <p className="text-xs text-cyan-700 mt-0.5">
                  {e.lineas.length} {e.lineas.length === 1 ? 'pieza' : 'piezas'} cargadas
                </p>
              </div>
              <span className="text-sm font-medium text-cyan-800 shrink-0">Planificar →</span>
            </Link>
          ))}
        </div>
      )}

      {esperandoCaja.length > 0 && (
        <section aria-labelledby="esperando-caja" className="mb-6 rounded-xl border-2 border-amber-300 bg-white">
          <div className="px-4 sm:px-5 py-3 border-b border-gray-100">
            <h2 id="esperando-caja" className="font-semibold text-gray-900">Pagadas esperando caja ({esperandoCaja.length})</h2>
            <p className="text-sm text-gray-600">
              El proveedor no las tenía cuando salió su caja. Entran en la próxima caja (aérea o express por kilo) desde «Agregar pedidos».
            </p>
          </div>
          <ul className="divide-y divide-gray-100">
            {esperandoCaja.map(it => (
              <li key={it.id} className="px-4 sm:px-5 py-2.5 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-sm">
                <span className="min-w-0">
                  <span className="font-medium text-gray-900">{it.product?.nameEs ?? (it.ensamble ? nombreEnsamble(it.ensamble) : 'Línea')}</span>{' '}
                  <span className="font-mono text-xs text-gray-500">
                    {codigos(it) && `${codigos(it)} · `}×{it.quantity}
                  </span>
                  {it.incidencias[0] && (
                    <span className="text-xs text-amber-800"> · sin stock desde el {fechaCorta(it.incidencias[0].creadaAt)}</span>
                  )}
                </span>
                <Link href={`/presupuestos/${it.pedidoId}`} className="text-xs text-brand-700 underline underline-offset-2 hover:no-underline">
                  #{it.pedidoId} {it.pedido.clientName}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <nav aria-label="Envíos por estado" className="flex gap-2 mb-4 border-b border-gray-200">
        {[
          { href: '/envios', label: 'En curso', n: enCurso.length, activa: !verLlegaron },
          { href: '/envios?ver=llegaron', label: 'Llegaron', n: llegaron.length, activa: verLlegaron },
        ].map(t => (
          <Link
            key={t.href}
            href={t.href}
            aria-current={t.activa ? 'page' : undefined}
            className={`px-3 py-2 text-sm -mb-px border-b-2 ${
              t.activa ? 'border-brand-600 text-brand-700 font-semibold' : 'border-transparent text-gray-500 hover:text-gray-700'
            }`}
          >
            {t.label} <span className="text-xs text-gray-500">({t.n})</span>
          </Link>
        ))}
      </nav>

      {envios.length === 0 ? (
        <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-12 text-center text-gray-500">
          <p className="text-sm">Sin envíos</p>
        </div>
      ) : lista.length === 0 ? (
        <p className="text-sm text-gray-500 py-6 text-center">{verLlegaron ? 'Todavía no llegó ninguna caja.' : 'No hay cajas en curso.'}</p>
      ) : (
        <div className="space-y-3">
          {lista.map(e => {
            const esMar = e.modo === 'maritimo_cbm'
            const esExpress = e.modo === 'express'
            const costo = costos.get(e.id)
            const esBorrador = e.estado === 'borrador'
            // El aéreo se mide en ítems de pedido; el marítimo en líneas propias. Mezclar
            // los dos conteos haría ver vacía una caja que está llena de lo otro.
            const summary = esMar ? null : stageSummary(e.items)
            const pedidosEnEnvio = new Set(e.items.map(i => i.pedidoId)).size
            const lead = summary?.lead
            // Solo el aéreo: el marítimo propio no lleva factura de flete. Un tramo sin cargar no
            // cuenta (no se sabe cuánto es); el aéreo de una caja cotizada no existe.
            const cotizada = e.supplier ? inboundDe(e.supplier.origen, e.supplier.inbound) === 'cotizado' : false
            const fletes = esMar ? 'sin_cargar' : resumenFletes([
              ...(cotizada ? [] : [{ facturadoUsd: e.shippingCostRealAereo != null ? parseFloat(e.shippingCostRealAereo.toString()) : null, pagadoUsd: pagadoFlete.get(`${e.id}:flete_aereo`) ?? 0 }]),
              // El express directo no tiene naviera: Shoppre lo lleva hasta Venezuela.
              ...(esExpress && e.reenvio !== 'por_kilo' ? [] : [{ facturadoUsd: e.shippingCostRealMaritimo != null ? parseFloat(e.shippingCostRealMaritimo.toString()) : null, pagadoUsd: pagadoFlete.get(`${e.id}:flete_maritimo`) ?? 0 }]),
            ])
            const pct = summary
              ? Math.round((summary.leadIndex / (SHIPPING_STATUSES.length - 1)) * 100)
              : 0
            return (
            <div
              key={e.id}
              className="bg-white rounded-xl shadow-sm border border-gray-100 px-4 sm:px-6 py-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-3 flex-wrap">
                  <span className="text-xs font-mono text-gray-500">#{e.id}</span>
                  <Link
                    href={`/envios/${e.id}`}
                    className="font-semibold text-gray-900 hover:text-brand-600 break-words"
                  >
                    {e.nombre ?? (esMar ? `Embarque #${e.id}` : `Envío #${e.id}`)}
                  </Link>
                  <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${
                    esMar ? 'bg-cyan-100 text-cyan-800' : esExpress ? 'bg-amber-100 text-amber-800' : 'bg-indigo-100 text-indigo-800'
                  }`}>
                    {esMar ? '🚢 Marítimo' : esExpress ? '⚡ Express' : '✈️ Aéreo'}
                  </span>
                  {/* Con cajas de proveedores distintos viajando a la vez, el nombre es lo
                      primero que hay que poder leer de un vistazo en la lista. */}
                  <span
                    title={e.supplier ? inboundMeta(inboundDe(e.supplier.origen, e.supplier.inbound)).hint : undefined}
                    className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-gray-100 text-gray-700"
                  >
                    {e.supplier
                      ? `${inboundMeta(inboundDe(e.supplier.origen, e.supplier.inbound)).icon} ${e.supplier.name}`
                      : '📦 99rpm'}
                  </span>
                  {esBorrador && (
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">
                      Borrador
                    </span>
                  )}
                  {esMar && e.estado === 'entregado' && (
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
                      ✅ Recibido
                    </span>
                  )}
                  <span className="text-xs text-gray-500">
                    {esMar
                      ? `${e.lineas.length} ${e.lineas.length === 1 ? 'pieza' : 'piezas'}`
                      : `${e.items.length} ${e.items.length === 1 ? 'ítem' : 'ítems'}${pedidosEnEnvio > 0 ? ` · ${pedidosEnEnvio} ${pedidosEnEnvio === 1 ? 'pedido' : 'pedidos'}` : ''}`}
                  </span>
                  {fletes === 'por_pagar' && (
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">
                      flete por pagar
                    </span>
                  )}
                  {fletes === 'pagado' && (
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-green-100 text-green-700">
                      flete pagado
                    </span>
                  )}
                  {summary && lead && (
                    <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${lead.badge}`}>
                      {lead.icon} {summary.allDelivered ? 'Entregado' : lead.short}
                      {summary.mixed && !summary.allDelivered && ' +'}
                    </span>
                  )}
                </div>
                {summary && summary.comprados > 0 && (
                  <div className="mt-2 flex items-center gap-2 max-w-xs">
                    <div aria-hidden="true" className="h-1.5 flex-1 bg-gray-100 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full ${summary.allDelivered ? 'bg-green-500' : 'bg-brand-500'}`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    {summary.pendientes > 0 && (
                      <span className="text-[10px] text-gray-500 shrink-0">{summary.pendientes} por comprar</span>
                    )}
                  </div>
                )}
                <p className="text-xs text-gray-500 mt-1 break-words">
                  {new Date(e.createdAt).toLocaleDateString('es-VE', {
                    day: '2-digit', month: 'short', year: 'numeric',
                  })}
                  {e.notas && ` · ${e.notas}`}
                </p>
              </div>
              <div className="flex items-center gap-4">
                {costo && (costo.lineas > 0) && (
                  <div className="text-right text-xs text-gray-500 leading-tight">
                    <p>
                      Flete{costo.incompleto ? ' ≥' : ''}{' '}
                      <span className="font-mono font-semibold text-gray-800">${costo.fleteUsd.toFixed(2)}</span>
                    </p>
                    <p className="mt-0.5">
                      Landed{costo.incompleto ? ' ≥' : ''}{' '}
                      <span className="font-mono font-semibold text-gray-800">${costo.landedUsd.toFixed(2)}</span>
                    </p>
                    {!esMar && (
                      <p
                        className={`mt-0.5 text-[10px] ${costo.conCostoReal === costo.lineas ? 'text-green-700' : 'text-gray-500'}`}
                        title="Líneas con el precio realmente pagado cargado; el resto usa el precio de catálogo"
                      >
                        {costo.conCostoReal}/{costo.lineas} con precio real
                      </p>
                    )}
                  </div>
                )}
                <Link href={`/envios/${e.id}`} className="text-sm text-brand-600 hover:text-brand-800">
                  {esMar && esBorrador ? 'Llenar' : 'Ver'}
                </Link>
              </div>
            </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
