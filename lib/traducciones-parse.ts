import { extractJson } from './json-ia'
import { limpiarNombre } from './utils'
import { msg, toInt, toStr } from './parse'

// ─────────────────────────────────────────────────────────────────────────────
// Parseo y validación de respuestas de traducción de IA (puro, sin DB).
//
// Vive separado de lib/traducciones.ts para poder probarlo en `pnpm check:costeo`
// sin arrastrar Prisma, igual que lib/measures-check.ts y lib/lista-skus.ts.
// ─────────────────────────────────────────────────────────────────────────────

export const MAX_NOMBRE_TRADUCIDO = 140
export const MAX_ETIQUETAS = 8
export const MAX_ETIQUETA_LEN = 80

export interface FilaTraduccionEnsamble {
  label: string
  id: number
  nameEs: string
}

export interface FilaTraduccionPieza {
  label: string
  id: number | null
  code: string | null
  nameEs: string
  /** undefined = no vino en el JSON (no pisar etiquetas previas); array = guardar estas (puede ser []). */
  etiquetas?: string[]
}

export interface ParseTraduccionesOk {
  ok: true
  ensambles: FilaTraduccionEnsamble[]
  piezas: FilaTraduccionPieza[]
  errors: { name: string; message: string }[]
}

export interface ParseTraduccionesFail {
  ok: false
  message: string
}

export type ParseTraduccionesResult = ParseTraduccionesOk | ParseTraduccionesFail

type RawRow = Record<string, unknown>

function normalizarNombre(raw: unknown): string | null {
  const s = toStr(raw)
  if (!s) return null
  // Limpia entidades HTML, colapsa espacios y saca punto final suelto que a veces agrega la IA.
  const limpio = limpiarNombre(s).replace(/\s+/g, ' ').replace(/\.+$/, '').trim()
  return limpio || null
}

function leerNombreEs(r: RawRow): string | null {
  return normalizarNombre(r.nameEs ?? r.nombreEs ?? r.traduccion ?? r.spanish)
}

/**
 * Lee etiquetas / sinónimos de una pieza. Acepta array de strings o texto separado por comas;
 * si además la IA devolvió `nombreUniversal` / `nameUniversal`, se antepone primero.
 * Devuelve `undefined` cuando ninguno de esos campos estuvo presente en el JSON.
 */
function leerEtiquetas(r: RawRow): string[] | undefined {
  const rawList = r.etiquetas ?? r.aliases ?? r.sinonimos ?? r.tags ?? r.nombresAlternativos
  const universal = normalizarNombre(r.nombreUniversal ?? r.nameUniversal ?? r.universal)
  if (rawList === undefined && universal == null) return undefined

  const partes: string[] = []
  if (universal) partes.push(universal)

  if (Array.isArray(rawList)) {
    for (const item of rawList) {
      const limpia = normalizarNombre(item)
      if (limpia) partes.push(limpia)
    }
  } else if (typeof rawList === 'string') {
    for (const seg of rawList.split(/[,;\r\n]+/)) {
      const limpia = normalizarNombre(seg)
      if (limpia) partes.push(limpia)
    }
  }

  // Deduplica (sin distinguir mayúsculas ni tildes) y recorta a límites razonables.
  const out: string[] = []
  const vistos = new Set<string>()
  for (const p of partes) {
    if (p.length > MAX_ETIQUETA_LEN) continue
    const clave = p.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    if (vistos.has(clave)) continue
    vistos.add(clave)
    out.push(p)
    if (out.length >= MAX_ETIQUETAS) break
  }
  return out
}

