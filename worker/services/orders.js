// Order creation (website + staff POS) and the staff-facing order shape.

import { HttpError } from '../lib/http.js';
import { liquorCents, placeOfFee, cleanText, formatLocalDate, formatLocalTime, normalizeEmail, normalizePhone, nowIso, randomId, toDollars } from '../lib/util.js';
import { buildQuote } from './pricing.js';
import { assertUnit, assertWebAddress, deliveryPlaceFor } from '../lib/places.js';
import { deliveryLabel } from '../../web/src/lib/address.js';
import { afterOrderChange, prepareCustomerForOrder } from './customers.js';
import { inSlipOrder, isDrink } from '../lib/menu.js';
import { wooView } from '../lib/wooView.js';
import { shownSlot } from '../../web/src/lib/slots.js';
import { findPaidOrders, isCloverConfigured } from './clover.js';
import { loadComboMap, withComponents } from './combos.js';
import { currentWebWait, reserveOrderTime } from './storeHours.js';

const formatPhone = (digits) =>
  /^\d{10}$/.test(digits || '') ? `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}` : digits || '';

const ID_PREFIX = { Web: 'WEB', Phone: 'ORD', 'Walk-in': 'ORD' };

async function nextOrderNumber(db) {
  const row = await db.prepare("UPDATE counters SET value = value + 1 WHERE name = 'order' RETURNING value").first();
  if (!row) throw new Error('counters table is missing the "order" row');
  return row.value;
}

/**
 * input: raw request body. ctx: { source: 'Web'|'Phone'|'Walk-in', sessionCustomerId?, payOnline? }
 * Website orders require name + phone + email; staff orders require name + phone.
 * payOnline: the order waits for the Clover webhook (payment_status 'awaiting') and stays
 * off the kitchen board until paid. Only website orders take a tip.
 */
