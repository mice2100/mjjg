// Free gift promotion: rules (web/src/lib/gift.js), settings, website quote and POS orders.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { activeTiers, giftFor } from '../../web/src/lib/gift.js';
import { cleanGiftPromo, saveGiftPromo } from './giftPromo.js';
import { buildQuote } from './pricing.js';
import { createStaffOrder, updateStaffOrder } from './staffOrders.js';
import { toStaffOrder } from './orders.js';
import { checkoutLines } from './clover.js';

function makeDb() {
  const d = new DatabaseSync(':memory:'), dir = new URL('../../migrations/', import.meta.url);
  for (const f of readdirSync(dir).sort()) d.exec(readFileSync(new URL(f, dir), 'utf8'));
  const st = (q, a = []) => ({ bind: (...b) => st(q, b), first: async () => d.prepare(q).get(...a) ?? null, all: async () => ({ results: d.prepare(q).all(...a) }), run: async () => d.prepare(q).run(...a) });
  return { prepare: (q) => st(q), batch: async (l) => { const out = []; for (const x of l) out.push(await x.all()); return out; } };
}

const EGG_ROLL = 1, SPRING_ROLL = 2, CK_FR = 42, GINGER_BEEF = 15; // $3.50, $5.00, $13.95, $16.95
const PROMO = { on: true, from: '', to: '', tiers: [{ min_cents: 6000, item_id: SPRING_ROLL }, { min_cents: 3000, item_id: EGG_ROLL }] };
const NOON = new Date('2026-12-10T18:00:00Z'); // 12:00 in Moose Jaw

test('the highest tier reached gives its dish; the next one says how much is missing', () => {
  const at = (cents, ctx = {}) => giftFor(PROMO, { deliveryType: 'pickup', subtotalCents: cents, now: NOON, ...ctx });
  assert.deepEqual([at(2999).tier, at(2999).next.short_cents], [null, 1]);
  assert.equal(at(3000).tier.item_id, EGG_ROLL);
  assert.deepEqual([at(5999).tier.item_id, at(5999).next.item_id], [EGG_ROLL, SPRING_ROLL]);
  assert.deepEqual([at(9000).tier.item_id, at(9000).next], [SPRING_ROLL, null]);
  for (const ctx of [{ deliveryType: 'dinein' }, { skip: true }]) assert.equal(at(9000, ctx).tier, null);
  assert.equal(giftFor({ ...PROMO, on: false }, { deliveryType: 'pickup', subtotalCents: 9000 }).tier, null);
});

test('the dates count in Moose Jaw time, first and last day included', () => {
  const tiers = (from, to, now) => activeTiers({ ...PROMO, from, to }, { deliveryType: 'delivery', now }).length;
  assert.equal(tiers('2026-12-10', '2026-12-10', new Date('2026-12-10T06:30:00Z')), 2); // 00:30 Dec 10
  assert.equal(tiers('2026-12-10', '2026-12-10', new Date('2026-12-10T05:30:00Z')), 0); // 23:30 Dec 9
  assert.equal(tiers('2026-12-10', '2026-12-10', new Date('2026-12-11T05:59:00Z')), 2); // 23:59 Dec 10
  assert.equal(tiers('', '2026-12-09', NOON), 0);
});

test('settings are checked before they are saved', () => {
  assert.deepEqual(cleanGiftPromo(PROMO).tiers.map((t) => t.min_cents), [3000, 6000]);
  const bad = [{ ...PROMO, tiers: [] }, { ...PROMO, tiers: [{ min_cents: 3000, item_id: 99999 }] }, { ...PROMO, tiers: [{ min_cents: 50, item_id: 1 }] },
    { ...PROMO, tiers: [{ min_cents: 3000, item_id: 1 }, { min_cents: 3000, item_id: 2 }] }, { ...PROMO, from: '2026-12-10', to: '2026-12-09' }, { ...PROMO, from: 'soon' }];
  for (const b of bad) assert.throws(() => cleanGiftPromo(b));
  assert.equal(cleanGiftPromo({ on: false, tiers: [] }).on, false); // off with no levels is fine
});

test('website: the gift is offered, and a $0 line only when the customer adds it; not on the Clover lines', async () => {
  const db = makeDb();
  await saveGiftPromo(db, PROMO);
  const q = (items, extra = {}) => buildQuote(db, { items, deliveryType: 'pickup', source: 'Web', now: NOON, wantGift: true, ...extra });
  let quote = await q([{ id: CK_FR, qty: 2 }]); // $27.90
  assert.equal(quote.gift, null);
  assert.deepEqual([quote.next_gift.short_cents, quote.next_gift.name], [210, 'A1. Egg Roll']);
  const offered = await q([{ id: CK_FR, qty: 1 }, { id: GINGER_BEEF, qty: 1 }], { wantGift: false });
  assert.deepEqual([offered.gift, offered.gift_offer.name, offered.items.some((l) => l.gift)], [null, 'A1. Egg Roll', false]);
  quote = await q([{ id: CK_FR, qty: 1 }, { id: GINGER_BEEF, qty: 1 }]); // $30.90
  const line = quote.items.find((l) => l.gift);
  assert.deepEqual([line.id, line.price_cents, line.qty, quote.subtotal_cents, quote.tax_cents], [EGG_ROLL, 0, 1, 3090, 340]);
  assert.equal(quote.next_gift.short_cents, 2910);
  assert.equal((await q([{ id: CK_FR, qty: 3 }], { deliveryType: 'dinein' })).gift, null);
  assert.equal((await q([{ id: CK_FR, qty: 3 }], { source: 'Phone' })).gift, null); // POS orders get theirs in staffOrders
  const lines = checkoutLines({ id: 'WEB-1', ...quote, delivery_fee_cents: 0, tip_cents: 0, discount_cents: 0, total_cents: quote.total_cents });
  assert.ok(lines.length > 1 && !lines.some((l) => /Egg Roll/.test(l.name))); // still one line per dish, no $0 line
});

