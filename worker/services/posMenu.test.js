import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getMenu, getMenuItem, getPosItem, getPosOnlyMenu, inSlipOrder } from '../lib/menu.js';
import { resolveItems } from './pricing.js';
import { assertDineIn, priceLines, staffTotals } from './staffOrders.js';

const BEER = 231, TRUFFLE = 117, COFFEE = 225, CORONA_ZERO = 238;
const totals = (raw, orderDiscount) => staffTotals(priceLines(raw, []).lines, { deliveryType: 'dinein', orderDiscount });

test('the POS menu has its own ids and stays off the website', () => {
  const ids = [...getMenu(), ...getPosOnlyMenu()].map((i) => i.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const i of getPosOnlyMenu()) {
    assert.equal(getMenuItem(i.id), null);
    assert.equal(getPosItem(i.id), i);
    assert.throws(() => resolveItems([{ id: i.id, qty: 1 }]), /Unknown menu item/);
    if (i.liquor) assert.equal(i.dine_in, true, i.name);
  }
});

test('alcohol: GST 5% + LCT 10%, food 11%, order discount shared', () => {
  let t = totals([{ id: BEER, qty: 2 }, { id: TRUFFLE, qty: 1 }]); // 13.50 + 19.95
  assert.deepEqual([t.liquor_gst_cents, t.lct_cents, t.tax_cents, t.total_cents], [68, 135, 219 + 68 + 135, 1350 + 1995 + 422]);
  t = totals([{ id: BEER, qty: 2 }, { id: TRUFFLE, qty: 1 }], { t: 'pct', v: 50 });
  assert.deepEqual([t.liquor_gst_cents, t.lct_cents], [34, 68]);
  t = totals([{ id: BEER, qty: 1, disc: { t: 'pct', v: 100 } }]);
  assert.equal(t.total_cents, 0);
  t = totals([{ custom: 'alcohol', name: 'Rum', price: 10, qty: 1 }]);
  assert.equal(t.total_cents, 1150);
  t = totals([{ id: CORONA_ZERO, qty: 1 }]); // no alcohol: taxed like food
  assert.deepEqual([t.lct_cents, t.tax_cents], [0, 74]);
});

test('alcohol and dine-in only dishes are refused on other orders', () => {
  for (const raw of [{ id: BEER }, { id: CORONA_ZERO }, { id: 205 }, { custom: 'alcohol', name: 'Rum', price: 10 }]) {
    const { lines } = priceLines([{ ...raw, qty: 1 }], []);
    for (const type of ['pickup', 'delivery']) assert.throws(() => assertDineIn(lines, type), /dine-in only/);
    assertDineIn(lines, 'dinein');
  }
  assertDineIn(priceLines([{ id: COFFEE, qty: 1 }], []).lines, 'pickup');
});

test('alcohol stands below the drinks', () => {
  assert.deepEqual(inSlipOrder([{ id: BEER }, { id: COFFEE }, { id: 110 }, { id: 201 }]).map((i) => i.id), [201, 110, COFFEE, BEER]);
});
