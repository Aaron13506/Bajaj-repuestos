'use server'

import { Prisma } from '@prisma/client'
import { revalidatePath } from 'next/cache'
import { db } from '@/lib/db'
import { conErrorDeNegocio, ErrorDeNegocio, fallo, ok, type ActionResult } from '@/lib/action-result'
import { cuentaDeMetodo } from '@/lib/cuentas'
import { esMetodoPagoValido } from '@/lib/pagos'
import { inboundDe } from '@/lib/inbound'
import { bloqueaCompra, etiquetaPieza } from '@/lib/incidencias'
import { resolverDePiezas } from '@/lib/inventario'
import { llevaPedidos } from '@/lib/modo'
import { moverEtapasEn, type FilaEtapa } from '@/lib/mover-etapas'
import { bloquearPedido, itemsSinCostoRealDeEnvio } from '@/lib/movimientos'
import { registrarEvento, SELECT_LINEA_MOVIBLE } from '@/lib/pedido-derivado'
import { transicionManualPermitida } from '@/lib/recepcion'
import { repartirEnCentavos } from '@/lib/reparto-compra'
import { seEntregaDesdeElPedido } from '@/lib/saldo-entrega'
import { isDelivered, isPending, nextStatus, routeFor } from '@/lib/shipping-status'
import { planSeparar } from '@/lib/sin-stock'
import type { BundlePiece } from '@/lib/bundle'

const MSG_OBSOLETA =
  'Algunas de esas piezas ya tienen costo real cargado, salieron de la caja o su pedido se canceló, así que no se anotó nada. ' +
  'Recargá la página para ver lo que sigue pendiente.'

