'use server'

import { db } from '@/lib/db'
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { exigirTelefono, findOrCreateCliente, revalidateClientes } from '@/lib/clientes'
import { ErrorDeNegocio, conErrorDeNegocio, type ActionResult } from '@/lib/action-result'
import { escalonBcvVigente } from '@/lib/calc'
import { toConfigMap } from '@/lib/config'
import { cobraEnBolivares, esMetodoPagoValido } from '@/lib/pagos'
import { leerCobroBs } from '@/lib/cuentas'
import { bloquearPedido, cobrarPedido, devolverACliente } from '@/lib/movimientos'
import { leerDevolucion } from '@/lib/devolucion'
import { saldoReal } from '@/lib/saldo-entrega'
import { costoDeLinea, motivoNoVendible, type LineaVenta } from '@/lib/venta-stock'
import { toModelIds, type MotoModelId } from '@/lib/modelo'
import { whereModel } from '@/lib/catalog'
import { codigoContiene } from '@/lib/alt-sku'
import { productoNombreContiene } from '@/lib/nombres'
import { moverStock, StockInsuficiente } from '@/lib/stock'
import { costosEnDepositoDb, type CostoYPrecioDeposito } from '@/lib/costo-stock'

// Una pieza del depósito tal como la ve el formulario de venta.
export interface PiezaEnStock {
  id: number
  nameEs: string
  nameEn: string | null
  bajajCode: string | null
  stock: number
  /** Estante del depósito, para ir a buscarla. null = sin asignar. */
  ubicacion: string | null
  price: number
  /** Precio de catálogo (Product.price, aéreo normal) sin ajustar. */
  precioCatalogo: number
  /** true cuando el costo real en depósito obligó a subir el precio sugerido sobre el de catálogo. */
  ajustadoPorCosto: boolean
  imageUrl: string | null
  models: MotoModelId[]
  // Costo real de las unidades en el depósito (capas FIFO vigentes, con fallback a landedCostUsd).
  costoUnitUsd: number | null
}

const SELECT_EN_STOCK = {
  id: true, nameEs: true, nameEn: true, bajajCode: true, stock: true, ubicacion: true, price: true, imageUrl: true,
  compatibleModels: true, landedCostUsd: true,
} as const

type RowEnStock = {
  id: number; nameEs: string; nameEn: string | null; bajajCode: string | null; stock: number; ubicacion: string | null; price: { toString(): string }
  imageUrl: string | null; compatibleModels: string | null; landedCostUsd: { toString(): string } | null
}

function aPiezaEnStock(p: RowEnStock, costos: Map<number, CostoYPrecioDeposito>): PiezaEnStock {
  const c = costos.get(p.id)
  const precioCatalogo = c?.precioCatalogoUsd ?? parseFloat(p.price.toString())
  return {
    id: p.id,
    nameEs: p.nameEs,
    nameEn: p.nameEn,
    bajajCode: p.bajajCode,
    stock: p.stock,
    ubicacion: p.ubicacion,
    price: c?.precioSugeridoUsd ?? precioCatalogo,
    precioCatalogo,
    ajustadoPorCosto: c?.ajustadoPorCosto ?? false,
    imageUrl: p.imageUrl,
    models: toModelIds(p.compatibleModels),
    costoUnitUsd: c ? c.costoUnitUsd : (p.landedCostUsd != null ? parseFloat(p.landedCostUsd.toString()) : null),
  }
}

// Solo lo que se puede vender: piezas con stock. Una venta directa saca del depósito, así que
// una pieza en cero no tiene nada que hacer en el buscador (para eso está el presupuesto).
// `modelo` es el mismo filtro de moto que el armador de presupuestos.
export async function buscarEnStock(term: string, modelo?: string) {
  const q = term.trim()
  if (q.length < 2) return []
  const rows = await db.product.findMany({
    where: {
      stock: { gt: 0 },
      ...whereModel(modelo),
      OR: [
        ...productoNombreContiene(q),
        ...codigoContiene(q),
      ],
    },
    select: SELECT_EN_STOCK,
    take: 12,
    orderBy: [{ nameEn: 'asc' }, { nameEs: 'asc' }],
  })
  const costos = await costosEnDepositoDb(rows.map(r => r.id))
  return rows.map(r => aPiezaEnStock(r, costos))
}

