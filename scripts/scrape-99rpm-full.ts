/**
 * Índice Maestro completo de repuestos Bajaj en 99rpm.com (consolidado por SKU único).
 *
 * IMPORTANTE — Aislamiento total del catálogo activo:
 *   Este script NO crea motos, NO crea Ensambles, NO toca `Product` ni el enum `MotoModel`.
 *   Solo escribe checkpoints en `data/scrape/99rpm-full/` y hace upsert en la tabla aislada
 *   `Indice99rpm` (1 fila = 1 SKU único de Bajaj en 99rpm).
 *
 * Fases (todas incrementales y reanudables):
 *   1. Descubrimiento (`manifest.json`): lee todos los modelos del filtro `bajaj_vehicle_type`
 *      en `/bajaj/parts.html` y `/bajaj/service-parts.html`, pagina cada modelo y deduplica
 *      por URL única (anotando qué modelos de 99rpm comparten cada bundle).
 *   2. Descarga (`bundles.jsonl`): descarga cada URL única de bundle UNA sola vez (append-only
 *      NDJSON), extrayendo `new Product.Bundle(...)`, todos los códigos alternos (`altSkus`) y
 *      el estado descontinuado (`Discontinued/Supply-Disruption/NLS`). Si se interrumpe, al
 *      volver a correr retoma exactamente donde quedó.
 *   3. Consolidación + Greedy Set Cover + PostgreSQL:
 *      - Consolida por SKU único (`priceInrMin`, `priceInrMax`, `altSkus[]`, `discontinued`,
 *        `modelos99rpm[]`, `urls[]`).
 *      - Calcula el conjunto mínimo de URLs (*greedy set cover*) que cubre 100% de los SKUs
 *        únicos y lo guarda en `set-cover.json` para refrescos futuros ~3×–4× más rápidos.
 *      - Hace bulk upsert en PostgreSQL `Indice99rpm` (bloques de 500 filas).
 *
 * Uso:
 *   pnpm scrape:99rpm:full                       # flujo completo (descubre → descarga → sync BD)
 *   pnpm scrape:99rpm:full --discover-only       # solo fase 1 (manifest.json)
 *   pnpm scrape:99rpm:full --scrape-only         # solo fase 2 (bundles.jsonl)
 *   pnpm scrape:99rpm:full --sync-db             # solo fase 3 (set-cover + upsert Indice99rpm)
 *   pnpm scrape:99rpm:full --refresh-set-cover   # re-descarga SOLO las URLs de set-cover.json + sync BD
 *   pnpm scrape:99rpm:full --rediscover          # fuerza re-descubrir manifest.json
 *   pnpm scrape:99rpm:full --no-retry-errors     # no reintenta URLs que dieron error previo
 *   pnpm scrape:99rpm:full --limit-models=3 --limit-urls=20   # prueba rápida acotada
 *   pnpm scrape:99rpm:full --concurrency=4 --delay=500
 */
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { Client } from 'pg'

try { process.loadEnvFile() } catch {}

const BASE = 'https://www.99rpm.com'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'
const DEFAULT_LISTINGS = ['parts.html', 'service-parts.html']
const OUT_DIR = path.join(process.cwd(), 'data', 'scrape', '99rpm-full')
const MANIFEST_PATH = path.join(OUT_DIR, 'manifest.json')
const BUNDLES_PATH = path.join(OUT_DIR, 'bundles.jsonl')
const SET_COVER_PATH = path.join(OUT_DIR, 'set-cover.json')
const SUMMARY_PATH = path.join(OUT_DIR, 'summary.json')

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const clean = (s: string) => s
  .replace(/&amp;/g, '&')
  .replace(/&quot;/g, '"')
  .replace(/&#0?39;/g, "'")
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/\*\*/g, '')
  .replace(/\s+/g, ' ')
  .trim()

// Misma regla probada de scrape-99rpm.ts: 5–10 caracteres alfanuméricos con al menos un dígito.
const isSku = (s: string) => /^[A-Za-z0-9]{5,10}$/.test(s.trim()) && /\d/.test(s)

