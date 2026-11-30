'use server'

import { enlazarPiezaNueva } from '@/lib/recepcion-db'
import { db } from '@/lib/db'
import { compatibleModelsFrom } from '@/lib/modelo'
import { reprice } from '@/lib/reprice'
import { chequearMedidas, type Medidas } from '@/lib/measures-check'
import { margenPorDefecto } from '@/lib/config'
import type { Prisma } from '@prisma/client'
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { getConfig } from '@/lib/config-db'
import { toGramos, toNum } from '@/lib/parse'
import { ErrorDeNegocio, fallo, ok, type ActionResult } from '@/lib/action-result'
import { copiarImagenAlBucket } from '@/lib/imagen-producto'
import { motivoProductoEnUso } from '@/lib/producto-en-uso'
import { cambioFisico, medidoAtDesde, pesoPorPieza, MEDIDA_BASES, type MedidaBase } from '@/lib/medido'
import { moverStock, StockInsuficiente } from '@/lib/stock'
import { formatearEtiquetas } from '@/lib/nombres'

// Costo, precio y margen autoritativos: salen de `reprice` (lib/reprice.ts), la misma regla que
// la carga de medidas y la actualización de precios — no del JS del navegador, que pudo costear
// con una tasa que el timer ya cambió. Sin candado el precio sale del costo y el margen; con
// candado el precio es el escrito y lo que se deriva es el margen. Sin costo calculable (falta
// el ₹ o el peso) queda lo que vino del formulario: el precio todavía es manual.
//
// El margen vacío se respeta como vacío (= usar el global), aunque reprice proponga el efectivo:
// guardarlo fijaría a la pieza el default de hoy.
async function conPrecioDelServidor<T extends {
  priceInr: number | null; weightGrams: number | null; dimL: number | null; dimA: number | null; dimH: number | null
  margin: number | null; price: number; priceLocked: boolean; landedCostUsd: number | null
}>(data: T): Promise<T> {
  const cfg = await getConfig()
  const rp = reprice(data, cfg, margenPorDefecto(cfg))
  if (rp.landedCostUsd == null) return data
  return {
    ...data,
    landedCostUsd: rp.data.landedCostUsd ?? data.landedCostUsd,
    price: rp.data.price ?? data.price,
    margin: data.priceLocked && rp.data.margin != null ? rp.data.margin : data.margin,
  }
}

// Peso y medidas escritos a mano pasan por el mismo control que la carga con IA
// (lib/measures-check): un número ilegible, los cuatro a medias o una densidad imposible no se
// guardan. Solo se mira cuando cambiaron, para no trabar la edición de un nombre en una pieza
// que ya venía incompleta.
function motivoMedidas(m: Medidas, antes: Medidas | null): string | null {
  if ([m.weightGrams, m.dimL, m.dimA, m.dimH].some(v => v != null && !Number.isFinite(v))) {
    return 'Revisá el peso y las medidas: alguno no es un número.'
  }
  if (antes && !cambioFisico(m, antes)) return null
  const cargados = [m.weightGrams, m.dimL, m.dimA, m.dimH].filter(v => v != null).length
  if (cargados > 0 && cargados < 4) {
    return 'Peso y medidas van juntos: sin las tres medidas el flete por volumen da $0 y el precio sale bajo. Cargá los cuatro (o dejalos vacíos).'
  }
  const errores = chequearMedidas(m).filter(c => c.severidad === 'error')
  return errores.length > 0 ? errores.map(c => c.mensaje).join(' ') : null
}

// En qué base se midió (lib/medido.ts). Vacío = null (no se sabe); algo desconocido se rechaza.
function leerBaseMedida(formData: FormData): { medidaBase: MedidaBase | null } | { error: string } {
  const base = String(formData.get('medidaBase') ?? '').trim()
  if (base && !MEDIDA_BASES.includes(base as MedidaBase)) return { error: `Base de medida desconocida: «${base}».` }
  return { medidaBase: (base || null) as MedidaBase | null }
}

