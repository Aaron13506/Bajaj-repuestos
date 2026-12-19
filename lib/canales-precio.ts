// ─────────────────────────────────────────────────────────────────────────────
// Cálculo de precios por canal de venta (MercadoLibre Venezuela y Facebook Marketplace).
//
// Módulo PURO (sin DB): lo comparten las pantallas, los server actions, el cron horario
// (`scripts/update-fx-rates.ts`) y `pnpm check:costeo`.
//
// Política aprobada:
//  - Todo lo guardado en catálogo es dólares REALES (`Product.price`).
//  - Ambos canales publican precio en USD BCV (limpio, sin mencionar descuentos por divisas).
//  - Facebook Marketplace no acepta decimales → redondeo hacia arriba (`Math.ceil`) sobre P_BCV.
//  - MercadoLibre Venezuela cobra comisión sobre el precio publicado en BCV (IVA incluido):
//      · Premium (`gold_pro`, default): 12% → P_ML = P_BCV / (1 - 0.12)
//      · Clásica (`gold_special`):       10% → P_ML = P_BCV / (1 - 0.10)
//  - Piso interno en divisas reales (`pisoDivisasReal`): lo mínimo en divisas que conviene
//    aceptar si un comprador de ese canal pide precio en efectivo/Zelle/Binance:
//      · En Facebook = `precioReal` (0% comisión).
//      · En MercadoLibre = `precioReal + comisionBcv × (1 − escalón)` porque la comisión
//        de ML se le paga igual a ML en Bs a tasa BCV aunque el comprador pague en divisas.
// ─────────────────────────────────────────────────────────────────────────────

import { calcPrecioBcv } from './calc'
import { flag, num, type ConfigMap } from './config'

export const CANALES_VENTA = ['mercadolibre', 'facebook'] as const
export type CanalVenta = (typeof CANALES_VENTA)[number]

export const CANAL_LABEL: Record<CanalVenta, string> = {
  mercadolibre: 'MercadoLibre',
  facebook: 'Facebook Marketplace',
}

export const TIPOS_ML = ['premium', 'clasica'] as const
export type TipoPublicacionMl = (typeof TIPOS_ML)[number]

export const TIPO_ML_LABEL: Record<TipoPublicacionMl, string> = {
  premium: 'Premium (exposición alta)',
  clasica: 'Clásica',
}

/** Mapeo a `listing_type_id` de la API oficial de MercadoLibre Venezuela (MLV). */
export const TIPO_ML_API_ID: Record<TipoPublicacionMl, 'gold_pro' | 'gold_special'> = {
  premium: 'gold_pro',
  clasica: 'gold_special',
}

export const ML_COMISION_PREMIUM_DEFAULT = 12
export const ML_COMISION_CLASICA_DEFAULT = 10
export const MAX_SALTO_ESCALON_AUTO_PTS = 15

const round2 = (n: number) => Math.round(n * 100) / 100

export function esCanalVenta(v: string): v is CanalVenta {
  return v === 'mercadolibre' || v === 'facebook'
}

export function esTipoMl(v: string | null | undefined): v is TipoPublicacionMl {
  return v === 'premium' || v === 'clasica'
}

export function mlTipoDefault(cfg: ConfigMap): TipoPublicacionMl {
  const raw = (cfg.ml_tipo_default ?? '').trim().toLowerCase()
  return raw === 'clasica' ? 'clasica' : 'premium'
}

export function mlComisionPct(
  cfg: ConfigMap,
  tipo: TipoPublicacionMl | null | undefined,
  overridePct?: number | null,
): number {
  if (overridePct != null && Number.isFinite(overridePct) && overridePct >= 0 && overridePct < 100) {
    return overridePct
  }
  const t = tipo ?? mlTipoDefault(cfg)
  const key = t === 'clasica' ? 'ml_comision_clasica_pct' : 'ml_comision_premium_pct'
  const fallback = t === 'clasica' ? ML_COMISION_CLASICA_DEFAULT : ML_COMISION_PREMIUM_DEFAULT
  const v = num(cfg, key, fallback)
  return v >= 0 && v < 100 ? v : fallback
}

export function mlAutoSyncActivo(cfg: ConfigMap): boolean {
  return flag(cfg, 'ml_auto_sync', false)
}

export interface PrecioCanalOpts {
  tipoMl?: TipoPublicacionMl | null
  comisionPctOverride?: number | null
  /** Preparado para futuro (envío gratis en USD BCV). Hoy siempre 0. */
  envioGratisBcv?: number
}

