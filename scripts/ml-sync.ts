// Sincronización CLI con MercadoLibre Venezuela (MLV).
//
// Uso:
//   pnpm ml:sync                    # procesa toda la cola pendiente (pausar → actualizar → reactivar → publicar)
//   pnpm ml:sync --dry              # muestra qué haría sin tocar MercadoLibre ni la BD
//   pnpm ml:sync --solo=42          # piloto sobre una sola pieza por ID
//   pnpm ml:sync --limite=5         # acota la tanda a N piezas
//   pnpm ml:sync --solo-activas     # solo pausa/actualiza anuncios ya publicados (no publica nuevos)

import { PrismaClient } from '@prisma/client'
import { estadoConexionMl } from '@/lib/mercadolibre'
import { sincronizarColaMl, sincronizarPublicacionMl, type ResultadoSyncItemMl } from '@/lib/mercadolibre-sync'

const db = new PrismaClient()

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

function imprimirResultado(r: ResultadoSyncItemMl) {
  const sku = r.bajajCode ? ` [${r.bajajCode}]` : ''
  const precio = r.precioDespues != null
    ? (r.precioAntes != null && r.precioAntes !== r.precioDespues
        ? `$${r.precioAntes.toFixed(2)} → $${r.precioDespues.toFixed(2)}`
        : `$${r.precioDespues.toFixed(2)}`)
    : '—'
  const stock = r.stockAntes != null && r.stockAntes !== r.stockDespues
    ? `stock ${r.stockAntes} → ${r.stockDespues}`
    : `stock ${r.stockDespues ?? '?'}`
  const extra = [
    r.cambios.length > 0 ? r.cambios.join('+') : null,
    r.externalId,
    r.categoriaId,
  ].filter(Boolean).join(' · ')

  if (!r.ok) {
    console.error(`  ❌ #${r.productId}${sku} ${r.nombre} [${r.accion}] — ${r.error}`)
    return
  }
  if (r.omitida) {
    console.log(`  ·  #${r.productId}${sku} ${r.nombre} [${r.accion}]${r.aviso ? ` — ${r.aviso}` : ''}`)
    return
  }
  const tag = r.dryRun ? '[DRY]' : '✅'
  console.log(`  ${tag} #${r.productId}${sku} ${r.nombre} → ${r.accion.toUpperCase()} (${precio}, ${stock}${extra ? ` · ${extra}` : ''})`)
  if (r.externalUrl) console.log(`       ${r.externalUrl}`)
  if (r.aviso) console.log(`       ⚠️ ${r.aviso}`)
}

async function main() {
  const dryRun = process.argv.includes('--dry')
  const soloActivas = process.argv.includes('--solo-activas')
  const soloId = leerFlagEntero('solo')
  const limite = leerFlagEntero('limite')

  if (!dryRun) {
    const estado = await estadoConexionMl(db)
    if (!estado.conectado) {
      console.error('MercadoLibre no está conectado todavía. Abrí /config y conectá tu cuenta primero.')
      process.exitCode = 1
      return
    }
  }

  console.log(`ml-sync${dryRun ? ' (DRY RUN)' : ''}${soloActivas ? ' (solo activas)' : ''}${soloId ? ` (solo #${soloId})` : ''}…`)

  if (soloId != null) {
    const r = await sincronizarPublicacionMl(db, soloId, { dryRun, soloActivas })
    imprimirResultado(r)
    if (!r.ok) process.exitCode = 1
    return
  }

  const res = await sincronizarColaMl(db, { dryRun, soloActivas, limite })
  for (const r of res.resultados) imprimirResultado(r)

  console.log(
    `\nResumen ML${dryRun ? ' (DRY)' : ''}: ` +
      `publicadas=${res.publicadas} actualizadas=${res.actualizadas} pausadas=${res.pausadas} ` +
      `reactivadas=${res.reactivadas} omitidas=${res.omitidas} errores=${res.errores}`,
  )
  if (res.errores > 0) process.exitCode = 1
}

main()
  .catch(err => {
    console.error('ml-sync falló:', err instanceof Error ? err.message : err)
    process.exitCode = 1
  })
  .finally(() => db.$disconnect())
