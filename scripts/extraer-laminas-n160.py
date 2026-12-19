"""Extrae los dibujos Bajaj y coteja código y posición con los PDF de origen."""

import argparse
from collections import Counter, defaultdict
from contextlib import closing, ExitStack
import csv
import json
from pathlib import Path
import re
import subprocess

import numpy as np
from PIL import Image, ImageFilter
from pypdfium2 import PdfDocument


ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / 'scripts/data'
REDIBUJOS = DATA / 'redibujos-n160'
OUTPUT = ROOT / 'public/despieces/n160'
MODELS = {
    'PULSAR_N160_CARB_ANALOGICA': 'carburada-v1',
    'PULSAR_N160_CARB_DIGITAL': 'carburada-v2',
    'PULSAR_N160_FI_DOBLE_BUJIA': 'fi-2025',
    'PULSAR_N160_FI_UNA_BUJIA': 'fi-2025',
}
PDFS = {
    'carburada-v1': 'Partes_Pulsar_N160_Carburada_V1.pdf',
    'carburada-v2': 'Partes_Pulsar_N160_Carburada_V2.pdf',
    'fi-2025': 'Partes_Pulsar_N160_2025.pdf',
    'ba020': 'Modificaciones_2023.pdf',
}
# Páginas físicas de las láminas. Pág. 21 (Carburada) y pág. 25 (FI 2025) son avisos de aceite.
PAGINAS_LAMINAS = {
    'carburada-v1': (*range(4, 21), *range(22, 106)),
    'carburada-v2': (*range(4, 21), *range(22, 106)),
    'fi-2025': (*range(14, 25), *range(26, 71)),
}
CAMPOS_INFORME = ('Variante', 'Estado', 'Fuente', 'Página PDF', 'Posición', 'Código', 'Ensamble', 'Detalle')
# Ubicación cotejada visualmente de las referencias que requieren confirmar aplicación.
PENDIENTES_COTEJADAS = {
    '52JR1618': ('ba020', 2, 'Confirmar equivalencia con el arnés JR402325 del manual 2025.'),
    'JR402428': ('carburada-v2', 84, 'Confirmar con la etiqueta del tablero digital original o por VIN.'),
    '52JR1064': ('fi-2025', 69, 'Confirmar el tanque Rojo Racing por versión y acabado.'),
    'JR233088': ('carburada-v1', 103, 'Confirmar qué colores de tanque usan DECAL PULSAR JR233088 frente a JR233306.'),
    '36JR0099': ('fi-2025', 19, 'Confirmar si la FI 1 bujía usa kit pistón 36JR0099 o el pistón sin enfriador de aceite (BT020).'),
}
# Márgenes del recuadro ilustrado, relativos a la página física del PDF.
CROPS = {
    'carburada-v1': (.047, .14, .475, .865),
    'carburada-v2': (.041, .19, .47, .827),
    'fi-2025': (.032, .174, .478, .817),
    'ba020': (0, 0, 1, 1),
    'n250-uma': (.039, .105, .456, .882),
}
# Parámetros de columnas (left, split_item_code, max_right, gap_stop, row_tol) para leer tablas sin morder Descripción.
COLUMNS = {
    'carburada-v1': (418, 447, 535, 10.0, 4),
    'carburada-v2': (967, 1028, 1220, 22.0, 10),
    'fi-2025': (1005, 1066, 1196, 999.0, 10),
    'n250-uma': (438, 460, 535, 10.0, 4),
}
OCR_TRANSLATE = str.maketrans({'O': '0', 'I': '1', 'L': '1'})
# Códigos cotejados contra la tabla visible cuando la capa de texto omite, sobrepone o distorsiona por OCR el renglón.
VISUALES = {
    'carburada-v2:5:1:52JR2933',
    'carburada-v2:28:11:36JR0233',
    'carburada-v2:71:3:LAD00140',
    'carburada-v2:71:6:LBU00131',
    'carburada-v2:71:7:PD171003',
    'carburada-v2:71:8:DG141019',
    'carburada-v2:71:9:DS141012',
    'carburada-v2:71:10:52JR0407',
    'carburada-v2:72:15:JR171831',
    'carburada-v2:72:16:JF171606',
    'carburada-v2:92:10:BAT-MFMAGX7L-BS',
    'fi-2025:14:2:PD511644',
    'fi-2025:15:1:PD511586',
    'fi-2025:20:2:LCG00002',
    'fi-2025:24:1A:36JR0104',
    'fi-2025:24:16:LJA00004',
    'fi-2025:26:13:JG571014',
    'fi-2025:26:14:LJA00022',
    'fi-2025:32:1:PD611232',
    'fi-2025:32:7:JG611206',
    'fi-2025:33:1:PD581150',
    'fi-2025:34:18:AZ591064',
    'fi-2025:37:5:JD191006',
    'fi-2025:39:1:JR111130',
    'fi-2025:41:1:56JR4J4X',
    'fi-2025:41:13:56JR3X4X',
    'fi-2025:41:15:56JR3S4X',
    'fi-2025:41:29:56JR3Y4X',
    'fi-2025:42:14:LBU00116',
    'fi-2025:43:1:JR113216',
    'fi-2025:43:13:JD402212',
    'fi-2025:44:4:56JR9B4X',
    'fi-2025:45:1:56JR9A4X',
    'fi-2025:46:1:56JR9B4X',
    'fi-2025:48:9:DE151048',
    'fi-2025:52:15:36DU1901',
    'fi-2025:52:19:LBU00012',
    'fi-2025:53:3:YJR05009',
    'fi-2025:53:14A:YJR05005',
    'fi-2025:55:3:LBU00131',
    'fi-2025:55:14:KBUA0512',
    'fi-2025:56:7:LBU00132',
    'fi-2025:56:14:LBU00144',
    'fi-2025:59:1:LBU00131',
    'fi-2025:59:2:LBU00134',
    'fi-2025:59:5:KBUA0512',
    'fi-2025:59:6:LBU00050',
    'fi-2025:65:1:JR402269',
    'fi-2025:65:1:JR402325',
    'fi-2025:65:4A:JG402228',
    'fi-2025:65:4B:JG402229',
    'fi-2025:65:7:PD351425',
    'fi-2025:65:7:JR351433',
    'fi-2025:65:9:JR113900',
    'fi-2025:66:10:LBU00155',
    'fi-2025:69:11:56JRA9X3',
    'fi-2025:69:33:52JR0331',
}


