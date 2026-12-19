# Plan Maestro: Tienda Virtual + Catálogo de Despieces Interactivos (Motokira / Bajaj Venezuela)

Plan completo para construir la tienda pública de repuestos Bajaj dentro de este mismo proyecto Next.js 16 + PostgreSQL/Prisma + S3 público, con **modelos unificados para Venezuela**, **tapas plásticas agrupadas por foto y tono exacto de fábrica**, y **visor interactivo de despieces señalando la pieza** (estilo Partzilla / Mittal Auto Spares / 99rpm mejorado).

---

## 0. Decisiones de arquitectura y principios rectores

1. **Un solo sistema (cero sincronización externa):** la tienda vive dentro de este mismo repositorio (`app/(tienda)/...`) leyendo directo de PostgreSQL ([`Product`](../prisma/schema.prisma), stock real, precios y `ProductImage` en S3). No se migra a Shopify ni WooCommerce.
2. **No romper el ERP actual:** [`MOTO_MODELS`](../lib/modelo.ts), `Ensamble`, `ScrapedPart`, presupuestos, envíos, contabilidad y publicaciones ML/FB siguen funcionando igual. La capa comercial de Venezuela se construye **encima** y se enlaza a `Product` por `productId` (`bajajCode` / `altSku`).
3. **1 Foto = 1 Modelo / 1 Tono Exacto:** el comprador venezolano no habla en términos de India (*BS4, BS6, UG4, K17E, Polar Sky Blue*). Se identifica visualmente con **la foto real de su moto y su color**.
4. **Herencia "Base + Diferencias" (cero catálogos triplicados):** las motos con múltiples versiones (ej. N160) comparten un solo catálogo base de láminas y solo marcan excepciones donde cambia una pieza o una lámina completa.
5. **Seguridad estricta:** la tienda pública jamás expone `landedCostUsd`, `priceInr`, `margin`, `SupplierPrice`, `MovimientoStock`, clientes ni contabilidad. Solo expone precios de venta, disponibilidad y fichas comerciales.

---

## Fase 1 — Normalización de Modelos y Versiones de Venezuela

### 1.1 Problema actual
Hoy [`MOTO_MODELS`](../lib/modelo.ts) guarda 16 etiquetas heredadas de 99rpm (India), como `Pulsar N160 Dual ABS 2022 23` o `Pulsar 150 BS4`. En Venezuela conviven versiones distintas con nombres propios de calle:
* **Pulsar N160:** FI doble bujía · FI una bujía · Carburada tablero analógico · Carburada tablero digital.
* **Pulsar N250:** Normal (barras telescópicas) · UG (barras invertidas USD + tablero Bluetooth)
* **Pulsar 150:** Neon (freno CBS) · versiones tradicionales
* **Pulsar NS200:** Carburada · FI · UG (barras invertidas)
* **Pulsar 180 · Boxer BM150 · Dominar 400** *(y cualquier modelo futuro sin tocar enums ni correr migraciones)*