function parseProductForm(formData: FormData, modelosActuales: string | null = null) {
  const priceInr     = formData.get('priceInr') as string
  const weightGrams  = formData.get('weightGrams') as string
  const dimL         = formData.get('dimL') as string
  const dimA         = formData.get('dimA') as string
  const dimH         = formData.get('dimH') as string
  const landedCostUsd = formData.get('landedCostUsd') as string
  const margin       = formData.get('margin') as string

  const nameEs = ((formData.get('nameEs') as string | null) ?? '').trim()
  const nameEn = (formData.get('nameEn') as string) || null
  return {
    bajajCode:        (formData.get('bajajCode') as string) || null,
    altSku:           ((formData.get('altSku') as string | null) ?? '').trim().toUpperCase() || null,
    sourceUrl:        (formData.get('sourceUrl') as string) || null,
    imageUrl:         ((formData.get('imageUrl') as string | null) ?? '').trim() || null,
    nameEs,
    nameEn,
    etiquetas:        formatearEtiquetas((formData.get('etiquetas') as string | null) ?? null, { nameEs, nameEn }),
    description:      (formData.get('description') as string) || null,
    notes:            (formData.get('notes') as string) || null,
    compatibleModels: compatibleModelsFrom(formData.getAll('models'), modelosActuales),
    weightGrams:      toGramos(weightGrams),
    dimL:             dimL ? parseFloat(dimL) : null,
    dimA:             dimA ? parseFloat(dimA) : null,
    dimH:             dimH ? parseFloat(dimH) : null,
    priceInr:         priceInr ? parseInt(priceInr) : null,
    landedCostUsd:    landedCostUsd ? parseFloat(landedCostUsd) : null,
    margin:           margin ? parseFloat(margin) / 100 : null,
    // `price` es Decimal NOT NULL: con el campo vacio o ilegible, parseFloat daba NaN,
    // Prisma lo rechazaba y el guardado moria con un 500 sin explicacion. 0 es el mismo
    // criterio que ya usaba `stock` en la linea de abajo — se completa despues.
    price:            toNum(formData.get('price')) ?? 0,
    priceLocked:      formData.get('priceLocked') === 'true',
    stock:            parseInt(formData.get('stock') as string) || 0,
  }
}

// El ajuste de stock del formulario: cuánto sumar o restar, no el absoluto. El stock se mueve
// solo (recibir un embarque suma, vender resta), así que guardar el número absoluto pisaba
// cualquier movimiento ocurrido mientras el formulario estaba abierto; aplicar la diferencia
// respeta lo que pasó entre medio. Vacío = no se toca; ilegible se rechaza. Va al kardex como
// `ajuste`, con su nota obligatoria.
function deltaDeStock(formData: FormData): { delta: number; nota: string | null } | { error: string } {
  const raw = String(formData.get('stockAjuste') ?? '').trim()
  if (!raw) return { delta: 0, nota: null }
  const delta = Number(raw)
  if (!Number.isInteger(delta)) return { error: 'El ajuste de stock tiene que ser un número entero (con − para restar).' }
  const nota = String(formData.get('stockNota') ?? '').trim() || null
  if (delta !== 0 && !nota) return { error: 'Escribí por qué se ajusta el stock.' }
  return { delta, nota }
}

// La foto se guarda desde NUESTRO bucket: una URL ajena se copia antes de escribir (ver
// lib/imagen-producto.ts). Solo cuando cambió — re-guardar el formulario no la vuelve a bajar.
// Si no se puede copiar devuelve el motivo y no se guarda nada.
async function fotoParaGuardar(nueva: string | null, actual: string | null): Promise<{ url: string | null } | { error: string }> {
  if (!nueva || nueva === actual) return { url: nueva }
  try {
    return { url: await copiarImagenAlBucket(nueva) }
  } catch (e) {
    if (e instanceof ErrorDeNegocio) return { error: e.message }
    throw e
  }
}

export async function createProduct(formData: FormData): Promise<ActionResult> {
  return crearProducto(formData, '/products')
}

// "Crear pieza" desde una recepción: al guardar vuelve al conteo (solo rutas internas).
export async function createProductYVolver(volver: string, formData: FormData): Promise<ActionResult> {
  return crearProducto(formData, volver.startsWith('/') && !volver.startsWith('//') ? volver : '/products')
}

