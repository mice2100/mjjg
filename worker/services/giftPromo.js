// Free gift promotion: settings (admin site) and the gift line on orders. The rules are in
// web/src/lib/gift.js (shared with the website and the POS). Stored in D1 sync_state 'gift_promo'.
// A gift line is a menu dish at $0: {id, code, name, price_cents: 0, qty (the level's), free: true, gift: true}.
// Opt-in (owner, 2026-12): the customer chooses to take it (website `want_gift`, POS `gift`). Nobody sends
// the line itself: the server adds it, removes it, or changes it on every save.

import { HttpError } from '../lib/http.js';
import { getMenuItem } from '../lib/menu.js';
import { nowIso } from '../lib/util.js';
import { MAX_GIFT_QTY, MAX_TIERS, giftFor, giftQty } from '../../web/src/lib/gift.js';

const KEY = 'gift_promo';
export const NO_PROMO = { on: false, from: '', to: '', tiers: [] };

export async function getGiftPromo(db) {
  const row = await db.prepare('SELECT value FROM sync_state WHERE key = ?').bind(KEY).first();
  try {
    return row ? { ...NO_PROMO, ...JSON.parse(row.value) } : NO_PROMO;
  } catch {
    return NO_PROMO;
  }
}

const isYmd = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);

export function cleanGiftPromo(body) {
  const from = String(body?.from || ''), to = String(body?.to || '');
  if ((from && !isYmd(from)) || (to && !isYmd(to))) throw new HttpError(400, 'Enter valid dates, or leave them empty.');
  if (from && to && to < from) throw new HttpError(400, 'The last day cannot be before the first day.');
  if (!Array.isArray(body?.tiers) || body.tiers.length > MAX_TIERS) throw new HttpError(400, `Up to ${MAX_TIERS} gift levels.`);
  const tiers = body.tiers.map((t) => {
    const min = Math.round(Number(t?.min_cents));
    if (!(Number.isInteger(min) && min >= 100 && min <= 100000)) throw new HttpError(400, 'Each level needs an amount from $1 to $1000.');
    if (!getMenuItem(t?.item_id)) throw new HttpError(400, 'Choose a dish from the menu for each level.');
    const qty = Number(t?.qty ?? 1);
    if (!(Number.isInteger(qty) && qty >= 1 && qty <= MAX_GIFT_QTY)) throw new HttpError(400, `Each level gives 1 to ${MAX_GIFT_QTY} of its dish.`);
    return { min_cents: min, item_id: Number(t.item_id), qty };
  }).sort((a, b) => a.min_cents - b.min_cents);
  if (new Set(tiers.map((t) => t.min_cents)).size !== tiers.length) throw new HttpError(400, 'Two levels have the same amount.');
  const on = body.on === true;
  if (on && !tiers.length) throw new HttpError(400, 'Add at least one gift level before turning the promotion on.');
  return { on, from, to, tiers };
}

export async function saveGiftPromo(db, body) {
  const promo = cleanGiftPromo(body);
  await db
    .prepare('INSERT INTO sync_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
    .bind(KEY, JSON.stringify(promo), nowIso())
    .run();
  return promo;
}

/** The $0 gift line for a tier, or null when its dish is no longer on the menu. */
export function giftLine(tier) {
  const item = tier && getMenuItem(tier.item_id);
  return item ? { id: item.id, code: item.code, name: item.name, price_cents: 0, qty: giftQty(tier), free: true, gift: true } : null;
}

/** For the website quote: the gift line the order earns (offered; added only if the customer wants it) and the next level. */
export function webGift(promo, ctx) {
  const { tier, next } = giftFor(promo, ctx);
  const line = giftLine(tier);
  const nextItem = next && getMenuItem(next.item_id);
  return {
    line,
    next: nextItem ? { name: nextItem.name, qty: giftQty(next), min_cents: next.min_cents, short_cents: next.short_cents } : null,
  };
}

/**
 * POS: lines (without a gift) + the gift the order earns now, if ctx.want (the customer said yes). prevLines keeps the gift's sent count when
 * it stays the same dish; a sent gift that goes away or changes is told to the kitchen (pushed to voids).
 */
export function withGift(lines, prevLines, voids, promo, ctx) {
  const food = lines.filter((l) => !l.gift);
  const old = prevLines.find((l) => l.gift);
  const subtotalCents = food.reduce((s, l) => s + l.price_cents * l.qty, 0);
  const line = ctx.want ? giftLine(giftFor(promo, { ...ctx, subtotalCents }).tier) : null;
  const same = Boolean(old && line && old.id === line.id);
  const oldSent = old ? Math.min(old.sent || 0, old.qty) : 0;
  const keep = same ? Math.min(oldSent, line.qty) : 0; // a bigger level of the same dish: only the extra ones are new
  if (oldSent > keep) voids.push({ qty: oldSent - keep, name: old.name });
  if (!line) return food;
  return [...food, { uid: 'GIFT', ...line, base_cents: 0, sent: keep, mods: [], note: '', disc: null, disc_cents: 0 }];
}
