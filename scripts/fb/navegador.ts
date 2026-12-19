// ─────────────────────────────────────────────────────────────────────────────
// Control de Chrome persistente (Playwright) y acciones sobre Facebook Marketplace.
//
// Principios anti-bloqueo:
//  - Siempre Chrome real (`channel: 'chrome'`) en modo visible (`headless: false`)
//    desde tu PC con IP residencial y perfil persistente (`./.fb-profile`).
//  - Pausas aleatorias humanas entre acciones y entre publicaciones.
//  - Fail-fast ante cualquier señal de login, checkpoint, captcha o restricción:
//    captura screenshot en `./.fb-debug/` y corta la tanda de inmediato.
// ─────────────────────────────────────────────────────────────────────────────

import fs from 'node:fs/promises'
import path from 'node:path'
import { chromium, type BrowserContext, type Locator, type Page } from 'playwright-core'
import {
  extraerExternalIdFacebook,
  normalizarUrlItemFacebook,
  urlEdicionFacebook,
  type TareaFacebookDTO,
} from '../../lib/facebook-worker'
import {
  candidatosBoton,
  candidatosCampoTexto,
  candidatosDropdown,
  candidatosMenuItem,
  FB_PATRONES,
  FB_URLS,
  inputFotos,
  primeroVisible,
} from './selectores'

export class ErrorFatalFacebook extends Error {
  screenshotPath: string | null
  constructor(message: string, screenshotPath: string | null = null) {
    super(message)
    this.name = 'ErrorFatalFacebook'
    this.screenshotPath = screenshotPath
  }
}

export class ErrorItemFacebook extends Error {
  screenshotPath: string | null
  constructor(message: string, screenshotPath: string | null = null) {
    super(message)
    this.name = 'ErrorItemFacebook'
    this.screenshotPath = screenshotPath
  }
}

export function rutaPerfilFacebook(): string {
  const custom = process.env.FB_PROFILE_DIR?.trim()
  return custom ? path.resolve(process.cwd(), custom) : path.resolve(process.cwd(), '.fb-profile')
}

export function rutaDebugFacebook(): string {
  return path.resolve(process.cwd(), '.fb-debug')
}

export async function pausaHumana(minMs: number, maxMs: number): Promise<number> {
  const realMin = Math.max(0, Math.min(minMs, maxMs))
  const realMax = Math.max(realMin, maxMs)
  const ms = Math.round(realMin + Math.random() * (realMax - realMin))
  await new Promise(resolve => setTimeout(resolve, ms))
  return ms
}

export async function guardarScreenshot(page: Page, etiqueta: string): Promise<string | null> {
  try {
    const dir = rutaDebugFacebook()
    await fs.mkdir(dir, { recursive: true })
    const ts = new Date().toISOString().replace(/[:.]/g, '-')
    const safeTag = etiqueta.replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 48)
    const file = path.join(dir, `${ts}-${safeTag}.png`)
    await page.screenshot({ path: file, fullPage: false })
    return file
  } catch {
    return null
  }
}

/** Abre Chrome con perfil persistente para conservar cookies y sesión 2FA de Facebook. */
export async function abrirNavegadorFacebook(): Promise<{ context: BrowserContext; page: Page }> {
  const userDataDir = rutaPerfilFacebook()
  await fs.mkdir(userDataDir, { recursive: true })

  const executablePath = process.env.FB_CHROME_EXECUTABLE_PATH?.trim() || undefined
  const channelEnv = process.env.FB_CHROME_CHANNEL?.trim()
  const channel = executablePath
    ? undefined
    : ((channelEnv || 'chrome') as 'chrome' | 'msedge' | 'chromium')

  const context = await chromium.launchPersistentContext(userDataDir, {
    headless: false,
    channel,
    executablePath,
    viewport: null,
    locale: 'es-VE',
    args: [
      '--disable-blink-features=AutomationControlled',
      '--start-maximized',
    ],
  })

  const page = context.pages()[0] ?? (await context.newPage())
  page.setDefaultTimeout(20_000)
  return { context, page }
}

