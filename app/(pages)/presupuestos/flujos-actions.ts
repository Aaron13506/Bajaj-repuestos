'use server'

// Lo que le pasa a un pedido fuera del camino feliz: cancelarlo, devolverle plata al cliente,
// renovar un presupuesto vencido y anotar/resolver lo que le pasa a una línea (no disponible,
// dañada, perdida, incompleta, reclamo del cliente). Las reglas viven en lib/ (puras y chequeadas
// por `pnpm check:costeo`); acá solo se aplican, dentro de UNA transacción y bajo el cerrojo del
// pedido, con el mismo orden de siempre: pedido primero, sus movimientos después.
import { Prisma } from '@prisma/client'
import { moverStock, StockInsuficiente } from '@/lib/stock'
import { costosEnDepositoDb } from '@/lib/costo-stock'
import { db } from '@/lib/db'
import { noVinoVuelveACamino } from '@/lib/mover-etapas'
import { revalidatePath } from 'next/cache'
import { revalidateClientes } from '@/lib/clientes'
import { ok, fallo, conErrorDeNegocio, ErrorDeNegocio, type ActionResult } from '@/lib/action-result'
import { escalonBcvVigente } from '@/lib/calc'
import { toConfigMap, num } from '@/lib/config'
import { bloquearPedido, cobrarPedido, devolverACliente } from '@/lib/movimientos'
import { cuentaDeMetodo, leerCobroBs } from '@/lib/cuentas'
import { esMetodoPagoValido, METODOS_PAGO_EGRESO } from '@/lib/pagos'
import { leerDevolucion } from '@/lib/devolucion'
import { bloquearDescontinuadas } from '@/lib/descontinuadas'
import { estadoLinea } from '@/lib/pedido-edicion'
import { motivoDevolucionInvalida, motivoNoCancelable, resumenCancelacion } from '@/lib/pedido-cancelacion'
import { crearReposicion, pasarAStockPropio, registrarEvento, SELECT_LINEA_MOVIBLE } from '@/lib/pedido-derivado'
import {
  RECLAMO_HORAS_DEFAULT, admitePieza, RESOLUCION_LABELS, TIPO_LABELS, bloqueaCompra, bloqueaEntrega, dentroDePlazo, esResolucion, esTipoIncidencia, etiquetaPieza,
  lineaNoViene, motivoResolucionInvalida, origenPara, perdidaSugerida, perdidaTrasDevolucion, planNoVino, planReembolso, planReembolsoPieza, sinEnviarDe, tiposPara, tiposParaPropio,
  type TipoIncidencia,
} from '@/lib/incidencias'
import { nombreEnsamble } from '@/lib/linea-pedido'
import type { BundlePiece } from '@/lib/bundle'
import { resolverDePiezas } from '@/lib/inventario'
import { listarFaltantes, piezasDeLinea } from '@/lib/stock-piezas'
import { debeSaldo, mensajeEntregaConSaldo, motivoNoEntregable, saldoReal, seEntregaDesdeElPedido } from '@/lib/saldo-entrega'
import { costoDePiezas, motivoNoServible, type PiezaParaServir } from '@/lib/venta-stock'
import { isReenvio, motivoReenvioFijo, reenvioDe, tarifaKgReferencia } from '@/lib/reenvio'
import { esLineaAvanzada, motivoViaFija } from '@/lib/express'
import { estadoValidez, MOTIVO_CIERRE_VENCIDO, validezDias } from '@/lib/validez'

const dec = (v: { toString(): string } | null | undefined) => (v != null ? parseFloat(v.toString()) : null)
const usd = (n: number) => `$${n.toFixed(2)}`
const TX = { maxWait: 10_000, timeout: 20_000 } as const

function revalidarPedido(id: number, extra: number[] = []) {
  revalidatePath('/presupuestos')
  revalidatePath(`/presupuestos/${id}`)
  for (const e of extra) revalidatePath(`/presupuestos/${e}`)
  revalidatePath('/contabilidad')
  revalidatePath('/envios')
  revalidatePath('/inventario')
  revalidatePath('/resultados')
  revalidatePath('/')
  revalidateClientes()
}

function nombreDeLinea(it: {
  product: { nameEs: string } | null
  ensamble: { nameEs: string | null; nameEn: string } | null
}): string {
  return it.product?.nameEs ?? (it.ensamble ? nombreEnsamble(it.ensamble) : 'una línea')
}

// ── Cancelar ──────────────────────────────────────────────────────────────────────────────────

/**
 * Cancela un pedido de cliente confirmado. Ver lib/pedido-cancelacion.ts para las reglas.
 *
 * Lo ya comprado no se pierde: pasa a stock propio con su costo, su caja y su etapa. Lo que nunca
 * se compró sale de su caja. Lo cobrado se devuelve en lo que se escriba (o se queda, y entonces
 * es plata del negocio que se cuenta en el resultado del mes).
 */
export async function cancelarPedido(id: number, formData: FormData): Promise<ActionResult> {
  const motivo = (formData.get('motivo') as string)?.trim()
  if (!motivo) return fallo('Escribí por qué se cancela: queda en el historial del pedido.')
  const dev = leerDevolucion(formData)
  if (!dev.ok) return fallo(dev.error)

  const r = await conErrorDeNegocio(() => db.$transaction(async tx => {
    const actual = await bloquearPedido(tx, id)
    if (!actual) throw new ErrorDeNegocio(`El pedido #${id} ya no existe.`)

    const pedido = await tx.pedido.findUniqueOrThrow({
      where: { id },
      select: { tipo: true, status: true, clientName: true, items: { select: SELECT_LINEA_MOVIBLE } },
    })
    const items = pedido.items.map(i => ({ ...i, costReal: dec(i.costRealUsd) }))
    const no = motivoNoCancelable({
      tipo: pedido.tipo, status: pedido.status,
      items: items.map(i => ({ shippingStatus: i.shippingStatus, costRealUsd: i.costReal, desdeStock: i.desdeStock })),
    })
    if (no) throw new ErrorDeNegocio(no)

    const resumen = resumenCancelacion(items.map(i => ({ shippingStatus: i.shippingStatus, costRealUsd: i.costReal })))
    const invalido = dev.devolucion ? motivoDevolucionInvalida(dev.devolucion.monto, actual.depositUsd) : null
    if (invalido) throw new ErrorDeNegocio(invalido)

    // Primero la plata (si falla, no se tocó nada más).
    if (dev.devolucion) {
      await devolverACliente(tx, {
        pedidoId: id, monto: dev.devolucion.monto, fecha: dev.devolucion.fecha, metodoPago: dev.devolucion.metodoPago,
        descripcion: `Cancelación del pedido #${id}`, bs: dev.devolucion.bs,
      })
    }

    // Lo comprado pasa a stock propio; lo que no se compró sale de su caja y queda como memoria.
    const compradas = items.filter(i => estadoLinea({ shippingStatus: i.shippingStatus, costRealUsd: i.costReal }) === 'comprada')
    const libres = items.filter(i => !compradas.includes(i))
    let sobranteId: number | null = null
    if (compradas.length > 0) {
      const r = await pasarAStockPropio(tx, { id, clientName: pedido.clientName }, compradas.map(c => ({ linea: c, unidades: c.quantity })))
      sobranteId = r.pedidoId
    }
    await tx.pedidoItem.updateMany({ where: { id: { in: libres.map(l => l.id) }, envioId: { not: null } }, data: { envioId: null } })
    // Un "no disponible" abierto de lo que ya no se va a comprar deja de tener sentido.
    await tx.incidencia.updateMany({
      where: { pedidoId: id, estado: 'abierta', tipo: 'no_disponible' },
      data: { estado: 'resuelta', resolucion: 'sustituida', resueltaAt: new Date() },
    })

    await tx.pedido.update({ where: { id }, data: { status: 'cancelado', canceladoAt: new Date(), canceladoMotivo: motivo } })

    const retenido = Math.round((actual.depositUsd - (dev.devolucion?.monto ?? 0)) * 100) / 100
    const partes = [
      `Cancelado: ${motivo}`,
      dev.devolucion ? `Devuelto ${usd(dev.devolucion.monto)} (${dev.devolucion.metodoPago})` : 'No se devolvió nada',
      retenido > 0.005 ? `Se queda ${usd(retenido)}` : null,
      resumen.compradas > 0 ? `${resumen.compradas} línea(s) ya comprada(s) pasaron a stock propio (pedido #${sobranteId})` : null,
    ].filter(Boolean)
    await registrarEvento(tx, id, 'cancelado', partes.join('\n'))
  }, TX))

  if (r.ok) revalidarPedido(id)
  return r
}

