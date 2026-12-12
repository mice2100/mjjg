// Customer feedback (owner, 2026-12-11): after a website order the confirmation page asks
// "How easy was our website to use?" with tap choices (web/src/lib/feedback.js) and an optional comment. Only the customer's own browser can
// send it (the order's public token). One per order; sending again changes it. Managers read it on /jadmin/.
import { HttpError } from '../lib/http.js';
import { cleanText, nowIso } from '../lib/util.js';
import { FEEDBACK_CHOICES, FEEDBACK_RATINGS } from '../../web/src/lib/feedback.js';

export function cleanFeedback(body = {}) {
  const rating = Number(body.rating);
  if (!FEEDBACK_RATINGS.some((r) => r.rating === rating)) throw new HttpError(400, 'Please choose how it went.');
  const picked = Array.isArray(body.choices) ? body.choices : [];
  if (picked.some((c) => !FEEDBACK_CHOICES.includes(c))) throw new HttpError(400, 'Unknown choice.');
  const choices = FEEDBACK_CHOICES.filter((c) => picked.includes(c)); // list order, no repeats
  return { rating, choices, comment: cleanText(body.comment, 1000) || null };
}

export async function saveFeedback(db, orderId, token, body) {
  const f = cleanFeedback(body);
  if (!token) throw new HttpError(404, 'Order not found');
  const order = await db.prepare('SELECT id FROM orders WHERE id = ? AND public_token = ?').bind(String(orderId), String(token)).first();
  if (!order) throw new HttpError(404, 'Order not found');
  const at = nowIso();
  await db
    .prepare(`INSERT INTO feedback (order_id, rating, choices, comment, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT(order_id) DO UPDATE SET rating = excluded.rating, choices = excluded.choices, comment = excluded.comment, updated_at = excluded.updated_at`)
    .bind(order.id, f.rating, JSON.stringify(f.choices), f.comment, at, at)
    .run();
  return f;
}

/** The newest feedback with its order, and the average of the last 90 days. */
export async function listFeedback(db, limit = 200) {
  const { results } = await db
    .prepare(`SELECT f.order_id, f.rating, f.choices, f.comment, f.created_at, o.customer_name, o.delivery_type, o.total_cents
              FROM feedback f LEFT JOIN orders o ON o.id = f.order_id ORDER BY f.created_at DESC LIMIT ?`)
    .bind(limit)
    .all();
  for (const r of results) r.choices = (() => { try { return JSON.parse(r.choices || '[]'); } catch { return []; } })();
  // How often each choice was picked in the last 90 days, most first.
  const since = new Date(Date.now() - 90 * 86400000).toISOString();
  const recent = results.filter((r) => r.created_at >= since);
  const avg = recent.length ? Math.round((recent.reduce((n, r) => n + r.rating, 0) / recent.length) * 10) / 10 : null;
  const counts = FEEDBACK_CHOICES.map((c) => ({ choice: c, count: recent.filter((r) => r.choices.includes(c)).length })).filter((x) => x.count).sort((a, b) => b.count - a.count);
  const ratings = FEEDBACK_RATINGS.map((r) => ({ ...r, count: recent.filter((x) => x.rating === r.rating).length }));
  return { feedback: results, average_90d: avg, count_90d: recent.length, ratings, choices: counts };
}
