import { jsPDF } from 'jspdf'
import type { UserOptions } from 'jspdf-autotable'
import { LOGO_HORIZONTAL_ASPECT, LOGO_HORIZONTAL_PNG } from './logo-data'

// Primitivas compartidas por los PDF (presupuesto y orden de proveedor) para que los
// dos documentos no se despinten entre sí: mismos márgenes, misma paleta oficial de
// Motokira (#111315, #E11D48, #F4F4F0), mismas tablas. Medidas en mm sobre A4.

export type Rgb = [number, number, number]

export const MARGIN = 14
export const GRAY = 106
export const DARK = 17
export const INK: Rgb = [17, 19, 21]
export const ACCENT: Rgb = [225, 29, 72]
export const PAPER: Rgb = [244, 244, 240]

export const BRAND = 'Motokira'
// El PDF usa las fuentes estándar de jsPDF (WinAnsi), que no tienen "→": va "->".
export const TAGLINE = 'Repuestos Pulsar por encargo · India -> Venezuela'

export const TABLE_STYLES: Pick<UserOptions, 'styles' | 'headStyles'> = {
  styles: { fontSize: 9, cellPadding: 2.5, textColor: INK, lineColor: [220, 220, 212] },
  headStyles: { fillColor: PAPER, textColor: [79, 82, 85], fontStyle: 'bold', fontSize: 8 },
}

export function newDoc(): jsPDF {
  return new jsPDF({ unit: 'mm', format: 'a4' })
}

// jspdf-autotable cuelga lastAutoTable del doc sin declararlo en los tipos.
export function tableEndY(doc: jsPDF): number {
  return (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY
}

// Devuelve la Y donde escribir: si `needed` mm no entran en lo que queda de página,
// abre una nueva y arranca arriba. Siempre usar como `y = ensureSpace(doc, y, alto)`
// antes de dibujar un bloque que no debe cortarse.
export function ensureSpace(doc: jsPDF, y: number, needed: number): number {
  const pageHeight = doc.internal.pageSize.getHeight()
  if (y + needed > pageHeight - MARGIN) {
    doc.addPage()
    return MARGIN + 5
  }
  return y
}

export function drawRule(doc: jsPDF, y: number, color = 220) {
  doc.setDrawColor(color)
  doc.line(MARGIN, y, doc.internal.pageSize.getWidth() - MARGIN, y)
}

// Línea divisoria del membrete: trazo fino cálido con un acento carmesí bajo la marca.
export function drawBrandRule(doc: jsPDF, y: number) {
  drawRule(doc, y, 220)
  doc.setFillColor(...ACCENT)
  doc.rect(MARGIN, y - 0.35, 24, 0.7, 'F')
}

// Membrete: logo horizontal oficial de Motokira y, opcionalmente, el tagline debajo.
export function drawBrand(doc: jsPDF, y: number, tagline = false) {
  const logoH = 5.4
  const logoW = logoH * LOGO_HORIZONTAL_ASPECT
  doc.addImage(LOGO_HORIZONTAL_PNG, 'PNG', MARGIN, y - 4.4, logoW, logoH, undefined, 'FAST')
  if (tagline) {
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8)
    doc.setTextColor(GRAY)
    doc.text(TAGLINE, MARGIN, y + 5)
  }
}

// Etiqueta chica en gris sobre un valor destacado (ej: CLIENTE / nombre).
export function drawLabeledValue(doc: jsPDF, y: number, label: string, value: string) {
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(7.5)
  doc.setTextColor(GRAY)
  doc.text(label, MARGIN, y)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(11)
  doc.setTextColor(...INK)
  doc.text(value, MARGIN, y + 5)
  doc.setFont('helvetica', 'normal')
}