/** Verifica que la sesión siga activa y que no haya aparecido checkpoint, captcha ni bloqueo. */
export async function verificarSesionYSeguridad(page: Page, etiqueta: string): Promise<void> {
  const url = page.url()
  if (FB_PATRONES.checkpointUrl.test(url)) {
    const shot = await guardarScreenshot(page, `fatal-url-${etiqueta}`)
    throw new ErrorFatalFacebook(
      `Facebook redirigió a login/checkpoint (${url}). Frenando tanda por seguridad. Corré \`pnpm fb login\` y revisá tu cuenta.`,
      shot,
    )
  }

  // Verificar si apareció el formulario de login embebido
  const loginInput = await page
    .locator('input[name="email"], input[name="pass"]')
    .first()
    .isVisible()
    .catch(() => false)
  if (loginInput) {
    const shot = await guardarScreenshot(page, `fatal-login-${etiqueta}`)
    throw new ErrorFatalFacebook(
      'Sesión de Facebook vencida (apareció pantalla de login). Corré `pnpm fb login` primero.',
      shot,
    )
  }

  const cuerpo = await page
    .locator('body')
    .innerText()
    .then(t => t.slice(0, 4_000))
    .catch(() => '')
  if (FB_PATRONES.textoBloqueo.test(cuerpo)) {
    const shot = await guardarScreenshot(page, `fatal-bloqueo-${etiqueta}`)
    throw new ErrorFatalFacebook(
      'Facebook mostró una verificación de seguridad o restricción de Marketplace. Tanda detenida.',
      shot,
    )
  }
}

async function escribirCampo(locator: Locator, valor: string, tipeoHumano: boolean): Promise<void> {
  await locator.scrollIntoViewIfNeeded().catch(() => {})
  await locator.click()
  await pausaHumana(180, 420)
  await locator.press('Control+A').catch(() => {})
  await locator.press('Backspace').catch(() => {})
  await pausaHumana(100, 260)
  if (tipeoHumano && valor.length <= 80) {
    await locator.pressSequentially(valor, { delay: 35 + Math.floor(Math.random() * 40) })
  } else {
    await locator.fill(valor)
  }
}

async function seleccionarOpcionDropdown(
  page: Page,
  etiquetaDropdown: RegExp,
  patronesOpcion: RegExp[],
  obligatorio: boolean,
): Promise<boolean> {
  const trigger = await primeroVisible(candidatosDropdown(page, etiquetaDropdown), 2_000)
  if (!trigger) {
    if (obligatorio) {
      throw new Error(`No se encontró el selector "${etiquetaDropdown.source}" en el formulario.`)
    }
    return false
  }

  await trigger.scrollIntoViewIfNeeded().catch(() => {})
  await trigger.click()
  await pausaHumana(500, 950)

  for (const pat of patronesOpcion) {
    const opcion = await primeroVisible(
      [
        page.getByRole('option', { name: pat }),
        page.getByRole('menuitem', { name: pat }),
        page.getByRole('button', { name: pat }),
        page.locator('[role="listbox"] [role="option"], [role="menu"] [role="menuitem"], span').filter({ hasText: pat }),
      ],
      1_200,
    )
    if (opcion) {
      await opcion.click()
      await pausaHumana(350, 750)
      return true
    }
  }

  // Cerrar desplegable si no se encontró opción para no tapar los demás campos
  await page.keyboard.press('Escape').catch(() => {})
  return false
}

async function estaMarcado(control: Locator): Promise<boolean> {
  const aria = await control.getAttribute('aria-checked').catch(() => null)
  if (aria === 'true') return true
  if (aria === 'false') return false
  return control.isChecked().catch(() => false)
}

/** Expande el acordeón "Más detalles" solo si está cerrado (sin volver a cerrarlo si ya está abierto). */
async function abrirMasDetallesFb(page: Page): Promise<void> {
  const yaAbierto = await primeroVisible(
    [
      ...candidatosCampoTexto(page, FB_PATRONES.etiquetas),
      ...candidatosCampoTexto(page, FB_PATRONES.sku),
    ],
    800,
  )
  if (yaAbierto) return

  const btnMasDetalles = await primeroVisible(
    [
      ...candidatosBoton(page, FB_PATRONES.masDetalles),
      page.getByText(FB_PATRONES.masDetalles).locator('xpath=ancestor-or-self::*[@role="button"][1]'),
    ],
    2_000,
  )
  if (!btnMasDetalles) return

  const expanded = await btnMasDetalles.getAttribute('aria-expanded').catch(() => null)
  if (expanded === 'true') return

  await btnMasDetalles.scrollIntoViewIfNeeded().catch(() => {})
  await btnMasDetalles.click()
  await pausaHumana(550, 1_000)
}

