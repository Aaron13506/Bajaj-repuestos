'use client'

import { useState, useMemo, useEffect } from 'react'
import ChipDescontinuada from '@/components/ChipDescontinuada'
import DespieceManual, { ReferenciaPieza } from '@/components/DespieceManual'
import type { ReferenciaLamina } from '@/lib/despieces-n160'
import { compararPosiciones, pendienteDeCotejo } from '@/lib/orden-despiece'
import StockBadge from '@/components/StockBadge'
import type { PosicionesStock } from '@/lib/inventario'
import { type BundlePiece, groupBundlePieces } from '@/lib/bundle'
import { ALL_MODELS, compatBadge, coverageByModel, formatModels, modeloLabel, shortModel, type MotoModelId } from '@/lib/modelo'
import {
  getAssemblyComponents,
  searchAssembliesByPiece,
  searchProducts,
  costearCarrito,
  type CostoCarrito,
} from '@/app/(pages)/presupuestos/builder-actions'
import { compararNombre } from '@/lib/utils'
import { claveLinea } from '@/lib/linea-pedido'
import { coincideNombre, nombreInterno, tieneTraduccionPieza } from '@/lib/nombres'
import { etiquetaPieza } from '@/lib/incidencias'
import { esRedireccion } from '@/lib/redireccion'
import type { ActionResult } from '@/lib/action-result'
import type { Via } from '@/lib/express'

interface Product {
  id: number
  nameEs: string
  nameEn?: string | null
  bajajCode: string | null
  price: number
  imageUrl?: string | null
  models?: readonly MotoModelId[]
  /**
   * Bajaj no la fabrica más: no la consigue ningún proveedor. Cotizarla sería prometer una
   * pieza que no se va a poder comprar — y el negocio es por encargo, con seña cobrada, así
   * que la promesa ya tiene plata del cliente adentro. Por eso no se puede agregar.
   */
  descontinuada?: boolean
}

interface AssemblyComponent {
  id: number
  groupName: string
  quantity: number
  referencias: ReferenciaLamina[]
  product: Product
}

// Header de ensamble (sin componentes — se cargan on-demand al seleccionarlo). Un ensamble no
// tiene código ni precio propios: el precio de un conjunto sale de las piezas que se elijan.
interface Assembly {
  id: number
  nameEs: string
  nameEn?: string | null
  imageUrl?: string | null
  models: readonly MotoModelId[]
}

// Una línea es una pieza suelta (`productId`) o un conjunto (`ensambleId`), nunca las dos. Un id
// de pieza y uno de ensamble pueden coincidir —son tablas distintas—, así que lo que identifica
// a la línea es `claveLinea(item)` y no el número suelto.
// Lo que se puede hacer con una línea de un pedido YA CONFIRMADO (ver lib/pedido-edicion.ts): una
// que ya se compró solo admite bajar la cantidad o cambiar el precio; una entregada no se toca.
// Es lo que el servidor va a exigir; acá solo se evita ofrecer lo que va a rechazar.
interface Restriccion {
  cantidadMaxima: number | null
  puedeCambiarConjunto: boolean
  puedeCambiarPrecio: boolean
  puedeQuitar: boolean
  nota: string | null
}

interface CartItem {
  productId: number | null
  ensambleId: number | null
  nameEs: string
  nameEn?: string | null
  bajajCode: string | null
  unitPrice: number
  quantity: number
  imageUrl?: string | null
  /** Motos del producto (ver lib/modelo.ts): en un ensamble, la moto a la que pertenece. */
  models?: readonly MotoModelId[]
  /**
   * Bajaj dejó de fabricarla. Puede venir marcada de un presupuesto YA guardado: se cotizó
   * cuando todavía se conseguía y el SKU se marcó después. Por eso viaja en la línea y no
   * solo en el buscador — al reabrir hay que verla tachada, no descubrirlo al guardar.
   */
  descontinuada?: boolean
  /** Si está presente, la línea es un conjunto a precio único y estas son las piezas incluidas. */
  bundleItems?: BundlePiece[]
  /** Solo al editar un pedido confirmado: lo que esta línea admite según haya avanzado. */
  restriccion?: Restriccion
  /**
   * Solo al editar un pedido confirmado: piezas de este conjunto marcadas como "no disponible"
   * (etiquetaPieza). Quitarlas del conjunto cierra ese problema al guardar.
   */
  noDisponibles?: string[]
  /** Toda la línea está marcada como no disponible (no una pieza en particular). */
  lineaNoDisponible?: boolean
  /**
   * El precio lo fijó una persona a mano (o viene de un presupuesto ya emitido). Las líneas
   * sin tocar siguen automáticamente al precio sugerido por el costo landed; las tocadas
   * no se pisan nunca — un precio ya conversado con el cliente no puede moverse solo.
   */
  touched?: boolean
}

interface ClienteOption {
  id: number
  nombre: string
  telefono: string | null
}

interface Props {
  assemblies: Assembly[]
  initialAssembly?: { id: number; modelo?: MotoModelId; componentes: AssemblyComponent[] }
  action: (formData: FormData) => Promise<ActionResult | void>
  initialClientName?: string
  initialNotas?: string
  initialItems?: CartItem[]
  /** 'cliente' = presupuesto para un cliente; 'propio' = stock que traigo para revender. */
  tipo?: 'cliente' | 'propio'
  /** Clientes existentes para elegir (solo aplica cuando tipo === 'cliente'). */
  clientes?: ClienteOption[]
  initialClienteId?: number | null
  /** Editando un pedido confirmado: el cliente no se cambia (el adelanto y el escalón ya son suyos). */
  clienteFijo?: boolean
  /** Stock propio con piezas ya en una caja: la vía no se cambia (la caja exige la suya). */
  viaFija?: boolean
  /** Si guarda sobre un pedido existente. Un duplicado trae líneas pero es nuevo. */
  editando?: boolean
  /** Lo que ya tengo de cada pieza (aquí / en camino / en borrador). Solo informativo. */
  posiciones?: PosicionesStock
  /** Cómo se trae: por la caja normal (Miami) o express (Shoppre directo a Venezuela). */
  initialVia?: Via
  /** El plazo express que se le promete al cliente (plazoExpress), para el botón. */
  plazoExpressTexto?: string
  /** Cajas express abiertas: el presupuesto express se costea con lo que ya lleva la elegida. */
  cajasExpress?: { id: number; nombre: string; reenvio: string }[]
  /**
   * El reenvío del presupuesto. Express: 'shoppre' (directo, con tope) o 'por_kilo' (por USA, sin
   * tope). Normal (por Miami): 'shoppre' (tabla escalón) o 'por_kilo' (₹/kg, sin seguro).
   */
  initialRuta?: string
  /** ₹/kg del reenvío por kilo con el que se cotiza (por USA en express, o por Miami). */
  initialTarifaKgInr?: number | null
  /** Con cuál reenvío nace un presupuesto normal (reenvioPorDefecto): al volver a normal, se repone. */
  reenvioDefault?: 'shoppre' | 'por_kilo'
  /** ₹/kg de referencia de /config (tarifaKgReferencia): por Miami, vacío = esta. */
  tarifaKgReferencia?: number | null
  /** Por Miami, con una línea ya en una caja el reenvío no se cambia (manda la caja). */
  reenvioFijo?: boolean
  initialCajaId?: number | null
  /** Ya tiene piezas en una caja: la caja no se cambia desde acá. */
  cajaFija?: boolean
  /** El presupuesto que se edita (para no contarlo dos veces dentro de su caja). */
  pedidoId?: number | null
}

// Mapa vacío de identidad estable: se usa mientras no hay búsqueda por pieza, para no
// invalidar los useMemo que dependen de él en cada render.
type PieceMatches = Map<number, { pieceName: string; pieceCode: string }>
const sinMatches: PieceMatches = new Map()
const sinProductos: Product[] = []

