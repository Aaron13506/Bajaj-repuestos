"""Gestiona el flujo de redibujos técnicos OEM para las láminas únicas de N160.

Uso:
  1) Preparar carpeta de trabajo e índice (solo la primera vez o tras cambiar láminas):
     .\\.venv-ocr\\Scripts\\python.exe scripts/aplicar-redibujos-n160.py --preparar

  2) Aplicar redibujos colocados en laminas-n160/02-listas/:
     .\\.venv-ocr\\Scripts\\python.exe scripts/aplicar-redibujos-n160.py
"""

import argparse
from contextlib import closing
import csv
import hashlib
import html
import json
from collections import defaultdict
from pathlib import Path
import re

import numpy as np
from PIL import Image, ImageDraw, ImageFont
from pypdfium2 import PdfDocument


ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / 'scripts/data'
REDIBUJOS = DATA / 'redibujos-n160'
PUBLIC = ROOT / 'public/despieces/n160'
WORK = ROOT / 'laminas-n160'
ORIGINALES = WORK / '00-originales'
PENDIENTES = WORK / '01-pendientes'
LISTAS = WORK / '02-listas'
COMPARATIVAS = WORK / '03-comparativas'
MANIFEST = WORK / 'mapa-laminas.json'
INDICE_CSV = WORK / 'INDICE.csv'
INDICE_MD = WORK / 'INDICE.md'
PROMPTS_MD = WORK / 'PROMPTS.md'
REVISAR_HTML = WORK / 'REVISAR.html'
MANUALES_DEFAULT = Path(r'C:\Users\Aaron\Documents\SparePartsManuals\N160')
CROPS_PDF = {
    'carburada': (.047, .14, .475, .865),
    'fi-2025': (.032, .174, .478, .817),
}

PROMPTS_TEXT = """# Prompts de Redibujo Técnico OEM (Gemini y ChatGPT)

## 1. Gemini (web / app)
1. Abre un chat nuevo con edición/generación de imágenes activa (*Imagen / Nano Banana*).
2. Adjunta la imagen desde `laminas-n160/01-pendientes/`.
3. Pega este prompt:

```text
Redraw this motorcycle spare-parts exploded diagram into an ultra-clean, high-resolution OEM technical parts manual illustration (like Honda / Yamaha / Partzilla exploded diagrams).

STRICT RULES:
- Keep EVERY SINGLE part, bolt, nut, washer, O-ring, clamp, hose, dashed assembly box, leader line, and callout number in the EXACT SAME POSITION with the EXACT SAME NUMBER.
- Do NOT add, remove, merge, reposition, or renumber any part or any digit.
- Replace all bright CAD colors (red, green, blue, yellow, pink, cyan, purple) with crisp black-and-white technical engineering line art with subtle light mechanical shading/hatching and clean black outlines.
- Keep callout numbers sharp, clean, and legible in solid black or dark navy blue.
- Remove any outer cyan/blue rectangular page border.
- Pure solid white (#FFFFFF) background. No title, no header, no watermark, no cropping at the edges.
```

- **Láminas densas (+15 números):** agrega al final la línea de la columna **Posiciones** de `INDICE.md`:
  `Verify every callout number is preserved accurately: [pegar lista de posiciones].`
- **En el mismo chat:** puedes hacer 3 a 5 láminas seguidas subiendo la siguiente imagen y escribiendo:
  `Apply the exact same OEM technical line-art redraw and strict preservation rules to this new diagram.`
  Después de ~5 imágenes abre un chat nuevo para que no arrastre piezas anteriores.

---

## 2. ChatGPT (web / app)
1. Abre un chat nuevo con *Crear imagen* / edición de imágenes (GPT Image).
2. Sube la imagen desde `laminas-n160/01-pendientes/` y pega este prompt:

```text
Edit this exact uploaded image into a crisp OEM motorcycle spare-parts manual exploded diagram (Honda / Yamaha / Partzilla line-art style). Do NOT recompose or crop the layout.

MANDATORY CONSTRAINTS:
1. Preserve the EXACT vertical portrait aspect ratio and full framing with generous white margin on all four sides (do not cut off any part or number).
2. Keep EVERY component, screw, washer, clip, gasket, hose, dashed grouping box, leader line, and callout number in the EXACT same location with the EXACT same number. Zero missing parts, zero invented parts, zero altered digits.
3. Convert all colored 3D CAD parts into crisp black-and-white technical line art with clean black outlines and minimal light technical shading.
4. Pure flat white (#FFFFFF) background. Remove any outer blue frame line.
5. Do NOT add any title, text labels, logo, border, or watermark.
```

- **Recomendación en ChatGPT:** haz 1 lámina por chat (o máximo 2). Si corta un borde o falla un número, responde en el mismo chat:
  `Fix only this error without changing anything else: [indica el número o pieza afectada].`

---

## Checklist rápido (5 segundos antes de guardar)
1. **Números:** revisa que estén todos los de la columna **Posiciones** en `INDICE.md` (incluyendo repetidos como dos `3` o letras como `1A`, `4A`, `14A`).
2. **Piezas chicas:** tornillos, arandelas, clips y O-rings no omitidos ni fusionados.
3. **Bordes:** que no haya cortado mangueras, ejes ni líneas punteadas.
4. **Guardar:** coloca el archivo descargado en `laminas-n160/02-listas/` con el **ID de 3 dígitos al inicio** (ej. `003.png` o `003_valve.jpg`) y ejecuta:
```powershell
.\\.venv-ocr\\Scripts\\python.exe scripts/aplicar-redibujos-n160.py
```
"""

