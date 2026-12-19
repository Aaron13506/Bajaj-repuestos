// Tanque Negro Brooklyn. Grupo UMA vincula 52JR0496 con 52JR0990 en la lámina 53
// de N250, y la lista de alternos de Bajaj vincula 52JR0990 con 52JR0330.
const tanqueBrooklyn = ['52JR0330', '52JR0990', '52JR0496'] as const

export function codigoBajajCanonico(codigo: string): string {
  const base = codigo.trim().toUpperCase()
  return tanqueBrooklyn.some(sku => sku === base) ? tanqueBrooklyn[0] : base
}

export function codigosBajajConfirmados(codigo: string): string[] {
  const base = codigo.trim().toUpperCase()
  if (!tanqueBrooklyn.some(sku => sku === base)) return [base]
  return [base, ...tanqueBrooklyn.filter(otro => otro !== base)]
}
