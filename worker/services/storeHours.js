// When the website takes orders: weekly hours, closed dates and how many orders fit in one half hour.
// Managers change them on /jadmin/. Stored as JSON in D1 sync_state ('store_hours'); the time rules are
// in web/src/lib/slots.js (shared with the staff app).
// Only website orders are held to this. Phone, counter and WordPress orders are never refused, but
// their pickups and deliveries count toward the half hour, because the kitchen cooks them too.

import { HttpError } from '../lib/http.js';
import { cleanText, nowIso } from '../lib/util.js';
import { DEFAULT_HOURS, SLOT_MINUTES, WEB_WAIT_CHOICES, localClock, orderSlot, orderTimes, slotLabel, webWait } from '../../web/src/lib/slots.js';

const KEY = 'store_hours';
const AWAITING_HOLD_MIN = 20; // an unpaid checkout keeps its place this long (a Clover page lasts 15 minutes)
const SCHEDULE_AHEAD_DAYS = 62; // the POS calendar books up to 60 days ahead

export async function getStoreHours(db) {
  const row = await db.prepare('SELECT value FROM sync_state WHERE key = ?').bind(KEY).first();
  if (!row) return DEFAULT_HOURS;
  return { ...DEFAULT_HOURS, ...JSON.parse(row.value) };
}

const isYmd = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toString() !== 'Invalid Date' && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);

// Half hours with their own number (see slots.js limitAt). Empty scopes and past dates are dropped.
function cleanSlotLimits(input, today) {
  const bad = () => new HttpError(400, 'Orders for a time slot must be a number from 0 to 200, or empty for the usual number.');
  if (input == null) return {};
  if (typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length > 40) throw bad();
  const out = {};
  for (const [scope, slots] of Object.entries(input)) {
    if (!(scope === 'all' || /^[0-6]$/.test(scope) || isYmd(scope)) || !slots || typeof slots !== 'object') throw bad();
    if (isYmd(scope) && scope < today) continue;
    const clean = {};
    for (const [key, n] of Object.entries(slots)) {
      const start = Number(key);
      if (!Number.isInteger(start) || start < 0 || start >= 24 * 60 || start % SLOT_MINUTES || !Number.isInteger(n) || n < 0 || n > 200) throw bad();
      clean[start] = n;
    }
    if (Object.keys(clean).length) out[scope] = clean;
  }
  return out;
}

export function cleanStoreHours(body, today = localClock(new Date()).ymd) {
  if (!Array.isArray(body?.weekly) || body.weekly.length !== 7) throw new HttpError(400, 'Opening hours need all seven days.');
  const weekly = body.weekly.map((d) => {
    const from = Number(d?.from), to = Number(d?.to);
    const ok = (m) => Number.isInteger(m) && m >= 0 && m <= 24 * 60 && m % SLOT_MINUTES === 0;
    if (!ok(from) || !ok(to) || from >= to) throw new HttpError(400, 'Each day must open before it closes, on the hour or half hour.');
    return { open: d.open === true, from, to };
  });
  if (!Array.isArray(body.closures) || body.closures.length > 100) throw new HttpError(400, 'Invalid closed dates.');
  const closures = body.closures
    .map((c) => {
      const from = String(c?.from || ''), to = String(c?.to || from);
      if (!isYmd(from) || !isYmd(to)) throw new HttpError(400, 'Enter a valid closed date.');
      if (to < from) throw new HttpError(400, 'The last closed day cannot be before the first.');
      return { from, to, note: cleanText(c.note, 60) };
    })
    .filter((c) => c.to >= today) // past closures are no longer needed
    .sort((a, b) => a.from.localeCompare(b.from));
  const limit = body.limit == null || body.limit === '' ? null : Number(body.limit);
  if (limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > 200)) throw new HttpError(400, 'Orders per half hour must be a number from 1 to 200, or empty for no limit.');
  // Website wait (owner, 2026-12-11): one of the offered choices; missing = the default.
  const wait = (key, list, fallback) => {
    if (body[key] == null) return fallback;
    const n = Number(body[key]);
    if (!list.includes(n)) throw new HttpError(400, 'Choose a website wait from the list.');
    return n;
  };
  return {
    weekly, closures, limit, slot_limits: cleanSlotLimits(body.slot_limits, today),
    web_pickup_min: wait('web_pickup_min', WEB_WAIT_CHOICES.pickup, DEFAULT_HOURS.web_pickup_min),
    web_delivery_min: wait('web_delivery_min', WEB_WAIT_CHOICES.delivery, DEFAULT_HOURS.web_delivery_min),
  };
}

