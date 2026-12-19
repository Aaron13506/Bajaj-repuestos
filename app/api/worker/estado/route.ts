import { NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { consultarColaFacebook } from '@/lib/facebook-cola'
import type { EstadoColaFbDTO } from '@/lib/facebook-worker'

export async function GET() {
  const cola = await consultarColaFacebook(db, { modo: 'all', limite: 1 })
  const payload: EstadoColaFbDTO = {
    ok: true,
    canal: 'facebook',
    escalonPct: cola.escalonPct,
    resumen: cola.resumen,
    totalPendientes: cola.totalPendientes,
  }
  return NextResponse.json(payload, { headers: { 'Cache-Control': 'no-store' } })
}