export async function createOrder(db, input, ctx) {
  const source = ctx.source;
  const name = cleanText(input.customer_name, 100);
  const phone = normalizePhone(input.customer_phone);
  const email = normalizeEmail(input.customer_email);
  const deliveryType = input.delivery_type;
  const address = cleanText(input.delivery_address, 300);

  if (!name) throw new HttpError(400, 'Please enter your name.');
  if (phone.length < 10) throw new HttpError(400, 'Please enter a valid 10-digit phone number.');
  if (source === 'Web' && !email) throw new HttpError(400, 'Please enter a valid email address.');
  if (source === 'Web' && !['pickup', 'delivery'].includes(deliveryType)) {
    throw new HttpError(400, 'Please choose pickup or delivery.');
  }
  if (deliveryType === 'delivery' && !address) throw new HttpError(400, 'Please enter a delivery address.');
  if (source === 'Web') assertWebAddress(deliveryType, address); // too far or not found: by phone
  assertUnit(deliveryType, deliveryPlaceFor(address), address);

  const payOnline = Boolean(ctx.payOnline);
  // A customer who left the Clover page and checks out again: drop their earlier unpaid
  // attempt first so it does not hold their coupon ("once per customer", "first order").
  if (payOnline && email) {
    await expireUnpaidOrders(db, "customer_email = ? AND customer_phone = ?", [email, phone]);
  }

  // Website orders only during opening hours, and only while their half hour has room (409 otherwise).
  const timeSlot = source === 'Web' ? await reserveOrderTime(db, input.time_slot, deliveryType, new Date(), typeof input.time_day === 'string' ? input.time_day : '') : cleanText(input.delivery_time_slot, 60);
  // The wait promised to a website order without a chosen time (set on /jadmin/), kept with the order.
  const webWaitMin = source === 'Web' && !timeSlot ? await currentWebWait(db, deliveryType) : null;

  const quote = await buildQuote(db, {
    items: input.items,
    deliveryType,
    deliveryPlace: deliveryPlaceFor(address), // house, apartment / hotel or out of town, from the address
    couponCode: input.coupon_code,
    wantGift: input.want_gift === true,
    source,
    email,
    phone,
    signedIn: Boolean(ctx.sessionCustomerId),
    strict: true,
    tip: source === 'Web' ? input.tip : 'none',
  });

  // Snapshot combo contents on the order so the kitchen sees them even if the combo changes later.
  const items = withComponents(quote.items, await loadComboMap(db));

  const at = nowIso();
  const orderNumber = await nextOrderNumber(db);
  const id = `${ID_PREFIX[source] || 'ORD'}-${orderNumber}`;

  const { customerId, statements } = await prepareCustomerForOrder(db, {
    sessionCustomerId: ctx.sessionCustomerId,
    name,
    email,
    phone,
    address: deliveryType === 'delivery' ? address : '',
    marketingOptIn: Boolean(input.marketing_opt_in),
    at,
  });
  const paymentStatus = payOnline ? 'awaiting' : 'in_store';
  const publicToken = source === 'Web' ? randomId('') : null;

  const defaultSlot = deliveryType === 'pickup' ? 'Pick Up' : 'ASAP';
  const batch = [
    ...statements,
    db
      .prepare(
        `INSERT INTO orders (id, source, status, delivery_type, customer_id, customer_name, customer_phone, customer_email,
           delivery_address, delivery_time_slot, customer_notes, items_json, subtotal_cents, discount_cents,
           delivery_fee_cents, tax_cents, tip_cents, tip_choice, total_cents, coupon_code, payment_status, public_token,
           created_at, updated_at, delivery_note, delivery_place, web_wait_min)
         VALUES (?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        id, source, quote.delivery_type, customerId, name, phone, email || null,
        quote.delivery_type === 'delivery' ? address : null,
        timeSlot || defaultSlot,
        cleanText(input.customer_notes, 500) || null,
        JSON.stringify(items),
        quote.subtotal_cents, quote.discount_cents, quote.delivery_fee_cents, quote.tax_cents,
        quote.tip_cents, source === 'Web' ? quote.tip_choice : null, quote.total_cents,
        quote.coupon?.code || null, paymentStatus, publicToken, at, at,
        quote.delivery_type === 'delivery' ? cleanText(input.delivery_note, 200) || null : null,
        quote.delivery_place, webWaitMin
      ),
  ];
  // Online orders join the customer's stats and saved addresses once paid (markOrderPaid).
  if (!payOnline) {
    batch.push(...afterOrderChange(db, {
      status: 'pending', payment_status: paymentStatus, delivery_type: quote.delivery_type,
      delivery_address: address, created_at: at,
    }, customerId));
  }
  if (quote.coupon) {
    batch.push(
      db
        .prepare(
          `INSERT INTO coupon_redemptions (coupon_code, order_id, customer_id, customer_email, customer_phone, discount_cents, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(quote.coupon.code, id, customerId, email || null, phone, quote.discount_cents, at)
    );
  }
  await db.batch(batch);

  return {
    id, created_at: at, payment_status: paymentStatus, public_token: publicToken,
    customer_name: name, customer_email: email, customer_phone: phone, time_slot: timeSlot, wait_min: webWaitMin, ...quote,
  };
}

/**
 * Cancels unpaid online orders matching `where` and releases their coupon redemptions.
 * Used when a customer retries checkout, when Clover cannot start a payment, and by the
 * cron sweep for abandoned checkouts. A late payment still revives the order (markOrderPaid).
 */
export async function expireUnpaidOrders(db, where, params = []) {
  const match = `SELECT id FROM orders WHERE payment_status = 'awaiting' AND (${where})`;
  const results = await db.batch([
    db.prepare(`DELETE FROM coupon_redemptions WHERE order_id IN (${match})`).bind(...params),
    db
      .prepare(
        `UPDATE orders SET status = 'cancelled', payment_status = 'expired', updated_at = ?
         WHERE payment_status = 'awaiting' AND (${where})`
      )
      .bind(nowIso(), ...params),
  ]);
  return results[1].meta?.changes ?? 0;
}

/**
 * Backup for a lost Clover webhook: marks awaiting orders paid when Clover's payment list
 * shows a successful payment for exactly the order total. Pass an order id to check just one.
 * Returns the orders it marked paid.
 */
export async function reconcileCloverPayments(env, { id = null, fetchImpl } = {}) {
  if (!isCloverConfigured(env)) return [];
  const { results } = await env.DB.prepare(
    `SELECT id, total_cents, checkout_session_id, created_at FROM orders
     WHERE payment_status = 'awaiting' AND checkout_session_id IS NOT NULL AND (? IS NULL OR id = ?)`
  )
    .bind(id, id)
    .all();
  if (!results.length) return [];

  // Clover's clock may differ a little from ours; look back a minute before the oldest order.
  const since = Math.min(...results.map((r) => Date.parse(r.created_at))) - 60 * 1000;
  const paid = await findPaidOrders(env, since, fetchImpl);
  const marked = [];
  for (const row of results) {
    const payment = paid.get(row.id);
    if (!payment) continue;
    if (payment.amountCents !== row.total_cents) {
      console.error('Clover payment amount mismatch:', row.id, payment.amountCents, row.total_cents);
      continue;
    }
    const order = await markOrderPaid(env.DB, { checkoutSessionId: row.checkout_session_id, paymentId: payment.paymentId });
    if (order) marked.push(order);
  }
  return marked;
}

// Clover checkout sessions last 15 minutes; give the webhook generous slack before expiring.
export const expireAbandonedCheckouts = (db, minutes = 60) =>
  expireUnpaidOrders(db, 'created_at < ?', [new Date(Date.now() - minutes * 60 * 1000).toISOString()]);

export async function setCheckoutSession(db, id, checkoutSessionId) {
  await db.prepare('UPDATE orders SET checkout_session_id = ?, updated_at = ? WHERE id = ?').bind(checkoutSessionId, nowIso(), id).run();
}

/**
 * Clover confirmed the payment. Idempotent (webhooks can repeat). An order that expired
 * while the customer was still paying comes back to the kitchen: the money is in.
 */
export async function markOrderPaid(db, { checkoutSessionId, paymentId }) {
  const at = nowIso();
  const row = await db
    .prepare(
      `UPDATE orders SET
         status = CASE WHEN payment_status = 'expired' THEN 'pending' ELSE status END,
         payment_status = 'paid', payment_id = ?, paid_at = ?, updated_at = ?
       WHERE checkout_session_id = ? AND payment_status IN ('awaiting', 'expired')
       RETURNING *`
    )
    .bind(paymentId, at, at, checkoutSessionId)
    .first();
  if (!row) return null;

  const stmts = afterOrderChange(db, row);
  if (row.coupon_code) {
    // Re-reserve the coupon if an expiry released it.
    stmts.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO coupon_redemptions (coupon_code, order_id, customer_id, customer_email, customer_phone, discount_cents, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(row.coupon_code, row.id, row.customer_id, row.customer_email, row.customer_phone, row.discount_cents, at)
    );
  }
  if (stmts.length) await db.batch(stmts);
  return row;
}

// What the customer's browser may see about its own order (needs the order's public token).
export async function getPublicOrderStatus(db, id, token) {
  if (!token) throw new HttpError(404, 'Order not found');
  const row = await db.prepare('SELECT * FROM orders WHERE id = ? AND public_token = ?').bind(id, String(token)).first();
  if (!row) throw new HttpError(404, 'Order not found');
  return {
    id: row.id,
    status: row.status,
    payment_status: row.payment_status,
    delivery_type: row.delivery_type,
    total_cents: row.total_cents,
    tip_cents: row.tip_cents,
    time_slot: /\d/.test(row.delivery_time_slot || '') ? row.delivery_time_slot : '', // '' = the shortest time (slots.js soonText); a later day reads "Wed Dec 17 · 6:30 – 7:00 PM"
    wait_min: row.web_wait_min || null, // the wait promised when no time was chosen
  };
}

const parseJson = (text, fallback) => {
  try {
    return JSON.parse(text) ?? fallback;
  } catch {
    return fallback;
  }
};

// Alcohol goes into the cash register apart from food and other drinks (owner, 2026-12): both parts after
// discounts, without and with their tax. Delivery fee and tip are in neither.
function cashUp(row, items) {
  if (!items.some((it) => it.liquor)) return {};
  const liquor = liquorCents(items, row.discount_cents - items.reduce((s, it) => s + (it.disc_cents || 0), 0));
  const liquorTax = row.liquor_gst_cents + row.lct_cents, food = row.subtotal_cents - row.discount_cents - liquor;
  return { split: { food: toDollars(food), food_total: toDollars(food + row.tax_cents - liquorTax), liquor: toDollars(liquor), liquor_total: toDollars(liquor + liquorTax) } };
}

// Shape consumed by the staff app (web/public/staff/index.html). Dollars, not cents.
// payments: rows of order_payments for this order (in-store cash / card), oldest first.
export function toStaffOrder(row, payments = []) {
  let items = [];
  try {
    items = JSON.parse(row.items_json);
  } catch {
    /* keep empty */
  }
  if (row.source === 'WooCommerce') ({ row, items } = wooView(row, items));
  return {
    id: row.id,
    source: row.skip_no ? 'Skip' : row.source, // Skip: typed into the POS by staff, paid on Skip
    skip_no: row.skip_no || '',
    status: row.status,
    delivery_type: row.delivery_type,
    customer_name: row.skip_no ? '' : row.customer_name || '', // Skip: the number only
    customer_phone: formatPhone(row.customer_phone),
    customer_email: row.customer_email || '',
    delivery_address: row.delivery_address || '',
    delivery_time_slot: shownSlot(row.delivery_time_slot, row.delivery_type, row.paid_at || row.created_at, row.source === 'Web', row.web_wait_min),
    customer_notes: row.customer_notes || '', // about the food, for the whole order
    delivery_note: row.delivery_note || '', // for the driver
    items: inSlipOrder(items.map((it, i) => ({
      id: it.id ?? null, // menu id; null for WordPress dishes we do not have (wooView.js)
      code: it.code || '',
      ...(it.custom ? { custom: it.custom } : {}), // 'dish' | 'drink' | 'alcohol': typed in by staff
      ...(it.liquor ? { liquor: true } : {}), // own tax
      ...(it.zh ? { zh: true } : {}), // ordered from the Chinese menu
      ...(isDrink(it) ? { drink: true } : {}), // below the line, or for the bar
      name: it.gift ? `${it.name} (FREE GIFT)` : it.free ? `${it.name} (FREE)` : it.name,
      price: toDollars(it.price_cents), // per unit, options included
      qty: it.qty,
      free: Boolean(it.free),
      ...(it.gift ? { gift: true } : {}), // free gift promotion (giftPromo.js)
      components: (it.components || []).map((c) => ({ name: c.name, qty: c.qty })),
      // POS lines (migration 0005); older orders get defaults.
      uid: it.uid || `L${i}`,
      sent: it.sent ?? it.qty,
      mods: (it.mods || []).map((m) => ({ g: m.g, group: m.group, n: m.n, price: toDollars(m.price_cents) })),
      note: it.note || '',
      disc: it.disc || null,
      disc_amount: toDollars(it.disc_cents),
    }))),
    // Skip customers ask for these; below the drinks on screens and slips.
    utensils: [['cutlery', 'Cutlery'], ['chopsticks', 'Chopsticks']].filter(([k]) => row[k] > 0).map(([k, name]) => ({ k, name, qty: row[k] })),
    subtotal: toDollars(row.subtotal_cents),
    discount: toDollars(row.discount_cents),
    coupon_code: row.coupon_code || '',
    delivery_fee: toDollars(row.delivery_fee_cents),
    delivery_place: row.delivery_type === 'delivery' ? row.delivery_place || placeOfFee(row.delivery_fee_cents) : null,
    delivery_label: row.delivery_type === 'delivery' ? deliveryLabel(row.delivery_place || placeOfFee(row.delivery_fee_cents), row.subtotal_cents) : null,
    tip: toDollars(row.tip_cents),
    payment_status: row.payment_status || 'in_store',
    tax: toDollars(row.tax_cents), // all of it: food_tax + liquor_gst + lct
    food_tax: toDollars(row.tax_cents - (row.liquor_gst_cents || 0) - (row.lct_cents || 0)),
    liquor_gst: toDollars(row.liquor_gst_cents || 0),
    lct: toDollars(row.lct_cents || 0),
    ...cashUp(row, items),
    total: toDollars(row.total_cents),
    table_id: row.table_id || null,
    guests: row.guests || null,
    order_discount: parseJson(row.staff_discount_json, null),
    pending_voids: parseJson(row.pending_voids_json, []),
    // Kitchen tickets exist only for POS orders made by the new staff app (lines with uid).
    ticketed: items.some((it) => it.uid),
    payments: payments.map((p) => ({
      id: p.id, method: p.method, amount: toDollars(p.amount_cents), label: p.label || '',
      tendered: p.tendered_cents == null ? null : toDollars(p.tendered_cents),
      change: p.change_cents == null ? null : toDollars(p.change_cents), at: p.created_at,
    })),
    paid: row.payment_status === 'paid' ? toDollars(row.total_cents) : toDollars(payments.reduce((s, p) => s + p.amount_cents, 0)),
    balance: row.payment_status === 'paid' ? 0 : toDollars(row.total_cents - payments.reduce((s, p) => s + p.amount_cents, 0)),
    closed_at: row.closed_at || null,
    received_at: row.received_at || null, // online orders: staff tapped "Received" (stops the ringtone)
    paid_at: row.paid_at || null, // paid online: when it reached the kitchen (the 5-minute reminder counts from here)
    created_at: row.created_at,
    updated_at: row.updated_at,
    time: formatLocalTime(row.created_at),
    date: formatLocalDate(row.created_at),
  };
}

// Kitchen board: everything still pending plus the last week of history,
// so staff can look up recent completed orders under "All" / "Completed".
const STAFF_HISTORY_DAYS = 7;

// One business day (Moose Jaw time, which has no daylight saving: UTC-6) for the Register's
// calendar. date = 'YYYY-MM-DD'.
export async function listStaffOrdersForDay(db, date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) || Number.isNaN(Date.parse(`${date}T06:00:00Z`))) throw new HttpError(400, 'Invalid date');
  const start = new Date(`${date}T06:00:00Z`);
  const end = new Date(start.getTime() + 24 * 3600 * 1000);
  const { results } = await db
    .prepare(
      `SELECT * FROM orders WHERE payment_status NOT IN ('awaiting', 'expired') AND created_at >= ? AND created_at < ?
       ORDER BY created_at LIMIT 1000`
    )
    .bind(start.toISOString(), end.toISOString())
    .all();
  return withPayments(db, results);
}

