// ─────────────────────────────────────────────────────────────────────────────
// Chequeo de la aritmética de calcEnvio: una caja, un proveedor.
//
// Corre SIN base de datos, a propósito: lo que se verifica es el modelo de costo, no los
// datos. Existe porque el reparto de cargos dejó de ser "todo sobre todo" — el seguro y el
// processing son de Shoppre y solo los paga una caja que pase por Shoppre, el total del
// tramo solo lo pagan las piezas de la caja que lo facturó, y la comisión solo la caja del
// giro. Eso es fácil de romper en silencio: el total sigue dando parecido y lo que se
// desarma es el landed POR PIEZA, que es justo el número con el que se decide a quién
// comprarle.
//
// Se modelan las DOS cajas viajando en paralelo (una de Shoppre y una de Garuda), que es
// como se opera de verdad, para poder afirmar lo que más importa: que la de Garuda no
// paga nada de Shoppre y que la de Shoppre no paga nada de Garuda.
//
//   pnpm check:costeo
// ─────────────────────────────────────────────────────────────────────────────

import { calcEnvio, calcLanded, calcPrecioBcv, cobrableConBanda, type ConfigMap, type EnvioItemInput, type ProveedorEnvio } from '../lib/calc'
import { telefonoIntl } from '../lib/utils'
import { mensajeEstado, VERSIONES_VENEZUELA } from '../lib/mensajes-cliente'
import { avisoDeCambio } from '../lib/aviso-tracking'
import {
  compararCompra, MONTOS_VACIOS,
  type MontosProveedor, type PiezaCompra, type ProveedorOpcion,
} from '../lib/comparar-compra'
import { parseListaSkus } from '../lib/lista-skus'
import { cotizarTramoAereo, capacidadCajaKg, CARRIER_EXPRESS_VE } from '../lib/shipping-rates'
import { calcExpress, esLineaAvanzada, motivoExpressNoAprobable, reenvioDelPresupuesto, motivoViaFija, motivoViaNoCoincide, plazoExpress, topeDeCaja, viaDe } from '../lib/express'
import { nextStatus, normalizeToRoute, routeFor, routeStages } from '../lib/shipping-status'
import { isModoApp, llevaPedidos } from '../lib/modo'
import { repartirEnCentavos } from '../lib/reparto-compra'
import { financiamientoEnvio } from '../lib/financiamiento-envio'
import { estadoFlete, excedeFacturado, porSalirDeCaja, resumenFletes } from '../lib/flete-real'
import { motivoNoEliminable, type PedidoBorrable } from '../lib/pedido-eliminable'
import { entregable, estadoLista, etapaVisible } from '../lib/pedido-lista'
import { motivoProveedorEnUso } from '../lib/proveedor-en-uso'
import { motivoProductoEnUso } from '../lib/producto-en-uso'
import { motivoMovStockInvalido, MOTIVOS_STOCK, MOTIVO_STOCK_LABEL, SIGNO_MOTIVO } from '../lib/stock'
import { compatibleModelsFrom } from '../lib/modelo'
import { fisicoPorUnidad, pesoPorPieza } from '../lib/medido'
import { realDeCobro, resumenCobro } from '../lib/cobro-bcv'
import { construirResolver, piezasDeLinea } from '../lib/stock-piezas'
import { resolverLectura } from '../lib/conteo'
import { destinoDeUnidades, esperadoDeRecepcion, estadoFila, pendienteDeLinea, planCierre, progresoRecepcion, puedeCerrar, repartirConteo, transicionManualPermitida, type FilaRecepcion, type LineaCaja } from '../lib/recepcion'
import { leerEtiqueta, normUbicacion, type Lectura } from '../lib/qr-bajaj'
import { difConteo, motivoNoCierraConteo, pideNota, planCierreConteo, sugerirConteo } from '../lib/conteo-inventario'
import { cuentaDeMetodo, datosBs, leerCobroBs } from '../lib/cuentas'
import { convertir, usdPorBsAlConvertir, usdPorBsEnCuenta } from '../lib/conversion'
import { costoDeLinea, costoDePiezas, costoStockActual, cuantoSumar, juegosEnDeposito, motivoNoServible, motivoNoVendible, precioVentaDeposito, resumenVenta } from '../lib/venta-stock'
import { agruparPorEnsamble, ensamblesDePieza, margenAPrecioDeHoy, SE_PIERDE } from '../lib/inventario-vista'
import { margenDePedido, mesDe, resultadoPorMes, type LineaMargen, type MargenPedido } from '../lib/margen'
import { cierreDe, embudo, estadoValidez, escalonDelPresupuesto, motivoNoAprobable, validezDias } from '../lib/validez'
import { describirOps, estadoLinea, permisoDeLinea, motivoEdicionSinCliente, planEdicion, repartirSobrante, type LineaActual, type LineaNueva } from '../lib/pedido-edicion'
import { devolucionSugerida, motivoDevolucionInvalida, motivoNoCancelable, resumenCancelacion } from '../lib/pedido-cancelacion'
import {
  bloqueaCompra, bloqueaEntrega, cerradosPorEdicion, dentroDePlazo, etiquetaPieza, motivoResolucionInvalida, origenPara, perdidaSugerida, planReembolso,
  resolucionesPara, tiposPara, sinEnviarDe, lineaNoViene, textoSinEnviar, admitePieza, tiposParaPropio, perdidaTrasDevolucion, planNoVino, planReembolsoPieza, type Resolucion,
} from '../lib/incidencias'
import { debeSaldo, motivoNoEntregable, saldoReal, seEntregaDesdeElPedido, situacionDeCobro } from '../lib/saldo-entrega'
import { diasSinMoverse, rutaTiempoDeEnvio, tiempoDeCompraA, tiemposPorRuta, tiemposPorTramo } from '../lib/etapas'
import { leerDevolucion } from '../lib/devolucion'
import { costoTablaPorKiloInr, kgFacturadosPorKilo, leerRutaPresupuesto, parsearTablaPorKilo, motivoReenvioFijo, motivoReenvioNoCoincide, motivoRutaCajaFija, motivoDestinoRutaCaja, parsearRutaCaja, reenvioDelPresupuestoNormal, reenvioPorDefecto, tarifaEquilibrioKgInr, tarifaKgReferencia } from '../lib/reenvio'
import { compraTrasMover, motivoNoMueve, motivoNoMueveSinEnviar, type CajaParaMover } from '../lib/mover-caja'
import { avanzaSinEstar, motivoNoDespacha, planSeparar, repartirSinStock, tokensSku } from '../lib/sin-stock'
import { leerTrackingsTramo, MAX_TRACKINGS_POR_TRAMO } from '../lib/tracking'
import { esCodigoOneway, estadoOneway, fechaOneway, leerDetalle, leerLista } from '../lib/oneway'
import { cajasQueSeFacturan, leerCajasEtapa, medidasDeCajas, resumenCajas, type CampoCaja } from '../lib/cajas-envio'
import { buscarCouriers, claveEvento, claveNumero, courierDeFila, cuerpoRegistro, datosDeTracking, ENV_API_KEY, esEstadoFinal, fechaEvento, estadoDeT123, novedadDeTracking, fechaCourier, listaDeCouriers, mensajeErrorGeneral, numeroParaTrack123, resolverCourier, errorDeFila } from '../lib/track123'
import { brechaSaltoSeguro, calcPrecioCanal, mlTipoDefault } from '../lib/canales-precio'
import { cuerpoYaIncluyePie, generarBorradorFicha, hashContenidoPublicacion, renderDescripcionCanal, TITULO_MAX_CHARS } from '../lib/plantilla-publicacion'
import { evaluarSyncCanal, resumirColaCanal, type PublicacionParaSync } from '../lib/reconciliar-publicaciones'
import { avisoDesfasePublicaciones } from '../lib/aviso-publicaciones'
import { leerFichaVentaIA } from '../lib/ficha-venta-ia'
import {
  analizarComisionRealMl,
  construirPayloadActualizarItemMl,
  construirPayloadCrearItemMl,
  esErrorTituloInmutableMl,
  formatearErrorMl,
  sanitizarTextoPlanoMl,
} from '../lib/mercadolibre-payload'
import {
  analizarCodigoSku,
  esCodigoBajajOem,
  inferirTipoProducto,
  marcaDefaultPorTipo,
  resolverTipoProducto,
} from '../lib/tipo-producto'
import {
  calcularEstadoDespuesResultadoFb,
  etiquetasParaFb,
  extraerExternalIdFacebook,
  filtrarAccionPorModoFb,
  limpiarTextoParaFb,
  normalizarUrlItemFacebook,
  ordenarTareasFb,
  urlEdicionFacebook,
  validarResultadoWorkerFb,
} from '../lib/facebook-worker'
import { esMetodoPagoValido, METODOS_PAGO_EGRESO, METODOS_PAGO_INGRESO } from '../lib/pagos'
import { fichaVentaPrompt, compraEnvioPrompt } from '../lib/prompts'
import {
  conciliarCompra,
  construirPendientesPrompt,
  parseCompraIa,
  resumirFaltantesTrasSeleccion,
  type LineaParaCompra,
} from '../lib/compra-ia'
import {
  coincideNombre,
  formatearEtiquetas,
  necesitaTraduccionEnsamble,
  necesitaTraduccionPieza,
  nombreCliente,
  nombreEnsambleCliente,
  nombreEnsambleInterno,
  nombreInterno,
  parseEtiquetas,
  tieneTraduccionEnsamble,
  tieneTraduccionPieza,
} from '../lib/nombres'
import { chequearTraduccion, MAX_NOMBRE_TRADUCIDO, parseTraducciones } from '../lib/traducciones-parse'

const cfg: ConfigMap = {
  inr_usd_rate: '94.95',
  miami_caracas_per_ft3: '35',
  shoppre_insurance_pct: '0.03',
  shoppre_processing_inr: '500',
  air_volumetric_divisor: '5000',
  shoppre_member: 'false',
  shoppre_carrier: 'ShipGlobal USA - Duty Free',
  reference_weight_kg: '11',
}

const GARUDA = 3
const OEMSHIP = 6

// ── Caja de Garuda: despacha él por India Post, precio por pieza en USD ──────
const itemsGaruda: EnvioItemInput[] = [
  { pedidoId: 1, productId: 101, name: 'Garuda A', weightGrams: 1200, dimL: 20, dimA: 15, dimH: 10, 
    priceInr: null, priceUsd: 30, quantity: 2, origen: 'india', inbound: 'cotizado', supplierId: GARUDA },
  { pedidoId: 1, productId: 102, name: 'Garuda B', weightGrams: 800, dimL: 12, dimA: 10, dimH: 8, 
    priceInr: null, priceUsd: 45, quantity: 1, origen: 'india', inbound: 'cotizado', supplierId: GARUDA },
]

// ── Caja de Shoppre: 99rpm/Oemship, tabla escalón sobre el peso de la caja ──
const itemsShoppre: EnvioItemInput[] = [
  { pedidoId: 2, productId: 201, name: 'Shoppre A', weightGrams: 2000, dimL: 25, dimA: 20, dimH: 15, 
    priceInr: 4000, quantity: 1, origen: 'india', inbound: 'shoppre', supplierId: OEMSHIP },
  { pedidoId: 2, productId: 202, name: 'Shoppre B', weightGrams: 3500, dimL: 30, dimA: 22, dimH: 18, 
    priceInr: 9500, quantity: 1, origen: 'india', inbound: 'shoppre', supplierId: OEMSHIP },
]

// El total DDP y las comisiones son montos anotados, no reglas: es lo que facturó Garuda,
// lo que cobró mi banco por emitir el giro y lo que le descontaron a él al acreditarlo.
const TRAMO_GARUDA = 180
const COMISION_SALIENTE = 30.7
const COMISION_ENTRANTE = 12.5
const COMISION_GARUDA = COMISION_SALIENTE + COMISION_ENTRANTE

const provGaruda: ProveedorEnvio = {
  supplierId: GARUDA,
  nombre: 'Garuda Impex',
  tramoUsd: TRAMO_GARUDA,
  comisionSalienteUsd: COMISION_SALIENTE,
  comisionEntranteUsd: COMISION_ENTRANTE,
}
const provOemship: ProveedorEnvio = { supplierId: OEMSHIP, nombre: 'Oemship' }

const g = calcEnvio(itemsGaruda, cfg, { proveedor: provGaruda })
const sh = calcEnvio(itemsShoppre, cfg, { proveedor: provOemship })

const usd = (n: number) => `$${n.toFixed(4)}`
let fallos = 0
function check(nombre: string, real: number, esperado: number, tol = 1e-6) {
  const ok = Math.abs(real - esperado) < tol
  if (!ok) fallos++
  console.log(`  ${ok ? '✓' : '✗'} ${nombre.padEnd(52)} ${usd(real).padStart(12)}  esperado ${usd(esperado)}`)
}

const garudaMerc = 30 * 2 + 45            // 105
const shoppreMerc = (4000 + 9500) / 94.95

// ── Caja de Garuda ───────────────────────────────────────────────────────────
console.log('\nCAJA DE GARUDA  (despacha él · DDP)')
console.log(`  tramo: ${g.tramo?.leg.items} piezas · ${g.tramo?.leg.chargeableKg.toFixed(3)} kg · ${usd(g.tramo?.costUsd ?? 0)}`)
check('mercancía', g.productCostUsd, garudaMerc)
check('no toca la tabla escalón de Shoppre', g.air.costUsd, 0)
check('tramo = el total que facturó', g.tramo!.costUsd, TRAMO_GARUDA)
check('el tramo se reparte entre sus piezas', g.lines.reduce((s, l) => s + l.airUsd, 0), TRAMO_GARUDA)
// Lo importante del DDP: ya pagó los impuestos de salida y no le declara nada a Shoppre.
check('sin seguro de Shoppre', g.insuranceUsd, 0)
check('sin processing de Shoppre', g.processingUsd, 0)
check('marítimo = ft³ × 35', g.maritimeUsd, g.volumeFt3 * 35)
check('giro = mercancía + tramo', g.giro!.montoUsd, garudaMerc + TRAMO_GARUDA)
check('comisión = las dos puntas, sin recalcular', g.comisionUsd, COMISION_GARUDA)
check('saliente = lo que cobró mi banco', g.giro!.comisionSalienteUsd, COMISION_SALIENTE)
check('entrante = lo que le descontaron a él', g.giro!.comisionEntranteUsd, COMISION_ENTRANTE)
check('costo real del giro = facturado + las dos', g.giro!.costoTotalUsd,
  garudaMerc + TRAMO_GARUDA + COMISION_GARUDA)
check('comisión repartida entre sus piezas', g.lines.reduce((s, l) => s + l.comisionUsd, 0), COMISION_GARUDA)
check('landed = producto + tramo + marítimo + comisión',
  g.landedUsd, garudaMerc + TRAMO_GARUDA + g.maritimeUsd + COMISION_GARUDA)
check('Σ landed por línea = landed total', g.lines.reduce((s, l) => s + l.landedUsd, 0), g.landedUsd)

// ── Caja de Shoppre ──────────────────────────────────────────────────────────
console.log('\nCAJA DE SHOPPRE  (tabla escalón de ShipGlobal)')
console.log(`  aéreo: ${sh.air.items} piezas · ${sh.air.chargeableKg.toFixed(3)} kg cobrables · ${usd(sh.air.costUsd)}`)
check('peso cobrable = solo sus piezas (2.0 + 3.5)', sh.air.chargeableKg, 5.5)
check('sin tramo cotizado', sh.tramo == null ? 0 : 1, 0)
check('seguro 3% sobre su mercancía', sh.insuranceUsd, shoppreMerc * 0.03)
check('processing (500 INR)', sh.processingUsd, 500 / 94.95)
check('sin comisión anotada, no se inventa ninguna', sh.comisionUsd, 0)
check('el giro existe igual, para poder anotarla', sh.giro == null ? 0 : 1, 1)
check('giro = su mercancía (Shoppre factura aparte)', sh.giro!.montoUsd, shoppreMerc)
check('Σ landed por línea = landed total', sh.lines.reduce((s, l) => s + l.landedUsd, 0), sh.landedUsd)

// ── Lo que las dos cajas NO se comparten ────────────────────────────────────
console.log('\nAISLAMIENTO ENTRE CAJAS')
check('el tramo de Garuda no aparece en la caja de Shoppre', sh.airUsd, sh.air.costUsd)
check('el seguro de Shoppre no aparece en la de Garuda', g.insuranceUsd + g.processingUsd, 0)
check('la comisión de Garuda no toca a Shoppre', sh.lines.reduce((s, l) => s + l.comisionUsd, 0), 0)

// ── El flete facturado pisa al estimado de tabla ────────────────────────────
// Mismo principio que `medidas` con el peso: una vez que se sabe lo que cobró el
// transportista de verdad, ese número reemplaza al estimado en el landed — pero el estimado
// queda disponible aparte (airCalculadoUsd/maritimeCalculadoUsd) para seguir comparando
// contra la factura, que es lo que usa el panel de /envios/[id].
console.log('\nFLETE FACTURADO PISA AL ESTIMADO')
const shAereoFacturado = calcEnvio(itemsShoppre, cfg, {
  proveedor: provOemship,
  fleteFacturado: { aereoUsd: sh.air.costUsd + 15 },
})
check('el facturado reemplaza al estimado del tramo Shoppre', shAereoFacturado.air.costUsd, sh.air.costUsd + 15)
check('el estimado original queda aparte, sin pisar', shAereoFacturado.airCalculadoUsd, sh.air.costUsd)
check('se repartió entre las piezas', shAereoFacturado.lines.reduce((s, l) => s + l.airUsd, 0), shAereoFacturado.air.costUsd)
check('Σ landed por línea sigue = landed total', shAereoFacturado.lines.reduce((s, l) => s + l.landedUsd, 0), shAereoFacturado.landedUsd)
// La factura de Shoppre trae el processing adentro: con ella cargada no se suma otra vez.
check('con la factura de Shoppre el processing no se suma encima', shAereoFacturado.processingUsd, 0)
check('el landed total subió el flete y bajó el processing que la factura ya incluye',
  shAereoFacturado.landedUsd, sh.landedUsd + 15 - sh.processingUsd)

const shMarFacturado = calcEnvio(itemsShoppre, cfg, {
  proveedor: provOemship,
  fleteFacturado: { maritimoUsd: sh.maritimeUsd + 22 },
})
check('el facturado reemplaza al estimado marítimo', shMarFacturado.maritimeUsd, sh.maritimeUsd + 22)
check('el estimado marítimo original queda aparte', shMarFacturado.maritimeCalculadoUsd, sh.maritimeUsd)
check('Σ landed por línea sigue = landed total (marítimo)', shMarFacturado.lines.reduce((s, l) => s + l.landedUsd, 0), shMarFacturado.landedUsd)
check('el landed total subió lo mismo que el flete marítimo', shMarFacturado.landedUsd, sh.landedUsd + 22)

// Una caja 100% Garuda no tiene líneas Shoppre: un "flete aéreo facturado" cargado ahí por
// error no debe inventarle costo a la caja entera — no hay a quién repartírselo.
const gConFacturadoDeMas = calcEnvio(itemsGaruda, cfg, {
  proveedor: provGaruda,
  fleteFacturado: { aereoUsd: 999 },
})
check('sin líneas Shoppre, el facturado aéreo no se aplica', gConFacturadoDeMas.air.costUsd, 0)
check('y el landed de Garuda no se mueve', gConFacturadoDeMas.landedUsd, g.landedUsd)

// ── Cargada en cero es un DATO; sin cargar es una ausencia ──────────────────
// Las dos suman 0 al landed, pero solo una significa "ya lo verifiqué". La pantalla
// necesita distinguirlas para no dar por cerrada una caja a la que le falta un número.
console.log('\nCERO EXPLÍCITO vs SIN CARGAR')
const sinNada = calcEnvio(itemsGaruda, cfg, {
  proveedor: { supplierId: GARUDA, nombre: 'Garuda Impex' },
})
check('sin el total del tramo, se marca faltaCosto', sinNada.tramo!.faltaCosto ? 1 : 0, 1)
check('sin comisión anotada, no se inventa ninguna', sinNada.comisionUsd, 0)
check('sin cargar NO queda marcada como cargada', sinNada.giro!.cargada ? 1 : 0, 0)

const enCero = calcEnvio(itemsGaruda, cfg, {
  proveedor: {
    supplierId: GARUDA, nombre: 'Garuda Impex', tramoUsd: TRAMO_GARUDA,
    comisionSalienteUsd: 0, comisionEntranteUsd: 0,
  },
})
check('cargada en 0 queda marcada como cargada', enCero.giro!.cargada ? 1 : 0, 1)

// Media comisión no es una comisión: mientras falte una punta el giro NO está costeado,
// aunque la otra ya sume al landed. Es la distinción que evita dar por cerrada una caja
// a la que le falta un número — que es exactamente lo que hacía la columna única.
const soloSaliente = calcEnvio(itemsGaruda, cfg, {
  proveedor: {
    supplierId: GARUDA, nombre: 'Garuda Impex', tramoUsd: TRAMO_GARUDA,
    comisionSalienteUsd: COMISION_SALIENTE,
  },
})
check('con una sola punta, el giro no está cargado', soloSaliente.giro!.cargada ? 1 : 0, 0)
check('pero la punta que sí está entra al landed', soloSaliente.comisionUsd, COMISION_SALIENTE)

// ─────────────────────────────────────────────────────────────────────────────
// Comparar la misma lista entre proveedores (/simular → "a quién le compro")
//
// Lo que se verifica acá no son totales sino el TOPE: el número que la pantalla existe
// para dar, porque cuando uno compara todavía no tiene la cotización de flete del
// proveedor. El tope se calcula restándole el tramo al landed, y esa resta solo es válida
// mientras nada más dependa del tramo. Si algún día el seguro o el processing pasaran a
// mirarlo, el tope seguiría saliendo un número plausible y estaría mal — que es
// exactamente el tipo de error que este script existe para atrapar.
// ─────────────────────────────────────────────────────────────────────────────
console.log('\nCOMPARAR LA MISMA LISTA ENTRE PROVEEDORES')

const piezas: PiezaCompra[] = [
  { productId: 101, sku: 'JR161036', nombre: 'Pastilla', qty: 2,
    weightGrams: 340, dimL: 18, dimA: 6, dimH: 4,  priceInr: 900 },
  { productId: 102, sku: 'JS121064', nombre: 'Retén', qty: 4,
    weightGrams: 60, dimL: 8, dimA: 8, dimH: 2,  priceInr: 250 },
]

const proveedores: ProveedorOpcion[] = [
  { id: null, nombre: '99rpm (precio base)', origen: 'india', inbound: 'shoppre' },
  { id: GARUDA, nombre: 'Garuda Impex', origen: 'india', inbound: 'cotizado' },
  { id: OEMSHIP, nombre: 'Oemship', origen: 'india', inbound: 'shoppre' },
]

// Garuda cotiza las dos piezas; Oemship solo una — y esa cobertura parcial es justamente
// lo que hace ver barato a quien casi no cotiza.
const precios = [
  { supplierId: GARUDA, productId: 101, priceUsd: 8, isLanded: false, moq: null },
  { supplierId: GARUDA, productId: 102, priceUsd: 2, isLanded: false, moq: 10 },
  { supplierId: OEMSHIP, productId: 101, priceUsd: 7.5, isLanded: false, moq: null },
]

const cmp = (
  montos: Record<string, Partial<MontosProveedor>>,
  aplicarMoq = true,
) => compararCompra(
  piezas,
  proveedores,
  precios,
  cfg,
  Object.fromEntries(Object.entries(montos).map(([k, v]) => [k, { ...MONTOS_VACIOS, ...v }])),
  { aplicarMoq, referenciaId: null },
)

const base = cmp({})
const garuda = base.opciones.find(o => o.supplierId === GARUDA)!
const oemship = base.opciones.find(o => o.supplierId === OEMSHIP)!
const ref = base.referencia!

console.log(`  referencia (99rpm): ${usd(ref.landedUsd)} · Garuda sin flete: ${usd(garuda.landedSinTramoUsd)}`)
check('la referencia es 99rpm', ref.supplierId == null ? 1 : 0, 1)
check('Garuda cotiza las 2 piezas', garuda.cotizadas, 2)
check('Oemship cotiza 1 y la otra cae al precio base', oemship.cotizadas, 1)
check('Oemship deja 1 pieza sin cotizar', oemship.noCotizadas.length, 1)
// 99rpm es la base: su cobertura es completa por definición y no tiene huecos que
// avisar. Contárselos ponía "no cotiza 22 de 22, esas entran al precio base de 99rpm"
// en la tarjeta de 99rpm, que es donde el aviso no significa nada.
check('99rpm cubre todo: no tiene piezas sin cotizar', ref.noCotizadas.length, 0)
check('y cuenta como cotizadas las 2', ref.cotizadas, 2)
check('Garuda no paga seguro de Shoppre', garuda.b.insuranceUsd, 0)
check('Garuda no paga processing de Shoppre', garuda.b.processingUsd, 0)
check('99rpm sí paga processing', ref.b.processingUsd, 500 / 94.95)
check('el marítimo lo pagan las dos igual', garuda.b.maritimeUsd > 0 ? 1 : 0, 1)

// El MOQ sube la CANTIDAD, nunca el precio unitario: 4 pedidas contra un mínimo de 10.
check('el MOQ de Garuda obliga a 6 unidades de más', garuda.unidadesExtra, 6)
check('sin aplicar MOQ no sobra ninguna', cmp({}, false).opciones.find(o => o.supplierId === GARUDA)!.unidadesExtra, 0)

// EL TOPE. Cargándole exactamente ese flete, Garuda tiene que empatar con la referencia.
const tope = garuda.tramoTopeUsd!
const enElTope = cmp({ [String(GARUDA)]: { tramoUsd: tope } })
  .opciones.find(o => o.supplierId === GARUDA)!
check('con el tope cargado, empata con la referencia', enElTope.landedUsd, ref.landedUsd)
check('en el tope el ahorro es exactamente 0', enElTope.ahorroUsd, 0)

// Un dólar por encima del tope y pierde: el signo del ahorro es lo que se lee en pantalla.
const pasado = cmp({ [String(GARUDA)]: { tramoUsd: tope + 1 } })
  .opciones.find(o => o.supplierId === GARUDA)!
check('un dólar más de flete y pierde por un dólar', pasado.ahorroUsd, -1)

// Las comisiones del giro entran al landed tal cual, así que BAJAN el tope en la misma
// medida: es plata que sale de la misma compra. Las DOS puntas, no solo la que se ve en el
// estado de cuenta — la entrante es igual de real y se descubre después, que es justamente
// cuando el tope ya no sirve porque la compra está hecha.
const conComision = cmp({ [String(GARUDA)]: { comisionSalienteUsd: 8, comisionEntranteUsd: 4 } })
  .opciones.find(o => o.supplierId === GARUDA)!
check('las dos comisiones bajan el tope 1 a 1', conComision.tramoTopeUsd!, tope - 12)
const soloUna = cmp({ [String(GARUDA)]: { comisionSalienteUsd: 8 } })
  .opciones.find(o => o.supplierId === GARUDA)!
check('anotar solo la saliente no inventa la entrante', soloUna.tramoTopeUsd!, tope - 8)
check('99rpm no lleva giro (no hay a quién girarle)', ref.b.giro == null ? 0 : 1, 0)

// ── El tope por caja del transportista ──────────────────────────────────────
// La tabla de ShipGlobal termina en 22 kg porque ESE es el tope por caja, no porque al
// scraper se le haya cortado. Durante mucho tiempo el lookup saturaba en el último escalón,
// así que 24 kg pagaban lo mismo que 22 y 44 kg también: un error que no tiene techo y que
// además empuja para el lado peligroso, porque el aéreo se abarata al juntar kilos y el
// simulador terminaba premiando amontonar en una caja que no se puede despachar.
console.log('\nTOPE POR CAJA Y REPARTO DEL TRAMO AÉREO')
const CARRIER = cfg.shoppre_carrier!
const CAP = capacidadCajaKg(CARRIER)
const q = (kg: number) => cotizarTramoAereo(kg, CARRIER, false)

check('el tope por caja sale de la tabla', CAP, 22)
check('hasta el tope va en una sola caja', q(CAP).cajas, 1)
check('un gramo más ya son dos', q(CAP + 0.1).cajas, 2)
check('y cuesta más que la caja llena', q(CAP + 0.1).costUsd > q(CAP).costUsd ? 1 : 0, 1)
check('el doble del tope son dos cajas llenas', q(CAP * 2).costUsd, q(CAP).costUsd * 2, 0.011)
check('y no una sola saturada', q(CAP * 2).costUsd > q(CAP).costUsd ? 1 : 0, 1)
check('pasado el doble, tres', q(CAP * 2 + 1).cajas, 3)

// El reparto es en PARTES IGUALES, y eso es una decisión: el reparto más barato concentra
// peso en una caja (la tarifa baja por kilo cuanto más pesa), pero ese óptimo solo se logra
// eligiendo qué pieza va en cada caja, y el bulto lo reparte Shoppre. Costear el óptimo
// sería descontar un ahorro que no se va a lograr, y ese número termina en un precio de
// venta. Lo que sí tiene que cumplirse siempre: las cajas cubren el peso, ninguna pasa el
// tope, y el precio es el de esas cajas.
for (const kg of [22.1, 24, 30, 44, 46, 67]) {
  const r = q(kg)
  const suma = r.pesosKg.reduce((a, b) => a + b, 0)
  // Tolerancia de un centavo de kilo por caja: `pesosKg` viene redondeado para mostrarse,
  // el costo sale del peso sin redondear.
  check(`${kg} kg: las cajas cubren el peso`, Math.abs(suma - kg) <= 0.01 * r.cajas ? 1 : 0, 1)
  check(`${kg} kg: ninguna caja pasa el tope`, r.pesosKg.every(x => x <= CAP) ? 1 : 0, 1)
  check(`${kg} kg: todas las cajas pesan igual`, new Set(r.pesosKg).size, 1)
  check(`${kg} kg: el costo es el de sus cajas`, r.costUsd, q(kg / r.cajas).costUsd * r.cajas, 0.011)
  check(`${kg} kg: usa el mínimo de cajas`, r.cajas, Math.ceil(kg / CAP))
}

// Y el envío real tiene que verlo, no solo la función suelta.
const pesada: EnvioItemInput[] = [
  { pedidoId: 3, productId: 301, name: 'Pesada', weightGrams: 12000, dimL: 30, dimA: 25, dimH: 20, 
    priceInr: 20000, quantity: 2, origen: 'india', inbound: 'shoppre', supplierId: OEMSHIP },
]
const bPesada = calcEnvio(pesada, cfg, { modo: 'aereo', proveedor: provOemship })
check('24 kg de mercancía viajan en dos cajas', bPesada.air.cajas, 2)
check('y el flete es el de las dos', bPesada.air.costUsd, q(24).costUsd, 0.011)
check('el tope viaja en el breakdown', bPesada.air.capKg ?? 0, CAP)

// ── La lista pegada ─────────────────────────────────────────────────────────
// El parseo es la puerta de entrada: si deja pasar un renglón de flete como si fuera una
// pieza, entra al embarque sin peso y sin precio y no se ve en ningún total.
console.log('\nLECTURA DE LA LISTA PEGADA')
const leida = parseListaSkus(`
{ "items": [
  { "sku": "JR161036", "qty": 2 },
  { "sku": "shipping", "qty": 1 },
  { "sku": "JR161036", "qty": 3 },
  { "nombre": "tapa sin codigo", "qty": 1 }
] }
`)
check('descarta el renglón de flete', leida.lineas.length, 1)
check('suma el SKU repetido', leida.lineas[0]?.qty ?? 0, 5)
check('el renglón sin código queda a la vista', leida.sinCodigo.length, 1)

const plano = parseListaSkus('JR161036 x2\nJS121064 4')
check('también lee texto plano', plano.lineas.length, 2)
check('y le saca la cantidad', plano.lineas[0]?.qty ?? 0, 2)

// ── Reparto de una compra ───────────────────────────────────────────────────
// Lo pagado de verdad es el único número real: lo repartido tiene que sumarlo AL CENTAVO.
// Redondear cada parte por separado no lo garantiza (3 × 3.33 = 9.99) y la diferencia es
// plata en el libro sin ninguna línea que la explique.
console.log('\nREPARTO DE UNA COMPRA')
const centavos = (xs: number[]) => Math.round(xs.reduce((s, x) => s + x, 0) * 100)
const tresIguales = repartirEnCentavos(10, [1, 1, 1])
check('tres partes iguales de $10 suman $10.00', centavos(tresIguales), 1000)
check('y ninguna se aparta más de un centavo', Math.max(...tresIguales) - Math.min(...tresIguales), 0.01, 0.0001)
const desigual = repartirEnCentavos(100, [3, 1])
check('el reparto es proporcional al estimado (75)', desigual[0], 75)
check('y (25)', desigual[1], 25)
const sinPesos = repartirEnCentavos(9, [0, 0, 0])
check('sin estimado en ninguna, a partes iguales', sinPesos[0], 3)
const diminuto = repartirEnCentavos(0.05, Array(10).fill(1))
check('$0.05 entre diez suma $0.05', centavos(diminuto), 5)
check('sin ninguna parte negativa', Math.min(...diminuto) >= 0 ? 1 : 0, 1)
// Barrido: muchas formas de lista, siempre exacto y nunca negativo.
let malos = 0
for (let n = 1; n <= 40; n++) {
  for (const monto of [0.01, 1, 17.77, 99.99, 1234.56]) {
    const pesos = Array.from({ length: n }, (_, i) => ((i * 7919) % 13) + (i % 3 === 0 ? 0 : 0.37))
    const r = repartirEnCentavos(monto, pesos)
    if (centavos(r) !== Math.round(monto * 100) || r.some(x => x < 0)) malos++
  }
}
check('200 combinaciones: siempre exacto y nunca negativo', malos, 0)

// ── Qué se puede borrar ─────────────────────────────────────────────────────
console.log('\nBORRADOS QUE ROMPEN HISTORIA')
const limpio: PedidoBorrable = {
  tipo: 'cliente', status: 'presupuesto', depositUsd: null, movimientos: 0,
  items: [{ envioId: null, shippingStatus: 'pendiente', costRealUsd: null }],
}
const bloqueado = (p: PedidoBorrable) => (motivoNoEliminable(p) != null ? 1 : 0)
check('un presupuesto sin historia se puede borrar', bloqueado(limpio), 0)
check('un pedido confirmado de cliente no', bloqueado({ ...limpio, status: 'pedido' }), 1)
check('con plata cobrada no', bloqueado({ ...limpio, depositUsd: 150 }), 1)
check('con movimientos en el libro no', bloqueado({ ...limpio, movimientos: 2 }), 1)
check('con una pieza en una caja no', bloqueado({ ...limpio, items: [{ envioId: 4, shippingStatus: 'pendiente', costRealUsd: null }] }), 1)
check('con una pieza ya comprada no', bloqueado({ ...limpio, items: [{ envioId: null, shippingStatus: 'camino_shoppre', costRealUsd: null }] }), 1)
check('con un costo real cargado no', bloqueado({ ...limpio, items: [{ envioId: null, shippingStatus: 'pendiente', costRealUsd: 12.5 }] }), 1)
check('stock propio sin historia sí (nace como pedido)', bloqueado({ ...limpio, tipo: 'propio', status: 'pedido' }), 0)
check('stock propio con una pieza entregada no', bloqueado({ ...limpio, tipo: 'propio', status: 'pedido', items: [{ envioId: 1, shippingStatus: 'entregado', costRealUsd: null }] }), 1)
const enUso = (u: { envios: number; pedidoItems: number; movimientos: number }) => (motivoProveedorEnUso(u) != null ? 1 : 0)
check('un proveedor sin historia se puede borrar', enUso({ envios: 0, pedidoItems: 0, movimientos: 0 }), 0)
check('con una caja no', enUso({ envios: 1, pedidoItems: 0, movimientos: 0 }), 1)
check('con líneas de pedido no', enUso({ envios: 0, pedidoItems: 3, movimientos: 0 }), 1)
check('con pagos en el libro no', enUso({ envios: 0, pedidoItems: 0, movimientos: 1 }), 1)

const prodEnUso = (u: { pedidoItems?: number; envioLineas?: number; ensambles?: number; movimientosStock?: number }) =>
  (motivoProductoEnUso({ pedidoItems: 0, envioLineas: 0, ensambles: 0, movimientosStock: 0, ...u }) != null ? 1 : 0)
