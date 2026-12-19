// ─────────────────────────────────────────────────────────────────────────────
// Selectores centralizados de Facebook Marketplace (ES + EN).
//
// Facebook cambia clases CSS ofuscadas con frecuencia, por eso TODOS los selectores
// acá se apoyan en `role`, `aria-label`, `placeholder` y texto visible. Si Facebook
// cambia una etiqueta de la UI, solo hay que ajustar este archivo.
// ─────────────────────────────────────────────────────────────────────────────

import type { Locator, Page } from 'playwright-core'

export const FB_URLS = {
  home: 'https://www.facebook.com/',
  marketplace: 'https://www.facebook.com/marketplace/',
  createItem: 'https://www.facebook.com/marketplace/create/item',
  selling: 'https://www.facebook.com/marketplace/you/selling',
  editItem: (listingId: string) =>
    `https://www.facebook.com/marketplace/edit/?listing_id=${encodeURIComponent(listingId)}`,
} as const

export const FB_PATRONES = {
  // Campos del formulario de creación / edición
  titulo: /^(t[ií]tulo|title)$/i,
  precio: /^(precio|price)$/i,
  categoria: /^(categor[ií]a|category)$/i,
  estado: /^(estado|condici[oó]n|condition)$/i,
  descripcion: /^(descripci[oó]n|description)\b/i,
  etiquetas: /etiquetas\s+de\s+productos?|product\s+tags/i,
  sku: /^sku\b/i,
  masDetalles: /m[aá]s\s+detalles|more\s+details/i,
  ubicacion: /^(ubicaci[oó]n|location)$/i,
  encuentroPublico: /encuentro\s+en\s+(un\s+)?lugar\s+p[uú]blico|public\s+meetup/i,
  promocionar: /promocionar(\s+publicaci[oó]n)?|boost\s+listing/i,

  // Opciones por defecto de categoría (repuestos / autopartes / miscelánea como respaldo)
  categoriasPreferidas: [
    /piezas\s+de\s+autom[oó]viles/i,
    /autopartes/i,
    /repuestos/i,
    /accesorios\s+para\s+veh[ií]culos/i,
    /auto\s*parts/i,
    /vehicle\s+parts/i,
    /miscel[aá]nea|varios|miscellaneous/i,
  ],

  // Condición
  condicionNuevo: /^(nuevo|new)$/i,
  condicionUsado: /usado.*como\s+nuevo|used.*like\s+new|usado|used/i,

  // Botones de flujo
  siguiente: /^(siguiente|next)$/i,
  publicar: /^(publicar|publish)$/i,
  actualizar: /^(actualizar|guardar|update|save)$/i,

  // Acciones en "Tus publicaciones" (/marketplace/you/selling)
  marcarAgotado: /marcar\s+como\s+agotado|mark\s+as\s+out\s+of\s+stock|marcar\s+como\s+pendiente/i,
  marcarVendido: /marcar\s+como\s+vendido|mark\s+as\s+sold/i,
  marcarDisponible: /marcar\s+como\s+disponible|mark\s+as\s+available|volver\s+a\s+publicar|relist/i,
  editarPublicacion: /editar\s+publicaci[oó]n|edit\s+listing/i,
  masOpciones: /m[aá]s\s+opciones|more\s+options|m[aá]s/i,
  confirmarModal: /^(confirmar|listo|siguiente|omitir|no\s+vendido|skip|done|confirm)$/i,

  // Señales de alerta / bloqueo (disparan fail-fast)
  checkpointUrl: /\/checkpoint\/|\/login\/|\/two_step_verification\/|\/recover\//i,
  textoBloqueo:
    /confirma\s+tu\s+identidad|confirm\s+your\s+identity|cuenta\s+inhabilitada|account\s+disabled|no\s+puedes\s+usar\s+marketplace|can't\s+use\s+marketplace|comprobaci[oó]n\s+de\s+seguridad|security\s+check|suspicious\s+activity|actividad\s+sospechosa/i,
} as const

/** Devuelve el primer locator visible dentro de una lista de candidatos, o null. */
export async function primeroVisible(
  candidatos: Locator[],
  timeoutPorCandidatoMs = 2_500,
): Promise<Locator | null> {
  for (const loc of candidatos) {
    try {
      const first = loc.first()
      await first.waitFor({ state: 'visible', timeout: timeoutPorCandidatoMs })
      return first
    } catch {
      // probar siguiente candidato
    }
  }
  return null
}

/** Input de subida de fotos en Marketplace (suele estar oculto en el DOM). */
export function inputFotos(page: Page): Locator {
  return page.locator('input[type="file"][accept*="image"], input[type="file"]').first()
}

export function candidatosCampoTexto(page: Page, patron: RegExp): Locator[] {
  return [
    page.getByLabel(patron),
    page.getByRole('textbox', { name: patron }),
    page.getByPlaceholder(patron),
    page.locator('label').filter({ hasText: patron }).locator('input, textarea'),
  ]
}

export function candidatosDropdown(page: Page, patron: RegExp): Locator[] {
  return [
    page.getByLabel(patron),
    page.getByRole('combobox', { name: patron }),
    page.getByRole('button', { name: patron }),
  ]
}

export function candidatosBoton(page: Page, patron: RegExp): Locator[] {
  return [
    page.getByRole('button', { name: patron }),
    page.locator('[role="button"]').filter({ hasText: patron }),
  ]
}

export function candidatosMenuItem(page: Page, patron: RegExp): Locator[] {
  return [
    page.getByRole('menuitem', { name: patron }),
    page.getByRole('button', { name: patron }),
    page.locator('[role="menuitem"], [role="button"]').filter({ hasText: patron }),
  ]
}