// ── Devolver plata al cliente ────────────────────────────────────────────────────────────────

/**
 * Le devuelve al cliente lo que tiene de más: el saldo a favor que queda cuando un pedido se
 * edita a la baja, o lo que se decida de un pedido cancelado. No se devuelve más de lo cobrado,
 * ni, en un pedido vivo, más de lo que le sobra (devolver lo que el pedido todavía necesita lo
 * dejaría debiendo lo que ya había pagado).
 */
export async function devolverAlCliente(id: number, formData: FormData): Promise<ActionResult> {
  const dev = leerDevolucion(formData)
  if (!dev.ok) return fallo(dev.error)
  if (!dev.devolucion) return fallo('Escribí cuánto se le devuelve.')
  const d = dev.devolucion

  const r = await conErrorDeNegocio(() => db.$transaction(async tx => {
    const actual = await bloquearPedido(tx, id)
    if (!actual) throw new ErrorDeNegocio(`El pedido #${id} ya no existe.`)
    const p = await tx.pedido.findUniqueOrThrow({
      where: { id }, select: { tipo: true, status: true, items: { select: { salePrice: true, quantity: true } } },
    })
    if (p.tipo !== 'cliente' || (p.status !== 'pedido' && p.status !== 'cancelado')) {
      throw new ErrorDeNegocio('Solo se le devuelve plata a un cliente con un pedido confirmado o cancelado.')
    }
    if (p.status === 'pedido') {
      const sobra = -saldoReal(p.items.map(i => ({ salePrice: Number(i.salePrice), quantity: i.quantity })), actual.depositUsd)
      if (d.monto > sobra + 0.005) {
        throw new ErrorDeNegocio(
          sobra > 0.005
            ? `Solo se le puede devolver hasta ${usd(sobra)}: es lo que tiene de más. Con más quedaría debiendo.`
            : 'Este pedido no tiene saldo a favor: lo cobrado no pasa de lo que vale.',
        )
      }
    }
    await devolverACliente(tx, {
      pedidoId: id, monto: d.monto, fecha: d.fecha, metodoPago: d.metodoPago,
      descripcion: 'Devolución al cliente', bs: d.bs,
    })
    await registrarEvento(tx, id, 'devolucion', `Devuelto ${usd(d.monto)} (${d.metodoPago})`)
  }, TX))

  if (r.ok) revalidarPedido(id)
  return r
}

// ── Renovar un presupuesto ───────────────────────────────────────────────────────────────────

/**
 * Vuelve a cotizar un presupuesto vencido: nueva fecha y el escalón de hoy. No toca los precios —
 * eso es mirar el presupuesto y, si hace falta, editarlo—, pero sí corta si alguna pieza dejó de
 * fabricarse mientras tanto, porque renovar es volver a prometer.
 */
export async function renovarPresupuesto(id: number): Promise<ActionResult> {
  const r = await conErrorDeNegocio(async () => {
    const p = await db.pedido.findUnique({
      where: { id },
      select: { tipo: true, status: true, items: { select: { productId: true, ensambleId: true } } },
    })
    if (!p) throw new ErrorDeNegocio(`El presupuesto #${id} ya no existe.`)
    if (p.tipo !== 'cliente' || p.status !== 'presupuesto') throw new ErrorDeNegocio('Solo se renueva un presupuesto sin confirmar.')
    await bloquearDescontinuadas(p.items)
    const cfg = toConfigMap(await db.config.findMany())
    const escalon = escalonBcvVigente(cfg)
    await db.$transaction(async tx => {
      const actualizado = await tx.pedido.updateMany({
        where: { id, tipo: 'cliente', status: 'presupuesto', perdidoAt: null },
        data: { cotizadoAt: new Date(), escalonCotizadoPct: escalon },
      })
      if (actualizado.count === 0) throw new ErrorDeNegocio('Solo se renueva un presupuesto abierto. Recargá la página.')
      await registrarEvento(tx, id, 'renovado', `Presupuesto renovado · escalón BCV ${escalon}%`)
    })
  })
  if (r.ok) revalidarPedido(id)
  return r
}

/** Quita un presupuesto vencido de la lista activa y conserva su ficha en Cerrados. */
export async function cerrarPresupuestoVencido(id: number): Promise<ActionResult> {
  const r = await conErrorDeNegocio(() => db.$transaction(async tx => {
    await bloquearPedido(tx, id)
    const p = await tx.pedido.findUnique({
      where: { id },
      select: { tipo: true, status: true, perdidoAt: true, cotizadoAt: true, createdAt: true },
    })
    if (!p || p.tipo !== 'cliente' || p.status !== 'presupuesto' || p.perdidoAt) {
      throw new ErrorDeNegocio('Solo se puede cerrar un presupuesto de cliente abierto.')
    }
    const cfg = toConfigMap(await tx.config.findMany())
    const ahora = new Date()
    if (!estadoValidez(p, validezDias(cfg), ahora).vencido) {
      throw new ErrorDeNegocio('El presupuesto está vigente. Recargá la página.')
    }
    await tx.pedido.update({
      where: { id },
      data: { perdidoAt: ahora, perdidoMotivo: MOTIVO_CIERRE_VENCIDO },
    })
    await registrarEvento(tx, id, 'perdido', 'Presupuesto cerrado por vencimiento')
  }, TX))
  if (r.ok) revalidarPedido(id)
  return r
}

/**
 * Cierra un presupuesto que el cliente no aceptó, sin borrarlo: así cuenta en la conversión
 * (lib/validez.ts, embudo) y no queda abierto para siempre. Sigue siendo 'presupuesto'.
 */
export async function marcarPerdido(id: number, formData: FormData): Promise<ActionResult> {
  const motivo = String(formData.get('motivo') ?? '').trim() || null
  const hecho = await db.$transaction(async tx => {
    const r = await tx.pedido.updateMany({
      where: { id, tipo: 'cliente', status: 'presupuesto', perdidoAt: null },
      data: { perdidoAt: new Date(), perdidoMotivo: motivo },
    })
    if (r.count > 0) await registrarEvento(tx, id, 'perdido', `Presupuesto perdido${motivo ? `: ${motivo}` : ''}`)
    return r.count > 0
  })
  if (!hecho) return fallo('Solo se marca como perdido un presupuesto de cliente abierto. Recargá la página.')
  revalidarPedido(id)
  return ok()
}

/** Vuelve a abrir un presupuesto perdido (el cliente volvió). La validez sigue corriendo igual. */
export async function reabrirPresupuesto(id: number): Promise<ActionResult> {
  const hecho = await db.$transaction(async tx => {
    const r = await tx.pedido.updateMany({
      where: { id, status: 'presupuesto', perdidoAt: { not: null } },
      data: { perdidoAt: null, perdidoMotivo: null },
    })
    if (r.count > 0) await registrarEvento(tx, id, 'reabierto', 'Presupuesto reabierto')
    return r.count > 0
  })
  if (!hecho) return fallo('Ese presupuesto ya no está perdido. Recargá la página.')
  revalidarPedido(id)
  return ok()
}

