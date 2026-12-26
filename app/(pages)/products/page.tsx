import { db } from '@/lib/db'
import Link from 'next/link'
import ProductRow, { type EnsambleDePieza } from '@/components/ProductRow'
import { costHeaders } from '@/lib/cost-columns'
import CatalogFilters from '@/components/CatalogFilters'
import { getCatalogFilters, whereEnsambleActivo, whereModel } from '@/lib/catalog'
import { searchModels, fullModel, toModelIds } from '@/lib/modelo'
import { type ConfigMap } from '@/lib/calc'
import { getSupplierPriceMap } from '@/lib/suppliers'
import { toConfigMap } from '@/lib/config'
import { toInt } from '@/lib/parse'
import { nombreEnsambleInterno } from '@/lib/nombres'
import { codigoContiene } from '@/lib/alt-sku'
import { verPorKiloEnCatalogo } from '@/lib/reenvio'

export const metadata = { title: 'Productos' }

interface SearchParams {
  search?: string
  model?: string
  page?: string
  lowStock?: string
  /** Contra qué proveedor comparar la columna 🚢. Es un filtro de ESTA pantalla, no un
   *  estado global: el proveedor de verdad lo elige cada embarque. */
  proveedor?: string
  /** 'si' = solo piezas pesadas y medidas a mano, 'no' = solo las estimadas. */
  medido?: string
}

/** Los ensambles de una pieza, uno por ensamble aunque la pieza esté en varios de sus grupos. */
function ensamblesDe(filas: { groupName: string; quantity: number; ensamble: { id: number; nameEs: string | null; nameEn: string; compatibleModels: string } }[]): EnsambleDePieza[] {
  const porId = new Map<number, EnsambleDePieza>()
  for (const f of filas) {
    const previo = porId.get(f.ensamble.id)
    if (previo) {
      if (f.groupName && !previo.grupos.includes(f.groupName)) previo.grupos.push(f.groupName)
      continue
    }
    porId.set(f.ensamble.id, {
      id: f.ensamble.id,
      nameEs: nombreEnsambleInterno(f.ensamble),
      // Dos ensambles "Spark Plugs" se distinguen solo por la moto: sin ella la lista no sirve.
      models: toModelIds(f.ensamble.compatibleModels),
      grupos: f.groupName ? [f.groupName] : [],
      quantity: f.quantity,
    })
  }
  return [...porId.values()]
}