check('un producto sin uso se puede borrar', prodEnUso({}), 0)
check('en una línea de pedido no', prodEnUso({ pedidoItems: 2 }), 1)
check('en un embarque marítimo no', prodEnUso({ envioLineas: 1 }), 1)
check('como componente de un ensamble no', prodEnUso({ ensambles: 1 }), 1)
check('con historial en el kardex no', prodEnUso({ movimientosStock: 1 }), 1)

// ── Motos compatibles: editar no borra lo que el selector no sabe mostrar ───
console.log('\nMOTOS COMPATIBLES AL EDITAR')
const N250 = 'PULSAR_N250_DUAL_ABS_2022_23'
const N250_LABEL = 'Pulsar N250 Dual ABS 2022 23'
const DESCONOCIDA = 'Moto Que Aun No Esta En La Tabla'
const conExtra = `${N250_LABEL}, ${DESCONOCIDA}`
check('conserva una etiqueta desconocida al guardar sin tocar las motos',
  compatibleModelsFrom([N250], conExtra) === conExtra ? 1 : 0, 1)
check('quitar una moto de la tabla la saca, y la desconocida queda',
  compatibleModelsFrom([], conExtra) === DESCONOCIDA ? 1 : 0, 1)
check('agregar una moto de la tabla conserva la desconocida',
  compatibleModelsFrom([N250, 'PULSAR_N160_DUAL_ABS_2022_23'], DESCONOCIDA)
    === `Pulsar N160 Dual ABS 2022 23, ${N250_LABEL}, ${DESCONOCIDA}` ? 1 : 0, 1) // orden de catálogo: por cilindrada
check('sin motos y sin nada previo queda null', compatibleModelsFrom([], null) === null ? 1 : 0, 1)
check('un valor que no es id del enum se ignora', compatibleModelsFrom(['cualquier cosa'], null) === null ? 1 : 0, 1)

// ── Precio de venta y precio BCV: los números "redondos" tienen que seguir redondos ───
console.log('\nPRECIO FIJO Y PRECIO BCV')
{
  const r2 = (n: number) => Math.round(n * 100) / 100
  // 1) Con la brecha de cada escalón, el BCV cotizado vuelve EXACTO al precio al aplicarle el
  //    descuento de la brecha, para TODO precio en centavos (no solo 4, 5, 10).
  let malos = 0
  const ejemplos: string[] = []
  for (const brecha of [2, 8, 9.8, 12, 17, 24, 30, 45]) {
    const cfgB: ConfigMap = { bcv_usd_rate: '100', bcv_brecha_pct: String(brecha) }
    for (let cent = 1; cent <= 100000; cent++) {
      const precio = cent / 100
      const b = calcPrecioBcv(precio, cfgB)!
      const vuelve = r2(b.priceUsdBcv * (1 - b.brechaEscalonPct / 100))
      if (vuelve !== precio) { malos++; if (ejemplos.length < 3) ejemplos.push(`${precio}@${brecha}% → ${b.priceUsdBcv} → ${vuelve}`) }
    }
  }
  check('el BCV con el descuento aplicado vuelve al precio exacto (8 brechas × 100000 precios)', malos, 0)
  if (ejemplos.length) console.log('   ' + ejemplos.join(' | '))

  // 1b) La brecha llega como recargo sobre el BCV (paralelo / BCV − 1) y el escalón es un
  //     descuento sobre el precio BCV: se convierte antes de redondear. Brecha 40 es descuento
  //     28.6 → escalón 30, no 45 (con 45 el que paga en Bs dejaba un 30% de más).
  const escalonDe = (brecha: number) => calcPrecioBcv(1, { bcv_usd_rate: '100', bcv_brecha_pct: String(brecha) })!.brechaEscalonPct
  check('brecha 14.1 (descuento 12.4) → escalón 15', escalonDe(14.1), 15)
  check('brecha 16 (descuento 13.8) → escalón 15, no 20', escalonDe(16), 15)
  check('brecha 20 (descuento 16.7) → escalón 20, no 25', escalonDe(20), 20)
  check('brecha 40 (descuento 28.6) → escalón 30, no 45', escalonDe(40), 30)
  // Para toda brecha, el Bs cobrado a BCV vale en el paralelo al menos el precio en divisas
  // (1 / (1 − escalón) ≥ 1 + brecha), y el escalón queda entre 1 y 6 puntos por encima
  // del descuento real: el colchón del redondeo, nunca el error de escala.
  let bajoParidad = 0
  let fueraDeRango = 0
  for (let i = 0; i <= 950; i++) {
    const brecha = i / 10
    const escalon = escalonDe(brecha)
    if (1 / (1 - escalon / 100) < 1 + brecha / 100) bajoParidad++
    const sobre = escalon - (brecha / (100 + brecha)) * 100
    if (sobre < 1 - 1e-9 || sobre > 6 + 1e-9) fueraDeRango++
  }
  check('ninguna brecha (0 a 95) deja menos que el precio en divisas', bajoParidad, 0)
  check('el escalón queda entre 1 y 6 puntos sobre el descuento real (brecha 0 a 95)', fueraDeRango, 0)
  // El borde: brecha 16.28 es descuento 14.0, y con 1 punto de colchón ya paga el escalón 20.
  check('brecha 16.3 (descuento 14.02) → escalón 20', escalonDe(16.3), 20)
  check('brecha 16.2 (descuento 13.94) → escalón 15', escalonDe(16.2), 15)

  // 2) Un precio fijo manda: no se recompone desde landed y margen.
  const cfgP: ConfigMap = { inr_usd_rate: '95', bcv_usd_rate: '100', bcv_brecha_pct: '9', default_margin_pct: '33' }
  const base = { priceInr: 260, weightGrams: 120, dimL: 10, dimA: 8, dimH: 6,  margin: 0.3163 }
  const sinFijo = calcLanded(base, cfgP, 'aereo')!
  const conFijo = calcLanded({ ...base, precioFijo: 4 }, cfgP, 'aereo')!
  check('con precio fijo, priceUsd es exactamente el escrito', conFijo.priceUsd ?? -1, 4)
  check('con precio fijo, el BCV sale de ese precio (brecha 9 → escalón 10%: 4 / 0.90 = 4.44)', conFijo.priceBcv?.priceUsdBcv ?? -1, 4.44)
  check('sin precio fijo se sigue derivando del margen', Math.abs((sinFijo.priceUsd ?? 0) - sinFijo.landedCostUsd / (1 - 0.3163)) < 1e-9 ? 1 : 0, 1)
}

// ── Quién pone la plata en la caja ──────────────────────────────────────────
console.log('\nQUIÉN PONE LA PLATA (financiamiento de la caja)')
{
  const it = (precio: number, quantity = 1) => ({ salePrice: precio, quantity })
  // Pedido 1: cliente confirmado, $200 en total, $100 de adelanto, la mitad viaja acá.
  // Pedido 2: stock propio. Pedido 3: presupuesto sin aprobar.
  const pedidos = [
    { id: 1, tipo: 'cliente', status: 'pedido', depositUsd: 100, items: [it(100), it(100)] },
    { id: 2, tipo: 'propio', status: 'pedido', depositUsd: null, items: [it(50)] },
    { id: 3, tipo: 'cliente', status: 'presupuesto', depositUsd: null, items: [it(30)] },
  ]
  const lineas = [
    { pedidoId: 1, landedUsd: 70, ventaUsd: 100 },
    { pedidoId: 2, landedUsd: 40, ventaUsd: 50 },
    { pedidoId: 3, landedUsd: 20, ventaUsd: 30 },
  ]
  const f = financiamientoEnvio(lineas, pedidos)
  check('el costo total es la suma de las líneas', f.costoUsd, 130)
  check('el adelanto se prorratea por la parte que viaja acá (100 × 100/200)', f.adelantosUsd, 50)
  check('de tu bolsillo = costo − adelanto prorrateado', f.bolsilloUsd, 80)
  check('el stock propio queda aparte, a costo', f.propio.costoUsd, 40)
  check('lo sin aprobar queda aparte', f.sinAprobar.costoUsd, 20)
  check('el margen es solo de clientes (100 − 70), sin la venta estimada del propio', f.margenClientesUsd, 30)
  check('un pedido partido se cuenta', f.pedidosPartidos, 1)
  // La otra mitad del pedido 1 en otra caja: entre las dos, el adelanto aplicado no pasa de lo pagado.
  const otra = financiamientoEnvio([{ pedidoId: 1, landedUsd: 70, ventaUsd: 100 }], [pedidos[0]])
  check('entre cajas, el adelanto aplicado no supera lo que pagó el cliente', f.adelantosUsd + otra.adelantosUsd, 100)
  // Un adelanto mayor al pedido nunca cubre más de lo vendido acá.
  const sobrepago = financiamientoEnvio(
    [{ pedidoId: 9, landedUsd: 10, ventaUsd: 20 }],
    [{ id: 9, tipo: 'cliente', status: 'pedido', depositUsd: 500, items: [it(20)] }],
  )
  check('el adelanto no cubre más que la venta de la caja', sobrepago.adelantosUsd, 20)
}

// ── Flete real: estado del pago y tope ──────────────────────────────────────
console.log('\nFLETE REAL (estado derivado del libro)')
{
  const c = (f: number | null, p: number) => estadoFlete(f, p).clave
  const uno = (b: boolean) => (b ? 1 : 0)
  check('sin factura ni pagos: sin cargar', uno(c(null, 0) === 'sin_cargar'), 1)
  check('facturado y nada pagado: por pagar', uno(c(316, 0) === 'por_pagar'), 1)
  check('pagado la mitad: parcial', uno(c(316, 100) === 'parcial'), 1)
  check('pagado exacto: pagado', uno(c(316, 316) === 'pagado'), 1)
  check('un centavo de diferencia sigue siendo pagado', uno(c(316, 315.995) === 'pagado'), 1)
  check('pagado de más se marca', uno(c(316, 320) === 'de_mas'), 1)
  check('un segundo pago completo se rechaza (doble click)', uno(excedeFacturado(316, 316, 316)), 1)
  check('el saldo exacto se acepta', uno(excedeFacturado(316, 100, 216)), 0)
  check('un pago de más de un centavo se rechaza', uno(excedeFacturado(316, 100, 216.5)), 1)
  check('resumen: un tramo por pagar manda', uno(resumenFletes([
    { facturadoUsd: 316, pagadoUsd: 316 }, { facturadoUsd: 48, pagadoUsd: 0 },
  ]) === 'por_pagar'), 1)
  const caja = { fleteAereoUsd: 316, pagadoAereoUsd: 0, fleteMaritimoUsd: 48, pagadoMaritimoUsd: 0, proveedorUsd: 20 }
  check('por salir: los dos tramos y el proveedor', porSalirDeCaja(caja), 384)
  check('por salir: lo pagado de un tramo se descuenta', porSalirDeCaja({ ...caja, pagadoAereoUsd: 316 }), 68)
  check('por salir: pagar de más un tramo no descuenta el otro', porSalirDeCaja({ ...caja, pagadoAereoUsd: 400 }), 68)
  check('por salir: proveedor sobrepagado no resta', porSalirDeCaja({ ...caja, proveedorUsd: -50 }), 364)
  check('resumen: todo pagado', uno(resumenFletes([
    { facturadoUsd: 316, pagadoUsd: 316 }, { facturadoUsd: 48, pagadoUsd: 48 },
  ]) === 'pagado'), 1)
}

// ── Cobro a dólar BCV: lo guardado es real, lo cobrado en Bs se escribe en BCV ──────────
console.log('\nCOBRO A DÓLAR BCV (pedido confirmado)')
{
  const r2 = (n: number) => Math.round(n * 100) / 100
  // El caso que lo destapó: Chain Kit a $80 reales, escalón 15% → $94.12 BCV, y un adelanto
  // de $47.06 pagado en Bs. Se guardaba 47.06 como si fueran dólares reales: saldo $32.94.
  const lineas = [{ salePrice: 80, quantity: 1 }]
  const r0 = resumenCobro(lineas, 0, 15)
  check('total BCV = 80 / 0.85', r0.totalBcv, 94.12)
  const adelanto = realDeCobro(47.06, true, r0, { bcv: r0.totalBcv, real: r0.totalReal })
  check('adelanto de $47.06 BCV en Bs se guarda como $40 reales', adelanto, 40)
  const r1 = resumenCobro(lineas, adelanto, 15)
  check('saldo BCV tras el adelanto', r1.saldoBcv, 47.06)
  check('saldo en divisas tras el adelanto', r1.saldoReal, 40)
  check('lo abonado se muestra en BCV', r1.abonadoBcv, 47.06)
  check('pagar el saldo BCV en Bs lo deja en cero', resumenCobro(lineas, adelanto + realDeCobro(47.06, true, r1, { bcv: r1.saldoBcv, real: r1.saldoReal }), 15).saldoBcv, 0)
  check('pagar el saldo en divisas lo deja en cero', resumenCobro(lineas, adelanto + realDeCobro(40, false, r1), 15).saldoBcv, 0)
  // Dos métodos al revés: la mitad en efectivo y el saldo BCV que muestra la pantalla, en Bs.
  const r2m = resumenCobro(lineas, realDeCobro(40, false, r0), 15)
  check('mitad en efectivo y el saldo en Bs lo deja en cero',
    resumenCobro(lineas, 40 + realDeCobro(r2m.saldoBcv, true, r2m, { bcv: r2m.saldoBcv, real: r2m.saldoReal }), 15).saldoBcv, 0)
  check('pedido en dólares reales (sin escalón): el monto se guarda tal cual', realDeCobro(47.06, true, resumenCobro(lineas, 0, null)), 47.06)
  check('adelanto del total entero en BCV = total real exacto', realDeCobro(94.12, true, r0, { bcv: 94.12, real: 80 }), 80)

  // Al azar: 50% en Bs (o en divisas) y después el saldo que muestra la pantalla, en Bs.
  // Tiene que quedar en cero exacto en las dos monedas, sin centavos sueltos del redondeo.
  let semilla = 7
  const azar = () => ((semilla = (semilla * 16807) % 2147483647) / 2147483647)
  let malos = 0
  for (let i = 0; i < 20000; i++) {
    const esc = 5 * (1 + Math.floor(azar() * 9))
    const ls = Array.from({ length: 1 + Math.floor(azar() * 6) }, () => ({
      salePrice: r2(1 + azar() * 300), quantity: 1 + Math.floor(azar() * 12),
    }))
    const t = resumenCobro(ls, 0, esc)
    const primero = azar() < 0.5
      ? realDeCobro(r2(t.totalBcv / 2), true, t, { bcv: t.totalBcv, real: t.totalReal })
      : realDeCobro(r2(t.totalReal / 2), false, t)
    const m = resumenCobro(ls, primero, esc)
    const fin = resumenCobro(ls, primero + realDeCobro(m.saldoBcv, true, m, { bcv: m.saldoBcv, real: m.saldoReal }), esc)
    if (Math.abs(fin.saldoBcv) > 0.001 || Math.abs(fin.saldoReal) > 0.001) malos++
  }
  check('adelanto + saldo en Bs dejan el pedido en cero (20000 pedidos al azar)', malos, 0)

  // Y sin cobrar nada, el saldo BCV es exactamente el total de la tabla (no unos centavos de más).
  let corridos = 0
  for (let i = 0; i < 20000; i++) {
    const esc = 5 * (1 + Math.floor(azar() * 9))
    const ls = Array.from({ length: 1 + Math.floor(azar() * 6) }, () => ({
      salePrice: r2(1 + azar() * 300), quantity: 1 + Math.floor(azar() * 12),
    }))
    const t = resumenCobro(ls, 0, esc)
    if (Math.abs(t.saldoBcv - t.totalBcv) > 0.001) corridos++
  }
  check('sin cobros, saldo BCV = total BCV de la tabla (20000 pedidos al azar)', corridos, 0)
}

// ── Cuentas y conversión de Bs a USDT ──────────────────────────────────────────────────
console.log('\nCUENTAS Y CONVERSIÓN Bs → USDT')
{
  const si = (b: boolean) => (b ? 1 : 0)
  check('Pago móvil entra al banco en Bs', si(cuentaDeMetodo('Pago móvil / Transferencia Bs') === 'banco_bs'), 1)
  check('Binance / USDT es la cuenta USDT', si(cuentaDeMetodo('Binance / USDT') === 'usdt'), 1)
  check('giro bancario sale de la cuenta en USD', si(cuentaDeMetodo('Giro bancario') === 'banco_usd'), 1)
  check('la tarjeta (Binance Card) sale de USDT', si(cuentaDeMetodo('Tarjeta') === 'usdt'), 1)
  check('sin método no hay cuenta', si(cuentaDeMetodo(null) === null), 1)

  // $47.06 BCV a 106.5 Bs → Bs 5011.89; con otro método no hay Bs.
  const bs = datosBs('Pago móvil / Transferencia Bs', 47.06, 106.5)
  check('Bs de un cobro = monto × tasa', bs?.montoBs ?? -1, 5011.89)
  check('en divisas no hay Bs', si(datosBs('Efectivo USD', 40, 106.5) === null), 1)
  // Un cobro en Bs se escribe en bolívares y tasa; los dólares salen de dividir.
  const BS = 'Pago móvil / Transferencia Bs'
  const form = (campos: Record<string, string>) => {
    const fd = new FormData()
    for (const [k, v] of Object.entries(campos)) fd.set(k, v)
    return fd
  }
  const l = leerCobroBs(form({ montoBs: '20000', tasaBs: '103' }), BS)
  check('20000 Bs a 103 = $194.17 (dólares que salen de dividir)', l.ok && l.cobro ? l.cobro.montoUsd : -1, 194.17)
  check('los Bs se guardan tal cual se escribieron', l.ok && l.cobro ? l.cobro.montoBs : -1, 20000)
  check('coma decimal en la tasa', (() => { const r = leerCobroBs(form({ montoBs: '1065', tasaBs: '106,5' }), BS); return r.ok && r.cobro ? r.cobro.montoUsd : -1 })(), 10)
  check('Bs vacíos se rechazan', si(leerCobroBs(form({ montoBs: '', tasaBs: '103' }), BS).ok), 0)
  check('Bs vacíos con "opcional" = todavía no pagó', si(leerCobroBs(form({ montoBs: '', tasaBs: '103' }), BS, true).ok), 1)
  check('tasa vacía se rechaza', si(leerCobroBs(form({ montoBs: '20000', tasaBs: '' }), BS).ok), 0)
  check('tasa en cero se rechaza', si(leerCobroBs(form({ montoBs: '20000', tasaBs: '0' }), BS).ok), 0)
  // Pieza de $15 BCV = 15.003 Bs; le recibió 15.000 como si fueran los $15.
  const eq = leerCobroBs(form({ montoBs: '15000', tasaBs: '1000.2', equivalenteUsd: '15' }), BS)
  check('el equivalente manda sobre la división', eq.ok && eq.cobro ? eq.cobro.montoUsd : -1, 15)
  check('con equivalente los Bs siguen tal cual', eq.ok && eq.cobro ? eq.cobro.montoBs : -1, 15000)
  check('con equivalente la tasa sigue siendo la de referencia', eq.ok && eq.cobro ? eq.cobro.tasaBs : -1, 1000.2)
  check('un equivalente ilegible se rechaza', si(leerCobroBs(form({ montoBs: '15000', tasaBs: '1000.2', equivalenteUsd: 'x' }), BS).ok), 0)
  const divisas = leerCobroBs(form({}), 'Efectivo USD')
  check('en divisas no se lee nada de Bs', si(divisas.ok && divisas.cobro === null), 1)
  check('los Bs exactos mandan sobre monto × tasa', datosBs(BS, 194.17, 103, 20000)?.montoBs ?? -1, 20000)

  // Dos cobros: $40 = Bs 4000 y $60 = Bs 7200 → 100 / 11200 USD por Bs. Uno sin Bs anotados
  // (de antes de que se guardaran) no mueve el promedio.
  const prom = usdPorBsEnCuenta([{ usd: 40, bs: 4000 }, { usd: 60, bs: 7200 }, { usd: 500, bs: 0 }])
  check('promedio ponderado de lo que hay en Bs', Math.round((prom ?? 0) * 1e6) / 1e6, Math.round((100 / 11200) * 1e6) / 1e6)
  check('sin Bs anotados no hay promedio', si(usdPorBsEnCuenta([{ usd: 500, bs: 0 }]) === null), 1)

  // Con devaluación: enero 40.000 Bs = $1000, convertidos en febrero (salen a su valor en libro);
  // octubre 200.000 Bs = $1000. Lo que queda vale $1000, no el promedio de toda la historia ($1667).
  const enero = { usd: 1000, bs: 40000 }
  const salidaFeb = { usd: -40000 * (usdPorBsEnCuenta([enero]) ?? 0), bs: -40000 }
  const oct = { usd: 1000, bs: 200000 }
  const valorOct = usdPorBsEnCuenta([enero, salidaFeb, oct]) ?? 0
  check('devaluación: los Bs de hoy valen lo que entraron hoy', convertir(200000, 990, valorOct).valorLibroUsd, 1000)
  check('devaluación: convertir cuesta lo que costó, no lo que se devaluó antes', convertir(200000, 990, valorOct).costoUsd, 10)
  check('cuenta vacía según lo anotado: sin promedio', si(usdPorBsEnCuenta([enero, salidaFeb]) === null), 1)
  // Quedan $100.03 en Bs 11200 y doy Bs 11250 (unos Bs que no estaban anotados): sale todo lo que
  // hay en dólares, la cuenta queda en $0 y no en −$0.42. Dar una parte sigue usando el promedio.
  const quedan = [{ usd: 100.03, bs: 11200 }]
  check('vaciar la cuenta saca todos sus dólares', convertir(11250, 99, usdPorBsAlConvertir(11250, quedan) ?? 0).valorLibroUsd, 100.03)
  check('dar una parte usa el promedio', convertir(5600, 49, usdPorBsAlConvertir(5600, quedan) ?? 0).valorLibroUsd, 50.02)

  // Doy Bs 11200, que el libro valora en $100, y recibo 92 USDT: costó $8 (8%).
  const c = convertir(11200, 92, 100 / 11200)
  check('valor en libro de los Bs entregados', c.valorLibroUsd, 100)
  check('costo de convertir = valor en libro − USDT recibidos', c.costoUsd, 8)
  check('tasa efectiva en Bs por USDT', Math.round(c.tasaEfectiva * 100) / 100, 121.74)
  check('costo en %', Math.round(c.costoPct * 10) / 10, 8)
  check('recibir más de lo que valían es ganancia (costo negativo)', convertir(11200, 105, 100 / 11200).costoUsd, -5)
  // Efectivo → USDT: un dólar vale un dólar; el costo es lo que quitaron (o dieron a favor).
  check('efectivo: di $100, recibí 97 USDT → costó $3', convertir(100, 97, 1).costoUsd, 3)
  check('efectivo: di $100, recibí 101 USDT → a favor $1', convertir(100, 101, 1).costoUsd, -1)
  // La caja baja exactamente el costo: sale `valor`, entra `usdt`.
  check('la caja baja lo que costó convertir', Math.round((c.entradaUsd - c.valorLibroUsd) * 100) / 100, -c.costoUsd)
  // USDT → Bs: los Bs entran por lo que valían los USDT dados; el costo sale cuando se usen.
  const aBs = convertir(100, 50000, 1, true)
  check('USDT → Bs: entran por lo que se dio', aBs.entradaUsd, 100)
  check('USDT → Bs: sin costo al entrar', aBs.costoUsd, 0)
  check('USDT → Bs: después valen lo que costaron', (usdPorBsEnCuenta([{ usd: aBs.entradaUsd, bs: 50000 }]) ?? 0) * 50000, 100)
}

// ── Venta del depósito: stock, costo congelado y margen ─────────────────────────────────
console.log('\nVENTA DEL DEPÓSITO')
{
  const si = (b: boolean) => (b ? 1 : 0)
  const piezas = [
    { id: 1, stock: 5, nameEs: 'Pastillas', bajajCode: 'P1' },
    { id: 2, stock: 1, nameEs: 'Filtro', bajajCode: null },
  ]
  const ok1 = { productId: 1, quantity: 2, salePrice: 12, costoUnitUsd: 7.5 }
  check('una venta con stock y costo se puede hacer', si(motivoNoVendible([ok1], piezas) === null), 1)
  check('más de lo que hay en el depósito se rechaza', si(motivoNoVendible([{ ...ok1, quantity: 6 }], piezas) !== null), 1)
  check('justo lo que hay se puede vender', si(motivoNoVendible([{ ...ok1, quantity: 5 }], piezas) === null), 1)
  check('sin costo no se vende (vacío no es cero)', si(motivoNoVendible([{ ...ok1, costoUnitUsd: 0 }], piezas) !== null), 1)
  check('costo ilegible se rechaza', si(motivoNoVendible([{ ...ok1, costoUnitUsd: NaN }], piezas) !== null), 1)
  check('la misma pieza dos veces se rechaza', si(motivoNoVendible([ok1, ok1], piezas) !== null), 1)
  check('una pieza que ya no existe se rechaza', si(motivoNoVendible([{ ...ok1, productId: 99 }], piezas) !== null), 1)
  check('cantidad con decimales se rechaza', si(motivoNoVendible([{ ...ok1, quantity: 1.5 }], piezas) !== null), 1)
  check('venta vacía se rechaza', si(motivoNoVendible([], piezas) !== null), 1)

  check('costo de la línea = unitario × cantidad, al centavo', costoDeLinea(7.333, 3), 22)
  const r = resumenVenta([ok1, { productId: 2, quantity: 1, salePrice: 20, costoUnitUsd: 13 }])
  check('venta total', r.ventaUsd, 44)
  check('costo total', r.costoUsd, 28)
  check('margen en dólares', r.margenUsd, 16)
  check('margen sobre el precio de venta', Math.round(r.margenPct * 100) / 100, 36.36)
}

// ── Reparto del aéreo en una caja sin pesar: sin volado en la frontera peso/volumen ─────────
console.log('\nREPARTO DEL AÉREO EN UNA CAJA SIN PESAR')
{
  const pieza = (id: number, gramos: number, l: number, a: number, h: number): EnvioItemInput => ({
    pedidoId: id, productId: id, name: `P${id}`, weightGrams: gramos, dimL: l, dimA: a, dimH: h, 
    priceInr: 1000, quantity: 1, origen: 'india', inbound: 'shoppre', supplierId: null,
  })
  const r3 = (n: number) => Math.round(n * 1000) / 1000
  // Una pieza densa (8 kg, 1.6 kg volumétricos) y una voluminosa y liviana (0.5 kg real).
  const denso = pieza(1, 8000, 20, 20, 20)
  // Volumétrico del conjunto: justo 3% por encima del real (8.5 kg).
  const casi = calcEnvio([denso, pieza(2, 500, 35, 33, 31)], cfg)
  const aire = casi.lines.reduce((s, l) => s + l.airUsd, 0)
  check('la suma del reparto es el costo del tramo (nada se pierde ni se inventa)', r3(aire), r3(casi.air.costUsd))
  check('ata el volumen por 3%: el reparto es una mezcla, no todo volumen', r3(casi.air.repartoVolumen ?? -1), r3((casi.air.volKg / casi.air.realKg - 1) / 0.1))

  // Continuidad: se barre la altura de la pieza voluminosa de 29 a 30.5 cm (el volumétrico cruza
  // al real hacia los 29.5) de a una centésima. La parte que carga la voluminosa tiene que
  // moverse de a poco; con el reparto todo-o-nada daba un salto de ~0.75 en un solo paso.
  const parte = (h: number) => {
    const c = calcEnvio([denso, pieza(2, 500, 35, 33, h)], cfg)
    return { parte: c.lines[1].airUsd / c.air.costUsd, volumen: c.air.repartoVolumen ?? -1 }
  }
  let salto = 0
  let previo = parte(29)
  for (let h = 29.01; h <= 30.5; h += 0.01) {
    const ahora = parte(h)
    salto = Math.max(salto, Math.abs(ahora.parte - previo.parte))
    previo = ahora
  }
  check('barrido por la frontera peso/volumen: el mayor salto entre pasos es < 0.01 (era ~0.75)', salto < 0.01 ? 1 : 0, 1)

  const debajo = calcEnvio([denso, pieza(2, 500, 35, 33, 29)], cfg)   // volumétrico 8.30 < real 8.50: ata el peso
  check('atada por peso: todo se reparte por peso', debajo.air.repartoVolumen ?? -1, 0)
  check('…y la voluminosa carga solo su parte de peso', Math.abs(debajo.lines[1].airUsd / debajo.air.costUsd - 0.5 / 8.5) < 1e-9 ? 1 : 0, 1)
  const lejos = calcEnvio([denso, pieza(2, 500, 60, 50, 40)], cfg)  // volumétrico 3x el real
  check('muy por encima de la banda: todo por volumen', lejos.air.repartoVolumen ?? -1, 1)
  const volShare = lejos.lines[1].volKg / (lejos.lines[0].volKg + lejos.lines[1].volKg)
  check('…y la voluminosa carga su parte de volumen', Math.abs(lejos.lines[1].airUsd / lejos.air.costUsd - volShare) < 1e-9 ? 1 : 0, 1)

  // La voluminosa cuesta MENOS en la caja que apenas ata por volumen que si se repartiera
  // todo por volumen (que es lo que daba un −$23 por un 3% de diferencia).
  const todoVolumen = casi.lines[1].volKg / (casi.lines[0].volKg + casi.lines[1].volKg)
  check('la voluminosa paga menos que con el reparto todo-por-volumen', casi.lines[1].airUsd / casi.air.costUsd < todoVolumen ? 1 : 0, 1)

  // Con la caja pesada y medida vale la regla exacta, aunque la diferencia sea de 0.5%.
  const medida = calcEnvio([denso, pieza(2, 500, 35, 33, 31)], cfg, { medidas: [{ pesoKg: 8.6, dimL: 40, dimA: 40, dimH: 27 }] })
  check('caja pesada y medida: ata el volumen por un pelo y se reparte entero por volumen', medida.air.repartoVolumen ?? -1, 1)
}

// ── Varias cajas y reempaque ────────────────────────────────────────────────────────────
console.log('\nVARIAS CAJAS Y REEMPAQUE')
{
  const si = (b: boolean) => (b ? 1 : 0)
  const pieza = (id: number, gramos: number): EnvioItemInput => ({
    pedidoId: id, productId: id, name: `P${id}`, weightGrams: gramos, dimL: 20, dimA: 20, dimH: 20, 
    priceInr: 1000, quantity: 1, origen: 'india', inbound: 'shoppre', supplierId: null,
  })
  const items = [pieza(1, 9000), pieza(2, 9000)]
  const caja = (pesoKg: number | null, l: number | null = 30, a: number | null = 30, h: number | null = 30) =>
    ({ pesoKg, dimL: l, dimA: a, dimH: h })
  const tabla = (kg: number) => cotizarTramoAereo(kg, cfg.shoppre_carrier ?? 'ShipGlobal USA - Duty Free', cfg.shoppre_member === 'true', cfg).costUsd

  // Una sola caja en la lista: igual que la cuenta de siempre sobre el total.
  const una = calcEnvio(items, cfg, { medidas: [caja(20)] })
  check('una caja: el aéreo es la tabla sobre su cobrable', una.air.costUsd, tabla(20), 0.01)
  check('una caja: cuenta como medida', si(una.caja.medido && una.caja.cajas === 1), 1)

  // Dos cajas de 10 kg: el depósito cobra cada una, no el escalón de 20 partido.
  const dos = calcEnvio(items, cfg, { medidas: [caja(10), caja(10)] })
  check('dos cajas: el aéreo es la suma de las dos tablas', dos.air.costUsd, Number((2 * tabla(10)).toFixed(2)), 0.01)
  check('dos cajas: cuesta más que una de 20 (los primeros kilos son los caros)', si(dos.air.costUsd > una.air.costUsd), 1)
  check('dos cajas: el peso real es la suma', dos.realKg, 20, 1e-9)
  check('dos cajas: se informan como dos de 10 kg', si(dos.air.cajas === 2 && dos.air.cajasKg.join() === '10,10'), 1)
  const repartido = dos.lines.reduce((s, l) => s + l.airUsd, 0)
  check('dos cajas: el aéreo se reparte entero entre las líneas', repartido, dos.air.costUsd, 1e-6)

  // El volumétrico cuenta caja por caja: una liviana y grande cobra su volumen aunque la otra sea densa.
  const divisor = 5000
  const grande = caja(2, 50, 50, 40)   // 100000 cm³ / 5000 = 20 kg volumétricos
  const mixta = calcEnvio(items, cfg, { medidas: [caja(16, 20, 20, 20), grande] })
  check('cobrable caja por caja: max(16, 1.6) + max(2, 20) = 36', mixta.air.chargeableKg, 16 + 100000 / divisor, 1e-9)

  // Una caja sin pesar: el total de peso no se sabe (no se suma solo la pesada).
  const falta = calcEnvio(items, cfg, { medidas: [caja(10), caja(null)] })
  check('una sin pesar: el peso no cuenta como medido (es la suma de piezas)', falta.realKg, 18, 1e-9)
  check('una sin pesar: el volumen sí (las dos medidas)', si(falta.caja.cm3 != null && falta.caja.medido), 1)
  check('una sin pesar: no se cotiza caja por caja', si(falta.caja.porCaja === null), 1)

  // Qué lista se costea.
  const filas = [{ etapa: 'llegada', id: 1 }, { etapa: 'llegada', id: 2 }, { etapa: 'salida', id: 3 }]
  const sinRe = cajasQueSeFacturan(false, filas)
  check('sin reempaque: se costea lo que llegó', si(sinRe.etapa === 'llegada' && sinRe.cajas.length === 2 && !sinRe.provisoria), 1)
  const conRe = cajasQueSeFacturan(true, filas)
  check('con reempaque: se costea lo que sale', si(conRe.etapa === 'salida' && conRe.cajas.length === 1), 1)
  const sinSalida = cajasQueSeFacturan(true, filas.slice(0, 2))
  check('con reempaque y sin cajas de salida: lo que llegó, provisorio', si(sinSalida.etapa === 'llegada' && sinSalida.provisoria), 1)
  check('nada cargado: no es provisorio', si(cajasQueSeFacturan(true, []).provisoria), 0)

  // El formulario.
  const form = (o: Partial<Record<CampoCaja, string[]>>): Record<CampoCaja, string[]> =>
    ({ referencia: [], peso: [], largo: [], ancho: [], alto: [], ...o })
  const ok = leerCajasEtapa('llegada', form({ referencia: ['SHP-1', '', 'SHP-3'], peso: ['10,5', '', ''], largo: ['30', '', ''], ancho: ['30', '', ''], alto: ['30', '', ''] }))
  check('renglón vacío se descarta, uno con solo referencia se guarda', si(!('error' in ok) && ok.filas.length === 2 && ok.filas[1].pesoKg === null), 1)
  check('coma decimal se lee', si(!('error' in ok) && ok.filas[0].pesoKg === 10.5), 1)
  check('peso ilegible se rechaza (no se borra en silencio)', si('error' in leerCajasEtapa('llegada', form({ peso: ['18,6x'] }))), 1)
  check('peso negativo se rechaza', si('error' in leerCajasEtapa('llegada', form({ peso: ['-2'] }))), 1)
  check('dos de tres medidas se rechazan', si('error' in leerCajasEtapa('salida', form({ largo: ['30'], ancho: ['20'], alto: [''] }))), 1)
  const cero = leerCajasEtapa('llegada', form({ referencia: ['X'], peso: ['0'] }))
  check('0 es sin dato', si(!('error' in cero) && cero.filas[0].pesoKg === null), 1)
  check('más de 20 cajas se rechaza', si('error' in leerCajasEtapa('llegada', form({ peso: Array(21).fill('1') }))), 1)

  // El resumen que muestra la pantalla da lo mismo que calcEnvio.
  const fisicas = [
    { referencia: null, pesoKg: 16, largoCm: 20, anchoCm: 20, altoCm: 20 },
    { referencia: null, pesoKg: 2, largoCm: 50, anchoCm: 50, altoCm: 40 },
  ]
  const res = resumenCajas(fisicas, divisor)
  const mismo = calcEnvio(items, cfg, { medidas: medidasDeCajas(fisicas) })
  check('resumen: el cobrable de la pantalla es el del costeo', res.cobrableKg ?? -1, mismo.air.chargeableKg, 1e-9)
  check('resumen: con una sin pesar, el peso total no se sabe', si(resumenCajas([fisicas[0], { ...fisicas[1], pesoKg: null }], divisor).pesoKg === null), 1)
}

