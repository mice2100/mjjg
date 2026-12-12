// Opening hours, closed dates and orders per half hour (services/storeHours.js).
//   GET /api/order-times           public: is the website taking orders, and which times are left today
//   GET /api/admin/store-hours     admin: settings + today's orders per half hour
//   PUT /api/admin/store-hours     admin: {weekly, closures, limit, slot_limits, web_pickup_min, web_delivery_min}
//   PUT /api/pos/web-wait          pos: {type: 'pickup'|'delivery', minutes}, only the website wait

import { json, readJson } from '../lib/http.js';
import { currentOrderTimes, saveStoreHours, setWebWait, storeHoursStatus } from '../services/storeHours.js';

export async function getOrderTimes(request, env) {
  const q = new URL(request.url).searchParams;
  const { settings, times } = await currentOrderTimes(env.DB, { mine: { id: q.get('id'), token: q.get('t') } });
  // The POS time picker follows the same hours and closed dates.
  return json({ success: true, ...times, hours: { weekly: settings.weekly, closures: settings.closures } });
}

export async function getStoreHoursRoute(request, env) {
  return json({ success: true, ...(await storeHoursStatus(env.DB)) });
}

export async function putWebWait(request, env) {
  return json({ success: true, wait: await setWebWait(env.DB, await readJson(request)) });
}

export async function putStoreHours(request, env) {
  await saveStoreHours(env.DB, await readJson(request));
  return json({ success: true, ...(await storeHoursStatus(env.DB)) });
}
