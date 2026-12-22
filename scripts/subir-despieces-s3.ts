/**
 * Sube las láminas de despiece locales (`public/despieces/{n160,n250,originales}/`) al bucket
 * S3 público (`motokira-images/despieces/...`) de forma incremental.
 *
 *   pnpm despieces:s3              # sube solo archivos nuevos o que cambiaron de tamaño
 *   pnpm despieces:s3 --force      # re-sube todos aunque ya existan en S3 con igual tamaño
 *   pnpm despieces:s3 --dry        # lista qué se subiría sin tocar S3
 *   pnpm despieces:s3 --dir=ruta   # carpeta origen alternativa (default: public/despieces)
 *
 * Usa S3_BUCKET_NAME, S3_PUBLIC_BASE_URL, S3_REGION, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY
 * (ver lib/s3-publico.ts). Mantiene el patrón del bucket:
 *   - raíz:       diagramas 99rpm (*.jpg)
 *   - productos/: fotos sueltas de piezas
 *   - despieces/: láminas de manuales LATAM (n160/, n250/, originales/)
 */
import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { s3ClientConfig, s3PublicBase } from '../lib/s3-publico'

try { process.loadEnvFile() } catch {}

const MIME: Record<string, string> = {
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
}

async function listarArchivos(dir: string, relBase = ''): Promise<{ abs: string; rel: string; size: number }[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  const out: { abs: string; rel: string; size: number }[] = []
  for (const e of entries) {
    const abs = path.join(dir, e.name)
    const rel = relBase ? `${relBase}/${e.name}` : e.name
    if (e.isDirectory()) {
      out.push(...(await listarArchivos(abs, rel)))
    } else if (e.isFile()) {
      const ext = path.extname(e.name).toLowerCase()
      if (!MIME[ext]) continue
      const st = await stat(abs)
      out.push({ abs, rel, size: st.size })
    }
  }
  return out
}

async function main() {
  const args = process.argv.slice(2)
  const force = args.includes('--force')
  const dry = args.includes('--dry')
  const dirArg = args.find((a) => a.startsWith('--dir='))?.slice('--dir='.length)
  const concArg = args.find((a) => a.startsWith('--concurrency='))?.slice('--concurrency='.length)
  const concurrency = Math.max(1, concArg ? Number(concArg) : 12)

  const srcDir = path.resolve(process.cwd(), dirArg ?? path.join('public', 'despieces'))
  const bucket = process.env.S3_BUCKET_NAME?.trim()
  if (!bucket) throw new Error('Falta S3_BUCKET_NAME.')
  const base = s3PublicBase()

  const files = (await listarArchivos(srcDir)).sort((a, b) => a.rel.localeCompare(b.rel))
  const totalMb = (files.reduce((s, f) => s + f.size, 0) / 1024 / 1024).toFixed(2)
  console.log(`Origen: ${srcDir}`)
  console.log(`Destino: s3://${bucket}/despieces/ (${base}/despieces/...)`)
  console.log(`Archivos encontrados: ${files.length} (${totalMb} MB)${dry ? ' · MODO DRY' : force ? ' · FORCE' : ''}`)

  if (files.length === 0) return

  const s3 = new S3Client(s3ClientConfig())
  let next = 0
  let uploaded = 0
  let skipped = 0
  let failed = 0
  let bytesUploaded = 0
  const errors: string[] = []
  const t0 = Date.now()

  try {
    const worker = async () => {
      while (next < files.length) {
        const f = files[next++]
        const key = `despieces/${f.rel}`
        try {
          if (!force) {
            const head = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key })).catch(() => null)
            if (head && head.ContentLength === f.size) {
              skipped++
              continue
            }
          }
          if (dry) {
            uploaded++
            bytesUploaded += f.size
            continue
          }
          const body = await readFile(f.abs)
          const ext = path.extname(f.abs).toLowerCase()
          await s3.send(new PutObjectCommand({
            Bucket: bucket,
            Key: key,
            Body: body,
            ContentType: MIME[ext] ?? 'application/octet-stream',
            // 24h cache (no immutable): si mañana se redibuja una lámina con el mismo nombre,
            // se actualiza en S3 sin quedar pegada 1 año en caché.
            CacheControl: 'public, max-age=86400',
          }))
          uploaded++
          bytesUploaded += f.size
          const done = uploaded + skipped + failed
          if (done % 100 === 0 || done === files.length) {
            const sec = ((Date.now() - t0) / 1000).toFixed(1)
            console.log(`  [${done}/${files.length}] subidos=${uploaded} omitidos=${skipped} err=${failed} (${sec}s)`)
          }
        } catch (err) {
          failed++
          errors.push(`${key}: ${err instanceof Error ? err.message : String(err)}`)
        }
      }
    }

    await Promise.all(Array.from({ length: concurrency }, worker))
  } finally {
    s3.destroy()
  }

  const sec = ((Date.now() - t0) / 1000).toFixed(1)
  console.log(`\n✓ Listo en ${sec}s: ${uploaded} subidos (${(bytesUploaded / 1024 / 1024).toFixed(2)} MB) · ${skipped} ya iguales en S3 · ${failed} errores`)
  if (errors.length) {
    console.error('\nErrores:')
    for (const e of errors.slice(0, 20)) console.error('  ' + e)
    process.exitCode = 1
    return
  }

  if (!dry) {
    // Verificación pública de lectura sobre muestras representativas
    const samples = [
      'despieces/n160/carburada-red-painted.webp',
      'despieces/n250/n250-ug-red-painted.webp',
      'despieces/originales/orig-n250-ug-91.webp',
    ].filter((k) => files.some((f) => `despieces/${f.rel}` === k))
    for (const key of samples) {
      const url = `${base}/${key}`
      const res = await fetch(url, { method: 'HEAD' })
      console.log(`  HEAD ${res.status} ${res.headers.get('content-type')} → ${url}`)
      if (!res.ok) throw new Error(`Verificación pública falló (${res.status}) para ${url}`)
    }
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
