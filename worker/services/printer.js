// Direct printing on the restaurant's receipt printer. The printer itself asks /api/print/<token> every
// few seconds, so nothing has to reach into the restaurant's network. Two kinds, told apart by what they send:
// Epson TM-T88VI (Server Direct Print, form-encoded POST):
//   printer → ConnectionType=GetRequest                → we answer with the queued slips, or nothing
//   printer → ConnectionType=SetResponse&ResponseFile= → result per slip (printed, out of paper, ...)
// Star TSP143III (CloudPRNT, 2026-12), one slip at a time, drawn as a PNG (raster.js):
//   POST {statusCode, printingInProgress, ...} → {jobReady, mediaTypes, jobToken}
//   GET  ?type=image/png&token=JG-<job>-<try>   → the picture
//   DELETE ?code=200%20OK&token=…                → printed or not
// Settings: sync_state 'printer' {hash, auto_tickets, auto_customer} (only a hash of the token is kept),
// 'printer_seen' {at, kind, problem} and, for the Star, 'printer_page' {job, page, pages} (a dine-in kitchen
// slip and its bar slip are two pictures). Queue: print_jobs (migration 0018).

import { HttpError } from '../lib/http.js';
import { withPayments } from './orders.js';
import { toTicket } from './staffOrders.js';
import { receiptXml, testXml, ticketXml } from './receipt.js';
import { pagePng, xmlToPages } from './raster.js';

const SEEN_EVERY_MS = 60 * 1000; // how often a poll is written down
const ONLINE_MS = 3 * 60 * 1000;
const RESULT_WAIT_MS = 90 * 1000; // no result after this: send the slip again, marked as a possible duplicate
const RETRY_MS = 15 * 1000; // out of paper, cover open: try again
const MAX_LOST = 3;
const EXPIRE_MS = 60 * 60 * 1000; // a printer switched on tomorrow must not print today's slips
const BATCH = 5;
const KEEP_MS = 14 * 24 * 3600 * 1000;

// Problems staff can fix: keep trying. Anything else is tried MAX_LOST times.
const PROBLEMS = { EPTR_REC_EMPTY: 'Out of paper', EPTR_COVER_OPEN: 'Cover open', EPTR_CUTTER: 'Cutter jammed', EPTR_MECHANICAL: 'Printer error',
  EPTR_AUTOMATICAL: 'Cooling down', EX_BADPORT: 'Printer busy', EX_TIMEOUT: 'Printer busy', EX_SPOOLER: 'Printer busy', DeviceNotFound: 'Printer busy', PrintSystemError: 'Printer busy' };
// Star status codes are "<number> <text>": the text is shown.
export const problemText = (code) => (!code ? '' : PROBLEMS[code] || (/^\d{3} ./.test(code) ? code.slice(4) : 'Could not print'));

const iso = (ms) => new Date(ms).toISOString();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const sha = async (s) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));

async function readState(db, key) {
  const row = await db.prepare('SELECT value FROM sync_state WHERE key = ?').bind(key).first();
  try { return row ? JSON.parse(row.value) : null; } catch { return null; }
}
const writeState = (db, key, value, now = Date.now()) => db.prepare(
  'INSERT INTO sync_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
).bind(key, JSON.stringify(value), iso(now)).run();

// ---------- settings (admin site) ----------
/** A new secret address for the printer; the old one stops working. Returned once, never stored. */
export async function newPrinterToken(db) {
  const token = hex(crypto.getRandomValues(new Uint8Array(24)));
  const old = await readState(db, 'printer');
  await writeState(db, 'printer', { auto_tickets: true, auto_customer: true, ...old, hash: await sha(token) });
  await db.prepare('DELETE FROM sync_state WHERE key = ?').bind('printer_seen').run();
  return token;
}

export async function savePrinterSettings(db, body) {
  const old = await readState(db, 'printer');
  if (!old?.hash) throw new HttpError(409, 'No printer is connected');
  const next = { ...old };
  for (const k of ['auto_tickets', 'auto_customer']) if (typeof body[k] === 'boolean') next[k] = body[k];
  await writeState(db, 'printer', next);
}

export async function disconnectPrinter(db) {
  await db.prepare("DELETE FROM sync_state WHERE key IN (?, ?)").bind('printer', 'printer_seen').run();
  await db.prepare("UPDATE print_jobs SET status = 'failed', error = ? WHERE status IN ('queued', 'sent')").bind('Disconnected').run();
}

