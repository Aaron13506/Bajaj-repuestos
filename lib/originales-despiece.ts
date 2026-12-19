import originalesLaminas from '../scripts/data/originales-laminas.json'

const originalesPorUrl: Readonly<Record<string, string | undefined>> = originalesLaminas

export function laminaOriginalDe(url: string | null | undefined): string | null {
  if (!url) return null
  return originalesPorUrl[url] ?? null
}
