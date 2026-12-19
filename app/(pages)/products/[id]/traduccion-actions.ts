'use server'

import { applyTraducciones, type TraduccionesResult } from '@/lib/traducciones'
import { revalidatePath } from 'next/cache'

// OJO: en módulos 'use server' no re-exportar tipos (`export type`), por el mismo motivo
// que en measure-actions.ts. El tipo se importa desde `@/lib/traducciones`.
export async function updateTraducciones(
  _prev: TraduccionesResult,
  formData: FormData,
): Promise<TraduccionesResult> {
  const result = await applyTraducciones((formData.get('json') as string) ?? '')

  if (result.productosActualizados > 0 || result.ensamblesActualizados > 0) {
    revalidatePath('/products')
    revalidatePath('/groups')
    revalidatePath('/presupuestos')
    revalidatePath('/ventas')
    revalidatePath('/publicaciones')

    for (const path of ((formData.get('revalidate') as string) ?? '').split(',')) {
      const clean = path.trim()
      if (clean.startsWith('/')) revalidatePath(clean)
    }
  }

  return result
}
