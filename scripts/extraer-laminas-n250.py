"""Construye la matriz N250 LATAM/VE, extrae láminas nítidas y audita contra los PDF originales."""

import argparse
from collections import Counter, defaultdict
from contextlib import closing, ExitStack
import csv
import json
from pathlib import Path
import re
import subprocess

import numpy as np
from PIL import Image
from pypdfium2 import PdfDocument


ROOT = Path(__file__).resolve().parents[1]
N250_DIR = ROOT / 'n250'
DATA = ROOT / 'scripts/data'
REDIBUJOS = DATA / 'redibujos-n250'
OUTPUT = ROOT / 'public/despieces/n250'

MODELS = {
    'PULSAR_N250_ESTANDAR_VE': 'n250-uma',
    'PULSAR_N250_UG_VE': 'n250-ug',
}
PDFS = {
    'n250-uma': 'bajaj-n0250-parts2.pdf',
    'n250-ug': 'bajaj-n0250-parts3.pdf',
}
# Páginas físicas de láminas en cada manual.
# parts2: p.26 es aviso de aceite, p.70+ son Kit List e índices.
# parts3: solo láminas aplicables a N250 UG USD (excluye F250-only, horquilla telescópica p.61-62, EVAP p.36 pendiente y pinturas pre-UG p.87-90).
PAGINAS_LAMINAS = {
    'n250-uma': (*range(13, 26), *range(27, 70)),
    'n250-ug': (
        *range(15, 36), *range(37, 57), 59, 60, 63, 64, 65, 66,
        70, 71, 72, 73, *range(75, 84), 91, 92, 93,
    ),
}
CROPS = {
    'n250-uma': (.038, .10, .465, .89),
    'n250-ug': (.035, .10, .485, .90),
}
CAMPOS_INFORME = ('Variante', 'Estado', 'Fuente', 'Página PDF', 'Posición', 'Código', 'Ensamble', 'Detalle')

# Mapeo de páginas a clave canónica de sección (alineado con N160 y migrar-n250-latam.ts).
SECCIONES_UMA = {
    13: ('cover cylinder head', 'Cover Cylinder Head'),
    14: ('cylinder head', 'Cylinder Head'),
    15: ('valve', 'Valve'),
    16: ('valve', 'Valve'),
    17: ('valve', 'Valve'),
    18: ('camshaft assembly', 'Camshaft Assembly'),
    19: ('cylinder and piston', 'Cylinder & Piston'),
    20: ('crankshaft balancer idler gear', 'Crankshaft / Balancer Idler Gear'),
    21: ('transmission', 'Transmission'),
    22: ('change drum shift fork', 'Change Drum / Shift Fork'),
    23: ('gear change mechanism', 'Gear Change Mechanism'),
    24: ('engine assembly crankcase lh', 'Engine Assembly / Crankcase LH'),
    25: ('crankcase rh', 'Crankcase RH'),
    27: ('oil pump', 'Oil Pump'),
    28: ('oil cooler', 'Oil Cooler'),
    29: ('cover clutch', 'Cover Clutch'),
    30: ('cover magneto assembly', 'Cover Magneto Assembly'),
    31: ('clutch assembly', 'Clutch Assembly'),
    32: ('throttle body', 'Throttle Body'),
    33: ('air cleaner complete', 'Air Cleaner Complete'),
    34: ('silencer assembly', 'Silencer Assembly'),
    35: ('magneto starter motor', 'Magneto & Starter Motor'),
    36: ('h t coil', 'H.T. Coil'),
    37: ('seat assembly seat lock', 'Seat Assembly / Seat Lock'),
    38: ('engine mountings', 'Engine Mountings'),
    39: ('frame and frame fittings', 'Frame And Frame Fittings'),
    40: ('swing arm', 'Swing Arm / Rear Shock Absorber & Chain Case'),
    41: ('foot rest step holder', 'Foot Rest & Step Holder'),
    42: ('mudguard', 'Mudguard'),
    43: ('stand assembly', 'Stand Assembly'),
    44: ('tube tyre rim', 'Tube / Tyre / Rim'),
    45: ('front hub', 'Front Hub'),
    46: ('rear hub', 'Rear Hub'),
    47: ('front master cylinder', 'Front Master Cylinder'),
    48: ('front caliper', 'Front Caliper Assembly'),
    49: ('rear disc brake assembly', 'Rear Disc Brake Assembly'),
    50: ('rear brake pedal', 'Rear Brake Pedal'),
    51: ('abs', 'ABS'),
    52: ('handle bar assembly', 'Handle Bar Assembly'),
    53: ('front fork', 'Front Fork'),
    54: ('petrol tank and lock set', 'Petrol Tank And Lock Set'),
    55: ('tank flaps lh', 'Tank Flaps LH'),
    56: ('tank flaps rh', 'Tank Flaps RH'),
    57: ('head lamp front fairing', 'Head Lamp & Front Fairing'),
    58: ('head lamp front fairing', 'Head Lamp & Front Fairing'),
    59: ('fittings', 'Fittings'),
    60: ('belly pan assembly', 'Belly Pan Assembly'),
    61: ('speedometer assembly', 'Speedometer Assembly'),
    62: ('control cables', 'Control Cables'),
    63: ('indicator lights tail lamp', 'Indicator Lights & Tail Lamp'),
    64: ('rear number plate', 'Rear Number Plate'),
    65: ('wiring harness ecu battery', 'Wiring Harness / ECU / Battery'),
    66: ('electrical equipments', 'Electrical Equipments'),
    67: ('tool kit', 'Tool Kit'),
    68: ('accessories', 'Accessories / Grab Handle'),
    69: ('black painted parts', 'Black Painted Parts'),
}

