// Lo corre cada hora el timer del servidor, bajaj-fx.timer (pnpm fx:update). Actualiza inr_usd_rate y
// bsd_usd_rate en Config con tasas frescas, para que calcLanded/calcEnvio siempre usen
// el valor del día sin intervención manual en /config.
//
// De paso refresca las tarifas de flete de Shoppre (Config.shoppre_rates_usd, y la del
// express a Venezuela en shoppre_rates_ve_usd). Van
// juntas porque son la misma clase de dato — precios externos que la app no controla —
// pero a distinta cadencia: la tasa cambia cada hora, el flete cada semanas, así que
// updateShippingRates se autolimita a una corrida diaria (ver su ventana de frescura).
import { PrismaClient } from '@prisma/client'
import { fetchFxRates } from '@/lib/fx-rates'
import { updateShippingRates } from './update-shipping-rates'
import { CONFIG_KEY_TARIFAS } from '@/lib/shipping-rates'
import { repreciarCatalogo } from './repreciar-catalogo'
import { escalonBcvVigente } from '@/lib/calc'
import { toConfigMap } from '@/lib/config'
import { brechaSaltoSeguro, esCanalVenta, esTipoMl, mlAutoSyncActivo } from '@/lib/canales-precio'
import { evaluarSyncCanal, type EstadoExterno } from '@/lib/reconciliar-publicaciones'
import { avisarDesfasePublicaciones } from '@/lib/aviso-publicaciones'
import { estadoConexionMl } from '@/lib/mercadolibre'
import { sincronizarColaMl } from '@/lib/mercadolibre-sync'

const db = new PrismaClient()

// Una tasa por fila de Config. Se escribe cada una que llegó bien: si una fuente se cae, las
// otras siguen al día (antes una sola caída dejaba las cuatro viejas hasta que volviera).
async function guardar(key: string, value: string, description: string) {
  await db.config.upsert({ where: { key }, update: { value }, create: { key, value, description } })
  console.log(`${key}=${value}`)
}

async function revisarDesfasePublicaciones(escalonAntes: number | null, catalogoCambio: boolean) {
  const cfg = toConfigMap(await db.config.findMany({ select: { key: true, value: true } }))
  const escalonDespues = escalonBcvVigente(cfg)
  const cambioEscalon = escalonAntes !== escalonDespues

  if (cambioEscalon && !brechaSaltoSeguro(escalonAntes, escalonDespues)) {
    console.warn(`publicaciones: salto brusco de escalón (${escalonAntes}% → ${escalonDespues}%), se frena aviso/sync automático`)
    await avisarDesfasePublicaciones({
      escalonAntes,
      escalonDespues,
      pendientesMlPrecio: 0,
      pendientesFbPrecio: 0,
      pendientesPausar: 0,
      frenadoPorSalto: true,
    })
    return
  }

  // Solo revisa y avisa cuando realmente cambió el escalón o el repreciado tocó precios,
  // para no repetir notificaciones cada hora mientras Facebook espera su corrida local.
  if (!cambioEscalon && !catalogoCambio) return

  // Si ml_auto_sync está activo y la cuenta ML está conectada, sincronizamos automáticamente
  // solo anuncios ya vivos (pausar sin stock y actualizar precios/stock), nunca nuevos borradores.
  let mlAutoActualizadas = 0
  let mlAutoPausadas = 0
  let mlAutoErrores = 0
  if (mlAutoSyncActivo(cfg)) {
    const conn = await estadoConexionMl(db)
    if (conn.conectado) {
      const resMl = await sincronizarColaMl(db, { soloActivas: true, cfg })
      mlAutoActualizadas = resMl.actualizadas
      mlAutoPausadas = resMl.pausadas
      mlAutoErrores = resMl.errores
      console.log(
        `publicaciones (ml_auto_sync): actualizadas=${mlAutoActualizadas} pausadas=${mlAutoPausadas} errores=${mlAutoErrores}`,
      )
      if (mlAutoErrores > 0) process.exitCode = 1
    } else {
      console.warn('publicaciones: ml_auto_sync activo, pero MercadoLibre no está conectado en CredencialCanal')
    }
  }

  const pubs = await db.publicacionCanal.findMany({
    where: { estadoExterno: 'activa' },
    include: {
      product: {
        include: {
          fichaVenta: true,
          imagenes: { orderBy: [{ orden: 'asc' }, { id: 'asc' }], select: { url: true } },
          assemblies: { select: { ensamble: { select: { nameEs: true, nameEn: true } } } },
        },
      },
    },
  })

  let pendientesMlPrecio = 0
  let pendientesFbPrecio = 0
  let pendientesPausar = 0

  for (const pub of pubs) {
    if (!esCanalVenta(pub.canal)) continue
    const fotos = pub.product.imagenes.length > 0
      ? pub.product.imagenes.map(i => i.url)
      : pub.product.imageUrl ? [pub.product.imageUrl] : []
    const ensambles = pub.product.assemblies
      .flatMap(a => [a.ensamble.nameEs, a.ensamble.nameEn])
      .filter((s): s is string => Boolean(s))
    const ev = evaluarSyncCanal(
      {
        canal: pub.canal,
        habilitada: pub.habilitada,
        estadoExterno: pub.estadoExterno as EstadoExterno,
        externalId: pub.externalId,
        externalUrl: pub.externalUrl,
        tipoPublicacion: esTipoMl(pub.tipoPublicacion) ? pub.tipoPublicacion : null,
        comisionPctOverride: pub.comisionPctOverride != null ? Number(pub.comisionPctOverride) : null,
        precioPublicado: pub.precioPublicado != null ? Number(pub.precioPublicado) : null,
        escalonPublicado: pub.escalonPublicado != null ? Number(pub.escalonPublicado) : null,
        stockPublicado: pub.stockPublicado,
        contenidoHash: pub.contenidoHash,
        ultimoError: pub.ultimoError,
      },
      {
        id: pub.product.id,
        nameEs: pub.product.nameEs,
        nameEn: pub.product.nameEn,
        etiquetas: pub.product.etiquetas,
        bajajCode: pub.product.bajajCode,
        altSku: pub.product.altSku,
        sourceUrl: pub.product.sourceUrl,
        compatibleModels: pub.product.compatibleModels,
        description: pub.product.description,
        ensambles,
        price: Number(pub.product.price),
        stock: pub.product.stock,
        discontinuedAt: pub.product.discontinuedAt,
      },
      pub.product.fichaVenta,
      fotos,
      cfg,
    )
    if (ev.accion === 'pausar') pendientesPausar++
    else if (ev.accion === 'actualizar' && ev.cambios.includes('precio')) {
      if (pub.canal === 'mercadolibre') pendientesMlPrecio++
      else pendientesFbPrecio++
    }
  }

  console.log(`publicaciones: pendientes ML=${pendientesMlPrecio} FB=${pendientesFbPrecio} pausar=${pendientesPausar}`)
  await avisarDesfasePublicaciones({
    escalonAntes,
    escalonDespues,
    pendientesMlPrecio,
    pendientesFbPrecio,
    pendientesPausar,
    mlAutoActualizadas,
    mlAutoPausadas,
    mlAutoErrores,
  })
}

