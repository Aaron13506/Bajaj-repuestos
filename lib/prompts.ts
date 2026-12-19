import { ALL_MODELS } from '@/lib/modelo'

// ─────────────────────────────────────────────────────────────────────────────
// Prompt de investigación de peso y dimensiones.
//
// Vive acá y no dentro de un componente porque lo usan tres pantallas (ficha de
// ensamble, presupuesto y envío) y tiene que ser EL MISMO texto en todas: si se
// duplica, una copia se queda vieja y los datos que entran al catálogo dejan de ser
// comparables entre sí.
//
// Va en español NEUTRO a propósito: lo lee un modelo, no un argentino. Cada modismo
// rioplatense es una palabra que el modelo desambigua en vez de obedecer.
//
// Cuatro decisiones sostienen el texto, y cada una corrige una falla observada:
//  · El código Bajaj está degradado a identificador, con tope duro de 2 búsquedas.
//    Antes el modelo agotaba el SKU (que en >95% no tiene peso publicado) y de ahí
//    saltaba a estimar por geometría, salteándose lo único que funciona: la pieza
//    equivalente de otra marca.
//  · Peso y volumen pesan igual: el aéreo cobra max(real, volumétrico) y de ahí sale
//    el precio de venta; el marítimo cobra m³. Ningún campo deriva del otro.
//  · Los cuatro números son del BULTO — la pieza con su empaque — y no de la pieza
//    pelada. El transportista pesa lo que despacha, no lo que hay adentro de la caja:
//    con el dato pelado la suma de un envío SIEMPRE queda corta (la primera caja real
//    pesó 18,6 kg contra 15,6 sumados) y esa diferencia se paga en flete y se descuenta
//    del margen. No se corrige con un multiplicador después: se carga bien de entrada.
//  · Validación visual obligatoria en piezas propias de la moto. Los nombres del
//    catálogo son genéricos o mal traducidos y el modelo alucinaba la pieza a partir
//    del nombre — una "T" de suspensión no es una placa en T.
//
// Está escrito lo más corto posible SIN sacar el porqué de cada regla: la
// justificación es lo que sostiene al modelo en el caso borde que el prompt no previó.
// Lo que se recortó fue el porqué REPETIDO, no el porqué.
// ─────────────────────────────────────────────────────────────────────────────

