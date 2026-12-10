// Deleting an order for good (managers, /jadmin/).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { deleteOrder, deletedSince, wasDeleted } from './deleteOrder.js';
import { addPayment, createStaffOrder } from './staffOrders.js';

function makeDb() {
  const d = new DatabaseSync(':memory:'), dir = new URL('../../migrations/', import.meta.url);
  for (const f of readdirSync(dir).sort()) d.exec(readFileSync(new URL(f, dir), 'utf8'));
  const st = (q, a = []) => ({ bind: (...b) => st(q, b), first: async () => d.prepare(q).get(...a) ?? null, all: async () => ({ results: d.prepare(q).all(...a) }), run: async () => d.prepare(q).run(...a) });
  return { d, prepare: (q) => st(q), batch: async (l) => { const out = []; for (const x of l) out.push(await x.all()); return out; } };
}

test('an order and everything that points at it are removed; the customer stats follow', async () => {
  const db = makeDb();
  const keep = await createStaffOrder(db, { delivery_type: 'pickup', customer_name: 'Test', customer_phone: '3065550100', lines: [{ uid: 'a', id: 15, qty: 1 }], send: true });
  const o = await createStaffOrder(db, { delivery_type: 'pickup', customer_name: 'Test', customer_phone: '3065550100', lines: [{ uid: 'a', id: 15, qty: 2 }], send: true });
  await addPayment(db, o.id, { method: 'cash', amount: 10 });
  const before = new Date(Date.now() - 1000).toISOString();
  await deleteOrder(db, o.id);
  const count = (t, col = 'order_id') => db.d.prepare(`SELECT COUNT(*) n FROM ${t} WHERE ${col} = ?`).get(o.id).n;
  assert.deepEqual(['orders', 'order_payments', 'kitchen_tickets'].map((t) => count(t, t === 'orders' ? 'id' : 'order_id')), [0, 0, 0]);
  assert.equal(db.d.prepare('SELECT COUNT(*) n FROM orders WHERE id = ?').get(keep.id).n, 1);
  assert.deepEqual(await deletedSince(db, before), [o.id]);
  assert.ok(await wasDeleted(db, o.id));
  const c = db.d.prepare('SELECT order_count FROM customers WHERE phone = ?').get('3065550100');
  assert.equal(c.order_count, 1);
  await assert.rejects(deleteOrder(db, o.id), /not found/);
});
