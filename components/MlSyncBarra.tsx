'use client'

import Link from 'next/link'
import { useState, useTransition } from 'react'
import { sincronizarColaMlAction } from '@/app/(pages)/publicaciones/actions'

interface MlSyncBarraProps {
  conectado: boolean
  envConfigurado: boolean
  externalUserId: string | null
  autoSyncActivo: boolean
  pendientesTotal: number
  pendientesActivas: number
}

export default function MlSyncBarra({
  conectado,
  envConfigurado,
  externalUserId,
  autoSyncActivo,
  pendientesTotal,
  pendientesActivas,
}: MlSyncBarraProps) {
  const [pending, startTransition] = useTransition()
  const [mensaje, setMensaje] = useState<string | null>(null)
  const [aviso, setAviso] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  function ejecutar(soloActivas: boolean) {
    setMensaje(null)
    setAviso(null)
    setError(null)
    startTransition(async () => {
      try {
        const r = await sincronizarColaMlAction(soloActivas)
        if (r.ok) {
          setMensaje(r.mensaje)
          if (r.aviso) setAviso(r.aviso)
        } else {
          setError(r.error)
        }
      } catch {
        setError('No se pudo completar la sincronización con MercadoLibre.')
      }
    })
  }

  return (
    <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-semibold text-gray-900">MercadoLibre API:</span>
          {conectado ? (
            <>
              <span className="px-2 py-0.5 rounded-full bg-green-100 text-green-800 font-semibold">
                Conectada{externalUserId ? ` (#${externalUserId})` : ''}
              </span>
              <span className={`px-2 py-0.5 rounded-full font-medium ${
                autoSyncActivo ? 'bg-brand-100 text-brand-800' : 'bg-gray-100 text-gray-600'
              }`}>
                Auto-sync cron: {autoSyncActivo ? 'activo' : 'apagado'}
              </span>
            </>
          ) : (
            <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 font-medium">
              {envConfigurado ? 'Sin conectar (OAuth pendiente)' : 'Sin configurar en entorno'}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {conectado ? (
            <>
              {pendientesActivas > 0 && pendientesActivas < pendientesTotal && (
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => ejecutar(true)}
                  className="px-3 py-1.5 rounded-lg border border-gray-300 text-gray-800 font-medium hover:bg-gray-50 disabled:opacity-50"
                >
                  {pending ? 'Sincronizando…' : `Solo precios y pausas (${pendientesActivas})`}
                </button>
              )}
              <button
                type="button"
                disabled={pending || pendientesTotal === 0}
                onClick={() => ejecutar(false)}
                className="px-3.5 py-1.5 rounded-lg bg-yellow-400 text-gray-900 font-semibold hover:bg-yellow-500 disabled:opacity-40 transition-colors"
              >
                {pending
                  ? 'Sincronizando MercadoLibre…'
                  : pendientesTotal > 0
                    ? `Sincronizar MercadoLibre (${pendientesTotal})`
                    : 'MercadoLibre al día'}
              </button>
            </>
          ) : (
            <Link
              href={envConfigurado ? '/api/ml/auth' : '/config'}
              className="px-3.5 py-1.5 rounded-lg bg-yellow-400 text-gray-900 font-semibold hover:bg-yellow-500 transition-colors"
            >
              {envConfigurado ? 'Conectar cuenta de MercadoLibre' : 'Configurar MercadoLibre →'}
            </Link>
          )}
        </div>
      </div>

      {mensaje && (
        <p role="status" className="text-xs text-green-800 bg-green-50 border border-green-200 rounded-lg px-3 py-2 font-medium">
          {mensaje}
        </p>
      )}
      {aviso && (
        <p className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
          Aviso: {aviso}
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
          {error}
        </p>
      )}
    </div>
  )
}
