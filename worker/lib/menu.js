// Menu access. data/menu.json is the single source of truth for dishes and prices:
// the website, the staff POS (via /api/menu) and server-side pricing all read it.
// data/pos-menu.json is the dine-in menu and drinks list, for the POS only: the website neither shows nor sells it,
// so website pricing and coupons use getMenuItem, and staff code uses getPosItem (both lists).
import menuData from '../../data/menu.json' with { type: 'json' };
import posData from '../../data/pos-menu.json' with { type: 'json' };
import zhNames from '../../data/zh-names.json' with { type: 'json' };
import { toCents } from './util.js';

const MENU = menuData.menu;
const BY_ID = new Map(MENU.map((item) => [item.id, item]));

const POS_BY_ID = new Map(posData.menu.map((item) => [item.id, item]));

export const getMenu = () => MENU;
// The POS category "Chinese menu": [{id, name}] in the order of the paper menu "Traditional Chinese Dishes". Each is a
// dish of the menus above, sold under its Chinese name; its order line has zh: true (staff screens and kitchen slip only).
const ZH_BY_ID = new Map(zhNames.map((d) => [d.id, d.name]));
export const getZhMenu = () => zhNames;
export const zhName = (id) => ZH_BY_ID.get(id) || '';
export const getPosOnlyMenu = () => posData.menu;
export const getPosItem = (id) => getMenuItem(id) || POS_BY_ID.get(Number(id)) || null;

export function getMenuItem(id) {
  return BY_ID.get(Number(id)) || null;
}

// Every order lists its dishes as ordered, then Other (O1-O6, "Sides & Sauces"), then Drinks, then Alcohol (owner, 2026-12).
// Same rule as lastRank in staff-app core.js. Dishes not on the menu (WordPress) go by the code in their name.
const lastRank = (it) => {
  if (it.custom) return { drink: 2, alcohol: 3 }[it.custom] || 0; // typed in by staff
  const item = getPosItem(it.id), cat = item?.category;
  // Corona Zero stands under Alcohol in the POS but is rung up as a drink.
  if (cat) return item.liquor ? 3 : cat === 'Alcohol' || cat === 'Drinks' ? 2 : cat === 'Sides & Sauces' ? 1 : 0;
  return /^D\d/.test(it.name || '') ? 2 : /^O\d/.test(it.name || '') ? 1 : 0;
};
// Drinks and alcohol: below the dashed line on takeout kitchen slips, on the bar's own slip for dine-in (owner, 2026-12).
// Sides and sauces stay with the dishes.
export const isDrink = (it) => lastRank(it) > 1;
export const inSlipOrder = (items) => [...items].sort((a, b) => lastRank(a) - lastRank(b));

export const priceCents = (item) => toCents(item.price);
