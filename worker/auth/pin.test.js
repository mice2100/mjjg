// Run: npm test
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { PIN_COOKIE, checkPinCookie, pinLogin, resetPinCache, setStaffPin, signOutAllTablets } from './pin.js';
import { requireStaff } from './staff.js';

// Just enough of D1 for the sync_state queries in pin.js.
function fakeDb() {
  const rows = new Map();
  return {
    rows,
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() { return rows.has(args[0]) ? { value: rows.get(args[0]) } : null; },
            async run() {
              if (sql.startsWith('INSERT')) rows.set(args[0], args[1]);
              else if (sql.startsWith('DELETE')) rows.delete(args[0]);
              return {};
            },
          };
        },
      };
    },
  };
}

let env;
beforeEach(() => { resetPinCache(); env = { DB: fakeDb(), SESSION_SECRET: 'test-secret-0123456789abcdef', ENVIRONMENT: 'production' }; });

const cookieReq = (setCookie) => new Request('https://x/api/pos/orders', { headers: { Cookie: setCookie.split(';')[0] } });

test('PIN rules: 6–8 digits, not trivial', async () => {
  await assert.rejects(setStaffPin(env.DB, '12345'), /6 to 8/);
  await assert.rejects(setStaffPin(env.DB, '111111'), /harder/);
  await assert.rejects(setStaffPin(env.DB, '123456'), /harder/);
  await setStaffPin(env.DB, '480215');
  assert.ok(!env.DB.rows.get('staff_pin').includes('480215'), 'only the hash is stored');
});

test('right PIN gives a cookie that signs in POS and kitchen, not admin', async () => {
  await setStaffPin(env.DB, '480215');
  const cookie = await pinLogin(env, '1.2.3.4', '480215');
  assert.ok(cookie.startsWith(`${PIN_COOKIE}=`) && cookie.includes('HttpOnly') && cookie.includes('Secure'));
  assert.ok(await checkPinCookie(cookieReq(cookie), env));
  assert.equal((await requireStaff(cookieReq(cookie), env, 'pos')).role, 'pos');
  assert.equal((await requireStaff(cookieReq(cookie), env, 'kitchen')).role, 'kitchen');
  await assert.rejects(requireStaff(cookieReq(cookie), env, 'admin'), (e) => e.status === 503 || e.status === 401);
});

test('no cookie → 401 that asks for the PIN', async () => {
  await assert.rejects(requireStaff(new Request('https://x/api/pos/orders'), env, 'pos'), (e) => e.status === 401 && e.extra.pin === true);
});

test('wrong PINs lock the address after 5 tries', async () => {
  await setStaffPin(env.DB, '480215');
  for (let i = 0; i < 4; i++) await assert.rejects(pinLogin(env, '9.9.9.9', '000001'), (e) => e.status === 401);
  await assert.rejects(pinLogin(env, '9.9.9.9', '000001'), (e) => e.status === 429);
  await assert.rejects(pinLogin(env, '9.9.9.9', '480215'), (e) => e.status === 429, 'locked even with the right PIN');
  assert.ok(await pinLogin(env, '5.5.5.5', '480215'), 'another address still works');
});

test('changing the PIN or signing out all tablets ends old cookies', async () => {
  await setStaffPin(env.DB, '480215');
  const c1 = await pinLogin(env, '1.2.3.4', '480215');
  await signOutAllTablets(env.DB);
  assert.equal(await checkPinCookie(cookieReq(c1), env), null);
  const c2 = await pinLogin(env, '1.2.3.4', '480215');
  await setStaffPin(env.DB, '902614');
  assert.equal(await checkPinCookie(cookieReq(c2), env), null);
  await assert.rejects(pinLogin(env, '1.2.3.4', '480215'), (e) => e.status === 401);
});

test('a forged cookie is refused', async () => {
  await setStaffPin(env.DB, '480215');
  const bad = await pinLogin({ ...env, SESSION_SECRET: 'some-other-secret-xxxxxxxxxxxx' }, '1.2.3.4', '480215');
  assert.equal(await checkPinCookie(cookieReq(bad), env), null);
});
