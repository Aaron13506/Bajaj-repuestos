# Índice Maestro de 99rpm (Bajaj) — Guía operativa

Base maestra aislada de **todos los repuestos Bajaj** publicados en `99rpm.com` (`/bajaj/parts.html` y `/bajaj/service-parts.html`), consolidada por **SKU único**.

## Regla de aislamiento (qué toca y qué NO toca)

- **SÍ escribe:** únicamente en la tabla `Indice99rpm` de PostgreSQL y en los archivos locales de checkpoint dentro de `data/scrape/99rpm-full/` (ignorados por git).
- **NO toca:** `Product`, `Ensamble`, `EnsambleComponente` ni el enum `MotoModel`. Nunca crea motos ni ensambles nuevos en el catálogo activo de la app.

### Columnas de `Indice99rpm`
| Columna | Descripción |
|---|---|
| `sku` (PK) | Código Bajaj canónico en mayúsculas (1 fila por SKU único). |
| `altSkus` | Códigos alternos/reemplazos reportados por 99rpm junto a ese SKU. |
| `nameEn` | Nombre en inglés según 99rpm. |
| `priceInrMin` / `priceInrMax` | Precio mínimo y máximo en rupias (₹) entre todos los bundles donde aparece. |
| `discontinued` | `true` si alguna aparición está rotulada `Discontinued / Supply-Disruption / NLS`. |
| `modelos99rpm` | Nombres de modelos de 99rpm donde aparece ese SKU (solo texto informativo de compatibilidad cruzada). |
| `urls` | URLs de bundles donde se encontró el SKU. |
| `firstSeenAt` / `lastSeenAt` | Primera y última fecha en que se observó en 99rpm. |

---

## Archivos locales de trabajo (`data/scrape/99rpm-full/`)

Todos son incrementales y permiten pausar/reanudar sin perder progreso:
- `manifest.json` — listado de los ~90 modelos de `parts.html` + ~88 de `service-parts.html` y el mapa deduplicado de URLs únicas (~8,796).
- `bundles.jsonl` — NDJSON *append-only* (1 línea por bundle descargado). Cada línea queda en disco al instante.
- `set-cover.json` — conjunto mínimo de URLs calculado con *greedy set cover* (~3,334 URLs cubren el 100% de los ~13,581 SKUs; **2.64× menos páginas**).
- `summary.json` — estadísticas de la última consolidación.

> **Nota técnica sobre velocidad:** las páginas con query (`?bajaj_vehicle_type=`) pasan por el bot-gate de 99rpm y requieren cookie de sesión (`Fase 1`). En cambio, las páginas de bundle `.html` (`Fase 2`) se descargan **sin cookie** (con fallback automático si aparece `gate.php`) para evitar el bloqueo de sesión PHP de Magento, pasando de `~2 url/s` a **`~11.5 url/s`**.

---

## Comandos del día a día

### 1. Evaluar un manual nuevo o lista de códigos en segundos (solo lectura)
Cruza cualquier archivo JSON del proyecto, CSV/TXT con códigos Bajaj o lista directa contra `Indice99rpm` y tu catálogo actual `Product`:

```powershell
# Manual JSON completo o una variante puntual
pnpm evaluar:99rpm --file=scripts/data/n160-latam.json
pnpm evaluar:99rpm --file=scripts/data/n250-latam.json --model=PULSAR_N250_UG_VE --show-nls

# Cualquier archivo TXT o CSV con códigos Bajaj (muestra faltantes y descontinuados)
pnpm evaluar:99rpm --file=ruta/al/manual.txt --show-missing --show-nls

# Consulta rápida de códigos puntuales
pnpm evaluar:99rpm --skus=JR131801,56JRQ74X,AA201375 --show-nls
```

Devuelve: cobertura total en 99rpm (exacto + por `altSku`), vigentes vs descontinuados (`NLS`), cuántos ya existen en `Product` vs cuántos son nuevos, rango de precios en ₹ y los modelos de 99rpm con mayor solapamiento.

---

### 2. Refresco rápido de precios y descontinuados (~4–5 minutos)
Re-descarga **únicamente** las ~3,334 URLs del *greedy set cover* (`set-cover.json`), actualiza `bundles.jsonl` y sincroniza `Indice99rpm`:

```powershell
pnpm scrape:99rpm:full --refresh-set-cover
```

---

### 3. Detectar modelos o piezas nuevas en 99rpm (incremental)
Cuando Bajaj saque modelos nuevos en 99rpm (ej. nuevos años/variantes), re-ejecuta el descubrimiento manteniendo `bundles.jsonl` — solo descargará las URLs nuevas:

```powershell
pnpm scrape:99rpm:full --rediscover
```

Si la corrida se interrumpe (corte de luz, Ctrl+C, red), se reanuda desde la URL exacta donde quedó simplemente corriendo:

```powershell
pnpm scrape:99rpm:full
```

Opciones útiles:
- `--discover-only` — solo actualiza `manifest.json`.
- `--scrape-only` — solo descarga URLs pendientes a `bundles.jsonl`.
- `--sync-db` — recalcula `set-cover.json` y hace bulk upsert en `Indice99rpm` sin descargar nada.
- `--concurrency=10 --delay=100` — ajusta paralelismo y pausa por worker.
- `--no-retry-errors` — omite reintentar URLs que ya fallaron antes.

---

### 4. Cruzar precios ₹ y descontinuados (`NLS`) hacia tu catálogo activo (`Product`)
Usa el mismo flujo seguro de `scripts/update-prices-99rpm.ts` (corre **en seco por defecto**, respeta `--max-delta`, `--skip` y `priceLocked`):

```powershell
# Informe en seco (no escribe nada)
pnpm prices:99rpm --from-indice

# Aplicar los cambios revisados
pnpm prices:99rpm --from-indice --apply
```

---

### 5. Subir `Indice99rpm` desde local a producción (`ubuntu@motokira`)
Cuando actualices `Indice99rpm` en local (por ejemplo tras un `--refresh-set-cover` o `--rediscover`), puedes subir únicamente esa tabla a producción en ~2 segundos (export comprimido + reemplazo atómico en una sola transacción, sin volver a scrapear desde el servidor ni tocar ninguna otra tabla):

```powershell
pnpm indice:99rpm:push-prod
```

*(Requiere Docker local sano y Tailscale conectado. El script está en `scripts/push-indice-99rpm-prod.sh`.)*
