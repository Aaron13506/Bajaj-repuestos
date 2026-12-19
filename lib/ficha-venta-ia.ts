// ─────────────────────────────────────────────────────────────────────────────
// Parser puro de la respuesta de la IA para la ficha comercial (MercadoLibre / Facebook).
//
// Corre en el navegador dentro de FichaVentaIA: no guarda nada en DB, solo llena
// título, descripción y marca en FichaVentaPanel para que el usuario revise y guarde.
// ─────────────────────────────────────────────────────────────────────────────

import { extractJson } from './json-ia'
import { sanitizarTextoPlanoMl } from './mercadolibre-payload'
import { recortarTitulo, TITULO_MAX_CHARS } from './plantilla-publicacion'

export interface FichaVentaIAValores {
  titulo: string | null
  descripcion: string | null
  marca: string | null
}

export type LecturaFichaVenta =
  | { ok: true; ficha: FichaVentaIAValores; avisos: string[] }
  | { ok: false; error: string }

function textoLimpio(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const limpio = sanitizarTextoPlanoMl(v)
  return limpio || null
}

function auditarDescripcion(desc: string, skuInternoProhibido?: string | null): string[] {
  const avisos: string[] = []
  if (/\bdescuentos?\b|\bparalelo\b/i.test(desc)) {
    avisos.push('La descripción menciona "descuento" o "paralelo": revísala antes de publicar en MercadoLibre (política BCV limpia).')
  }
  if (/(?:\+?58|041[246]|042[46])\s*[-.\s]?\d{3}/i.test(desc)) {
    avisos.push('La descripción parece incluir un número de teléfono: MercadoLibre puede pausar la publicación por datos de contacto.')
  }
  if (skuInternoProhibido?.trim() && desc.toUpperCase().includes(skuInternoProhibido.trim().toUpperCase())) {
    avisos.push(`La descripción menciona el SKU interno "${skuInternoProhibido.trim()}": conviene quitarlo.`)
  }
  if (/(?:tambi[eé]n\s+conocido\s+como|etiquetas\s*:)/i.test(desc)) {
    avisos.push('La descripción mete etiquetas o "También conocido como": quítalas de aquí porque ML y Facebook ya tienen sección aparte para etiquetas.')
  }
  return avisos
}

/**
 * Lee la respuesta pegada desde la IA. Acepta un bloque JSON (`{ titulo, marca, descripcion }`)
 * o, si no hay JSON válido, toma el texto plano como descripción base sanitizada.
 */
export function leerFichaVentaIA(
  raw: string,
  opts?: { skuInternoProhibido?: string | null },
): LecturaFichaVenta {
  const trimmed = raw.trim()
  if (!trimmed) return { ok: false, error: 'Pegá la respuesta de la IA.' }

  const avisos: string[] = []
  let parsed: unknown = null
  let esJson = false

  try {
    const candidate = extractJson(trimmed)
    if (candidate.startsWith('{') || candidate.startsWith('[')) {
      parsed = JSON.parse(candidate)
      esJson = true
    }
  } catch {
    esJson = false
  }

  if (esJson) {
    if (Array.isArray(parsed)) {
      if (parsed.length !== 1) {
        return { ok: false, error: `El JSON trae ${parsed.length} fichas; esta pantalla carga una pieza.` }
      }
      parsed = parsed[0]
    }
    if (!parsed || typeof parsed !== 'object') {
      return { ok: false, error: 'El JSON no es un objeto con título o descripción.' }
    }

    const o = parsed as Record<string, unknown>
    let titulo = textoLimpio(o.titulo ?? o.title)
    if (titulo) {
      // Un título siempre va en una sola línea.
      titulo = titulo.replace(/\s+/g, ' ').trim()
      if (titulo.length > TITULO_MAX_CHARS) {
        avisos.push(`El título tenía ${titulo.length} caracteres y se recortó a ${TITULO_MAX_CHARS} (límite de MercadoLibre).`)
        titulo = recortarTitulo(titulo, TITULO_MAX_CHARS)
      }
    }

    const marca = textoLimpio(o.marca ?? o.brand)?.replace(/\s+/g, ' ').trim() ?? null
    const descripcion = textoLimpio(o.descripcion ?? o.description)

    if (!titulo && !descripcion && !marca) {
      return { ok: false, error: 'El JSON no trae "titulo", "descripcion" ni "marca".' }
    }

    if (descripcion) {
      avisos.push(...auditarDescripcion(descripcion, opts?.skuInternoProhibido))
    }

    return { ok: true, ficha: { titulo, descripcion, marca }, avisos }
  }

  // Fallback: el usuario pegó directamente la descripción en texto plano.
  const descripcion = textoLimpio(trimmed)
  if (!descripcion) {
    return { ok: false, error: 'No quedó texto útil después de limpiar la respuesta.' }
  }
  avisos.push('No venía bloque JSON: se pegó como descripción base.')
  avisos.push(...auditarDescripcion(descripcion, opts?.skuInternoProhibido))

  return {
    ok: true,
    ficha: { titulo: null, descripcion, marca: null },
    avisos,
  }
}