async function main() {
  const cfgAntes = toConfigMap(await db.config.findMany({ select: { key: true, value: true } }))
  const escalonAntes = escalonBcvVigente(cfgAntes)

  const { inrUsd, bsdUsd, bcv, errores } = await fetchFxRates()

  if (inrUsd != null) {
    await guardar('inr_usd_rate', inrUsd.toFixed(2), 'Rupias indias por 1 USD — actualizado automáticamente cada hora (frankfurter.app)')
  }
  if (bsdUsd != null) {
    await guardar('bsd_usd_rate', bsdUsd.toFixed(2), 'BsD por 1 USD — actualizado automáticamente cada hora (promedio P2P Binance, alcambio.app)')
  }
  if (bcv) {
    await guardar('bcv_usd_rate', bcv.bcvUsd.toFixed(4), 'Bs oficiales BCV por 1 USD — actualizado automáticamente cada hora (usdt.com.ve)')
    await guardar('bcv_brecha_pct', bcv.brechaPct.toFixed(2), 'Brecha % del mejor precio paralelo sobre la tasa BCV — actualizado automáticamente cada hora (usdt.com.ve)')
  }
  // Lo que falló se reporta y marca la corrida como fallida (systemd lo ve), sin deshacer lo bueno.
  for (const e of errores) console.error(`tasa no actualizada: ${e}`)
  if (errores.length > 0) process.exitCode = 1

  // Que Shoppre se caiga no puede tumbar la actualización de tasas, que ya quedó
  // guardada arriba: se reporta el fallo y se sale con código ≠ 0 para que systemd lo
  // marque, pero sin revertir lo bueno.
  // Una tabla por destino, cada una con su try: que falle la de Venezuela (el express) no
  // deja sin actualizar la de USA, que es la que pone los precios del catálogo.
  for (const destino of ['usa', 've'] as const) {
    const key = CONFIG_KEY_TARIFAS[destino]
    try {
      const res = await updateShippingRates(db, { force: process.argv.includes('--force-rates'), destino })
      console.log(res.skipped ? `${key}: omitido (${res.reason})` : `${key}: ${res.steps} escalones, ${res.changed} cambios`)
    } catch (err) {
      const e = err as Error & { failures?: string[] }
      console.error(`update-shipping-rates (${destino}) falló: ${e.message}`)
      for (const f of (e.failures ?? []).slice(0, 10)) console.error(`  - ${f}`)
      process.exitCode = 1
    }
  }

  // Con tasas y flete al día, el precio de catálogo (una caché de reprice) se pone al día.
  let catalogoCambio = false
  try {
    const r = await repreciarCatalogo(db)
    catalogoCambio = r.cambiados > 0
    console.log(`catálogo: ${r.cambiados} de ${r.revisados} precios actualizados`)
  } catch (err) {
    console.error(`repreciar catálogo falló: ${(err as Error).message}`)
    process.exitCode = 1
  }

  // Si saltó el escalón BCV o cambiaron precios del catálogo, revisamos publicaciones activas.
  try {
    await revisarDesfasePublicaciones(escalonAntes, catalogoCambio)
  } catch (err) {
    console.error(`revisar publicaciones falló: ${(err as Error).message}`)
  }
}

main()
  .catch(err => {
    console.error('update-fx-rates falló:', err)
    process.exitCode = 1
  })
  .finally(() => db.$disconnect())
