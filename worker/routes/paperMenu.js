// Paper menu: the printed menu as one JPEG per page, uploaded on the admin site (/jadmin/, a PDF
// is turned into page images in the manager's browser) and shown to customers at /menu/.
// Stored in KV (binding PAPER_MENU):
//   pm:meta              {set, count, pages:[{w,h}], updated_at}   the menu customers see
//   pm:<set>:<i>         page i (0-based) of an upload, image/jpeg
// A new upload writes its pages under a new set id, then "publish" switches pm:meta to it and
// deletes the old set, so customers never see a half-uploaded menu.
//
//   GET  /api/paper-menu                    → {set, count, pages, updated_at} or {count:0}
//   GET  /api/paper-menu/<set>/<i>.jpg      → the page (cached for a year: a new upload has a new set id)
//   PUT  /api/admin/paper-menu/<set>/<i>    body: image/jpeg  (admin)
//   POST /api/admin/paper-menu/publish      {set, pages:[{w,h}]} (admin)
//   DELETE /api/admin/paper-menu            take the paper menu down (admin)

import { HttpError, json, readJson } from '../lib/http.js';

const MAX_PAGES = 40;
const MAX_BYTES = 8 * 1024 * 1024; // per page
const SET_RE = /^[a-z0-9]{6,32}$/;

function kv(env) {
  if (!env.PAPER_MENU) throw new HttpError(503, 'Paper menu storage is not configured');
  return env.PAPER_MENU;
}
const pageIndex = (i) => {
  const n = Number(i);
  if (!Number.isInteger(n) || n < 0 || n >= MAX_PAGES) throw new HttpError(400, 'Invalid page number');
  return n;
};
const checkSet = (set) => { if (!SET_RE.test(set || '')) throw new HttpError(400, 'Invalid upload id'); return set; };

export async function getPaperMenu(request, env) {
  const meta = env.PAPER_MENU ? await env.PAPER_MENU.get('pm:meta', 'json') : null;
  return json(meta ? { success: true, ...meta } : { success: true, count: 0, pages: [] }, { headers: { 'Cache-Control': 'no-cache' } });
}

export async function getPaperMenuPage(request, env, { set, i }) {
  const key = `pm:${checkSet(set)}:${pageIndex(i)}`;
  const data = await kv(env).get(key, 'arrayBuffer');
  if (!data) throw new HttpError(404, 'Not found');
  return new Response(data, {
    headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' },
  });
}

export async function putPaperMenuPage(request, env, { set, i }) {
  // image/jpeg is not a "simple" content type, so a cross-site form cannot send this request (CSRF).
  if ((request.headers.get('Content-Type') || '').toLowerCase() !== 'image/jpeg') throw new HttpError(415, 'Send the page as image/jpeg');
  const body = await request.arrayBuffer();
  if (!body.byteLength) throw new HttpError(400, 'Empty page');
  if (body.byteLength > MAX_BYTES) throw new HttpError(413, 'Page image too large (8 MB max)');
  const b = new Uint8Array(body, 0, 3);
  if (b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff) throw new HttpError(400, 'Not a JPEG image');
  await kv(env).put(`pm:${checkSet(set)}:${pageIndex(i)}`, body);
  return json({ success: true });
}

export async function publishPaperMenu(request, env) {
  const body = await readJson(request);
  const set = checkSet(body.set);
  const pages = Array.isArray(body.pages) ? body.pages : [];
  if (!pages.length || pages.length > MAX_PAGES) throw new HttpError(400, `Upload 1 to ${MAX_PAGES} pages`);
  const store = kv(env);
  const sizes = pages.map((p) => ({ w: Math.max(1, Math.round(Number(p.w) || 0)), h: Math.max(1, Math.round(Number(p.h) || 0)) }));
  for (let i = 0; i < pages.length; i++) {
    if (!(await store.get(`pm:${set}:${i}`, 'stream'))) throw new HttpError(409, `Page ${i + 1} did not finish uploading. Try again.`);
  }
  const old = await store.get('pm:meta', 'json');
  const meta = { set, count: pages.length, pages: sizes, updated_at: new Date().toISOString() };
  await store.put('pm:meta', JSON.stringify(meta));
  if (old?.set && old.set !== set) await deleteSet(store, old.set, old.count);
  return json({ success: true, ...meta });
}

export async function deletePaperMenu(request, env) {
  const store = kv(env);
  const old = await store.get('pm:meta', 'json');
  await store.delete('pm:meta');
  if (old?.set) await deleteSet(store, old.set, old.count);
  return json({ success: true, count: 0, pages: [] });
}

async function deleteSet(store, set, count) {
  await Promise.all(Array.from({ length: Math.min(count || MAX_PAGES, MAX_PAGES) }, (_, i) => store.delete(`pm:${set}:${i}`)));
}
