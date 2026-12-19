// ─────────────────────────────────────────────────────────────────────────────
// Cliente oficial REST + OAuth 2.0 (con PKCE) para MercadoLibre Venezuela (MLV).
//
// Funciona tanto desde la app Next.js (usando `@/lib/db`) como desde scripts CLI
// (`scripts/ml-sync.ts`, `scripts/update-fx-rates.ts`) pasando su `PrismaClient`.
//
// Los tokens se persisten en `CredencialCanal` (`canal = 'mercadolibre'`).
// MercadoLibre rota el `refresh_token` en cada renovación, así que el refresh usa
// un candado en memoria para que dos llamadas concurrentes no se invaliden entre sí.
// ─────────────────────────────────────────────────────────────────────────────

import crypto from 'node:crypto'
import type { PrismaClient } from '@prisma/client'
import { ErrorDeNegocio } from './action-result'
import type { TipoPublicacionMl } from './canales-precio'
import {
  analizarComisionRealMl,
  esErrorTituloInmutableMl,
  formatearErrorMl,
  ML_SITE_ID,
  sanitizarTextoPlanoMl,
  type AnalisisComisionMl,
  type MlListingPriceItem,
  type PayloadActualizarItemMl,
  type PayloadCrearItemMl,
} from './mercadolibre-payload'

const ML_API_BASE = 'https://api.mercadolibre.com'
const ML_AUTH_BASE = 'https://auth.mercadolibre.com.ve/authorization'
const ML_CANAL = 'mercadolibre'
const MARGEN_REFRESH_MS = 10 * 60 * 1000 // refresca 10 min antes de expirar
const HTTP_TIMEOUT_MS = 20_000

export interface MlConfigEnv {
  clientId: string
  clientSecret: string
  redirectUri: string
  usePkce: boolean
}

export interface MlTokenResponse {
  access_token: string
  token_type: string
  expires_in: number
  scope?: string
  user_id?: number
  refresh_token?: string
}

export interface MlUsuario {
  id: number
  nickname: string
  site_id: string
  permalink?: string
}

export interface MlCategoriaPredicha {
  categoryId: string
  categoryName: string
  domainId: string
  domainName: string
}

export interface MlItemCreado {
  id: string
  permalink: string
  status: string
  category_id: string
}

export interface MlItemDetalle {
  id: string
  title: string
  price: number
  currency_id: string
  available_quantity: number
  sold_quantity: number
  status: string
  permalink: string
  category_id: string
  listing_type_id: string
}

export class MlApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {
    super(formatearErrorMl(status, body))
    this.name = 'MlApiError'
  }
}

/**
 * Lee las variables de entorno de MercadoLibre. Devuelve `null` si falta alguna.
 * Si `ML_REDIRECT_URI` está vacía, la deriva de `APP_URL` + `/api/ml/callback`.
 */
export function mlConfigEnv(): MlConfigEnv | null {
  const clientId = process.env.ML_CLIENT_ID?.trim() || ''
  const clientSecret = process.env.ML_CLIENT_SECRET?.trim() || ''
  const appUrl = process.env.APP_URL?.trim().replace(/\/+$/, '') || ''
  const redirectUri = process.env.ML_REDIRECT_URI?.trim() || (appUrl ? `${appUrl}/api/ml/callback` : '')
  if (!clientId || !clientSecret || !redirectUri) return null

  const pkceRaw = (process.env.ML_USE_PKCE ?? 'true').trim().toLowerCase()
  const usePkce = pkceRaw !== 'false' && pkceRaw !== '0' && pkceRaw !== 'no'
  return { clientId, clientSecret, redirectUri, usePkce }
}

export function mlEnvConfigurado(): boolean {
  return mlConfigEnv() != null
}

function base64Url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

/** Genera `state` CSRF y par PKCE S256 para iniciar el flujo OAuth 2.0. */
export function generarOAuthPkce(): { state: string; codeVerifier: string; codeChallenge: string } {
  const state = base64Url(crypto.randomBytes(24))
  const codeVerifier = base64Url(crypto.randomBytes(32))
  const codeChallenge = base64Url(crypto.createHash('sha256').update(codeVerifier).digest())
  return { state, codeVerifier, codeChallenge }
}