**Tablero de la Pulsar N160 Carburada V2 (agosto de 2026).** La tabla visible de la lámina 45, pág. 84 de `Partes_Pulsar_N160_Carburada_V2.pdf`, lista `JR402428` como conjunto del velocímetro K17E con soporte (ítem 1). La ilustración muestra el tablero de perfil y la pág. 85 solo añade la arandela `KDBB0512`. La Carburada V1 ya menciona `JR402428` en la descripción del conjunto `52JR0869`. [Carburada V1, pág. 84](../n160-carburada-spare-parts.pdf#page=84)

**Tablero digital de la carburada venezolana.** `JR402428` queda anotado como referencia del PDF V2, con aplicación al tablero digital pendiente de confirmar mediante la etiqueta trasera de una unidad original o una consulta de repuestos por VIN.

**Migración de la N160.** La [matriz de repuestos](../scripts/data/n160-latam.json) guarda la sección, página, posición, código y cantidad de cada renglón incorporado, junto con las opciones pendientes. El [script de migración](../scripts/migrar-n160-latam.ts) cruza el código principal y sus alternos para reutilizar el producto de inventario. Los ensambles de 99rpm conservan sus identificadores para el historial de pedidos. En las fichas de producto con cruce confirmado, las etiquetas locales sustituyen las dos etiquetas N160 de 99rpm. Para la FI de una bujía, la base es el manual 2025, con los códigos Mikuni impresos en sus anotaciones y los cambios expresos del boletín UMA BA020. El arnés `JR402325` figura en el manual y `52JR1618` figura en el boletín, con su equivalencia pendiente de verificar. Quedan por resolver el tablero de la carburada digital, los demás colores de tanque de las FI, las alternativas por posición y los repuestos cuya aplicación depende del mercado o del corte de fabricación.

`node --env-file=.env --import tsx scripts/migrar-n160-latam.ts` muestra el cruce sin escribir en la base. `--apply` ejecuta la carga en una transacción.

**Despiece en uso.** Las fichas de ensamble, el armador de presupuestos y el embarque consultan la lámina original con su número de página, posición y código impreso. El código de inventario aparece junto al del manual cuando difieren. Las alternativas pendientes se muestran aparte en la ficha. Las referencias que el cotejo no pudo leer se identifican en la lista y requieren revisión antes de seleccionarlas desde ese despiece. Las ilustraciones se reproducen a partir de los PDF de Bajaj con `scripts/extraer-laminas-n160.py`.

### 1.2 Jerarquía de 2 niveles + puente a 99rpm
* **`MotoFamilia`** (lo que aparece en la portada):
  * `slug` (`pulsar-n160`), `nombre` (`Pulsar N160`), `marca` (`Bajaj`), `orden`, `imagenUrl` (foto portada), `activa`.
* **`MotoVersion`** (cada versión real de Venezuela):
  * `familiaId`, `slug` (`carburada-1-bujia`), `nombre` (`N160 Carburada · 1 Bujía`), `nombreCorto` (`Carburada 1B`).
  * `anos` (ej. `2023–2025`).
  * `comoIdentificar` (pistas cortas y claras para no confundirse: *"Carburador · 1 bujía · sin ABS"*, *"Barras invertidas · tablero digital"*, *"Freno combinado CBS · detalles neón"*).
  * `imagenUrl` (foto real representativa de esa versión).
  * `modelos99rpm` (`String[]`): lista de etiquetas/IDs de [`MOTO_MODELS`](../lib/modelo.ts) que mapean a esta versión para heredar compatibilidad cruzada de piezas compartidas (bujías, filtros, pastillas, rodamientos, empaques).
  * `catalogoPdfOrigen`: referencia al PDF oficial de partes usado para esta versión.

### 1.3 Regla "Base + Diferencias por Versión" (cómo evitar duplicar catálogos)
Cuando una familia como `Pulsar N160` comparte láminas o piezas entre versiones:

| Caso | Ejemplo real | Cómo se guarda | Cómo lo ve el cliente |
| :--- | :--- | :--- | :--- |
| **1. Lámina idéntica entre versiones** | Se verifica por posición, códigos y cantidades | Se comparte la lámina y su juego de pines entre las versiones confirmadas. | El despiece se muestra igual en las versiones que lo usan. |
| **2. Mismo plano, cambian piezas** | `Front Brake Disc`, `Cylinder Head` | La lámina puede compartirse y cada código se vincula a las versiones en que aparece. | El cliente ve los repuestos de la versión seleccionada. |
| **3. Dibujo físico distinto** | `Carburador` vs `Cuerpo de Aceleración FI`; `Barras Telescópicas (N250)` vs `Barras Invertidas (N250 UG)`; `Freno CBS (150 Neon)` | La lámina completa lleva `versionIds = [versionesQueLaUsan]`. | Si eligió *N250 UG*, jamás ve el plano de barras convencionales. |

### 1.4 Entregable de Fase 1
* Tablas `MotoFamilia`, `MotoVersion`, `MotoColor` en PostgreSQL.
* Pantalla interna en el panel admin (`/modelos` o `/catalogo-ve`) para crear/editar familias, versiones, pistas de identificación, subir fotos a S3 y definir el mapeo con `MOTO_MODELS`.
* Precarga inicial con las familias actuales (`N160`, `N250`, `150`, `NS200`, `180`, `Boxer`, `Dominar`) para afinar junto con los catálogos PDF disponibles.

---

## Fase 2 — Tonos Exactos de Fábrica + Tapas Plásticas con Foto Lateral Interactiva

### 2.1 Problema real detectado en el PDF de N160 Carburada
En la lámina `53. Painted Parts and Decals` (págs. 97–105 de `n160-carburada-spare-parts.pdf`) se comprobó que:
* No existe "Azul" ni "Negro" genérico: en la misma moto conviven tonos exactos con acabados distintos:
  * **Negro Brooklyn Brillante** (`Glossy Brooklyn Black` — `BRK BLK`, `BRKLYN BLK`)
  * **Rojo Racing Brillante** (`Glossy Racing Red` — `R RED`, `RACING RED`)
  * **Blanco Perla Metalizado** (`Pearl Metallic White` — `PRL MET WHITE`, `P M WH`)
  * **Azul Cielo Polar** (`Polar Sky Blue` — `POL SKY BLUE`, distinto del *Azul Caribe / Caribbean Blue* de otras N160)
  * Y en tapas laterales (`sn 5`/`sn 6`): **Negro Sparkle + Negro Mate** (`S BLK_MATT BLK`) vs **Negro Ébano + Plata Siberiano** (`EB BLK+SIB SILVR`).
* Además, un mismo `sn` puede agrupar **lado Izquierdo (`LH`) y lado Derecho (`RH`)** en varios colores (ej. `sn 17`, `sn 19`, `sn 24` = 8 filas bajo el mismo `sn`).

**Ensambles N160 por color.** La matriz incluye Negro Brooklyn, Rojo Racing, Blanco Perla y Azul Cielo Polar para las dos carburadas, y Negro Brooklyn para las FI según las págs. 69–70 del manual 2025. Las tapas laterales con acabados negro mate y negro con plata tienen sus propios ensambles según la aplicación documentada. Los renglones separan las piezas pintadas de las calcomanías sueltas.

**Tanques y EVAP.** Las cuatro N160 y la N250 estándar venezolanas son **sin EVAP** y comparten la tapa negra `56JRQ74X`, mientras que algunos tonos (tanto en N160 como en N250) montan la tapa plateada `56JR013Q` sobre la misma base `JR171171`. La lámina 39 de ambas carburadas lista casco `JR171018`, llave de paso `52JR1658` y ambas tapas (`56JRQ74X` negra y `56JR013Q` plateada, ya cargadas en Carburada V1 y V2). La lámina 40 de la FI 2025 lista casco `JR171170`, bomba `AA201375` y `56JRQ74X`. En la N250 estándar, Grupo UMA lista `56JRQ74X` por separado del juego de cerraduras `JR232605`. La tapa y el tanque de la N250 UG venezolana quedan pendientes de confirmar en la moto. [N250 Grupo UMA, pág. 54](../n250/bajaj-n0250-parts2.pdf#page=54)

- **N160 Carburada V1 y V2.** El casco `JR171018` va en el ensamble de alimentación. Los tanques pintados van en sus grupos de color: Negro Brooklyn `52JR1584`, Rojo Racing `52JR0867`, Blanco Perla `52JR1589` y Azul Cielo Polar `52JR1592`. Ambos manuales coinciden en la lámina 53, pág. 97.
- **N160 FI y N250 Estándar.** El casco FI es `JR171170`. La N160 FI de una bujía y la N250 estándar listan el tanque Negro Brooklyn `52JR0496`. Grupo UMA lo vincula con `52JR0990`, y la lista de alternos Bajaj vincula `52JR0990` con `52JR0330`, que es el código base del catálogo FI 2025. Los tres códigos resuelven la misma ficha de inventario. [SPC N160 FI ABS B1JRF79V, láms. 38 y 52](https://www.scribd.com/document/1057194806/SPC-Pulsar-N-160-FI-ABS-B1JRF79V) · [N250 Grupo UMA, pág. 69](../n250/bajaj-n0250-parts2.pdf#page=69) · [Lista Bajaj de códigos alternos](https://oemship.com/wp-content/uploads/2026/02/Alternate-part-number-sheet-for-KTM-bajaj-and-Triumph.pdf#page=28)
- **Pendientes.** La pág. 69 del manual FI 2025 anota `52JR1064` en verde en el renglón del tanque negro `52JR0330`. El catálogo N250 EURO III describe `52JR1064` como tanque Rojo Racing con calcomanía y laca, para la versión carburada. Queda por confirmar su aplicación exacta por color y versión venezolana. [N250 EURO III, pág. 102](https://reypiston.com/wp-content/uploads/2024/09/Pulsar-N-250-EURO-III.pdf#page=102)
- **Tapa plateada `56JR013Q` (N160 FI y N250).** Ya quedó habilitada en N160 Carburada V1 y V2 (pos. 11). Al abordar el catálogo de **Pulsar N250** y los demás colores de **N160 FI**, incluir `56JR013Q` junto a `56JRQ74X` en los tonos que llevan tapa plateada en Venezuela.

### 2.2 Modelo de Paleta Oficial (`MotoColor`)
Cada tono real de una moto se registra con:
* `nombreEs`: nombre claro para Venezuela (ej. `Azul Cielo Polar`, `Azul Caribe`, `Blanco Perla Metalizado`, `Negro Brooklyn Brillante`).
* `nombreFabrica`: nombre oficial Bajaj (ej. `Polar Sky Blue`, `Pearl Metallic White`, `Glossy Brooklyn Black`).
* `acabado`: `brillante` | `mate` | `metalizado` | `sin_pintar`.
* `familiaColor`: color base para búsqueda rápida (`azul`, `blanco`, `negro`, `rojo`, `gris`, `verde`, `amarillo`).
* `hexPrincipal` + `hexSecundario`: para swatch bicolor (color de pintura + color de calcomanía).
* `fotoLateralUrl`: **foto de perfil limpia de la moto en ese tono exacto** (subida a S3, sin textos ni rayas quemadas encima).
* `patronesPdf` (`String[]`): abreviaturas usadas por Bajaj en los PDFs (`["POL SKY BLUE", "P S BLUE", "S BLUE D BLUE"]`) para clasificar códigos automáticamente al importar.
* `versionIds`: qué versiones de la familia vinieron en ese tono en Venezuela.

### 2.3 Experiencia visual de Tapas y Calcomanías (como las fotos de referencia)
En lugar de editar líneas azules en Photoshop sobre cada foto o mostrar un revoltijo de 60 códigos sueltos:
1. **Selector superior por foto real:** el cliente ve las miniaturas de la moto en cada tono oficial (*Negro Brooklyn*, *Blanco Perla*, *Rojo Racing*, *Azul Cielo Polar*) y toca la foto que es igual a su moto.
2. **Foto grande interactiva a la izquierda:** muestra la foto lateral limpia del tono elegido con etiquetas/pines interactivos encima (*Careta / Faro*, *Guardafango delantero*, *Tanque*, *Aleta de tanque*, *Tapa lateral*, *Tapa radiador*, *Quilla*, *Cola / Seat Cowl*).
   * Los pines se definen **UNA sola vez** sobre la silueta de la familia (y admiten override por color si alguna foto tiene distinto encuadre).
3. **Lista unificada a la derecha:**
   * En vez de 40 códigos repetidos, muestra **1 tarjeta limpia por pieza** (ej. *Guardafango Delantero Superior*, *Aleta de Tanque*, *Cola Lateral*) ya filtrada al tono seleccionado.
   * Si la pieza tiene **Izquierdo (`LH`) y Derecho (`RH`)**, muestra el selector `Izq. | Der.` dentro de la misma tarjeta o pares claros lado a lado.
   * Al cambiar de color en las fotos de arriba, **toda la foto grande y todos los códigos, precios y stock de la derecha cambian automáticamente** a ese tono exacto.
   * Si una pieza incluye variantes *con calcomanía* vs *sin calcomanía / sin pintar*, se indica con un badge claro dentro de la tarjeta.

---

## Fase 3 — Pipeline de Importación de Catálogos PDF + Cruce con PostgreSQL

### 3.1 Validación real realizada con `n160-carburada-spare-parts.pdf`
* **106 páginas** → **52 láminas únicas** (las láminas de 2–3 páginas repiten exactamente la misma imagen por hash MD5 y se unifican automáticamente).
* Imágenes 3D a color extraídas directo del PDF a **`768×962 px`** sobre fondo blanco puro, sin número de página en el dibujo.
* **907 filas / 817 códigos Bajaj únicos** parseados sin OCR.
* **Cruce directo contra [`Product`](../prisma/schema.prisma) (`bajajCode` + `altSku`):** **633 / 817 códigos (77.5%)** hicieron match inmediato en la primera prueba.

### 3.2 Flujo del importador (`scripts/import-catalogo-pdf.ts`)
Entrada: un PDF en `data/catalogos-pdf/<slug>.pdf` + `familiaSlug` + `versionSlug`.

1. **Extracción de páginas y deduplicación:**
   * Agrupa páginas consecutivas con el mismo título de lámina (`1. Cover Cylinder Head`, `2. Cylinder Head`...).
   * Extrae 1 sola imagen por lámina (deduplicada por hash), la optimiza a **`.webp`** (calidad ~85, nítida y liviana) y la sube a S3 (`lib/s3-publico.ts`) bajo `catalogo/<familia>/<lamina>.webp`.
2. **Parseo de tablas:**
   * Extrae `sn` (`1`, `2`, `14A`...), `partNo` (normalizado en mayúsculas), `descriptionEn`, `qty`, `remarks` (detectando `N.I.` = *No Ilustrado*, para no buscarle pin en el plano).
3. **Cruce automático con `Product`:**
   * Busca cada `partNo` contra `Product.bajajCode` y `Product.altSku` (reutilizando `lib/alt-sku.ts`).
   * Si hay match → guarda `productId` (heredando en tiempo real `nameEs`, `price`, `stock`, `discontinuedAt` y `ProductImage`).
   * Si no hay match → guarda el ítem con `productId = null` (en la tienda aparece como *"Consultar disponibilidad"*) y emite un CSV/reporte de códigos faltantes para importarlos luego a `Product`.
4. **Clasificación automática de Tapas/Colores:**
   * En láminas de `Painted Parts and Decals`: agrupa por `sn`, detecta `lado` (`LH` / `RH` / `UNICO`) y asigna `colorId` comparando la descripción contra `MotoColor.patronesPdf`.
5. **Cruce entre versiones de una misma familia (ej. importar PDF #2 de N160):**
   * Al importar una segunda versión de la misma familia, compara lámina por lámina y `sn` por `sn`:
     * Si el código coincide → queda como compartido (`versionIds = []`).
     * Si el código difiere en ese `sn` → etiqueta automáticamente cada fila con su versión.
     * Si la lámina entera no existe en la otra versión → la marca exclusiva de esa versión.
6. **Categorización y traducción de láminas:**
   * Agrupa las ~52 láminas en **6–8 sistemas fáciles de entender** para el cliente:
     1. *Tapas Plásticas y Calcomanías* (vista destacada con foto por color)
     2. *Motor y Culata*
     3. *Embrague y Transmisión*
     4. *Alimentación, Escape y Refrigeración*
     5. *Frenos y Ruedas*
     6. *Suspensión y Dirección*
     7. *Chasis, Asiento y Controles*
     8. *Sistema Eléctrico y Luces*

---

## Fase 4 — Detección Automática de Pines + Editor Visual Interno

### 4.1 Detector automático de coordenadas (`scripts/detect-pins.py`)
En los PDFs oficiales de Bajaj los números del diagrama vienen rasterizados en **azul oscuro nítido sobre fondo blanco**.
* Un script Python (`EasyOCR` / `PaddleOCR` o `OpenCV` + OCR por máscara de color azul oscuro) analiza cada imagen extraída:
  1. Filtra por máscara de color de los numerales y descarta los márgenes extremos (para evitar números de página o leyendas tipo `FWD`).
  2. Detecta cajas delimitadoras de dígitos y convierte su centro a **coordenadas porcentuales `(x%, y%)`** (`0.0` a `100.0`) para que sean 100% responsivas en móvil y PC.
  3. Cruza los números detectados contra los `sn` reales de la tabla de esa lámina (descartando falsos positivos y marcando cuáles `sn` faltaron por detectar).
  4. Soporta **múltiples pines para un mismo `sn`** si el número aparece en 2 sitios del dibujo.

### 4.2 Editor visual interno (en el panel admin)
Dentro de tu panel interno (`/catalogo-ve/laminas/[id]`):
* Muestra exactamente el mismo visor de la tienda, pero en **Modo Editor**:
  * Lista de `sn` a la derecha con indicador: ✅ con pin · ⚠️ sin pin · `N.I.` (no ilustrado).
  * Seleccionas un `sn` faltante y **haces clic sobre el número en el plano** → crea el pin al instante.
  * Puedes **arrastrar** cualquier pin para afinar su posición o hacer clic derecho para borrarlo.
  * El mismo editor sirve para ubicar los 7–10 puntos de **Tapas Plásticas** sobre la foto lateral de cada moto (toma menos de 1 minuto por moto).
* **Degradación automática:** cualquier lámina que todavía no tenga pines ubicados funciona perfecto en modo 99rpm (zoom + lista sincronizada); apenas tiene pines, se activan los círculos clicables automáticamente.

---

## Fase 5 — Esquema de Base de Datos (Prisma + `prisma/manual/`)

Siguiendo la convención del proyecto (`prisma/schema.prisma` + SQL manual en `prisma/manual/` ejecutado con `pnpm db:migrar`), se agregan 6 tablas dedicadas y desacopladas del ERP:

```prisma
model MotoFamilia {
  id          Int              @id @default(autoincrement())
  slug        String           @unique
  nombre      String           // "Pulsar N160"
  marca       String           @default("Bajaj")
  imagenUrl   String?          // Foto portada en S3
  orden       Int              @default(0)
  activa      Boolean          @default(true)
  createdAt   DateTime         @default(now())
  updatedAt   DateTime         @updatedAt

  versiones   MotoVersion[]
  colores     MotoColor[]
  laminas     CatalogoLamina[]
}

model MotoVersion {
  id               Int          @id @default(autoincrement())
  familiaId        Int
  slug             String       // "carburada-1-bujia"
  nombre           String       // "N160 Carburada · 1 Bujía"
  nombreCorto      String       // "Carburada 1B"
  anos             String?      // "2023-2025"
  comoIdentificar  String?      // "Carburador · 1 bujía · sin ABS"
  imagenUrl        String?      // Foto representativa de esta versión
  // Etiquetas o IDs de lib/modelo.ts (99rpm) para heredar compatibilidad cruzada
  modelos99rpm     String[]     @default([])
  orden            Int          @default(0)
  activa           Boolean      @default(true)

  familia          MotoFamilia  @relation(fields: [familiaId], references: [id], onDelete: Cascade)

  @@unique([familiaId, slug])
  @@index([familiaId])
}

model MotoColor {
  id               Int          @id @default(autoincrement())
  familiaId        Int
  slug             String       // "azul-cielo-polar"
  nombreEs         String       // "Azul Cielo Polar"
  nombreFabrica    String       // "Polar Sky Blue"
  acabado          String       @default("brillante") // brillante | mate | metalizado | sin_pintar
  familiaColor     String       // "azul" | "negro" | "blanco" | "rojo" | "gris"
  hexPrincipal     String       // "#4A90C2"
  hexSecundario    String?      // "#16325C" (calcomanía / acento)
  fotoLateralUrl   String?      // Foto lateral limpia de la moto en este tono (S3)
  // Patrones de texto del PDF para matcheo automático ("POL SKY BLUE", "P S BLUE")
  patronesPdf      String[]     @default([])
  // Vacío = disponible en todas las versiones de la familia; si no, IDs de MotoVersion
  versionIds       Int[]        @default([])
  orden            Int          @default(0)
  activo           Boolean      @default(true)

  familia          MotoFamilia  @relation(fields: [familiaId], references: [id], onDelete: Cascade)
  items            CatalogoItem[]

  @@unique([familiaId, slug])
  @@index([familiaId])
}

model CatalogoLamina {
  id          Int            @id @default(autoincrement())
  familiaId   Int
  numero      Int            // 0 = Tapas Visual por Foto; 1..53 = láminas del PDF
  slug        String
  tituloEn    String         // "Cover Cylinder Head"
  tituloEs    String?        // "Tapa de Culata"
  sistema     String         // "tapas" | "motor" | "transmision" | "frenos" | "suspension" | "chasis" | "electrico" | "alimentacion"
  // 'despiece' (plano técnico PDF) | 'tapas_foto' (usa MotoColor.fotoLateralUrl)
  tipo        String         @default("despiece")
  imagenUrl   String?        // URL en S3 (.webp) para tipo='despiece'
  imageHash   String?        // MD5 para deduplicación al re-importar
  anchoPx     Int?
  altoPx      Int?
  // Vacío = aplica a todas las versiones de la familia; si no, exclusiva de esas versiones
  versionIds  Int[]          @default([])
  orden       Int            @default(0)
  publicada   Boolean        @default(true)

  familia     MotoFamilia    @relation(fields: [familiaId], references: [id], onDelete: Cascade)
  items       CatalogoItem[]
  pines       CatalogoPin[]

  @@unique([familiaId, slug])
  @@index([familiaId, sistema])
}

model CatalogoItem {
  id            Int            @id @default(autoincrement())
  laminaId      Int
  sn            String         // "1", "2", "14A" (agrupa colores/lados/versiones bajo el mismo punto del plano)
  partNo        String         // Código Bajaj del PDF (ej. "52JR0332")
  productId     Int?           // Enlace en vivo a Product (trae nameEs, price, stock, discontinuedAt, fotos)
  descripcionEn String
  nombreEs      String?        // Override limpio para la tienda si aún no existe en Product
  qty           Int            @default(1)
  remarks       String?        // "N.I." (No Ilustrado), notas técnicas
  // Para tapas y piezas simétricas: 'UNICO' | 'LH' | 'RH'
  lado          String         @default("UNICO")
  colorId       Int?           // Tono exacto de fábrica (MotoColor) si es tapa/calcomanía
  conCalcomania Boolean?       // true = incluye calcomanía, false = sin calcomanía / cruda
  // Vacío = aplica a todas las versiones de la lámina; si no, solo esas versiones
  versionIds    Int[]          @default([])
  sortOrder     Int            @default(0)

  lamina        CatalogoLamina @relation(fields: [laminaId], references: [id], onDelete: Cascade)
  color         MotoColor?     @relation(fields: [colorId], references: [id], onDelete: SetNull)
  // Nota: también se agrega la relación inversa `catalogoItems CatalogoItem[]` en Product

  @@index([laminaId, sn])
  @@index([partNo])
  @@index([productId])
  @@index([colorId])
}

model CatalogoPin {
  id        Int            @id @default(autoincrement())
  laminaId  Int
  sn        String         // Coincide con CatalogoItem.sn
  etiqueta  String?        // Texto corto opcional para láminas 'tapas_foto' ("Guardafango", "Tanque")
  // Opcional: si una foto de un color específico tiene encuadre distinto, override solo para ese color
  colorId   Int?
  xPct      Float          // 0.0 a 100.0
  yPct      Float          // 0.0 a 100.0
  origen    String         @default("auto") // "auto" (OCR) | "manual" (editor admin)

  lamina    CatalogoLamina @relation(fields: [laminaId], references: [id], onDelete: Cascade)

  @@index([laminaId, sn])
}
```

---

## Fase 6 — Guía de Fotografía y Activos Visuales

Todo se almacena en tu bucket S3 público existente (`lib/s3-publico.ts`), optimizado a **`.webp`** bajo la estructura:
* `catalogo/motos/<familia>/<version>.webp`
* `catalogo/colores/<familia>/<color>.webp`
* `catalogo/laminas/<familia>/<numero>-<slug>.webp`

### Checklist de fotos por moto y estándares de calidad
1. **Foto de portada de familia (1 por familia):**
   * Vista 3/4 delantera, fondo blanco o limpio, `1200×900 px` (4:3), `.webp`.
2. **Foto por versión Venezuela (1 por versión):**
   * Foto real donde se note la diferencia clave (ej. barras invertidas en N250 UG, detalles neón/CBS en 150 Neon). Mismo encuadre 4:3.
3. **Foto lateral por tono exacto de fábrica (1 por cada `MotoColor`):**
   * **Regla clave:** todas las fotos de colores de una misma moto deben ser **perfil lateral mirando hacia el mismo lado** (idealmente lado derecho, igual que las capturas de referencia) y con encuadre similar sobre fondo blanco puro (`1200×900` o `1200×1000 px`).
   * **Beneficio:** al mantener el mismo perfil/encuadre, los pines de *Careta, Guardafango, Tanque, Aleta, Tapa lateral, Quilla y Cola* se ubican **una sola vez** y calzan perfecto en todos los colores.
   * **No quemar textos ni líneas en la imagen:** la foto se sube limpia; las etiquetas y pines los dibuja la web de forma interactiva.
4. **Planos técnicos (automáticos desde PDF):**
   * Extraídos directo de los PDFs oficiales de Bajaj a `.webp` (`768×962 px` o superior), sin marcas de agua.
5. **Fotos reales de piezas sueltas:**
   * Se reutiliza directamente [`ProductImage`](../prisma/schema.prisma) (la galería S3 que ya tienes para ML/FB). Cuando el cliente abre el detalle de una pieza o toca un pin, ve además la foto real del repuesto físico si existe.

---

## Fase 7 — Tienda Pública (`/tienda`) y UX del Visor Interactivo

Diseño industrial limpio con Tailwind CSS (en `app/(tienda)/...`, layout propio liviano y rápido, 100% responsive para celular porque la mayoría de compradores en Venezuela entran desde el teléfono).

### 7.1 Pantallas principales
1. **Portada (`/tienda`):**
   * Barra superior fija con **buscador instantáneo** (busca por código Bajaj, `altSku`, nombre español/inglés y `etiquetas` sinónimos venezolanos).
   * Grilla visual **"Elige tu moto"** (`1 foto = 1 modelo`, con filtro rápido por línea).
   * Acceso rápido a *"En stock entrega inmediata"* (piezas con `Product.stock > 0`).
2. **Página de Moto (`/tienda/[familia]`):**
   * Si tiene múltiples versiones VE → **selector de versión con foto + pistas de identificación** (se recuerda en `localStorage` y en la URL `?v=...`).
   * **Tarjeta destacada arriba:** *"Tapas Plásticas y Calcomanías (elige tu color con foto)"*.
   * **Catálogo de Despieces por Sistema:** pestañas o secciones (Motor, Frenos, Suspensión, Eléctrico, Chasis...) mostrando cada lámina con su miniatura, título en español y badge verde *"X piezas en stock"*.
3. **Visor de Tapas por Foto de Color (`/tienda/[familia]/tapas`):**
   * Arriba: tira horizontal de **fotos reales por tono oficial** (*Negro Brooklyn Brillante*, *Blanco Perla Metalizado*, *Rojo Racing*, *Azul Cielo Polar*).
   * Izquierda: foto lateral grande del tono elegido con pines interactivos en español + botón `👁` (ocultar/mostrar pines) + zoom.
   * Derecha: lista limpia de tapas y calcomanías filtradas a ese tono exacto, con toggle `Izq. (LH) / Der. (RH)` cuando aplica, código Bajaj, precio USD, estado de stock y botón `+`.
4. **Visor de Despieces Mecánicos (`/tienda/[familia]/[lamina]`):**
   * Exactamente la experiencia de la captura de referencia:
     * **Arriba (si la lámina tiene diferencias entre versiones):** tabs de versión (`Carburada analógica | Carburada digital | FI doble bujía | FI una bujía`).
     * **Izquierda (PC 50% / Móvil arriba con zoom táctil):** imagen del plano + barra flotante con **Zoom `+`**, **Zoom `−`**, **Reset `↻`** y **Ojo `👁`** (mostrar/ocultar pines).
     * **Derecha (PC 50% / Móvil abajo):** tarjetas sincronizadas con:
       * Botón **`+`** (agregar al carrito)
       * Badge **`sn 1`**
       * **`qty × Nombre en español | Código Bajaj`** (y nombre en inglés secundario si ayuda)
       * **Precio USD** (y opcionalmente referencia Bs BCV usando `lib/cobro-bcv.ts` si se activa)
       * **Bordes de estado:**
         * **Rojo:** pieza seleccionada actualmente (pin + tarjeta resaltados y auto-scroll bidireccional).
         * **Verde:** disponible en stock inmediato (`stock > 0`).
         * **Ámbar / Gris:** bajo pedido / importación (`stock = 0`, vigente) o *Consultar* (`productId = null`).
         * **Tachado / deshabilitado:** descontinuada de fábrica (`discontinuedAt != null`).
5. **Buscador y Ficha de Pieza (`/tienda/buscar` y `/tienda/pieza/[sku]`):**
   * Resultados con badge de versiones Venezuela compatibles (ej. `N160 Carburada analógica y digital`), foto real de `ProductImage` si existe, y enlace directo *"Ver en el plano"* que abre la lámina exacta con esa pieza ya resaltada en rojo.
6. **Carrito Lateral (Drawer) + Cierre por WhatsApp:**
   * Persiste en `localStorage` mientras el cliente navega entre distintas láminas.
   * Separa visualmente:
     * **Entrega inmediata (en stock)**
     * **Bajo pedido / importación**
     * **Por cotizar** (piezas del PDF sin precio aún)
   * Botón **"Enviar pedido por WhatsApp"**: genera un mensaje limpio con moto, versión, color (si hay tapas), cada SKU + nombre + cantidad + subtotal + total estimado.
   * *(Fase posterior opcional)*: botón para guardar el carrito directo como borrador de `Pedido` en tu ERP y devolver número de cotización al cliente.

---

## Fase 8 — Acceso Público, Seguridad (`proxy.ts`) y Despliegue

Actualmente [`proxy.ts`](../proxy.ts) protege todo el sitio con Basic Auth (y en producción hay `oauth2-proxy` delante). Para abrir la tienda al público sin debilitar el panel administrativo:

1. **Separación de rutas:**
   * **Públicas (sin login):** `/tienda`, `/tienda/**`, `/api/tienda/**` (solo `GET` de catálogo/búsqueda y `POST` opcional de solicitud de presupuesto con rate-limit).
   * **Privadas (Basic Auth + `oauth2-proxy`, intactas):** todo el ERP actual (`/`, `/products`, `/presupuestos`, `/ventas`, `/envios`, `/contabilidad`, `/config`, `/escanear`, `/catalogo-ve`, etc.).
   * *(Opcional cuando lancen en dominio propio)*: servir `motokira.com` apuntando a `/tienda` y `admin.motokira.com` al ERP.
2. **DTOs públicos estrictos:**
   * Crear módulo `lib/tienda-queries.ts` con `select` explícito (nunca `findMany` sin `select` sobre `Product`): solo devuelve `id`, `bajajCode`, `altSku`, `nameEs`, `nameEn`, `etiquetas`, `price`, `stock` (o booleano `enStock` + rango), `discontinuedAt`, `imageUrl` e `imagenes`.
3. **Rendimiento:**
   * Consultas indexadas, imágenes `.webp` servidas directo desde S3/CDN, y caché de lectura en rutas públicas del catálogo.

---

## Hoja de Ruta de Ejecución (Checklist ordenado)

- [ ] **Paso 1 — Modelos VE y Colores (BD + Admin):**
  - [ ] Migración SQL manual (`prisma/manual/`) + modelos en `prisma/schema.prisma` (`MotoFamilia`, `MotoVersion`, `MotoColor`, `CatalogoLamina`, `CatalogoItem`, `CatalogoPin`).
  - [ ] Pantalla admin `/catalogo-ve` para gestionar Familias, Versiones de Venezuela, Colores con foto lateral y cruce con `MOTO_MODELS`.
  - [ ] Cargar la lista inicial de motos/versiones de Venezuela (empezando por **Pulsar N160**, **N250**, **150 Neon CBS**, **NS200**, **180**, **Boxer**, **Dominar**).
- [ ] **Paso 2 — Fotos de prueba + Tapas Interactivas (MVP N160):**
  - [ ] Subir fotos laterales de los 4 tonos de la **Pulsar N160 Carburada** (*Negro Brooklyn*, *Rojo Racing*, *Blanco Perla*, *Azul Cielo Polar*).
  - [ ] Importar la lámina `53. Painted Parts and Decals` agrupada por pieza + tono + lado (`LH`/`RH`).
  - [ ] Ubicar los pines de tapas sobre la foto lateral de la N160 y validar el cambio de color en vivo.
- [ ] **Paso 3 — Importador PDF completo + Detector de Pines (MVP N160):**
  - [ ] Ejecutar `scripts/import-catalogo-pdf.ts` sobre `n160-carburada-spare-parts.pdf` (52 láminas → S3 `.webp` + cruce con `Product`).
  - [ ] Ejecutar `scripts/detect-pins.py` para pre-ubicar coordenadas `(x%, y%)` automáticamente.
  - [ ] Implementar el **Editor Visual de Pines** en `/catalogo-ve/laminas/[id]` para afinar cualquier pin faltante.
- [ ] **Paso 4 — Tienda Pública (`/tienda`) completa:**
  - [ ] Portada visual por moto + buscador global instantáneo.
  - [ ] Página de moto con selector de versión + Tapas por foto de color + grilla de sistemas.
  - [ ] Visor interactivo 50/50 (zoom, ojo, pines bidireccionales, tabs de versión, estados verde/ámbar/rojo).
  - [ ] Carrito lateral + botón de pedido por WhatsApp.
- [ ] **Paso 5 — Escalado al resto de motos Venezuela:**
  - [ ] Completar el cruce de las cuatro N160 e importar los demás catálogos PDF (N250 Normal y UG, 150 Neon CBS, NS200, 180, Boxer, Dominar) aplicando la regla **Base + Diferencias** donde compartan familia.
  - [ ] Subir las fotos reales por versión y por tono oficial.
- [ ] **Paso 6 — Apertura pública en producción:**
  - [ ] Habilitar rutas públicas `/tienda/**` en `proxy.ts` y proxy de producción (`deploy/`), verificar que cero datos internos se filtren y configurar dominio/SEO.
