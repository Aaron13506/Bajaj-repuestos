'use server'

import { fisicoPorUnidad } from '@/lib/medido'
import { db } from '@/lib/db'
import { toModelIds } from '@/lib/modelo'
import { whereEnsambleActivo } from '@/lib/catalog'
import { lookupDeConjuntos, expandCostPieces, type ProductCost, type ProductLookup } from '@/lib/envio-build'
import type { BundlePiece } from '@/lib/bundle'
import { calcLanded, CM3_PER_FT3, CM3_PER_M3, type ConfigMap, type EnvioItemInput, type ReenvioCaja } from '@/lib/calc'
import { calcExpress, motivoExpressNoAprobable, reenvioDelPresupuesto, type Via } from '@/lib/express'
import { cajaExpress } from '@/lib/express-pedido'
import { toConfigMap, margenPorDefecto, num } from '@/lib/config'
import type { RefLinea } from '@/lib/linea-pedido'
import { codigoContiene } from '@/lib/alt-sku'
import { productoNombreContiene, nombreInterno } from '@/lib/nombres'
import { reenvioDelPresupuestoNormal, tarifaKgReferencia, type Reenvio } from '@/lib/reenvio'
import { despieceEnsamble, referenciasDeComponente } from '@/lib/despieces-n160'

// Componentes de UN ensamble, cargados on-demand cuando se selecciona (evita traer
// los ~14k componentes de todo el catálogo al abrir el armador de presupuestos).
export async function getAssemblyComponents(ensambleId: number) {
  const comps = await db.ensambleComponente.findMany({
    where: { ensambleId },
    include: {
      ensamble: { select: { nameEn: true } },
      product: {
        select: {
          id: true, nameEs: true, nameEn: true, bajajCode: true, altSku: true, price: true, imageUrl: true,
          compatibleModels: true, discontinuedAt: true,
        },
      },
    },
    orderBy: [{ groupName: 'asc' }, { sortOrder: 'asc' }, { id: 'asc' }],
  })
  const ficha = comps[0] && despieceEnsamble(comps[0].ensamble.nameEn)
  return comps.map(c => ({
    id: c.id,
    groupName: c.groupName,
    quantity: c.quantity,
    referencias: referenciasDeComponente(ficha, c),
    product: {
      id: c.product.id,
      nameEs: c.product.nameEs,
      nameEn: c.product.nameEn,
      bajajCode: c.product.bajajCode,
      price: parseFloat(c.product.price.toString()),
      imageUrl: c.product.imageUrl,
      models: toModelIds(c.product.compatibleModels),
      // Bajaj no la fabrica más. Acá pesa incluso más que en un embarque: el negocio es por
      // encargo, así que cotizarla es prometerle a un cliente algo que no se va a poder
      // comprar — y con seña cobrada.
      descontinuada: c.product.discontinuedAt != null,
    },
  }))
}

// ─────────────────────────────────────────────────────────────────────────────
// Costeo en vivo del carrito.
//
// Un presupuesto es un documento COMERCIAL, y lo comercial viaja por AIRE: un cliente que
// encarga una pieza no puede esperar el barco. Por eso acá se costea con la cadena aérea
// (Shoppre + seguro + tramo Miami→CCS) y no con la marítima — el m³ y el FOB son del otro
// carril, el de la mercancía propia, que vive en el embarque.
//
// El precio de origen es SIEMPRE el de 99rpm (`priceInr`): es la base con la que se fija el
// precio de venta. Con qué proveedor se compra de verdad cada línea se decide después, al
// armar la caja (ver /envios y /simular).
// ─────────────────────────────────────────────────────────────────────────────

export interface CarritoLineaInput extends RefLinea {
  quantity: number
  salePrice: number
  bundleItems?: BundlePiece[] | null
}

export interface CostoLinea extends RefLinea {
  /** Cantidad con la que se costeó: todos los totales de la línea ya la incluyen. */
  quantity: number
  landedUsd: number
  /** Peso cobrable de la línea (kg). Es lo que factura el aéreo. */
  weightKg: number
  /** Precio de venta de la LÍNEA entera, aplicando el margen sobre el landed. */
  sugeridoUsd: number | null
  /** El mismo sugerido por unidad (o por conjunto) — la unidad en la que se cotiza. */
  sugeridoUnitUsd: number | null
  sinPeso: number
  totalPiezas: number
}