// Las piezas con que arranca la venta ya cargada (el «Vender» del inicio, el carrito del modo
// Vender del teléfono). Las que no existen o ya no tienen stock no vienen: la venta abre sin ellas.
export async function piezasEnStock(ids: number[]): Promise<PiezaEnStock[]> {
  const validos = ids.filter(id => Number.isInteger(id) && id > 0)
  if (validos.length === 0) return []
  const ps = await db.product.findMany({ where: { id: { in: validos }, stock: { gt: 0 } }, select: SELECT_EN_STOCK })
  const costos = await costosEnDepositoDb(ps.map(p => p.id))
  return ps.map(p => aPiezaEnStock(p, costos))
}

// Las piezas de un ensamble (todas sus variantes por moto) que están en el depósito, agrupadas
// como en el despiece. Las que no tienen stock no se listan: no se pueden vender. Se cargan al
// abrir el ensamble, igual que en el armador de presupuestos.
export async function getComponentesEnStock(ensambleIds: number[]) {
  const comps = await db.ensambleComponente.findMany({
    where: { ensambleId: { in: ensambleIds }, product: { stock: { gt: 0 } } },
    select: { id: true, groupName: true, sortOrder: true, product: { select: SELECT_EN_STOCK } },
    orderBy: [{ groupName: 'asc' }, { sortOrder: 'asc' }, { id: 'asc' }],
  })
  const costos = await costosEnDepositoDb(comps.map(c => c.product.id))
  return comps.map(c => ({ id: c.id, groupName: c.groupName, product: aPiezaEnStock(c.product, costos) }))
}

function leerLineas(formData: FormData): LineaVenta[] {
  let crudo: unknown
  try {
    crudo = JSON.parse((formData.get('items') as string) ?? '')
  } catch {
    throw new ErrorDeNegocio('No se pudieron leer las piezas de la venta. Recargá la página.')
  }
  if (!Array.isArray(crudo)) throw new ErrorDeNegocio('Las piezas de la venta llegaron en un formato inesperado.')
  return crudo.map(raw => {
    const l = raw as Partial<Record<keyof LineaVenta, unknown>>
    return {
      productId: Number(l.productId),
      quantity: Number(l.quantity),
      salePrice: Number(l.salePrice),
      costoUnitUsd: Number(l.costoUnitUsd),
    }
  })
}

async function resolverCliente(formData: FormData) {
  const raw = ((formData.get('clienteId') as string) ?? '').trim()
  if (raw === '__new__') {
    const nombre = (formData.get('nuevoClienteNombre') as string)?.trim()
    if (!nombre) return null
    const telefono = (formData.get('nuevoClienteTelefono') as string)?.trim() || null
    return (await findOrCreateCliente(nombre, telefono)).cliente
  }
  const id = parseInt(raw)
  const cliente = Number.isNaN(id) ? null : await db.cliente.findUnique({ where: { id } })
  return cliente && exigirTelefono(cliente)
}

// Un cobro del formulario (`sufijo` '' o '2'). Vacío = todavía no pagó; un número ilegible o
// negativo no es ninguna de las dos cosas. En Bs se escriben los bolívares y la tasa, y los
// dólares salen de dividir.
function leerCobro(formData: FormData, sufijo: string) {
  const metodoPago = (formData.get(`metodoPago${sufijo}`) as string)?.trim() || null
  const bs = leerCobroBs(formData, metodoPago, true, sufijo)
  if (!bs.ok) throw new ErrorDeNegocio(bs.error)
  if (bs.cobro) return { metodoPago, monto: bs.cobro.montoUsd, bs: bs.cobro }
  const raw = (formData.get(`monto${sufijo}`) as string)?.trim()
  if (!raw || cobraEnBolivares(metodoPago)) return null
  const monto = parseFloat(raw)
  if (!Number.isFinite(monto) || monto <= 0) throw new ErrorDeNegocio('El monto cobrado tiene que ser mayor que 0 (o dejalo vacío si todavía no pagó).')
  if (!esMetodoPagoValido(metodoPago)) throw new ErrorDeNegocio('Elegí el método de pago.')
  return { metodoPago, monto, bs: null }
}