interface DiscoveredModel {
  id: number
  name: string
  listing: string
  expectedCount: number
}

interface Manifest {
  version: 1
  updatedAt: string
  listings: string[]
  models: DiscoveredModel[]
  doneKeys: string[]
  urls: Record<string, { modelos: string[]; listings: string[] }>
}

interface BundlePart {
  sku: string
  altSkus: string[]
  name: string
  priceInr: number
  qty: number
  discontinued: boolean
}

interface BundleRecord {
  url: string
  slug: string
  title: string
  fetchedAt: string
  status: 'ok' | 'no-bundle' | 'error'
  error?: string
  parts: BundlePart[]
}

interface ConsolidatedSku {
  sku: string
  altSkus: string[]
  nameEn: string
  priceInrMin: number | null
  priceInrMax: number | null
  discontinued: boolean
  modelos99rpm: string[]
  urls: string[]
  lastSeenAt: string
}

interface SetCoverResult {
  generatedAt: string
  totalSkus: number
  totalUrlsWithSkus: number
  coverUrlCount: number
  reductionFactor: number
  urls: { url: string; newSkus: number; totalSkus: number }[]
}

// ── HTTP + cookie del bot-gate de 99rpm ──────────────────────────────────────
let COOKIE = ''
let primePromise: Promise<void> | null = null

async function primeCookie(force = false): Promise<void> {
  if (primePromise && !force) return primePromise
  primePromise = (async () => {
    const res = await fetch(`${BASE}/bajaj/parts.html`, { headers: { 'User-Agent': UA } })
    const sc = (res.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ?? []
    const parsed = sc.map((c) => c.split(';')[0]).filter(Boolean).join('; ')
    if (parsed) COOKIE = parsed
    await res.text()
    process.stderr.write(`[cookie primada: ${COOKIE ? COOKIE.split('; ').length + ' cookie(s)' : 'NINGUNA'}]\n`)
  })()
  try {
    await primePromise
  } finally {
    primePromise = null
  }
}

async function fetchHtml(
  url: string,
  delayMs: number,
  opts: { tries?: number; useCookie?: boolean } = {},
): Promise<{ html: string; status: number; finalUrl: string }> {
  const tries = opts.tries ?? 4
  let useCookie = opts.useCookie ?? false
  for (let attempt = 1; attempt <= tries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': UA, ...(useCookie && COOKIE ? { Cookie: COOKIE } : {}) },
        redirect: 'follow',
      })
      const finalUrl = res.url || url
      if (res.status === 404) return { html: '', status: 404, finalUrl }
      if (finalUrl.includes('/gate.php') || res.status === 429 || res.status === 503) {
        if (attempt < tries) {
          await sleep(delayMs * attempt * 3)
          if (finalUrl.includes('/gate.php')) {
            useCookie = true
            await primeCookie(true)
          }
          continue
        }
        throw new Error(`HTTP ${res.status} (${finalUrl})`)
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const html = await res.text()
      if (html.includes('/gate.php') && !html.includes('product-name') && !html.includes('Product.Bundle')) {
        if (attempt < tries) {
          await sleep(delayMs * attempt * 3)
          useCookie = true
          await primeCookie(true)
          continue
        }
        throw new Error('Bloqueado por gate.php')
      }
      return { html, status: res.status, finalUrl }
    } catch (err) {
      if (attempt === tries) throw err
      await sleep(delayMs * attempt * 2)
    }
  }
  return { html: '', status: 0, finalUrl: url }
}