// ── Servir con lo del depósito ───────────────────────────────────────────────────────────────

/**
 * Sirve una línea de un pedido de cliente con lo que ya hay en el depósito (lib/venta-stock.ts):
 * descuenta el stock, congela el costo y la deja en Venezuela, lista para entregar. Todo o nada,
 * bajo el cerrojo del pedido; el stock se descuenta con un UPDATE condicionado (dos pedidos que se
 * llevan la última unidad: uno gana, el otro recibe el motivo).
 */
export async function servirDesdeStock(itemId: number): Promise<ActionResult> {
  let pedidoId = 0
  const r = await conErrorDeNegocio(() => db.$transaction(async tx => {
    const it = await tx.pedidoItem.findUnique({ where: { id: itemId }, select: { pedidoId: true } })
    if (!it) throw new ErrorDeNegocio('Esa línea ya no existe. Recargá la página.')
    pedidoId = it.pedidoId
    await bloquearPedido(tx, pedidoId)
    const l = await tx.pedidoItem.findUniqueOrThrow({
      where: { id: itemId },
      select: {
        productId: true, ensambleId: true, bundleItems: true, quantity: true, envioId: true,
        shippingStatus: true, costRealUsd: true, desdeStock: true,
        pedido: { select: { tipo: true, status: true } },
        product: { select: { nameEs: true } },
        ensamble: { select: { nameEs: true, nameEn: true } },
        incidencias: { select: { tipo: true, estado: true } },
      },
    })
    const bundleItems = (l.bundleItems as BundlePiece[] | null) ?? null
    const lineaStock = { productId: l.productId, quantity: l.quantity, bundleItems }
    const resolver = bundleItems && bundleItems.length > 0 ? await resolverDePiezas([lineaStock], tx) : () => null
    const { piezas, faltan } = piezasDeLinea(lineaStock, resolver)

    const ids = piezas.map(p => p.productId)
    const [prods, costos] = ids.length > 0
      ? await Promise.all([
          tx.product.findMany({ where: { id: { in: ids } }, select: { id: true, stock: true, bajajCode: true, nameEs: true } }),
          costosEnDepositoDb(ids, tx),
        ])
      : [[], new Map()]
    const prodPorId = new Map(prods.map(p => [p.id, p]))

    const detalles: (PiezaParaServir & { productId: number })[] = []
    const faltanIds: string[] = faltan.map(f => f.bajajCode ?? f.nameEs)
    for (const pz of piezas) {
      const prod = prodPorId.get(pz.productId)
      if (!prod) { faltanIds.push(`#${pz.productId}`); continue }
      detalles.push({
        productId: pz.productId,
        etiqueta: prod.bajajCode ?? prod.nameEs,
        unidades: pz.unidades,
        stock: prod.stock,
        costoUnitUsd: costos.get(pz.productId)?.costoUnitUsd ?? null,
      })
    }

    const no = motivoNoServible(
      { ...l, costRealUsd: dec(l.costRealUsd) },
      l.pedido,
      detalles,
      faltanIds,
    )
    if (no) throw new ErrorDeNegocio(no)
    if (bloqueaCompra(l.incidencias)) throw new ErrorDeNegocio('La línea tiene un "no disponible" abierto: resolvelo primero.')

    const costo = costoDePiezas(detalles.map(d => ({ costoUnitUsd: d.costoUnitUsd!, unidades: d.unidades })))
    try {
      await moverStock(
        tx,
        detalles.map(d => ({
          productId: d.productId,
          cantidad: -d.unidades,
          motivo: 'servido_pedido',
          costoUnitUsd: d.costoUnitUsd,
          pedidoId,
          pedidoItemId: itemId,
        })),
      )
    } catch (e) {
      if (e instanceof StockInsuficiente) {
        const suf = e.piezas.length > 0 ? ` (${e.piezas.join(', ')})` : ''
        throw new ErrorDeNegocio(`Ya no alcanza el stock del depósito${suf}. Recargá la página.`)
      }
      throw e
    }
    const hecho = await tx.pedidoItem.updateMany({
      where: { id: itemId, desdeStock: false, envioId: null, costRealUsd: null, shippingStatus: 'pendiente' },
      data: {
        desdeStock: true, costRealUsd: costo, shippingStatus: 'en_venezuela',
        shippingStatusAt: new Date(), compradoAt: new Date(),
      },
    })
    if (hecho.count === 0) throw new ErrorDeNegocio('La línea cambió mientras tanto. Recargá la página.')
    const nombreLinea = l.product?.nameEs ?? (l.ensamble ? nombreEnsamble(l.ensamble) : 'línea')
    await tx.pedidoItemEtapa.create({ data: { itemId, desde: 'pendiente', hacia: 'en_venezuela' } })
    await registrarEvento(tx, pedidoId, 'desde_stock', `${l.quantity} × ${nombreLinea} servida con lo del depósito (costo ${usd(costo)})`)
  }, TX))
  if (r.ok) revalidarPedido(pedidoId)
  return r
}

/** Deshace servirDesdeStock: las unidades vuelven al depósito y la línea queda libre para comprarse. */
export async function devolverAlDeposito(itemId: number): Promise<ActionResult> {
  let pedidoId = 0
  const r = await conErrorDeNegocio(() => db.$transaction(async tx => {
    const it = await tx.pedidoItem.findUnique({ where: { id: itemId }, select: { pedidoId: true } })
    if (!it) throw new ErrorDeNegocio('Esa línea ya no existe. Recargá la página.')
    pedidoId = it.pedidoId
    await bloquearPedido(tx, pedidoId)
    const l = await tx.pedidoItem.findUniqueOrThrow({
      where: { id: itemId },
      select: {
        productId: true, ensambleId: true, bundleItems: true, quantity: true, desdeStock: true, shippingStatus: true,
        product: { select: { nameEs: true } },
        ensamble: { select: { nameEs: true, nameEn: true } },
      },
    })
    if (!l.desdeStock) throw new ErrorDeNegocio('Esta línea no se sirvió con lo del depósito.')
    if (l.shippingStatus === 'entregado') throw new ErrorDeNegocio('Ya se le entregó al cliente: si la devolvió, anotá un reclamo.')
    const hecho = await tx.pedidoItem.updateMany({
      where: { id: itemId, desdeStock: true, shippingStatus: { not: 'entregado' } },
      data: { desdeStock: false, costRealUsd: null, shippingStatus: 'pendiente', shippingStatusAt: new Date(), compradoAt: null },
    })
    if (hecho.count === 0) throw new ErrorDeNegocio('La línea cambió mientras tanto. Recargá la página.')

    // Devolvemos exactamente lo que salió al servir esta línea (por kardex, así no depende de
    // cambios posteriores en el catálogo; si es una fila vieja sin kardex, caemos a piezasDeLinea).
    const movsNetos = await tx.movimientoStock.groupBy({
      by: ['productId'],
      where: { pedidoItemId: itemId, motivo: { in: ['servido_pedido', 'devuelto_deposito'] } },
      _sum: { cantidad: true },
    })
    let piezasADevolver = movsNetos
      .filter(m => (m._sum.cantidad ?? 0) < 0)
      .map(m => ({ productId: m.productId, unidades: -(m._sum.cantidad ?? 0) }))

    if (piezasADevolver.length === 0) {
      const bundleItems = (l.bundleItems as BundlePiece[] | null) ?? null
      const lineaStock = { productId: l.productId, quantity: l.quantity, bundleItems }
      const resolver = bundleItems && bundleItems.length > 0 ? await resolverDePiezas([lineaStock], tx) : () => null
      const { piezas, faltan } = piezasDeLinea(lineaStock, resolver)
      if (faltan.length > 0) throw new ErrorDeNegocio(`No se pudieron devolver al depósito: ${listarFaltantes(faltan)}.`)
      piezasADevolver = piezas
    }

    if (piezasADevolver.length > 0) {
      await moverStock(
        tx,
        piezasADevolver.map(p => ({
          productId: p.productId,
          cantidad: p.unidades,
          motivo: 'devuelto_deposito',
          pedidoId,
          pedidoItemId: itemId,
        })),
      )
    }
    const nombreLinea = l.product?.nameEs ?? (l.ensamble ? nombreEnsamble(l.ensamble) : 'pieza')
    await tx.pedidoItemEtapa.create({ data: { itemId, desde: l.shippingStatus, hacia: 'pendiente' } })
    await registrarEvento(tx, pedidoId, 'desde_stock', `${l.quantity} × ${nombreLinea} devuelta al depósito`)
  }, TX))
  if (r.ok) revalidarPedido(pedidoId)
  return r
}

