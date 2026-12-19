// ─────────────────────────────────────────────────────────────────────────────
// Descarga temporal de fotos desde S3 para subirlas al <input type="file"> de
// Facebook Marketplace, con limpieza garantizada al terminar cada publicación.
// ─────────────────────────────────────────────────────────────────────────────

import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const MAX_FOTOS_FACEBOOK = 10

function extensionDesdeTipoOUrl(contentType: string | null, url: string): string {
  const ct = (contentType ?? '').toLowerCase()
  if (ct.includes('png')) return '.png'
  if (ct.includes('webp')) return '.webp'
  if (ct.includes('jpeg') || ct.includes('jpg')) return '.jpg'
  try {
    const ext = path.extname(new URL(url).pathname).toLowerCase()
    if (ext === '.jpg' || ext === '.jpeg' || ext === '.png' || ext === '.webp') return ext
  } catch {
    // fallback
  }
  return '.jpg'
}

export interface FotosDescargadas {
  rutas: string[]
  limpiar: () => Promise<void>
}

/** Descarga hasta 10 fotos desde S3 a una carpeta temporal aislada. */
export async function descargarFotosTemporales(
  productId: number,
  urls: string[],
): Promise<FotosDescargadas> {
  const seleccion = urls.slice(0, MAX_FOTOS_FACEBOOK)
  if (seleccion.length === 0) {
    throw new Error('La pieza no tiene fotos para subir a Facebook.')
  }

  const carpeta = path.join(
    os.tmpdir(),
    `motokira-fb-${productId}-${crypto.randomBytes(4).toString('hex')}`,
  )
  await fs.mkdir(carpeta, { recursive: true })

  const rutas: string[] = []
  const limpiar = async () => {
    try {
      await fs.rm(carpeta, { recursive: true, force: true })
    } catch {
      // ignorar fallo de limpieza
    }
  }

  try {
    for (let i = 0; i < seleccion.length; i++) {
      const url = seleccion[i]
      const res = await fetch(url, { signal: AbortSignal.timeout(25_000) })
      if (!res.ok) {
        throw new Error(`No se pudo descargar foto #${i + 1} (${res.status}): ${url}`)
      }
      const ct = res.headers.get('content-type')
      if (ct && !ct.toLowerCase().startsWith('image/')) {
        throw new Error(`La foto #${i + 1} no es una imagen (${ct}): ${url}`)
      }
      const buf = Buffer.from(await res.arrayBuffer())
      if (buf.length === 0) {
        throw new Error(`La foto #${i + 1} vino vacía: ${url}`)
      }
      const ext = extensionDesdeTipoOUrl(ct, url)
      const archivo = path.join(carpeta, `foto-${String(i + 1).padStart(2, '0')}${ext}`)
      await fs.writeFile(archivo, buf)
      rutas.push(archivo)
    }
    return { rutas, limpiar }
  } catch (err) {
    await limpiar()
    throw err
  }
}
