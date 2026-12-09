// Menu access. data/menu.json is the single source of truth for dishes and prices:
// the website, the staff POS (via /api/menu) and server-side pricing all read it.
import menuData from '../../data/menu.json' with { type: 'json' };
import { toCents } from './util.js';

const MENU = menuData.menu;
const BY_ID = new Map(MENU.map((item) => [item.id, item]));

export const getMenu = () => MENU;

export function getMenuItem(id) {
  return BY_ID.get(Number(id)) || null;
}

// Every order lists its dishes as ordered, then Other (O1-O6, "Sides & Sauces"), then Drinks (owner, 2026-12).
// Same rule as lastRank in staff-app core.js. Dishes not on the menu (WordPress) go by the code in their name.
const lastRank = (it) => {
  if (it.custom) return it.custom === 'drink' ? 2 : 0; // typed in by staff
  const cat = getMenuItem(it.id)?.category;
  if (cat) return cat === 'Drinks' ? 2 : cat === 'Sides & Sauces' ? 1 : 0;
  return /^D\d/.test(it.name || '') ? 2 : /^O\d/.test(it.name || '') ? 1 : 0;
};
export const inSlipOrder = (items) => [...items].sort((a, b) => lastRank(a) - lastRank(b));

export const priceCents = (item) => toCents(item.price);