test('POS: pickup and delivery get the gift when staff add it; dine-in and Skip do not; it follows the order as it changes', async () => {
  const db = makeDb();
  await saveGiftPromo(db, PROMO);
  const gift = (row) => toStaffOrder(row).items.filter((i) => i.gift).map((i) => [i.id, i.price, i.name]);
  const big = [{ uid: 'a', id: GINGER_BEEF, qty: 2 }]; // $33.90
  for (const extra of [{ delivery_type: 'dinein' }, { source: 'Skip', skip_no: '48213' }]) {
    assert.deepEqual(gift(await createStaffOrder(db, { delivery_type: 'pickup', customer_name: 'Test', lines: big, gift: true, ...extra })), []);
  }
  assert.deepEqual(gift(await createStaffOrder(db, { delivery_type: 'pickup', customer_name: 'Test', lines: big })), []); // not asked for
  {
  }
  const o = await createStaffOrder(db, { delivery_type: 'pickup', customer_name: 'Test', lines: [...big, { gift: true, id: GINGER_BEEF, qty: 5 }], gift: true, send: true });
  assert.deepEqual(gift(o), [[EGG_ROLL, 0, 'A1. Egg Roll (FREE GIFT)']]); // a gift line from the tablet is ignored
  assert.equal(o.subtotal_cents, 3390);
  // More food: the spring roll replaces the sent egg roll, and the kitchen is told.
  let u = await updateStaffOrder(db, o.id, { lines: [{ uid: 'a', id: GINGER_BEEF, qty: 4 }] });
  assert.deepEqual(gift(u).map((g) => g[0]), [SPRING_ROLL]);
  assert.deepEqual(JSON.parse(u.pending_voids_json), [{ qty: 1, name: 'A1. Egg Roll' }]);
  // Same level after a send: the gift keeps its sent count, nothing new for the kitchen.
  u = await updateStaffOrder(db, o.id, { send: true });
  u = await updateStaffOrder(db, o.id, { lines: [{ uid: 'a', id: GINGER_BEEF, qty: 5 }] });
  assert.equal(JSON.parse(u.items_json).find((l) => l.gift).sent, 1);
  // The customer changes their mind: gone, and the kitchen is told; asked again: back.
  u = await updateStaffOrder(db, o.id, { gift: false });
  assert.deepEqual([gift(u), JSON.parse(u.pending_voids_json).at(-1)], [[], { qty: 1, name: 'A2 Spring Roll (2)' }]);
  u = await updateStaffOrder(db, o.id, { gift: true });
  assert.equal(gift(u).length, 1);
  // Below every level: the gift goes away. Turned into dine-in: also gone.
  u = await updateStaffOrder(db, o.id, { lines: [{ uid: 'a', id: GINGER_BEEF, qty: 1 }] });
  assert.deepEqual(gift(u), []);
  u = await updateStaffOrder(db, o.id, { delivery_type: 'dinein', lines: [{ uid: 'a', id: GINGER_BEEF, qty: 5 }] });
  assert.deepEqual(gift(u), []);
});

test('a level can give more than one: a bigger level of the same dish sends only the extra ones', async () => {
  const db = makeDb();
  const rolls = { on: true, from: '', to: '', tiers: [1, 2, 3, 4].map((n) => ({ min_cents: 3000 * n, item_id: SPRING_ROLL, qty: n })) };
  await saveGiftPromo(db, rolls);
  assert.throws(() => cleanGiftPromo({ ...rolls, tiers: [{ min_cents: 3000, item_id: SPRING_ROLL, qty: 11 }] }));
  const quote = await buildQuote(db, { items: [{ id: GINGER_BEEF, qty: 4 }], deliveryType: 'delivery', source: 'Web', now: NOON, wantGift: true }); // $67.80
  assert.deepEqual([quote.gift.qty, quote.next_gift.qty, quote.next_gift.short_cents], [2, 3, 2220]);
  const max = await buildQuote(db, { items: [{ id: GINGER_BEEF, qty: 10 }], deliveryType: 'pickup', source: 'Web', now: NOON, wantGift: true });
  assert.deepEqual([max.gift.qty, max.next_gift], [4, null]); // never more than the top level
  const o = await createStaffOrder(db, { delivery_type: 'pickup', customer_name: 'Test', lines: [{ uid: 'a', id: GINGER_BEEF, qty: 2 }], gift: true, send: true });
  let u = await updateStaffOrder(db, o.id, { lines: [{ uid: 'a', id: GINGER_BEEF, qty: 4 }] });
  let g = JSON.parse(u.items_json).find((l) => l.gift);
  assert.deepEqual([g.qty, g.sent, JSON.parse(u.pending_voids_json || '[]')], [2, 1, []]);
  u = await updateStaffOrder(db, o.id, { send: true });
  u = await updateStaffOrder(db, o.id, { lines: [{ uid: 'a', id: GINGER_BEEF, qty: 2 }] });
  g = JSON.parse(u.items_json).find((l) => l.gift);
  assert.deepEqual([g.qty, g.sent, JSON.parse(u.pending_voids_json).filter((v) => /Spring/.test(v.name))], [1, 1, [{ qty: 1, name: 'A2 Spring Roll (2)' }]]);
});
