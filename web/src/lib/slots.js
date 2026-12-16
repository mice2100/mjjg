// Pickup / delivery time slots, shared by the staff app (published at /js/slots.js) and the tests.
// Dependency-free ES module. Slots are 30 minutes, start on the hour or half hour, and only
// cover take-out & delivery hours. The constants are the defaults; managers change the weekly
// hours, closed dates and orders per half hour on /jadmin/ (worker/services/storeHours.js).
// Restaurant time is America/Regina = UTC-6 all year (no DST), see AGENTS.md rule 9.

export const SLOT_MINUTES = 30;
export const OPEN_FROM_MIN = 11 * 60; // 11:00
export const OPEN_TO_MIN = 20 * 60; // 20:00, the last slot ends here
export const CLOSED_WEEKDAYS = [1]; // Monday
const REGINA_OFFSET_MS = -6 * 3600 * 1000;
const DAY_MS = 86400 * 1000;
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEEKDAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function clock(min) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return { h12: h % 12 === 0 ? 12 : h % 12, mm: String(m).padStart(2, '0'), ap: h < 12 ? 'AM' : 'PM' };
}

/** 18:30 -> "6:30 – 7:00 PM" (both ends get a suffix only when they differ). */
export function slotLabel(startMin) {
  const a = clock(startMin);
  const b = clock(startMin + SLOT_MINUTES);
  return `${a.h12}:${a.mm}${a.ap === b.ap ? '' : ' ' + a.ap} – ${b.h12}:${b.mm} ${b.ap}`;
}

/**
 * Days that still have a free slot, starting with today: [{ ymd, label, isToday, slots:[{ start_min, label, value }] }].
 * Today starts at the next half hour after `now`; other days cover the whole day. Mondays are skipped.
 * `value` is what gets stored on the order: "6:30 – 7:00 PM" today, "Fri Nov 20 · 6:30 – 7:00 PM" later.
 */
export function getSlotDays(now = new Date(), { days = 5 } = {}) {
  const local = new Date(now.getTime() + REGINA_OFFSET_MS); // UTC fields now read as Regina clock time
  const nowMin = local.getUTCHours() * 60 + local.getUTCMinutes() + local.getUTCSeconds() / 60;
  const out = [];
  for (let i = 0; i < 14 && out.length < days; i++) {
    const d = new Date(local.getTime() + i * DAY_MS);
    if (CLOSED_WEEKDAYS.includes(d.getUTCDay())) continue;
    let first = OPEN_FROM_MIN;
    if (i === 0) first = Math.max(first, (Math.floor(nowMin / SLOT_MINUTES) + 1) * SLOT_MINUTES);
    const short = `${DOW[d.getUTCDay()]} ${MONTH[d.getUTCMonth()]} ${d.getUTCDate()}`;
    const slots = [];
    for (let s = first; s + SLOT_MINUTES <= OPEN_TO_MIN; s += SLOT_MINUTES) {
      slots.push({ start_min: s, label: slotLabel(s), value: i === 0 ? slotLabel(s) : `${short} · ${slotLabel(s)}` });
    }
    if (!slots.length) continue;
    out.push({ ymd: d.toISOString().slice(0, 10), label: i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : short, isToday: i === 0, slots });
  }
  return out;
}

// ---------- store hours set on /jadmin/ ----------
// settings = { weekly: 7 × { open, from, to } (index 0 = Sunday, minutes), closures: [{ from, to, note }] (YYYY-MM-DD, both included),
//              limit: orders per half hour, or null for no limit,
//              slot_limits: { <scope>: { <slot start minute>: orders } } for half hours with their own number;
//              scope = a date (YYYY-MM-DD), a weekday ('0'–'6') or 'all'. 0 = no website orders in that half hour }

export const DELIVERY_LEAD_MIN = 45; // POS: a chosen delivery time is never sooner than this
// Website wait (owner, 2026-12-11): set on /jadmin/ (Opening Hours → "Website wait"), saved with the hours as
// web_pickup_min / web_delivery_min. These are the defaults and the choices offered there.
export const WEB_PICKUP_LEAD_MIN = 45;
export const WEB_DELIVERY_LEAD_MIN = 60;
export const WEB_WAIT_CHOICES = { pickup: [20, 25, 30, 35, 40, 45, 60, 75, 90], delivery: [45, 60, 75, 90, 105, 120] };
/** The website's shortest wait in minutes now, for 'pickup' or 'delivery'. */
export const webWait = (settings, deliveryType) => (deliveryType === 'delivery'
  ? settings?.web_delivery_min ?? WEB_DELIVERY_LEAD_MIN
  : settings?.web_pickup_min ?? WEB_PICKUP_LEAD_MIN);