export const MEASURES_PROMPT = `Eres un especialista en repuestos de motocicleta. Te paso una lista de piezas
(con id, bajajCode, nombre, "quantity" y "falta") y necesito el PESO y las DIMENSIONES de envío de
cada una.

Voy a AUDITAR la respuesta a mano, pieza por pieza y abriendo los enlaces. Un dato inventado que se
ve ordenado me cuesta dinero real en flete y en precio de venta, así que cada número tiene que venir
con la evidencia de dónde salió.

REGLA CENTRAL — EL CÓDIGO BAJAJ NO SE BUSCA, SOLO IDENTIFICA:
Para más del 95% de estos códigos no hay peso ni dimensiones publicados en ninguna parte, y eso es lo
normal, no un fracaso de búsqueda. Toda la investigación se hace sobre el TIPO DE PIEZA, buscando la
EQUIVALENTE de cualquier otra marca y modelo: un retén, una zapata o un resorte del mismo tipo pesan
y miden casi igual sin importar quién los venda.
LÍMITE DURO: 2 búsquedas por el código (tal cual, y sin guiones ni espacios). Después esa vía queda
cerrada. El grueso del trabajo — 4 o 5 búsquedas por pieza — va en el tipo genérico y sus equivalentes.

LO QUE SE PIDE ES EL BULTO, NO LA PIEZA PELADA:
El transportista no pesa ni mide la pieza: pesa y mide lo que sale del depósito, que es la pieza CON SU
EMPAQUE — su caja de cartón, su blíster o su bolsa. Los cuatro números son de la pieza LISTA PARA
DESPACHAR. Una pieza pelada es un dato de museo: nunca es lo que se cobra, y siempre queda corto.
El camino es en ese orden y una sola vez: se investiga LA PIEZA (pasos 1 a 3), se le suma SU EMPAQUE
(paso 4), se chequea el resultado (paso 5). Sumar el empaque dos veces es tan malo como no sumarlo.

LOS DOS DATOS SE FACTURAN, NINGUNO ES SECUNDARIO:
- AÉREO: cobra el PESO FACTURABLE = el mayor entre el peso real y el volumétrico (L × A × H / 5000).
  De ese cálculo sale además el precio de venta, así que un peso a ojo se lo traslado al cliente.
- MARÍTIMO: cobra por METRO CÚBICO. Ahí manda el volumen, salvo que la pieza pase de ~1000 kg/m³ y el
  transportista cobre por peso igual.
- O sea: un peso preciso con dimensiones inventadas arruina el costo tanto como lo inverso. Los cuatro
  campos se investigan con el mismo cuidado y se devuelven SIEMPRE los cuatro, aunque "falta" pida uno
  solo — el que ya tengo lo uso para contrastar el tuyo y detectar errores.

UNA SOLA UNIDAD: "quantity" (x2 amortiguadores, x4 arandelas) es cuántas usa este ensamble y es solo
contexto de búsqueda. Peso y dimensiones son SIEMPRE de UNA unidad. Si la única fuente da un par o un
kit ("shock absorber pair: 3.1 kg"), divide e indica de qué total partiste.

PASO 1 — IDENTIFICAR LA PIEZA (antes de buscar peso):
- Define qué componente genérico es ("zapata de freno de tambor trasero", "retén de horquilla"), su
  función, el material probable y su clase de tamaño. Va en la primera línea de la ficha: si la pieza
  está mal identificada, todo lo demás estuvo midiendo otra cosa.
- El nombre, el código y los modelos compatibles son PISTAS para llegar ahí. El modelo de moto dice en
  qué vehículo va la pieza, no cuánto pesa.
- Traduce bien el término técnico al inglés (brake shoe, fork oil seal, clutch cable, sprocket): los
  catálogos con especificaciones publicadas están casi todos en inglés.

VALIDACIÓN VISUAL — OBLIGATORIA EN TODA PIEZA PROPIA DE LA MOTO:
- ESTÁNDAR / FERRETERÍA (tornillo, tuerca, arandela, clip, o-ring, retén, resorte, cable, rodamiento):
  el nombre alcanza, son piezas normalizadas.
- PROPIA DE LA MOTO (tija o "T" de suspensión, basculante, tapas de motor, soportes, ejes, palancas,
  piñones, carcasas, tableros, cualquier pieza fundida o estampada con forma propia): el nombre NO
  alcanza y ASUMIR ES EL ERROR. Los nombres del catálogo Bajaj son genéricos o mal traducidos
  ("bracket", "plate", "cover", "T") y cubren piezas que difieren 10 veces en peso: una "T" de
  suspensión es aluminio forjado de 800 g a 1,5 kg, no la chapita de 80 g que sugiere el nombre. Ese
  error es de un orden de magnitud y no lo detecta ningún chequeo posterior, porque todo lo demás cierra.
- Abre la IMAGEN antes de estimar nada: el despiece de 99rpm o boodmo para ese código, la foto del
  equivalente de otra marca, o el diagrama del manual de taller. Describe lo que ves y no lo que el
  nombre sugiere: forma real, cuántos brazos y agujeros, fundida / estampada / inyectada, maciza o hueca.
- ESCALA POR VECINDAD: dimensiona la pieza contra un vecino de medida conocida del mismo despiece
  (tornillo M6 = cabeza 10 mm · barra de horquilla 30–37 mm · paso de cadena 12,7 mm) y di cuál usaste.
  Eso convierte una foto en una medida.
- La ficha lleva una línea "visual:" con el enlace y qué se ve. Si no conseguiste imagen, escríbelo tal
  cual ("sin imagen — identificación solo por nombre, baja confianza"): esas filas las audito primero.

PASO 2 — ESCALERA DE EVIDENCIA (declara el nivel en cada pieza):
- A · dato publicado de la pieza exacta. Es el ideal, pero no esperes alcanzarlo casi nunca, y no lo
  persigas más allá del límite de 2 búsquedas.
- B · pieza EQUIVALENTE de otra marca o modelo con peso o medidas publicados. ES EL CAMINO NORMAL y
  donde debe estar el grueso de tu evidencia: Honda, Yamaha, Suzuki, Kawasaki, TVS, Hero, Royal
  Enfield, KTM, aftermarket genérico, cualquier cilindrada y año. Que el resultado sea de otra marca es
  exactamente lo que quiero, no un defecto del hallazgo.
- C · rango de familia: varias piezas del mismo tipo y clase de tamaño, de distintas marcas. No hay
  equivalente exacta pero el rango acota el valor: se toma la mediana y se reporta el rango.
- D · geometría (fórmula abajo). Solo si B y C fallaron, y tienes que escribir qué buscaste y por qué no
  sirvió. Sin esa línea, la fila se considera inventada.
- AUTOCONTROL: si más de 1 de cada 4 piezas te queda en nivel D, la investigación fue insuficiente.
  Vuelve a B con otros términos antes de entregar.
- PISO POR PIEZA: 3 fuentes utilizables, de al menos 2 marcas o modelos distintos. Un valor solo, sin
  nada con qué compararlo, no es un dato: es una apuesta.
- VARÍA los términos, no repitas la consulta: nombre genérico en inglés ("brake shoe weight") ·
  equivalente concreto ("Honda CB125 brake shoe specifications") · la medida normalizada cuando la pieza
  la tiene (diámetro de retén, paso de cadena, métrica del tornillo) · variantes de la métrica ("item
  weight", "net weight", "package dimensions"). Muestra todos los valores, incluidos los descartados y
  por qué: un rango amplio es información, no un problema.

FILTRO ANTI-PLACEHOLDER (antes de usar cualquier número):
- Descarta o marca como sospechoso: 0,5 kg / 1 kg / 100 g exactos en un marketplace (es el valor por
  defecto del formulario) · caja 10×10×10 o cualquier L = A = H · peso 0, 0,001, "N/A", "-" o vacío ·
  el mismo peso repetido en todas las variantes de una familia (autocompletado, no medido).
- El "shipping weight" / "package weight" YA es el bulto: mide otra cosa que el "item weight" y por eso
  NO se promedia con él ni entra en la mediana del paso 3. Tiene dos usos, los dos valiosos:
  · CONTROL del bulto que vas a calcular en el paso 4 — si la tienda publica 0,35 kg de envío y a ti te
    dio 342 g, cierra; si te dio 180 g, algo está mal y hay que revisarlo antes de entregar.
  · ÚLTIMO RECURSO si no hay ni un solo peso pelado publicado. En ese caso ese número YA ES el bulto y
    NO se le vuelve a sumar empaque en el paso 4. Escribe que lo usaste así.
  Viene redondeado hacia arriba, así que como control es una cota, no un valor exacto.
- De cada fuente copia la FRASE TEXTUAL donde aparece el dato ("Weight: 0.320 kg") junto al enlace
  exacto. Sin frase textual la fuente no cuenta para el piso de 3. Y no cites una fuente que no abriste:
  un enlace inventado es peor que no encontrar nada, porque me hace confiar en un número falso.

PASO 3 — CRUZAR LOS VALORES (esto da el peso de LA PIEZA; el empaque se suma en el paso 4):
1. NORMALIZA UNIDADES ANTES DE COMPARAR — es la causa número uno de un valor 10 o 100 veces mal:
   1 kg = 1000 g · 1 lb = 453,6 g · 1 oz = 28,35 g · 1 mm = 0,1 cm · 1 pulgada = 2,54 cm.
2. Con los valores que sobreviven al filtro, toma la MEDIANA, no el promedio: el promedio se deforma
   con un solo valor malo, la mediana no.
3. Trata como atípico lo que supere 3× la mediana o baje de 1/3; descártalo explicando por qué (suele
   ser otra pieza, un kit, o una unidad mal leída) y recalcula.
4. Ante conflicto, pondera por fuente: ficha del fabricante > "item weight" de tienda > estimación
   propia. El "shipping weight" queda FUERA de esta comparación: no mide la pieza (ver paso 4).
5. El valor final tiene que quedar DENTRO del rango observado, y ese rango (mín–máx) va en la ficha.

PASO 4 — EL EMPAQUE (entra en el PESO Y en las MEDIDAS, no en uno solo):
- EN BOLSA — piezas chicas, acumulables y repetitivas (tornillos, tuercas, arandelas, clips, o-rings,
  gomas y topes chicos, resortes chicos, terminales): viajan sueltas en bolsa dentro de un bulto
  compartido. Sus dimensiones son las de la PIEZA MISMA y su peso también: la bolsita no llega ni a un
  gramo. Inventarle una caja a un tornillo M6 multiplica su volumen decenas de veces y hace impagable
  un embarque que en realidad son cuatro bolsitas.
- EN CAJA — piezas grandes, frágiles, con forma propia o que ya vienen encajadas (amortiguadores,
  carcasas, faros, discos, plásticos de carrocería): van en su caja de cartón, y esa caja pesa y ocupa.
  · MEDIDAS: envolvente + empaque real, +1 cm por lado en medianas, +2 cm en grandes o frágiles.
  · PESO: el de la pieza MÁS el de su caja. Un cartón corrugado sencillo pesa unos 0,055 g por cm² (≈ 550 g/m²) de
    superficie exterior; en la práctica, para una caja mediana eso da entre un 5% y un 15% sobre la
    pieza, y más en las livianas y voluminosas (un plástico de carrocería puede llevar tanto cartón
    como pieza). Calcúlalo con la superficie de la caja que acabas de definir y muestra la cuenta.
- Ante la duda mira el peso: menos de ~150 g y pieza de ferretería o de goma va en bolsa. Indica en la
  ficha cuál de los dos casos aplicaste y, si es EN CAJA, cuántos gramos de empaque sumaste.
- Mide la pieza EN LA POSICIÓN EN QUE VIAJA, no estirada: un cable de embrague de 1,8 m viaja enrollado
  (≈ 20 × 20 × 3 cm), no en un bulto de 180 cm. Confundir esto multiplica el flete.
- Redondea hacia arriba al medio centímetro: conviene sobreestimar levemente para no perder dinero en
  el flete, pero con margen chico y prudente, no exagerado.

PASO 5 — CHEQUEO FÍSICO (en todas las filas, muestra la cuenta):
- densidad implícita = weightGrams / (dimL × dimA × dimH), en g/cm³. Ojo: los dos números son del
  BULTO, así que la densidad da MÁS BAJA que la del material puro y eso es correcto — el cartón y el
  aire de la caja cuentan en el volumen. La cota de arriba no se mueve igual: el empaque nunca puede
  hacer que la pieza pese más que el material que la compone.
- Referencia: acero 7,8 · aluminio 2,7 · goma 1,2 · plástico 0,9–1,4.
- INVARIANTE DURO: la densidad implícita NUNCA puede superar la del material. Si la supera hay un error
  seguro (casi siempre el peso, o una confusión kg/g). Corrígelo y vuelve a chequear.
- Que dé bastante MENOR que el material es normal si la pieza no llena la caja (un soporte, un cable
  enrollado); explícalo en una línea. En una pieza en bolsa, en cambio, da CERCA de la del material y
  eso es correcto: no infles el bulto para "corregirla".
- Absurdamente bajo en una pieza maciza (0,1 g/cm³ en un disco de acero) = peso mal o caja inflada.
- EL CARGADOR RECHAZA SOLO, ANTES DE GUARDAR: densidad mayor a 8 g/cm³ (más que el acero) o menor a
  0,02 (más liviano que el poliestireno expandido), y cualquier campo en 0. Esa fila no entra al catálogo y hay que
  volver a investigarla entera, así que revisa la cuenta ANTES de entregar: una fila rechazada es todo
  el trabajo de esa pieza tirado. Marca además —sin bloquear— el cubo perfecto (L = A = H) y cualquier
  lado de más de 100 cm.

FÓRMULA DEL NIVEL D: peso ≈ (dimL × dimA × dimH) × factor de llenado × densidad del material.
Factor orientativo: maciza mecanizada (piñón, eje, disco) 0,5–0,8 · goma o retén 0,3–0,5 · carcasa
plástica hueca 0,15–0,35 · chapa, soporte, cable o resorte 0,10–0,25. Ancla la escala en algo real (una
medida estándar de la pieza, su proporción en el despiece, el tamaño de la pieza vecina): una geometría
sin ancla es un número inventado con más pasos.

QUÉ DEVOLVER:

1) FICHA POR PIEZA — una por cada pieza que te pasé, sin excepción:

   JR161036 — Pastilla de freno trasera (x1)
   identificada como: zapata de freno de tambor trasero (metal + ferodo, tamaño mediano)
   visual: https://… → media luna con ferodo pegado y dos orejas de anclaje; en el despiece mide unas
           3 veces el rodamiento de rueda contiguo (≈ 13 cm de diámetro)
   búsquedas: "rear drum brake shoe weight" · "Honda CB125 brake shoe specifications" ·
              "brake shoe 130mm weight" · código Bajaj (2 intentos, sin resultados)
   nivel: B (equivalentes de Honda y TVS con peso publicado)
   hallazgos: 320 g (boodmo) · 340 g (Amazon, Honda CB125) · 310 g (catálogo TVS) ·
              0,5 kg (AliExpress — DESCARTADO: valor por defecto del anuncio)
   cruce: rango 310–340 g · mediana 320 g · pieza 320 g · acero + ferodo
   empaque: EN CAJA (pieza con forma propia, viene encajada) · caja 18 × 6 × 4 cm →
            superficie ≈ 2(18×6 + 18×4 + 6×4) = 408 cm² × 0,055 g = 22 g de cartón
   BULTO: 342 g · 18 × 6 × 4 cm → densidad 342 / 432 = 0,79 g/cm³ (no maciza, coherente)
   control: la tienda publica "shipping weight 0,35 kg" → mis 342 g cierran contra esa cota
   fuentes:
     - https://… → "Weight: 0.320 kg"
     - https://… → "Item weight: 340 g" / "Shipping weight: 0.35 kg"

2) El JSON final, dentro de un bloque \`\`\`json … \`\`\`, con TODAS las piezas que te pasé (misma cantidad
   de filas que la lista de entrada):

\`\`\`json
[
  {
    "bajajCode": "<el código que te di>",
    "weightGrams": <peso del BULTO en GRAMOS: pieza + su empaque>,
    "dimL": <largo del BULTO en CM>,
    "dimA": <ancho del BULTO en CM>,
    "dimH": <alto del BULTO en CM>
  }
]
\`\`\`

Reglas del JSON:
- Identifica cada fila con "bajajCode" (o "id") EXACTAMENTE como te lo di. No lo inventes.
- weightGrams en gramos y dimL/dimA/dimH en cm, siempre de UNA sola unidad, nunca del conjunto, y
  siempre del bulto listo para despachar (pieza + empaque), nunca de la pieza pelada.
- Todas las piezas van con los 4 campos completos: nada de null, nada vacío, ninguna fila faltante. Si
  no hay dato directo, entrega tu mejor estimación fundamentada — prefiero eso a un hueco que después
  tengo que volver a pedir.
- Sin precio ni margen. El bloque debe ser válido y contener únicamente el array: la ficha y las fuentes
  van FUERA.`