// ── Confirmar la entrega ─────────────────────────────────────────────────────────────────────

/**
 * El cliente se lleva lo recibido: en UN paso se cobra lo que pagó en ese momento (cobrarPedido),
 * se anota el vuelto si se le dio (sale como devolución del saldo a favor que dejó el pago, ver
 * devolverACliente) y las líneas elegidas pasan a entregado, vengan de una caja o del depósito.
 * Todo o nada bajo el cerrojo del pedido: si queda saldo y no se marcó "entregar igual", no se
 * guarda ni el cobro. Las reglas de qué se entrega viven en lib/saldo-entrega.ts.
 */
export async function confirmarEntrega(pedidoId: number, formData: FormData): Promise<ActionResult> {
  const ids = [...new Set(formData.getAll('itemId').map(v => parseInt(String(v), 10)))]
  if (ids.length === 0 || ids.some(n => !Number.isInteger(n))) return fallo('Marcá qué piezas se lleva.')

  const metodoPago = (formData.get('metodoPago') as string)?.trim() || null
  const bs = leerCobroBs(formData, metodoPago, true)
  if (!bs.ok) return fallo(bs.error)
  const crudo = String(formData.get('monto') ?? '').trim()
  // Vacío = no pagó nada en la entrega (ya estaba pago, o se lo lleva debiendo). Ilegible se rechaza.
  const monto = bs.cobro ? bs.cobro.montoUsd : crudo === '' ? 0 : parseFloat(crudo.replace(',', '.'))
  if (!Number.isFinite(monto) || monto < 0) return fallo('Lo que pagó no es un número válido.')
  if (monto > 0 && !esMetodoPagoValido(metodoPago)) return fallo('Elegí cómo pagó.')
  const vuelto = leerDevolucion(formData)
  if (!vuelto.ok) return fallo(vuelto.error)
  if (vuelto.devolucion && monto === 0) return fallo('Hay vuelto sin pago: anotá lo que entregó el cliente.')
  const conSaldo = formData.get('entregarConSaldo') === 'on'
  const nota = (formData.get('descripcion') as string)?.trim() || null
  const rawFecha = (formData.get('fecha') as string)?.trim()
  const fecha = rawFecha ? new Date(`${rawFecha}T12:00:00`) : new Date()

  const r = await conErrorDeNegocio(() => db.$transaction(async tx => {
    if (!(await bloquearPedido(tx, pedidoId))) throw new ErrorDeNegocio('Ese pedido ya no existe. Recargá la página.')
    const p = await tx.pedido.findUniqueOrThrow({
      where: { id: pedidoId },
      select: {
        tipo: true, status: true, clientName: true,
        items: {
          select: {
            id: true, salePrice: true, quantity: true, shippingStatus: true,
            incidencias: { select: { tipo: true, estado: true } },
            product: { select: { nameEs: true } },
            ensamble: { select: { nameEs: true, nameEn: true } },
          },
        },
      },
    })
    if (!seEntregaDesdeElPedido(p.tipo) || p.status !== 'pedido') {
      throw new ErrorDeNegocio('Solo se confirma la entrega de un pedido de cliente confirmado.')
    }
    const lineas = p.items.filter(i => ids.includes(i.id))
    if (lineas.length !== ids.length) throw new ErrorDeNegocio('Alguna pieza ya no está en el pedido. Recargá la página.')
    for (const l of lineas) {
      const no = motivoNoEntregable(l)
      if (no) throw new ErrorDeNegocio(`${nombreDeLinea(l)} ${no}. Recargá la página.`)
    }
    const valores = p.items.map(i => ({ salePrice: Number(i.salePrice), quantity: i.quantity }))
    const depositoAhora = async () => (await bloquearPedido(tx, pedidoId))!.depositUsd

    // Primero la plata, después las piezas.
    if (monto > 0) {
      const c = await cobrarPedido(tx, {
        pedidoId, monto, categoria: 'pago_cliente', fecha, metodoPago,
        descripcion: ['Pago en la entrega', nota].filter(Boolean).join(' · '),
        tasaBs: bs.cobro?.tasaBs, montoBs: bs.cobro?.montoBs,
      })
      if (!c.ok) throw new ErrorDeNegocio(c.error)
    }
    if (vuelto.devolucion) {
      const v = vuelto.devolucion
      const sobra = -saldoReal(valores, await depositoAhora())
      if (v.monto > sobra + 0.005) {
        throw new ErrorDeNegocio(
          sobra > 0.005
            ? `El vuelto no puede pasar de ${usd(sobra)}: es lo que pagó de más.`
            : 'Con lo que pagó no sobra nada: no hay vuelto que dar.',
        )
      }
      await devolverACliente(tx, { pedidoId, monto: v.monto, fecha: v.fecha, metodoPago: v.metodoPago, descripcion: 'Vuelto de la entrega', bs: v.bs })
    }
    const saldo = saldoReal(valores, await depositoAhora())
    if (debeSaldo(saldo) && !conSaldo) {
      throw new ErrorDeNegocio(
        `${mensajeEntregaConSaldo([{ pedidoId, clientName: p.clientName, saldoUsd: saldo }])} Si se lo lleva debiendo, marcá "entregar igual".`,
        'saldo_pendiente',
      )
    }

    const hecho = await tx.pedidoItem.updateMany({
      where: { id: { in: ids }, pedidoId, shippingStatus: 'en_venezuela' },
      data: { shippingStatus: 'entregado', shippingStatusAt: new Date() },
    })
    if (hecho.count !== ids.length) throw new ErrorDeNegocio('Alguna pieza cambió mientras tanto. Recargá la página.')
    await tx.pedidoItemEtapa.createMany({ data: ids.map(itemId => ({ itemId, desde: 'en_venezuela', hacia: 'entregado' })) })

    const partes = [
      `Entregado: ${lineas.map(l => `${l.quantity} × ${nombreDeLinea(l)}`).join(', ')}`,
      monto > 0 ? `Pagó en la entrega (${metodoPago})` : null,
      vuelto.devolucion ? `Vuelto ${usd(vuelto.devolucion.monto)} (${vuelto.devolucion.metodoPago})` : null,
      nota,
    ].filter(Boolean)
    await registrarEvento(tx, pedidoId, 'entrega', partes.join('\n'))
    if (debeSaldo(saldo)) {
      await registrarEvento(tx, pedidoId, 'entrega_con_saldo', `Se entregó con saldo pendiente de ${usd(saldo)} (confirmado al marcar la entrega)`)
    }
  }, TX))
  if (r.ok) revalidarPedido(pedidoId)
  return r
}

