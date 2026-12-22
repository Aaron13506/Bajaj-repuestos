import manuales from '../scripts/data/n160-latam.json'
import registro from '../scripts/data/n160-laminas.json'
import manualesN250 from '../scripts/data/n250-latam.json'
import registroN250 from '../scripts/data/n250-laminas.json'
import { codigoBajajCanonico } from './codigos-bajaj-confirmados'
import { N160_LOCAL_MODELS, N250_LOCAL_MODELS } from './modelo'
import { laminaOriginalDe } from './originales-despiece'

const fuentes = {
  'carburada-v1': 'N160 Carb V1',
  'carburada-v2': 'N160 Carb V2',
  'fi-2025': 'N160 FI · abril 2025',
  'ba020': 'Boletín UMA BA020',
  'n250-uma': 'N250 Base · Grupo UMA',
  'n250-ug': 'N250 UG (USD) · Bajaj 2024',
} as const

type Fuente = keyof typeof fuentes
type Fila = [pagina: number, posicion: string, codigo: string, cantidad: number, nombre: string, origen: string, grupo?: string]
type Manual = { model: string; sections: { key: string; title: string; parts: Fila[] }[]; alternatives: [string, string, string][] }
type Cotejo = 'posicion' | 'pagina' | 'boletin'

export interface ReferenciaLamina {
  modelo: string
  pagina: number
  posicion: string
  codigo: string
  nombre: string
  fuente: string
  url: string | null
  urlOriginal?: string | null
  tablaUrl?: string | null
  cotejo: Cotejo | null
  documento?: string
}

interface Despiece {
  modelos: string[]
  piezas: Map<string, ReferenciaLamina[]>
  pendientes: string[]
}

const imagenes = new Set(registro.pages)
const cotejos: Readonly<Record<string, Cotejo | undefined>> = registro.checks as Record<string, Cotejo>
const imagenesN250 = new Set(registroN250.pages)
const cotejosN250: Readonly<Record<string, Cotejo | undefined>> = registroN250.checks as Record<string, Cotejo>
const modelos = [...N160_LOCAL_MODELS, ...N250_LOCAL_MODELS]

function s3BaseDespieces(): string {
  return process.env.S3_PUBLIC_BASE_URL?.trim().replace(/\/+$/, '') ?? ''
}

function conPrefijo(ruta: string | null | undefined, base: string): string | null {
  if (!ruta) return null
  return base && ruta.startsWith('/despieces/') ? `${base}${ruta}` : ruta
}

function clavePieza(codigo: string, grupo: string) {
  return `${grupo}:${codigoBajajCanonico(codigo)}`
}

function fuenteDe(model: string): Fuente {
  if (model === 'PULSAR_N160_CARB_ANALOGICA') return 'carburada-v1'
  if (model === 'PULSAR_N160_CARB_DIGITAL') return 'carburada-v2'
  if (model === 'PULSAR_N250_ESTANDAR_VE') return 'n250-uma'
  if (model === 'PULSAR_N250_UG_VE') return 'n250-ug'
  return 'fi-2025'
}

const LAMINAS_COLOR: Readonly<Record<string, string>> = {
  'n160:carburada-v1:red painted parts': '/despieces/n160/carburada-red-painted.webp',
  'n160:carburada-v2:red painted parts': '/despieces/n160/carburada-red-painted.webp',
  'n160:carburada-v1:white painted parts': '/despieces/n160/carburada-white-painted.webp',
  'n160:carburada-v2:white painted parts': '/despieces/n160/carburada-white-painted.webp',
  'n160:carburada-v1:blue painted parts': '/despieces/n160/carburada-blue-painted.webp',
  'n160:carburada-v2:blue painted parts': '/despieces/n160/carburada-blue-painted.webp',
  'n250:n250-ug:red painted parts': '/despieces/n250/n250-ug-red-painted.webp',
}

function referencia(
  modelo: string,
  fuente: Fuente,
  parte: Fila,
  carpeta: 'n160' | 'n250' = 'n160',
  seccionKey = '',
): ReferenciaLamina {
  const [pagina, posicion, codigo, , nombre, origen] = parte
  const b1 = origen.startsWith('B1JRF79V')
  const fi25Ref = origen.startsWith('FI 2025')
  const imagen = b1 ? 'fi-2025:69' : fi25Ref ? `fi-2025:${pagina}` : `${fuente}:${pagina}`
  const esN250 = carpeta === 'n250'
  const setImgs = esN250 ? imagenesN250 : imagenes
  const mapCotejos = esN250 ? cotejosN250 : cotejos
  const cotejo = (!esN250 && fuente === 'n250-uma') || b1 ? 'posicion' : mapCotejos[`${imagen}:${posicion}:${codigo}`] ?? null
  const urlColor = seccionKey ? LAMINAS_COLOR[`${carpeta}:${fuente}:${seccionKey}`] : undefined
  const baseUrl = setImgs.has(imagen) ? `/despieces/${carpeta}/${imagen.replace(':', '-')}.webp` : null
  const url = urlColor ?? baseUrl
  const tablaUrl = baseUrl ? (baseUrl.includes('/ba020-') ? baseUrl : baseUrl.replace(/\.webp$/, '-tabla.webp')) : null
  return {
    modelo,
    pagina: b1 ? 69 : pagina,
    posicion,
    codigo,
    nombre,
    fuente: fi25Ref ? fuentes['fi-2025'] : fuentes[fuente],
    url,
    urlOriginal: laminaOriginalDe(url),
    tablaUrl,
    cotejo,
    documento: b1
      ? 'Bajaj B1JRF79V, lámina 52 · dibujo FI 2025'
      : fi25Ref
        ? 'Confirmación física V1 · dibujo FI 2025'
        : origen.includes('BA020')
          ? 'Cruce de código según boletín UMA BA020 · dibujo FI 2025'
          : undefined,
  }
}