// ── Margen realizado ────────────────────────────────────────────────────────────────────
console.log('\nMARGEN REALIZADO')
{
  const si = (b: boolean) => (b ? 1 : 0)
  const en = (d: string) => new Date(d)
  const linea = (venta: number, costo: number | null, real = true, entregada = true, at = '2026-10-10T15:00:00Z'): LineaMargen =>
    ({ ventaUsd: venta, costoUsd: costo, costoReal: real, entregada, entregadaAt: entregada ? en(at) : null })

  const a = margenDePedido([linea(80, 52), linea(20, 14)])
  check('venta = suma de las líneas', a.ventaUsd, 100)
  check('costo = suma de las líneas', a.costoUsd, 66)
  check('margen = venta − costo', a.margenUsd ?? -1, 34)
  check('margen % sobre la venta', Math.round((a.margenPct ?? 0) * 10) / 10, 34)
  check('entregado y todo real = realizado', si(a.estado === 'realizado'), 1)
  check('entregado con un costo estimado = estimado', si(margenDePedido([linea(80, 52), linea(20, 14, false)]).estado === 'estimado'), 1)
  check('una línea sin entregar = en curso (proyección)', si(margenDePedido([linea(80, 52), linea(20, 14, true, false)]).estado === 'en_curso'), 1)
  const sc = margenDePedido([linea(80, 52), linea(20, null)])
  check('una línea sin costo: no hay margen (no se inventa)', si(sc.margenUsd === null), 1)
  check('una línea sin costo = sin_costo', si(sc.estado === 'sin_costo'), 1)
  check('el costo conocido sigue sumando (es un piso)', sc.costoUsd, 52)
  check('pérdida: el margen sale negativo', margenDePedido([linea(45, 68.32)]).margenUsd ?? 0, -23.32)
  check('se entregó cuando se entregó la última línea', margenDePedido([linea(10, 5, true, true, '2026-10-02T12:00:00Z'), linea(10, 5, true, true, '2026-10-20T12:00:00Z')]).entregadoAt?.toISOString().slice(0, 10) === '2026-10-20' ? 1 : 0, 1)

  // El mes se corta en hora de Venezuela (UTC−4): la noche del 31 sigue siendo octubre.
  check('01:00 UTC del 1 de noviembre es todavía 31 de octubre en Caracas', si(mesDe(en('2026-11-01T01:00:00Z')) === '2026-10'), 1)
  check('04:00 UTC del 1 de noviembre ya es noviembre', si(mesDe(en('2026-11-01T04:00:00Z')) === '2026-11'), 1)

  const P = (m: MargenPedido, f: string) => ({ margen: m, fecha: en(f) })
  const meses = resultadoPorMes(
    [
      P(a, '2026-10-10T15:00:00Z'),
      P(margenDePedido([linea(50, 30, false)]), '2026-10-12T15:00:00Z'),
      P(sc, '2026-10-15T15:00:00Z'),
      P(margenDePedido([linea(200, 100, true, false)]), '2026-10-16T15:00:00Z'),
      P(margenDePedido([linea(60, 40)]), '2026-09-20T15:00:00Z'),
    ],
    [
      { fecha: en('2026-10-05T16:00:00Z'), categoria: 'gasto_operativo', monto: 25 },
      { fecha: en('2026-10-06T16:00:00Z'), categoria: 'otro_egreso', monto: 5 },
      { fecha: en('2026-10-07T16:00:00Z'), categoria: 'flete_aereo', monto: 612 },
      { fecha: en('2026-10-07T16:00:00Z'), categoria: 'comision_giro', monto: 9 },
      { fecha: en('2026-10-07T16:00:00Z'), categoria: 'pago_proveedor', monto: 300 },
      { fecha: en('2026-10-08T16:00:00Z'), categoria: 'conversion_salida', monto: 100 },
      { fecha: en('2026-10-08T16:00:00Z'), categoria: 'conversion_entrada', monto: 92 },
    ],
  )
  const oct = meses.find(m => m.mes === '2026-10')!
  check('octubre: cuenta lo realizado y lo estimado, no lo en curso ni lo sin costo', oct.pedidos, 2)
  check('octubre: vendido', oct.ventaUsd, 150)
  check('octubre: margen', oct.margenUsd, 54)
  check('octubre: la parte estimada del margen', oct.margenEstimadoUsd, 20)
  check('octubre: el entregado sin costo se avisa, no suma', oct.pedidosSinCosto, 1)
  check('octubre: gastos = operativo + otros (flete, giro y compra ya están en el costo)', oct.gastosUsd, 30)
  check('octubre: costo de convertir Bs = salida − entrada', oct.conversionUsd, 8)
  check('octubre: resultado = margen − gastos − convertir', oct.resultadoUsd, 16)
  check('septiembre aparece aparte', meses.find(m => m.mes === '2026-09')?.margenUsd ?? -1, 20)
  check('más reciente primero', si(meses[0].mes === '2026-10'), 1)
}

// ── Stock de un conjunto: entra como sus piezas ─────────────────────────────────────────
console.log('\nSTOCK DE UN CONJUNTO (entrega de stock propio)')
{
  const resolver = construirResolver([
    { id: 1, bajajCode: 'A1', nameEs: 'Rodamiento' },
    { id: 2, bajajCode: 'B2', nameEs: 'Retén' },
    { id: 3, bajajCode: null, nameEs: 'Tornillo' },
    // Código repetido en dos filas: no se elige ninguna.
    { id: 4, bajajCode: 'DUP', nameEs: 'Pieza X' },
    { id: 5, bajajCode: 'DUP', nameEs: 'Pieza Y' },
  ])
  const pieza = (bajajCode: string | null, nameEs: string, quantity: number) => ({ bajajCode, nameEs, quantity, groupName: 'g' })

  // 2 sets; el rodamiento aparece en dos subgrupos (1 + 2 por set): 6 unidades en una sola fila.
  const r = piezasDeLinea({
    productId: null, quantity: 2,
    bundleItems: [pieza('A1', 'Rodamiento', 1), pieza('A1', 'Rodamiento', 2), pieza('B2', 'Retén', 1), pieza(null, 'Tornillo', 4)],
  }, resolver)
  const de = (id: number) => r.piezas.find(p => p.productId === id)?.unidades ?? 0
  check('rodamiento: (1 + 2) × 2 sets, sumado por producto', de(1), 6)
  check('retén: 1 × 2', de(2), 2)
  check('sin código, por nombre único: 4 × 2', de(3), 8)
  check('una fila por producto', r.piezas.length, 3)
  check('nada sin resolver', r.faltan.length, 0)

  const dup = piezasDeLinea({ productId: null, quantity: 1, bundleItems: [pieza('DUP', 'Pieza X', 1), pieza('ZZZ', '?', 1)] }, resolver)
  check('código repetido o inexistente: no se adivina', dup.faltan.length, 2)
  check('…y no suma nada', dup.piezas.length, 0)

  const suelta = piezasDeLinea({ productId: 9, quantity: 3, bundleItems: null }, resolver)
  check('pieza suelta: su producto y su cantidad', suelta.piezas[0]?.unidades ?? 0, 3)
}

// ── Flujos fuera del camino feliz (docs/REVISION-NEGOCIO.md, punto 2) ───────────────────────
console.log('\nVALIDEZ DEL PRESUPUESTO')
{
  const si = (b: boolean) => (b ? 1 : 0)
  const cotizado = new Date('2026-10-01T15:00:00Z') // 11:00 en Venezuela
  const e = estadoValidez({ cotizadoAt: cotizado, createdAt: new Date('2026-09-01T00:00:00Z') }, 7, new Date('2026-10-08T20:00:00Z'))
  check('vale todo el día 7 (hora de Venezuela), no hasta las 11:00', si(e.venceEl.toISOString() === '2026-10-09T03:59:59.999Z'), 1)
  check('el último día todavía vale', si(e.vencido), 0)
  check('…y dice que vence hoy', e.diasRestantes, 0)
  const pasado = estadoValidez({ cotizadoAt: cotizado, createdAt: cotizado }, 7, new Date('2026-10-09T04:00:00Z'))
  check('un instante después del último día venció', si(pasado.vencido), 1)
  const viejo = estadoValidez({ cotizadoAt: null, createdAt: new Date('2026-08-01T12:00:00Z') }, 7, new Date('2026-10-13T12:00:00Z'))
  check('un presupuesto anterior (sin cotizadoAt) cuenta desde que se creó', si(viejo.vencido), 1)
  check('validezDias: vacío cae a 7', validezDias({}), 7)
  check('validezDias: 0 cae a 7 (vencería todo al emitirlo)', validezDias({ presupuesto_validez_dias: '0' }), 7)
  check('validezDias: ilegible cae a 7', validezDias({ presupuesto_validez_dias: 'abc' }), 7)
  check('validezDias: 10', validezDias({ presupuesto_validez_dias: '10' }), 10)
  check('el escalón de la cotización gana al de hoy', escalonDelPresupuesto(15, 20) ?? -1, 15)
  check('sin escalón guardado se usa el de hoy', escalonDelPresupuesto(null, 20) ?? -1, 20)
  check('sin ninguno, ninguno', si(escalonDelPresupuesto(null, null) === null), 1)
  check('vencido no se aprueba', si(motivoNoAprobable(pasado) != null), 1)
  check('vigente sí', si(motivoNoAprobable(e) != null), 0)
}

console.log('\nEDITAR UN PEDIDO CONFIRMADO')
{
  const si = (b: boolean) => (b ? 1 : 0)
  const act = (over: Partial<LineaActual> & { id: number; productId: number }): LineaActual => ({
    ensambleId: null, quantity: 5, salePrice: 20, bundleItems: null, shippingStatus: 'pendiente', costRealUsd: null, nombre: `P${over.productId}`, ...over,
  })
  const nue = (productId: number, quantity: number, salePrice = 20, bundleItems: unknown = null): LineaNueva => ({
    productId, ensambleId: null, quantity, salePrice, bundleItems,
  })
  check('pendiente sin costo = libre', si(estadoLinea({ shippingStatus: 'pendiente', costRealUsd: null }) === 'libre'), 1)
  check('pendiente con costo real = comprada', si(estadoLinea({ shippingStatus: 'pendiente', costRealUsd: 10 }) === 'comprada'), 1)
  check('en camino sin costo cargado = comprada', si(estadoLinea({ shippingStatus: 'camino_usa', costRealUsd: null }) === 'comprada'), 1)
  check('entregado = entregada', si(estadoLinea({ shippingStatus: 'entregado', costRealUsd: 10 }) === 'entregada'), 1)

  const libre = planEdicion([act({ id: 1, productId: 1 })], [nue(1, 3)])
  check('libre: cambiar la cantidad se aplica', si(libre.ops[0]?.op === 'actualizar'), 1)
  check('libre: sin cambios no hace nada', planEdicion([act({ id: 1, productId: 1 })], [nue(1, 5)]).ops.length, 0)
  check('libre: sacarla la quita', si(planEdicion([act({ id: 1, productId: 1 })], []).ops[0]?.op === 'quitar'), 1)
  check('agregar una pieza nueva la crea', si(planEdicion([act({ id: 1, productId: 1 })], [nue(1, 5), nue(2, 1)]).ops.some(o => o.op === 'crear')), 1)

  const comprada = act({ id: 2, productId: 2, shippingStatus: 'camino_usa', costRealUsd: 100 })
  const baja = planEdicion([comprada], [nue(2, 3)]).ops[0]
  check('comprada: bajar la cantidad manda las de más a stock', si(baja?.op === 'sobrante' && baja.unidades === 2 && baja.nueva?.quantity === 3), 1)
  const quita = planEdicion([comprada], [nue(9, 1)]).ops.find(o => o.op === 'sobrante')
  check('comprada: sacarla manda TODAS a stock, nada se pierde', si(quita?.op === 'sobrante' && quita.unidades === 5 && quita.nueva === null), 1)
  check('comprada: subir la cantidad se rechaza', si(planEdicion([comprada], [nue(2, 6)]).error != null), 1)
  check('comprada: cambiar solo el precio es solo el precio', si(planEdicion([comprada], [nue(2, 5, 25)]).ops[0]?.op === 'precio'), 1)
  check('comprada: cambiar el conjunto se rechaza', si(planEdicion(
    [act({ ...comprada, id: 3, productId: 3, bundleItems: [{ nameEs: 'a', quantity: 1 }] })],
    [nue(3, 5, 20, [{ nameEs: 'a', quantity: 2 }])],
  ).error != null), 1)
  check('comprada: el mismo conjunto en otro orden de claves no cuenta como cambio', planEdicion(
    [act({ ...comprada, id: 3, productId: 3, bundleItems: [{ nameEs: 'a', quantity: 1 }] })],
    [nue(3, 5, 20, [{ quantity: 1, nameEs: 'a' }])],
  ).ops.length, 0)

  const entregada = act({ id: 4, productId: 4, shippingStatus: 'entregado', costRealUsd: 50 })
  check('entregada: tal cual no hace nada', planEdicion([entregada], [nue(4, 5)]).ops.length, 0)
  check('entregada: cambiarla se rechaza', si(planEdicion([entregada], [nue(4, 4)]).error != null), 1)
  check('entregada: sacarla se rechaza', si(planEdicion([entregada], []).error != null), 1)

  // El costo de lo que pasa a stock viaja con las unidades y lo que queda es el resto EXACTO.
  const r = repartirSobrante(100, 3, 1)
  check('sobrante: el costo de 1 de 3', r.sobranteUsd ?? -1, 33.33)
  check('sobrante: lo que queda es el resto exacto', r.quedaUsd ?? -1, 66.67)
  let desvio = 0
  for (const [costo, cant, uds] of [[100, 3, 1], [99.99, 7, 3], [0.05, 9, 4], [1234.56, 11, 10]] as const) {
    const x = repartirSobrante(costo, cant, uds)
    desvio += Math.abs((x.sobranteUsd ?? 0) + (x.quedaUsd ?? 0) - costo)
  }
  check('sobrante: nunca se pierde ni sobra un centavo', desvio, 0, 1e-9)
  check('sobrante: sin costo cargado no se inventa', si(repartirSobrante(null, 3, 1).sobranteUsd === null), 1)
  check('el historial dice qué pasó', si(describirOps(planEdicion([comprada], [nue(2, 3)]).ops)[0]?.includes('stock propio') ?? false), 1)

  // Stock propio / presupuesto: lo comprado no tiene adónde ir, así que queda fijo salvo el precio.
  check('sin cliente: quitar una comprada se rechaza', si(motivoEdicionSinCliente([comprada], []) != null), 1)
  check('sin cliente: bajarle unidades se rechaza', si(motivoEdicionSinCliente([comprada], [nue(2, 3)]) != null), 1)
  check('sin cliente: cambiarle el precio vale', si(motivoEdicionSinCliente([comprada], [nue(2, 5, 25)]) == null), 1)
  check('sin cliente: lo libre y lo entregado se editan', si(motivoEdicionSinCliente(
    [act({ id: 1, productId: 1 }), entregada], [nue(1, 2)],
  ) == null), 1)
}

console.log('\nCANCELAR UN PEDIDO')
{
  const si = (b: boolean) => (b ? 1 : 0)
  const base = { tipo: 'cliente', status: 'pedido', items: [{ shippingStatus: 'pendiente', costRealUsd: null }] }
  check('un pedido de cliente confirmado se cancela', si(motivoNoCancelable(base) != null), 0)
  check('un presupuesto no se cancela, se borra', si(motivoNoCancelable({ ...base, status: 'presupuesto' }) != null), 1)
  check('uno ya cancelado no', si(motivoNoCancelable({ ...base, status: 'cancelado' }) != null), 1)
  check('stock propio no', si(motivoNoCancelable({ ...base, tipo: 'propio' }) != null), 1)
  check('con algo ya entregado no se cancela entero', si(motivoNoCancelable({ ...base, items: [{ shippingStatus: 'entregado', costRealUsd: 5 }] }) != null), 1)
  const mixto = resumenCancelacion([
    { shippingStatus: 'pendiente', costRealUsd: null }, { shippingStatus: 'camino_usa', costRealUsd: 40 }, { shippingStatus: 'pendiente', costRealUsd: 10 },
  ])
  check('cuenta lo comprado (aunque siga pendiente con costo)', mixto.compradas, 2)
  check('y lo que nunca se compró', mixto.libres, 1)
  check('sin nada comprado se propone devolver todo', devolucionSugerida(100, { compradas: 0, libres: 2 }), 100)
  check('con algo comprado, nada (los términos: no se reembolsa)', devolucionSugerida(100, mixto), 0)
  check('no se devuelve más de lo cobrado', si(motivoDevolucionInvalida(150, 100) != null), 1)
  check('devolver todo lo cobrado sí', si(motivoDevolucionInvalida(100, 100) != null), 0)
  check('un monto negativo no', si(motivoDevolucionInvalida(-1, 100) != null), 1)
  check('un cancelado no se puede borrar', si(motivoNoEliminable({ tipo: 'cliente', status: 'cancelado', depositUsd: null, movimientos: 0, items: [] }) != null), 1)
}

console.log('\nINCIDENCIAS Y RECLAMOS')
{
  const si = (b: boolean) => (b ? 1 : 0)
  const libre = { shippingStatus: 'pendiente', costRealUsd: null }
  const enCamino = { shippingStatus: 'en_venezuela', costRealUsd: 100 }
  const entregada = { shippingStatus: 'entregado', costRealUsd: 100 }
  check('sin comprar: no disponible, o que el proveedor no la mande', si(tiposPara(libre).join() === 'no_disponible,sin_enviar'), 1)
  check('ya en Venezuela: lo que le pasa a la mercancía', tiposPara(enCamino).length, 4)
  check('comprada y en camino: también "no la mandó"', si(tiposPara({ shippingStatus: 'camino_usa', costRealUsd: 100 })[0] === 'sin_enviar'), 1)
  check('ya en Venezuela ya no se anota "no la mandó"', si(!tiposPara(enCamino).includes('sin_enviar')), 1)
  check('"no la mandó" no frena la compra', si(bloqueaCompra([{ tipo: 'sin_enviar', estado: 'abierta' }])), 0)
  check('"no la mandó" frena la entrega', si(bloqueaEntrega([{ tipo: 'sin_enviar', estado: 'abierta' }])), 1)
  check('"no la mandó" y "llegó incompleta" se anotan por pieza de un conjunto', si(admitePieza('sin_enviar') && admitePieza('faltante')), 1)
  check('"no la mandó" se cierra como llegó, reposición o reembolso', si(resolucionesPara('sin_enviar', 'operacion').join() === 'llego,reposicion,reembolso'), 1)
  const se = sinEnviarDe([
    { tipo: 'sin_enviar', estado: 'abierta', cantidad: 2, pieza: null },
    { tipo: 'sin_enviar', estado: 'resuelta', cantidad: 5, pieza: null },
    { tipo: 'faltante', estado: 'abierta', cantidad: 9, pieza: null },
    { tipo: 'sin_enviar', estado: 'abierta', cantidad: 1, pieza: 'Bujía (B1)' },
  ])
  check('sin enviar: solo los abiertos de ese tipo, línea entera', se.lineaEntera, 2)
  check('sin enviar: por pieza aparte', se.porPieza.get('Bujía (B1)') ?? 0, 1)
  check('una línea de 2 con 2 sin enviar no viene', si(lineaNoViene(2, se)), 1)
  check('una línea de 3 con 2 sin enviar sí viene (en parte)', si(lineaNoViene(3, se)), 0)
  check('etiqueta "2 + 1 pieza sin enviar"', si(textoSinEnviar(se) === '2 + 1 pieza sin enviar'), 1)
  check('sin nada abierto no hay etiqueta', si(textoSinEnviar(sinEnviarDe([])) === null), 1)
  // Stock propio: solo "no la mandó", y se cierra llegando o con el reembolso del proveedor.
  check('propio: solo se anota "no la mandó"', si(tiposParaPropio({ shippingStatus: 'camino_usa', costRealUsd: 50 }).join() === 'sin_enviar'), 1)
  check('propio: ya en Venezuela no se anota nada', tiposParaPropio(enCamino).length, 0)
  check('propio: llegó o reembolso, sin reposición', si(resolucionesPara('sin_enviar', 'operacion', true).join() === 'llego,reembolso'), 1)
  const lineaSE = { quantity: 4, salePrice: 10, costRealUsd: 40 }
  const base = { tipo: 'sin_enviar' as const, origen: 'operacion' as const, cantidad: 1, resolucion: 'reembolso' as const, linea: lineaSE, perdidaUsd: null }
  check('reembolso de "no la mandó" pide lo devuelto', si(motivoResolucionInvalida({ ...base, devueltoProveedorUsd: null }) != null), 1)
  check('un 0 devuelto es un dato', si(motivoResolucionInvalida({ ...base, devueltoProveedorUsd: 0 }) === null), 1)
  check('propio: el reembolso del proveedor vale', si(motivoResolucionInvalida({ ...base, propio: true, devueltoProveedorUsd: 10 }) === null), 1)
  check('propio: no se repone', si(motivoResolucionInvalida({ ...base, resolucion: 'reposicion', propio: true, devueltoProveedorUsd: null }) != null), 1)
  check('una pieza sola de un conjunto se reembolsa si no vino', si(motivoResolucionInvalida({ ...base, cantidad: 6, devueltoProveedorUsd: 5, pieza: 'Bujía (B1)' }) === null), 1)
  check('una pieza sola que el proveedor todavía no mandó no se repone', si(motivoResolucionInvalida({ ...base, resolucion: 'reposicion', devueltoProveedorUsd: null, pieza: 'Bujía (B1)' }) != null), 1)
  check('un faltante de conjunto permite reponer solo el SKU y cuenta unidades de ese SKU', si(motivoResolucionInvalida({ ...base, tipo: 'faltante', resolucion: 'reposicion', cantidad: 6, pieza: 'Bujía (B1)' }) === null), 1)
  check('un faltante dentro de un conjunto no admite reembolso por SKU', si(motivoResolucionInvalida({ ...base, tipo: 'faltante', pieza: 'Bujía (B1)' }) != null), 1)

  // "No vino" SKU por SKU: un conjunto de 2 sets con 2 cables por set y 1 palanca por set.
  const cable = { nameEs: 'Cable', bajajCode: 'C1', quantity: 2, groupName: 'G' }
  const palanca = { nameEs: 'Palanca', bajajCode: 'P1', quantity: 1, groupName: 'G' }
  const conj = { quantity: 2, piezas: [cable, palanca] }
  const nada = sinEnviarDe([])
  const m = (pares: [string, number][]) => new Map(pares)
  const p1 = planNoVino(conj, m([['Cable (C1)', 3]]), nada)
  check('no vino: 3 de 4 cables es una incidencia de ese SKU', si(p1.ok && p1.incidencias.length === 1 && p1.incidencias[0].pieza === 'Cable (C1)' && p1.incidencias[0].cantidad === 3), 1)
  const p2 = planNoVino(conj, m([['Cable (C1)', 4], ['Palanca (P1)', 2]]), nada)
  check('no vino nada de ningún SKU = la línea entera', si(p2.ok && p2.incidencias.length === 1 && p2.incidencias[0].pieza === null && p2.incidencias[0].cantidad === 2), 1)
  check('no vino: no caben más de las que lleva', si(!planNoVino(conj, m([['Cable (C1)', 5]]), nada).ok), 1)
  const ya3 = sinEnviarDe([{ tipo: 'sin_enviar', estado: 'abierta', cantidad: 3, pieza: 'Cable (C1)' }])
  check('no vino: descuenta lo ya anotado', si(!planNoVino(conj, m([['Cable (C1)', 2]]), ya3).ok && planNoVino(conj, m([['Cable (C1)', 1]]), ya3).ok), 1)
  check('no vino: vacío no anota nada', si(!planNoVino(conj, m([]), nada).ok), 1)
  check('no vino: pieza suelta', si((() => { const r = planNoVino({ quantity: 5, piezas: [] }, m([['', 2]]), nada); return r.ok && r.incidencias[0].pieza === null && r.incidencias[0].cantidad === 2 })()), 1)
  const todoPorSku = sinEnviarDe([
    { tipo: 'sin_enviar', estado: 'abierta', cantidad: 4, pieza: 'Cable (C1)' },
    { tipo: 'sin_enviar', estado: 'abierta', cantidad: 2, pieza: 'Palanca (P1)' },
  ])
  check('sin ningún SKU, la línea no viene', si(lineaNoViene(2, todoPorSku, conj.piezas)), 1)
  check('con un SKU que sí vino, la línea viene', si(lineaNoViene(2, ya3, conj.piezas)), 0)

  // Reembolsar un SKU: baja en el snapshot por set; lo devuelto sale del costo.
  const r1 = planReembolsoPieza({ quantity: 2, costRealUsd: 30, piezas: conj.piezas }, 'Cable (C1)', 2, 8)
  check('reembolso de SKU: 2 de 4 cables deja 1 por set', si(r1.ok && r1.piezasNuevas.find(p => p.bajajCode === 'C1')?.quantity === 1), 1)
  check('reembolso de SKU: lo devuelto sale del costo', r1.ok ? (r1.costRealNuevo ?? -1) : -1, 22)
  check('reembolso de SKU: sin pérdida (lo no devuelto queda en lo que llegó)', r1.ok ? r1.perdidaUsd : -1, 0)
  const rd = planReembolsoPieza({ quantity: 2, costRealUsd: 30, piezas: conj.piezas }, 'Cable (C1)', 3, 0)
  if (!rd.ok) throw new Error(rd.error)
  check('reembolso de SKU: 3 de 4 en 2 sets pasa a 1 set', rd.sets, 1)
  check('reembolso de SKU: 3 de 4 en 2 sets deja 1 cable', rd.piezasNuevas.find(x => x.nameEs === 'Cable')!.quantity, 1)
  const r2 = planReembolsoPieza({ quantity: 2, costRealUsd: 30, piezas: conj.piezas }, 'Palanca (P1)', 2, 5)
  check('reembolso de SKU: todo el SKU lo saca del conjunto', si(r2.ok && r2.piezasNuevas.length === 1 && !r2.quitaLinea), 1)
  const r3 = planReembolsoPieza({ quantity: 1, costRealUsd: 10, piezas: [palanca] }, 'Palanca (P1)', 1, 4)
  check('reembolso de SKU: sin piezas, la línea sale y lo no devuelto es pérdida', si(r3.ok && r3.quitaLinea && r3.perdidaUsd === 6), 1)
  check('pérdida = costo − lo que devolvió el proveedor', perdidaTrasDevolucion(10, 7.5), 2.5)
  check('si devolvió todo (o más) no hay pérdida', perdidaTrasDevolucion(10, 12), 0)
  check('entregada: solo reclamos, y el defecto de fábrica se admite', si(tiposPara(entregada).includes('defecto') && !tiposPara(entregada).includes('perdida')), 1)
  check('lo de una línea entregada es un reclamo del cliente', si(origenPara(entregada) === 'cliente'), 1)
  check('lo de una en camino lo detecté yo', si(origenPara(enCamino) === 'operacion'), 1)
  check('un reclamo del cliente puede no proceder', si(resolucionesPara('danada', 'cliente').includes('rechazado')), 1)
  check('lo que detecto yo no se "rechaza"', si(resolucionesPara('danada', 'operacion').includes('rechazado')), 0)
  check('un no disponible se cierra cambiándolo', si(resolucionesPara('no_disponible', 'operacion').includes('sustituida')), 1)

  // Un conjunto casi nunca falla entero: falta UN SKU, y quitarlo al editar cierra solo ese problema.
  const disco = { nameEs: 'Disco', bajajCode: 'JA1' }
  const resorte = { nameEs: 'Resorte', bajajCode: null }
  const abiertasConj = [
    { id: 1, tipo: 'no_disponible', pieza: etiquetaPieza(disco) },
    { id: 2, tipo: 'no_disponible', pieza: etiquetaPieza(resorte) },
    { id: 3, tipo: 'no_disponible', pieza: null },
    { id: 4, tipo: 'danada', pieza: etiquetaPieza(disco) },
  ]
  check('la pieza se nombra con su código', si(etiquetaPieza(disco) === 'Disco (JA1)' && etiquetaPieza(resorte) === 'Resorte'), 1)
  check('quitar solo el SKU que falta cierra solo esa incidencia', si(cerradosPorEdicion(abiertasConj, [resorte]).join() === '1'), 1)
  check('quitar otra pieza no cierra nada', cerradosPorEdicion(abiertasConj, [disco, resorte]).length, 0)
  check('si la pieza sigue en el conjunto, sigue frenando la compra', si(cerradosPorEdicion(abiertasConj, [disco]).includes(1)), 0)
  check('lo de la línea entera no se cierra al cambiar el conjunto', si(cerradosPorEdicion(abiertasConj, []).includes(3)), 0)
  check('solo un "no disponible" se cierra por quitarlo', si(cerradosPorEdicion(abiertasConj, []).includes(4)), 0)

  check('algo abierto frena la entrega', si(bloqueaEntrega([{ tipo: 'faltante', estado: 'abierta' }])), 1)
  check('algo ya resuelto no', si(bloqueaEntrega([{ tipo: 'faltante', estado: 'resuelta' }])), 0)
  check('un no disponible abierto frena la compra', si(bloqueaCompra([{ tipo: 'no_disponible', estado: 'abierta' }])), 1)
  check('una dañada abierta no frena una compra', si(bloqueaCompra([{ tipo: 'danada', estado: 'abierta' }])), 0)

  check('pérdida sugerida: 2 de 5 de $100', perdidaSugerida(100, 5, 2), 40)
  const linea = { quantity: 5, salePrice: 20, costRealUsd: 100 }
  const p = planReembolso(linea, 2, 40)
  check('reembolsar 2 de 5: quedan 3', p.quedan, 3)
  check('…la línea conserva el costo de las 3 que quedan', p.costRealNuevo ?? -1, 60)
  check('…y baja lo vendido 2 × $20', p.bajaVentaUsd, 40)
  check('…el costo de la línea más la pérdida es lo que se pagó', (p.costRealNuevo ?? 0) + p.perdidaUsd, 100)
  check('reembolsar las 5 quita la línea', si(planReembolso(linea, 5, 100).quitaLinea), 1)
  check('…y el costo entero queda como pérdida del pedido', planReembolso(linea, 5, 100).perdidaUsd, 100)
  check('línea sin costo cargado: no hay costo que sacar', si(planReembolso({ ...linea, costRealUsd: null }, 2, 0).costRealNuevo === null), 1)

  const res = (resolucion: Resolucion, cantidad = 2, over: object = {}) => motivoResolucionInvalida({
    tipo: 'danada', origen: 'operacion', cantidad, resolucion, linea, perdidaUsd: null, ...over,
  })
  check('reponer 2 de 5 es válido', si(res('reposicion') != null), 0)
  check('reembolsar más de lo que tiene la línea no', si(res('reembolso', 6) != null), 1)
  check('"no procede" no aplica a algo que detecté yo', si(res('rechazado') != null), 1)
  check('reponer sin línea no se puede (ya no está)', si(res('reposicion', 2, { linea: null }) != null), 1)
  check('una pérdida negativa no', si(res('reembolso', 2, { perdidaUsd: -5 }) != null), 1)

  const entregadoAt = new Date('2026-10-01T12:00:00Z')
  check('reclamo a las 47 h: dentro del plazo', si(dentroDePlazo(entregadoAt, 48, new Date('2026-10-03T11:00:00Z'))), 1)
  check('a las 49 h: fuera', si(dentroDePlazo(entregadoAt, 48, new Date('2026-10-03T13:00:00Z'))), 0)
  check('sin fecha de entrega no se puede decir que se pasó', si(dentroDePlazo(null, 48)), 1)
}

console.log('\nMARGEN CON PÉRDIDAS Y CANCELACIONES')
{
  const si = (b: boolean) => (b ? 1 : 0)
  const linea: LineaMargen = { ventaUsd: 100, costoUsd: 60, costoReal: true, entregada: true, entregadaAt: new Date('2026-10-10T12:00:00Z') }
  const sin = margenDePedido([linea])
  const con = margenDePedido([linea], { perdidasUsd: 25, ultimaAt: new Date('2026-10-11T12:00:00Z') })
  check('sin pérdidas: margen 40', sin.margenUsd ?? -1, 40)
  check('una pérdida de $25 es costo del pedido', con.costoUsd, 85)
  check('…y baja el margen a 15', con.margenUsd ?? -1, 15)
  check('…y se informa aparte', con.perdidasUsd, 25)
  const vacio = margenDePedido([], { perdidasUsd: 30, ultimaAt: new Date('2026-10-11T12:00:00Z') })
  check('un pedido reembolsado entero termina en pérdida', vacio.margenUsd ?? 0, -30)
  check('…y está cerrado (no queda "en curso" para siempre)', si(vacio.estado !== 'en_curso'), 1)
  check('…en la fecha de la pérdida', si(vacio.entregadoAt?.toISOString() === '2026-10-11T12:00:00.000Z'), 1)
  check('sin líneas ni pérdidas no inventa nada', si(margenDePedido([]).estado === 'en_curso'), 1)

  const meses = resultadoPorMes(
    [{ margen: sin, fecha: new Date('2026-10-10T16:00:00Z') }],
    [{ fecha: new Date('2026-10-11T16:00:00Z'), categoria: 'gasto_operativo', monto: 10 }],
    [{ fecha: new Date('2026-10-12T16:00:00Z'), retenidoUsd: 45 }, { fecha: new Date('2026-11-02T16:00:00Z'), retenidoUsd: 5 }],
  )
  const oct = meses.find(m => m.mes === '2026-10')!
  check('lo que se quedó de un cancelado suma al mes en que se canceló', oct.cancelacionesUsd, 45)
  check('resultado = margen + cancelados − gastos', oct.resultadoUsd, 75)
  check('un mes con solo cancelaciones aparece', meses.find(m => m.mes === '2026-11')?.resultadoUsd ?? -1, 5)
}

console.log('\nENTREGAR CONTRA EL SALDO')
{
  const si = (b: boolean) => (b ? 1 : 0)
  check('saldo = total − cobrado', saldoReal([{ salePrice: 50, quantity: 2 }], 60), 40)
  check('sin cobrar nada, todo el total', saldoReal([{ salePrice: 50, quantity: 2 }], null), 100)
  check('cobrado de más = saldo a favor (negativo)', saldoReal([{ salePrice: 50, quantity: 1 }], 70), -20)
  check('un centavo de redondeo no es deuda', si(debeSaldo(0.01)), 0)
  check('dos centavos sí', si(debeSaldo(0.02)), 1)
  check('todo entregado = entregado sin pagar', si(situacionDeCobro([{ shippingStatus: 'entregado' }, { shippingStatus: 'entregado' }]) === 'entregado'), 1)
  check('algo entregado = parcial', si(situacionDeCobro([{ shippingStatus: 'entregado' }, { shippingStatus: 'camino_usa' }]) === 'parcial'), 1)
  check('nada entregado = en tránsito (lo normal)', si(situacionDeCobro([{ shippingStatus: 'camino_usa' }]) === 'en_transito'), 1)
  check('lo de un cliente se entrega desde su pedido', si(seEntregaDesdeElPedido('cliente')), 1)
  check('el stock propio se cierra en la caja', si(seEntregaDesdeElPedido('propio')), 0)
  check('recibida y sin problemas: se entrega', si(motivoNoEntregable({ shippingStatus: 'en_venezuela', incidencias: [] }) === null), 1)
  check('en camino no se entrega', si(motivoNoEntregable({ shippingStatus: 'camino_venezuela', incidencias: [] }) === null), 0)
  check('con un problema abierto no se entrega', si(motivoNoEntregable({ shippingStatus: 'en_venezuela', incidencias: [{ tipo: 'danada', estado: 'abierta' }] }) === null), 0)
  check('un problema ya resuelto no frena', si(motivoNoEntregable({ shippingStatus: 'en_venezuela', incidencias: [{ tipo: 'danada', estado: 'resuelta' }] }) === null), 1)
}

