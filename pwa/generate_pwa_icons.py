"""Generate PWA icons from the app's visual identity (matches public/icon.svg).

Usage: python pwa/generate_pwa_icons.py
Outputs pwa-192x192.png, pwa-512x512.png, pwa-maskable-512x512.png into public/.
"""
from PIL import Image, ImageDraw
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'public')

BG_TOP = (79, 124, 255)
BG_BOTTOM = (124, 92, 255)
WHITE = (255, 255, 255, 255)

# 与 public/icon.svg 一致的 512 坐标系
LINES = [((256, 256), (360, 168)), ((256, 256), (392, 256)),
         ((256, 256), (360, 344)), ((256, 256), (152, 256))]
NODES = [(256, 256, 38), (152, 256, 22), (360, 168, 22),
         (392, 256, 22), (360, 344, 22)]


def gradient(size):
    img = Image.new('RGBA', (size, size))
    px = img.load()
    for y in range(size):
        t = y / (size - 1)
        color = tuple(round(BG_TOP[i] + (BG_BOTTOM[i] - BG_TOP[i]) * t) for i in range(3)) + (255,)
        for x in range(size):
            px[x, y] = color
    return img


def draw_network(img, content_scale=1.0):
    size = img.size[0]
    s = size / 512 * content_scale
    d = ImageDraw.Draw(img)

    def sp(x, y):
        return (size / 2 + (x - 256) * s, size / 2 + (y - 256) * s)

    width = max(1, round(16 * s))
    for a, b in LINES:
        d.line([sp(*a), sp(*b)], fill=WHITE, width=width)
        for point in (a, b):
            x, y = sp(*point)
            d.ellipse([x - width / 2, y - width / 2, x + width / 2, y + width / 2], fill=WHITE)
    for cx, cy, r in NODES:
        x, y = sp(cx, cy)
        rr = r * s
        d.ellipse([x - rr, y - rr, x + rr, y + rr], fill=WHITE)
    return img


def rounded(img, ratio=116 / 512):
    size = img.size[0]
    mask = Image.new('L', (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        [0, 0, size - 1, size - 1], radius=round(size * ratio), fill=255)
    img.putalpha(mask)
    return img


def build(size, radius=True, content_scale=1.0):
    img = draw_network(gradient(size), content_scale)
    return rounded(img) if radius else img


if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    build(192).save(os.path.join(OUT, 'pwa-192x192.png'), optimize=True)
    build(512).save(os.path.join(OUT, 'pwa-512x512.png'), optimize=True)
    # maskable：满幅背景，图形收进安全区（约 72%）
    build(512, radius=False, content_scale=0.72).save(
        os.path.join(OUT, 'pwa-maskable-512x512.png'), optimize=True)
    print('PWA icons generated in', OUT)
