"""Flujo unificado de redibujos técnicos OEM para N160 (4 VE) + N250 (2 VE).

Deduplica automáticamente las láminas cuyo dibujo y posiciones son 100% idénticos
entre manuales (N160 Carburada V1/V2, N160 FI 1B/2B, N250 Estándar VE y N250 UG VE),
elige siempre la mejor fuente vectorial como imagen base y propaga cada redibujo
terminado a todas las motos y carpetas destino en una sola pasada.

Uso:
  1) Preparar carpeta unificada laminas-catalogo/ e índice:
     .\\.venv-ocr\\Scripts\\python.exe scripts/aplicar-redibujos.py --preparar

  2) Aplicar redibujos colocados en laminas-catalogo/02-listas/:
     .\\.venv-ocr\\Scripts\\python.exe scripts/aplicar-redibujos.py
"""

import argparse
from collections import defaultdict
import csv
import html
import json
from pathlib import Path
import re

import numpy as np
from PIL import Image, ImageDraw, ImageFont


ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / 'scripts/data'
REDIBUJOS_DIRS = {
    'n160': DATA / 'redibujos-n160',
    'n250': DATA / 'redibujos-n250',
}
PUBLIC_DIRS = {
    'n160': ROOT / 'public/despieces/n160',
    'n250': ROOT / 'public/despieces/n250',
}
WORK = ROOT / 'laminas-catalogo'
ORIGINALES = WORK / '00-originales'
PENDIENTES = WORK / '01-pendientes'
LISTAS = WORK / '02-listas'
COMPARATIVAS = WORK / '03-comparativas'
MANIFEST = WORK / 'mapa-laminas.json'
INDICE_CSV = WORK / 'INDICE.csv'
INDICE_MD = WORK / 'INDICE.md'
PROMPTS_MD = WORK / 'PROMPTS.md'
REVISAR_HTML = WORK / 'REVISAR.html'

LEGACY_N160_MANIFEST = ROOT / 'laminas-n160/mapa-laminas.json'
LEGACY_N160_ORIGINALES = ROOT / 'laminas-n160/00-originales'

IMG_EXTS = {'.png', '.jpg', '.jpeg', '.webp'}

# Prioridad de calidad para elegir la imagen base en 00-originales/ y 01-pendientes/:
# PDFs digitales vectoriales primero; escaneo fi-2025 al final.
SOURCE_QUALITY_RANK = {
    'n250-uma': 0,
    'n250-ug': 1,
    'carburada': 2,
    'fi-2025': 3,
}

SOURCE_LABEL = {
    'carburada': 'N160 Carb V1/V2',
    'fi-2025': 'N160 FI 1B/2B',
    'n250-uma': 'N250 Estándar VE',
    'n250-ug': 'N250 UG VE',
}

SOURCE_FAMILY = {
    'carburada': 'n160',
    'fi-2025': 'n160',
    'n250-uma': 'n250',
    'n250-ug': 'n250',
}

REP_MODELS = {
    'PULSAR_N160_CARB_ANALOGICA': ('carburada', 'carburada-v1', 'n160'),
    'PULSAR_N160_FI_UNA_BUJIA': ('fi-2025', 'fi-2025', 'n160'),
    'PULSAR_N250_ESTANDAR_VE': ('n250-uma', 'n250-uma', 'n250'),
    'PULSAR_N250_UG_VE': ('n250-ug', 'n250-ug', 'n250'),
}

