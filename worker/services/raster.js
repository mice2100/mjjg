// Slips as pictures, for the Star TSP143III (CloudPRNT, 2026-12): that printer prints pictures only, so
// the ePOS-Print XML made by receipt.js for the Epson is drawn here, dot by dot, and sent as PNG.
// Only the XML that receipt.js writes is understood. The Star has 576 dots across 72 mm (203 dpi) and the
// Epson 512 at 180 dpi, so everything is 9/8 larger: the letters (data/slip-font.json, made by
// tools/make_slip_font.py) are 13 x 27 for font A (42 a line, like the Epson) and 10 x 19 for font B.

import font from '../../data/slip-font.json' with { type: 'json' };

export const PAPER_DOTS = 576;
const COLS = 42;
const CONTENT = COLS * font.a.w; // 546
const LEFT = 8; // font B lines are 560 dots: 8 + 560 stays on the paper
const SCALE = 9 / 8; // Epson dots → Star dots
const LINE = Math.round(30 * SCALE); // the Epson's line spacing (1/6 inch)
const EPSON = { a: 12, b: 9, cols: 42 * 12 }; // the Epson's letter widths and line, in its dots

const glyphs = {};
function glyph(size, bold, ch) {
  const key = size + (bold ? 'B' : 'R') + ch;
  if (!glyphs[key]) {
    const f = font[size], data = (f[bold ? 'bold' : 'regular'][ch] || f[bold ? 'bold' : 'regular']['?']);
    glyphs[key] = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  }
  return glyphs[key];
}

class Page {
  constructor() { this.rows = []; }
  row(y) { while (this.rows.length <= y) this.rows.push(new Uint8Array(PAPER_DOTS)); return this.rows[y]; }
  set(x, y, black) { if (x >= 0 && x < PAPER_DOTS && y >= 0) this.row(y)[x] = black ? 1 : 0; }
  grow(y) { if (y > 0) this.row(y - 1); }
}

const unescape = (s) => s.replace(/&#10;/g, '\n').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
const attrs = (s) => Object.fromEntries([...s.matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));

/** ePOS-Print XML (receipt.js) → pages, one per cut; each page is rows of 576 dots (1 = black). */
export function xmlToPages(xml) {
  const pages = [];
  let page = new Page(), y = 0, cx = 0, ex = null, segs = [], align = 'left';
  const st = { font: 'a', w: 1, h: 1, em: false, rev: false, align: 'left' };

  const flush = () => {
    const tall = segs.reduce((m, s) => Math.max(m, font[s.font].h * s.h), 0);
    if (segs.length) {
      const width = segs.reduce((m, s) => Math.max(m, s.x + s.text.length * font[s.font].w * s.w), 0);
      const off = LEFT + (align === 'center' ? Math.max(0, Math.floor((CONTENT - width) / 2)) : align === 'right' ? Math.max(0, CONTENT - width) : 0);
      for (const s of segs) draw(s, off, y + tall - font[s.font].h * s.h);
    }
    y += Math.max(LINE, tall + 4);
    page.grow(y);
    segs = []; cx = 0; ex = null;
  };
  const draw = (s, off, top) => {
    const f = font[s.font], bytes = f.w + 7 >> 3;
    [...s.text].forEach((ch, i) => {
      const g = glyph(s.font, s.em, ch), left = off + s.x + i * f.w * s.w;
      for (let gy = 0; gy < f.h * s.h; gy++) {
        for (let gx = 0; gx < f.w * s.w; gx++) {
          const sx = Math.floor(gx / s.w), sy = Math.floor(gy / s.h);
          const on = (g[sy * bytes + (sx >> 3)] >> (7 - (sx & 7))) & 1;
          page.set(left + gx, top + gy, s.rev ? !on : on);
        }
      }
    });
  };
  const image = (a, data) => {
    if (segs.length) flush();
    const w = Number(a.width), h = Number(a.height), bits = Uint8Array.from(atob(data.trim()), (c) => c.charCodeAt(0));
    const W = Math.round(w * SCALE), H = Math.round(h * SCALE);
    for (let yy = 0; yy < H; yy++) {
      const sy = Math.min(h - 1, Math.floor(yy / SCALE));
      for (let xx = 0; xx < W; xx++) {
        const sx = Math.min(w - 1, Math.floor(xx / SCALE));
        if ((bits[sy * (w >> 3) + (sx >> 3)] >> (7 - (sx & 7))) & 1) page.set(LEFT + xx, y + yy, 1);
      }
    }
    y += H; page.grow(y);
  };
  const cut = () => {
    if (segs.length) flush();
    if (page.rows.length) pages.push(page);
    page = new Page(); y = 0;
  };

  const body = xml.replace(/^[\s\S]*?<epos-print[^>]*>/, '').replace(/<\/epos-print>[\s\S]*$/, '');
  for (const m of body.matchAll(/<(text|feed|cut|image)\b([^>]*?)(\/>|>([\s\S]*?)<\/\1>)/g)) {
    const [, tag, rawAttrs, close, inner] = m, a = attrs(rawAttrs);
    if (tag === 'image') { image(a, inner || ''); continue; }
    if (tag === 'cut') { cut(); continue; }
    if (tag === 'feed') {
      if (segs.length) flush();
      y += a.unit ? Math.round(Number(a.unit) * SCALE) : LINE * Number(a.line || 1);
      page.grow(y);
      continue;
    }
    if (close === '/>') { // a style change
      if (a.font) st.font = a.font === 'font_b' ? 'b' : 'a';
      if (a.width) st.w = Number(a.width);
      if (a.height) st.h = Number(a.height);
      if (a.em) st.em = a.em === 'true';
      if (a.reverse) st.rev = a.reverse === 'true';
      if (a.align) st.align = a.align;
      if (a.x) ex = Number(a.x);
      continue;
    }
    for (const [i, part] of unescape(inner || '').split('\n').entries()) {
      if (i) flush();
      if (!part) continue;
      if (!segs.length) align = st.align;
      const w = font[st.font].w * st.w;
      if (ex != null) { // receipt.js puts text at the right edge this way; keep it there
        cx = ex + part.length * EPSON[st.font] * st.w >= EPSON.cols ? CONTENT - part.length * w : Math.round(ex * SCALE);
        ex = null;
      }
      segs.push({ text: part, x: cx, font: st.font, w: st.w, h: st.h, em: st.em, rev: st.rev });
      cx += part.length * w;
    }
  }
  cut();
  return pages;
}

// ---------- PNG (8-bit grey) ----------
const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (bytes) => { let c = 0xffffffff; for (const b of bytes) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const out = new Uint8Array(12 + data.length), view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
async function deflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** One page → PNG bytes (black on white, 576 dots wide). */
export async function pagePng(page) {
  const h = Math.max(1, page.rows.length), raw = new Uint8Array(h * (PAPER_DOTS + 1));
  for (let y = 0; y < h; y++) {
    const row = page.rows[y], at = y * (PAPER_DOTS + 1);
    for (let x = 0; x < PAPER_DOTS; x++) raw[at + 1 + x] = row?.[x] ? 0 : 255;
  }
  const head = new Uint8Array(13), view = new DataView(head.buffer);
  view.setUint32(0, PAPER_DOTS); view.setUint32(4, h); head.set([8, 0, 0, 0, 0], 8);
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', await deflate(raw)), chunk('IEND', new Uint8Array())];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