console.log('\nTIEMPOS REALES POR ETAPA')
{
  const si = (b: boolean) => (b ? 1 : 0)
  const d = (n: number) => new Date(Date.UTC(2026, 9, 1 + n))
  const ev = (itemId: number, desde: string, hacia: string, dia: number) => ({ itemId, desde, hacia, at: d(dia) })
  const eventos = [
    ev(1, 'pendiente', 'camino_shoppre', 0), ev(1, 'camino_shoppre', 'en_shoppre', 3), ev(1, 'en_shoppre', 'camino_usa', 5),
    ev(2, 'pendiente', 'camino_shoppre', 0), ev(2, 'camino_shoppre', 'en_shoppre', 5),
  ]
  const tramos = tiemposPorTramo(eventos)
  const t = tramos.find(x => x.tramo === 'camino_shoppre→en_shoppre')!
  check('un tramo recorrido por dos líneas: n', t.n, 2)
  check('…promedio de 3 y 5 días', t.promedioDias, 4)
  check('…el otro tramo, 2 días', tramos.find(x => x.tramo === 'en_shoppre→camino_usa')?.medianaDias ?? -1, 2)
  check('en el orden del recorrido', si(tramos[0].tramo === 'camino_shoppre→en_shoppre'), 1)
  const total = tiempoDeCompraA(eventos, 'en_shoppre')!
  check('de comprado a llegar a Shoppre: promedio', total.promedioDias, 4)
  check('…mínimo', total.minDias, 3)
  check('una línea que no llegó no cuenta', total.n, 2)
  check('sin llegadas no hay estadística', si(tiempoDeCompraA([ev(1, 'pendiente', 'camino_shoppre', 0)], 'en_venezuela') === null), 1)
  // Un retroceso (se corrigió un error) no es un tramo.
  const retro = tiemposPorTramo([ev(3, 'pendiente', 'camino_usa', 0), ev(3, 'camino_usa', 'en_usa', 2), ev(3, 'en_usa', 'camino_usa', 3)])
  check('un retroceso no cuenta como tramo', retro.length, 1)
  // Un hueco en la cadena (falta un cambio) no se mide como si fuera continuo.
  const hueco = tiemposPorTramo([ev(4, 'pendiente', 'camino_usa', 0), ev(4, 'en_usa', 'camino_venezuela', 9)])
  check('con un hueco en el historial no se inventa el tramo', hueco.length, 0)

  // Separación por ruta: express directo (12 d), aéreo (42 d) y marítimo (llegadaAt ?? entregadoAt).
  check('rutaTiempoDeEnvio: express directo', si(rutaTiempoDeEnvio({ modo: 'express', reenvio: 'shoppre' }) === 'express_directo'), 1)
  check('rutaTiempoDeEnvio: express por USA', si(rutaTiempoDeEnvio({ modo: 'express', reenvio: 'por_kilo' }) === 'express_usa'), 1)
  check('rutaTiempoDeEnvio: aéreo', si(rutaTiempoDeEnvio({ modo: 'aereo', reenvio: 'shoppre' }) === 'aereo'), 1)
  check('rutaTiempoDeEnvio: marítimo', si(rutaTiempoDeEnvio({ modo: 'maritimo_cbm', reenvio: 'shoppre' }) === 'maritimo_cbm'), 1)

  const porRuta = tiemposPorRuta(
    [
      { ...ev(10, 'pendiente', 'camino_shoppre', 0), ruta: 'express_directo' },
      { ...ev(10, 'camino_shoppre', 'en_venezuela', 12), ruta: 'express_directo' },
      { ...ev(20, 'pendiente', 'camino_shoppre', 0), ruta: 'aereo' },
      { ...ev(20, 'camino_shoppre', 'en_usa', 10), ruta: 'aereo' },
      { ...ev(20, 'en_usa', 'en_venezuela', 42), ruta: 'aereo' },
    ],
    [
      { createdAt: d(0), llegadaAt: d(55), entregadoAt: d(58) },
      { createdAt: d(10), llegadaAt: null, entregadoAt: d(75) },
      // Inválido: llegada anterior a creación → se ignora.
      { createdAt: d(30), llegadaAt: d(20), entregadoAt: null },
      // Sin fecha de llegada ni entrega → se ignora.
      { createdAt: d(30), llegadaAt: null, entregadoAt: null },
    ],
  )
  check('tiemposPorRuta: devuelve 3 rutas con datos (sin express_usa)', porRuta.length, 3)
  const rExp = porRuta.find(r => r.ruta === 'express_directo')!
  const rAer = porRuta.find(r => r.ruta === 'aereo')!
  const rMar = porRuta.find(r => r.ruta === 'maritimo_cbm')!
  check('tiemposPorRuta: express directo 12 d (no mezclado con aéreo)', rExp.total?.medianaDias ?? -1, 12)
  check('tiemposPorRuta: aéreo 42 d (no mezclado con express)', rAer.total?.medianaDias ?? -1, 42)
  check('tiemposPorRuta: marítimo ignora inválidas y toma n=2', rMar.total?.n ?? -1, 2)
  check('tiemposPorRuta: marítimo mediana de 55 y 65 d', rMar.total?.medianaDias ?? -1, 60)
  check('tiemposPorRuta: marítimo min 55 d', rMar.total?.minDias ?? -1, 55)
  check('tiemposPorRuta: marítimo max 65 d', rMar.total?.maxDias ?? -1, 65)
  check('tiemposPorRuta: marítimo sin tramos intermedios', rMar.tramos.length, 0)
}

console.log('\nDEVOLUCIÓN AL CLIENTE (lo que se lee del formulario)')
{
  const si = (b: boolean) => (b ? 1 : 0)
  const fd = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f }
  const vacio = leerDevolucion(fd({}))
  check('vacío = no se devuelve nada', si(vacio.ok && vacio.devolucion === null), 1)
  const cero = leerDevolucion(fd({ devolverUsd: '0' }))
  check('0 = no se devuelve nada', si(cero.ok && cero.devolucion === null), 1)
  check('un texto ilegible se rechaza, no se toma por vacío', si(!leerDevolucion(fd({ devolverUsd: 'abc' })).ok), 1)
  const efectivo = leerDevolucion(fd({ devolverUsd: '25.5', devolverMetodo: 'Efectivo USD' }))
  check('en efectivo: monto', efectivo.ok && efectivo.devolucion ? efectivo.devolucion.monto : -1, 25.5)
  check('…sin Bs', si(efectivo.ok && efectivo.devolucion?.bs === null), 1)
  check('sin método no se devuelve', si(!leerDevolucion(fd({ devolverUsd: '10' })).ok), 1)
  check('en Bs piden los bolívares', si(!leerDevolucion(fd({ devolverUsd: '10', devolverMetodo: 'Pago móvil / Transferencia Bs' })).ok), 1)
  const enBs = leerDevolucion(fd({ devolverUsd: '10', devolverMetodo: 'Pago móvil / Transferencia Bs', devolverBs: '1000' }))
  check('en Bs se anotan los entregados tal cual', enBs.ok && enBs.devolucion?.bs ? enBs.devolucion.bs.montoBs : -1, 1000)
  check('…y la tasa sale de Bs ÷ dólares, no se pide', enBs.ok && enBs.devolucion?.bs ? enBs.devolucion.bs.tasaBs : -1, 100)
}

console.log('\nEMBUDO DE PRESUPUESTOS')
{
  const si = (b: boolean) => (b ? 1 : 0)
  const ahora = new Date('2026-10-20T15:00:00Z')
  const hace = (d: number) => new Date(ahora.getTime() - d * 24 * 3600 * 1000)
  const p = (status: string, dias: number, perdido = false) =>
    ({ status, createdAt: hace(dias), cotizadoAt: null, perdidoAt: perdido ? hace(1) : null })
  const e = embudo([p('pedido', 20), p('cancelado', 20), p('presupuesto', 20, true), p('presupuesto', 20), p('presupuesto', 2)], 7, ahora)
  check('confirmados (un cancelado también se había confirmado)', e.confirmados, 2)
  check('perdidos', e.perdidos, 1)
  check('vencidos sin respuesta', e.vencidos, 1)
  check('abiertos', e.abiertos, 1)
  check('conversión sobre los decididos: 2 de 4', e.conversionPct ?? -1, 50)
  check('un perdido todavía vigente cuenta como perdido', si(cierreDe(p('presupuesto', 1, true), 7, ahora) === 'perdido'), 1)
  check('sin decididos no hay conversión', si(embudo([p('presupuesto', 1)], 7, ahora).conversionPct === null), 1)
  const viejo = { ...p('presupuesto', 100), createdAt: hace(100) }
  check('la ventana deja afuera lo viejo', embudo([viejo, p('presupuesto', 2)], 7, ahora, 90).total, 1)
}

console.log('\nCAJAS PARADAS')
{
  const si = (b: boolean) => (b ? 1 : 0)
  const ahora = new Date('2026-10-20T15:00:00Z')
  const hace = (d: number) => new Date(ahora.getTime() - d * 24 * 3600 * 1000)
  const l = (s: string, d: number | null) => ({ shippingStatus: s, shippingStatusAt: d == null ? null : hace(d) })
  check('se mide desde el último cambio de cualquier línea', diasSinMoverse([l('en_usa', 20), l('camino_usa', 3)], ahora) ?? -1, 3)
  check('una línea ya entregada también cuenta como movimiento', diasSinMoverse([l('entregado', 1), l('en_venezuela', 30)], ahora) ?? -1, 1)
  check('todo entregado: la caja terminó', si(diasSinMoverse([l('entregado', 40)], ahora) === null), 1)
  check('sin fechas no se inventa', si(diasSinMoverse([l('en_usa', null)], ahora) === null), 1)
}

console.log('\nSERVIR CON LO DEL DEPÓSITO')
{
  const si = (b: boolean) => (b ? 1 : 0)
  const libre = { productId: 7, ensambleId: null, quantity: 2, envioId: null, shippingStatus: 'pendiente', costRealUsd: null, desdeStock: false }
  const conjunto = { productId: null, ensambleId: 3, quantity: 1, envioId: null, shippingStatus: 'pendiente', costRealUsd: null, desdeStock: false }
  const pedido = { tipo: 'cliente', status: 'pedido' }
  const hay = [{ unidades: 2, stock: 3, costoUnitUsd: 4.5 }]
  check('pieza suelta libre con stock: se sirve', si(motivoNoServible(libre, pedido, hay) === null), 1)
  check('no alcanza el stock', si(motivoNoServible(libre, pedido, [{ unidades: 2, stock: 1, costoUnitUsd: 4.5 }]) !== null), 1)
  check('sin costo cargado no se sirve (vacío no es cero)', si(motivoNoServible(libre, pedido, [{ unidades: 2, stock: 3, costoUnitUsd: null }]) !== null), 1)
  check('ya comprada no se sirve', si(motivoNoServible({ ...libre, costRealUsd: 9 }, pedido, hay) !== null), 1)
  check('en una caja no se sirve', si(motivoNoServible({ ...libre, envioId: 4 }, pedido, hay) !== null), 1)
  check('un conjunto con todas sus piezas en stock y costo: se sirve', si(motivoNoServible(conjunto, pedido, [
    { etiqueta: 'DK201161', unidades: 1, stock: 2, costoUnitUsd: 9.16 },
    { etiqueta: 'JH171017', unidades: 1, stock: 3, costoUnitUsd: 0.27 },
  ]) === null), 1)
  check('un conjunto al que le falta stock en una pieza: no se sirve', si(motivoNoServible(conjunto, pedido, [
    { etiqueta: 'DK201161', unidades: 1, stock: 2, costoUnitUsd: 9.16 },
    { etiqueta: 'JH171017', unidades: 1, stock: 0, costoUnitUsd: 0.27 },
  ]) !== null), 1)
  check('un conjunto al que le falta costo en una pieza: no se sirve', si(motivoNoServible(conjunto, pedido, [
    { etiqueta: 'DK201161', unidades: 1, stock: 2, costoUnitUsd: 9.16 },
    { etiqueta: 'JH171017', unidades: 1, stock: 3, costoUnitUsd: null },
  ]) !== null), 1)
  check('un conjunto con una pieza sin reconocer en el catálogo: no se sirve', si(motivoNoServible(conjunto, pedido, [
    { etiqueta: 'DK201161', unidades: 1, stock: 2, costoUnitUsd: 9.16 },
  ], ['SKU-DESCONOCIDO']) !== null), 1)
  check('un conjunto sin piezas identificadas: no se sirve', si(motivoNoServible(conjunto, pedido, []) !== null), 1)
  check('un presupuesto sin confirmar no se sirve', si(motivoNoServible(libre, { tipo: 'cliente', status: 'presupuesto' }, hay) !== null), 1)
  check('el costo de la línea es el del inventario × cantidad', costoDeLinea(4.5, 2), 9)
  check('el costo de un conjunto suma el inventario de todas sus piezas', costoDePiezas([
    { costoUnitUsd: 9.16, unidades: 1 },
    { costoUnitUsd: 0.27, unidades: 1 },
  ]), 9.43)
  check('juegos en depósito toma el cuello de botella del conjunto', juegosEnDeposito([
    { stock: 2, unidades: 1 },
    { stock: 5, unidades: 2 },
  ], 1), 2)
  check('juegos en depósito con cantidadLinea > 1 divide por juego', juegosEnDeposito([
    { stock: 6, unidades: 4 }, // 2 por juego × 2 juegos = 4 → 6/2 = 3 juegos posibles
  ], 2), 3)

  // Una línea servida no se quita ni cambia de cantidad ni de piezas (se devuelve al depósito primero); el precio sí.
  const servida: LineaActual = {
    id: 1, productId: 7, ensambleId: null, quantity: 2, salePrice: 10, bundleItems: null,
    shippingStatus: 'en_venezuela', costRealUsd: 9, nombre: 'Bujía', desdeStock: true,
  }
  const nueva = (q: number, precio: number): LineaNueva => ({ productId: 7, ensambleId: null, quantity: q, salePrice: precio, bundleItems: null })
  check('servida: no se quita', si(planEdicion([servida], []).error !== null), 1)
  check('servida: no baja la cantidad', si(planEdicion([servida], [nueva(1, 10)]).error !== null), 1)
  const precio = planEdicion([servida], [nueva(2, 12)])
  check('servida: el precio sí cambia', si(precio.error === null && precio.ops[0]?.op === 'precio'), 1)
  check('servida: la pantalla no deja quitarla', si(permisoDeLinea(servida).puedeQuitar === false), 1)
  check('con una línea servida el pedido no se cancela', si(motivoNoCancelable({ tipo: 'cliente', status: 'pedido', items: [servida] }) !== null), 1)

  const servidaConj: LineaActual = {
    id: 2, productId: null, ensambleId: 4314, quantity: 1, salePrice: 14,
    bundleItems: [{ bajajCode: 'DK201161', nameEs: 'Sensor', quantity: 1 }, { bajajCode: 'JH171017', nameEs: 'O Ring', quantity: 1 }],
    shippingStatus: 'en_venezuela', costRealUsd: 9.43, nombre: 'Petrol Level Sensor', desdeStock: true,
  }
  check('servida conjunto: no deja cambiar las piezas del conjunto', si(planEdicion([servidaConj], [{
    productId: null, ensambleId: 4314, quantity: 1, salePrice: 14,
    bundleItems: [{ bajajCode: 'DK201161', nameEs: 'Sensor', quantity: 1 }],
  }]).error !== null), 1)
  check('servida conjunto: sí deja cambiar el precio', si(planEdicion([servidaConj], [{
    productId: null, ensambleId: 4314, quantity: 1, salePrice: 15,
    bundleItems: servidaConj.bundleItems,
  }]).error === null), 1)
}

console.log('\nRECEPCIÓN (esperado, reparto, cierre, stepper)')
// Se cuenta por código, no por línea: un conjunto se abre en sus piezas (× la cantidad de la
// línea) y la misma pieza en dos pedidos queda en una sola fila. El cierre reparte lo contado.
{
  const si = (b: boolean) => (b ? 1 : 0)
  const nada = { lineaEntera: 0, porPieza: new Map<string, number>() }
  const bp = (bajajCode: string | null, nameEs: string, quantity: number, productId: number | null = null) =>
    ({ nameEs, bajajCode, quantity, groupName: 'G', productId })
  let id = 0
  const linea = (o: Partial<LineaCaja>): LineaCaja => ({
    itemId: ++id, pedidoId: id, propio: false, orden: id, shippingStatus: 'camino_venezuela', quantity: 1,
    nombre: 'Bujía', codigo: 'B1', productId: 1, piezas: [], sinEnviarManual: nada, sinEnviarRecepcion: nada, ...o,
  })
  const esperado = (ls: LineaCaja[]) => esperadoDeRecepcion(ls.flatMap(pendienteDeLinea))
  const de = (fs: { codigo: string; esperado: number }[], k: string) => fs.find(f => f.codigo === k)?.esperado ?? 0

  const kit = (o: Partial<LineaCaja> = {}) => linea({ nombre: 'Kit', codigo: null, productId: null, quantity: 3, piezas: [bp('B1', 'Bujía', 1, 1), bp(null, 'Arandela', 2, 2)], ...o })
  const e1 = esperado([linea({ quantity: 2 }), kit()])
  check('esperado: suelta + dentro de un conjunto se suman por código', de(e1, 'B1'), 5)
  check('esperado: sin código se cuenta por nombre × cantidad del conjunto', de(e1, 'Arandela'), 6)
  check('esperado: el conjunto en sí no es una fila', e1.length, 2)

  // Lo que el proveedor avisó que no mandó no se espera; el backorder que dejó una recepción, sí.
  const manual = { lineaEntera: 1, porPieza: new Map([['Arandela', 2]]) }
  const e2 = esperado([linea({ quantity: 2, sinEnviarManual: { lineaEntera: 1, porPieza: new Map() } }), kit({ sinEnviarManual: manual })])
  check('sin enviar a mano: la bujía espera 5 − 1 suelta − 1 del set', de(e2, 'B1'), 3)
  check('sin enviar a mano: arandela 6 − 2 del set − 2 sueltas', de(e2, 'Arandela'), 2)
  check('sin enviar a mano: nunca espera menos de 0', esperado([linea({ sinEnviarManual: { lineaEntera: 5, porPieza: new Map() } })]).length, 0)
  const back = { lineaEntera: 2, porPieza: new Map<string, number>() }
  check('backorder de una recepción: se espera aunque no llegó la línea', de(esperado([linea({ quantity: 2, sinEnviarRecepcion: back })]), 'B1'), 2)
  check('ya llegada: espera solo su backorder', de(esperado([linea({ quantity: 6, shippingStatus: 'en_venezuela', sinEnviarRecepcion: back })]), 'B1'), 2)
  check('ya llegada sin backorder (caja vieja): no pide conteo', esperado([linea({ quantity: 6, shippingStatus: 'entregado' })]).length, 0)
  check('backorder de UNA pieza del conjunto ya llegado', de(esperado([kit({ shippingStatus: 'en_venezuela', sinEnviarRecepcion: { lineaEntera: 0, porPieza: new Map([['Arandela', 1]]) } })]), 'Arandela'), 1)

  // Marítimo: lo resuelto antes se resta. Lo contado, y lo faltante salvo que quedó en backorder.
  const mar = [{ clave: 'M1', codigo: 'M1', nombre: 'Filtro', productId: 9, etiqueta: null, unidades: 10 }]
  check('marítimo: backorder espera lo que faltó', de(esperadoDeRecepcion(mar, [{ codigo: 'M1', esperado: 10, contado: 7, decision: 'backorder' }]), 'M1'), 3)
  check('marítimo: faltante definitivo no se espera más', esperadoDeRecepcion(mar, [{ codigo: 'M1', esperado: 10, contado: 7, decision: 'faltante' }]).length, 0)
  check('marítimo: un sobrante no resta de más', esperadoDeRecepcion(mar, [{ codigo: 'M1', esperado: 10, contado: 12, decision: null }]).length, 0)

  // Reparto: cliente viejo antes que nuevo, propio último.
  const viejo = linea({ quantity: 2, orden: 1 })
  const nuevo = linea({ quantity: 2, orden: 5 })
  const propio = linea({ quantity: 2, orden: 0, propio: true })
  const r = repartirConteo([propio, nuevo, viejo], new Map([['B1', 3]]))
  const cubre = (l: LineaCaja) => r.lineas.find(c => c.linea === l)!.piezas[0].cubierto
  check('reparto: el cliente más viejo completo', cubre(viejo), 2)
  check('reparto: el más nuevo con lo que queda', cubre(nuevo), 1)
  check('reparto: el propio absorbe primero el faltante', cubre(propio), 0)
  check('reparto: sobrante cuando sobra', repartirConteo([viejo], new Map([['B1', 5]])).sobrante.get('B1') ?? 0, 3)
  // Al escanear: la unidad N va a quien el cierre le daría la N.
  const va = (desde: number, hasta: number) => destinoDeUnidades([propio, nuevo, viejo], 'B1', desde, hasta).map(d => `${d.pedidoId ?? 'stock'}x${d.unidades}`).join(' ')
  check('escanear: las 2 primeras son del más viejo', si(va(0, 2) === `${viejo.pedidoId}x2`), 1)
  check('escanear: una bolsa de 3 se parte entre viejo y nuevo', si(va(1, 4) === `${viejo.pedidoId}x1 ${nuevo.pedidoId}x2`), 1)
  check('escanear: después de los clientes, lo propio y lo que sobra va a stock', si(va(4, 8) === 'stockx4'), 1)

  // Estado de fila y progreso de la caja (reglas puras del aviso de lectura).
  check('estadoFila: null con esperado > 0 → sin_contar', si(estadoFila(null, 3) === 'sin_contar'), 1)
  check('estadoFila: 0 de 3 → falta', si(estadoFila(0, 3) === 'falta'), 1)
  check('estadoFila: 1 de 3 → falta', si(estadoFila(1, 3) === 'falta'), 1)
  check('estadoFila: 3 de 3 → completa', si(estadoFila(3, 3) === 'completa'), 1)
  check('estadoFila: 4 de 3 → sobra', si(estadoFila(4, 3) === 'sobra'), 1)
  check('estadoFila: esperado 0 → no_esperada', si(estadoFila(1, 0) === 'no_esperada' && estadoFila(null, 0) === 'no_esperada'), 1)
  const prog = progresoRecepcion([
    { esperado: 3, contado: 1 },   // faltan 2
    { esperado: 2, contado: 2 },   // completa
    { esperado: 1, contado: 4 },   // sobran 3 (no inflan contadas)
    { esperado: 4, contado: null }, // sin contar → faltan 4
    { esperado: 0, contado: 2 },   // no esperada → sobran 2
  ])
  check('progreso: esperadas suma solo esperado', prog.esperadas, 10)
  check('progreso: contadas no cuenta sobras', prog.contadas, 4)
  check('progreso: faltan incluye sin contar', prog.faltan, 6)
  check('progreso: sobran incluye de más y no esperadas', prog.sobran, 5)
  check('progreso: sinContar cuenta solo las nulas', prog.sinContar, 1)

  // Cierre: puedeCerrar.
  const fila = (o: Partial<FilaRecepcion> = {}): FilaRecepcion => ({ codigo: 'B1', productId: 1, nombre: 'Bujía', esperado: 2, contado: 2, decision: null, ...o })
  check('puedeCerrar: todo contado y completo', si(puedeCerrar([fila()]) === null), 1)
  check('puedeCerrar: sin contar frena', si(puedeCerrar([fila({ contado: null })]) !== null), 1)
  check('puedeCerrar: faltante sin decidir frena', si(puedeCerrar([fila({ contado: 1 })]) !== null), 1)
  check('puedeCerrar: faltante decidido pasa', si(puedeCerrar([fila({ contado: 1, decision: 'backorder' })]) === null), 1)
  check('puedeCerrar: sin identificar contada frena', si(puedeCerrar([fila(), fila({ codigo: null, productId: null, esperado: 0, contado: 1 })]) !== null), 1)
  check('puedeCerrar: fuera del catálogo contada frena', si(puedeCerrar([fila({ productId: null, esperado: 0, contado: 1 })]) !== null), 1)
  check('puedeCerrar: descartada (contada en 0) no frena', si(puedeCerrar([fila(), fila({ codigo: 'DX1', productId: null, esperado: 0, contado: 0 })]) === null), 1)
  check('puedeCerrar: recepción vacía no cierra', si(puedeCerrar([]) !== null), 1)

  // planCierre aéreo: cliente con faltante definitivo y otro con backorder; propio con stock.
  const cli = linea({ codigo: 'F1', nombre: 'Filtro', productId: 7, quantity: 4, orden: 1 })
  const cli2 = linea({ codigo: 'P1', nombre: 'Pastilla', productId: 8, quantity: 3, orden: 2 })
  const pro = linea({ codigo: 'F1', nombre: 'Filtro', productId: 7, quantity: 2, propio: true })
  const plan = planCierre([
    fila({ codigo: 'F1', productId: 7, esperado: 6, contado: 5, decision: 'faltante' }),
    fila({ codigo: 'P1', productId: 8, esperado: 3, contado: 1, decision: 'backorder' }),
    fila({ codigo: 'X9', productId: 99, esperado: 0, contado: 2 }),
  ], { modo: 'aereo', lineas: [cli, cli2, pro] })
  const etapa = (l: LineaCaja) => plan.etapas.find(e => e.itemId === l.itemId)?.hacia ?? '—'
  const inc = (l: LineaCaja) => plan.incidencias.filter(i => i.itemId === l.itemId).map(i => `${i.tipo}:${i.cantidad}`).join()
  check('cierre: cliente cubierto → en_venezuela', si(etapa(cli) === 'en_venezuela'), 1)
  check('cierre: el faltante cae en el propio (sin incidencia)', si(inc(cli) === '' && inc(pro) === ''), 1)
  check('cierre: propio → entregado', si(etapa(pro) === 'entregado'), 1)
  check('cierre: propio suma al stock solo lo cubierto', plan.stock.filter(m => m.pedidoItemId === pro.itemId && m.motivo === 'recepcion').reduce((s, m) => s + m.cantidad, 0), 1)
  check('cierre: backorder parcial → sin_enviar por lo que falta', si(inc(cli2) === 'sin_enviar:2'), 1)
  check('cierre: con algo recibido la línea pasa igual', si(etapa(cli2) === 'en_venezuela'), 1)
  check('cierre: no esperada entra como sobrante a $0', si(plan.stock.some(m => m.productId === 99 && m.motivo === 'sobrante_recepcion' && m.cantidad === 2 && m.costoUnitUsd === 0)), 1)
  check('cierre: lo del cliente no suma stock', plan.stock.filter(m => m.pedidoItemId === cli.itemId).length, 0)

  // planCierre aéreo/express con costoUnit real: graba costoUnitUsd por itemId:productId y fallback *:productId.
  const proExp = linea({ codigo: 'E1', nombre: 'Bujía', productId: 77, quantity: 2, propio: true })
  const proFb = linea({ codigo: 'E2', nombre: 'Junta', productId: 78, quantity: 1, propio: true })
  const planConCosto = planCierre(
    [
      fila({ codigo: 'E1', productId: 77, esperado: 2, contado: 2 }),
      fila({ codigo: 'E2', productId: 78, esperado: 1, contado: 1 }),
    ],
    {
      modo: 'aereo',
      lineas: [proExp, proFb],
      costoUnit: new Map<string, number | null>([[`${proExp.itemId}:77`, 18.45], ['*:78', 9.2]]),
    },
  )
  check('cierre aéreo/express: graba costoUnitUsd exacto por itemId:productId', planConCosto.stock.find(m => m.productId === 77)?.costoUnitUsd ?? -1, 18.45)
  check('cierre aéreo/express: fallback *:productId si falta la clave exacta', planConCosto.stock.find(m => m.productId === 78)?.costoUnitUsd ?? -1, 9.2)

  const entera = linea({ codigo: 'Q1', productId: 5, quantity: 2 })
  const pe = planCierre([fila({ codigo: 'Q1', productId: 5, esperado: 2, contado: 0, decision: 'backorder' })], { modo: 'aereo', lineas: [entera] })
  check('cierre: todo en backorder no se mueve', pe.etapas.length, 0)
  check('cierre: y queda una sin_enviar de la línea', si(pe.incidencias.length === 1 && pe.incidencias[0].tipo === 'sin_enviar' && pe.incidencias[0].pieza === null && pe.incidencias[0].cantidad === 2), 1)
  const pf = planCierre([fila({ codigo: 'Q1', productId: 5, esperado: 2, contado: 0, decision: 'faltante' })], { modo: 'aereo', lineas: [entera] })
  check('cierre: faltante definitivo del cliente → en_venezuela con faltante', si(pf.etapas[0]?.hacia === 'en_venezuela' && pf.incidencias[0]?.tipo === 'faltante'), 1)
  const pq = planCierre([fila({ codigo: 'Q1', productId: 5, esperado: 2, contado: 1, decision: 'equivocada' })], { modo: 'aereo', lineas: [entera] })
  check('cierre: llegó otra en su lugar → equivocada', si(pq.incidencias[0]?.tipo === 'equivocada' && pq.incidencias[0].cantidad === 1), 1)

  // Conjunto: sin nada de él, una incidencia de la línea; con una pieza sola corta, la pieza.
  const k2 = kit({ quantity: 2 })
  const pk = planCierre([
    fila({ codigo: 'B1', productId: 1, esperado: 2, contado: 0, decision: 'backorder' }),
    fila({ codigo: 'Arandela', productId: 2, esperado: 4, contado: 0, decision: 'backorder' }),
  ], { modo: 'aereo', lineas: [k2] })
  check('conjunto sin nada: una sola incidencia de la línea (2 sets)', si(pk.incidencias.length === 1 && pk.incidencias[0].pieza === null && pk.incidencias[0].cantidad === 2), 1)
  const pk2 = planCierre([
    fila({ codigo: 'B1', productId: 1, esperado: 2, contado: 2 }),
    fila({ codigo: 'Arandela', productId: 2, esperado: 4, contado: 3, decision: 'faltante' }),
  ], { modo: 'aereo', lineas: [k2] })
  check('conjunto con una pieza corta: la incidencia lleva la pieza', si(pk2.incidencias.length === 1 && pk2.incidencias[0].pieza === 'Arandela' && pk2.incidencias[0].cantidad === 1), 1)

  // El backorder que llega en la segunda recepción cierra la sin_enviar anterior.
  const llegada = linea({ quantity: 6, shippingStatus: 'en_venezuela', sinEnviarRecepcion: back })
  const p2 = planCierre([fila({ codigo: 'B1', esperado: 2, contado: 2 })], { modo: 'aereo', lineas: [llegada] })
  check('segunda recepción: cierra el backorder y no mueve la etapa', si(p2.backordersCerrados.includes(llegada.itemId) && p2.etapas.length === 0 && p2.incidencias.length === 0), 1)

  // Marítimo: stock por lo contado hasta lo esperado al landed, el resto sobrante a $0.
  const pm = planCierre([fila({ codigo: 'M1', productId: 9, esperado: 10, contado: 12 }), fila({ codigo: 'M2', productId: 10, esperado: 4, contado: 3, decision: 'faltante' })], { modo: 'maritimo', costoUnit: new Map([[9, 2.5], [10, 1]]) })
  check('marítimo: recepción al landed de la caja', si(pm.stock.some(m => m.productId === 9 && m.motivo === 'recepcion' && m.cantidad === 10 && m.costoUnitUsd === 2.5)), 1)
  check('marítimo: lo de más como sobrante', si(pm.stock.some(m => m.productId === 9 && m.motivo === 'sobrante_recepcion' && m.cantidad === 2)), 1)
  check('marítimo: entra exactamente lo contado', pm.stock.reduce((s, m) => s + m.cantidad, 0), 15)
  check('marítimo: sin incidencias', pm.incidencias.length, 0)

  // Stepper: llegar y volver de la llegada no se hace a mano.
  const cl = { isLanded: false, esCliente: true }
  const pr = { isLanded: false, esCliente: false }
  check('stepper: avanzar en tránsito sí', si(transicionManualPermitida('en_usa', 'camino_venezuela', cl)), 1)
  check('stepper: a en_venezuela a mano no', si(transicionManualPermitida('camino_venezuela', 'en_venezuela', cl)), 0)
  check('stepper: saltar a entregado a mano no', si(transicionManualPermitida('en_usa', 'entregado', pr)), 0)
  check('stepper: volver de en_venezuela no', si(transicionManualPermitida('en_venezuela', 'camino_venezuela', cl)), 0)
  check('stepper: propio de entregado hacia atrás no', si(transicionManualPermitida('entregado', 'en_venezuela', pr)), 0)
  check('stepper: cliente de entregado a recibido sí', si(transicionManualPermitida('entregado', 'en_venezuela', cl)), 1)
  check('stepper: propio de en_venezuela a entregado sí (cajas viejas)', si(transicionManualPermitida('en_venezuela', 'entregado', pr)), 1)
  check('stepper: landed no tiene candado', si(transicionManualPermitida('pendiente', 'en_venezuela', { isLanded: true, esCliente: true })), 1)
}

console.log('\nLECTOR  (etiqueta de Bajaj o bolsa del proveedor → código y cantidad)')
{
  const si = (b: boolean) => (b ? 1 : 0)
  // Una etiqueta de pieza como Lectura (para resolverLectura); un estante no lo es.
  const leerCodigo = (raw: string): Lectura => {
    const e = leerEtiqueta(raw)
    return e.tipo === 'pieza' ? e : { codigo: '', cantidad: 0, raw }
  }
  const lee = (raw: string, codigo: string, cantidad: number) => {
    const l = leerEtiqueta(raw)
    check(`lector: ${raw} → ${codigo} × ${cantidad}`, si(l.tipo === 'pieza' && l.codigo === codigo && l.cantidad === cantidad), 1)
  }
  const estante = (raw: string, codigo: string) => {
    const l = leerEtiqueta(raw)
    check(`lector: ${raw} → estante ${codigo}`, si(l.tipo === 'ubicacion' && l.codigo === codigo), 1)
  }
  lee('DH181135-1_842', 'DH181135', 1)
  lee('JW401011-1_174', 'JW401011', 1)
  lee('XX123456-2@315', 'XX123456', 2)
  lee("DH181135'1?842", 'DH181135', 1) // lector físico con el teclado del sistema en español
  lee('dh181135', 'DH181135', 1)
  lee('DH18 1135', 'DH181135', 1) // tecleado con espacio: sin tercer tramo no hay cantidad
  lee('DH181135-0_842', 'DH181135', 1) // una etiqueta con 0 no resta
  lee('DH181135-12_90', 'DH181135', 12)
  estante('UBI:A-3', 'A-3')
  estante('ubi:a 3', 'A-3')
  estante("UBIÑA'3", 'A-3') // el mismo lector con el teclado en español
  estante('UBI:B-12-2', 'B-12-2')
  lee('UBI12345-1_10', 'UBI12345', 1) // un SKU que empieza con UBI sigue siendo pieza
  lee('UBI:', 'UBI', 1) // estante vacío no es estante
  check('ubicación: separadores a guion, sin bordes', si(normUbicacion(' a//3- ') === 'A-3'), 1)
  check('ubicación: vacía = sin ubicación', si(normUbicacion(' - ') === null), 1)

  const pz = (codigo: string | null, nombre: string, alternos: string[] = []) =>
    ({ clave: codigo ?? nombre, nombre, codigo, alternos })
  const caja = [
    pz('DH181135', 'Pastilla freno del.'),
    pz('JR233035', 'Calco rueda der.', ['JR233069']),
    pz('JR233036', 'Calco rueda izq.'),
    pz(null, 'Arandela'),
  ]
  const fila = (raw: string, parcial = true) => {
    const r = resolverLectura(caja, leerCodigo(raw), parcial)
    return 'pieza' in r ? r.pieza.clave : 'varias' in r ? `varias:${r.varias.length}` : 'ninguna'
  }
  check('resolver: código principal', si(fila('DH181135-1_842') === 'DH181135'), 1)
  check('resolver: alterno cae en su fila', si(fila('JR233069-1_50') === 'JR233035'), 1)
  check('resolver: parcial único (últimos caracteres)', si(fila('1135') === 'DH181135'), 1)
  check('resolver: parcial por nombre', si(fila('arandela') === 'Arandela'), 1)
  check('resolver: parcial ambiguo', si(fila('JR2330') === 'varias:2'), 1)
  check('resolver: inexistente', si(fila('DX123456-1_10') === 'ninguna'), 1)
  check('resolver: escaneado no busca parcial', si(fila('1135', false) === 'ninguna'), 1)
}