export function urlAutorizacionMl(cfg: MlConfigEnv, state: string, codeChallenge?: string): string {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    state,
  })
  if (cfg.usePkce && codeChallenge) {
    params.set('code_challenge', codeChallenge)
    params.set('code_challenge_method', 'S256')
  }
  return `${ML_AUTH_BASE}?${params.toString()}`
}

async function leerCuerpoJson(res: Response): Promise<unknown> {
  const text = await res.text()
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

async function postOAuthToken(params: URLSearchParams): Promise<MlTokenResponse> {
  const res = await fetch(`${ML_API_BASE}/oauth/token`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: params.toString(),
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  })
  const body = await leerCuerpoJson(res)
  if (!res.ok) throw new MlApiError(res.status, body)
  const tok = body as MlTokenResponse
  if (!tok?.access_token) throw new MlApiError(res.status, 'Respuesta OAuth sin access_token')
  return tok
}

export async function intercambiarCodigoMl(code: string, codeVerifier?: string): Promise<MlTokenResponse> {
  const cfg = mlConfigEnv()
  if (!cfg) throw new ErrorDeNegocio('Faltan ML_CLIENT_ID, ML_CLIENT_SECRET o ML_REDIRECT_URI en el servidor.')

  const params = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    code,
    redirect_uri: cfg.redirectUri,
  })
  if (cfg.usePkce && codeVerifier) {
    params.set('code_verifier', codeVerifier)
  }
  return postOAuthToken(params)
}

export async function refrescarTokenMl(refreshToken: string): Promise<MlTokenResponse> {
  const cfg = mlConfigEnv()
  if (!cfg) throw new ErrorDeNegocio('Faltan ML_CLIENT_ID, ML_CLIENT_SECRET o ML_REDIRECT_URI en el servidor.')

  const params = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    refresh_token: refreshToken,
  })
  return postOAuthToken(params)
}

export async function guardarCredencialMl(
  db: PrismaClient,
  tok: MlTokenResponse,
  externalUserId?: string | null,
): Promise<void> {
  const expiresAt = tok.expires_in > 0 ? new Date(Date.now() + tok.expires_in * 1000) : null
  const userId = externalUserId ?? (tok.user_id != null ? String(tok.user_id) : undefined)

  await db.credencialCanal.upsert({
    where: { canal: ML_CANAL },
    create: {
      canal: ML_CANAL,
      accessToken: tok.access_token,
      refreshToken: tok.refresh_token ?? null,
      expiresAt,
      externalUserId: userId ?? null,
    },
    update: {
      accessToken: tok.access_token,
      ...(tok.refresh_token ? { refreshToken: tok.refresh_token } : {}),
      expiresAt,
      ...(userId != null ? { externalUserId: userId } : {}),
    },
  })
}

export interface EstadoConexionMl {
  envConfigurado: boolean
  conectado: boolean
  externalUserId: string | null
  expiresAt: Date | null
  updatedAt: Date | null
  tieneRefreshToken: boolean
}

export async function estadoConexionMl(db: PrismaClient): Promise<EstadoConexionMl> {
  const cred = await db.credencialCanal.findUnique({ where: { canal: ML_CANAL } })
  return {
    envConfigurado: mlEnvConfigurado(),
    conectado: cred != null && Boolean(cred.accessToken),
    externalUserId: cred?.externalUserId ?? null,
    expiresAt: cred?.expiresAt ?? null,
    updatedAt: cred?.updatedAt ?? null,
    tieneRefreshToken: Boolean(cred?.refreshToken),
  }
}

export async function desconectarMl(db: PrismaClient): Promise<void> {
  await db.credencialCanal.deleteMany({ where: { canal: ML_CANAL } })
}

// Candado en memoria para coalescer refreshes simultáneos (ML rota el refresh_token al usarlo).
let refreshEnVuelo: Promise<string> | null = null