SECCIONES_UG = {
    15: ('cover cylinder head', 'Cover Cylinder Head'),
    16: ('cylinder head', 'Cylinder Head'),
    17: ('valve', 'Valve'),
    18: ('valve', 'Valve'),
    19: ('valve', 'Valve'),
    20: ('camshaft assembly', 'Camshaft Assembly'),
    21: ('cylinder and piston', 'Cylinder & Piston'),
    22: ('crankshaft balancer idler gear', 'Crankshaft / Balancer Idler Gear'),
    23: ('transmission', 'Transmission'),
    24: ('transmission', 'Transmission'),
    25: ('change drum shift fork', 'Change Drum / Shift Fork'),
    26: ('gear change mechanism', 'Gear Change Mechanism'),
    27: ('engine assembly crankcase lh', 'Engine Assembly / Crankcase LH'),
    28: ('crankcase rh', 'Crankcase RH'),
    29: ('oil pump', 'Oil Pump'),
    30: ('oil cooler', 'Oil Cooler'),
    31: ('cover clutch', 'Cover Clutch'),
    32: ('cover magneto assembly', 'Cover Magneto Assembly'),
    33: ('clutch assembly', 'Clutch Assembly'),
    34: ('throttle body', 'Throttle Body'),
    35: ('air cleaner complete', 'Air Cleaner Complete'),
    37: ('silencer assembly', 'Silencer Assembly'),
    38: ('magneto starter motor', 'Magneto & Starter Motor'),
    39: ('h t coil', 'H.T. Coil'),
    40: ('seat assembly seat lock', 'Seat Assembly / Seat Lock'),
    41: ('engine mountings', 'Engine Mountings'),
    42: ('frame and frame fittings', 'Frame And Frame Fittings'),
    43: ('swing arm', 'Swing Arm / Rear Shock Absorber & Chain Case'),
    44: ('foot rest step holder', 'Foot Rest & Step Holder'),
    45: ('foot rest step holder', 'Foot Rest & Step Holder'),
    46: ('mudguard', 'Mudguard'),
    47: ('stand assembly', 'Stand Assembly'),
    48: ('tube tyre rim', 'Tube / Tyre / Rim'),
    49: ('front hub', 'Front Hub'),
    50: ('rear hub', 'Rear Hub'),
    51: ('rear hub', 'Rear Hub'),
    52: ('front master cylinder', 'Front Master Cylinder'),
    53: ('front caliper', 'Front Caliper Assembly'),
    54: ('rear disc brake assembly', 'Rear Disc Brake Assembly'),
    55: ('rear brake pedal', 'Rear Brake Pedal'),
    56: ('abs', 'ABS'),
    59: ('handle bar assembly', 'Handle Bar Assembly'),
    60: ('handle bar assembly', 'Handle Bar Assembly'),
    63: ('usd front fork', 'USD Front Fork'),
    64: ('petrol tank and lock set', 'Petrol Tank And Lock Set'),
    65: ('tank flaps lh', 'Tank Flaps LH'),
    66: ('tank flaps rh', 'Tank Flaps RH'),
    70: ('head lamp front fairing', 'Head Lamp & Front Fairing'),
    71: ('head lamp front fairing', 'Head Lamp & Front Fairing'),
    72: ('fittings', 'Fittings'),
    73: ('belly pan assembly', 'Belly Pan Assembly'),
    75: ('speedometer assembly', 'Speedometer Assembly'),
    76: ('control cables', 'Control Cables'),
    77: ('indicator lights tail lamp', 'Indicator Lights & Tail Lamp'),
    78: ('indicator lights tail lamp', 'Indicator Lights & Tail Lamp'),
    79: ('rear number plate', 'Rear Number Plate'),
    80: ('wiring harness ecu battery', 'Wiring Harness / ECU / Battery'),
    81: ('electrical equipments', 'Electrical Equipments'),
    82: ('tool kit', 'Tool Kit'),
    83: ('accessories', 'Accessories / Grab Handle'),
    91: ('black painted parts', 'Black Painted Parts'),
    92: ('white painted parts', 'White Painted Parts'),
    93: ('white painted parts', 'White Painted Parts'),
}

VISUALES = {
    'n250-uma:35:20:PD551453',       # Bendix rescatado de bajaj-n0250-parts0.pdf (Lám. 20 pos. 20)
    'n250-uma:54:16:56JR013Q',       # Tapa de tanque plateada sin EVAP (misma base JR171171, por tonos VE)
    'n250-uma:65:10:BAT-MFMAGX9L-BS', # Nota verde Grupo UMA en pág. 65 pos. 10
    'n250-uma:69:30:52JR0331',       # Nota verde Grupo UMA en pág. 69 pos. 30 (Guardabarro pintado negro)
}

