/**
 * Evalúa en segundos un manual nuevo (o lista de códigos Bajaj) contra el Índice Maestro
 * `Indice99rpm` y tu catálogo actual `Product` (solo lectura; NO modifica la base).
 *
 * Muestra:
 *   - Cobertura en 99rpm (match exacto + match por código alterno `altSkus`)
 *   - Piezas vigentes vs descontinuadas (`NLS`) en 99rpm
 *   - Cuántos SKUs ya existen en tu catálogo `Product` vs cuántos serían nuevos
 *   - Modelos de 99rpm con mayor solapamiento (compatibilidad cruzada)
 *   - Lista opcional de faltantes y descontinuados (`--show-missing`, `--show-nls`)
 *
 * Formatos de entrada soportados:
 *   - JSON de manual del proyecto (ej. `scripts/data/n160-latam.json`, `scripts/data/n250-latam.json`)
 *     con opción `--model=<MODEL_ID>` para filtrar una sola variante del archivo.
 *   - Archivo `.txt` o `.csv` (extrae todos los códigos Bajaj válidos de 5–10 chars alfanuméricos).
 *   - Lista directa por CLI: `--skus=JR131801,56JRQ74X,AA201375`
 *
 * Uso:
 *   pnpm evaluar:99rpm --file=scripts/data/n160-latam.json
 *   pnpm evaluar:99rpm --file=scripts/data/n250-latam.json --model=PULSAR_N250_UG_VE --show-nls
 *   pnpm evaluar:99rpm --file=mi-manual.txt --show-missing
 *   pnpm evaluar:99rpm --skus=JR131801,56JRQ74X,52JR0496
 */
import { readFile } from 'node:fs/promises'
import { Client } from 'pg'

try { process.loadEnvFile() } catch {}

const isBajajSku = (s: string) => /^[A-Z0-9]{5,10}$/.test(s) && /\d/.test(s) && /[A-Z]/.test(s)

function dbConnectionUrl(): string {
  const raw = process.env.DATABASE_URL || process.env.DIRECT_URL
  if (!raw) throw new Error('Falta DATABASE_URL o DIRECT_URL.')
  const u = new URL(raw)
  u.searchParams.delete('schema')
  return u.toString()
}

