import { db } from '../lib/db'
import {
  N160_LOCAL_MODELS,
  N250_LOCAL_MODELS,
  fullModel,
  isRetiredIndiaLabel,
  modelByLabel,
  parseModels,
  sortModels,
} from '../lib/modelo'

const N160_ALL_VE = N160_LOCAL_MODELS.map(m => m.label)
const N250_ALL_VE = N250_LOCAL_MODELS.map(m => m.label)
const N160_FI_VE = [
  'Pulsar N160 FI doble bujía',
  'Pulsar N160 FI una bujía',
] as const
const INFINITY_CLUSTER_VE = [
  'Pulsar N160 FI doble bujía',
  'Pulsar N160 FI una bujía',
  'Pulsar N160 Carburada tablero analógico',
  'Pulsar N250 Estándar Venezuela',
] as const

// Transferencias explícitas para productos propios / accesorios / con stock que solo tenían
// etiquetas India de N160 o N250 (no vienen del despiece oficial PDF).
const EXTRA_BY_CODE: Record<string, readonly string[]> = {
  AMZN2501: [...N160_ALL_VE, ...N250_ALL_VE], // Tank Tie
  AMZN2502: [...N160_ALL_VE, ...N250_ALL_VE], // Ring light
  MEGN2501: [...N160_ALL_VE, ...N250_ALL_VE], // Windshield
  MEGN2502: [...N160_ALL_VE, ...N250_ALL_VE], // Toprack
  AMZN2503: INFINITY_CLUSTER_VE,              // SpeedoMeter Screen Protector (tablero infinito)
  WSP12345: INFINITY_CLUSTER_VE,              // Tacometer cover (tablero infinito)
  AMZ01234: [...N160_FI_VE, ...N250_ALL_VE],  // Pila de gasolina (FI)
  YAU02001: [...N160_FI_VE, ...N250_ALL_VE],  // Strainer Pump Fuel For AA201375 (FI)
  '36DP0112': N250_ALL_VE,                    // Sensores 3 en 1
  JD141003: N160_ALL_VE,                      // Chain Link Lock Set (stock=1)
  JR161207: N160_ALL_VE,                      // Kit cadena N160
}

// Productos propios sin bajajCode que estaban solo en etiquetas India N250
const EXTRA_BY_ID: Record<number, readonly string[]> = {
  13: N250_ALL_VE,   // Filtro de gasolina
  5561: N250_ALL_VE, // Motorcycle Pneumatic Tail Spoiler Protector Front Fairing
}

function normalizarEtiquetas(labels: readonly string[]): string | null {
  const sinIndia = labels.map(l => l.trim()).filter(l => l && !isRetiredIndiaLabel(l))
  const unicas = [...new Set(sinIndia)]
  const conocidas = sortModels(
    unicas.map(l => modelByLabel(l)?.id).filter((id): id is NonNullable<typeof id> => id != null),
  ).map(fullModel)
  const desconocidas = unicas.filter(l => !modelByLabel(l))
  const final = [...conocidas, ...desconocidas]
  return final.length > 0 ? final.join(', ') : null
}

async function main() {
  const apply = process.argv.includes('--apply')
  console.log(apply ? '=== APLICANDO LIMPIEZA INDIA N160/N250 ===' : '=== DRY-RUN LIMPIEZA INDIA N160/N250 ===')

  // 1. Ensamble local #5559 ("N250 Accessories"): pasar a N250 Estándar + UG Venezuela
  const acc = await db.ensamble.findUnique({
    where: { id: 5559 },
    select: { id: true, nameEn: true, compatibleModels: true },
  })
  if (acc && parseModels(acc.compatibleModels).some(isRetiredIndiaLabel)) {
    const nextModels = normalizarEtiquetas([...parseModels(acc.compatibleModels), ...N250_ALL_VE])!
    console.log(`Ensamble #${acc.id} (${acc.nameEn}):`)
    console.log(`  antes:   ${acc.compatibleModels}`)
    console.log(`  después: ${nextModels}`)
    if (apply) {
      await db.ensamble.update({ where: { id: acc.id }, data: { compatibleModels: nextModels } })
    }
  }

  // 2. Productos: transferir excepciones propias/con stock y retirar las 5 etiquetas India N160/N250
  const products = await db.product.findMany({
    where: { compatibleModels: { not: null } },
    select: { id: true, bajajCode: true, nameEn: true, nameEs: true, compatibleModels: true },
  })

  let touched = 0
  let clearedToNull = 0
  let transferred = 0
  const transferLog: string[] = []

  for (const p of products) {
    const actuales = parseModels(p.compatibleModels)
    const tieneIndia = actuales.some(isRetiredIndiaLabel)
    const codeKey = p.bajajCode?.trim().toUpperCase() ?? ''
    const extra = EXTRA_BY_CODE[codeKey] ?? EXTRA_BY_ID[p.id] ?? []
    if (!tieneIndia && extra.length === 0) continue

    const next = normalizarEtiquetas([...actuales, ...extra])
    if (next === p.compatibleModels) continue

    touched++
    if (extra.length > 0) {
      transferred++
      transferLog.push(`  #${p.id} [${p.bajajCode ?? 'sin código'}] ${p.nameEn || p.nameEs} → ${next}`)
    }
    if (next == null) clearedToNull++

    if (apply) {
      await db.product.update({ where: { id: p.id }, data: { compatibleModels: next } })
    }
  }

  console.log(`\nProductos a actualizar: ${touched} (transferencias explícitas: ${transferred}, quedan sin modelos activos tras quitar India-only: ${clearedToNull})`)
  if (transferLog.length > 0) {
    console.log('Transferencias explícitas:')
    for (const line of transferLog) console.log(line)
  }

  if (!apply) {
    console.log('\nDry-run completado. Ejecuta con --apply para guardar los cambios en PostgreSQL.')
  } else {
    console.log('\nCambios aplicados correctamente.')
  }
}

main()
  .catch(err => {
    console.error(err)
    process.exitCode = 1
  })
  .finally(() => db.$disconnect())
