import argparse
import hashlib
import importlib.util
import io
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from contextlib import closing
from pathlib import Path
from xml.etree import ElementTree

import numpy as np
from PIL import Image

from capturas_manual import VIEWPORT_HEIGHT, uniform, usable_capture


SCREEN = (3168, 1440)
VIEWPORT = (288, 521, 2864, 521 + VIEWPORT_HEIGHT)
WHEEL_STEP = 256
RED = (134, 20, 30)
VIEWER_BACKGROUND = (253, 253, 255)
PACKAGE = "com.johnmarin.manualesmotos"


class AmbiguousOverlap(RuntimeError):
    pass


def adb(*args):
    command = [str(Path("adb.exe").resolve()), "-d", *map(str, args)]
    try:
        return subprocess.run(command, capture_output=True, check=True, timeout=20).stdout
    except FileNotFoundError:
        raise RuntimeError("Ejecuta el script desde platform-tools.") from None
    except subprocess.CalledProcessError as error:
        raise RuntimeError(error.stderr.decode(errors="replace").strip() or str(error)) from None
    except subprocess.TimeoutExpired:
        raise RuntimeError("ADB no respondió en 20 segundos.") from None


def capture():
    png = adb("exec-out", "screencap", "-p")
    with Image.open(io.BytesIO(png)) as screenshot:
        return png, screenshot.convert("RGB")


def wait_for(predicate, message, seconds=8):
    deadline = time.monotonic() + seconds
    while True:
        png, frame = capture()
        if frame.size == SCREEN and predicate(frame):
            return png, frame
        if time.monotonic() >= deadline:
            raise RuntimeError(message)
        time.sleep(0.25)


def is_expanded(frame):
    return frame.size == SCREEN and frame.getpixel((520, 1255)) == RED


def is_page_dialog(frame):
    return frame.getpixel((530, 990)) == RED


def viewer_page_count():
    xml = adb("shell", 'p=$(mktemp /data/local/tmp/expand-page-XXXXXX) || exit 1; '
              'uiautomator dump "$p" >/dev/null && cat "$p"; s=$?; rm -f "$p"; exit "$s"')
    if not xml.strip():
        raise RuntimeError("El visor no devolvió su interfaz.")
    nodes = [node for node in ElementTree.fromstring(xml).iter("node") if node.get("package") == PACKAGE]
    if not any(node.get("text") == "Expand Page" for node in nodes):
        raise RuntimeError("Abre el visor del manual con Expand Page visible.")
    for node in nodes:
        count = re.fullmatch(r"\d+(?:\s*[-–]\s*\d+)?\s+(?:of|de)\s+(\d+)",
                             node.get("text", "").strip(), re.IGNORECASE)
        if count:
            return int(count[1])
    return None


def tap(x, y):
    adb("shell", "input", "tap", x, y)


def open_page(number, delay):
    tap(664, 1255)
    wait_for(is_page_dialog, "No apareció el diálogo de Expand Page.")
    tap(860, 710)
    time.sleep(0.55)
    wait_for(lambda frame: not is_page_dialog(frame), "No se abrió el teclado numérico.")
    adb("shell", "input", "text", number)
    adb("shell", "input", "keyevent", "KEYCODE_BACK")
    wait_for(is_page_dialog, "No volvió el botón Continue al ocultar el teclado.")
    tap(700, 990)
    time.sleep(delay)


def dismiss_page():
    _, frame = capture()
    if is_expanded(frame):
        tap(1574, 1255)
        time.sleep(0.45)
        wait_for(lambda frame: not is_expanded(frame), "No se cerró Expand Page.")
    elif frame.size == SCREEN and is_page_dialog(frame):
        tap(700, 1205)
        wait_for(lambda frame: not is_page_dialog(frame), "No se cerró el diálogo.")


def blank_rows(panel):
    if any(low < 250 for low, _ in panel.getextrema()):
        return None
    pixels = np.asarray(panel)
    if np.all(pixels == pixels[:, :1]):
        return pixels[:, 0].tobytes()
    return None


def paper_rows(panel):
    if all(low == high == shade for (low, high), shade in zip(panel.getextrema(), VIEWER_BACKGROUND)):
        return None
    rows = np.flatnonzero(np.any(np.asarray(panel) != VIEWER_BACKGROUND, axis=(1, 2)))
    return int(rows[0]), int(rows[-1]) + 1