export interface PrecioCanalResult {
  canal: CanalVenta
  /** Precio real del catálogo (dólares reales). */
  precioReal: number
  /** Precio base a dólar BCV sin comisión de plataforma. */
  precioBcvBase: number
  /** Porcentaje de comisión aplicado (0 en Facebook). */
  comisionPct: number
  /** Precio final a publicar en el canal (USD BCV). Entero en FB, 2 decimales en ML. */
  precioCanalBcv: number
  /** Equivalente informativo en bolívares a la tasa BCV vigente. */
  precioCanalBs: number
  /** Cargo que cobra la plataforma (USD BCV). */
  comisionBcv: number
  /** Neto en USD BCV después de la comisión del canal. */
  netoBcv: number
  /** Neto en dólares reales después de la comisión del canal. */
  netoReal: number
  /**
   * Piso interno mínimo en divisas reales si el comprador de este canal negocia pago en divisas:
   * en Facebook es `precioReal`; en ML suma el costo real de la comisión que igual se le paga a ML.
   */
  pisoDivisasReal: number
  escalonPct: number
  bcvUsdRate: number
  tipoMl: TipoPublicacionMl | null
}

/**
 * Calcula el precio de publicación y desglose para un canal.
 * Devuelve `null` si el precio es inválido (≤ 0) o falta tasa BCV en Config.
 */
export function calcPrecioCanal(
  priceUsd: number | null,
  canal: CanalVenta,
  cfg: ConfigMap,
  opts?: PrecioCanalOpts,
): PrecioCanalResult | null {
  if (priceUsd == null || !Number.isFinite(priceUsd) || priceUsd <= 0) return null
  const bcv = calcPrecioBcv(priceUsd, cfg)
  if (!bcv) return null

  const precioReal = round2(priceUsd)
  const precioBcvBase = bcv.priceUsdBcv
  const factorReal = 1 - bcv.brechaEscalonPct / 100

  if (canal === 'facebook') {
    // Facebook Marketplace no acepta centavos en USD: se redondea hacia arriba al entero
    // para que el redondeo nunca coma el margen.
    const precioCanalBcv = Math.ceil(precioBcvBase - 1e-9)
    return {
      canal,
      precioReal,
      precioBcvBase,
      comisionPct: 0,
      precioCanalBcv,
      precioCanalBs: round2(precioCanalBcv * bcv.bcvUsdRate),
      comisionBcv: 0,
      netoBcv: precioCanalBcv,
      netoReal: round2(precioCanalBcv * factorReal),
      pisoDivisasReal: precioReal,
      escalonPct: bcv.brechaEscalonPct,
      bcvUsdRate: bcv.bcvUsdRate,
      tipoMl: null,
    }
  }

  const tipoMl = opts?.tipoMl ?? mlTipoDefault(cfg)
  const comisionPct = mlComisionPct(cfg, tipoMl, opts?.comisionPctOverride)
  const envioBcv = Math.max(0, opts?.envioGratisBcv ?? 0)
  const divisor = 1 - comisionPct / 100
  if (divisor <= 0) return null

  // Dividir por (1 - c) garantiza que tras descontar la comisión de ML sobre el precio
  // publicado quede íntegro `precioBcvBase` (+ envío si algún día se activa).
  const precioCanalBcv = round2((precioBcvBase + envioBcv) / divisor)
  const comisionBcv = round2(precioCanalBcv * (comisionPct / 100))
  const netoBcv = round2(precioCanalBcv - comisionBcv - envioBcv)
  const netoReal = round2(netoBcv * factorReal)
  const costoComisionReal = round2((comisionBcv + envioBcv) * factorReal)
  const pisoDivisasReal = round2(precioReal + costoComisionReal)

  return {
    canal,
    precioReal,
    precioBcvBase,
    comisionPct,
    precioCanalBcv,
    precioCanalBs: round2(precioCanalBcv * bcv.bcvUsdRate),
    comisionBcv,
    netoBcv,
    netoReal,
    pisoDivisasReal,
    escalonPct: bcv.brechaEscalonPct,
    bcvUsdRate: bcv.bcvUsdRate,
    tipoMl,
  }
}

/**
 * Guardrail anti-dato corrupto: frena la actualización automática si el escalón de brecha
 * salta más de `maxSaltoPts` puntos porcentuales en una sola corrida (ej. fallo de la API externa).
 */
export function brechaSaltoSeguro(
  escalonAnterior: number | null | undefined,
  escalonNuevo: number | null | undefined,
  maxSaltoPts = MAX_SALTO_ESCALON_AUTO_PTS,
): boolean {
  if (escalonNuevo == null || !Number.isFinite(escalonNuevo) || escalonNuevo < 0 || escalonNuevo >= 95) {
    return false
  }
  if (escalonAnterior == null || !Number.isFinite(escalonAnterior)) return true
  return Math.abs(escalonNuevo - escalonAnterior) <= maxSaltoPts
}