export async function listStaffOrders(db) {
  const since = new Date(Date.now() - STAFF_HISTORY_DAYS * 24 * 3600 * 1000).toISOString();
  const { results } = await db
    .prepare(
      `SELECT * FROM orders
       WHERE payment_status NOT IN ('awaiting', 'expired') AND (status = 'pending' OR created_at >= ?)
       ORDER BY created_at DESC LIMIT 1000`
    )
    .bind(since)
    .all();
  return withPayments(db, results);
}

/** toStaffOrder for many rows, with their in-store payments (one query). */
export async function withPayments(db, rows) {
  if (!rows.length) return [];
  const { results } = await db
    .prepare('SELECT * FROM order_payments WHERE order_id IN (SELECT value FROM json_each(?)) ORDER BY id')
    .bind(JSON.stringify(rows.map((r) => r.id)))
    .all();
  const byOrder = new Map();
  for (const p of results) (byOrder.get(p.order_id) || byOrder.set(p.order_id, []).get(p.order_id)).push(p);
  return rows.map((r) => toStaffOrder(r, byOrder.get(r.id) || []));
}

/**
 * Kitchen board delta: visible orders created or changed after `since` (idx_orders_updated).
 * Every write to an order sets updated_at to the server's time, including WooCommerce
 * imports, so a poll that asks a little before its previous server_time misses nothing.
 */