// ── Parsers HTML / Magento Bundle ────────────────────────────────────────────
function parseVehicleModels(html: string, listing: string): DiscoveredModel[] {
  const re = /href="[^"]*bajaj_vehicle_type=(\d+)[^"]*"[^>]*>([\s\S]*?)<\/a>/g
  const byId = new Map<number, DiscoveredModel>()
  let m: RegExpExecArray | null
  while ((m = re.exec(html))) {
    const id = Number(m[1])
    if (byId.has(id)) continue
    const rawText = clean(m[2].replace(/<[^>]+>/g, ' '))
    const cntMatch = rawText.match(/\((\d+)\)\s*$/)
    const expectedCount = cntMatch ? Number(cntMatch[1]) : 0
    const name = rawText.replace(/\s*\(\d+\)\s*$/, '').trim()
    if (name) byId.set(id, { id, name, listing, expectedCount })
  }
  return [...byId.values()]
}

function productLinks(html: string): string[] {
  const re = /class="product-name"><a href="(https:\/\/www\.99rpm\.com\/bajaj\/[a-z0-9-]+\.html)"/g
  const out = new Set<string>()
  let m: RegExpExecArray | null
  while ((m = re.exec(html))) out.add(m[1])
  return [...out]
}

function extractBundle(html: string): Record<string, unknown> | null {
  const marker = 'new Product.Bundle('
  const i = html.indexOf(marker)
  if (i < 0) return null
  let j = html.indexOf('{', i)
  if (j < 0) return null
  const start = j
  let depth = 0
  let inStr = false
  let esc = false
  for (; j < html.length; j++) {
    const c = html[j]
    if (inStr) {
      if (esc) esc = false
      else if (c === '\\') esc = true
      else if (c === '"') inStr = false
    } else if (c === '"') {
      inStr = true
    } else if (c === '{') {
      depth++
    } else if (c === '}' && --depth === 0) {
      try {
        return JSON.parse(html.slice(start, j + 1)) as Record<string, unknown>
      } catch {
        return null
      }
    }
  }
  return null
}

function meta(html: string, prop: string): string | undefined {
  const m = html.match(new RegExp(`<meta property="${prop}" content="([^"]*)"`, 'i'))
  return m?.[1]
}

function discontinuedSelections(html: string): Set<string> {
  const out = new Set<string>()
  const re = /bundle-option-\d+-(\d+)"[^>]*>([\s\S]{0,600}?)<\/label>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(html))) {
    if (/Discontinued|Supply-Disruption|\bNLS\b/i.test(m[2])) out.add(m[1])
  }
  return out
}

function parseBundleParts(bundle: Record<string, unknown>, nls: Set<string>): BundlePart[] {
  const parts: BundlePart[] = []
  const options = (bundle.options ?? {}) as Record<string, { position?: number; selections?: Record<string, { name?: string; price?: number; qty?: number }> }>
  const opts = Object.values(options).sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
  for (const opt of opts) {
    for (const [selId, sel] of Object.entries(opt.selections ?? {})) {
      const raw = String(sel.name ?? '')
      const toks = raw.split('|').map((t) => t.trim()).filter(Boolean)
      const skus = [...new Set(toks.filter(isSku).map((s) => s.trim().toUpperCase()))]
      if (skus.length === 0) continue
      const nameToks = toks.filter((t) => !isSku(t))
      parts.push({
        sku: skus[0],
        altSkus: skus.slice(1),
        name: clean(nameToks.join(' | ')) || clean(raw),
        priceInr: Math.round(Number(sel.price ?? 0)),
        qty: Number(sel.qty ?? 1),
        discontinued: nls.has(selId),
      })
    }
  }
  return parts
}

