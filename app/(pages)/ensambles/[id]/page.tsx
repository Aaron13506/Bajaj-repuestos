import { Fragment } from 'react'
import { db } from '@/lib/db'
import { formatModels, shortModel, toModelIds } from '@/lib/modelo'
import { nombreEnsambleInterno, nombreInterno, tieneTraduccionEnsamble, tieneTraduccionPieza } from '@/lib/nombres'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import DeleteButton from '@/components/DeleteButton'
import QuickEditProduct from '@/components/QuickEditProduct'
import IndicadorMedido from '@/components/IndicadorMedido'
import { CostCells } from '@/components/ProductRow'
import ChipDescontinuada from '@/components/ChipDescontinuada'
import { costHeaders } from '@/lib/cost-columns'
import AddComponentForm from '@/components/AddComponentForm'
import MedidasIA from '@/components/MedidasIA'
import TraduccionesIA from '@/components/TraduccionesIA'
import AssemblyImage from '@/components/AssemblyImage'
import DespieceManual, { ReferenciaPieza } from '@/components/DespieceManual'
import { despieceEnsamble, referenciasDeComponente } from '@/lib/despieces-n160'
import { compararPosiciones } from '@/lib/orden-despiece'
import { addComponent, removeComponent } from '../component-actions'
import { eliminarEnsamble } from '../actions'
import { getSupplierPriceMap } from '@/lib/suppliers'
import { toConfigMap, flag } from '@/lib/config'
import { verPorKiloEnCatalogo } from '@/lib/reenvio'

export const metadata = { title: 'Ensamble' }

