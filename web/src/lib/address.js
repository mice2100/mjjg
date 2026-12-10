// Where a delivery goes, and what it costs (owner, 2026-12):
//   Moose Jaw (inside the city limits): $7 to a house, $8 to an apartment, condo or hotel;
//   outside the city, by straight-line distance from the restaurant: up to 10 km $10, 10-15 km $20,
//   15-30 km $40; further than 30 km: by phone only (staff decide);
//   large orders (food subtotal before discounts) at least $300: $10, $600: $15, $1000: $20.
//   When more than one applies, the higher fee wins.
// Dependency-free and shared: the Worker prices orders with it (worker/services/pricing.js,
// staffOrders.js), the order page and the staff app (/js/address.js) show the same answer.
//
// Outside the city = the address names a place in data/moose_jaw_area_places.json (15 Wing / Bushell Park,
// Pasqua, ...). Street addresses alone cannot tell: 15 Wing uses street names the city has too.
//
// Inside the city, an address counts as an apartment / hotel when it
//   1. names a hotel or motel, or is at a hotel's street address (data/moose_jaw_hotels.json),
//   2. is at a known apartment / condo building (data/moose_jaw_apartment_buildings.json), or
//   3. has a unit: "Apt 4", "Unit 12", "Suite 3", "Room 210", "#204", "204-123 Main St", "Lobby".
// Everything else is a house.

const UNIT = /\b(apt|apartment|apartments|suite|ste|unit|room|rm|condo|condos|lobby|penthouse|ph)\b\.?\s*\w*|#\s*\d+|^\s*\d+[a-z]?\s*[-–]\s*\d+\s+\S/i;
const LODGING = /\b(hotel|motel|inn|suites|lodge|resort)\b|\btrailer (court|crt|park)\b/i; // trailer courts: each home has a lot number

// An actual unit / room / lot: "Apt 4", "Unit 12B", "Suite 3", "Room 305", "Lot A24", "#204",
// "204-123 Main St", "A24 - 1295 9th Ave NE", "A8 Prairie Oasis Trailer Court", "Lobby".
// (A building name like "Gordon Manor Apartments" is not a unit; a house number like "740 Thatcher" is not either.)
const UNIT_NUMBER = /\b(apt|apartment|suite|ste|unit|room|rm|ph|penthouse|lot|pad|site|space)\b\.?\s*#?\s*([a-z]?\d+[a-z]?|[a-z])\b|#\s*[a-z]?\d+|^\s*[a-z]?\d+[a-z]?\s*[-–]\s*\d+\s+\S|^\s*[a-z]\d+[a-z]?\b|\blobby\b/i;

/** Deliveries to an apartment or hotel need this (the driver needs the door). */
export const hasUnit = (address) => UNIT_NUMBER.test(String(address || ''));

const WORDS = [
  [/\bstreet\b/g, 'st'], [/\bavenue\b|\bave\b/g, 'av'], [/\bdrive\b/g, 'dr'], [/\broad\b/g, 'rd'],
  [/\bcrescent\b|\bcres\b/g, 'cr'], [/\bboulevard\b/g, 'blvd'], [/\bhighway\b|\bhwy\b/g, 'hwy'],
  [/\bnorth\s*west\b/g, 'nw'], [/\bnorth\s*east\b/g, 'ne'], [/\bsouth\s*west\b/g, 'sw'], [/\bsouth\s*east\b/g, 'se'],
  [/\bnorth\b/g, 'n'], [/\bsouth\b/g, 's'], [/\beast\b/g, 'e'], [/\bwest\b/g, 'w'],
  [/(\d+)(st|nd|rd|th)\b/g, '$1'],
];

/** "740 Thatcher Drive West, Moose Jaw, SK" → "740 thatcher dr w" */
export function streetKey(address) {
  let s = String(address || '').toLowerCase().split(',')[0] ?? '';
  s = s.replace(/[.]/g, ' ');
  for (const [re, to] of WORDS) s = s.replace(re, to);
  return s.replace(/\s+/g, ' ').trim();
}

// Address parts split on commas, each reduced with streetKey (the street is not always first:
// "Grant Hall Hotel, 401 Main St N, Room 210, Moose Jaw, SK").
const parts = (address) => String(address || '').split(',').map((p) => streetKey(p)).filter(Boolean);

/**
 * places = { hotels: [{name, address}], buildings: [{name?, address}], area: [{name, names?, km}] }
 * Returns 'house', 'apartment', or outside the city 'km10', 'km15', 'km30' or 'far' (over 30 km).
 */
export function placeForAddress(address, places = {}) {
  const text = String(address || '');
  if (!text.trim()) return 'house';
  const area = findArea(text, places.area);
  if (area) return placeForKm(area.km);
  if (UNIT.test(text) || LODGING.test(text)) return 'apartment';
  return findPlace(text, places) ? 'apartment' : 'house';
}

const QUADRANT = /\s(n|s|e|w|nw|ne|sw|se)$/;
// "610 2 av ne" matches "610 2 av ne", and also "610 2 av" (quadrant left out on one side).
function sameStreet(a, b) {
  if (a === b) return true;
  const qa = QUADRANT.test(a), qb = QUADRANT.test(b);
  if (qa === qb) return false;
  return (qa ? a.replace(QUADRANT, '') : a) === (qb ? b.replace(QUADRANT, '') : b);
}

