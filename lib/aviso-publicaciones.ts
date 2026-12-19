// Aviso push vía ntfy (mismo patrón que lib/aviso-tracking.ts) cuando un cambio de brecha
// o de costos del catálogo deja publicaciones activas con precio desfasado.

export interface DesfasePublicaciones {
  escalonAntes: number | null
  escalonDespues: number | null
  pendientesMlPrecio: number
  pendientesFbPrecio: number
  pendientesPausar: number
  frenadoPorSalto?: boolean
  mlAutoActualizadas?: number
  mlAutoPausadas?: number
  mlAutoErrores?: number
}

/** Construye el payload de ntfy, o null si no hay nada relevante que avisar. */
export function avisoDesfasePublicaciones(d: DesfasePublicaciones, appUrl?: string) {
  const link = appUrl ? `${appUrl}/publicaciones?filtro=actualizar` : undefined

  if (d.frenadoPorSalto) {
    return {
      title: '⚠️ Brecha BCV con salto brusco — sync frenado',
      message: `El escalón pasó de ${d.escalonAntes ?? '?'}% a ${d.escalonDespues ?? '?'}%. Revisá /config y /publicaciones antes de actualizar canales.`,
      priority: 5,
      ...(link ? { click: link, actions: [{ action: 'view', label: 'Revisar publicaciones', url: link }] } : {}),
    }
  }

  const totalPendientes = d.pendientesMlPrecio + d.pendientesFbPrecio + d.pendientesPausar
  const mlAutoHechas = (d.mlAutoActualizadas ?? 0) + (d.mlAutoPausadas ?? 0)
  const mlAutoErrores = d.mlAutoErrores ?? 0
  if (totalPendientes === 0 && mlAutoHechas === 0 && mlAutoErrores === 0) return null

  const partes: string[] = []
  if (d.escalonAntes != null && d.escalonDespues != null && d.escalonAntes !== d.escalonDespues) {
    partes.push(`Escalón BCV: ${d.escalonAntes}% → ${d.escalonDespues}%`)
  } else if (d.escalonDespues != null) {
    partes.push(`Escalón BCV vigente: ${d.escalonDespues}%`)
  }
  if (mlAutoHechas > 0 || mlAutoErrores > 0) {
    const bits = [
      d.mlAutoActualizadas ? `${d.mlAutoActualizadas} actualizadas` : null,
      d.mlAutoPausadas ? `${d.mlAutoPausadas} pausadas` : null,
      mlAutoErrores ? `${mlAutoErrores} con error` : null,
    ].filter(Boolean)
    partes.push(`MercadoLibre auto-sync: ${bits.join(', ')}`)
  }
  if (d.pendientesMlPrecio > 0) partes.push(`MercadoLibre: ${d.pendientesMlPrecio} por actualizar precio`)
  if (d.pendientesFbPrecio > 0) partes.push(`Facebook: ${d.pendientesFbPrecio} por actualizar precio (pnpm fb sync)`)
  if (d.pendientesPausar > 0) partes.push(`Sin stock: ${d.pendientesPausar} por pausar`)

  const titulo = totalPendientes > 0
    ? `📣 Precios por actualizar (${totalPendientes})`
    : mlAutoErrores > 0
      ? `⚠️ MercadoLibre auto-sync con ${mlAutoErrores} error(es)`
      : `✅ MercadoLibre actualizado automáticamente (${mlAutoHechas})`

  return {
    title: titulo,
    message: partes.join('\n'),
    priority: totalPendientes > 0 || mlAutoErrores > 0 ? 4 : 3,
    ...(link ? { click: link, actions: [{ action: 'view', label: 'Ver publicaciones', url: link }] } : {}),
  }
}

export async function avisarDesfasePublicaciones(d: DesfasePublicaciones): Promise<void> {
  const topic = process.env.NTFY_TOPIC?.trim()
  if (!topic) return
  const aviso = avisoDesfasePublicaciones(d, process.env.APP_URL?.trim().replace(/\/+$/, '') || undefined)
  if (!aviso) return
  try {
    const r = await fetch('https://ntfy.sh/', {
      method: 'POST',
      body: JSON.stringify({ topic, ...aviso }),
      signal: AbortSignal.timeout(10_000),
    })
    if (!r.ok) console.error(`ntfy (publicaciones) respondió ${r.status}`)
  } catch (e) {
    console.error(`ntfy (publicaciones): no salió el aviso: ${(e as Error).message}`)
  }
}