PENDIENTES_DETALLE = {
    '36JR0125': ('n250-ug', 64, 'Confirmar físicamente en N250 UG Venezuela el juego de cerraduras, tapa (56JRQ74X / 56JR013Q) y sistema EVAP.'),
    '52JR1679': ('n250-ug', 91, 'Tanque Negro Brooklyn UG India (EVAP); confirmar código y EVAP en unidad UG venezolana.'),
    '52JR1680': ('n250-ug', 92, 'Tanque Blanco Perla UG India (EVAP); confirmar código y EVAP en unidad UG venezolana.'),
    '52JR1681': ('n250-ug', 92, 'Tanque Rojo Racing UG India (EVAP); confirmar código y EVAP en unidad UG venezolana.'),
    'JR131979': ('n250-ug', 56, 'Unidad ABS exportación NP-99 frente a JR131980 (India); confirmar por VIN/etiqueta.'),
    'PD571289': ('n250-ug', 30, 'Radiador de aceite exportación NP-99 frente a PD571281 (India); confirmar por unidad.'),
    'JR380612': ('n250-ug', 80, 'Ramal eléctrico norma EU5B (NP-99) frente a JR402339; confirmar por norma y conectores.'),
    'PD591536': ('n250-ug', 37, 'Tubo de escape EU3 (NP-99) frente a PD591798; confirmar por norma y puertos de sonda.'),
    'PD591581': ('n250-ug', 37, 'Tubo de escape EU5B (NP-99) frente a PD591798; confirmar por norma y puertos de sonda.'),
    'PD591557': ('n250-ug', 37, 'Tubo de escape NEN (NP-99) frente a PD591798; confirmar por norma y puertos de sonda.'),
    'PD591802': ('n250-ug', 37, 'Tubo de escape BS6 (NP-99) frente a PD591798; confirmar por norma y puertos de sonda.'),
    'PD591847': ('n250-ug', 37, 'Silenciador secundario NP-99 frente a PD591553; confirmar acabado y mercado.'),
    'PD403602': ('n250-ug', 49, 'Sensor de velocidad alterno frente a JR403608; confirmar conector y VIN.'),
    'JL403000': ('n250-ug', 81, 'Relé interlock OEN alterno a JF403000 (BGLI).'),
    'JL131918': ('n250-uma', 47, 'Bomba de freno delantera alterna anotada por Grupo UMA frente a JR131882.'),
}


def compact(text):
    return re.sub(r'[^A-Z0-9-]', '', text.upper())


def parse_uma_page(page):
    """Extrae todas las filas de tabla de bajaj-n0250-parts2.pdf (texto vectorial nativo)."""
    with closing(page.get_textpage()) as tp:
        txt = tp.get_text_range()
        hdr_y = None
        for m in re.finditer(r'Part No', txt):
            x0, b, x1, t = tp.get_charbox(m.start())
            if x0 > 430:
                hdr_y = (b + t) / 2
                break
        glyphs = []
        for i, ch in enumerate(txt):
            if ch in '\r\n\ufffe':
                continue
            x0, b, x1, t = tp.get_charbox(i)
            y = (b + t) / 2
            if x0 >= 435 and (hdr_y is None or y < hdr_y - 4) and y > 48:
                glyphs.append((y, x0, x1, ch))
        bands = []
        for y, x0, x1, ch in sorted(glyphs, reverse=True):
            if not bands or bands[-1][0] - y > 4.2:
                bands.append((y, []))
            bands[-1][1].append((x0, x1, ch))
        rows = []
        last_pos = ''
        for _, chars in bands:
            cols = sorted(chars)
            pos = ''.join(c.upper() for x0, x1, c in cols if x0 < 464 and c.isalnum())
            code = ''.join(c.upper() for x0, x1, c in cols if 464 <= x0 < 520 and c.isalnum())
            desc = ''.join(c for x0, x1, c in cols if 520 <= x0 < 700).strip()
            qty = ''.join(c for x0, x1, c in cols if 700 <= x0 < 722 and c.isdigit()).strip()
            rem = ''.join(c for x0, x1, c in cols if x0 >= 722).strip()
            if pos and re.fullmatch(r'[0-9]{1,2}[A-Z]?', pos):
                last_pos = pos
            elif not pos and code and last_pos:
                pos = last_pos
            if re.fullmatch(r'[A-Z0-9]{8}', code) and any(c.isdigit() for c in code):
                rows.append({'pos': pos, 'code': code, 'desc': re.sub(r'\s+', ' ', desc), 'qty': int(qty) if qty else 1, 'rem': rem})
            elif rows and not code and not pos:
                if desc:
                    rows[-1]['desc'] = re.sub(r'\s+', ' ', (rows[-1]['desc'] + ' ' + desc).strip())
                if rem:
                    rows[-1]['rem'] = (rows[-1]['rem'] + ' ' + rem).strip()
        return rows, compact(txt)


