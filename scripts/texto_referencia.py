from contextlib import closing

import numpy as np

from auditar_codigos import candidates, read_pdf_text


TEXT_OPERATORS = "q Q cm BT ET Tf Tc Tw Tz TL Ts Td TD Tm T* Tj TJ ' \" BMC BDC EMC MP DP"


def thumbnail(document, index, width):
    with closing(document[index]) as page:
        scale = width / page.get_width()
        with closing(page.render(scale=scale, grayscale=True)) as bitmap:
            image = bitmap.to_pil().convert("L")
            if image.width != width:
                image = image.resize((width, image.height))
            return np.array(image)


def similarity(cv2, scan, reference):
    if scan.shape[0] < reference.shape[0]:
        return 0.0, 0
    values = cv2.matchTemplate(scan, reference, cv2.TM_CCOEFF_NORMED)
    _, score, _, (_, top) = cv2.minMaxLoc(values)
    return score, top


def invisible_text(pdf, page):
    import pikepdf

    resources = page.Resources
    if any(obj.get("/Subtype") == "/Form" for obj in resources.get("/XObject", {}).values()):
        return False
    commands = []
    for operands, operator in pikepdf.parse_content_stream(page, TEXT_OPERATORS):
        commands.append((operands, operator))
        if str(operator) == "BT":
            commands.append(([3], pikepdf.Operator("Tr")))
    if not commands:
        return False
    page.Contents = pdf.make_stream(pikepdf.unparse_content_stream(commands))
    page.Resources = pikepdf.Dictionary({key: resources[key] for key in ("/Font", "/Properties") if key in resources})
    return True


def use_reference_text(scanned, reference, prepared, start, total):
    import pikepdf
    import pypdfium2

    try:
        import cv2
    except ImportError:
        print("OpenCV no está disponible para cotejar las imágenes. Se usará OCR.", flush=True)
        return 0

    reference_text = read_pdf_text(reference)
    transferred = {}
    with pypdfium2.PdfDocument(scanned) as capture, pypdfium2.PdfDocument(reference) as original:
        if len(original) == total:
            first = start - 1
        elif len(original) == len(capture):
            first = 0
        else:
            raise RuntimeError("El PDF de referencia debe corresponder al manual o al rango escaneado.")

        images = [thumbnail(original, number, 240) for number in range(len(original))]
        distinct = [number for number, image in enumerate(images) if image.std() > 1]
        with pikepdf.open(scanned) as result, pikepdf.open(reference) as native:
            for index, scan_page in enumerate(result.pages):
                number = first + index
                reference_page = native.pages[number]
                text = reference_text[number]
                if (not text.strip() or number not in distinct or scan_page.obj.get("/Rotate", 0)
                        or reference_page.obj.get("/Rotate", 0)):
                    continue

                scan = thumbnail(capture, index, 240)
                score, _ = similarity(cv2, scan, images[number])
                if score < 0.82 or any(similarity(cv2, scan, images[other])[0] > score - 0.008
                                       for other in distinct if other != number):
                    continue

                scan = thumbnail(capture, index, 840)
                source = thumbnail(original, number, 840)
                _, top_pixels = similarity(cv2, scan, source)
                left, bottom, right, top = map(float, scan_page.mediabox)
                top -= top_pixels * (top - bottom) / scan.shape[0]
                with closing(original[number]) as page:
                    height = (right - left) * page.get_height() / page.get_width()
                if top - height < bottom - 1 or not invisible_text(native, reference_page):
                    continue
                scan_page.add_overlay(reference_page, pikepdf.Rectangle(left, top - height, right, top))
                transferred[index] = candidates(text)
            if transferred:
                result.save(prepared)

    if not transferred:
        return 0

    extracted = read_pdf_text(prepared)
    invalid = [index for index, codes in transferred.items()
               if not extracted[index].strip() or not codes.issubset(candidates(extracted[index]))]
    if invalid:
        checked = prepared.with_name("referencia-comprobada.pdf")
        with pikepdf.open(prepared) as result, pikepdf.open(scanned) as original:
            for index in invalid:
                result.pages[index] = original.pages[index]
            result.save(checked)
        checked.replace(prepared)
    return len(transferred) - len(invalid)
