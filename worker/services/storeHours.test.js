// Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { cleanStoreHours, countTodaySlots, getStoreHours, reserveOrderTime, saveStoreHours, setWebWait } from './storeHours.js';
import { DEFAULT_HOURS } from '../../web/src/lib/slots.js';

const regina = (local) => new Date(`${local}:00-06:00`);

// The D1 calls storeHours.js uses, on an in-memory SQLite.
function fakeDb() {
  const sql = new DatabaseSync(':memory:');
  sql.exec(`CREATE TABLE sync_state (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT);
    CREATE TABLE orders (id TEXT, delivery_type TEXT, delivery_time_slot TEXT, status TEXT, payment_status TEXT, public_token TEXT, created_at TEXT)`);
  const prepare = (q) => ({
    bind: (...p) => ({
      first: async () => sql.prepare(q).get(...p) ?? null,
      all: async () => ({ results: sql.prepare(q).all(...p) }),
      run: async () => sql.prepare(q).run(...p),
    }),
  });
  let n = 0;
  const add = (slot, at, o = {}) => sql.prepare('INSERT INTO orders VALUES (?,?,?,?,?,?,?)')
    .run(o.id || `T-${++n}`, o.type || 'pickup', slot, o.status || 'completed', o.pay || 'in_store', o.token || null, at.toISOString());
  return { prepare, add };
}

test('counts pickups and deliveries from every channel, not dine-in, cancelled or abandoned ones', async () => {
  const db = fakeDb(), now = regina('2026-12-08T18:25');
  db.add('Pick Up', regina('2026-12-08T18:05'));
  db.add('ASAP', regina('2026-12-08T18:05'), { type: 'delivery', pay: 'paid' });
  db.add('Tue Dec 8 · 6:00 – 6:30 PM', regina('2026-12-01T12:00')); // booked a week ago
  db.add('Dine-in', regina('2026-12-08T18:05'), { type: 'dinein' });
  db.add('ASAP', regina('2026-12-08T18:05'), { status: 'cancelled' });
  db.add('ASAP', regina('2026-12-08T18:00'), { pay: 'awaiting' }); // unpaid for 25 minutes
  db.add('ASAP', regina('2026-12-08T18:20'), { pay: 'awaiting', id: 'WEB-1', token: 'abc' });
  db.add('ASAP', regina('2026-12-07T18:10')); // yesterday
  assert.equal((await countTodaySlots(db, now)).get(1080), 4);
  assert.equal((await countTodaySlots(db, now, { id: 'WEB-1', token: 'abc' })).get(1080), 3);
  assert.equal((await countTodaySlots(db, now, { id: 'WEB-1', token: 'wrong' })).get(1080), 4);
});

test('a website order is refused when its half hour is full, and told the next open time', async () => {
  const db = fakeDb(), now = regina('2026-12-08T18:05');
  await saveStoreHours(db, { ...DEFAULT_HOURS, limit: 1 });
  assert.equal(await reserveOrderTime(db, 'asap', 'pickup', now), '');
  db.add('Pick Up', regina('2026-12-08T18:05'));
  await assert.rejects(reserveOrderTime(db, 'asap', 'pickup', now), (e) => e.status === 409 && e.extra.slot_error && /next open time is 7:00 – 7:30 PM/.test(e.message));
  await assert.rejects(reserveOrderTime(db, undefined, 'delivery', now), /next open time is 7:30 – 8:00 PM/);
  await assert.rejects(reserveOrderTime(db, 1110, 'pickup', now), /no longer available/); // 25 min: too soon for the website
  assert.equal(await reserveOrderTime(db, 1140, 'pickup', now), '7:00 – 7:30 PM');
  await assert.rejects(reserveOrderTime(db, 1140, 'delivery', now), /no longer available/);
  await assert.rejects(reserveOrderTime(db, 1145, 'pickup', now), /no longer available/);
  await assert.rejects(reserveOrderTime(db, 'asap', 'pickup', regina('2026-12-08T20:00')), /closed for today/);
});

test('a time slot number works without a usual limit', async () => {
  const db = fakeDb(), now = regina('2026-12-08T18:05');
  await saveStoreHours(db, { ...DEFAULT_HOURS, slot_limits: { 2: { 1080: 1 } } });
  assert.equal(await reserveOrderTime(db, 'asap', 'pickup', now), '');
  db.add('Pick Up', regina('2026-12-08T18:05'));
  await assert.rejects(reserveOrderTime(db, 'asap', 'pickup', now), /next open time is 7:00/);
});

