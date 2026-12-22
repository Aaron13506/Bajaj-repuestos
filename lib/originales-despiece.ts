import originalesLaminas from '../scripts/data/originales-laminas.json'

const originalesPorUrl: Readonly<Record<string, string | undefined>> = originalesLaminas

/**
 * Devuelve la URL de la lámina original para un despiece dado, preservando el mismo
 * origen/prefijo (relativo `/despieces/...` o completo en S3 `https://.../despieces/...`).
 */
export function laminaOriginalDe(url: string | null | undefined): string | null {
  if (!url) return null
  const idx = url.indexOf('/despieces/')
  if (idx < 0) return null
  const base = url.slice(0, idx)
  const ruta = url.slice(idx)
  const orig = originalesPorUrl[ruta]
  return orig ? `${base}${orig}` : null
}
