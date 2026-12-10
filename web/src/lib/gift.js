// Free gift promotion (owner, 2026-12): spend at least a set amount on food and a dish is added free.
// Set on /jadmin/ (Free Gift section); stored in D1 sync_state 'gift_promo' (worker/services/giftPromo.js).
//   promo = { on, from: 'YYYY-MM-DD' | '', to: 'YYYY-MM-DD' | '', tiers: [{ min_cents, item_id, qty }] } (qty 1–10, default 1)
// Website orders and POS pickup / delivery orders only: not dine-in, not Skip (Skip sets its own prices).
// The amount counted is the food subtotal before discounts, tax, delivery fee and tip (like a coupon's
// minimum). Only the highest tier reached gives its dish, `qty` of it.
// Shared, dependency-free: the Worker decides; the website and POS only show the same answer early.
import { localClock } from './slots.js';

export const GIFT_TYPES = ['pickup', 'delivery'];
export const MAX_TIERS = 5;
export const MAX_GIFT_QTY = 10;
export const giftQty = (tier) => Math.min(MAX_GIFT_QTY, Math.max(1, Math.round(Number(tier?.qty) || 1)));
/** "Spring Roll" or "2× Spring Roll" */
export const giftText = (name, qty) => (qty > 1 ? `${qty}× ${name}` : name);

/** The tiers that apply to this order now, lowest first. [] when the promotion is off or does not apply. */
export function activeTiers(promo, { deliveryType, skip = false, now = new Date() } = {}) {
  if (!promo?.on || skip || !GIFT_TYPES.includes(deliveryType)) return [];
  const today = localClock(now).ymd;
  if ((promo.from && today < promo.from) || (promo.to && today > promo.to)) return [];
  return [...(promo.tiers || [])].sort((a, b) => a.min_cents - b.min_cents);
}

/** { tier, next } for a food subtotal: tier = the highest one reached (or null); next = the one after, with short_cents. */
export function giftFor(promo, { subtotalCents, ...ctx }) {
  const tiers = activeTiers(promo, ctx);
  const tier = tiers.filter((t) => subtotalCents >= t.min_cents).pop() || null;
  const next = tiers.find((t) => subtotalCents < t.min_cents) || null;
  return { tier, next: next && { ...next, short_cents: next.min_cents - subtotalCents } };
}