test('settings are checked before they are saved', () => {
  const ok = cleanStoreHours({ ...DEFAULT_HOURS, limit: '5', closures: [{ from: '2026-12-25', note: ' Christmas ' }, { from: '2026-01-01' }] }, '2026-12-07');
  assert.equal(ok.limit, 5);
  assert.deepEqual(ok.closures, [{ from: '2026-12-25', to: '2026-12-25', note: 'Christmas' }]); // the past one is dropped
  const bad = (x) => assert.throws(() => cleanStoreHours({ ...DEFAULT_HOURS, ...x }, '2026-12-07'), (e) => e.status === 400);
  assert.deepEqual(ok.slot_limits, {});
  const own = cleanStoreHours({ ...DEFAULT_HOURS, slot_limits: { all: { 1080: 0 }, 5: {}, '2026-12-06': { 1080: 2 }, '2026-12-07': { 1080: 2 } } }, '2026-12-07');
  assert.deepEqual(own.slot_limits, { all: { 1080: 0 }, '2026-12-07': { 1080: 2 } }); // empty and past ones are dropped
  bad({ slot_limits: { all: { 1085: 2 } } });
  bad({ slot_limits: { all: { 1080: -1 } } });
  bad({ slot_limits: { all: { 1080: '2' } } });
  bad({ slot_limits: { 7: { 1080: 2 } } });
  bad({ limit: 0 });
  bad({ limit: 'many' });
  bad({ closures: [{ from: '2026-02-30' }] });
  bad({ closures: [{ from: '2026-12-26', to: '2026-12-25' }] });
  bad({ weekly: DEFAULT_HOURS.weekly.slice(1) });
  bad({ weekly: DEFAULT_HOURS.weekly.map((d) => ({ ...d, from: 1200, to: 660 })) });
});

test('the website wait is one of the offered choices', () => {
  assert.equal(cleanStoreHours({ ...DEFAULT_HOURS, web_pickup_min: 30 }, '2026-12-07').web_pickup_min, 30);
  assert.equal(cleanStoreHours({ ...DEFAULT_HOURS, web_pickup_min: undefined }, '2026-12-07').web_pickup_min, 45);
  assert.throws(() => cleanStoreHours({ ...DEFAULT_HOURS, web_delivery_min: 50 }, '2026-12-07'), (e) => e.status === 400);
});

test('POS staff change only the website wait', async () => {
  const db = fakeDb();
  await saveStoreHours(db, { ...DEFAULT_HOURS, limit: 7, slot_limits: { all: { 1080: 3 } }, web_delivery_min: 90 });
  assert.deepEqual(await setWebWait(db, { type: 'pickup', minutes: 60 }), { pickup: 60, delivery: 90 });
  const now = await getStoreHours(db);
  assert.deepEqual([now.limit, now.slot_limits, now.web_pickup_min, now.web_delivery_min], [7, { all: { 1080: 3 } }, 60, 90]);
  for (const bad of [{ type: 'pickup', minutes: 5 }, { type: 'pickup', minutes: '60' }, { type: 'limit', minutes: 60 }, { type: 'constructor', minutes: 1 }, null]) {
    await assert.rejects(setWebWait(db, bad), { status: 400 });
  }
  assert.equal((await getStoreHours(db)).web_pickup_min, 60);
});

test('website customers can order ahead for the next open days, also when today is closed', async () => {
  const db = fakeDb(), now = regina('2026-12-08T20:30'); // Tuesday, after hours
  await saveStoreHours(db, { ...DEFAULT_HOURS, limit: 1 });
  await assert.rejects(reserveOrderTime(db, 'asap', 'pickup', now), /closed for today/);
  assert.equal(await reserveOrderTime(db, 660, 'delivery', now, '2026-12-09'), 'Wed Dec 9 · 11:00 – 11:30 AM');
  db.add('Wed Dec 9 · 11:00 – 11:30 AM', now);
  await assert.rejects(reserveOrderTime(db, 660, 'pickup', now, '2026-12-09'), /no longer available/);
  assert.equal(await reserveOrderTime(db, 690, 'pickup', now, '2026-12-09'), 'Wed Dec 9 · 11:30 AM – 12:00 PM');
  await assert.rejects(reserveOrderTime(db, 660, 'pickup', now, '2026-12-14'), /not taking orders for that day/); // Monday
  await assert.rejects(reserveOrderTime(db, 660, 'pickup', now, '2026-12-16'), /not taking orders for that day/); // 8 days ahead
  assert.equal(await reserveOrderTime(db, 1185, 'pickup', now, '2026-12-09').catch((e) => e.status), 409); // not a half hour
});