/** What the staff screens need: is there a printer, is it answering, is something stuck. */
export async function printerStatus(db, now = Date.now()) {
  const { results } = await db.prepare(
    `SELECT key, value, NULL AS n FROM sync_state WHERE key IN ('printer', 'printer_seen')
     UNION ALL SELECT 'waiting', MAX(error), COUNT(*) FROM print_jobs WHERE status IN ('queued', 'sent') AND created_at > ?`
  ).bind(iso(now - EXPIRE_MS)).all();
  const get = (k) => results.find((r) => r.key === k);
  const cfg = JSON.parse(get('printer')?.value || 'null');
  if (!cfg?.hash) return { on: false };
  const last = JSON.parse(get('printer_seen')?.value || 'null'), seen = last?.at || null;
  const waiting = get('waiting');
  return { on: true, online: Boolean(seen) && now - Date.parse(seen) < ONLINE_MS, seen_at: seen, kind: last?.kind || null, waiting: Number(waiting?.n || 0),
    problem: last?.problem || problemText(waiting?.value), auto_tickets: cfg.auto_tickets !== false, auto_customer: cfg.auto_customer !== false };
}

// ---------- queue ----------
const addJob = (db, { kind, orderId = null, ticketId = null, key = null, now = Date.now() }) => db.prepare(
  'INSERT OR IGNORE INTO print_jobs (kind, order_id, ticket_id, dedupe_key, created_at, next_at) VALUES (?, ?, ?, ?, ?, ?)'
).bind(kind, orderId, ticketId, key, iso(now), iso(now)).run();

export async function queuePrint(db, kind, orderId = null) {
  const cfg = await readState(db, 'printer');
  if (!cfg?.hash) throw new HttpError(409, 'No printer is connected');
  if (kind !== 'test') {
    if (!['customer', 'merchant', 'kitchen'].includes(kind)) throw new HttpError(400, 'Unknown receipt');
    const order = await db.prepare('SELECT id FROM orders WHERE id = ?').bind(String(orderId)).first();
    if (!order) throw new HttpError(404, 'Order not found');
  }
  await addJob(db, { kind, orderId });
}

// Automatic slips, for every type of order (owner, 2026-12): a kitchen ticket and the customer's receipt.
// The merchant receipt prints only when staff ask for it. Each has its own switch, on unless turned off.
// A printing problem must never fail the order itself, so errors are only logged.
async function auto(db, order, fn) {
  try {
    const cfg = await readState(db, 'printer');
    if (!cfg?.hash) return;
    await fn((kind, key, ticketId = null) => {
      if (kind === 'kitchen' ? cfg.auto_tickets === false : cfg.auto_customer === false) return null;
      return addJob(db, { kind, orderId: order.id, ticketId, key });
    });
  } catch (err) {
    console.error('Could not queue a print:', err.message);
  }
}

/** After "Send to kitchen": every ticket of this order from the last minutes that has no slip yet, and
 *  the receipt. Changes sent later print no kitchen slip (staff correct the paper by hand),
 *  only a corrected receipt. */
export const autoPrintTickets = (db, order) => auto(db, order, async (add) => {
  const { results } = await db.prepare('SELECT id, kind FROM kitchen_tickets WHERE order_id = ? AND created_at > ? ORDER BY id').bind(order.id, iso(Date.now() - 2 * 60 * 1000)).all();
  for (const t of results) if (t.kind === 'NEW') await add('kitchen', `ticket:${t.id}`, t.id);
  if (results.length) await add('customer', `receipt:${results.at(-1).id}`);
});

/** After "Received" on an online order (it has no tickets): both slips, however often it is tapped. */
export const autoPrintReceived = (db, order) => auto(db, order, async (add) => {
  if (!['Web', 'WooCommerce'].includes(order.source)) return;
  await add('kitchen', `received:${order.id}`);
  await add('customer', `received-receipt:${order.id}`);
});

// ---------- the printer ----------
async function checkToken(db, token) {
  const cfg = await readState(db, 'printer');
  return Boolean(cfg?.hash) && /^[0-9a-f]{48}$/.test(token) && (await sha(token)) === cfg.hash;
}

// Online orders have no kitchen ticket, and staff can print the slips again: the whole order as it is now.
const orderTicket = (o) => ({ kind: 'NEW', voids: [], note: '', created_at: o.created_at,
  items: o.items.map((it) => ({ id: it.id, zh: it.zh, liquor: it.liquor, drink: it.drink, custom: it.custom, qty: it.qty, name: it.name, mods: it.mods.map((m) => m.n), note: it.note, components: it.components })) });