export const DEFAULT_HOURS = {
  weekly: DOW.map((_, d) => ({ open: !CLOSED_WEEKDAYS.includes(d), from: OPEN_FROM_MIN, to: OPEN_TO_MIN })),
  closures: [],
  limit: null,
  web_pickup_min: WEB_PICKUP_LEAD_MIN,
  web_delivery_min: WEB_DELIVERY_LEAD_MIN,
  slot_limits: {},
};

/** Restaurant date and minute of the day: { ymd, min }. */
export function localClock(date) {
  const d = new Date(new Date(date).getTime() + REGINA_OFFSET_MS);
  return { ymd: d.toISOString().slice(0, 10), min: d.getUTCHours() * 60 + d.getUTCMinutes() };
}

/** 11 * 60 -> "11:00 AM" */
export function timeLabel(min) {
  const c = clock(min);
  return `${c.h12}:${c.mm} ${c.ap}`;
}

export const closureOn = (settings, ymd) => settings.closures.find((c) => c.from <= ymd && ymd <= c.to) || null;

/** Opening hours of one day: { from, to } in minutes, or null when closed. */
export function hoursOn(settings, ymd) {
  const day = settings.weekly[new Date(`${ymd}T00:00:00Z`).getUTCDay()];
  return day.open && !closureOn(settings, ymd) ? { from: day.from, to: day.to } : null;
}

/** Orders one half hour may take (null = no limit). The most specific number wins: date, weekday, every day, usual limit. */
export function limitAt(settings, ymd, startMin) {
  const own = settings.slot_limits || {};
  for (const scope of [ymd, String(new Date(`${ymd}T00:00:00Z`).getUTCDay()), 'all']) {
    const n = own[scope]?.[startMin];
    if (n != null) return n;
  }
  return settings.limit;
}

const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