export default async function ProductsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams
  const search = sp.search ?? ''
  const model = sp.model ?? ''
  const onlyLowStock = sp.lowStock === '1'
  const medido = sp.medido === 'si' || sp.medido === 'no' || sp.medido === 'sin_base' ? sp.medido : ''
  // `parseInt('abc')` da NaN y NaN sobrevive a Math.max, así que entraba como
  // `skip: NaN` y Prisma tiraba: un 500 servible desde la barra de direcciones.
  const page = Math.max(1, toInt(sp.page) ?? 1)
  const limit = 20

  // El buscador también encuentra por moto ("n250", "dual abs"): el texto se traduce a
  // motos conocidas y de ahí a sus etiquetas, que es lo que guarda compatibleModels.
  const modelSearchLabels = searchModels(search).map(fullModel)

  const where = {
    AND: [
      search ? {
        OR: [
          { nameEs: { contains: search, mode: 'insensitive' as const } },
          { nameEn: { contains: search, mode: 'insensitive' as const } },
          { etiquetas: { contains: search, mode: 'insensitive' as const } },
          ...codigoContiene(search),
          ...modelSearchLabels.map(label => ({ compatibleModels: { contains: label, mode: 'insensitive' as const } })),
        ]
      } : {},
      whereModel(model),
      onlyLowStock ? { stock: { lt: 5 } } : {},
      medido === 'si' ? { medidoAt: { not: null } } : medido === 'no' ? { medidoAt: null }
        // Medidas a mano sin base conocida: las que hay que re-medir en el próximo conteo.
        : medido === 'sin_base' ? { medidoAt: { not: null }, medidaBase: null } : {},
    ],
  }

  const proveedorId = parseInt(sp.proveedor ?? '')
  const compararContra = Number.isFinite(proveedorId) ? proveedorId : null

  const [products, total, configRows, filters, priceMap, suppliers] = await Promise.all([
    db.product.findMany({
      where,
      skip: (page - 1) * limit,
      take: limit,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      include: {
        // Una misma pieza puede estar en varios grupos de un mismo ensamble (la unicidad es
        // ensambleId+productId+groupName): se colapsa por ensamble más abajo.
        assemblies: {
          where: { ensamble: whereEnsambleActivo() },
          orderBy: { ensamble: { nameEs: 'asc' } },
          select: {
            groupName: true,
            quantity: true,
            ensamble: { select: { id: true, nameEs: true, nameEn: true, compatibleModels: true } },
          },
        },
      },
    }),
    db.product.count({ where }),
    db.config.findMany(),
    getCatalogFilters(model, { categorias: false }),
    getSupplierPriceMap(compararContra),
    // Va dentro de la tanda: quedaba colgando después del Promise.all y era, sola, un
    // viaje entero a us-west-2 sin que nada dependiera de ella.
    db.supplier.findMany({ select: { id: true, name: true }, orderBy: { name: 'asc' } }),
  ])
  const supplierName = suppliers.find(s => s.id === compararContra)?.name ?? null

  const cfg = toConfigMap(configRows)
  const totalPages = Math.ceil(total / limit)

  // Preserva todos los filtros activos en los links de paginación.
  const pageUrl = (p: number) => {
    const params = new URLSearchParams()
    if (search) params.set('search', search)
    if (model) params.set('model', model)
    if (onlyLowStock) params.set('lowStock', '1')
    if (medido) params.set('medido', medido)
    if (compararContra != null) params.set('proveedor', String(compararContra))
    params.set('page', String(p))
    return `/products?${params.toString()}`
  }

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-bold text-gray-900">Productos</h1>

          {/* Las dos rutas se muestran siempre, lado a lado: el precio de venta sale del
              aéreo (siempre 99rpm), y el marítimo está al lado para decidir dónde
              abastecerse. Contra QUIÉN se compara el marítimo es un filtro de esta
              pantalla — el proveedor real lo elige cada embarque. */}
          <span className="text-xs font-medium text-gray-500 bg-gray-100 px-2 py-1 rounded-full">
            ✈️ 99rpm · 🚢 {supplierName ?? '99rpm'}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link href="/products/discontinued" className="bg-gray-100 text-gray-700 px-4 py-2 rounded-lg text-sm font-medium hover:bg-gray-200 transition-colors">
            Descontinuadas
          </Link>
          <Link href="/products/import" className="bg-gray-100 text-gray-700 px-4 py-2 rounded-lg text-sm font-medium hover:bg-gray-200 transition-colors">
            Importar JSON
          </Link>
          <Link href="/products/new" className="bg-brand-600 text-white px-4 py-2 rounded-lg text-sm font-medium hover:bg-brand-700 transition-colors">
            + Nuevo Producto
          </Link>
        </div>
      </div>

      {/* Filtros: modelo + buscador (nombre, SKU o moto) + stock bajo */}
      <CatalogFilters
        basePath="/products"
        models={filters.models}
        current={{ model, search, lowStock: onlyLowStock, medido }}
        showLowStock
        showMedido
        suppliers={suppliers}
        currentSupplierId={compararContra}
        searchPlaceholder="Buscar por nombre, código o modelo..."
      />

      <div className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-x-auto">
        {products.length === 0 ? (
          // Con filtros puestos, "sin productos" no es un catálogo vacío: es que nada coincide.
          search || model || onlyLowStock || medido ? (
            <div className="text-center py-16 text-gray-500">
              <p className="text-lg">Ningún producto coincide con los filtros</p>
              <p className="text-sm mt-1">
                <Link href="/products" className="text-brand-600 hover:underline">Limpiar filtros</Link>
              </p>
            </div>
          ) : (
            <div className="text-center py-16 text-gray-500">
              <p className="text-lg">Sin productos</p>
              <p className="text-sm mt-1">
                <Link href="/products/new" className="text-brand-600 hover:underline">Agregar el primero</Link>
              </p>
            </div>
          )
        ) : (
          <table className="w-full text-sm whitespace-nowrap">
            <thead className="bg-gray-50 border-b border-gray-100">
              <tr>
                <th className="text-left px-4 py-3 font-medium text-gray-500">Código</th>
                <th className="text-left px-4 py-3 font-medium text-gray-500">Nombre</th>
                <th className="text-left px-4 py-3 font-medium text-gray-500">Modelos</th>
                <th className="text-right px-4 py-3 font-medium text-gray-500"><abbr title="Peso en gramos" className="no-underline">g</abbr></th>
                {/* Las columnas de costo (ver costHeaders). El bloque por kilo va con tarifa de
                    referencia: ProductRow decide lo mismo con el mismo cfg. */}
                {costHeaders('list', { porKilo: verPorKiloEnCatalogo(cfg) }).map(c => (
                  <th key={c.label} className={c.className} title={c.title}>{c.label}</th>
                ))}
                <th className="text-right px-4 py-3 font-medium text-gray-500 border-l border-gray-100">Stock</th>
                <th className="text-right px-4 py-3 font-medium text-gray-500">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {products.map((product) => (
                <ProductRow
                  key={product.id}
                  cfg={cfg}
                  activeSupplierId={compararContra}
                  product={{
                    id: product.id,
                    nameEs: product.nameEs,
                    nameEn: product.nameEn,
                    bajajCode: product.bajajCode,
                    models: toModelIds(product.compatibleModels),
                    priceInr: product.priceInr,
                    priceUsd: priceMap.get(product.id)?.priceUsd ?? null,
                    priceIsLanded: priceMap.get(product.id)?.isLanded ?? false,
                    weightGrams: product.weightGrams,
                    dimL: product.dimL,
                    dimA: product.dimA,
                    dimH: product.dimH,
                    medidaBase: product.medidaBase,
                    margin: product.margin,
                    price: parseFloat(product.price.toString()),
                    priceLocked: product.priceLocked,
                    descontinuada: product.discontinuedAt != null,
                    medidoAt: product.medidoAt?.toISOString() ?? null,
                    stock: product.stock,
                    assemblies: ensamblesDe(product.assemblies),
                  }}
                />
              ))}
            </tbody>
          </table>
        )}
      </div>

      {totalPages > 1 && (
        <nav aria-label="Páginas" className="flex flex-wrap items-center justify-between gap-3 mt-4">
          <p className="text-sm text-gray-500">{total} productos — página {page} de {totalPages}</p>
          <div className="flex gap-2">
            {page > 1 && (
              <Link href={pageUrl(page - 1)} className="px-3 py-1.5 text-sm border border-gray-300 rounded-lg hover:bg-gray-50">
                Anterior
              </Link>
            )}
            {page < totalPages && (
              <Link href={pageUrl(page + 1)} className="px-3 py-1.5 text-sm border border-gray-300 rounded-lg hover:bg-gray-50">
                Siguiente
              </Link>
            )}
          </div>
        </nav>
      )}
    </div>
  )
}