async function crearProducto(formData: FormData, volver: string): Promise<ActionResult> {
  const baseMedida = leerBaseMedida(formData)
  if ('error' in baseMedida) return fallo(baseMedida.error)
  const parsed   = { ...parseProductForm(formData), ...baseMedida }
  if (!parsed.nameEs) return fallo('El nombre en español es obligatorio.')
  const medidas = motivoMedidas(parsed, null)
  if (medidas) return fallo(medidas)
  const foto = await fotoParaGuardar(parsed.imageUrl, null)
  if ('error' in foto) return fallo(foto.error)
  parsed.imageUrl = foto.url
  const ensambleId = formData.get('ensambleId') as string
  const groupName = (formData.get('parentGroupName') as string)?.trim() ?? ''

  const data = await conPrecioDelServidor(parsed)

  const medidoAt = medidoAtDesde(formData.get('medido') === 'true', null, true)
  const { stock, ...sinStock } = data
  if (stock < 0) return fallo('El stock inicial no puede ser negativo.')
  const product = await db.$transaction(async tx => {
    const p = await tx.product.create({ data: { ...sinStock, medidoAt } })
    if (stock > 0) await moverStock(tx, [{ productId: p.id, cantidad: stock, motivo: 'alta' }])
    return p
  })
  // Una recepción abierta que la anotó por su código ("no está en el catálogo") queda enlazada.
  await enlazarPiezaNueva(product.id, product.bajajCode)

  if (ensambleId) {
    const eid = parseInt(ensambleId)
    if (!isNaN(eid)) {
      await db.ensambleComponente.create({
        data: { ensambleId: eid, productId: product.id, groupName, quantity: 1 },
      })
    }
  }

  revalidatePath('/products')
  revalidatePath('/groups')
  redirect(volver)
}

export async function updateProduct(id: number, formData: FormData): Promise<ActionResult> {
  const actual = await db.product.findUnique({
    where: { id },
    select: { compatibleModels: true, stock: true, medidoAt: true, weightGrams: true, dimL: true, dimA: true, dimH: true, imageUrl: true },
  })
  if (!actual) return fallo('Esa pieza ya no existe.')
  const baseMedida = leerBaseMedida(formData)
  if ('error' in baseMedida) return fallo(baseMedida.error)
  // El stock no se pisa con el absoluto del formulario: se aplica la diferencia (deltaDeStock).
  const { stock: _stockAbsoluto, ...sinStock } = parseProductForm(formData, actual.compatibleModels)
  const parsed = { ...sinStock, ...baseMedida }
  if (!parsed.nameEs) return fallo('El nombre en español es obligatorio.')
  const medidas = motivoMedidas(parsed, actual)
  if (medidas) return fallo(medidas)
  const ajuste = deltaDeStock(formData)
  if ('error' in ajuste) return fallo(ajuste.error)
  const { delta } = ajuste
  if (actual.stock + delta < 0) return fallo(`El stock actual es ${actual.stock}: no se puede restar ${-delta}.`)
  const foto = await fotoParaGuardar(parsed.imageUrl, actual.imageUrl)
  if ('error' in foto) return fallo(foto.error)
  parsed.imageUrl = foto.url
  const data = await conPrecioDelServidor(parsed)
  const medidoAt = medidoAtDesde(formData.get('medido') === 'true', actual.medidoAt, cambioFisico(data, actual))
  try {
    await db.$transaction(async tx => {
      await tx.product.update({ where: { id }, data: { ...data, medidoAt } })
      if (delta !== 0) await moverStock(tx, [{ productId: id, cantidad: delta, motivo: 'ajuste', nota: ajuste.nota }])
    })
  } catch (e) {
    if (e instanceof StockInsuficiente) return fallo(`No alcanza el stock para restar ${-delta}: cambió mientras editabas.`)
    throw e
  }
  revalidatePath('/products')
  revalidatePath('/envios')
  revalidatePath('/groups')
  redirect('/products')
}