function slugOf(url: string): string {
  return url.replace(/.*\/bajaj\//, '').replace(/\.html$/, '')
}

// ── Fase 1: Descubrimiento de modelos y URLs únicas ──────────────────────────
async function loadManifest(): Promise<Manifest | null> {
  if (!existsSync(MANIFEST_PATH)) return null
  return JSON.parse(await readFile(MANIFEST_PATH, 'utf8')) as Manifest
}

async function saveManifest(manifest: Manifest): Promise<void> {
  manifest.updatedAt = new Date().toISOString()
  await writeFile(MANIFEST_PATH, JSON.stringify(manifest, null, 2))
}

async function runDiscovery(opts: {
  listings: string[]
  rediscover: boolean
  limitModels: number
  maxPages: number
  delayMs: number
}): Promise<Manifest> {
  let manifest = opts.rediscover ? null : await loadManifest()

  if (!manifest) {
    process.stderr.write('\n=== FASE 1: Descubriendo modelos y listados en 99rpm ===\n')
    const models: DiscoveredModel[] = []
    for (const listing of opts.listings) {
      const { html } = await fetchHtml(`${BASE}/bajaj/${listing}`, opts.delayMs, { useCookie: true })
      const found = parseVehicleModels(html, listing)
      process.stderr.write(`  ${listing}: ${found.length} modelos encontrados\n`)
      models.push(...found)
      await sleep(opts.delayMs)
    }
    manifest = {
      version: 1,
      updatedAt: new Date().toISOString(),
      listings: opts.listings,
      models,
      doneKeys: [],
      urls: {},
    }
    await saveManifest(manifest)
  } else {
    process.stderr.write(`\n=== FASE 1: Retomando manifest.json (${manifest.doneKeys.length}/${manifest.models.length} listados completados, ${Object.keys(manifest.urls).length} URLs únicas) ===\n`)
  }

  const doneSet = new Set(manifest.doneKeys)
  const pending = manifest.models
    .filter((m) => !doneSet.has(`${m.listing}:${m.id}`))
    .slice(0, opts.limitModels)

  if (pending.length === 0) {
    process.stderr.write(`  ✓ Descubrimiento completo: ${Object.keys(manifest.urls).length} URLs únicas.\n`)
    return manifest
  }

  let processed = 0
  for (const model of pending) {
    const key = `${model.listing}:${model.id}`
    const foundUrls = new Set<string>()
    for (let p = 1; p <= opts.maxPages; p++) {
      const pageUrl = `${BASE}/bajaj/${model.listing}?bajaj_vehicle_type=${model.id}${p > 1 ? `&p=${p}` : ''}`
      let { html } = await fetchHtml(pageUrl, opts.delayMs, { useCookie: true })
      let links = productLinks(html)
      // Si la pág. 1 devuelve 0 links pero el filtro declara productos, re-primar cookie una vez.
      if (p === 1 && links.length === 0 && model.expectedCount > 0) {
        await primeCookie(true)
        await sleep(opts.delayMs)
        html = (await fetchHtml(pageUrl, opts.delayMs, { useCookie: true })).html
        links = productLinks(html)
      }
      await sleep(opts.delayMs)
      const before = foundUrls.size
      for (const l of links) foundUrls.add(l)
      if (links.length === 0 || foundUrls.size === before) break
    }

    for (const u of foundUrls) {
      if (!manifest.urls[u]) manifest.urls[u] = { modelos: [], listings: [] }
      if (!manifest.urls[u].modelos.includes(model.name)) manifest.urls[u].modelos.push(model.name)
      if (!manifest.urls[u].listings.includes(model.listing)) manifest.urls[u].listings.push(model.listing)
    }

    doneSet.add(key)
    manifest.doneKeys = [...doneSet]
    processed++
    process.stderr.write(
      `  [${manifest.doneKeys.length}/${manifest.models.length}] ${model.listing} · ${model.name} → ${foundUrls.size} URLs (esperadas ${model.expectedCount}) · acumulado únicas: ${Object.keys(manifest.urls).length}\n`,
    )
    if (processed % 5 === 0) await saveManifest(manifest)
  }

  await saveManifest(manifest)
  process.stderr.write(`✓ Fase 1 lista: ${Object.keys(manifest.urls).length} URLs únicas descubiertas.\n`)
  return manifest
}

// ── Fase 2: Descarga incremental/reanudable de bundles ───────────────────────
async function loadLatestBundles(): Promise<Map<string, BundleRecord>> {
  const map = new Map<string, BundleRecord>()
  if (!existsSync(BUNDLES_PATH)) return map
  const text = await readFile(BUNDLES_PATH, 'utf8')
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const rec = JSON.parse(trimmed) as BundleRecord
      if (rec.url) map.set(rec.url, rec)
    } catch {
      // Ignora última línea corrupta si hubo corte brusco de energía
    }
  }
  return map
}

