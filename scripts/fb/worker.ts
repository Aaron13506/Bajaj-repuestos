// ─────────────────────────────────────────────────────────────────────────────
// Worker local de Facebook Marketplace (corre en tu PC Windows con Chrome real).
//
// Comandos (ver package.json):
//   pnpm fb status                                    # consulta /api/worker/estado
//   pnpm fb login                                     # abre Chrome persistente para iniciar sesión 1 vez
//   pnpm fb publish [--revisar|--auto] [--limite=5] [--solo=42] [--dry]
//   pnpm fb sync    [--revisar|--auto] [--limite=20] [--solo=42] [--dry]
//
// Por defecto corre en modo `--revisar` (rellena todo y espera tu confirmación en
// consola antes de reportar). Pasá `--auto` solo después de validar el piloto.
// ─────────────────────────────────────────────────────────────────────────────

import readline from 'node:readline/promises'
import { stdin as input, stdout as output } from 'node:process'
import {
  extraerExternalIdFacebook,
  normalizarUrlItemFacebook,
  type ModoWorkerFb,
  type TareaFacebookDTO,
} from '../../lib/facebook-worker'
import { TIPO_PRODUCTO_CORTO } from '../../lib/tipo-producto'
import {
  avisarWorkerNtfy,
  cargarEnvLocal,
  leerConfigClienteWorker,
  obtenerEstadoColaFb,
  obtenerPendientesFb,
  reportarResultadoFb,
  type ConfigClienteWorker,
} from './cliente-api'
import { descargarFotosTemporales } from './fotos'
import {
  abrirFormularioEditarFb,
  abrirNavegadorFacebook,
  aplicarCambiosEdicionFb,
  buscarListingEnVentasFb,
  confirmarPublicacionAutoFb,
  ErrorFatalFacebook,
  ErrorItemFacebook,
  gestionarEstadoEnVentasFb,
  guardarScreenshot,
  pausaHumana,
  rellenarFormularioCrearFb,
  rutaPerfilFacebook,
} from './navegador'
import { FB_URLS } from './selectores'

type Comando = 'status' | 'login' | 'publish' | 'sync'

function leerFlagEntero(nombre: string): number | undefined {
  const prefijo = `--${nombre}=`
  const arg = process.argv.find(a => a.startsWith(prefijo))
  if (!arg) return undefined
  const n = Number.parseInt(arg.slice(prefijo.length), 10)
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`Flag inválido: ${arg} (se esperaba un entero positivo).`)
  }
  return n
}

async function preguntar(mensaje: string): Promise<string> {
  const rl = readline.createInterface({ input, output })
  try {
    return (await rl.question(mensaje)).trim()
  } finally {
    rl.close()
  }
}

function imprimirTarea(t: TareaFacebookDTO, i: number, total: number) {
  const sku = t.bajajCode ? ` [${t.bajajCode}]` : ''
  const tipo = t.tipoProducto ? ` · ${TIPO_PRODUCTO_CORTO[t.tipoProducto]}` : ''
  const precioStr = t.precioPublicado != null && t.precioPublicado !== t.precioEnteroUsd
    ? `$${Math.round(t.precioPublicado)} → $${t.precioEnteroUsd} BCV`
    : `$${t.precioEnteroUsd} BCV`
  const cambios = t.cambios.length > 0 ? ` (${t.cambios.join('+')})` : ''
  console.log(`\n[${i + 1}/${total}] #${t.productId}${sku}${tipo} — ${t.accion.toUpperCase()}${cambios}`)
  console.log(`  Título: ${t.titulo}`)
  console.log(`  Precio: ${precioStr} · Stock: ${t.stock} · Fotos: ${t.fotos.length}`)
  if (t.etiquetas && t.etiquetas.length > 0) console.log(`  Tags:   ${t.etiquetas.join(', ')}`)
  if (t.sinTraducir) console.log(`  ⚠️  Catálogo sin traducir al español (revisá título y descripción)`)
  if (t.externalUrl) console.log(`  Link:   ${t.externalUrl}`)
}

async function comandoStatus() {
  const cfg = leerConfigClienteWorker()
  const est = await obtenerEstadoColaFb(cfg)
  const r = est.resumen
  console.log(`Conexión OK con ${cfg.baseUrl}`)
  console.log(`Escalón BCV vigente: ${est.escalonPct != null ? `${est.escalonPct}%` : 'sin tasa'}`)
  console.log(`Facebook Marketplace:`)
  console.log(`  Activas:               ${r.activas}`)
  console.log(`  Por pausar (stock 0):  ${r.porPausar}`)
  console.log(`  Por actualizar precio: ${r.porActualizarPrecio}`)
  console.log(`  Por actualizar texto:  ${r.porActualizarOtros}`)
  console.log(`  Por reactivar:         ${r.porReactivar}`)
  console.log(`  Por publicar nuevas:   ${r.porPublicar}`)
  console.log(`  Bloqueadas:            ${r.bloqueadas}`)
  console.log(`  Con error previo:      ${r.conError}`)
  console.log(`  Total pendientes:      ${est.totalPendientes}`)
}

