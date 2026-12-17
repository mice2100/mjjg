import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isDriverNote, viewItem, viewSlot } from './wooView.js';
import { toStaffOrder } from '../services/orders.js';
import { ticketXml } from '../services/receipt.js';
import { isPreOrder, orderSlot } from '../../web/src/lib/slots.js';

const opt = (group, v) => ({ g: 'wc', group, n: `${group}: ${v}`, price_cents: 0 });
const dish = (name, ...mods) => { const v = viewItem({ id: null, code: 'X', name, mods }); return [v.id, v.name, v.mods.map((m) => m.n).join()]; };

test('WordPress dishes are found by name, never by code', () => {
  assert.deepEqual(dish('V4 Beef with Mixed Vegetables'), [84, 'V5 Beef with Mixed Vegetables', '']);
  assert.deepEqual(dish('V5 Chicken with Mixed Vegetables'), [85, 'V4 Chicken with Mixed Vegetables', '']);
  for (const [name, id] of [['N5 Beef Chow Mein', 103], ['N4 Shrimp Chow Mein', 102], ['N3. Chicken Chow Mein (Crispy)', 101], ['N9 Singapore Fried Rice Noodle', 107],
    ['N11 Supreme Soy Sauce & Green Onions Low Mein', 54], ['T7 Beef Flat Rice Noodles', 73], ['N2 Beef Flat Rice Noodles', 100], ['Dinner for Two', 94]]) assert.equal(dish(name)[0], id, name);
  assert.deepEqual(dish('N7 Something New'), [null, 'N7 Something New', '']);
  assert.equal(viewItem({ name: 'N7 Something New', code: 'N7' }).code, ''); // Reorder must not match an old code
});

test('Low Mein or Shanghai: the choice decides, and nothing is guessed without one', () => {
  const N7 = 'N7 Chicken Low Mein or Shanghai Noodel', N6 = 'N6 House Special Low Mien or Shanghai Noodles';
  assert.deepEqual(dish(N7, opt('Noodle Type', 'Low Mein (Soft Skinny Noodles)')), [105, 'N2 Chicken Low Mein', '']);
  assert.deepEqual(dish(N6, opt('Noodle Type', 'Shanghai Noodles (Big Round Noodles)'), opt('Spicy Level', 'Hot')), [124, 'N3 House Special Shanghai Noodles', 'Hot']);
  assert.deepEqual(dish(N7), [null, 'Chicken Low Mein or Shanghai Noodles', '']);
  assert.deepEqual(dish('N9 Singapore Fried Rice Noodle', opt('Spicy Level', 'Mild')), [107, 'N5 Singapore Fried Rice Noodles', 'Mild']);
  assert.deepEqual(dish('C4 Orange Chicken', opt('Sauce', 'No'))[2], 'Sauce: No');
});

test('WordPress times: 12-hour, with the day when it is another one', () => {
  const at = '2026-12-05T20:00:00Z';
  assert.equal(viewSlot('17:00 - 17:30', at), '5:00 – 5:30 PM');
  assert.equal(viewSlot('11:30 - 12:00', at), '11:30 AM – 12:00 PM');
  assert.equal(viewSlot('December 5, 2026 · 17:00 - 17:30', at), '5:00 – 5:30 PM');
  assert.equal(viewSlot('December 9, 2026 · 17:00 - 17:30', at), 'Wed Dec 9 · 5:00 – 5:30 PM');
  assert.equal(viewSlot('Tue, Jan 5 · 17:00 - 17:30', at), 'Tue Jan 5 · 5:00 – 5:30 PM');
  assert.equal(viewSlot('someday · 17:00 - 17:30', at), 'someday · 5:00 – 5:30 PM');
  assert.equal(viewSlot('', at), '');
  assert.deepEqual(orderSlot('January 2, 2027 · 17:00 - 17:30', at), { ymd: '2027-01-02', min: 1020 });
  assert.ok(isPreOrder('December 9, 2026 · 11:00 - 11:30', at));
});

