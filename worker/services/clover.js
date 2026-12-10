// Clover Hosted Checkout: the customer pays on a Clover-hosted page, so card data never
// touches this Worker. https://docs.clover.com/dev/docs/hosted-checkout-api
//
// Flow: createOrder (payment_status 'awaiting') -> createCheckout -> browser goes to href
//   -> Clover webhook (signed) -> markOrderPaid -> the order appears on the kitchen board.

import { HttpError } from '../lib/http.js';
import { placeOfFee } from '../lib/util.js';
import { deliveryLabel } from '../../web/src/lib/address.js';

const API_BASE = {
  production: 'https://api.clover.com',
  sandbox: 'https://apisandbox.dev.clover.com',
};

export const isCloverConfigured = (env) => Boolean(env.CLOVER_PRIVATE_KEY && env.CLOVER_MERCHANT_ID);

const apiBase = (env) => API_BASE[env.CLOVER_ENV === 'production' ? 'production' : 'sandbox'];

// The single line item's name carries our order id; findPaidOrders() reads it back.
const LINE_ITEM_PREFIX = 'Jade Garden order ';

function splitName(full) {
  const parts = String(full || '').trim().split(/\s+/);
  const firstName = parts.shift() || 'Customer';
  return { firstName, lastName: parts.join(' ') || firstName };
}

