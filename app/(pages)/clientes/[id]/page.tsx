import { db } from '@/lib/db'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import DeleteButton from '@/components/DeleteButton'
import PendingButton from '@/components/PendingButton'
import FormConResultado from '@/components/FormConResultado'
import { updateCliente, deleteCliente, quitarEspera } from '../actions'
import { clienteTotales, pedidoTotal } from '@/lib/clientes'
import { telefonoIntl } from '@/lib/utils'
import { CATEGORIA_LABELS, listarMovimientos } from '@/lib/movimientos'

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const id = parseInt((await params).id)
  const c = isNaN(id) ? null : await db.cliente.findUnique({ where: { id }, select: { nombre: true } })
  return { title: c?.nombre ?? 'Cliente' }
}

export default async function ClienteDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ nombreTomado?: string }>
}) {
  const id = parseInt((await params).id)
  if (isNaN(id)) notFound()
  const nombreTomado = (await searchParams).nombreTomado

  const [cliente, movimientos] = await Promise.all([
    db.cliente.findUnique({
      where: { id },
      include: {
        pedidos: {
          include: { items: true },
          orderBy: { createdAt: 'desc' },
        },
        esperas: {
          include: { product: { select: { id: true, nameEs: true, bajajCode: true, stock: true } } },
          orderBy: { createdAt: 'asc' },
        },
      },
    }),
    // Estado de cuenta: lo que pagó y lo que se le devolvió, del libro (la verdad de la plata).
    listarMovimientos(500, undefined, { clienteId: id }),
  ])
  if (!cliente) notFound()

  // Solo cuentan los pedidos confirmados (ver clienteTotales): un presupuesto sin
  // aprobar no es una venta todavía.
  const { vendido, adelantado, saldo } = clienteTotales(cliente.pedidos)
  const wa = telefonoIntl(cliente.telefono)

  return (
    <div className="max-w-3xl">
      {/* La página no tenía h1: el nombre vivía solo en las migas. */}
      <div className="flex flex-wrap items-end justify-between gap-3 mb-6">
        <div className="min-w-0">
          <nav aria-label="Ruta" className="mb-1">
            <Link href="/clientes" className="text-gray-500 hover:text-gray-600 text-sm">Clientes</Link>
          </nav>
          <h1 className="text-2xl font-bold text-gray-900 break-words">{cliente.nombre}</h1>
        </div>
        <span className="flex flex-wrap items-center gap-2">
          {wa && (
            <a
              href={`https://wa.me/${wa}`}
              target="_blank"
              rel="noopener noreferrer"
              className="px-3 py-1.5 text-sm border border-green-300 text-green-700 rounded-lg hover:bg-green-50"
            >
              WhatsApp<span className="sr-only"> (abre en otra pestaña)</span>
            </a>
          )}
          <Link
            href={`/presupuestos/new?cliente=${cliente.id}`}
            className="bg-brand-600 text-white px-3 py-1.5 rounded-lg text-sm font-medium hover:bg-brand-700"
          >
            + Presupuesto
          </Link>
        </span>
      </div>

      {nombreTomado && (
        <div className="bg-amber-50 border border-amber-200 rounded-lg px-4 py-3 mb-6 text-sm text-amber-800">
          Ya hay otro cliente con ese nombre: no se guardó el cambio.
        </div>
      )}

      {/* Datos del cliente */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-6 mb-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <FormConResultado action={updateCliente.bind(null, cliente.id)} className="flex-1 min-w-0 grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block">
              <span className="block text-xs font-medium text-gray-500 mb-1">Nombre</span>
              <input
                name="nombre"
                defaultValue={cliente.nombre}
                required
                className="w-full border border-gray-300 rounded-lg px-3 py-1.5 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500"
              />
            </label>
            <label className="block">
              <span className="block text-xs font-medium text-gray-500 mb-1">Teléfono <span className="text-red-700" aria-hidden="true">*</span><span className="sr-only">(obligatorio)</span></span>
              <input
                type="tel"
                name="telefono"
                required
                defaultValue={cliente.telefono ?? ''}
                className="w-full border border-gray-300 rounded-lg px-3 py-1.5 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500"
              />
            </label>
            <label className="sm:col-span-2">
              <span className="block text-xs font-medium text-gray-500 mb-1">Notas</span>
              <textarea
                name="notas"
                defaultValue={cliente.notas ?? ''}
                rows={2}
                className="w-full border border-gray-300 rounded-lg px-3 py-1.5 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500"
              />
            </label>
            <div className="sm:col-span-2">
              <PendingButton className="text-sm text-brand-600 hover:text-brand-800 font-medium">
                Guardar
              </PendingButton>
            </div>
          </FormConResultado>
          <DeleteButton
            action={deleteCliente.bind(null, cliente.id)}
            confirmMessage={`¿Eliminar "${cliente.nombre}"? Sus pedidos no se borran, quedan sin cliente asignado.`}
          />
        </div>
      </div>

      {/* Totales */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4 mb-6">
        <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-4">
          <p className="text-xs text-gray-500 mb-1">Total vendido</p>
          <p className="text-xl font-bold font-mono text-gray-900">${vendido.toFixed(2)}</p>
          <p className="text-[11px] text-gray-500 mt-0.5">solo pedidos confirmados</p>
        </div>
        <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-4">
          <p className="text-xs text-gray-500 mb-1">Total adelantado</p>
          <p className="text-xl font-bold font-mono text-gray-900">${adelantado.toFixed(2)}</p>
        </div>
        <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-4">
          <p className="text-xs text-gray-500 mb-1">Saldo pendiente</p>
          <p className={`text-xl font-bold font-mono ${saldo > 0.005 ? 'text-amber-700' : 'text-green-700'}`}>
            ${saldo.toFixed(2)}
          </p>
        </div>
      </div>

      {/* Lista de espera: se anota desde la ficha de la pieza. */}
      {cliente.esperas.length > 0 && (
        <div className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden mb-6">
          <div className="px-6 py-3 border-b border-gray-100 bg-gray-50">
            <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide">
              Esperando piezas ({cliente.esperas.length})
            </h2>
          </div>
          <ul className="divide-y divide-gray-50">
            {cliente.esperas.map(e => (
              <li key={e.id} className="px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-sm">
                <span className="min-w-0">
                  <Link href={`/products/${e.product.id}`} className="font-medium text-gray-900 hover:text-brand-600 break-words">
                    {e.product.nameEs}
                  </Link>
                  {e.product.bajajCode && <span className="ml-2 text-xs text-gray-500">{e.product.bajajCode}</span>}
                  {e.product.stock > 0 && <span className="ml-2 text-xs font-semibold px-2 py-0.5 rounded-full bg-green-100 text-green-700">Hay {e.product.stock}</span>}
                  {e.nota && <span className="block text-xs text-gray-600 break-words">{e.nota}</span>}
                </span>
                <DeleteButton
                  action={quitarEspera.bind(null, e.id)}
                  confirmMessage={`¿Quitar "${e.product.nameEs}" de lo que espera ${cliente.nombre}?`}
                  label="Quitar"
                  pendingLabel="Quitando..."
                  ariaLabel={`Quitar ${e.product.nameEs} de la lista de espera`}
                />
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Pedidos */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
        <div className="px-6 py-3 border-b border-gray-100 bg-gray-50">
          <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide">
            Pedidos ({cliente.pedidos.length})
          </h2>
        </div>
        {cliente.pedidos.length === 0 ? (
          <p className="px-6 py-6 text-sm text-gray-500">Este cliente todavía no tiene pedidos.</p>
        ) : (
          <div className="divide-y divide-gray-50">
            {cliente.pedidos.map(p => {
              const total = pedidoTotal(p.items)
              const isPresupuesto = p.status === 'presupuesto'
              const isCancelado = p.status === 'cancelado'
              const depositUsd = p.depositUsd != null ? parseFloat(p.depositUsd.toString()) : null
              // Un presupuesto sin aprobar no tiene saldo (no se vendió nada todavía) y uno cancelado
              // tampoco: lo que dejó se decidió al cancelarlo.
              const saldoPed = !isPresupuesto && !isCancelado && depositUsd != null ? total - depositUsd : null
              return (
                <div key={p.id} className="px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 hover:bg-gray-50">
                  <div>
                    <Link href={`/presupuestos/${p.id}`} className="text-sm font-medium text-gray-900 hover:text-brand-600">
                      #{p.id}
                    </Link>
                    <span className="ml-2 text-xs text-gray-500">
                      {p.items.length} {p.items.length === 1 ? 'pieza' : 'piezas'}
                    </span>
                    <span className={`ml-2 text-xs font-semibold px-2 py-0.5 rounded-full ${
                      isCancelado ? 'bg-red-100 text-red-700' : isPresupuesto ? 'bg-yellow-100 text-yellow-700' : 'bg-green-100 text-green-700'
                    }`}>
                      {isCancelado ? 'Cancelado' : isPresupuesto ? 'Presupuesto' : 'Pedido'}
                    </span>
                    <p className="text-xs text-gray-500 mt-1">
                      {new Date(p.createdAt).toLocaleDateString('es-VE', { day: '2-digit', month: 'short', year: 'numeric' })}
                    </p>
                  </div>
                  <div className="text-right">
                    <span className="font-semibold text-gray-900">${total.toFixed(2)}</span>
                    {saldoPed != null && saldoPed > 0.005 && (
                      <p className="text-xs text-amber-700">Saldo ${saldoPed.toFixed(2)}</p>
                    )}
                    {saldoPed != null && saldoPed <= 0.005 && <p className="text-xs text-green-700">Pagado</p>}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Estado de cuenta */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-x-auto mt-6">
        <div className="px-6 py-3 border-b border-gray-100 bg-gray-50">
          <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide">
            Pagos y devoluciones ({movimientos.length})
          </h2>
        </div>
        {movimientos.length === 0 ? (
          <p className="px-6 py-6 text-sm text-gray-500">Todavía no hay pagos registrados de este cliente.</p>
        ) : (
          <table className="w-full text-sm">
            <tbody className="divide-y divide-gray-50">
              {movimientos.map(m => (
                <tr key={m.id}>
                  <td className="px-6 py-2 text-gray-500 whitespace-nowrap">{m.fecha.toISOString().slice(0, 10)}</td>
                  <td className="px-2 py-2">
                    {m.pedido && (
                      <Link href={`/presupuestos/${m.pedido.id}`} className="text-brand-600 hover:underline">#{m.pedido.id}</Link>
                    )}
                  </td>
                  <td className="px-2 py-2 text-gray-700">
                    {CATEGORIA_LABELS[m.categoria as keyof typeof CATEGORIA_LABELS] ?? m.categoria}
                    {m.metodoPago && <span className="text-xs text-gray-500"> · {m.metodoPago}</span>}
                  </td>
                  <td className={`px-6 py-2 text-right font-mono font-semibold ${m.tipo === 'ingreso' ? 'text-green-700' : 'text-red-700'}`}>
                    {m.tipo === 'ingreso' ? '+' : '−'}${m.monto.toFixed(2)}
                    {m.montoBs != null && (
                      <span className="block text-[10px] font-normal text-gray-500">
                        Bs {m.montoBs.toLocaleString('es-VE', { maximumFractionDigits: 2 })}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}