async function ejecutarRefresh(db: PrismaClient, refreshToken: string, userIdActual: string | null): Promise<string> {
  if (refreshEnVuelo) return refreshEnVuelo
  refreshEnVuelo = (async () => {
    try {
      const nuevo = await refrescarTokenMl(refreshToken)
      await guardarCredencialMl(db, nuevo, userIdActual)
      return nuevo.access_token
    } finally {
      refreshEnVuelo = null
    }
  })()
  return refreshEnVuelo
}

/**
 * Devuelve un `access_token` vigente para MercadoLibre, refrescando automáticamente si
 * vence en menos de 10 minutos (o si se pide `forzarRefresh`).
 */
export async function obtenerAccessTokenMl(db: PrismaClient, forzarRefresh = false): Promise<string> {
  const cred = await db.credencialCanal.findUnique({ where: { canal: ML_CANAL } })
  if (!cred?.accessToken) {
    throw new ErrorDeNegocio('MercadoLibre no está conectado. Conectá tu cuenta en /config.')
  }

  const porVencer = cred.expiresAt != null && cred.expiresAt.getTime() <= Date.now() + MARGEN_REFRESH_MS
  if (!forzarRefresh && !porVencer) {
    return cred.accessToken
  }

  if (!cred.refreshToken) {
    if (!forzarRefresh && cred.expiresAt && cred.expiresAt.getTime() > Date.now()) {
      return cred.accessToken
    }
    throw new ErrorDeNegocio('El token de MercadoLibre venció y no tiene refresh_token. Reconectá tu cuenta en /config.')
  }

  return ejecutarRefresh(db, cred.refreshToken, cred.externalUserId)
}

