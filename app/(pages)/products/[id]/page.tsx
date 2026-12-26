import { db } from '@/lib/db'
import IndicadorMedido from '@/components/IndicadorMedido'
import { formatModels, shortModel, toModelIds } from '@/lib/modelo'
import { whereEnsambleActivo } from '@/lib/catalog'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import DeleteButton from '@/components/DeleteButton'
import AddToAssemblyForm from '@/components/AddToAssemblyForm'
import AssemblyImage from '@/components/AssemblyImage'
import ListaEspera from '@/components/ListaEspera'
import FichaVentaPanel, { type PublicacionCanalDTO } from '@/components/FichaVentaPanel'
import { addToAssembly } from '../../ensambles/component-actions'
import { deleteProduct } from '../actions'
import { calcLanded } from '@/lib/calc'
import { tarifaKgReferencia, verPorKiloEnCatalogo } from '@/lib/reenvio'
import { getSupplierPriceMap } from '@/lib/suppliers'
import { toConfigMap } from '@/lib/config'
import { MOTIVO_STOCK_LABEL, type MotivoStock } from '@/lib/stock'
import { esCanalVenta, esTipoMl, mlTipoDefault } from '@/lib/canales-precio'
import { estadoConexionMl } from '@/lib/mercadolibre'
import type { EstadoExterno } from '@/lib/reconciliar-publicaciones'
import { nombreEnsambleInterno, nombreInterno, necesitaTraduccionPieza, parseEtiquetas, tieneTraduccionPieza } from '@/lib/nombres'
import { analizarCodigoSku } from '@/lib/tipo-producto'
import TraduccionesIA from '@/components/TraduccionesIA'

export const metadata = { title: 'Producto' }

