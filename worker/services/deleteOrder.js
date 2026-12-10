// Deleting an order for good (managers only, /jadmin/ → Orders; owner, 2026-12).
// Removes the order and everything that points at it: payments, kitchen tickets, print jobs and a
// coupon use. The customer's stats are recomputed. The id is remembered in D1 sync_state
// 'deleted_orders' (last 500) so other screens drop it on their next poll and a WordPress
// re-sync never brings it back. Cancelling (kept, greyed) is still the normal way; this is for
// test orders and mistakes.

import { HttpError } from '../lib/http.js';
import { nowIso } from '../lib/util.js';
import { refreshCustomerStats } from './customers.js';

const KEY = 'deleted_orders';
const KEEP = 500;

async function readDeleted(db) {
  const row = await db.prepare('SELECT value FROM sync_state WHERE key = ?').bind(KEY).first();
  try {
    const list = row ? JSON.parse(row.value) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/** Order ids deleted after `since` (ISO), for the staff app's poll. */
export async function deletedSince(db, since) {
  return (await readDeleted(db)).filter((d) => d.at >= since).map((d) => d.id);
}

/** Was this order deleted by a manager? (WooCommerce import skips it.) */
export async function wasDeleted(db, id) {
  return (await readDeleted(db)).some((d) => d.id === id);
}

export async function deleteOrder(db, id) {
  const row = await db.prepare('SELECT id, customer_id FROM orders WHERE id = ?').bind(id).first();
  if (!row) throw new HttpError(404, 'Order not found');
  const at = nowIso();
  const list = [...(await readDeleted(db)).filter((d) => d.id !== id), { id, at }].slice(-KEEP);
  const stmts = [
    ...['coupon_redemptions', 'order_payments', 'kitchen_tickets', 'print_jobs'].map((t) => db.prepare(`DELETE FROM ${t} WHERE order_id = ?`).bind(id)),
    db.prepare('DELETE FROM orders WHERE id = ?').bind(id),
    db
      .prepare('INSERT INTO sync_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
      .bind(KEY, JSON.stringify(list), at),
  ];
  if (row.customer_id) stmts.push(refreshCustomerStats(db, row.customer_id));
  await db.batch(stmts);
  return { id, deleted_at: at };
}
