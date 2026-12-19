import crypto from 'node:crypto'
import { cookies } from 'next/headers'
import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { guardarCredencialMl, intercambiarCodigoMl, obtenerUsuarioMl } from '@/lib/mercadolibre'

const COOKIE_OAUTH = 'ml_oauth_state'

function originPublico(request: NextRequest): string {
  const appUrl = process.env.APP_URL?.trim().replace(/\/+$/, '')
  if (appUrl) return appUrl
  const proto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim()
  const host = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim()
  if (proto && host) return `${proto}://${host}`
  return request.nextUrl.origin
}

function redirectError(origin: string, mensaje: string): NextResponse {
  const dest = new URL('/config', origin)
  dest.searchParams.set('ml_error', mensaje.slice(0, 260))
  return NextResponse.redirect(dest)
}

function stateCoincide(a: string, b: string): boolean {
  const ha = crypto.createHash('sha256').update(a).digest()
  const hb = crypto.createHash('sha256').update(b).digest()
  return crypto.timingSafeEqual(ha, hb)
}

export async function GET(request: NextRequest) {
  const origin = originPublico(request)
  const sp = request.nextUrl.searchParams
  const cookieStore = await cookies()
  const rawCookie = cookieStore.get(COOKIE_OAUTH)?.value
  cookieStore.delete({ name: COOKIE_OAUTH, path: '/api/ml/callback' })

  const oauthError = sp.get('error')
  if (oauthError) {
    const desc = sp.get('error_description') || oauthError
    return redirectError(origin, `MercadoLibre canceló o rechazó la autorización: ${desc}`)
  }

  const code = sp.get('code')?.trim()
  const state = sp.get('state')?.trim()
  if (!code || !state) {
    return redirectError(origin, 'Callback de MercadoLibre incompleto (falta code o state).')
  }

  if (!rawCookie) {
    return redirectError(origin, 'La sesión de autorización venció (cookie faltante). Probá conectar de nuevo.')
  }

  let guardado: { state?: string; codeVerifier?: string }
  try {
    guardado = JSON.parse(rawCookie) as { state?: string; codeVerifier?: string }
  } catch {
    return redirectError(origin, 'Cookie de autorización inválida. Probá conectar de nuevo.')
  }

  if (!guardado.state || !stateCoincide(state, guardado.state)) {
    return redirectError(origin, 'El parámetro state CSRF no coincide. Probá conectar de nuevo.')
  }

  try {
    const tok = await intercambiarCodigoMl(code, guardado.codeVerifier)
    let externalUserId = tok.user_id != null ? String(tok.user_id) : null
    let nickname = ''
    try {
      const user = await obtenerUsuarioMl(tok.access_token)
      externalUserId = String(user.id)
      nickname = user.nickname
    } catch {
      // Si /users/me falla temporalmente igual guardamos el token con user_id del OAuth.
    }

    await guardarCredencialMl(db, tok, externalUserId)

    const dest = new URL('/config', origin)
    dest.searchParams.set('ml', 'conectado')
    if (nickname) dest.searchParams.set('ml_user', nickname)
    return NextResponse.redirect(dest)
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'No se pudo completar el intercambio de token con MercadoLibre.'
    return redirectError(origin, msg)
  }
}
