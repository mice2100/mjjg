import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { addPayment, createStaffOrder, updateStaffOrder } from './staffOrders.js';
import { toStaffOrder } from './orders.js';
import { receiptXml, ticketXml } from './receipt.js';

function makeDb() {
  const d = new DatabaseSync(':memory:'), dir = new URL('../../migrations/', import.meta.url);
  for (const f of readdirSync(dir).sort()) d.exec(readFileSync(new URL(f, dir), 'utf8'));
  const st = (q, a = []) => ({ bind: (...b) => st(q, b), first: async () => d.prepare(q).get(...a) ?? null, all: async () => ({ results: d.prepare(q).all(...a) }), run: async () => d.prepare(q).run(...a) });
  return { prepare: (q) => st(q), batch: async (l) => { const out = []; for (const x of l) out.push(await x.all()); return out; } };
}
const body = (extra) => ({ source: 'Skip', skip_no: '#ab12', delivery_type: 'delivery', lines: [{ uid: 'a', id: 1, qty: 2, mods: [] }], send: true, ...extra });
const paper = (xml) => [...xml.matchAll(/<text>([^<]*)<\/text>/g)].map((m) => m[1]).join('').replace(/&#10;/g, '\n').split('\n');

test('a Skip order: its own number, picked up by the courier, already paid, no fee', async () => {
  const db = makeDb(), o = toStaffOrder(await createStaffOrder(db, body()));
  assert.deepEqual([o.source, o.skip_no, o.delivery_type, o.payment_status, o.delivery_fee, o.balance, o.status], ['Skip', 'AB12', 'pickup', 'paid', 0, 0, 'pending']);
  await assert.rejects(addPayment(db, o.id, { method: 'cash', amount: 5 }), /paid online/);
  await assert.rejects(createStaffOrder(db, body({ skip_no: 'AB12' })), /already entered/);
  await assert.rejects(createStaffOrder(db, body({ skip_no: ' ' })), /Enter the Skip order number/);
  const u = toStaffOrder(await updateStaffOrder(db, o.id, { ...body({ skip_no: 'AB13' }), lines: [{ uid: 'a', id: 1, qty: 3, mods: [] }] }));
  assert.deepEqual([u.skip_no, u.items[0].qty, u.delivery_type, u.balance], ['AB13', 3, 'pickup', 0]);
  const keep = toStaffOrder(await updateStaffOrder(db, o.id, { send: true }));
  assert.equal(keep.skip_no, 'AB13');
});

test('other POS orders are not Skip orders and stay unpaid', async () => {
  const db = makeDb(), o = toStaffOrder(await createStaffOrder(db, { source: 'Phone', skip_no: 'X1', delivery_type: 'pickup', customer_name: 'Pat', lines: body().lines }));
  assert.deepEqual([o.source, o.skip_no, o.payment_status], ['Phone', '', 'in_store']);
  const u = toStaffOrder(await updateStaffOrder(db, o.id, { skip_no: 'X1' }));
  assert.deepEqual([u.source, u.skip_no], ['Phone', '']);
});

test('Skip slips: the Skip number, and no prices for the customer', async () => {
  const o = toStaffOrder(await createStaffOrder(makeDb(), body()));
  const k = paper(ticketXml({ note: '', created_at: o.created_at, items: o.items.map((i) => ({ ...i, mods: [] })) }, o));
  const c = paper(receiptXml(o, 'customer')), m = paper(receiptXml(o, 'merchant'));
  assert.ok([k, c, m].every((l) => l.some((x) => x.startsWith('Skip Order - AB12'))));
  assert.ok(![...k, ...c].some((l) => l.includes('$')) && c.includes('2x Egg Roll') && c.includes('PAID ON SKIP'));
  assert.ok(m.some((l) => /^TOTAL +\$/.test(l)) && m.includes('PAID ON SKIP'));
});