async function scrapeOneBundle(url: string, delayMs: number): Promise<BundleRecord> {
  const fetchedAt = new Date().toISOString()
  const slug = slugOf(url)
  try {
    const { html, status } = await fetchHtml(url, delayMs)
    if (!html) {
      return { url, slug, title: '', fetchedAt, status: status === 404 ? 'no-bundle' : 'error', error: `HTTP ${status}`, parts: [] }
    }
    const bundle = extractBundle(html)
    if (!bundle) {
      return { url, slug, title: clean(meta(html, 'og:title') ?? ''), fetchedAt, status: 'no-bundle', parts: [] }
    }
    const title = clean(meta(html, 'og:title') ?? html.match(/<h1[^>]*>([^<]+)<\/h1>/)?.[1] ?? slug)
    const parts = parseBundleParts(bundle, discontinuedSelections(html))
    return { url, slug, title, fetchedAt, status: 'ok', parts }
  } catch (err) {
    return {
      url,
      slug,
      title: '',
      fetchedAt,
      status: 'error',
      error: err instanceof Error ? err.message : String(err),
      parts: [],
    }
  }
}

async function runScrape(
  targetUrls: string[],
  opts: { concurrency: number; delayMs: number; forceRefetch: boolean; retryErrors: boolean; limitUrls: number },
): Promise<Map<string, BundleRecord>> {
  const existing = await loadLatestBundles()
  let queue: string[]
  if (opts.forceRefetch) {
    queue = [...targetUrls]
  } else {
    queue = targetUrls.filter((u) => {
      const prev = existing.get(u)
      if (!prev) return true
      if (prev.status === 'error') return opts.retryErrors
      return false
    })
  }

  if (queue.length > opts.limitUrls) queue = queue.slice(0, opts.limitUrls)

  process.stderr.write(
    `\n=== FASE 2: Descargando bundles (${queue.length} pendientes de ${targetUrls.length} totales · ya guardados: ${existing.size}) ===\n`,
  )
  if (queue.length === 0) return existing

  let next = 0
  let done = 0
  let okCount = 0
  let noBundleCount = 0
  let errCount = 0
  const t0 = Date.now()
  let writeChain = Promise.resolve()

  const persist = (rec: BundleRecord) => {
    const line = JSON.stringify(rec) + '\n'
    writeChain = writeChain.then(() => appendFile(BUNDLES_PATH, line, 'utf8'))
    return writeChain
  }

  const worker = async () => {
    while (next < queue.length) {
      const i = next++
      const url = queue[i]
      const rec = await scrapeOneBundle(url, opts.delayMs)
      existing.set(url, rec)
      await persist(rec)

      done++
      if (rec.status === 'ok') okCount++
      else if (rec.status === 'no-bundle') noBundleCount++
      else errCount++

      if (done % 25 === 0 || done === queue.length) {
        const elapsedSec = Math.max(1, (Date.now() - t0) / 1000)
        const rate = done / elapsedSec
        const etaMin = ((queue.length - done) / rate / 60).toFixed(1)
        const pct = ((done / queue.length) * 100).toFixed(1)
        process.stderr.write(
          `  [${done}/${queue.length} · ${pct}%] ok=${okCount} sinBundle=${noBundleCount} err=${errCount} · ${rate.toFixed(1)} url/s · ETA ~${etaMin} min\n`,
        )
      }
      await sleep(opts.delayMs)
    }
  }

  await Promise.all(Array.from({ length: opts.concurrency }, worker))
  await writeChain
  process.stderr.write(`✓ Fase 2 terminada: ${okCount} ok · ${noBundleCount} sin bundle · ${errCount} errores.\n`)
  return existing
}