test('the one WordPress note: to the driver only when it is clearly not about food', () => {
  for (const n of ['Side door', 'Please leave on front porch.', 'Hand it to me', 'no number signs, two story white stucco house', 'bring upstairs to front desk']) assert.ok(isDriverNote(n), n);
  for (const n of ['Vegetable fried rice no egg please', 'Sauce on side for chicken balls', 'Leave at door. No onions', 'Nut allergy, side door', '5:30 please']) assert.ok(!isDriverNote(n), n);
});

test('a WordPress delivery on the kitchen slip', () => {
  const row = { id: 'WC-9', source: 'WooCommerce', status: 'pending', delivery_type: 'delivery', created_at: '2026-12-05T20:00:00Z', customer_name: 'Pat', customer_phone: '3065550100',
    delivery_address: '12 Main Street, 12B, MOOSE JAW, SK, S6J 0C5', delivery_time_slot: 'December 6, 2026 · 17:00 - 17:30', customer_notes: 'Side door', total_cents: 0,
    items_json: JSON.stringify([{ id: null, code: 'N7', name: 'N7 Chicken Low Mein or Shanghai Noodel', qty: 1, price_cents: 0 }, { id: null, name: 'Dinner for Two', qty: 1, price_cents: 0, mods: [opt('CKB OR S/S PK', 'Sweet & Sour Pork')] }]) };
  const paper = (r) => {
    const o = toStaffOrder(r);
    const x = ticketXml({ note: '', created_at: o.created_at, items: o.items.map((i) => ({ ...i, mods: i.mods.map((m) => m.n) })) }, o);
    return [...x.matchAll(/<text>([^<]*)<\/text>/g)].map((m) => m[1]).join('').replace(/&#10;/g, '\n').split('\n');
  };
  const t = paper(row);
  for (const l of ['12 Main Street, 12B', 'Note: Side door', ' PRE-ORDER ', 'Deliver:', 'Sun Dec 6', '5:00 - 5:30 PM', '1x CK LM or SH', '1x DIN 2', '  - S/S PK']) assert.ok(t.includes(l), `${l}\n${t.join('\n')}`);
  assert.equal(paper({ ...row, customer_notes: 'No egg' }).filter((l) => l === '** No egg **').length, 2);
});

test('the WordPress delivery fee is shown with its tax, the total stays', () => {
  const money = (fee, tax) => { const o = toStaffOrder({ id: 'WC-9', source: 'WooCommerce', delivery_type: 'delivery', created_at: '2026-12-05T20:00:00Z', items_json: '[]', delivery_fee_cents: fee, tax_cents: tax, total_cents: 7913 }); return [o.delivery_fee, o.tax, o.total]; };
  assert.deepEqual(money(631, 752), [7, 6.83, 79.13]);
  assert.deepEqual(money(700, 752), [7, 7.52, 79.13]); // already whole
  assert.deepEqual(money(0, 752), [0, 7.52, 79.13]);
});

test('the kitchen slip always shows the choice, or asks for it', () => {
  const slip = (name, ...mods) => {
    const o = toStaffOrder({ id: 'WC-9', source: 'WooCommerce', status: 'pending', delivery_type: 'pickup', created_at: '2026-12-05T20:00:00Z', delivery_time_slot: '17:00 - 17:30', total_cents: 0,
      items_json: JSON.stringify([{ id: null, name, qty: 1, price_cents: 0, mods }]) });
    return ticketXml({ note: '', created_at: o.created_at, items: o.items.map((i) => ({ ...i, mods: i.mods.map((m) => m.n) })) }, o);
  };
  const N7 = 'N7 Chicken Low Mein or Shanghai Noodel', pick = (v) => opt('CKB OR S/S PK', v);
  assert.match(slip(N7, opt('Noodle Type', 'Low Mein (Soft Skinny Noodles)')), />CK LM</);
  assert.match(slip(N7, opt('Noodle Type', 'Shanghai Noodles (Big Round Noodles)')), />CK SH</);
  assert.match(slip(N7), /\?\? ASK: LM or SH/);
  for (const d of ['Dinner for Two', 'Dinner for Four']) {
    assert.match(slip(d, pick('Chicken Balls')), /- CKB</);
    assert.match(slip(d, pick('Sweet & Sour Pork')), /- S\/S PK</);
    assert.ok(!slip(d, pick('Chicken Balls')).includes('ASK') && slip(d).includes('?? ASK: CKB or S/S PK'));
  }
});