export interface CostoCarrito {
  lineas: CostoLinea[]
  landedUsd: number
  weightKg: number
  /** Peso volumétrico aéreo (kg), con el mismo divisor que calcEnvio. Solo como total. */
  volKg: number
  /** Espacio que ocupa (ft³ / CBM): lo que cobra el marítimo y lo que se guarda. */
  ft3: number
  cbm: number
  /** Piezas sin las tres medidas: no suman volumen. */
  sinMedidas: number
  costoOrigenUsd: number
  fleteUsd: number
  sinPeso: number
  /** Siempre 99rpm: el aéreo no tiene otro distribuidor posible. */
  proveedor: string | null
  /** Solo en un presupuesto express: el paquete contra el tope. */
  express: ResumenExpress | null
  /** Por Miami: con qué reenvío se costeó el tramo a USA, y a qué ₹/kg si es por kilo. */
  reenvio: Reenvio
  tarifaKgInr: number | null
  /**
   * Por kilo sin ₹/kg (ni en el presupuesto ni en /config): no se costea con 0. Las líneas van
   * con landed 0 y sin sugerido, y el presupuesto no se puede guardar así.
   */
  faltaTarifa: boolean
  /**
   * Por Miami: el landed del mismo carrito por el reenvío que NO está elegido, para comparar cuánto
   * se gana por cada uno al mismo precio. null en express, o si esa ruta no se puede costear (por
   * kilo sin tarifa de referencia). El precio sugerido no cambia con la ruta: es siempre Shoppre.
   */
  alternativa: { reenvio: Reenvio; tarifaKgInr: number | null; landedUsd: number } | null
}

export interface ResumenExpress {
  /** Express por USA (caja con reenvío por kilo): sin tope. */
  porUsa: boolean
  topeUsd: number
  /** De este presupuesto: su parte del paquete. */
  landedUsd: number
  /** El paquete entero (con lo que ya va en la caja). */
  paqueteUsd: number
  /** Valor de los productos del paquete entero (sin flete, seguro ni processing): lo que se mide contra el tope. */
  productosUsd: number
  paqueteKg: number
  /** La caja elegida ya lleva otras cosas. */
  enCaja: boolean
  holguraUsd: number
  excede: boolean
  fleteUsd: number
  chargeableKg: number
  ataVolumen: boolean
  productoQueEntraUsd: number
  kgHastaProximoEscalon: number | null
  margen: number
  /** Por qué no se podría confirmar así, o null. Lo mismo que exige aprobarPedido. */
  motivo: string | null
}