async function extractSkusFromFile(filePath: string, modelFilter?: string): Promise<{ label: string; skus: string[] }> {
  const raw = await readFile(filePath, 'utf8')
  if (filePath.endsWith('.json')) {
    const parsed = JSON.parse(raw) as unknown
    const skus = new Set<string>()
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (typeof item === 'string') {
          const code = item.trim().toUpperCase()
          if (isBajajSku(code)) skus.add(code)
          continue
        }
        if (item && typeof item === 'object' && 'sections' in item) {
          const m = item as { model?: string; sections?: { parts?: [number, string, string, ...unknown[]][] }[] }
          if (modelFilter && m.model !== modelFilter) continue
          for (const sec of m.sections ?? []) {
            for (const part of sec.parts ?? []) {
              const code = String(part[2] ?? '').trim().toUpperCase()
              if (code) skus.add(code)
            }
          }
        }
      }
    }
    return {
      label: modelFilter ? `${filePath} (${modelFilter})` : filePath,
      skus: [...skus].sort(),
    }
  }

  // TXT / CSV genérico: extrae tokens que parezcan códigos Bajaj (2+ letras + dígitos o alfanum 5-10)
  const skus = new Set<string>()
  for (const tok of raw.split(/[\s,;|\t"'()[\]]+/)) {
    const code = tok.trim().toUpperCase()
    if (isBajajSku(code)) skus.add(code)
  }
  return { label: filePath, skus: [...skus].sort() }
}

interface IndiceRow {
  sku: string
  altSkus: string[]
  nameEn: string
  priceInrMin: number | null
  priceInrMax: number | null
  discontinued: boolean
  modelos99rpm: string[]
}

async function main() {
  const args = process.argv.slice(2)
  const fileArg = args.find((a) => a.startsWith('--file='))?.slice('--file='.length)
  const skusArg = args.find((a) => a.startsWith('--skus='))?.slice('--skus='.length)
  const modelArg = args.find((a) => a.startsWith('--model='))?.slice('--model='.length)
  const showMissing = args.includes('--show-missing')
  const showNls = args.includes('--show-nls')
  const asJson = args.includes('--json')

  let label = ''
  let inputSkus: string[] = []
  if (fileArg) {
    const res = await extractSkusFromFile(fileArg, modelArg)
    label = res.label
    inputSkus = res.skus
  } else if (skusArg) {
    label = 'CLI --skus'
    inputSkus = [...new Set(skusArg.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean))].sort()
  } else {
    console.error('Uso: pnpm evaluar:99rpm --file=<ruta.json|csv|txt> [--model=ID] [--show-missing] [--show-nls] [--json]')
    console.error('  o: pnpm evaluar:99rpm --skus=SKU1,SKU2,...')
    process.exit(2)
  }

  if (inputSkus.length === 0) {
    console.error(`No se encontraron SKUs en ${label}.`)
    process.exit(1)
  }

  const client = new Client({ connectionString: dbConnectionUrl() })
  await client.connect()
  try {
    const totalIndiceRes = await client.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM "Indice99rpm"')
    const totalIndice = Number(totalIndiceRes.rows[0]?.count ?? 0)

    const indiceRes = await client.query<IndiceRow>(
      `SELECT "sku", "altSkus", "nameEn", "priceInrMin", "priceInrMax", "discontinued", "modelos99rpm"
       FROM "Indice99rpm"
       WHERE "sku" = ANY($1::text[]) OR "altSkus" && $1::text[]`,
      [inputSkus],
    )

    const prodRes = await client.query<{ bajajCode: string | null; altSku: string | null }>(
      `SELECT "bajajCode", "altSku"
       FROM "Product"
       WHERE UPPER(COALESCE("bajajCode", '')) = ANY($1::text[])
          OR UPPER(COALESCE("altSku", '')) = ANY($1::text[])`,
      [inputSkus],
    )

    const byPrimary = new Map<string, IndiceRow>()
    const byAlt = new Map<string, IndiceRow>()
    for (const row of indiceRes.rows) {
      byPrimary.set(row.sku.toUpperCase(), row)
      for (const alt of row.altSkus ?? []) {
        const up = alt.toUpperCase()
        if (!byAlt.has(up)) byAlt.set(up, row)
      }
    }

    const inCatalog = new Set<string>()
    for (const p of prodRes.rows) {
      if (p.bajajCode) inCatalog.add(p.bajajCode.trim().toUpperCase())
      if (p.altSku) inCatalog.add(p.altSku.trim().toUpperCase())
    }

    const matchedExact: { sku: string; row: IndiceRow }[] = []
    const matchedAlt: { sku: string; row: IndiceRow }[] = []
    const missing: string[] = []
    const nlsList: { sku: string; matchedSku: string; nameEn: string; priceInrMin: number | null }[] = []
    const modelHits = new Map<string, number>()
    const prices: number[] = []
    let alreadyInCatalog = 0

    for (const sku of inputSkus) {
      if (inCatalog.has(sku)) alreadyInCatalog++
      const exact = byPrimary.get(sku)
      const alt = !exact ? byAlt.get(sku) : undefined
      const hit = exact ?? alt
      if (!hit) {
        missing.push(sku)
        continue
      }
      if (exact) matchedExact.push({ sku, row: hit })
      else matchedAlt.push({ sku, row: hit })

      if (hit.priceInrMin != null && hit.priceInrMin > 0) prices.push(hit.priceInrMin)
      if (hit.discontinued) {
        nlsList.push({ sku, matchedSku: hit.sku, nameEn: hit.nameEn, priceInrMin: hit.priceInrMin })
      }
      for (const m of hit.modelos99rpm ?? []) {
        modelHits.set(m, (modelHits.get(m) ?? 0) + 1)
      }
    }

    const foundTotal = matchedExact.length + matchedAlt.length
    const activeTotal = foundTotal - nlsList.length
    const pct = (n: number) => `${((n / inputSkus.length) * 100).toFixed(1)}%`
    const topModels = [...modelHits.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
      .map(([model, count]) => ({ model, count, pct: Number(((count / inputSkus.length) * 100).toFixed(1)) }))

    const report = {
      source: label,
      indice99rpmTotalSkus: totalIndice,
      inputSkus: inputSkus.length,
      foundIn99rpm: {
        total: foundTotal,
        pct: Number(((foundTotal / inputSkus.length) * 100).toFixed(1)),
        exact: matchedExact.length,
        viaAltSku: matchedAlt.length,
        active: activeTotal,
        discontinued: nlsList.length,
      },
      missingIn99rpm: missing.length,
      catalogOverlap: {
        alreadyInProduct: alreadyInCatalog,
        netNew: inputSkus.length - alreadyInCatalog,
      },
      pricesInr: prices.length
        ? {
            count: prices.length,
            min: Math.min(...prices),
            max: Math.max(...prices),
            avg: Math.round(prices.reduce((a, b) => a + b, 0) / prices.length),
          }
        : null,
      topModels99rpm: topModels,
      ...(showMissing ? { missingSkus: missing } : {}),
      ...(showNls ? { discontinuedSkus: nlsList } : {}),
    }

    if (asJson) {
      console.log(JSON.stringify(report, null, 2))
      return
    }

    console.log(`\nEvaluación contra Indice99rpm (${totalIndice.toLocaleString('es-VE')} SKUs indexados)`)
    console.log(`Fuente: ${label}`)
    console.log(`────────────────────────────────────────────────────────────`)
    console.log(`SKUs únicos evaluados:   ${inputSkus.length}`)
    console.log(`Encontrados en 99rpm:    ${foundTotal} (${pct(foundTotal)})  [exacto: ${matchedExact.length} · alterno: ${matchedAlt.length}]`)
    console.log(`  · Vigentes en 99rpm:   ${activeTotal} (${pct(activeTotal)})`)
    console.log(`  · Descontinuados NLS:  ${nlsList.length} (${pct(nlsList.length)})`)
    console.log(`No encontrados en 99rpm: ${missing.length} (${pct(missing.length)})`)
    console.log(`Ya en tu catálogo local: ${alreadyInCatalog} (${pct(alreadyInCatalog)}) · nuevos: ${inputSkus.length - alreadyInCatalog}`)
    if (report.pricesInr) {
      console.log(`Precios ₹ (con dato):    ${report.pricesInr.count} · min ₹${report.pricesInr.min} · prom ₹${report.pricesInr.avg} · max ₹${report.pricesInr.max}`)
    }

    if (topModels.length) {
      console.log('\nModelos de 99rpm con mayor solapamiento:')
      for (const m of topModels) {
        console.log(`  ${String(m.count).padStart(4)} (${String(m.pct).padStart(5)}%)  ${m.model}`)
      }
    }

    if (showNls && nlsList.length) {
      console.log(`\nDescontinuados en 99rpm (${nlsList.length}):`)
      for (const n of nlsList) {
        const altNote = n.sku !== n.matchedSku ? ` (vía ${n.matchedSku})` : ''
        console.log(`  ${n.sku.padEnd(11)} ₹${String(n.priceInrMin ?? '-').padStart(6)}  ${n.nameEn}${altNote}`)
      }
    }

    if (showMissing && missing.length) {
      console.log(`\nNo encontrados en 99rpm (${missing.length}):`)
      console.log('  ' + missing.join(', '))
    }
  } finally {
    await client.end()
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