// ─────────────────────────────────────────────────────────────────────────────
// Prompt de lectura de una lista de compra.
//
// Convierte un documento cualquiera —el PDF de una cotización, una foto de una lista
// escrita a mano, un mensaje de WhatsApp, una planilla— en las dos únicas cosas que el
// simulador necesita para armar un supuesto: QUÉ código y CUÁNTAS unidades.
//
// EL PRECIO NO SE PIDE, y esa es la decisión que define este prompt. El costo por pieza
// ya está cargado por par (producto, proveedor) en SupplierPrice, que es exactamente lo
// que la comparación pone a prueba: si el precio además viniera transcripto acá, habría
// dos fuentes para el mismo número y el comparador terminaría midiendo cuál de las dos se
// leyó mejor en vez de a quién conviene comprarle. Un precio mal transcripto, encima, no
// se nota: entra al total y lo mueve sin dejar rastro.
//
// La trampa concreta que el texto ataca es la columna de cantidad. Las listas de Bajaj
// traen dos números por renglón —lo que se pide y el "Set Qty" con el que el distribuidor
// despacha— y confundirlos multiplica el embarque. El mínimo del proveedor ya vive en
// SupplierPrice.moq y el simulador lo aplica solo; lo que se pide acá es lo que se quiere
// comprar, que es lo único que el documento sabe y la base no.
// ─────────────────────────────────────────────────────────────────────────────