// `cajaId`: la caja express en la que va (lo que ya lleva comparte el flete); `pedidoId` es el
// presupuesto que se edita, para no contarlo dos veces si ya está en esa caja.
export async function costearCarrito(
  lineas: CarritoLineaInput[], via: Via = 'normal', cajaId: number | null = null, pedidoId: number | null = null,
  ruta: string | null = null, tarifaKgInr: number | null = null,
): Promise<CostoCarrito> {
  const vacio: CostoCarrito = {
    lineas: [], landedUsd: 0, weightKg: 0, volKg: 0, ft3: 0, cbm: 0, sinMedidas: 0, costoOrigenUsd: 0, fleteUsd: 0, sinPeso: 0, proveedor: '99rpm', express: null,
    reenvio: 'shoppre', tarifaKgInr: null, faltaTarifa: false, alternativa: null,
  }
  if (lineas.length === 0) return vacio

  const [configRows, productos, lookup] = await Promise.all([
    db.config.findMany(),
    db.product.findMany({
      where: { id: { in: lineas.flatMap(l => (l.productId != null ? [l.productId] : [])) } },
      select: {
        id: true, nameEs: true, bajajCode: true, weightGrams: true,
        dimL: true, dimA: true, dimH: true, priceInr: true,
      },
    }),
    lookupDeConjuntos(lineas.map(l => l.bundleItems ?? null)),
  ])

  const cfg = toConfigMap(configRows)
  const porId = new Map<number, ProductCost>(productos.map(p => [p.id, p]))
  const defaultMargin = margenPorDefecto(cfg)
  const divisor = num(cfg, 'air_volumetric_divisor', 5000)
  let cm3Total = 0
  let sinMedidas = 0

  // Margen de cada pieza que puede aparecer (las de conjuntos incluidas), para sugerir precio.
  const piezasIds = new Set<number>(lineas.flatMap(l => (l.productId != null ? [l.productId] : [])))
  for (const l of lineas) {
    for (const bp of l.bundleItems ?? []) {
      const r = lookup(bp.bajajCode, bp.nameEs)
      if (r) piezasIds.add(r.id)
    }
  }
  const margenes = await db.product.findMany({
    where: { id: { in: [...piezasIds] } },
    select: { id: true, margin: true },
  })
  const margenPorId = new Map(margenes.map(m => [m.id, m.margin]))
  const tarifaValida = tarifaKgInr != null && Number.isFinite(tarifaKgInr) && tarifaKgInr >= 0 ? tarifaKgInr : null

  if (via === 'express') {
    const caja = cajaId != null ? await cajaExpress(db, cajaId, pedidoId) : null
    return costearExpress(lineas, cfg, porId, lookup, divisor, caja?.acompanantes ?? [], reenvioDelPresupuesto(ruta, tarifaValida, caja?.reenvio ?? null))
  }

  // Por Miami: el reenvío elegido (null = Shoppre, lo de siempre) y la otra ruta, al lado. Por
  // kilo, la tarifa del presupuesto o la de referencia; Shoppre siempre se puede costear.
  //
  // El PRECIO sugerido sale siempre de Shoppre, elija la ruta que elija (decisión del dueño: se
  // cotiza a precio Shoppre y, si conviene, se baja a mano). El reenvío solo cambia el COSTO de
  // las líneas, o sea el margen que se ve; la otra ruta va en `alternativa` para comparar.
  const elegido = reenvioDelPresupuestoNormal(ruta, tarifaValida, cfg)
  const faltaTarifa = elegido != null && elegido.tarifaKgInr == null
  const tarifaKilo = elegido != null ? elegido.tarifaKgInr : tarifaKgReferencia(cfg)
  const hayAlternativa = elegido != null || tarifaKilo != null
  let altLanded = 0

  const out: CostoLinea[] = []
  for (const l of lineas) {
    // Una pieza suelta se costea por sí misma; un conjunto, solo por el snapshot de sus piezas
    // (el ensamble no tiene peso, medidas ni precio). Una línea que no resuelve a nada se
    // omite: el carrito pudo quedar con una pieza que se borró mientras tanto.
    const product = l.productId != null ? porId.get(l.productId) ?? null : null
    const esConjunto = l.ensambleId != null
    if (esConjunto ? !(l.bundleItems && l.bundleItems.length > 0) : !product) continue

    const linea: CostoLinea = {
      productId: l.productId, ensambleId: l.ensambleId, quantity: l.quantity, landedUsd: 0, weightKg: 0,
      sugeridoUsd: 0, sugeridoUnitUsd: null, sinPeso: 0, totalPiezas: 0,
    }

    // Los conjuntos se costean por las piezas que llevan, no por el ensamble entero
    // (que agrega TODAS sus piezas y sobreestima).
    for (const pieza of expandCostPieces(product, l.quantity, l.bundleItems ?? null, lookup)) {
      const base = {
        priceInr:      pieza.priceInr,
        weightGrams:   pieza.weightGrams,
        dimL:          pieza.dimL,
        dimA:          pieza.dimA,
        dimH:          pieza.dimH,
        margin:        null,
      }
      // Las dos rutas piden el mismo dato (peso y costo): Shoppre dice si la pieza se puede costear.
      const bShoppre = calcLanded(base, cfg, 'aereo')
      const bKilo = tarifaKilo != null
        ? calcLanded(base, cfg, 'aereo', { reenvio: { tipo: 'por_kilo', tarifaKgInr: tarifaKilo } })
        : null
      const b = elegido != null ? bKilo : bShoppre
      const bAlt = elegido != null ? bShoppre : bKilo

      linea.totalPiezas++
      const fis = fisicoPorUnidad(pieza)
      linea.weightKg += ((fis.gramos ?? 0) / 1000) * pieza.quantity
      if (fis.cm3 != null) {
        cm3Total += fis.cm3 * pieza.quantity
      } else {
        sinMedidas++
      }
      // Sin peso el aéreo no se puede costear: la pieza queda marcada, no estimada.
      if (bShoppre == null) { linea.sinPeso++; continue }

      if (bAlt != null) altLanded += bAlt.landedCostUsd * pieza.quantity

      // El sugerido, siempre por Shoppre: la cuenta de siempre.
      const margen = (pieza.productId != null ? margenPorId.get(pieza.productId) : null) ?? defaultMargin
      if (linea.sugeridoUsd != null && Number.isFinite(margen) && margen < 1) {
        linea.sugeridoUsd += (bShoppre.landedCostUsd / (1 - margen)) * pieza.quantity
      } else {
        linea.sugeridoUsd = null
      }

      // El costo, por la ruta elegida. Por kilo sin tarifa no se suma nada (no se costea con 0):
      // se avisa con faltaTarifa.
      if (b != null) linea.landedUsd += b.landedCostUsd * pieza.quantity
    }

    // El carrito cotiza por unidad (o por conjunto); el costeo agrega la línea entera.
    linea.sugeridoUnitUsd = linea.sugeridoUsd != null && l.quantity > 0
      ? linea.sugeridoUsd / l.quantity
      : null
    out.push(linea)
  }

  const sum = (f: (l: CostoLinea) => number) => out.reduce((s, l) => s + f(l), 0)
  return {
    lineas: out,
    landedUsd: sum(l => l.landedUsd),
    weightKg: sum(l => l.weightKg),
    volKg: cm3Total / divisor,
    ft3: cm3Total / CM3_PER_FT3,
    cbm: cm3Total / CM3_PER_M3,
    sinMedidas,
    costoOrigenUsd: 0,
    fleteUsd: 0,
    sinPeso: sum(l => l.sinPeso),
    proveedor: '99rpm',
    express: null,
    reenvio: elegido != null ? 'por_kilo' : 'shoppre',
    tarifaKgInr: elegido?.tarifaKgInr ?? null,
    faltaTarifa,
    alternativa: hayAlternativa
      ? {
          reenvio: elegido != null ? 'shoppre' : 'por_kilo',
          tarifaKgInr: elegido != null ? null : tarifaKilo,
          landedUsd: altLanded,
        }
      : null,
  }
}

