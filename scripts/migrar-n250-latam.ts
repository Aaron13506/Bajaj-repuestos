import { readFile } from 'node:fs/promises'
import { Prisma, PrismaClient } from '@prisma/client'
import { codigoBajajCanonico, codigosBajajConfirmados } from '../lib/codigos-bajaj-confirmados'
import { portadaDespiece } from '../lib/despieces-n160'
import { N250_LOCAL_MODELS } from '../lib/modelo'
import { parseModelos } from '../lib/modelos'

type N250ModelId = typeof N250_LOCAL_MODELS[number]['id']
type Part = [page: number, item: string, code: string, quantity: number, name: string, source: string, groupName?: string]
type Section = { key: string; title: string; parts: Part[] }
type Manual = { model: N250ModelId; sections: Section[]; alternatives: [string, string, string][] }
type Assembly = { title: string; key: string; models: N250ModelId[]; parts: Part[] }
type Product = { id: number; bajajCode: string | null; altSku: string | null; compatibleModels: string | null }

const N250_LEGACY_LABELS = new Set([
  'Pulsar N250 Single ABS 2021 23',
  'Pulsar N250 Dual ABS 2022 23',
  'Pulsar N250 USD Fork 2024 25',
])

const names: Record<string, string> = {
  'cover cylinder head': 'Tapa de culata', 'cylinder head': 'Culata',
  valve: 'Válvulas', 'camshaft assembly': 'Árbol de levas', 'cylinder and piston': 'Cilindro y pistón',
  'crankshaft balancer idler gear': 'Cigüeñal y balanceador', transmission: 'Caja de cambios',
  'change drum shift fork': 'Tambor y horquillas de cambios', 'gear change mechanism': 'Mecanismo de cambios',
  'engine assembly crankcase lh': 'Motor y cárter izquierdo', 'crankcase rh': 'Cárter derecho',
  'oil pump': 'Bomba de aceite', 'oil cooler': 'Radiador de aceite',
  'cover clutch': 'Tapa de embrague', 'cover magneto assembly': 'Tapa del magneto', 'clutch assembly': 'Embrague',
  'throttle body': 'Cuerpo de aceleración e inyector', 'air cleaner complete': 'Filtro y caja de aire',
  'silencer assembly': 'Escape', 'magneto starter motor': 'Magneto y arranque', 'h t coil': 'Bobina y bujía',
  'seat assembly seat lock': 'Asiento y cerradura', 'engine mountings': 'Soportes del motor',
  'frame and frame fittings': 'Chasis y accesorios', 'swing arm': 'Basculante, amortiguador y cubrecadena',
  'foot rest step holder': 'Posapiés y soportes', mudguard: 'Guardabarros', 'stand assembly': 'Paradores',
  'tube tyre rim': 'Cauchos y rines', 'front hub': 'Cubo delantero', 'rear hub': 'Cubo trasero',
  'front master cylinder': 'Bomba de freno delantera', 'front caliper': 'Mordaza delantera',
  'rear disc brake assembly': 'Freno de disco trasero', 'rear brake pedal': 'Pedal de freno trasero', abs: 'Sistema ABS',
  'handle bar assembly': 'Manubrio y mandos', 'front fork': 'Horquilla delantera',
  'usd front fork': 'Horquilla delantera invertida (USD)',
  'petrol tank and lock set': 'Tanque de gasolina y cerraduras', 'tank flaps lh': 'Tapas del tanque izquierdas',
  'tank flaps rh': 'Tapas del tanque derechas', 'head lamp front fairing': 'Faro y carenado delantero',
  fittings: 'Tapas laterales y del asiento', 'belly pan assembly': 'Quilla', 'speedometer assembly': 'Tablero e instrumentos',
  'control cables': 'Guayas de mando', 'indicator lights tail lamp': 'Direccionales y stop',
  'rear number plate': 'Portaplaca trasero', 'wiring harness ecu battery': 'Arnés, ECU y batería',
  'electrical equipments': 'Equipos eléctricos', 'tool kit': 'Juego de herramientas', accessories: 'Accesorios y agarraderas',
  'black painted parts': 'Tapas pintadas · Negro Brooklyn', 'red painted parts': 'Tapas pintadas · Rojo Racing',
  'white painted parts': 'Tapas pintadas · Blanco Perla',
}