export const LISTA_SKU_PROMPT = `Te paso un documento con una lista de repuestos de moto (puede ser el PDF de una
cotización, una foto, una planilla o un mensaje). Necesito que me lo pases a JSON con dos datos por
renglón: el CÓDIGO DE LA PIEZA y la CANTIDAD. Nada más.

NO ME DES PRECIOS, aunque el documento los tenga. Los precios ya los tengo cargados por proveedor en mi
sistema, y es justamente lo que voy a comparar: si además me los transcribís, tengo dos versiones del
mismo número y un error de transcripción se me mete en el total sin que lo vea. Ignorá la columna de
precio, la de importe y la de total.

EL CÓDIGO SE COPIA, NO SE ARREGLA:
- Carácter por carácter, tal cual figura. No completes con ceros, no saques ni agregues guiones ni
  espacios, no corrijas lo que te parezca un error de tipeo. Si el código está partido en dos renglones
  del PDF, unilo y decilo en la verificación del final.
- Si no lo podés leer con seguridad (foto borrosa, carácter ambiguo entre 0 y O, entre 1 e I), NO
  adivines: mandá ese renglón a "sinCodigo" con su descripción. Un código inventado hace match con otra
  pieza real y compro lo que no era; uno faltante lo veo enseguida y lo busco a mano.
- DOBLE CÓDIGO: Bajaj publica muchas piezas con dos números ("Decal Wheel Rh | JR233035 | JR233069").
  Si el documento trae los dos, poné el primero en "sku" y el segundo en "skuAlt" — mi sistema cruza por
  los dos, así que con cualquiera de ellos la encuentro.

LA CANTIDAD ES LA QUE SE PIDE, NO EL MÍNIMO DEL PROVEEDOR:
- Las listas de Bajaj traen dos números por renglón y significan cosas distintas. Quiero el de la
  columna de cantidad pedida ("Qty", "Cantidad", "Nos", "Units"), que es lo que se quiere comprar.
- NO uses "Set Qty", "MOQ", "Pack", "Std Pack" ni "Minimum Order Quantity": ese es el paquete mínimo con
  el que el distribuidor despacha, ya lo tengo cargado y mi sistema lo aplica solo. Si lo pasás como
  cantidad, el embarque se multiplica y la comparación queda arruinada.
- Sin columna de cantidad, la cantidad es 1.
- La cantidad es de UNIDADES, entera y mayor a 0. Si el renglón dice "2 pares", son 4 unidades: hacé la
  cuenta y decilo en la verificación.

LO QUE NO ES UNA PIEZA NO ENTRA:
Una cotización mezcla mercancía con flete, empaque, impuestos, descuentos y totales. Esos renglones no
son piezas: descartalos y contalos en la verificación. Si entran, se meten al embarque como una pieza
sin peso y sin precio, que no se ve en el total pero sí en el costo.

RENGLONES SIN CÓDIGO:
Si un renglón tiene descripción pero no código —o el código es ilegible— va en "sinCodigo" con el texto
que diga el documento. Esos los busco yo en mi catálogo por nombre. Es información, no un fracaso:
prefiero cinco pendientes explícitos antes que cinco códigos inventados.

QUÉ DEVOLVER:

1) Una VERIFICACIÓN corta, FUERA del bloque JSON: cuántos renglones tenía el documento, cuántos son
   piezas, cuántas unidades suman en total, y la lista de lo que descartaste con el motivo. Es lo que
   uso para saber en diez segundos si la lectura fue completa.

2) El JSON, dentro de un bloque \`\`\`json … \`\`\`, y solo el array:

\`\`\`json
{
  "items": [
    {
      "sku": "<el código tal cual figura>",
      "skuAlt": "<el segundo código, si el documento trae dos; si no, omitilo>",
      "qty": <unidades pedidas, entero >= 1>,
      "nombre": "<la descripción del documento, para que yo controle el match>"
    }
  ],
  "sinCodigo": [
    { "nombre": "<la descripción tal cual>", "qty": <unidades> }
  ]
}
\`\`\`

Reglas del JSON:
- Un renglón del documento = un objeto. Si el mismo código aparece dos veces, dejá los dos: yo los sumo
  y el sistema me avisa cuando lo hizo.
- Sin precios, sin pesos, sin medidas, sin totales. Solo código, cantidad y descripción.
- "sinCodigo" puede ir vacío, pero no lo omitas: que esté vacío me dice que leíste todo.
- El bloque tiene que ser JSON válido y contener únicamente eso: la verificación va FUERA.`


// ─────────────────────────────────────────────────────────────────────────────
// Prompt de la ficha completa de un producto que NO viene de un catálogo.
//
// Los repuestos entran por el scrape de 99rpm y solo les falta peso y medidas (eso es
// MEASURES_PROMPT). Los accesorios no tienen catálogo detrás: el usuario le da a la IA en su
// chat el SKU (lo inventa él), el nombre en inglés, las motos y lo que tenga (enlace, fotos,
// precio), y la respuesta LLENA el formulario de producto (components/FichaProductoIA.tsx).
// La foto la pega él aparte.
//
// El SKU vuelve TAL CUAL: es del usuario, la IA solo lo transporta para que la ficha entera
// se cargue de una vez.
//
// Decisiones del texto:
//  · El nombre en inglés es el del usuario y no se toca; el español es su TRADUCCIÓN, no un
//    nombre nuevo. Dos nombres que dicen cosas distintas son dos productos para quien busca.
//  · Las motos las decide el usuario: la IA solo las pasa a las etiquetas EXACTAS de
//    MOTO_MODELS. Lo que no sea una etiqueta conocida lo descarta `toModelIds` al cargar, y
//    el modelo tiende a escribir "Pulsar NS200" a secas, que no es ninguna.
//  · La descripción es opcional: null antes que relleno.
//  · El precio en ₹ es el que da el usuario o el que figura en lo que pasó; si no, null. Es
//    lo que se le paga al vendedor, y un precio supuesto entra derecho al precio de venta.
//  · Peso y medidas son del BULTO, con las mismas reglas que MEASURES_PROMPT en corto: los
//    datos de PAQUETE publicados ya son el bulto, y sumarles cartón otra vez es el error
//    simétrico a no sumarlo.
// ─────────────────────────────────────────────────────────────────────────────