def compact(text):
    return re.sub(r'[^A-Z0-9-]', '', text.upper())


def ocr_match(code, candidates, source):
    if code in candidates:
        return True
    if source == 'fi-2025':
        norm = code.translate(OCR_TRANSLATE)
        return any(c.translate(OCR_TRANSLATE) == norm for c in candidates)
    return False


def is_excluded(variante, fuente, pagina, pos, codigo):
    """Exclusiones documentadas (no son omisiones accidentales)."""
    norm = codigo.translate(OCR_TRANSLATE)
    if fuente == 'carburada-v2':
        # Códigos de la capa de texto V1 reemplazados visualmente en Carburada V2.
        if (pagina, pos, codigo) in {(5, '1', 'PD511629'), (28, '11', '36JR0100'), (84, '1', '52JR0869'), (92, '10', 'JF401807')}:
            return True
    if fuente == 'fi-2025':
        # 52 shims de calibración de válvulas (págs. 16-17, pos 13..64).
        if pagina in (16, 17) and pos.isdigit() and int(pos) >= 13:
            return True
        # Cauchos en gris sustituidos por nota verde Continental (pág. 44) y Saree Guard tachado por UMA (pág. 68).
        if (pagina, pos) in {(44, '1'), (44, '5'), (68, '10'), (68, '11'), (68, '12'), (68, '13')}:
            return True
        # Guardafango sin pintar sustituido en verde por 52JR0331 pintado negro.
        if (pagina, pos, codigo) == (69, '33', 'JR181419'):
            return True
        # Variantes Bosch-only en pág. 65 (LATAM FI 2 bujías es Varroc, FI 1 bujía es Mikuni).
        if pagina == 65 and norm in {'JR402262', 'JP351439', 'JR113923'}:
            return True
        if variante == 'PULSAR_N160_FI_DOBLE_BUJIA':
            # Sensores exclusivos de cuerpo Mikuni (FI 1 bujía).
            if pagina == 32 and pos in ('8', '9'):
                return True
        if variante == 'PULSAR_N160_FI_UNA_BUJIA':
            # Piezas base Varroc/doble bujía sustituidas por Mikuni / UMA BA020 en FI 1 bujía.
            if (pagina, pos) in {
                (14, '2'), (15, '1'), (32, '1'), (32, '3'), (32, '7'), (33, '1'),
                (36, '2'), (36, '7'), (36, '8'), (65, '1'), (65, '7'), (65, '9'), (65, '21'), (69, '1'),
            }:
                return True
    return False