// Registra en un solo paso atómico lo que se compró en una caja (desde la conciliación con IA):
//   1) Si `registrarPago` (por defecto sí): anota el egreso `pago_proveedor` en el libro y reparte
//      `costRealUsd` entre las líneas elegidas en centavos exactos, guardado por `costRealUsd IS NULL`.
//   2) Si `avanzarEtapa` (por defecto sí): mueve cada línea que seguía en `pendiente` a su etapa
//      siguiente según su ruta (camino_shoppre, camino_usa, o en_venezuela si es isLanded),
//      sellando `compradoAt` y dejando su fila en `PedidoItemEtapa`.
//
// Todo dentro de UNA transacción: si una línea cambió en otra pestaña, no se registra el pago
// ni se mueve nada a medias.
export async function registrarCompraRapidaEnvio(envioId: number, formData: FormData): Promise<ActionResult> {
  if (!Number.isInteger(envioId) || envioId <= 0) return fallo('Ese envío no es válido.')

  const ids = [...new Set(
    formData
      .getAll('itemIds')
      .map(v => parseInt(String(v), 10))
      .filter(n => Number.isInteger(n) && n > 0),
  )]
  if (ids.length === 0) return fallo('Elegí al menos una línea para anotar.')

  const registrarPago = formData.get('registrarPago') !== '0'
  const avanzarEtapa = formData.get('avanzarEtapa') !== '0'
  if (!registrarPago && !avanzarEtapa) return fallo('Elegí al menos registrar el pago o avanzar de etapa.')

  let monto = 0
  let metodoPago: string | null = null
  let descripcion: string | null = null
  let fecha = new Date()

  if (registrarPago) {
    monto = parseFloat(String(formData.get('monto') ?? '').trim().replace(',', '.'))
    if (!Number.isFinite(monto) || monto <= 0) return fallo('El total pagado tiene que ser mayor a 0.')
    metodoPago = String(formData.get('metodoPago') ?? '').trim() || null
    if (!esMetodoPagoValido(metodoPago)) return fallo('Elegí el método de pago.')
    descripcion = String(formData.get('descripcion') ?? '').trim() || null
    const rawDate = String(formData.get('fecha') ?? '').trim()
    if (rawDate) {
      const parsed = new Date(`${rawDate}T12:00:00`)
      if (isNaN(parsed.getTime())) return fallo('La fecha no es válida.')
      fecha = parsed
    }
  }

  const [envio, itemsDb] = await Promise.all([
    db.envio.findUnique({
      where: { id: envioId },
      select: { id: true, modo: true, estado: true, reenvio: true, supplierId: true },
    }),
    db.pedidoItem.findMany({
      where: { envioId, id: { in: ids } },
      select: {
        id: true,
        pedidoId: true,
        shippingStatus: true,
        costRealUsd: true,
        origen: true,
        inbound: true,
        isLanded: true,
        desdeStock: true,
        pedido: { select: { id: true, status: true, tipo: true, clientName: true } },
        incidencias: { select: { tipo: true, estado: true } },
      },
    }),
  ])

  if (!envio) return fallo('Esa caja ya no existe.')
  if (!llevaPedidos(envio.modo)) return fallo('Esta caja es marítima: no lleva líneas de pedido.')
  if (envio.estado === 'borrador') return fallo('La caja está en borrador: confirmala antes de anotar compras.')
  if (itemsDb.length !== ids.length) return fallo(MSG_OBSOLETA)

  for (const it of itemsDb) {
    if (it.pedido.status !== 'pedido') {
      return fallo(`El pedido #${it.pedido.id} (${it.pedido.clientName}) no está confirmado: no se puede comprar.`)
    }
    if (bloqueaCompra(it.incidencias)) {
      return fallo(`Una línea del pedido #${it.pedido.id} está marcada como no disponible: resolvela antes de comprarla.`)
    }
  }

  let estimados: { id: number; pedidoId: number; estimadoUsd: number }[] = []
  let costos: number[] = []
  if (registrarPago) {
    if (itemsDb.some(it => it.costRealUsd != null)) return fallo(MSG_OBSOLETA)
    const pendientes = await itemsSinCostoRealDeEnvio(envioId)
    const porId = new Map(pendientes.map(p => [p.id, p]))
    estimados = ids.map(id => porId.get(id)).filter((x): x is NonNullable<typeof x> => x != null)
    if (estimados.length !== ids.length) return fallo(MSG_OBSOLETA)
    costos = repartirEnCentavos(monto, estimados.map(i => i.estimadoUsd))
  }

  const filasEtapa: FilaEtapa[] = []
  if (avanzarEtapa) {
    for (const it of itemsDb) {
      if (!isPending(it.shippingStatus)) continue
      const ruta = routeFor(inboundDe(it.origen, it.inbound), it.isLanded, envio.modo, envio.reenvio)
      const hacia = nextStatus(it.shippingStatus, ruta)
      if (!hacia || hacia === it.shippingStatus) continue
      if (isDelivered(hacia)) continue
      if (!transicionManualPermitida(it.shippingStatus, hacia, {
        isLanded: it.isLanded,
        desdeStock: it.desdeStock,
        esCliente: seEntregaDesdeElPedido(it.pedido.tipo),
      })) {
        return fallo('Una de las líneas no puede avanzar a mano desde su etapa actual.')
      }
      filasEtapa.push({ id: it.id, desde: it.shippingStatus, hacia, signo: 0 })
    }
    if (!registrarPago && filasEtapa.length === 0) {
      return fallo('Esas líneas ya habían salido de «Pendiente de comprar».')
    }
  }

  const pedidoIds = new Set(itemsDb.map(it => it.pedidoId))

  const r = await conErrorDeNegocio(() => db.$transaction(async tx => {
    if (registrarPago) {
      const mov = await tx.movimiento.create({
        data: {
          fecha,
          tipo: 'egreso',
          categoria: 'pago_proveedor',
          monto,
          metodoPago,
          cuenta: cuentaDeMetodo(metodoPago),
          descripcion: descripcion ?? `Compra: ${estimados.length} ítem(s) en ${pedidoIds.size} pedido(s)`,
          envioId,
          supplierId: envio.supplierId,
        },
        select: { id: true },
      })

      const valores = Prisma.join(estimados.map((it, k) => Prisma.sql`(${it.id}::int, ${costos[k]}::numeric)`))
      const n = await tx.$executeRaw`
        UPDATE "PedidoItem" AS pi
        SET "costRealUsd" = v.costo, "compraId" = ${mov.id}
        FROM (VALUES ${valores}) AS v(id, costo)
        WHERE pi."id" = v.id AND pi."envioId" = ${envioId} AND pi."costRealUsd" IS NULL`
      if (n !== estimados.length) throw new ErrorDeNegocio(MSG_OBSOLETA)
    }

    if (avanzarEtapa && filasEtapa.length > 0) {
      await moverEtapasEn(tx, envioId, filasEtapa)
    }
  }, { maxWait: 10_000, timeout: 20_000 }))

  if (!r.ok) return r

  revalidatePath(`/envios/${envioId}`)
  revalidatePath('/envios')
  revalidatePath('/contabilidad')
  revalidatePath('/inventario')
  revalidatePath('/resultados')
  revalidatePath('/presupuestos')
  revalidatePath('/')
  for (const pid of pedidoIds) revalidatePath(`/presupuestos/${pid}`)
  return ok()
}

