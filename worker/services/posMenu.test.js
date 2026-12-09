import { test } from 'node:test';
import assert from 'node:assert/strict';
import bitmaps from '../../data/zh-bitmaps.json' with { type: 'json' };
import { getMenu, getMenuItem, getPosItem, getPosOnlyMenu, getZhMenu, inSlipOrder } from '../lib/menu.js';
import { toStaffOrder } from './orders.js';
import { receiptXml, ticketXml } from './receipt.js';
import { resolveItems } from './pricing.js';
import { assertDineIn, priceLines, staffTotals } from './staffOrders.js';

const BEER = 231, TRUFFLE = 117, JUICE = 223, TEA = 224, COFFEE = 225, POP_1L = 221, CORONA_ZERO = 238;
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
  assert.deepEqual([t.lct_cents, t.tax_cents], [0, 54]);
});

test('alcohol and dine-in only dishes are refused on other orders', () => {
  for (const raw of [{ id: BEER }, { id: CORONA_ZERO }, { id: JUICE }, { id: TEA }, { id: COFFEE }, { id: 205 }, { custom: 'alcohol', name: 'Rum', price: 10 }]) {
    const { lines } = priceLines([{ ...raw, qty: 1 }], []);
    for (const type of ['pickup', 'delivery']) assert.throws(() => assertDineIn(lines, type), /dine-in only/);
    assertDineIn(lines, 'dinein');
  }
  assertDineIn(priceLines([{ id: POP_1L, qty: 1 }], []).lines, 'pickup');
});

test('alcohol stands below the drinks', () => {
  assert.deepEqual(inSlipOrder([{ id: BEER }, { id: COFFEE }, { id: 110 }, { id: 201 }]).map((i) => i.id), [201, 110, COFFEE, BEER]);
});

test('receipts total food & drinks and alcohol apart; dine-in drinks get their own slip for the bar', () => {
  const order = (raw, orderDiscount) => {
    const { lines } = priceLines(raw, []);
    return toStaffOrder({ id: 'ORD-1', source: 'Walk-in', delivery_type: 'dinein', created_at: '2026-12-09T00:20:00Z', items_json: JSON.stringify(lines), ...staffTotals(lines, { deliveryType: 'dinein', orderDiscount }) });
  };
  const o = order([{ id: BEER, qty: 2 }, { id: CORONA_ZERO, qty: 1 }, { id: TRUFFLE, qty: 1 }]);
  assert.deepEqual(o.items.map((i) => i.id), [TRUFFLE, CORONA_ZERO, BEER]);
  assert.deepEqual(o.split, { food: 24.9, food_total: 27.64, liquor: 13.5, liquor_total: 15.53 });
  assert.match(receiptXml(o, 'merchant'), /Truffle FR[^]*Corona Zero[^]* ALC [^]*Budweiser[^]*Food &amp; drinks total[^]*Alcohol total/);
  for (const disc of [{ t: 'pct', v: 15 }, { t: 'amt', v: 333 }, { t: 'pct', v: 100 }]) {
    const d = order([{ id: BEER, qty: 3, disc: { t: 'pct', v: 10 } }, { id: TRUFFLE, qty: 1 }], disc);
    assert.equal(Math.round((d.split.food_total + d.split.liquor_total) * 100), Math.round(d.total * 100));
  }
  assert.equal(order([{ id: TRUFFLE, qty: 1 }]).split, undefined);
  assert.doesNotMatch(receiptXml(o, 'merchant'), /OTHER/);
  const c = receiptXml(o, 'customer');
  assert.match(c, /Subtotal[^]*GST\/PST \(11%\)[^]*Alcohol GST\/LCT \(15%\)[^]*TOTAL/);
  assert.doesNotMatch(c, /Alcohol total|drinks total/);
  const slips = (order) => ticketXml({ created_at: order.created_at, items: order.items.map((i) => ({ ...i, mods: [] })) }, order).split('<cut ').slice(0, -1);
  const [kitchen, bar, more] = slips(o);
  assert.equal(more, undefined);
  assert.doesNotMatch(kitchen, /Corona|Budweiser|OTHER|BAR</);
  assert.match(bar, /TABLE|DINE-IN[^]*BAR<[^]*Corona Zero[^]* ALC <[^]*Budweiser/);
  assert.doesNotMatch(bar, /Truffle FR/);
  assert.equal(slips(order([{ id: TRUFFLE, qty: 1 }])).length, 1);
  assert.match(slips(order([{ id: BEER, qty: 1 }])).join('|'), /^[^|]*BAR<[^|]*$/); // only drinks: only the bar's slip
  const away = slips({ ...order([{ id: 30, qty: 1 }, { id: 110, qty: 1 }, { id: TRUFFLE, qty: 1 }]), delivery_type: 'pickup' });
  assert.equal(away.length, 1);
  assert.match(away[0], /Truffle FR[^]*RICE[^]*OTHER[^]*Coke/);
});

test('Chinese menu: known dishes, each once and drawn for the printer; lines ordered there print Chinese on the kitchen slip only', () => {
  const list = getZhMenu();
  assert.equal(new Set(list.map((d) => d.id)).size, list.length);
  assert.equal(new Set(list.map((d) => d.name)).size, list.length);
  for (const { id, name } of list) {
    assert.ok(getPosItem(id), name);
    const b = bitmaps[name];
    assert.ok(b && b.w % 8 === 0 && 56 + 56 + b.w <= 504, `run tools/make_zh_names.py: ${name}`); // "1x ", GF, the name
    assert.equal(Buffer.from(b.data, 'base64').length, (b.w / 8) * 34);
  }
  const slip = (raw, mods = []) => {
    const { lines } = priceLines([{ qty: 1, ...raw }], []);
    const o = toStaffOrder({ id: 'ORD-1', source: 'Walk-in', delivery_type: 'dinein', created_at: '2026-12-09T00:20:00Z', items_json: JSON.stringify(lines) });
    assert.doesNotMatch(receiptXml(o, 'customer') + receiptXml(o, 'merchant'), /<image/);
    return ticketXml({ created_at: o.created_at, items: o.items.map((i) => ({ ...i, mods })) }, o);
  };
  const duck = slip({ id: 215, zh: true, qty: 12 });
  const [, w, h, data] = /<image width="(\d+)" height="(\d+)"[^>]*>([^<]*)<\/image>[^]*Roast Duck/.exec(duck);
  assert.equal(Number(w), 3 * 16 + 24 + bitmaps['烤鸭'].w);
  assert.equal(Buffer.from(data, 'base64').length, (w / 8) * h);
  assert.match(slip({ id: 42, zh: true }, ['Gluten free']), /<image/);
  assert.doesNotMatch(slip({ id: 215 }), /<image/); // from another category or search: English
  assert.doesNotMatch(slip({ id: 15, zh: true }), /<image/); // not on the Chinese menu
});

test('bar slip and receipts: every alcoholic drink and its tag fit on one line', () => {
  for (const item of getPosOnlyMenu().filter((i) => i.liquor)) assert.ok(`1x  ALC  ${item.name}`.length <= 28, item.name);
});