// Edición rápida (modal inline): actualiza solo los campos editables y revalida SIN
// redirigir, para quedarse en la misma página.
//
// Hay dos formas de abrirla, y escriben cosas distintas:
//
// · Sin proveedor: es la edición de siempre. Costo de origen (₹, Product.priceInr), margen,
//   precio de venta y stock se guardan tal cual, y el landed se recalcula en el server por
//   la cadena aérea.
//
// · Con proveedor (`?proveedor=` en /products es un filtro de comparación): el precio que se
//   edita es el de ESE proveedor (SupplierPrice, en USD) y nada más del lado del dinero. El
//   precio de venta, el margen y el landed de la pieza salen SIEMPRE del carril aéreo con el
//   precio base de 99rpm — el costo de un proveedor decide dónde abastecerse, no a cuánto se
//   vende. Antes este camino guardaba en `Product.landedCostUsd` un landed del proveedor y en
//   `Product.price` el precio que el modal derivaba de un landed marítimo: lo que se veía en
//   pantalla no era lo que el server calculaba, y lo guardado contradecía al resto del sistema.
//   Lo físico (peso, medidas) sí se guarda, y si cambió se re-costea la pieza con `reprice`,
//   igual que al cargar medidas.
export async function quickUpdateProduct(
  id: number,
  activeSupplierId: number | null,
  formData: FormData,
): Promise<ActionResult> {
  const str = (k: string) => (formData.get(k) as string)?.trim() ?? ''
  const intOrNull   = (k: string) => { const v = str(k); return v ? parseInt(v) : null }
  const floatOrNull = (k: string) => { const v = str(k); return v ? parseFloat(v) : null }

  if (!str('nameEs')) return fallo('El nombre en español es obligatorio.')

  const actual = await db.product.findUnique({
    where: { id },
    select: {
      compatibleModels: true, priceInr: true, margin: true, price: true, priceLocked: true,
      weightGrams: true, dimL: true, dimA: true, dimH: true, stock: true, medidoAt: true,
    },
  })
  if (!actual) return fallo('Esa pieza ya no existe. Recargá la página.')
  const baseMedida = leerBaseMedida(formData)
  if ('error' in baseMedida) return fallo(baseMedida.error)

  // El stock no se pisa con un absoluto: se aplica el ajuste (ver deltaDeStock).
  const ajuste = deltaDeStock(formData)
  if ('error' in ajuste) return fallo(ajuste.error)
  if (actual.stock + ajuste.delta < 0) return fallo(`El stock actual es ${actual.stock}: no se puede restar ${-ajuste.delta}.`)
  // Devuelve el fallo a mostrar, o null si guardó.
  const guardar = async (data: Prisma.ProductUpdateInput) => {
    try {
      await db.$transaction(async tx => {
        await tx.product.update({ where: { id }, data })
        if (ajuste.delta !== 0) await moverStock(tx, [{ productId: id, cantidad: ajuste.delta, motivo: 'ajuste', nota: ajuste.nota }])
      })
      return null
    } catch (e) {
      if (e instanceof StockInsuficiente) return fallo(`No alcanza el stock para restar ${-ajuste.delta}: cambió mientras editabas.`)
      throw e
    }
  }

  const campos = {
    nameEs:           str('nameEs'),
    nameEn:           str('nameEn') || null,
    bajajCode:        str('bajajCode') || null,
    compatibleModels: compatibleModelsFrom(formData.getAll('models'), actual.compatibleModels),
    weightGrams:      toGramos(str('weightGrams')),
    dimL:             floatOrNull('dimL'),
    dimA:             floatOrNull('dimA'),
    dimH:             floatOrNull('dimH'),
    ...baseMedida,
  }
  const medidas = motivoMedidas(campos, actual)
  if (medidas) return fallo(medidas)
  const cambioMedidas = cambioFisico(campos, actual)
  const medidoAt = medidoAtDesde(formData.get('medido') === 'true', actual.medidoAt, cambioMedidas)

  if (activeSupplierId) {
    const priceUsd = floatOrNull('priceUsd')
    if (priceUsd != null) {
      const isLanded = formData.get('priceIsLanded') === 'true'
      await db.supplierPrice.upsert({
        where: { productId_supplierId: { productId: id, supplierId: activeSupplierId } },
        update: { priceUsd, isLanded },
        create: { productId: id, supplierId: activeSupplierId, priceUsd, isLanded },
      })
    } else {
      await db.supplierPrice.deleteMany({ where: { productId: id, supplierId: activeSupplierId } })
    }

    const data: Prisma.ProductUpdateInput = { ...campos, medidoAt }
    if (cambioMedidas) {
      const cfg = await getConfig()
      const rp = reprice(
        {
          priceInr: actual.priceInr,
          weightGrams: campos.weightGrams, dimL: campos.dimL, dimA: campos.dimA, dimH: campos.dimH,
          margin: actual.margin, price: Number(actual.price), priceLocked: actual.priceLocked,
        },
        cfg,
        margenPorDefecto(cfg),
      )
      Object.assign(data, rp.data)
    }
    const fallido = await guardar(data)
    if (fallido) return fallido
  } else {
    const data = await conPrecioDelServidor({
      ...campos,
      medidoAt,
      priceInr:      intOrNull('priceInr'),
      margin:        str('margin') ? parseFloat(str('margin')) / 100 : null,
      // Vacío no es $0: se queda el precio que tenía (y si hay costo, lo recalcula reprice).
      price:         toNum(str('price')) ?? Number(actual.price),
      priceLocked:   formData.get('priceLocked') === 'true',
      landedCostUsd: null as number | null,
    })
    const fallido = await guardar(data)
    if (fallido) return fallido
  }

  revalidatePath('/products')
  revalidatePath('/envios')
  revalidatePath('/groups')
  return ok()
}

