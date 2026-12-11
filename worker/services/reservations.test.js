// Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { cleanReservation, createReservation, deleteReservation, listReservations, updateReservation } from './reservations.js';

function fakeDb() {
  const sql = new DatabaseSync(':memory:');
  sql.exec(readFileSync(new URL('../../migrations/0025_reservations.sql', import.meta.url), 'utf8'));
  return {
    prepare: (q) => ({
      bind: (...p) => ({
        first: async () => sql.prepare(q).get(...p) ?? null,
        all: async () => ({ results: sql.prepare(q).all(...p) }),
        run: async () => sql.prepare(q).run(...p),
      }),
    }),
  };
}
const ok = { name: ' Kim  Lee ', phone: '+1 (306) 555-0188', date: '2026-12-24', time_min: 1110, party: '6', notes: 'Birthday, high chair' };

test('cleans a reservation and refuses missing fields', () => {
  assert.deepEqual(cleanReservation({ ...ok, party: 6 }), { name: 'Kim Lee', phone: '3065550188', date: '2026-12-24', time_min: 1110, party: 6, notes: 'Birthday, high chair' });
  for (const [k, v] of [['name', ' '], ['phone', '555-0188'], ['date', '2026-02-30'], ['date', ''], ['time_min', 1440], ['party', 0], ['party', 2.5]]) {
    assert.throws(() => cleanReservation({ ...ok, [k]: v }), { status: 400 }, `${k}=${v}`);
  }
});

test('adds, lists by date range, changes and deletes', async () => {
  const db = fakeDb();
  const a = await createReservation(db, ok);
  await createReservation(db, { ...ok, name: 'Early', time_min: 690 });
  await createReservation(db, { ...ok, name: 'Next year', date: '2027-01-02' });
  assert.deepEqual((await listReservations(db, '2026-12-01', '2026-12-31')).map((r) => r.name), ['Early', 'Kim Lee']);
  const b = await updateReservation(db, a.id, { ...ok, party: 8, notes: '' });
  assert.equal(b.party, 8);
  assert.equal(b.notes, '');
  await deleteReservation(db, a.id);
  assert.deepEqual((await listReservations(db, '2026-12-01', '2027-01-31')).map((r) => r.name), ['Early', 'Next year']);
  await assert.rejects(updateReservation(db, a.id, ok), { status: 404 });
  await assert.rejects(listReservations(db, 'x', '2026-12-31'), { status: 400 });
});