// ── Incidencias ──────────────────────────────────────────────────────────────────────────────

/** Anota un problema de una línea. Lo que se puede anotar depende de dónde esté (ver tiposPara). */
export async function reportarIncidencia(itemId: number, formData: FormData): Promise<ActionResult> {
  const tipoRaw = String(formData.get('tipo') ?? '')
  if (!esTipoIncidencia(tipoRaw)) return fallo('Elegí qué le pasó a la pieza.')
  const tipo: TipoIncidencia = tipoRaw
  // "No la mandó" va SKU por SKU (campos cant::…, ver CamposNoVino): lo anota reportarNoVino.
  if (tipo === 'sin_enviar' && [...formData.keys()].some(k => k.startsWith('cant::'))) return reportarNoVino(itemId, formData)
  const piezaRaw = String(formData.get('pieza') ?? '').trim()
  const pieza = piezaRaw && !(tipo === 'faltante' && piezaRaw === '__conjunto__') ? piezaRaw : null
  if (pieza && !admitePieza(tipo)) return fallo('Este tipo de problema se anota sobre la línea entera.')
  const cantidadEscrita = Number(formData.get('cantidad') ?? NaN)
  if ((!pieza || tipo === 'faltante') && (!Number.isSafeInteger(cantidadEscrita) || cantidadEscrita < 1)) {
    return fallo('La cantidad tiene que ser un entero ≥ 1.')
  }
  const nota = (formData.get('nota') as string)?.trim() || null
  // "No la mandó" va por SKU y admite unidades sueltas de un SKU: lo anota reportarNoVino.
  if (tipo === 'sin_enviar') {
    const fd = new FormData()
    const n = Number.isInteger(cantidadEscrita) ? cantidadEscrita : NaN
    if (pieza) fd.set(`cant::${pieza}`, Number.isNaN(n) ? 'todo' : String(n))
    else fd.set('cant::', String(n))
    if (nota) fd.set('nota', nota)
    return reportarNoVino(itemId, fd)
  }

  const cfg = toConfigMap(await db.config.findMany())
  const horas = num(cfg, 'reclamo_horas', RECLAMO_HORAS_DEFAULT)

  let pedidoId = 0
  const r = await conErrorDeNegocio(async () => {
    const previo = await db.pedidoItem.findUnique({ where: { id: itemId }, select: { pedidoId: true } })
    if (!previo) throw new ErrorDeNegocio('Esa línea ya no existe. Recargá la página.')
    pedidoId = previo.pedidoId

    await db.$transaction(async tx => {
      const actual = await bloquearPedido(tx, pedidoId)
      if (!actual) throw new ErrorDeNegocio('Ese pedido ya no existe.')
      const it = await tx.pedidoItem.findUnique({
        where: { id: itemId },
        select: {
          ...SELECT_LINEA_MOVIBLE,
          pedido: { select: { tipo: true, status: true } },
          product: { select: { nameEs: true } },
          ensamble: { select: { nameEs: true, nameEn: true } },
        },
      })
      if (!it) throw new ErrorDeNegocio('Esa línea ya no existe. Recargá la página.')
      // De stock propio solo se anota lo que el proveedor no mandó (no hay cliente que reclame).
      const propio = it.pedido.tipo === 'propio'
      if ((it.pedido.tipo !== 'cliente' && !propio) || it.pedido.status !== 'pedido') {
        throw new ErrorDeNegocio('Solo se anotan problemas de un pedido confirmado (de cliente o de stock propio).')
      }
      const linea = { shippingStatus: it.shippingStatus, costRealUsd: dec(it.costRealUsd) }
      if (!(propio ? tiposParaPropio(linea) : tiposPara(linea)).includes(tipo)) {
        throw new ErrorDeNegocio(`Esta línea no admite «${TIPO_LABELS[tipo]}» en la etapa en que está.`)
      }
      let cantidad = cantidadEscrita
      let descripcion = nombreDeLinea(it)
      if (pieza) {
        const piezas = Array.isArray(it.bundleItems) ? (it.bundleItems as unknown as BundlePiece[]) : []
        const coincidencias = piezas.filter(p => etiquetaPieza(p) === pieza)
        if (coincidencias.length === 0) throw new ErrorDeNegocio(`«${pieza}» no está en este conjunto (quizá ya se quitó). Recargá la página.`)
        const repetida = await tx.incidencia.count({ where: { itemId, estado: 'abierta', tipo, pieza } })
        if (repetida > 0) throw new ErrorDeNegocio(`«${pieza}» ya está marcada como «${TIPO_LABELS[tipo]}».`)
        if (tipo === 'faltante') {
          const maximo = coincidencias.reduce((total, p) => total + p.quantity, 0) * it.quantity
          if (cantidad > maximo) throw new ErrorDeNegocio(`La línea lleva ${maximo} unidad(es) de «${pieza}».`)
        } else {
          cantidad = coincidencias[0].quantity * it.quantity
        }
        descripcion = `${descripcion} — ${pieza}`
      } else if (cantidad > it.quantity) {
        throw new ErrorDeNegocio(`La línea tiene ${it.quantity} unidad(es): no se puede anotar ${cantidad}.`)
      }

      const origen = origenPara(linea)
      let notaFinal = nota
      // Los términos dan un plazo para reclamar. Pasado, no se rechaza al cliente de entrada: se anota
      // como lo que es y la decisión (reponer igual, o "no procede") es del dueño al resolverla.
      if (origen === 'cliente' && !dentroDePlazo(it.shippingStatusAt, horas)) {
        const aviso = `⚠ Reclamo fuera del plazo de ${horas} h desde la entrega.`
        notaFinal = notaFinal ? `${aviso} ${notaFinal}` : aviso
      }
      const nombre = descripcion
      await tx.incidencia.create({
        data: { pedidoId, itemId, descripcion: nombre, pieza, tipo, origen, cantidad, nota: notaFinal },
      })
      await registrarEvento(
        tx, pedidoId, 'incidencia',
        `${origen === 'cliente' ? 'Reclamo del cliente' : 'Problema'}: ${TIPO_LABELS[tipo]} · ${cantidad}× «${nombre}»` + (nota ? ` — ${nota}` : ''),
      )
    }, TX)
  })
  if (r.ok) revalidarPedido(pedidoId)
  return r
}

/**
 * "No vino", SKU por SKU: lo que el proveedor no mandó de una línea. `cant::<etiquetaPieza>` = unidades
 * de ese SKU (`cant::` en una pieza suelta; `todo` = todas las que lleva la línea). Vacío o 0 = vino.
 * Una incidencia "sin_enviar" por SKU, o una de la línea entera si no vino nada (planNoVino). Todo en
 * una transacción: o se anotan todas o ninguna.
 */
export async function reportarNoVino(itemId: number, formData: FormData): Promise<ActionResult> {
  const nota = (formData.get('nota') as string)?.trim() || null
  const crudas: [string, string][] = []
  for (const [k, v] of formData.entries()) {
    if (typeof v === 'string' && k.startsWith('cant::') && v.trim() !== '') crudas.push([k.slice('cant::'.length), v.trim()])
  }
  return reportarNoVinoVarios([{ itemId, crudas }], nota)
}

/**
 * Lo mismo para varias líneas a la vez (el buscador por SKU de la caja: un SKU cae en varios
 * pedidos). Una sola transacción: o se anota todo o nada. Los pedidos se bloquean en orden de id.
 */