export default function PresupuestoBuilder({
  assemblies,
  initialAssembly,
  action,
  initialClientName = '',
  initialNotas = '',
  initialItems = [],
  tipo = 'cliente',
  clientes = [],
  initialClienteId = null,
  clienteFijo = false,
  viaFija = false,
  editando = initialItems.length > 0,
  posiciones,
  initialVia = 'normal',
  plazoExpressTexto = 'Directo desde India',
  cajasExpress = [],
  initialCajaId = null,
  cajaFija = false,
  initialRuta = 'shoppre',
  initialTarifaKgInr = null,
  reenvioDefault = 'shoppre',
  tarifaKgReferencia = null,
  reenvioFijo = false,
  pedidoId = null,
}: Props) {
  const isPropio = tipo === 'propio'
  // Un pedido de cliente ya confirmado no cambia de vía (se cotizó y se cobró así).
  const [via, setVia] = useState<Via>(initialVia)
  const esExpress = via === 'express'
  const [cajaId, setCajaId] = useState<number | null>(initialCajaId)
  // Con caja, la ruta es la de la caja (es por donde va a viajar). Por Miami es el reenvío del
  // presupuesto: el que trae si se edita o duplica, o el de Configuración si es nuevo.
  const [ruta, setRuta] = useState<'shoppre' | 'por_kilo'>(() =>
    (cajasExpress.find(c => c.id === initialCajaId)?.reenvio ?? initialRuta) === 'por_kilo' ? 'por_kilo' : 'shoppre')
  // Va por el reenvío por kilo: en express es "por USA"; por Miami, "por kilo".
  const porUsa = ruta === 'por_kilo'
  const [tarifaKg, setTarifaKg] = useState(initialTarifaKgInr != null ? String(initialTarifaKgInr) : '')
  // Ilegible o negativa = sin tarifa: el costeo lo marca y no deja confirmar (el server la rechaza al guardar).
  const tarifaKgNum = tarifaKg.trim() === '' ? null : Number(tarifaKg.replace(',', '.'))
  const tarifaKgValida = tarifaKgNum != null && Number.isFinite(tarifaKgNum) && tarifaKgNum >= 0 ? tarifaKgNum : null
  const cajasDeRuta = cajasExpress.filter(c => (c.reenvio === 'por_kilo') === porUsa)
  const [selectedAssemblyId, setSelectedAssemblyId] = useState<number | null>(initialAssembly?.id ?? null)
  const [checked, setChecked] = useState<Record<number, boolean>>({})
  const [quantities, setQuantities] = useState<Record<number, number>>({})
  // Lo que ya estaba en el presupuesto entra como precio fijado: son precios que ya se
  // cotizaron, y recalcularlos solos cambiaría un número que el cliente ya vio.
  const [cart, setCart] = useState<CartItem[]>(() => initialItems.map(i => ({ ...i, touched: true })))
  const [search, setSearch] = useState('')
  const [encontrados, setEncontrados] = useState<Product[]>([])
  // Término de la última búsqueda de pieza que volvió, y si falló: para poder decir "no hay"
  // (o "no se pudo buscar") en vez de no mostrar nada.
  const [piezaBuscada, setPiezaBuscada] = useState<{ q: string; error: boolean }>({ q: '', error: false })
  const [modelFilter, setModelFilter] = useState<string>(initialAssembly?.modelo ?? '')
  const [asmSearch, setAsmSearch] = useState('')
  const [clientName, setClientName] = useState(initialClientName)
  // Un solo campo para buscar o crear: si el texto es el nombre de un cliente, es ese; si no, uno nuevo.
  const [clienteTexto, setClienteTexto] = useState(() => clientes.find(c => c.id === initialClienteId)?.nombre ?? '')
  const nuevoNombre = clienteTexto.trim()
  const clienteElegido = clientes.find(c => c.nombre.toLowerCase() === nuevoNombre.toLowerCase())
  const clienteId = clienteElegido ? String(clienteElegido.id) : nuevoNombre ? '__new__' : ''
  const [nuevoTelefono, setNuevoTelefono] = useState('')
  const [notas, setNotas] = useState(initialNotas)
  const [submitting, setSubmitting] = useState(false)
  const [errorGuardado, setErrorGuardado] = useState<string | null>(null)
  const [avisoBloqueo, setAvisoBloqueo] = useState<string | null>(null)

  // Componentes cargados on-demand por ensamble (cache en memoria).
  const [compCache, setCompCache] = useState<Record<number, AssemblyComponent[]>>(() =>
    initialAssembly ? { [initialAssembly.id]: initialAssembly.componentes } : {})
  const [loadingComps, setLoadingComps] = useState(false)

  // Qué piezas tienen desplegada la lista de motos compatibles (por EnsambleComponente.id).
  const [compatOpen, setCompatOpen] = useState<Record<number, boolean>>({})

  // Ensambles que contienen una pieza con el SKU buscado (ensambleId → pieza que matcheó).
  // Se resuelve contra la DB porque acá solo están los headers, sin componentes.
  // Se guarda junto con el término al que contesta: "buscando" y "sin término" se derivan
  // al renderizar comparando contra eso, en vez de prender y apagar banderas desde el efecto.
  const [piezasHechas, setPiezasHechas] = useState<{ q: string; matches: PieceMatches }>({ q: '', matches: new Map() })
  const terminoPiezas = asmSearch.trim()
  const piezasActivo = terminoPiezas.length >= 2
  const pieceMatches: PieceMatches = piezasActivo ? piezasHechas.matches : sinMatches
  const searchingPieces = piezasActivo && piezasHechas.q !== terminoPiezas

  useEffect(() => {
    if (terminoPiezas.length < 2) return
    let cancelled = false
    const t = setTimeout(async () => {
      let matches: PieceMatches = new Map()
      try {
        const rows = await searchAssembliesByPiece(terminoPiezas)
        matches = new Map(rows.map(r => [r.ensambleId, { pieceName: r.pieceName, pieceCode: r.pieceCode }]))
      } catch {
        // Sin resultados para este término: igual se marca como respondido, para que
        // "Buscando…" no quede prendido para siempre.
      }
      if (!cancelled) setPiezasHechas({ q: terminoPiezas, matches })
    }, 250)
    return () => { cancelled = true; clearTimeout(t) }
  }, [terminoPiezas])

  // Ensambles filtrados por moto + texto, para que la lista no sea inmanejable.
  // El texto matchea contra el nombre del ensamble, y contra el SKU de cualquiera de sus
  // piezas (pieceMatches).
  const filteredAssemblies = useMemo(() => {
    const q = asmSearch.trim()
    return assemblies.filter(a => {
      if (modelFilter && !a.models.includes(modelFilter as MotoModelId)) return false
      if (!q) return true
      return coincideNombre(a, q) || pieceMatches.has(a.id)
    })
  }, [assemblies, modelFilter, asmSearch, pieceMatches])

  const selectedAssembly = assemblies.find(a => a.id === selectedAssemblyId) ?? null
  const selectedComponents = selectedAssemblyId != null ? compCache[selectedAssemblyId] : undefined

  // La moto desde la que se está mirando, para responder "¿esta pieza además me sirve
  // para cuál otra?". Sale del filtro, y si no hay filtro del ensamble abierto — que es
  // siempre de una sola moto.
  const currentModel = useMemo(
    () => modelFilter || selectedAssembly?.models[0] || '',
    [modelFilter, selectedAssembly],
  )

  // Selecciona un ensamble y trae sus componentes de la DB si aún no están en cache.
  async function selectAssembly(id: number | null) {
    setSelectedAssemblyId(id)
    setChecked({})
    setQuantities({})
    setCompatOpen({})
    if (id != null && !compCache[id]) {
      setLoadingComps(true)
      try {
        const comps = await getAssemblyComponents(id)
        setCompCache(prev => ({ ...prev, [id]: comps }))
      } finally {
        setLoadingComps(false)
      }
    }
  }

  const groups = useMemo(() => {
    const map = new Map<string, AssemblyComponent[]>()
    for (const comp of selectedComponents ?? []) {
      const key = comp.groupName || '—'
      if (!map.has(key)) map.set(key, [])
      map.get(key)!.push(comp)
    }
    for (const items of map.values()) items.sort((a, b) => compararPosiciones(a.referencias, b.referencias, currentModel))
    return map
  }, [selectedComponents, currentModel])

  // Cuántas unidades de una pieza hay ya en la lista: sueltas y dentro de conjuntos (cada pieza
  // del conjunto por la cantidad de conjuntos). El desglose de un conjunto solo guarda el código,
  // así que ahí se cruza por SKU.
  function cuantoLlevo(productId: number, codigo: string | null) {
    let n = 0
    for (const c of cart) {
      if (c.bundleItems) {
        if (codigo) for (const p of c.bundleItems) if (p.bajajCode === codigo) n += p.quantity * c.quantity
      } else if (c.productId === productId) n += c.quantity
    }
    return n
  }

  function addSelectedToCart() {
    if (!selectedAssembly) return
    // Una misma pieza puede estar marcada en varios subgrupos: sumamos cantidades por pieza.
    const byChild = new Map<number, { comp: AssemblyComponent; qty: number }>()
    for (const comp of selectedComponents ?? []) {
      // El checkbox de una descontinuada está deshabilitado, pero puede haberse marcado
      // como tal mientras tenías el ensamble abierto: el filtro va acá, que es por donde
      // pasa todo lo que entra al carrito.
      if (!checked[comp.id] || comp.product.descontinuada || pendienteDeCotejo(comp.referencias, currentModel)) continue
      const qty = quantities[comp.id] ?? comp.quantity
      const existing = byChild.get(comp.product.id)
      if (existing) existing.qty += qty
      else byChild.set(comp.product.id, { comp, qty })
    }
    if (byChild.size === 0) return
    // Qué líneas del carrito no admiten más unidades (se calcula acá y no dentro del updater, que
    // React corre después y más de una vez).
    const avisados = [...byChild.values()].flatMap(({ comp }) => {
      const en = cart.find(c => c.ensambleId == null && c.productId === comp.product.id)
      return en?.restriccion ? [nombreInterno(en)] : []
    })
    setCart(prev => {
      const next = [...prev]
      for (const { comp, qty } of byChild.values()) {
        const idx = next.findIndex(c => c.ensambleId == null && c.productId === comp.product.id)
        if (idx >= 0) {
          // Una línea ya comprada o entregada no admite más unidades: se pedirían a un proveedor
          // al que no se le compraron. Se saltea y se avisa en vez de sumarla en silencio.
          if (next[idx].restriccion) continue
          next[idx] = { ...next[idx], quantity: next[idx].quantity + qty }
        } else {
          next.push({
            productId: comp.product.id,
            ensambleId: null,
            nameEs: comp.product.nameEs,
            nameEn: comp.product.nameEn,
            bajajCode: comp.product.bajajCode,
            unitPrice: comp.product.price,
            quantity: qty,
            imageUrl: comp.product.imageUrl,
            models: comp.product.models,
          })
        }
      }
      return next
    })
    setAvisoBloqueo(avisados.length > 0
      ? `Ya se compró o entregó: ${avisados.join(', ')}. No se le suman unidades; pedilas en un pedido aparte.`
      : null)
    setChecked({})
    setQuantities({})
  }

  function addSelectedAsBundle() {
    if (!selectedAssembly) return
    // Cada componente marcado es una pieza propia del conjunto, incluso si la misma
    // pieza aparece en dos subgrupos (izquierdo/derecho): se mantienen separadas.
    const pieces: BundlePiece[] = []
    let piecesPriceSum = 0
    for (const comp of selectedComponents ?? []) {
      // Igual que en las piezas sueltas: una descontinuada no entra ni escondida adentro de
      // un conjunto — ahí sería peor, porque el precio único la tapa.
      if (!checked[comp.id] || comp.product.descontinuada || pendienteDeCotejo(comp.referencias, currentModel)) continue
      const qty = quantities[comp.id] ?? comp.quantity
      pieces.push({
        nameEs: comp.product.nameEs,
        bajajCode: comp.product.bajajCode,
        quantity: qty,
        groupName: comp.groupName,
      })
      piecesPriceSum += comp.product.price * qty
    }
    if (pieces.length === 0) return
    if (cart.find(c => c.ensambleId === selectedAssembly.id)) return
    // Precio del conjunto: siempre la suma de las piezas marcadas — el ensamble no tiene precio
    // propio (se pide al proveedor por SKU de pieza, no por el ensamble como unidad).
    setCart(prev => [
      ...prev,
      {
        productId: null,
        ensambleId: selectedAssembly.id,
        nameEs: selectedAssembly.nameEs,
        nameEn: selectedAssembly.nameEn,
        bajajCode: null,
        unitPrice: piecesPriceSum,
        quantity: 1,
        imageUrl: selectedAssembly.imageUrl,
        models: selectedAssembly.models,
        bundleItems: pieces,
      },
    ])
    setChecked({})
    setQuantities({})
  }

  function removeFromCart(clave: string) {
    setCart(prev => prev.filter(c => claveLinea(c) !== clave || c.restriccion?.puedeQuitar === false))
  }

  function updateCartQty(clave: string, qty: number) {
    if (qty < 1) return
    setCart(prev => prev.map(c => {
      if (claveLinea(c) !== clave) return c
      const max = c.restriccion?.cantidadMaxima
      // Una línea ya comprada no sube de lo que se compró; una entregada no cambia.
      if (c.restriccion?.puedeQuitar === false) return c
      return { ...c, quantity: max != null ? Math.min(qty, max) : qty }
    }))
  }

  // Un precio escrito a mano queda marcado como fijado: a partir de ahí el costeo deja de
  // moverlo, aunque cambie la tarifa o el proveedor.
  function updateCartPrice(clave: string, price: number) {
    if (isNaN(price) || price < 0) return
    setCart(prev => prev.map(c =>
      claveLinea(c) === clave && c.restriccion?.puedeCambiarPrecio !== false ? { ...c, unitPrice: price, touched: true } : c,
    ))
  }

  // Cantidad de una pieza puntual dentro de un conjunto (por set; se multiplica ×
  // cantidad del conjunto al mostrar/imprimir/pedir a proveedor).
  // Saca UNA pieza de un conjunto: casi nunca falta todo, falta un SKU. El precio del conjunto no se
  // mueve solo (puede estar conversado con el cliente): queda el sugerido al lado para decidirlo.
  function quitarPiezaDeConjunto(clave: string, pieceIndex: number) {
    setCart(prev => prev.map(c => {
      if (claveLinea(c) !== clave || !c.bundleItems || c.restriccion?.puedeCambiarConjunto === false) return c
      if (c.bundleItems.length <= 1) return c
      return { ...c, bundleItems: c.bundleItems.filter((_, i) => i !== pieceIndex) }
    }))
  }

  function updateBundlePieceQty(clave: string, pieceIndex: number, qty: number) {
    if (qty < 1) return
    setCart(prev => prev.map(c => {
      if (claveLinea(c) !== clave || !c.bundleItems || c.restriccion?.puedeCambiarConjunto === false) return c
      const bundleItems = c.bundleItems.map((p, i) => i === pieceIndex ? { ...p, quantity: qty } : p)
      return { ...c, bundleItems }
    }))
  }

  function addProductToCart(product: Product) {
    const suelta = cart.find(c => c.ensambleId == null && c.productId === product.id)
    if (suelta) {
      // En stock propio buscarla otra vez suma una unidad; una línea ya comprada no admite más.
      if (isPropio && !suelta.restriccion) {
        setCart(prev => prev.map(c => (c === suelta ? { ...c, quantity: c.quantity + 1 } : c)))
        setSearch('')
      }
      return
    }
    // No se cotiza lo que no se puede comprar. El botón ya está deshabilitado; esto cubre
    // el caso de que la pieza se marque con la búsqueda abierta.
    if (product.descontinuada) return
    setCart(prev => [
      ...prev,
      {
        productId: product.id,
        ensambleId: null,
        nameEs: product.nameEs,
        nameEn: product.nameEn,
        bajajCode: product.bajajCode,
        unitPrice: product.price,
        quantity: 1,
        imageUrl: product.imageUrl,
        models: product.models,
      },
    ])
    setSearch('')
  }

  // El carrito se guarda en el orden en que se fue armando, pero se muestra y se
  // graba alfabéticamente: es como se lee después en el presupuesto y en el PDF.
  const sortedCart = useMemo(
    () => [...cart].sort((a, b) => compararNombre(nombreInterno(a), nombreInterno(b))),
    [cart],
  )

  const total = cart.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0)

  // ── Costeo en vivo (volumen + landed) ──────────────────────────────────────
  // Se recalcula solo cuando cambia la COMPOSICIÓN del carrito (piezas y cantidades),
  // nunca cuando cambia un precio: el landed no depende del precio de venta, y atarlo
  // al precio metería al costeo en un ciclo consigo mismo.
  // El resultado se guarda junto con la composición a la que contesta: "calculando" y
  // "carrito vacío" se derivan al renderizar comparando contra eso, en vez de prender y
  // apagar banderas desde el efecto.
  const [costoHecho, setCostoHecho] = useState<{ clave: string; costo: CostoCarrito | null } | null>(null)

  // La vía y el reenvío entran en la composición: pasar a express, o de Shoppre a por kilo,
  // cambia el costo de TODO el carrito.
  const composicion = useMemo(
    () => JSON.stringify([
      via,
      via === 'express' ? cajaId : null,
      ruta,
      porUsa ? tarifaKgValida : null,
      cart.map(c => [c.productId, c.ensambleId, c.quantity, c.bundleItems?.map(p => [p.bajajCode, p.nameEs, p.quantity]) ?? null]),
    ]),
    [cart, via, cajaId, ruta, porUsa, tarifaKgValida],
  )
  const carritoVacio = cart.length === 0
  const costo = carritoVacio ? null : costoHecho?.costo ?? null
  const costeando = !carritoVacio && costoHecho?.clave !== composicion

  useEffect(() => {
    const [viaCosteo, cajaCosteo, rutaCosteo, tarifaCosteo, lineas] = JSON.parse(composicion) as [Via, number | null, string | null, number | null, [number | null, number | null, number, [string | null, string, number][] | null][]]
    if (lineas.length === 0) return
    let cancelled = false
    const t = setTimeout(async () => {
      try {
        const r = await costearCarrito(
          lineas.map(([productId, ensambleId, quantity, piezas]) => ({
            productId,
            ensambleId,
            quantity,
            salePrice: 0,   // la venta se agrega en el cliente: no hace falta mandarla
            // groupName no entra en la composición serializada porque no afecta al costo
            // (el subgrupo es una etiqueta de presentación); se repone vacío para el tipo.
            bundleItems: piezas?.map(([bajajCode, nameEs, qty]) => ({ bajajCode, nameEs, quantity: qty, groupName: '' })) ?? null,
          })),
          viaCosteo,
          cajaCosteo,
          pedidoId,
          rutaCosteo,
          tarifaCosteo,
        )
        if (cancelled) return
        setCostoHecho({ clave: composicion, costo: r })
        // Las líneas sin precio fijado siguen al sugerido por el landed: agregar una pieza
        // deja el precio del modelo de costos puesto, sin tener que aplicarlo a mano. Se
        // hace acá, cuando llega el costo, y no en un efecto que reaccione a él.
        const porLinea = new Map(r.lineas.map(l => [claveLinea(l), l]))
        setCart(prev => {
          let cambio = false
          const next = prev.map(c => {
            if (c.touched) return c
            const sugerido = porLinea.get(claveLinea(c))?.sugeridoUnitUsd
            if (sugerido == null || Math.abs(sugerido - c.unitPrice) < 0.005) return c
            cambio = true
            return { ...c, unitPrice: +sugerido.toFixed(2) }
          })
          return cambio ? next : prev
        })
      } catch {
        // Sin costo para esta composición: se marca como respondida para que "calculando…"
        // no quede prendido, y el costo previo (si había) sigue a la vista.
        if (!cancelled) setCostoHecho(prev => ({ clave: composicion, costo: prev?.costo ?? null }))
      }
    }, 250)
    return () => { cancelled = true; clearTimeout(t) }
  }, [composicion, pedidoId])

  const costoPorLinea = useMemo(
    () => new Map((costo?.lineas ?? []).map(l => [claveLinea(l), l])),
    [costo],
  )

  // Precios sugeridos que difieren de lo cotizado, para poder alinear de un golpe lo que
  // se fijó a mano cuando cambió la tarifa o el proveedor.
  const desalineadas = cart.filter(c => {
    const s = costoPorLinea.get(claveLinea(c))?.sugeridoUnitUsd
    return s != null && Math.abs(s - c.unitPrice) >= 0.01
  })

  function aplicarSugeridos() {
    setCart(prev => prev.map(c => {
      const s = costoPorLinea.get(claveLinea(c))?.sugeridoUnitUsd
      return s != null && c.restriccion?.puedeCambiarPrecio !== false ? { ...c, unitPrice: +s.toFixed(2), touched: true } : c
    }))
  }

  const landedTotal = cart.reduce(
    (s, c) => s + (costoPorLinea.get(claveLinea(c))?.landedUsd ?? 0), 0,
  )
  // Por kilo sin tarifa no hay landed: el margen no se sabe (no es 100%).
  const margenTotal = total > 0 && !costo?.faltaTarifa ? (total - landedTotal) / total : null

  // Cobertura del carrito moto por moto. Una línea "conjunto" cuenta por el ensamble
  // (una sola moto), no por sus piezas: el conjunto se arma para esa moto puntual.
  const coverage = useMemo(() => coverageByModel(cart), [cart])
  const maxCoverage = coverage[0]?.lines ?? 0

  // Búsqueda de piezas sueltas contra la DB (debounce 250ms), sin traer todo el catálogo.
  // Con el término corto no hay resultados: se deriva al renderizar en vez de vaciar el
  // estado desde el efecto.
  const terminoPieza = search.trim()
  const searchResults = terminoPieza.length < 2 ? sinProductos : encontrados
  useEffect(() => {
    if (terminoPieza.length < 2) return
    let cancelled = false
    const t = setTimeout(async () => {
      try {
        const rows = await searchProducts(terminoPieza)
        if (!cancelled) { setEncontrados(rows); setPiezaBuscada({ q: terminoPieza, error: false }) }
      } catch {
        if (!cancelled) setPiezaBuscada({ q: terminoPieza, error: true })
      }
    }, 250)
    return () => { cancelled = true; clearTimeout(t) }
  }, [terminoPieza])

  // Excluir del dropdown lo que ya está en el carrito.
  const filteredProducts = useMemo(
    () => searchResults.filter(p => !cart.find(c => c.ensambleId == null && c.productId === p.id)).slice(0, 8),
    [searchResults, cart],
  )

  const anyChecked = selectedComponents?.some(comp => checked[comp.id] && !pendienteDeCotejo(comp.referencias, currentModel)) ?? false
  const assemblyInCart = !!selectedAssembly && !!cart.find(c => c.ensambleId === selectedAssembly.id)
  const isEditing = editando

  // 'propio' sigue con etiqueta de texto libre; 'cliente' requiere elegir un
  // cliente existente o completar el nombre del nuevo.
  const clienteValid = isPropio
    ? clientName.trim().length > 0
    : clienteId !== ''

  // Descontinuadas que YA están en el carrito. Solo pueden venir de un presupuesto guardado
  // antes de que se marcara el SKU (agregarlas está bloqueado). El servidor también corta
  // —ver bloquearDescontinuadas en actions.ts—, pero acá se ve cuáles son y se pueden sacar,
  // en vez de chocar contra un error recién al guardar.
  const nlsEnCarrito = cart.filter(c => c.descontinuada)

  // Enter dentro de un input NO debe guardar. El armador entero es un solo <form> y
  // guardar redirige al presupuesto, así que el submit implícito del navegador —tipear
  // un SKU en el buscador y apretar Enter, corregir una cantidad y apretar Enter—
  // cerraba el editor a mitad de la carga. Se guarda solo con el botón.
  // El textarea de notas y los botones quedan afuera: ahí Enter tiene su significado.
  function blockImplicitSubmit(e: React.KeyboardEvent<HTMLFormElement>) {
    if (e.key !== 'Enter') return
    if ((e.target as HTMLElement).tagName === 'INPUT') e.preventDefault()
  }

  // En express el precio de cada pieza depende del paquete entero (un solo flete): guardar a
  // mitad del cálculo dejaba líneas con el precio de antes de agregar o sacar otra pieza.
  const esperandoExpress = esExpress && costeando
  // Por kilo sin ₹/kg (ni acá ni en Configuración): no se costea, y la acción lo rechazaría.
  const faltaTarifaKg = !esExpress && costo?.faltaTarifa === true

  // Normal o express. También en el stock propio: se aprovecha el espacio de una caja express.
  const selectorVia = (
    <div>
      <span className="block text-sm font-medium text-gray-700 mb-1">Envío</span>
      <div className="grid grid-cols-2 rounded-lg border border-gray-300 overflow-hidden text-sm">
        {([
          ['normal', '✈️ Normal', 'Por Miami'],
          ['express', '⚡ Express', plazoExpressTexto],
        ] as const).map(([v, titulo, sub]) => (
          <button
            key={v}
            type="button"
            disabled={clienteFijo || viaFija}
            onClick={() => {
              if (v === via) return
              setVia(v)
              // Cada vía tiene su ruta por defecto: "por USA" no debe quedar elegido por arrastre.
              // En express, con una caja elegida manda la ruta de la caja (como al abrir).
              setRuta(v === 'express'
                ? (cajasExpress.find(c => c.id === cajaId)?.reenvio === 'por_kilo' ? 'por_kilo' : 'shoppre')
                : reenvioDefault)
            }}
            className={`px-3 py-2 text-left disabled:cursor-not-allowed ${
              via === v ? 'bg-brand-50 text-brand-900' : 'bg-white text-gray-600 hover:bg-gray-50'
            }`}
          >
            <span className="block font-medium">{titulo}</span>
            <span className="block text-[11px] text-gray-500">{sub}</span>
          </button>
        ))}
      </div>
      {clienteFijo ? (
        <p className="text-[11px] text-gray-400 mt-1">El pedido ya está confirmado: el envío no se cambia.</p>
      ) : viaFija ? (
        <p className="text-[11px] text-gray-400 mt-1">Ya hay piezas en una caja: el envío no se cambia.</p>
      ) : esExpress && editando && desalineadas.length > 0 && (
        <p className="text-[11px] text-amber-700 mt-1">
          Los precios que ya tenía no cambian solos: usá &quot;Aplicar precios sugeridos&quot; para pasarlos a precio express.
        </p>
      )}
      {!esExpress && (
        <div className="mt-2">
          <span className="block text-sm font-medium text-gray-700 mb-1">Reenvío India → USA</span>
          <div className="grid grid-cols-2 rounded-lg border border-gray-300 overflow-hidden text-sm">
            {([
              ['shoppre', 'Shoppre', 'Tabla escalón, con seguro'],
              ['por_kilo', 'Por kilo', '₹/kg, sin seguro'],
            ] as const).map(([v, titulo, sub]) => (
              <button
                key={v}
                type="button"
                aria-pressed={ruta === v}
                disabled={clienteFijo || viaFija || reenvioFijo}
                onClick={() => setRuta(v)}
                className={`px-3 py-2 text-left disabled:cursor-not-allowed ${
                  ruta === v ? 'bg-brand-50 text-brand-900' : 'bg-white text-gray-600 hover:bg-gray-50'
                }`}
              >
                <span className="block font-medium">{titulo}</span>
                <span className="block text-[11px] text-gray-500">{sub}</span>
              </button>
            ))}
          </div>
          {reenvioFijo && !clienteFijo && !viaFija && (
            <p className="text-[11px] text-gray-400 mt-1">Ya hay piezas en una caja: el reenvío es el de la caja.</p>
          )}
          {porUsa && (
            <div className="mt-2">
              <label htmlFor="pb-tarifa-kg" className="block text-sm font-medium text-gray-700 mb-1">Tarifa del reenvío por kilo (₹/kg)</label>
              <input
                id="pb-tarifa-kg"
                type="text"
                inputMode="decimal"
                value={tarifaKg}
                disabled={clienteFijo || viaFija || reenvioFijo}
                onChange={e => setTarifaKg(e.target.value)}
                placeholder={tarifaKgReferencia != null ? `vacío = ₹${tarifaKgReferencia} de Configuración` : 'ej. 650'}
                aria-invalid={tarifaKg.trim() !== '' && tarifaKgValida == null}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm bg-white disabled:bg-gray-50"
              />
              <p className="text-[11px] text-gray-500 mt-1">
                {tarifaKg.trim() !== '' && tarifaKgValida == null
                  ? <span className="text-red-700">No es un número válido.</span>
                  : 'El precio sugerido sigue siendo el de Shoppre: esto cambia el costo y el margen que ves. Queda guardada en el presupuesto y va en una caja aérea por kilo.'}
              </p>
            </div>
          )}
        </div>
      )}
      {esExpress && (
        <div className="mt-2">
          <span className="block text-sm font-medium text-gray-700 mb-1">Ruta express</span>
          <div className="grid grid-cols-2 rounded-lg border border-gray-300 overflow-hidden text-sm">
            {([
              ['shoppre', 'Shoppre directo', 'India → Venezuela · tope en productos'],
              ['por_kilo', 'Por USA (DDP)', 'Reenvío ₹/kg + One Way aéreo · sin tope'],
            ] as const).map(([v, titulo, sub]) => (
              <button
                key={v}
                type="button"
                aria-pressed={ruta === v}
                disabled={clienteFijo || cajaFija}
                onClick={() => {
                  setRuta(v)
                  // La caja tiene su ruta: una de la otra ruta deja de servir.
                  if (cajaId != null && cajasExpress.some(c => c.id === cajaId && (c.reenvio === 'por_kilo') !== (v === 'por_kilo'))) setCajaId(null)
                }}
                className={`px-3 py-2 text-left disabled:cursor-not-allowed ${
                  ruta === v ? 'bg-brand-50 text-brand-900' : 'bg-white text-gray-600 hover:bg-gray-50'
                }`}
              >
                <span className="block font-medium">{titulo}</span>
                <span className="block text-[11px] text-gray-500">{sub}</span>
              </button>
            ))}
          </div>
          {porUsa && (
            <div className="mt-2">
              <label htmlFor="pb-tarifa-kg" className="block text-sm font-medium text-gray-700 mb-1">Tarifa del reenvío a USA (₹/kg, opcional)</label>
              <input
                id="pb-tarifa-kg"
                type="text"
                inputMode="decimal"
                value={tarifaKg}
                disabled={clienteFijo}
                onChange={e => setTarifaKg(e.target.value)}
                placeholder={tarifaKgReferencia != null
                  ? `vacío = ${cajaId != null ? 'la de la caja o ' : ''}la tabla de Configuración`
                  : cajaId != null ? 'vacío = la de la caja' : 'ej. 600'}
                aria-invalid={tarifaKg.trim() !== '' && tarifaKgValida == null}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm bg-white disabled:bg-gray-50"
              />
              <p className="text-[11px] text-gray-500 mt-1">
                {tarifaKg.trim() !== '' && tarifaKgValida == null
                  ? <span className="text-red-700">No es un número válido.</span>
                  : tarifaKgReferencia != null
                    ? 'Dejalo vacío: el flete a Miami sale de la tabla por kilo de Configuración según el peso del paquete. Escribí un número solo si el depósito te cotizó otro. One Way aéreo también sale de Configuración.'
                    : 'Con esto y el peso de cada pieza se calcula el flete a Miami; One Way aéreo sale de Configuración.'}
              </p>
            </div>
          )}
        </div>
      )}
      {esExpress && (
        <div className="mt-2">
          <label htmlFor="pb-caja-express" className="block text-sm font-medium text-gray-700 mb-1">Caja express en la que va</label>
          <select
            id="pb-caja-express"
            value={cajaId ?? ''}
            disabled={cajaFija}
            onChange={e => setCajaId(e.target.value ? Number(e.target.value) : null)}
            className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm bg-white disabled:bg-gray-50 disabled:cursor-not-allowed"
          >
            <option value="">Ninguna todavía (se cotiza como paquete solo)</option>
            {cajaId != null && !cajasDeRuta.some(c => c.id === cajaId) && <option value={cajaId}>Caja #{cajaId}</option>}
            {cajasDeRuta.map(c => <option key={c.id} value={c.id}>{c.nombre}</option>)}
          </select>
          <p className="text-[11px] text-gray-500 mt-1">
            {cajaFija
              ? 'Ya está en esa caja: se cambia desde la caja.'
              : `El flete se calcula con lo que ya lleva la caja y a este presupuesto le toca su parte. ${isPropio ? 'Al guardar entra en la caja.' : 'Entra en la caja recién al confirmarlo con el adelanto.'}`}
          </p>
        </div>
      )}
    </div>
  )

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!clienteValid || cart.length === 0 || nlsEnCarrito.length > 0 || submitting || esperandoExpress || faltaTarifaKg) return
    setSubmitting(true)
    setErrorGuardado(null)
    const fd = new FormData()
    if (isPropio) {
      fd.set('clientName', clientName)
    } else {
      fd.set('clienteId', clienteId)
      if (clienteId === '__new__') {
        fd.set('nuevoClienteNombre', nuevoNombre)
        fd.set('nuevoClienteTelefono', nuevoTelefono.trim())
      }
    }
    fd.set('notas', notas)
    fd.set('tipo', tipo)
    fd.set('via', via)
    if (via === 'express' && cajaId != null) fd.set('cajaId', String(cajaId))
    // El reenvío va siempre: por Miami también se cotiza por Shoppre o por kilo.
    fd.set('reenvio', ruta)
    if (porUsa) fd.set('tarifaKgInr', tarifaKg.trim())
    fd.set(
      'items',
      JSON.stringify(sortedCart.map(c => ({
        productId: c.productId,
        ensambleId: c.ensambleId,
        quantity: c.quantity,
        salePrice: c.unitPrice,
        bundleItems: c.bundleItems ?? null,
      })))
    )
    // Guardar bien redirige a la ficha, así que en el éxito el botón se queda bloqueado hasta
    // que la navegación termina (reabrirlo ahí dejaría guardar dos veces). Solo se libera
    // cuando hubo un rechazo o una falla, que son los casos en que el usuario sigue acá.
    try {
      const r = await action(fd)
      if (r && !r.ok) {
        setErrorGuardado(r.error)
        setSubmitting(false)
      }
    } catch (e) {
      // Guardar redirige a la ficha y Next rechaza la promesa al hacerlo (ver redireccion.ts): eso
      // es el éxito. Soltar el botón acá permitía un segundo guardado en pleno redireccionamiento.
      if (esRedireccion(e)) return
      setErrorGuardado('No se pudo guardar. Revisá la conexión y probá de nuevo.')
      setSubmitting(false)
    }
  }

  return (
    <form onSubmit={handleSubmit} onKeyDown={blockImplicitSubmit}>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">

        {/* ── Left: selectors ── */}
        <div className="space-y-4">

          {/* Assembly browser */}
          <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-5">
            <h2 className="font-semibold text-gray-900 mb-4">Agregar por ensamble</h2>

            {/* Filtros: moto + buscador, para no listar los ~1400 ensambles planos */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-2">
              <select
                aria-label="Moto"
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500"
                value={modelFilter}
                onChange={e => {
                  setModelFilter(e.target.value)
                  setSelectedAssemblyId(null); setChecked({}); setQuantities({})
                }}
              >
                <option value="">— Todas las motos —</option>
                {ALL_MODELS.map(m => (
                  <option key={m.id} value={m.id}>{shortModel(m.id)}</option>
                ))}
              </select>
              <input
                type="search"
                aria-label="Buscar ensamble"
                value={asmSearch}
                onChange={e => setAsmSearch(e.target.value)}
                placeholder="Buscar por nombre, código o SKU de una pieza..."
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500"
              />
            </div>

            <div className="border border-gray-300 rounded-lg mb-1 max-h-80 overflow-y-auto divide-y divide-gray-50">
              {filteredAssemblies.length === 0 ? (
                <p className="text-sm text-gray-500 text-center py-6">
                  {searchingPieces ? 'Buscando…' : 'Sin resultados'}
                </p>
              ) : (
                filteredAssemblies.map(a => {
                  const match = pieceMatches.get(a.id)
                  return (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => selectAssembly(a.id === selectedAssemblyId ? null : a.id)}
                    className={`w-full flex items-center gap-3 px-3 py-2 text-left transition-colors ${
                      a.id === selectedAssemblyId ? 'bg-brand-50' : 'hover:bg-gray-50'
                    }`}
                  >
                    {a.imageUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={a.imageUrl}
                        alt={nombreInterno(a)}
                        loading="lazy"
                        className="w-10 h-10 object-contain rounded border border-gray-100 bg-white shrink-0"
                      />
                    ) : (
                      <div className="w-10 h-10 rounded border border-gray-100 bg-gray-50 shrink-0" />
                    )}
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-gray-900 truncate">{nombreInterno(a)}</p>
                      {tieneTraduccionPieza(a) && (
                        <p className="text-xs text-gray-500 truncate">{a.nameEs}</p>
                      )}
                      <p className="text-xs text-gray-500 truncate">{formatModels(a.models)}</p>
                      {/* Por qué apareció: el SKU buscado es de una pieza de adentro,
                          no del ensamble. Sin esto la fila parece no tener relación. */}
                      {match && (
                        <p className="text-[11px] text-amber-700 truncate">
                          contiene <span className="font-mono">{match.pieceCode}</span> · {match.pieceName}
                        </p>
                      )}
                    </div>
                  </button>
                  )
                })
              )}
            </div>
            <p className="text-xs text-gray-500 mb-4">
              {filteredAssemblies.length} ensamble{filteredAssemblies.length === 1 ? '' : 's'}
              {modelFilter || asmSearch ? ' (filtrado)' : ''} de {assemblies.length}.
            </p>

            {selectedAssembly && (
              <>
                <div className="mb-4">
                  <h3 className="mb-2 text-sm font-semibold text-slate-900">{selectedAssembly.nameEs}</h3>
                  <DespieceManual
                    key={selectedAssembly.id}
                    titulo={selectedAssembly.nameEs}
                    imagen={selectedAssembly.imageUrl}
                    filas={selectedComponents ?? []}
                    modelo={currentModel}
                    ancla="presupuesto-componente"
                  />
                </div>
                {loadingComps && !selectedComponents ? (
                  <p className="text-sm text-gray-500 py-6 text-center">Cargando piezas…</p>
                ) : (
                <div className="space-y-4 max-h-96 overflow-y-auto pr-1">
                  {Array.from(groups.entries()).map(([groupName, items]) => (
                    <div key={groupName}>
                      <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">
                        {groupName}
                      </p>
                      <div className="space-y-0.5">
                        {items.map(comp => {
                          const enCarrito = cart.find(c => c.ensambleId == null && c.productId === comp.product.id)
                          // En stock propio la misma pieza vuelve a aparecer al recorrer otra moto (el
                          // filtro de aceite de la N160 es el de la N250): se muestra cuánto ya llevás y
                          // se deja sumar. En un presupuesto de cliente sigue bloqueada.
                          const yaLlevas = isPropio ? cuantoLlevo(comp.product.id, comp.product.bajajCode) : 0
                          const alreadyInCart = !!enCarrito && !isPropio
                          const nls = !!comp.product.descontinuada
                          const pendiente = pendienteDeCotejo(comp.referencias, currentModel)
                          const bloqueada = alreadyInCart || nls || pendiente
                          const compat = compatBadge(comp.product.models, currentModel)
                          const compatShown = compat?.shared && compatOpen[comp.id]
                          return (
                            <label
                              key={comp.id}
                              id={`presupuesto-componente-${comp.id}`}
                              tabIndex={-1}
                              className={`flex items-center gap-3 py-2 px-2 rounded-lg focus-within:bg-brand-50 focus-within:ring-1 focus-within:ring-brand-300 ${
                                nls ? 'opacity-60 cursor-not-allowed bg-red-50/40'
                                  : alreadyInCart ? 'opacity-40 cursor-not-allowed'
                                  : 'cursor-pointer hover:bg-gray-50'
                              }`}
                            >
                              <input
                                type="checkbox"
                                // `checked` arranca vacío: sin el !! la primera marca pasa
                                // de undefined a booleano y React lo lee como cambio de
                                // input no controlado a controlado.
                                checked={!!checked[comp.id] && !bloqueada}
                                disabled={bloqueada}
                                onChange={e =>
                                  setChecked(prev => ({ ...prev, [comp.id]: e.target.checked }))
                                }
                                className="w-4 h-4 rounded border-gray-300 text-brand-600 shrink-0 disabled:cursor-not-allowed"
                              />
                              <span className="flex-1 min-w-0">
                                <span className={`text-sm ${nls ? 'text-gray-500 line-through' : 'text-gray-900'}`}>
                                  {nombreInterno(comp.product)}
                                </span>
                                <ChipDescontinuada activo={nls} />
                                <span className="ml-2"><ReferenciaPieza referencias={comp.referencias} codigo={comp.product.bajajCode} modelo={currentModel} /></span>
                                {alreadyInCart && !nls && (
                                  <span className="ml-2 text-xs text-brand-500">ya agregado</span>
                                )}
                                {yaLlevas > 0 && !nls && (
                                  <span className="ml-2 text-xs font-medium text-cyan-700">
                                    ya llevás {yaLlevas}
                                    {checked[comp.id] && ` → ${yaLlevas + (quantities[comp.id] ?? comp.quantity)}`}
                                  </span>
                                )}
                                <StockBadge productId={comp.product.id} posiciones={posiciones} className="ml-2" />
                                {/* Compatibilidad cruzada: la misma pieza que le sirve a otra moto.
                                    Es la decisión de cantidad al armar stock — una pastilla que
                                    cubre 4 motos se compra distinto que una exclusiva de esta. */}
                                {compat && (compat.shared ? (
                                  <button
                                    type="button"
                                    onClick={e => {
                                      e.preventDefault()
                                      e.stopPropagation()
                                      setCompatOpen(prev => ({ ...prev, [comp.id]: !prev[comp.id] }))
                                    }}
                                    title={formatModels(compat.extras)}
                                    aria-expanded={!!compatShown}
                                    className="ml-2 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 hover:bg-amber-100 transition-colors"
                                  >
                                    {compat.label} <span aria-hidden="true" className={`inline-block transition-transform ${compatShown ? 'rotate-180' : ''}`}>▾</span>
                                  </button>
                                ) : (
                                  <span className="ml-2 text-[10px] text-gray-500">solo esta moto</span>
                                ))}
                                {tieneTraduccionPieza(comp.product) && (
                                  <span className="block text-xs text-gray-500 truncate">{comp.product.nameEs}</span>
                                )}
                                {compatShown && (
                                  <span className="block mt-0.5 text-[11px] text-amber-700/80 leading-snug">
                                    también: {formatModels(compat!.extras)}
                                  </span>
                                )}
                              </span>
                              <input
                                type="number"
                                min={1}
                                value={quantities[comp.id] ?? comp.quantity}
                                onChange={e =>
                                  setQuantities(prev => ({
                                    ...prev,
                                    [comp.id]: parseInt(e.target.value) || 1,
                                  }))
                                }
                                onClick={e => e.stopPropagation()}
                                aria-label={`Cantidad de ${nombreInterno(comp.product)}`}
                                disabled={!checked[comp.id] || bloqueada}
                                className="w-14 border border-gray-200 rounded px-2 py-0.5 text-sm text-center disabled:opacity-40"
                              />
                              <span className="text-sm text-gray-600 w-16 text-right font-mono">
                                ${comp.product.price.toFixed(2)}
                              </span>
                            </label>
                          )
                        })}
                      </div>
                    </div>
                  ))}
                </div>
                )}

                <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={addSelectedAsBundle}
                    disabled={!anyChecked || assemblyInCart}
                    className="bg-brand-600 text-white px-4 py-2 rounded-lg text-sm font-medium hover:bg-brand-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                    title={assemblyInCart ? 'Este conjunto ya está en el presupuesto' : 'Una sola línea con precio único'}
                  >
                    Agregar como conjunto
                  </button>
                  <button
                    type="button"
                    onClick={addSelectedToCart}
                    disabled={!anyChecked}
                    className="border border-gray-300 text-gray-700 px-4 py-2 rounded-lg text-sm font-medium hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                    title="Cada pieza como línea con su propio precio"
                  >
                    Agregar piezas sueltas
                  </button>
                </div>
                <p className="mt-2 text-xs text-gray-500">
                  <span className="font-medium text-gray-500">Conjunto:</span> una línea a precio único (editable, por defecto la suma de las piezas elegidas) con las piezas listadas debajo.
                  {' · '}
                  <span className="font-medium text-gray-500">Piezas sueltas:</span> cada pieza con su propio precio.
                </p>
              </>
            )}
          </div>

          {/* Individual search */}
          <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-5">
            <h2 className="font-semibold text-gray-900 mb-3">Agregar pieza individual</h2>
            <div className="relative">
              <input
                type="search"
                aria-label="Buscar pieza"
                placeholder="Buscar por nombre o código (pieza o ensamble)..."
                value={search}
                onChange={e => setSearch(e.target.value)}
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500"
              />
              {filteredProducts.length > 0 && (
                <div className="absolute z-10 top-full left-0 right-0 mt-1 bg-white border border-gray-200 rounded-lg shadow-lg divide-y divide-gray-50 overflow-hidden max-h-96 overflow-y-auto">
                  {filteredProducts.map(p => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => addProductToCart(p)}
                      disabled={!!p.descontinuada}
                      title={p.descontinuada ? 'Bajaj no la fabrica más: no se le puede comprar a ningún proveedor' : undefined}
                      className="w-full flex items-center gap-3 px-4 py-2.5 text-left hover:bg-gray-50 disabled:cursor-not-allowed disabled:bg-red-50/40 disabled:hover:bg-red-50/40 transition-colors"
                    >
                      {p.imageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={p.imageUrl}
                          alt=""
                          className="w-10 h-10 object-contain rounded border border-gray-100 bg-white shrink-0"
                        />
                      ) : (
                        <div className="w-10 h-10 rounded border border-gray-100 bg-gray-50 shrink-0" />
                      )}
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium truncate">
                          <span className={p.descontinuada ? 'text-gray-500 line-through' : 'text-gray-900'}>{nombreInterno(p)}</span>
                          <ChipDescontinuada activo={p.descontinuada} />
                        </p>
                        {tieneTraduccionPieza(p) && (
                          <p className="text-xs text-gray-500 truncate">{p.nameEs}</p>
                        )}
                        <p className="text-xs text-gray-500 truncate">
                          {p.bajajCode && <span className="font-mono">{p.bajajCode}</span>}
                          {p.bajajCode && (p.models?.length ?? 0) > 0 && ' · '}
                          {formatModels(p.models ?? [])}
                        </p>
                        {isPropio && cuantoLlevo(p.id, p.bajajCode) > 0 && (
                          <span className="mr-2 text-xs font-medium text-cyan-700">ya llevás {cuantoLlevo(p.id, p.bajajCode)}</span>
                        )}
                        <StockBadge productId={p.id} posiciones={posiciones} />
                      </div>
                      <span className="text-sm font-mono text-gray-600 shrink-0">${p.price.toFixed(2)}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <p role="status" className="text-xs mt-1">
              {terminoPieza.length >= 2 && piezaBuscada.q === terminoPieza && (
                piezaBuscada.error
                  ? <span className="text-red-600">No se pudo buscar. Probá de nuevo.</span>
                  : filteredProducts.length === 0 && (
                    <span className="text-gray-500">
                      {searchResults.length > 0 ? 'Lo que coincide ya está en el presupuesto.' : `Ninguna pieza coincide con "${terminoPieza}".`}
                    </span>
                  )
              )}
            </p>
          </div>
        </div>

        {/* ── Right: cart + client ── */}
        <div className="space-y-4">

          {/* Cart */}
          <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-5">
            <h2 className="font-semibold text-gray-900 mb-4">
              {isPropio ? (isEditing ? 'Piezas del stock' : 'Stock propio') : (isEditing ? 'Piezas del presupuesto' : 'Presupuesto')}
              {cart.length > 0 && (
                <span className="ml-2 text-xs font-normal text-gray-500">
                  {cart.length} {cart.length === 1 ? 'pieza' : 'piezas'}
                </span>
              )}
            </h2>

            {avisoBloqueo && (
              <p className="text-[11px] bg-amber-50 border border-amber-200 text-amber-900 rounded-lg px-2.5 py-2 mb-2">{avisoBloqueo}</p>
            )}
            {cart.length === 0 ? (
              <p className="text-sm text-gray-500 text-center py-10">
                Seleccioná piezas para agregar al presupuesto
              </p>
            ) : (
              <>
                <div className="space-y-1 max-h-80 overflow-y-auto">
                  {sortedCart.map(item => {
                    const modelo = modeloLabel(item.models)
                    return (
                    <div
                      key={claveLinea(item)}
                      className="py-2 border-b border-gray-50 last:border-0"
                    >
                      <div className="flex items-center gap-2">
                        {item.imageUrl && (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={item.imageUrl}
                            alt={nombreInterno(item)}
                            className="w-10 h-10 object-contain rounded border border-gray-100 bg-white shrink-0"
                          />
                        )}
                        <div className="flex-1 min-w-0">
                          <p className={`text-sm font-medium truncate ${item.descontinuada ? 'text-gray-500 line-through' : 'text-gray-900'}`}>
                            {nombreInterno(item)}
                            <ChipDescontinuada activo={item.descontinuada} />
                            <StockBadge productId={item.productId} posiciones={posiciones} className="ml-2" />
                            {item.bundleItems && (
                              <span className="ml-2 text-[10px] font-semibold uppercase tracking-wide text-brand-600 bg-brand-50 px-1.5 py-0.5 rounded">
                                Conjunto
                              </span>
                            )}
                          </p>
                          {tieneTraduccionPieza(item) && (
                            <p className="text-xs text-gray-500 truncate">{item.nameEs}</p>
                          )}
                          {(item.bajajCode || modelo) && (
                            <div className="flex items-center gap-1.5 min-w-0">
                              {item.bajajCode && (
                                <span className="text-xs font-mono text-gray-500 shrink-0">{item.bajajCode}</span>
                              )}
                              {modelo && (
                                <span
                                  title={modelo.full}
                                  className={`text-[10px] px-1.5 py-0.5 rounded truncate ${
                                    modelo.count === 1
                                      ? 'bg-gray-100 text-gray-700 font-medium'
                                      : 'bg-gray-50 text-gray-500'
                                  }`}
                                >
                                  {modelo.label}
                                </span>
                              )}
                            </div>
                          )}
                          {item.restriccion?.nota && (
                            <p className="text-[11px] text-amber-700 mt-0.5">🔒 {item.restriccion.nota}</p>
                          )}
                          {item.lineaNoDisponible && (
                            <p className="text-[11px] text-amber-800 font-medium mt-0.5">
                              ⚠ Marcada como no disponible: cambiala o quitala para poder comprarla.
                            </p>
                          )}
                          {/* Costo real de traer esta línea. Es lo que decide si el precio
                              de al lado deja plata o la pierde. */}
                          {(() => {
                            const c = costoPorLinea.get(claveLinea(item))
                            if (!c) return null
                            const venta = item.unitPrice * item.quantity
                            const margen = venta > 0 ? (venta - c.landedUsd) / venta : null
                            const sugeridoUnit = c.sugeridoUnitUsd
                            return (
                              <p className="text-[11px] mt-0.5 flex items-center gap-1.5 flex-wrap">
                                {/* En lo propio el peso y el tamaño van solo en el total: por línea, el landed. */}
                                {!isPropio && (
                                  <>
                                    <span className="font-mono text-gray-500">{c.weightKg.toFixed(2)} kg</span>
                                    <span className="text-gray-300">·</span>
                                  </>
                                )}
                                <span className={`font-mono ${isPropio ? 'font-semibold text-gray-800' : 'text-gray-500'}`}>landed ${c.landedUsd.toFixed(2)}</span>
                                {margen != null && (
                                  <>
                                    <span className="text-gray-300">·</span>
                                    <span className={`font-mono font-semibold ${
                                      margen >= 0.25 ? 'text-green-700' : margen >= 0 ? 'text-amber-700' : 'text-red-600'
                                    }`}>
                                      {(margen * 100).toFixed(0)}%
                                    </span>
                                  </>
                                )}
                                {c.sinPeso > 0 && (
                                  <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800">
                                    {c.sinPeso} sin peso
                                  </span>
                                )}
                                {sugeridoUnit != null && Math.abs(sugeridoUnit - item.unitPrice) >= 0.01 && item.restriccion?.puedeCambiarPrecio !== false && (
                                  <button
                                    type="button"
                                    onClick={() => updateCartPrice(claveLinea(item), +sugeridoUnit.toFixed(2))}
                                    className="text-brand-600 hover:underline"
                                    title="Precio que sale de aplicar el margen sobre el costo landed"
                                  >
                                    usar ${sugeridoUnit.toFixed(2)}
                                  </button>
                                )}
                              </p>
                            )
                          })()}
                        </div>
                        <input
                          type="number"
                          min={1}
                          max={item.restriccion?.cantidadMaxima ?? undefined}
                          disabled={item.restriccion?.puedeQuitar === false}
                          value={item.quantity}
                          onChange={e => updateCartQty(claveLinea(item), parseInt(e.target.value) || 1)}
                          aria-label={item.bundleItems ? `Cantidad de conjuntos de ${nombreInterno(item)}` : `Cantidad de ${nombreInterno(item)}`}
                          title={item.bundleItems ? 'Cantidad de conjuntos (multiplica cada pieza del desglose)' : undefined}
                          className="w-14 border border-gray-200 rounded px-2 py-0.5 text-sm text-center shrink-0 disabled:bg-gray-50 disabled:text-gray-400"
                        />
                        {item.bundleItems ? (
                          <div className="flex items-center gap-1.5 shrink-0">
                            <div className="flex items-center">
                              <span className="text-sm text-gray-500">$</span>
                              <input
                                type="number"
                                min={0}
                                step="0.01"
                                value={item.unitPrice}
                                disabled={item.restriccion?.puedeCambiarPrecio === false}
                                onChange={e => updateCartPrice(claveLinea(item), parseFloat(e.target.value))}
                                aria-label={`Precio por set de ${nombreInterno(item)}`}
                                className="w-20 border border-gray-200 rounded px-2 py-0.5 text-sm text-right font-mono disabled:bg-gray-50 disabled:text-gray-400"
                                title="Precio del conjunto (por set)"
                              />
                            </div>
                            {item.quantity > 1 && (
                              <span className="text-sm font-mono text-gray-700 w-16 text-right" title="Subtotal (precio × cantidad de conjuntos)">
                                ${(item.unitPrice * item.quantity).toFixed(2)}
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="text-sm font-mono text-gray-700 w-16 text-right shrink-0">
                            ${(item.unitPrice * item.quantity).toFixed(2)}
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => removeFromCart(claveLinea(item))}
                          disabled={item.restriccion?.puedeQuitar === false}
                          className="-m-1 p-1 rounded text-gray-500 hover:text-red-600 hover:bg-red-50 transition-colors shrink-0 disabled:opacity-30 disabled:hover:text-gray-500 disabled:hover:bg-transparent disabled:cursor-not-allowed"
                          title={item.restriccion?.puedeQuitar === false ? 'Ya se entregó: no se puede quitar' : 'Quitar'}
                          aria-label={`Quitar ${nombreInterno(item)}`}
                        >
                          <svg aria-hidden="true" className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                          </svg>
                        </button>
                      </div>
                      {item.bundleItems && item.bundleItems.length > 0 && (
                        <div className="mt-1.5 ml-1 pl-3 border-l-2 border-gray-100 space-y-1.5">
                          {groupBundlePieces(item.bundleItems).map(([groupName, pieces]) => (
                            <div key={groupName}>
                              {groupName !== '—' && (
                                <p className="text-[10px] font-semibold uppercase tracking-wide text-gray-500">
                                  {groupName}
                                </p>
                              )}
                              <ul className="space-y-1">
                                {pieces.map((p) => {
                                  const pieceIndex = item.bundleItems!.indexOf(p)
                                  const noHay = item.noDisponibles?.includes(etiquetaPieza(p)) ?? false
                                  const puedeQuitarPieza = item.restriccion?.puedeCambiarConjunto !== false && item.bundleItems!.length > 1
                                  return (
                                    <li key={pieceIndex} className={`flex items-center gap-1.5 text-xs text-gray-500 ${noHay ? 'bg-amber-50 rounded px-1 -mx-1' : ''}`}>
                                      <input
                                        type="number"
                                        min={1}
                                        value={p.quantity}
                                        disabled={item.restriccion?.puedeCambiarConjunto === false}
                                        onChange={e =>
                                          updateBundlePieceQty(claveLinea(item), pieceIndex, parseInt(e.target.value) || 1)
                                        }
                                        title="Cantidad de esta pieza por set"
                                        aria-label={`Cantidad de ${p.nameEs} por set`}
                                        className="w-12 border border-gray-200 rounded px-1 py-0.5 text-xs text-center shrink-0"
                                      />
                                      <span className={`truncate ${noHay ? 'text-amber-800 font-medium' : ''}`}>× {p.nameEs}</span>
                                      {p.bajajCode && (
                                        <span className="font-mono text-gray-500 shrink-0">{p.bajajCode}</span>
                                      )}
                                      {noHay && (
                                        <span className="shrink-0 text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800">
                                          no disponible — quitala
                                        </span>
                                      )}
                                      {item.quantity > 1 && (
                                        <span className="text-gray-500 shrink-0">
                                          → {p.quantity * item.quantity} total
                                        </span>
                                      )}
                                      <button
                                        type="button"
                                        onClick={() => quitarPiezaDeConjunto(claveLinea(item), pieceIndex)}
                                        disabled={!puedeQuitarPieza}
                                        title={
                                          item.restriccion?.puedeCambiarConjunto === false
                                            ? 'Ya se compró: no se cambia qué piezas lleva'
                                            : item.bundleItems!.length <= 1
                                              ? 'Es la única pieza: quitá la línea'
                                              : 'Quitar esta pieza del conjunto'
                                        }
                                        aria-label={`Quitar ${p.nameEs} del conjunto`}
                                        className="ml-auto shrink-0 rounded text-gray-500 hover:text-red-600 hover:bg-red-50 disabled:opacity-30 disabled:hover:text-gray-500 disabled:hover:bg-transparent px-1.5 py-0.5"
                                      >
                                        ✕
                                      </button>
                                    </li>
                                  )
                                })}
                              </ul>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                    )
                  })}
                </div>

                {/* En lo propio lo que importa es cuánto costo asumo (el landed); la venta con margen va aparte. */}
                {isPropio ? (
                  <div className="pt-3 mt-1 border-t border-gray-200">
                    <div className="flex justify-between items-center">
                      <span className="font-bold text-gray-900">
                        Landed
                        {costeando && <span className="ml-2 text-xs font-normal text-gray-500">calculando…</span>}
                      </span>
                      <span className="text-xl font-bold font-mono text-brand-700">
                        {costo ? `$${landedTotal.toFixed(2)}` : '—'}
                        {costo && costo.sinPeso > 0 && <span className="text-amber-700 text-sm" title="Hay piezas sin peso: el landed real es mayor"> +?</span>}
                      </span>
                    </div>
                    <div className="flex justify-between text-xs text-gray-500 mt-0.5">
                      <span>Con margen</span>
                      <span className="font-mono">${total.toFixed(2)}</span>
                    </div>
                  </div>
                ) : (
                  <div className="flex justify-between items-center pt-3 mt-1 border-t border-gray-200">
                    <span className="font-bold text-gray-900">Total</span>
                    <span className="text-xl font-bold font-mono text-brand-700">${total.toFixed(2)}</span>
                  </div>
                )}

                {/* Lo que cuesta traer lo cotizado, por la ruta aérea — que es por donde
                    salen los pedidos de cliente. El m³ y el FOB son del carril marítimo
                    (mercancía propia) y no tienen nada que hacer acá. */}
                {costo && (
                  <div className="mt-3 pt-3 border-t border-gray-100 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wide">
                        {esExpress
                          ? `⚡ Costo express (${costo.express?.porUsa ? 'por USA, DDP' : 'Shoppre → Venezuela'})`
                          : `✈️ Costo por Miami · ${costo.reenvio === 'por_kilo'
                            ? `reenvío por kilo${costo.tarifaKgInr != null ? ` ₹${costo.tarifaKgInr}/kg` : ''}`
                            : 'Shoppre'}`}
                        {costeando && <span className="ml-2 font-normal normal-case text-gray-500">calculando…</span>}
                      </h3>
                      {costo.proveedor && (
                        <span className="text-[11px] text-gray-500 font-mono">{costo.proveedor}</span>
                      )}
                    </div>

                    <div className={`grid gap-3 ${isPropio ? 'grid-cols-2' : 'grid-cols-3'}`}>
                      <div>
                        <p className="text-[11px] text-gray-500">{isPropio ? 'Peso real' : 'Peso'}</p>
                        <p className={`text-base font-bold font-mono ${isPropio && costo.weightKg >= costo.volKg ? 'text-green-700' : 'text-gray-900'}`}>{costo.weightKg.toFixed(2)} kg</p>
                        {/* Informativo: peso vs volumétrico y lo que se cobra con la banda de tolerancia
                            (lib/calc.ts cobrableConBanda). Lo propio ya tiene su columna. */}
                        {esExpress && !isPropio && costo.express && (
                          <p className={`text-[10px] ${costo.express.chargeableKg > costo.weightKg + 0.005 ? 'text-red-700' : 'text-gray-500'}`}>
                            vol {costo.volKg.toFixed(2)} kg
                            {costo.weightKg > 0 && <> · V/W {((costo.volKg / costo.weightKg) * 100).toFixed(0)}%</>}
                            {' '}· cobra {costo.express.chargeableKg.toFixed(2)} kg
                          </p>
                        )}
                      </div>
                      {isPropio ? (
                        <>
                          {/* Lo que rinde es que el peso real le gane al volumétrico (como en la caja, /envios). */}
                          <div>
                            <p className="text-[11px] text-gray-500">Volumétrico</p>
                            <p className={`text-base font-bold font-mono ${costo.volKg > costo.weightKg ? 'text-red-700' : 'text-gray-900'}`}>{costo.volKg.toFixed(2)} kg</p>
                            {costo.weightKg > 0 && (
                              <p className="text-[10px] text-gray-500">
                                V/W {((costo.volKg / costo.weightKg) * 100).toFixed(0)}% · {costo.weightKg >= costo.volKg ? 'atado por peso' : 'atado por volumen'}
                              </p>
                            )}
                          </div>
                          <div>
                            <p className="text-[11px] text-gray-500">Volumen</p>
                            <p className="text-base font-bold font-mono text-gray-900">{costo.ft3.toFixed(2)} ft³</p>
                            <p className="text-[10px] text-gray-500 font-mono">{costo.cbm.toFixed(3)} CBM</p>
                          </div>
                        </>
                      ) : (
                        <div>
                          <p className="text-[11px] text-gray-500">Landed</p>
                          <p className="text-base font-bold font-mono text-gray-900">${landedTotal.toFixed(2)}</p>
                        </div>
                      )}
                      <div>
                        <p className="text-[11px] text-gray-500">Margen</p>
                        <p className={`text-base font-bold font-mono ${
                          margenTotal == null ? 'text-gray-500'
                            : margenTotal >= 0.25 ? 'text-green-700'
                            : margenTotal >= 0 ? 'text-amber-700' : 'text-red-600'
                        }`}>
                          {margenTotal != null ? `${(margenTotal * 100).toFixed(1)}%` : '—'}
                        </p>
                        <p className="text-[10px] text-gray-500">ganancia ${(total - landedTotal).toFixed(2)}</p>
                      </div>
                    </div>

                    {!esExpress && costo.faltaTarifa && (
                      <p role="alert" className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">
                        Falta la tarifa ₹/kg del reenvío por kilo: anotala arriba o en Configuración. Así no se puede guardar.
                      </p>
                    )}

                    {/* La otra ruta, al mismo precio: cuánto se ganaría si viajara por ella. Es la
                        respuesta a "cuál me conviene para este pedido". El precio no cambia solo. */}
                    {!esExpress && costo.alternativa && !costo.faltaTarifa && (() => {
                      const alt = costo.alternativa
                      const altLanded = cart.length === costo.lineas.length ? alt.landedUsd : null
                      const ganancia = altLanded != null ? total - altLanded : null
                      const dif = ganancia != null ? ganancia - (total - landedTotal) : null
                      return (
                        <p className="text-[11px] text-gray-600">
                          {alt.reenvio === 'por_kilo' ? `Por kilo (₹${alt.tarifaKgInr}/kg)` : 'Por Shoppre'}, al mismo precio:
                          landed ${alt.landedUsd.toFixed(2)}
                          {ganancia != null && total > 0 && <>, ganancia ${ganancia.toFixed(2)} ({((ganancia / total) * 100).toFixed(1)}%)</>}
                          {dif != null && Math.abs(dif) >= 0.005 && (
                            <span className={dif > 0 ? 'text-green-700' : 'text-red-600'}> ({dif > 0 ? '+' : '−'}${Math.abs(dif).toFixed(2)})</span>
                          )}
                        </p>
                      )
                    })()}

                    {costo.express && (
                      <div className={`rounded-lg border px-3 py-2.5 ${costo.express.excede ? 'border-red-300 bg-red-50' : 'border-green-300 bg-green-50'}`}>
                        {costo.express.porUsa ? (
                          <p className="text-sm font-semibold text-green-800">
                            Por USA (DDP): sin tope · paquete ${costo.express.paqueteUsd.toFixed(2)}
                          </p>
                        ) : (<>
                        <div className="flex items-baseline justify-between gap-2">
                          <p className={`text-sm font-semibold ${costo.express.excede ? 'text-red-800' : 'text-green-800'}`}>
                            {costo.express.excede
                              ? `Te pasaste $${(-costo.express.holguraUsd).toFixed(2)} del tope`
                              : `Entra. Te quedan $${costo.express.holguraUsd.toFixed(2)}`}
                          </p>
                          <span className="text-[11px] font-mono text-gray-600">
                            ${costo.express.productosUsd.toFixed(2)} de ${costo.express.topeUsd.toFixed(2)} en productos
                          </span>
                        </div>
                        <div className="mt-1.5 h-2 rounded-full bg-white overflow-hidden border border-gray-200">
                          <div
                            className={`h-full ${costo.express.excede ? 'bg-red-500' : 'bg-green-500'}`}
                            style={{ width: `${Math.min(100, (costo.express.productosUsd / costo.express.topeUsd) * 100)}%` }}
                          />
                        </div>
                        </>)}
                        <p className="text-[11px] text-gray-600 mt-1.5">
                          {costo.express.enCaja && <>Caja con todo: {costo.express.paqueteKg.toFixed(2)} kg · </>}
                          Flete ${costo.express.fleteUsd.toFixed(2)} por {costo.express.chargeableKg.toFixed(2)} kg cobrables
                          {costo.express.ataVolumen && ' (manda el volumen)'}
                          {!costo.express.excede && !costo.express.porUsa && <> · entran ${costo.express.productoQueEntraUsd.toFixed(2)} más en productos
                            {costo.express.kgHastaProximoEscalon != null && <> ({costo.express.kgHastaProximoEscalon.toFixed(2)} kg en este escalón)</>}</>}
                          {' '}· margen express {(costo.express.margen * 100).toFixed(0)}%
                        </p>
                        {costo.express.motivo && (
                          <p className="text-[11px] text-red-800 mt-1">Así no se puede confirmar: {costo.express.motivo}</p>
                        )}
                      </div>
                    )}

                    {costo.sinPeso > 0 && (
                      <p className="text-[11px] bg-amber-50 border border-amber-200 text-amber-900 rounded-lg px-2.5 py-2">
                        <span className="font-semibold">{costo.sinPeso} pieza{costo.sinPeso === 1 ? '' : 's'} sin peso.</span>{' '}
                        No entran al costo: el landed real va a ser mayor que el que ves.
                        {isEditing
                          ? ' Cargá las medidas desde la ficha del presupuesto.'
                          : ' Guardá y cargá las medidas desde su ficha, de a un ensamble.'}
                      </p>
                    )}

                    {(isPropio || esExpress) && costo.sinMedidas > 0 && (
                      <p className="text-[11px] bg-amber-50 border border-amber-200 text-amber-900 rounded-lg px-2.5 py-2">
                        <span className="font-semibold">{costo.sinMedidas} pieza{costo.sinMedidas === 1 ? '' : 's'} sin medidas.</span>{' '}
                        {esExpress
                          ? 'No suman volumétrico: si el paquete es voluminoso, el flete real va a ser mayor.'
                          : 'No suman volumen: el espacio real va a ser mayor que el que ves.'}
                      </p>
                    )}

                    {desalineadas.length > 0 && (
                      <button
                        type="button"
                        onClick={aplicarSugeridos}
                        className="w-full text-xs border border-brand-200 text-brand-700 bg-brand-50 rounded-lg px-3 py-2 hover:bg-brand-100 transition-colors"
                      >
                        Aplicar precios sugeridos a {desalineadas.length}{' '}
                        {desalineadas.length === 1 ? 'línea' : 'líneas'} (margen sobre el landed)
                      </button>
                    )}
                  </div>
                )}

                {/* Cobertura: para stock propio la pregunta no es "qué le llevo al cliente"
                    sino "a cuántas motos le sirve lo que ya cargué". Evita entrar moto por
                    moto para descubrir que la 160 ya quedó medio cubierta desde la 250. */}
                {isPropio && coverage.length > 0 && (
                  <div className="mt-4 pt-3 border-t border-gray-100">
                    <div className="flex items-baseline justify-between mb-2">
                      <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                        Cobertura por moto
                      </h3>
                      <span className="text-[11px] text-gray-500">
                        {coverage.length} moto{coverage.length === 1 ? '' : 's'}
                      </span>
                    </div>
                    <div className="space-y-1">
                      {coverage.map(c => (
                        <div key={c.model} className="flex items-center gap-2 text-xs">
                          <span
                            className={`w-40 shrink-0 truncate ${
                              c.model === currentModel ? 'font-semibold text-gray-900' : 'text-gray-600'
                            }`}
                            title={c.model}
                          >
                            {shortModel(c.model)}
                          </span>
                          <span className="flex-1 h-1.5 bg-gray-100 rounded-full overflow-hidden">
                            <span
                              className={`block h-full rounded-full ${
                                c.model === currentModel ? 'bg-brand-500' : 'bg-brand-200'
                              }`}
                              style={{ width: `${maxCoverage ? (c.lines / maxCoverage) * 100 : 0}%` }}
                            />
                          </span>
                          <span
                            className="w-24 shrink-0 text-right font-mono text-gray-500"
                            title={`${c.shared} de estas ${c.lines} sirven además para otra moto`}
                          >
                            {c.lines} · {c.units} u
                          </span>
                        </div>
                      ))}
                    </div>
                    <p className="mt-2 text-[11px] text-gray-500 leading-snug">
                      Cada pieza cuenta en todas las motos que cubre (líneas · unidades).
                      Lo que armaste para una moto ya deja parte de las otras resuelto.
                    </p>
                  </div>
                )}
              </>
            )}
          </div>

          {/* Client info */}
          <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-5 space-y-4">
            <h2 className="font-semibold text-gray-900">{isPropio ? 'Referencia' : 'Datos del cliente'}</h2>

            {isPropio ? (
              <div className="space-y-3">
                {selectorVia}
                <div>
                <label htmlFor="pb-referencia" className="block text-sm font-medium text-gray-700 mb-1">
                  Etiqueta / referencia <span className="text-red-600">*</span>
                </label>
                <input
                  id="pb-referencia"
                  type="text"
                  value={clientName}
                  onChange={e => setClientName(e.target.value)}
                  placeholder="Ej: Stock reventa julio"
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500"
                  required
                />
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                {selectorVia}
                <div>
                  <label htmlFor="pb-cliente" className="block text-sm font-medium text-gray-700 mb-1">
                    Cliente <span className="text-red-600">*</span>
                  </label>
                  <input
                    id="pb-cliente"
                    type="text"
                    list="clientes-lista"
                    value={clienteTexto}
                    onChange={e => setClienteTexto(e.target.value)}
                    disabled={clienteFijo}
                    placeholder="Buscá por nombre o teléfono, o escribí uno nuevo"
                    autoComplete="off"
                    className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500 disabled:bg-gray-50 disabled:text-gray-500"
                    required
                  />
                  <datalist id="clientes-lista">
                    {clientes.map(c => (
                      <option key={c.id} value={c.nombre}>{c.telefono ?? ''}</option>
                    ))}
                  </datalist>
                  {clienteFijo && (
                    <p className="text-[11px] text-gray-500 mt-1">El pedido ya está confirmado: el cliente no se cambia.</p>
                  )}
                  {clienteId === '__new__' && (
                    <p className="text-[11px] text-amber-700 mt-1">No hay un cliente con ese nombre: se crea uno nuevo al guardar.</p>
                  )}
                </div>
                {clienteId === '__new__' && (
                  <input
                    value={nuevoTelefono}
                    onChange={e => setNuevoTelefono(e.target.value)}
                    type="tel"
                    aria-label="Teléfono del cliente nuevo (obligatorio)"
                    placeholder="Teléfono del cliente nuevo *"
                    className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500"
                  />
                )}
              </div>
            )}

            <label className="block">
              <span className="block text-sm font-medium text-gray-700 mb-1">Notas</span>
              <textarea
                value={notas}
                onChange={e => setNotas(e.target.value)}
                placeholder="Observaciones..."
                rows={2}
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500"
              />
            </label>

            {nlsEnCarrito.length > 0 && (
              <p className="text-[11px] bg-red-50 border border-red-200 text-red-900 rounded-lg px-2.5 py-2 mb-2">
                <span className="font-semibold">
                  {nlsEnCarrito.length === 1 ? 'Una pieza descontinuada' : `${nlsEnCarrito.length} piezas descontinuadas`} en el presupuesto.
                </span>{' '}
                Bajaj dejó de fabricar{nlsEnCarrito.length === 1 ? 'la' : 'las'} después de que se cotizó, así que ya no
                {nlsEnCarrito.length === 1 ? ' la consigue' : ' las consigue'} ningún proveedor.
                Sacá{nlsEnCarrito.length === 1 ? 'la' : 'las'} para poder guardar:{' '}
                <span className="font-medium">{nlsEnCarrito.map(c => c.bajajCode ?? c.nameEs).join(', ')}</span>
              </p>
            )}

            {errorGuardado && (
              <p role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                {errorGuardado}
              </p>
            )}

            <button
              type="submit"
              disabled={!clienteValid || cart.length === 0 || nlsEnCarrito.length > 0 || submitting || esperandoExpress || faltaTarifaKg}
              className="w-full bg-brand-600 text-white px-4 py-2.5 rounded-lg text-sm font-medium hover:bg-brand-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              {submitting ? 'Guardando...' : esperandoExpress ? 'Calculando precios express…' : isEditing ? 'Guardar cambios' : isPropio ? 'Guardar stock' : 'Guardar presupuesto'}
            </button>
          </div>
        </div>
      </div>
    </form>
  )
}