/**
 * What the customer sees on Clover's page: one line per dish (choices in the note; the first
 * note starts with "Order WEB-1006", which findPaidOrders() reads back), then delivery and tip.
 * Tax: with the restaurant's 11% Clover tax rate (`taxRate`), each dish carries it with our exact
 * share of the tax, so Clover shows tax on its own; without one, a "GST + PST" line. The lines
 * add up to the exact server total, or the order goes as ONE line (coupons too: Clover takes no
 * minus lines).
 */
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 3)}...` : s);
const oneLine = (order) => [{ name: `${LINE_ITEM_PREFIX}${order.id}`, price: order.total_cents, unitQty: 1,
  note: cut(order.items.map((l) => `${l.qty}× ${l.name}`).join(', '), 250) }];
export const ORDER_NOTE = 'Order ';
export function checkoutLines(full, taxRate = null) {
  const order = { ...full, items: full.items.filter((l) => !l.gift) }; // a $0 free gift is not a Clover line
  if (order.discount_cents > 0 || !order.items.length || !order.items.every((l) => Number.isInteger(l.price_cents) && l.price_cents > 0)) return oneLine(order);
  const food = order.items.reduce((s, l) => s + l.price_cents * l.qty, 0);
  let taxLeft = order.tax_cents;
  const lines = order.items.map((l, i) => {
    const notes = [i === 0 ? `${ORDER_NOTE}${order.id}` : '', ...(l.mods || []).map((m) => m.n)].filter(Boolean).join(' · ');
    const line = { name: cut(l.name, 120), price: l.price_cents, unitQty: l.qty, ...(notes ? { note: cut(notes, 250) } : {}) };
    if (taxRate && order.tax_cents > 0) {
      // Our tax split over the dishes by value; the last dish takes the rounding cent.
      const share = i === order.items.length - 1 ? taxLeft : Math.round((order.tax_cents * l.price_cents * l.qty) / food);
      taxLeft -= share;
      line.taxRates = [{ id: taxRate.id, name: taxRate.name, rate: taxRate.rate, taxAmount: share }];
    }
    return line;
  });
  if (!taxRate && order.tax_cents > 0) lines.push({ name: 'GST + PST (11%)', price: order.tax_cents, unitQty: 1 });
  if (order.delivery_fee_cents > 0) lines.push({ name: deliveryLabel(order.delivery_place || placeOfFee(order.delivery_fee_cents), order.subtotal_cents), price: order.delivery_fee_cents, unitQty: 1 });
  if (order.tip_cents > 0) lines.push({ name: 'Tip', price: order.tip_cents, unitQty: 1 });
  const sum = lines.reduce((s, l) => s + l.price * l.unitQty + (l.taxRates ? l.taxRates[0].taxAmount : 0), 0);
  return sum === order.total_cents ? lines : oneLine(order);
}

// The restaurant's 11% tax rate in Clover (GST 5% + PST 6%), looked up once per Worker instance.
// null when Clover has none: the checkout then lists tax as a line.
const TAX_RATE_11 = 1100000; // Clover: 10% = 1000000
let taxRateCache = null;
export async function cloverTaxRate(env, fetchImpl = fetch) {
  if (taxRateCache && taxRateCache.at > Date.now() - 3600 * 1000) return taxRateCache.rate;
  let rate = null;
  try {
    const res = await fetchImpl(`${apiBase(env)}/v3/merchants/${encodeURIComponent(env.CLOVER_MERCHANT_ID)}/tax_rates`, {
      headers: { accept: 'application/json', authorization: `Bearer ${env.CLOVER_PRIVATE_KEY}` },
    });
    if (res.ok) {
      const found = ((await res.json()).elements || []).find((t) => Number(t.rate) === TAX_RATE_11);
      if (found) rate = { id: found.id, name: found.name || 'GST + PST', rate: TAX_RATE_11 };
    } else console.warn('Clover tax rates lookup failed:', res.status);
  } catch (e) {
    console.warn('Clover tax rates lookup failed:', e.message);
  }
  taxRateCache = { at: Date.now(), rate };
  return rate;
}
export const resetCloverTaxRate = () => { taxRateCache = null; };

/** Creates a checkout session for one order. Returns { href, checkoutSessionId }. */
export async function createCheckout(env, { order, successUrl, failureUrl, fetchImpl = fetch }) {
  const body = {
    customer: { ...splitName(order.customer_name), email: order.customer_email, phoneNumber: order.customer_phone },
    shoppingCart: { lineItems: checkoutLines(order, await cloverTaxRate(env, fetchImpl)) },
  };
  // Clover rejects non-https redirect URLs (400). Plain-http local dev omits them, so the
  // customer stays on Clover's receipt page; use an https tunnel to test the return trip.
  if (successUrl.startsWith('https://') && failureUrl.startsWith('https://')) {
    body.redirectUrls = { success: successUrl, failure: failureUrl };
  } else {
    console.warn('Clover redirect URLs omitted: they must be https, got', successUrl);
  }

  const send = async () => {
    const res = await fetchImpl(`${apiBase(env)}/invoicingcheckoutservice/v1/checkouts`, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        authorization: `Bearer ${env.CLOVER_PRIVATE_KEY}`,
        'X-Clover-Merchant-Id': env.CLOVER_MERCHANT_ID,
      },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      /* Clover answers some errors in plain text, e.g. "UNAUTHORIZED" */
    }
    return { res, text, data };
  };
  let { res, text, data } = await send();
  // Safety net: if Clover refuses the itemised list (400), pay with the single total line.
  if (res.status === 400 && body.shoppingCart.lineItems.length > 1) {
    console.warn('Clover refused the itemised checkout, retrying as one line:', text.slice(0, 300));
    body.shoppingCart.lineItems = oneLine(order);
    ({ res, text, data } = await send());
  }
  if (!res.ok || !data?.href || !data?.checkoutSessionId) {
    console.error('Clover checkout failed:', res.status, text.slice(0, 300));
    throw new HttpError(502, 'We could not start the online payment. Please try again, or call us to order.');
  }
  return { href: data.href, checkoutSessionId: data.checkoutSessionId };
}

/**
 * Backup for a lost webhook: asks Clover which of our orders were paid since `sinceMs`.
 * Returns Map(orderId -> { paymentId, amountCents }) of successful payments, matched by the
 * line item name createCheckout() set. Callers must still compare the amount.
 */
export async function findPaidOrders(env, sinceMs, fetchImpl = fetch) {
  const url = new URL(`${apiBase(env)}/v3/merchants/${encodeURIComponent(env.CLOVER_MERCHANT_ID)}/payments`);
  url.searchParams.set('filter', `createdTime>=${Math.floor(sinceMs)}`);
  url.searchParams.set('expand', 'order.lineItems');
  url.searchParams.set('limit', '1000');
  const res = await fetchImpl(url, { headers: { accept: 'application/json', authorization: `Bearer ${env.CLOVER_PRIVATE_KEY}` } });
  if (!res.ok) throw new Error(`Clover payments lookup failed: ${res.status}`);
  const data = await res.json();

  const paid = new Map();
  for (const payment of data.elements || []) {
    if (payment.result !== 'SUCCESS') continue;
    for (const line of payment.order?.lineItems?.elements || []) {
      const note = String(line.note || '').match(new RegExp(`^${ORDER_NOTE}(\\S+)`));
      if (String(line.name || '').startsWith(LINE_ITEM_PREFIX)) {
        paid.set(line.name.slice(LINE_ITEM_PREFIX.length), { paymentId: payment.id, amountCents: payment.amount });
      } else if (note) {
        paid.set(note[1], { paymentId: payment.id, amountCents: payment.amount });
      }
    }
  }
  return paid;
}

/**
 * Clover-Signature: t=<timestamp>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">
 * signed with the Signing Secret from Hosted Checkout settings (CLOVER_WEBHOOK_SECRET).
 */
export async function verifyCloverSignature(rawBody, header, secret) {
  if (!header || !secret) return false;
  const fields = Object.fromEntries(
    String(header)
      .split(',')
      .map((kv) => kv.trim().split('='))
      .filter((kv) => kv.length === 2)
  );
  if (!fields.t || !/^[0-9a-f]{64}$/i.test(fields.v1 || '')) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const sig = Uint8Array.from(fields.v1.match(/../g), (h) => parseInt(h, 16));
  return crypto.subtle.verify('HMAC', key, sig, new TextEncoder().encode(`${fields.t}.${rawBody}`));
}

// Webhook body fields per Clover docs: type, status, id (payment), merchantId, data (checkout session).
// Accept any key casing so a capitalised payload still parses.
export function parseCloverEvent(payload) {
  const lower = Object.fromEntries(Object.entries(payload || {}).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    type: String(lower.type || '').toUpperCase(),
    status: String(lower.status || '').toUpperCase(),
    paymentId: lower.id ? String(lower.id) : null,
    merchantId: lower.merchantid ? String(lower.merchantid) : null,
    checkoutSessionId: lower.data ? String(lower.data) : null,
  };
}