export async function reportarNoVinoVarios(
  lineas: { itemId: number; crudas: [string, string][] }[],
  nota: string | null,
): Promise<ActionResult> {
  if (lineas.length === 0) return fallo('Poné cuántas unidades no tienen de al menos un SKU.')
  const ids = lineas.map(l => l.itemId)
  let pedidoIds: number[] = []
  const r = await conErrorDeNegocio(async () => {
    const previos = await db.pedidoItem.findMany({ where: { id: { in: ids } }, select: { id: true, pedidoId: true } })
    if (previos.length !== new Set(ids).size) throw new ErrorDeNegocio('Esa línea ya no existe. Recargá la página.')
    const pedidoDe = new Map(previos.map(p => [p.id, p.pedidoId]))
    pedidoIds = [...new Set(previos.map(p => p.pedidoId))].sort((a, b) => a - b)

    await db.$transaction(async tx => {
      for (const id of pedidoIds) {
        if (!(await bloquearPedido(tx, id))) throw new ErrorDeNegocio('Ese pedido ya no existe.')
      }
      for (const { itemId, crudas } of lineas) {
        await anotarNoVino(tx, itemId, pedidoDe.get(itemId)!, crudas, nota, lineas.length > 1)
      }
    }, TX)
  })
  if (r.ok) for (const id of pedidoIds) revalidarPedido(id)
  return r
}

// El cuerpo de reportarNoVino, con el pedido ya bloqueado. `conNombre`: en un lote, el error dice de
// qué línea es.
async function anotarNoVino(
  tx: Prisma.TransactionClient, itemId: number, pedidoId: number, crudas: [string, string][], nota: string | null, conNombre: boolean,
) {
  const it = await tx.pedidoItem.findUnique({
    where: { id: itemId },
    select: {
      ...SELECT_LINEA_MOVIBLE,
      pedido: { select: { tipo: true, status: true } },
      product: { select: { nameEs: true } },
      ensamble: { select: { nameEs: true, nameEn: true } },
      incidencias: { where: { estado: 'abierta', tipo: 'sin_enviar' }, select: { tipo: true, estado: true, cantidad: true, pieza: true } },
    },
  })
  if (!it) throw new ErrorDeNegocio('Esa línea ya no existe. Recargá la página.')
  if ((it.pedido.tipo !== 'cliente' && it.pedido.tipo !== 'propio') || it.pedido.status !== 'pedido') {
    throw new ErrorDeNegocio('Solo se anota en un pedido confirmado (de cliente o de stock propio).')
  }
  if (!tiposPara({ shippingStatus: it.shippingStatus, costRealUsd: dec(it.costRealUsd) }).includes('sin_enviar')) {
    throw new ErrorDeNegocio('Esta línea ya llegó a Venezuela: lo que falte es «Llegó incompleta», desde el pedido.')
  }
  const piezas = Array.isArray(it.bundleItems) ? (it.bundleItems as unknown as BundlePiece[]) : []
  const cantidades = new Map<string, number>()
  for (const [clave, v] of crudas) {
    const p = piezas.find(x => etiquetaPieza(x) === clave)
    const n = v === 'todo' ? (p ? p.quantity * it.quantity : it.quantity) : Number(v)
    if (!Number.isInteger(n) || n < 0) throw new ErrorDeNegocio(`«${clave || nombreDeLinea(it)}»: la cantidad tiene que ser un entero ≥ 0.`)
    cantidades.set(clave, n)
  }
  const plan = planNoVino({ quantity: it.quantity, piezas }, cantidades, sinEnviarDe(it.incidencias))
  if (!plan.ok) throw new ErrorDeNegocio(conNombre ? `«${nombreDeLinea(it)}» (#${pedidoId}): ${plan.error}` : plan.error)

  const nombre = nombreDeLinea(it)
  for (const inc of plan.incidencias) {
    const descripcion = inc.pieza ? `${nombre} — ${inc.pieza}` : nombre
    await tx.incidencia.create({
      data: { pedidoId, itemId, descripcion, pieza: inc.pieza, tipo: 'sin_enviar', origen: 'operacion', cantidad: inc.cantidad, nota },
    })
  }
  const todas = [...it.incidencias, ...plan.incidencias.map(i => ({ tipo: 'sin_enviar', estado: 'abierta', ...i }))]
  if (lineaNoViene(it.quantity, sinEnviarDe(todas), piezas)) await noVinoVuelveACamino(tx, itemId, it.shippingStatus)
  await registrarEvento(
    tx, pedidoId, 'incidencia',
    `Problema: ${TIPO_LABELS.sin_enviar} · ` +
      plan.incidencias.map(i => `${i.cantidad}× «${i.pieza ?? nombre}»`).join(', ') +
      (nota ? ` — ${nota}` : ''),
  )
}

// La plata que vuelve del proveedor entra al libro ligada a su caja y a él: descuenta de lo que
// figura como pagado (lib/movimientos.ts, CATEGORIAS_REEMBOLSO_PROVEEDOR). No va ligada al pedido: no
// es un cobro del cliente y no toca depositUsd.
async function registrarReembolsoProveedor(
  tx: Prisma.TransactionClient,
  it: { envioId: number | null; supplierId: number | null },
  inc: { cantidad: number; descripcion: string },
  pedidoId: number,
  devuelto: number | null,
  metodo: string | null,
  detalle: string[],
) {
  if (devuelto == null || devuelto <= 0) return
  if (!esMetodoPagoValido(metodo)) {
    throw new ErrorDeNegocio('Elegí por dónde te devolvió la plata el proveedor.')
  }
  await tx.movimiento.create({
    data: {
      fecha: new Date(),
      tipo: 'ingreso',
      categoria: 'reembolso_proveedor',
      monto: Math.round(devuelto * 100) / 100,
      metodoPago: metodo,
      cuenta: cuentaDeMetodo(metodo),
      descripcion: `Reembolso del proveedor: ${inc.cantidad}× «${inc.descripcion}» (pedido #${pedidoId})`,
      envioId: it.envioId,
      supplierId: it.supplierId,
    },
  })
  detalle.push(`El proveedor devolvió ${usd(devuelto)} (${metodo})`)
}

/**
 * Cierra una incidencia abierta. Qué hace con la plata cada resolución está en lib/incidencias.ts:
 * `reposicion` crea un pedido a $0; `reembolso` baja lo vendido, saca de la línea el costo de esas
 * unidades y lo deja como pérdida del pedido (opcionalmente devolviéndole plata al cliente).
 */
