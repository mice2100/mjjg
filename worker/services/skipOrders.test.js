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
const body = (extra) => ({ source: 'Skip', skip_no: '#48213', cutlery: 2, chopsticks: 3, delivery_type: 'delivery', lines: [{ uid: 'a', id: 1, qty: 2, mods: [] }], send: true, ...extra });
const paper = (xml) => [...xml.matchAll(/<text>([^<]*)<\/text>/g)].map((m) => m[1]).join('').replace(/&#10;/g, '\n').split('\n');

test('a Skip order: its own number, picked up by the courier, already paid, no fee', async () => {
  const db = makeDb(), o = toStaffOrder(await createStaffOrder(db, body()));
  assert.deepEqual([o.source, o.skip_no, o.delivery_type, o.payment_status, o.delivery_fee, o.balance, o.status], ['Skip', '48213', 'pickup', 'paid', 0, 0, 'pending']);
  await assert.rejects(addPayment(db, o.id, { method: 'cash', amount: 5 }), /paid online/);
  await assert.rejects(createStaffOrder(db, body({ skip_no: '48213' })), /already entered/);
  await assert.rejects(createStaffOrder(db, body({ skip_no: ' ' })), /Enter the Skip order number/);
  for (const bad of ['4821', '482135', 'AB123']) await assert.rejects(createStaffOrder(db, body({ skip_no: bad })), /5 digits/);
  const u = toStaffOrder(await updateStaffOrder(db, o.id, { ...body({ skip_no: '48214' }), lines: [{ uid: 'a', id: 1, qty: 3, mods: [] }] }));
  assert.deepEqual([u.skip_no, u.items[0].qty, u.delivery_type, u.balance], ['48214', 3, 'pickup', 0]);
  const keep = toStaffOrder(await updateStaffOrder(db, o.id, { send: true }));
  assert.equal(keep.skip_no, '48214');
  assert.deepEqual(keep.utensils.map((x) => [x.name, x.qty]), [['Cutlery', 2], ['Chopsticks', 3]]);
  assert.deepEqual(toStaffOrder(await updateStaffOrder(db, o.id, { cutlery: 0 })).utensils.map((x) => x.k), ['chopsticks']);
});

test('a Skip order keeps no customer name or phone', async () => {
  const db = makeDb(), who = { customer_name: 'Pat', customer_phone: '3061111111' };
  const o = await createStaffOrder(db, body(who)), u = await updateStaffOrder(db, o.id, body(who));
  for (const r of [o, u]) assert.deepEqual([r.customer_name || '', r.customer_phone || '', r.customer_id ?? null], ['', '', null]);
  assert.equal(toStaffOrder({ ...o, customer_name: 'Pat' }).customer_name, ''); // typed in before 2026-12-08
});

test('other POS orders are not Skip orders and stay unpaid', async () => {
  const db = makeDb(), o = toStaffOrder(await createStaffOrder(db, { source: 'Phone', skip_no: 'X1', delivery_type: 'pickup', customer_name: 'Pat', lines: body().lines }));
  assert.deepEqual([o.source, o.skip_no, o.payment_status], ['Phone', '', 'in_store']);
  const u = toStaffOrder(await updateStaffOrder(db, o.id, { skip_no: 'X1' }));
  assert.deepEqual([u.source, u.skip_no], ['Phone', '']);
});

test('Skip slips: the Skip number, and no prices for the customer', async () => {
  const o = toStaffOrder(await createStaffOrder(makeDb(), body({ lines: [{ uid: 'd', id: 30, qty: 1 }, ...body().lines] })));
  const k = paper(ticketXml({ note: '', created_at: o.created_at, items: o.items.map((i) => ({ ...i, mods: [] })) }, o));
  const c = paper(receiptXml(o, 'customer')), m = paper(receiptXml(o, 'merchant'));
  assert.ok([k, c, m].every((l) => l.some((x) => x.startsWith('Skip Order - 48213')) && !l.some((x) => x.includes('PICK UP'))));
  assert.ok(![...k, ...c].some((l) => l.includes('$')) && c.includes('2x Egg Roll') && c.includes('PAID ON SKIP'));
  for (const l of [k, c, m]) {
    const at = ['2x ', '1x Coke', '2x Cutlery', '3x Chopsticks'].map((x) => l.findIndex((y) => y.startsWith(x)));
    assert.ok(at.every((n, i) => n >= 0 && (!i || n > at[i - 1])), at.join());
  }
  assert.ok(m.some((l) => /^TOTAL +\$/.test(l)) && m.includes('PAID ON SKIP'));
});

test('dine-in kitchen slip: the large type and table line is centred, white on black', async () => {
  const o = toStaffOrder(await createStaffOrder(makeDb(), { delivery_type: 'dinein', table_id: 'W1', lines: body().lines, send: true }));
  const xml = ticketXml({ note: '', created_at: o.created_at, items: [] }, o);
  const before = xml.slice(0, xml.lastIndexOf('DINE-IN - TABLE W1'));
  assert.match(before.slice(before.lastIndexOf('reverse=')), /^reverse="true"/);
  assert.match(before.slice(before.lastIndexOf('align=')), /^align="center"/);
});
