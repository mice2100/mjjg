import test from 'node:test';
import assert from 'node:assert/strict';
import { STAFF_PAGE, staffRedirect } from './staffHost.js';

test('staff pages on the public domain go to w2, elsewhere they are served', () => {
  for (const host of ['mjjadegarden.com', 'www.mjjadegarden.com']) {
    assert.equal(staffRedirect(new URL(`https://${host}/jadmin/?a=1`)), 'https://w2.mjjadegarden.com/jadmin/?a=1');
  }
  assert.equal(staffRedirect(new URL('https://w2.mjjadegarden.com/pos/')), null);
  assert.equal(staffRedirect(new URL('http://localhost:8787/staff/')), null);
  assert.ok(STAFF_PAGE.test('/pos/') && !STAFF_PAGE.test('/staff-app/js/core.js') && !STAFF_PAGE.test('/order/'));
});
