import { jsPDF } from 'jspdf'
import autoTable from 'jspdf-autotable'
import { type BundlePiece, groupBundlePieces } from '@/lib/bundle'
import {
  ACCENT,
  BRAND,
  GRAY,
  INK,
  MARGIN,
  PAPER,
  type Rgb,
  drawBrand,
  drawBrandRule,
  drawLabeledValue,
  drawRule,
  ensureSpace,
  newDoc,
  tableEndY,
} from './base'

export interface PresupuestoPdfItem {
  nameEs: string
  bajajCode: string | null
  /** Moto a la que pertenece la línea. Solo se llena si el producto apunta a una sola. */
  modelo?: string | null
  quantity: number
  unitPrice: number
  subtotal: number
  bundlePieces: BundlePiece[]
}

export interface PresupuestoPdfData {
  docLabel: string
  numero: string
  fecha: string
  validez: string | null
  /** Venta del depósito: es una nota de venta (lo que se llevó y lo que pagó), no una cotización. */
  esVenta?: boolean
  /** Cada cobro y vuelto, en la unidad del documento (vuelto negativo). Solo en una venta. */
  cobros?: { texto: string; monto: number }[]
  clientName: string
  /** Envío express: el plazo que se le promete al cliente (ver plazoExpress). null = envío normal. */
  expressPlazo?: string | null
  notas: string | null
  items: PresupuestoPdfItem[]
  total: number
  totalBsd: number | null
  /** Presupuesto de cliente a "dólar BCV": los montos ya vienen convertidos. */
  modoBcv: boolean
  tasaBcv: number | null
  /** Escalón de brecha vigente; 0 = no se menciona el descuento. */
  descuentoDivisasPct: number
  /** El total pagado en divisas (dólares reales): lo que el cliente paga con el descuento. */
  totalDivisas: number
  isPresupuesto: boolean
  deposit: number
  /** Lo cobrado y el saldo, en la unidad del documento (dólares BCV si modoBcv). */
  depositUsd: number | null
  saldoUsd: number | null
  depositAt: string | null
  paymentMethod: string | null
  terminos: string | null
}

// Escala vertical única (mm). Antes cada bloque sumaba su propio salto a ojo (+4, +7,
// +9, +10, +11…) y por eso el documento respiraba distinto en cada parte.
const SECCION = 8 // entre bloques: encabezado, cliente, tabla, totales, términos
const LINEA_NOTA = 4 // texto chico (8 pt) debajo del total
const FRANJA_ALTO = 9 // cada franja del resumen: descuento, abono, adelanto, saldo
const FRANJA_GAP = 2 // entre franjas
const PAD_X = 2.5 // padding horizontal de las celdas
const SANGRIA_PIEZA = 4 // piezas de un conjunto, debajo de su línea

type Celda = { content: string; colSpan?: number; styles?: Record<string, unknown> }

const VERDE = { fondo: [220, 252, 231] as Rgb, texto: [22, 101, 52] as Rgb }
const NEUTRO = { fondo: PAPER, texto: INK }

// Una franja del resumen: etiqueta a la izquierda, valor a la derecha. Todas miden lo
// mismo y dejan el mismo hueco, así varias seguidas forman una sola columna pareja.
function drawFranja(doc: jsPDF, y: number, label: string, value: string, colores: { fondo: Rgb; texto: Rgb }): number {
  const pageWidth = doc.internal.pageSize.getWidth()
  y = ensureSpace(doc, y, FRANJA_ALTO)
  doc.setFillColor(...colores.fondo)
  doc.rect(MARGIN, y, pageWidth - MARGIN * 2, FRANJA_ALTO, 'F')
  const base = y + FRANJA_ALTO / 2 + 1.2
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(9.5)
  doc.setTextColor(...colores.texto)
  doc.text(label, MARGIN + 3, base)
  doc.text(value, pageWidth - MARGIN - 3, base, { align: 'right' })
  return y + FRANJA_ALTO + FRANJA_GAP
}

