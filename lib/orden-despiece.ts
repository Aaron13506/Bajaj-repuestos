import type { ReferenciaLamina } from './despieces-n160'

export function referenciasDelModelo(refs: ReferenciaLamina[], modelo?: string) {
  const propias = refs.filter(ref => ref.modelo === modelo)
  return propias.length ? propias : refs
}

export function pendienteDeCotejo(refs: ReferenciaLamina[], modelo?: string) {
  const visibles = referenciasDelModelo(refs, modelo)
  return visibles.length > 0 && visibles.every(ref => !ref.cotejo)
}

export function compararPosiciones(a: ReferenciaLamina[], b: ReferenciaLamina[], modelo?: string) {
  const [inicio] = referenciasDelModelo(a, modelo)
  const [fin] = referenciasDelModelo(b, modelo)
  if (!inicio || !fin) return Number(!!fin) - Number(!!inicio)
  return inicio.posicion.localeCompare(fin.posicion, 'es', { numeric: true }) || inicio.pagina - fin.pagina
}
