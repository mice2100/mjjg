// Table reservations (owner, 2026-12): taken by staff on the POS (Reservations tab, staff-app/js/reservations.js).
// Name, phone, date and time (Moose Jaw), number of people, special requests. Table: migrations/0025_reservations.sql.
import { HttpError } from '../lib/http.js';
import { cleanText, normalizePhone, nowIso } from '../lib/util.js';

export const MAX_PARTY = 200;
const YMD = /^\d{4}-\d{2}-\d{2}$/;
const validDate = (s) => YMD.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);

/** A reservation from a request body, or HttpError 400 naming what is missing. */
export function cleanReservation(body = {}) {
  const name = cleanText(body.name, 60).replace(/\s+/g, ' ');
  const phone = normalizePhone(body.phone);
  const date = String(body.date || '');
  const time = Number(body.time_min);
  const party = Number(body.party);
  if (!name) throw new HttpError(400, 'Enter the name.');
  if (phone.length !== 10) throw new HttpError(400, 'Enter a 10-digit phone number.');
  if (!validDate(date)) throw new HttpError(400, 'Choose the date.');
  if (!Number.isInteger(time) || time < 0 || time >= 1440) throw new HttpError(400, 'Choose the time.');
  if (!Number.isInteger(party) || party < 1 || party > MAX_PARTY) throw new HttpError(400, 'Enter the number of people.');
  return { name, phone, date, time_min: time, party, notes: cleanText(body.notes, 300) || null };
}

const toView = (r) => r && { id: r.id, date: r.date, time_min: r.time_min, name: r.name, phone: r.phone, party: r.party, notes: r.notes || '' };

/** Reservations from `from` to `to` (YYYY-MM-DD, both included), in date and time order. */
export async function listReservations(db, from, to) {
  if (!validDate(from) || !validDate(to)) throw new HttpError(400, 'Invalid dates');
  const { results } = await db
    .prepare('SELECT * FROM reservations WHERE date >= ? AND date <= ? ORDER BY date, time_min, id LIMIT 2000')
    .bind(from, to)
    .all();
  return results.map(toView);
}

export async function createReservation(db, body) {
  const r = cleanReservation(body), at = nowIso();
  const row = await db
    .prepare(`INSERT INTO reservations (date, time_min, name, phone, party, notes, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`)
    .bind(r.date, r.time_min, r.name, r.phone, r.party, r.notes, at, at)
    .first();
  return toView(row);
}

export async function updateReservation(db, id, body) {
  const r = cleanReservation(body);
  const row = await db
    .prepare(`UPDATE reservations SET date = ?, time_min = ?, name = ?, phone = ?, party = ?, notes = ?, updated_at = ?
              WHERE id = ? RETURNING *`)
    .bind(r.date, r.time_min, r.name, r.phone, r.party, r.notes, nowIso(), Number(id))
    .first();
  if (!row) throw new HttpError(404, 'This reservation is no longer there.');
  return toView(row);
}

export async function deleteReservation(db, id) {
  await db.prepare('DELETE FROM reservations WHERE id = ?').bind(Number(id)).run();
}
