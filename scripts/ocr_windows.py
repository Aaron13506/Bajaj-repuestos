import io
import json
import os
from pathlib import Path
import shutil
import subprocess


def add_word(layer, word, sx, sy):
    text = word["text"].strip()
    if not text or word["w"] <= 0 or word["h"] <= 0:
        return
    layer.set_font("Arial", size=word["h"] * sy)
    layer.set_stretching(100)
    width = layer.get_string_width(text)
    if width <= 0:
        return
    layer.set_stretching(100 * word["w"] * sx / width)
    layer.text(word["x"] * sx, (word["y"] + 0.84 * word["h"]) * sy, text + " ")


def apply_windows_ocr(source, destination, start, end, languages, env):
    if os.name != "nt" or not set(languages.split("+")) <= {"spa", "eng"}:
        return 0
    powershell = shutil.which("powershell.exe")
    font = Path(env.get("WINDIR", "C:/Windows")) / "Fonts" / "arial.ttf"
    if not powershell or not font.is_file():
        return 0

    from fpdf import FPDF
    from fpdf.enums import TextMode
    import pikepdf

    readings = destination.with_suffix(".jsonl")
    reader = Path(__file__).with_name("leer-ocr-windows.ps1")
    command = [powershell, "-NoProfile", "-NonInteractive", "-File", str(reader),
               "-Carpeta", str(source.parent), "-Desde", str(start), "-Hasta", str(end),
               "-Salida", str(readings), "-Idiomas", languages]
    print("Aplicando OCR de Windows a las capturas.", flush=True)
    try:
        completed = subprocess.run(command, env=env, capture_output=True, text=True,
                                   encoding="utf-8", errors="replace", timeout=max(90, (end - start + 1) * 6),
                                   creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except (OSError, subprocess.TimeoutExpired):
        print("El lector de Windows no está disponible. Se usará Tesseract.", flush=True)
        return 0
    if completed.returncode or not readings.is_file():
        print("El lector de Windows no pudo procesar las capturas. Se usará Tesseract.", flush=True)
        return 0

    pages = [json.loads(line) for line in readings.read_text(encoding="utf-8").splitlines()]
    if [page["page"] for page in pages] != list(range(start, end + 1)):
        print("El lector de Windows no devolvió todas las páginas. Se usará Tesseract.", flush=True)
        return 0

    transferred = []
    layers = FPDF(unit="pt")
    layers.add_font("Arial", fname=str(font))
    with pikepdf.open(source) as document:
        for index, reading in enumerate(pages):
            if not reading["text"].strip() or abs(reading["angle"] or 0) > 2:
                continue
            left, bottom, right, top = map(float, document.pages[index].mediabox)
            width, height = right - left, top - bottom
            sx, sy = width / reading["width"], height / reading["height"]
            layers.add_page(format=(width, height))
            layers.text_mode = TextMode.INVISIBLE
            for line in reading["lines"]:
                for word in line["words"]:
                    add_word(layers, word, sx, sy)
            transferred.append(index)
        if not transferred:
            return 0
        with pikepdf.open(io.BytesIO(layers.output())) as overlays:
            for index, layer in zip(transferred, overlays.pages):
                page = document.pages[index]
                page.add_overlay(layer, pikepdf.Rectangle(*map(float, page.mediabox)))
        document.save(destination)
    print(f"OCR de Windows añadió texto a {len(transferred)} páginas.", flush=True)
    return len(transferred)
