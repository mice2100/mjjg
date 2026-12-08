// How WordPress (WooCommerce) orders look to staff and on the slips (transition period only).
// The old site has other dish names, codes (its V4 is our V5), option texts and 24-hour times. They are
// translated when an order is shown, so D1 keeps what WordPress sent and older imports are right too.
// Dishes are matched by name, never by code.

import { getMenu } from './menu.js';
import { taxOn } from './util.js';
import { localClock, orderSlot, timeLabel } from '../../web/src/lib/slots.js';

const bare = (name) => String(name || '').replace(/^[A-Z]{1,2}\d+[A-Za-z]?\.?\s+/, '').toLowerCase().trim();
const ALIAS = {
  'singapore fried rice noodle': 107,
  'supreme soy sauce & green onions low mein': 54,
};
let names = null;
function findDish(name) {
  if (!names) {
    names = new Map();
    for (const m of getMenu()) if (!names.has(bare(m.name))) names.set(bare(m.name), m);
    for (const m of getMenu()) names.set(m.name.toLowerCase(), m);
  }
  const b = bare(name);
  return names.get(String(name || '').toLowerCase().trim()) || names.get(b) || names.get(`${b} (crispy)`)
    || (ALIAS[b] && getMenu().find((m) => m.id === ALIAS[b])) || null;
}

// "CKB OR S/S PK: Chicken Balls" -> the choice alone, under the POS option group (so Reorder keeps it).
// Other labels stay: "Sauce: No" needs its label.
const LABELS = [[/^spicy? level$/i, 'spice'], [/^ckb or s\/s pk$/i, 'dinner_meat'], [/^noodle type$/i, 'wc']];
function viewMod(m) {
  const label = m.group && m.n.startsWith(`${m.group}: `) ? m.group : '';
  const known = label && LABELS.find(([re]) => re.test(label));
  return known ? { ...m, g: known[1], n: m.n.slice(label.length + 2).replace(/\s*\((soft|big)[^)]*\)\s*$/i, '') } : m;
}

export function viewItem(it) {
  let mods = (it.mods || []).map(viewMod);
  let name = it.name;
  // One old dish for two of ours: the noodle the customer picked decides. Many orders have none: never guess.
  const either = /^(.+?) low m(?:ei|ie)n or shanghai nood/i.exec(bare(name));
  if (either) {
    const pick = mods.find((m) => /^(low mein|shanghai noodles?)$/i.test(m.n));
    const dish = either[1].replace(/\b[a-z]/g, (c) => c.toUpperCase());
    name = `${dish} ${!pick ? 'Low Mein or Shanghai Noodles' : /^low/i.test(pick.n) ? 'Low Mein' : 'Shanghai Noodles'}`;
    if (findDish(name)) mods = mods.filter((m) => m !== pick);
  }
  const dish = findDish(name);
  name = dish?.name || name;
  if (mods.some((m) => m.g === 'spice')) name = name.replace(/ \(Hot\)$/, ''); // the customer picked the level
  return { ...it, id: dish?.id ?? null, code: dish?.code || '', name, mods };
}

/** "December 5, 2026 · 17:00 - 17:30" -> "Sat Dec 5 · 5:00 – 5:30 PM", without the day when it is the day of the order. */
export function viewSlot(text, createdAt) {
  const raw = String(text || '');
  const t = /(?:^|·)\s*(\d{1,2}):(\d{2})\s*[-–]\s*(\d{1,2}):(\d{2})\s*$/.exec(raw);
  if (!t) return raw;
  const from = timeLabel(t[1] * 60 + Number(t[2])), to = timeLabel(t[3] * 60 + Number(t[4]));
  const time = `${from.slice(-2) === to.slice(-2) ? from.slice(0, -3) : from} – ${to}`;
  if (!raw.includes('·')) return time;
  const day = raw.slice(0, raw.lastIndexOf('·')).trim();
  if (!/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d/i.test(day)) return `${day} · ${time}`; // a day we cannot read stays as it came
  const { ymd } = orderSlot(raw, createdAt);
  if (ymd === localClock(createdAt).ymd) return time;
  const d = new Date(`${ymd}T00:00:00Z`).toUTCString(); // "Sat, 05 Dec 2026 …"
  return `${d.slice(0, 3)} ${d.slice(8, 11)} ${Number(d.slice(5, 7))} · ${time}`;
}

// WordPress has one note field. On a delivery, a note that is clearly for the driver goes under the address;
// anything that may be about the food (or is unclear) stays the order note, around the dishes.
const DRIVER = /\b(doors?|doorbell|porch|steps?|drive ?way|alley|entrance|buzz(er)?|ring|knock|dial|dail|call|text|leave|drop|hand it|meet|upstairs|downstairs|lobby|front desk|floor|apartment|apt|unit|suite|room|townhouse|house|building|complex|gate|dog)\b/i;
const FOOD = /\b(sauces?|rice|noodles?|mein|soups?|wontons?|eggs?|rolls?|chicken|beef|pork|shrimps?|balls?|ribs|vegetables?|veg|veggies|mushrooms?|onions?|peppers?|garlic|ginger|broccoli|nuts?|peanuts?|almonds?|cashews?|spicy|spice|mild|hot|salt|soy|msg|gluten|gf|celiac|allerg\w*|dairy|oil|crispy|extra|instead|substitute|cook\w*|fried|chopsticks|cutlery|forks?|napkins?|packages?|packets?|plum|cookies?|pop|coke|pepsi|food allergy|dish|combo|dinner for)\b/i;
export const isDriverNote = (note) => DRIVER.test(note) && !FOOD.test(note);

// The old site taxes the delivery fee: $6.31 + 11% = the $7 customers pay. Staff read and settle $7, so that tax
// moves from the tax line to the fee; the total stays the same. Fees that do not come out at whole dollars stay.
function viewFee({ delivery_fee_cents: fee, tax_cents: tax }) {
  const gross = fee + taxOn(fee);
  return fee > 0 && gross % 100 === 0 && gross - fee <= tax ? { delivery_fee_cents: gross, tax_cents: tax - (gross - fee) } : {};
}

/** Row fields as staff should read them; everything else on the row stays. */
export function wooView(row, items) {
  const driver = row.delivery_type === 'delivery' && !row.delivery_note && isDriverNote(row.customer_notes || '');
  return {
    row: { ...row, ...viewFee(row), delivery_time_slot: viewSlot(row.delivery_time_slot, row.created_at),
      ...(driver ? { customer_notes: '', delivery_note: row.customer_notes } : {}) },
    items: items.map(viewItem),
  };
}