function esObjeto(v: unknown): v is RawRow {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

export function parseTraducciones(raw: string): ParseTraduccionesResult {
  const text = raw.trim()
  if (!text) return { ok: false, message: 'Pegá la respuesta o el JSON primero.' }

  let parsed: unknown
  try {
    parsed = JSON.parse(extractJson(text))
  } catch (e) {
    return { ok: false, message: `JSON inválido: ${msg(e)}` }
  }

  const rawEnsambles: RawRow[] = []
  const rawPiezas: RawRow[] = []

  const clasificarMixto = (arr: unknown[]) => {
    for (const item of arr) {
      if (!esObjeto(item)) continue
      const tipo = toStr(item.tipo ?? item.type)?.toLowerCase()
      if (tipo === 'ensamble' || tipo === 'assembly' || item.ensambleId != null) {
        rawEnsambles.push(item)
      } else {
        rawPiezas.push(item)
      }
    }
  }

  if (Array.isArray(parsed)) {
    clasificarMixto(parsed)
  } else if (esObjeto(parsed)) {
    if (Array.isArray(parsed.ensambles)) {
      for (const e of parsed.ensambles) if (esObjeto(e)) rawEnsambles.push(e)
    } else if (esObjeto(parsed.ensamble)) {
      rawEnsambles.push(parsed.ensamble)
    }

    if (Array.isArray(parsed.piezas)) {
      for (const p of parsed.piezas) if (esObjeto(p)) rawPiezas.push(p)
    } else if (Array.isArray(parsed.items)) {
      clasificarMixto(parsed.items)
    } else if (Array.isArray(parsed.products)) {
      clasificarMixto(parsed.products)
    } else if (Array.isArray(parsed.traducciones)) {
      clasificarMixto(parsed.traducciones)
    } else if (rawEnsambles.length === 0) {
      // Un solo objeto suelto.
      clasificarMixto([parsed])
    }
  }

  if (rawEnsambles.length === 0 && rawPiezas.length === 0) {
    return { ok: false, message: 'El JSON no contenía ensambles ni piezas para traducir.' }
  }

  const ensambles: FilaTraduccionEnsamble[] = []
  const piezas: FilaTraduccionPieza[] = []
  const errors: { name: string; message: string }[] = []

  for (let i = 0; i < rawEnsambles.length; i++) {
    const r = rawEnsambles[i]
    const id = toInt(r.id ?? r.ensambleId)
    const label = id != null ? `ensamble #${id}` : `(ensamble #${i + 1})`
    const nameEs = leerNombreEs(r)

    if (id == null) {
      errors.push({ name: label, message: 'Falta el id numérico del ensamble.' })
      continue
    }
    if (!nameEs) {
      errors.push({ name: label, message: 'Falta nameEs (nombre en español).' })
      continue
    }
    if (nameEs.length > MAX_NOMBRE_TRADUCIDO) {
      errors.push({
        name: label,
        message: `Nombre demasiado largo (${nameEs.length} caracteres, máximo ${MAX_NOMBRE_TRADUCIDO}). NO se guardó.`,
      })
      continue
    }
    ensambles.push({ label, id, nameEs })
  }

  for (let i = 0; i < rawPiezas.length; i++) {
    const r = rawPiezas[i]
    const id = toInt(r.id ?? r.productId)
    const code = toStr(r.bajajCode ?? r.sku ?? r.code)
    const label = code ?? (id != null ? `id ${id}` : `(pieza #${i + 1})`)
    const nameEs = leerNombreEs(r)
    const etiquetas = leerEtiquetas(r)

    if (id == null && !code) {
      errors.push({ name: label, message: 'Falta identificador (id o bajajCode).' })
      continue
    }
    if (!nameEs) {
      errors.push({ name: label, message: 'Falta nameEs (nombre en español).' })
      continue
    }
    if (nameEs.length > MAX_NOMBRE_TRADUCIDO) {
      errors.push({
        name: label,
        message: `Nombre demasiado largo (${nameEs.length} caracteres, máximo ${MAX_NOMBRE_TRADUCIDO}). NO se guardó.`,
      })
      continue
    }
    piezas.push({ label, id, code, nameEs, ...(etiquetas !== undefined ? { etiquetas } : {}) })
  }

  return { ok: true, ensambles, piezas, errors }
}

const normCmp = (s: string | null | undefined) =>
  (s ?? '').trim().replace(/\s+/g, ' ').toLowerCase()

/**
 * Avisos no bloqueantes sobre una traducción antes de guardarla:
 *  · Si quedó igual al inglés, avisa (puede ser un olvido o un préstamo válido como "O-ring").
 *  · Si la IA pegó el código SKU dentro del nombre en español, avisa para limpiarlo.
 */
export function chequearTraduccion(input: {
  nameEs: string
  nameEn?: string | null
  bajajCode?: string | null
}): string[] {
  const avisos: string[] = []
  const es = normCmp(input.nameEs)
  const en = normCmp(input.nameEn)
  const enBase = normCmp(input.nameEn?.split('|')[0])

  if (en && (es === en || (enBase && es === enBase))) {
    avisos.push('Quedó igual al nombre en inglés — revisá si faltó traducir.')
  }
  const sku = input.bajajCode?.trim()
  if (sku && sku.length >= 5 && input.nameEs.toUpperCase().includes(sku.toUpperCase())) {
    avisos.push(`Incluye el código ${sku} dentro del nombre en español.`)
  }
  return avisos
}