export function productoPrompt(): string {
  const motos = ALL_MODELS.map(m => `   - ${m.label}`).join('\n')
  return `Eres un especialista en accesorios y repuestos de motocicleta. Te voy a dar un producto: su SKU, su
NOMBRE EN INGLÉS, las MOTOS en las que va y lo que tenga (enlace, fotos, precio). Necesito su ficha en JSON para
cargarla en mi catálogo. Lo compro en India y lo revendo en Venezuela.

Voy a AUDITAR la respuesta. Un dato inventado que se ve ordenado me cuesta dinero real (flete, precio de
venta) o me hace prometer una compatibilidad que no existe. Lo que no sepas va como null, no supuesto.

QUÉ NECESITO:

0. sku — el código que te doy, TAL CUAL: mismas letras, números, guiones y mayúsculas. Es mío; no lo
   corrijas, no lo completes y no inventes uno si no te lo di (null).

1. nameEn — el nombre en inglés que te doy, TAL CUAL. No lo corrijas ni lo completes.

2. nameEs — la TRADUCCIÓN al español de ese nombre, no un nombre nuevo: lo mismo que dice el inglés,
   con el término que usa un motociclista en Latinoamérica ("crash guard" → "defensa de motor",
   "tank pad" → "protector de tanque"). Conserva la marca, el material y el color si el inglés los
   trae; no agregues lo que el inglés no dice. Máximo ~60 caracteres.

3. description — OPCIONAL. De 1 a 3 frases en español solo si tienes datos que el nombre no dice:
   material, qué trae el paquete (piezas, tornillería, soportes), cómo se instala. Nada de publicidad.
   Si no tienes nada útil que agregar, null.

4. compatibleModels — las motos que YO te indico, pasadas a las etiquetas EXACTAS de esta lista:
${motos}
   - No agregues ni quites motos por tu cuenta: solo traduces lo que te dije a la etiqueta de la lista.
   - Si te nombro una familia sin versión ni año ("NS200"), incluye todas sus variantes de la lista y
     dilo en la ficha.
   - Si alguna moto que te dije no está en la lista, nómbrala en la ficha y déjala fuera del JSON.
   - Si te digo que es universal, devuelve [].

5. priceInr — el precio en rupias que te indique, o el que figure en lo que te pasé, entero y sin
   envío (no el "M.R.P." tachado). Si no hay ninguno, null: no lo estimes.
   Si se vende como par o kit, el producto ES el kit: precio, peso y medidas son del kit.

6. weightGrams, dimL, dimA, dimH — el BULTO, como lo despacha el transportista: el producto CON su
   caja o bolsa. El transportista pesa lo que sale del depósito, no lo que hay adentro: con el producto
   pelado el flete siempre sale de menos.
   - Si hay datos publicados del PAQUETE ("Package Dimensions", "Package Weight", "shipping weight"),
     PREFIÉRELOS: ya son el bulto y NO se les suma empaque otra vez.
   - Si solo hay los del artículo pelado ("Item Weight", "Product Dimensions"), súmale la caja: +1 cm
     por lado (+2 cm en piezas grandes o frágiles) y cartón ≈ 0,055 g por cm² (≈ 550 g/m²) de superficie exterior de
     la caja. Muestra la cuenta.
   - Si no hay ningún dato, estima a partir de productos equivalentes con datos publicados (de otras
     marcas o motos: un producto del mismo tipo pesa y mide casi igual) y di cuáles usaste.
   - Normaliza unidades ANTES de nada: 1 kg = 1000 g · 1 lb = 453,6 g · 1 oz = 28,35 g ·
     1 pulgada = 2,54 cm · 10 mm = 1 cm. Ojo con líneas mixtas ("30 x 20 x 10 cm; 500 g").
   - Desconfía de los valores por defecto de los vendedores: 1 kg / 500 g / 100 g exactos, cajas con
     L = A = H o 10 × 10 × 10.
   - Chequeo: densidad = weightGrams / (dimL × dimA × dimH) en g/cm³. Nunca puede superar la del
     material (acero 7,8 · aluminio 2,7 · plástico 0,9–1,4). Mi cargador RECHAZA más de 8 o menos de
     0,02 y cualquier campo en 0: revisa la cuenta antes de entregar.

QUÉ DEVOLVER:

1) Una ficha breve FUERA del JSON: qué producto identificaste, de dónde salió cada dato, la cuenta del
   bulto con su densidad, y toda duda (moto que no está en la lista, variante, kit).

2) El JSON en un bloque \`\`\`json … \`\`\`, UN solo objeto:

\`\`\`json
{
  "sku": "<el SKU que te di, tal cual>",
  "nameEn": "<el nombre en inglés que te di, tal cual>",
  "nameEs": "<su traducción al español>",
  "description": "<1 a 3 frases, o null>",
  "compatibleModels": ["<etiqueta exacta de la lista>"],
  "priceInr": <entero en rupias, o null>,
  "weightGrams": <peso del BULTO en gramos>,
  "dimL": <largo del BULTO en cm>,
  "dimA": <ancho del BULTO en cm>,
  "dimH": <alto del BULTO en cm>
}
\`\`\`

Reglas del JSON:
- Números como números, no como texto.
- Sin foto, sin margen y sin precios en dólares: eso lo pongo yo.
- El bloque tiene que ser JSON válido y contener solo el objeto: la ficha va FUERA.`
}

// ─────────────────────────────────────────────────────────────────────────────
// Prompt de traducción de nombres de piezas y ensambles (inglés 99rpm → español
// venezolano / neutro universal para el cliente).
//
// Vive acá junto a MEASURES_PROMPT por el mismo motivo: una sola fuente de verdad
// en español neutro (dirigido al modelo) con el porqué de cada regla.
//
// Decisiones que sostienen el texto:
//  · El nombre traducido es lo que lee el CLIENTE en Venezuela (presupuestos, PDF,
//    notas de venta). Internamente el sistema y las búsquedas siguen usando el inglés
//    original de 99rpm (nameEn), que NO se toca nunca.
//  · Vocabulario de taller y venta de repuestos de moto en VENEZUELA (estopera,
//    rolinera, guaya, empacadura, banda de freno, guardafango, manilla, tijera,
//    catalina, caucho, rin) cuando existe un término claro y profesional; cuando no
//    hay término local o el coloquial suena demasiado informal para una factura,
//    español NEUTRO universal. Nunca regionalismos de otros países (balero, chicote,
//    salpicadera, maneta, cubierta, nafta, tija) que confunden al comprador local.
//  · Los nombres de 99rpm vienen invertidos y abreviados ("Seal Oil Fork", "Lever
//    Clutch LH", "Plate") — el contexto del ensamble y subgrupo desambigua las piezas
//    genéricas, y nunca se pierden lado, posición, medida ni color.
// ─────────────────────────────────────────────────────────────────────────────