export default async function EnsambleDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ proveedor?: string; modelo?: string }>
}) {
  const id = parseInt((await params).id)
  if (isNaN(id)) notFound()

  // Contra qué proveedor comparar la columna marítima. Filtro de pantalla, no estado
  // global: el proveedor con el que se compra de verdad lo elige cada embarque.
  const filtros = await searchParams
  const proveedorId = parseInt(filtros.proveedor ?? '')
  const compararContra = Number.isFinite(proveedorId) ? proveedorId : null

  const [ensamble, configRows] = await Promise.all([
    db.ensamble.findUnique({
      where: { id },
      include: {
        componentes: {
          include: { product: true },
          orderBy: [{ groupName: 'asc' }, { sortOrder: 'asc' }, { id: 'asc' }],
        },
      },
    }),
    db.config.findMany(),
  ])
  if (!ensamble) notFound()

  const priceMap = await getSupplierPriceMap(compararContra)
  const cfg = toConfigMap(configRows)
  // Las columnas 🚢 son opcionales (Config): ensanchan la tabla y el carril marítimo
  // todavía no se usa. Apagadas, tampoco hace falta el aviso de la tarifa.
  const verMaritimo = flag(cfg, 'ensambles_columnas_maritimas', false)
  // El bloque ámbar del reenvío por kilo: con tarifa de referencia y sin apagarlo en /config.
  const verPorKilo = verPorKiloEnCatalogo(cfg)
  // Sin tarifa por m³ el flete marítimo cuenta 0 y esa comparación sale falsamente barata.
  const tarifaMaritimaCargada = parseFloat(cfg.cbm_rate_usd ?? '') > 0

  const modelIds = toModelIds(ensamble.compatibleModels)
  const ficha = despieceEnsamble(ensamble.nameEn)
  const modeloSeleccionado = modelIds.find(id => id === filtros.modelo)
  const modelo = modeloSeleccionado ?? modelIds[0]
  const urlArmador = `/presupuestos/new?ensamble=${id}${modelo ? `&modelo=${modelo}` : ''}`
  const nombre = nombreEnsambleInterno(ensamble)
  const filas = ensamble.componentes.map(componente => ({
    ...componente,
    referencias: referenciasDeComponente(ficha, componente),
  }))

  // Group components by groupName
  const groups = new Map<string, typeof filas>()
  for (const comp of filas) {
    const key = comp.groupName || '—'
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(comp)
  }
  if (ficha) {
    for (const items of groups.values()) {
      items.sort((a, b) => compararPosiciones(a.referencias, b.referencias, modelo))
    }
  }

  const existingGroups = Array.from(new Set(
    ensamble.componentes.map(c => c.groupName).filter((g): g is string => g !== '')
  ))

  // Piezas únicas del ensamble (una misma pieza puede repetirse en varios subgrupos),
  // para la carga de peso/dimensiones por JSON. La cantidad es la suma de sus apariciones
  // en el ensamble (x2 suspensión, x4 arandela…), como contexto para la IA.
  const qtyByPieza = new Map<number, number>()
  const groupByPieza = new Map<number, string>()
  for (const c of ensamble.componentes) {
    qtyByPieza.set(c.product.id, (qtyByPieza.get(c.product.id) ?? 0) + c.quantity)
    if (c.groupName && !groupByPieza.has(c.product.id)) {
      groupByPieza.set(c.product.id, c.groupName)
    }
  }
  const uniqueProducts = Array.from(
    new Map(ensamble.componentes.map(c => [c.product.id, c.product])).values()
  )
  const uniqueParts = uniqueProducts.map(p => ({
    id: p.id,
    bajajCode: p.bajajCode,
    nameEs: p.nameEs,
    nameEn: p.nameEn,
    etiquetas: p.etiquetas,
    models: toModelIds(p.compatibleModels),
    weightGrams: p.weightGrams,
    // Las dimensiones viajan junto al peso: por mar el volumen es lo que se factura, así
    // que una pieza con peso pero sin caja sigue estando sin medir.
    dimL: p.dimL,
    dimA: p.dimA,
    dimH: p.dimH,
    medido: p.medidoAt != null,
    quantity: qtyByPieza.get(p.id) ?? 1,
  }))
  const piezasTraducibles = uniqueProducts.map(p => ({
    id: p.id,
    bajajCode: p.bajajCode,
    nameEs: p.nameEs,
    nameEn: p.nameEn,
    etiquetas: p.etiquetas,
    compatibleModels: p.compatibleModels,
    groupName: groupByPieza.get(p.id) ?? null,
  }))

  return (
    <div className="max-w-7xl space-y-6">

      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2 mb-1 min-w-0">
            <Link href={modeloSeleccionado ? `/groups?model=${modeloSeleccionado}` : '/groups'} className="text-gray-500 hover:text-gray-600 text-sm">Ensambles</Link>
            <span aria-hidden="true" className="text-gray-300">/</span>
            <span className="text-sm text-gray-600 truncate">{nombre}</span>
          </div>
          <h1 className="text-2xl font-bold text-gray-900 text-balance break-words">{nombre}</h1>
          {tieneTraduccionEnsamble(ensamble) && (
            <p className="text-sm text-gray-500 mt-0.5">{ensamble.nameEs}</p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {ficha && <>
            <Link href={urlArmador} className="rounded-lg bg-brand-700 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-800">Armar presupuesto</Link>
            <Link href={`${urlArmador}&tipo=propio`} className="rounded-lg border border-brand-200 bg-white px-3 py-2 text-sm font-semibold text-brand-800 hover:bg-brand-50">Armar pedido de stock</Link>
          </>}
          <Link
            href={`/ensambles/${id}/edit`}
            className="px-3 py-1.5 text-sm border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors"
          >
            Editar
          </Link>
          <DeleteButton
            action={eliminarEnsamble.bind(null, id, true)}
            confirmMessage={`¿Eliminar "${nombre}"? Sus piezas quedan sueltas en el catálogo.`}
          />
        </div>
      </div>

      {ficha ? (
        <div>
          {modelIds.length > 1 && (
            <nav className="mb-3 flex flex-wrap gap-1.5" aria-label="Variante del despiece">
              {modelIds.map(model => (
                <Link
                  key={model}
                  href={{ pathname: `/ensambles/${id}`, query: { modelo: model, ...(compararContra != null && { proveedor: compararContra }) } }}
                  aria-current={model === modelo ? 'page' : undefined}
                  className={`rounded-md border px-2.5 py-1.5 text-xs ${model === modelo ? 'border-brand-300 bg-brand-50 font-semibold text-brand-800' : 'border-slate-200 bg-white text-slate-700 hover:border-brand-300'}`}
                >
                  {shortModel(model)}
                </Link>
              ))}
            </nav>
          )}
          <DespieceManual
            titulo={nombre}
            filas={filas.map(({ id, referencias }) => ({ id, referencias }))}
            imagen={ensamble.imageUrl}
            modelo={modelo}
            ancla="catalogo-componente"
            pendientes={[...new Set(ficha.pendientes)]}
          />
        </div>
      ) : (
        ensamble.imageUrl && <AssemblyImage src={ensamble.imageUrl} name={nombre} />
      )}

      {/* Info general */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-6">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-sm">
          <div>
            <p className="text-gray-500 text-xs uppercase tracking-wide mb-1">Modelos</p>
            <p className="font-medium text-gray-900" title={modelIds.length ? modelIds.map(shortModel).join(', ') : undefined}>
              {modelIds.length ? formatModels(modelIds) : '—'}
            </p>
          </div>
          {ensamble.sourceUrl && (
            <div className="sm:col-span-3">
              <p className="text-gray-500 text-xs uppercase tracking-wide mb-1">Fuente</p>
              <a href={ensamble.sourceUrl} target="_blank" rel="noopener noreferrer"
                className="text-brand-600 hover:underline text-xs break-all">
                {ensamble.sourceUrl}
                <span aria-hidden="true"> ↗</span>
                <span className="sr-only"> (abre en otra pestaña)</span>
              </a>
            </div>
          )}
        </div>
      </div>
      {/* Carga de peso/dimensiones (solo ensambles con piezas) + traducción al español
          (ensamble y sus componentes). Mismos componentes que usan presupuestos y envíos. */}
      {uniqueParts.length > 0 && (
        <MedidasIA
          ensambleId={id}
          grupos={[{ key: String(id), titulo: nombre, subtitulo: null, piezas: uniqueParts }]}
        />
      )}

      <TraduccionesIA
        grupos={[{
          key: String(id),
          titulo: nombre,
          ensamble: {
            id: ensamble.id,
            nameEs: ensamble.nameEs,
            nameEn: ensamble.nameEn,
            compatibleModels: ensamble.compatibleModels,
          },
          piezas: piezasTraducibles,
        }]}
        revalidate={`/ensambles/${id}`}
        titulo="Traducir a español para el cliente"
        contexto="este ensamble"
      />

      {/* Componentes */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-6">
        <h2 className="font-semibold text-gray-900 mb-4">
          Componentes
          {ensamble.componentes.length > 0 && (
            <span className="ml-2 text-xs font-normal text-gray-500">{ensamble.componentes.length} {ensamble.componentes.length === 1 ? 'pieza' : 'piezas'}</span>
          )}
        </h2>

        {groups.size === 0 ? (
          <p className="text-sm text-gray-500 mb-4">Sin componentes registrados.</p>
        ) : (
          <>
          {verMaritimo && !tarifaMaritimaCargada && (
            <p className="text-xs mb-3 px-3 py-2 rounded-lg bg-amber-50 text-amber-700">
              ⚠️ No hay tarifa por m³ cargada: las columnas 🚢 cuentan flete 0 y el landed marítimo
              de estas piezas sale falsamente barato. Cargá{' '}
              <Link href="/config" className="font-mono underline">cbm_rate_usd</Link> en Configuración.
            </p>
          )}
          <div className="overflow-x-auto -mx-6 mb-6">
            <table className="w-full text-sm whitespace-nowrap">
              <thead>
                <tr className="border-b border-gray-100 text-xs text-gray-500">
                  <th className="text-right font-medium px-2 py-2 w-10">Cant</th>
                  <th className="text-left font-medium px-2 py-2">Componente</th>
                  <th className="text-left font-medium px-2 py-2">{ficha ? 'Pos. / código' : 'Código'}</th>
                  <th className="text-right font-medium px-2 py-2">Peso (g)</th>
                  <th className="text-right font-medium px-2 py-2">L×A×H (cm)</th>
                  {costHeaders('compact', { maritimo: verMaritimo, porKilo: verPorKilo }).map(c => (
                    <th key={c.label} className={c.className} title={c.title}>{c.label}</th>
                  ))}
                  <th className="text-right font-medium px-2 py-2">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50">
                {Array.from(groups.entries()).map(([groupName, items]) => (
                  <Fragment key={groupName}>
                    {groupName !== '—' && (
                      <tr>
                        <td colSpan={20} className="px-2 pt-4 pb-1 text-xs font-semibold text-gray-500 uppercase tracking-wide">
                          {groupName}
                        </td>
                      </tr>
                    )}
                    {items.map(comp => {
                      const c = comp.product
                      // priceInr/weightGrams/dims se guardan SIEMPRE por unidad. Peso y dims
                      // muestran el TOTAL de la línea (unitario × cantidad) como valor principal,
                      // con el peso "c/u" al lado en chico (ver QuickEditProduct, mismo criterio
                      // al editar). El alto (dimH) se asume apilado × cantidad para estimar la
                      // caja de envío; largo/ancho son la huella de una sola unidad. El desglose
                      // de costo (₹INR en adelante) es el mismo componente CostCells de la lista
                      // de productos, con `quantity` para mostrar el total de esta línea.
                      const dims = [c.dimL, c.dimA, c.dimH != null ? +(c.dimH * comp.quantity).toFixed(2) : null]
                      const hasDims = dims.some(d => d != null)
                      const lineWeight = c.weightGrams != null ? c.weightGrams * comp.quantity : null
                      const costD = {
                        id: c.id,
                        nameEs: c.nameEs,
                        nameEn: c.nameEn,
                        bajajCode: c.bajajCode,
                        models: toModelIds(c.compatibleModels),
                        priceInr: c.priceInr,
                        priceUsd: priceMap.get(c.id)?.priceUsd ?? null,
                        priceIsLanded: priceMap.get(c.id)?.isLanded ?? false,
                        weightGrams: c.weightGrams,
                        dimL: c.dimL,
                        dimA: c.dimA,
                        dimH: c.dimH,
                        medidaBase: c.medidaBase,
                        margin: c.margin,
                        price: parseFloat(c.price.toString()),
                        priceLocked: c.priceLocked,
                        descontinuada: c.discontinuedAt != null,
                        medidoAt: c.medidoAt?.toISOString() ?? null,
                        stock: c.stock,
                      }
                      return (
                        <tr
                          key={comp.id}
                          id={ficha ? `catalogo-componente-${comp.id}` : undefined}
                          tabIndex={ficha ? -1 : undefined}
                          className="scroll-m-4 hover:bg-gray-50 focus:bg-brand-50"
                        >
                          <td className="px-2 py-2 text-right text-gray-500">{comp.quantity}×</td>
                          <td className="px-2 py-2">
                            <Link
                              href={`/products/${c.id}`}
                              className={`font-medium hover:text-brand-600 ${c.discontinuedAt ? 'text-gray-500 line-through' : 'text-gray-900'}`}
                            >
                              {nombreInterno(c)}
                            </Link>
                            <ChipDescontinuada activo={c.discontinuedAt != null} />
                            {tieneTraduccionPieza(c) && (
                              <span className="block text-xs text-gray-500">{c.nameEs}</span>
                            )}
                          </td>
                          <td className="px-2 py-2 font-mono text-xs text-gray-500">
                            {ficha ? <ReferenciaPieza referencias={comp.referencias} codigo={c.bajajCode} modelo={modelo} /> : (c.bajajCode ?? '—')}
                          </td>
                          <td className={`px-2 py-2 text-right font-mono ${lineWeight == null ? 'text-red-600' : 'text-gray-700'}`}>
                            {lineWeight ?? '—'}
                            {comp.quantity > 1 && c.weightGrams != null && (
                              <span className="block text-[10px] text-gray-500 font-normal">{c.weightGrams} g c/u</span>
                            )}
                            <IndicadorMedido medidoAt={c.medidoAt} base={c.medidaBase} className="ml-1.5" />
                          </td>
                          <td className={`px-2 py-2 text-right font-mono ${!hasDims ? 'text-red-600' : 'text-gray-700'}`}>
                            {hasDims ? dims.map(d => d ?? '—').join('×') : '—'}
                            {comp.quantity > 1 && c.dimH != null && (
                              <span className="block text-[10px] text-gray-500 font-normal">alto {c.dimH} c/u × {comp.quantity}</span>
                            )}
                          </td>
                          <CostCells d={costD} cfg={cfg} quantity={comp.quantity} maritimo={verMaritimo} porKilo={verPorKilo} />
                          <td className="px-2 py-2">
                            <div className="flex items-center justify-end gap-3">
                              <QuickEditProduct
                                cfg={cfg}
                                activeSupplierId={compararContra}
                                triggerClassName="text-xs text-brand-600 hover:text-brand-800 font-medium"
                                packQty={comp.quantity}
                                product={costD}
                              />
                              <DeleteButton
                                action={removeComponent.bind(null, id, comp.id)}
                                confirmMessage={`¿Quitar "${nombreInterno(c)}" de este ensamble?`}
                                label="Quitar"
                                pendingLabel="Quitando…"
                              />
                            </div>
                          </td>
                        </tr>
                      )
                    })}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          </>
        )}

        <AddComponentForm
          ensambleId={id}
          existingGroups={existingGroups}
          action={addComponent}
        />
      </div>

    </div>
  )
}
