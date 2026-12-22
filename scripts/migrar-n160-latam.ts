import { readFile } from 'node:fs/promises'
import { Prisma, PrismaClient } from '@prisma/client'
import { codigoBajajCanonico, codigosBajajConfirmados } from '../lib/codigos-bajaj-confirmados'
import { portadaDespiece } from '../lib/despieces-n160'
import { isN160LegacyLabel, N160_LOCAL_MODELS, N250_LOCAL_MODELS } from '../lib/modelo'
import { parseModelos } from '../lib/modelos'

type N160ModelId = typeof N160_LOCAL_MODELS[number]['id']
type ModelId = N160ModelId | typeof N250_LOCAL_MODELS[number]['id']
type Part = [page: number, item: string, code: string, quantity: number, name: string, source: string, groupName?: string]
type Section = { key: string; title: string; parts: Part[] }
type Manual = { model: N160ModelId; sections: Section[]; alternatives: [string, string, string][] }
type Assembly = { title: string; key: string; models: ModelId[]; parts: Part[] }
type Product = { id: number; bajajCode: string | null; altSku: string | null; compatibleModels: string | null }

const names: Record<string, string> = {
  'cover cylinder head': 'Tapa de culata', 'cylinder head': 'Culata', 'sai unit': 'Sistema de aire secundario',
  valve: 'Válvulas', 'camshaft assembly': 'Árbol de levas', 'cylinder and piston': 'Cilindro y pistón',
  'crankshaft balancer idler gear': 'Cigüeñal y balanceador', transmission: 'Caja de cambios',
  'change drum shift fork': 'Tambor y horquillas de cambios', 'gear change mechanism': 'Mecanismo de cambios',
  'engine assembly crankcase lh': 'Motor y cárter izquierdo', 'crankcase rh': 'Cárter derecho', 'oil pump': 'Bomba de aceite',
  'oil cooler': 'Radiador de aceite',
  'cover clutch': 'Tapa de embrague', 'cover magneto assembly': 'Tapa del magneto', 'clutch assembly': 'Embrague',
  'carburettor assembly': 'Carburador', 'throttle body': 'Cuerpo de aceleración e inyector',
  'air cleaner complete': 'Filtro y caja de aire', 'silencer assembly': 'Escape', 'magneto starter motor': 'Magneto y arranque',
  'h t coil': 'Bobina y bujía', 'seat assembly seat lock': 'Asiento y cerradura', 'engine mountings': 'Soportes del motor',
  'frame and frame fittings': 'Chasis y accesorios', 'swing arm': 'Basculante, amortiguador y cubrecadena',
  'foot rest step holder': 'Posapiés y soportes', mudguard: 'Guardabarros', 'stand assembly': 'Paradores',
  'tube tyre rim': 'Cauchos y rines', 'front hub': 'Cubo delantero', 'rear hub': 'Cubo trasero',
  'front master cylinder': 'Bomba de freno delantera', 'front caliper': 'Mordaza delantera',
  'rear disc brake assembly': 'Freno de disco trasero', 'rear brake pedal': 'Pedal de freno trasero', abs: 'Sistema ABS',
  'handle bar assembly': 'Manubrio y mandos', 'front fork': 'Horquilla delantera',
  'petrol tank and lock set': 'Tanque de gasolina y cerraduras · sin EVAP', 'tank flaps lh': 'Tapas del tanque izquierdas',
  'tank flaps rh': 'Tapas del tanque derechas', 'head lamp front fairing': 'Faro y carenado delantero',
  fittings: 'Tapas laterales y del asiento', 'belly pan assembly': 'Quilla', 'speedometer assembly': 'Tablero e instrumentos',
  'control cables': 'Guayas de mando', 'indicator lights tail lamp': 'Direccionales y stop',
  'rear number plate': 'Portaplaca trasero', 'wiring harness ecu battery': 'Arnés, ECU y batería',
  'electrical equipments': 'Equipos eléctricos', 'tool kit': 'Juego de herramientas', accessories: 'Accesorios y agarraderas',
  'black painted parts': 'Tapas pintadas · Negro Brooklyn', 'red painted parts': 'Tapas pintadas · Rojo Racing',
  'white painted parts': 'Tapas pintadas · Blanco Perla', 'blue painted parts': 'Tapas pintadas · Azul Cielo Polar',
  'matte black side covers': 'Tapas laterales · Negro con mate',
  'ebony black and siberian silver side covers': 'Tapas laterales · Negro Ébano con Plata Siberiano',
}

