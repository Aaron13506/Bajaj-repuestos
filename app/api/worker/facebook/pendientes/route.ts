import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { consultarColaFacebook } from '@/lib/facebook-cola'
import { esModoWorkerFb, type ModoWorkerFb, type PendientesFbDTO } from '@/lib/facebook-worker'

export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams

  const modoRaw = sp.get('modo')?.trim() ?? 'all'
  if (!esModoWorkerFb(modoRaw)) {
    return NextResponse.json(
      { ok: false, error: 'Parámetro "modo" inválido (usá all, publish o sync).' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    )
  }
  const modo: ModoWorkerFb = modoRaw

  let limite = 10
  const limiteRaw = sp.get('limite')?.trim()
  if (limiteRaw) {
    const n = Number.parseInt(limiteRaw, 10)
    if (!Number.isFinite(n) || n < 1 || n > 50) {
      return NextResponse.json(
        { ok: false, error: 'Parámetro "limite" inválido (entero entre 1 y 50).' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } },
      )
    }
    limite = n
  }

  let soloProductId: number | undefined
  const soloRaw = sp.get('solo')?.trim()
  if (soloRaw) {
    const n = Number.parseInt(soloRaw, 10)
    if (!Number.isFinite(n) || n <= 0) {
      return NextResponse.json(
        { ok: false, error: 'Parámetro "solo" inválido (ID numérico de pieza).' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } },
      )
    }
    soloProductId = n
  }

  const cola = await consultarColaFacebook(db, { modo, limite, soloProductId })
  const payload: PendientesFbDTO = {
    ok: true,
    modo,
    escalonPct: cola.escalonPct,
    totalEnCola: cola.totalEnCola,
    tareas: cola.tareas,
  }
  return NextResponse.json(payload, { headers: { 'Cache-Control': 'no-store' } })
}
