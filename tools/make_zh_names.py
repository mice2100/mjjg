#!/usr/bin/env python3
"""Draws the Chinese dish names for the receipt printer (owner, 2026-12).

The Epson's built-in font has no Chinese, so each name in data/zh-names.json is stored as a small
black and white picture in data/zh-bitmaps.json, which worker/services/receipt.js prints under the dish.
Run on a Mac after changing a name (needs Pillow):  python3 tools/make_zh_names.py
"""
import base64
import json
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

DATA = Path(__file__).resolve().parent.parent / 'data'
FONT = ImageFont.truetype('/System/Library/Fonts/STHeiti Medium.ttc', 32)
LEFT, HEIGHT, MAX_WIDTH = 72, 40, 504  # dots: starts below the dish name, after "1x "

out = {}
for name in sorted({d['name'] for d in json.loads((DATA / 'zh-names.json').read_text())}):
    width = (LEFT + int(FONT.getlength(name)) + 8) // 8 * 8
    assert width <= MAX_WIDTH, f'{name} is too long for the paper'
    img = Image.new('L', (width, HEIGHT), 0)
    ImageDraw.Draw(img).text((LEFT, HEIGHT // 2), name, font=FONT, fill=255, anchor='lm')
    bits = img.point(lambda p: 255 if p > 110 else 0).convert('1')  # 1 = black dot
    out[name] = {'w': width, 'h': HEIGHT, 'data': base64.b64encode(bits.tobytes()).decode()}
(DATA / 'zh-bitmaps.json').write_text(json.dumps(out, ensure_ascii=False, indent=0) + '\n')
print(len(out), 'names')
