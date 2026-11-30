import { db } from './db'
import type { Prisma } from '@prisma/client'
import { msg } from './parse'
import { chequearTraduccion, parseTraducciones } from './traducciones-parse'
import { formatearEtiquetas, nombreEnsambleInterno, nombreInterno } from './nombres'

// ─────────────────────────────────────────────────────────────────────────────
// Carga de traducciones al español desde una respuesta de IA.
//
// Espejo de lib/measures.ts: mismo parseo tolerante, una sola ida de lectura,
// una sola transacción atómica de escritura.
//
// REGLA DURA: SOLO escribe `nameEs` (en Product y en Ensamble) y `etiquetas`
// (en Product, cuando vienen en el JSON). Nunca toca `nameEn`, precios, pesos
// ni dimensiones: el inglés interno permanece intacto.
// ─────────────────────────────────────────────────────────────────────────────

export interface TraduccionesResult {
  ok: boolean
  productosActualizados: number
  ensamblesActualizados: number
  notFound: string[]
  errors: { name: string; message: string }[]
  warnings: { name: string; message: string }[]
  message?: string
}

export const emptyTraduccionesResult: TraduccionesResult = {
  ok: false,
  productosActualizados: 0,
  ensamblesActualizados: 0,
  notFound: [],
  errors: [],
  warnings: [],
}

export async function applyTraducciones(raw: string): Promise<TraduccionesResult> {
  const parsed = parseTraducciones(raw)
  if (!parsed.ok) {
    return { ...emptyTraduccionesResult, message: parsed.message }
  }

  const errors = [...parsed.errors]
  const warnings: TraduccionesResult['warnings'] = []
  const notFound: string[] = []

  const ensambleIds = [...new Set(parsed.ensambles.map(e => e.id))]
  const prodIds = [...new Set(parsed.piezas.map(p => p.id).filter((v): v is number => v != null))]
  const prodCodes = [...new Set(parsed.piezas.map(p => p.code).filter((v): v is string => v != null))]

  const [ensamblesDb, productosDb] = await Promise.all([
    ensambleIds.length
      ? db.ensamble.findMany({
          where: { id: { in: ensambleIds } },
          select: { id: true, nameEs: true, nameEn: true },
        })
      : Promise.resolve([]),
    prodIds.length || prodCodes.length
      ? db.product.findMany({
          where: {
            OR: [
              ...(prodIds.length ? [{ id: { in: prodIds } }] : []),
              ...(prodCodes.length ? [{ bajajCode: { in: prodCodes } }] : []),
            ],
          },
          select: { id: true, bajajCode: true, nameEs: true, nameEn: true },
        })
      : Promise.resolve([]),
  ])

  const ensPorId = new Map(ensamblesDb.map(e => [e.id, e]))
  const prodPorId = new Map(productosDb.map(p => [p.id, p]))
  const prodPorCode = new Map<string, (typeof productosDb)[number][]>()
  for (const p of productosDb) {
    if (!p.bajajCode) continue
    const k = p.bajajCode.trim().toUpperCase()
    const ya = prodPorCode.get(k)
    if (ya) ya.push(p)
    else prodPorCode.set(k, [p])
  }

  // Última traducción gana si el JSON repite un id/SKU: se deduplica antes de escribir.
  const ensUpdate = new Map<number, string>()
  const prodUpdate = new Map<number, { nameEs: string; etiquetas?: string | null }>()

  for (const f of parsed.ensambles) {
    const e = ensPorId.get(f.id)
    if (!e) {
      notFound.push(f.label)
      continue
    }
    const etiqueta = `Ensamble #${e.id} · ${nombreEnsambleInterno(e)}`
    for (const w of chequearTraduccion({ nameEs: f.nameEs, nameEn: e.nameEn })) {
      warnings.push({ name: etiqueta, message: w })
    }
    ensUpdate.set(e.id, f.nameEs)
  }

  for (const f of parsed.piezas) {
    const targets =
      f.id != null
        ? prodPorId.has(f.id)
          ? [prodPorId.get(f.id)!]
          : []
        : prodPorCode.get(f.code!.trim().toUpperCase()) ?? []

    if (targets.length === 0) {
      notFound.push(f.label)
      continue
    }

    for (const p of targets) {
      const etiqueta = `${p.bajajCode ?? f.label} · ${nombreInterno(p)}`
      for (const w of chequearTraduccion({
        nameEs: f.nameEs,
        nameEn: p.nameEn,
        bajajCode: p.bajajCode,
      })) {
        warnings.push({ name: etiqueta, message: w })
      }
      const patch: { nameEs: string; etiquetas?: string | null } = { nameEs: f.nameEs }
      if (f.etiquetas !== undefined) {
        patch.etiquetas = formatearEtiquetas(f.etiquetas, {
          nameEs: f.nameEs,
          nameEn: p.nameEn,
        })
      }
      prodUpdate.set(p.id, patch)
    }
  }

  const ops: Prisma.PrismaPromise<unknown>[] = []
  for (const [id, nameEs] of ensUpdate) {
    // Solo `nameEs`: `nameEn` no se toca jamás.
    ops.push(db.ensamble.update({ where: { id }, data: { nameEs } }))
  }
  for (const [id, data] of prodUpdate) {
    // Solo `nameEs` (y `etiquetas` si vino): `nameEn`, precios, pesos y dimensiones no se tocan.
    ops.push(db.product.update({ where: { id }, data }))
  }

  if (ops.length > 0) {
    try {
      await db.$transaction(ops)
    } catch (e) {
      return {
        ...emptyTraduccionesResult,
        notFound,
        errors: [...errors, { name: 'Escritura', message: msg(e) }],
        warnings,
        message: `No se guardó nada: falló la escritura (${msg(e)}).`,
      }
    }
  }

  const productosActualizados = prodUpdate.size
  const ensamblesActualizados = ensUpdate.size
  const parts: string[] = []
  if (productosActualizados > 0) {
    parts.push(`${productosActualizados} ${productosActualizados === 1 ? 'pieza traducida' : 'piezas traducidas'}`)
  }
  if (ensamblesActualizados > 0) {
    parts.push(`${ensamblesActualizados} ${ensamblesActualizados === 1 ? 'ensamble traducido' : 'ensambles traducidos'}`)
  }
  if (parts.length === 0) parts.push('No se actualizó ningún nombre')
  if (notFound.length > 0) parts.push(`${notFound.length} no encontrado(s)`)
  if (warnings.length > 0) parts.push(`${warnings.length} con aviso`)
  if (errors.length > 0) parts.push(`${errors.length} con error`)

  return {
    ok: errors.length === 0 && notFound.length === 0 && (productosActualizados > 0 || ensamblesActualizados > 0),
    productosActualizados,
    ensamblesActualizados,
    notFound,
    errors,
    warnings,
    message: parts.join(', ') + '.',
  }
}