// Una venta del depósito: el pedido nace confirmado y entregado, el stock baja en la misma
// transacción y, si el cliente pagó algo, el cobro entra al libro por la misma puerta que
// cualquier otro (cobrarPedido: conversión BCV, Bs y tasa). Sin monto, queda por cobrar.
export async function registrarVenta(formData: FormData): Promise<ActionResult> {
  return conErrorDeNegocio(() => crearVenta(formData))
}

async function crearVenta(formData: FormData) {
  const lineas = leerLineas(formData)
  const cliente = await resolverCliente(formData)
  if (!cliente) throw new ErrorDeNegocio('Elegí un cliente, o escribí el nombre del nuevo.')

  const notas = (formData.get('notas') as string)?.trim() || null
  const rawFecha = (formData.get('fecha') as string)?.trim()
  const fecha = rawFecha ? new Date(`${rawFecha}T12:00:00`) : new Date()
  // Hasta dos cobros (parte en Bs y parte en efectivo): cada uno entra al libro por separado.
  const cobros = ['', '2'].map(s => leerCobro(formData, s)).filter(c => c != null)
  // El vuelto: pagó con un billete más grande y se le devolvió la diferencia, por el mismo medio
  // o por otro (pagó $20 y el vuelto fue en Bs). Sale como en la entrega de un pedido: una
  // devolución del saldo a favor que dejó el pago, así el libro tiene lo que entró y lo que salió.
  const vuelto = leerDevolucion(formData)
  if (!vuelto.ok) throw new ErrorDeNegocio(vuelto.error)
  if (vuelto.devolucion && cobros.length === 0) throw new ErrorDeNegocio('Hay vuelto sin pago: anotá lo que entregó el cliente.')

  const cfg = toConfigMap(await db.config.findMany())
  // Como un pedido de cliente: el escalón de hoy queda congelado y el cliente ve el total a BCV.
  const escalon = escalonBcvVigente(cfg)
  const ahora = new Date()

  const pedido = await db.$transaction(async tx => {
    const piezas = await tx.product.findMany({
      where: { id: { in: lineas.map(l => l.productId).filter(Number.isInteger) } },
      select: { id: true, stock: true, nameEs: true, bajajCode: true },
    })
    const motivo = motivoNoVendible(lineas, piezas)
    if (motivo) throw new ErrorDeNegocio(motivo)

    const creado = await tx.pedido.create({
      data: {
        clientName: cliente.nombre,
        clienteId: cliente.id,
        notas,
        tipo: 'venta',
        status: 'pedido',
        brechaEscalonPct: escalon,
        ...(cobros.length > 0 ? { paymentMethod: cobros[0].metodoPago, depositAt: fecha } : {}),
        items: {
          create: lineas.map(l => ({
            productId: l.productId,
            quantity: l.quantity,
            salePrice: l.salePrice,
            shippingStatus: 'entregado',
            shippingStatusAt: ahora,
            compradoAt: ahora,
            costRealUsd: costoDeLinea(l.costoUnitUsd, l.quantity),
          })),
        },
      },
      include: { items: { select: { id: true, productId: true } } },
    })

    // El stock baja por el kardex (lib/stock.ts): si dos ventas compiten por la última unidad,
    // la base rechaza el stock negativo de la segunda y la transacción entera se deshace — el
    // pedido, el cobro y lo que las otras líneas ya habían descontado.
    const itemDe = new Map(creado.items.map(i => [i.productId, i.id]))
    try {
      await moverStock(tx, lineas.map(l => ({
        productId: l.productId, cantidad: -l.quantity, motivo: 'venta' as const,
        costoUnitUsd: l.costoUnitUsd, pedidoId: creado.id, pedidoItemId: itemDe.get(l.productId),
      })))
    } catch (e) {
      if (!(e instanceof StockInsuficiente)) throw e
      throw new ErrorDeNegocio(`${e.piezas.join(', ') || 'Una pieza'}: ya no alcanza el stock (otra venta se lo llevó). Recargá la página.`)
    }

    for (const c of cobros) {
      const r = await cobrarPedido(tx, {
        pedidoId: creado.id, monto: c.monto, categoria: 'pago_cliente', fecha, metodoPago: c.metodoPago,
        descripcion: 'Venta directa', tasaBs: c.bs?.tasaBs, montoBs: c.bs?.montoBs,
      })
      if (!r.ok) throw new ErrorDeNegocio(r.error)
    }
    if (vuelto.devolucion) {
      const v = vuelto.devolucion
      const sobra = -saldoReal(lineas, (await bloquearPedido(tx, creado.id))!.depositUsd)
      if (v.monto > sobra + 0.005) {
        throw new ErrorDeNegocio(
          sobra > 0.005
            ? `El vuelto no puede pasar de $${sobra.toFixed(2)}: es lo que pagó de más.`
            : 'Con lo que pagó no sobra nada: no hay vuelto que dar.',
        )
      }
      await devolverACliente(tx, {
        pedidoId: creado.id, monto: v.monto, fecha: v.fecha, metodoPago: v.metodoPago, descripcion: 'Vuelto de la venta', bs: v.bs,
      })
    }
    return creado
  }, { maxWait: 10_000, timeout: 20_000 })

  revalidarVentas()
  redirect(`/ventas/${pedido.id}`)
}