const localLabels = new Map(N250_LOCAL_MODELS.map(model => [model.id, model.label]))

function partSignature(parts: Part[]): string {
  return parts.map(([, item, code, quantity, , , groupName]) => {
    const representative = codigoBajajCanonico(code)
    return `${item}:${representative}:${quantity}:${groupName ?? ''}`
  }).sort().join(',')
}

function assemblyName(assembly: Assembly): string {
  return `${assembly.title} | ${assembly.models.map(model => localLabels.get(model)).join(' / ')}`
}

function readAssemblies(manuals: Manual[]): Assembly[] {
  const assemblies = new Map<string, Assembly>()
  for (const manual of manuals) {
    if (!N250_LOCAL_MODELS.some(model => model.id === manual.model)) throw new Error(`Versión N250 desconocida: ${manual.model}`)
    for (const section of manual.sections) {
      const seen = new Set<string>()
      for (const [page, item, code, quantity, title, , groupName] of section.parts) {
        const position = groupName ? `${item}:${code}` : item
        if (!Number.isInteger(page) || page <= 0 || !/^\d+[A-Z]?$/.test(item) || seen.has(position) ||
            !/^(?:[A-Z0-9]{8}|BAT-[A-Z0-9-]+)$/.test(code) || !Number.isInteger(quantity) || quantity <= 0 || !title) {
          throw new Error(`Renglón inválido N250: ${manual.model}, ${section.title}, página ${page}, ítem ${item}, código ${code}`)
        }
        seen.add(position)
      }
      const variant = section.key === 'petrol tank and lock set' ? manual.model : ''
      const identity = `${section.key}|${variant}|${partSignature(section.parts)}`
      const shared = assemblies.get(identity)
      if (shared) shared.models.push(manual.model)
      else assemblies.set(identity, { title: section.title, key: section.key, parts: section.parts, models: [manual.model] })
    }
  }
  return [...assemblies.values()]
}

function indexProducts(products: Product[]) {
  const byCode = new Map<string, Map<number, Product>>()
  for (const product of products) {
    for (const raw of [product.bajajCode, product.altSku]) {
      if (!raw?.trim()) continue
      for (const code of codigosBajajConfirmados(raw)) {
        const matches = byCode.get(code) ?? new Map<number, Product>()
        matches.set(product.id, product)
        byCode.set(code, matches)
      }
    }
  }
  return byCode
}

async function auditarCatalogo(db: PrismaClient, assemblies: Assembly[]) {
  const nombres = assemblies.map(assemblyName)
  const rows = await db.ensamble.findMany({
    where: { nameEn: { in: nombres } },
    select: {
      id: true,
      nameEn: true,
      componentes: {
        select: { productId: true, groupName: true, quantity: true, product: { select: { bajajCode: true, altSku: true } } },
      },
    },
  })
  const porNombre = new Map(rows.map(row => [row.nameEn, row]))
  const hallazgos: { modelo: N250ModelId; estado: string; pagina: number | ''; posicion: string; codigo: string; ensamble: string; detalle: string }[] = []
  for (const assembly of assemblies) {
    const ensamble = assemblyName(assembly)
    const row = porNombre.get(ensamble)
    if (!row) {
      for (const modelo of assembly.models) {
        hallazgos.push({ modelo, estado: 'Ensamble ausente del catálogo', pagina: assembly.parts[0]?.[0] ?? '', posicion: '', codigo: '', ensamble, detalle: '' })
      }
      continue
    }
    const esperadas = new Map<string, Part[]>()
    const componentes = new Map<string, typeof row.componentes>()
    const productIdByCode = new Map<string, number>()
    for (const componente of row.componentes) {
      const codigos = new Set([componente.product.bajajCode, componente.product.altSku].flatMap(codigo => codigo ? [codigoBajajCanonico(codigo)] : []))
      for (const codigo of codigos) productIdByCode.set(codigo, componente.productId)
      const clave = `${componente.groupName}:id:${componente.productId}`
      const piezas = componentes.get(clave) ?? []
      piezas.push(componente)
      componentes.set(clave, piezas)
    }
    for (const parte of assembly.parts) {
      const canon = codigoBajajCanonico(parte[2])
      const pid = productIdByCode.get(canon)
      const clave = pid !== undefined ? `${parte[6] ?? ''}:id:${pid}` : `${parte[6] ?? ''}:code:${canon}`
      const piezas = esperadas.get(clave) ?? []
      piezas.push(parte)
      esperadas.set(clave, piezas)
    }
    for (const [clave, partes] of esperadas) {
      const coincidencias = componentes.get(clave) ?? []
      const [pagina, posicion, codigo] = partes[0]
      const esperada = partes.reduce((total, parte) => total + parte[3], 0)
      const cargada = coincidencias.reduce((total, parte) => total + parte.quantity, 0)
      if (coincidencias.length === 1 && cargada === esperada) continue
      const estado = coincidencias.length === 0 ? 'Pieza de la matriz sin vincular' :
        coincidencias.length > 1 ? 'Vínculo ambiguo' : 'Cantidad distinta de la matriz'
      for (const modelo of assembly.models) {
        const detalle = `Ensamble #${row.id}. Cantidad de la matriz ${esperada}, cantidad vinculada ${cargada}.`
        hallazgos.push({ modelo, estado, pagina, posicion, codigo, ensamble, detalle })
      }
    }
  }
  return hallazgos
}

