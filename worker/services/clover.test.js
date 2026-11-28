// Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkoutLines, cloverTaxRate, createCheckout, findPaidOrders, parseCloverEvent, resetCloverTaxRate, verifyCloverSignature } from './clover.js';

// Fake Clover: tax rate lookups answer `rates`; everything else goes to `onCheckout`.
const fakeClover = (onCheckout, rates = []) => async (url, init) => {
  if (String(url).includes('/tax_rates')) return new Response(JSON.stringify({ elements: rates }), { status: 200 });
  return onCheckout(url, init);
};

async function sign(secret, t, body) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${body}`));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

test('webhook signature: valid, tampered, wrong secret, malformed', async () => {
  const body = '{"type":"PAYMENT","status":"APPROVED","data":"sess-1"}';
  const v1 = await sign('s3cret', '1642599079', body);
  assert.equal(await verifyCloverSignature(body, `t=1642599079,v1=${v1}`, 's3cret'), true);
  assert.equal(await verifyCloverSignature(body.replace('sess-1', 'sess-2'), `t=1642599079,v1=${v1}`, 's3cret'), false);
  assert.equal(await verifyCloverSignature(body, `t=1642599080,v1=${v1}`, 's3cret'), false);
  assert.equal(await verifyCloverSignature(body, `t=1642599079,v1=${v1}`, 'other'), false);
  assert.equal(await verifyCloverSignature(body, 'garbage', 's3cret'), false);
  assert.equal(await verifyCloverSignature(body, `t=1642599079,v1=${v1}`, ''), false);
});

test('parseCloverEvent accepts any key casing', () => {
  assert.deepEqual(parseCloverEvent({ Type: 'PAYMENT', Status: 'approved', Id: 'pay1', MerchantId: 'M1', Data: 'sess' }), {
    type: 'PAYMENT', status: 'APPROVED', paymentId: 'pay1', merchantId: 'M1', checkoutSessionId: 'sess',
  });
});

test('createCheckout: an order without line prices goes as one line for the exact total', async () => {
  let sent;
  resetCloverTaxRate();
  const fetchImpl = fakeClover(async (url, init) => {
    sent = { url, init, body: JSON.parse(init.body) };
    return new Response(JSON.stringify({ href: 'https://pay/x', checkoutSessionId: 'sess-9' }), { status: 200 });
  });
  const env = { CLOVER_ENV: 'sandbox', CLOVER_PRIVATE_KEY: 'pk', CLOVER_MERCHANT_ID: 'MID' };
  const order = {
    id: 'WEB-1001', total_cents: 5123, customer_name: 'Mary Ann Lee', customer_email: 'm@x.ca', customer_phone: '3065550123',
    items: [{ name: 'Ginger Beef', qty: 2 }],
  };
  const out = await createCheckout(env, { order, successUrl: 'https://s', failureUrl: 'https://f', fetchImpl });
  assert.deepEqual(out, { href: 'https://pay/x', checkoutSessionId: 'sess-9' });
  assert.equal(sent.url, 'https://apisandbox.dev.clover.com/invoicingcheckoutservice/v1/checkouts');
  assert.equal(sent.init.headers.authorization, 'Bearer pk');
  assert.equal(sent.init.headers['X-Clover-Merchant-Id'], 'MID');
  assert.deepEqual(sent.body.shoppingCart.lineItems, [{ name: 'Jade Garden order WEB-1001', price: 5123, unitQty: 1, note: '2× Ginger Beef' }]);
  assert.deepEqual(sent.body.customer, { firstName: 'Mary', lastName: 'Ann Lee', email: 'm@x.ca', phoneNumber: '3065550123' });
  assert.equal(sent.body.tips, undefined);
  assert.deepEqual(sent.body.redirectUrls, { success: 'https://s', failure: 'https://f' });
});

test('createCheckout omits plain-http redirect URLs, which Clover rejects', async () => {
  let sent;
  resetCloverTaxRate();
  const fetchImpl = fakeClover(async (url, init) => {
    sent = JSON.parse(init.body);
    return new Response(JSON.stringify({ href: 'https://pay/x', checkoutSessionId: 'sess-1' }), { status: 200 });
  });
  const env = { CLOVER_PRIVATE_KEY: 'pk', CLOVER_MERCHANT_ID: 'MID' };
  const order = { id: 'WEB-1', total_cents: 100, customer_name: 'A', items: [] };
  const origWarn = console.warn;
  console.warn = () => {};
  await createCheckout(env, { order, successUrl: 'http://localhost:8787/order/?paid=WEB-1', failureUrl: 'http://localhost:8787/x', fetchImpl });
  console.warn = origWarn;
  assert.equal(sent.redirectUrls, undefined);
});

test('createCheckout turns a Clover error into a 502', async () => {
  const fetchImpl = async () => new Response('UNAUTHORIZED', { status: 401 });
  const env = { CLOVER_PRIVATE_KEY: 'pk', CLOVER_MERCHANT_ID: 'MID' };
  const order = { id: 'WEB-1', total_cents: 100, customer_name: 'A', items: [] };
  const origError = console.error;
  console.error = () => {};
  await assert.rejects(createCheckout(env, { order, successUrl: '', failureUrl: '', fetchImpl }), { status: 502 });
  console.error = origError;
});

test('findPaidOrders maps successful payments to our order ids', async () => {
  let calledUrl;
  const line = (name) => ({ order: { lineItems: { elements: [{ name }] } } });
  const fetchImpl = async (url) => {
    calledUrl = String(url);
    return Response.json({
      elements: [
        { id: 'P1', result: 'SUCCESS', amount: 1900, ...line('Jade Garden order WEB-1007') },
        { id: 'P2', result: 'FAIL', amount: 500, ...line('Jade Garden order WEB-1008') },
        { id: 'P3', result: 'SUCCESS', amount: 700, ...line('Counter sale') },
      ],
    });
  };
  const env = { CLOVER_ENV: 'sandbox', CLOVER_PRIVATE_KEY: 'pk', CLOVER_MERCHANT_ID: 'MID' };
  const paid = await findPaidOrders(env, 1792440000000, fetchImpl);
  assert.deepEqual([...paid], [['WEB-1007', { paymentId: 'P1', amountCents: 1900 }]]);
  assert.match(calledUrl, /^https:\/\/apisandbox\.dev\.clover\.com\/v3\/merchants\/MID\/payments\?/);
  assert.match(decodeURIComponent(calledUrl), /filter=createdTime>=1792440000000/);
});

test('checkout lines: dishes with choices (order number first), delivery, tip; tax as a line without a Clover rate', () => {
  const order = {
    id: 'WEB-7', discount_cents: 0, tax_cents: 493, delivery_fee_cents: 800, delivery_place: 'apartment', tip_cents: 224,
    items: [
      { name: 'B8 Ginger Beef', qty: 1, price_cents: 1695, mods: [{ g: 'spice', n: 'Hot' }] },
      { name: 'F3 Chicken Fried Rice', qty: 2, price_cents: 1395 },
    ],
  };
  order.total_cents = 1695 + 2 * 1395 + 493 + 800 + 224;
  assert.deepEqual(checkoutLines(order), [
    { name: 'B8 Ginger Beef', price: 1695, unitQty: 1, note: 'Order WEB-7 · Hot' },
    { name: 'F3 Chicken Fried Rice', price: 1395, unitQty: 2 },
    { name: 'GST + PST (11%)', price: 493, unitQty: 1 },
    { name: 'Delivery (apartment / hotel)', price: 800, unitQty: 1 },
    { name: 'Tip', price: 224, unitQty: 1 },
  ]);
  // With the restaurant's Clover tax rate: no tax line; the dishes carry our exact tax, split by value.
  const rate = { id: 'TAX1', name: 'GST + PST', rate: 1100000 };
  const taxed = checkoutLines(order, rate);
  assert.deepEqual(taxed.map((l) => l.name), ['B8 Ginger Beef', 'F3 Chicken Fried Rice', 'Delivery (apartment / hotel)', 'Tip']);
  assert.deepEqual(taxed[0].taxRates, [{ id: 'TAX1', name: 'GST + PST', rate: 1100000, taxAmount: 186 }]);
  assert.equal(taxed[1].taxRates[0].taxAmount, 493 - 186);
  assert.equal(taxed[2].taxRates, undefined); // delivery and tip are not taxed
  // A coupon (Clover takes no minus lines) or a total that does not add up: one line.
  assert.equal(checkoutLines({ ...order, discount_cents: 100, total_cents: order.total_cents - 100 }, rate).length, 1);
  assert.deepEqual(checkoutLines({ ...order, total_cents: order.total_cents + 1 })[0].price, order.total_cents + 1);
});

test('cloverTaxRate finds the 11% rate, or none', async () => {
  resetCloverTaxRate();
  const env = { CLOVER_PRIVATE_KEY: 'pk', CLOVER_MERCHANT_ID: 'MID' };
  assert.deepEqual(await cloverTaxRate(env, fakeClover(null, [{ id: 'A', name: 'PST', rate: 600000 }, { id: 'B', name: 'GST+PST', rate: 1100000 }])),
    { id: 'B', name: 'GST+PST', rate: 1100000 });
  resetCloverTaxRate();
  assert.equal(await cloverTaxRate(env, fakeClover(null, [{ id: 'A', rate: 500000 }])), null);
  resetCloverTaxRate();
});

test('createCheckout retries as one line when Clover refuses the list', async () => {
  const bodies = [];
  resetCloverTaxRate();
  const fetchImpl = fakeClover(async (url, init) => {
    bodies.push(JSON.parse(init.body));
    return bodies.length === 1
      ? new Response('{"message":"bad line"}', { status: 400 })
      : new Response(JSON.stringify({ href: 'https://pay/y', checkoutSessionId: 'sess-2' }), { status: 200 });
  });
  const env = { CLOVER_PRIVATE_KEY: 'pk', CLOVER_MERCHANT_ID: 'MID' };
  const order = { id: 'WEB-8', total_cents: 1882, discount_cents: 0, tax_cents: 187, delivery_fee_cents: 0, tip_cents: 0, customer_name: 'A',
    items: [{ name: 'B8 Ginger Beef', qty: 1, price_cents: 1695 }] };
  const origWarn = console.warn;
  console.warn = () => {};
  try {
    const out = await createCheckout(env, { order, successUrl: 'https://s', failureUrl: 'https://f', fetchImpl });
    assert.equal(out.checkoutSessionId, 'sess-2');
  } finally {
    console.warn = origWarn;
  }
  assert.equal(bodies[0].shoppingCart.lineItems.length, 2);
  assert.deepEqual(bodies[1].shoppingCart.lineItems, [{ name: 'Jade Garden order WEB-8', price: 1882, unitQty: 1, note: '1× B8 Ginger Beef' }]);
});

test('findPaidOrders also finds the order number in the first dish note', async () => {
  const fetchImpl = async () => new Response(JSON.stringify({ elements: [
    { id: 'pay1', result: 'SUCCESS', amount: 4285, order: { lineItems: { elements: [{ name: 'B8 Ginger Beef', note: 'Order WEB-7 · Hot' }, { name: 'Tip' }] } } },
  ] }), { status: 200 });
  const paid = await findPaidOrders({ CLOVER_PRIVATE_KEY: 'pk', CLOVER_MERCHANT_ID: 'MID' }, 0, fetchImpl);
  assert.deepEqual(paid.get('WEB-7'), { paymentId: 'pay1', amountCents: 4285 });
});
