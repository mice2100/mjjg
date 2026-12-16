#!/usr/bin/env python3
"""Draws the letters for slips printed as pictures (Star TSP143III over CloudPRNT, 2026-12).

The Star prints pictures only, so worker/services/raster.js draws each slip itself with these letters.
Two sizes match the Epson's fonts at the Star's 203 dpi: "a" (Epson font A, 42 a line) and "b" (font B,
56 a line), each regular and bold. Writes data/slip-font.json: {a: {w, h, regular: {char: base64}, bold}, b}.
Each letter is h rows of whole bytes, 1 = black dot. Run on a Mac (needs Pillow):  python3 tools/make_slip_font.py
"""
import base64
import json
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

DATA = Path(__file__).resolve().parent.parent / 'data'
MENLO = '/System/Library/Fonts/Menlo.ttc'
SIZES = {'a': (13, 27, 21), 'b': (10, 19, 16)}  # cell width, cell height, font size
CHARS = ''.join(chr(c) for c in range(0x20, 0x7f))


def glyph(ch, font, w, h):
    img = Image.new('L', (w, h), 0)
    ascent, descent = font.getmetrics()
    base = h - max(2, (h - ascent - descent) // 2 + descent)  # baseline, descenders fit in the cell
    ImageDraw.Draw(img).text((w / 2, base), ch, font=font, fill=255, anchor='ms')
    bits = img.point(lambda p: 255 if p > 100 else 0).convert('1')
    return base64.b64encode(bits.tobytes()).decode()


out = {}
for name, (w, h, size) in SIZES.items():
    out[name] = {'w': w, 'h': h}
    for style, index in (('regular', 0), ('bold', 1)):
        font = ImageFont.truetype(MENLO, size, index=index)
        out[name][style] = {c: glyph(c, font, w, h) for c in CHARS}
(DATA / 'slip-font.json').write_text(json.dumps(out, separators=(',', ':')) + '\n')
print('ok', {k: (v['w'], v['h']) for k, v in out.items()})
