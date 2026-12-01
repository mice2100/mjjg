// Store PIN sign-in for the POS (/pos/) and kitchen (/staff/) tablets, so staff need no email.
//
// - The PIN (4 digits) is set by a manager on the admin site (/jadmin/, still behind Cloudflare
//   Access). Only a PBKDF2 hash is stored, in D1 sync_state ('staff_pin').
// - A correct PIN gives that browser an HttpOnly cookie (jg_staff, HS256 with SESSION_SECRET) valid
//   for 15 days, renewed while the tablet is in use, so a tablet that is used daily never signs out.
// - Changing the PIN or "Sign out all tablets" bumps a version number: every cookie stops working.
// - Wrong PINs: 5 from one address lock that address for 15 minutes; 30 from anywhere within an hour
//   lock PIN sign-in for everyone for an hour (managers can still use the admin site).

import { SignJWT, jwtVerify } from 'jose';
import { HttpError, getCookie, isDev } from '../lib/http.js';

export const PIN_COOKIE = 'jg_staff';
export const PIN_ROLES = ['kitchen', 'pos'];
const MAX_AGE = 15 * 24 * 3600;
const RENEW_AFTER = 24 * 3600; // re-issue the cookie once a day while in use
const ITERATIONS = 100000; // the Workers maximum for PBKDF2
const IP_LIMIT = 5, IP_LOCK_MS = 15 * 60 * 1000;
const ALL_LIMIT = 30, ALL_WINDOW_MS = 60 * 60 * 1000;
const KEY = 'staff_pin';
// Random, so a cookie from an old PIN can never match again (even if the record were re-created).
const newVersion = () => hex(crypto.getRandomValues(new Uint8Array(8)));

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (s) => new Uint8Array(s.match(/../g).map((h) => parseInt(h, 16)));

async function hashPin(pin, saltHex) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: unhex(saltHex), iterations: ITERATIONS }, key, 256));
}

function sameText(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function readState(db, key) {
  const row = await db.prepare('SELECT value FROM sync_state WHERE key = ?').bind(key).first();
  try { return row ? JSON.parse(row.value) : null; } catch { return null; }
}
const writeState = (db, key, value) => db.prepare(
  'INSERT INTO sync_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
).bind(key, JSON.stringify(value), new Date().toISOString()).run();

// The PIN record is read on every POS/kitchen request; keep it for 30 s per isolate.
let cache = null;
async function pinRecord(db) {
  if (cache && cache.db === db && Date.now() - cache.at < 30000) return cache.rec;
  const rec = await readState(db, KEY);
  cache = { db, at: Date.now(), rec };
  return rec;
}
export const resetPinCache = () => { cache = null; };

export async function pinStatus(db) {
  const rec = await readState(db, KEY);
  return { set: Boolean(rec?.hash), changed_at: rec?.changed_at || null };
}

export async function setStaffPin(db, pin) {
  if (typeof pin !== 'string' || !/^\d{4}$/.test(pin)) throw new HttpError(400, 'The PIN must be 4 digits');
  if (/^(\d)\1+$/.test(pin) || '0123456789'.includes(pin) || '9876543210'.includes(pin)) throw new HttpError(400, 'Choose a PIN that is harder to guess');
  const old = await readState(db, KEY);
  const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
  await writeState(db, KEY, { hash: await hashPin(pin, salt), salt, v: newVersion(), changed_at: new Date().toISOString() });
  resetPinCache();
}

export async function signOutAllTablets(db) {
  const old = await readState(db, KEY);
  if (!old?.hash) throw new HttpError(409, 'No PIN is set');
  await writeState(db, KEY, { ...old, v: newVersion() });
  resetPinCache();
}

function secretKey(env) {
  if (!env.SESSION_SECRET) throw new HttpError(503, 'PIN sign-in is not configured');
  return new TextEncoder().encode(env.SESSION_SECRET);
}
const cookieAttrs = (env) => `Path=/; HttpOnly; SameSite=Strict${isDev(env) ? '' : '; Secure'}`;

async function issueCookie(env, v) {
  const token = await new SignJWT({ scope: 'staff-pin', v })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(`${MAX_AGE}s`)
    .sign(secretKey(env));
  return `${PIN_COOKIE}=${token}; Max-Age=${MAX_AGE}; ${cookieAttrs(env)}`;
}
export const clearPinCookie = (env) => `${PIN_COOKIE}=; Max-Age=0; ${cookieAttrs(env)}`;

// → null (no valid PIN sign-in) or { renew: <Set-Cookie value or null> }. Never throws for a bad cookie.
export async function checkPinCookie(request, env) {
  const token = getCookie(request, PIN_COOKIE);
  if (!token || !env.SESSION_SECRET) return null;
  let payload;
  try {
    ({ payload } = await jwtVerify(token, secretKey(env), { algorithms: ['HS256'] }));
  } catch {
    return null;
  }
  if (payload.scope !== 'staff-pin') return null;
  const rec = await pinRecord(env.DB);
  if (!rec?.hash || payload.v !== rec.v) return null;
  const age = Date.now() / 1000 - (payload.iat || 0);
  return { renew: age > RENEW_AFTER ? await issueCookie(env, rec.v) : null };
}

export const hasPin = async (db) => Boolean((await pinRecord(db))?.hash);

// POST /api/pin/login {pin} → Set-Cookie, or 401 / 429 (locked).
export async function pinLogin(env, ip, pin) {
  const db = env.DB;
  const now = Date.now();
  const ipKey = `pin_fail:${ip || 'unknown'}`;
  const [rec, mine, all] = await Promise.all([readState(db, KEY), readState(db, ipKey), readState(db, 'pin_fail:all')]);
  if (!rec?.hash) throw new HttpError(503, 'No PIN has been set yet. A manager sets it on the admin site.');
  const allFails = all && now - all.since < ALL_WINDOW_MS ? all.n : 0;
  if (allFails >= ALL_LIMIT) throw new HttpError(429, 'Too many wrong PINs. PIN sign-in is paused for an hour.');
  if (mine?.until && mine.until > now) {
    throw new HttpError(429, `Too many wrong PINs. Try again in ${Math.ceil((mine.until - now) / 60000)} min.`);
  }
  const ok = typeof pin === 'string' && /^\d{1,12}$/.test(pin) && sameText(await hashPin(pin, rec.salt), rec.hash);
  if (!ok) {
    const n = (mine && !(mine.until && mine.until <= now) ? mine.n : 0) + 1;
    await Promise.all([
      writeState(db, ipKey, { n: n >= IP_LIMIT ? 0 : n, until: n >= IP_LIMIT ? now + IP_LOCK_MS : 0 }),
      writeState(db, 'pin_fail:all', { n: allFails + 1, since: allFails ? all.since : now }),
    ]);
    if (n >= IP_LIMIT) throw new HttpError(429, 'Too many wrong PINs. Try again in 15 min.');
    throw new HttpError(401, `Wrong PIN (${IP_LIMIT - n} ${IP_LIMIT - n === 1 ? 'try' : 'tries'} left)`);
  }
  if (mine) await db.prepare('DELETE FROM sync_state WHERE key = ?').bind(ipKey).run();
  return issueCookie(env, rec.v);
}
