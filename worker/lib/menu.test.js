import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inSlipOrder } from './menu.js';
import { toStaffOrder } from '../services/orders.js';
import { toTicket } from '../services/staffOrders.js';

const ITEMS = [{ id: 30, name: 'D1 Coke' }, { id: 42, name: 'F3 Chicken Fried Rice' }, { id: 110, name: 'O2 Steam Rice' }, { id: 1, name: 'A1. Egg Roll' }].map((i) => ({ ...i, qty: 1, price_cents: 100 }));
const ORDER = [42, 1, 110, 30];

test('Other, then drinks, come last; the rest keeps its order', () => {
  const json = JSON.stringify(ITEMS), at = '2026-12-08T20:00:00Z';
  for (const source of ['Phone', 'Web', 'WooCommerce']) {
    const o = toStaffOrder({ id: 'X-1', source, items_json: json, created_at: at, delivery_type: 'pickup' });
    assert.deepEqual(o.items.map((i) => i.id), ORDER, source);
  }
  assert.deepEqual(toTicket({ items_json: json, voids_json: '[]' }).items.map((i) => i.id), ORDER);
});

test('dishes that are not on the menu go by their code', () => {
  const l = inSlipOrder([{ id: null, name: 'O5. House Special Chili Oil 350ml' }, { id: null, name: 'A13. Hot & Sour Soup' }]);
  assert.match(l[1].name, /Chili Oil/);
});