async function slipXml(db, job) {
  const again = job.attempts > 1 && !job.error; // sent before, and the printer never said what happened
  if (job.kind === 'test') return testXml();
  const row = await db.prepare('SELECT * FROM orders WHERE id = ?').bind(job.order_id).first();
  if (!row) return null;
  const [order] = await withPayments(db, [row]);
  if (job.kind !== 'kitchen') return receiptXml(order, job.kind, { again });
  if (job.ticket_id == null) return ticketXml(orderTicket(order), order, { again });
  const ticket = await db.prepare('SELECT * FROM kitchen_tickets WHERE id = ?').bind(job.ticket_id).first();
  return ticket ? ticketXml(toTicket(ticket), order, { again }) : null;
}

// Too old, or sent several times without an answer: stop. (No rows are touched when nothing waits.)
const expireJobs = (db, now) => db.prepare(
    `UPDATE print_jobs SET status = 'failed', error = COALESCE(error, 'No answer')
     WHERE status IN ('queued', 'sent') AND next_at <= ? AND (created_at <= ? OR (error IS NULL AND attempts >= ?))`
  ).bind(iso(now), iso(now - EXPIRE_MS), MAX_LOST).run();

async function nextSlips(db, now) {
  await expireJobs(db, now);
  const { results } = await db.prepare(
    `UPDATE print_jobs SET status = 'sent', attempts = attempts + 1, next_at = ?
     WHERE id IN (SELECT id FROM print_jobs WHERE status IN ('queued', 'sent') AND next_at <= ? ORDER BY id LIMIT ${BATCH}) RETURNING *`
  ).bind(iso(now + RESULT_WAIT_MS), iso(now)).all();
  const slips = [];
  for (const job of results.sort((a, b) => a.id - b.id)) {
    let body = null;
    try { body = await slipXml(db, job); } catch (err) { console.error(`Slip ${job.id}:`, err.message); }
    if (body) {
      slips.push(`<ePOSPrint><Parameter><devid>local_printer</devid><timeout>20000</timeout><printjobid>JG-${job.id}-${job.attempts}</printjobid></Parameter><PrintData>${body}</PrintData></ePOSPrint>`);
      // From here an answer is expected; an earlier problem (out of paper) is over.
      if (job.error) await db.prepare('UPDATE print_jobs SET error = NULL, attempts = 1 WHERE id = ?').bind(job.id).run();
    } else await db.prepare("UPDATE print_jobs SET status = 'failed', error = 'Nothing to print' WHERE id = ?").bind(job.id).run();
  }
  return slips.length ? `<?xml version="1.0" encoding="utf-8"?><PrintRequestInfo Version="2.00">${slips.join('')}</PrintRequestInfo>` : '';
}

