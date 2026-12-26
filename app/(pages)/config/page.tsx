import { db } from '@/lib/db'
import { desconectarMercadoLibre, saveConfig } from './actions'
import { TERMINOS_DEFAULTS } from '@/lib/terminos'
import { PIE_PUBLICACION_DEFAULTS } from '@/lib/plantilla-publicacion'
import { toConfigMap, flag } from '@/lib/config'
import { resolveRateTable } from '@/lib/shipping-rates'
import { estadoConexionMl, mlConfigEnv } from '@/lib/mercadolibre'
import { haceTiempo } from '@/lib/utils'
import PendingButton from '@/components/PendingButton'
import { CAMPO_CARGADO, FIELD_META } from './campos'

export const metadata = { title: 'Configuración' }

// Secciones de la pantalla. Una key de FIELD_META que nadie ubicó acá cae en "Otros", no desaparece.
const GRUPOS: { titulo: string; keys: string[]; ancho?: boolean }[] = [
  { titulo: 'Tasas de cambio', keys: ['inr_usd_rate', 'bsd_usd_rate', 'bcv_usd_rate', 'bcv_brecha_pct'] },
  { titulo: 'Ventas y presupuestos', keys: ['default_margin_pct', 'presupuesto_validez_dias', 'reclamo_horas'] },
  { titulo: 'Publicaciones (MercadoLibre y Facebook)', keys: ['ml_tipo_default', 'ml_comision_premium_pct', 'ml_comision_clasica_pct', 'ml_auto_sync', 'ml_pie_publicacion', 'fb_pie_publicacion'], ancho: true },
  { titulo: 'Flete aéreo (Shoppre → Miami → CCS)', keys: ['shoppre_member', 'shoppre_carrier', 'shoppre_insurance_pct', 'shoppre_processing_inr', 'reenvio_kilo_tarifa_inr', 'reenvio_precios', 'reenvio_kilo_en_catalogo', 'reference_weight_kg', 'air_volumetric_divisor', 'caja_sin_pesar_tolerancia_pct', 'miami_caracas_per_ft3'] },
  { titulo: 'Express (Shoppre directo, o por USA con One Way aéreo)', keys: ['express_tope_usd', 'express_margen_pct', 'express_plazo_dias', 'oneway_aereo_usd_lb', 'oneway_aereo_paquete_usd'] },
  { titulo: 'Marítimo CBM (stock propio)', keys: ['cbm_rate_usd', 'cbm_fob_india_usd', 'cbm_min_m3', 'cbm_referencia_m3', 'ensambles_columnas_maritimas'] },
  { titulo: 'Marítimo directo (solo /simular)', keys: ['maritimo_directo_per_ft3', 'maritimo_min_ft3', 'maritimo_fee_usd', 'maritimo_insurance_pct'] },
  { titulo: 'Términos y condiciones', keys: ['terminos_presupuesto', 'terminos_pedido'], ancho: true },
]
const ubicadas = new Set(GRUPOS.flatMap(g => g.keys))
const sueltas = Object.keys(FIELD_META).filter(k => !ubicadas.has(k))
if (sueltas.length > 0) GRUPOS.push({ titulo: 'Otros', keys: sueltas })