def parse_ug_page(page):
    """Extrae filas con Qty N250 > 0 de bajaj-n0250-parts3.pdf (texto vectorial nativo)."""
    with closing(page.get_textpage()) as tp:
        txt = tp.get_text_range()
        hdr_y = f250_x = n250_x = rem_x = desc_x = part_x = None
        for m in re.finditer(r'Part No', txt):
            x0, b, x1, t = tp.get_charbox(m.start())
            if x0 > 440:
                part_x = x0
                hdr_y = (b + t) / 2
                break
        for m in re.finditer(r'Description', txt):
            x0, b, x1, t = tp.get_charbox(m.start())
            if x0 > 480:
                desc_x = x0
                break
        for m in re.finditer(r'F250', txt):
            x0, b, x1, t = tp.get_charbox(m.start())
            if x0 > 600 and hdr_y and abs((b + t) / 2 - hdr_y) < 35:
                f250_x = x0
                break
        for m in re.finditer(r'N250', txt):
            x0, b, x1, t = tp.get_charbox(m.start())
            if x0 > 640 and hdr_y and abs((b + t) / 2 - hdr_y) < 35:
                n250_x = x0
                break
        for m in re.finditer(r'Remarks', txt):
            x0, b, x1, t = tp.get_charbox(m.start())
            if x0 > 680 and hdr_y and abs((b + t) / 2 - hdr_y) < 35:
                rem_x = x0
                break
        p_split = (part_x - 8) if part_x else 472
        d_split = (desc_x - 6) if desc_x else 521
        n_left = (n250_x - 4) if n250_x else (f250_x + 20 if f250_x else 685)
        n_right = (rem_x - 4) if rem_x else (n_left + 30)
        desc_end = (f250_x - 4) if f250_x else (n_left - 22)
        table_top = (hdr_y - 18) if hdr_y else 520

        glyphs = []
        for i, ch in enumerate(txt):
            if ch in '\r\n\ufffe':
                continue
            x0, b, x1, t = tp.get_charbox(i)
            y = (b + t) / 2
            if x0 >= 445 and y < table_top and y > 48:
                glyphs.append((y, x0, x1, ch))
        bands = []
        for y, x0, x1, ch in sorted(glyphs, reverse=True):
            if not bands or bands[-1][0] - y > 4.2:
                bands.append((y, []))
            bands[-1][1].append((x0, x1, ch))
        rows = []
        last_pos = ''
        for _, chars in bands:
            cols = sorted(chars)
            pos = ''.join(c.upper() for x0, x1, c in cols if x0 < p_split and c.isalnum())
            code = ''.join(c.upper() for x0, x1, c in cols if p_split <= x0 < d_split and c.isalnum())
            desc = ''.join(c for x0, x1, c in cols if d_split <= x0 < desc_end).strip()
            n_qty = ''.join(c for x0, x1, c in cols if n_left <= x0 < n_right and c.isdigit()).strip()
            rem = ''.join(c for x0, x1, c in cols if x0 >= n_right).strip()
            if pos and re.fullmatch(r'[0-9]{1,2}[A-Z]?', pos):
                last_pos = pos
            elif not pos and code and last_pos:
                pos = last_pos
            if re.fullmatch(r'[A-Z0-9]{8}', code) and any(c.isdigit() for c in code):
                rows.append({'pos': pos, 'code': code, 'desc': re.sub(r'\s+', ' ', desc), 'qty': int(n_qty) if n_qty else 0, 'rem': rem})
            elif rows and not code and not pos:
                if desc:
                    rows[-1]['desc'] = re.sub(r'\s+', ' ', (rows[-1]['desc'] + ' ' + desc).strip())
                if rem:
                    rows[-1]['rem'] = (rows[-1]['rem'] + ' ' + rem).strip()
                if n_qty and rows[-1]['qty'] == 0:
                    rows[-1]['qty'] = int(n_qty)
        return [r for r in rows if r['qty'] > 0], compact(txt)


def painted_group(desc):
    d = desc.upper()
    if 'DECAL' in d or 'DCL' in d:
        if 'WHEEL' in d:
            return 'Calcomanías · Rines'
        if 'FENDER' in d:
            return 'Calcomanías · Guardafango'
        if 'BELLY' in d:
            return 'Calcomanías · Quilla'
        if 'SHROUD' in d:
            return 'Calcomanías · Cubiertas del tanque'
        if 'FLAP' in d:
            return 'Calcomanías · Aletas del tanque'
        if 'TANK' in d:
            return 'Calcomanías · Tanque'
        if 'FAIRING' in d or 'MASK' in d:
            return 'Calcomanías · Carenado delantero'
        if 'COWL' in d or 'SEAT' in d or 'N250' in d:
            return 'Calcomanías · N250'
        return 'Calcomanías · Emblemas'
    if 'TANK' in d and ('FLAP' in d):
        return 'Aletas del tanque'
    if 'TANK' in d and ('SHROUD' in d):
        return 'Cubiertas del tanque'
    if 'TANK' in d:
        return 'Tanque de gasolina'
    if 'FENDER' in d or 'GUARDABARRO' in d or 'GUARDAFANGO' in d:
        return 'Guardafango delantero'
    if 'FAIRING' in d or 'MASK' in d:
        return 'Carenado delantero'
    if 'SIDE COVER' in d or 'SIDECOVER' in d:
        return 'Tapas laterales'
    if 'COWL' in d or 'SEAT' in d:
        return 'Cola'
    if 'BELLY' in d:
        return 'Quilla'
    return 'Piezas pintadas'


def ug_remark_rank(rem, desc):
    """Prioriza las piezas UG (Feb/Abr/Sept 2024) sobre versiones anteriores 2021-2023 en parts3."""
    r = (rem + ' ' + desc).upper()
    if 'SEPT 24' in r or 'APR24' in r or 'APR 24' in r or 'USD FORK' in r:
        return 50
    if 'FEB 2024' in r or 'FEB 24' in r:
        return 45
    if 'OBD2' in r:
        return 35
    if '2023' in r:
        return 30
    if 'AUG 22' in r or 'MARCH 2022' in r or 'NOV 2022' in r:
        return 25
    if 'TWIN CHANNEL' in r or 'JR13' in r:
        return 20
    return 10


def sort_parts(parts):
    def key_fn(p):
        pos = p[1]
        num = int(''.join(c for c in pos if c.isdigit()) or '0')
        suf = ''.join(c for c in pos if not c.isdigit())
        grp = p[6] if len(p) > 6 else ''
        return (p[0], num, suf, grp, p[2])
    parts.sort(key=key_fn)