/** Result message → [{job, ok, code}] */
export function parseResults(file) {
  return [...String(file || '').matchAll(/<printjobid>\s*JG-(\d+)-\d+\s*<\/printjobid>[\s\S]*?<response\b([^>]*)>/g)].map(([, id, attrs]) => ({
    job: Number(id), ok: /\bsuccess\s*=\s*["'](?:true|1)["']/.test(attrs), code: (/\bcode\s*=\s*["']([\w-]{0,40})["']/.exec(attrs) || [])[1] || 'Unknown',
  }));
}

async function saveResults(db, file, now) {
  for (const r of parseResults(file)) {
    if (r.ok) await db.prepare("UPDATE print_jobs SET status = 'done', error = NULL, done_at = ? WHERE id = ?").bind(iso(now), r.job).run();
    else {
      console.error(`Slip ${r.job} not printed: ${r.code}`);
      const fixable = Boolean(PROBLEMS[r.code]);
      await db.prepare("UPDATE print_jobs SET status = ?, error = ?, next_at = ? WHERE id = ? AND status = 'sent'")
        .bind(fixable ? 'queued' : 'failed', r.code, iso(now + RETRY_MS), r.job).run();
    }
  }
}

// Written down once a minute, or at once when the printer's own problem changes.
async function markSeen(db, kind, problem, now) {
  const seen = await readState(db, 'printer_seen');
  if (!seen?.at || now - Date.parse(seen.at) >= SEEN_EVERY_MS || seen.kind !== kind || (seen.problem || '') !== problem) {
    await writeState(db, 'printer_seen', { at: iso(now), kind, ...(problem ? { problem } : {}) }, now);
    await db.prepare('DELETE FROM print_jobs WHERE created_at < ?').bind(iso(now - KEEP_MS)).run();
  }
}

/** Handles one request of the Epson; returns the XML to answer with ('' = nothing to print). */
export async function printerRequest(db, token, form, now = Date.now()) {
  if (!(await checkToken(db, token))) throw new HttpError(404, 'Not found');
  await markSeen(db, 'epson', '', now);
  const type = form.get('ConnectionType');
  if (type === 'SetResponse') { await saveResults(db, form.get('ResponseFile'), now); return ''; }
  return type === 'GetRequest' ? nextSlips(db, now) : '';
}

// ---------- Star CloudPRNT ----------
const STAR_TYPE = 'image/png';
const jobOf = (token) => Number((/^JG-(\d+)-\d+$/.exec(token || '') || [])[1]) || null;
// "200 OK", "211 Paper low" are fine; 4xx / 5xx are problems.
const starOk = (code) => /^2/.test(String(code || '').trim());

/** The Star's poll: {statusCode, printingInProgress, ...} → {jobReady, mediaTypes, jobToken}. */
export async function starPoll(db, token, body, now = Date.now()) {
  if (!(await checkToken(db, token))) throw new HttpError(404, 'Not found');
  let status = String(body?.statusCode || '200 OK');
  try { status = decodeURIComponent(status).trim(); } catch { /* keep as sent */ }
  await markSeen(db, 'star', starOk(status) ? '' : problemText(status), now);
  await expireJobs(db, now);
  if (body?.printingInProgress || !starOk(status)) return { jobReady: false };
  const job = await db.prepare(
    `UPDATE print_jobs SET status = 'sent', attempts = attempts + 1, next_at = ?
     WHERE id = (SELECT id FROM print_jobs WHERE status IN ('queued', 'sent') AND next_at <= ? ORDER BY id LIMIT 1) RETURNING id, attempts`
  ).bind(iso(now + RESULT_WAIT_MS), iso(now)).first();
  return job ? { jobReady: true, mediaTypes: [STAR_TYPE], jobToken: `JG-${job.id}-${job.attempts}` } : { jobReady: false };
}

/** The Star fetches the slip: PNG bytes, or null (nothing to print: it then reports an error). */
export async function starJob(db, token, query, now = Date.now()) {
  if (!(await checkToken(db, token))) throw new HttpError(404, 'Not found');
  const id = jobOf(query.get('token'));
  const job = await db.prepare(id
    ? "SELECT * FROM print_jobs WHERE id = ? AND status = 'sent'"
    : "SELECT * FROM print_jobs WHERE status = 'sent' AND ? IS NULL ORDER BY next_at DESC LIMIT 1").bind(id).first();
  if (!job) return null;
  let pages = null;
  try { const xml = await slipXml(db, job); pages = xml && xmlToPages(xml); } catch (err) { console.error(`Slip ${job.id}:`, err.message); }
  if (!pages?.length) {
    await db.prepare("UPDATE print_jobs SET status = 'failed', error = 'Nothing to print' WHERE id = ?").bind(job.id).run();
    return null;
  }
  const at = await readState(db, 'printer_page');
  const page = at?.job === job.id ? Math.min(at.page, pages.length - 1) : 0;
  await writeState(db, 'printer_page', { job: job.id, page, pages: pages.length }, now);
  if (job.error) await db.prepare('UPDATE print_jobs SET error = NULL WHERE id = ?').bind(job.id).run();
  return pagePng(pages[page]);
}

/** The Star says how the slip went (DELETE, or GET with "delete"). */
export async function starDone(db, token, query, now = Date.now()) {
  if (!(await checkToken(db, token))) throw new HttpError(404, 'Not found');
  const code = String(query.get('code') || '').trim();
  let id = jobOf(query.get('token'));
  const at = await readState(db, 'printer_page');
  id ??= at?.job ?? null;
  if (!id) return;
  if (!starOk(code)) {
    console.error(`Slip ${id} not printed: ${code}`);
    const fixable = /paper|cover|busy|offline|cutter/i.test(code);
    await db.prepare("UPDATE print_jobs SET status = ?, error = ?, next_at = ? WHERE id = ? AND status = 'sent'")
      .bind(fixable ? 'queued' : 'failed', code.slice(0, 60) || 'Unknown', iso(now + RETRY_MS), id).run();
    return;
  }
  if (at?.job === id && at.page + 1 < at.pages) { // the next picture of the same slip (bar slip), not marked as a duplicate
    await writeState(db, 'printer_page', { ...at, page: at.page + 1 }, now);
    await db.prepare("UPDATE print_jobs SET status = 'queued', attempts = 0, next_at = ? WHERE id = ?").bind(iso(now), id).run();
    return;
  }
  await db.prepare("UPDATE print_jobs SET status = 'done', error = NULL, done_at = ? WHERE id = ?").bind(iso(now), id).run();
  if (at?.job === id) await db.prepare('DELETE FROM sync_state WHERE key = ?').bind('printer_page').run();
}