export default async function ProductDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ proveedor?: string }>
}) {
  const id = parseInt((await params).id)
  if (isNaN(id)) notFound()

  // Contra qué proveedor comparar la columna marítima. Filtro de pantalla, no estado
  // global: el proveedor con el que se compra de verdad lo elige cada embarque.
  const proveedorId = parseInt((await searchParams).proveedor ?? '')
  const compararContra = Number.isFinite(proveedorId) ? proveedorId : null

  const [product, configRows, clientes, mlEstado] = await Promise.all([
    db.product.findUnique({
      where: { id },
      include: {
        assemblies: {
          where: { ensamble: whereEnsambleActivo() },
          include: { ensamble: { select: { id: true, nameEs: true, nameEn: true, compatibleModels: true } } },
        },
        esperas: { include: { cliente: { select: { id: true, nombre: true, telefono: true } } }, orderBy: { createdAt: 'asc' } },
        imagenes: { orderBy: [{ orden: 'asc' }, { id: 'asc' }] },
        fichaVenta: true,
        publicaciones: true,
        // El kardex entero, del más viejo al más nuevo: el saldo acumulado se suma en ese orden.
        movimientosStock: {
          orderBy: { id: 'asc' },
          select: {
            id: true, createdAt: true, motivo: true, cantidad: true, nota: true, envioId: true, pedidoId: true,
            pedido: { select: { tipo: true } },
          },
        },
      },
    }),
    db.config.findMany(),
    db.cliente.findMany({ select: { nombre: true }, orderBy: { nombre: 'asc' } }),
    estadoConexionMl(db),
  ])

  if (!product) {
    // Los ensambles salieron de `Product` conservando su id, así que un link o un favorito a
    // /products/<id> de un ensamble viejo sigue llegando acá. Product no reusa ids: si no hay
    // pieza con ese id y sí un ensamble, es el mismo objeto de antes.
    const ensamble = await db.ensamble.findUnique({ where: { id }, select: { id: true } })
    if (ensamble) redirect(`/ensambles/${ensamble.id}`)
    notFound()
  }

  const priceMap = await getSupplierPriceMap(compararContra)
  const supplierOverride = priceMap.get(product.id) ?? null

  const cfg = toConfigMap(configRows)
  const fisico = {
    weightGrams: product.weightGrams,
    dimL:        product.dimL,
    dimA:        product.dimA,
    dimH:        product.dimH,
    margin:      product.margin,
  }
  // Aéreo: siempre 99rpm (ningún otro proveedor llega al mínimo de Shoppre).
  // Marítimo: el proveedor elegido, que es a quien se le compra por barco.
  const forCalc = {
    ...fisico, priceInr: product.priceInr, priceUsd: null, priceIsLanded: false,
    // Precio fijo: el escrito manda, no se recompone desde el margen.
    precioFijo: product.priceLocked ? Number(product.price) : null,
  }
  const forMar = {
    ...fisico,
    priceInr:      product.priceInr,
    priceUsd:      supplierOverride?.priceUsd ?? null,
    priceIsLanded: supplierOverride?.isLanded ?? false,
  }
  // El desglose de la ficha es el AÉREO: es la ruta por la que sale lo que se vende, y de
  // ahí sale el precio. El marítimo aparece como columna de comparación en la tabla de
  // componentes, que es donde la pregunta "¿conviene por barco?" tiene sentido.
  const breakdown = calcLanded(forCalc, cfg, 'aereo')
  const breakdownMar = calcLanded(forMar, cfg, 'maritimo_cbm')
  // La misma ruta aérea con el reenvío por kilo, al ₹/kg de referencia de /config. Sin tarifa
  // de referencia el bloque no aparece. No cambia el precio de venta (sale de Shoppre).
  const tarifaKg = verPorKiloEnCatalogo(cfg) ? tarifaKgReferencia(cfg) : null
  const breakdownKilo = tarifaKg != null
    ? calcLanded(forCalc, cfg, 'aereo', { reenvio: { tipo: 'por_kilo', tarifaKgInr: tarifaKg } })
    : null
  const nombre = nombreInterno(product)
  const traducido = tieneTraduccionPieza(product)
  const sinTraducir = necesitaTraduccionPieza(product)
  const skuInfo = analizarCodigoSku(product.bajajCode, product.sourceUrl)
  const ensamblesTexto = product.assemblies
    .flatMap(a => [a.ensamble.nameEs, a.ensamble.nameEn])
    .filter((s): s is string => Boolean(s))

  return (
    <div className="max-w-7xl space-y-6">

      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2 mb-1">
            <Link href="/products" className="text-gray-500 hover:text-gray-600 text-sm">Productos</Link>
            <span aria-hidden="true" className="text-gray-300">/</span>
            <span className="text-sm text-gray-600 truncate">{nombre}</span>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <h1 className={`text-2xl font-bold text-balance break-words ${product.discontinuedAt ? 'text-gray-500 line-through' : 'text-gray-900'}`}>
              {nombre}
            </h1>
            {/* Va en el título y no en la ficha de costos: el costo sigue calculándose y se
                ve razonable, y esa es justamente la trampa — el número existe pero la compra
                no. Enterarse recién al intentar agregarla al embarque es tarde. */}
            {product.discontinuedAt && (
              <span
                className="text-xs font-semibold px-2.5 py-1 rounded-full bg-red-100 text-red-800"
                title={`Marcada el ${product.discontinuedAt.toISOString().slice(0, 10)}`}
              >
                Descontinuada de fábrica
              </span>
            )}
          </div>
          {product.discontinuedAt && (
            <p className="text-sm text-red-700 mt-1">
              Bajaj no la fabrica más: no la consigue ningún proveedor, así que no entra en embarques ni en
              presupuestos.{product.stock > 0 && ` Te quedan ${product.stock} en stock — eso sí se puede vender.`}
            </p>
          )}
          {traducido && (
            <p className="text-sm text-gray-500 mt-0.5">{product.nameEs}</p>
          )}
          {(() => {
            const tags = parseEtiquetas(product.etiquetas)
            return tags.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5 mt-1.5" aria-label="Etiquetas y otros nombres en español">
                {tags.map(t => (
                  <span
                    key={t}
                    className="text-xs px-2 py-0.5 rounded-full bg-gray-100 text-gray-600 border border-gray-200"
                  >
                    {t}
                  </span>
                ))}
              </div>
            ) : null
          })()}
          {product.bajajCode && (
            <div className="flex flex-wrap items-center gap-2 mt-1">
              <p className="text-sm font-mono text-gray-500">
                {product.bajajCode}{product.altSku && <span className="text-gray-500"> · alt {product.altSku}</span>}
              </p>
              <span className={`text-[11px] font-medium px-2 py-0.5 rounded-full ${
                skuInfo.esCodigoBajajOem
                  ? 'bg-slate-100 text-slate-700'
                  : 'bg-purple-100 text-purple-800'
              }`}>
                {skuInfo.etiqueta}
              </span>
            </div>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Link
            href={`/products/${id}/edit`}
            className="px-3 py-1.5 text-sm border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors"
          >
            Editar
          </Link>
          <DeleteButton
            action={deleteProduct.bind(null, id, true)}
            confirmMessage={`¿Eliminar "${nombre}"?`}
          />
        </div>
      </div>

      {/* Imagen del producto (con opción de descarga) */}
      {product.imageUrl && (
        <AssemblyImage src={product.imageUrl} name={nombre} />
      )}

      {/* Info general */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-6">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-sm">
          <div>
            <p className="text-gray-500 text-xs uppercase tracking-wide mb-1">Modelos</p>
            <p className="font-medium text-gray-900" title={toModelIds(product.compatibleModels).length ? toModelIds(product.compatibleModels).map(shortModel).join(', ') : undefined}>
              {toModelIds(product.compatibleModels).length ? formatModels(toModelIds(product.compatibleModels)) : '—'}
            </p>
          </div>
          <div>
            <p className="text-gray-500 text-xs uppercase tracking-wide mb-1">Peso</p>
            <p className="font-medium text-gray-900">{product.weightGrams != null ? `${product.weightGrams} g` : '—'}</p>
            {/* Cubre peso Y dimensiones: se miden juntos. */}
            <IndicadorMedido medidoAt={product.medidoAt} base={product.medidaBase} className="mt-1" />
          </div>
          <div>
            <p className="text-gray-500 text-xs uppercase tracking-wide mb-1">Dimensiones (cm)</p>
            <p className="font-medium text-gray-900">
              {/* Medidas parciales se muestran con "?" en lo que falta: esconderlas todas ocultaba lo cargado. */}
              {product.dimL == null && product.dimA == null && product.dimH == null
                ? '—'
                : [product.dimL, product.dimA, product.dimH].map(v => v ?? '?').join(' × ')}
            </p>
          </div>
          <div>
            <p className="text-gray-500 text-xs uppercase tracking-wide mb-1">Stock</p>
            <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${
              product.stock === 0 ? 'bg-red-100 text-red-700'
                : product.stock < 5 ? 'bg-yellow-100 text-yellow-700'
                : 'bg-green-100 text-green-700'
            }`}>
              {product.stock} uds.
            </span>
          </div>
          <div>
            <p className="text-gray-500 text-xs uppercase tracking-wide mb-1">Ubicación</p>
            <p className="font-medium text-gray-900">
              <span className="font-mono">{product.ubicacion ?? 'sin asignar'}</span>
              <span className="block text-xs font-normal text-gray-600">
                {product.contadoAt
                  ? `Contada el ${product.contadoAt.toLocaleDateString('es-VE', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'America/Caracas' })}`
                  : 'Nunca contada'}
              </span>
            </p>
          </div>
          {product.sourceUrl && (
            <div className="sm:col-span-2">
              <p className="text-gray-500 text-xs uppercase tracking-wide mb-1">Fuente</p>
              <a href={product.sourceUrl} target="_blank" rel="noopener noreferrer"
                className="text-brand-600 hover:underline text-xs break-all">
                {product.sourceUrl}
                <span aria-hidden="true"> ↗</span>
                <span className="sr-only"> (abre en otra pestaña)</span>
              </a>
            </div>
          )}
        </div>
        {(product.description || product.notes) && (
          <div className="mt-4 pt-4 border-t border-gray-100 space-y-2">
            {product.description && <p className="text-sm text-gray-700">{product.description}</p>}
            {product.notes && <p className="text-xs text-gray-500 italic">{product.notes}</p>}
          </div>
        )}
      </div>

      {/* Desglose de costos */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-6">
        <h2 className="font-semibold text-gray-900 mb-4">Desglose de costo</h2>

        {!breakdown ? (
          <p className="text-sm text-gray-500">Completá el precio en India (₹) y el peso para ver el cálculo.</p>
        ) : (
          <div className="space-y-1 text-sm">
            <div className="flex justify-between py-1.5 border-b border-gray-50">
              <span className="text-gray-600">
                {supplierOverride != null ? 'Precio proveedor' : 'Precio India'}
                {supplierOverride?.isLanded && (
                  <span className="ml-1.5 text-[10px] font-semibold uppercase tracking-wide text-green-700 bg-green-50 px-1.5 py-0.5 rounded">
                    Landed
                  </span>
                )}
              </span>
              <span className="font-mono text-gray-500">
                {supplierOverride != null
                  ? `$${supplierOverride.priceUsd.toFixed(2)}`
                  : product.priceInr != null ? `₹${product.priceInr}` : '—'}
              </span>
            </div>
            <div className="flex justify-between py-1.5">
              <span className="text-gray-600">Producto (USD)</span>
              <span className="font-mono">${breakdown.productCostUsd.toFixed(2)}</span>
            </div>
                <div className="flex justify-between py-1.5">
                  <span className="text-gray-600">Envío Shoppre India → USA</span>
                  <span className="font-mono">${breakdown.shoppreShippingUsd.toFixed(2)}</span>
                </div>
                <div className="flex justify-between py-1.5">
                  <span className="text-gray-600">Seguro Shoppre</span>
                  <span className="font-mono">${breakdown.insuranceUsd.toFixed(2)}</span>
                </div>
                <div className="flex justify-between py-1.5">
                  <span className="text-gray-600">Flete marítimo Miami → CCS</span>
                  <span className="font-mono">${breakdown.maritimeUsd.toFixed(2)}</span>
                </div>
            <div className="flex justify-between py-2 border-t border-gray-200 font-semibold text-gray-900">
              <span>✈️ Costo landed (USD)</span>
              <span className="font-mono">${breakdown.landedCostUsd.toFixed(2)}</span>
            </div>

            {/* La misma pieza por la otra ruta. No cambia el precio de venta (eso sale del
                aéreo, que es por donde salen los pedidos), pero es la respuesta a si
                conviene traerla por barco para stock. */}
            <div className="mt-2 rounded-lg bg-sky-50 border border-sky-100 px-3 py-2 space-y-1">
              <div className="flex justify-between text-sky-900">
                <span>🚢 Landed por mar (CBM)</span>
                <span className="font-mono font-semibold">
                  {breakdownMar ? `$${breakdownMar.landedCostUsd.toFixed(2)}` : '—'}
                </span>
              </div>
              <div className="flex justify-between text-xs text-sky-700">
                <span>{breakdownMar?.volumeM3 != null ? `${breakdownMar.volumeM3.toFixed(3)} m³ · flete $${breakdownMar.maritimeUsd.toFixed(2)}` : 'Faltan dimensiones'}</span>
                {breakdownMar && breakdown.landedCostUsd > 0 && (
                  <span className={`font-semibold ${
                    breakdownMar.landedCostUsd < breakdown.landedCostUsd ? 'text-green-700' : 'text-red-600'
                  }`}>
                    {breakdownMar.landedCostUsd < breakdown.landedCostUsd ? '−' : '+'}
                    {Math.abs(((breakdownMar.landedCostUsd - breakdown.landedCostUsd) / breakdown.landedCostUsd) * 100).toFixed(0)}% vs aéreo
                  </span>
                )}
              </div>
            </div>

            {/* La misma pieza por el reenvío por kilo, al ₹/kg de referencia: cuánto costaría,
                a qué precio saldría con el mismo margen y qué margen deja el precio de hoy. */}
            {tarifaKg != null && (() => {
              const precioHoy = breakdown.priceUsd ?? parseFloat(product.price.toString())
              const margenHoy = breakdownKilo && precioHoy > 0 ? 1 - breakdownKilo.landedCostUsd / precioHoy : null
              const delta = breakdownKilo && breakdown.landedCostUsd > 0
                ? (breakdownKilo.landedCostUsd - breakdown.landedCostUsd) / breakdown.landedCostUsd
                : null
              return (
                <div className="mt-2 rounded-lg bg-amber-50 border border-amber-100 px-3 py-2 space-y-1">
                  <div className="flex justify-between text-amber-900">
                    <span>✈️ Landed por el reenvío por kilo</span>
                    <span className="font-mono font-semibold">
                      {breakdownKilo ? `$${breakdownKilo.landedCostUsd.toFixed(2)}` : '—'}
                    </span>
                  </div>
                  <div className="flex justify-between text-xs text-amber-800">
                    <span>
                      {breakdownKilo
                        ? `₹${tarifaKg}/kg · tramo a USA $${breakdownKilo.shoppreShippingUsd.toFixed(2)}, sin seguro`
                        : 'Falta el peso'}
                    </span>
                    {delta != null && (
                      <span className={`font-semibold ${delta < 0 ? 'text-green-700' : 'text-red-600'}`}>
                        {delta < 0 ? '−' : '+'}{Math.abs(delta * 100).toFixed(0)}% vs Shoppre
                      </span>
                    )}
                  </div>
                  {breakdownKilo && (
                    <div className="flex justify-between text-xs text-amber-800">
                      <span>
                        Venta al mismo margen {breakdownKilo.priceUsd != null ? `$${breakdownKilo.priceUsd.toFixed(2)}` : '—'}
                      </span>
                      <span className={margenHoy != null && margenHoy < 0 ? 'font-semibold text-red-600' : ''}>
                        Margen al precio de hoy {margenHoy != null ? `${(margenHoy * 100).toFixed(1)}%` : '—'}
                      </span>
                    </div>
                  )}
                  <p className="text-[11px] text-amber-700">
                    Sin el redondeo a 0,5 kg ni el reempaque, que son por caja.
                  </p>
                </div>
              )
            })()}

            <div className="flex justify-between py-1.5 border-t border-gray-100 text-gray-600">
              <span>Margen</span>
              <span>{product.margin != null ? `${+(product.margin * 100).toFixed(2)}%` : '—'}</span>
            </div>
            <div className="flex justify-between py-2 text-brand-700 font-bold text-base">
              <span>Precio venta (USD)</span>
              <span>${(breakdown.priceUsd ?? parseFloat(product.price.toString())).toFixed(2)}</span>
            </div>
            {breakdown.priceBcv != null && (
              <div className="flex justify-between py-1.5 text-gray-700 font-semibold">
                <span title="Precio a COTIZAR en USD cuando se cobra a tasa oficial: precio de venta + la brecha del día, redondeada al escalón de 5% arriba">
                  Precio a cotizar (BCV)
                </span>
                <span>${breakdown.priceBcv.priceUsdBcv.toFixed(2)}</span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Forma parte de */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-6">
        <h2 className="font-semibold text-gray-900 mb-3">Forma parte de</h2>
        {product.assemblies.length === 0 ? (
          <p className="text-sm text-gray-500">No asignado a ningún ensamble.</p>
        ) : (
          <div className="space-y-2 mb-1">
            {product.assemblies.map(a => (
              <div key={a.id} className="flex flex-wrap items-center justify-between gap-x-3 text-sm">
                <Link href={`/ensambles/${a.ensamble.id}`} className="text-brand-600 hover:underline font-medium">
                  {nombreEnsambleInterno(a.ensamble)}
                  <span className="ml-2 text-xs font-normal text-gray-500">
                    {formatModels(toModelIds(a.ensamble.compatibleModels))}
                  </span>
                </Link>
                <span className="text-xs text-gray-500">
                  {a.groupName && `Grupo: ${a.groupName} · `}{a.quantity}×
                </span>
              </div>
            ))}
          </div>
        )}
        <AddToAssemblyForm
          productId={id}
          action={addToAssembly}
        />
      </div>

      {sinTraducir && (
        <TraduccionesIA
          grupos={[{
            key: `pieza-${product.id}`,
            titulo: 'Esta pieza',
            piezas: [{
              id: product.id,
              bajajCode: product.bajajCode,
              nameEs: product.nameEs,
              nameEn: product.nameEn,
              etiquetas: product.etiquetas,
              compatibleModels: product.compatibleModels,
              groupName: ensamblesTexto[0] ?? null,
            }],
          }]}
          revalidate={`/products/${product.id}`}
          titulo="Traducir esta pieza al español"
          contexto="esta pieza"
        />
      )}

      {(() => {
        const toPubDto = (canal: 'mercadolibre' | 'facebook'): PublicacionCanalDTO | null => {
          const p = product.publicaciones.find(x => esCanalVenta(x.canal) && x.canal === canal)
          if (!p) return null
          return {
            id: p.id,
            canal,
            habilitada: p.habilitada,
            estadoExterno: p.estadoExterno as EstadoExterno,
            externalId: p.externalId,
            externalUrl: p.externalUrl,
            tipoPublicacion: esTipoMl(p.tipoPublicacion) ? p.tipoPublicacion : null,
            categoriaExterna: p.categoriaExterna,
            comisionPctOverride: p.comisionPctOverride != null ? Number(p.comisionPctOverride) : null,
            precioPublicado: p.precioPublicado != null ? Number(p.precioPublicado) : null,
            escalonPublicado: p.escalonPublicado != null ? Number(p.escalonPublicado) : null,
            stockPublicado: p.stockPublicado,
            contenidoHash: p.contenidoHash,
            ultimoError: p.ultimoError,
            ultimoSyncAt: p.ultimoSyncAt ? p.ultimoSyncAt.toISOString() : null,
          }
        }
        return (
          <FichaVentaPanel
            productId={product.id}
            producto={{
              nameEs: product.nameEs,
              nameEn: product.nameEn,
              etiquetas: product.etiquetas,
              bajajCode: product.bajajCode,
              altSku: product.altSku,
              sourceUrl: product.sourceUrl,
              compatibleModels: product.compatibleModels,
              description: product.description,
              ensambles: ensamblesTexto,
              price: Number(product.price),
              stock: product.stock,
              discontinuedAt: product.discontinuedAt ? product.discontinuedAt.toISOString() : null,
            }}
            fotos={product.imagenes.map(i => ({ id: i.id, url: i.url, orden: i.orden, etiqueta: i.etiqueta }))}
            ficha={product.fichaVenta ? {
              titulo: product.fichaVenta.titulo,
              descripcion: product.fichaVenta.descripcion,
              tipoProducto: product.fichaVenta.tipoProducto,
              marca: product.fichaVenta.marca,
              condicion: product.fichaVenta.condicion,
              listoParaPublicar: product.fichaVenta.listoParaPublicar,
            } : null}
            mlPub={toPubDto('mercadolibre')}
            fbPub={toPubDto('facebook')}
            cfg={cfg}
            mlTipoDefault={mlTipoDefault(cfg)}
            mlConectado={mlEstado.conectado}
          />
        )
      })()}

      <ListaEspera
        productId={product.id}
        pieza={product.bajajCode ? `${product.nameEs} (${product.bajajCode})` : product.nameEs}
        stock={product.stock}
        esperas={product.esperas}
        clientes={clientes.map(c => c.nombre)}
      />

      <MovimientosStock movs={product.movimientosStock} />

    </div>
  )
}

type MovStockFila = {
  id: number; createdAt: Date; motivo: string; cantidad: number; nota: string | null
  envioId: number | null; pedidoId: number | null; pedido: { tipo: string } | null
}

// El kardex de la pieza (lib/stock.ts), el más nuevo arriba, con el saldo después de cada uno.
function MovimientosStock({ movs }: { movs: MovStockFila[] }) {
  const filas: (MovStockFila & { saldo: number })[] = []
  for (const m of movs) filas.unshift({ ...m, saldo: (filas[0]?.saldo ?? 0) + m.cantidad })
  return (
    <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-6">
      <h2 className="font-semibold text-gray-900 mb-3">Movimientos de stock</h2>
      {filas.length === 0 ? (
        <p className="text-sm text-gray-500">Sin movimientos: nunca tuvo stock.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-gray-500 uppercase tracking-wide">
                <th scope="col" className="py-2 pr-4 font-medium">Fecha</th>
                <th scope="col" className="py-2 pr-4 font-medium">Motivo</th>
                <th scope="col" className="py-2 pr-4 font-medium text-right">Cantidad</th>
                <th scope="col" className="py-2 pr-4 font-medium text-right">Saldo</th>
                <th scope="col" className="py-2 font-medium">Detalle</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {filas.map(m => (
                <tr key={m.id}>
                  <td className="py-2 pr-4 whitespace-nowrap text-gray-600">
                    {m.createdAt.toLocaleDateString('es-VE', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'America/Caracas' })}
                  </td>
                  <td className="py-2 pr-4 whitespace-nowrap text-gray-900">{MOTIVO_STOCK_LABEL[m.motivo as MotivoStock] ?? m.motivo}</td>
                  <td className={`py-2 pr-4 text-right font-mono tabular-nums ${m.cantidad > 0 ? 'text-green-700' : 'text-red-700'}`}>
                    {m.cantidad > 0 ? `+${m.cantidad}` : `−${-m.cantidad}`}
                  </td>
                  <td className="py-2 pr-4 text-right font-mono tabular-nums text-gray-900">{m.saldo}</td>
                  <td className="py-2 text-gray-600">
                    <span className="flex flex-wrap gap-x-3">
                      {m.envioId != null && <Link href={`/envios/${m.envioId}`} className="text-brand-600 hover:underline">Caja #{m.envioId}</Link>}
                      {m.pedidoId != null && (
                        <Link href={`/${m.pedido?.tipo === 'venta' ? 'ventas' : 'presupuestos'}/${m.pedidoId}`} className="text-brand-600 hover:underline">
                          {m.pedido?.tipo === 'venta' ? 'Venta' : 'Pedido'} #{m.pedidoId}
                        </Link>
                      )}
                      {m.nota && <span>{m.nota}</span>}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

function CompareRow({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex justify-between">
      <dt className="text-gray-600">{label}</dt>
      <dd className="font-mono text-gray-800">${value.toFixed(2)}</dd>
    </div>
  )
}
