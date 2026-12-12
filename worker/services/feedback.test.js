// Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { listFeedback, saveFeedback } from './feedback.js';

function fakeDb() {
  const sql = new DatabaseSync(':memory:');
  sql.exec(`CREATE TABLE orders (id TEXT PRIMARY KEY, public_token TEXT, customer_name TEXT, delivery_type TEXT, total_cents INTEGER);
    INSERT INTO orders VALUES ('WEB-1', 'tok', 'Kim', 'pickup', 2500), ('WEB-2', 'tok2', 'Lee', 'delivery', 4000);`);
  sql.exec(readFileSync(new URL('../../migrations/0027_feedback.sql', import.meta.url), 'utf8'));
  const prepare = (q) => ({
    bind: (...p) => ({
      first: async () => sql.prepare(q).get(...p) ?? null,
      all: async () => ({ results: sql.prepare(q).all(...p) }),
      run: async () => sql.prepare(q).run(...p),
    }),
  });
  return { prepare };
}

test('only the customer can rate their order; once per order, changed when sent again', async () => {
  const db = fakeDb();
  await assert.rejects(saveFeedback(db, 'WEB-1', 'wrong', { rating: 5 }), { status: 404 });
  await assert.rejects(saveFeedback(db, 'WEB-1', 'tok', { rating: 4 }), { status: 400 }); // only Easy 5, OK 3, Hard 1
  await assert.rejects(saveFeedback(db, 'WEB-1', 'tok', { rating: 5, choices: ['Free food'] }), { status: 400 });
  await saveFeedback(db, 'WEB-1', 'tok', { rating: 1, comment: '  Slow page ' });
  await saveFeedback(db, 'WEB-1', 'tok', { rating: 3, choices: ['Paying online', 'Slow to load', 'Paying online'], comment: 'Easy' });
  await saveFeedback(db, 'WEB-2', 'tok2', { rating: 5, choices: ['All good'] });
  const list = await listFeedback(db);
  assert.equal(list.feedback.length, 2);
  const one = list.feedback.find((f) => f.order_id === 'WEB-1');
  assert.deepEqual([one.rating, one.choices, one.comment, one.customer_name], [3, ['Paying online', 'Slow to load'], 'Easy', 'Kim']);
  assert.equal(list.average_90d, 4);
  assert.deepEqual(list.ratings.map((r) => r.count), [1, 1, 0]);
  assert.deepEqual(list.choices.map((c) => c.choice), ['All good', 'Paying online', 'Slow to load']);
});