export async function resolverIncidencia(incidenciaId: number, formData: FormData): Promise<ActionResult> {
  const resolucionRaw = String(formData.get('resolucion') ?? '')
  if (!esResolucion(resolucionRaw)) return fallo('Elegí cómo se resuelve.')
  const resolucion = resolucionRaw
  const notaCierre = (formData.get('nota') as string)?.trim() || null
  const perdidaCruda = String(formData.get('perdidaUsd') ?? '').trim().replace(',', '.')
  const perdidaEscrita = perdidaCruda === '' ? null : parseFloat(perdidaCruda)
  if (perdidaEscrita != null && (!Number.isFinite(perdidaEscrita) || perdidaEscrita < 0)) {
    return fallo('La pérdida no es un monto válido.')
  }
  const dev = leerDevolucion(formData)
  if (!dev.ok) return fallo(dev.error)
  // Al reembolsar algo que el proveedor no mandó: cuánto te devolvió y por dónde. Vacío no es 0
  // (se rechaza en motivoResolucionInvalida); un 0 escrito es "no me devolvió nada".
  const devueltoCrudo = String(formData.get('devueltoProveedorUsd') ?? '').trim().replace(',', '.')
  const devueltoProveedor = devueltoCrudo === '' ? null : Number(devueltoCrudo)
  const metodoDevuelto = (formData.get('metodoDevuelto') as string)?.trim() || null
  if (metodoDevuelto != null && !(METODOS_PAGO_EGRESO as readonly string[]).includes(metodoDevuelto)) {
    return fallo('Elegí por dónde te devolvió la plata el proveedor.')
  }
  if (resolucion === 'reembolso' && devueltoProveedor != null && devueltoProveedor > 0 && !metodoDevuelto) {
    return fallo('Elegí por dónde te devolvió la plata el proveedor.')
  }

  let pedidoId = 0
  let reposicionId: number | null = null
  const r = await conErrorDeNegocio(async () => {
    const previo = await db.incidencia.findUnique({ where: { id: incidenciaId }, select: { pedidoId: true } })
    if (!previo) throw new ErrorDeNegocio('Esa incidencia ya no existe. Recargá la página.')
    pedidoId = previo.pedidoId

    await db.$transaction(async tx => {
      const actual = await bloquearPedido(tx, pedidoId)
      if (!actual) throw new ErrorDeNegocio('Ese pedido ya no existe.')
      const inc = await tx.incidencia.findUnique({
        where: { id: incidenciaId },
        include: {
          pedido: { select: { id: true, clientName: true, clienteId: true, tipo: true, status: true } },
          item: { select: SELECT_LINEA_MOVIBLE },
        },
      })
      if (!inc) throw new ErrorDeNegocio('Esa incidencia ya no existe. Recargá la página.')
      // Una segunda pestaña o un doble click la encuentran ya cerrada y no hacen nada más.
      if (inc.estado !== 'abierta') throw new ErrorDeNegocio('Esa incidencia ya estaba resuelta. Recargá la página.')
      if (!esTipoIncidencia(inc.tipo)) throw new ErrorDeNegocio('Incidencia con un tipo desconocido.')
      const origen = inc.origen === 'cliente' ? 'cliente' : 'operacion'
      const linea = inc.item
        ? { quantity: inc.item.quantity, salePrice: Number(inc.item.salePrice), costRealUsd: dec(inc.item.costRealUsd) }
        : null

      const propio = inc.pedido.tipo === 'propio'
      const sinEnviar = inc.tipo === 'sin_enviar'
      const invalido = motivoResolucionInvalida({
        tipo: inc.tipo, origen, cantidad: inc.cantidad, resolucion, linea, perdidaUsd: perdidaEscrita,
        propio, devueltoProveedorUsd: devueltoProveedor, pieza: inc.pieza,
      })
      if (invalido) throw new ErrorDeNegocio(invalido)
      if ((resolucion === 'reposicion' || resolucion === 'reembolso') && (!(inc.pedido.tipo === 'cliente' || (propio && sinEnviar)) || inc.pedido.status !== 'pedido')) {
        throw new ErrorDeNegocio('Solo se repone o reembolsa en un pedido confirmado.')
      }
      if (sinEnviar && resolucion === 'reembolso' && (devueltoProveedor ?? 0) > 0 && metodoDevuelto == null) {
        throw new ErrorDeNegocio('Elegí por dónde te devolvió la plata el proveedor.')
      }
      if (propio && dev.devolucion) throw new ErrorDeNegocio('Un pedido de stock propio no tiene cliente a quien devolverle.')

      const cierre = { estado: 'resuelta', resolucion, resueltaAt: new Date() }
      const detalle: string[] = [
        `${TIPO_LABELS[inc.tipo]} · ${inc.cantidad}× «${inc.descripcion}» → ${RESOLUCION_LABELS[resolucion]}`,
      ]

      if (resolucion === 'reposicion') {
        const it = inc.item!
        if (inc.pieza) {
          const piezas = Array.isArray(it.bundleItems) ? (it.bundleItems as unknown as BundlePiece[]) : []
          const coincidencias = piezas.filter(p => etiquetaPieza(p) === inc.pieza)
          const maximo = coincidencias.reduce((total, p) => total + p.quantity, 0) * it.quantity
          if (inc.cantidad < 1 || inc.cantidad > maximo) {
            throw new ErrorDeNegocio('La cantidad faltante ya no coincide con las piezas del conjunto. Revisá la incidencia.')
          }
          const pieza = { ...coincidencias[0], quantity: inc.cantidad }
          reposicionId = await crearReposicion(tx, inc.pedido, { ...it, bundleItems: [pieza] }, 1)
        } else {
          reposicionId = await crearReposicion(tx, inc.pedido, it, inc.cantidad)
        }
        await tx.incidencia.update({ where: { id: inc.id }, data: { ...cierre, reposicionId } })
        detalle.push(`Pedido de reposición #${reposicionId}`)
      } else if (resolucion === 'reembolso' && inc.pieza) {
        // Un SKU de un conjunto que el proveedor no mandó y reembolsó: baja ese SKU del snapshot.
        const it = inc.item!
        const piezas = Array.isArray(it.bundleItems) ? (it.bundleItems as unknown as BundlePiece[]) : []
        const plan = planReembolsoPieza(
          { quantity: it.quantity, costRealUsd: linea!.costRealUsd, piezas }, inc.pieza, inc.cantidad, devueltoProveedor ?? 0,
        )
        if (!plan.ok) throw new ErrorDeNegocio(plan.error)
        // Pasar a 1 set cambia lo que cuenta una incidencia de la línea entera (va en sets).
        const unSet = plan.sets !== it.quantity
        if (unSet && await tx.incidencia.count({ where: { itemId: it.id, estado: 'abierta', pieza: null } }) > 0) {
          throw new ErrorDeNegocio('El conjunto tiene un problema abierto de la línea entera: resolvelo primero.')
        }
        await tx.incidencia.update({ where: { id: inc.id }, data: { ...cierre, perdidaUsd: plan.perdidaUsd } })
        if (plan.quitaLinea) {
          await tx.pedidoItem.delete({ where: { id: it.id } })
        } else {
          await tx.pedidoItem.update({
            where: { id: it.id },
            data: {
              bundleItems: plan.piezasNuevas as unknown as Prisma.InputJsonValue, costRealUsd: plan.costRealNuevo,
              ...(unSet ? { quantity: plan.sets, salePrice: Math.round(Number(it.salePrice) * it.quantity * 100) / 100 } : {}),
            },
          })
        }
        detalle.push(
          plan.quitaLinea
            ? 'El conjunto se quedó sin piezas y sale del pedido'
            : `El conjunto ya no lleva ${inc.cantidad}× «${inc.pieza}»` + (propio ? '' : ' (el precio de venta no cambia: ajustalo editando el pedido si corresponde)'),
        )
        if (plan.perdidaUsd > 0) detalle.push(`Pérdida ${usd(plan.perdidaUsd)}`)
        await registrarReembolsoProveedor(tx, it, inc, pedidoId, devueltoProveedor, metodoDevuelto, detalle)
        if (dev.devolucion) {
          await devolverACliente(tx, {
            pedidoId, monto: dev.devolucion.monto, fecha: dev.devolucion.fecha, metodoPago: dev.devolucion.metodoPago,
            descripcion: `Reembolso: ${inc.descripcion}`, bs: dev.devolucion.bs,
          })
          detalle.push(`Devuelto ${usd(dev.devolucion.monto)} (${dev.devolucion.metodoPago})`)
        }
      } else if (resolucion === 'reembolso') {
        const it = inc.item!
        const costoUnidades = perdidaSugerida(linea!.costRealUsd, linea!.quantity, inc.cantidad)
        // Lo que devolvió el proveedor ya no es pérdida: se pierde solo lo pagado que no volvió.
        const perdida = perdidaEscrita ?? (sinEnviar ? perdidaTrasDevolucion(costoUnidades, devueltoProveedor ?? 0) : costoUnidades)
        const plan = planReembolso(linea!, inc.cantidad, perdida)
        await tx.incidencia.update({ where: { id: inc.id }, data: { ...cierre, perdidaUsd: plan.perdidaUsd } })
        if (plan.quitaLinea) {
          await tx.pedidoItem.delete({ where: { id: it.id } })
        } else {
          await tx.pedidoItem.update({ where: { id: it.id }, data: { quantity: plan.quedan, costRealUsd: plan.costRealNuevo } })
        }
        detalle.push(
          (propio ? `Bajan ${inc.cantidad} unidad(es) de la línea` : `Baja lo vendido ${usd(plan.bajaVentaUsd)}`) +
          (plan.perdidaUsd > 0 ? ` · pérdida ${usd(plan.perdidaUsd)}` : ''),
        )
        if (sinEnviar) await registrarReembolsoProveedor(tx, it, inc, pedidoId, devueltoProveedor, metodoDevuelto, detalle)
        if (dev.devolucion) {
          await devolverACliente(tx, {
            pedidoId, monto: dev.devolucion.monto, fecha: dev.devolucion.fecha, metodoPago: dev.devolucion.metodoPago,
            descripcion: `Reembolso: ${inc.descripcion}`, bs: dev.devolucion.bs,
          })
          detalle.push(`Devuelto ${usd(dev.devolucion.monto)} (${dev.devolucion.metodoPago})`)
        }
      } else {
        await tx.incidencia.update({ where: { id: inc.id }, data: cierre })
      }

      if (notaCierre) detalle.push(notaCierre)
      await registrarEvento(tx, pedidoId, 'incidencia_resuelta', detalle.join('\n'))
    }, TX)
  })
  if (r.ok) revalidarPedido(pedidoId, reposicionId != null ? [reposicionId] : [])
  return r
}

