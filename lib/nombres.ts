// ─────────────────────────────────────────────────────────────────────────────
// Nombres interno (inglés) vs cliente (español) y búsqueda bilingüe.
//
// El catálogo nace del scrape de 99rpm, que está en inglés: los proveedores, los
// despieces y la operación interna trabajan con esos nombres. Al cliente, en cambio,
// los presupuestos, PDFs y ventas le muestran la traducción al español (términos de
// taller venezolano o español neutro universal).
//
// Este módulo concentra esa frontera en un solo lugar:
//  · Interno  → `nombreInterno` / `nombreEnsambleInterno` (siempre inglés si existe).
//  · Cliente  → `nombreCliente` / `nombreEnsambleCliente` (español si existe, si no inglés).
//  · Búsqueda → `nombreContiene` (Prisma) y `coincideNombre` (cliente) miran ambos idiomas.
//  · Estado   → `necesitaTraduccion*` detecta lo que sigue igual al inglés de 99rpm.
// ─────────────────────────────────────────────────────────────────────────────

const norm = (s: string | null | undefined) =>
  (s ?? '').trim().replace(/\s+/g, ' ').toLowerCase()

const sinAcentos = (s: string) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').toLowerCase()

/** Nombre interno de una pieza: inglés cuando existe; si no (pieza creada solo en español), nameEs. */
export function nombreInterno(p: { nameEn?: string | null; nameEs: string }): string {
  return p.nameEn?.trim() || p.nameEs
}

/**
 * Nombre interno de un ensamble: el inglés de 99rpm sin el sufijo "| Moto" que a veces
 * trae el título scrapeado (la moto ya se muestra aparte como etiqueta).
 */
export function nombreEnsambleInterno(e: { nameEn: string; nameEs?: string | null }): string {
  const limpio = e.nameEn.split('|')[0]?.trim()
  return limpio || e.nameEn.trim() || e.nameEs?.trim() || ''
}

/** Nombre para el cliente de una pieza: español (con respaldo al inglés si faltara). */
export function nombreCliente(p: { nameEs: string; nameEn?: string | null }): string {
  return p.nameEs.trim() || p.nameEn?.trim() || ''
}

/** Nombre para el cliente de un ensamble: español si está cargado, si no el inglés limpio. */
export function nombreEnsambleCliente(e: { nameEs: string | null; nameEn: string }): string {
  return e.nameEs?.trim() || nombreEnsambleInterno(e)
}

/**
 * Una pieza sigue sin traducir cuando tiene nombre en inglés y `nameEs` todavía coincide
 * con él (es cómo las materializa `scripts/materialize-catalog.ts`). Si `nameEn` es null,
 * fue cargada directo en español y no hay inglés que traducir.
 */
export function necesitaTraduccionPieza(p: { nameEs: string; nameEn?: string | null }): boolean {
  const en = norm(p.nameEn)
  if (!en) return false
  const es = norm(p.nameEs)
  return es === '' || es === en
}

/** True cuando la pieza tiene traducción distinta del inglés (útil para mostrarla como referencia). */
export function tieneTraduccionPieza(p: { nameEs: string; nameEn?: string | null }): boolean {
  const en = norm(p.nameEn)
  if (!en) return false
  const es = norm(p.nameEs)
  return es !== '' && es !== en
}

/**
 * Un ensamble sigue sin traducir cuando `nameEs` falta o coincide con su `nameEn` (completo
 * o antes del "|", tal como lo inicializa `materialize-catalog.ts`).
 */
export function necesitaTraduccionEnsamble(e: { nameEs: string | null; nameEn: string }): boolean {
  const es = norm(e.nameEs)
  if (!es) return true
  const enFull = norm(e.nameEn)
  const enBase = norm(nombreEnsambleInterno(e))
  return es === enFull || es === enBase
}

/** True cuando el ensamble tiene traducción al español distinta del inglés. */
export function tieneTraduccionEnsamble(e: { nameEs: string | null; nameEn: string }): boolean {
  return !necesitaTraduccionEnsamble(e)
}

/**
 * Los dos nombres de un ENSAMBLE para el `OR` de Prisma: buscar en inglés o en español
 * siempre encuentra el ensamble.
 */
export const nombreContiene = (q: string) => [
  { nameEn: { contains: q, mode: 'insensitive' as const } },
  { nameEs: { contains: q, mode: 'insensitive' as const } },
]

/**
 * Los tres textos buscables de una PIEZA (`Product`) para el `OR` de Prisma: inglés interno,
 * nombre venezolano (`nameEs`) y etiquetas/sinónimos en español (`etiquetas`, incluido el
 * nombre universal/neutro).
 */
export const productoNombreContiene = (q: string) => [
  { nameEn: { contains: q, mode: 'insensitive' as const } },
  { nameEs: { contains: q, mode: 'insensitive' as const } },
  { etiquetas: { contains: q, mode: 'insensitive' as const } },
]

/**
 * Divide una lista de etiquetas separadas por coma, punto y coma o salto de línea, limpiando
 * vacíos y duplicados (sin distinguir mayúsculas ni tildes).
 */
export function parseEtiquetas(raw: string | null | undefined): string[] {
  if (!raw) return []
  const out: string[] = []
  const vistos = new Set<string>()
  for (const parte of raw.split(/[,;\r\n]+/)) {
    const limpia = parte.trim().replace(/\s+/g, ' ').replace(/\.+$/, '').trim()
    if (!limpia) continue
    const clave = sinAcentos(limpia)
    if (vistos.has(clave)) continue
    vistos.add(clave)
    out.push(limpia)
  }
  return out
}

/**
 * Normaliza etiquetas (array o texto separado por comas) a una sola cadena `", "` lista para
 * guardar en `Product.etiquetas`. Quita duplicados y cualquier etiqueta idéntica a `nameEs`
 * o `nameEn` para no guardar relleno redundante.
 */
export function formatearEtiquetas(
  raw: readonly string[] | string | null | undefined,
  excluir?: { nameEs?: string | null; nameEn?: string | null },
): string | null {
  if (raw == null) return null
  const partes = typeof raw === 'string' ? parseEtiquetas(raw) : raw.flatMap(s => parseEtiquetas(s))
  const bloqueadas = new Set<string>()
  if (excluir?.nameEs) bloqueadas.add(sinAcentos(excluir.nameEs.trim()))
  if (excluir?.nameEn) bloqueadas.add(sinAcentos(excluir.nameEn.trim()))

  const out: string[] = []
  const vistos = new Set<string>()
  for (const p of partes) {
    const clave = sinAcentos(p)
    if (!clave || bloqueadas.has(clave) || vistos.has(clave)) continue
    vistos.add(clave)
    out.push(p)
  }
  return out.length > 0 ? out.join(', ') : null
}

/**
 * Filtro cliente bilingüe (ignora tildes y mayúsculas): encuentra por inglés, por español
 * venezolano (`nameEs`) o por cualquier etiqueta/sinónimo (`etiquetas`).
 */
export function coincideNombre(
  x: { nameEs?: string | null; nameEn?: string | null; etiquetas?: string | null },
  q: string,
): boolean {
  const needle = sinAcentos(q.trim())
  if (!needle) return true
  if (x.nameEn && sinAcentos(x.nameEn).includes(needle)) return true
  if (x.nameEs && sinAcentos(x.nameEs).includes(needle)) return true
  if (x.etiquetas && sinAcentos(x.etiquetas).includes(needle)) return true
  return false
}
