// Staff API (kitchen board, POS, admin). Every handler here is wrapped by requireStaff in index.js,
// which checks the caller's Access sign-in for the route's role (see auth/staff.js).

import { HttpError, json, readJson } from '../lib/http.js';
import { getGiftPromo, saveGiftPromo } from '../services/giftPromo.js';
import { deleteOrder, deletedSince } from '../services/deleteOrder.js';
import { normalizePhone, toDollars } from '../lib/util.js';
import { createOrder, listStaffOrderChanges, listStaffOrders, listStaffOrdersForDay, markReceived, setOrderStatus, toStaffOrder, withPayments } from '../services/orders.js';
import { addPayment, createStaffOrder, listTickets, setTicketDone, updateStaffOrder } from '../services/staffOrders.js';
import { getPosOnlyMenu, getZhMenu } from '../lib/menu.js';
import { deleteOptionGroup, listOptionGroups, listSoldOut, saveOptionGroup, setSoldOut } from '../services/options.js';
import { lookupCustomerByPhone } from '../services/customers.js';
import { autoPrintReceived, autoPrintTickets, printerStatus } from '../services/printer.js';
import { listCombos, saveCombo } from '../services/combos.js';

// GET /api/<kitchen|pos>/orders            → open orders + the last 7 days, kitchen tickets, sold-out dishes
// GET /api/<kitchen|pos>/orders?since=<iso> → only orders and tickets created or changed after that time
const printerInfo = (env) => printerStatus(env.DB).catch((err) => { console.error('Printer status:', err.message); return { on: false }; });

export async function getOrders(request, env) {
  const serverTime = new Date().toISOString();
  const since = new URL(request.url).searchParams.get('since');
  if (since) {
    if (Number.isNaN(Date.parse(since))) throw new HttpError(400, 'Invalid since');
    const [orders, tickets, soldOut, printer, deleted] = await Promise.all([
      listStaffOrderChanges(env.DB, since), listTickets(env.DB, since), listSoldOut(env.DB), printerInfo(env), deletedSince(env.DB, since),
    ]);
    return json({ success: true, changes: true, orders, tickets, sold_out: soldOut, printer, deleted, server_time: serverTime });
  }
  const [orders, tickets, soldOut, printer] = await Promise.all([listStaffOrders(env.DB), listTickets(env.DB), listSoldOut(env.DB), printerInfo(env)]);
  return json({ success: true, orders, tickets, sold_out: soldOut, printer, server_time: serverTime });
}

// Register calendar: every order of one day (?date=YYYY-MM-DD, Moose Jaw time).
export async function getOrdersDay(request, env) {
  const date = new URL(request.url).searchParams.get('date');
  return json({ success: true, date, orders: await listStaffOrdersForDay(env.DB, date) });
}

const staffOrder = async (env, row) => (await withPayments(env.DB, [row]))[0];

// Body with `lines` → POS order (options, staff discounts, dine-in, kitchen tickets).
// Body with `items` → the older phone-order shape (kept for API compatibility).
export async function postOrder(request, env) {
  const body = await readJson(request);
  if (Array.isArray(body.lines)) {
    const row = await createStaffOrder(env.DB, body);
    if (body.send) await autoPrintTickets(env.DB, row);
    return json({ success: true, order: await staffOrder(env, row) }, { status: 201 });
  }
  const source = body.source === 'Walk-in' ? 'Walk-in' : 'Phone';
  const order = await createOrder(env.DB, body, { source });
  const row = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(order.id).first();
  return json({ success: true, order: toStaffOrder(row) }, { status: 201 });
}

// Managers only: delete an order for good (test orders, mistakes).
export async function removeOrder(request, env, { id }) {
  return json({ success: true, ...(await deleteOrder(env.DB, id)) });
}

export async function putOrder(request, env, { id }) {
  const body = await readJson(request);
  const row = await updateStaffOrder(env.DB, id, body);
  if (body.send) await autoPrintTickets(env.DB, row);
  return json({ success: true, order: await staffOrder(env, row) });
}

// {status} changes the kitchen status; {received:true} acknowledges a new online order.
export async function patchOrder(request, env, { id }) {
  const body = await readJson(request);
  if (body.received === true && body.status === undefined) {
    const order = await markReceived(env.DB, id);
    await autoPrintReceived(env.DB, order);
    return json({ success: true, order });
  }
  return json({ success: true, order: await setOrderStatus(env.DB, id, body.status) });
}

export async function postPayment(request, env, { id }, staff) {
  const body = await readJson(request);
  return json({ success: true, order: await staffOrder(env, await addPayment(env.DB, id, body, staff?.email)) });
}

export async function patchTicket(request, env, { id }) {
  const body = await readJson(request);
  return json({ success: true, ticket: await setTicketDone(env.DB, id, Boolean(body.done)) });
}

// Item options and sold-out switches (Menu tab).
export async function getMenuSettings(request, env, params, staff) {
  const [groups, soldOut, giftPromo] = await Promise.all([listOptionGroups(env.DB), listSoldOut(env.DB), getGiftPromo(env.DB)]);
  return json({ success: true, groups, sold_out: soldOut, gift_promo: giftPromo, pos_menu: getPosOnlyMenu(), zh_menu: getZhMenu(), can_edit: staff?.role === 'admin' });
}

// Free gift promotion (services/giftPromo.js), set on /jadmin/.
export async function putGiftPromo(request, env) {
  return json({ success: true, gift_promo: await saveGiftPromo(env.DB, await readJson(request)) });
}

export async function putOptionGroup(request, env, { id }, staff) {
  const body = await readJson(request);
  return json({ success: true, group: await saveOptionGroup(env.DB, id, body, staff?.email) });
}

export async function removeOptionGroup(request, env, { id }) {
  await deleteOptionGroup(env.DB, id);
  return json({ success: true });
}

export async function putAvailability(request, env, { id }, staff) {
  const body = await readJson(request);
  return json({ success: true, ...(await setSoldOut(env.DB, id, Boolean(body.sold_out), staff?.email)) });
}

// GET /api/pos/customers/lookup?phone=306-555-1234 → known customer, addresses, order history
export async function getCustomerLookup(request, env) {
  const phone = normalizePhone(new URL(request.url).searchParams.get('phone'));
  if (phone.length !== 10) throw new HttpError(400, 'Enter a 10-digit phone number.');
  const r = await lookupCustomerByPhone(env.DB, phone);
  return json({
    success: true,
    phone,
    found: Boolean(r.customer || r.orders.length),
    name: r.name,
    email: r.email,
    notes: r.notes,
    addresses: r.addresses,
    last_delivery_type: r.last_delivery_type,
    stats: {
      order_count: r.stats.order_count,
      total_spent: toDollars(r.stats.total_spent_cents),
      first_order_at: r.stats.first_order_at,
    },
    orders: r.orders.map((o) => toStaffOrder(o)),
  });
}

export async function getCombos(request, env, params, staff) {
  return json({ success: true, combos: await listCombos(env.DB), can_edit: staff?.role === 'admin' });
}

export async function putCombo(request, env, { id }, staff) {
  const body = await readJson(request);
  return json({ success: true, combo: await saveCombo(env.DB, id, body.components, staff?.email) });
}