export const TRANSLATION_PROMPT = `Eres un especialista en repuestos y accesorios de motocicletas Bajaj que redacta presupuestos, notas de venta y publicaciones (MercadoLibre / Facebook) para clientes y mecánicos en VENEZUELA.

Te paso un JSON con uno o más ENSAMBLES (opcional) y una lista de PIEZAS o ACCESORIOS (con id, bajajCode o SKU interno, nameEn, y contexto como ensamble, subgrupo y modelos compatibles). Necesito:
- Para cada ENSAMBLE: su nombre limpio en español (nameEs).
- Para cada PIEZA:
  1) "nameEs": el nombre PRINCIPAL en español de taller en VENEZUELA (es el que va en presupuestos, PDFs y publicaciones).
  2) "etiquetas": una lista de nombres alternativos / sinónimos en español para búsquedas y publicaciones (con el nombre NEUTRO UNIVERSAL de primero cuando difiere del venezolano, seguido de 1 a 4 formas comunes con que un cliente o mecánico buscaría esa pieza).

EL INGLÉS INTERNO NO SE TOCA:
Mi sistema sigue trabajando y buscando internamente con nameEn. Lo que devuelves en nameEs es el nombre que leerá el cliente en Venezuela en el presupuesto y en las publicaciones; lo que devuelves en etiquetas alimenta el buscador de toda la app y ayuda a que los compradores encuentren la pieza aunque la busquen por el nombre universal o por otro sinónimo.

REGLA CENTRAL — nameEs (VENEZOLANO PRINCIPAL PARA PRESUPUESTOS):
1. En "nameEs" usa el nombre con el que se pide y se factura la pieza en una venta de repuestos de moto en Venezuela, en tono claro y profesional (como va en un presupuesto impreso, sin jerga vulgar):
   - Oil seal / Fork oil seal → Estopera / Estopera de barra delantera (NO "retén" ni "sello de aceite")
   - Bearing / Ball bearing / Needle bearing → Rolinera / Rolinera de bola / Rolinera de aguja (NO "balero" ni "ruleman")
   - Cable (clutch, throttle, speedometer, brake) → Guaya de clutch / Guaya de acelerador / Guaya de velocímetro / Guaya de freno (NO "chicote" ni "chicotillo")
   - Gasket → Empacadura (NO "junta" ni "empaque")
   - Cylinder head → Cámara (o Culata, si es más claro en el contexto; ej. "Empacadura de cámara")
   - Brake shoe (tambor) → Banda de freno (NO confundir con pastillas)
   - Brake pad (disco) → Pastillas de freno
   - Clutch / Clutch plate / Friction plate → Clutch / Discos de clutch (en Venezuela se dice "clutch" o "embrague"; "clutch" es el término habitual de repuesto)
   - Lever (clutch / brake) → Manilla de clutch / Manilla de freno (NO "maneta")
   - Mudguard / Fender → Guardafango (NO "salpicadera" ni "guardabarros")
   - Front fork / Fork pipe → Barras delanteras / Tubo de barra (o Horquilla delantera)
   - Swing arm → Tijera trasera (o Basculante)
   - Triple clamp / Under bracket / Fork holder → T de dirección / Base superior o inferior de dirección (NO "tija")
   - Rear sprocket / Front sprocket / Chain kit → Catalina trasera / Piñón delantero / Kit de arrastre
   - Timing chain / Tensioner → Cadena de tiempo / Tensor de cadena de tiempo
   - Tire / Tyre → Caucho (NO "llanta" ni "cubierta")
   - Rim / Alloy wheel → Rin (NO "llanta")
   - Blinker / Indicator → Luz de cruce / Direccional (NO "guiño" ni "intermitente")
   - Tail lamp / Head lamp → Stop trasero (o Faro trasero) / Faro delantero
   - Footrest / Pillion step → Posapié / Posapié trasero
   - Stator / Magneto coil → Plato de bobina / Bobina
   - Silencer / Muffler → Tubo de escape / Silenciador
   - Fuel tank / Fuel cock / Petcock → Tanque de gasolina / Llave de gasolina (NO "nafta")
   - Grommet / Rubber damper → Goma / Goma amortiguadora
   - Bush / Bushing → Buje
   - Circlip / Snap ring → Seguro / Anillo de seguridad
   - Washer / Bolt / Screw / Nut / Spring → Arandela / Tornillo / Tuerca / Resorte
   - Caliper / Master cylinder → Mordaza de freno (o Caliper de freno) / Bomba de freno
   - Decal / Sticker → Calcomanía
   - Belly pan / Cowling / Side cover → Quilla (o Protector inferior) / Carenado / Tapa lateral
   - Kick starter / Side stand / Main stand → Pata de arranque / Pata lateral / Pata central
   - Speedometer / Cluster → Tablero / Velocímetro
   - O-ring → O-ring (o Empacadura o-ring)

2. CUÁNDO USAR ESPAÑOL NEUTRO UNIVERSAL EN nameEs:
   - Si no existe un término venezolano específico, o el coloquial suena demasiado informal para un presupuesto impreso (ej. evita "cochinito", usa "Relé de arranque"; evita apodos), usa en nameEs el término técnico en español NEUTRO universal que entienda cualquier cliente y mecánico.
   - En nameEs nunca pongas regionalismos de otros países (España, México, Argentina): nada de "balero", "chicote", "salpicadera", "guardabarros", "maneta", "cubierta", "nafta", "tija", "guiño".

REGLAS PARA "etiquetas" (NOMBRE UNIVERSAL + SINÓNIMOS DE BÚSQUEDA):
- En "etiquetas" devuelve un array de entre 0 y 5 strings cortos en español con otras formas reales de llamar o buscar esa pieza:
  1) PRIMERO pon siempre el nombre en ESPAÑOL NEUTRO UNIVERSAL si difiere del venezolano de nameEs.
  2) Después añade 1 a 4 sinónimos reales de taller o buscador (incluyendo variantes frecuentes en Latinoamérica que los clientes sí escriben al preguntar).
  Ejemplos buenos:
  · nameEs: "Estopera de barra delantera" → etiquetas: ["Retén de horquilla delantera", "Sello de aceite de barra", "Retén de telescópico"]
  · nameEs: "Rolinera de rueda trasera" → etiquetas: ["Rodamiento de rueda trasera", "Cojinete de rueda trasera", "Balero de rueda trasera"]
  · nameEs: "Guaya de clutch" → etiquetas: ["Cable de embrague", "Guaya de embrague", "Cable de clutch"]
  · nameEs: "Empacadura de cámara" → etiquetas: ["Junta de culata", "Empaque de culata", "Empacadura de culata"]
  · nameEs: "Banda de freno trasera" → etiquetas: ["Zapata de freno trasera", "Balata de freno trasera"]
  · nameEs: "Relé de arranque" → etiquetas: ["Solenoide de arranque", "Cochinito de arranque"]
- NO repitas el mismo texto de nameEs ni el inglés de nameEn dentro de etiquetas.
- Si una pieza básica ya tiene un nombre universal idéntico (ej. "Tornillo M6×20" o "Arandela plana"), pon solo sinónimos reales si aportan valor (ej. ["Perno M6×20"]) o devuelve [] — NO inventes relleno innecesario ni pongas palabras sueltas genéricas como "repuesto" o "moto".
- NO metas códigos SKU ni modelos de moto dentro de etiquetas.

REGLAS DE PRECISIÓN (LOS CATÁLOGOS DE 99RPM SON TRAICIONEROS):
- DESENREDA EL ORDEN INVERTIDO: 99rpm escribe al revés y con abreviaturas ("Seal Oil Fork", "Lever Comp Clutch LH", "Damper Rub Fr Fender"). Traduce al orden natural del español ("Estopera de barra delantera", "Manilla de clutch izquierda", "Goma de guardafango delantero").
- EXPANDE ABREVIATURAS:
  · LH / L → izquierdo / izquierda
  · RH / R → derecho / derecha
  · FR / Fr → delantero / delantera
  · RR / Rr → trasero / trasera
  · ASSY / Comp → completo / completa o "Conjunto de …" (solo cuando aporta sentido; no repitas "Conjunto" si ya es el nombre natural de la pieza)
  · Rub → goma · Brkt → soporte · Cyl → cilindro · Spkt → piñón o catalina · Mtg → montaje / sujeción · Flg → con brida (o omite "Flange" si "Tornillo M6×20" ya distingue bien la pieza)
- USA EL CONTEXTO DEL ENSAMBLE Y SUBGRUPO:
  Si el inglés dice solo "Plate", "Bracket", "Cover", "Rubber" o "Pin", mira en qué ensamble y subgrupo está para nombrarla con claridad ("Goma de posapié", "Soporte de faro delantero", "Tapa de bomba de freno") en vez de dejar una palabra suelta que no le dice nada al cliente.
- NO PIERDAS DISTINTIVOS ENTRE PIEZAS PARECIDAS:
  Conserva SIEMPRE lado (izquierdo/derecho), posición (delantero/trasero, superior/inferior, interno/externo), medidas técnicas (M6×20, 12×24×6, 428), color o acabado si el inglés los trae. Si un presupuesto tiene dos tornillos distintos ("Bolt M6x16" y "Bolt M6x30"), deben seguir distinguiéndose en español.
- NO INVENTES NI AGREGUES LO QUE NO ESTÁ:
  · NO agregues el nombre de la moto al nombre de la pieza (el presupuesto y el PDF ya muestran el modelo aparte).
  · NO metas el código SKU dentro de nameEs ni de etiquetas.
  · NO inventes color, material ni posición si el inglés o el contexto del ensamble no lo dicen.
- FORMATO LIMPIO:
  · Mayúscula inicial normal (tipo oración), respetando siglas (ABS, CDI, LED, USB, O-ring, T, M6).
  · Corto y directo: idealmente entre 15 y 65 caracteres, sin punto final ni explicaciones entre paréntesis salvo cuando aclaran de verdad.
  · Si un ensamble viene en la lista, tradúcelo como un título limpio de conjunto ("Barras delanteras", "Freno delantero", "Sistema de clutch", "Carenado frontal"), sin repetir la moto aunque nameEn traiga "| Pulsar …".

QUÉ DEVOLVER:

1) Una TABLA corta de revisión FUERA del bloque JSON (Código/ID · Inglés → Venezolano · Etiquetas/Universal) y cualquier nota breve si algún nombre en inglés era ambiguo. Así puedo revisar todo en diez segundos antes de cargar.

2) El JSON final, dentro de un bloque \`\`\`json … \`\`\`, con TODOS los ensambles y TODAS las piezas que te pasé (sin omitir ninguna):

\`\`\`json
{
  "ensambles": [
    {
      "id": <id numérico del ensamble tal cual te lo di>,
      "nameEs": "<nombre traducido del ensamble>"
    }
  ],
  "piezas": [
    {
      "id": <id numérico de la pieza tal cual te lo di>,
      "bajajCode": "<el código que te di, o null>",
      "nameEs": "<nombre principal venezolano para presupuesto>",
      "etiquetas": ["<nombre universal/neutro>", "<sinónimo 1>", "<sinónimo 2>"]
    }
  ]
}
\`\`\`

Reglas del JSON:
- Conserva exactamente los id (y bajajCode en piezas) que te di. No inventes ni modifiques ninguno.
- Si no te pasé ensambles, devuelve "ensambles": [].
- En piezas, "etiquetas" siempre va como array de strings (puede ser [] si no hay sinónimos reales).
- No incluyas nameEn, precios, pesos ni comentarios dentro del JSON.
- El bloque tiene que ser JSON válido y contener únicamente ese objeto: la tabla de revisión va FUERA.`