async function comandoLogin() {
  cargarEnvLocal()
  console.log(`Abriendo Chrome con perfil persistente en: ${rutaPerfilFacebook()}`)
  const { context, page } = await abrirNavegadorFacebook()
  try {
    await page.goto(FB_URLS.selling, { waitUntil: 'domcontentloaded' })
    console.log('\nIniciá sesión en Facebook (incluyendo 2FA si te lo pide) y verificá que cargue Marketplace.')
    await preguntar('Cuando ya estés logueado en Marketplace, presioná [Enter] para cerrar y guardar la sesión… ')
    console.log('Sesión guardada en el perfil persistente.')
  } finally {
    await context.close()
  }
}

async function ejecutarLote(modo: Extract<ModoWorkerFb, 'publish' | 'sync'>) {
  const cfg: ConfigClienteWorker = leerConfigClienteWorker()
  const dryRun = process.argv.includes('--dry')
  const modoAuto = process.argv.includes('--auto') && !process.argv.includes('--revisar')
  const soloId = leerFlagEntero('solo')
  const limite = leerFlagEntero('limite') ?? (modo === 'publish' ? 5 : 20)

  const pendientes = await obtenerPendientesFb(cfg, { modo, limite, solo: soloId })
  console.log(
    `fb:${modo} (${dryRun ? 'DRY RUN' : modoAuto ? 'AUTO' : 'REVISAR'}) · ` +
      `servidor=${cfg.baseUrl} · escalón=${pendientes.escalonPct ?? '?'}% · ` +
      `en cola=${pendientes.totalEnCola} (tanda=${pendientes.tareas.length})`,
  )

  if (pendientes.tareas.length === 0) {
    console.log('No hay tareas pendientes de Facebook para este modo.')
    return
  }

  if (dryRun) {
    pendientes.tareas.forEach((t, i) => imprimirTarea(t, i, pendientes.tareas.length))
    return
  }

  const { context, page } = await abrirNavegadorFacebook()
  let okCount = 0
  let saltadas = 0
  let errores = 0

  try {
    for (let i = 0; i < pendientes.tareas.length; i++) {
      const t = pendientes.tareas[i]
      imprimirTarea(t, i, pendientes.tareas.length)

      try {
        if (t.accion === 'publicar') {
          const fotos = await descargarFotosTemporales(t.productId, t.fotos)
          try {
            const { avisos } = await rellenarFormularioCrearFb(page, t, fotos.rutas)
            for (const a of avisos) console.log(`  ⚠️ ${a}`)

            let externalId: string | null = null
            let externalUrl: string | null = null

            if (modoAuto) {
              await confirmarPublicacionAutoFb(page, t.productId)
              const hallado = await buscarListingEnVentasFb(page, t.titulo)
              externalId = hallado?.externalId ?? null
              externalUrl = hallado?.externalUrl ?? null
            } else {
              const resp = await preguntar(
                '  → Revisá en Chrome y presioná "Publicar". Luego pegá el link (opcional) + [Enter] para marcar OK, "s" para saltar, o "q" para salir: ',
              )
              if (resp.toLowerCase() === 'q') break
              if (resp.toLowerCase() === 's') {
                saltadas++
                continue
              }
              if (resp) {
                externalId = extraerExternalIdFacebook(resp)
                externalUrl = normalizarUrlItemFacebook(resp)
              }
              if (!externalId) {
                const hallado = await buscarListingEnVentasFb(page, t.titulo)
                externalId = hallado?.externalId ?? externalId
                externalUrl = hallado?.externalUrl ?? externalUrl
              }
            }

            await reportarResultadoFb(cfg, t.productId, {
              ok: true,
              accion: 'publicar',
              externalId,
              externalUrl,
              precioAplicado: t.precioEnteroUsd,
              detalle: `Publicado por worker (${modoAuto ? 'auto' : 'revisado'})`,
              error: null,
            })
            okCount++
            console.log(`  ✅ Reportado como ACTIVA${externalUrl ? ` (${externalUrl})` : ''}`)
          } finally {
            await fotos.limpiar()
          }
        } else if (t.accion === 'actualizar') {
          const { externalId, externalUrl } = await abrirFormularioEditarFb(page, t)
          await aplicarCambiosEdicionFb(page, t, modoAuto)

          if (!modoAuto) {
            const resp = await preguntar(
              '  → Revisá el precio en Chrome y presioná "Actualizar". Luego [Enter] para confirmar, "s" para saltar, o "q" para salir: ',
            )
            if (resp.toLowerCase() === 'q') break
            if (resp.toLowerCase() === 's') {
              saltadas++
              continue
            }
          }

          await reportarResultadoFb(cfg, t.productId, {
            ok: true,
            accion: 'actualizar',
            externalId,
            externalUrl,
            precioAplicado: t.precioEnteroUsd,
            detalle: `Actualizado por worker (${t.cambios.join('+') || 'precio'} · ${modoAuto ? 'auto' : 'revisado'})`,
            error: null,
          })
          okCount++
          console.log(`  ✅ Actualización reportada ($${t.precioEnteroUsd} BCV)`)
        } else if (t.accion === 'pausar' || t.accion === 'reactivar') {
          const { externalId, externalUrl } = await gestionarEstadoEnVentasFb(page, t, t.accion, modoAuto)

          if (!modoAuto) {
            const verbo = t.accion === 'pausar' ? 'marcar como agotado/vendido' : 'marcar como disponible'
            const resp = await preguntar(
              `  → Confirmá en Chrome (${verbo}) y presioná [Enter] para reportar, "s" para saltar, o "q" para salir: `,
            )
            if (resp.toLowerCase() === 'q') break
            if (resp.toLowerCase() === 's') {
              saltadas++
              continue
            }
          }

          await reportarResultadoFb(cfg, t.productId, {
            ok: true,
            accion: t.accion,
            externalId,
            externalUrl,
            precioAplicado: t.accion === 'reactivar' ? t.precioEnteroUsd : null,
            detalle: `${t.accion === 'pausar' ? 'Pausada' : 'Reactivada'} por worker (${modoAuto ? 'auto' : 'revisado'})`,
            error: null,
          })
          okCount++
          console.log(`  ✅ Estado reportado (${t.accion})`)
        }
      } catch (err) {
        if (err instanceof ErrorFatalFacebook) {
          console.error(`\n🛑 CORTE DE SEGURIDAD: ${err.message}`)
          if (err.screenshotPath) console.error(`   Captura: ${err.screenshotPath}`)
          await reportarResultadoFb(cfg, t.productId, {
            ok: false,
            accion: t.accion,
            externalId: t.externalId,
            externalUrl: t.externalUrl,
            precioAplicado: null,
            detalle: null,
            error: err.message,
          }).catch(() => {})
          await avisarWorkerNtfy(
            '🛑 Worker Facebook detenido por seguridad',
            `Pieza #${t.productId} (${t.titulo}): ${err.message}`,
            5,
          )
          errores++
          process.exitCode = 1
          break
        }

        const msg = err instanceof Error ? err.message : String(err)
        const shot = err instanceof ErrorItemFacebook
          ? err.screenshotPath
          : await guardarScreenshot(page, `error-${t.productId}`)
        console.error(`  ❌ Error en #${t.productId}: ${msg}`)
        if (shot) console.error(`     Captura: ${shot}`)
        await reportarResultadoFb(cfg, t.productId, {
          ok: false,
          accion: t.accion,
          externalId: t.externalId,
          externalUrl: t.externalUrl,
          precioAplicado: null,
          detalle: null,
          error: msg,
        }).catch(e => console.error('     No se pudo reportar el error al servidor:', e))
        errores++
      }

      // Pausa humana entre ítems en modo --auto (publicar más lento que sincronizar)
      if (modoAuto && i < pendientes.tareas.length - 1) {
        const minMs = modo === 'publish' ? 45_000 : 20_000
        const maxMs = modo === 'publish' ? 120_000 : 45_000
        console.log(`  ⏳ Pausa humana entre ${Math.round(minMs / 1000)}s y ${Math.round(maxMs / 1000)}s…`)
        const esperado = await pausaHumana(minMs, maxMs)
        console.log(`     (${Math.round(esperado / 1000)}s)`)
      }
    }
  } finally {
    await context.close()
  }

  console.log(`\nResumen fb:${modo}: ok=${okCount} · saltadas=${saltadas} · errores=${errores}`)
  if (errores > 0) process.exitCode = 1
}

async function main() {
  const cmd = process.argv[2] as Comando | undefined
  switch (cmd) {
    case 'status':
      await comandoStatus()
      return
    case 'login':
      await comandoLogin()
      return
    case 'publish':
      await ejecutarLote('publish')
      return
    case 'sync':
      await ejecutarLote('sync')
      return
    default:
      console.error('Uso: tsx scripts/fb/worker.ts <status|login|publish|sync> [--revisar|--auto] [--limite=N] [--solo=ID] [--dry]')
      process.exitCode = 1
  }
}

main().catch(err => {
  console.error('Worker Facebook falló:', err instanceof Error ? err.message : err)
  process.exitCode = 1
})
