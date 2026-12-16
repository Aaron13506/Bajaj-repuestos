// ─────────────────────────────────────────────────────────────────────────────
// RUTA DE UN EMBARQUE
//
// La ruta no es una preferencia de la app: es un hecho de CADA caja, y se elige al
// crearla. Hubo un interruptor global que re-costeaba todo el sistema, y era el modelo
// equivocado — obligaba a acordarse de moverlo, y hacía que una pantalla que solo tiene
// sentido por mar tuviera que avisar "ojo, el modo activo es aéreo". Dos verdades para el
// mismo dato. Ahora la única verdad es `Envio.modo`.
//
//   aereo        India → USA por avión (Shoppre/ShipGlobal) → Venezuela por mar.
//                Cobra PESO: tabla escalón sobre max(real, volumétrico).
//                Es el carril COMERCIAL: pedidos de cliente, que necesitan llegar rápido.
//   maritimo_cbm India → Venezuela por mar, directo. Cobra VOLUMEN: tarifa plana por m³
//                más el FOB, que es fijo por embarque.
//                Es el carril de STOCK: mercancía propia, que puede esperar a consolidar.
//   express      India → Venezuela directo, por Shoppre (tabla de Venezuela). Lleva un
//                presupuesto express de cliente: mismo depósito que el aéreo, sin escala en
//                USA ni tramo por mar, y con tope en productos por paquete (lib/express.ts).
//
// Los dos carriles casi no se tocan, y por eso cada uno tiene su propio contenido: el
// aéreo agrupa PedidoItem (líneas comerciales), el marítimo EnvioLinea (mercancía propia).
// ─────────────────────────────────────────────────────────────────────────────

export type ModoApp = 'aereo' | 'maritimo_cbm' | 'express'

export const MODOS: { value: ModoApp; label: string; short: string; icon: string; hint: string }[] = [
  {
    value: 'aereo',
    label: 'Aéreo',
    short: 'Aéreo',
    icon: '✈️',
    hint: 'India → USA en avión → Venezuela por mar. Se cobra por peso. Es la ruta de los pedidos de cliente.',
  },
  {
    value: 'maritimo_cbm',
    label: 'Marítimo CBM',
    short: 'CBM',
    icon: '🚢',
    hint: 'India → Venezuela directo por mar. Tarifa plana por m³ + FOB fijo. Se cobra por volumen. Es la ruta de la mercancía propia.',
  },
  {
    value: 'express',
    label: 'Express',
    short: 'Express',
    icon: '⚡',
    hint: 'Lleva presupuestos express. Shoppre directo India → Venezuela con tope en productos, o por USA (reenvío por kilo + One Way aéreo), sin tope.',
  },
]

export function isModoApp(v: string | null | undefined): v is ModoApp {
  return v === 'aereo' || v === 'maritimo_cbm' || v === 'express'
}

// Las cajas que llevan LÍNEAS DE PEDIDO (PedidoItem): la aérea y la express. Comparten casi
// todo (borrador → confirmar, comprar, pagar, mover etapas); el marítimo lleva EnvioLinea.
export const MODOS_CON_PEDIDOS = ['aereo', 'express'] as const

export function llevaPedidos(modo: string | null | undefined): boolean {
  return modo === 'aereo' || modo === 'express'
}

// Ruta con la que se costeó un envío. Cada Envio la congela al crearse. Las filas
// anteriores a esta feature no tienen valor y caen a 'aereo', que es como se costearon.
export function modoDeEnvio(stored: string | null | undefined): ModoApp {
  return isModoApp(stored) ? stored : 'aereo'
}

// ── Estado del embarque ──────────────────────────────────────────────────────
// Las dos rutas nacen en 'borrador': la caja se está pensando y no es una compra. Pasa a
// 'confirmado' cuando se decide comprarla (cerrarEmbarque / confirmarCajaAerea), y solo
// desde ahí lo que lleva cuenta como inventario en camino. 'entregado' es exclusivo del
// marítimo: la caja ya está en mano y lo contado ya se sumó a stock (lo pone el cierre de su
// recepción, lib/recepcion-db.ts). El aéreo no lo usa: llega línea por línea (shippingStatus).
export type EstadoEnvio = 'borrador' | 'confirmado' | 'entregado'

export function esBorrador(estado: string | null | undefined): boolean {
  return estado === 'borrador'
}

export function esEntregado(estado: string | null | undefined): boolean {
  return estado === 'entregado'
}
