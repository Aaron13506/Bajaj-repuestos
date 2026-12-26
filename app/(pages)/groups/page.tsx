import { db } from '@/lib/db'
import Link from 'next/link'
import { getCatalogFilters, whereEnsambleActivo, whereModel } from '@/lib/catalog'
import { formatModels, modelById, modelByLabel, toModelIds } from '@/lib/modelo'
import CatalogFilters from '@/components/CatalogFilters'
import { toInt } from '@/lib/parse'
import { nombreEnsambleInterno, nombreInterno, tieneTraduccionEnsamble, tieneTraduccionPieza } from '@/lib/nombres'
import { codigoContiene } from '@/lib/alt-sku'

export const metadata = { title: 'Ensambles' }

interface SearchParams {
  model?: string
  category?: string
  search?: string
  page?: string
}

export default async function GroupsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams
  const model = sp.model ?? ''
  const modelId = (modelById(model) ?? modelByLabel(model))?.id
  const category = sp.category ?? ''
  const search = sp.search ?? ''
  // NaN sobrevive a Math.max y entra como `skip: NaN`, que Prisma rechaza: `?page=x`
  // era un 500 servible desde la URL.
  const page = Math.max(1, toInt(sp.page) ?? 1)
  const limit = 25

  const where = {
    AND: [
      whereEnsambleActivo(),
      whereModel(model),
      category
        ? {
            OR: [
              { nameEn: { equals: category, mode: 'insensitive' as const } },
              { nameEn: { startsWith: `${category} |`, mode: 'insensitive' as const } },
              { nameEs: { equals: category, mode: 'insensitive' as const } },
            ],
          }
        : {},
      search
        ? {
            OR: [
              { nameEs: { contains: search, mode: 'insensitive' as const } },
              { nameEn: { contains: search, mode: 'insensitive' as const } },
              {
                componentes: {
                  some: {
                    product: {
                      OR: [
                        { nameEs: { contains: search, mode: 'insensitive' as const } },
                        { nameEn: { contains: search, mode: 'insensitive' as const } },
                        { etiquetas: { contains: search, mode: 'insensitive' as const } },
                        ...codigoContiene(search),
                      ],
                    },
                  },
                },
              },
            ],
          }
        : {},
    ],
  }

  const [groups, total, filters] = await Promise.all([
    db.ensamble.findMany({
      where,
      skip: (page - 1) * limit,
      take: limit,
      orderBy: [{ nameEn: 'asc' }, { id: 'asc' }],
      include: {
        componentes: {
          include: { product: { select: { id: true, nameEs: true, nameEn: true, bajajCode: true, price: true } } },
          orderBy: [{ groupName: 'asc' }, { sortOrder: 'asc' }, { id: 'asc' }],
        },
      },
    }),
    db.ensamble.count({ where }),
    getCatalogFilters(model),
  ])

  const totalPages = Math.ceil(total / limit)
  const hasFilters = !!(model || category || search)

  // Preserva los filtros en los links de paginación.
  const qs = (p: number) => {
    const params = new URLSearchParams()
    if (model) params.set('model', model)
    if (category) params.set('category', category)
    if (search) params.set('search', search)
    params.set('page', String(p))
    return `/groups?${params.toString()}`
  }

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
        <h1 className="text-2xl font-bold text-gray-900">Ensambles</h1>
        <Link href="/ensambles/new" className="bg-brand-600 text-white px-4 py-2 rounded-lg text-sm font-medium hover:bg-brand-700 transition-colors">
          + Nuevo ensamble
        </Link>
      </div>

      {/* Filtros: Modelo → Categoría (cascada) + buscador */}
      <CatalogFilters
        basePath="/groups"
        models={filters.models}
        categories={filters.categories}
        current={{ model, category, search }}
      />

      {total > 0 && (
        <p className="text-sm text-gray-500 mb-3">
          {total} {total === 1 ? 'ensamble' : 'ensambles'}
          {totalPages > 1 && ` — página ${page} de ${totalPages}`}
        </p>
      )}

      {groups.length === 0 ? (
        <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-16 text-center text-gray-500">
          <p className="text-lg">{hasFilters ? 'Ningún ensamble coincide con los filtros' : 'Sin ensambles'}</p>
          <p className="text-sm mt-1">
            {hasFilters
              ? <>Probá con otros filtros o <Link href="/groups" className="text-brand-600 hover:underline">limpiá los filtros</Link>.</>
              : <Link href="/ensambles/new" className="text-brand-600 hover:underline">Crear el primero</Link>}
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {groups.map((group) => {
            const modelos = toModelIds(group.compatibleModels)
            const href = `/ensambles/${group.id}${modelId && modelos.includes(modelId) ? `?modelo=${modelId}` : ''}`
            const subGroups = new Map<string, typeof group.componentes>()
            for (const comp of group.componentes) {
              const key = comp.groupName || 'Sin sub-grupo'
              if (!subGroups.has(key)) subGroups.set(key, [])
              subGroups.get(key)!.push(comp)
            }

            return (
              <div key={group.id} className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
                {/* Header del ensamble */}
                <div className="flex flex-wrap items-center justify-between px-4 sm:px-6 py-4 border-b border-gray-100 gap-x-4 gap-y-2">
                  <div className="flex items-center gap-3 min-w-0">
                    {group.imageUrl && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={group.imageUrl}
                        alt=""
                        loading="lazy"
                        className="w-14 h-14 object-contain rounded-lg border border-gray-100 bg-white shrink-0"
                      />
                    )}
                    <div className="min-w-0">
                      <Link href={href} className="font-semibold text-gray-900 hover:text-brand-600">
                        {nombreEnsambleInterno(group)}
                      </Link>
                      {modelos.length > 0 && (
                        <span className="ml-2 text-xs font-medium text-brand-600 bg-brand-50 px-2 py-0.5 rounded-full">{formatModels(modelos)}</span>
                      )}
                      {tieneTraduccionEnsamble(group) && (
                        <p className="text-xs text-gray-500 truncate">{group.nameEs}</p>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <span className="text-xs text-gray-500">
                      {group.componentes.length} {group.componentes.length === 1 ? 'pieza' : 'piezas'}
                      {subGroups.size > 0 && ` · ${subGroups.size} ${subGroups.size === 1 ? 'sub-grupo' : 'sub-grupos'}`}
                    </span>
                    <Link href={href} className="text-sm text-brand-600 hover:text-brand-800 font-medium">
                      Editar
                    </Link>
                  </div>
                </div>

                {/* Sub-grupos y productos */}
                {subGroups.size > 0 && (
                  <div className="divide-y divide-gray-50">
                    {Array.from(subGroups.entries()).map(([subGroup, items]) => (
                      <div key={subGroup} className="px-4 sm:px-6 py-3">
                        <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">{subGroup}</p>
                        <div className="space-y-1">
                          {items.map((comp) => (
                            <div key={comp.id} className="flex items-center justify-between text-sm">
                              <div className="flex items-center gap-2 min-w-0">
                                <span className="text-gray-500 text-xs w-5 text-right shrink-0">{comp.quantity}×</span>
                                <Link href={`/products/${comp.product.id}`} title={nombreInterno(comp.product)} className="text-gray-800 hover:text-brand-600 truncate">
                                  {nombreInterno(comp.product)}
                                </Link>
                                {tieneTraduccionPieza(comp.product) && (
                                  <span className="text-xs text-gray-500 truncate">· {comp.product.nameEs}</span>
                                )}
                                {comp.product.bajajCode && (
                                  <span className="text-xs font-mono text-gray-500 shrink-0">{comp.product.bajajCode}</span>
                                )}
                              </div>
                              <span className="text-gray-500 text-xs shrink-0">
                                ${parseFloat(comp.product.price.toString()).toFixed(2)}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {totalPages > 1 && (
        <nav aria-label="Páginas" className="flex flex-wrap items-center justify-between gap-3 mt-4">
          <p className="text-sm text-gray-500">página {page} de {totalPages}</p>
          <div className="flex gap-2">
            {page > 1 && (
              <Link href={qs(page - 1)} className="px-3 py-1.5 text-sm border border-gray-300 rounded-lg hover:bg-gray-50">
                Anterior
              </Link>
            )}
            {page < totalPages && (
              <Link href={qs(page + 1)} className="px-3 py-1.5 text-sm border border-gray-300 rounded-lg hover:bg-gray-50">
                Siguiente
              </Link>
            )}
          </div>
        </nav>
      )}
    </div>
  )
}
