from PIL import Image


VIEWPORT_HEIGHT = 638


def uniform(image):
    return all(low == high for low, high in image.convert("RGB").getextrema())


def usable_capture(path):
    try:
        with Image.open(path) as page:
            if page.height <= VIEWPORT_HEIGHT and uniform(page):
                return None
            return page.size
    except OSError:
        return None