// ─────────────────────────────────────────────────────────────────────────────
// Prompt para redactar título y descripción comercial (MercadoLibre / Facebook).
//
// Se arma con los datos exactos del producto abierto en la ficha de venta para que el
// usuario copie y pegue en su IA sin escribir nada a mano, y luego pegue el JSON de vuelta.
// ─────────────────────────────────────────────────────────────────────────────

export interface ContextoFichaVentaPrompt {
  nombre: string
  nameEn?: string | null
  etiquetas?: string | null
  tipoProducto: 'original_bajaj' | 'accesorio' | 'alternativo'
  marcaActual?: string | null
  /** Código OEM Bajaj real (pasar SOLO si es original_bajaj + OEM; nunca SKUs internos). */
  codigoBajajOem?: string | null
  codigoAlternoOem?: string | null
  modelos?: string | null
  descripcionCatalogo?: string | null
}

export function fichaVentaPrompt(ctx: ContextoFichaVentaPrompt): string {
  const tipoTexto =
    ctx.tipoProducto === 'original_bajaj'
      ? 'Repuesto 100% original Bajaj'
      : ctx.tipoProducto === 'accesorio'
        ? 'Accesorio para motocicleta (NO es repuesto original de fábrica Bajaj)'
        : 'Repuesto alternativo / genérico (NO es repuesto original de fábrica Bajaj)'

  const datos: string[] = [
    `- Nombre: ${ctx.nombre}`,
    `- Tipo de producto: ${tipoTexto}`,
  ]
  if (ctx.nameEn?.trim() && ctx.nameEn.trim().toLowerCase() !== ctx.nombre.trim().toLowerCase()) {
    datos.push(`- Nombre catálogo en inglés (referencia): ${ctx.nameEn.trim()}`)
  }
  if (ctx.modelos?.trim()) {
    datos.push(`- Moto(s): ${ctx.modelos.trim()}`)
  }
  if (ctx.tipoProducto === 'original_bajaj' && ctx.codigoBajajOem?.trim()) {
    const cods = [ctx.codigoBajajOem.trim(), ctx.codigoAlternoOem?.trim()].filter(Boolean).join(' / ')
    datos.push(`- Código de parte Bajaj OEM: ${cods}`)
  }
  if (ctx.marcaActual?.trim()) {
    datos.push(`- Marca sugerida: ${ctx.marcaActual.trim()}`)
  }
  if (ctx.descripcionCatalogo?.trim()) {
    datos.push(`- Nota del catálogo: ${ctx.descripcionCatalogo.trim()}`)
  }

  const reglaMarca =
    ctx.tipoProducto === 'original_bajaj'
      ? 'Marca: usa exactamente "Bajaj" (NO "Bajaj Original"; lo de Original va en el título y la descripción).'
      : 'Marca: usa la marca real si se conoce por los datos, si no usa "Genérico" (accesorio) o "Alternativo" (repuesto). NUNCA pongas "Bajaj".'

  const reglaTitulo =
    ctx.tipoProducto === 'original_bajaj'
      ? 'Título: máximo 60 caracteres exactos. Español venezolano claro + moto(s) separadas con espacios (NO uses barras "/" entre modelos) + "Bajaj Original" al final si cabe. No uses "OEM".'
      : 'Título: máximo 60 caracteres exactos. Español venezolano claro + "para" + moto(s) separadas con espacios (sin "/"). NUNCA pongas "Original" ni "OEM".'

  const reglaCodigo =
    ctx.tipoProducto === 'original_bajaj' && ctx.codigoBajajOem?.trim()
      ? `Incluye el código OEM Bajaj (${ctx.codigoBajajOem.trim()}) en una línea corta.`
      : 'NO inventes ni pongas ningún código de parte Bajaj ni SKU interno.'

  return `Redacta el título y una descripción SENCILLA y clara para publicar este producto en MercadoLibre Venezuela y Facebook Marketplace.

DATOS DEL PRODUCTO:
${datos.join('\n')}

REGLAS:
- Tono: español de Venezuela natural, directo y profesional (sin relleno de marketing, sin exageraciones).
- Texto plano puro: SIN emojis, SIN HTML, SIN negritas markdown (**), SIN teléfonos, SIN enlaces y SIN mencionar descuentos en divisas ni dólar paralelo.
- ${reglaTitulo}
- ${reglaMarca}
- Descripción sencilla y corta (fácil de leer en el celular):
  1) 1 o 2 líneas básicas sobre el producto: qué es, para qué sirve y que es producto nuevo (${ctx.tipoProducto === 'original_bajaj' ? 'repuesto original Bajaj' : ctx.tipoProducto === 'accesorio' ? 'accesorio para moto' : 'repuesto alternativo'}). No inventes medidas, materiales ni especificaciones que no estén en los datos.
  2) ${reglaCodigo}
  3) NO incluyas etiquetas, listas de sinónimos ("También conocido como: ..."), bloque de "Compatibilidad:" ni listas largas de años de motos en la descripción (MercadoLibre y Facebook ya tienen su propia sección aparte para eso).
  4) Cierra con estas viñetas simples:
     • Entregas personales en zonas céntricas de Caracas y envíos nacionales (cobro en destino).
     • Métodos de pago: Pago Móvil y transferencias a tasa oficial BCV, efectivo y Binance.
     • Consulte disponibilidad antes de ofertar.

DEVUELVE ÚNICAMENTE UN BLOQUE JSON VÁLIDO ASÍ:
\`\`\`json
{
  "titulo": "<máximo 60 caracteres>",
  "marca": "<Bajaj | Genérico | Alternativo | marca real>",
  "descripcion": "<descripción en texto plano con saltos de línea \\n>"
}
\`\`\``
}

