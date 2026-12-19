import { revalidatePath } from 'next/cache'
import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { registrarResultadoWorkerFacebook } from '@/lib/facebook-cola'
import { validarResultadoWorkerFb } from '@/lib/facebook-worker'

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id: rawId } = await params
  const productId = Number.parseInt(rawId, 10)
  if (!Number.isFinite(productId) || productId <= 0 || String(productId) !== rawId) {
    return NextResponse.json(
      { ok: false, error: 'ID de pieza inválido.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    )
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Cuerpo JSON inválido.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    )
  }

  const valid = validarResultadoWorkerFb(body)
  if (!valid.ok) {
    return NextResponse.json(
      { ok: false, error: valid.error },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    )
  }

  const res = await registrarResultadoWorkerFacebook(db, productId, valid.data)
  if (!res.ok) {
    return NextResponse.json(
      { ok: false, error: res.error },
      { status: res.status, headers: { 'Cache-Control': 'no-store' } },
    )
  }

  revalidatePath('/publicaciones')
  revalidatePath(`/products/${productId}`)

  return NextResponse.json(res, { headers: { 'Cache-Control': 'no-store' } })
}