// ── Fase 3: Consolidación por SKU único + Greedy Set Cover + PostgreSQL ──────
function consolidateAndSetCover(
  manifest: Manifest | null,
  bundles: Map<string, BundleRecord>,
): { rows: ConsolidatedSku[]; setCover: SetCoverResult } {
  const bySku = new Map<string, {
    altSkus: Set<string>
    nameEn: string
    priceInrMin: number | null
    priceInrMax: number | null
    discontinued: boolean
    modelos: Set<string>
    urls: Set<string>
    lastSeenAt: string
  }>()

  const skusByUrl = new Map<string, Set<string>>()

  for (const rec of bundles.values()) {
    if (rec.status !== 'ok') continue
    const modelosDeUrl = manifest?.urls[rec.url]?.modelos ?? []
    let urlSet = skusByUrl.get(rec.url)
    for (const part of rec.parts) {
      const sku = part.sku.trim().toUpperCase()
      if (!sku) continue

      if (!urlSet) {
        urlSet = new Set<string>()
        skusByUrl.set(rec.url, urlSet)
      }
      urlSet.add(sku)

      let entry = bySku.get(sku)
      if (!entry) {
        entry = {
          altSkus: new Set<string>(),
          nameEn: part.name,
          priceInrMin: null,
          priceInrMax: null,
          discontinued: false,
          modelos: new Set<string>(),
          urls: new Set<string>(),
          lastSeenAt: rec.fetchedAt,
        }
        bySku.set(sku, entry)
      }

      for (const alt of part.altSkus) {
        const cleanAlt = alt.trim().toUpperCase()
        if (cleanAlt && cleanAlt !== sku) entry.altSkus.add(cleanAlt)
      }
      if (part.name && part.name.length > entry.nameEn.length) entry.nameEn = part.name
      if (Number.isFinite(part.priceInr) && part.priceInr > 0) {
        entry.priceInrMin = entry.priceInrMin == null ? part.priceInr : Math.min(entry.priceInrMin, part.priceInr)
        entry.priceInrMax = entry.priceInrMax == null ? part.priceInr : Math.max(entry.priceInrMax, part.priceInr)
      }
      if (part.discontinued) entry.discontinued = true
      for (const m of modelosDeUrl) entry.modelos.add(m)
      entry.urls.add(rec.url)
      if (rec.fetchedAt > entry.lastSeenAt) entry.lastSeenAt = rec.fetchedAt
    }
  }

  // Greedy Set Cover: elige iterativamente la URL que cubre más SKUs aún no cubiertos.
  const uncovered = new Set<string>(bySku.keys())
  const candidates = new Map<string, Set<string>>()
  for (const [url, skus] of skusByUrl) {
    if (skus.size > 0) candidates.set(url, new Set(skus))
  }

  const coverUrls: { url: string; newSkus: number; totalSkus: number }[] = []
  while (uncovered.size > 0 && candidates.size > 0) {
    let bestUrl = ''
    let bestGain = 0
    for (const [url, rem] of candidates) {
      if (rem.size > bestGain) {
        bestGain = rem.size
        bestUrl = url
      }
    }
    if (!bestUrl || bestGain === 0) break

    const picked = candidates.get(bestUrl)!
    candidates.delete(bestUrl)
    coverUrls.push({
      url: bestUrl,
      newSkus: picked.size,
      totalSkus: skusByUrl.get(bestUrl)!.size,
    })

    for (const sku of picked) uncovered.delete(sku)
    // Actualiza el tamaño efectivo del resto de URLs solo en las que comparten esos SKUs.
    for (const sku of picked) {
      const relatedUrls = bySku.get(sku)?.urls
      if (!relatedUrls) continue
      for (const relUrl of relatedUrls) {
        const rem = candidates.get(relUrl)
        if (!rem) continue
        rem.delete(sku)
        if (rem.size === 0) candidates.delete(relUrl)
      }
    }
  }

  const totalUrlsWithSkus = skusByUrl.size
  const coverUrlCount = coverUrls.length
  const reductionFactor = coverUrlCount > 0 ? Number((totalUrlsWithSkus / coverUrlCount).toFixed(2)) : 0

  const rows: ConsolidatedSku[] = [...bySku.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([sku, e]) => ({
      sku,
      altSkus: [...e.altSkus].sort(),
      nameEn: e.nameEn || sku,
      priceInrMin: e.priceInrMin,
      priceInrMax: e.priceInrMax,
      discontinued: e.discontinued,
      modelos99rpm: [...e.modelos].sort(),
      urls: [...e.urls].sort(),
      lastSeenAt: e.lastSeenAt,
    }))

  return {
    rows,
    setCover: {
      generatedAt: new Date().toISOString(),
      totalSkus: rows.length,
      totalUrlsWithSkus,
      coverUrlCount,
      reductionFactor,
      urls: coverUrls,
    },
  }
}