def wheel_panel(amount):
    adb("shell", "input", "mouse", "scroll", 1540, 900, "--axis", f"VSCROLL,{amount}")
    time.sleep(0.35)
    _, frame = wait_for(is_expanded, "Se perdió la vista expandida.")
    return frame.crop(VIEWPORT)


def scan_with_wheel():
    # A wheel tick moves 256 pixels in this viewport. Verify every step against the
    # captures, since a display or viewer setting could change that distance.
    step = WHEEL_STEP
    end = wheel_panel(-64)
    start = wheel_panel(64)
    if uniform(end) or start.tobytes() == end.tobytes():
        raise AmbiguousOverlap("La rueda no mostró un final de página distinguible.")
    panels = [start]
    for _ in range(56):
        current = wheel_panel(-1)
        if current.tobytes() == end.tobytes():
            break
        if not matching_offsets(panels[-1], current, step, offsets=(step,)):
            raise AmbiguousOverlap("El visor no mantuvo el desplazamiento medido de la rueda.")
        panels.append(current)
    else:
        raise AmbiguousOverlap("La rueda no alcanzó el final de la página.")

    candidates = matching_offsets(panels[-1], end, step, offsets=range(1, step + 1))
    for reference in reversed(panels[1:]):
        if len(candidates) <= 1:
            break
        # The final wheel tick can stop short. Move back a full tick and align
        # against an earlier strip whose position was already verified.
        reverse = wheel_panel(1)
        offsets = [step - candidate for candidate in reversed(candidates)]
        matched = matching_offsets(reverse, reference, step, offsets=offsets)
        candidates = [step - offset for offset in reversed(matched)]
    if len(candidates) != 1:
        raise AmbiguousOverlap("El último desplazamiento de la rueda no se pudo verificar.")

    shifts = [step] * (len(panels) - 1) + candidates
    page = join_panels([*panels, end], shifts)
    rows = paper_rows(page)
    if rows is None:
        raise RuntimeError("La captura solo contiene un tramo de color uniforme.")
    page = page.crop((0, rows[0], page.width, rows[1]))
    if page.height <= VIEWPORT_HEIGHT and uniform(page):
        raise RuntimeError("La captura solo contiene un tramo de color uniforme.")
    return page, len(panels) + 1


def scan(output, step, height_hint):
    panels = []
    previous = None
    repeats = 0
    repeat_limit = 2
    pending_raw = []
    padded = False
    blank = True
    viewport_height = VIEWPORT[3] - VIEWPORT[1]
    seek_step = min(step + 155, viewport_height - 96)
    blank_swipes = math.ceil(max(0, (height_hint or 0) - viewport_height) / (step - 32)) + 1
    blank_repeat_limit = math.ceil(max(2 * viewport_height, height_hint or 0) / (step - 32)) + 2
    for moves in range(56):
        png, frame = wait_for(is_expanded, "Se perdió la vista expandida.")
        panel = frame.crop(VIEWPORT)
        if not panels and paper_rows(panel) is None:
            padded = True
            if moves >= 20:
                raise RuntimeError("Expand Page sigue mostrando el fondo después de buscar la página.")
            adb("shell", "input", "swipe", 1540, 1100, 1540, 1100 - seek_step, 730)
            time.sleep(0.35)
            continue

        bounds = paper_rows(panel) if padded else None
        if padded and bounds is None:
            return panels, padded
        blank = blank and blank_rows(panel) is not None
        checksum = hashlib.sha256(panel.tobytes()).digest()
        if checksum == previous and not (padded or (blank and height_hint is not None and moves <= blank_swipes)):
            if repeats == 0:
                repeat_limit = blank_repeat_limit if not blank and uniform(panel) else 2
            repeats += 1
            if repeats >= repeat_limit:
                return panels, padded
            if output is not None and repeat_limit > 2:
                pending_raw.append(png)
        else:
            if repeats and repeat_limit > 2:
                # A later strip confirms the uniform area was inside the page.
                if output is not None:
                    for number, raw in enumerate(pending_raw, start=len(panels) + 1):
                        (output / f"tramo-{number:02}.png").write_bytes(raw)
                    pending_raw.clear()
                panels.extend([panels[-1]] * repeats)
            repeats = 0
            panels.append(panel)
            if output is not None:
                (output / f"tramo-{len(panels):02}.png").write_bytes(png)
            previous = checksum
        if padded and bounds[1] <= viewport_height - 3:
            return panels, padded
        adb("shell", "input", "swipe", 1540, 1100, 1540, 1100 - step, 730)
        time.sleep(0.35)
    raise RuntimeError("No se llegó al final de la página dentro del límite de desplazamientos.")