async function migrate(tx: Prisma.TransactionClient, assemblies: Assembly[], apply: boolean, previous: Assembly[]) {
  if (apply) await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(250, 2026)`
  const [products, assembliesInDb] = await Promise.all([
    tx.product.findMany({ select: { id: true, bajajCode: true, altSku: true, compatibleModels: true } }),
    tx.ensamble.findMany({ where: { sourceUrl: null }, select: { id: true, nameEn: true, imageUrl: true } }),
  ])
  const byCode = indexProducts(products)
  const byName = new Map(assembliesInDb.map(row => [row.nameEn, row.id]))
  const imageById = new Map(assembliesInDb.map(row => [row.id, row.imageUrl]))

  const previousByName = new Map(previous.map(assembly => [assemblyName(assembly), assembly]))
  const desiredByName = new Map(assemblies.map(assembly => [assemblyName(assembly), assembly]))
  const assemblyChanges = { renamed: 0, removed: 0, refreshed: 0 }
  for (const [name, old] of previousByName) {
    const id = byName.get(name)
    if (!id) continue
    const desired = desiredByName.get(name)
    const signature = partSignature(old.parts)
    if (desired && signature === partSignature(desired.parts)) continue
    const used = await tx.pedidoItem.count({ where: { ensambleId: id } })
    if (used) throw new Error(`El ensamble ${id} se usa en pedidos y requiere conservar su versión anterior.`)
    if (desired) {
      if (apply) await tx.ensambleComponente.deleteMany({ where: { ensambleId: id } })
      assemblyChanges.refreshed++
      continue
    }
    const replacement = assemblies.find(row => row.key === old.key && partSignature(row.parts) === signature &&
      row.models.some(model => old.models.includes(model)) && !byName.has(assemblyName(row)))
    byName.delete(name)
    if (replacement) {
      const nextName = assemblyName(replacement)
      if (apply) await tx.ensamble.update({ where: { id }, data: {
        nameEn: nextName, compatibleModels: replacement.models.map(model => localLabels.get(model)).join(', '),
      } })
      byName.set(nextName, id)
      assemblyChanges.renamed++
    } else {
      if (apply) await tx.ensamble.delete({ where: { id } })
      assemblyChanges.removed++
    }
  }

  const needed = new Map<string, { name: string; models: Set<string> }>()
  for (const assembly of assemblies) {
    for (const [, , code, , name] of assembly.parts) {
      const product = needed.get(code) ?? { name, models: new Set<string>() }
      for (const model of assembly.models) product.models.add(localLabels.get(model)!)
      needed.set(code, product)
    }
  }

  const matchedCodes = new Map<string, number>()
  const productModels = new Map<number, Set<string>>()
  const productsById = new Map(products.map(product => [product.id, product]))
  const ambiguous: string[] = []
  const newProducts: Prisma.ProductCreateManyInput[] = []
  for (const [code, row] of needed) {
    const matches = byCode.get(code)
    if (!matches) {
      newProducts.push({ bajajCode: code, nameEn: row.name, nameEs: row.name, compatibleModels: [...row.models].join(', '), price: 0 })
      continue
    }
    if (matches.size !== 1) {
      ambiguous.push(code)
      continue
    }
    const product = matches.values().next().value!
    matchedCodes.set(code, product.id)
    const labels = productModels.get(product.id) ?? new Set(parseModelos(product.compatibleModels).filter(label => !N250_LEGACY_LABELS.has(label)))
    for (const model of row.models) labels.add(model)
    productModels.set(product.id, labels)
  }

  const changed = [...productModels].flatMap(([id, labels]) => {
    const compatibleModels = [...labels].join(', ') || null
    return productsById.get(id)!.compatibleModels === compatibleModels ? [] : [{ id, compatibleModels }]
  })

  if (apply) {
    if (newProducts.length) {
      await tx.product.createMany({ data: newProducts })
      const created = await tx.product.findMany({ where: { bajajCode: { in: newProducts.map(p => p.bajajCode!) } }, select: { id: true, bajajCode: true } })
      for (const product of created) matchedCodes.set(product.bajajCode!, product.id)
    }
    for (const { id, compatibleModels } of changed) await tx.product.update({ where: { id }, data: { compatibleModels } })
  }

  let assembliesCreated = 0
  let linksCreated = 0
  let imagesUpdated = 0
  for (const assembly of assemblies) {
    const labels = assembly.models.map(model => localLabels.get(model)!)
    const nameEn = assemblyName(assembly)
    const imageUrl = portadaDespiece(nameEn)
    let id = byName.get(nameEn)
    if (!id) {
      assembliesCreated++
      if (apply) id = (await tx.ensamble.create({ data: { nameEn, nameEs: names[assembly.key] ?? assembly.title, compatibleModels: labels.join(', '), imageUrl }, select: { id: true } })).id
    } else if (imageUrl && imageById.get(id) !== imageUrl && (!imageById.get(id) || imageById.get(id)?.includes('/despieces/'))) {
      imagesUpdated++
      if (apply) await tx.ensamble.update({ where: { id }, data: { imageUrl } })
    }
    if (apply && id) {
      const components = new Map<string, Prisma.EnsambleComponenteCreateManyInput>()
      for (const [sortOrder, [, , code, quantity, , , groupName = '']] of assembly.parts.entries()) {
        const productId = matchedCodes.get(code)
        if (!productId) continue
        const key = `${productId}:${groupName}`
        const component = components.get(key)
        if (component) component.quantity = (component.quantity ?? 0) + quantity
        else components.set(key, { ensambleId: id, productId, groupName, quantity, sortOrder })
      }
      if (components.size) linksCreated += (await tx.ensambleComponente.createMany({ data: [...components.values()], skipDuplicates: true })).count
    }
  }
  return {
    assembliesCreated, linksCreated, imagesUpdated,
    newProducts: newProducts.length, reusedProducts: productModels.size,
    changedProducts: changed.length, ambiguousCodes: ambiguous.sort(), assemblyChanges,
  }
}

async function main() {
  try { process.loadEnvFile() } catch {}
  const apply = process.argv.includes('--apply')
  const auditar = process.argv.includes('--auditar-catalogo')
  if (auditar && apply) throw new Error('La auditoría del catálogo es de solo lectura.')
  const manuals: Manual[] = JSON.parse(await readFile(new URL('./data/n250-latam.json', import.meta.url), 'utf8'))
  const assemblies = readAssemblies(manuals)
  const previousFile = process.argv.find(arg => arg.startsWith('--replace-from='))?.slice('--replace-from='.length)
  const previous = previousFile ? readAssemblies(JSON.parse(await readFile(previousFile, 'utf8'))) : []
  const url = auditar ? process.env.DATABASE_URL : process.env.DIRECT_URL || process.env.DATABASE_URL
  if (!url) throw new Error('Falta DIRECT_URL o DATABASE_URL.')
  const db = new PrismaClient({ datasources: { db: { url } } })
  try {
    if (auditar) {
      console.log(JSON.stringify(await auditarCatalogo(db, assemblies)))
      return
    }
    const summary = await db.$transaction(tx => migrate(tx, assemblies, apply, previous), { timeout: 120_000, isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
    console.log(JSON.stringify({ applied: apply, ...summary, models: manuals.map(manual => ({
      model: manual.model,
      sections: manual.sections.length,
      manualRows: manual.sections.reduce((sum, section) => sum + section.parts.length, 0),
      pendingAlternatives: manual.alternatives.length,
    })) }, null, 2))
  } finally {
    await db.$disconnect()
  }
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