console.log('\nCONTEO CÍCLICO  (ajuste contra el stock al cerrar, notas, qué contar)')
{
  const si = (b: boolean) => (b ? 1 : 0)
  const f = (contado: number | null, stockAhora: number, sistema = stockAhora, movidaDurante = false) => ({ productId: 1, sistema, contado, stockAhora, movidaDurante })
  check('conteo: sin contar no ajusta', si(difConteo(f(null, 5)) === null), 1)
  check('conteo: 0 contado con 5 en sistema ajusta −5', difConteo(f(0, 5)) ?? 99, -5)
  // Abrió con 5, se vendió 1 en el medio (stock 4) y se contaron 4: no hay diferencia.
  const venta = f(4, 4, 5, true)
  check('conteo: venta en el medio no es diferencia', difConteo(venta) ?? 99, 0)
  const plan = planCierreConteo([venta, { ...f(7, 5), productId: 2 }, { ...f(null, 3), productId: 3 }])
  check('conteo: ajusta solo lo distinto (+2 a la 2)', si(plan.ajustes.map(a => `${a.productId}:${a.cantidad}`).join() === '2:2'), 1)
  check('conteo: contadas = las que tienen número', si(plan.contadas.join() === '1,2'), 1)
  check('conteo: avisa la que se movió durante', si(plan.movidas.join() === '1'), 1)
  check('conteo: diferencia de 1 no pide nota', si(pideNota(f(4, 5))), 0)
  check('conteo: diferencia de 3 pide nota', si(pideNota(f(2, 5))), 1)
  check('conteo: no estaba nada pide nota', si(pideNota(f(0, 1))), 1)
  check('conteo: sin nota no cierra si la pide', si(motivoNoCierraConteo([f(0, 4)], '') != null), 1)
  check('conteo: con nota cierra', si(motivoNoCierraConteo([f(0, 4)], 'se rompieron') == null), 1)
  check('conteo: nada contado no cierra', si(motivoNoCierraConteo([f(null, 4)], 'x') != null), 1)
  const hoy = new Date('2026-11-20T12:00:00Z')
  const hace = (d: number) => new Date(hoy.getTime() - d * 86_400_000)
  const sug = (stock: number, contadoAt: Date | null, movimientos = 0, ajustes = 0) => sugerirConteo({ stock, contadoAt, movimientos, ajustes }, hoy)
  check('sugerir: con stock y nunca contada', si(sug(2, null)?.motivo === 'nunca contada'), 1)
  check('sugerir: contada hace 10 días y quieta no', si(sug(2, hace(10)) == null), 1)
  check('sugerir: contada hace 61 días sí', si(sug(2, hace(61))?.motivo === 'contada hace 61 días'), 1)
  check('sugerir: sin stock y quieta no', si(sug(0, null) == null), 1)
  check('sugerir: sin stock pero vendida hace poco sí', si(sug(0, hace(5), 1) != null), 1)
  check('sugerir: ajuste a mano pesa más que nunca contada', si(sug(1, hace(5), 1, 1)!.peso > sug(9, null)!.peso), 1)
  check('sugerir: movida pesa más que vencida', si(sug(1, hace(5), 1)!.peso > sug(1, hace(90))!.peso), 1)
}

console.log('\nREENVÍO POR KILO  (₹/kg cotizado por caja + reempaque de la caja, sin seguro)')
// Las mismas piezas de la caja de Shoppre, por el otro reenvío: el tramo deja de salir de la
// tabla y pasa a ser kg cobrables × ₹/kg, y los cargos de Shoppre no aparecen.
{
  const TARIFA = 850
  const k = calcEnvio(itemsShoppre, cfg, { proveedor: provOemship, reenvio: { tipo: 'por_kilo', tarifaKgInr: TARIFA, reempaqueInr: 1200 } })
  const tramoUsd = (5.5 * TARIFA) / 94.95
  check('tramo = kg cobrables × ₹/kg ÷ tasa', k.air.costUsd, tramoUsd)
  check('no toca la tabla de Shoppre', k.air.costUsd !== sh.air.costUsd ? 1 : 0, 1)
  check('una sola caja, sin tope de 22 kg', k.air.cajas, 1)
  check('sin seguro', k.insuranceUsd, 0)
  check('reempaque = ₹ de la caja ÷ tasa (sin processing de Shoppre)', k.processingUsd, 1200 / 94.95)
  check('no falta tarifa ni reempaque', (k.reenvio.faltaTarifa ? 1 : 0) + (k.reenvio.faltaReempaque ? 1 : 0), 0)
  check('tramo repartido por peso entre sus piezas (B pesa 3.5/5.5)', k.lines[1].airUsd, tramoUsd * 3.5 / 5.5)
  check('Σ landed por línea = landed total', k.lines.reduce((s, l) => s + l.landedUsd, 0), k.landedUsd)

  // Sin tarifa: la caja queda subcosteada y lo dice, no la cuenta gratis en silencio.
  const sinTarifa = calcEnvio(itemsShoppre, cfg, { proveedor: provOemship, reenvio: { tipo: 'por_kilo', tarifaKgInr: null, reempaqueInr: 1200 } })
  check('sin tarifa: tramo 0', sinTarifa.air.costUsd, 0)
  check('sin tarifa: faltaTarifa', sinTarifa.reenvio.faltaTarifa ? 1 : 0, 1)
  // Sin reempaque anotado: no se inventa un default.
  const sinReempaque = calcEnvio(itemsShoppre, cfg, { proveedor: provOemship, reenvio: { tipo: 'por_kilo', tarifaKgInr: TARIFA } })
  check('sin reempaque: 0 y faltaReempaque', sinReempaque.processingUsd + (sinReempaque.reenvio.faltaReempaque ? 1 : 0), 1)
  // El reempaque es de cada caja también por Shoppre: se suma al processing, sin marcar falta.
  const shR = calcEnvio(itemsShoppre, cfg, { proveedor: provOemship, reenvio: { tipo: 'shoppre', reempaqueInr: 300 } })
  check('Shoppre: processing + reempaque de la caja', shR.processingUsd, sh.processingUsd + 300 / 94.95)
  check('Shoppre: reempaqueUsd aparte para mostrarlo', shR.reenvio.reempaqueUsd, 300 / 94.95)
  check('Shoppre sin reempaque no es falta', shR.reenvio.faltaReempaque || sh.reenvio.faltaReempaque ? 1 : 0, 0)

  // La factura real reemplaza tarifa y reempaque, repartida por la misma dimensión que ata,
  // aunque nunca se haya cargado la tarifa (pisar un estimado 0 la repartía en partes iguales).
  const FACT = 70
  for (const [nombre, tarifa] of [['con tarifa', TARIFA], ['sin tarifa', null]] as const) {
    const f = calcEnvio(itemsShoppre, cfg, {
      proveedor: provOemship, reenvio: { tipo: 'por_kilo', tarifaKgInr: tarifa, reempaqueInr: 1200 }, fleteFacturado: { aereoUsd: FACT },
    })
    check(`facturado (${nombre}) pisa el tramo`, f.air.costUsd, FACT)
    check(`facturado (${nombre}) incluye el reempaque`, f.processingUsd + f.reenvio.reempaqueUsd, 0)
    check(`facturado (${nombre}) se reparte por peso`, f.lines[1].airUsd, FACT * 3.5 / 5.5)
    check(`facturado (${nombre}) ya no falta nada`, (f.reenvio.faltaTarifa ? 1 : 0) + (f.reenvio.faltaReempaque ? 1 : 0), 0)
  }
  // Sin `reenvio` (catálogo, presupuestos, simulador) todo sigue siendo Shoppre.
  check('sin reenvío = Shoppre de siempre', sh.reenvio.tipo === 'shoppre' && sh.insuranceUsd > 0 ? 1 : 0, 1)

  // Tarifa de equilibrio: cotizada justo en ella, las dos rutas cuestan lo mismo (el reempaque
  // de la caja se paga igual por las dos y se cancela).
  const shoppreUsd = sh.air.costUsd + sh.insuranceUsd + sh.processingUsd
  const eq = tarifaEquilibrioKgInr({ shoppreUsd, chargeableKg: sh.air.chargeableKg, inrUsd: 94.95 })!
  const R = { reempaqueInr: 800 }
  const enEq = calcEnvio(itemsShoppre, cfg, { proveedor: provOemship, reenvio: { tipo: 'por_kilo', tarifaKgInr: eq, ...R } })
  const shEq = calcEnvio(itemsShoppre, cfg, { proveedor: provOemship, reenvio: { tipo: 'shoppre', ...R } })
  check('en la tarifa de equilibrio, por kilo = Shoppre', enEq.air.costUsd + enEq.processingUsd, shEq.air.costUsd + shEq.insuranceUsd + shEq.processingUsd)
  check('caja sin kilos: sin equilibrio', tarifaEquilibrioKgInr({ shoppreUsd: 10, chargeableKg: 0, inrUsd: 94.95 }) == null ? 1 : 0, 1)
}

console.log('\nMOVER UN PRESUPUESTO A OTRA CAJA (partir en el depósito)')
{
  const caja = (c: Partial<CajaParaMover> = {}): CajaParaMover => ({
    id: 1, modo: 'aereo', estado: 'confirmado', supplierId: null, reenvio: 'shoppre', despachaProveedor: false,
    lineas: [{ shippingStatus: 'en_shoppre', isLanded: false }], fleteAereoPagado: false,
    compraDeId: null, tieneHijas: false, ...c,
  })
  const no = (o: Partial<CajaParaMover>, d: Partial<CajaParaMover>) => (motivoNoMueve(caja(o), caja({ id: 2, ...d })) != null ? 1 : 0)
  check('las dos en el depósito: se puede', no({}, {}), 0)
  check('destino vacío recién confirmado: se puede', no({}, { lineas: [] }), 0)
  check('comprada camino al depósito: se puede', no({ lineas: [{ shippingStatus: 'camino_shoppre', isLanded: false }] }, {}), 0)
  check('la misma caja: no', motivoNoMueve(caja(), caja()) != null ? 1 : 0, 1)
  check('otro proveedor: no', no({}, { supplierId: 5 }), 1)
  check('otro modo (Shoppre): no', no({}, { modo: 'express' }), 1)
  check('aérea por kilo → express por kilo: se puede', no({ reenvio: 'por_kilo' }, { modo: 'express', reenvio: 'por_kilo' }), 0)
  check('express por kilo → aérea por kilo: no (express no baja a aérea)', no({ modo: 'express', reenvio: 'por_kilo' }, { modo: 'aereo', reenvio: 'por_kilo' }), 1)
  check('por kilo → marítimo: no', no({ reenvio: 'por_kilo' }, { modo: 'maritimo_cbm', reenvio: 'por_kilo' }), 1)
  check('otro reenvío: no', no({}, { reenvio: 'por_kilo' }), 1)
  check('destino en borrador: no', no({}, { estado: 'borrador' }), 1)
  check('origen en borrador: no (se quita y se agrega)', no({ estado: 'borrador' }, {}), 1)
  check('origen ya camino a USA: no', no({ lineas: [{ shippingStatus: 'camino_usa', isLanded: false }] }, {}), 1)
  check('destino ya camino a USA: no', no({}, { lineas: [{ shippingStatus: 'camino_usa', isLanded: false }] }), 1)
  check('express ya camino a Venezuela: no', no({ modo: 'express', lineas: [{ shippingStatus: 'camino_venezuela', isLanded: false }] }, { modo: 'express' }), 1)
  check('una línea landed en Venezuela no cuenta', no({ lineas: [{ shippingStatus: 'en_venezuela', isLanded: true }] }, {}), 0)
  check('flete facturado no impide (es un número a corregir)', no({}, {}), 0)
  check('flete pagado en el origen: no', no({ fleteAereoPagado: true }, {}), 1)
  check('flete pagado en el destino: no', no({}, { fleteAereoPagado: true }), 1)
  check('proveedor que despacha él: no', no({ despachaProveedor: true }, {}), 1)
  check('marítimo: no', no({ modo: 'maritimo_cbm' }, { modo: 'maritimo_cbm' }), 1)
  check('destino de otra compra partida: no', no({}, { compraDeId: 9 }), 1)
  check('destino raíz de otra compra: no', no({}, { tieneHijas: true }), 1)
  check('hija devolviendo a la raíz: se puede', no({ compraDeId: 2 }, { tieneHijas: true }), 0)
  check('entre hermanas: se puede', no({ compraDeId: 9 }, { compraDeId: 9 }), 0)
  check('caja suelta → nueva: la nueva pasa a la compra del origen', compraTrasMover({ id: 1, compraDeId: null }, { id: 2, compraDeId: null }) ?? -1, 1)
  check('hija → nueva: apunta a la raíz (plana)', compraTrasMover({ id: 2, compraDeId: 1 }, { id: 3, compraDeId: null }) ?? -1, 1)
  check('hija → raíz: la raíz sigue sin compraDeId', compraTrasMover({ id: 2, compraDeId: 1 }, { id: 1, compraDeId: null }) ?? -1, -1)
  const noSE = (o: Partial<CajaParaMover>, d: Partial<CajaParaMover>) => (motivoNoMueveSinEnviar(caja(o), caja({ id: 2, ...d })) != null ? 1 : 0)
  check('sin stock: la caja ya salió, igual se pasa', noSE({ lineas: [{ shippingStatus: 'camino_usa', isLanded: false }] }, {}), 0)
  check('sin stock: flete del origen pagado, igual se pasa', noSE({ fleteAereoPagado: true }, {}), 0)
  check('sin stock: destino ya salió: no', noSE({}, { lineas: [{ shippingStatus: 'camino_usa', isLanded: false }] }), 1)
  check('sin stock: otro proveedor: no', noSE({}, { supplierId: 5 }), 1)
}

console.log('\nSIN STOCK POR SKU (quién se queda esperando)')
{
  const ls = [
    { key: 'a', disponibles: 2, propio: false, pedidoId: 41 },
    { key: 'b', disponibles: 1, propio: false, pedidoId: 47 },
    { key: 'p', disponibles: 3, propio: true, pedidoId: 30 },
  ]
  const r = (n: number) => repartirSinStock(ls, n)
  check('1 que no tienen: espera el stock propio', r(1).get('p')!, 1)
  check('1: el cliente más viejo no espera', r(1).get('a')!, 0)
  check('4: propio entero y después el pedido más nuevo', r(4).get('b')!, 1)
  check('4: el más viejo recibe', r(4).get('a')!, 0)
  check('todas: cada línea con lo suyo', r(6).get('a')!, 2)
  check('más de las que hay: no pasa de lo disponible', [...r(99).values()].reduce((x, y) => x + y, 0), 6)
  check('pegado con comas, guiones y repetidos', tokensSku('jf-581056, DH151039\nJF581056').length, 2)
  const esperando = [{ nombre: 'Front Brake Pads', pedidoId: 50 }]
  check('con una sin decidir, la caja no sale del depósito', motivoNoDespacha([{ hacia: 'camino_usa' }], esperando) != null ? 1 : 0, 1)
  check('express tampoco sale a Venezuela', motivoNoDespacha([{ hacia: 'camino_venezuela' }], esperando) != null ? 1 : 0, 1)
  check('dentro del depósito se mueve igual', motivoNoDespacha([{ hacia: 'en_shoppre' }], esperando) != null ? 1 : 0, 0)
  check('sin pendientes, sale', motivoNoDespacha([{ hacia: 'camino_usa' }], []) != null ? 1 : 0, 0)
  check('la que no vino no pasa a «en depósito»', avanzaSinEstar('en_shoppre') ? 1 : 0, 1)
  check('la que no vino puede quedar camino al depósito', avanzaSinEstar('camino_shoppre') ? 1 : 0, 0)
  // Timing Chain ×2 a $33.33 c/u, pagado $40.01: cadena $20 ×1, junta $5 ×2 por set.
  const cad = { nameEs: 'Chain', bajajCode: 'A1', quantity: 1 }, jun = { nameEs: 'Gasket', bajajCode: 'B2', quantity: 2 }
  const precioCat = (x: { bajajCode: string | null }) => (x.bajajCode === 'A1' ? 20 : x.bajajCode === 'B2' ? 5 : null)
  const sep = planSeparar({ quantity: 2, salePrice: 33.33, costRealUsd: 40.01, piezas: [cad, jun] }, 1, 4, precioCat)
  if (!sep.ok) throw new Error(sep.error)
  check('separar: la junta sale con su parte del precio', sep.precioNuevo, 5.56)
  check('separar: lo vendido del pedido no cambia', sep.precioQueda * 2 + sep.precioNuevo * sep.cantidad, 66.66)
  check('separar: lo pagado no cambia', sep.costoQueda! + sep.costoNuevo!, 40.01)
  // 2 sets, faltan 3 de 4 juntas: la línea pasa a 1 set (cadena ×2, juntas ×4 → queda 1).
  const imp = planSeparar({ quantity: 2, salePrice: 33.33, costRealUsd: 40.01, piezas: [cad, jun] }, 1, 3, precioCat)
  if (!imp.ok) throw new Error(imp.error)
  check('separar disparejo: la línea queda en 1 set', imp.sets, 1)
  check('separar disparejo: el conjunto se queda con 2 cadenas y 1 junta', imp.quedan[0].quantity * 10 + imp.quedan[1].quantity, 21)
  check('separar disparejo: lo vendido no cambia', imp.precioQueda * imp.sets + imp.precioNuevo * imp.cantidad, 66.66)
  check('separar disparejo: lo pagado no cambia', imp.costoQueda! + imp.costoNuevo!, 40.01)
  // Faltan 3 de 4 juntas en 1 set ($30: cadena $20 + 4 juntas $2.50): salen 3, queda 1 en el conjunto.
  const par = planSeparar({ quantity: 1, salePrice: 30, costRealUsd: 24.01, piezas: [cad, { ...jun, quantity: 4 }] }, 1, 3, x => (x.bajajCode === 'A1' ? 20 : 2.5))
  if (!par.ok) throw new Error(par.error)
  check('separar parcial: el conjunto se queda con la que vino', par.quedan[1].quantity, 1)
  check('separar parcial: salen las que faltan', par.cantidad, 3)
  check('separar parcial: lo vendido no cambia', par.precioQueda + par.precioNuevo * par.cantidad, 30)
  check('separar parcial: lo pagado no cambia', par.costoQueda! + par.costoNuevo!, 24.01)
  check('separar: sin catálogo no adivina', planSeparar({ quantity: 1, salePrice: 10, costRealUsd: null, piezas: [cad, { ...jun, bajajCode: 'X' }] }, 1, 2, precioCat).ok ? 1 : 0, 0)
}

console.log('\nTELÉFONO PARA WHATSAPP')
{
  const tel = (t: string | null) => Number(telefonoIntl(t) ?? 0)
  check('0414-123.45.67 → 58414…', tel('0414-123.45.67'), 584141234567)
  check('+58 414 1234567 igual', tel('+58 414 1234567'), 584141234567)
  check('414 1234567 sin el 0 igual', tel('414 1234567'), 584141234567)
  check('+1 305 555 1234 se respeta', tel('+1 305 555 1234'), 13055551234)
  check('incompleto → nada', tel('1234567'), 0)
}

console.log('\nMENSAJE AL CLIENTE')
{
  const si = (b: boolean) => (b ? 1 : 0)
  const base = { nombre: 'Ana', pedidoId: 7, porComprar: 0, porPagar: { usd: 0, bcv: false, bs: null, divisas: 0 } }
  const llego = mensajeEstado({ ...base, etapa: 'en_venezuela', porPagar: { usd: 120, bcv: true, bs: 24000, divisas: 100 } })
  check('llegó: dice el monto BCV, los Bs y las divisas', si(llego.includes('$120.00') && llego.includes('Bs 24.000,00') && llego.includes('$100.00')), 1)
  check('nunca dice "saldo"', si(/saldo/i.test(llego)), 0)
  check('llegó y pagado: no pide plata', si(mensajeEstado({ ...base, etapa: 'en_venezuela' }).includes('pagado completo')), 1)
  check('saluda con el nombre de pila', si(mensajeEstado({ ...base, nombre: '  samuel Alvarado ', etapa: 'en_usa' }).startsWith('Hola, Samuel!')), 1)
  check('en camino no habla de plata', si(mensajeEstado({ ...base, etapa: 'camino_usa', porPagar: { usd: 50, bcv: false, bs: null, divisas: 50 } }).includes('$')), 0)
  check('avisa lo que falta comprar', si(mensajeEstado({ ...base, etapa: 'en_venezuela', porComprar: 2 }).includes('Quedan 2 piezas')), 1)
  const etapas = ['pendiente', 'camino_shoppre', 'en_shoppre', 'camino_usa', 'en_usa', 'camino_venezuela', 'en_venezuela', 'entregado'] as const
  check('nunca nombra USA (no revela la ruta)', etapas.filter(e => /estados unidos|usa|miami/i.test(mensajeEstado({ ...base, etapa: e }))).length, 0)
  const todos = [
    ...etapas.map(e => mensajeEstado({ ...base, etapa: e, porComprar: 1, porPagar: { usd: 10, bcv: true, bs: 2000, divisas: 9 } })),
    ...VERSIONES_VENEZUELA.map(v => mensajeEstado({ ...base, etapa: 'camino_venezuela', version: v.value })),
  ]
  check('sin signos de apertura (¡ ¿)', todos.filter(t => /[¡¿]/.test(t)).length, 0)
  check('camino a Venezuela: elige la versión', si(mensajeEstado({ ...base, etapa: 'camino_venezuela', version: 'aduana' }).includes('pasa por aduana')), 1)
  check('camino a Venezuela sin versión: en tránsito', si(mensajeEstado({ ...base, etapa: 'camino_venezuela' }).includes('en camino a Venezuela')), 1)
  check('la versión no cambia otra etapa', si(mensajeEstado({ ...base, etapa: 'en_usa', version: 'aduana' }).includes('aduana')), 0)
}

// ── Envío express: Shoppre directo a Venezuela, con tope en productos por paquete ──
// Es la caja aérea sin Miami: el mismo seguro y processing de Shoppre, la tabla de Venezuela
// en vez de la de USA, y nada de marítimo. Encima, el valor de los productos del paquete no
// puede pasar del tope (sin flete ni seguro), y el precio sale de ESE landed (no del catálogo,
// que lleva el flete por Miami).
console.log('\nENVÍO EXPRESS')
{
  const ve = (kg: number, socio = false) => cotizarTramoAereo(kg, CARRIER_EXPRESS_VE, socio, cfg, 've').costUsd
  const inr = 94.95
  const si0 = (b: boolean) => (b ? 1 : 0)
  const pieza = (gramos: number, inrPrecio: number, dims: [number, number, number] = [20, 15, 10]): EnvioItemInput => ({
    pedidoId: 9, productId: 901, name: 'Express A', weightGrams: gramos, dimL: dims[0], dimA: dims[1], dimH: dims[2], 
    priceInr: inrPrecio, quantity: 1, origen: 'india', inbound: 'shoppre', supplierId: null,
  })

  check('la tabla de Venezuela no es la de USA', ve(1) !== cotizarTramoAereo(1, CARRIER, false).costUsd ? 1 : 0, 1)

  const e = calcExpress([pieza(800, 2000)], cfg)
  const producto = 2000 / inr
  const esperado = producto + ve(0.8) + producto * 0.03 + 500 / inr
  check('express: flete de la tabla de Venezuela', e.envio.airUsd, ve(0.8))
  check('express: no paga marítimo', e.envio.maritimeUsd, 0)
  check('express: seguro de Shoppre sobre el producto', e.envio.insuranceUsd, producto * 0.03)
  check('express: processing de Shoppre', e.envio.processingUsd, 500 / inr)
  check('express: landed = producto + flete + seguro + processing', e.landedUsd, esperado)
  check('express: productos del paquete', e.productosUsd, producto)
  check('express: holgura contra el tope (solo productos)', e.holguraUsd, 100 - producto)
  check('express: no se pasa', e.excede ? 1 : 0, 0)
  check('express: producto que entra = holgura directa', e.productoQueEntraUsd, 100 - producto)
  check('express: kg hasta el próximo escalón', e.kgHastaProximoEscalon ?? -1, 0.2, 1e-9)

  const socio = calcExpress([pieza(800, 2000)], { ...cfg, shoppre_member: 'true' })
  check('express: tarifa de socio también a Venezuela', socio.envio.airUsd, Number((ve(0.8) * 0.95).toFixed(2)), 0.0001)

  // El volumétrico manda: 1 kg real en una caja de 30 cm de lado se cobra como 5.4 kg.
  const bulto = calcExpress([pieza(1000, 2000, [30, 30, 30])], cfg)
  check('express: cobra el volumétrico (5.4 kg)', bulto.envio.air.chargeableKg, 5.4, 1e-9)
  check('express: y lo cobra a la tarifa de 5.4 kg', bulto.envio.airUsd, ve(5.4))

  // 3 kg con $42 de producto: el landed pasa de $100 por el flete, pero los productos NO.
  const pesadoBarato = calcExpress([pieza(3000, 4000)], cfg)
  check('express: landed > $100 con producto < $100 SÍ entra', si0(pesadoBarato.landedUsd > 100 && !pesadoBarato.excede), 1)
  check('express: holgura sobre productos aunque el flete sea alto', pesadoBarato.holguraUsd, 100 - 4000 / inr)

  const caro = calcExpress([pieza(1000, 11000)], cfg)
  check('express: más de $100 en productos sí se pasa', caro.excede ? 1 : 0, 1)
  check('express: dice por cuánto se pasa en productos', caro.holguraUsd, 100 - caro.productosUsd)
  check('express: pasado no entra más producto', caro.productoQueEntraUsd, 0)

  // La factura de Shoppre trae el processing adentro: pisa a la tabla y no se suma dos veces.
  const facturado = calcExpress([pieza(800, 2000)], cfg, { fleteUsd: 50 })
  check('express: el flete facturado pisa la tabla', facturado.envio.airUsd, 50)
  check('express: y el processing no se cuenta dos veces', facturado.envio.processingUsd, 0)

  // Precio: landed por unidad / (1 − margen), redondeado al centavo.
  const conMargen = calcExpress([{ ...pieza(800, 2000), quantity: 2 }], cfg, { margen: 0.3 })
  const unit = Math.round((conMargen.landedUsd / 2 / 0.7) * 100) / 100
  check('express: precio por unidad sale del landed del paquete', conMargen.lineas[0].precioUnitUsd, unit)
  check('express: precio total = unidad × cantidad', conMargen.precioUsd, unit * 2, 1e-9)
  check('express: margen por defecto es express_margen_pct', calcExpress([pieza(800, 2000)], { ...cfg, express_margen_pct: '25' }).margen, 0.25)
  check('express: tope configurable', calcExpress([pieza(800, 2000)], { ...cfg, express_tope_usd: '120' }).topeUsd, 120)

  // Presupuesto en una caja elegida: el flete es el del paquete entero (este + lo que ya va en
  // la caja) y le toca su parte; el tope mide el valor de productos del paquete entero.
  const otro = { ...pieza(1200, 8000), pedidoId: 10, productId: 902 }
  const enCaja = calcExpress([pieza(800, 2000)], cfg, { acompanantes: [otro] })
  const juntos = calcExpress([pieza(800, 2000), otro], cfg)
  check('en caja: el flete es el del paquete de 2 kg', enCaja.envio.airUsd, ve(2))
  check('en caja: le toca su parte por peso (0.8 de 2 kg)', enCaja.fleteUsd, ve(2) * 0.4, 1e-9)
  check('en caja: paqueteUsd es el landed del paquete entero', enCaja.paqueteUsd, juntos.landedUsd, 1e-9)
  check('en caja: el tope mide los productos del paquete entero', enCaja.productosUsd, juntos.productosUsd, 1e-9)
  check('en caja: holgura del paquete (productos)', enCaja.holguraUsd, 100 - juntos.productosUsd, 1e-9)
  check('en caja: su landed es su línea del paquete', enCaja.landedUsd, juntos.envio.lines[0].landedUsd, 1e-9)
  check('en caja: sale menos que solo', si0(enCaja.landedUsd < e.landedUsd), 1)
  check('en caja: el precio es solo de lo suyo', enCaja.lineas.length, 1)
  check('en caja: solo entra, con la caja se pasa del tope en productos', si0(!e.excede && enCaja.excede), 1)


  // Confirmar un presupuesto express: pasado del tope o sin peso, no.
  const si = (b: boolean) => (b ? 1 : 0)
  check('confirmar: el que entra se confirma', si(motivoExpressNoAprobable(e) == null), 1)
  check('confirmar: landed > $100 pero producto < $100 se confirma', si(motivoExpressNoAprobable(pesadoBarato) == null), 1)
  check('confirmar: el pasado del tope en productos no', si(motivoExpressNoAprobable(caro)?.includes('tope') ?? false), 1)
  const sinPeso = calcExpress([{ ...pieza(800, 2000), weightGrams: null, name: 'Sin pesar' }], cfg)
  check('confirmar: sin peso no (no se sabe si entra)', si(motivoExpressNoAprobable(sinPeso)?.includes('Sin pesar') ?? false), 1)
  check('vía: express se lee', si(viaDe('express') === 'express'), 1)
  check('vía: cualquier otra cosa es normal', si(viaDe('expres') === 'normal' && viaDe(null) === 'normal'), 1)

  // La caja express: ruta propia (depósito de Shoppre → Venezuela, sin USA) y solo presupuestos express.
  const rutaX = routeFor('shoppre', false, 'express')
  check('ruta: una caja express tiene ruta express', si(rutaX === 'express'), 1)
  check('ruta: sin escala en USA', si(routeStages(rutaX).some(st => st.value === 'camino_usa' || st.value === 'en_usa')), 0)
  check('ruta: del depósito sale directo a Venezuela', si(nextStatus('en_shoppre', rutaX) === 'camino_venezuela'), 1)
  check('ruta: una línea que quedó en USA avanza, no retrocede', si(normalizeToRoute('en_usa', rutaX) === 'camino_venezuela'), 1)
  check('ruta: la caja aérea sigue pasando por USA', si(nextStatus('en_shoppre', routeFor('shoppre', false, 'aereo')) === 'camino_usa'), 1)
  check('caja: express lleva pedidos', si(isModoApp('express') && llevaPedidos('express') && !llevaPedidos('maritimo_cbm')), 1)
  check('caja: presupuesto express en caja express', si(motivoViaNoCoincide('express', 'express') == null), 1)
  check('caja: presupuesto express no va en la aérea', si(motivoViaNoCoincide('express', 'aereo') != null), 1)
  check('caja: presupuesto express por kilo no va en la aérea por kilo', si(motivoViaNoCoincide('express', 'aereo', 'por_kilo', 'por_kilo') != null), 1)
  check('caja: presupuesto normal no va en la express directo', si(motivoViaNoCoincide('normal', 'express') != null), 1)
  check('caja: presupuesto normal por kilo no va en express Shoppre directo', si(motivoViaNoCoincide('normal', 'express', 'por_kilo', 'shoppre') != null), 1)
  check('caja: presupuesto normal Shoppre no va en express por kilo', si(motivoViaNoCoincide('normal', 'express', 'shoppre', 'por_kilo') != null), 1)
  check('caja: presupuesto normal por kilo SÍ entra en express por kilo', si(motivoViaNoCoincide('normal', 'express', 'por_kilo', 'por_kilo') == null), 1)
  check('caja: presupuesto normal en la aérea', si(motivoViaNoCoincide('normal', 'aereo') == null), 1)
  check('cambiar vía: pedido confirmado suelto y pendiente', si(motivoViaFija({ tipo: 'cliente', status: 'pedido', enCaja: false, avanzado: false }) == null), 1)
  check('cambiar vía: stock propio suelto y pendiente', si(motivoViaFija({ tipo: 'propio', status: 'pedido', enCaja: false, avanzado: false }) == null), 1)
  check('cambiar vía: presupuesto sin confirmar usa Editar', si(motivoViaFija({ tipo: 'cliente', status: 'presupuesto', enCaja: false, avanzado: false }) != null), 1)
  check('cambiar vía: con líneas en caja, no', si(motivoViaFija({ tipo: 'cliente', status: 'pedido', enCaja: true, avanzado: false }) != null), 1)
  check('cambiar vía: ya comprado o avanzado, no', si(motivoViaFija({ tipo: 'cliente', status: 'pedido', enCaja: false, avanzado: true }) != null), 1)
  check('cambiar vía: cancelado, no', si(motivoViaFija({ tipo: 'cliente', status: 'cancelado', enCaja: false, avanzado: false }) != null), 1)
  check('cambiar vía: venta del depósito, no', si(motivoViaFija({ tipo: 'venta', status: 'pedido', enCaja: false, avanzado: false }) != null), 1)
  check('línea avanzada: pendiente sin costo ni stock = libre', si(esLineaAvanzada({ shippingStatus: 'pendiente', costRealUsd: null, desdeStock: false })), 0)
  check('línea avanzada: con costo real = avanzada', si(esLineaAvanzada({ shippingStatus: 'pendiente', costRealUsd: 12.5, desdeStock: false })), 1)
  check('línea avanzada: servida desde stock = avanzada', si(esLineaAvanzada({ shippingStatus: 'pendiente', costRealUsd: null, desdeStock: true })), 1)
  check('línea avanzada: camino al depósito = avanzada', si(esLineaAvanzada({ shippingStatus: 'camino_shoppre', costRealUsd: null, desdeStock: false })), 1)
  const cajaOk = calcEnvio([pieza(3000, 4000)], cfg, { modo: 'express' })
  check('caja: el tope de la caja usa el valor de sus productos', topeDeCaja(cajaOk, cfg).holguraUsd, 100 - cajaOk.productCostUsd)
  check('caja: landed > $100 con producto < $100 se confirma', si(motivoExpressNoAprobable(topeDeCaja(cajaOk, cfg)) == null), 1)
  const cajaX = calcEnvio([pieza(1000, 11000)], cfg, { modo: 'express' })
  check('caja: pasada del tope en productos no se confirma', si(motivoExpressNoAprobable(topeDeCaja(cajaX, cfg)) != null), 1)

  // Cambiar tipo de envío de una caja: permitido mientras no haya piezas compradas ni pagos/flete.
  const baseCaja = { modo: 'express', estado: 'confirmado', despachaProveedor: false, hayCompradas: false, hayMovimientos: false, hayFleteFacturado: false, esCompraPartida: false }
  check('cambiar ruta caja: sin compradas ni pagos se puede', si(motivoRutaCajaFija(baseCaja) == null), 1)
  check('cambiar ruta caja: en borrador también se puede', si(motivoRutaCajaFija({ ...baseCaja, estado: 'borrador', modo: 'aereo' }) == null), 1)
  check('cambiar ruta caja: con piezas compradas no (ya salió a esa dirección)', si(motivoRutaCajaFija({ ...baseCaja, hayCompradas: true }) != null), 1)
  check('cambiar ruta caja: con movimientos no', si(motivoRutaCajaFija({ ...baseCaja, hayMovimientos: true }) != null), 1)
  check('cambiar ruta caja: con flete facturado no', si(motivoRutaCajaFija({ ...baseCaja, hayFleteFacturado: true }) != null), 1)
  check('cambiar ruta caja: proveedor cotizado no', si(motivoRutaCajaFija({ ...baseCaja, modo: 'aereo', despachaProveedor: true }) != null), 1)
  check('cambiar ruta caja: marítimo CBM no', si(motivoRutaCajaFija({ ...baseCaja, modo: 'maritimo_cbm' }) != null), 1)
  check('cambiar ruta caja: compra partida no', si(motivoRutaCajaFija({ ...baseCaja, esCompraPartida: true }) != null), 1)
  check('cambiar ruta caja: entregada no', si(motivoRutaCajaFija({ ...baseCaja, estado: 'entregado' }) != null), 1)
  check('cambiar ruta caja: parsearRutaCaja válido', si(parsearRutaCaja('express::shoppre')?.modo === 'express' && parsearRutaCaja('express::shoppre')?.reenvio === 'shoppre'), 1)
  check('cambiar ruta caja: parsearRutaCaja inválido', si(parsearRutaCaja('maritimo::shoppre') == null), 1)
  check('cambiar ruta caja: pasar a aérea con pedidos express bloqueado', si(motivoDestinoRutaCaja({ modo: 'aereo', reenvio: 'shoppre' }, true) != null), 1)
  check('cambiar ruta caja: pasar a aérea sin pedidos express permitido', si(motivoDestinoRutaCaja({ modo: 'aereo', reenvio: 'shoppre' }, false) == null), 1)
  check('cambiar ruta caja: cambiar entre express directo y por USA con pedidos express permitido', si(motivoDestinoRutaCaja({ modo: 'express', reenvio: 'shoppre' }, true) == null), 1)

  // Express por USA: caja express con reenvío por kilo. Depósito → Miami a ₹/kg, One Way aéreo
  // a Caracas ($/lb cobrable + $ por paquete), sin seguro ni processing, sin tope.
  const kiloUsa = { tipo: 'por_kilo' as const, tarifaKgInr: 600, reempaqueInr: 200 }
  const usa = calcExpress([pieza(3000, 4000), otro], cfg, { reenvio: kiloUsa })
  const kgUsa = 4.2
  const owc = kgUsa * 2.20462 * 5 + 1
  check('por USA: tramo a Miami = kg en escalones de 0,5 (4,2 → 4,5) × ₹/kg', usa.envio.airUsd, (4.5 * 600) / inr, 1e-9)
  check('por USA: los kg facturados se informan', usa.envio.reenvio.kgFacturados, 4.5)
  check('por kilo: mínimo 1 kg', kgFacturadosPorKilo(0.3), 1)
  check('por kilo: 1,2 → 1,5', kgFacturadosPorKilo(1.2), 1.5)
  check('por kilo: 2,5 justo no salta', kgFacturadosPorKilo(0.1 + 2.4), 2.5)
  check('por kilo: 2,51 → 3', kgFacturadosPorKilo(2.51), 3)
  check('por kilo: nada = 0', kgFacturadosPorKilo(0), 0)
  check('por USA: One Way = lb × $5 + $1 por paquete', usa.envio.maritimeUsd, owc, 1e-9)
  check('por USA: sin seguro', usa.envio.insuranceUsd, 0)
  check('por USA: solo el reempaque, sin processing de Shoppre', usa.envio.processingUsd, 200 / inr, 1e-9)
  check('por USA: One Way se reparte por peso (3 de 4.2 kg)', usa.envio.lines[0].maritimeUsd, owc * (3 / kgUsa), 1e-9)
  check('por USA: el flete del presupuesto suma los dos tramos', usa.fleteUsd, usa.envio.airUsd + usa.envio.maritimeUsd, 1e-9)
  check('por USA: pasa de $100 en productos y no se pasa del tope', si(usa.productosUsd > 100 && !usa.excede && usa.porUsa), 1)
  check('por USA: se confirma', si(motivoExpressNoAprobable(usa) == null), 1)
  check('por USA: tarifas de One Way en /config', calcExpress([pieza(3000, 4000)], { ...cfg, oneway_aereo_usd_lb: '4', oneway_aereo_paquete_usd: '2' }, { reenvio: kiloUsa }).envio.maritimeUsd, 3 * 2.20462 * 4 + 2, 1e-9)
  const usaSinTarifa = calcExpress([pieza(3000, 4000)], cfg, { reenvio: { ...kiloUsa, tarifaKgInr: null } })
  check('por USA: sin ₹/kg no se confirma', si(motivoExpressNoAprobable(usaSinTarifa)?.includes('₹/kg') ?? false), 1)
  // Vacío en el armador = la tabla de /config por el peso del paquete (4,2 → 4,5 kg, tramo hasta 5 a ₹1760/kg).
  const conTablaKilo = { ...cfg, reenvio_kilo_tarifa_inr: '[{"hastaKg":4,"inr":9878,"total":true},{"hastaKg":5,"inr":1760,"total":false}]' }
  const usaTabla = calcExpress([pieza(3000, 4000), otro], conTablaKilo, { reenvio: { ...kiloUsa, tarifaKgInr: null } })
  check('por USA: sin ₹/kg cotiza con la tabla de /config', usaTabla.envio.airUsd, (4.5 * 1760) / inr, 1e-9)
  check('por USA: con la tabla se confirma', si(motivoExpressNoAprobable(usaTabla) == null), 1)
  const usaFacturado = calcEnvio([pieza(3000, 4000)], cfg, { modo: 'express', reenvio: kiloUsa, fleteFacturado: { aereoUsd: 30, maritimoUsd: 40 } })
  check('por USA: la factura de One Way pisa al estimado', usaFacturado.maritimeUsd, 40)
  // Banda de tolerancia del volumétrico (cotización express sin pesar, 10%): hasta +10% cobra el
  // peso, de +10% a +20% sube lineal, más allá todo el volumétrico.
  check('banda: volumétrico 5% arriba cobra el peso', cobrableConBanda(2, 2.1, 0.1), 2, 1e-9)
  check('banda: 15% arriba, mitad de camino', cobrableConBanda(2, 2.3, 0.1), 2.15, 1e-9)
  check('banda: 30% arriba, todo volumen', cobrableConBanda(2, 2.6, 0.1), 2.6, 1e-9)
  check('banda: el peso manda igual que siempre', cobrableConBanda(2, 1.5, 0.1), 2, 1e-9)
  check('banda: sin tolerancia es el mayor', cobrableConBanda(2, 2.1, 0), 2.1, 1e-9)
  // 1 kg real en 25×20×10.5 = 1.05 kg volumétrico: dentro de la banda, cobra 1 kg.
  const justo = calcExpress([pieza(1000, 2000, [25, 20, 10.5])], cfg)
  check('banda express: 5% de volumétrico de más cobra el peso', justo.envio.air.chargeableKg, 1, 1e-9)
  check('banda express: y el flete es el de 1 kg', justo.envio.airUsd, ve(1))
  check('banda express: kg cobrables del presupuesto', justo.chargeableKg, 1, 1e-9)
  check('banda: la caja real cobra el mayor', calcEnvio([pieza(1000, 2000, [25, 20, 10.5])], cfg, { modo: 'express' }).air.chargeableKg, 1.05, 1e-9)

  // La ruta del presupuesto: sin caja la suya; con caja manda la de la caja, y su ₹/kg si no anotó uno.
  const cajaUsa = { tipo: 'por_kilo' as const, tarifaKgInr: 700, reempaqueInr: 300 }
  check('presupuesto: sin caja, directo', si(reenvioDelPresupuesto('shoppre', null, null) == null), 1)
  check('presupuesto: sin caja, por USA con su ₹/kg', reenvioDelPresupuesto('por_kilo', 650, null)?.tarifaKgInr ?? -1, 650)
  check('presupuesto: en caja por USA, su ₹/kg pisa al de la caja', reenvioDelPresupuesto('por_kilo', 650, cajaUsa)?.tarifaKgInr ?? -1, 650)
  check('presupuesto: en caja por USA sin ₹/kg propio, el de la caja', reenvioDelPresupuesto('por_kilo', null, cajaUsa)?.tarifaKgInr ?? -1, 700)
  check('presupuesto: en caja directa manda la caja', si(reenvioDelPresupuesto('por_kilo', 650, { tipo: 'shoppre', tarifaKgInr: null, reempaqueInr: null }) == null), 1)
  const rutaUsa = routeFor('shoppre', false, 'express', 'por_kilo')
  check('por USA: pasa por USA', si(nextStatus('en_shoppre', rutaUsa) === 'camino_usa'), 1)
  check('plazo: por defecto 10 a 15 días hábiles', si(plazoExpress(cfg) === '10 a 15 días hábiles'), 1)
  check('plazo: configurable', si(plazoExpress({ ...cfg, express_plazo_dias: '12 a 15' }) === '12 a 15 días hábiles'), 1)

  // Y la caja aérea de siempre no se enteró: sigue con la tabla de USA y su marítimo.
  const aereo = calcEnvio([pieza(800, 2000)], cfg, { modo: 'aereo' })
  check('aéreo: sigue con la tabla de USA', aereo.airUsd, q(0.8).costUsd)
  check('aéreo: sigue pagando marítimo', aereo.maritimeUsd > 0 ? 1 : 0, 1)
}

