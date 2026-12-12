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
  await assert.rejects(saveFeedback(db, 'WEB-1', 'tok', { rating: 6 }), { status: 400 });
  await saveFeedback(db, 'WEB-1', 'tok', { rating: 3, comment: '  Slow page ' });
  await saveFeedback(db, 'WEB-1', 'tok', { rating: 4, comment: 'Easy' });
  await saveFeedback(db, 'WEB-2', 'tok2', { rating: 5 });
  const list = await listFeedback(db);
  assert.equal(list.feedback.length, 2);
  const one = list.feedback.find((f) => f.order_id === 'WEB-1');
  assert.deepEqual([one.rating, one.comment, one.customer_name, one.delivery_type], [4, 'Easy', 'Kim', 'pickup']);
  assert.equal(list.average_90d, 4.5);
});