// El mismo carrito, por express: TODAS las piezas van en un paquete con un solo flete, así
// que no se costea pieza por pieza (calcLanded) sino el paquete entero (calcExpress), y el
// landed de cada línea es lo que le tocó del paquete. El margen es el express, parejo para
// todas: el precio de catálogo y el margen propio de cada pieza son de la ruta por Miami.
function costearExpress(
  lineas: CarritoLineaInput[],
  cfg: ConfigMap,
  porId: Map<number, ProductCost>,
  lookup: ProductLookup,
  divisor: number,
  acompanantes: EnvioItemInput[],
  reenvio: ReenvioCaja | null,
): CostoCarrito {
  const porLinea: { l: CarritoLineaInput; desde: number; hasta: number }[] = []
  const items: EnvioItemInput[] = []
  let cm3Total = 0
  let sinMedidas = 0
  let weightKg = 0
  for (const l of lineas) {
    const product = l.productId != null ? porId.get(l.productId) ?? null : null
    const esConjunto = l.ensambleId != null
    if (esConjunto ? !(l.bundleItems && l.bundleItems.length > 0) : !product) continue
    const desde = items.length
    for (const p of expandCostPieces(product, l.quantity, l.bundleItems ?? null, lookup)) {
      items.push({
        pedidoId: 0, productId: p.productId, name: p.name, weightGrams: p.weightGrams,
        dimL: p.dimL, dimA: p.dimA, dimH: p.dimH,  priceInr: p.priceInr, quantity: p.quantity,
        origen: 'india', inbound: 'shoppre', supplierId: null,
      })
      const fis = fisicoPorUnidad(p)
      weightKg += ((fis.gramos ?? 0) / 1000) * p.quantity
      if (fis.cm3 != null) cm3Total += fis.cm3 * p.quantity
      else sinMedidas++
    }
    porLinea.push({ l, desde, hasta: items.length })
  }

  const e = calcExpress(items, cfg, { acompanantes, reenvio })
  const out: CostoLinea[] = porLinea.map(({ l, desde, hasta }) => {
    const piezas = e.envio.lines.slice(desde, hasta)
    const landedUsd = piezas.reduce((s, p) => s + p.landedUsd, 0)
    const sugeridoUsd = e.margen < 1 ? landedUsd / (1 - e.margen) : null
    return {
      productId: l.productId, ensambleId: l.ensambleId, quantity: l.quantity, landedUsd,
      weightKg: piezas.reduce((s, p) => s + p.realKg, 0),
      sugeridoUsd,
      sugeridoUnitUsd: sugeridoUsd != null && l.quantity > 0 ? sugeridoUsd / l.quantity : null,
      sinPeso: piezas.filter(p => p.missingWeight).length,
      totalPiezas: piezas.length,
    }
  })

  return {
    lineas: out,
    landedUsd: e.landedUsd,
    weightKg,
    volKg: cm3Total / divisor,
    ft3: cm3Total / CM3_PER_FT3,
    cbm: cm3Total / CM3_PER_M3,
    sinMedidas,
    costoOrigenUsd: 0,
    fleteUsd: e.fleteUsd,
    sinPeso: e.sinPeso.length,
    proveedor: '99rpm',
    // El express elige su ruta aparte (ResumenExpress.porUsa); estos campos son de la vía normal.
    reenvio: 'shoppre',
    tarifaKgInr: null,
    faltaTarifa: false,
    alternativa: null,
    express: {
      porUsa: e.porUsa,
      topeUsd: e.topeUsd,
      landedUsd: e.landedUsd,
      paqueteUsd: e.paqueteUsd,
      productosUsd: e.productosUsd,
      paqueteKg: e.envio.air.chargeableKg,
      enCaja: acompanantes.length > 0,
      holguraUsd: e.holguraUsd,
      excede: e.excede,
      fleteUsd: e.fleteUsd,
      chargeableKg: e.chargeableKg,
      // Con la banda, «manda el volumen» es cobrar por encima del peso, no solo que el volumétrico sea mayor.
      ataVolumen: e.envio.air.chargeableKg > e.envio.air.realKg + 1e-9,
      productoQueEntraUsd: e.productoQueEntraUsd,
      kgHastaProximoEscalon: e.kgHastaProximoEscalon,
      margen: e.margen,
      motivo: motivoExpressNoAprobable(e),
    },
  }
}