console.log('\nTRACKINGS DE LA CAJA')
{
  const si = (b: boolean) => (b ? 1 : 0)
  const n = (r: ReturnType<typeof leerTrackingsTramo>) => ('filas' in r ? r.filas.length : -1)
  check('tres paquetes locales', n(leerTrackingsTramo('local', ['A1', ' B2 ', 'C3'], ['Delhivery', '', ''])), 3)
  check('el renglón vacío se descarta', n(leerTrackingsTramo('local', ['A1', '  '], ['', ''])), 1)
  check('transportista sin número: rechazo', n(leerTrackingsTramo('usa', [''], ['Shoppre'])), -1)
  check('repetido (sin importar mayúsculas): rechazo', n(leerTrackingsTramo('usa', ['shp-1', 'SHP-1'], ['', ''])), -1)
  const once = Array.from({ length: MAX_TRACKINGS_POR_TRAMO + 1 }, (_, i) => `T${i}`)
  check('más del tope: rechazo', n(leerTrackingsTramo('usa', once, once.map(() => ''))), -1)
  check('justo el tope: pasa', n(leerTrackingsTramo('usa', once.slice(1), once.slice(1).map(() => ''))), MAX_TRACKINGS_POR_TRAMO)
}

console.log('\nTRACK123')
{
  const si = (b: boolean) => (b ? 1 : 0)
  const lista = [
    { code: 'delhivery', nombre: 'Delhivery' },
    { code: 'dhl', nombre: 'DHL Express' },
    { code: 'dhlecommerce', nombre: 'DHL eCommerce' },
    { code: 'dhl-global', nombre: 'DHL' },
    { code: 'dhl-paket', nombre: 'DHL' },
  ]
  check('courier: el code pelado', si(resolverCourier(' DHL-PAKET ', lista)?.code === 'dhl-paket'), 1)
  check('courier: nombre exacto de uno solo', si(resolverCourier('dhl express', lista)?.code === 'dhl'), 1)
  check('courier: nombre de dos no se adivina (aunque sea un code)', si(resolverCourier('DHL', lista) === null), 1)
  check('courier: sin lista no resuelve nada', si(resolverCourier('delhivery', []) === null), 1)

  type R = ReturnType<typeof courierDeFila>
  const code = (r: R) => ('error' in r ? 'ERROR' : r.courierCode)
  const elegido = courierDeFila({ codigo: 'delhivery', libre: false, texto: 'lo que sea' }, lista)
  check('elegido de la lista: code y nombre de la lista', si(code(elegido) === 'delhivery' && !('error' in elegido) && elegido.transportista === 'Delhivery'), 1)
  check('code que ya no está en la lista: rechazo', si(code(courierDeFila({ codigo: 'zzz', libre: false, texto: null }, lista)) === 'ERROR'), 1)
  check('texto mal escrito sin elegir: rechazo (no queda anotado en silencio)', si(code(courierDeFila({ codigo: '', libre: false, texto: 'Delhivry' }, lista)) === 'ERROR'), 1)
  check('texto exacto de un courier: se acepta', si(code(courierDeFila({ codigo: '', libre: false, texto: 'delhivery' }, lista)) === 'delhivery'), 1)
  const libre = courierDeFila({ codigo: '', libre: true, texto: 'Zoom' }, lista)
  check('«anotar sin seguimiento»: texto sin courier', si(!('error' in libre) && libre.courierCode === null && libre.transportista === 'Zoom'), 1)
  check('sin lista (Track123 apagado): texto libre', si(code(courierDeFila({ codigo: '', libre: false, texto: 'Delhivry' }, [])) === null), 1)
  check('sin courier ni texto: solo el número', si(code(courierDeFila({ codigo: '', libre: false, texto: '  ' }, lista)) === null), 1)

  const b = (q: string) => buscarCouriers(q, lista).map(c => c.code).join(',')
  check('buscar: el nombre que empieza así primero', si(b('dhl').startsWith('dhl-global,dhl')), 1)
  check('buscar: sin importar mayúsculas ni tildes', si(b('DÉLHI') === 'delhivery'), 1)
  check('buscar: también por code', si(b('paket') === 'dhl-paket'), 1)
  check('buscar: vacío no lista nada', si(b('  ') === ''), 1)

  const ev123 = (utc: string | null, eventTime: string | null, eventDetail: string, address: string | null, transitSubStatus: string) =>
    ({ eventTimeZeroUTC: utc, eventTime, timezone: '+05:30', eventDetail, address, transitSubStatus })
  const d = datosDeTracking({
    id: 'abc',
    trackNo: 'A1',
    transitStatus: 'IN_TRANSIT',
    transitSubStatus: 'IN_TRANSIT_01',
    localLogisticsInfo: {
      trackingDetails: [
        ev123('2026-10-02T03:30:00Z', '2026-10-02 09:00:00', 'Picked up', 'Delhi', 'INFO_RECEIVED_01'),
        ev123('2026-10-02T03:30:00Z', '2026-10-02 09:00:00', 'Picked up', 'Delhi', 'INFO_RECEIVED_01'),
        ev123(null, null, '  ', null, 'IN_TRANSIT_01'),
      ],
    },
    // La última milla trae el evento más nuevo: se mezcla y se ordena por la hora UTC.
    lastMileInfo: { openApiWayBillInfo: { trackingDetails: [ev123('2026-10-03T05:30:00Z', '2026-10-03 11:00:00', 'Arrived at hub', 'Mumbai', 'IN_TRANSIT_02')] } },
  })
  check('eventos: sin repetidos ni vacíos', d.eventos.length, 2)
  check('eventos: courier y última milla juntos, más nuevo primero', si(d.eventos[0].detalle === 'Arrived at hub' && d.eventos[1].detalle === 'Picked up'), 1)
  check('último evento: en hora de Venezuela (UTC−4)', si(d.ultimoEvento === 'Arrived at hub' && d.ultimoEventoEn === '2026-10-03T01:30:00-04:00'), 1)
  check('hora: el UTC cruza la medianoche hacia atrás', si(fechaEvento({ eventTimeZeroUTC: '2026-11-16T22:34:50Z', eventTime: '2026-11-17 06:34:50', timezone: '+08:00' }) === '2026-11-16T18:34:50-04:00'), 1)
  check('hora: sin UTC, la que mandó con su zona', si(fechaEvento({ eventTime: '2026-11-17 06:34:50', timezone: '+08:00' }) === '2026-11-17T06:34:50+08:00'), 1)
  check('estado del evento: del sub-estado', si(d.eventos[1].estado === 'info_received'), 1)
  check('estado: transitStatus traducido, id y sub-estado', si(d.estado === 'in_transit' && d.trackerId === 'abc' && d.subestado === 'IN_TRANSIT_01'), 1)
  check('EXPIRED (Track123 dejó de seguirlo): detenido', si(datosDeTracking({ transitStatus: 'EXPIRED' }).estado === 'detenido'), 1)
  check('WAITING_DELIVERY: en reparto o para retirar', si(estadoDeT123('WAITING_DELIVERY') === 'out_for_delivery'), 1)
  check('estado desconocido: null, no se inventa', si(datosDeTracking({ transitStatus: 'NUEVO_RARO' }).estado === null), 1)
  // Novedades del inicio: por identidad del evento, no por hora.
  const ev = (fecha: string | null, detalle: string, estado: string) => ({ fecha, detalle, lugar: null, estado })
  const evs = [ev('2026-11-07T08:05', 'Out for delivery', 'out_for_delivery'), ev('2026-11-05T22:15', 'In transit', 'in_transit'), ev(null, 'Label created', 'info_received')]
  check('novedad: nunca visto, es novedad sin contar ni "antes"', si(JSON.stringify(novedadDeTracking(evs, null)) === JSON.stringify({ nuevos: null, antes: null })), 1)
  check('novedad: ya visto el último, nada nuevo', si(novedadDeTracking(evs, claveEvento(evs[0])) === null), 1)
  check('novedad: visto el segundo, 1 nuevo y el estado de antes', si(JSON.stringify(novedadDeTracking(evs, claveEvento(evs[1]))) === JSON.stringify({ nuevos: 1, antes: 'in_transit' })), 1)
  check('novedad: evento sin fecha también se reconoce', si(novedadDeTracking(evs, claveEvento(evs[2]))?.nuevos === 2), 1)
  check('novedad: lo visto ya no está en la lista, novedad sin "antes"', si(novedadDeTracking(evs, '2026-01-01|Viejo')?.antes === null), 1)
  check('novedad: sin eventos no hay nada que ver', si(novedadDeTracking([], null) === null), 1)
  check('fecha del courier sin convertir', si(fechaCourier('2023-11-04T14:31:00-04:00') === '2023-11-04 14:31'), 1)
  check('entregado y detenido no se consultan más', si(esEstadoFinal('delivered') && esEstadoFinal('detenido')), 1)
  check('un problema (exception) se sigue consultando', si(esEstadoFinal('exception')), 0)
  check('rechazo de la fila: lleva code y motivo', si(errorDeFila({ code: 'A0400', msg: 'Invalid number' }) === 'Track123 no lo acepta (A0400): Invalid number'), 1)
  check('clave inválida corta la corrida con su motivo', si(mensajeErrorGeneral(200, 'A0230', 'Token expired').includes(ENV_API_KEY)), 1)
  check('límite de velocidad: se reintenta después', si(mensajeErrorGeneral(200, 'A0706', '').includes('despacio')), 1)

  check('número: sin espacios', si(numeroParaTrack123(' 1234 5678 ') === '12345678'), 1)
  check('número: muy corto se rechaza', si(typeof numeroParaTrack123('A1') !== 'string'), 1)
  check('número: caracteres raros se rechazan', si(typeof numeroParaTrack123('SHP#64898') !== 'string'), 1)
  const c1 = cuerpoRegistro({ envioId: 7, tramo: 'venezuela', numero: 'MIA 12345', courierCode: 'zoom' })
  check('cuerpo: tramo Venezuela va a VE, número sin espacios', si(!('error' in c1) && c1.country === 'VE' && c1.courierCode === 'zoom' && c1.trackNo === 'MIA12345'), 1)
  check('cuerpo: la caja va en remark, no en orderNo (Track123 rechaza un orderNo repetido)', si(!('error' in c1) && !('orderNo' in c1) && c1.remark === 'Caja #7 · venezuela'), 1)
  const cl = cuerpoRegistro({ envioId: 7, tramo: 'local', numero: '1234567890', courierCode: 'delhivery' })
  check('cuerpo: el local no inventa país', si(!('error' in cl) && !('country' in cl)), 1)
  check('cuerpo: número inválido no se registra', si('error' in cuerpoRegistro({ envioId: 7, tramo: 'usa', numero: 'A1', courierCode: 'ups' })), 1)
  check('respuesta y pedido se cruzan sin importar mayúsculas', si(claveNumero(' lv209031969cn ') === claveNumero('LV209031969CN')), 1)
  const lc = listaDeCouriers([
    { courierCode: 'Delhivery', courierNameEN: 'Delhivery' },
    { courierCode: 'delhivery', courierNameEN: 'Delhivery 2' },
    { courierCode: '', courierNameEN: 'Sin code' },
    { courierCode: 'sin-nombre', courierNameEN: ' ' },
  ])
  check('couriers: sin repetidos ni vacíos; code en minúsculas', si(lc.length === 1 && lc[0].code === 'delhivery' && lc[0].nombre === 'Delhivery'), 1)

  // One Way Cargo: el HTML real de la cuenta, recortado.
  check('OWC: código MT del tramo Venezuela', si(esCodigoOneway('venezuela', ' mt-112893 ')), 1)
  check('OWC: el mismo código en otro tramo no', si(esCodigoOneway('usa', 'MT-112893')), 0)
  check('OWC: la guía de otro courier no', si(esCodigoOneway('venezuela', 'MIA-12345')), 0)
  check('OWC: fecha con mes en español, PM', si(fechaOneway('Ago 31, 2026 - 03:30 PM') === '2026-08-31T15:30'), 1)
  check('OWC: 12 AM es medianoche', si(fechaOneway('Oct 09, 2026 - 12:05 AM') === '2026-10-09T00:05'), 1)
  check('OWC: fecha ilegible queda tal cual', si(fechaOneway('mañana') === 'mañana'), 1)
  const owcLista = leerLista(`<a href="https://onewaycargo.net/onewayidv2/orders/2cbc0cbc-419b-4c48-8cc6-ed9a125259d6" class="x">
      <span>MT-112893</span></a><a href="/onewayidv2/orders/863ccd69-b3bc-492f-85d4-243656c646e2">CA-381894 </a>`)
  check('OWC: lista código → uuid', si(owcLista.get('MT-112893') === '2cbc0cbc-419b-4c48-8cc6-ed9a125259d6' && owcLista.size === 2), 1)
  const paso = (t: string, d: string, f: string) =>
    `<div class="border-l-2"><div><div class="ml-3"><h3 class="text-sm font-bold pb-0">${t}</h3>\n <p class="mb-0">${d}</p>\n <p class="mb-0">${f}</p></div></div></div>`
  const det = leerDetalle(`<div id="detalles_pedido"><h3>Detalles</h3></div><div id="historial_pedido" class="px-4"><h3 class="text-base">Historial del pedido</h3><div class="mt-6">
    ${paso('Paquete recibido en Miami', 'Hemos registrado un nuevo paquete.', 'Oct 09, 2026 - 02:38 PM')}
    ${paso('Confirmada para el inicio de tránsito marítimo USA-VZLA', 'Tiempo estimado: de 14 a 18 días hábiles', 'Oct 24, 2026 - 09:00 AM')}</div></div>`)
  check('OWC: pasos sin el encabezado, el más nuevo primero', si(det.eventos.length === 2 && det.eventos[0].detalle.startsWith('Confirmada') && det.eventos[1].detalle === 'Paquete recibido en Miami'), 1)
  check('OWC: la descripción va en lugar, la fecha convertida', si(det.eventos[0].lugar === 'Tiempo estimado: de 14 a 18 días hábiles' && det.eventos[0].fecha === '2026-10-24T09:00'), 1)
  check('OWC: en camino', si(det.estado === 'in_transit' && det.subestado === det.eventos[0].detalle), 1)
  check('OWC: Despachado es entregado (no se consulta más)', si(esEstadoFinal(estadoOneway('Despachado'))), 1)
  check('OWC: HOLD es problema', si(estadoOneway('Paquete en HOLD') === 'exception'), 1)
  check('OWC: página cambiada = sin pasos (la fila queda con error)', leerDetalle('<html>otra cosa</html>').eventos.length, 0)
}

{
  // Inventario: margen a precio de hoy y agrupado por ensamble (lib/inventario-vista).
  const si = (b: boolean) => (b ? 1 : 0)
  const base = { aqui: 1, caminoAereo: 1, caminoMaritimo: 0, valorAquiUsd: 75.63, valorCaminoUsd: 85.97, precioUsd: 80 }
  const m = margenAPrecioDeHoy(base)
  check('inventario: vende aquí + en camino a precio de hoy', m.ventaUsd!, 160)
  check('inventario: margen = venta − costo (kit cadena N250 a pérdida)', m.margenUsd!, -1.6, 1e-9)
  check('inventario: SE_PIERDE marca la pérdida', si(SE_PIERDE(m.margenUsd)), 1)
  check('inventario: stock negativo no se vende', margenAPrecioDeHoy({ ...base, aqui: -2, valorAquiUsd: 0 }).ventaUsd!, 80)
  check('inventario: sin costo de lo que está aquí = margen desconocido', si(margenAPrecioDeHoy({ ...base, valorAquiUsd: null }).margenUsd === null), 1)
  check('inventario: sin precio = margen desconocido', si(margenAPrecioDeHoy({ ...base, precioUsd: null }).margenUsd === null), 1)
  check('inventario: medio centavo abajo no es pérdida', si(SE_PIERDE(-0.004)), 0)

  const ens = ensamblesDePieza([
    { groupName: 'Fasteners', nombre: 'Headlamp Fairing', imageUrl: null, compatibleModels: 'Pulsar 150 BS4' },
    { groupName: 'Visor', nombre: 'Headlamp Fairing', imageUrl: 'h.jpg', compatibleModels: 'Pulsar 180 BS4 2017 19' },
    { groupName: 'Mudguard| Black', nombre: 'Black Painted Parts', imageUrl: 'b.jpg', compatibleModels: 'Pulsar 150 BS4' },
  ])
  check('inventario: el "|" de 99rpm se lee como " · "', si(ens[1].subgrupo === 'Mudguard · Black'), 1)
  check('inventario: un ensamble por nombre, el de más motos primero', si(ens.length === 2 && ens[0].nombre === 'Headlamp Fairing' && ens[0].modelos.length === 2), 1)
  check('inventario: foto de la primera variante que tenga', si(ens[0].imageUrl === 'h.jpg' && ens[0].subgrupo === 'Fasteners'), 1)

  const pieza = (id: number, nombres: string[]) => ({ id, ensambles: nombres.map(nombre => ({ nombre, subgrupo: '', imageUrl: null, modelos: [] })) })
  const grupos = agruparPorEnsamble([pieza(1, ['Rear Axle', 'Wheel Hub']), pieza(2, ['Rear Axle']), pieza(3, []), pieza(4, ['Black Painted Parts'])])
  check('inventario: una pieza aparece en todos sus ensambles', grupos.filter(g => g.piezas.some(p => p.fila.id === 1)).length, 2)
  check('inventario: arriba el ensamble con más piezas tuyas', si(grupos[0].nombre === 'Rear Axle' && grupos[0].piezas.length === 2), 1)
  check('inventario: sin ensamble va al final', si(grupos[grupos.length - 1].nombre === null), 1)
  const conMotos = (nombre: string, modelos: string[]) => ({ nombre, subgrupo: '', imageUrl: null, modelos })
  const empate = agruparPorEnsamble([{ ensambles: [conMotos('Black Painted Parts', ['Pulsar 150 BS4']), conMotos('Headlamp Fairing', ['Pulsar 150 BS4', 'Pulsar 180 BS4 2017 19'])] }])
  check('inventario: a igualdad de piezas, primero el de más motos (no el alfabético)', si(empate[0].nombre === 'Headlamp Fairing'), 1)
}

{
  // Pestañas de /presupuestos: en qué estado cae cada pedido de cliente (lib/pedido-lista.ts).
  const si = (b: boolean) => (b ? 1 : 0)
  const L = (status: string, ...st: string[]) => ({ status, items: st.map(s => ({ shippingStatus: s, incidencias: [] as { tipo: string; estado: string }[] })) })
  const en = (e: string, p: Parameters<typeof estadoLista>[0]) => si(estadoLista(p) === e)
  check('lista: presupuesto sin confirmar', en('presu', L('presupuesto', 'pendiente')), 1)
  check('lista: todo entregado', en('entregados', L('pedido', 'entregado', 'entregado')), 1)
  check('lista: algo recibido se entrega aunque falte comprar', en('entregar', L('pedido', 'en_venezuela', 'pendiente')), 1)
  const conProblema = L('pedido', 'en_venezuela', 'pendiente')
  conProblema.items[0].incidencias.push({ tipo: 'danada', estado: 'abierta' })
  check('lista: recibido con un problema abierto queda en Por entregar', en('entregar', conProblema), 1)
  check('lista: …pero no se puede entregar', si(entregable(conProblema)), 0)
  check('lista: recibido sin problema se puede entregar', si(entregable(L('pedido', 'en_venezuela'))), 1)
  check('lista: comprado y viajando', en('camino', L('pedido', 'camino_shoppre', 'pendiente')), 1)
  check('lista: nada comprado', en('comprar', L('pedido', 'pendiente', 'pendiente')), 1)
  check('lista: lo propio entregado dice "En depósito"', si(etapaVisible('entregado', true).short === 'En depósito'), 1)
  check('lista: lo de un cliente entregado dice "Entregado"', si(etapaVisible('entregado', false).short === 'Entregado'), 1)
  check('lista: un estado intermedio no cambia por ser propio', si(etapaVisible('en_venezuela', true).short === 'Recibido'), 1)
}

console.log('\nREENVÍO POR KILO POR PIEZA (catálogo y presupuestos)')
{
  const si = (b: boolean) => (b ? 1 : 0)
  const TARIFA = 650
  const tasa = parseFloat(cfg.inr_usd_rate)
  const p = { priceInr: 4000, weightGrams: 1200, dimL: 20, dimA: 15, dimH: 10,  margin: 0.3 }

  // Con la ruta en Shoppre ningún número de hoy cambia.
  const hoy = calcLanded(p, cfg, 'aereo')
  const igual = (o: Parameters<typeof calcLanded>[3]) => si(JSON.stringify(calcLanded(p, cfg, 'aereo', o)) === JSON.stringify(hoy))
  check('shoppre: opts {} da el mismo objeto', igual({}), 1)
  check('shoppre: { tipo: shoppre } da el mismo objeto', igual({ reenvio: { tipo: 'shoppre' } }), 1)
  check('shoppre: reenvio null da el mismo objeto', igual({ reenvio: null }), 1)
  check('shoppre: el desglose dice shoppre', si(hoy?.reenvio === 'shoppre'), 1)

  const k = calcLanded(p, cfg, 'aereo', { reenvio: { tipo: 'por_kilo', tarifaKgInr: TARIFA } })!
  check('por kilo: tramo = kg × ₹ ÷ tasa', k.shoppreShippingUsd, 1.2 * TARIFA / tasa)
  check('por kilo: sin seguro', k.insuranceUsd, 0)
  check('por kilo: el marítimo es el de Shoppre', k.maritimeUsd, hoy!.maritimeUsd)
  check('por kilo: landed = producto + tramo + marítimo', k.landedCostUsd, k.productCostUsd + k.shoppreShippingUsd + k.maritimeUsd)
  check('por kilo: el desglose dice por_kilo', si(k.reenvio === 'por_kilo'), 1)
  check('por kilo: sin tarifa no hay landed', si(calcLanded(p, cfg, 'aereo', { reenvio: { tipo: 'por_kilo', tarifaKgInr: null } }) === null), 1)
  check('por kilo: tarifa ausente tampoco', si(calcLanded(p, cfg, 'aereo', { reenvio: { tipo: 'por_kilo' } }) === null), 1)
  check('por kilo: tarifa 0 explícita es un dato (tramo 0)', calcLanded(p, cfg, 'aereo', { reenvio: { tipo: 'por_kilo', tarifaKgInr: 0 } })?.shoppreShippingUsd ?? -1, 0)
  check('por kilo: en el mar se ignora', si(JSON.stringify(calcLanded(p, cfg, 'maritimo', { reenvio: { tipo: 'por_kilo', tarifaKgInr: TARIFA } })) === JSON.stringify(calcLanded(p, cfg, 'maritimo'))), 1)
  const landed = calcLanded({ ...p, priceUsd: 50, priceIsLanded: true }, cfg, 'aereo', { reenvio: { tipo: 'por_kilo', tarifaKgInr: TARIFA } })
  check('por kilo: una pieza landed no viaja por ningún reenvío', landed?.landedCostUsd ?? -1, 50)

  // Empate pieza vs caja: piezas que suman un múltiplo exacto de 0,5 kg, atadas por peso, sin
  // reempaque. Lo que dice el catálogo por pieza es lo que cobra la caja. Si no, divergen.
  const piezas = [
    { id: 1, g: 1200, qty: 2, inr: 4000 },
    { id: 2, g: 600,  qty: 1, inr: 2500 },
  ]
  const items: EnvioItemInput[] = piezas.map(x => ({
    pedidoId: 9, productId: x.id, name: `K${x.id}`, weightGrams: x.g, dimL: 10, dimA: 10, dimH: 10, 
    priceInr: x.inr, quantity: x.qty, origen: 'india', inbound: 'shoppre', supplierId: null,
  }))
  const caja = calcEnvio(items, cfg, { reenvio: { tipo: 'por_kilo', tarifaKgInr: TARIFA, reempaqueInr: 0 } })
  const sumaPiezas = piezas.reduce((s, x) => s + calcLanded(
    { priceInr: x.inr, weightGrams: x.g, dimL: 10, dimA: 10, dimH: 10,  margin: null }, cfg, 'aereo',
    { reenvio: { tipo: 'por_kilo', tarifaKgInr: TARIFA } },
  )!.landedCostUsd * x.qty, 0)
  check('empate: la caja va atada por peso (3 kg)', si(caja.binding === 'weight' && caja.reenvio.kgFacturados === 3), 1)
  check('empate: Σ landed por pieza = landed de la caja', sumaPiezas, caja.landedUsd, 1e-6)

  // La tarifa de referencia de /config.
  const ref = (v: string | undefined) => tarifaKgReferencia(v === undefined ? {} : { reenvio_kilo_tarifa_inr: v })
  check('referencia: ausente → null', si(ref(undefined) === null), 1)
  check('referencia: vacía → null', si(ref('') === null), 1)
  check('referencia: espacios → null', si(ref('   ') === null), 1)
  check('referencia: texto → null', si(ref('mucho') === null), 1)
  check('referencia: 0 → null (vacío no es cero, y 0 no es una tarifa de referencia)', si(ref('0') === null), 1)
  check('referencia: negativa → null', si(ref('-650') === null), 1)
  check('referencia: "650" → 650', ref('650') ?? -1, 650)
  check('referencia: " 650 " → 650', ref(' 650 ') ?? -1, 650)

  // La tabla por peso de caja (la de UPS, recortada).
  const TABLA = JSON.stringify([
    { hastaKg: 1, inr: 6100, total: true }, { hastaKg: 4, inr: 9878, total: true }, { hastaKg: 5, inr: 1760, total: false },
    { hastaKg: 11, inr: 1240, total: false }, { hastaKg: 20, inr: 1065, total: false }, { hastaKg: 40, inr: 940, total: false },
  ])
  const tabla = parsearTablaPorKilo(TABLA)!
  check('tabla: se lee', tabla?.length ?? -1, 6)
  const tablaDe = (x: unknown) => parsearTablaPorKilo(JSON.stringify(x))
  check('tabla: desordenada → null', si(tablaDe([{ hastaKg: 5, inr: 1760, total: false }, { hastaKg: 4, inr: 9878, total: true }]) === null), 1)
  check('tabla: un tramo malo → null (no a medias)', si(tablaDe([{ hastaKg: 4, inr: 9878, total: true }, { hastaKg: 5, inr: '1760', total: false }]) === null), 1)
  check('tabla: total que no es booleano → null', si(tablaDe([{ hastaKg: 4, inr: 9878, total: 'true' }]) === null), 1)
  check('tabla: sin total → null (no se adivina)', si(tablaDe([{ hastaKg: 4, inr: 9878 }]) === null), 1)
  check('tabla: clave desconocida → null', si(tablaDe([{ hastaKg: 4, inr: 9878, total: true, nota: 'x' }]) === null), 1)
  check('tabla: arreglo vacío → null', si(tablaDe([]) === null), 1)
  check('tabla: texto que no es JSON → null', si(parsearTablaPorKilo('4: 9878 total') === null), 1)
  check('tabla: un número solo es plana', costoTablaPorKiloInr(parsearTablaPorKilo('1230')!, 30), 30 * 1230)
  check('tabla: 1 kg, total', costoTablaPorKiloInr(tabla, 1), 6100)
  check('tabla: 1,5 kg cae en el total de 4', costoTablaPorKiloInr(tabla, 1.5), 9878)
  check('tabla: 4,5 kg al ₹/kg de 5', costoTablaPorKiloInr(tabla, 4.5), 4.5 * 1760)
  check('tabla: 20 kg al de 20', costoTablaPorKiloInr(tabla, 20), 20 * 1065)
  check('tabla: 20,5 kg al de 40', costoTablaPorKiloInr(tabla, 20.5), 20.5 * 940)
  check('tabla: pasado el último sigue su tarifa', costoTablaPorKiloInr(tabla, 60), 60 * 940)
  check('referencia: con tabla, el tramo del peso de referencia', tarifaKgReferencia({ reenvio_kilo_tarifa_inr: TABLA, reference_weight_kg: '11' }) ?? -1, 1240)
  check('referencia: con tabla, caja de 1 kg = el total', tarifaKgReferencia({ reenvio_kilo_tarifa_inr: TABLA, reference_weight_kg: '1' }) ?? -1, 6100)
  {
    // Caja sin tarifa propia: la tabla por SU peso; con tarifa propia, esa.
    const cfgT = { ...cfg, reenvio_kilo_tarifa_inr: TABLA }
    const its = (g: number): EnvioItemInput[] => [{
      pedidoId: 9, productId: 1, name: 'K', weightGrams: g, dimL: 10, dimA: 10, dimH: 10, 
      priceInr: 1000, quantity: 1, origen: 'india', inbound: 'shoppre', supplierId: null,
    }]
    const inr = parseFloat(cfg.inr_usd_rate)
    const t20 = calcEnvio(its(20000), cfgT, { reenvio: { tipo: 'por_kilo', tarifaKgInr: null, reempaqueInr: 0 } })
    check('caja por tabla: 20 kg cobra 20 × 1065', t20.air.costUsd, (20 * 1065) / inr, 1e-6)
    check('caja por tabla: no falta tarifa', si(!t20.reenvio.faltaTarifa && t20.reenvio.tablaKgInr === 1065), 1)
    const t3 = calcEnvio(its(3000), cfgT, { reenvio: { tipo: 'por_kilo', tarifaKgInr: null, reempaqueInr: 0 } })
    check('caja por tabla: 3 kg cobra el total de 4', t3.air.costUsd, 9878 / inr, 1e-6)
    const propia = calcEnvio(its(20000), cfgT, { reenvio: { tipo: 'por_kilo', tarifaKgInr: 900, reempaqueInr: 0 } })
    check('caja por tabla: su tarifa propia pisa la tabla', propia.air.costUsd, (20 * 900) / inr, 1e-6)
    const sinNada = calcEnvio(its(20000), cfg, { reenvio: { tipo: 'por_kilo', tarifaKgInr: null, reempaqueInr: 0 } })
    check('caja sin tarifa ni tabla: falta tarifa', si(sinNada.reenvio.faltaTarifa && sinNada.air.costUsd === 0), 1)
  }

  check('por defecto: sin nada, shoppre', si(reenvioPorDefecto({}) === 'shoppre'), 1)
  check('por defecto: por_kilo pero sin tarifa, shoppre', si(reenvioPorDefecto({ reenvio_precios: 'por_kilo' }) === 'shoppre'), 1)
  check('por defecto: por_kilo con tarifa', si(reenvioPorDefecto({ reenvio_precios: 'por_kilo', reenvio_kilo_tarifa_inr: '650' }) === 'por_kilo'), 1)
  check('por defecto: valor raro, shoppre', si(reenvioPorDefecto({ reenvio_precios: 'otro', reenvio_kilo_tarifa_inr: '650' }) === 'shoppre'), 1)

  const conRef = { reenvio_kilo_tarifa_inr: '650' }
  check('presupuesto normal: shoppre → null', si(reenvioDelPresupuestoNormal('shoppre', 700, conRef) === null), 1)
  check('presupuesto normal: sin ruta → null', si(reenvioDelPresupuestoNormal(null, null, conRef) === null), 1)
  check('presupuesto normal: su tarifa pisa la de config', reenvioDelPresupuestoNormal('por_kilo', 700, conRef)?.tarifaKgInr ?? -1, 700)
  check('presupuesto normal: sin la suya, la de config', reenvioDelPresupuestoNormal('por_kilo', null, conRef)?.tarifaKgInr ?? -1, 650)
  check('presupuesto normal: su 0 es un dato', reenvioDelPresupuestoNormal('por_kilo', 0, conRef)?.tarifaKgInr ?? -1, 0)
  const sinNinguna = reenvioDelPresupuestoNormal('por_kilo', null, {})
  check('presupuesto normal: sin ninguna, por kilo con tarifa null', si(sinNinguna?.tipo === 'por_kilo' && sinNinguna.tarifaKgInr === null), 1)

  // Lo que llega del armador al guardar.
  const leer = leerRutaPresupuesto
  const tarifaDe = (r: ReturnType<typeof leer>) => ('error' in r ? -1 : r.tarifaKgInr ?? -2)
  check('guardar normal: sin reenvío es Shoppre', si(!('error' in leer(null, null, 'normal', conRef)) && (leer(null, null, 'normal', conRef) as { reenvio: string }).reenvio === 'shoppre'), 1)
  check('guardar normal: Shoppre ignora la tarifa escrita', tarifaDe(leer('shoppre', '700', 'normal', conRef)), -2)
  check('guardar normal: por kilo vacío congela la de config', tarifaDe(leer('por_kilo', '', 'normal', conRef)), 650)
  check('guardar normal: por kilo con la suya (coma decimal)', tarifaDe(leer('por_kilo', '700,5', 'normal', conRef)), 700.5)
  check('guardar normal: un 0 escrito es un dato', tarifaDe(leer('por_kilo', '0', 'normal', conRef)), 0)
  check('guardar normal: ilegible se rechaza', si('error' in leer('por_kilo', '6x0', 'normal', conRef)), 1)
  check('guardar normal: negativa se rechaza', si('error' in leer('por_kilo', '-5', 'normal', conRef)), 1)
  check('guardar normal: sin ninguna tarifa se rechaza', si('error' in leer('por_kilo', '', 'normal', {})), 1)
  check('guardar: un reenvío que no existe se rechaza', si('error' in leer('dhl', null, 'normal', conRef)), 1)
  check('guardar express: por USA vacío sigue sin tarifa (la de la caja)', tarifaDe(leer('por_kilo', '', 'express', conRef)), -2)
  check('guardar express: por USA sin config tampoco se rechaza', tarifaDe(leer('por_kilo', '', 'express', {})), -2)
  check('guardar express: por USA con la suya', tarifaDe(leer('por_kilo', '600', 'express', {})), 600)
  check('guardar express: ilegible se rechaza', si('error' in leer('por_kilo', 'abc', 'express', {})), 1)

  // El pedido viaja en una caja aérea de su mismo reenvío.
  const entra = (pv: string, pr: string | null, cm: string, cr: string | null) =>
    si(motivoReenvioNoCoincide({ via: pv, reenvio: pr }, { modo: cm, reenvio: cr }) == null)
  check('caja: pedido Shoppre en caja aérea Shoppre', entra('normal', 'shoppre', 'aereo', 'shoppre'), 1)
  check('caja: pedido por kilo en caja aérea por kilo', entra('normal', 'por_kilo', 'aereo', 'por_kilo'), 1)
  check('caja: pedido por kilo NO va en caja Shoppre', entra('normal', 'por_kilo', 'aereo', 'shoppre'), 0)
  check('caja: pedido Shoppre NO va en caja por kilo', entra('normal', 'shoppre', 'aereo', 'por_kilo'), 0)
  check('caja: reenvío vacío del pedido cuenta como Shoppre', entra('normal', null, 'aereo', 'shoppre'), 1)
  check('caja: express no opina (manda la caja express)', entra('express', 'shoppre', 'express', 'por_kilo'), 1)
  check('caja: una caja no aérea no opina', entra('normal', 'por_kilo', 'express', 'shoppre'), 1)
  check('caja: proveedor que despacha él (Garuda) recibe uno por kilo',
    si(motivoReenvioNoCoincide({ via: 'normal', reenvio: 'por_kilo' }, { modo: 'aereo', reenvio: 'shoppre', despachaProveedor: true }) == null), 1)
  check('caja: el motivo dice cuál caja', si((motivoReenvioNoCoincide({ via: 'normal', reenvio: 'por_kilo' }, { modo: 'aereo', reenvio: 'shoppre' }) ?? '').includes('por kilo')), 1)

  // Cambiar el reenvío desde la ficha: solo por Miami y sin líneas en una caja.
  check('cambiar reenvío: pedido confirmado sin caja', si(motivoReenvioFijo({ via: 'normal', status: 'pedido', enCaja: false }) == null), 1)
  check('cambiar reenvío: con una línea en una caja, no', si(motivoReenvioFijo({ via: 'normal', status: 'pedido', enCaja: true }) != null), 1)
  check('cambiar reenvío: express, no', si(motivoReenvioFijo({ via: 'express', status: 'pedido', enCaja: false }) != null), 1)
  check('cambiar reenvío: cancelado, no', si(motivoReenvioFijo({ via: 'normal', status: 'cancelado', enCaja: false }) != null), 1)
}