/**
 * Cambia por dónde viaja un pedido por Miami (Shoppre o reenvío por kilo), aunque ya esté
 * confirmado, mientras ninguna línea esté en una caja: el pedido entra solo en una caja aérea de
 * su mismo reenvío (motivoReenvioNoCoincide), y esto es la salida cuando la caja de ese reenvío
 * no se arma. No toca precios de venta ni cobros. Al pasar a por kilo congela la tarifa de
 * referencia de /config (sin ella se rechaza); al pasar a Shoppre la borra.
 */
export async function cambiarReenvioPedido(id: number, reenvio: string): Promise<ActionResult> {
  const r = await conErrorDeNegocio(async () => {
    if (!isReenvio(reenvio)) throw new ErrorDeNegocio('Ese reenvío no existe.')
    const tarifaKgInr = reenvio === 'por_kilo' ? tarifaKgReferencia(toConfigMap(await db.config.findMany())) : null
    if (reenvio === 'por_kilo' && tarifaKgInr == null) {
      throw new ErrorDeNegocio('Falta la tarifa ₹/kg de referencia en Configuración: sin ella no se puede pasar a por kilo.')
    }
    await db.$transaction(async tx => {
      const estado = await bloquearPedido(tx, id)
      if (!estado) throw new ErrorDeNegocio(`El pedido #${id} ya no existe.`)
      const p = await tx.pedido.findUniqueOrThrow({
        where: { id },
        select: { via: true, reenvio: true, items: { where: { envioId: { not: null } }, select: { id: true }, take: 1 } },
      })
      const motivo = motivoReenvioFijo({ via: p.via, status: estado.status, enCaja: p.items.length > 0 })
      if (motivo) throw new ErrorDeNegocio(motivo)
      if (p.reenvio === reenvio) return
      // Guardado: si una línea entró a una caja entre la lectura y acá, no se cambia nada.
      const hecho = await tx.pedido.updateMany({
        where: { id, via: { not: 'express' }, items: { none: { envioId: { not: null } } } },
        data: { reenvio, tarifaKgInr },
      })
      if (hecho.count === 0) throw new ErrorDeNegocio('Una línea del pedido acaba de entrar a una caja: el reenvío es el de la caja. Recargá la página.')
      await registrarEvento(tx, id, 'reenvio', reenvio === 'por_kilo'
        ? `Reenvío cambiado a por kilo (₹${tarifaKgInr}/kg): va en una caja aérea por kilo`
        : 'Reenvío cambiado a Shoppre: va en una caja aérea Shoppre')
    })
  })
  if (r.ok) {
    revalidarPedido(id)
    revalidatePath('/envios')
  }
  return r
}

/**
 * Cambia la vía de un pedido confirmado (normal ↔ express) sin recotizar ni tocar cobros,
 * mientras ninguna línea esté en una caja, comprada, servida del depósito o avanzada más allá de
 * pendiente (motivoViaFija). Pensado para reposiciones (que nacen confirmadas como normales) o
 * pedidos cuya vía se decide cambiar antes de meterlos en caja.
 */
export async function cambiarViaPedido(id: number, via: string): Promise<ActionResult> {
  const r = await conErrorDeNegocio(async () => {
    if (via !== 'normal' && via !== 'express') throw new ErrorDeNegocio('Esa vía no existe.')
    const cfg = via === 'normal' ? toConfigMap(await db.config.findMany()) : null
    await db.$transaction(async tx => {
      const estado = await bloquearPedido(tx, id)
      if (!estado) throw new ErrorDeNegocio(`El pedido #${id} ya no existe.`)
      const p = await tx.pedido.findUniqueOrThrow({
        where: { id },
        select: {
          tipo: true, via: true, reenvio: true, tarifaKgInr: true,
          items: { select: { envioId: true, shippingStatus: true, costRealUsd: true, desdeStock: true } },
        },
      })
      const motivo = motivoViaFija({
        tipo: p.tipo,
        status: estado.status,
        enCaja: p.items.some(it => it.envioId != null),
        avanzado: p.items.some(esLineaAvanzada),
      })
      if (motivo) throw new ErrorDeNegocio(motivo)
      if (p.via === via) return

      const reenvioActual = reenvioDe(p.reenvio)
      let nuevoReenvio = reenvioActual
      let nuevaTarifa: number | null = null
      if (via === 'normal' && reenvioActual === 'por_kilo') {
        const ref = cfg ? tarifaKgReferencia(cfg) : null
        nuevaTarifa = p.tarifaKgInr != null ? Number(p.tarifaKgInr) : ref
        if (nuevaTarifa == null) nuevoReenvio = 'shoppre'
      }

      // Guardado: si una línea entró a una caja, se compró o avanzó entre la lectura y acá, no cambia.
      const hecho = await tx.pedido.updateMany({
        where: {
          id,
          tipo: { not: 'venta' },
          status: 'pedido',
          items: {
            none: {
              OR: [
                { envioId: { not: null } },
                { shippingStatus: { not: 'pendiente' } },
                { costRealUsd: { not: null } },
                { desdeStock: true },
              ],
            },
          },
        },
        data: { via, cajaExpressId: null, reenvio: nuevoReenvio, tarifaKgInr: nuevaTarifa },
      })
      if (hecho.count === 0) {
        throw new ErrorDeNegocio('El pedido cambió mientras tanto (alguna pieza entró a una caja o avanzó). Recargá la página.')
      }
      await registrarEvento(tx, id, 'via', via === 'express'
        ? 'Vía cambiada a express: puede entrar en una caja express'
        : `Vía cambiada a normal (por Miami · ${nuevoReenvio === 'por_kilo' ? `por kilo ₹${nuevaTarifa}/kg` : 'Shoppre'})`)
    })
  })
  if (r.ok) {
    revalidarPedido(id)
    revalidatePath('/envios')
  }
  return r
}