PROMPTS_TEXT = """# Prompts de Redibujo Técnico OEM — Catálogo Unificado N160 + N250

## Flujo rápido
1. Abre `laminas-catalogo/01-pendientes/` — las primeras láminas están ordenadas por **mayor impacto** (1 solo dibujo que actualiza 4, 3 o 2 manuales a la vez entre N160 y N250).
2. Sube la imagen a **Gemini** o **ChatGPT** con el prompt de abajo.
3. Verifica contra la columna **Posiciones** en `INDICE.md` que no falte ningún número ni haya dígitos alterados.
4. Guarda el resultado en `laminas-catalogo/02-listas/` manteniendo el **ID de 3 dígitos al inicio** (ej. `002.png` o `002__n250-uma-50__Rear_Brake_Pedal.jpg`).
5. Ejecuta en PowerShell:
```powershell
.\\.venv-ocr\\Scripts\\python.exe scripts/aplicar-redibujos.py
```
El script limpia el fondo a `#FFFFFF`, genera la comparativa Antes/Después en `REVISAR.html`, respalda el maestro en `scripts/data/redibujos-n160/` y/o `scripts/data/redibujos-n250/`, y reemplaza automáticamente **todas las motos y páginas** que comparten ese dibujo.

---

## 1. Gemini (web / app)
1. Abre un chat nuevo con edición/generación de imágenes activa (*Imagen / Nano Banana*).
2. Adjunta la imagen desde `laminas-catalogo/01-pendientes/`.
3. Pega este prompt:

```text
Redraw this motorcycle spare-parts exploded diagram into an ultra-clean, high-resolution OEM technical parts manual illustration (like Honda / Yamaha / Partzilla exploded diagrams).

STRICT RULES:
- Keep EVERY SINGLE part, bolt, nut, washer, O-ring, clamp, hose, dashed assembly box, leader line, and callout number in the EXACT SAME POSITION with the EXACT SAME NUMBER.
- Do NOT add, remove, merge, reposition, or renumber any part or any digit.
- Replace all bright CAD colors (red, green, blue, yellow, pink, cyan, purple) with crisp black-and-white technical engineering line art with subtle light mechanical shading/hatching and clean black outlines.
- Keep callout numbers sharp, clean, and legible in solid black or dark navy blue.
- Remove any outer cyan/blue rectangular page border and any corner FWD arrow icon.
- Pure solid white (#FFFFFF) background. No title, no header, no watermark, no cropping at the edges.
```

- **Láminas densas (+15 números):** agrega al final usando la columna **Posiciones** de `INDICE.md`:
  `Verify every callout number is preserved accurately: [pegar lista de posiciones].`
- **En el mismo chat:** puedes hacer 3 a 5 láminas seguidas subiendo la siguiente imagen y escribiendo:
  `Apply the exact same OEM technical line-art redraw and strict preservation rules to this new diagram.`
  Después de ~5 imágenes abre un chat nuevo para que no arrastre piezas anteriores.

---

## 2. ChatGPT (web / app)
1. Abre un chat nuevo con *Crear imagen* / edición de imágenes (GPT Image).
2. Sube la imagen desde `laminas-catalogo/01-pendientes/` y pega este prompt:

```text
Edit this exact uploaded image into a crisp OEM motorcycle spare-parts manual exploded diagram (Honda / Yamaha / Partzilla line-art style). Do NOT recompose or crop the layout.

MANDATORY CONSTRAINTS:
1. Preserve the EXACT vertical portrait aspect ratio and full framing with generous white margin on all four sides (do not cut off any part or number).
2. Keep EVERY component, screw, washer, clip, gasket, hose, dashed grouping box, leader line, and callout number in the EXACT same location with the EXACT same number. Zero missing parts, zero invented parts, zero altered digits.
3. Convert all colored 3D CAD parts into crisp black-and-white technical line art with clean black outlines and minimal light technical shading.
4. Pure flat white (#FFFFFF) background. Remove any outer blue frame line and any corner FWD arrow.
5. Do NOT add any title, text labels, logo, border, or watermark.
```

- **Recomendación en ChatGPT:** haz 1 lámina por chat (o máximo 2). Si corta un borde o falla un número, responde en el mismo chat:
  `Fix only this error without changing anything else: [indica el número o pieza afectada].`
"""


def slugify(text: str) -> str:
    clean = re.sub(r'[^A-Za-z0-9]+', '_', text).strip('_')
    return clean[:40] or 'Lamina'