// Deshace una venta que no debió existir (se cargó mal, el cliente no se llevó nada): devuelve
// las piezas al depósito, saca sus cobros del libro y borra el pedido. NO es una devolución:
// plata que el cliente ya se llevó con la mercancía y vuelve es un egreso aparte, igual que
// corregir un adelanto no es reembolsarlo. El vuelto de la venta (`devolucion_cliente`) es parte
// del mismo cobro y se va con él.
export async function anularVenta(id: number): Promise<ActionResult> {
  const r = await conErrorDeNegocio(() => deshacerVenta(id))
  if (!r.ok) return r
  revalidarVentas()
  redirect('/ventas')
}

async function deshacerVenta(id: number) {
  await db.$transaction(async tx => {
    // El cerrojo del pedido primero, como en toda acción que toca sus movimientos.
    if (!(await bloquearPedido(tx, id))) return // ya la había anulado otra request

    const p = await tx.pedido.findUnique({
      where: { id },
      select: { tipo: true, items: { select: { id: true, productId: true, quantity: true } } },
    })
    if (!p) return
    if (p.tipo !== 'venta') throw new ErrorDeNegocio('Solo una venta directa se puede anular así.')

    const otros = await tx.movimiento.count({ where: { pedidoId: id, tipo: { not: 'ingreso' }, categoria: { not: 'devolucion_cliente' } } })
    if (otros > 0) throw new ErrorDeNegocio('Tiene egresos en el libro: sacalos primero.')

    // Las piezas vuelven por el kardex; la venta se borra y sus movimientos quedan sin pedido.
    await moverStock(tx, p.items.flatMap(it => it.productId != null
      ? [{ productId: it.productId, cantidad: it.quantity, motivo: 'anulacion_venta' as const, pedidoId: id, pedidoItemId: it.id }]
      : []))
    await tx.movimiento.deleteMany({ where: { pedidoId: id } })
    await tx.pedido.delete({ where: { id } })
  })
}

function revalidarVentas() {
  revalidatePath('/ventas')
  revalidatePath('/inventario')
  revalidatePath('/products')
  revalidatePath('/contabilidad')
  revalidatePath('/')
  revalidateClientes()
}