// Las filas de una línea del presupuesto: nombre con cantidad y montos, debajo código ·
// moto, y las piezas si es un conjunto. Sin rayas internas: una sola raya cierra el
// bloque. Con el tema a rayas de antes cada pieza salía con su propio fondo y se leía
// como otra línea del presupuesto.
function filasDeItem(item: PresupuestoPdfItem): Celda[][] {
  const filas: { celdas: Celda[]; sangria: number }[] = []
  filas.push({
    sangria: 0,
    celdas: [
      { content: item.nameEs, styles: { fontStyle: 'bold' } },
      { content: String(item.quantity), styles: { halign: 'center' } },
      { content: `$${item.unitPrice.toFixed(2)}`, styles: { halign: 'right' } },
      { content: `$${item.subtotal.toFixed(2)}`, styles: { halign: 'right', fontStyle: 'bold' } },
    ],
  })
  const meta = [item.bajajCode, item.modelo].filter(Boolean).join('  ·  ')
  if (meta) {
    filas.push({ sangria: 0, celdas: [{ content: meta, colSpan: 4, styles: { fontSize: 8, textColor: GRAY } }] })
  }
  const grupos = groupBundlePieces(item.bundlePieces)
  // El subgrupo solo dice algo cuando hay más de uno; con uno solo repite el nombre de la línea.
  const conSubgrupos = grupos.length > 1
  for (const [groupName, pieces] of grupos) {
    if (conSubgrupos && groupName !== '—') {
      filas.push({
        sangria: SANGRIA_PIEZA,
        celdas: [{ content: groupName, colSpan: 4, styles: { fontSize: 7.5, fontStyle: 'bold', textColor: GRAY } }],
      })
    }
    for (const p of pieces) {
      // Cantidad POR SET: la columna Cant. de la fila del conjunto ya es el
      // multiplicador; poner el total acá lo aplicaba dos veces al leerlo.
      const code = p.bajajCode ? `  ·  ${p.bajajCode}` : ''
      filas.push({
        sangria: SANGRIA_PIEZA,
        celdas: [{ content: `${p.quantity}×  ${p.nameEs}${code}`, colSpan: 4, styles: { fontSize: 8, textColor: 90 } }],
      })
    }
  }
  // Aire arriba en la primera fila del bloque y abajo en la última; apretado entre medio.
  return filas.map(({ celdas, sangria }, i) => {
    const primera = i === 0
    const ultima = i === filas.length - 1
    return celdas.map(c => ({
      ...c,
      styles: {
        ...c.styles,
        cellPadding: { top: primera ? 3 : 0.8, bottom: ultima ? 3 : 0.4, left: PAD_X + sangria, right: PAD_X },
        lineWidth: { bottom: ultima ? 0.2 : 0 },
      },
    }))
  })
}