def sort_pos(pos: str) -> tuple[int, str]:
    num = int(''.join(c for c in pos if c.isdigit()) or '0')
    suf = ''.join(c for c in pos if not c.isdigit())
    return (num, suf)


def strip_blue_frame(im: Image.Image) -> Image.Image:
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


def clean_white_bg(im: Image.Image) -> Image.Image:
    arr = np.asarray(im.convert('RGB')).copy()
    bg = (arr[:, :, 0] >= 246) & (arr[:, :, 1] >= 246) & (arr[:, :, 2] >= 246)
    arr[bg] = 255
    return Image.fromarray(arr)


def load_match_vec(path: Path, size=(128, 128)) -> np.ndarray:
    """Descriptor visual robusto a diferencias de color CAD, borde azul y flecha FWD."""
    im = Image.open(path).convert('RGB')
    arr = np.asarray(im, dtype=np.float32)
    h, w, _ = arr.shape
    arr[:int(h * 0.04), :] = 255
    arr[int(h * 0.96):, :] = 255
    arr[:, :int(w * 0.04)] = 255
    arr[:, int(w * 0.96):] = 255
    arr[:int(h * 0.11), :int(w * 0.14)] = 255
    gray = arr.mean(axis=2)
    mask = gray < 225
    if mask.any():
        ys, xs = np.where(mask)
        gray = gray[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
    sub = Image.fromarray(gray.astype(np.uint8)).resize(size, Image.Resampling.BILINEAR)
    v = (255.0 - np.asarray(sub, dtype=np.float32)) > 20
    d = v.copy()
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            d |= np.roll(np.roll(v, dy, axis=0), dx, axis=1)
    f = d.astype(np.float32)
    f -= f.mean()
    n = np.linalg.norm(f)
    return f / n if n > 1e-6 else f


def legacy_n160_originals() -> dict[str, Path]:
    """Recupera las imágenes originales sin redibujar de laminas-n160/00-originales/ si existen."""
    out: dict[str, Path] = {}
    if not LEGACY_N160_MANIFEST.is_file():
        return out
    man = json.loads(LEGACY_N160_MANIFEST.read_text(encoding='utf-8'))
    for item in man:
        orig_p = LEGACY_N160_ORIGINALES / f"{item['stem']}.png"
        if orig_p.is_file():
            for fname in item.get('archivos_public', []):
                out[fname] = orig_p
    return out


def build_manifest() -> list[dict]:
    n160_mat = json.loads((DATA / 'n160-latam.json').read_text(encoding='utf-8'))
    n250_mat = json.loads((DATA / 'n250-latam.json').read_text(encoding='utf-8'))
    orig_n160 = legacy_n160_originals()

    # 1. Reunir todas las páginas CAD (excluyendo fotos de tapas pintadas y calcomanías)
    plates = []
    seen = set()
    for mat in (n160_mat, n250_mat):
        for m in mat:
            mid = m['model']
            if mid not in REP_MODELS:
                continue
            source, file_prefix, family = REP_MODELS[mid]
            pdir = PUBLIC_DIRS[family]
            for sec in m['sections']:
                sk = sec['key']
                if 'painted' in sk.lower() or 'decal' in sk.lower():
                    continue
                by_page: dict[int, set[str]] = defaultdict(set)
                for p in sec['parts']:
                    pg = p[0]
                    if not isinstance(pg, int):
                        continue
                    if isinstance(p[5], str) and p[5].startswith('B1JRF79V'):
                        continue
                    by_page[pg].add(str(p[1]).strip())
                for pg, pos_set in sorted(by_page.items()):
                    fname = f'{file_prefix}-{pg}.webp'
                    fpath = pdir / fname
                    if not fpath.is_file() or (source, pg) in seen:
                        continue
                    seen.add((source, pg))
                    plates.append({
                        'source': source,
                        'file_prefix': file_prefix,
                        'family': family,
                        'page': pg,
                        'sec_key': sk,
                        'title': sec['title'],
                        'fname': fname,
                        'path': fpath,
                        'cmp_path': orig_n160.get(fname, fpath),
                        'pos_set': pos_set,
                    })

    vecs = [load_match_vec(p['cmp_path']) for p in plates]
    flat = np.stack([v.ravel() for v in vecs])
    sim = flat @ flat.T
    n = len(plates)

    # 2. Deduplicar páginas de continuación dentro del mismo manual y sección
    parent = list(range(n))

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a: int, b: int) -> None:
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[ra] = rb

    for i in range(n):
        for j in range(i + 1, n):
            if plates[i]['source'] == plates[j]['source'] and plates[i]['sec_key'] == plates[j]['sec_key']:
                if float(sim[i, j]) >= 0.75:
                    union(i, j)

    m_groups: dict[int, list[int]] = defaultdict(list)
    for i in range(n):
        m_groups[find(i)].append(i)

    drawings = []
    for g in m_groups.values():
        g.sort(key=lambda idx: plates[idx]['page'])
        p0 = plates[g[0]]
        all_pos = set()
        titles = []
        for idx in g:
            all_pos.update(plates[idx]['pos_set'])
            if plates[idx]['title'] not in titles:
                titles.append(plates[idx]['title'])
        pages = [plates[idx]['page'] for idx in g]
        drawings.append({
            'source': p0['source'],
            'file_prefix': p0['file_prefix'],
            'family': p0['family'],
            'sec_key': p0['sec_key'],
            'title': ' / '.join(titles),
            'pages': pages,
            'rep_idx': g[0],
            'pos': all_pos,
        })

    # 3. Agrupar entre manuales SOLO cuando la similitud visual >= 0.78 Y el conjunto
    #    de posiciones es 100% idéntico (cero números faltantes o cruzados).
    m_len = len(drawings)
    dp = list(range(m_len))

    def dfind(x: int) -> int:
        while dp[x] != x:
            dp[x] = dp[dp[x]]
            x = dp[x]
        return x

    def dunion(a: int, b: int) -> None:
        ra, rb = dfind(a), dfind(b)
        if ra != rb:
            dp[ra] = rb

    for a in range(m_len):
        for b in range(a + 1, m_len):
            if drawings[a]['source'] == drawings[b]['source']:
                continue
            if drawings[a]['pos'] == drawings[b]['pos'] and float(sim[drawings[a]['rep_idx'], drawings[b]['rep_idx']]) >= 0.78:
                dunion(a, b)

    raw_clusters: dict[int, list[dict]] = defaultdict(list)
    for a in range(m_len):
        raw_clusters[dfind(a)].append(drawings[a])

    # 4. Ordenar por impacto: 4 manuales -> 3 -> 2 -> 1, luego por fuente/página
    def cluster_sort_key(members: list[dict]):
        members_sorted = sorted(members, key=lambda d: (SOURCE_QUALITY_RANK[d['source']], d['pages'][0]))
        best = members_sorted[0]
        return (-len(members_sorted), SOURCE_QUALITY_RANK[best['source']], best['pages'][0], best['sec_key'])

    ordered_clusters = sorted(raw_clusters.values(), key=cluster_sort_key)

    entries = []
    for idx, members in enumerate(ordered_clusters, start=1):
        members_sorted = sorted(members, key=lambda d: (SOURCE_QUALITY_RANK[d['source']], d['pages'][0]))
        best = members_sorted[0]
        rep_plate = plates[best['rep_idx']]

        sources_list = [d['source'] for d in members_sorted]
        variantes_label = ' + '.join(SOURCE_LABEL[s] for s in sources_list)
        positions = sorted(best['pos'], key=sort_pos)
        title = best['title']
        master_code = f"{best['source']}-{best['pages'][0]}"
        stem = f'{idx:03d}__{master_code}__{slugify(title)}'

        # Construir lista exacta de destinos (public + backup redibujos) en n160 y n250
        destinos_public: dict[str, list[str]] = {'n160': [], 'n250': []}
        destinos_redibujos: dict[str, list[str]] = {'n160': [], 'n250': []}
        miembros_meta = []

        for d in members_sorted:
            src = d['source']
            fam = SOURCE_FAMILY[src]
            for pno in d['pages']:
                if src == 'carburada':
                    destinos_public['n160'].extend([f'carburada-v1-{pno}.webp', f'carburada-v2-{pno}.webp'])
                    destinos_redibujos['n160'].append(f'carburada-{pno}.webp')
                else:
                    destinos_public[fam].append(f'{src}-{pno}.webp')
                    destinos_redibujos[fam].append(f'{src}-{pno}.webp')
            miembros_meta.append({
                'source': src,
                'family': fam,
                'paginas': d['pages'],
                'titulo': d['title'],
            })

        # Deduplicar preservando orden
        for fam in ('n160', 'n250'):
            destinos_public[fam] = list(dict.fromkeys(destinos_public[fam]))
            destinos_redibujos[fam] = list(dict.fromkeys(destinos_redibujos[fam]))

        entries.append({
            'id': f'{idx:03d}',
            'master': master_code,
            'stem': stem,
            'manuales': len(members_sorted),
            'fuente_base': best['source'],
            'origen_cmp': str(rep_plate['cmp_path'].relative_to(ROOT)).replace('\\', '/'),
            'origen_public': f"{best['family']}/{rep_plate['fname']}",
            'variantes': variantes_label,
            'ensamble': title,
            'posiciones': positions,
            'miembros': miembros_meta,
            'destinos_public': destinos_public,
            'destinos_redibujos': destinos_redibujos,
        })

    WORK.mkdir(parents=True, exist_ok=True)
    MANIFEST.write_text(json.dumps(entries, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    return entries


def find_ready_file(entry: dict) -> Path | None:
    if not LISTAS.is_dir():
        return None
    eid = entry['id']
    master = entry['master'].lower()
    stem = entry['stem']
    candidates = [f for f in sorted(LISTAS.iterdir()) if f.is_file() and f.suffix.lower() in IMG_EXTS]
    for f in candidates:
        if f.stem == stem:
            return f
    for f in candidates:
        m = re.match(r'^(\d{3})(?:[^0-9]|$)', f.stem)
        if m and m.group(1) == eid:
            return f
    for f in candidates:
        m = re.match(r'^(\d{3})(?:[^0-9]|$)', f.stem)
        if m and m.group(1) != eid:
            continue
        if re.search(rf'(?:^|[^a-z0-9]){re.escape(master)}(?:$|[^a-z0-9])', f.stem.lower()):
            return f
    return None


def find_existing_backup(entry: dict) -> Path | None:
    """Busca si cualquiera de los miembros de este grupo ya tiene redibujo aprobado en scripts/data/redibujos-*."""
    for fam in ('n160', 'n250'):
        rdir = REDIBUJOS_DIRS[fam]
        for fname in entry['destinos_redibujos'][fam]:
            cand = rdir / fname
            if cand.is_file():
                return cand
    return None


def ensure_original(entry: dict) -> Path:
    ORIGINALES.mkdir(parents=True, exist_ok=True)
    orig_file = ORIGINALES / f"{entry['stem']}.png"
    if orig_file.is_file():
        return orig_file
    src = ROOT / entry['origen_cmp']
    im = strip_blue_frame(Image.open(src))
    im.save(orig_file)
    return orig_file


def build_comparativa(entry: dict, orig_file: Path, ready_file: Path) -> Path:
    COMPARATIVAS.mkdir(parents=True, exist_ok=True)
    dst = COMPARATIVAS / f"{entry['stem']}_ANTES_DESPUES.png"
    if dst.is_file():
        dst_m = dst.stat().st_mtime
        if dst_m >= orig_file.stat().st_mtime and dst_m >= ready_file.stat().st_mtime:
            return dst
    im_a = Image.open(orig_file).convert('RGB')
    im_b = clean_white_bg(Image.open(ready_file))

    target_h = 1200
    w_a = int(im_a.width * target_h / im_a.height)
    w_b = int(im_b.width * target_h / im_b.height)
    im_a = im_a.resize((w_a, target_h), Image.Resampling.LANCZOS)
    im_b = im_b.resize((w_b, target_h), Image.Resampling.LANCZOS)

    pad = 24
    hdr = 86
    canvas = Image.new('RGB', (w_a + w_b + pad * 3, target_h + hdr + pad * 2), (245, 247, 250))
    draw = ImageDraw.Draw(canvas)
    try:
        font_title = ImageFont.truetype('C:/Windows/Fonts/arialbd.ttf', 25)
        font_sub = ImageFont.truetype('C:/Windows/Fonts/arial.ttf', 19)
    except Exception:
        font_title = font_sub = ImageFont.load_default()

    pos_str = ', '.join(entry['posiciones'])
    draw.text((pad, 12), f"#{entry['id']} ({entry['manuales']}m) · {entry['ensamble']} [{entry['variantes']}]", fill=(15, 23, 42), font=font_title)
    draw.text((pad, 48), f"Posiciones: {pos_str}", fill=(71, 85, 105), font=font_sub)

    draw.rectangle([pad - 2, hdr - 2, pad + w_a + 2, hdr + target_h + 2], outline=(203, 213, 225), width=2)
    draw.rectangle([pad * 2 + w_a - 2, hdr - 2, pad * 2 + w_a + w_b + 2, hdr + target_h + 2], outline=(37, 99, 235), width=2)
    canvas.paste(im_a, (pad, hdr))
    canvas.paste(im_b, (pad * 2 + w_a, hdr))
    canvas.save(dst)
    return dst


def format_destinos(entry: dict) -> str:
    parts = []
    if entry['destinos_public']['n160']:
        parts.append('n160: ' + ', '.join(entry['destinos_public']['n160']))
    if entry['destinos_public']['n250']:
        parts.append('n250: ' + ', '.join(entry['destinos_public']['n250']))
    return ' | '.join(parts)


def write_indices(entries: list[dict], status_map: dict[str, bool]) -> tuple[int, int]:
    done_count = sum(1 for v in status_map.values() if v)
    total = len(entries)
    shared_groups = sum(1 for e in entries if e['manuales'] > 1)
    saved_redraws = sum(e['manuales'] - 1 for e in entries)

    with INDICE_CSV.open('w', encoding='utf-8-sig', newline='') as f:
        w = csv.writer(f, delimiter=';')
        w.writerow(['ID', 'Estado', 'Manuales', 'Fuente base', 'Archivo trabajo', 'Variantes cubiertas', 'Ensamble', 'Posiciones a verificar', 'Archivos reemplazados'])
        for e in entries:
            estado = 'LISTA' if status_map[e['id']] else 'PENDIENTE'
            w.writerow([
                e['id'], estado, e['manuales'], e['fuente_base'], f"{e['stem']}.png",
                e['variantes'], e['ensamble'], ', '.join(e['posiciones']), format_destinos(e),
            ])

    lines = [
        f'# Redibujos técnicos OEM (N160 + N250) — Progreso: {done_count} / {total}',
        '',
        f'> **Deduplicación automática activa:** 209 dibujos de los 4 manuales (6 motos VE) se reducen a **{total} láminas únicas** (**{shared_groups} grupos compartidos**, ahorrando **{saved_redraws} redibujos**). Las láminas están ordenadas de mayor a menor impacto (`4 manuales` → `3` → `2` → `1`) y siempre usan la fuente vectorial más nítida como base.',
        '',
        '## Cómo trabajar con esta carpeta',
        '1. Abre `laminas-catalogo/01-pendientes/` — ahí están **únicamente** las láminas faltantes.',
        '2. Sube la imagen a **Gemini** o **ChatGPT** usando los prompts de `PROMPTS.md`.',
        '3. Revisa que estén todos los números de la columna **Posiciones**.',
        '4. Guarda el resultado en `laminas-catalogo/02-listas/` conservando el **ID de 3 dígitos** al inicio (ej. `002.png`).',
        '5. Ejecuta en PowerShell:',
        '```powershell',
        r'.\.venv-ocr\Scripts\python.exe scripts/aplicar-redibujos.py',
        '```',
        '   Actualiza automáticamente `public/despieces/n160/` y `public/despieces/n250/`, respalda en `scripts/data/redibujos-*` y regenera `REVISAR.html`.',
        '',
        '| ID | Estado | Impacto | Base | Archivo | Variantes cubiertas | Ensamble | Posiciones | Reemplaza |',
        '| :--- | :--- | :---: | :--- | :--- | :--- | :--- | :--- | :--- |',
    ]
    for e in entries:
        mark = '✅ LISTA' if status_map[e['id']] else '⬜ PENDIENTE'
        pos_str = ', '.join(e['posiciones'])
        lines.append(
            f"| `{e['id']}` | {mark} | **{e['manuales']}m** | `{e['fuente_base']}` | `{e['stem']}.png` | {e['variantes']} | {e['ensamble']} | {pos_str} | `{format_destinos(e)}` |"
        )
    INDICE_MD.write_text('\n'.join(lines) + '\n', encoding='utf-8')
    PROMPTS_MD.write_text(PROMPTS_TEXT.lstrip(), encoding='utf-8')
    return done_count, total


def write_review_html(entries: list[dict], ready_entries: list[tuple]) -> None:
    cards = []
    for e, orig_rel, ready_rel, comp_rel in ready_entries:
        pos = html.escape(', '.join(e['posiciones']))
        arch = html.escape(format_destinos(e))
        cards.append(f"""
        <section class="card" id="id-{e['id']}">
          <div class="head">
            <div>
              <h2><code>#{e['id']}</code> · <span class="badge">{e['manuales']} manuales</span> · {html.escape(e['ensamble'])}</h2>
              <p class="meta"><strong>Cubre:</strong> {html.escape(e['variantes'])} · <strong>Base:</strong> <code>{html.escape(e['fuente_base'])}</code></p>
              <p class="meta"><strong>Reemplaza:</strong> <code>{arch}</code></p>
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

    nav = ' '.join(f'<a href="#id-{e["id"]}">#{e["id"]} ({e["manuales"]}m) {html.escape(e["ensamble"])}</a>' for e, *_ in ready_entries)
    doc = f"""<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<title>Revisión Antes vs Después — Catálogo Unificado N160 + N250 ({len(ready_entries)}/{len(entries)})</title>
<style>
  body {{ font-family: system-ui, -apple-system, sans-serif; margin: 0; padding: 20px; background: #f1f5f9; color: #0f172a; }}
  h1 {{ margin: 0 0 8px; font-size: 22px; }}
  .nav {{ display: flex; flex-wrap: wrap; gap: 6px; margin: 12px 0 24px; }}
  .nav a {{ background: #fff; border: 1px solid #cbd5e1; border-radius: 6px; padding: 4px 10px; font-size: 12px; color: #1e293b; text-decoration: none; }}
  .nav a:hover {{ border-color: #2563eb; color: #1d4ed8; }}
  .badge {{ background: #dbeafe; color: #1d4ed8; font-size: 12px; padding: 2px 8px; border-radius: 999px; vertical-align: middle; }}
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
  <h1>Revisión Antes vs. Después — N160 + N250 ({len(ready_entries)} / {len(entries)} listas)</h1>
  <p class="meta">Haz clic en cualquier imagen para abrirla a tamaño completo en una pestaña nueva.</p>
  <div class="nav">{nav}</div>
  {''.join(cards)}
</body>
</html>
"""
    REVISAR_HTML.write_text(doc, encoding='utf-8')


def preparar() -> list[dict]:
    entries = build_manifest()
    ORIGINALES.mkdir(parents=True, exist_ok=True)
    PENDIENTES.mkdir(parents=True, exist_ok=True)
    LISTAS.mkdir(parents=True, exist_ok=True)
    for rdir in REDIBUJOS_DIRS.values():
        rdir.mkdir(parents=True, exist_ok=True)

    for e in entries:
        orig_file = ensure_original(e)
        ready = find_ready_file(e)
        if not ready:
            backup = find_existing_backup(e)
            if backup:
                dst = LISTAS / f"{e['stem']}.png"
                Image.open(backup).convert('RGB').save(dst)
                ready = dst

        pend_file = PENDIENTES / f"{e['stem']}.png"
        if ready:
            if pend_file.is_file():
                pend_file.unlink()
        else:
            if not pend_file.is_file():
                Image.open(orig_file).convert('RGB').save(pend_file)

    return entries


def aplicar() -> None:
    entries = json.loads(MANIFEST.read_text(encoding='utf-8')) if MANIFEST.is_file() else preparar()
    ORIGINALES.mkdir(parents=True, exist_ok=True)
    PENDIENTES.mkdir(parents=True, exist_ok=True)
    LISTAS.mkdir(parents=True, exist_ok=True)
    COMPARATIVAS.mkdir(parents=True, exist_ok=True)
    for rdir in REDIBUJOS_DIRS.values():
        rdir.mkdir(parents=True, exist_ok=True)

    applied = 0
    replaced_n160 = 0
    replaced_n250 = 0
    status_map: dict[str, bool] = {}
    ready_entries = []

    for e in entries:
        orig_file = ensure_original(e)
        ready = find_ready_file(e)
        if ready:
            status_map[e['id']] = True
            ready_m = ready.stat().st_mtime
            needs_save = any(
                not (REDIBUJOS_DIRS[fam] / fname).is_file() or (REDIBUJOS_DIRS[fam] / fname).stat().st_mtime < ready_m
                for fam in ('n160', 'n250') for fname in e['destinos_redibujos'][fam]
            ) or any(
                not (PUBLIC_DIRS[fam] / fname).is_file() or (PUBLIC_DIRS[fam] / fname).stat().st_mtime < ready_m
                for fam in ('n160', 'n250') for fname in e['destinos_public'][fam]
            )
            if needs_save:
                im = clean_white_bg(Image.open(ready))
                for fam in ('n160', 'n250'):
                    for fname in e['destinos_redibujos'][fam]:
                        im.save(REDIBUJOS_DIRS[fam] / fname, 'WEBP', quality=94, method=4)
                    for fname in e['destinos_public'][fam]:
                        im.save(PUBLIC_DIRS[fam] / fname, 'WEBP', quality=94, method=4)
            replaced_n160 += len(e['destinos_public']['n160'])
            replaced_n250 += len(e['destinos_public']['n250'])

            comp = build_comparativa(e, orig_file, ready)
            ready_entries.append((
                e,
                f'00-originales/{orig_file.name}',
                f'02-listas/{ready.name}',
                f'03-comparativas/{comp.name}',
            ))

            pend_file = PENDIENTES / f"{e['stem']}.png"
            if pend_file.is_file():
                pend_file.unlink()
            applied += 1
        else:
            status_map[e['id']] = False

    done, total = write_indices(entries, status_map)
    write_review_html(entries, ready_entries)
    print(
        f'Aplicados {applied} redibujos '
        f'({replaced_n160} .webp en public/despieces/n160 + {replaced_n250} .webp en public/despieces/n250). '
        f'Progreso unificado: {done}/{total} listas, {total - done} pendientes.'
    )
    print(f'Revisar antes/después en: {REVISAR_HTML}')


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--preparar', action='store_true', help='Reconstruye laminas-catalogo/ e índice unificado N160+N250')
    args = parser.parse_args()
    if args.preparar:
        preparar()
    aplicar()
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
