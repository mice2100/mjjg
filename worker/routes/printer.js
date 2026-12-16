// Receipt printer (services/printer.js).
//   POST   /api/print/:token             the printer itself asks for slips and reports results (the secret address is the check):
//                                         the Epson sends a form, the Star (CloudPRNT) JSON
//   GET    /api/print/:token?token=…     Star: the slip as a PNG (with &delete: its result, like DELETE)
//   DELETE /api/print/:token?code=…      Star: printed or not
//   POST   /api/<kitchen|pos>/print      {order_id, copy:'customer'|'merchant'|'kitchen'} queue a receipt or the kitchen and bar slips
//   GET    /api/admin/printer            status and settings
//   PUT    /api/admin/printer            {auto_tickets, auto_customer}
//   POST   /api/admin/printer/address    a new secret address (shown once; the old one stops working)
//   POST   /api/admin/printer/test       queue a test slip
//   DELETE /api/admin/printer            disconnect

import { HttpError, json, readJson } from '../lib/http.js';
import { disconnectPrinter, newPrinterToken, printerRequest, printerStatus, queuePrint, savePrinterSettings, starDone, starJob, starPoll } from '../services/printer.js';

const NO_STORE = { 'Cache-Control': 'no-store' };

export async function postPrinter(request, env, { token }) {
  const text = await request.text();
  if (text.length > 100000) throw new HttpError(413, 'Too large');
  if (/^\s*\{/.test(text)) { // Star CloudPRNT poll
    let body;
    try { body = JSON.parse(text); } catch { throw new HttpError(400, 'Bad JSON'); }
    return new Response(JSON.stringify(await starPoll(env.DB, token, body)), { headers: { 'Content-Type': 'application/json', ...NO_STORE } });
  }
  const xml = await printerRequest(env.DB, token, new URLSearchParams(text));
  return new Response(xml, { headers: { 'Content-Type': 'text/xml; charset=utf-8', 'Cache-Control': 'no-store' } });
}

export async function getPrinterJob(request, env, { token }) {
  const query = new URL(request.url).searchParams;
  if (query.has('delete')) return deletePrinterJob(request, env, { token });
  const png = await starJob(env.DB, token, query);
  if (!png) return new Response('Nothing to print', { status: 404, headers: NO_STORE });
  return new Response(png, { headers: { 'Content-Type': 'image/png', 'X-Star-Cut': 'full; feed=true', ...NO_STORE } });
}

export async function deletePrinterJob(request, env, { token }) {
  await starDone(env.DB, token, new URL(request.url).searchParams);
  return new Response(null, { status: 200, headers: NO_STORE });
}

export async function postPrint(request, env) {
  const body = await readJson(request);
  await queuePrint(env.DB, ['customer', 'merchant', 'kitchen'].includes(body.copy) ? body.copy : '', body.order_id);
  return json({ success: true, printer: await printerStatus(env.DB) }, { status: 201 });
}

const status = async (env, extra = {}) => json({ success: true, printer: await printerStatus(env.DB), ...extra });
export const getPrinter = (request, env) => status(env);
export async function putPrinter(request, env) {
  await savePrinterSettings(env.DB, await readJson(request));
  return status(env);
}
export async function postPrinterAddress(request, env) {
  const token = await newPrinterToken(env.DB);
  return status(env, { address: `${new URL(request.url).origin}/api/print/${token}` });
}
export async function postPrinterTest(request, env) {
  await queuePrint(env.DB, 'test');
  return status(env);
}
export async function deletePrinter(request, env) {
  await disconnectPrinter(env.DB);
  return status(env);
}
