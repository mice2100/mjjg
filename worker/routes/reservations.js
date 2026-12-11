// Table reservations on the POS (owner, 2026-12): logic in services/reservations.js.
// GET /api/pos/reservations?from=YYYY-MM-DD&to=YYYY-MM-DD · POST · PUT /:id · DELETE /:id
import { json, readJson } from '../lib/http.js';
import { createReservation, deleteReservation, listReservations, updateReservation } from '../services/reservations.js';

export async function getReservations(request, env) {
  const q = new URL(request.url).searchParams;
  return json({ success: true, reservations: await listReservations(env.DB, q.get('from') || '', q.get('to') || '') });
}
export async function postReservation(request, env) {
  return json({ success: true, reservation: await createReservation(env.DB, await readJson(request)) }, { status: 201 });
}
export async function putReservation(request, env, { id }) {
  return json({ success: true, reservation: await updateReservation(env.DB, id, await readJson(request)) });
}
export async function removeReservation(request, env, { id }) {
  await deleteReservation(env.DB, id);
  return json({ success: true });
}