const fiUnaBujia = 'PULSAR_N160_FI_UNA_BUJIA'
const n250Ug = 'PULSAR_N250_UG_VE'
const localModels = [...N160_LOCAL_MODELS, ...N250_LOCAL_MODELS]
const localLabels = new Map(localModels.map(model => [model.id, model.label]))
const fiUnaBujiaLabel = localLabels.get(fiUnaBujia)!
const n250UgLabel = localLabels.get(n250Ug)!
const capCode = '56JRQ74X'
const capName = 'Tapa de tanque negra sin EVAP'
const sharedCap: Assembly = {
  title: capName,
  key: 'non evap fuel tank cap',
  models: localModels.map(model => model.id).filter(model => model !== n250Ug),
  parts: [[54, '16', capCode, 1, capName, 'Grupo UMA N250 / confirmación Venezuela']],
}
const n250StandardTank: Assembly = {
  title: 'Tanque Negro Brooklyn · sin EVAP',
  key: 'black painted fuel tank',
  models: ['PULSAR_N250_ESTANDAR_VE'],
  parts: [[69, '1', '52JR0496', 1, 'Tanque Negro Brooklyn con calcomanía y laca', 'N250 Grupo UMA']],
}

function partSignature(parts: Part[]): string {
  return parts.map(([, item, code, quantity, , , groupName]) => {
    const representative = codigoBajajCanonico(code)
    return `${item}:${representative}:${quantity}:${groupName ?? ''}`
  }).sort().join(',')
}

function assemblyName(assembly: Assembly): string {
  return `${assembly.title} | ${assembly.models.map(model => localLabels.get(model)).join(' / ')}`
}

