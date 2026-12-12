// Store hours, closed dates and the half-hour limit (slots.js). Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_HOURS, hoursOn, orderSlot, orderTimes, limitAt, shownSlot } from './slots.js';

const regina = (local) => new Date(`${local}:00-06:00`); // Moose Jaw is UTC-6 all year
const none = new Map();

test('closed on Mondays, open Tuesday to Sunday 11:00 to 20:00', () => {
  assert.equal(hoursOn(DEFAULT_HOURS, '2026-12-07'), null);
  for (let d = 8; d <= 13; d++) assert.deepEqual(hoursOn(DEFAULT_HOURS, `2026-12-${String(d).padStart(2, '0')}`), { from: 660, to: 1200 });
  const mon = orderTimes(DEFAULT_HOURS, none, regina('2026-12-07T13:00'));
  assert.equal(mon.open, false);
  assert.equal(mon.message, 'The restaurant is closed on Mondays. We will be taking orders again tomorrow at 11:00 AM.');
});

test('orders start at 11:00 and stop at 20:00 sharp', () => {
  const at = (t) => orderTimes(DEFAULT_HOURS, none, regina(`2026-12-08T${t}`));
  assert.equal(at('10:59').open, false);
  assert.equal(at('10:59').message, 'Online ordering opens today at 11:00 AM.');
  assert.equal(at('11:00').open, true);
  assert.equal(at('19:59').open, true);
  assert.equal(at('19:59').asap, true);
  assert.deepEqual(at('19:59').slots, []);
  assert.equal(at('20:00').open, false);
  assert.match(at('20:00').message, /closed for today\. We will be taking orders again tomorrow at 11:00 AM/);
});

test('extra closed dates, with the next open day after a range and a Monday', () => {
  const s = { ...DEFAULT_HOURS, closures: [{ from: '2026-12-25', to: '2026-12-27', note: 'Christmas' }] }; // Fri to Sun
  const t = orderTimes(s, none, regina('2026-12-25T12:00'));
  assert.equal(t.open, false);
  assert.equal(t.message, 'The restaurant is closed today (Christmas). We will be taking orders again Tue Dec 29 at 11:00 AM.');
  assert.equal(orderTimes(s, none, regina('2026-12-24T12:00')).open, true);
});

test('a full half hour moves customers to a later one', () => {
  const s = { ...DEFAULT_HOURS, limit: 2 };
  const t = orderTimes(s, new Map([[1080, 2], [1110, 3], [1140, 2]]), regina('2026-12-08T18:05'));
  assert.equal(t.asap, false);
  // The website's shortest wait (owner, 2026-12-11): pickup 45 min, delivery 60 min, so 6:30 is too soon.
  assert.deepEqual(t.slots.map((x) => [x.label, x.full, x.delivery]), [
    ['7:00 – 7:30 PM', true, false],
    ['7:30 – 8:00 PM', false, true],
  ]);
  assert.equal(orderTimes(DEFAULT_HOURS, new Map([[1080, 99]]), regina('2026-12-08T18:05')).asap, true, 'no limit set');
});

test('a half hour can have its own number: date, then weekday, then every day, then the usual limit', () => {
  const s = { ...DEFAULT_HOURS, limit: 5, slot_limits: { all: { 1080: 4, 1110: 4 }, 2: { 1080: 3 }, '2026-12-08': { 1080: 0 } } };
  assert.equal(limitAt(s, '2026-12-08', 1080), 0);
  assert.equal(limitAt(s, '2026-12-15', 1080), 3); // another Tuesday
  assert.equal(limitAt(s, '2026-12-09', 1080), 4); // Wednesday
  assert.equal(limitAt(s, '2026-12-08', 1140), 5);
  const t = orderTimes(s, new Map([[1140, 5]]), regina('2026-12-08T18:05'));
  assert.equal(t.asap, false, '0 = no website orders in that half hour');
  assert.deepEqual(t.slots.map((x) => x.full), [true, false]);
});

test('every kind of order time lands in its half hour', () => {
  const placed = regina('2026-12-08T18:05');
  const on = (text, at = placed) => orderSlot(text, at);
  assert.deepEqual(on('ASAP'), { ymd: '2026-12-08', min: 1080 });
  assert.deepEqual(on('Pick Up'), { ymd: '2026-12-08', min: 1080 });
  assert.deepEqual(on('6:30 – 7:00 PM'), { ymd: '2026-12-08', min: 1110 });
  assert.deepEqual(on('11:30 AM – 12:00 PM'), { ymd: '2026-12-08', min: 690 });
  assert.deepEqual(on('12:00 – 12:30 PM'), { ymd: '2026-12-08', min: 720 });
  assert.deepEqual(on('6:35 PM (in 20 min)'), { ymd: '2026-12-08', min: 1110 });
  assert.deepEqual(on('17:00 - 17:30'), { ymd: '2026-12-08', min: 1020 });
  assert.deepEqual(on('Thu, Dec 10 · 17:00 - 17:30'), { ymd: '2026-12-10', min: 1020 });
  assert.deepEqual(on('Sat Jan 2 · 6:30 – 7:00 PM', regina('2026-12-30T12:00')), { ymd: '2027-01-02', min: 1110 });
});

test('the website wait set on /jadmin/ decides the first time offered', () => {
  const s = { ...DEFAULT_HOURS, web_pickup_min: 25, web_delivery_min: 45 };
  const t = orderTimes(s, new Map(), regina('2026-12-08T18:05'));
  assert.deepEqual(t.wait, { pickup: 25, delivery: 45 });
  assert.deepEqual(t.slots.map((x) => [x.label, x.delivery]), [['6:30 – 7:00 PM', false], ['7:00 – 7:30 PM', true], ['7:30 – 8:00 PM', true]]);
  assert.equal(orderTimes(DEFAULT_HOURS, new Map(), regina('2026-12-08T18:05')).wait.pickup, 45, 'default');
  // Each order keeps the wait it was given.
  assert.equal(shownSlot('ASAP', 'pickup', regina('2026-12-08T12:00'), true, 30), '12:30 PM (in 30 min)');
  assert.equal(shownSlot('ASAP', 'delivery', regina('2026-12-08T12:00'), true, 90), '1:30 PM (in 90+ min)');
  assert.equal(shownSlot('ASAP', 'pickup', regina('2026-12-08T12:00'), true), '12:45 PM (in 45 min)');
});