function dbConnectionUrl(): string {
  const raw = process.env.DIRECT_URL || process.env.DATABASE_URL
  if (!raw) throw new Error('Falta DIRECT_URL o DATABASE_URL en el entorno.')
  const u = new URL(raw)
  u.searchParams.delete('schema')
  return u.toString()
}

async function upsertIndice99rpm(rows: ConsolidatedSku[]): Promise<number> {
  if (rows.length === 0) return 0
  const client = new Client({ connectionString: dbConnectionUrl() })
  await client.connect()
  try {
    const CHUNK = 500
    let total = 0
    for (let i = 0; i < rows.length; i += CHUNK) {
      const batch = rows.slice(i, i + CHUNK)
      const values: unknown[] = []
      const placeholders: string[] = []
      batch.forEach((r, idx) => {
        const base = idx * 9
        placeholders.push(
          `($${base + 1}, $${base + 2}::text[], $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}::text[], $${base + 8}::text[], $${base + 9}::timestamp)`,
        )
        values.push(
          r.sku,
          r.altSkus,
          r.nameEn,
          r.priceInrMin,
          r.priceInrMax,
          r.discontinued,
          r.modelos99rpm,
          r.urls,
          r.lastSeenAt,
        )
      })
      const sql = `
        INSERT INTO "Indice99rpm" (
          "sku", "altSkus", "nameEn", "priceInrMin", "priceInrMax",
          "discontinued", "modelos99rpm", "urls", "lastSeenAt"
        )
        VALUES ${placeholders.join(',\n')}
        ON CONFLICT ("sku") DO UPDATE SET
          "altSkus"      = EXCLUDED."altSkus",
          "nameEn"       = EXCLUDED."nameEn",
          "priceInrMin"  = COALESCE(EXCLUDED."priceInrMin", "Indice99rpm"."priceInrMin"),
          "priceInrMax"  = COALESCE(EXCLUDED."priceInrMax", "Indice99rpm"."priceInrMax"),
          "discontinued" = EXCLUDED."discontinued",
          "modelos99rpm" = EXCLUDED."modelos99rpm",
          "urls"         = EXCLUDED."urls",
          "lastSeenAt"   = EXCLUDED."lastSeenAt"
      `
      await client.query(sql, values)
      total += batch.length
    }
    return total
  } finally {
    await client.end()
  }
}