// Separa las piezas ya compradas de un conjunto pendiente en líneas propias del mismo pedido y la
// misma caja, usando el mismo `planSeparar` de `separarSinStock`: el precio de venta del conjunto se
// reparte según el precio de catálogo de cada pieza (el total del pedido no cambia ni un centavo),
// las piezas compradas quedan como líneas individuales listas para tildar/pagar, y lo que falta
// comprar sigue en el conjunto original.
export async function separarPiezasCompradasEnvio(
  envioId: number,
  itemId: number,
  piezasASeparar: { etiqueta: string; unidades: number }[],
): Promise<ActionResult> {
  if (!Number.isInteger(envioId) || envioId <= 0 || !Number.isInteger(itemId) || itemId <= 0) {
    return fallo('Datos inválidos. Recargá la página.')
  }
  const limpias = piezasASeparar.filter(p => p.etiqueta.trim() !== '' && Number.isInteger(p.unidades) && p.unidades >= 1)
  if (limpias.length === 0) return fallo('No hay piezas para separar.')

  let pedidoId = 0
  const r = await conErrorDeNegocio(async () => {
    const ref = await db.pedidoItem.findUnique({
      where: { id: itemId },
      select: { pedidoId: true, envioId: true },
    })
    if (!ref || ref.envioId !== envioId) throw new ErrorDeNegocio('Esa línea ya no está en esta caja. Recargá la página.')
    pedidoId = ref.pedidoId

    await db.$transaction(async tx => {
      const ped = await bloquearPedido(tx, pedidoId)
      if (!ped || ped.status !== 'pedido') throw new ErrorDeNegocio('Ese pedido ya no está confirmado.')

      const envio = await tx.envio.findUnique({ where: { id: envioId }, select: { estado: true, modo: true } })
      if (!envio || !llevaPedidos(envio.modo) || envio.estado === 'borrador') {
        throw new ErrorDeNegocio('La caja tiene que estar confirmada para separar piezas.')
      }

      const it = await tx.pedidoItem.findUnique({
        where: { id: itemId },
        select: { ...SELECT_LINEA_MOVIBLE, incidencias: { where: { estado: 'abierta' }, select: { id: true } } },
      })
      if (!it || it.envioId !== envioId || it.ensambleId == null) {
        throw new ErrorDeNegocio('Esa línea ya no es un conjunto en esta caja. Recargá la página.')
      }
      if (it.costRealUsd != null || it.shippingStatus !== 'pendiente') {
        throw new ErrorDeNegocio('Ese conjunto ya tiene pago cargado o salió de «Pendiente»: no se puede partir desde acá.')
      }
      if (it.incidencias.length > 0) {
        throw new ErrorDeNegocio('Ese conjunto tiene un problema abierto: resolvelo antes de separarlo.')
      }

      const piezasIniciales = (it.bundleItems as BundlePiece[] | null) ?? []
      if (piezasIniciales.length < 2) {
        throw new ErrorDeNegocio('El conjunto ya tiene una sola pieza: no hace falta separarlo.')
      }

      const resolver = await resolverDePiezas([{ productId: null, quantity: it.quantity, bundleItems: piezasIniciales }])
      const idPorEtiqueta = new Map<string, number>()
      for (const p of piezasIniciales) {
        const pid = resolver(p)
        if (pid != null) idPorEtiqueta.set(etiquetaPieza(p), pid)
      }
      const productos = await tx.product.findMany({
        where: { id: { in: [...new Set(idPorEtiqueta.values())] } },
        select: { id: true, price: true },
      })
      const precioDe = new Map(productos.map(p => [p.id, Number(p.price)]))

      let setsActual = it.quantity
      let salePriceActual = Number(it.salePrice)
      let piezasActuales: BundlePiece[] = piezasIniciales.map(p => ({ ...p }))
      const nuevas: { productId: number; etiqueta: string; cantidad: number; precio: number }[] = []

      for (const req of limpias) {
        const idx = piezasActuales.findIndex(p => etiquetaPieza(p) === req.etiqueta)
        if (idx < 0) continue
        const productId = idPorEtiqueta.get(req.etiqueta)
        if (productId == null) {
          throw new ErrorDeNegocio(`«${req.etiqueta}» no se encontró en el catálogo con código único: no se puede separar.`)
        }
        const plan = planSeparar(
          { quantity: setsActual, salePrice: salePriceActual, costRealUsd: null, piezas: piezasActuales },
          idx,
          req.unidades,
          p => {
            const id = idPorEtiqueta.get(etiquetaPieza(p))
            return id != null ? precioDe.get(id) ?? null : null
          },
        )
        if (!plan.ok) throw new ErrorDeNegocio(plan.error)

        setsActual = plan.sets
        salePriceActual = plan.precioQueda
        piezasActuales = plan.quedan as BundlePiece[]
        nuevas.push({ productId, etiqueta: req.etiqueta, cantidad: plan.cantidad, precio: plan.precioNuevo })
      }

      if (nuevas.length === 0) throw new ErrorDeNegocio('No se pudo separar ninguna pieza del conjunto.')

      const productIds = nuevas.map(n => n.productId)
      if (new Set(productIds).size !== productIds.length) {
        throw new ErrorDeNegocio('Hay piezas repetidas en la separación.')
      }
      const yaExistentes = await tx.pedidoItem.findMany({
        where: { pedidoId, productId: { in: productIds } },
        select: { productId: true },
      })
      if (yaExistentes.length > 0) {
        const dup = nuevas.find(n => yaExistentes.some(e => e.productId === n.productId))
        throw new ErrorDeNegocio(`El pedido #${pedidoId} ya tiene «${dup?.etiqueta ?? 'esa pieza'}» como línea suelta: no se puede duplicar.`)
      }

      const upd = await tx.pedidoItem.updateMany({
        where: { id: itemId, envioId, shippingStatus: 'pendiente', costRealUsd: null },
        data: {
          quantity: setsActual,
          bundleItems: piezasActuales as unknown as Prisma.InputJsonValue,
          salePrice: salePriceActual,
        },
      })
      if (upd.count === 0) throw new ErrorDeNegocio('Ese conjunto cambió mientras tanto. Recargá la página.')

      for (const n of nuevas) {
        await tx.pedidoItem.create({
          data: {
            pedidoId,
            productId: n.productId,
            quantity: n.cantidad,
            salePrice: n.precio,
            costRealUsd: null,
            envioId,
            supplierId: it.supplierId,
            origen: it.origen,
            inbound: it.inbound,
            isLanded: it.isLanded,
            shippingStatus: 'pendiente',
          },
        })
      }

      await registrarEvento(
        tx,
        pedidoId,
        'edicion',
        `Separadas del conjunto para comprar aparte: ${nuevas.map(n => `${n.cantidad}× ${n.etiqueta}`).join(', ')}`,
      )
    }, { maxWait: 10_000, timeout: 15_000 })
  })

  if (!r.ok) return r

  revalidatePath(`/envios/${envioId}`)
  revalidatePath('/envios')
  revalidatePath(`/presupuestos/${pedidoId}`)
  revalidatePath('/presupuestos')
  revalidatePath('/contabilidad')
  return ok()
}