function dayName(ymd) {
  const d = new Date(`${ymd}T00:00:00Z`);
  return `${DOW[d.getUTCDay()]} ${MONTH[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

/**
 * The half hour an order belongs to: { ymd, min }. Reads every time text the orders carry:
 * "6:30 – 7:00 PM", "Fri Nov 20 · 6:30 – 7:00 PM", "1:05 PM (in 20 min)", WordPress "Thu, Nov 26 · 17:00 - 17:30"
 * and "December 5, 2026 · 17:00 - 17:30".
 * Anything else (ASAP, Pick Up) is the half hour in which the order was placed.
 */
export function orderSlot(text, createdAt) {
  const placed = localClock(createdAt);
  let { ymd, min } = placed;
  const raw = String(text || '');
  const dot = raw.lastIndexOf('·');
  const day = dot > 0 && /([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?\s*$/.exec(raw.slice(0, dot));
  const month = day ? MONTH.findIndex((m) => m.toLowerCase() === day[1].toLowerCase()) : -1;
  if (month >= 0) {
    const on = (year) => `${year}-${String(month + 1).padStart(2, '0')}-${day[2].padStart(2, '0')}`;
    const year = Number(placed.ymd.slice(0, 4));
    ymd = day[3] ? on(day[3]) : on(year) < addDays(placed.ymd, -180) ? on(year + 1) : on(year);
  }
  const t = /^\s*(\d{1,2}):(\d{2})\s*(AM|PM)?(?:\s*[–-]\s*\d{1,2}:\d{2}\s*(AM|PM)?)?/i.exec(raw.slice(dot + 1));
  if (t) {
    const ap = (t[3] || t[4] || '').toUpperCase();
    min = (ap ? (Number(t[1]) % 12) + (ap === 'PM' ? 12 : 0) : Number(t[1])) * 60 + Number(t[2]);
  }
  return { ymd, min: Math.floor(min / SLOT_MINUTES) * SLOT_MINUTES };
}

/** Nobody is promised "ASAP" (owner, 2026-12): an order without a chosen time is ready this long after it was placed. */
// Pickup (owner, 2026-12): 15 min at the least on the POS (staff see that a small order is quick).
// Website: the wait set on /jadmin/ (webWait), stored on each order (orders.web_wait_min); older orders 45 / 60.
export const PICKUP_LEAD_MIN = 15;
/** wait: the minutes stored on a website order, if any. */
export const leadMin = (deliveryType, web = false, wait = null) => (wait > 0 ? wait : deliveryType === 'delivery' ? (web ? WEB_DELIVERY_LEAD_MIN : DELIVERY_LEAD_MIN) : web ? WEB_PICKUP_LEAD_MIN : PICKUP_LEAD_MIN);
export const soonText = (deliveryType, web = false, wait = null) => `${leadMin(deliveryType, web, wait)}${deliveryType === 'delivery' ? '+' : ''} min`;
/** Times counted in minutes: "3:28 PM (in 25 min)", "4:00 PM (in 45+ min)". */
export const isQuickTime = (text) => /\(in \d+\+? min\)/.test(text || '');

/** Pickup time when the customer is already there (owner, 2026-12): stored as it is, without a clock time. */
export const WAITING = 'Waiting Outside';

/** The time staff see and slips print. Orders stored without one ("ASAP", "Pick Up") get the clock time; web = a website order. */
export function shownSlot(text, deliveryType, placedAt, web = false, wait = null) {
  if (deliveryType === 'dinein' || text === WAITING || /\d/.test(text || '')) return text || '';
  const min = localClock(placedAt).min + leadMin(deliveryType, web, wait);
  return `${timeLabel(min % 1440)} (in ${soonText(deliveryType, web, wait)})`;
}

/** A chosen time with its day, also for today: "Tue Dec 8 · 6:30 – 7:00 PM". */
export function slotDateText(text, createdAt) {
  const raw = String(text || '');
  return isQuickTime(raw) || raw.includes('·') || !/\d/.test(raw) ? raw : `${dayName(localClock(createdAt).ymd)} · ${raw}`;
}

/** Ordered ahead: for another day, or for a time an hour or more after the order was placed. */
export function isPreOrder(text, createdAt) {
  if (!/\d/.test(text || '') || isQuickTime(text)) return false;
  const placed = localClock(createdAt), slot = orderSlot(text, createdAt);
  return slot.ymd > placed.ymd || (slot.ymd === placed.ymd && slot.min - placed.min >= 60);
}

/** Website customers may also order for one of the next open days, up to this many days ahead (owner, 2026-12-16). */
export const WEB_DAYS_AHEAD = 7;

/**
 * What the website may offer right now. counts: Map(slot start minute -> orders) for today, and
 * Map('YYYY-MM-DD|minute' -> orders) for later days (countTodaySlots in worker/services/storeHours.js).
 * { open, message, asap, slots: [{ start_min, label, full, delivery }], days }: ASAP fills the current half hour;
 * the slots are the later half hours of today (delivery: far enough ahead for a delivery). Today's orders are taken
 * only during opening hours. days: the next open days, [{ ymd, label, slots: [{ start_min, label, full, delivery, value }] }],
 * whole days, also when today is closed; `value` is the text stored on the order ("Wed Dec 17 · 6:30 – 7:00 PM").
 */
export function orderTimes(settings, counts, now = new Date()) {
  const { ymd, min } = localClock(now);
  const hours = hoursOn(settings, ymd);
  const isFull = (start, day = ymd) => {
    const limit = limitAt(settings, day, start);
    return limit != null && ((day === ymd ? counts.get(start) : counts.get(`${day}|${start}`)) || 0) >= limit;
  };
  const days = [];
  for (let i = 1; i <= WEB_DAYS_AHEAD; i++) {
    const day = addDays(ymd, i), h = hoursOn(settings, day);
    if (!h) continue;
    const slots = [];
    for (let s = Math.ceil(h.from / SLOT_MINUTES) * SLOT_MINUTES; s + SLOT_MINUTES <= h.to; s += SLOT_MINUTES) {
      slots.push({ start_min: s, label: slotLabel(s), full: isFull(s, day), delivery: true, value: `${dayName(day)} · ${slotLabel(s)}` });
    }
    if (slots.length) days.push({ ymd: day, label: i === 1 ? `Tomorrow, ${dayName(day)}` : dayName(day), slots });
  }
  const pickupWait = webWait(settings, 'pickup'), deliveryWait = webWait(settings, 'delivery');
  if (hours && min >= hours.from && min < hours.to) {
    const current = Math.floor(min / SLOT_MINUTES) * SLOT_MINUTES;
    const slots = [];
    for (let s = current + SLOT_MINUTES; s + SLOT_MINUTES <= hours.to; s += SLOT_MINUTES) {
      if (s - min < pickupWait) continue; // the website's shortest pickup time
      slots.push({ start_min: s, label: slotLabel(s), full: isFull(s), delivery: s - min >= deliveryWait });
    }
    return { open: true, message: '', asap: !isFull(current), slots, days, wait: { pickup: pickupWait, delivery: deliveryWait } };
  }
  let message;
  if (hours && min < hours.from) message = `Online ordering opens today at ${timeLabel(hours.from)}.`;
  else {
    const closure = closureOn(settings, ymd);
    message = closure ? `The restaurant is closed today${closure.note ? ` (${closure.note})` : ''}.` : hours ? 'Online ordering is closed for today.'
      : `The restaurant is closed on ${WEEKDAY[new Date(`${ymd}T00:00:00Z`).getUTCDay()]}s.`;
    for (let i = 1; i <= 120; i++) {
      const next = addDays(ymd, i), h = hoursOn(settings, next);
      if (!h) continue;
      message += ` We will be taking orders again ${i === 1 ? 'tomorrow' : dayName(next)} at ${timeLabel(h.from)}.`;
      break;
    }
  }
  return { open: false, message, asap: false, slots: [], days, wait: { pickup: pickupWait, delivery: deliveryWait } };
}
