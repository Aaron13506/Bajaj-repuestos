import { cookies } from 'next/headers'
import { NextRequest, NextResponse } from 'next/server'
import { generarOAuthPkce, mlConfigEnv, urlAutorizacionMl } from '@/lib/mercadolibre'

const COOKIE_OAUTH = 'ml_oauth_state'

function originPublico(request: NextRequest): string {
  const appUrl = process.env.APP_URL?.trim().replace(/\/+$/, '')
  if (appUrl) return appUrl
  const proto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim()
  const host = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim()
  if (proto && host) return `${proto}://${host}`
  return request.nextUrl.origin
}

export async function GET(request: NextRequest) {
  const origin = originPublico(request)
  const cfg = mlConfigEnv()
  if (!cfg) {
    const dest = new URL('/config', origin)
    dest.searchParams.set(
      'ml_error',
      'Faltan variables ML_CLIENT_ID, ML_CLIENT_SECRET o ML_REDIRECT_URI (o APP_URL) en el servidor.',
    )
    return NextResponse.redirect(dest)
  }

  const { state, codeVerifier, codeChallenge } = generarOAuthPkce()
  const cookieStore = await cookies()
  cookieStore.set(COOKIE_OAUTH, JSON.stringify({ state, codeVerifier }), {
    httpOnly: true,
    sameSite: 'lax',
    secure: origin.startsWith('https://'),
    path: '/api/ml/callback',
    maxAge: 600,
  })

  return NextResponse.redirect(urlAutorizacionMl(cfg, state, codeChallenge))
}