function cargarManuales(lista: Manual[], carpeta: 'n160' | 'n250') {
  const grupoSecciones = new Map<string, { titulo: string; ficha: Despiece }>()
  for (const manual of lista) {
    for (const section of manual.sections) {
      const partes = section.parts.map(([, posicion, codigo, cantidad, , , grupo]) => `${posicion}:${codigoBajajCanonico(codigo)}:${cantidad}:${grupo ?? ''}`).sort()
      const variante = section.key === 'petrol tank and lock set' ? manual.model : ''
      const firma = `${section.key}|${variante}|${partes.join(',')}`
      const { ficha, titulo } = grupoSecciones.get(firma) ?? {
        titulo: section.title,
        ficha: { modelos: [], piezas: new Map<string, ReferenciaLamina[]>(), pendientes: [] },
      }
      ficha.modelos.push(manual.model)
      for (const parte of section.parts) {
        const key = clavePieza(parte[2], parte[6] ?? '')
        const prev = ficha.piezas.get(key) ?? []
        ficha.piezas.set(key, [...prev, referencia(manual.model, fuenteDe(manual.model), parte, carpeta, section.key)])
      }
      for (const [key, pos, codigo] of manual.alternatives) {
        if (key === section.key || (section.key === 'black painted parts' && key === 'painted fuel tank')) {
          ficha.pendientes.push(`${pos} · ${codigo}`)
        }
      }
      grupoSecciones.set(firma, { titulo, ficha })
    }
  }
  return grupoSecciones
}

const secciones = cargarManuales(manuales as Manual[], 'n160')
const seccionesN250 = cargarManuales(manualesN250 as Manual[], 'n250')

function construirFichas(base: string): Map<string, Despiece> {
  const destino = new Map<string, Despiece>()
  const prefijarRef = (ref: ReferenciaLamina): ReferenciaLamina => ({
    ...ref,
    url: conPrefijo(ref.url, base),
    urlOriginal: conPrefijo(ref.urlOriginal, base),
    tablaUrl: conPrefijo(ref.tablaUrl, base),
  })
  const guardarEn = (titulo: string, ficha: Despiece) => {
    const etiquetas = ficha.modelos.map(id => modelos.find(modelo => modelo.id === id)?.label)
    const piezas = new Map<string, ReferenciaLamina[]>()
    for (const [k, refs] of ficha.piezas) piezas.set(k, refs.map(prefijarRef))
    destino.set(`${titulo} | ${etiquetas.join(' / ')}`, { ...ficha, piezas })
  }

  for (const { titulo, ficha } of secciones.values()) guardarEn(titulo, ficha)
  for (const { titulo, ficha } of seccionesN250.values()) guardarEn(titulo, ficha)

  const n250 = 'PULSAR_N250_ESTANDAR_VE'
  const tapa: Fila = [54, '16', '56JRQ74X', 1, 'Tapa de tanque negra sin EVAP', 'Grupo UMA N250']
  const refTapa = clavePieza(tapa[2], '')
  const refTapaN160 = [...secciones.values()].flatMap(({ ficha }) => ficha.piezas.get(refTapa) ?? [])
  guardarEn(tapa[4], {
    modelos: [...N160_LOCAL_MODELS.map(m => m.id), n250],
    piezas: new Map([[refTapa, [...refTapaN160, referencia(n250, 'n250-uma', tapa)]]]),
    pendientes: [],
  })
  const tanque: Fila = [69, '1', '52JR0496', 1, 'Tanque Negro Brooklyn', 'Grupo UMA N250']
  guardarEn('Tanque Negro Brooklyn · sin EVAP', {
    modelos: [n250],
    piezas: new Map([[clavePieza(tanque[2], ''), [referencia(n250, 'n250-uma', tanque)]]]),
    pendientes: [],
  })
  return destino
}

let cacheFichas: { base: string; fichas: Map<string, Despiece> } | null = null
function obtenerFichas(): Map<string, Despiece> {
  const base = s3BaseDespieces()
  if (!cacheFichas || cacheFichas.base !== base) {
    cacheFichas = { base, fichas: construirFichas(base) }
  }
  return cacheFichas.fichas
}

export function despieceEnsamble(nombreEn: string) {
  return obtenerFichas().get(nombreEn)
}

export function referenciasDeComponente(despiece: Despiece | undefined, componente: {
  groupName: string
  product: { bajajCode: string | null; altSku?: string | null }
}) {
  if (!despiece) return []
  const { bajajCode, altSku } = componente.product
  return (bajajCode && despiece.piezas.get(clavePieza(bajajCode, componente.groupName))) ||
    (altSku && despiece.piezas.get(clavePieza(altSku, componente.groupName))) || []
}

export function portadaDespiece(nombreEn: string) {
  const ficha = despieceEnsamble(nombreEn)
  if (!ficha) return null
  const ilustraciones = Array.from(ficha.piezas.values()).flat()
  return ilustraciones.find(ref => ref.url && ref.modelo === ficha.modelos[0])?.url ??
    ilustraciones.find(ref => ref.url)?.url ?? null
}
