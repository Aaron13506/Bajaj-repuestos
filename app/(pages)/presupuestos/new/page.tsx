import { db } from '@/lib/db'
import { toModelIds } from '@/lib/modelo'
import { whereEnsambleActivo } from '@/lib/catalog'
import { cabeceraDeLinea, nombreEnsamble } from '@/lib/linea-pedido'
import { nombreEnsambleInterno } from '@/lib/nombres'
import { type BundlePiece } from '@/lib/bundle'
import Link from 'next/link'
import { plazoExpress, viaDe } from '@/lib/express'
import { getConfig } from '@/lib/config-db'
import { reenvioPorDefecto, tarifaKgReferencia } from '@/lib/reenvio'
import PresupuestoBuilder from '@/components/PresupuestoBuilder'
import { createPresupuesto } from '../actions'
import { posicionesParaArmador } from '@/lib/inventario'
import { cajasExpressAbiertas } from '@/lib/express-pedido'
import { getAssemblyComponents } from '../builder-actions'

export const metadata = { title: 'Nuevo presupuesto' }

export default async function NewPresupuestoPage({
  searchParams,
}: {
  searchParams: Promise<{ tipo?: string; cliente?: string; desde?: string; via?: string; ensamble?: string; modelo?: string }>
}) {
  const sp = await searchParams
  const desdeId = parseInt(sp.desde ?? '')
  const ensambleId = Number(sp.ensamble)
  const cfg = await getConfig()

  // Solo headers de ensamble; los componentes se cargan on-demand al seleccionar uno.
  const [assemblies, clientes, posiciones, desde] = await Promise.all([
    db.ensamble.findMany({
      where: whereEnsambleActivo(),
      select: { id: true, nameEs: true, nameEn: true, imageUrl: true, compatibleModels: true },
      orderBy: [{ nameEn: 'asc' }, { compatibleModels: 'asc' }],
    }),
    db.cliente.findMany({
      orderBy: { nombre: 'asc' },
      select: { id: true, nombre: true, telefono: true },
    }),
    // Lo que ya tengo o ya viene de cada pieza, para verlo mientras se arma.
    posicionesParaArmador(),
    // Duplicar: las líneas de otro presupuesto como punto de partida de uno nuevo.
    isNaN(desdeId) ? null : db.pedido.findUnique({
      where: { id: desdeId },
      select: {
        tipo: true, clientName: true, clienteId: true, via: true, reenvio: true, tarifaKgInr: true,
        items: {
          include: {
            product: { select: { id: true, nameEs: true, nameEn: true, bajajCode: true, imageUrl: true, compatibleModels: true, discontinuedAt: true } },
            ensamble: { select: { id: true, nameEs: true, nameEn: true, imageUrl: true, compatibleModels: true } },
          },
          orderBy: { id: 'asc' },
        },
      },
    }),
  ])
  const tipo = (desde?.tipo ?? sp.tipo) === 'propio' ? 'propio' : 'cliente'
  const clienteId = desde?.clienteId ?? (parseInt(sp.cliente ?? '') || null)

  // Mismos precios que el original, fijados: el armador muestra el sugerido de hoy al lado para decidir.
  const initialItems = (desde?.items ?? []).map(item => {
    const cab = cabeceraDeLinea(item)
    return {
      productId: item.productId,
      ensambleId: item.ensambleId,
      nameEs: cab.nameEs,
      nameEn: cab.nameEn,
      bajajCode: cab.bajajCode,
      unitPrice: parseFloat(item.salePrice.toString()),
      quantity: item.quantity,
      imageUrl: cab.imageUrl,
      models: toModelIds(cab.compatibleModels),
      descontinuada: item.product?.discontinuedAt != null,
      bundleItems: (item.bundleItems as BundlePiece[] | null) ?? undefined,
    }
  })

  const assembliesForClient = assemblies.map(a => ({
    id: a.id,
    nameEs: nombreEnsamble(a),
    nameEn: nombreEnsambleInterno(a),
    imageUrl: a.imageUrl,
    models: toModelIds(a.compatibleModels),
  }))
  const ensambleElegido = assembliesForClient.find(a => a.id === ensambleId)
  const initialAssembly = ensambleElegido
    ? { id: ensambleId, modelo: ensambleElegido.models.find(modelo => modelo === sp.modelo) ?? ensambleElegido.models[0], componentes: await getAssemblyComponents(ensambleId) }
    : undefined

  return (
    <div>
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-gray-900">
          {tipo === 'propio' ? 'Nuevo stock propio' : 'Nuevo presupuesto'}
        </h1>
        {desde && (
          <p className="text-sm text-gray-500 mt-1">
            Copia de <Link href={`/presupuestos/${desdeId}`} className="text-brand-600 hover:underline">#{desdeId}</Link>{' '}
            ({desde.clientName}), con sus precios. Revisalos contra el sugerido de hoy antes de guardar.
          </p>
        )}
        {tipo === 'propio' && (
          <p className="text-sm text-gray-500 mt-1">
            Piezas que traés para revender <span className="font-medium">por la ruta aérea</span>, junto con los
            pedidos de cliente. Para traer stock por barco usá un{' '}
            <Link href="/envios" className="text-brand-600 hover:underline">embarque marítimo</Link>, que se arma
            aparte y se costea por volumen.
          </p>
        )}
      </div>
      <PresupuestoBuilder
        initialAssembly={initialAssembly}
        assemblies={assembliesForClient}
        action={createPresupuesto}
        tipo={tipo}
        initialClientName={tipo === 'propio' ? (desde?.clientName ?? 'Stock propio') : ''}
        initialClienteId={clienteId}
        initialItems={initialItems}
        editando={false}
        clientes={clientes}
        posiciones={posiciones}
        // Un duplicado sale por la misma vía que el original; si no, la que pida el enlace.
        initialVia={viaDe(desde?.via ?? sp.via)}
        plazoExpressTexto={plazoExpress(cfg)}
        cajasExpress={await cajasExpressAbiertas()}
        // Un duplicado trae su reenvío; uno nuevo por Miami nace con el de Configuración.
        initialRuta={desde?.reenvio ?? (viaDe(sp.via) === 'normal' ? reenvioPorDefecto(cfg) : 'shoppre')}
        reenvioDefault={reenvioPorDefecto(cfg)}
        tarifaKgReferencia={tarifaKgReferencia(cfg)}
        initialTarifaKgInr={desde?.tarifaKgInr != null ? Number(desde.tarifaKgInr) : null}
      />
    </div>
  )
}
