// Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_HOURS, getSlotDays, isPreOrder, orderTimes, slotLabel } from './slots.js';

// Regina is UTC-6: 18:10 local on Thursday 2026-11-19 is 2026-11-20T00:10Z.
const at = (iso) => new Date(iso);

test('slot labels', () => {
  assert.equal(slotLabel(18 * 60 + 30), '6:30 – 7:00 PM');
  assert.equal(slotLabel(11 * 60 + 30), '11:30 AM – 12:00 PM');
  assert.equal(slotLabel(12 * 60), '12:00 – 12:30 PM');
});

test('today starts at the next half hour and ends at closing', () => {
  const [today, tomorrow] = getSlotDays(at('2026-11-20T00:10:00Z'));
  assert.equal(today.label, 'Today');
  assert.equal(today.slots[0].label, '6:30 – 7:00 PM');
  assert.equal(today.slots.at(-1).label, '7:30 – 8:00 PM');
  assert.equal(today.slots.length, 3);
  assert.equal(tomorrow.label, 'Tomorrow');
  assert.equal(tomorrow.slots.length, 18);
  assert.equal(tomorrow.slots[0].value, 'Fri Nov 20 · 11:00 – 11:30 AM');
});

test('on the half hour the next slot is the following half hour', () => {
  const [today] = getSlotDays(at('2026-11-20T00:30:00Z')); // 18:30
  assert.equal(today.slots[0].label, '7:00 – 7:30 PM');
});

test('before opening, today starts at 11:00', () => {
  const [today] = getSlotDays(at('2026-11-19T14:00:00Z')); // 08:00
  assert.equal(today.slots[0].label, '11:00 – 11:30 AM');
  assert.equal(today.slots.length, 18);
});

test('after the last slot, today is skipped', () => {
  const days = getSlotDays(at('2026-11-20T01:50:00Z')); // 19:50
  assert.equal(days[0].isToday, false);
  assert.equal(days[0].label, 'Tomorrow');
});

test('Mondays are skipped', () => {
  const days = getSlotDays(at('2026-11-22T20:00:00Z'), { days: 3 }); // Sunday 14:00
  assert.deepEqual(days.map((d) => d.label), ['Today', 'Tue Nov 24', 'Wed Nov 25']);
});

test('order times list the next open days for ordering ahead', () => {
  const t = orderTimes(DEFAULT_HOURS, new Map([['2026-12-09|660', 1]]), new Date('2026-12-08T18:00:00Z')); // Tue noon
  assert.deepEqual(t.days.map((d) => d.label), ['Tomorrow, Wed Dec 9', 'Thu Dec 10', 'Fri Dec 11', 'Sat Dec 12', 'Sun Dec 13', 'Tue Dec 15']);
  assert.equal(t.days[0].slots[0].value, 'Wed Dec 9 · 11:00 – 11:30 AM');
  assert.equal(t.days[0].slots.length, 18);
  assert.ok(!t.days[0].slots[0].full);
  assert.ok(orderTimes({ ...DEFAULT_HOURS, limit: 1 }, new Map([['2026-12-09|660', 1]]), new Date('2026-12-08T18:00:00Z')).days[0].slots[0].full);
  assert.ok(isPreOrder(t.days[0].slots[0].value, '2026-12-08T18:00:00Z'));
});