// ── CLI ──────────────────────────────────────────────────────────────────────
async function main() {
  const args = process.argv.slice(2)
  const flag = (n: string) => args.includes(`--${n}`)
  const numArg = (n: string, def: number) => {
    const raw = args.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3)
    return raw != null ? Number(raw) : def
  }

  const discoverOnly = flag('discover-only')
  const scrapeOnly = flag('scrape-only')
  const syncDbOnly = flag('sync-db')
  const refreshSetCover = flag('refresh-set-cover')
  const rediscover = flag('rediscover')
  const retryErrors = !flag('no-retry-errors')
  const concurrency = Math.max(1, numArg('concurrency', 10))
  const delayMs = Math.max(50, numArg('delay', 100))
  const limitModels = numArg('limit-models', Infinity)
  const limitUrls = numArg('limit-urls', Infinity)
  const maxPages = numArg('max-pages', 50)

  await mkdir(OUT_DIR, { recursive: true })

  let manifest = await loadManifest()

  if (refreshSetCover) {
    if (!existsSync(SET_COVER_PATH)) {
      throw new Error(`No existe ${SET_COVER_PATH}. Corre primero el scrape completo para generar el set cover.`)
    }
    const sc = JSON.parse(await readFile(SET_COVER_PATH, 'utf8')) as SetCoverResult
    await primeCookie()
    const coverTarget = sc.urls.map((u) => u.url)
    process.stderr.write(`Modo --refresh-set-cover: refrescando ${coverTarget.length} URLs (en vez de ${sc.totalUrlsWithSkus}).\n`)
    const bundles = await runScrape(coverTarget, {
      concurrency,
      delayMs,
      forceRefetch: true,
      retryErrors: true,
      limitUrls,
    })
    const { rows, setCover } = consolidateAndSetCover(manifest, bundles)
    await writeFile(SET_COVER_PATH, JSON.stringify(setCover, null, 2))
    const upserted = await upsertIndice99rpm(rows)
    process.stderr.write(`\n✓ Refresh completo: ${upserted} SKUs actualizados en Indice99rpm.\n`)
    return
  }

  const runAll = !discoverOnly && !scrapeOnly && !syncDbOnly

  if (runAll || discoverOnly) {
    await primeCookie()
    manifest = await runDiscovery({
      listings: DEFAULT_LISTINGS,
      rediscover,
      limitModels,
      maxPages,
      delayMs,
    })
    if (discoverOnly) return
  }

  let bundles: Map<string, BundleRecord>
  if (runAll || scrapeOnly) {
    if (!manifest) throw new Error(`No existe ${MANIFEST_PATH}. Corre primero sin --scrape-only o con --discover-only.`)
    if (!COOKIE) await primeCookie()
    const targetUrls = Object.keys(manifest.urls).sort()
    bundles = await runScrape(targetUrls, {
      concurrency,
      delayMs,
      forceRefetch: false,
      retryErrors,
      limitUrls,
    })
    if (scrapeOnly) return
  } else {
    bundles = await loadLatestBundles()
  }

  process.stderr.write('\n=== FASE 3: Consolidando por SKU único + Greedy Set Cover + PostgreSQL ===\n')
  const { rows, setCover } = consolidateAndSetCover(manifest, bundles)
  await writeFile(SET_COVER_PATH, JSON.stringify(setCover, null, 2))

  const conPrecio = rows.filter((r) => r.priceInrMin != null && r.priceInrMin > 0).length
  const descontinuados = rows.filter((r) => r.discontinued).length
  const conAlt = rows.filter((r) => r.altSkus.length > 0).length
  const multiModelo = rows.filter((r) => r.modelos99rpm.length > 1).length

  const upserted = await upsertIndice99rpm(rows)

  const summary = {
    generatedAt: new Date().toISOString(),
    manifestModels: manifest?.models.length ?? 0,
    manifestUniqueUrls: manifest ? Object.keys(manifest.urls).length : 0,
    bundlesScrapedTotal: bundles.size,
    bundlesOk: [...bundles.values()].filter((b) => b.status === 'ok').length,
    bundlesNoBundle: [...bundles.values()].filter((b) => b.status === 'no-bundle').length,
    bundlesError: [...bundles.values()].filter((b) => b.status === 'error').length,
    uniqueSkus: rows.length,
    withPriceInr: conPrecio,
    discontinuedSkus: descontinuados,
    withAltSkus: conAlt,
    crossModelSkus: multiModelo,
    setCover: {
      totalUrlsWithSkus: setCover.totalUrlsWithSkus,
      coverUrlCount: setCover.coverUrlCount,
      reductionFactor: setCover.reductionFactor,
    },
    upsertedToDb: upserted,
  }
  await writeFile(SUMMARY_PATH, JSON.stringify(summary, null, 2))

  console.log(JSON.stringify(summary, null, 2))
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