def collect_rows(page, source):
    """Lee cada fila usando saltos horizontales entre columnas, sin morder la Descripción."""
    left, split, max_right, gap_stop, tolerance = COLUMNS[source]
    with closing(page.get_textpage()) as layer:
        raw_text = layer.get_text_range()
        if source == 'fi-2025':
            idx_hdr = raw_text.find('Part No')
            if idx_hdr != -1:
                hdr_x = layer.get_charbox(idx_hdr)[0]
                if hdr_x > 1050:
                    max_right = hdr_x + 109.0
        glyphs = []
        for i, char in enumerate(raw_text):
            if not char.isascii() or not char.isalnum():
                continue
            x0, bottom, x1, top = layer.get_charbox(i)
            if left <= x0 < max_right:
                glyphs.append(((bottom + top) / 2, x0, x1, char.upper()))
        bands = []
        for y, x0, x1, char in sorted(glyphs, reverse=True):
            if not bands or bands[-1][0] - y > tolerance:
                bands.append((y, []))
            bands[-1][1].append((x0, x1, char))
        rows = defaultdict(set)
        for _, chars in bands:
            columns = sorted(chars)
            item = ''.join(c for x0, x1, c in columns if x0 < split)
            code_chars = [(x0, x1, c) for x0, x1, c in columns if x0 >= split]
            if not code_chars or not re.fullmatch(r'[0-9]{1,2}[A-Z]?', item):
                continue
            picked = [code_chars[0][2]]
            prev_x1 = code_chars[0][1]
            for x0, x1, c in code_chars[1:]:
                if x0 - prev_x1 > gap_stop:
                    break
                picked.append(c)
                prev_x1 = x1
            code = ''.join(picked)
            rows[item].add(code)
        return rows, compact(raw_text)


def clean_diagram(image, enhance_scan=False):
    """Recorta el marco azul y el aire blanco sobrante; limpia fondo y nitidez en escaneos."""
    arr = np.asarray(image)
    r, g, b = arr[:, :, 0].astype(int), arr[:, :, 1].astype(int), arr[:, :, 2].astype(int)
    h, w = r.shape
    # Quitar el recuadro celeste exterior si rodea el dibujo.
    blue_frame = (b > 165) & (b - r > 28) & (g > 135)
    ys = np.where(blue_frame.sum(axis=1) > w * 0.45)[0]
    xs = np.where(blue_frame.sum(axis=0) > h * 0.45)[0]
    if len(ys) >= 2 and len(xs) >= 2 and ys[-1] - ys[0] > h * 0.5 and xs[-1] - xs[0] > w * 0.5:
        image = image.crop((int(xs[0]) + 4, int(ys[0]) + 4, int(xs[-1]) - 4, int(ys[-1]) - 4))
        arr = np.asarray(image)
    if enhance_scan:
        # Eliminar tinte rosado/grisáceo del escaneo en el fondo blanco.
        cleaned = arr.copy()
        near_white = (cleaned[:, :, 0] >= 244) & (cleaned[:, :, 1] >= 244) & (cleaned[:, :, 2] >= 244)
        cleaned[near_white] = 255
        image = Image.fromarray(cleaned).filter(ImageFilter.UnsharpMask(radius=1.3, percent=135, threshold=3))
        arr = np.asarray(image)
    # Recortar aire blanco excesivo dejando margen uniforme de 20px.
    non_white = (arr[:, :, 0] < 240) | (arr[:, :, 1] < 240) | (arr[:, :, 2] < 240)
    nz_y, nz_x = np.where(non_white)
    if len(nz_y) == 0:
        return None
    pad = 20
    y0, y1 = max(0, int(nz_y.min()) - pad), min(arr.shape[0], int(nz_y.max()) + pad + 1)
    x0, x1 = max(0, int(nz_x.min()) - pad), min(arr.shape[1], int(nz_x.max()) + pad + 1)
    return image.crop((x0, y0, x1, y1))


