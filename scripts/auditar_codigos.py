import csv
import re
import subprocess
import sys
import tempfile
from collections import Counter
from contextlib import closing
from pathlib import Path


TOKEN = re.compile(r"(?<![\w-])[A-Z0-9]+(?:-[A-Z0-9]+)*(?![\w-])")
TABLE_ROW = re.compile(r"(?:^|(?<=REMARKS))\s*\d{1,3}[. \t]+\s*([A-Z0-9]+(?:-[A-Z0-9]+)*)\b", re.MULTILINE)


def is_candidate(token):
    compact = token.replace("-", "")
    digits = sum(character.isdigit() for character in compact)
    return 6 <= len(compact) <= 18 and digits >= (7 if compact.isdigit() else 3)


def candidates(text):
    return {token for token in TOKEN.findall(text.upper()) if is_candidate(token)}


def read_pdf_text(path):
    import pypdfium2

    with pypdfium2.PdfDocument(path) as document:
        texts = []
        for page in document:
            with closing(page), closing(page.get_textpage()) as layer:
                texts.append(layer.get_text_bounded())
    return texts


def reference_candidates(reference, start, count, total):
    texts = read_pdf_text(reference)
    if len(texts) == total:
        texts = texts[start - 1:start - 1 + count]
    elif len(texts) != count:
        raise RuntimeError("El PDF de referencia debe corresponder al manual o al rango escaneado.")

    rows = [{token for token in TABLE_ROW.findall(text.upper()) if is_candidate(token)} for text in texts]
    expected = rows if any(rows) else [candidates(text) for text in texts]
    if not any(expected):
        raise RuntimeError("El PDF de referencia no contiene códigos extraíbles.")
    return expected


def second_reading(source, count, languages, jobs, dpi, env):
    with tempfile.TemporaryDirectory(prefix="codigos-", dir=source.parent) as directory:
        sidecar = Path(directory) / "lectura.txt"
        command = [sys.executable, "-m", "ocrmypdf", "-q", "--ocr-engine", "tesseract", "-l", languages, "--jobs", str(jobs),
                   "--oversample", str(dpi), "--rasterizer", "pypdfium", "--output-type", "none",
                   "--sidecar", str(sidecar), str(source), "-"]
        if subprocess.run(command, env=env, check=False).returncode:
            raise RuntimeError("Falló la segunda lectura de códigos. El PDF con OCR se conservó.")
        texts = sidecar.read_text(encoding="utf-8").split("\f")
        if len(texts) == count + 1 and not texts[-1].strip():
            texts.pop()
        if len(texts) != count:
            raise RuntimeError("La segunda lectura no devolvió el mismo número de páginas.")
    return [candidates(text) for text in texts]


def audit_codes(source, searchable, start, total, args, env):
    primary = [candidates(text) for text in read_pdf_text(searchable)]
    if args.referencia_codigos:
        method = "Referencia"
        print("Contrastando los códigos con el PDF de referencia.", flush=True)
        other = reference_candidates(args.referencia_codigos, start, len(primary), total)
    else:
        method = "Dos lecturas"
        dpi = 160 if args.ocr_dpi < 160 else 96
        print(f"Haciendo una segunda lectura con Tesseract a {dpi} DPI para contrastar códigos.", flush=True)
        other = second_reading(source, len(primary), args.ocr_idiomas, args.ocr_trabajos, dpi, env)

    report = source.with_name(f"{source.stem}-codigos.csv")
    temp = report.with_suffix(".tmp")
    totals = Counter()
    with temp.open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.writer(stream, delimiter=";")
        writer.writerow(("Página", "Código", "Estado", "Método"))
        for number, (first, second) in enumerate(zip(primary, other), start=start):
            groups = [(first & second, "Coincide"), (second - first, "Por revisar")]
            if not args.referencia_codigos:
                groups.append((first - second, "Por revisar"))
            for tokens, status in groups:
                for token in sorted(tokens):
                    writer.writerow((number, token, status, method))
                totals[status] += len(tokens)
    temp.replace(report)
    print(f"Códigos ({method}): {totals['Coincide']} coinciden, {totals['Por revisar']} por revisar.", flush=True)
    print(f"Informe de códigos: {report}", flush=True)