// Pesada y medida con la pieza en la mano, al contar una caja (ConteoCaja) o en el modo Medir del
// teléfono. Es una medición a mano igual que la del formulario: los cuatro números o nada, queda
// marcada como medida y se recostea con reprice. Se guarda siempre UNA pieza (lib/medido.ts):
//  · forma 'caja'  → la caja con la pieza adentro, base 'empaque'.
//  · forma 'bolsa' → las medidas de una pieza suelta y el peso de la bolsa entera ÷ `piezas`
//    (lo que trae), base 'pieza'. La densidad se chequea sobre la pieza ya dividida.
export async function medirPieza(id: number, formData: FormData): Promise<ActionResult> {
  const forma = formData.get('forma')
  if (forma !== 'caja' && forma !== 'bolsa') return fallo('Elegí si viene en caja o en bolsa.')
  const pesado = toGramos(formData.get('weightGrams'))
  let weightGrams = pesado
  if (forma === 'bolsa' && pesado != null) {
    weightGrams = pesoPorPieza(pesado, Number(String(formData.get('piezas') ?? '').trim() || NaN))
    if (weightGrams == null) return fallo('Escribí cuántas piezas trae la bolsa (un entero mayor que 0).')
  }
  const m = {
    weightGrams,
    dimL: toNum(formData.get('dimL')),
    dimA: toNum(formData.get('dimA')),
    dimH: toNum(formData.get('dimH')),
  }
  if ([m.weightGrams, m.dimL, m.dimA, m.dimH].some(v => v == null)) return fallo('Cargá el peso y las tres medidas.')
  const medidaBase: MedidaBase = forma === 'caja' ? 'empaque' : 'pieza'
  const motivo = motivoMedidas(m, null)
  if (motivo) return fallo(motivo)

  const actual = await db.product.findUnique({
    where: { id },
    select: { priceInr: true, margin: true, price: true, priceLocked: true },
  })
  if (!actual) return fallo('Esa pieza ya no existe. Recargá la página.')

  const cfg = await getConfig()
  const rp = reprice(
    { ...actual, ...m, price: Number(actual.price) },
    cfg,
    margenPorDefecto(cfg),
  )
  await db.product.update({ where: { id }, data: { ...m, medidaBase, medidoAt: new Date(), ...rp.data } })

  revalidatePath('/products')
  revalidatePath('/envios/[id]', 'page')
  revalidatePath('/envios')
  revalidatePath('/groups')
  return ok()
}

// Un producto en uso no se borra (ver motivoProductoEnUso): las FK son Restrict, y antes la
// negativa de la base llegaba como un P2003 crudo — un 500 en producción. Se cuenta primero
// para decir qué la retiene, y el P2003 queda como red por si algo la toma entre el conteo y
// el borrado. `volver` es para el botón de la ficha: borrada la pieza, esa URL ya es un 404,
// así que hay que llevar al listado.
export async function deleteProduct(id: number, volver = false): Promise<ActionResult> {
  const p = await db.product.findUnique({
    where: { id },
    select: { _count: { select: { pedidoItems: true, envioLineas: true, assemblies: true, movimientosStock: true } } },
  })
  // Ya la había borrado otra request: el estado que se quería es el que hay.
  if (p) {
    const { pedidoItems, envioLineas, assemblies, movimientosStock } = p._count
    const motivo = motivoProductoEnUso({ pedidoItems, envioLineas, ensambles: assemblies, movimientosStock })
    if (motivo) return fallo(`No se puede borrar. ${motivo}`)
    try {
      await db.product.delete({ where: { id } })
    } catch (e) {
      const code = (e as { code?: string }).code
      if (code === 'P2003') return fallo('No se puede borrar: otra parte del sistema todavía usa esta pieza.')
      if (code !== 'P2025') throw e
    }
  }
  revalidatePath('/products')
  revalidatePath('/groups')
  if (volver) redirect('/products')
  return ok()
}