def save_plate(page, source, number, clean_draw_page=None):
    """Guarda el dibujo nítido (a resolución nativa, sin reescalar borroso) y la tabla original."""
    # Si ya existe un redibujo técnico aprobado en scripts/data/redibujos-n160/, respetarlo y no sobrescribirlo.
    custom = REDIBUJOS / f'{source}-{number}.webp'
    if not custom.is_file() and source in ('carburada-v1', 'carburada-v2'):
        custom = REDIBUJOS / f'carburada-{number}.webp'
    if custom.is_file():
        (OUTPUT / f'{source}-{number}.webp').write_bytes(custom.read_bytes())
        return True

    # Para Carburada V2 usamos el dibujo CAD nativo de V1 (100% idéntico y nítido),
    # manteniendo siempre la tabla original del propio PDF V2.
    draw_page = clean_draw_page if clean_draw_page is not None else page
    draw_source = 'carburada-v1' if clean_draw_page is not None else source

    if draw_source == 'carburada-v1':
        # Resolución nativa de las ilustraciones embebidas de V1 (~2.25x sobre 842pt).
        scale = 2.25
        with closing(draw_page.render(scale=scale)) as bitmap:
            full = bitmap.to_pil().convert('RGB')
        x0, y0, x1, y1 = CROPS['carburada-v1']
        drawing = full.crop((round(full.width * x0), round(full.height * y0), round(full.width * x1), round(full.height * y1)))
        drawing = clean_diagram(drawing, enhance_scan=False)
        if drawing is None:
            return False
        drawing.save(OUTPUT / f'{source}-{number}.webp', 'WEBP', lossless=True, method=4)
    elif draw_source in ('carburada-v2', 'fi-2025'):
        # Extraer bitmap embebido a resolución nativa (2576x2192) sin reescalar.
        full = None
        for obj in draw_page.get_objects():
            if obj.type == 3:
                full = obj.get_bitmap().to_pil().convert('RGB')
                break
        if full is None:
            with closing(draw_page.render(scale=1.3333)) as bitmap:
                full = bitmap.to_pil().convert('RGB')
        x0, y0, x1, y1 = CROPS[draw_source]
        drawing = full.crop((round(full.width * x0), round(full.height * y0), round(full.width * x1), round(full.height * y1)))
        drawing = clean_diagram(drawing, enhance_scan=True)
        if drawing is None:
            return False
        drawing.save(OUTPUT / f'{source}-{number}.webp', 'WEBP', quality=93, method=4)
    else:
        with closing(draw_page.render(scale=2.25)) as bitmap:
            full = bitmap.to_pil().convert('RGB')
        x0, y0, x1, y1 = CROPS[draw_source]
        drawing = full.crop((round(full.width * x0), round(full.height * y0), round(full.width * x1), round(full.height * y1)))
        if drawing.convert('L').point(lambda x: 255 if x < 175 else 0).getbbox() is None:
            return False
        drawing.save(OUTPUT / f'{source}-{number}.webp', 'WEBP', quality=90, method=4)

    if source != 'ba020':
        # Exportar siempre la tabla del PDF propio de la fuente.
        if source in ('carburada-v2', 'fi-2025'):
            tbl_full = None
            for obj in page.get_objects():
                if obj.type == 3:
                    tbl_full = obj.get_bitmap().to_pil().convert('RGB')
                    break
            if tbl_full is None:
                with closing(page.render(scale=1.3333)) as bitmap:
                    tbl_full = bitmap.to_pil().convert('RGB')
        else:
            with closing(page.render(scale=2.25)) as bitmap:
                tbl_full = bitmap.to_pil().convert('RGB')
        tabla = tbl_full.crop((round(tbl_full.width * .49), round(tbl_full.height * .08), tbl_full.width, round(tbl_full.height * .92)))
        tabla.thumbnail((1480, 1900))
        tabla.save(OUTPUT / f'{source}-{number}-tabla.webp', 'WEBP', quality=86, method=2)
    return True