export default async function ConfigPage({
  searchParams,
}: {
  searchParams: Promise<{ saved?: string; cron?: string; invalido?: string; ml?: string; ml_user?: string; ml_error?: string }>
}) {
  const { saved, cron, invalido, ml, ml_user, ml_error } = await searchParams
  const invalidos = new Set(invalido?.split(',') ?? [])
  const [rows, mlEstado] = await Promise.all([
    db.config.findMany({ orderBy: { key: 'asc' } }),
    estadoConexionMl(db),
  ])
  const mlEnv = mlConfigEnv()

  // Solo se editan las keys que el código conoce. Las demás filas tienen dueño en otra parte
  // (caja_apertura_* en /contabilidad, shoppre_rates_usd y shoppre_rates_ve_usd el cron) o ya nadie las lee, y como
  // texto libre invitaban a romperlas.
  const guardado = new Map(rows.map(r => [r.key, r]))

  // Cuándo escribió el cron por última vez, tal como estaba la base al abrir esta pantalla.
  // `saveConfig` lo compara contra el `updatedAt` actual para no pisar una tasa que el
  // cron actualizó mientras el formulario estaba abierto.
  const cargado = Math.max(
    0,
    ...rows.filter(r => FIELD_META[r.key]?.cron).map(r => r.updatedAt.getTime()),
  )

  const cfg = toConfigMap(rows)

  // El transportista es una lista cerrada, y las opciones salen de la tabla de tarifas
  // vigente: el nombre tiene que coincidir EXACTO con su clave, porque uno que no está
  // cae en silencio al Duty Free (ver `pasosDe` en lib/shipping-rates.ts) y se costea con
  // otra tarifa sin que nada lo diga. Escrito a mano, un espacio de más bastaba.
  // Se resuelve por request y no se guarda en FIELD_META, que es un módulo compartido.
  const optionsFor = (key: string): string[] | undefined =>
    key === 'shoppre_carrier'
      ? Object.keys(resolveRateTable(cfg).carriers)
      : FIELD_META[key]?.options

  const campo = (key: string) => {
    const meta    = FIELD_META[key]
    const stored  = guardado.get(key)
    const options = optionsFor(key)
    // Los labels no estaban asociados a su campo: el lector anunciaba "editar texto" a secas.
    const id = `cfg-${key}`
    const fuera = invalidos.has(key)
    const control = {
      id,
      name: key,
      'aria-describedby': `${id}-ayuda`,
      'aria-invalid': fuera || undefined,
    }
    const borde = fuera ? 'border-red-400' : 'border-gray-300'
    return (
      <div key={key}>
        <label htmlFor={id} className="block mb-1">
          <span className="text-sm font-medium text-gray-800">
            {meta.label}
          </span>
          <span aria-hidden="true" className="ml-2 font-mono text-xs text-gray-500">{key}</span>
        </label>
        {/* La ayuda es la del código, no la `description` de la fila: esa la escribió el
            seed y quedó vieja (la de shoppre_member todavía pedía escribir "true"). */}
        <p id={`${id}-ayuda`} className="text-xs text-gray-500 mb-2">{meta.hint}</p>
        {meta.cron && (
          <p className="text-xs text-gray-500 mb-2">
            {stored?.updatedAt
              ? `Actualizado ${haceTiempo(stored.updatedAt)} — cron horario (pnpm fx:update)`
              : 'Todavía no lo actualizó el cron'}
          </p>
        )}
        {meta.boolean ? (
          <label className="flex items-center gap-2 text-sm text-gray-800">
            {/* Destildado el checkbox no manda nada: el hidden es el que guarda el
                "false". saveConfig se queda con el último valor de la key. */}
            <input type="hidden" name={key} value="false" />
            <input
              type="checkbox"
              {...control}
              value="true"
              defaultChecked={flag(cfg, key, meta.booleanDefault ?? false)}
              className="accent-brand-600 h-4 w-4"
            />
            {/* Texto fijo: esto es un Server Component, así que no puede seguir
                al check. Lo que vale es el estado del cuadrito. */}
            <span>{meta.checkLabel ?? 'Activado'}</span>
          </label>
        ) : meta.multiline ? (
          <textarea
            {...control}
            rows={8}
            defaultValue={stored?.value || TERMINOS_DEFAULTS[key] || PIE_PUBLICACION_DEFAULTS[key] || ''}
            className={`w-full border ${borde} rounded-lg px-3 py-2 text-sm leading-relaxed focus:ring-2 focus:ring-brand-500 focus:border-brand-500`}
          />
        ) : options ? (
          <select
            {...control}
            defaultValue={stored?.value || options[0]}
            className={`w-full border ${borde} rounded-lg px-3 py-2 text-sm bg-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500`}
          >
            {options.map(o => <option key={o} value={o}>{o}</option>)}
          </select>
        ) : (
          <input
            type="text"
            inputMode={meta.rango ? 'decimal' : undefined}
            {...control}
            defaultValue={stored?.value}
            className={`w-full border ${borde} rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500`}
          />
        )}
      </div>
    )
  }

  return (
    <div className="max-w-6xl">
      <h1 className="text-2xl font-bold text-gray-900 mb-6">Configuración</h1>

      {saved === '1' && (
        <div role="status" className="mb-6 bg-green-50 border border-green-200 text-green-800 rounded-lg px-4 py-3 text-sm font-medium">
          Cambios guardados correctamente.
        </div>
      )}
      {saved === '0' && (
        <div role="status" className="mb-6 bg-gray-50 border border-gray-200 text-gray-700 rounded-lg px-4 py-3 text-sm font-medium">
          No había nada que guardar: ningún valor cambió.
        </div>
      )}
      {invalido && (
        <div role="alert" className="mb-6 bg-red-50 border border-red-200 text-red-800 rounded-lg px-4 py-3 text-sm">
          No se guardó nada: {invalido.split(',').map(k => {
            const m = FIELD_META[k]
            return m?.rango ? `${m.label} (entre ${m.rango[0]} y ${m.rango[1] === Infinity ? '∞' : m.rango[1]})` : m?.valido ? `${m.label} (no es una tabla JSON válida)` : k
          }).join(' · ')} {invalido.split(',').length === 1 ? 'está' : 'están'} fuera de rango. Los seguros van en
          fracción (0.03 = 3%).
        </div>
      )}
      {cron && (
        <div className="mb-6 bg-amber-50 border border-amber-200 text-amber-800 rounded-lg px-4 py-3 text-sm">
          El cron actualizó <span className="font-mono">{cron.split(',').join(', ')}</span> mientras tenías esta pantalla abierta; no se pisaron.
        </div>
      )}
      {ml === 'conectado' && (
        <div role="status" className="mb-6 bg-green-50 border border-green-200 text-green-800 rounded-lg px-4 py-3 text-sm font-medium">
          Cuenta de MercadoLibre conectada correctamente{ml_user ? ` (${ml_user})` : ''}. Ya podés sincronizar desde /publicaciones o con <span className="font-mono">pnpm ml:sync</span>.
        </div>
      )}
      {ml === 'desconectado' && (
        <div role="status" className="mb-6 bg-gray-50 border border-gray-200 text-gray-700 rounded-lg px-4 py-3 text-sm font-medium">
          Se desconectó la cuenta de MercadoLibre y se borraron los tokens locales.
        </div>
      )}
      {ml_error && (
        <div role="alert" className="mb-6 bg-red-50 border border-red-200 text-red-800 rounded-lg px-4 py-3 text-sm">
          MercadoLibre: {ml_error}
        </div>
      )}

      {/* Conexión OAuth 2.0 de MercadoLibre Venezuela (fuera del <form> de Config para no anidar formularios) */}
      <section className="mb-6 bg-white rounded-xl shadow-sm border border-gray-100 p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-gray-900 uppercase tracking-wide">
                Conexión MercadoLibre Venezuela (API oficial)
              </h2>
              {mlEstado.conectado ? (
                <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-green-100 text-green-800">
                  Conectada
                </span>
              ) : mlEstado.envConfigurado ? (
                <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-100 text-amber-900">
                  Sin conectar
                </span>
              ) : (
                <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">
                  Faltan variables
                </span>
              )}
            </div>
            {mlEstado.conectado ? (
              <p className="text-xs text-gray-600">
                Usuario ML: <span className="font-mono font-medium">{mlEstado.externalUserId ?? '—'}</span>
                {mlEstado.updatedAt && <> · Token actualizado {haceTiempo(mlEstado.updatedAt)}</>}
                {mlEstado.tieneRefreshToken ? ' · Renovación automática activa' : ' · Sin refresh_token (reconectar)'}
              </p>
            ) : mlEnv ? (
              <p className="text-xs text-gray-600">
                Credenciales de app detectadas. Redirect URI:{' '}
                <span className="font-mono">{mlEnv.redirectUri}</span>
              </p>
            ) : (
              <p className="text-xs text-gray-500">
                Definí <span className="font-mono">ML_CLIENT_ID</span>, <span className="font-mono">ML_CLIENT_SECRET</span> y{' '}
                <span className="font-mono">ML_REDIRECT_URI</span> (o <span className="font-mono">APP_URL</span>) en el archivo de entorno del servidor para activar la conexión OAuth.
              </p>
            )}
          </div>

          <div className="flex items-center gap-2">
            {mlEstado.envConfigurado && (
              <a
                href="/api/ml/auth"
                className="px-4 py-2 rounded-lg text-xs font-medium bg-yellow-400 text-gray-900 hover:bg-yellow-500 transition-colors"
              >
                {mlEstado.conectado ? 'Reconectar MercadoLibre' : 'Conectar cuenta de MercadoLibre'}
              </a>
            )}
            {mlEstado.conectado && (
              <form action={desconectarMercadoLibre}>
                <PendingButton className="px-3 py-2 rounded-lg text-xs font-medium border border-gray-300 text-gray-700 hover:bg-gray-50 transition-colors">
                  Desconectar
                </PendingButton>
              </form>
            )}
          </div>
        </div>
      </section>

      <form action={saveConfig}>
        <input type="hidden" name={CAMPO_CARGADO} value={cargado} />
        <div className="grid gap-6 lg:grid-cols-2 items-start">
          {GRUPOS.map(g => (
            <section
              key={g.titulo}
              className={`bg-white rounded-xl shadow-sm border border-gray-100 p-4 sm:p-6 ${g.ancho ? 'lg:col-span-2' : ''}`}
            >
              <h2 className="text-sm font-semibold text-gray-900 uppercase tracking-wide mb-4">{g.titulo}</h2>
              <div className={`grid gap-5 ${g.ancho ? 'lg:grid-cols-2' : ''}`}>
                {g.keys.map(campo)}
              </div>
            </section>
          ))}
        </div>

        <div className="mt-6 flex justify-end">
          <PendingButton className="bg-brand-600 text-white px-6 py-2 rounded-lg text-sm font-medium hover:bg-brand-700 transition-colors">
            Guardar cambios
          </PendingButton>
        </div>
      </form>
    </div>
  )
}
