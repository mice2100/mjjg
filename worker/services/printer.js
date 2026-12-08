// Direct printing on the restaurant's Epson TM-T88VI (Server Direct Print). The printer itself asks
// POST /api/print/<token> every few seconds, so nothing has to reach into the restaurant's network.
//   printer → ConnectionType=GetRequest                → we answer with the queued slips, or nothing
//   printer → ConnectionType=SetResponse&ResponseFile= → result per slip (printed, out of paper, ...)
// Settings: sync_state 'printer' {hash, auto_tickets, auto_received} (only a hash of the token is kept)
// and 'printer_seen' {at}. Queue: print_jobs (migration 0018).

import { HttpError } from '../lib/http.js';
import { withPayments } from './orders.js';
import { toTicket } from './staffOrders.js';
import { receiptXml, testXml, ticketXml } from './receipt.js';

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
export const problemText = (code) => (code ? PROBLEMS[code] || 'Could not print' : '');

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
  await writeState(db, 'printer', { auto_tickets: true, auto_received: true, ...old, hash: await sha(token) });
  await db.prepare('DELETE FROM sync_state WHERE key = ?').bind('printer_seen').run();
  return token;
}

export async function savePrinterSettings(db, body) {
  const old = await readState(db, 'printer');
  if (!old?.hash) throw new HttpError(409, 'No printer is connected');
  const next = { ...old };
  for (const k of ['auto_tickets', 'auto_received']) if (typeof body[k] === 'boolean') next[k] = body[k];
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
  const seen = JSON.parse(get('printer_seen')?.value || 'null')?.at || null;
  const waiting = get('waiting');
  return { on: true, online: Boolean(seen) && now - Date.parse(seen) < ONLINE_MS, seen_at: seen, waiting: Number(waiting?.n || 0),
    problem: problemText(waiting?.value), auto_tickets: cfg.auto_tickets, auto_received: cfg.auto_received };
}

// ---------- queue ----------
const addJob = (db, { kind, orderId = null, ticketId = null, key = null, now = Date.now() }) => db.prepare(
  'INSERT OR IGNORE INTO print_jobs (kind, order_id, ticket_id, dedupe_key, created_at, next_at) VALUES (?, ?, ?, ?, ?, ?)'
).bind(kind, orderId, ticketId, key, iso(now), iso(now)).run();

export async function queuePrint(db, kind, orderId = null) {
  const cfg = await readState(db, 'printer');
  if (!cfg?.hash) throw new HttpError(409, 'No printer is connected');
  if (kind !== 'test') {
    if (!['customer', 'merchant'].includes(kind)) throw new HttpError(400, 'Unknown receipt');
    const order = await db.prepare('SELECT id FROM orders WHERE id = ?').bind(String(orderId)).first();
    if (!order) throw new HttpError(404, 'Order not found');
  }
  await addJob(db, { kind, orderId });
}

// Automatic slips. A printing problem must never fail the order itself, so errors are only logged.
async function auto(db, setting, fn) {
  try {
    const cfg = await readState(db, 'printer');
    if (cfg?.hash && cfg[setting]) await fn();
  } catch (err) {
    console.error('Could not queue a print:', err.message);
  }
}

/** After "Send to kitchen": every ticket of this order from the last minutes that has no slip yet. */
export const autoPrintTickets = (db, orderId, now = Date.now()) => auto(db, 'auto_tickets', async () => {
  const { results } = await db.prepare('SELECT id FROM kitchen_tickets WHERE order_id = ? AND created_at > ? ORDER BY id').bind(orderId, iso(now - 2 * 60 * 1000)).all();
  for (const t of results) await addJob(db, { kind: 'kitchen', orderId, ticketId: t.id, key: `ticket:${t.id}`, now });
});

/** After "Received" on an online order: one merchant receipt, however often it is tapped. */
export const autoPrintReceived = (db, order) => auto(db, 'auto_received', async () => {
  if (['Web', 'WooCommerce'].includes(order.source)) await addJob(db, { kind: 'merchant', orderId: order.id, key: `received:${order.id}` });
});

// ---------- the printer ----------
async function checkToken(db, token) {
  const cfg = await readState(db, 'printer');
  return Boolean(cfg?.hash) && /^[0-9a-f]{48}$/.test(token) && (await sha(token)) === cfg.hash;
}

async function slipXml(db, job) {
  const again = job.attempts > 1 && !job.error; // sent before, and the printer never said what happened
  if (job.kind === 'test') return testXml();
  const row = await db.prepare('SELECT * FROM orders WHERE id = ?').bind(job.order_id).first();
  if (!row) return null;
  const [order] = await withPayments(db, [row]);
  if (job.kind !== 'kitchen') return receiptXml(order, job.kind, { again });
  const ticket = await db.prepare('SELECT * FROM kitchen_tickets WHERE id = ?').bind(job.ticket_id).first();
  return ticket ? ticketXml(toTicket(ticket), order, { again }) : null;
}

async function nextSlips(db, now) {
  // Too old, or sent several times without an answer: stop. (No rows are touched when nothing waits.)
  await db.prepare(
    `UPDATE print_jobs SET status = 'failed', error = COALESCE(error, 'No answer')
     WHERE status IN ('queued', 'sent') AND next_at <= ? AND (created_at <= ? OR (error IS NULL AND attempts >= ?))`
  ).bind(iso(now), iso(now - EXPIRE_MS), MAX_LOST).run();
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

/** Handles one request of the printer; returns the XML to answer with ('' = nothing to print). */
export async function printerRequest(db, token, form, now = Date.now()) {
  if (!(await checkToken(db, token))) throw new HttpError(404, 'Not found');
  const seen = await readState(db, 'printer_seen');
  if (!seen?.at || now - Date.parse(seen.at) >= SEEN_EVERY_MS) {
    await writeState(db, 'printer_seen', { at: iso(now) }, now);
    await db.prepare('DELETE FROM print_jobs WHERE created_at < ?').bind(iso(now - KEEP_MS)).run();
  }
  const type = form.get('ConnectionType');
  if (type === 'SetResponse') { await saveResults(db, form.get('ResponseFile'), now); return ''; }
  return type === 'GetRequest' ? nextSlips(db, now) : '';
}