async function agregarEtiquetasFb(page: Page, etiquetas: readonly string[] | undefined): Promise<boolean> {
  const lista = (etiquetas ?? [])
    .map(t => t.replace(/[\r\n,]+/g, ' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, 20)
  if (lista.length === 0) return true

  await abrirMasDetallesFb(page)
  const campo = await primeroVisible(candidatosCampoTexto(page, FB_PATRONES.etiquetas), 2_200)
  if (!campo) return false

  const contenedor = campo.locator('xpath=ancestor::label[1]')

  await campo.scrollIntoViewIfNeeded().catch(() => {})
  await campo.click()
  await pausaHumana(200, 420)

  for (const tag of lista) {
    await campo.click().catch(() => {})
    await campo.pressSequentially(tag, { delay: 25 + Math.floor(Math.random() * 35) })
    await pausaHumana(150, 320)
    await campo.press('Enter')
    await pausaHumana(240, 480)

    // Verificar que la etiqueta pasó a chip (input vacío); si no, reintentar con Enter global o botón "+"
    const pendiente = (await campo.inputValue().catch(() => '')).trim()
    if (pendiente) {
      await page.keyboard.press('Enter')
      await pausaHumana(220, 420)
      const siguePendiente = (await campo.inputValue().catch(() => '')).trim()
      if (siguePendiente) {
        const btnMas = contenedor.locator('[role="button"], button').last()
        if (await btnMas.isVisible().catch(() => false)) {
          await btnMas.click()
          await pausaHumana(240, 440)
        }
      }
    }
  }
  return true
}

/** Llena el campo interno SKU ("Solo visible para ti") con el código del catálogo para orden interno. */
async function llenarSkuFb(page: Page, sku: string | null | undefined): Promise<boolean> {
  const limpio = sku?.trim()
  if (!limpio) return true

  await abrirMasDetallesFb(page)
  const campoSku = await primeroVisible(candidatosCampoTexto(page, FB_PATRONES.sku), 2_000)
  if (!campoSku) return false

  await escribirCampo(campoSku, limpio, true)
  await pausaHumana(300, 650)
  return true
}

/** Marca la preferencia de entrega "Encuentro en un lugar público" si no estaba marcada. */
async function seleccionarEncuentroPublicoFb(page: Page): Promise<boolean> {
  const checkbox = await primeroVisible(
    [
      page.getByRole('checkbox', { name: FB_PATRONES.encuentroPublico }),
      page.getByLabel(FB_PATRONES.encuentroPublico),
      page
        .getByText(FB_PATRONES.encuentroPublico)
        .locator('xpath=ancestor::div[.//input[@type="checkbox"] or .//*[@role="checkbox"]][1]')
        .locator('input[type="checkbox"], [role="checkbox"]'),
    ],
    2_000,
  )
  if (!checkbox) return false

  await checkbox.scrollIntoViewIfNeeded().catch(() => {})
  if (!(await estaMarcado(checkbox))) {
    await checkbox.click()
    await pausaHumana(280, 580)
  }
  return true
}

/** Apaga el interruptor "Promocionar publicación" si aparece activado. */
async function apagarPromocionarFb(page: Page): Promise<'apagado' | 'ya_apagado' | 'no_presente'> {
  const toggle = await primeroVisible(
    [
      page.getByRole('switch', { name: FB_PATRONES.promocionar }),
      page.getByRole('checkbox', { name: FB_PATRONES.promocionar }),
      page.getByLabel(FB_PATRONES.promocionar),
      page
        .getByText(FB_PATRONES.promocionar)
        .locator('xpath=ancestor::div[.//*[@role="switch"] or .//input[@type="checkbox"] or .//*[@role="checkbox"]][1]')
        .locator('[role="switch"], input[type="checkbox"], [role="checkbox"]'),
    ],
    1_500,
  )
  if (!toggle) return 'no_presente'

  await toggle.scrollIntoViewIfNeeded().catch(() => {})
  if (await estaMarcado(toggle)) {
    await toggle.click()
    await pausaHumana(300, 650)
    return 'apagado'
  }
  return 'ya_apagado'
}

/** Rellena el formulario de creación de anuncio en Marketplace (sin presionar "Publicar" todavía). */
export async function rellenarFormularioCrearFb(
  page: Page,
  tarea: TareaFacebookDTO,
  rutasFotos: string[],
): Promise<{ avisos: string[] }> {
  const avisos: string[] = []

  await page.goto(FB_URLS.createItem, { waitUntil: 'domcontentloaded' })
  await pausaHumana(2_000, 3_500)
  await verificarSesionYSeguridad(page, `crear-${tarea.productId}`)

  // 1. Fotos
  const fileInput = inputFotos(page)
  await fileInput.waitFor({ state: 'attached', timeout: 15_000 })
  await fileInput.setInputFiles(rutasFotos)
  // Esperar carga de miniaturas en Facebook
  await pausaHumana(2_500 + rutasFotos.length * 400, 4_000 + rutasFotos.length * 600)

  // 2. Título
  const campoTitulo = await primeroVisible(candidatosCampoTexto(page, FB_PATRONES.titulo), 3_000)
  if (!campoTitulo) {
    const shot = await guardarScreenshot(page, `sin-titulo-${tarea.productId}`)
    throw new ErrorItemFacebook('No se encontró el campo Título en Marketplace.', shot)
  }
  await escribirCampo(campoTitulo, tarea.titulo, true)
  await pausaHumana(400, 900)

  // 3. Precio (entero USD BCV — Facebook Marketplace no admite decimales)
  const campoPrecio = await primeroVisible(candidatosCampoTexto(page, FB_PATRONES.precio), 3_000)
  if (!campoPrecio) {
    const shot = await guardarScreenshot(page, `sin-precio-${tarea.productId}`)
    throw new ErrorItemFacebook('No se encontró el campo Precio en Marketplace.', shot)
  }
  await escribirCampo(campoPrecio, String(Math.round(tarea.precioEnteroUsd)), true)
  await pausaHumana(450, 950)

  // 4. Categoría
  const catEnv = process.env.FB_CATEGORY?.trim()
  const patronesCat: RegExp[] = catEnv
    ? [new RegExp(catEnv.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), ...FB_PATRONES.categoriasPreferidas]
    : [...FB_PATRONES.categoriasPreferidas]
  const okCat = await seleccionarOpcionDropdown(page, FB_PATRONES.categoria, patronesCat, false)
  if (!okCat) {
    avisos.push('No se pudo elegir Categoría automáticamente (elegila manualmente o definí FB_CATEGORY en .env).')
  }

  // 5. Condición (Nuevo / Usado)
  const patCond = tarea.condicion === 'usado' ? [FB_PATRONES.condicionUsado] : [FB_PATRONES.condicionNuevo]
  const okCond = await seleccionarOpcionDropdown(page, FB_PATRONES.estado, patCond, false)
  if (!okCond) {
    avisos.push('No se pudo elegir Estado/Condición automáticamente.')
  }

  // 6. Abrir "Más detalles" (donde viven Descripción, Etiquetas de productos y SKU)
  await abrirMasDetallesFb(page)

  // 7. Descripción
  const campoDesc = await primeroVisible(candidatosCampoTexto(page, FB_PATRONES.descripcion), 3_000)
  if (!campoDesc) {
    const shot = await guardarScreenshot(page, `sin-desc-${tarea.productId}`)
    throw new ErrorItemFacebook('No se encontró el campo Descripción en Marketplace.', shot)
  }
  await escribirCampo(campoDesc, tarea.descripcion, false)
  await pausaHumana(500, 1_100)

  // 8. Etiquetas de productos (sección dedicada de Marketplace, fuera de la descripción)
  if (tarea.etiquetas && tarea.etiquetas.length > 0) {
    const okTags = await agregarEtiquetasFb(page, tarea.etiquetas)
    if (!okTags) {
      avisos.push('No se encontró el campo Etiquetas de productos en Marketplace (podés agregarlas manualmente).')
    }
  }

  // 9. SKU interno ("Opcional. Solo visible para ti.") — siempre se llena para orden interno
  if (tarea.bajajCode?.trim()) {
    const okSku = await llenarSkuFb(page, tarea.bajajCode)
    if (!okSku) {
      avisos.push(`No se encontró el campo SKU en Marketplace (SKU: ${tarea.bajajCode.trim()}).`)
    }
  }

  // 10. Ubicación opcional (si FB_LOCATION está definido)
  const ubicacion = process.env.FB_LOCATION?.trim()
  if (ubicacion) {
    const campoUbi = await primeroVisible(candidatosCampoTexto(page, FB_PATRONES.ubicacion), 2_000)
    if (campoUbi) {
      await escribirCampo(campoUbi, ubicacion, true)
      await pausaHumana(1_200, 2_000)
      const sugerencia = page.locator('[role="listbox"] [role="option"], ul[role="listbox"] li').first()
      if (await sugerencia.isVisible().catch(() => false)) {
        await sugerencia.click()
        await pausaHumana(400, 800)
      }
    }
  }

  // 11. Preferencias de entrega: marcar "Encuentro en un lugar público"
  const okEncuentro = await seleccionarEncuentroPublicoFb(page)
  if (!okEncuentro) {
    avisos.push('No se encontró la casilla "Encuentro en un lugar público" (marcala manualmente).')
  }

  // 12. Asegurar que "Promocionar publicación" quede apagado
  await apagarPromocionarFb(page)

  await verificarSesionYSeguridad(page, `post-form-${tarea.productId}`)
  return { avisos }
}

/** Hace clic en Siguiente → Publicar en modo `--auto`. */
export async function confirmarPublicacionAutoFb(page: Page, productId: number): Promise<void> {
  // Apagar "Promocionar" también antes de avanzar, por si apareció recién al completar campos.
  await apagarPromocionarFb(page)

  // Facebook suele tener 1 paso "Siguiente" (para sugerir grupos) antes de "Publicar".
  const btnSiguiente = await primeroVisible(candidatosBoton(page, FB_PATRONES.siguiente), 3_000)
  if (btnSiguiente) {
    await btnSiguiente.click()
    await pausaHumana(1_800, 3_200)
    await verificarSesionYSeguridad(page, `siguiente-${productId}`)
    // En algunas cuentas el interruptor "Promocionar" aparece en el segundo paso.
    await apagarPromocionarFb(page)
  }

  const btnPublicar = await primeroVisible(candidatosBoton(page, FB_PATRONES.publicar), 5_000)
  if (!btnPublicar) {
    const shot = await guardarScreenshot(page, `sin-btn-publicar-${productId}`)
    throw new ErrorItemFacebook(
      'No se encontró el botón "Publicar" habilitado (puede faltar un campo obligatorio como Categoría o Ubicación).',
      shot,
    )
  }

  const disabled = await btnPublicar.getAttribute('aria-disabled').catch(() => null)
  if (disabled === 'true') {
    const shot = await guardarScreenshot(page, `btn-publicar-disabled-${productId}`)
    throw new ErrorItemFacebook(
      'El botón "Publicar" está deshabilitado: falta completar algún campo obligatorio en Facebook.',
      shot,
    )
  }

  await btnPublicar.click()
  await pausaHumana(4_500, 7_000)
  await verificarSesionYSeguridad(page, `post-publicar-${productId}`)
}

/**
 * Busca en `/marketplace/you/selling` un anuncio por título para capturar su
 * `externalId` y `externalUrl` reales de Facebook.
 */
export async function buscarListingEnVentasFb(
  page: Page,
  tituloBuscado: string,
): Promise<{ externalId: string; externalUrl: string } | null> {
  try {
    if (!page.url().includes('/marketplace/you/selling')) {
      await page.goto(FB_URLS.selling, { waitUntil: 'domcontentloaded' })
      await pausaHumana(2_200, 3_500)
    }
    const aguja = tituloBuscado.trim().toLowerCase().slice(0, 32)
    if (!aguja) return null

    const enlaces = await page.locator('a[href*="/marketplace/item/"]').all()
    for (const a of enlaces) {
      const texto = (await a.innerText().catch(() => '')).toLowerCase()
      const href = await a.getAttribute('href').catch(() => null)
      if (!href) continue
      if (texto.includes(aguja)) {
        const id = extraerExternalIdFacebook(href)
        if (id) {
          return {
            externalId: id,
            externalUrl: normalizarUrlItemFacebook(id)!,
          }
        }
      }
    }
  } catch {
    // Mejor esfuerzo: si no lo encuentra enseguida, igual se puede reportar sin ID
  }
  return null
}

/** Abre el formulario de edición de un anuncio existente (directo por ID o buscando en Tus publicaciones). */
export async function abrirFormularioEditarFb(
  page: Page,
  tarea: TareaFacebookDTO,
): Promise<{ externalId: string | null; externalUrl: string | null }> {
  const urlDirecta = urlEdicionFacebook(tarea.externalId, tarea.externalUrl)
  if (urlDirecta) {
    await page.goto(urlDirecta, { waitUntil: 'domcontentloaded' })
    await pausaHumana(2_000, 3_500)
    await verificarSesionYSeguridad(page, `editar-${tarea.productId}`)
    return {
      externalId: extraerExternalIdFacebook(urlDirecta),
      externalUrl: normalizarUrlItemFacebook(urlDirecta),
    }
  }

  // Plan B: buscar el anuncio por título en /marketplace/you/selling
  const hallado = await buscarListingEnVentasFb(page, tarea.titulo)
  if (!hallado) {
    const shot = await guardarScreenshot(page, `no-hallado-editar-${tarea.productId}`)
    throw new ErrorItemFacebook(
      `No se encontró la publicación "${tarea.titulo}" en Tus publicaciones ni tenía link guardado.`,
      shot,
    )
  }

  await page.goto(FB_URLS.editItem(hallado.externalId), { waitUntil: 'domcontentloaded' })
  await pausaHumana(2_000, 3_500)
  await verificarSesionYSeguridad(page, `editar-hallado-${tarea.productId}`)
  return hallado
}

/** Aplica cambios de precio (y título/descripción si cambió el contenido) en el formulario de edición abierto. */
export async function aplicarCambiosEdicionFb(
  page: Page,
  tarea: TareaFacebookDTO,
  modoAuto: boolean,
): Promise<void> {
  const campoPrecio = await primeroVisible(candidatosCampoTexto(page, FB_PATRONES.precio), 4_000)
  if (!campoPrecio) {
    const shot = await guardarScreenshot(page, `edit-sin-precio-${tarea.productId}`)
    throw new ErrorItemFacebook('No se encontró el campo Precio en la pantalla de edición.', shot)
  }
  await escribirCampo(campoPrecio, String(Math.round(tarea.precioEnteroUsd)), true)
  await pausaHumana(450, 950)

  if (tarea.cambios.includes('contenido')) {
    const campoTitulo = await primeroVisible(candidatosCampoTexto(page, FB_PATRONES.titulo), 2_000)
    if (campoTitulo) {
      await escribirCampo(campoTitulo, tarea.titulo, true)
      await pausaHumana(350, 750)
    }
    const campoDesc = await primeroVisible(candidatosCampoTexto(page, FB_PATRONES.descripcion), 2_000)
    if (campoDesc) {
      await escribirCampo(campoDesc, tarea.descripcion, false)
      await pausaHumana(400, 850)
    }
  }

  if (modoAuto) {
    const btnGuardar = await primeroVisible(candidatosBoton(page, FB_PATRONES.actualizar), 4_000)
    if (!btnGuardar) {
      const shot = await guardarScreenshot(page, `edit-sin-guardar-${tarea.productId}`)
      throw new ErrorItemFacebook('No se encontró el botón "Actualizar / Guardar" en la edición.', shot)
    }
    await btnGuardar.click()
    await pausaHumana(3_000, 5_000)
    await verificarSesionYSeguridad(page, `post-editar-${tarea.productId}`)
  }
}

/**
 * Abre `/marketplace/you/selling`, localiza la tarjeta del anuncio y (en `--auto`)
 * ejecuta "Marcar como agotado" / "Marcar como vendido" (pausar) o "Marcar como disponible" (reactivar).
 */
export async function gestionarEstadoEnVentasFb(
  page: Page,
  tarea: TareaFacebookDTO,
  accion: 'pausar' | 'reactivar',
  modoAuto: boolean,
): Promise<{ externalId: string | null; externalUrl: string | null }> {
  await page.goto(FB_URLS.selling, { waitUntil: 'domcontentloaded' })
  await pausaHumana(2_500, 4_000)
  await verificarSesionYSeguridad(page, `${accion}-${tarea.productId}`)

  let idConocido = extraerExternalIdFacebook(tarea.externalId ?? tarea.externalUrl)
  if (!idConocido) {
    const hallado = await buscarListingEnVentasFb(page, tarea.titulo)
    if (hallado) idConocido = hallado.externalId
  }

  const agujaTitulo = tarea.titulo.trim().slice(0, 28)
  const objetivo = idConocido
    ? page.locator(`a[href*="/marketplace/item/${idConocido}"]`).first()
    : page.getByText(agujaTitulo, { exact: false }).first()

  const visible = await objetivo.isVisible().catch(() => false)
  if (!visible) {
    const shot = await guardarScreenshot(page, `no-hallado-${accion}-${tarea.productId}`)
    throw new ErrorItemFacebook(
      `No se encontró el anuncio "${tarea.titulo}" en Tus publicaciones para ${accion}.`,
      shot,
    )
  }

  await objetivo.scrollIntoViewIfNeeded().catch(() => {})
  await pausaHumana(400, 800)

  if (!modoAuto) {
    return {
      externalId: idConocido,
      externalUrl: normalizarUrlItemFacebook(idConocido ?? tarea.externalUrl),
    }
  }

  // En modo auto: buscar el botón dentro del contenedor cercano o abrir menú "Más opciones"
  const tarjeta = objetivo.locator('xpath=ancestor::div[.//*[@role="button"]][1]')
  const patronAccion = accion === 'pausar' ? FB_PATRONES.marcarAgotado : FB_PATRONES.marcarDisponible
  const patronFallback = accion === 'pausar' ? FB_PATRONES.marcarVendido : FB_PATRONES.marcarDisponible

  let btnAccion = await primeroVisible(
    [
      tarjeta.getByRole('button', { name: patronAccion }),
      tarjeta.getByRole('button', { name: patronFallback }),
    ],
    2_000,
  )

  if (!btnAccion) {
    const btnMas = await primeroVisible(
      [
        tarjeta.getByRole('button', { name: FB_PATRONES.masOpciones }),
        tarjeta.locator('[aria-label*="Más"], [aria-label*="More"]').first(),
      ],
      2_000,
    )
    if (btnMas) {
      await btnMas.click()
      await pausaHumana(500, 1_000)
      btnAccion = await primeroVisible(
        [
          ...candidatosMenuItem(page, patronAccion),
          ...candidatosMenuItem(page, patronFallback),
        ],
        2_500,
      )
    }
  }

  if (!btnAccion) {
    const shot = await guardarScreenshot(page, `sin-btn-${accion}-${tarea.productId}`)
    throw new ErrorItemFacebook(
      `Se encontró el anuncio pero no el botón para ${accion === 'pausar' ? 'marcar agotado/vendido' : 'marcar disponible'}.`,
      shot,
    )
  }

  await btnAccion.click()
  await pausaHumana(1_500, 2_500)

  // Facebook a veces pregunta "¿Dónde lo vendiste?" con un modal de confirmación/omitir
  const btnModal = await primeroVisible(candidatosBoton(page, FB_PATRONES.confirmarModal), 2_000)
  if (btnModal) {
    await btnModal.click()
    await pausaHumana(1_500, 2_500)
  }

  await verificarSesionYSeguridad(page, `post-${accion}-${tarea.productId}`)
  return {
    externalId: idConocido,
    externalUrl: normalizarUrlItemFacebook(idConocido ?? tarea.externalUrl),
  }
}
