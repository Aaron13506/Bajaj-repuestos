// ─────────────────────────────────────────────────────────────────────────────
// Cliente HTTP autenticado del worker local hacia Motokira (`/api/worker/*`)
// + carga de `.env` local y avisos `ntfy` en caso de corte de seguridad.
// ─────────────────────────────────────────────────────────────────────────────

import fs from 'node:fs'
import path from 'node:path'
import type {
  EstadoColaFbDTO,
  ModoWorkerFb,
  PendientesFbDTO,
  ResultadoWorkerFbInput,
} from '../../lib/facebook-worker'

/** Carga `.env` del repo si existe, sin pisar variables ya definidas en el entorno. */
export function cargarEnvLocal(): void {
  const envPath = path.resolve(process.cwd(), '.env')
  if (!fs.existsSync(envPath)) return
  const contenido = fs.readFileSync(envPath, 'utf8')
  for (const linea of contenido.split(/\r?\n/)) {
    const trimmed = linea.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq <= 0) continue
    const key = trimmed.slice(0, eq).trim()
    if (!key || process.env[key] !== undefined) continue
    let val = trimmed.slice(eq + 1).trim()
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1)
    }
    process.env[key] = val
  }
}

export interface ConfigClienteWorker {
  baseUrl: string
  token: string
}

export function leerConfigClienteWorker(): ConfigClienteWorker {
  cargarEnvLocal()
  const baseUrl = (
    process.env.WORKER_API_URL?.trim() ||
    process.env.APP_URL?.trim() ||
    'http://127.0.0.1:3000'
  ).replace(/\/+$/, '')

  const token = process.env.WORKER_API_TOKEN?.trim() || ''
  if (!token) {
    throw new Error(
      'Falta WORKER_API_TOKEN en .env (o en tu entorno). Generá uno con: openssl rand -hex 32',
    )
  }
  return { baseUrl, token }
}

async function pedirWorker<T>(
  cfg: ConfigClienteWorker,
  ruta: string,
  init: RequestInit = {},
): Promise<T> {
  const url = `${cfg.baseUrl}${ruta}`
  let res: Response
  try {
    res = await fetch(url, {
      ...init,
      redirect: 'manual',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        Accept: 'application/json',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init.headers ?? {}),
      },
      signal: AbortSignal.timeout(20_000),
    })
  } catch (err) {
    const cause = (err as { cause?: { code?: string; message?: string } })?.cause
    const detalle = cause?.code || cause?.message || (err instanceof Error ? err.message : String(err))
    throw new Error(
      `No se pudo conectar con ${cfg.baseUrl} (${detalle}). ` +
        (cfg.baseUrl.includes('127.0.0.1') || cfg.baseUrl.includes('localhost')
          ? '¿Está corriendo `pnpm dev` en otra terminal?'
          : 'Verificá tu conexión o WORKER_API_URL en .env.'),
    )
  }

  if (res.status >= 300 && res.status < 400) {
    const loc = res.headers.get('location') ?? ''
    throw new Error(
      `El servidor redirigió (${res.status} → ${loc}). ` +
        `Si apuntás a producción detrás de oauth2-proxy, agregá /api/worker/ a skip_auth_routes ` +
        `o conectá por túnel SSH (ssh -N -L 3001:127.0.0.1:3000 ubuntu@motokira y WORKER_API_URL=http://127.0.0.1:3001).`,
    )
  }

  const text = await res.text()
  let parsed: unknown = null
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {
    // puede ser HTML si hay proxy intermedio
  }

  if (!res.ok) {
    const msg =
      parsed && typeof parsed === 'object' && 'error' in parsed && typeof parsed.error === 'string'
        ? parsed.error
        : text.slice(0, 220) || `HTTP ${res.status}`
    throw new Error(`API worker ${ruta} respondió ${res.status}: ${msg}`)
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error(`Respuesta no-JSON de ${ruta}: ${text.slice(0, 160)}`)
  }
  return parsed as T
}

export async function obtenerEstadoColaFb(cfg: ConfigClienteWorker): Promise<EstadoColaFbDTO> {
  return pedirWorker<EstadoColaFbDTO>(cfg, '/api/worker/estado')
}

export async function obtenerPendientesFb(
  cfg: ConfigClienteWorker,
  opts: { modo: ModoWorkerFb; limite: number; solo?: number },
): Promise<PendientesFbDTO> {
  const params = new URLSearchParams({
    modo: opts.modo,
    limite: String(opts.limite),
  })
  if (opts.solo != null) params.set('solo', String(opts.solo))
  return pedirWorker<PendientesFbDTO>(cfg, `/api/worker/facebook/pendientes?${params.toString()}`)
}

export async function reportarResultadoFb(
  cfg: ConfigClienteWorker,
  productId: number,
  payload: ResultadoWorkerFbInput,
): Promise<{
  ok: boolean
  productId: number
  estadoExterno: string
  externalId: string | null
  externalUrl: string | null
}> {
  return pedirWorker(cfg, `/api/worker/facebook/${productId}/resultado`, {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

/** Envía una alerta push al teléfono (ntfy) si el worker se frena por captcha/checkpoint/error crítico. */
export async function avisarWorkerNtfy(titulo: string, mensaje: string, priority = 5): Promise<void> {
  const topic = process.env.NTFY_TOPIC?.trim()
  if (!topic) return
  try {
    await fetch('https://ntfy.sh/', {
      method: 'POST',
      body: JSON.stringify({ topic, title: titulo, message: mensaje, priority }),
      signal: AbortSignal.timeout(10_000),
    })
  } catch {
    // Mejor esfuerzo: no romper el cierre del worker por ntfy
  }
}