export async function listStaffOrderChanges(db, since) {
  const { results } = await db
    .prepare(
      `SELECT * FROM orders WHERE updated_at > ? AND payment_status NOT IN ('awaiting', 'expired')
       ORDER BY updated_at LIMIT 500`
    )
    .bind(new Date(since).toISOString())
    .all();
  return withPayments(db, results);
}

// Staff acknowledged a new online order (stops the ringtone on every screen).
export async function markReceived(db, id) {
  const at = nowIso();
  const row = await db
    .prepare('UPDATE orders SET received_at = COALESCE(received_at, ?), updated_at = ? WHERE id = ? RETURNING *')
    .bind(at, at, id)
    .first();
  if (!row) throw new HttpError(404, 'Order not found');
  return (await withPayments(db, [row]))[0];
}

export const closeTicketsStatement = (db, orderId, at) =>
  db.prepare('UPDATE kitchen_tickets SET done_at = ?, updated_at = ? WHERE order_id = ? AND done_at IS NULL').bind(at, at, orderId);

export async function setOrderStatus(db, id, status) {
  if (!['pending', 'completed', 'cancelled'].includes(status)) throw new HttpError(400, 'Invalid status');
  const at = nowIso();
  if (status === 'pending') {
    // Reopening a dine-in check must not seat two checks at one table.
    const cur = await db.prepare('SELECT table_id FROM orders WHERE id = ?').bind(id).first();
    if (cur?.table_id) {
      const busy = await db
        .prepare("SELECT id FROM orders WHERE status = 'pending' AND table_id = ? AND id != ? LIMIT 1")
        .bind(cur.table_id, id)
        .first();
      if (busy) throw new HttpError(409, `Table ${cur.table_id} already has an open check (${busy.id}).`);
    }
  }
  const row = await db
    .prepare(
      `UPDATE orders SET status = ?, updated_at = ?, closed_at = CASE WHEN ? = 'pending' THEN NULL ELSE ? END
       WHERE id = ? RETURNING *`
    )
    .bind(status, at, status, at, id)
    .first();
  if (!row) throw new HttpError(404, 'Order not found');
  const stmts = afterOrderChange(db, row); // a cancellation leaves the customer's stats
  // A closed or cancelled order has left the kitchen: clear its open tickets.
  if (status !== 'pending') stmts.push(closeTicketsStatement(db, id, at));
  if (stmts.length) await db.batch(stmts);
  return (await withPayments(db, [row]))[0];
}