def construir_matriz():
    # === 1. N250 ESTÁNDAR VENEZUELA (bajaj-n0250-parts2.pdf — Grupo UMA Julio 2025) ===
    uma_sections_map = {}
    uma_order = []
    with PdfDocument(N250_DIR / PDFS['n250-uma']) as doc:
        for pno in PAGINAS_LAMINAS['n250-uma']:
            key, title = SECCIONES_UMA[pno]
            if key not in uma_sections_map:
                uma_sections_map[key] = {'key': key, 'title': title, 'parts': []}
                uma_order.append(key)
            sec = uma_sections_map[key]
            with closing(doc[pno - 1]) as page:
                rows, _ = parse_uma_page(page)
            for r in rows:
                pos, code, desc, qty = r['pos'], r['code'], r['desc'], r['qty']
                # Excluir 52 shims de calibración de válvulas (p.15-17 pos >= 13)
                if pno in (15, 16, 17) and pos.isdigit() and int(pos) >= 13:
                    continue
                # Excluir cauchos grises sustituidos por Continental (p.44 pos 1 y 5)
                if pno == 44 and pos in ('1', '5'):
                    continue
                # En p.69 pos 30 Grupo UMA sustituye en verde JR181419 por 52JR0331 (Guardabarro pintado negro)
                if pno == 69 and pos == '30' and code == 'JR181419':
                    sec['parts'].append([69, '30', '52JR0331', 1, 'Guardabarro delantero pintado negro', 'N250 UMA 2025', 'Guardafango delantero'])
                    continue
                group = ''
                if pno == 15 and pos == '10' and code == '36JR0042':
                    group = 'Válvulas · Escape'
                elif pno == 69:
                    group = painted_group(desc)
                entry = [pno, pos, code, qty, desc or code, 'N250 UMA 2025']
                if group:
                    entry.append(group)
                sec['parts'].append(entry)

    # Mejoras confirmadas en contexto_maestro y por el usuario para N250 Estándar VE:
    # 1) Bendix / Clutch One Way PD551453 (rescatado de parts0 Lám. 20 pos 20)
    uma_sections_map['magneto starter motor']['parts'].append([35, '20', 'PD551453', 1, 'Clutch One Way (Bendix)', 'N250 Euro III / parts0'])
    # 2) Tapa de tanque plateada 56JR013Q junto a la negra 56JRQ74X (por tonos VE)
    for p in uma_sections_map['petrol tank and lock set']['parts']:
        if p[1] == '16' and p[2] == '56JRQ74X':
            p[4] = 'Tapa de tanque negra sin EVAP'
    uma_sections_map['petrol tank and lock set']['parts'].append(
        [54, '16', '56JR013Q', 1, 'Tapa de tanque plateada sin EVAP (JR171171)', 'N250 UMA 2025', 'Tapa de tanque · Plateada']
    )
    # 3) Batería LATAM BAT-MFMAGX9L-BS anotada en verde por Grupo UMA en p.65 pos 10
    uma_sections_map['wiring harness ecu battery']['parts'].append(
        [65, '10', 'BAT-MFMAGX9L-BS', 1, 'Batería VRLA 8Ah (referencia LATAM UMA)', 'N250 UMA 2025', 'Batería · Alternativa LATAM']
    )

    for s in uma_sections_map.values():
        sort_parts(s['parts'])

    uma_manual = {
        'model': 'PULSAR_N250_ESTANDAR_VE',
        'sections': [uma_sections_map[k] for k in uma_order],
        'alternatives': [
            ['front master cylinder', '8', 'JL131918'],
        ],
    }

    # === 2. N250 UG VENEZUELA (bajaj-n0250-parts3.pdf Rev. 08 Abr 2024 + cruces NP-99) ===
    ug_sections_map = {}
    ug_order = []
    # Para páginas no pintadas, primero agrupamos por sección y resolvemos filas duplicadas por precedencia UG.
    ug_raw_by_sec = defaultdict(list)
    with PdfDocument(N250_DIR / PDFS['n250-ug']) as doc:
        for pno in PAGINAS_LAMINAS['n250-ug']:
            with closing(doc[pno - 1]) as page:
                rows, _ = parse_ug_page(page)
            if pno in (91, 92, 93):
                # Pintura UG: p.91 Negro Brooklyn; p.92-93 Blanco Perla + Rojo Racing
                for r in rows:
                    pos, code, desc, qty = r['pos'], r['code'], r['desc'], r['qty']
                    # Tanques UG India (52JR1679/80/81) quedan en alternatives pendientes de EVAP Venezuela
                    if pos == '1' and code in ('52JR1679', '52JR1680', '52JR1681'):
                        continue
                    grp = painted_group(desc)
                    if pno == 91:
                        targets = [('black painted parts', 'Black Painted Parts')]
                    else:
                        du = desc.upper()
                        is_white = any(k in du for k in ('WHITE', 'WHT', 'P M WH', 'P M W'))
                        is_red = any(k in du for k in ('RED', 'RACING'))
                        if is_white and not is_red:
                            targets = [('white painted parts', 'White Painted Parts')]
                        elif is_red and not is_white:
                            targets = [('red painted parts', 'Red Painted Parts')]
                        else:
                            # Piezas compartidas entre Blanco Perla y Rojo Racing (ej. JR181479 guardabarro inf., JR233306 Pulsar, side covers compartidos)
                            targets = [('white painted parts', 'White Painted Parts'), ('red painted parts', 'Red Painted Parts')]
                    for skey, stitle in targets:
                        if skey not in ug_sections_map:
                            ug_sections_map[skey] = {'key': skey, 'title': stitle, 'parts': []}
                            ug_order.append(skey)
                        # Evitar duplicados exactos dentro del mismo color
                        if not any(p[1] == pos and p[2] == code for p in ug_sections_map[skey]['parts']):
                            ug_sections_map[skey]['parts'].append([pno, pos, code, qty, desc or code, 'N250 UG 2024', grp])
                continue

            key, title = SECCIONES_UG[pno]
            if key not in ug_sections_map:
                ug_sections_map[key] = {'key': key, 'title': title, 'parts': []}
                ug_order.append(key)
            for r in rows:
                if pno in (17, 18, 19) and r['pos'].isdigit() and int(r['pos']) >= 13:
                    continue
                ug_raw_by_sec[key].append((pno, r))

    # Resolver precedencia UG y pares de acabado en secciones no pintadas
    for key, items in ug_raw_by_sec.items():
        by_pos = defaultdict(list)
        for pno, r in items:
            by_pos[r['pos']].append((pno, r))
        sec = ug_sections_map[key]
        for pos, group_rows in by_pos.items():
            # Caso especial: Petrol Tank Lockset UG India (p.64 pos 1: 36JR0124/36JR0125) queda pendiente de inspección VE
            if key == 'petrol tank and lock set' and pos == '1':
                continue
            # Caso especial: Indicator Lights pos 19 repite número en p.77 (bombillo JD401032) y p.78 (tornillo KBUF0510)
            if key == 'indicator lights tail lamp' and pos == '19':
                for pno, r in group_rows:
                    entry = [pno, pos, r['code'], r['qty'], r['desc'], 'N250 UG 2024']
                    if r['code'] == 'KBUF0510':
                        entry.append('Tornillería')
                    sec['parts'].append(entry)
                continue
            # Caso especial: USD Front Fork (p.63) pos 1 y pos 7 -> incluir Negro y Dorado!
            if key == 'usd front fork' and pos in ('1', '7'):
                for pno, r in group_rows:
                    is_gold = 'GOLD' in r['desc'].upper()
                    entry = [pno, pos, r['code'], r['qty'], r['desc'], 'N250 UG 2024']
                    if is_gold:
                        entry.append('Barras · Dorado')
                    sec['parts'].append(entry)
                continue
            # Caso especial: Valve pos 10 -> Inlet (36JR0041) y Exhaust (36JR0042)
            if key == 'valve' and pos == '10':
                for pno, r in group_rows:
                    entry = [pno, pos, r['code'], r['qty'], r['desc'], 'N250 UG 2024']
                    if r['code'] == '36JR0042':
                        entry.append('Válvulas · Escape')
                    sec['parts'].append(entry)
                continue
            # Caso especial: Sensores velocidad alternos JR403608 / PD403602 (p.49 pos 15 y p.51 pos 27) -> dejar JR403608 y PD403602 en alternatives
            if key in ('front hub', 'rear hub') and any(r['code'] == 'PD403602' for _, r in group_rows):
                chosen = next((x for x in group_rows if x[1]['code'] == 'JR403608'), group_rows[0])
                pno, r = chosen
                sec['parts'].append([pno, pos, r['code'], r['qty'], r['desc'], 'N250 UG 2024'])
                continue
            # Caso especial: Relé OEN vs BGLI (p.81 pos 3) -> dejar JF403000 y JL403000 en alternatives
            if key == 'electrical equipments' and pos == '3':
                chosen = next((x for x in group_rows if x[1]['code'] == 'JF403000'), group_rows[0])
                pno, r = chosen
                sec['parts'].append([pno, pos, r['code'], r['qty'], r['desc'], 'N250 UG 2024'])
                continue
            # Caso especial: Cubiertas motor / posapiés Slate Gray vs Slick Black -> preferir Slick Black / Satin Black (UG estándar) y ofrecer Slate Gray o Plata en groupName donde sea acabado seleccionable
            if key == 'accessories' and pos in ('11', '12'):
                for pno, r in group_rows:
                    is_silver = 'SILVER' in r['desc'].upper()
                    entry = [pno, pos, r['code'], r['qty'], r['desc'], 'N250 UG 2024']
                    if is_silver:
                        entry.append('Agarraderas · Plata')
                    sec['parts'].append(entry)
                continue
            if key == 'handle bar assembly' and pos == '1':
                for pno, r in group_rows:
                    is_silver = r['code'] == '56JR9J57'
                    entry = [pno, pos, r['code'], r['qty'], r['desc'], 'N250 UG 2024']
                    if is_silver:
                        entry.append('Manubrio · Plata satinado')
                    sec['parts'].append(entry)
                continue
            if len(group_rows) == 1:
                pno, r = group_rows[0]
                sec['parts'].append([pno, pos, r['code'], r['qty'], r['desc'], 'N250 UG 2024'])
            else:
                # Escoger la fila UG más reciente por precedencia de Remarks (Feb/Abr/Sept 2024 > OBD2 > 2023 > Twin Channel ABS > base)
                # Evitar seleccionar 'Slate Gray' sobre 'Twin Channel ABS / Slick Black'
                filtered = [x for x in group_rows if 'SLATE GRAY' not in (x[1]['rem'] + ' ' + x[1]['desc']).upper()] or group_rows
                # En p.44 pos 4 hay duplicado 56JR184X / 56JL184X con mismo remark -> preferir 56JL184X (código actual compartido con N160)
                filtered.sort(key=lambda x: (ug_remark_rank(x[1]['rem'], x[1]['desc']), x[1]['code'] == '56JL184X', x[0]), reverse=True)
                pno, r = filtered[0]
                sec['parts'].append([pno, pos, r['code'], r['qty'], r['desc'], 'N250 UG 2024'])

    for s in ug_sections_map.values():
        sort_parts(s['parts'])

    ug_manual = {
        'model': 'PULSAR_N250_UG_VE',
        'sections': [ug_sections_map[k] for k in ug_order],
        'alternatives': [
            ['oil cooler', '1', 'PD571289'],
            ['silencer assembly', '1A', 'PD591536'],
            ['silencer assembly', '1A', 'PD591581'],
            ['silencer assembly', '1A', 'PD591557'],
            ['silencer assembly', '1A', 'PD591802'],
            ['silencer assembly', '5', 'PD591847'],
            ['front hub', '15', 'PD403602'],
            ['rear hub', '27', 'PD403602'],
            ['abs', '1', 'JR131979'],
            ['petrol tank and lock set', '1', '36JR0125'],
            ['wiring harness ecu battery', '1', 'JR380612'],
            ['electrical equipments', '3', 'JL403000'],
            ['black painted parts', '1', '52JR1679'],
            ['white painted parts', '1', '52JR1680'],
            ['red painted parts', '1', '52JR1681'],
        ],
    }

    manuals = [uma_manual, ug_manual]
    (DATA / 'n250-latam.json').write_text(json.dumps(manuals, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    for m in manuals:
        print(f"{m['model']}: {len(m['sections'])} secciones, {sum(len(s['parts']) for s in m['sections'])} renglones, {len(m['alternatives'])} pendientes")
    return manuals


def clean_diagram(image):
    arr = np.asarray(image)
    r, g, b = arr[:, :, 0].astype(int), arr[:, :, 1].astype(int), arr[:, :, 2].astype(int)
    h, w = r.shape
    blue_frame = (b > 165) & (b - r > 28) & (g > 135)
    ys = np.where(blue_frame.sum(axis=1) > w * 0.45)[0]
    xs = np.where(blue_frame.sum(axis=0) > h * 0.45)[0]
    if len(ys) >= 2 and len(xs) >= 2 and ys[-1] - ys[0] > h * 0.5 and xs[-1] - xs[0] > w * 0.5:
        image = image.crop((int(xs[0]) + 4, int(ys[0]) + 4, int(xs[-1]) - 4, int(ys[-1]) - 4))
        arr = np.asarray(image)
    non_white = (arr[:, :, 0] < 240) | (arr[:, :, 1] < 240) | (arr[:, :, 2] < 240)
    nz_y, nz_x = np.where(non_white)
    if len(nz_y) == 0:
        return None
    pad = 20
    y0, y1 = max(0, int(nz_y.min()) - pad), min(arr.shape[0], int(nz_y.max()) + pad + 1)
    x0, x1 = max(0, int(nz_x.min()) - pad), min(arr.shape[1], int(nz_x.max()) + pad + 1)
    return image.crop((x0, y0, x1, y1))


def save_plate(page, source, number):
    custom = REDIBUJOS / f'{source}-{number}.webp'
    if custom.is_file():
        (OUTPUT / f'{source}-{number}.webp').write_bytes(custom.read_bytes())
        return True
    with closing(page.render(scale=2.25)) as bitmap:
        full = bitmap.to_pil().convert('RGB')
    x0, y0, x1, y1 = CROPS[source]
    drawing = full.crop((round(full.width * x0), round(full.height * y0), round(full.width * x1), round(full.height * y1)))
    drawing = clean_diagram(drawing)
    if drawing is None:
        return False
    drawing.save(OUTPUT / f'{source}-{number}.webp', 'WEBP', lossless=True, method=4)
    tabla = full.crop((round(full.width * .49), round(full.height * .06), full.width, round(full.height * .94)))
    tabla.thumbnail((1480, 1900))
    tabla.save(OUTPUT / f'{source}-{number}-tabla.webp', 'WEBP', quality=86, method=2)
    return True


def is_excluded(variante, fuente, pagina, pos, codigo, matriz_pos):
    if fuente == 'n250-uma':
        if pagina in (15, 16, 17) and pos.isdigit() and int(pos) >= 13:
            return True
        if pagina == 44 and pos in ('1', '5'):
            return True
        if (pagina, pos, codigo) == (69, '30', 'JR181419'):
            return True
    if fuente == 'n250-ug':
        if pagina in (17, 18, 19) and pos.isdigit() and int(pos) >= 13:
            return True
        # En parts3, si la posición ya tiene su fila UG más reciente cargada en la matriz, las filas históricas pre-UG (2021-2023) o Slate Gray son exclusiones esperadas.
        if pos in matriz_pos:
            return True
        if (pagina, pos, codigo) == (64, '1', '36JR0124'):
            return True
    return False


def auditar(args, manuales):
    registro = json.loads((DATA / 'n250-laminas.json').read_text(encoding='utf-8'))
    tablas = {}
    hallazgos = []

    def agregar(variante, estado, fuente, pagina, posicion, codigo, ensamble='', detalle=''):
        hallazgos.append(dict(zip(CAMPOS_INFORME, (variante, estado, fuente, str(pagina), posicion, codigo, ensamble, detalle))))

    for fuente, paginas in PAGINAS_LAMINAS.items():
        with PdfDocument(N250_DIR / PDFS[fuente]) as pdf:
            for numero in paginas:
                with closing(pdf[numero - 1]) as pagina:
                    rows, _ = parse_uma_page(pagina) if fuente == 'n250-uma' else parse_ug_page(pagina)
                    tablas[fuente, numero] = {(r['pos'], r['code']) for r in rows}

    for manual in manuales:
        variante = manual['model']
        fuente = MODELS[variante]
        por_pagina = defaultdict(set)
        pos_por_pagina = defaultdict(set)
        titulos_por_pagina = defaultdict(set)
        paginas_por_seccion = defaultdict(set)
        titulos = {s['key']: s['title'] for s in manual['sections']}
        for seccion in manual['sections']:
            for numero, pos, codigo, _, _, _, *_ in seccion['parts']:
                por_pagina[numero].add((pos, codigo))
                pos_por_pagina[numero].add(pos)
                paginas_por_seccion[seccion['key']].add(numero)
                titulos_por_pagina[numero].add(seccion['title'])
                cotejo = registro['checks'].get(f'{fuente}:{numero}:{pos}:{codigo}')
                if cotejo != 'posicion':
                    estado = 'Posición por cotejar' if cotejo == 'pagina' else 'Código sin cotejo'
                    agregar(variante, estado, PDFS[fuente], numero, pos, codigo, seccion['title'])

        declaradas = set()
        for seccion, pos, codigo in manual['alternatives']:
            paginas = paginas_por_seccion[seccion]
            coincidencias = [n for n in sorted(paginas) if (pos, codigo) in tablas.get((fuente, n), ())]
            declaradas.update((n, pos, codigo) for n in coincidencias)
            documento = fuente
            numero = ', '.join(map(str, coincidencias or sorted(paginas)))
            detalle = 'Confirmar aplicación por versión, acabado o VIN.'
            if codigo in PENDIENTES_DETALLE:
                documento, numero, detalle = PENDIENTES_DETALLE[codigo]
                declaradas.add((numero, pos, codigo))
            agregar(variante, 'Aplicación pendiente', PDFS[documento], numero, pos, codigo, titulos.get(seccion, seccion), detalle)

        for numero in PAGINAS_LAMINAS[fuente]:
            filas = tablas[fuente, numero]
            ensamble = ' / '.join(sorted(titulos_por_pagina[numero]))
            for pos, codigo in sorted(filas):
                if (pos, codigo) in por_pagina[numero]:
                    continue
                if (numero, pos, codigo) in declaradas:
                    continue
                if is_excluded(variante, fuente, numero, pos, codigo, pos_por_pagina[numero]):
                    continue
                agregar(variante, 'En PDF, fuera de la matriz', PDFS[fuente], numero, pos, codigo, ensamble,
                        'Cotejar la tabla visible y la aplicación antes de incorporar.')

    if args.con_catalogo:
        resultado = subprocess.run(
            ['node', '--env-file=.env', '--import', 'tsx', 'scripts/migrar-n250-latam.ts', '--auditar-catalogo'],
            cwd=ROOT, capture_output=True, encoding='utf-8', check=False,
        )
        if resultado.returncode:
            raise RuntimeError(resultado.stderr.strip() or 'Falló la lectura del catálogo N250.')
        for fila in json.loads(resultado.stdout):
            agregar(fila['modelo'], fila['estado'], 'Catálogo local', fila['pagina'], fila['posicion'], fila['codigo'], fila['ensamble'], fila['detalle'])

    orden = {modelo: i for i, modelo in enumerate(MODELS)}
    hallazgos.sort(key=lambda f: (orden[f['Variante']], f['Estado'], f['Fuente'], int(str(f['Página PDF']).split(',')[0] or 0), f['Posición'].zfill(3), f['Código']))
    with args.auditar.open('w', encoding='utf-8-sig', newline='') as archivo:
        escritor = csv.DictWriter(archivo, fieldnames=CAMPOS_INFORME, delimiter=';')
        escritor.writeheader()
        escritor.writerows(hallazgos)
    for modelo in MODELS:
        conteos = Counter(f['Estado'] for f in hallazgos if f['Variante'] == modelo)
        print(f'{modelo}: ' + (', '.join(f'{estado}={total}' for estado, total in sorted(conteos.items())) or 'OK'))
    print(f'Informe: {args.auditar}')
    if args.estricto:
        bloqueantes = [f for f in hallazgos if f['Estado'] != 'Aplicación pendiente']
        if bloqueantes:
            print(f'ERROR ESTRICTO N250: {len(bloqueantes)} hallazgos bloqueantes.')
            return 1
        print('CONTROL ESTRICTO N250 OK: 0 omisiones, 0 códigos sin cotejo, 0 desfases con catálogo.')
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--construir-matriz', action='store_true', help='Regenera scripts/data/n250-latam.json desde parts2 y parts3')
    parser.add_argument('--solo-cotejo', action='store_true', help='Conserva las láminas exportadas y vuelve a revisar las referencias')
    parser.add_argument('--auditar', type=Path, help='Escribe auditoría a CSV')
    parser.add_argument('--con-catalogo', action='store_true', help='Incluye verificación contra PostgreSQL')
    parser.add_argument('--estricto', action='store_true', help='Falla si hay hallazgos distintos a Aplicación pendiente')
    args = parser.parse_args()

    if args.construir_matriz:
        manuals = construir_matriz()
    else:
        manuals = json.loads((DATA / 'n250-latam.json').read_text(encoding='utf-8'))

    if args.auditar:
        return auditar(args, manuals)

    OUTPUT.mkdir(parents=True, exist_ok=True)
    checks = {}
    pages = {}

    with ExitStack() as stack:
        pdfs = {name: stack.enter_context(PdfDocument(N250_DIR / filename)) for name, filename in PDFS.items()}

        def ilustracion(page, source, number):
            if args.solo_cotejo:
                return (OUTPUT / f'{source}-{number}.webp').is_file()
            return save_plate(page, source, number)

        for manual in manuals:
            source = MODELS[manual['model']]
            for section in manual['sections']:
                for number, item, code, _, _, _, *_ in section['parts']:
                    key = f'{source}:{number}'
                    if key not in pages:
                        with closing(pdfs[source][number - 1]) as page:
                            rows, text = parse_uma_page(page) if source == 'n250-uma' else parse_ug_page(page)
                            row_map = defaultdict(set)
                            for r in rows:
                                row_map[r['pos']].add(r['code'])
                            pages[key] = (row_map, text, ilustracion(page, source, number))
                    row_map, text, _ = pages[key]
                    item_key = f'{key}:{item}:{code}'
                    if code in row_map.get(item, ()) or item_key in VISUALES:
                        checks[item_key] = 'posicion'
                    elif code in text:
                        checks[item_key] = 'pagina'

    manifest = {'pages': sorted(k for k, (_, _, saved) in pages.items() if saved), 'checks': checks}
    (DATA / 'n250-laminas.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(f'{len(manifest["pages"])} páginas ilustradas N250; {len(checks)} referencias localizadas.')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