MODELS = {
    'PULSAR_N160_CARB_ANALOGICA': 'carburada-v1',
    'PULSAR_N160_CARB_DIGITAL': 'carburada-v2',
    'PULSAR_N160_FI_DOBLE_BUJIA': 'fi-2025',
    'PULSAR_N160_FI_UNA_BUJIA': 'fi-2025',
}
IMG_EXTS = {'.png', '.jpg', '.jpeg', '.webp'}


def slugify(text):
    clean = re.sub(r'[^A-Za-z0-9]+', '_', text).strip('_')
    return clean[:42] or 'Lamina'


def norm_vec(path):
    im = Image.open(path).convert('L').resize((128, 128), Image.Resampling.LANCZOS)
    a = np.asarray(im, dtype=np.float32).ravel()
    a -= a.mean()
    n = np.linalg.norm(a)
    return a / n if n > 0 else a


def strip_blue_frame(im):
    arr = np.asarray(im.convert('RGB'))
    h, w, _ = arr.shape
    r, g, b = arr[:, :, 0].astype(int), arr[:, :, 1].astype(int), arr[:, :, 2].astype(int)
    cyan = (b > 130) & (b - r > 22)
    top_cut, bot_cut, left_cut, right_cut = 0, h, 0, w
    for y in range(int(h * 0.06)):
        if cyan[y].mean() > 0.35:
            top_cut = y + 5
    for y in range(h - 1, int(h * 0.94), -1):
        if cyan[y].mean() > 0.35:
            bot_cut = y - 5
    for x in range(int(w * 0.06)):
        if cyan[:, x].mean() > 0.35:
            left_cut = x + 5
    for x in range(w - 1, int(w * 0.94), -1):
        if cyan[:, x].mean() > 0.35:
            right_cut = x - 5
    cropped = im.crop((left_cut, top_cut, right_cut, bot_cut))
    arr2 = np.asarray(cropped)
    non_white = (arr2[:, :, 0] < 238) | (arr2[:, :, 1] < 238) | (arr2[:, :, 2] < 238)
    ys, xs = np.where(non_white)
    if len(ys):
        pad = 24
        y0, y1 = max(0, int(ys.min()) - pad), min(arr2.shape[0], int(ys.max()) + pad + 1)
        x0, x1 = max(0, int(xs.min()) - pad), min(arr2.shape[1], int(xs.max()) + pad + 1)
        cropped = cropped.crop((x0, y0, x1, y1))
    return cropped


