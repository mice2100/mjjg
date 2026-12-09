#!/usr/bin/env python3
"""Draws the Chinese dish names for the kitchen slip (owner, 2026-12).

The Epson's built-in font has no Chinese, so each name in data/zh-names.json is stored as a black and
white picture in data/zh-bitmaps.json, with the digits, "x" and the GF tag that stand before it on the
same line (a picture cannot share a line with text). worker/services/receipt.js joins them (zhDish).
Run on a Mac after changing a name (needs Pillow):  python3 tools/make_zh_names.py
"""
import base64
import json
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

DATA = Path(__file__).resolve().parent.parent / 'data'
ZH = ImageFont.truetype('/System/Library/Fonts/STHeiti Medium.ttc', 30)
LATIN = ImageFont.truetype('/System/Library/Fonts/Menlo.ttc', 28, index=1)  # bold, close to the printer's large type
HEIGHT = 34  # dots, like the large type; widths are whole bytes


def draw(text, font, width, black=False):
    img = Image.new('L', (width, HEIGHT), 0)
    pen = ImageDraw.Draw(img)
    if black:  # white on black, with a gap after it
        pen.rectangle((0, 1, width - 9, HEIGHT - 2), fill=255)
        pen.text(((width - 8) // 2, 27), text, font=font, fill=0, anchor='ms')
    else:
        pen.text((0, HEIGHT // 2) if font is ZH else (0, 27), text, font=font, fill=255, anchor='lm' if font is ZH else 'ls')
    bits = img.point(lambda p: 255 if p > 110 else 0).convert('1')  # 1 = black dot
    return {'w': width, 'data': base64.b64encode(bits.tobytes()).decode()}


out = {c: draw(c, LATIN, 24 if c == ' ' else 16) for c in '0123456789x '}
out['GF'] = draw('GF', LATIN, 56, black=True)
names = {d['name'] for d in json.loads((DATA / 'zh-names.json').read_text())}
for name in sorted(names):
    out[name] = draw(name, ZH, (int(ZH.getlength(name)) + 7) // 8 * 8)
(DATA / 'zh-bitmaps.json').write_text(json.dumps(out, ensure_ascii=False, indent=0) + '\n')
print(len(names), 'names, widest', max(out[n]['w'] for n in names), 'dots')