def matching_offsets(previous, current, step, padded=False, *, offsets=None):
    width, height = previous.size
    if offsets is None:
        offsets = range(1, min(height, step + 28))
    if previous is current and uniform(previous):
        return list(offsets)
    sample_size = (max(1, width // 16), height)
    top, bottom = [np.asarray(panel.resize(sample_size, Image.Resampling.BOX), dtype=np.int16)
                   for panel in (previous, current)]
    candidates = [offset for offset in offsets
                  if np.max(np.abs(top[offset:] - bottom[:height - offset])) <= 2]
    if padded and len(candidates) > 1:
        top_rows, bottom_rows = [np.any(np.asarray(panel) != VIEWER_BACKGROUND, axis=(1, 2))
                                 for panel in (previous, current)]
        candidates = [offset for offset in candidates
                      if np.array_equal(top_rows[offset:], bottom_rows[:height - offset])]
    if not candidates:
        return []

    top, bottom = [np.asarray(panel, dtype=np.int16) for panel in (previous, current)]
    return [offset for offset in candidates
            if np.max(np.abs(top[offset:] - bottom[:height - offset])) <= 2]


def stitch_blank(panels, height_hint):
    width, height = panels[0].size
    if height_hint is None or height_hint < height:
        return None
    rows = [blank_rows(panel) for panel in panels]
    if any(strip is None for strip in rows):
        return None
    background = next((strip[:3] for strip in rows if strip == strip[:3] * height), None)
    if background is None:
        return None

    page = Image.new("RGB", (width, height_hint), tuple(background))
    page.paste(panels[0])
    page.paste(panels[-1], (0, height_hint - height))
    expected_rows = page.crop((0, 0, 1, height_hint)).tobytes()
    position = 0
    for strip in rows:
        position = expected_rows.find(strip, position)
        while position >= 0 and position % 3:
            position = expected_rows.find(strip, position + 1)
        if position < 0:
            return None
    return page


def resolve_flat_overlap(panels, offsets, ambiguous, height_hint):
    first, last = ambiguous[0], ambiguous[-1]
    # Only redistribute offsets within a single uniform band. Distinct bands would
    # let the same height move text or illustrations between them.
    if ambiguous != list(range(first, last + 1)):
        return False
    middle = panels[first + 1:last + 1]
    if middle and any(not uniform(panel) or panel.getpixel((0, 0)) != middle[0].getpixel((0, 0)) for panel in middle):
        return False
    options = [offsets[index] for index in ambiguous]
    if any(not values or len(values) != values[-1] - values[0] + 1 for values in options):
        return False
    minimum = sum(values[0] for values in offsets)
    maximum = sum(values[-1] for values in offsets)
    shift = height_hint - panels[0].height
    if not minimum <= shift <= maximum:
        return False
    remaining = shift - minimum
    for index in ambiguous:
        low, high = offsets[index][0], offsets[index][-1]
        extra = min(remaining, high - low)
        offsets[index] = [low + extra]
        remaining -= extra
    return True


def join_panels(panels, shifts):
    width, height = panels[0].size
    result = Image.new("RGB", (width, height + sum(shifts)))
    result.paste(panels[0])
    y = height
    for panel, shift in zip(panels[1:], shifts):
        result.paste(panel.crop((0, height - shift, width, height)), (0, y))
        y += shift
    return result


def stitch(panels, step=365, height_hint=None, *, resolve_with_height=False, padded=False):
    width, height = panels[0].size
    if padded and height_hint is not None:
        height_hint += paper_rows(panels[0])[0] + height - paper_rows(panels[-1])[1]
    blank = stitch_blank(panels, height_hint)
    if blank is not None:
        if padded:
            top, end = paper_rows(blank)
            blank = blank.crop((0, top, width, end))
        print(f"Página en blanco verificada con altura de {blank.height} px.", flush=True)
        return blank
    offsets = [matching_offsets(first, second, step, padded) for first, second in zip(panels, panels[1:])]
    ambiguous = [index for index, candidates in enumerate(offsets) if len(candidates) != 1]
    if len(ambiguous) == 1 and height_hint is not None and resolve_with_height:
        index = ambiguous[0]
        fixed = sum(candidates[0] for candidates in offsets if len(candidates) == 1)
        offset = height_hint - height - fixed
        if offset in offsets[index]:
            print(f"Solape {index + 1}–{index + 2} resuelto con la altura de las páginas anteriores.", flush=True)
            offsets[index] = [offset]
            ambiguous.clear()
    if len(ambiguous) > 1 and height_hint is not None and resolve_with_height:
        if resolve_flat_overlap(panels, offsets, ambiguous, height_hint):
            print("Tramos de fondo uniforme unidos conservando la altura de la página.", flush=True)
            ambiguous.clear()
    if ambiguous:
        index = ambiguous[0]
        reason = "Solape ambiguo" if offsets[index] else "Solape sin coincidencia de píxeles"
        raise AmbiguousOverlap(f"{reason} entre tramos {index + 1} y {index + 2}.")

    shifts = [candidates[0] for candidates in offsets]
    result = join_panels(panels, shifts)
    if padded:
        top, end = paper_rows(result)
        result = result.crop((0, top, width, end))
    if result.height <= VIEWPORT_HEIGHT and uniform(result):
        raise RuntimeError("La captura solo contiene un tramo de color uniforme.")
    return result


def capture_page(number, delay, step, retries, raw_dir, output, height_hint):
    if raw_dir is None:
        try:
            try:
                open_page(number, delay)
                page, strips = scan_with_wheel()
            finally:
                dismiss_page()
            print(f"Página {number}: desplazamientos de rueda verificados por píxeles.", flush=True)
            return page, strips
        except (RuntimeError, OSError) as error:
            print(f"Página {number}: {error} Se intentará con gestos de desplazamiento.", flush=True)
    steps = list(dict.fromkeys((step, max(180, round(step * 0.72)), max(180, round(step * 0.52)),
                                min(440, step + 50), 220, 365)))
    step_index = 0
    for attempt in range(retries + 1):
        attempt_step = steps[step_index % len(steps)]
        try:
            try:
                open_page(number, delay + attempt)
                panels, padded = scan(raw_dir, attempt_step, height_hint)
            finally:
                dismiss_page()
            return stitch(panels, attempt_step, height_hint, resolve_with_height=attempt == retries, padded=padded), len(panels)
        except (RuntimeError, OSError) as error:
            if isinstance(error, AmbiguousOverlap):
                if attempt == retries and raw_dir is None:
                    diagnostics = output / f"diagnostico-{number:03}"
                    diagnostics.mkdir(exist_ok=True)
                    for index, panel in enumerate(panels, start=1):
                        panel.save(diagnostics / f"tramo-{index:02}.png")
                step_index += 1
            if attempt == retries:
                raise RuntimeError(f"Página {number}: {error}") from None
            next_step = steps[step_index % len(steps)]
            print(f"Página {number}: {error} Reintento {attempt + 1}/{retries} con paso de {next_step} px.", flush=True)
            viewer_page_count()


def saved_page_heights(output):
    sizes = set()
    for path in output.glob("pagina-*.png"):
        size = usable_capture(path)
        if size is not None and size[0] == VIEWPORT[2] - VIEWPORT[0]:
            sizes.add(size[1])
    return sizes


def export_pdf(output, start, end, total):
    import img2pdf

    if not 1 <= start <= end <= total:
        raise RuntimeError(f"El rango para el PDF debe estar entre 1 y {total}.")
    name = "manual.pdf" if (start, end) == (1, total) else f"paginas-{start:03}-{end:03}.pdf"
    pages = [output / f"pagina-{number:03}.png" for number in range(start, end + 1)]
    invalid = [number for number, path in enumerate(pages, start=start) if usable_capture(path) is None]
    if invalid:
        raise RuntimeError(f"Hay {len(invalid)} capturas vacías, faltantes o ilegibles en el rango. "
                           f"La primera es la página {invalid[0]}. Reanuda el escaneo antes de generar el PDF.")
    temp = output / f"{name}.tmp"
    with temp.open("wb") as pdf:
        img2pdf.convert(*map(str, pages), outputstream=pdf)
    pdf_path = output / name
    temp.replace(pdf_path)
    print(f"PDF de {len(pages)} páginas: {pdf_path}", flush=True)
    return pdf_path


def ocr_environment(languages, tesseract):
    if any(importlib.util.find_spec(module) is None for module in ("ocrmypdf", "pypdfium2")):
        raise RuntimeError('Instala OCRmyPDF con: py -m pip install "ocrmypdf>=17" pypdfium2')

    env = os.environ.copy()
    if tesseract is None:
        bundled = Path(sys.prefix) / "tesseract" / "tesseract.exe"
        installed = Path(env.get("ProgramFiles", "C:/Program Files")) / "Tesseract-OCR" / "tesseract.exe"
        detected = shutil.which("tesseract")
        local = bundled if bundled.is_file() else installed
        tesseract = Path(detected) if detected else local
    tesseract = tesseract.resolve()
    if not tesseract.is_file():
        raise RuntimeError("Instala Tesseract o indica la ruta de tesseract.exe con --tesseract.")
    env["PATH"] = str(tesseract.parent) + os.pathsep + env.get("PATH", "")
    try:
        result = subprocess.run([str(tesseract), "--list-langs"], capture_output=True,
                                check=True, text=True, encoding="utf-8", errors="replace", timeout=20, env=env)
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as error:
        detail = (error.stderr or "").strip()
        raise RuntimeError(f"Tesseract no pudo listar los idiomas instalados. {detail}") from None
    missing = set(languages.split("+")) - set(result.stdout.splitlines())
    if missing:
        raise RuntimeError(f"Instala estos idiomas de Tesseract: {', '.join(sorted(missing))}.")
    return env


def pdf_image_streams(page):
    return sorted((int(image.Width), int(image.Height), hashlib.sha256(image.read_raw_bytes()).digest())
                  for image in page.get_images().values())


def page_text(page):
    with closing(page.get_textpage()) as layer:
        return " ".join(layer.get_text_bounded().casefold().split())


def ocr_retry_pages(result):
    import pypdfium2

    retry = []
    with pypdfium2.PdfDocument(result) as document:
        for number, page in enumerate(document, start=1):
            with closing(page):
                if page_text(page):
                    continue
                with closing(page.render(scale=400 / page.get_width())) as thumbnail:
                    if thumbnail.to_pil().convert("L").getextrema()[0] < 240:
                        retry.append(number)
    return retry


def verify_ocr(source, result, start, terms):
    import pikepdf
    import pypdfium2

    with pikepdf.open(source) as original, pikepdf.open(result) as searchable:
        total = len(original.pages)
        if len(searchable.pages) != total:
            raise RuntimeError("El OCR cambió la cantidad de páginas.")
        for number, (before, after) in enumerate(zip(original.pages, searchable.pages), start=start):
            if tuple(before.mediabox) != tuple(after.mediabox) or pdf_image_streams(before) != pdf_image_streams(after):
                raise RuntimeError(f"El OCR cambió las dimensiones o las imágenes de la página {number}.")

    hits = {term: [] for term in terms}
    queries = {term: re.compile(r"(?<!\w)" + re.escape(" ".join(term.casefold().split())) + r"(?!\w)")
               for term in hits}
    without_text = []
    with pypdfium2.PdfDocument(result) as document:
        for number, page in enumerate(document, start=start):
            with closing(page):
                text = page_text(page)
            if not text:
                without_text.append(number)
            for term, query in queries.items():
                if query.search(text):
                    hits[term].append(number)

    if len(without_text) == total:
        raise RuntimeError("El OCR no produjo texto seleccionable en el rango.")
    missing = [term for term, pages in hits.items() if not pages]
    if missing:
        raise RuntimeError(f"El texto extraído no contiene estos términos: {', '.join(missing)}.")
    print(f"OCR verificado. Texto en {total - len(without_text)} de {total} páginas. Imágenes idénticas.", flush=True)
    if without_text:
        print(f"Páginas sin texto reconocido: {', '.join(map(str, without_text))}.", flush=True)
    for term, pages in hits.items():
        print(f"{term} encontrado en: {', '.join(map(str, pages))}.", flush=True)


def run_ocr(command, env, source):
    suspect = set()
    with subprocess.Popen(command, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                          text=True, encoding="utf-8", errors="replace") as process:
        for line in process.stdout:
            print(line, end="", flush=True)
            warning = re.match(r"\s*(\d+)\s+\[tesseract\]\s+lots of diacritics", line)
            if warning:
                suspect.add(int(warning[1]))
        if process.wait():
            raise RuntimeError(f"Falló OCRmyPDF. El PDF base sigue disponible en {source}.")
    return suspect


def finish_pdf(args, output, start, end, total, ocr_env):
    check_cancelled(args)
    source = export_pdf(output, start, end, total)
    if ocr_env is None:
        return
    result = source.with_name(f"{source.stem}-ocr.pdf")
    with tempfile.TemporaryDirectory(prefix="ocr-", dir=output) as directory:
        pending = Path(directory) / result.name
        command = [sys.executable, "-m", "ocrmypdf", "-l", args.ocr_idiomas,
                   "--ocr-engine", "tesseract", "--jobs", str(args.ocr_trabajos), "--rasterizer", "pypdfium",
                   "--output-type", "pdf", "--optimize", "0"]
        ocr_source = source
        first_options = []
        if args.referencia_codigos:
            from texto_referencia import use_reference_text

            print("Cotejando el PDF de referencia con las imágenes escaneadas.", flush=True)
            prepared = Path(directory) / "con-texto-original.pdf"
            count = use_reference_text(source, args.referencia_codigos, prepared, start, total)
            if count:
                print(f"Texto de referencia verificado y transferido en {count} páginas.", flush=True)
                ocr_source = prepared
                first_options = ["--mode", "skip"]
        check_cancelled(args)
        windows_pages = 0
        if ocr_source == source and args.ocr_dpi == 96:
            from ocr_windows import apply_windows_ocr

            windows_pages = apply_windows_ocr(source, pending, start, end, args.ocr_idiomas, ocr_env)
        suspect = set()
        if not windows_pages:
            print(f"Aplicando Tesseract en {args.ocr_idiomas} a un mínimo de {args.ocr_dpi} DPI.", flush=True)
            first_pass = [*command, *first_options, "--oversample", str(args.ocr_dpi), str(ocr_source), str(pending)]
            suspect = run_ocr(first_pass, ocr_env, source)
        retry = ocr_retry_pages(pending)
        if retry:
            selected = ",".join(map(str, retry))
            labels = ", ".join(str(start + number - 1) for number in retry)
            recovery_dpi = 96 if args.ocr_dpi > 96 else 160
            print(f"Repitiendo OCR a {recovery_dpi} DPI en las páginas sin texto {labels}.", flush=True)
            recovered = Path(directory) / "reintento.pdf"
            second_pass = [*command, "--mode", "skip", "--pages", selected, "--oversample", str(recovery_dpi),
                           str(pending), str(recovered)]
            run_ocr(second_pass, ocr_env, source)
            pending = recovered
        suspect = sorted(suspect.difference(retry))
        if suspect and args.ocr_dpi < 160:
            selected = ",".join(map(str, suspect))
            labels = ", ".join(str(start + number - 1) for number in suspect)
            print(f"Repitiendo OCR a 160 DPI en las páginas con alertas de reconocimiento {labels}.", flush=True)
            refined = Path(directory) / "refinado.pdf"
            refinement = [*command, "--mode", "redo", "--pages", selected, "--oversample", "160",
                          str(pending), str(refined)]
            run_ocr(refinement, ocr_env, source)
            pending = refined
        verify_ocr(source, pending, start, args.verificar_ocr)
        pending.replace(result)
    print(f"PDF con texto seleccionable: {result}", flush=True)
    if args.auditar_codigos or args.referencia_codigos:
        check_cancelled(args)
        from auditar_codigos import audit_codes

        audit_codes(source, result, start, total, args, ocr_env)


def check_cancelled(args):
    if args.cancelar_archivo and args.cancelar_archivo.is_file():
        raise KeyboardInterrupt


def main():
    parser = argparse.ArgumentParser(description="Escanea un manual en horizontal por ADB.")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("pagina", type=int, nargs="?", help="Captura de calibración de una página")
    mode.add_argument("--completo", action="store_true", help="Escanea el manual o el rango indicado")
    mode.add_argument("--solo-pdf", action="store_true", help="Genera el PDF a partir de las páginas guardadas")
    parser.add_argument("--desde", type=int, default=1, help="Primera página del lote")
    parser.add_argument("--hasta", type=int, help="Última página del lote. Se detecta automáticamente")
    parser.add_argument("--total-paginas", type=int, help="Total de páginas del manual en lugar de detectarlo")
    parser.add_argument("--espera", type=float, default=2.0, help="Espera de carga en segundos")
    parser.add_argument("--paso", type=int, default=365, help="Desplazamiento vertical por franja en píxeles")
    parser.add_argument("--reintentos", type=int, default=2, help="Reintentos por página")
    parser.add_argument("--salida", type=Path, help="Carpeta del manual. Reutilízala para reanudar")
    parser.add_argument("--conservar-tramos", action="store_true", help="Guarda también las capturas originales")
    parser.add_argument("--ocr", action="store_true", help="Agrega OCR y verifica el PDF de salida")
    parser.add_argument("--ocr-idiomas", default="spa+eng", help="Idiomas instalados de Tesseract, separados por +")
    parser.add_argument("--ocr-trabajos", type=int, default=4, help="Cantidad de procesos de OCR en paralelo")
    parser.add_argument("--ocr-dpi", type=int, default=96, help="Resolución mínima de análisis del OCR en DPI")
    parser.add_argument("--verificar-ocr", action="append", default=[], metavar="TEXTO",
                        help="Comprueba un término en el texto del PDF. Se puede repetir.")
    parser.add_argument("--auditar-codigos", action="store_true", help="Compara códigos y guarda un informe por página")
    parser.add_argument("--referencia-codigos", type=Path, help="PDF original con texto para contrastar códigos")
    parser.add_argument("--tesseract", type=Path, help="Ruta de tesseract.exe si está fuera de PATH")
    parser.add_argument("--cancelar-archivo", type=Path, help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.desde < 1 or (args.hasta is not None and args.hasta < args.desde) or (args.pagina is not None and args.pagina < 1):
        parser.error("Usa números de página positivos y un rango ascendente.")
    if args.total_paginas is not None:
        if not args.completo:
            parser.error("Usa --total-paginas con --completo.")
        if args.total_paginas < (args.hasta or args.desde):
            parser.error("El total de páginas debe ser positivo y cubrir todo el rango indicado.")
    if not math.isfinite(args.espera) or args.espera < 0 or args.reintentos < 0:
        parser.error("La espera y los reintentos deben ser números no negativos.")
    if not 180 <= args.paso <= 440:
        parser.error("Usa un paso entre 180 y 440 píxeles para conservar el solape.")
    if args.pagina is None and args.salida is None:
        parser.error("Indica --salida con una carpeta para este manual.")
    if args.ocr and args.pagina is not None:
        parser.error("Usa --ocr con --completo o --solo-pdf.")
    if args.verificar_ocr and (not args.ocr or any(not term.strip() for term in args.verificar_ocr)):
        parser.error("Usa --verificar-ocr con --ocr y un término de búsqueda.")
    if (args.auditar_codigos or args.referencia_codigos) and not args.ocr:
        parser.error("La auditoría de códigos requiere --ocr.")
    if args.referencia_codigos is not None:
        args.referencia_codigos = args.referencia_codigos.resolve()
        if not args.referencia_codigos.is_file():
            parser.error("No se encontró el PDF de referencia.")
    if args.ocr_trabajos < 1 or args.ocr_dpi < 1 or any(not language for language in args.ocr_idiomas.split("+")):
        parser.error("Usa una resolución y una cantidad de procesos positivas e idiomas separados por +.")
    ocr_env = ocr_environment(args.ocr_idiomas, args.tesseract) if args.ocr else None

    if args.pagina is None:
        try:
            import img2pdf
        except ImportError:
            raise RuntimeError("Instala img2pdf con: py -m pip install img2pdf") from None
        output = args.salida.resolve()
        output.mkdir(parents=True, exist_ok=True)
        manifest = output / "escaneo.json"
        saved = json.loads(manifest.read_text(encoding="utf-8")) if manifest.is_file() else None
    else:
        output = Path(tempfile.mkdtemp(prefix="calibracion-", dir=args.salida or Path.cwd()))
        saved = None

    if args.solo_pdf:
        if saved is None:
            raise RuntimeError("No se encontró un escaneo en la carpeta indicada.")
        finish_pdf(args, output, args.desde, args.hasta or saved["total"], saved["total"], ocr_env)
        return

    windows = adb("shell", "dumpsys", "window").decode(errors="replace")
    if not any(PACKAGE in line for line in windows.splitlines() if "mCurrentFocus=" in line):
        raise RuntimeError("Desbloquea el OnePlus y deja abierto el visor del manual.")

    rotation = adb("shell", "cmd", "window", "user-rotation").decode().split()
    power = adb("shell", "settings", "get", "global", "stay_on_while_plugged_in").decode().strip()
    print(f"Capturas en {output}", flush=True)
    try:
        adb("shell", "settings", "put", "global", "stay_on_while_plugged_in",
            2 if power == "null" else int(power) | 2)
        time.sleep(0.35)
        power_state = adb("shell", "dumpsys", "power").decode(errors="replace")
        if "mStayOn=true" not in power_state:
            raise RuntimeError("Android no confirmó la pantalla encendida. Comprueba la alimentación USB.")
        adb("shell", "cmd", "window", "user-rotation", "lock", 1)
        wait_for(lambda frame: True, "El visor debe capturarse a 3168 × 1440 px.")
        manual_total = args.total_paginas
        if manual_total is None and saved and saved.get("total_manual"):
            manual_total = saved["total"]
        if manual_total is not None:
            total = manual_total
            print(f"Total de páginas indicado: {total}.", flush=True)
        else:
            total = viewer_page_count() or (saved["total"] if saved else args.hasta)
        if args.pagina is not None:
            start = end = args.pagina
        else:
            start, end = args.desde, args.hasta or total
            if total is None:
                raise RuntimeError("No se detectó el total. Escribe el número en «Total de páginas» o usa --total-paginas.")
            if saved is not None and total != saved["total"]:
                raise RuntimeError(f"El total es {total} páginas y la carpeta corresponde a {saved['total']}.")
            if saved is None or (manual_total is not None and not saved.get("total_manual")):
                state = {**(saved or {}), "total": total}
                if manual_total is not None:
                    state["total_manual"] = True
                temp_manifest = manifest.with_suffix(".tmp")
                temp_manifest.write_text(json.dumps(state), encoding="utf-8")
                temp_manifest.replace(manifest)
        if total is not None and end > total:
            raise RuntimeError(f"El manual termina en la página {total}.")

        heights = saved_page_heights(output)
        print(f"Pantalla activa por USB. Páginas {start} a {end}.", flush=True)
        for number in range(start, end + 1):
            check_cancelled(args)
            filename = output / f"pagina-{number:03}.png"
            if usable_capture(filename) is not None:
                print(f"[{number}/{end}] Ya guardada.", flush=True)
                continue
            raw_dir = output if args.pagina is not None else None
            if args.pagina is None and args.conservar_tramos:
                raw_dir = output / f"tramos-{number:03}"
                raw_dir.mkdir(exist_ok=True)
            height_hint = next(iter(heights)) if len(heights) == 1 else None
            page, strips = capture_page(number, args.espera, args.paso, args.reintentos,
                                        raw_dir, output, height_hint)
            heights.add(page.height)
            temp = filename.with_suffix(".tmp")
            page.save(temp, format="PNG")
            if filename.is_file():
                discarded = output / "capturas-incompletas"
                discarded.mkdir(exist_ok=True)
                backup = discarded / filename.name
                if not backup.exists():
                    shutil.copyfile(filename, backup)
            temp.replace(filename)
            print(f"[{number}/{end}] {strips} tramos · {page.width} × {page.height} px", flush=True)
    finally:
        try:
            adb("shell", "cmd", "window", "user-rotation", *rotation)
        finally:
            if power == "null":
                adb("shell", "settings", "delete", "global", "stay_on_while_plugged_in")
            else:
                adb("shell", "settings", "put", "global", "stay_on_while_plugged_in", power)

    if args.completo:
        finish_pdf(args, output, start, end, total, ocr_env)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        raise SystemExit("Escaneo interrumpido. Las páginas guardadas permiten reanudar el lote.") from None
    except (RuntimeError, OSError, ElementTree.ParseError) as error:
        raise SystemExit(str(error)) from None