export function buildPresupuestoPdf(data: PresupuestoPdfData): jsPDF {
  const doc = newDoc()
  const pageWidth = doc.internal.pageSize.getWidth()
  const anchoUtil = pageWidth - MARGIN * 2
  let y = 18

  // ── Encabezado: la columna derecha comparte líneas base con la marca y el tagline.
  drawBrand(doc, y, true)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(10)
  doc.setTextColor(...INK)
  doc.text(`${data.docLabel} ${data.numero}`, pageWidth - MARGIN, y, { align: 'right' })
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8.5)
  doc.setTextColor(GRAY)
  doc.text(`Fecha: ${data.fecha}`, pageWidth - MARGIN, y + 4.5, { align: 'right' })
  if (data.validez) {
    doc.text(`Válido hasta: ${data.validez}`, pageWidth - MARGIN, y + 9, { align: 'right' })
  }
  y += 14
  drawBrandRule(doc, y)
  y += SECCION

  // ── Cliente y notas
  drawLabeledValue(doc, y, 'CLIENTE', data.clientName)
  y += 5
  if (data.expressPlazo) {
    y += 7
    drawLabeledValue(doc, y, 'ENVÍO', `Express: llega en ${data.expressPlazo} desde la compra`)
    y += 5
  }
  if (data.notas) {
    y += 7
    doc.setFontSize(7.5)
    doc.setTextColor(GRAY)
    doc.text('NOTAS', MARGIN, y)
    doc.setFontSize(9)
    doc.setTextColor(70)
    const notasLines = doc.splitTextToSize(data.notas, anchoUtil)
    doc.text(notasLines, MARGIN, y + 4.5)
    y += 4.5 + (notasLines.length - 1) * 4
  }
  y += SECCION

  // ── Tabla. Los encabezados se alinean como su columna: antes iban todos a la izquierda
  // y "Cant." o "Subtotal" quedaban corridos respecto de sus números.
  const head: Celda[] = [
    { content: 'PIEZA' },
    { content: 'CANT.', styles: { halign: 'center' } },
    { content: data.modoBcv ? 'P. UNIT. (BCV)' : 'P. UNIT.', styles: { halign: 'right' } },
    { content: 'SUBTOTAL', styles: { halign: 'right' } },
  ]
  autoTable(doc, {
    startY: y,
    head: [head],
    body: data.items.flatMap(filasDeItem),
    theme: 'plain',
    margin: { left: MARGIN, right: MARGIN },
    styles: { fontSize: 9, textColor: INK, lineColor: [220, 220, 212], cellPadding: { top: 3, bottom: 3, left: PAD_X, right: PAD_X } },
    headStyles: { fillColor: PAPER, textColor: [79, 82, 85], fontStyle: 'bold', fontSize: 7.5, lineWidth: { bottom: 0.3 }, lineColor: [199, 199, 190] },
    columnStyles: {
      1: { cellWidth: 16 },
      2: { cellWidth: 30 },
      3: { cellWidth: 28 },
    },
  })

  // ── Total y sus aclaraciones (mismo cuerpo e interlineado, sea BCV o referencia en Bs)
  y = ensureSpace(doc, tableEndY(doc) + SECCION + 2, 24)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(11)
  doc.setTextColor(...INK)
  doc.text(data.modoBcv ? 'Total USD (BCV)' : 'Total USD', MARGIN, y)
  doc.setFontSize(15)
  doc.setTextColor(...ACCENT)
  doc.text(`$${data.total.toFixed(2)}`, pageWidth - MARGIN, y, { align: 'right' })

  const aclaraciones: [string, string | null][] = []
  // En una venta saldada no hay nada que pagar: las condiciones de pago sobran.
  const porPagar = !data.esVenta || (data.saldoUsd ?? 0) > 0.005
  if (data.modoBcv && porPagar) {
    aclaraciones.push(['Monto expresado en dólares a tasa BCV.', null])
    aclaraciones.push(['Se paga a la tasa BCV del día en que se realice el pago.', null])
  }
  if (data.totalBsd != null) {
    aclaraciones.push(['Referencia en bolívares', `Bs ${Math.round(data.totalBsd).toLocaleString('es-VE')}`])
  }
  if (aclaraciones.length > 0) {
    y += 1
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8)
    doc.setTextColor(GRAY)
    for (const [texto, valor] of aclaraciones) {
      y += LINEA_NOTA
      doc.text(texto, MARGIN, y)
      if (valor) doc.text(valor, pageWidth - MARGIN, y, { align: 'right' })
    }
  }
  // Pagar en divisas, con su monto: un punto intermedio entre el total y las aclaraciones,
  // en verde y sin fondo. Una franja de color al lado de los montos parecía un descuento
  // ya aplicado al total; la línea gris chica no se veía.
  if (data.modoBcv && data.descuentoDivisasPct > 0 && porPagar) {
    y += 6.5
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(10)
    doc.setTextColor(...VERDE.texto)
    doc.text(`Pagando en divisas se aplica un descuento del ${data.descuentoDivisasPct}%`, MARGIN, y)
    doc.setFontSize(12)
    doc.text(`$${data.totalDivisas.toFixed(2)}`, pageWidth - MARGIN, y, { align: 'right' })
  }
  // El abono, como una condición más y alineado con el resto: sin monto (el total BCV y el
  // de divisas ya están arriba) y sin franja, que arrancaba corrida y desordenaba la columna.
  if (data.isPresupuesto) {
    y += 6
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(9.5)
    doc.setTextColor(...INK)
    doc.text('Para confirmar el pedido se requiere un abono del 50%.', MARGIN, y)
  }
  y += SECCION - 2

  // ── Franjas del resumen (pedido confirmado), una por dato
  if (data.esVenta && data.cobros) {
    for (const c of data.cobros) {
      y = drawFranja(doc, y, c.monto < 0 ? c.texto : `Pagado · ${c.texto}`, `${c.monto < 0 ? '-' : ''}$${Math.abs(c.monto).toFixed(2)}`, c.monto < 0 ? NEUTRO : VERDE)
    }
    const saldo = data.saldoUsd ?? 0
    y = drawFranja(doc, y, saldo < -0.005 ? 'A favor del cliente' : 'Saldo pendiente', `$${Math.abs(saldo).toFixed(2)}`, NEUTRO)
  } else if (data.depositUsd != null && !data.isPresupuesto) {
    const label = ['Abonado', data.paymentMethod, data.depositAt].filter(Boolean).join(' · ')
    y = drawFranja(doc, y, label, `$${data.depositUsd.toFixed(2)}`, VERDE)
    y = drawFranja(doc, y, 'Saldo pendiente', `$${(data.saldoUsd ?? 0).toFixed(2)}`, NEUTRO)
  }

  // ── Términos: un párrafo por cláusula, con aire entre ellas
  if (data.terminos) {
    y = ensureSpace(doc, y - FRANJA_GAP + SECCION, 20)
    drawRule(doc, y, 220)
    y += 6
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(7.5)
    doc.setTextColor(GRAY)
    doc.text('TÉRMINOS Y CONDICIONES', MARGIN, y)
    y += 4.5
    doc.setFont('helvetica', 'normal')
    doc.setTextColor(90)
    const parrafos = data.terminos.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
    for (const parrafo of parrafos) {
      for (const line of doc.splitTextToSize(parrafo, anchoUtil) as string[]) {
        y = ensureSpace(doc, y, 4)
        doc.text(line, MARGIN, y)
        y += 3.4
      }
      y += 1.2
    }
  }

  const pageCount = doc.getNumberOfPages()
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(7.5)
  doc.setTextColor(GRAY)
  const footerText =
    `${BRAND} · ${data.modoBcv ? 'Precios en dólares a tasa BCV' : 'Precios en dólares (USD)'}` +
    (data.totalBsd != null ? ' · referencia BsD a la tasa del día' : '') +
    ` · ${data.fecha}`
  for (let i = 1; i <= pageCount; i++) {
    doc.setPage(i)
    const pageHeight = doc.internal.pageSize.getHeight()
    doc.text(footerText, pageWidth / 2, pageHeight - 8, { align: 'center' })
  }

  return doc
}