def auditar(args, manuales):
    registro = json.loads((DATA / 'n160-laminas.json').read_text(encoding='utf-8'))
    tablas = {}
    hallazgos = []

    def agregar(variante, estado, fuente, pagina, posicion, codigo, ensamble='', detalle=''):
        hallazgos.append(dict(zip(CAMPOS_INFORME, (variante, estado, fuente, str(pagina), posicion, codigo, ensamble, detalle))))

    for fuente, paginas in PAGINAS_LAMINAS.items():
        with PdfDocument(args.manuales / PDFS[fuente]) as pdf:
            for numero in paginas:
                with closing(pdf[numero - 1]) as pagina:
                    filas, _ = collect_rows(pagina, fuente)
                    tablas[fuente, numero] = {
                        (pos, codigo) for pos, codigos in filas.items() for codigo in codigos
                        if re.fullmatch(r'[A-Z0-9]{8}', codigo) and any(c.isdigit() for c in codigo)
                    }

    for manual in manuales:
        variante = manual['model']
        fuente = MODELS[variante]
        por_pagina = defaultdict(set)
        por_pagina_norm = defaultdict(set)
        titulos_por_pagina = defaultdict(set)
        paginas_por_seccion = defaultdict(set)
        titulos = {s['key']: s['title'] for s in manual['sections']}
        for seccion in manual['sections']:
            for numero, pos, codigo, _, _, origen, *_ in seccion['parts']:
                if origen.startswith('B1JRF79V'):
                    continue
                documento = 'ba020' if origen == 'UMA BA020' else 'fi-2025' if origen.startswith('FI 2025') else fuente
                if documento == fuente:
                    por_pagina[numero].add((pos, codigo))
                    por_pagina_norm[numero].add((pos, codigo.translate(OCR_TRANSLATE)))
                    paginas_por_seccion[seccion['key']].add(numero)
                    titulos_por_pagina[numero].add(seccion['title'])
                cotejo = registro['checks'].get(f'{documento}:{numero}:{pos}:{codigo}')
                if cotejo not in ('posicion', 'boletin'):
                    estado = 'Posición por cotejar' if cotejo == 'pagina' else 'Código sin cotejo'
                    agregar(variante, estado, PDFS[documento], numero, pos, codigo, seccion['title'])

        declaradas = set()
        declaradas_norm = set()
        for seccion, pos, codigo in manual['alternatives']:
            clave = 'black painted parts' if seccion == 'painted fuel tank' else seccion
            paginas = paginas_por_seccion[clave]
            coincidencias = [
                n for n in sorted(paginas)
                if any(p == pos and (c == codigo or (fuente == 'fi-2025' and c.translate(OCR_TRANSLATE) == codigo.translate(OCR_TRANSLATE)))
                       for p, c in tablas.get((fuente, n), ()))
            ]
            declaradas.update((n, pos, codigo) for n in coincidencias)
            declaradas_norm.update((n, pos, codigo.translate(OCR_TRANSLATE)) for n in coincidencias)
            documento = fuente
            numero = ', '.join(map(str, coincidencias or sorted(paginas)))
            detalle = 'Confirmar aplicación por versión, acabado o VIN.'
            if codigo in PENDIENTES_COTEJADAS:
                documento, numero, detalle = PENDIENTES_COTEJADAS[codigo]
                if documento == fuente:
                    declaradas.add((numero, pos, codigo))
                    declaradas_norm.add((numero, pos, codigo.translate(OCR_TRANSLATE)))
                elif fuente == 'carburada-v2' and documento == 'carburada-v1':
                    documento = fuente
                    declaradas.add((numero, pos, codigo))
                    declaradas_norm.add((numero, pos, codigo.translate(OCR_TRANSLATE)))
            agregar(variante, 'Aplicación pendiente', PDFS[documento], numero, pos, codigo, titulos.get(clave, seccion), detalle)

        for numero in PAGINAS_LAMINAS[fuente]:
            filas = tablas[fuente, numero]
            ensamble = ' / '.join(sorted(titulos_por_pagina[numero]))
            if not filas and por_pagina[numero]:
                agregar(variante, 'Tabla sin filas legibles', PDFS[fuente], numero, '', '', ensamble)
            for pos, codigo in sorted(filas):
                if (pos, codigo) in por_pagina[numero]:
                    continue
                if fuente == 'fi-2025' and (pos, codigo.translate(OCR_TRANSLATE)) in por_pagina_norm[numero]:
                    continue
                if (numero, pos, codigo) in declaradas:
                    continue
                if fuente == 'fi-2025' and (numero, pos, codigo.translate(OCR_TRANSLATE)) in declaradas_norm:
                    continue
                if is_excluded(variante, fuente, numero, pos, codigo):
                    continue
                # Si la posición ya fue cubierta por un código cotejado visualmente (ej. OCR corrupto en fi-2025), no es omisión.
                if fuente == 'fi-2025' and any(f'fi-2025:{numero}:{pos}:{c}' in VISUALES for p, c in por_pagina[numero] if p == pos):
                    continue
                agregar(variante, 'En PDF, fuera de la matriz', PDFS[fuente], numero, pos, codigo, ensamble,
                        'Cotejar la tabla visible y la aplicación antes de incorporar.')

    if args.con_catalogo:
        resultado = subprocess.run(
            ['node', '--env-file=.env', '--import', 'tsx', 'scripts/migrar-n160-latam.ts', '--auditar-catalogo'],
            cwd=ROOT, capture_output=True, encoding='utf-8', check=False,
        )
        if resultado.returncode:
            raise RuntimeError(resultado.stderr.strip() or 'Falló la lectura del catálogo.')
        for fila in json.loads(resultado.stdout):
            agregar(fila['modelo'], fila['estado'], 'Catálogo local', fila['pagina'], fila['posicion'], fila['codigo'], fila['ensamble'], fila['detalle'])

    orden = {modelo: i for i, modelo in enumerate(MODELS)}
    hallazgos.sort(key=lambda f: (orden[f['Variante']], f['Estado'], f['Fuente'], int(f['Página PDF'].split(',')[0] or 0), f['Posición'].zfill(3), f['Código']))
    nuevos = []
    if args.comparar_con:
        def clave(fila):
            return tuple(fila[campo] for campo in CAMPOS_INFORME[:-1])

        with args.comparar_con.open(encoding='utf-8-sig', newline='') as anterior:
            base = {clave(fila) for fila in csv.DictReader(anterior, delimiter=';')}
        nuevos = [fila for fila in hallazgos if clave(fila) not in base]

    with args.auditar.open('w', encoding='utf-8-sig', newline='') as archivo:
        escritor = csv.DictWriter(archivo, fieldnames=CAMPOS_INFORME, delimiter=';')
        escritor.writeheader()
        escritor.writerows(hallazgos)
    for modelo in MODELS:
        conteos = Counter(f['Estado'] for f in hallazgos if f['Variante'] == modelo)
        print(f'{modelo}: ' + (', '.join(f'{estado}={total}' for estado, total in sorted(conteos.items())) or 'OK'))
    print(f'Informe: {args.auditar}')
    if args.comparar_con:
        print(f'Nuevos hallazgos frente a la revisión anterior: {len(nuevos)}')
        return int(bool(nuevos))
    if args.estricto:
        bloqueantes = [f for f in hallazgos if f['Estado'] != 'Aplicación pendiente']
        if bloqueantes:
            print(f'ERROR ESTRICTO: {len(bloqueantes)} hallazgos bloqueantes (omisiones, sin cotejo o desfase con catálogo).')
            return 1
        print('CONTROL ESTRICTO OK: 0 omisiones, 0 códigos sin cotejo, 0 desfases con catálogo.')
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('manuales', type=Path, help='Carpeta de SparePartsManuals/N160')
    parser.add_argument('--solo-cotejo', action='store_true', help='Conserva las láminas exportadas y vuelve a revisar las referencias')
    parser.add_argument('--auditar', type=Path, help='Escribe las diferencias PDF y matriz a un CSV, sin modificar el catálogo')
    parser.add_argument('--con-catalogo', action='store_true', help='Incluye diferencias entre la matriz y la base configurada en .env')
    parser.add_argument('--comparar-con', type=Path, help='Compara con un informe anterior y devuelve error si aparecen diferencias nuevas')
    parser.add_argument('--estricto', action='store_true', help='Devuelve código de error si existe cualquier hallazgo distinto a Aplicación pendiente')
    args = parser.parse_args()
    if (args.con_catalogo or args.comparar_con or args.estricto) and not args.auditar:
        parser.error('--con-catalogo, --comparar-con y --estricto requieren --auditar')
    if args.comparar_con and args.comparar_con.resolve() == args.auditar.resolve():
        parser.error('La revisión anterior y el informe nuevo deben ser archivos distintos')
    manuals = json.loads((DATA / 'n160-latam.json').read_text(encoding='utf-8'))
    if args.auditar:
        return auditar(args, manuals)
    OUTPUT.mkdir(parents=True, exist_ok=True)
    checks = {}
    pages = {}

    with ExitStack() as stack:
        pdfs = {name: stack.enter_context(PdfDocument(args.manuales / filename)) for name, filename in PDFS.items()}
        pdfs['n250-uma'] = stack.enter_context(PdfDocument(ROOT / 'n250/bajaj-n0250-parts2.pdf'))

        def ilustracion(page, source, number):
            if args.solo_cotejo:
                return (OUTPUT / f'{source}-{number}.webp').is_file()
            if source == 'carburada-v2':
                with closing(pdfs['carburada-v1'][number - 1]) as v1_page:
                    return save_plate(page, source, number, clean_draw_page=v1_page)
            return save_plate(page, source, number)

        for manual in manuals:
            source = MODELS[manual['model']]
            for section in manual['sections']:
                for number, item, code, _, _, citation, *_ in section['parts']:
                    # La nota UMA BA020 tiene PDF propio. La referencia B1 comparte el ítem 1
                    # de las piezas pintadas; se cita aparte del dibujo de 2025.
                    if citation == 'UMA BA020':
                        key = f'ba020:{number}'
                        if key not in pages:
                            with closing(pdfs['ba020'][number - 1]) as page, closing(page.get_textpage()) as text:
                                pages[key] = ({}, compact(text.get_text_range()), ilustracion(page, 'ba020', number))
                        _, text, _ = pages[key]
                        if code in text:
                            checks[f'{key}:{item}:{code}'] = 'boletin'
                        continue
                    if citation.startswith('B1JRF79V'):
                        continue
                    eff_source = 'fi-2025' if citation.startswith('FI 2025') else source
                    key = f'{eff_source}:{number}'
                    if key not in pages:
                        with closing(pdfs[eff_source][number - 1]) as page:
                            rows, text = collect_rows(page, eff_source)
                            pages[key] = (rows, text, ilustracion(page, eff_source, number))
                    rows, text, _ = pages[key]
                    item_key = f'{key}:{item}:{code}'
                    if ocr_match(code, rows.get(item, ()), eff_source) or item_key in VISUALES:
                        checks[item_key] = 'posicion'
                    elif code in text:
                        checks[item_key] = 'pagina'
        for number in [54, 69]:
            with closing(pdfs['n250-uma'][number - 1]) as page:
                pages[f'n250-uma:{number}'] = ({}, '', ilustracion(page, 'n250-uma', number))
    manifest = {'pages': sorted(k for k, (_, _, saved) in pages.items() if saved), 'checks': checks}
    (DATA / 'n160-laminas.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(f'{len(manifest["pages"])} páginas ilustradas; {len(checks)} referencias localizadas.')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