export async function saveStoreHours(db, body) {
  const settings = cleanStoreHours(body);
  await db
    .prepare('INSERT INTO sync_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
    .bind(KEY, JSON.stringify(settings), nowIso())
    .run();
  return settings;
}

/**
 * Pickup and delivery orders per half hour: Map(start minute -> orders) for today, and
 * Map('YYYY-MM-DD|start minute' -> orders) for later days (orders placed ahead).
 * mine: { id, token } leaves out the customer's own unpaid order, so trying again keeps the same time.
 */
export async function countTodaySlots(db, now = new Date(), mine = {}) {
  const { ymd } = localClock(now);
  const dayStart = new Date(`${ymd}T06:00:00Z`).getTime(); // midnight in Moose Jaw (UTC-6)
  const iso = (ms) => new Date(ms).toISOString();
  const { results } = await db
    .prepare(
      `SELECT delivery_time_slot, created_at FROM orders
       WHERE created_at >= ? AND (created_at >= ? OR delivery_time_slot LIKE '%·%')
         AND delivery_type IN ('pickup', 'delivery') AND status != 'cancelled' AND payment_status != 'expired'
         AND (payment_status != 'awaiting' OR created_at >= ?)
         AND NOT (payment_status = 'awaiting' AND id = ? AND COALESCE(public_token, '') = ?)`
    )
    .bind(iso(dayStart - SCHEDULE_AHEAD_DAYS * 86400000), iso(dayStart), iso(now.getTime() - AWAITING_HOLD_MIN * 60000), String(mine.id || ''), String(mine.token || '-'))
    .all();
  const counts = new Map();
  for (const row of results) {
    const slot = orderSlot(row.delivery_time_slot, row.created_at);
    const key = slot.ymd === ymd ? slot.min : slot.ymd > ymd ? `${slot.ymd}|${slot.min}` : null;
    if (key != null) counts.set(key, (counts.get(key) || 0) + 1);
  }
  return counts;
}

export async function currentOrderTimes(db, { now = new Date(), mine } = {}) {
  const settings = await getStoreHours(db);
  const counts = settings.limit == null && !Object.keys(settings.slot_limits).length ? new Map() : await countTodaySlots(db, now, mine);
  return { settings, times: orderTimes(settings, counts, now) };
}

/**
 * Checks the time a website order asks for ('asap' or a slot's start minute; day: 'YYYY-MM-DD' for a later day,
 * empty for today) and returns the text to store on the order ('' = the shortest time: the website wait set on /jadmin/, `webWait`). Throws 409 { slot_error: true } when the store is
 * closed or that half hour is full; the customer then picks another time (we never move it silently).
 * Two customers pressing the button in the same instant can exceed the limit by one; that is accepted.
 */
export async function reserveOrderTime(db, wanted, deliveryType, now = new Date(), day = '') {
  const { times } = await currentOrderTimes(db, { now });
  const refuse = (message) => new HttpError(409, message, { slot_error: true });
  if (day && day !== localClock(now).ymd) { // ordered ahead for another day (owner, 2026-12-16)
    const later = times.days.find((d) => d.ymd === day);
    const slot = later?.slots.find((s) => s.start_min === Number(wanted));
    if (!later) throw refuse('We are not taking orders for that day. Please choose another day.');
    if (!slot || slot.full) throw refuse('That time is no longer available. Please choose another time.');
    return slot.value;
  }
  if (!times.open) throw refuse(times.message);
  const usable = times.slots.filter((s) => !s.full && (deliveryType !== 'delivery' || s.delivery));
  const next = usable.length ? ` The next open time is ${usable[0].label}.` : ' There are no open times left today.';
  if (wanted == null || wanted === '' || wanted === 'asap') {
    if (!times.asap) throw refuse(`We are very busy right now.${next}`);
    return '';
  }
  const slot = usable.find((s) => s.start_min === Number(wanted));
  if (!slot) throw refuse(`That time is no longer available.${times.asap ? ' Please choose another time.' : next}`);
  return slot.label;
}

/** POS staff change only the website wait, for 'pickup' or 'delivery' (owner, 2026-12); the other settings stay. */
export async function setWebWait(db, body) {
  const type = body?.type, n = body?.minutes;
  if (!Object.hasOwn(WEB_WAIT_CHOICES, type) || !WEB_WAIT_CHOICES[type].includes(n)) throw new HttpError(400, 'Choose a website wait from the list.');
  const settings = await saveStoreHours(db, { ...(await getStoreHours(db)), [`web_${type}_min`]: n });
  return { pickup: webWait(settings, 'pickup'), delivery: webWait(settings, 'delivery') };
}

/** The website's wait in minutes right now for 'pickup' or 'delivery', kept on each website order. */
export async function currentWebWait(db, deliveryType) {
  return webWait(await getStoreHours(db), deliveryType);
}

/** For the admin screen: the settings plus today's half hours with their order counts. */
export async function storeHoursStatus(db, now = new Date()) {
  const settings = await getStoreHours(db);
  const counts = await countTodaySlots(db, now);
  const today = [...counts].sort((a, b) => a[0] - b[0]).map(([start_min, orders]) => ({ start_min, label: slotLabel(start_min), orders }));
  const { open, message } = orderTimes(settings, counts, now);
  return { settings, today, open, message };
}