def clean_white_bg(im):
    arr = np.asarray(im.convert('RGB')).copy()
    bg = (arr[:, :, 0] >= 246) & (arr[:, :, 1] >= 246) & (arr[:, :, 2] >= 246)
    arr[bg] = 255
    return Image.fromarray(arr)


def sort_pos(pos):
    num = int(''.join(c for c in pos if c.isdigit()) or '0')
    suf = ''.join(c for c in pos if not c.isdigit())
    return (num, suf)


def build_manifest():
    manuals = json.loads((DATA / 'n160-latam.json').read_text(encoding='utf-8'))
    info = defaultdict(lambda: {'titles': set(), 'positions': set()})
    for m in manuals:
        src = MODELS[m['model']]
        gsrc = 'carburada' if src.startswith('carburada') else src
        for s in m['sections']:
            for p in s['parts']:
                if p[5].startswith('B1JRF79V'):
                    continue
                info[(gsrc, p[0])]['titles'].add(s['title'])
                info[(gsrc, p[0])]['positions'].add(p[1])

    entries = []
    # 1. FI 2025 CAD plates (p.14..68, excl. p.25 ad & p.69-70 color painted photos)
    fi_groups = []
    for pno in (*range(14, 25), *range(26, 69)):
        f = PUBLIC / f'fi-2025-{pno}.webp'
        if not f.is_file():
            continue
        v = norm_vec(f)
        placed = False
        for g in fi_groups:
            if float(np.dot(v, g['vec'])) > 0.96:
                g['pages'].append(pno)
                placed = True
                break
        if not placed:
            fi_groups.append({'pages': [pno], 'vec': v})

    idx = 1
    for g in fi_groups:
        pages = g['pages']
        rep = pages[0]
        titles = sorted({t for p in pages for t in info[('fi-2025', p)]['titles']})
        positions = sorted({pos for p in pages for pos in info[('fi-2025', p)]['positions']}, key=sort_pos)
        title = ' / '.join(titles) or f'FI 2025 p.{rep}'
        code = f'fi-2025-{rep}'
        stem = f'{idx:03d}__{code}__{slugify(title)}'
        targets = [f'fi-2025-{p}.webp' for p in pages]
        entries.append({
            'id': f'{idx:03d}',
            'master': code,
            'stem': stem,
            'grupo': 'FI 1 y 2 bujías (manual 2025)',
            'ensamble': title,
            'paginas': pages,
            'posiciones': positions,
            'archivos_public': targets,
            'origen_webp': f'fi-2025-{rep}.webp',
        })
        idx += 1

    # 2. Carburada V1 + V2 CAD plates (p.4..96, excl. p.21 ad & p.97-105 color painted photos)
    carb_groups = []
    seen = {}
    for pno in (*range(4, 21), *range(22, 97)):
        f = PUBLIC / f'carburada-v1-{pno}.webp'
        if not f.is_file():
            continue
        h = hashlib.md5(Image.open(f).tobytes()).hexdigest()
        if h in seen:
            seen[h]['pages'].append(pno)
        else:
            g = {'pages': [pno]}
            seen[h] = g
            carb_groups.append(g)

    for g in carb_groups:
        pages = g['pages']
        rep = pages[0]
        titles = sorted({t for p in pages for t in info[('carburada', p)]['titles']})
        positions = sorted({pos for p in pages for pos in info[('carburada', p)]['positions']}, key=sort_pos)
        title = ' / '.join(titles) or f'Carburada p.{rep}'
        code = f'carburada-{rep:02d}'
        stem = f'{idx:03d}__{code}__{slugify(title)}'
        targets = [f'carburada-v1-{p}.webp' for p in pages] + [f'carburada-v2-{p}.webp' for p in pages]
        entries.append({
            'id': f'{idx:03d}',
            'master': f'carburada-{rep}',
            'stem': stem,
            'grupo': 'Carburada V1 y V2',
            'ensamble': title,
            'paginas': pages,
            'posiciones': positions,
            'archivos_public': targets,
            'origen_webp': f'carburada-v1-{rep}.webp',
        })
        idx += 1

    WORK.mkdir(parents=True, exist_ok=True)
    MANIFEST.write_text(json.dumps(entries, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    return entries


def find_ready_file(entry):
    """Encuentra el archivo redibujado en 02-listas/ por prefijo de ID (001) o código (fi-2025-15 / carburada-04)."""
    if not LISTAS.is_dir():
        return None
    eid = entry['id']
    master = entry['master']
    stem = entry['stem']
    # Prioridad: coincidencia exacta por stem, luego prefijo numérico '001...' o master
    candidates = [f for f in sorted(LISTAS.iterdir()) if f.is_file() and f.suffix.lower() in IMG_EXTS]
    for f in candidates:
        if f.stem == stem:
            return f
    for f in candidates:
        m = re.match(r'^(\d{3})(?:[^0-9]|$)', f.stem)
        if m and m.group(1) == eid:
            return f
    for f in candidates:
        if master in f.stem.lower():
            return f
    return None


def write_indices(entries, status_map):
    done_count = sum(1 for v in status_map.values() if v)
    total = len(entries)
    with INDICE_CSV.open('w', encoding='utf-8-sig', newline='') as f:
        w = csv.writer(f, delimiter=';')
        w.writerow(['ID', 'Estado', 'Archivo trabajo', 'Variantes', 'Ensamble', 'Páginas PDF', 'Posiciones a verificar', 'Archivos reemplazados en public/despieces/n160'])
        for e in entries:
            estado = 'LISTA' if status_map[e['id']] else 'PENDIENTE'
            w.writerow([
                e['id'], estado, f"{e['stem']}.png", e['grupo'], e['ensamble'],
                ', '.join(map(str, e['paginas'])), ', '.join(e['posiciones']),
                ', '.join(e['archivos_public']),
            ])

    lines = [
        f'# Redibujos técnicos N160 — Progreso: {done_count} / {total}',
        '',
        '## Cómo seguir tú cuando yo termine',
        '1. Abre `laminas-n160/01-pendientes/` — ahí están **únicamente** las láminas que todavía faltan (ya sin repetidas ni fotos de tapas pintadas).',
        '2. Sube la imagen a **Gemini** o **ChatGPT** usando los prompts de abajo (también guardados aparte en `PROMPTS.md`).',
        '3. Revisa que estén todos los números de la columna **Posiciones** de la tabla.',
        '4. Guarda la imagen descargada dentro de `laminas-n160/02-listas/` conservando el **número ID de 3 dígitos** al inicio del nombre (ej. `003.png` o `003__fi-2025-16__Valve.jpg`).',
        '5. Corre en terminal:',
        '```powershell',
        r'.\.venv-ocr\Scripts\python.exe scripts/aplicar-redibujos-n160.py',
        '```',
        '   El script limpia el fondo a `#FFFFFF`, la convierte a `.webp`, reemplaza automáticamente **todas las páginas y variantes** correspondientes en `public/despieces/n160/`, la quita de `01-pendientes/` y actualiza este índice.',
        '',
        '<details>',
        '<summary><strong>Ver prompts listos para copiar y pegar (Gemini y ChatGPT)</strong></summary>',
        '',
        PROMPTS_TEXT.strip(),
        '',
        '</details>',
        '',
        '| ID | Estado | Archivo | Variantes | Ensamble | Posiciones | Reemplaza en `public/despieces/n160/` |',
        '| :--- | :--- | :--- | :--- | :--- | :--- | :--- |',
    ]
    for e in entries:
        mark = '✅ LISTA' if status_map[e['id']] else '⬜ PENDIENTE'
        pos_str = ', '.join(e['posiciones'])
        arch_str = ', '.join(f"`{a}`" for a in e['archivos_public'])
        lines.append(f"| `{e['id']}` | {mark} | `{e['stem']}.png` | {e['grupo']} | {e['ensamble']} | {pos_str} | {arch_str} |")
    INDICE_MD.write_text('\n'.join(lines) + '\n', encoding='utf-8')
    PROMPTS_MD.write_text(PROMPTS_TEXT.lstrip(), encoding='utf-8')
    return done_count, total


def preparar():
    entries = build_manifest()
    PENDIENTES.mkdir(parents=True, exist_ok=True)
    LISTAS.mkdir(parents=True, exist_ok=True)
    REDIBUJOS.mkdir(parents=True, exist_ok=True)

    status_map = {}
    for e in entries:
        # Si ya existe maestro aprobado en scripts/data/redibujos-n160/, copiarlo a 02-listas/ si falta
        master_webp = REDIBUJOS / f"{e['master']}.webp"
        ready = find_ready_file(e)
        if not ready and master_webp.is_file():
            dst = LISTAS / f"{e['stem']}.png"
            Image.open(master_webp).convert('RGB').save(dst)
            ready = dst

        pend_file = PENDIENTES / f"{e['stem']}.png"
        if ready:
            status_map[e['id']] = True
            if pend_file.is_file():
                pend_file.unlink()
        else:
            status_map[e['id']] = False
            if not pend_file.is_file():
                src = PUBLIC / e['origen_webp']
                im = strip_blue_frame(Image.open(src))
                im.save(pend_file)

    done, total = write_indices(entries, status_map)
    print(f'Carpeta preparada en {WORK}: {done}/{total} listas, {total - done} pendientes.')


def extract_original_from_pdf(entry, manuales_dir):
    """Extrae el dibujo original directamente del PDF fuente (para tener siempre el 'antes')."""
    pno = entry['paginas'][0]
    if entry['master'].startswith('carburada-'):
        pdf_path = manuales_dir / 'Partes_Pulsar_N160_Carburada_V1.pdf'
        with PdfDocument(pdf_path) as doc, closing(doc[pno - 1]) as page:
            with closing(page.render(scale=2.25)) as bm:
                full = bm.to_pil().convert('RGB')
        x0, y0, x1, y1 = CROPS_PDF['carburada']
    else:
        pdf_path = manuales_dir / 'Partes_Pulsar_N160_2025.pdf'
        with PdfDocument(pdf_path) as doc, closing(doc[pno - 1]) as page:
            full = None
            for obj in page.get_objects():
                if obj.type == 3:
                    full = obj.get_bitmap().to_pil().convert('RGB')
                    break
            if full is None:
                with closing(page.render(scale=1.3333)) as bm:
                    full = bm.to_pil().convert('RGB')
        x0, y0, x1, y1 = CROPS_PDF['fi-2025']
    cropped = full.crop((round(full.width * x0), round(full.height * y0), round(full.width * x1), round(full.height * y1)))
    return strip_blue_frame(cropped)


def ensure_original(entry, manuales_dir):
    ORIGINALES.mkdir(parents=True, exist_ok=True)
    orig_file = ORIGINALES / f"{entry['stem']}.png"
    if orig_file.is_file():
        return orig_file
    pend_file = PENDIENTES / f"{entry['stem']}.png"
    if pend_file.is_file():
        Image.open(pend_file).convert('RGB').save(orig_file)
        return orig_file
    if manuales_dir.is_dir():
        im = extract_original_from_pdf(entry, manuales_dir)
        im.save(orig_file)
        return orig_file
    return None


def build_comparativa(entry, orig_file, ready_file):
    COMPARATIVAS.mkdir(parents=True, exist_ok=True)
    dst = COMPARATIVAS / f"{entry['stem']}_ANTES_DESPUES.png"
    im_a = Image.open(orig_file).convert('RGB')
    im_b = clean_white_bg(Image.open(ready_file))

    target_h = 1200
    w_a = int(im_a.width * target_h / im_a.height)
    w_b = int(im_b.width * target_h / im_b.height)
    im_a = im_a.resize((w_a, target_h), Image.Resampling.LANCZOS)
    im_b = im_b.resize((w_b, target_h), Image.Resampling.LANCZOS)

    pad = 24
    hdr = 82
    canvas = Image.new('RGB', (w_a + w_b + pad * 3, target_h + hdr + pad * 2), (245, 247, 250))
    draw = ImageDraw.Draw(canvas)
    try:
        font_title = ImageFont.truetype('C:/Windows/Fonts/arialbd.ttf', 26)
        font_sub = ImageFont.truetype('C:/Windows/Fonts/arial.ttf', 20)
    except Exception:
        font_title = font_sub = ImageFont.load_default()

    pos_str = ', '.join(entry['posiciones'])
    draw.text((pad, 12), f"#{entry['id']} · {entry['ensamble']} ({entry['grupo']})", fill=(15, 23, 42), font=font_title)
    draw.text((pad, 46), f"Posiciones: {pos_str}", fill=(71, 85, 105), font=font_sub)

    draw.rectangle([pad - 2, hdr - 2, pad + w_a + 2, hdr + target_h + 2], outline=(203, 213, 225), width=2)
    draw.rectangle([pad * 2 + w_a - 2, hdr - 2, pad * 2 + w_a + w_b + 2, hdr + target_h + 2], outline=(37, 99, 235), width=2)
    canvas.paste(im_a, (pad, hdr))
    canvas.paste(im_b, (pad * 2 + w_a, hdr))
    canvas.save(dst)
    return dst


def write_review_html(entries, ready_entries):
    cards = []
    for e, orig_rel, ready_rel, comp_rel in ready_entries:
        pos = html.escape(', '.join(e['posiciones']))
        arch = html.escape(', '.join(e['archivos_public']))
        cards.append(f"""
        <section class="card" id="id-{e['id']}">
          <div class="head">
            <div>
              <h2><code>#{e['id']}</code> · {html.escape(e['ensamble'])}</h2>
              <p class="meta">{html.escape(e['grupo'])} · Reemplaza: <code>{arch}</code></p>
              <p class="pos"><strong>Posiciones a verificar:</strong> {pos}</p>
            </div>
            <a class="btn" href="{comp_rel}" target="_blank">Abrir comparativa PNG ↗</a>
          </div>
          <div class="grid">
            <figure>
              <figcaption>ANTES (Original PDF)</figcaption>
              <a href="{orig_rel}" target="_blank"><img src="{orig_rel}" alt="Antes {e['id']}" loading="lazy"></a>
            </figure>
            <figure>
              <figcaption>DESPUÉS (Redibujo OEM)</figcaption>
              <a href="{ready_rel}" target="_blank"><img src="{ready_rel}" alt="Después {e['id']}" loading="lazy"></a>
            </figure>
          </div>
        </section>""")

    nav = ' '.join(f'<a href="#id-{e["id"]}">#{e["id"]} {html.escape(e["ensamble"])}</a>' for e, *_ in ready_entries)
    doc = f"""<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<title>Revisión Antes vs Después — Láminas N160 ({len(ready_entries)}/{len(entries)})</title>
<style>
  body {{ font-family: system-ui, -apple-system, sans-serif; margin: 0; padding: 20px; background: #f1f5f9; color: #0f172a; }}
  h1 {{ margin: 0 0 8px; font-size: 22px; }}
  .nav {{ display: flex; flex-wrap: wrap; gap: 6px; margin: 12px 0 24px; }}
  .nav a {{ background: #fff; border: 1px solid #cbd5e1; border-radius: 6px; padding: 4px 10px; font-size: 12px; color: #1e293b; text-decoration: none; }}
  .nav a:hover {{ border-color: #2563eb; color: #1d4ed8; }}
  .card {{ background: #fff; border: 1px solid #cbd5e1; border-radius: 12px; padding: 16px; margin-bottom: 20px; }}
  .head {{ display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; margin-bottom: 12px; }}
  h2 {{ margin: 0 0 4px; font-size: 17px; }}
  .meta, .pos {{ margin: 2px 0; font-size: 13px; color: #475569; }}
  .btn {{ white-space: nowrap; font-size: 12px; padding: 6px 10px; border-radius: 6px; border: 1px solid #2563eb; color: #1d4ed8; text-decoration: none; }}
  .grid {{ display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }}
  figure {{ margin: 0; border: 1px solid #e2e8f0; border-radius: 8px; padding: 8px; background: #fff; text-align: center; }}
  figcaption {{ font-size: 12px; font-weight: 700; color: #334155; margin-bottom: 8px; text-transform: uppercase; letter-spacing: .04em; }}
  img {{ max-width: 100%; max-height: 760px; object-fit: contain; cursor: zoom-in; }}
</style>
</head>
<body>
  <h1>Revisión Antes vs. Después — N160 ({len(ready_entries)} / {len(entries)} listas)</h1>
  <p class="meta">Haz clic en cualquier imagen para abrirla a tamaño completo en una pestaña nueva.</p>
  <div class="nav">{nav}</div>
  {''.join(cards)}
</body>
</html>
"""
    REVISAR_HTML.write_text(doc, encoding='utf-8')


def aplicar(manuales_dir=MANUALES_DEFAULT):
    if not MANIFEST.is_file():
        entries = build_manifest()
    else:
        entries = json.loads(MANIFEST.read_text(encoding='utf-8'))
    REDIBUJOS.mkdir(parents=True, exist_ok=True)
    ORIGINALES.mkdir(parents=True, exist_ok=True)
    PENDIENTES.mkdir(parents=True, exist_ok=True)
    LISTAS.mkdir(parents=True, exist_ok=True)
    COMPARATIVAS.mkdir(parents=True, exist_ok=True)

    applied = 0
    replaced_files = 0
    status_map = {}
    ready_entries = []
    for e in entries:
        ready = find_ready_file(e)
        if ready:
            status_map[e['id']] = True
            orig_file = ensure_original(e, manuales_dir)
            im = clean_white_bg(Image.open(ready))
            # Guardar maestro por cada página del grupo (para protegerlo en extraer-laminas-n160.py)
            if e['master'].startswith('carburada-'):
                for pno in e['paginas']:
                    im.save(REDIBUJOS / f'carburada-{pno}.webp', 'WEBP', quality=94, method=4)
            else:
                for pno in e['paginas']:
                    im.save(REDIBUJOS / f'fi-2025-{pno}.webp', 'WEBP', quality=94, method=4)
            # Reemplazar todos los archivos en public/despieces/n160/
            for target in e['archivos_public']:
                im.save(PUBLIC / target, 'WEBP', quality=94, method=4)
                replaced_files += 1
            # Generar comparativa Antes vs Después
            if orig_file:
                comp = build_comparativa(e, orig_file, ready)
                ready_entries.append((
                    e,
                    f'00-originales/{orig_file.name}',
                    f'02-listas/{ready.name}',
                    f'03-comparativas/{comp.name}',
                ))
            # Quitar de 01-pendientes si todavía existe
            pend_file = PENDIENTES / f"{e['stem']}.png"
            if pend_file.is_file():
                pend_file.unlink()
            applied += 1
        else:
            status_map[e['id']] = False
            # Respaldar también el original en 00-originales si ya está en 01-pendientes
            pend_file = PENDIENTES / f"{e['stem']}.png"
            orig_file = ORIGINALES / f"{e['stem']}.png"
            if pend_file.is_file() and not orig_file.is_file():
                Image.open(pend_file).convert('RGB').save(orig_file)

    done, total = write_indices(entries, status_map)
    write_review_html(entries, ready_entries)
    print(f'Aplicados {applied} redibujos ({replaced_files} archivos .webp en public/despieces/n160/). Progreso: {done}/{total} listas, {total - done} pendientes.')
    print(f'Comparativas Antes/Después generadas en: {COMPARATIVAS} y {REVISAR_HTML}')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--preparar', action='store_true', help='Crea/actualiza laminas-n160/01-pendientes/ y el índice')
    parser.add_argument('--manuales', type=Path, default=MANUALES_DEFAULT, help='Carpeta de PDFs originales para respaldar 00-originales')
    args = parser.parse_args()
    if args.preparar:
        preparar()
    aplicar(args.manuales)


if __name__ == '__main__':
    raise SystemExit(main())