// Aviso al teléfono (ntfy): solo cuando el último evento cambió.
{
  const si = (b: boolean) => (b ? 1 : 0)
  const c = { envioId: 12, caja: null, tramo: 'usa', numero: 'SHP-1', antes: 'Picked up', evento: 'Departed DEL', estado: 'in_transit' }
  check('aviso: evento nuevo avisa', si(avisoDeCambio(c) != null), 1)
  check('aviso: mismo evento no avisa', si(avisoDeCambio({ ...c, evento: 'Picked up' }) == null), 1)
  check('aviso: sin evento no avisa', si(avisoDeCambio({ ...c, evento: null }) == null), 1)
  check('aviso: primer evento (antes vacío) avisa', si(avisoDeCambio({ ...c, antes: null }) != null), 1)
  check('aviso: sin nombre se titula Caja #id', si(avisoDeCambio(c)!.title.includes('Caja #12 · USA')), 1)
  check('aviso: un evento normal va urgente para Firebase (4)', avisoDeCambio(c)!.priority, 4)
  check('aviso: un problema va al máximo', avisoDeCambio({ ...c, estado: 'exception' })!.priority, 5)
  check('aviso: con APP_URL lleva link a la caja', si(avisoDeCambio(c, 'https://x.ts.net')!.click === 'https://x.ts.net/envios/12'), 1)
  check('aviso: sin APP_URL no lleva link', si(!('click' in avisoDeCambio(c)!)), 1)
  check('aviso: entregada en Venezuela lleva a marcar la llegada', si(avisoDeCambio({ ...c, tramo: 'venezuela', estado: 'delivered' }, 'https://x.ts.net')!.click === 'https://x.ts.net/envios/12#llegada'), 1)
}

// Kardex: cada motivo exige su signo y un ajuste exige nota (lib/stock.ts).
console.log('\nKARDEX (motivos de stock)')
{
  const invalido = (m: Parameters<typeof motivoMovStockInvalido>[0]) => (motivoMovStockInvalido(m) != null ? 1 : 0)
  check('kardex: una venta que resta vale', invalido({ productId: 1, cantidad: -2, motivo: 'venta' }), 0)
  check('kardex: una venta positiva se rechaza', invalido({ productId: 1, cantidad: 2, motivo: 'venta' }), 1)
  check('kardex: una recepción negativa se rechaza', invalido({ productId: 1, cantidad: -1, motivo: 'recepcion' }), 1)
  check('kardex: cantidad 0 se rechaza', invalido({ productId: 1, cantidad: 0, motivo: 'conteo' }), 1)
  check('kardex: cantidad no entera se rechaza', invalido({ productId: 1, cantidad: 1.5, motivo: 'alta' }), 1)
  check('kardex: ajuste sin nota se rechaza', invalido({ productId: 1, cantidad: -1, motivo: 'ajuste' }), 1)
  check('kardex: ajuste con nota en blanco se rechaza', invalido({ productId: 1, cantidad: 3, motivo: 'ajuste', nota: '  ' }), 1)
  check('kardex: ajuste con nota vale en los dos sentidos', invalido({ productId: 1, cantidad: -1, motivo: 'ajuste', nota: 'rota' }) + invalido({ productId: 1, cantidad: 1, motivo: 'ajuste', nota: 'apareció' }), 0)
  check('kardex: todo motivo tiene signo y etiqueta', MOTIVOS_STOCK.every(m => m in SIGNO_MOTIVO && m in MOTIVO_STOCK_LABEL) ? 1 : 0, 1)
}

// Vender desde el teléfono: una lectura suma lo de la etiqueta sin pasar del stock.
console.log('\nVENDER DESDE EL TELÉFONO')
check('vender: una caja suma 1', cuantoSumar(1, 5, 0), 1)
check('vender: una bolsa de 2 suma 2', cuantoSumar(2, 5, 0), 2)
check('vender: no pasa del stock', cuantoSumar(3, 5, 4), 1)
check('vender: con todo en el carrito no suma', cuantoSumar(1, 5, 5), 0)
check('vender: sin stock no suma', cuantoSumar(1, 0, 0), 0)

// Medidas (lib/medido.ts): lo guardado es siempre UNA pieza. Lo de bolsa se pesa entero y se
// divide por lo que trae; vacío sigue vacío, nunca cero.
console.log('\nMEDIDAS DE UNA PIEZA')
{
  const si = (b: boolean) => (b ? 1 : 0)
  const f = fisicoPorUnidad({ weightGrams: 120, dimL: 10, dimA: 8, dimH: 6 })
  check('fisico: el peso tal cual', f.gramos!, 120)
  check('fisico: el volumen es L×A×H', f.cm3!, 480)
  const vacio = fisicoPorUnidad({ weightGrams: null, dimL: 10, dimA: null, dimH: 6 })
  check('fisico: sin peso sigue vacío', si(vacio.gramos === null), 1)
  check('fisico: con una arista vacía el volumen sigue vacío', si(vacio.cm3 === null), 1)
  check('bolsa: 25 g en 10 piezas = 2,5 g', pesoPorPieza(25, 10)!, 2.5)
  check('bolsa: a la décima de gramo', pesoPorPieza(10, 3)!, 3.3)
  check('bolsa: de 1 es el peso entero', pesoPorPieza(42, 1)!, 42)
  check('bolsa: 0 piezas se rechaza', si(pesoPorPieza(25, 0) === null), 1)
  check('bolsa: cantidad no entera se rechaza', si(pesoPorPieza(25, 2.5) === null), 1)
  check('bolsa: cantidad ilegible se rechaza', si(pesoPorPieza(25, NaN) === null), 1)
}

console.log('\nCOSTO REAL EN DEPÓSITO Y PISO DE MARGEN')
{
  const si = (b: boolean) => (b ? 1 : 0)
  // 1 unidad express ($18) tras haber vendido 2 marítimas ($8) → la que queda en depósito cuesta $18.
  check(
    'fifo: 1 express $18 + 2 marítimas $8 con stock=1 → $18',
    costoStockActual(1, [
      { cantidad: 1, costoUnitUsd: 18, motivo: 'recepcion' },
      { cantidad: 2, costoUnitUsd: 8, motivo: 'recepcion' },
    ], 11)!,
    18,
  )
  // Mezcla 1 express $18 + 1 marítima $8 con stock=2 → promedio ponderado $13.
  check(
    'fifo: 1 express $18 + 1 marítima $8 con stock=2 → $13',
    costoStockActual(2, [
      { cantidad: 1, costoUnitUsd: 18, motivo: 'recepcion' },
      { cantidad: 1, costoUnitUsd: 8, motivo: 'recepcion' },
    ], 11)!,
    13,
  )
  // Entrada vieja sin costoUnitUsd (null) usa el fallback de catálogo.
  check(
    'fifo: entrada con null usa fallback de catálogo',
    costoStockActual(2, [
      { cantidad: 1, costoUnitUsd: 18, motivo: 'recepcion' },
      { cantidad: 2, costoUnitUsd: null, motivo: 'saldo_inicial' },
    ], 10)!,
    14,
  )
  // Reversas de salidas ('anulacion_venta', 'devuelto_deposito') y sobrante a $0 no contaminan.
  check(
    'fifo: anulacion_venta y devuelto_deposito se ignoran',
    costoStockActual(1, [
      { cantidad: 1, costoUnitUsd: 99, motivo: 'anulacion_venta' },
      { cantidad: 1, costoUnitUsd: 50, motivo: 'devuelto_deposito' },
      { cantidad: 1, costoUnitUsd: 0, motivo: 'sobrante_recepcion' },
      { cantidad: 1, costoUnitUsd: 18, motivo: 'recepcion' },
    ], 11)!,
    18,
  )
  // Sin historial suficiente: el sobrante se cubre con fallback de catálogo.
  check(
    'fifo: faltan entradas históricas → cubre restante con fallback',
    costoStockActual(3, [{ cantidad: 1, costoUnitUsd: 18, motivo: 'recepcion' }], 9)!,
    12,
  )
  // Sin historial y sin fallback: devuelve promedio de lo cubierto si hay algo, o null si nada.
  check(
    'fifo: sin fallback, devuelve promedio de lo cubierto',
    costoStockActual(3, [{ cantidad: 1, costoUnitUsd: 18, motivo: 'recepcion' }], null)!,
    18,
  )
  check(
    'fifo: sin entradas ni fallback → null',
    si(costoStockActual(2, [], null) === null),
    1,
  )
  // Stock en 0 devuelve fallback (si hay).
  check('fifo: stock 0 devuelve fallback', costoStockActual(0, [{ cantidad: 1, costoUnitUsd: 18, motivo: 'recepcion' }], 11)!, 11)

  // Piso de margen en /ventas/new:
  // Stock barato (marítimo o relleno express barato) respeta Product.price del catálogo.
  const barato = precioVentaDeposito({ precioCatalogoUsd: 16, costoStockUsd: 7, margen: 0.30 })
  check('piso: stock barato respeta catálogo ($16)', barato.precioSugeridoUsd, 16)
  check('piso: stock barato no marca ajustadoPorCosto', si(barato.ajustadoPorCosto), 0)
  check('piso: expone pisoMargenUsd ($10)', barato.pisoMargenUsd!, 10)

  // Express caro ($18, catálogo $16, margen 30%) sube al piso $25.71.
  const caro = precioVentaDeposito({ precioCatalogoUsd: 16, costoStockUsd: 18, margen: 0.30 })
  check('piso: express caro sube al piso de margen ($25.71)', caro.precioSugeridoUsd, 25.71)
  check('piso: express caro marca ajustadoPorCosto', si(caro.ajustadoPorCosto), 1)

  // Sin costo en depósito: mantiene catálogo sin ajustar.
  const sinCosto = precioVentaDeposito({ precioCatalogoUsd: 16, costoStockUsd: null, margen: 0.30 })
  check('piso: sin costo respeta catálogo', sinCosto.precioSugeridoUsd, 16)
  check('piso: sin costo no marca ajustado', si(sinCosto.ajustadoPorCosto), 0)
}

// ── Publicaciones multicanal (MercadoLibre Venezuela + Facebook Marketplace) ──
console.log('\n── publicaciones multicanal (precios, plantillas, reconciliación y avisos)')
{
  const si = (b: boolean) => (b ? 1 : 0)
  // Brecha 25% → descuento 20% → escalón 25% (factor real 0.75).
  const cfgPub: ConfigMap = {
    bcv_usd_rate: '924.35',
    bcv_brecha_pct: '25',
    ml_comision_premium_pct: '12',
    ml_comision_clasica_pct: '10',
    ml_tipo_default: 'premium',
  }

  check('canales: default ML es premium', si(mlTipoDefault(cfgPub) === 'premium'), 1)

  // Pieza de $20.00 reales con escalón 25% → P_BCV = $26.67.
  const fb20 = calcPrecioCanal(20, 'facebook', cfgPub)!
  check('canales FB: redondea al entero superior ($26.67 → $27)', fb20.precioCanalBcv, 27)
  check('canales FB: comisión 0%', fb20.comisionPct, 0)
  check('canales FB: piso divisas = precio real ($20)', fb20.pisoDivisasReal, 20)
  check('canales FB: neto real no pierde margen (>= $20)', si(fb20.netoReal >= 20), 1)

  // MercadoLibre Premium (12%): $26.67 / 0.88 = $30.31.
  const ml20 = calcPrecioCanal(20, 'mercadolibre', cfgPub)!
  check('canales ML Premium: precio publicado $30.31', ml20.precioCanalBcv, 30.31)
  check('canales ML Premium: comisión 12%', ml20.comisionPct, 12)
  check('canales ML Premium: neto real vuelve exacto a $20.00', ml20.netoReal, 20)
  // Piso divisas ML: $20 + (3.64 * 0.75 = $2.73) = $22.73.
  check('canales ML Premium: piso divisas cubre comisión ML ($22.73)', ml20.pisoDivisasReal, 22.73)

  // MercadoLibre Clásica (10%): $26.67 / 0.90 = $29.63.
  const mlClasica = calcPrecioCanal(20, 'mercadolibre', cfgPub, { tipoMl: 'clasica' })!
  check('canales ML Clásica: precio publicado $29.63', mlClasica.precioCanalBcv, 29.63)
  check('canales ML Clásica: neto real vuelve exacto a $20.00', mlClasica.netoReal, 20)

  // Pieza de $50.00 reales: FB $67, ML Premium $75.76.
  const fb50 = calcPrecioCanal(50, 'facebook', cfgPub)!
  const ml50 = calcPrecioCanal(50, 'mercadolibre', cfgPub)!
  check('canales $50 FB: entero $67', fb50.precioCanalBcv, 67)
  check('canales $50 ML Premium: $75.76', ml50.precioCanalBcv, 75.76)
  check('canales $50: Facebook más barato que ML', si(fb50.precioCanalBcv < ml50.precioCanalBcv), 1)

  // Override manual de comisión ML (ej. 15%): $26.67 / 0.85 = $31.38.
  const mlOv = calcPrecioCanal(20, 'mercadolibre', cfgPub, { comisionPctOverride: 15 })!
  check('canales ML override 15%: $31.38', mlOv.precioCanalBcv, 31.38)

  // Sin tasa BCV o precio <= 0 → null.
  check('canales sin BCV → null', si(calcPrecioCanal(20, 'facebook', {}) === null), 1)
  check('canales precio 0 → null', si(calcPrecioCanal(0, 'mercadolibre', cfgPub) === null), 1)

  // Guardrail de salto de brecha.
  check('brecha salto seguro: 25% → 30% OK', si(brechaSaltoSeguro(25, 30)), 1)
  check('brecha salto seguro: 25% → 40% (15 pts exactos) OK', si(brechaSaltoSeguro(25, 40)), 1)
  check('brecha salto inseguro: 25% → 45% (20 pts) bloquea', si(brechaSaltoSeguro(25, 45)), 0)
  check('brecha salto inseguro: 95% bloquea', si(brechaSaltoSeguro(25, 95)), 0)

  // Plantilla comercial y política BCV limpia (sin mencionar "descuento").
  const prodBase = {
    id: 1,
    nameEs: 'Pastillas de Freno Delantero',
    bajajCode: 'JR131801',
    altSku: '36JR0001',
    compatibleModels: 'Pulsar N250 Dual ABS 2022 23, Pulsar N160 Dual ABS 2022 23',
    description: 'Juego completo original.',
    price: 20,
    stock: 3,
    discontinuedAt: null,
  }
  const borrador = generarBorradorFicha(prodBase)
  check('borrador: título <= 60 chars', si(borrador.titulo.length > 0 && borrador.titulo.length <= TITULO_MAX_CHARS), 1)
  const descMl = renderDescripcionCanal('mercadolibre', borrador, prodBase, cfgPub)
  const descFb = renderDescripcionCanal('facebook', borrador, prodBase, cfgPub)
  check('plantilla ML: incluye código Bajaj', si(descMl.includes('JR131801')), 1)
  check('plantilla ML: NO menciona descuento', si(!/descuento/i.test(descMl)), 1)
  check('plantilla FB: NO menciona descuento (política BCV limpia)', si(!/descuento/i.test(descFb)), 1)

  const fotos = ['https://motokira-images.s3.us-east-1.amazonaws.com/productos/a.webp']
  const fichaLista = { ...borrador, listoParaPublicar: true }
  const hashMl = hashContenidoPublicacion(fichaLista.titulo, descMl, fotos)

  const pubBase: PublicacionParaSync = {
    canal: 'mercadolibre',
    habilitada: true,
    estadoExterno: 'no_publicada',
    externalId: null,
    externalUrl: null,
    tipoPublicacion: 'premium',
    comisionPctOverride: null,
    precioPublicado: null,
    escalonPublicado: null,
    stockPublicado: null,
    contenidoHash: null,
    ultimoError: null,
  }

  // 1. Lista para publicar (tiene foto, ficha lista, stock > 0, BCV vigente).
  const evPub = evaluarSyncCanal(pubBase, prodBase, fichaLista, fotos, cfgPub)
  check('sync: lista para publicar', si(evPub.accion === 'publicar'), 1)

  // 2. Sin foto → bloqueada.
  const evSinFoto = evaluarSyncCanal(pubBase, prodBase, fichaLista, [], cfgPub)
  check('sync: sin foto → bloqueada', si(evSinFoto.accion === 'bloqueada'), 1)

  // 3. Activa y exactamente igual → al_dia.
  const pubActiva: PublicacionParaSync = {
    ...pubBase,
    estadoExterno: 'activa',
    externalId: 'MLV1',
    precioPublicado: 30.31,
    escalonPublicado: 25,
    stockPublicado: 3,
    contenidoHash: hashMl,
  }
  const evAlDia = evaluarSyncCanal(pubActiva, prodBase, fichaLista, fotos, cfgPub)
  check('sync: activa sincronizada → al_dia', si(evAlDia.accion === 'al_dia'), 1)

  // 4. Salta la brecha (escalón 25% → 30%) → actualizar (precio).
  const cfgBrechaAlta: ConfigMap = { ...cfgPub, bcv_brecha_pct: '35' }
  const evBrecha = evaluarSyncCanal(pubActiva, prodBase, fichaLista, fotos, cfgBrechaAlta)
  check('sync: salto brecha → actualizar', si(evBrecha.accion === 'actualizar'), 1)
  check('sync: salto brecha detecta cambio de precio', si(evBrecha.cambios.includes('precio')), 1)

  // 5. Stock baja a 0 → pausar (solo stock).
  const evSinStock = evaluarSyncCanal(pubActiva, { ...prodBase, stock: 0 }, fichaLista, fotos, cfgPub)
  check('sync: stock 0 en activa → pausar', si(evSinStock.accion === 'pausar'), 1)

  // 6. Pausada y vuelve a entrar stock → reactivar.
  const evReactivar = evaluarSyncCanal({ ...pubActiva, estadoExterno: 'pausada' }, prodBase, fichaLista, fotos, cfgPub)
  check('sync: pausada con stock nuevo → reactivar', si(evReactivar.accion === 'reactivar'), 1)

  // 7. Facebook no marca cambio de stock si sigue > 0 (3 → 2 uds sigue al día).
  const descFbHash = hashContenidoPublicacion(fichaLista.titulo, descFb, fotos)
  const pubFbActiva: PublicacionParaSync = {
    ...pubBase,
    canal: 'facebook',
    tipoPublicacion: null,
    estadoExterno: 'activa',
    precioPublicado: 27,
    escalonPublicado: 25,
    stockPublicado: 3,
    contenidoHash: descFbHash,
  }
  const evFbStock2 = evaluarSyncCanal(pubFbActiva, { ...prodBase, stock: 2 }, fichaLista, fotos, cfgPub)
  check('sync FB: stock 3 → 2 sigue al_dia', si(evFbStock2.accion === 'al_dia'), 1)

  // Resumen de cola + aviso ntfy.
  const res = resumirColaCanal([
    { eval: evBrecha, ultimoError: null },
    { eval: evSinStock, ultimoError: null },
  ])
  check('resumen cola: 1 por actualizar precio', res.porActualizarPrecio, 1)
  check('resumen cola: 1 por pausar', res.porPausar, 1)

  const aviso = avisoDesfasePublicaciones({
    escalonAntes: 25,
    escalonDespues: 30,
    pendientesMlPrecio: 2,
    pendientesFbPrecio: 3,
    pendientesPausar: 1,
  }, 'https://motokira.example')
  check('aviso ntfy: se construye con prioridad 4', aviso?.priority ?? 0, 4)
  const avisoCero = avisoDesfasePublicaciones({
    escalonAntes: 25,
    escalonDespues: 25,
    pendientesMlPrecio: 0,
    pendientesFbPrecio: 0,
    pendientesPausar: 0,
  })
  check('aviso ntfy: 0 pendientes → null', si(avisoCero === null), 1)

  const avisoAuto = avisoDesfasePublicaciones({
    escalonAntes: 25,
    escalonDespues: 30,
    pendientesMlPrecio: 0,
    pendientesFbPrecio: 0,
    pendientesPausar: 0,
    mlAutoActualizadas: 4,
    mlAutoPausadas: 1,
    mlAutoErrores: 0,
  })
  check('aviso ntfy auto-sync ML ok: prioridad 3', avisoAuto?.priority ?? 0, 3)
  check('aviso ntfy auto-sync ML ok: menciona 4 actualizadas', si(Boolean(avisoAuto?.message.includes('4 actualizadas'))), 1)
}

console.log('\nMERCADOLIBRE VENEZUELA (payloads, texto plano, comisiones, errores)')
{
  const si = (b: boolean) => (b ? 1 : 0)

  // Sanitizador de texto plano (sin HTML ni emojis, preservando acentos y viñetas).
  const limpio = sanitizarTextoPlanoMl('<b>Pastillas</b> originales 🏍️✨\r\n\r\n\r\n• Bajaj N250 ñandú')
  check('ML texto plano: elimina HTML y emojis', si(!limpio.includes('<b>') && !limpio.includes('🏍') && !limpio.includes('✨')), 1)
  check('ML texto plano: preserva español y viñeta', si(limpio.includes('• Bajaj N250 ñandú')), 1)

  // Payload POST /items en MLV.
  const payloadCrear = construirPayloadCrearItemMl({
    titulo: 'Pastillas Freno Delantero Pulsar N250 Bajaj Original',
    categoryId: 'MLV1747',
    precioBcv: 30.314,
    stock: 3,
    condicion: 'nuevo',
    tipoMl: 'premium',
    urlsFotos: Array.from({ length: 12 }, (_, i) => `https://img.example/${i}.webp`),
    marca: 'Bajaj Original',
    bajajCode: 'JR131801',
    altSku: '36JR0001',
    compatibleModels: 'Pulsar N250 Dual ABS 2022 23',
  })
  check('ML crear: currency USD', si(payloadCrear.currency_id === 'USD'), 1)
  check('ML crear: listing_type_id gold_pro (Premium)', si(payloadCrear.listing_type_id === 'gold_pro'), 1)
  check('ML crear: redondea precio a 2 decimales', payloadCrear.price, 30.31)
  check('ML crear: limita fotos a 10 máximo', payloadCrear.pictures.length, 10)
  check('ML crear: sin Envío Gratis y retiro en persona', si(payloadCrear.shipping.mode === 'not_specified' && !payloadCrear.shipping.free_shipping && payloadCrear.shipping.local_pick_up), 1)
  check('ML crear: incluye BRAND y PART_NUMBER', si(payloadCrear.attributes.some(a => a.id === 'BRAND') && payloadCrear.attributes.some(a => a.id === 'PART_NUMBER' && a.value_name === 'JR131801')), 1)

  // Payload PUT /items/{id}: pausar, actualizar solo precio, reactivar.
  const planPausa = construirPayloadActualizarItemMl({
    accion: 'pausar',
    cambios: [],
    precioBcv: 30.31,
    stock: 0,
    titulo: 'X',
    urlsFotos: [],
  })
  check('ML pausar: envía solo status=paused (no available_quantity=0)', si(planPausa.body.status === 'paused' && planPausa.body.available_quantity === undefined && !planPausa.actualizarDescripcion), 1)

  const planPrecio = construirPayloadActualizarItemMl({
    accion: 'actualizar',
    cambios: ['precio'],
    precioBcv: 32.5,
    stock: 3,
    titulo: 'X',
    urlsFotos: ['https://img.example/1.webp'],
  })
  check('ML actualizar precio: solo manda price', si(planPrecio.body.price === 32.5 && planPrecio.body.available_quantity === undefined && planPrecio.body.title === undefined && !planPrecio.actualizarDescripcion), 1)

  const planReactivar = construirPayloadActualizarItemMl({
    accion: 'reactivar',
    cambios: [],
    precioBcv: 32.5,
    stock: 4,
    titulo: 'X',
    urlsFotos: ['https://img.example/1.webp'],
    contenidoCambio: true,
  })
  check('ML reactivar: envía status=active + stock + precio + desc', si(planReactivar.body.status === 'active' && planReactivar.body.available_quantity === 4 && planReactivar.body.price === 32.5 && planReactivar.actualizarDescripcion), 1)

  // Análisis de comisión real (/sites/MLV/listing_prices).
  const comOk = analizarComisionRealMl(
    [{ listing_type_id: 'gold_pro', sale_fee_amount: 3.64 }],
    'premium',
    12,
    30.31,
  )!
  check('ML comisión real igual a Config (12%): sin alerta', si(comOk.alerta === null), 1)

  const comDiff = analizarComisionRealMl(
    [{ listing_type_id: 'gold_pro', sale_fee_amount: 4.85 }],
    'premium',
    12,
    30.31,
  )!
  check('ML comisión real 16% vs 12%: genera alerta', si(comDiff.alerta !== null && comDiff.diferenciaPts > 3), 1)

  // Errores de API ML.
  const errFmt = formatearErrorMl(400, {
    message: 'Validation error',
    cause: [{ code: 'item.title.not_modifiable', message: 'Title cannot be modified after bids', type: 'error' }],
  })
  check('ML error formatter: incluye causa legible', si(errFmt.includes('Validation error') && errFmt.includes('Title cannot be modified')), 1)
  check('ML título inmutable detectado', si(esErrorTituloInmutableMl(400, { cause: [{ code: 'item.title.not_modifiable' }] })), 1)
}

// ── Fase 3: Worker local de Facebook Marketplace ─────────────────────────────────────────
console.log('\nWORKER FACEBOOK MARKETPLACE (FASE 3)')
{
  const si = (b: boolean) => (b ? 1 : 0)

  // Orden de prioridad: pausar → actualizar → reactivar → publicar; desempate por stock desc.
  const ordenadas = ordenarTareasFb([
    { accion: 'publicar', stock: 5, productId: 10 },
    { accion: 'actualizar', stock: 2, productId: 20 },
    { accion: 'pausar', stock: 0, productId: 30 },
    { accion: 'actualizar', stock: 8, productId: 21 },
    { accion: 'reactivar', stock: 3, productId: 40 },
  ])
  check('FB orden: pausar primero (evitar venta sin stock)', ordenadas[0].productId, 30)
  check('FB orden: actualizar con mayor stock antes que menor stock', ordenadas[1].productId, 21)
  check('FB orden: segundo actualizar', ordenadas[2].productId, 20)
  check('FB orden: reactivar antes de publicar', ordenadas[3].productId, 40)
  check('FB orden: publicar al final', ordenadas[4].productId, 10)

  // Filtrado por modo (fb:publish vs fb:sync)
  check('FB modo publish incluye publicar y reactivar', si(filtrarAccionPorModoFb('publish', 'publicar') && filtrarAccionPorModoFb('publish', 'reactivar') && !filtrarAccionPorModoFb('publish', 'pausar')), 1)
  check('FB modo sync incluye pausar y actualizar', si(filtrarAccionPorModoFb('sync', 'pausar') && filtrarAccionPorModoFb('sync', 'actualizar') && !filtrarAccionPorModoFb('sync', 'publicar')), 1)

  // Extracción de ID numérico y normalización de URLs de Marketplace
  check('FB ID desde URL /item/', si(extraerExternalIdFacebook('https://www.facebook.com/marketplace/item/123456789012345/?ref=search') === '123456789012345'), 1)
  check('FB ID desde URL /edit/?listing_id=', si(extraerExternalIdFacebook('https://www.facebook.com/marketplace/edit/?listing_id=987654321098') === '987654321098'), 1)
  check('FB ID desde string numérico puro', si(extraerExternalIdFacebook('555444333222') === '555444333222'), 1)
  check('FB ID texto inválido → null', si(extraerExternalIdFacebook('https://facebook.com/marketplace') === null), 1)
  check('FB URL normalizada canónica', si(normalizarUrlItemFacebook('https://m.facebook.com/marketplace/item/1234567890/?ref=x') === 'https://www.facebook.com/marketplace/item/1234567890/'), 1)
  check('FB URL de edición directa', si(urlEdicionFacebook(null, 'https://www.facebook.com/marketplace/item/1234567890/') === 'https://www.facebook.com/marketplace/edit/?listing_id=1234567890'), 1)

  // Transiciones de estado externo (fallo nunca pisa estado previo)
  check('FB estado: publicar ok → activa', si(calcularEstadoDespuesResultadoFb('publicar', true, 'no_publicada') === 'activa'), 1)
  check('FB estado: pausar ok → pausada', si(calcularEstadoDespuesResultadoFb('pausar', true, 'activa') === 'pausada'), 1)
  check('FB estado: fallo conserva estado previo', si(calcularEstadoDespuesResultadoFb('pausar', false, 'activa') === 'activa'), 1)

  // Validación estricta del payload POST /api/worker/facebook/[id]/resultado
  const okPayload = validarResultadoWorkerFb({
    ok: true,
    accion: 'publicar',
    externalUrl: 'https://www.facebook.com/marketplace/item/112233445566/',
    precioAplicado: 25,
  })
  check('FB payload válido deriva externalId desde URL', si(okPayload.ok && okPayload.data.externalId === '112233445566' && okPayload.data.precioAplicado === 25), 1)

  const errSinMsg = validarResultadoWorkerFb({ ok: false, accion: 'actualizar' })
  check('FB payload ok=false sin error → rechazado', si(!errSinMsg.ok), 1)

  const errUrl = validarResultadoWorkerFb({ ok: true, accion: 'publicar', externalUrl: 'ftp://malo' })
  check('FB payload URL inválida → rechazado', si(!errUrl.ok), 1)

  const errPrecio = validarResultadoWorkerFb({ ok: true, accion: 'actualizar', precioAplicado: -5 })
  check('FB payload precio negativo → rechazado', si(!errPrecio.ok), 1)

  check('FB limpiarTexto normaliza saltos', si(limpiarTextoParaFb('A\r\n\r\n\r\nB  ') === 'A\n\nB'), 1)
}