function readAssemblies(manuals: Manual[], historical = false): Assembly[] {
  const assemblies = new Map<string, Assembly>()
  for (const manual of manuals) {
    if (!N160_LOCAL_MODELS.some(model => model.id === manual.model)) throw new Error(`Versión desconocida: ${manual.model}`)
    for (const section of manual.sections) {
      const seen = new Set<string>()
      for (const [page, item, code, quantity, title, source, groupName] of section.parts) {
        const position = groupName ? `${item}:${code}` : item
        if (!Number.isInteger(page) || page <= 0 || !/^\d+[A-Z]?$/.test(item) || seen.has(position) ||
            !/^(?:[A-Z0-9]{8}|BAT-[A-Z0-9-]+)$/.test(code) || !Number.isInteger(quantity) || quantity <= 0 || !title) {
          throw new Error(`Renglón inválido: ${manual.model}, ${section.title}, página ${page}, ítem ${item}, código ${code}`)
        }
        const tanqueB1jrf79v = source === 'B1JRF79V (lámina)' && section.key === 'black painted parts' && code === '52JR0496'
        if (!historical && manual.model === fiUnaBujia && !tanqueB1jrf79v && !['2025', '2025 / UMA BA020', 'UMA BA020'].includes(source)) {
          throw new Error(`Fuente fuera del alcance de la FI de una bujía: ${source}, ${code}.`)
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
        select: { groupName: true, quantity: true, product: { select: { bajajCode: true, altSku: true } } },
      },
    },
  })
  const porNombre = new Map(rows.map(row => [row.nameEn, row]))
  const hallazgos: { modelo: ModelId; estado: string; pagina: number | ''; posicion: string; codigo: string; ensamble: string; detalle: string }[] = []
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
    for (const parte of assembly.parts) {
      const clave = `${parte[6] ?? ''}:${codigoBajajCanonico(parte[2])}`
      const piezas = esperadas.get(clave) ?? []
      piezas.push(parte)
      esperadas.set(clave, piezas)
    }
    for (const componente of row.componentes) {
      const codigos = new Set([componente.product.bajajCode, componente.product.altSku].flatMap(codigo => codigo ? [codigoBajajCanonico(codigo)] : []))
      for (const codigo of codigos) {
        const clave = `${componente.groupName}:${codigo}`
        const piezas = componentes.get(clave) ?? []
        piezas.push(componente)
        componentes.set(clave, piezas)
      }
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
  if (apply) await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(160, 2026)`
  const [products, assembliesInDb] = await Promise.all([
    tx.product.findMany({ select: { id: true, bajajCode: true, altSku: true, compatibleModels: true } }),
    tx.ensamble.findMany({ where: { sourceUrl: null }, select: { id: true, nameEn: true, imageUrl: true } }),
  ])
  const byCode = indexProducts(products)
  const byName = new Map(assembliesInDb.map(row => [row.nameEn, row.id]))
  const imageById = new Map(assembliesInDb.map(row => [row.id, row.imageUrl]))
  const correctedProductIds = new Set<number>()
  const previousByName = new Map(previous.map(assembly => [assemblyName(assembly), assembly]))
  for (const assembly of previous.filter(row => row.models.includes(fiUnaBujia))) {
    for (const [, , code] of assembly.parts) {
      const matches = byCode.get(code)
      if (matches?.size === 1) correctedProductIds.add(matches.values().next().value!.id)
    }
  }
  const previousSharedCap: Assembly = { ...sharedCap, models: [...sharedCap.models, n250Ug] }
  previousByName.set(assemblyName(previousSharedCap), previousSharedCap)
  const assemblyChanges = { renamed: 0, removed: 0, refreshed: 0 }
  const desiredByName = new Map(assemblies.map(assembly => [assemblyName(assembly), assembly]))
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
    const labels = productModels.get(product.id) ?? new Set(parseModelos(product.compatibleModels).filter(label =>
      !isN160LegacyLabel(label) && (label !== fiUnaBujiaLabel || !correctedProductIds.has(product.id)) &&
      (code !== capCode || label !== n250UgLabel)))
    for (const model of row.models) labels.add(model)
    productModels.set(product.id, labels)
  }

  const removedFi = products.filter(product => correctedProductIds.has(product.id) && !productModels.has(product.id) &&
    parseModelos(product.compatibleModels).includes(fiUnaBujiaLabel))
  if (removedFi.length) {
    const provenance = await tx.ensambleComponente.findMany({
      where: { productId: { in: removedFi.map(product => product.id) }, ensamble: { sourceUrl: { contains: '99rpm' } } },
      select: { productId: true, ensamble: { select: { compatibleModels: true } } },
    })
    const oldLabels = new Map<number, Set<string>>()
    for (const row of provenance) {
      const labels = oldLabels.get(row.productId) ?? new Set<string>()
      for (const label of parseModelos(row.ensamble.compatibleModels)) if (isN160LegacyLabel(label)) labels.add(label)
      oldLabels.set(row.productId, labels)
    }
    for (const product of removedFi) {
      const labels = new Set(parseModelos(product.compatibleModels).filter(label => label !== fiUnaBujiaLabel))
      if (!N160_LOCAL_MODELS.some(model => labels.has(model.label))) {
        for (const label of oldLabels.get(product.id) ?? []) labels.add(label)
      }
      productModels.set(product.id, labels)
    }
  }

  const changed = [...productModels].flatMap(([id, labels]) => {
    const compatibleModels = [...labels].join(', ') || null
    return productsById.get(id)!.compatibleModels === compatibleModels ? [] : [{ id, compatibleModels }]
  })
  const legacyTransferred = changed.filter(({ id }) => parseModelos(productsById.get(id)!.compatibleModels).some(isN160LegacyLabel)).length
  const legacyPending = products.filter(product => !productModels.has(product.id) && parseModelos(product.compatibleModels).some(isN160LegacyLabel)).length

  if (apply) {
    if (newProducts.length) {
      await tx.product.createMany({ data: newProducts })
      const created = await tx.product.findMany({ where: { bajajCode: { in: newProducts.map(p => p.bajajCode!) } }, select: { id: true, bajajCode: true } })
      for (const product of created) matchedCodes.set(product.bajajCode!, product.id)
    }
    for (const { id, compatibleModels } of changed) await tx.product.update({ where: { id }, data: { compatibleModels } })
    const capId = matchedCodes.get(capCode)
    if (capId) await tx.product.updateMany({ where: { id: capId, nameEs: 'Tapa de tanque' }, data: { nameEs: capName } })
  }

  let assembliesCreated = 0
  let linksCreated = 0
  let imagesUpdated = 0
  let groupsCorrected = 0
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
    if (id && assembly.parts.some(parte => parte[6]?.startsWith('Calcomanías · '))) {
      for (const grupo of new Set(assembly.parts.map(parte => parte[6]).filter(g => g?.startsWith('Calcomanías · ')))) {
        const groupName = grupo!.replace('Calcomanías · ', 'Calcoman?as ? ')
        const where = { ensambleId: id, groupName }
        groupsCorrected += apply
          ? (await tx.ensambleComponente.updateMany({ where, data: { groupName: grupo } })).count
          : await tx.ensambleComponente.count({ where })
      }
    }
    if (apply && id) {
      if (assembly.key === 'petrol tank and lock set') {
        await tx.ensamble.updateMany({ where: { id, nameEs: 'Tanque de gasolina y cerraduras' }, data: { nameEs: names[assembly.key] } })
      }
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
  return { assembliesCreated, linksCreated, imagesUpdated, groupsCorrected, newProducts: newProducts.length, reusedProducts: productModels.size,
    changedProducts: changed.length, legacyTransferred, legacyPending, ambiguousCodes: ambiguous.sort(), assemblyChanges }
}

async function main() {
  try { process.loadEnvFile() } catch {}
  const apply = process.argv.includes('--apply')
  const auditar = process.argv.includes('--auditar-catalogo')
  if (auditar && apply) throw new Error('La auditoría del catálogo es de solo lectura.')
  const manuals: Manual[] = JSON.parse(await readFile(new URL('./data/n160-latam.json', import.meta.url), 'utf8'))
  const assemblies = readAssemblies(manuals)
  const previousFile = process.argv.find(arg => arg.startsWith('--replace-from='))?.slice('--replace-from='.length)
  const previous = previousFile ? readAssemblies(JSON.parse(await readFile(previousFile, 'utf8')), true) : []
  const url = auditar ? process.env.DATABASE_URL : process.env.DIRECT_URL || process.env.DATABASE_URL
  if (!url) throw new Error('Falta DIRECT_URL o DATABASE_URL.')
  const db = new PrismaClient({ datasources: { db: { url } } })
  try {
    if (auditar) {
      console.log(JSON.stringify(await auditarCatalogo(db, assemblies)))
      return
    }
    const summary = await db.$transaction(tx => migrate(tx, [...assemblies, sharedCap, n250StandardTank], apply, previous), { timeout: 120_000, isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
    console.log(JSON.stringify({ applied: apply, ...summary, models: manuals.map(manual => ({ model: manual.model,
      sections: manual.sections.length, manualRows: manual.sections.reduce((sum, section) => sum + section.parts.length, 0),
      pendingAlternatives: manual.alternatives.length })) }, null, 2))
  } finally {
    await db.$disconnect()
  }
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