async function mlFetchRaw<T>(
  accessToken: string,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const res = await fetch(`${ML_API_BASE}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
      ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  })
  const parsed = await leerCuerpoJson(res)
  if (!res.ok) throw new MlApiError(res.status, parsed)
  return parsed as T
}

/** Ejecuta una llamada autenticada a ML con reintento único si responde 401 tras refrescar token. */
export async function mlRequest<T>(
  db: PrismaClient,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const token = await obtenerAccessTokenMl(db, false)
  try {
    return await mlFetchRaw<T>(token, path, init)
  } catch (err) {
    if (err instanceof MlApiError && err.status === 401) {
      const nuevoToken = await obtenerAccessTokenMl(db, true)
      return mlFetchRaw<T>(nuevoToken, path, init)
    }
    throw err
  }
}

export async function obtenerUsuarioMl(accessToken: string): Promise<MlUsuario> {
  return mlFetchRaw<MlUsuario>(accessToken, '/users/me')
}

/** Predice la categoría hoja MLV a partir del título del repuesto. */
export async function predecirCategoriaMlv(
  db: PrismaClient,
  titulo: string,
): Promise<MlCategoriaPredicha | null> {
  const q = titulo.trim()
  if (!q) return null
  const params = new URLSearchParams({ q, limit: '3' })
  const res = await mlRequest<Array<{
    category_id?: string
    category_name?: string
    domain_id?: string
    domain_name?: string
  }>>(db, `/sites/${ML_SITE_ID}/domain_discovery/search?${params.toString()}`)

  const first = Array.isArray(res) ? res.find(r => r?.category_id) : undefined
  if (!first?.category_id) return null
  return {
    categoryId: first.category_id,
    categoryName: first.category_name ?? '',
    domainId: first.domain_id ?? '',
    domainName: first.domain_name ?? '',
  }
}

/** Consulta la comisión real en MLV para una categoría/precio y la compara con el % esperado. */
export async function consultarComisionMlv(
  db: PrismaClient,
  categoryId: string,
  precioPublicado: number,
  tipoMl: TipoPublicacionMl,
  comisionEsperadaPct: number,
): Promise<AnalisisComisionMl | null> {
  const params = new URLSearchParams({
    price: precioPublicado.toFixed(2),
    category_id: categoryId,
  })
  const rows = await mlRequest<MlListingPriceItem[]>(
    db,
    `/sites/${ML_SITE_ID}/listing_prices?${params.toString()}`,
  )
  return analizarComisionRealMl(rows, tipoMl, comisionEsperadaPct, precioPublicado)
}

/** Publica un anuncio nuevo en MLV (`POST /items`) y luego carga su descripción en texto plano. */
export async function publicarItemMlv(
  db: PrismaClient,
  payload: PayloadCrearItemMl,
  descripcionTexto: string,
): Promise<{ item: MlItemCreado; avisoDescripcion: string | null }> {
  const item = await mlRequest<MlItemCreado>(db, '/items', {
    method: 'POST',
    body: payload,
  })

  let avisoDescripcion: string | null = null
  const textoLimpio = sanitizarTextoPlanoMl(descripcionTexto)
  if (textoLimpio) {
    try {
      await mlRequest(db, `/items/${encodeURIComponent(item.id)}/description`, {
        method: 'POST',
        body: { plain_text: textoLimpio },
      })
    } catch (err) {
      // Si ya existía descripción (400), intentamos PUT; si vuelve a fallar, no perdemos el item creado.
      try {
        await mlRequest(db, `/items/${encodeURIComponent(item.id)}/description`, {
          method: 'PUT',
          body: { plain_text: textoLimpio },
        })
      } catch (err2) {
        const msg = err2 instanceof Error ? err2.message : err instanceof Error ? err.message : 'Error al guardar descripción'
        avisoDescripcion = `Anuncio creado (${item.id}), pero falló la descripción: ${msg}`
      }
    }
  }

  return { item, avisoDescripcion }
}

/**
 * Actualiza un anuncio existente en MLV (`PUT /items/{id}`).
 * Si el título no es modificable porque ya tiene ventas, reintenta automáticamente sin `title`
 * para no bloquear actualizaciones críticas de precio o stock.
 */
export async function actualizarItemMlv(
  db: PrismaClient,
  externalId: string,
  payload: PayloadActualizarItemMl,
): Promise<{ item: MlItemDetalle | null; tituloOmitido: boolean }> {
  const keys = Object.keys(payload)
  if (keys.length === 0) return { item: null, tituloOmitido: false }

  try {
    const item = await mlRequest<MlItemDetalle>(db, `/items/${encodeURIComponent(externalId)}`, {
      method: 'PUT',
      body: payload,
    })
    return { item, tituloOmitido: false }
  } catch (err) {
    if (payload.title && err instanceof MlApiError && esErrorTituloInmutableMl(err.status, err.body)) {
      const sinTitulo: PayloadActualizarItemMl = { ...payload }
      delete sinTitulo.title
      if (Object.keys(sinTitulo).length === 0) {
        return { item: null, tituloOmitido: true }
      }
      const item = await mlRequest<MlItemDetalle>(db, `/items/${encodeURIComponent(externalId)}`, {
        method: 'PUT',
        body: sinTitulo,
      })
      return { item, tituloOmitido: true }
    }
    throw err
  }
}

export async function actualizarDescripcionMlv(
  db: PrismaClient,
  externalId: string,
  descripcionTexto: string,
): Promise<void> {
  const textoLimpio = sanitizarTextoPlanoMl(descripcionTexto)
  if (!textoLimpio) return
  try {
    await mlRequest(db, `/items/${encodeURIComponent(externalId)}/description`, {
      method: 'PUT',
      body: { plain_text: textoLimpio },
    })
  } catch (err) {
    if (err instanceof MlApiError && (err.status === 404 || err.status === 400)) {
      await mlRequest(db, `/items/${encodeURIComponent(externalId)}/description`, {
        method: 'POST',
        body: { plain_text: textoLimpio },
      })
      return
    }
    throw err
  }
}

export async function obtenerItemMlv(db: PrismaClient, externalId: string): Promise<MlItemDetalle> {
  return mlRequest<MlItemDetalle>(db, `/items/${encodeURIComponent(externalId)}`)
}