/** The hotel or building an address is at (by name or street address), or null. */
export function findPlace(address, places = {}) {
  const lower = String(address || '').toLowerCase();
  const keys = parts(address);
  for (const p of [...(places.hotels || []), ...(places.buildings || [])]) {
    for (const n of [p.name, ...(p.names || [])]) {
      const name = String(n || '').toLowerCase();
      if (name && !/^\d/.test(name) && lower.includes(name)) return p;
    }
    for (const a of [p.address, ...(p.also || [])]) {
      const k = streetKey(a);
      if (k && /\d/.test(k) && keys.some((x) => sameStreet(x, k))) return p;
    }
  }
  return null;
}

// ---------- Delivery fee ----------
export const DELIVERY_FEES = { house: 700, apartment: 800, km10: 1000, km15: 2000, km30: 4000 };
export const MAX_KM = 30;
// [food subtotal at least, fee]
export const BIG_ORDER_FEES = [[100000, 2000], [60000, 1500], [30000, 1000]];
export const bigOrderFee = (subtotalCents) => BIG_ORDER_FEES.find(([min]) => subtotalCents >= min)?.[1] || 0;
/** The fee for a place ('far' is charged like 15-30 km) and a food subtotal: the higher rule wins. */
export const deliveryFee = (place, subtotalCents = 0) =>
  Math.max(DELIVERY_FEES[place === 'far' ? 'km30' : place] ?? DELIVERY_FEES.house, bigOrderFee(subtotalCents));
export const placeForKm = (km) => (km <= 10 ? 'km10' : km <= 15 ? 'km15' : km <= MAX_KM ? 'km30' : 'far');
export const outOfTown = (place) => /^km|^far$/.test(String(place || ''));

/** What the fee is for, in plain ASCII (receipts are printed): "Delivery (out of town, 10-15 km)"; short: "Delivery (10-15 km)". */
export function deliveryLabel(place, subtotalCents = 0, short = false) {
  const p = place === 'far' ? 'km30' : place;
  if (bigOrderFee(subtotalCents) > (DELIVERY_FEES[p] ?? DELIVERY_FEES.house)) return 'Delivery (large order)';
  const what = { apartment: short ? 'apt/hotel' : 'apartment / hotel', km10: 'up to 10 km', km15: '10-15 km', km30: '15-30 km' }[p];
  return !what ? 'Delivery' : `Delivery (${!short && outOfTown(p) ? 'out of town, ' : ''}${what})`;
}

const STREET_AFTER = /^\s+(st|street|ave?|avenue|dr|drive|cres|crescent|cr|rd|road|blvd|boulevard|bay|pl|place|way|ct|court|lane|ln)\b/i;
/** The out-of-town place an address names ("Box 12, Pasqua"; "Marquis Ave" is a Moose Jaw street), or null. */
export function findArea(address, area = []) {
  const text = String(address || '');
  for (const p of area || []) {
    for (const n of [p.name, ...(p.names || [])]) {
      const re = new RegExp(`(^|[^a-z0-9])${String(n).toLowerCase().replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}(?![a-z0-9])`, 'gi');
      for (const m of text.matchAll(re)) if (!STREET_AFTER.test(text.slice(m.index + m[0].length))) return p;
    }
  }
  return null;
}

// Rural addresses: rural route, land location (SW-12-17-26-W2), highway or grid road. The website cannot price them.
const RURAL = /\b(rr|r\.r\.|rural route)\s*#?\s*\d|\b(nw|ne|sw|se)\s*-?\s*\d{1,2}\s*-\s*\d{1,2}\s*-\s*\d{1,2}|\b(hwy|highway)\s*#?\s*\d|\bgrid\s*(rd|road)\b|\bacreage\b/i;

// "Caribou Street West" -> "caribou"; "10th Avenue Northeast" -> "10 av" (a numbered street keeps its type).
function streetCore(name) {
  const k = streetKey(name).replace(QUADRANT, '');
  return /^\d/.test(k) ? k : k.replace(/\s+\S+$/, '') || k;
}
let cores = null;
/** Does the address name a Moose Jaw street? (streets = data/moose_jaw_streets.json) */
export function knownStreet(address, streets = []) {
  if (!cores || cores.src !== streets) cores = { src: streets, list: [...new Set(streets.map(streetCore))].filter(Boolean) };
  const keys = parts(String(address || '').replace(/moose\s*jaw/gi, ',')).map((k) => ` ${k} `); // the city is not a street (Moose Square)
  return cores.list.some((c) => keys.some((k) => k.includes(` ${c} `)));
}

/**
 * Can the website take this delivery? null = yes; 'far' = over 30 km; 'unknown' = not a Moose Jaw street,
 * hotel or building, and not a known place outside the city (or a rural address). Both: please call.
 * places = { hotels, buildings, area, streets }
 */
export function addressProblem(address, places = {}) {
  const text = String(address || '');
  if (!text.trim()) return null;
  const area = findArea(text, places.area);
  if (area) return placeForKm(area.km) === 'far' ? 'far' : null;
  if (RURAL.test(text)) return 'unknown';
  if (findPlace(text, places) || knownStreet(text, places.streets || [])) return null;
  return 'unknown';
}