// Ensambles que CONTIENEN una pieza con este SKU. El filtro del armador corre sobre los
// headers ya cargados (nombre y código del ensamble), así que el SKU de una pieza —que es
// con lo que llega el cliente: tiene el código de la pieza, no el del ensamble— nunca
// puede matchear ahí. Solo se busca por bajajCode y no por nombre de pieza: "sensor"
// devolvería medio catálogo, mientras que un SKU identifica una pieza puntual.
export async function searchAssembliesByPiece(term: string) {
  const q = term.trim()
  if (q.length < 2) return []
  const comps = await db.ensambleComponente.findMany({
    where: {
      ensamble: whereEnsambleActivo(),
      product: { OR: codigoContiene(q) },
    },
    select: { ensambleId: true, product: { select: { nameEs: true, nameEn: true, bajajCode: true } } },
    // Una pieza genérica (un tornillo) vive en cientos de ensambles; el tope evita
    // traer esa cola entera para una lista que igual no se puede recorrer a mano.
    take: 400,
    orderBy: { id: 'asc' },
  })
  // Un ensamble puede repetir la misma pieza en varios subgrupos: nos quedamos con
  // la primera aparición, que es la que se muestra como motivo del match.
  const porEnsamble = new Map<number, { ensambleId: number; pieceName: string; pieceCode: string }>()
  for (const c of comps) {
    if (porEnsamble.has(c.ensambleId)) continue
    porEnsamble.set(c.ensambleId, {
      ensambleId: c.ensambleId,
      pieceName: nombreInterno(c.product),
      pieceCode: c.product.bajajCode ?? '',
    })
  }
  return Array.from(porEnsamble.values())
}

// Búsqueda de piezas sueltas por nombre o código (server-side), en vez de mandar los
// 5.5k productos al navegador.
export async function searchProducts(term: string) {
  const q = term.trim()
  if (q.length < 2) return []
  const rows = await db.product.findMany({
    where: {
      OR: [
        ...productoNombreContiene(q),
        ...codigoContiene(q),
      ],
    },
    select: {
      id: true, nameEs: true, nameEn: true, bajajCode: true, price: true, imageUrl: true,
      compatibleModels: true, discontinuedAt: true,
    },
    take: 12,
    orderBy: [{ nameEn: 'asc' }, { nameEs: 'asc' }],
  })
  return rows.map(p => ({
    id: p.id,
    nameEs: p.nameEs,
    nameEn: p.nameEn,
    bajajCode: p.bajajCode,
    price: parseFloat(p.price.toString()),
    imageUrl: p.imageUrl,
    models: toModelIds(p.compatibleModels),
    // Sigue apareciendo en la búsqueda, tachada y sin poder agregarse: si la estás
    // buscando es porque el cliente la pidió, y lo que necesitás saber es que ya no se
    // fabrica — no que "no hay resultados".
    descontinuada: p.discontinuedAt != null,
  }))
}