// ── Nombres bilingües y traducciones IA ───────────────────────────────────────────────────
console.log('\nNOMBRES BILINGÜES Y TRADUCCIONES IA')
{
  const si = (b: boolean) => (b ? 1 : 0)

  // Pieza sin traducir (materialize-catalog copia nameEn a nameEs)
  const sinTrad = { nameEs: 'Oil Seal Fork', nameEn: 'Oil Seal Fork' }
  check('nombreInterno prioriza nameEn', si(nombreInterno(sinTrad) === 'Oil Seal Fork'), 1)
  check('nombreCliente usa nameEs', si(nombreCliente(sinTrad) === 'Oil Seal Fork'), 1)
  check('pieza sin traducir: necesitaTraduccionPieza = true', si(necesitaTraduccionPieza(sinTrad)), 1)
  check('pieza sin traducir: tieneTraduccionPieza = false', si(!tieneTraduccionPieza(sinTrad)), 1)

  // Pieza traducida al español venezolano
  const trad = { nameEs: 'Estopera de barra telescópica', nameEn: 'Oil Seal Fork' }
  check('pieza traducida: nombreInterno sigue en inglés', si(nombreInterno(trad) === 'Oil Seal Fork'), 1)
  check('pieza traducida: nombreCliente muestra español', si(nombreCliente(trad) === 'Estopera de barra telescópica'), 1)
  check('pieza traducida: necesitaTraduccionPieza = false', si(!necesitaTraduccionPieza(trad)), 1)
  check('pieza traducida: tieneTraduccionPieza = true', si(tieneTraduccionPieza(trad)), 1)

  // Pieza creada a mano solo en español (sin nameEn)
  const manualEs = { nameEs: 'Guaya de cloche', nameEn: null }
  check('pieza manual sin nameEn: nombreInterno cae a nameEs', si(nombreInterno(manualEs) === 'Guaya de cloche'), 1)
  check('pieza manual sin nameEn: no necesita traducción', si(!necesitaTraduccionPieza(manualEs)), 1)
  check('pieza manual sin nameEn: tieneTraduccionPieza = false (no duplicar)', si(!tieneTraduccionPieza(manualEs)), 1)

  // Ensambles: nameEn suele venir con "| Modelo" de 99rpm
  const ensSin = { nameEs: 'Front Fork', nameEn: 'Front Fork | Pulsar NS200' }
  check('ensamble interno limpia sufijo después de |', si(nombreEnsambleInterno(ensSin) === 'Front Fork'), 1)
  check('ensamble sin traducir: necesitaTraduccionEnsamble = true', si(necesitaTraduccionEnsamble(ensSin)), 1)
  check('ensamble sin traducir: tieneTraduccionEnsamble = false', si(!tieneTraduccionEnsamble(ensSin)), 1)

  const ensTrad = { nameEs: 'Suspensión delantera (barras)', nameEn: 'Front Fork | Pulsar NS200' }
  check('ensamble traducido: interno en inglés', si(nombreEnsambleInterno(ensTrad) === 'Front Fork'), 1)
  check('ensamble traducido: cliente en español', si(nombreEnsambleCliente(ensTrad) === 'Suspensión delantera (barras)'), 1)
  check('ensamble traducido: tieneTraduccionEnsamble = true', si(tieneTraduccionEnsamble(ensTrad)), 1)

  // Búsqueda bilingüe sin sensibilidad a tildes ni mayúsculas
  check('coincideNombre encuentra por inglés', si(coincideNombre(trad, 'oil seal')), 1)
  check('coincideNombre encuentra por español con tilde', si(coincideNombre(trad, 'telescópica')), 1)
  check('coincideNombre encuentra por español SIN tilde', si(coincideNombre(trad, 'telescopica')), 1)
  check('coincideNombre ignora espacios repetidos', si(coincideNombre(trad, '  estopera   de  barra ')), 1)
  check('coincideNombre no da falso positivo', si(!coincideNombre(trad, 'rolinera')), 1)

  // Parser de traducciones IA: completo con prosa + bloque ```json
  const rawCompleto = `Aquí tienes la traducción:
\`\`\`json
{
  "ensambles": [
    { "id": 12, "nameEs": "Suspensión delantera." }
  ],
  "piezas": [
    { "bajajCode": "jf121001", "nameEs": "Estopera de barra &amp; guardapolvo." },
    { "id": 99, "nombreEs": "Rolinera de rueda trasera" }
  ]
}
\`\`\``
  const p1 = parseTraducciones(rawCompleto)
  check('parseTraducciones ok en bloque markdown', si(p1.ok), 1)
  if (p1.ok) {
    check('parseTraducciones ensambles: quita punto final', si(p1.ensambles.length === 1 && p1.ensambles[0].nameEs === 'Suspensión delantera'), 1)
    check('parseTraducciones piezas: decodifica &amp; y lee SKU', si(p1.piezas[0].code === 'jf121001' && p1.piezas[0].nameEs === 'Estopera de barra & guardapolvo'), 1)
    check('parseTraducciones piezas: acepta alias nombreEs e id', si(p1.piezas[1].id === 99 && p1.piezas[1].nameEs === 'Rolinera de rueda trasera'), 1)
  }

  // Parser: formato alternativo { ensamble, piezas } y array directo
  const p2 = parseTraducciones(JSON.stringify({ ensamble: { id: 5, traduccion: 'Freno trasero' }, piezas: [] }))
  check('parseTraducciones acepta ensamble singular + alias traduccion', si(p2.ok && p2.ensambles.length === 1 && p2.ensambles[0].nameEs === 'Freno trasero'), 1)

  const p3 = parseTraducciones(JSON.stringify([{ bajajCode: 'DK101010', spanish: 'Empacadura de cilindro' }]))
  check('parseTraducciones acepta array directo + alias spanish', si(p3.ok && p3.piezas.length === 1 && p3.piezas[0].nameEs === 'Empacadura de cilindro'), 1)

  // Parser: rechaza vacío y registra errores por fila inválida (sin identificador o demasiado largo)
  check('parseTraducciones vacío → error', si(!parseTraducciones('   ').ok), 1)
  const pSinId = parseTraducciones('{"piezas":[{"nameEs":"Estopera"}]}')
  check('parseTraducciones sin identificador → fila rechazada en errors', si(pSinId.ok && pSinId.piezas.length === 0 && pSinId.errors.length === 1), 1)
  const muyLargo = 'a'.repeat(MAX_NOMBRE_TRADUCIDO + 5)
  const pLargo = parseTraducciones(JSON.stringify({ piezas: [{ id: 1, nameEs: muyLargo }] }))
  check('parseTraducciones nombre demasiado largo → fila rechazada en errors', si(pLargo.ok && pLargo.piezas.length === 0 && pLargo.errors.length === 1), 1)

  // Advertencias no bloqueantes (igual al inglés o SKU pegado)
  const wIgual = chequearTraduccion({ nameEs: 'Oil Seal', nameEn: 'Oil Seal', bajajCode: 'JF121001' })
  check('chequearTraduccion avisa si quedó igual al inglés', si(wIgual.length === 1 && wIgual[0].includes('igual')), 1)
  const wSku = chequearTraduccion({ nameEs: 'Estopera JF121001', nameEn: 'Oil Seal', bajajCode: 'JF121001' })
  check('chequearTraduccion avisa si pegó el SKU dentro del nombre', si(wSku.length === 1 && wSku[0].includes('código')), 1)
  check('chequearTraduccion limpio devuelve []', chequearTraduccion({ nameEs: 'Estopera de barra', nameEn: 'Oil Seal', bajajCode: 'JF121001' }).length, 0)

  // Resolver de piezas de conjunto sin SKU: después de traducir nameEs, un snapshot histórico
  // en inglés sigue resolviendo al mismo producto gracias al fallback por nameEn.
  const resolverTrad = construirResolver([
    { id: 777, bajajCode: null, nameEs: 'Estopera de barra', nameEn: 'Oil Seal Fork' },
  ])
  check(
    'construirResolver resuelve snapshot histórico en inglés tras traducir nameEs',
    resolverTrad({ bajajCode: null, nameEs: 'Oil Seal Fork', quantity: 1, groupName: '' }) ?? -1,
    777,
  )
  check(
    'construirResolver también resuelve snapshot nuevo en español',
    resolverTrad({ bajajCode: null, nameEs: 'Estopera de barra', quantity: 1, groupName: '' }) ?? -1,
    777,
  )

  // Etiquetas en español (nombre universal + sinónimos para búsqueda)
  const parsedTags = parseEtiquetas('Retén de horquilla, reten de horquilla.; Sello de aceite\n Retenedor de barra , ')
  check(
    'parseEtiquetas separa por coma/punto y coma/salto, limpia punto y deduplica sin tildes',
    si(parsedTags.join(' | ') === 'Retén de horquilla | Sello de aceite | Retenedor de barra'),
    1,
  )
  check('parseEtiquetas vacío o null devuelve []', parseEtiquetas(' , ; ').length + parseEtiquetas(null).length, 0)

  const fmtTags = formatearEtiquetas(
    ['Estopera de barra telescópica', 'Retén de horquilla', 'Oil Seal Fork', 'Sello de aceite', 'Reten de horquilla'],
    { nameEs: 'Estopera de barra telescópica', nameEn: 'Oil Seal Fork' },
  )
  check(
    'formatearEtiquetas excluye nameEs y nameEn y deduplica preservando orden (universal primero)',
    si(fmtTags === 'Retén de horquilla, Sello de aceite'),
    1,
  )
  check(
    'formatearEtiquetas devuelve null si solo quedaban duplicados de nameEs',
    si(formatearEtiquetas(['Estopera de barra'], { nameEs: 'estopera de barra' }) === null),
    1,
  )

  // Búsqueda por etiquetas (universal y sinónimos, con o sin tildes)
  const tradConTags = {
    nameEs: 'Estopera de barra telescópica',
    nameEn: 'Oil Seal Fork',
    etiquetas: 'Retén de horquilla, Sello de aceite, Retenedor de barra',
  }
  check('coincideNombre encuentra por etiqueta universal con tilde', si(coincideNombre(tradConTags, 'retén de horquilla')), 1)
  check('coincideNombre encuentra por etiqueta universal SIN tilde', si(coincideNombre(tradConTags, 'reten de horquilla')), 1)
  check('coincideNombre encuentra por sinónimo en etiquetas', si(coincideNombre(tradConTags, 'sello de aceite')), 1)
  check('coincideNombre sigue sin dar falsos positivos con etiquetas', si(!coincideNombre(tradConTags, 'rodamiento')), 1)

  // Parser de traducciones IA: etiquetas (array, CSV, nombreUniversal al inicio, y ausente = undefined)
  const pTags = parseTraducciones(JSON.stringify({
    piezas: [
      {
        bajajCode: 'JF121001',
        nameEs: 'Estopera de barra',
        etiquetas: ['Retén de horquilla.', 'Sello de aceite', 'Reten de horquilla'],
      },
      {
        id: 2,
        nameEs: 'Guaya de cloche',
        etiquetas: 'Cable de embrague, Chicote de clutch',
      },
      {
        id: 3,
        nameEs: 'Rolinera de rueda',
        nombreUniversal: 'Rodamiento de rueda',
        sinonimos: ['Balero de rueda', 'Rulemán'],
      },
      {
        id: 4,
        nameEs: 'Empacadura de cilindro',
      },
    ],
  }))
  check('parseTraducciones con etiquetas ok', si(pTags.ok && pTags.piezas.length === 4), 1)
  if (pTags.ok) {
    check(
      'parseTraducciones: array de etiquetas limpio y deduplicado',
      si(pTags.piezas[0].etiquetas?.join(' | ') === 'Retén de horquilla | Sello de aceite'),
      1,
    )
    check(
      'parseTraducciones: etiquetas en string CSV',
      si(pTags.piezas[1].etiquetas?.join(' | ') === 'Cable de embrague | Chicote de clutch'),
      1,
    )
    check(
      'parseTraducciones: nombreUniversal queda primero antes de sinonimos',
      si(pTags.piezas[2].etiquetas?.join(' | ') === 'Rodamiento de rueda | Balero de rueda | Rulemán'),
      1,
    )
    check(
      'parseTraducciones: si no viene etiquetas queda undefined (no borra las existentes)',
      si(pTags.piezas[3].etiquetas === undefined),
      1,
    )
  }
}

console.log('\nTIPO DE PRODUCTO, SKU INTERNO Y AUTOMATIZACIONES EN ESPAÑOL')
{
  const si = (b: boolean) => (b ? 1 : 0)

  // Análisis de SKU: caso real /products/6020 (AMZD4002 = Amazon + Dominar 400 + #2)
  const amzD400 = analizarCodigoSku('AMZD4002')
  check('AMZD4002: no es código Bajaj OEM', si(!amzD400.esCodigoBajajOem), 1)
  check('AMZD4002: origen = interno', si(amzD400.origen === 'interno'), 1)
  check('AMZD4002: etiqueta indica Amazon + Dominar 400 + #2', si(amzD400.etiqueta.includes('Amazon') && amzD400.etiqueta.includes('Dominar 400') && amzD400.etiqueta.includes('#2')), 1)
  check('AMZD4002: tipo inferido = accesorio', si(inferirTipoProducto({ bajajCode: 'AMZD4002' }) === 'accesorio'), 1)

  // Otros SKUs internos reales del catálogo
  check('AMZN2503 → accesorio', si(inferirTipoProducto({ bajajCode: 'AMZN2503' }) === 'accesorio'), 1)
  check('MEGN2502 → accesorio', si(inferirTipoProducto({ bajajCode: 'MEGN2502' }) === 'accesorio'), 1)
  check('AMZ01234 (bomba gasolina Amazon) → alternativo', si(inferirTipoProducto({ bajajCode: 'AMZ01234' }) === 'alternativo'), 1)
  check('WSP12345 → alternativo', si(inferirTipoProducto({ bajajCode: 'WSP12345' }) === 'alternativo'), 1)
  check('sin código pero ensamble Accesorios N250 → accesorio', si(inferirTipoProducto({ bajajCode: null, ensambles: ['Accesorios N250'] }) === 'accesorio'), 1)

  // Códigos Bajaj OEM reales (incluyendo ensamble 99rpm "Petrol Tank Accessories")
  check('JR131801 es código Bajaj OEM', si(esCodigoBajajOem('JR131801')), 1)
  check('36JR0001 es código Bajaj OEM', si(esCodigoBajajOem('36JR0001')), 1)
  check('DK141013 de 99rpm en "Petrol Tank Accessories" sigue siendo original_bajaj', si(
    inferirTipoProducto({
      bajajCode: 'DK141013',
      sourceUrl: 'https://www.99rpm.com/bajaj/cap-tank-dk141013.html',
      ensambles: ['Petrol Tank Accessories'],
    }) === 'original_bajaj',
  ), 1)

  // resolverTipoProducto respeta el tipo guardado y cae a inferido cuando falta
  check('resolverTipoProducto usa valor guardado válido', si(resolverTipoProducto('alternativo', { bajajCode: 'JR131801' }) === 'alternativo'), 1)
  check('resolverTipoProducto infiere si null', si(resolverTipoProducto(null, { bajajCode: 'AMZD4002' }) === 'accesorio'), 1)
  check('marcaDefaultPorTipo: original → Bajaj, accesorio → Genérico, alternativo → Alternativo', si(
    marcaDefaultPorTipo('original_bajaj') === 'Bajaj' &&
    marcaDefaultPorTipo('accesorio') === 'Genérico' &&
    marcaDefaultPorTipo('alternativo') === 'Alternativo',
  ), 1)

  // Plantilla comercial para accesorio (/products/6020): español + sin "original Bajaj" + sin código OEM falso
  const acc6020 = {
    id: 6020,
    nameEs: 'Elevador de manubrio',
    nameEn: 'Handlebar Riser',
    etiquetas: 'Alza manubrio, Elevador de timón',
    bajajCode: 'AMZD4002',
    altSku: null,
    sourceUrl: 'https://www.amazon.com/dp/B0EXAMPLE',
    compatibleModels: 'Dominar 400 UG',
    description: 'Aluminio CNC anodizado negro.',
    ensambles: ['Accesorios Dominar 400'],
    price: 35,
    stock: 2,
    discontinuedAt: null,
  }
  const borradorAcc = generarBorradorFicha(acc6020)
  check('borrador 6020: tipoProducto = accesorio', si(borradorAcc.tipoProducto === 'accesorio'), 1)
  check('borrador 6020: marca = Genérico', si(borradorAcc.marca === 'Genérico'), 1)
  check('borrador 6020: título en español sin "Original"', si(
    borradorAcc.titulo.includes('Elevador de manubrio') &&
    !/original/i.test(borradorAcc.titulo) &&
    borradorAcc.titulo.length <= TITULO_MAX_CHARS,
  ), 1)
  check('borrador 6020: descripción NO mete etiquetas, original Bajaj ni AMZD4002', si(
    !borradorAcc.descripcion.includes('Alza manubrio') &&
    !/tambi[eé]n conocido como/i.test(borradorAcc.descripcion) &&
    !/original\s+bajaj/i.test(borradorAcc.descripcion) &&
    !borradorAcc.descripcion.includes('AMZD4002'),
  ), 1)
  const descMlAcc = renderDescripcionCanal('mercadolibre', borradorAcc, acc6020, {})
  const descFbAcc = renderDescripcionCanal('facebook', borradorAcc, acc6020, {})
  check('render ML/FB 6020: pie por defecto y cuerpo NO dicen "original Bajaj" ni "Código Bajaj: AMZD4002"', si(
    !/original\s+bajaj/i.test(descMlAcc) &&
    !/original\s+bajaj/i.test(descFbAcc) &&
    !descMlAcc.includes('AMZD4002') &&
    !descFbAcc.includes('AMZD4002'),
  ), 1)
  check('pie por defecto ML/FB menciona zonas céntricas de Caracas y NO menciona Zelle', si(
    descMlAcc.includes('zonas céntricas de Caracas') &&
    descFbAcc.includes('zonas céntricas de Caracas') &&
    !/zelle/i.test(descMlAcc) &&
    !/zelle/i.test(descFbAcc),
  ), 1)
  check('descripción ML/FB no agrega bloque de Compatibilidad ni Modelos compatibles', si(
    !borradorAcc.descripcion.includes('Modelos compatibles:') &&
    !descMlAcc.includes('Compatibilidad:') &&
    !descFbAcc.includes('Compatibilidad:'),
  ), 1)

  // Si la descripción redactada con IA ya incluye métodos de pago / entregas en Caracas, NO duplica el pie.
  const descConPiePropio = 'Filtro de gasolina original Bajaj.\n\n• Entregas personales en zonas céntricas de Caracas.\n• Métodos de pago: Pago Móvil BCV, efectivo y Binance.'
  check('cuerpoYaIncluyePie detecta métodos de pago', si(cuerpoYaIncluyePie(descConPiePropio)), 1)
  const descRenderSinDup = renderDescripcionCanal(
    'mercadolibre',
    { titulo: 'Filtro gasolina', descripcion: descConPiePropio, marca: 'Bajaj', condicion: 'nuevo', tipoProducto: 'original_bajaj' },
    acc6020,
    {},
  )
  check('renderDescripcionCanal no duplica métodos de pago si ya vienen en el cuerpo', (descRenderSinDup.match(/Pago Móvil/gi) ?? []).length, 1)

  // Plantilla comercial para repuesto original traducido al español venezolano (etiquetas aparte)
  const repOriginal = {
    id: 100,
    nameEs: 'Estopera de barra delantera',
    nameEn: 'Oil Seal Fork',
    etiquetas: 'Retén de horquilla delantera, Sello de aceite',
    bajajCode: 'JR161036',
    altSku: null,
    sourceUrl: 'https://www.99rpm.com/bajaj/oil-seal-jr161036.html',
    compatibleModels: 'Pulsar N250 Dual ABS 2022 23',
    description: null,
    price: 8,
    stock: 4,
    discontinuedAt: null,
  }
  const borradorOrig = generarBorradorFicha(repOriginal)
  check('borrador original: usa español venezolano + marca Bajaj y NO mete etiquetas en descripción', si(
    borradorOrig.titulo.includes('Estopera') &&
    !borradorOrig.titulo.includes('Oil Seal') &&
    borradorOrig.marca === 'Bajaj' &&
    borradorOrig.descripcion.includes('Código de parte Bajaj: JR161036') &&
    !borradorOrig.descripcion.includes('Retén de horquilla delantera') &&
    !/tambi[eé]n conocido como/i.test(borradorOrig.descripcion),
  ), 1)

  // Las etiquetas van al campo dedicado de Facebook Marketplace (máx. 20) y NO en el prompt de descripción IA
  const tagsFb = etiquetasParaFb('Retén de horquilla delantera, Sello de aceite, Reten de horquilla delantera')
  check('etiquetasParaFb limpia y deduplica etiquetas para la sección aparte de FB', si(
    tagsFb.length === 2 && tagsFb[0] === 'Retén de horquilla delantera' && tagsFb[1] === 'Sello de aceite',
  ), 1)
  const promptSinTags = fichaVentaPrompt({
    nombre: 'Estopera de barra delantera',
    etiquetas: 'Retén de horquilla delantera, Sello de aceite',
    tipoProducto: 'original_bajaj',
    codigoBajajOem: 'JR161036',
  })
  check('fichaVentaPrompt NO inyecta etiquetas en los datos y prohíbe meterlas en la descripción', si(
    !promptSinTags.includes('Retén de horquilla delantera') &&
    promptSinTags.includes('NO incluyas etiquetas'),
  ), 1)

  // Atributos de MercadoLibre: accesorio AMZD4002 → SELLER_SKU + BRAND Genérico, SIN OEM ni PART_NUMBER
  const payloadAcc = construirPayloadCrearItemMl({
    titulo: borradorAcc.titulo,
    categoryId: 'MLV1747',
    precioBcv: 50,
    stock: 2,
    condicion: 'nuevo',
    tipoMl: 'premium',
    urlsFotos: ['https://img.example/6020.webp'],
    marca: '',
    tipoProducto: 'accesorio',
    bajajCode: 'AMZD4002',
    altSku: null,
    sourceUrl: acc6020.sourceUrl,
    compatibleModels: acc6020.compatibleModels,
  })
  const attrAcc = (id: string) => payloadAcc.attributes.find(a => a.id === id)?.value_name
  check('ML accesorio 6020: BRAND = Genérico', si(attrAcc('BRAND') === 'Genérico'), 1)
  check('ML accesorio 6020: SELLER_SKU = AMZD4002', si(attrAcc('SELLER_SKU') === 'AMZD4002'), 1)
  check('ML accesorio 6020: NO envía OEM ni PART_NUMBER', si(!attrAcc('OEM') && !attrAcc('PART_NUMBER')), 1)

  // Atributos de MercadoLibre: original JR161036 → OEM + PART_NUMBER + BRAND Bajaj
  const payloadOrig = construirPayloadCrearItemMl({
    titulo: borradorOrig.titulo,
    categoryId: 'MLV1747',
    precioBcv: 12,
    stock: 4,
    condicion: 'nuevo',
    tipoMl: 'premium',
    urlsFotos: ['https://img.example/100.webp'],
    marca: '',
    tipoProducto: 'original_bajaj',
    bajajCode: 'JR161036',
    altSku: null,
    sourceUrl: repOriginal.sourceUrl,
    compatibleModels: repOriginal.compatibleModels,
  })
  const attrOrig = (id: string) => payloadOrig.attributes.find(a => a.id === id)?.value_name
  check('ML original JR161036: BRAND = Bajaj', si(attrOrig('BRAND') === 'Bajaj'), 1)
  check('ML original JR161036: envía SELLER_SKU, OEM y PART_NUMBER', si(
    attrOrig('SELLER_SKU') === 'JR161036' &&
    attrOrig('OEM') === 'JR161036' &&
    attrOrig('PART_NUMBER') === 'JR161036',
  ), 1)

  // Parser de ficha de venta IA (JSON + recorte >60 + avisos + fallback texto plano)
  const iaJson = leerFichaVentaIA(`\`\`\`json
{
  "titulo": "Filtro de Gasolina Pulsar N160 N250 Bajaj Original Nuevo En Caja Sellada",
  "marca": "Bajaj",
  "descripcion": "Filtro de gasolina original Bajaj.\\n• Entregas personales en zonas céntricas de Caracas."
}
\`\`\``)
  check('leerFichaVentaIA JSON ok', si(iaJson.ok), 1)
  if (iaJson.ok) {
    check('leerFichaVentaIA recorta título > 60 chars y avisa', si(
      (iaJson.ficha.titulo?.length ?? 99) <= TITULO_MAX_CHARS &&
      iaJson.avisos.some(a => a.includes('recortó')),
    ), 1)
    check('leerFichaVentaIA extrae marca Bajaj y descripción', si(
      iaJson.ficha.marca === 'Bajaj' && Boolean(iaJson.ficha.descripcion?.includes('Caracas')),
    ), 1)
  }
  const iaAvisos = leerFichaVentaIA(
    JSON.stringify({
      titulo: 'Elevador de Manubrio Dominar 400',
      descripcion: 'Accesorio AMZD4002 con descuento en divisas, escribe al 0414-1234567.',
    }),
    { skuInternoProhibido: 'AMZD4002' },
  )
  check('leerFichaVentaIA avisa por descuento, teléfono y SKU interno', si(
    iaAvisos.ok && iaAvisos.avisos.length === 3,
  ), 1)
  const iaAvisoTags = leerFichaVentaIA(
    JSON.stringify({
      titulo: 'Estopera de Barra Pulsar N250 Bajaj Original',
      descripcion: 'Estopera original Bajaj.\nTambién conocido como: retén de horquilla.',
    }),
  )
  check('leerFichaVentaIA avisa si la IA mete "También conocido como" en la descripción', si(
    iaAvisoTags.ok && iaAvisoTags.avisos.some(a => a.includes('sección aparte')),
  ), 1)
  const iaPlano = leerFichaVentaIA('Filtro nuevo 🏍️\nEntregas en zonas céntricas de Caracas.')
  check('leerFichaVentaIA acepta texto plano como descripción y limpia emojis', si(
    iaPlano.ok && iaPlano.ficha.titulo === null && Boolean(iaPlano.ficha.descripcion?.includes('Caracas')) && !iaPlano.ficha.descripcion?.includes('🏍'),
  ), 1)

  // Flag sinTraducir en evaluarSyncCanal
  const cfgMin: ConfigMap = { bcv_usd_rate: '50', bcv_brecha_pct: '25' }
  const pubMin: PublicacionParaSync = {
    canal: 'mercadolibre',
    habilitada: true,
    estadoExterno: 'no_publicada',
    externalId: null,
    externalUrl: null,
    tipoPublicacion: 'premium',
    comisionPctOverride: null,
    precioPublicado: null,
    escalonPublicado: null,
    stockPublicado: null,
    contenidoHash: null,
    ultimoError: null,
  }
  const evSinTrad = evaluarSyncCanal(
    pubMin,
    { ...repOriginal, nameEs: 'Oil Seal Fork', nameEn: 'Oil Seal Fork' },
    null,
    ['https://img.example/100.webp'],
    cfgMin,
  )
  const evTrad = evaluarSyncCanal(
    pubMin,
    repOriginal,
    null,
    ['https://img.example/100.webp'],
    cfgMin,
  )
  check('evaluarSyncCanal: marca sinTraducir=true cuando nameEs === nameEn', si(evSinTrad.sinTraducir), 1)
  check('evaluarSyncCanal: marca sinTraducir=false cuando ya está traducida', si(!evTrad.sinTraducir), 1)
}

// ─── Conciliación rápida de compras con IA (lib/compra-ia.ts) ─────────────────
{
  const si = (b: unknown) => (b ? 1 : 0)
  const lineasBase: LineaParaCompra[] = [
    {
      itemId: 101, pedidoId: 10, clientName: 'Carlos', propio: false,
      nombre: 'Pastilla freno', sku: 'JR161036', quantity: 2, esConjunto: false,
      estimadoUsd: 12, shippingStatus: 'pendiente', siguienteEtapa: 'camino_shoppre', bloqueada: false,
      piezas: [{ sku: 'JR161036', altSkus: ['JR161099'], etiqueta: null, nombre: 'Pastilla freno', unidades: 2 }],
    },
    {
      itemId: 102, pedidoId: 12, clientName: 'Stock propio', propio: true,
      nombre: 'Pastilla freno', sku: 'JR161036', quantity: 1, esConjunto: false,
      estimadoUsd: 6, shippingStatus: 'pendiente', siguienteEtapa: 'camino_shoppre', bloqueada: false,
      piezas: [{ sku: 'JR161036', altSkus: ['JR161099'], etiqueta: null, nombre: 'Pastilla freno', unidades: 1 }],
    },
    {
      itemId: 103, pedidoId: 15, clientName: 'María', propio: false,
      nombre: 'Pastilla freno', sku: 'JR161036', quantity: 1, esConjunto: false,
      estimadoUsd: 6, shippingStatus: 'pendiente', siguienteEtapa: 'camino_shoppre', bloqueada: false,
      piezas: [{ sku: 'JR161036', altSkus: ['JR161099'], etiqueta: null, nombre: 'Pastilla freno', unidades: 1 }],
    },
    {
      itemId: 104, pedidoId: 16, clientName: 'Luis', propio: false,
      nombre: 'Kit suspensión', sku: null, quantity: 1, esConjunto: true,
      estimadoUsd: 25, shippingStatus: 'pendiente', siguienteEtapa: 'camino_shoppre', bloqueada: false,
      piezas: [
        { sku: 'AA101', altSkus: [], etiqueta: 'Estopera (AA101)', nombre: 'Estopera', unidades: 2 },
        { sku: 'BB202', altSkus: [], etiqueta: 'Guardapolvo (BB202)', nombre: 'Guardapolvo', unidades: 2 },
      ],
    },
    {
      itemId: 105, pedidoId: 17, clientName: 'Ana', propio: false,
      nombre: 'Accesorio sin SKU', sku: null, quantity: 1, esConjunto: false,
      estimadoUsd: 10, shippingStatus: 'pendiente', siguienteEtapa: 'camino_shoppre', bloqueada: false,
      piezas: [{ sku: null, altSkus: [], etiqueta: null, nombre: 'Accesorio sin SKU', unidades: 1 }],
    },
    {
      itemId: 106, pedidoId: 18, clientName: 'Pedro', propio: false,
      nombre: 'Pieza agotada', sku: 'ZZ999', quantity: 1, esConjunto: false,
      estimadoUsd: 5, shippingStatus: 'pendiente', siguienteEtapa: 'camino_shoppre', bloqueada: true,
      piezas: [{ sku: 'ZZ999', altSkus: [], etiqueta: null, nombre: 'Pieza agotada', unidades: 1 }],
    },
  ]

  // 1) Prompt consolidado: suma JR161036 (2+1+1=4), incluye altSkus, itemId para sin-SKU y excluye bloqueada
  const pendPrompt = construirPendientesPrompt(lineasBase)
  const jrPrompt = pendPrompt.find(p => p.sku === 'JR161036')
  const sinSkuPrompt = pendPrompt.find(p => p.sku === null)
  check('compra-ia: construirPendientesPrompt consolida SKU y altSkus', si(
    jrPrompt?.qtyPendiente === 4 && jrPrompt.altSkus?.includes('JR161099') && !pendPrompt.some(p => p.sku === 'ZZ999'),
  ), 1)
  check('compra-ia: construirPendientesPrompt asigna itemId a pieza sin SKU', si(
    sinSkuPrompt?.itemId === 105 && sinSkuPrompt.qtyPendiente === 1,
  ), 1)

  const promptTxt = compraEnvioPrompt({ envio: 'Caja #9', proveedor: '99rpm', pendientes: pendPrompt })
  check('compraEnvioPrompt incluye nombre de caja, proveedor, lista pendiente y prohíbe precios', si(
    promptTxt.includes('Caja #9') && promptTxt.includes('99rpm') && promptTxt.includes('JR161036') && promptTxt.includes('NO INCLUYAS PRECIOS'),
  ), 1)

  // 2) Parseo tolerante: texto alrededor del bloque ```json```, ignora qty=0, comprado=false y shipping, suma duplicados
  const respuestaIa = `Resumen: compraste 3 pastillas y medio kit.
\`\`\`json
{
  "comprados": [
    { "sku": "JR161099", "qty": 2 },
    { "sku": "jr-161036", "qty": 1 },
    { "sku": "AA101", "qty": 2 },
    { "sku": "BB202", "qty": 0 },
    { "sku": "NO_COMPRADO", "qty": 1, "comprado": false },
    { "sku": "Shipping", "qty": 1 },
    { "itemId": 105, "qty": 1 },
    { "sku": "ZZ999", "qty": 1 },
    { "sku": "AJENO123", "qty": 2 }
  ],
  "noReconocidos": [{ "texto": "Tornillo raro", "qty": 3, "motivo": "sin código" }]
}
\`\`\``

  const parsed = parseCompraIa(respuestaIa)
  check('parseCompraIa: lee JSON cercado, ignora qty=0/false/shipping y noReconocidos', si(
    parsed.errores.length === 0 &&
    parsed.noReconocidos.length === 1 &&
    !parsed.comprados.some(c => c.sku === 'BB202' || c.sku === 'NO_COMPRADO' || c.sku === 'Shipping'),
  ), 1)

  // 3) Conciliación: clientes primero (101 + 103 cubiertas con 3 pastillas, 102 propio queda pendiente!),
  //    105 cubierta por itemId, 104 conjunto queda PARCIAL (falta 2× BB202), ZZ999 bloqueada, AJENO123 no_en_caja.
  const conc = conciliarCompra(lineasBase, parsed)
  const idsCompletas = conc.completas.map(c => c.linea.itemId).sort((a, b) => a - b)
  check('conciliarCompra: prioriza clientes antes que stock propio y cruza altSku + itemId', si(
    idsCompletas.join(',') === '101,103,105' &&
    conc.pendientes.length === 1 && conc.pendientes[0].linea.itemId === 102,
  ), 1)
  check('conciliarCompra: detecta conjunto parcial y lista exactamente qué falta', si(
    conc.parciales.length === 1 &&
    conc.parciales[0].linea.itemId === 104 &&
    conc.parciales[0].piezas.find(p => p.sku === 'BB202')?.faltan === 2 &&
    conc.parciales[0].piezas.find(p => p.sku === 'AA101')?.faltan === 0,
  ), 1)
  check('conciliarCompra: separa bloqueadas y ajenas a la caja', si(
    conc.noEnCaja.some(x => x.sku === 'ZZ999' && x.motivo === 'bloqueada') &&
    conc.noEnCaja.some(x => x.sku === 'AJENO123' && x.motivo === 'no_en_caja'),
  ), 1)
  check('conciliarCompra: faltanPorSku suma exactamente 1× JR161036 y 2× BB202', si(
    conc.faltanPorSku.length === 2 &&
    conc.faltanPorSku.find(f => f.sku === 'JR161036')?.qty === 1 &&
    conc.faltanPorSku.find(f => f.sku === 'BB202')?.qty === 2,
  ), 1)

  // 4) Greedy-with-skip + sobrantes: si compré 1 pastilla y #10 pide 2 mientras #15 pide 1 → cubre #15 y deja #10 pendiente.
  const concSkip = conciliarCompra(lineasBase, parseCompraIa(JSON.stringify({ comprados: [{ sku: 'JR161036', qty: 1 }, { sku: 'AA101', qty: 5 }, { sku: 'BB202', qty: 2 }] })))
  check('conciliarCompra: cubre línea que cabe (×1) si la más vieja pide ×2, y reporta sobrante', si(
    concSkip.completas.some(c => c.linea.itemId === 103) &&
    concSkip.completas.some(c => c.linea.itemId === 104) &&
    concSkip.pendientes.some(c => c.linea.itemId === 101) &&
    concSkip.sobrantes.some(s => s.sku === 'AA101' && s.sobran === 3),
  ), 1)

  // 5) resumirFaltantesTrasSeleccion recalcula en vivo al tildar/destildar
  const faltanSel = resumirFaltantesTrasSeleccion(lineasBase, new Set([101, 102, 103, 105]))
  check('resumirFaltantesTrasSeleccion refleja las líneas no tildadas (excluyendo bloqueadas)', si(
    faltanSel.length === 2 &&
    faltanSel.every(f => f.sku === 'AA101' || f.sku === 'BB202') &&
    !faltanSel.some(f => f.sku === 'ZZ999'),
  ), 1)

  // 6) Fallback a texto plano
  const planoCompra = parseCompraIa('JR161036 x2\nAA101 1 Estopera')
  check('parseCompraIa: tolera texto plano SKU + cantidad', si(
    planoCompra.errores.length === 0 &&
    planoCompra.comprados.length === 2 &&
    planoCompra.comprados[0].qty === 2 &&
    planoCompra.comprados[1].qty === 1,
  ), 1)

  // 7) Método de pago obligatorio (esMetodoPagoValido)
  check('esMetodoPagoValido acepta todos los métodos de ingreso y egreso', si(
    METODOS_PAGO_INGRESO.every(m => esMetodoPagoValido(m)) &&
    METODOS_PAGO_EGRESO.every(m => esMetodoPagoValido(m)),
  ), 1)
  check('esMetodoPagoValido rechaza vacío, null, undefined e inventados', si(
    !esMetodoPagoValido(null) &&
    !esMetodoPagoValido(undefined) &&
    !esMetodoPagoValido('') &&
    !esMetodoPagoValido('   ') &&
    !esMetodoPagoValido('Zelle'),
  ), 1)
}

console.log(`\n${fallos === 0 ? '✅ todo ok' : `❌ ${fallos} fallos`}\n`)
process.exit(fallos === 0 ? 0 : 1)