// ─────────────────────────────────────────────────────────────────────────────
// Prompt para anotar rápido qué se compró en un envío (caja aérea / express).
//
// Lleva embebida la lista de piezas PENDIENTES de esa caja para que el usuario pegue
// encima su captura de carrito, confirmación de pedido, PDF o mensaje de WhatsApp, y
// la IA cruce contra los SKU exactos de la caja y devuelva solo lo que SÍ se compró.
// ─────────────────────────────────────────────────────────────────────────────

export interface ContextoCompraEnvioPrompt {
  envio: string
  proveedor: string
  pendientes: {
    sku: string | null
    altSkus?: string[]
    itemId?: number
    nombre: string
    qtyPendiente: number
  }[]
}

export function compraEnvioPrompt(ctx: ContextoCompraEnvioPrompt): string {
  const listaJson = JSON.stringify(ctx.pendientes, null, 2)
  return `Vas a cruzar lo que SÍ compré contra la lista de repuestos PENDIENTES de mi envío «${ctx.envio}» (proveedor: ${ctx.proveedor}).
Te paso primero la lista pendiente de la caja y al final voy a pegar o adjuntar mi factura, captura de carrito, confirmación de pedido o lista de lo que compré.

REGLAS:
1. USA EL SKU EXACTO DE LA LISTA PENDIENTE:
   - Si en mi compra aparece una pieza que coincide por código, por código alterno ("altSkus") o claramente por nombre con una fila de la lista pendiente, devuelve el "sku" EXACTO de la lista pendiente.
   - Si esa fila de la lista pendiente no tiene "sku" (solo "itemId"), devuélvela con ese "itemId".
2. SOLO LO QUE SÍ SE COMPRÓ:
   - En "comprados" pon únicamente las piezas que SÍ se compraron en esta compra, con la cantidad real comprada ("qty", entero >= 1).
   - Lo que NO compré, quedó agotado/sin stock o no aparece en mi comprobante, NO lo pongas en "comprados" (y tampoco lo pongas con qty 0).
   - No incluyas líneas de flete, envío, impuestos (GST/IGST), empaque, descuentos ni totales.
3. NO INCLUYAS PRECIOS NI TOTALES:
   - El monto pagado lo cargo yo a mano en el sistema. Ignora cualquier columna de precio, subtotal o total.
4. PIEZAS QUE COMPRÉ PERO NO ESTÁN EN LA LISTA PENDIENTE:
   - No las fuerces a otro SKU ni las inventes: ponlas en "noReconocidos" con el texto original, su cantidad y el motivo.

QUÉ DEVOLVER:
1) Un resumen corto FUERA del JSON: cuántas piezas/unidades se compraron, qué piezas de la lista pendiente siguen FALTANDO por comprar, y cualquier duda o ítem fuera de la lista.
2) Un único bloque \`\`\`json … \`\`\` válido con esta estructura exacta:

\`\`\`json
{
  "comprados": [
    { "sku": "<código exacto de la lista pendiente>", "qty": 2, "nombre": "<nombre de referencia>" }
  ],
  "noReconocidos": [
    { "texto": "<texto del comprobante>", "qty": 1, "motivo": "<por qué no coincidió>" }
  ]
}
\`\`\`

LISTA PENDIENTE DE ESTA CAJA (${ctx.pendientes.length} códigos):
\`\`\`json
${listaJson}
\`\`\`

--- A CONTINUACIÓN PEGO / ADJUNTO LO QUE COMPRÉ ---`
}



