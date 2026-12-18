// Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { autoPrintReceived, autoPrintTickets, disconnectPrinter, newPrinterToken, parseResults, printerRequest, printerStatus, queuePrint, savePrinterSettings, starDone, starJob, starPoll } from './printer.js';
import { xmlToPages } from './raster.js';
import { dishSize, plain, receiptXml, ticketXml, wrap } from './receipt.js';

function fakeDb() {
  const sql = new DatabaseSync(':memory:');
  sql.exec(`CREATE TABLE sync_state (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT);
    CREATE TABLE orders (id TEXT, source TEXT, status TEXT, delivery_type TEXT, items_json TEXT, total_cents INTEGER, payment_status TEXT, created_at TEXT, customer_notes TEXT);
    CREATE TABLE order_payments (id INTEGER, order_id TEXT, method TEXT, amount_cents INTEGER, label TEXT, tendered_cents INTEGER, change_cents INTEGER, created_at TEXT);
    CREATE TABLE kitchen_tickets (id INTEGER PRIMARY KEY, order_id TEXT, kind TEXT, items_json TEXT, voids_json TEXT, note TEXT, created_at TEXT, done_at TEXT, updated_at TEXT)`);
  sql.exec(readFileSync(new URL('../../migrations/0018_print_jobs.sql', import.meta.url), 'utf8'));
  const stmt = (q, p) => ({ first: async () => sql.prepare(q).get(...p) ?? null, all: async () => ({ results: sql.prepare(q).all(...p) }), run: async () => sql.prepare(q).run(...p) });
  const at = new Date().toISOString();
  sql.prepare('INSERT INTO orders VALUES (?,?,?,?,?,?,?,?,?)').run('WEB-1', 'Web', 'pending', 'pickup', JSON.stringify([{ id: null, name: 'A1. Egg <Roll>', price_cents: 500, qty: 2 }]), 1110, 'paid', at, '');
  sql.prepare('INSERT INTO kitchen_tickets VALUES (7,?,?,?,?,?,?,NULL,?)').run('WEB-1', 'NEW', JSON.stringify([{ qty: 1, name: 'Soup', mods: ['Gluten free'], note: 'hot' }]), '[]', '', at, at);
  return { prepare: (q) => ({ ...stmt(q, []), bind: (...p) => stmt(q, p) }), jobs: () => sql.prepare('SELECT * FROM print_jobs ORDER BY id').all() };
}
const GET = new URLSearchParams('ConnectionType=GetRequest&ID=');
const answer = (job, ok, code = '') => new URLSearchParams({ ConnectionType: 'SetResponse', ResponseFile: `<PrintResponseInfo Version="2.00"><ePOSPrint><Parameter><devid>local_printer</devid><printjobid>${job}</printjobid></Parameter><PrintResponse><response success="${ok}" code="${code}" status="1"/></PrintResponse></ePOSPrint></PrintResponseInfo>` });
const jobIds = (xml) => [...xml.matchAll(/<printjobid>(.*?)</g)].map((m) => m[1]);

test('only the current secret address gets slips', async () => {
  const db = fakeDb();
  assert.deepEqual(await printerStatus(db), { on: false });
  await assert.rejects(printerRequest(db, 'a'.repeat(48), GET), (e) => e.status === 404);
  const old = await newPrinterToken(db), token = await newPrinterToken(db);
  await assert.rejects(printerRequest(db, old, GET), (e) => e.status === 404);
  assert.equal((await printerStatus(db)).online, false);
  assert.equal(await printerRequest(db, token, GET), '');
  assert.equal((await printerStatus(db)).online, true);
  assert.equal((await printerStatus(db, Date.now() + 4 * 60000)).online, false);
  await disconnectPrinter(db);
  await assert.rejects(printerRequest(db, token, GET), (e) => e.status === 404);
});

test('automatic slips print once and follow the switches', async () => {
  const db = fakeDb(), order = { id: 'WEB-1', source: 'Web', delivery_type: 'pickup' };
  await autoPrintReceived(db, order); // no printer: nothing queued
  assert.equal(db.jobs().length, 0);
  const token = await newPrinterToken(db);
  await autoPrintReceived(db, order); await autoPrintReceived(db, order);
  await autoPrintTickets(db, order); await autoPrintTickets(db, order);
  assert.deepEqual(db.jobs().map((j) => j.kind), ['kitchen', 'customer', 'kitchen', 'customer']);
  const xml = await printerRequest(db, token, GET);
  assert.deepEqual(jobIds(xml), db.jobs().map((j) => `JG-${j.id}-1`));
  assert.equal(xml.match(/Egg &lt;Roll&gt;/g).length, 3); // online kitchen slip + both receipts
  assert.equal(await printerRequest(db, token, GET), ''); // waiting for the result
  await printerRequest(db, token, answer('JG-1-1', true));
  assert.deepEqual(db.jobs().map((j) => j.status), ['done', 'sent', 'sent', 'sent']);
  await savePrinterSettings(db, { auto_customer: false });
  await autoPrintReceived(db, { id: 'WC-9', source: 'WooCommerce' });
  assert.deepEqual(db.jobs().slice(4).map((j) => j.kind), ['kitchen']);
});

test('a change sent later prints a corrected receipt but no kitchen slip', async () => {
  const db = fakeDb();
  await newPrinterToken(db);
  await db.prepare("UPDATE kitchen_tickets SET kind = 'CHANGE'").run();
  await autoPrintTickets(db, { id: 'WEB-1', source: 'Phone', delivery_type: 'pickup' });
  assert.deepEqual(db.jobs().map((j) => j.kind), ['customer']);
});

test('dine-in prints the kitchen ticket and the customer receipt, like every order', async () => {
  const db = fakeDb();
  await newPrinterToken(db);
  await autoPrintTickets(db, { id: 'WEB-1', source: 'Walk-in', delivery_type: 'dinein' });
  assert.deepEqual(db.jobs().map((j) => j.kind), ['kitchen', 'customer']);
});

test('Print > Kitchen & bar slips: the whole dine-in order, drinks (typed ones too) on the bar slip', async () => {
  const db = fakeDb(), token = await newPrinterToken(db);
  const items = [{ id: 42, name: 'Chicken Fried Rice', price_cents: 1395, qty: 1 }, { id: null, custom: 'alcohol', liquor: true, name: 'Sake', price_cents: 900, qty: 1 }];
  await db.prepare("UPDATE orders SET id = 'ORD-1', source = 'Walk-in', delivery_type = 'dinein', items_json = ?").bind(JSON.stringify(items)).run();
  await queuePrint(db, 'kitchen', 'ORD-1');
  await queuePrint(db, 'kitchen', 'ORD-1'); // every tap prints
  assert.equal(db.jobs().length, 2);
  const [kitchen, bar] = (await printerRequest(db, token, GET)).split('<cut type="feed"/>');
  assert.match(kitchen, /CK FR/);
  assert.doesNotMatch(kitchen, /Sake|BAR</);
  assert.match(bar, /BAR<[^]* ALC <[^]*Sake/);
  assert.doesNotMatch(bar, /CK FR/);
});

test('out of paper: staff see it, and the slip prints after it is fixed', async () => {
  const db = fakeDb(), token = await newPrinterToken(db), now = Date.now() + 1000;
  await queuePrint(db, 'customer', 'WEB-1');
  for (let i = 0; i < 6; i++) {
    const t = now + i * 20000;
    const [id] = jobIds(await printerRequest(db, token, GET, t));
    assert.ok(id, `try ${i}`);
    await printerRequest(db, token, answer(id, false, 'EPTR_REC_EMPTY'), t);
    assert.equal((await printerStatus(db, t)).problem, 'Out of paper');
  }
  const xml = await printerRequest(db, token, GET, now + 200000);
  assert.doesNotMatch(xml, /DUPLICATE/);
  await printerRequest(db, token, answer(jobIds(xml)[0], true), now + 200000);
  assert.equal(db.jobs()[0].status, 'done');
});

test('no result: sent again as a possible duplicate, at most 3 times; old slips never print', async () => {
  const db = fakeDb(), token = await newPrinterToken(db), now = Date.now() + 1000;
  await queuePrint(db, 'merchant', 'WEB-1');
  assert.doesNotMatch(await printerRequest(db, token, GET, now), /DUPLICATE/);
  assert.match(await printerRequest(db, token, GET, now + 100000), /POSSIBLE DUPLICATE/);
  assert.match(await printerRequest(db, token, GET, now + 200000), /POSSIBLE DUPLICATE/);
  assert.equal(await printerRequest(db, token, GET, now + 300000), '');
  assert.equal(db.jobs()[0].status, 'failed');
  await queuePrint(db, 'test');
  assert.equal(await printerRequest(db, token, GET, now + 2 * 3600000), '');
});

test('unknown orders and bad data are refused', async () => {
  const db = fakeDb();
  await assert.rejects(queuePrint(db, 'test'), (e) => e.status === 409);
  await newPrinterToken(db);
  await assert.rejects(queuePrint(db, 'customer', 'X-1'), (e) => e.status === 404);
  await assert.rejects(queuePrint(db, '', 'WEB-1'), (e) => e.status === 400);
  assert.deepEqual(parseResults('<junk>'), []);
});

// What the paper shows: text elements only, style tags dropped.
const paper = (xml) => [...xml.matchAll(/<text>([^<]*)<\/text>/g)].map((m) => m[1]).join('').replace(/&#10;/g, '\n').split('\n');
const ORDER = { id: 'ORD-1', status: 'pending', delivery_type: 'pickup', delivery_time_slot: 'Pick Up', created_at: '2026-12-08T18:00:00Z', customer_name: 'Zoë', customer_phone: '(306) 555-1234', customer_notes: '',
  items: [{ id: null, name: 'Gluten Free Combo', qty: 1, price: 14.95, mods: [{ n: 'Gluten free' }, { n: 'Hot' }], components: [{ name: 'Rice', qty: 2 }], note: '' }],
  subtotal: 14.95, discount: 0, tax: 1.64, total: 16.59, delivery_fee: 0, tip: 0, payments: [], balance: 16.59, payment_status: 'in_store' };

test('receipt: lines fit the paper, GF once, contents only on the merchant copy', () => {
  const c = paper(receiptXml(ORDER, 'customer')), m = paper(receiptXml(ORDER, 'merchant'));
  assert.ok([...c, ...m].every((l) => l.length <= 42));
  const dish = c.find((l) => l.includes('Gluten Free Combo'));
  assert.match(dish, /^1x  GF  Gluten Free Combo +\$14\.95$/); // as large as it fits on one line: 42 characters
  assert.equal(dish.length, 42);
  assert.ok(!c.includes('  - Gluten free') && c.includes('  - Hot'));
  assert.ok(!c.includes('  - 2x Rice') && m.includes('  - 2x Rice'));
  assert.ok(!c.some((l) => /PAID/.test(l)) && c.some((l) => l.endsWith('Zoe (306) 555-1234')));
});

test('kitchen slip: short names, no dish prices, no set-dinner contents, the order note on top and below', () => {
  const o = { ...ORDER, customer_notes: 'No extra MSG' };
  const t = paper(ticketXml({ kind: 'NEW', voids: [], note: '', created_at: ORDER.created_at, items: [
    { qty: 1, name: 'Dinner for Two', mods: ['Sweet & Sour Pork'], components: [{ name: 'SpR', qty: 2 }], note: '' },
    { qty: 2, name: 'Sweet and Sour Boneless Pork Deluxe', mods: ['Gluten free', 'Hot'], components: [], note: 'no onion' }] }, o));
  assert.ok(!t.some((l) => /SpR|PRE-ORDER/.test(l)) && !t.some((l) => /\$/.test(l) && !/^(Subtotal|Tip|TOTAL) /.test(l)));
  assert.ok(t.includes('1x DIN 2') && t.includes('  - S/S PK') && t.includes('  ** no onion') && t.some((l) => /^2x  GF  /.test(l)));
  assert.ok(!t.some((l) => /^   \w/.test(l))); // every dish on one line
  const at = t.flatMap((l, i) => (l === '** No extra MSG **' ? [i] : []));
  assert.ok(at.length === 2 && at[0] < t.indexOf('1x DIN 2') && at[1] > t.indexOf('  ** no onion'));
  assert.equal(t[0], 'Order - 1Zoe'); // same line, the name is moved to the right edge
});

test('delivery: street only, the driver note below it, the order note around the dishes', () => {
  const c = paper(receiptXml({ ...ORDER, delivery_type: 'delivery', delivery_address: 'Best Western Plus Moose Jaw, 350 Diefenbaker Dr, Room 111, Moose Jaw, SK S6J 1N2', delivery_note: 'Side door', customer_notes: 'No onion' }, 'customer'));
  assert.ok(!c.some((l) => /S6J|, SK$|^Moose Jaw/.test(l)) && c.includes('Best Western Plus, 350 Diefenbaker Dr, Room 111'));
  assert.ok(c.indexOf('Note: Side door') > c.findIndex((l) => l.includes('Room 111')));
  const at = c.flatMap((l, i) => (l === '** No onion **' ? [i] : [])), dish = c.findIndex((l) => l.startsWith('1x'));
  assert.ok(at.length === 2 && at[0] < dish && at[1] > dish && c[at[0] - 1].startsWith('=='));
});

test('kitchen slip: deliveries and pickups end with the amounts, dine-in and Skip have none', () => {
  const t = (o) => paper(ticketXml({ kind: 'NEW', voids: [], note: '', created_at: ORDER.created_at, items: [{ qty: 1, name: 'A1. Egg Roll', mods: [], note: '' }] }, { ...ORDER, ...o }));
  const d = { delivery_type: 'delivery', delivery_address: '1 Main St', delivery_fee: 7, tip: 5, total: 28.59, balance: 28.59 };
  for (const none of [{ delivery_type: 'dinein' }, { skip_no: '48213' }]) assert.ok(!t(none).some((l) => /\$|PAID|COLLECT/.test(l)));
  const amounts = (l) => l.filter((x) => x.includes('$')).map((x) => x.replace(/ +/, ' '));
  const p = { delivery_type: 'pickup', tip: 0, total: 16.59, balance: 16.59, payment_status: 'in_store' };
  assert.deepEqual(amounts(t(p)), ['Subtotal $14.95', 'TOTAL $16.59']);
  assert.ok(!t(p).some((l) => /PAID/.test(l)) && t({ ...p, balance: 0 }).includes('PAID') && amounts(t({ ...p, tip: 2 })).includes('Tip $2.00'));
  const due = t(d);
  assert.ok(!due.some((l) => /PAID|COLLECT/.test(l)));
  assert.deepEqual(due.filter((l) => l.includes('$')).map((l) => l.replace(/ +/, ' ')), ['Subtotal $14.95', 'Delivery $7.00', 'Tip $5.00', 'TOTAL $28.59']);
  assert.ok(t({ ...d, balance: 0 }).includes('PAID'));
  assert.ok(t({ ...d, balance: 0, payment_status: 'paid' }).includes('PAID ONLINE'));
});

test('the pickup or delivery time stands at the end, above PAID and Thank you', () => {
  const o = { ...ORDER, delivery_type: 'pickup', delivery_time_slot: '6:45 PM (in 25 min)', payment_status: 'paid' };
  const order = (lines, ...res) => { const at = res.map((r) => lines.findIndex((l) => r.test(l))); assert.ok(at.every((n, i) => n >= 0 && (!i || n > at[i - 1])), at.join()); };
  for (const copy of ['customer', 'merchant']) order(paper(receiptXml(o, copy)), /^TOTAL/, /^Pick up: 6:45 PM/, /^PAID/, /^Thank you/);
  const slip = (x) => paper(ticketXml({ kind: 'NEW', voids: [], note: '', created_at: o.created_at, items: [{ qty: 1, name: 'A1. Egg Roll', mods: [], note: '' }] }, { ...o, ...x }));
  order(slip({}), /^1x/, /^TOTAL/, /^Pick up \(25 min\):$/, /^6:45 PM$/, /^PAID/);
  order(slip({ delivery_time_slot: 'Fri Dec 18 · 11:00 – 11:30 AM' }), /^TOTAL/, /^Pick up:$/, /^Fri Dec 18$/, /^11:00 - 11:30 AM$/, /^PAID/);
  order(slip({ delivery_time_slot: 'Waiting Outside' }), /^1x/, /^TOTAL/, /^ WAITING OUTSIDE /, /^PAID/);
  order(slip({ skip_no: '48213' }), /^1x/, /^6:45 PM$/);
  order(paper(receiptXml({ ...o, skip_no: '48213' }, 'customer')), /^1x/, /^Pick up: 6:45 PM/, /^PAID ON SKIP/, /^Thank you/);
});

test('order number on paper, and a long name never runs into it', () => {
  const top = (id, customer_name) => paper(ticketXml({ note: '', created_at: ORDER.created_at, items: [] }, { ...ORDER, id, customer_name }));
  assert.deepEqual(['WEB-1018', 'WC-2654', 'ORD-1017'].map((id) => top(id, '')[0].replace('(306) 555-1234', '')), ['Online Order - 1018', 'Online Order - 2654', 'Order - 1017']);
  const long = top('WEB-1018', 'Bartholomew Featherstonehaugh');
  assert.ok(long[0].length < 42 && long[1].includes('Featherstonehaugh'));
});

test('the customer reads full dish names, the merchant copy keeps the kitchen name', () => {
  const o = { ...ORDER, items: [{ ...ORDER.items[0], name: 'A1. Egg Roll', mods: [] }] };
  const c = paper(receiptXml(o, 'customer')), m = paper(receiptXml(o, 'merchant'));
  assert.ok(c.some((l) => /^1x Egg Roll /.test(l)) && !c.some((l) => /EGG/.test(l)) && m.some((l) => /^1x EGG /.test(l)));
});

test('ordered ahead: marked, with the day', () => {
  const pre = (slot) => paper(receiptXml({ ...ORDER, delivery_time_slot: slot }, 'customer'));
  assert.ok(pre('Wed Dec 9 · 11:30 AM – 12:00 PM').includes(' PRE-ORDER '));
  assert.ok(pre('6:30 – 7:00 PM').some((l) => /Tue Dec 8, 6:30 - 7:00 PM$/.test(l)) && pre('6:30 – 7:00 PM').includes(' PRE-ORDER '));
  assert.ok(!pre('12:30 – 1:00 PM').includes(' PRE-ORDER ') && !pre('ASAP').includes(' PRE-ORDER ') && !pre('1:15 PM (in 75 min)').includes(' PRE-ORDER ')); // ordered at noon
  assert.ok(pre('Waiting Outside').some((l) => /^Pick up: Waiting Outside$/.test(l)) && !pre('Waiting Outside').includes(' PRE-ORDER '));
  const slip = paper(ticketXml({ kind: 'NEW', voids: [], note: '', created_at: ORDER.created_at, items: [] }, { ...ORDER, delivery_time_slot: 'Waiting Outside' }));
  assert.ok(slip.includes(' WAITING OUTSIDE ') && !slip.some((l) => /^Pick up/.test(l)));
  assert.ok(pre('ASAP').some((l) => /^Pick up: 12:15 PM \(15 min\)$/.test(l)) && !pre('ASAP').some((l) => /ASAP/.test(l))); // POS: 15 min
  const web = paper(receiptXml({ ...ORDER, id: 'WEB-1', source: 'Web', delivery_time_slot: 'ASAP' }, 'customer'));
  assert.ok(web.some((l) => /^Pick up: 12:45 PM \(45 min\)$/.test(l))); // website: 45 min (owner, 2026-12-11)
});

test('dishes: the largest size where every dish fits on one line', () => {
  assert.deepEqual(dishSize([8]), { em: true, w: 4, h: 4 });
  assert.deepEqual(dishSize([8, 16]), { em: true, w: 3, h: 3, small: true });
  assert.deepEqual(dishSize([99]), { em: true, h: 2, small: true });
});

test('text is reduced to what the printer has', () => {
  assert.equal(plain('Café × 2 – “ok”\n\u0007 炒饭'), 'Cafe x 2 - "ok" ? ?');
  assert.deepEqual(wrap('abcdefgh ij', 4), ['abcd', 'efgh', 'ij']);
});

test('Star CloudPRNT: one slip at a time as a PNG, then its result', async () => {
  const db = fakeDb(), order = { id: 'WEB-1', source: 'Web', delivery_type: 'pickup' };
  const token = await newPrinterToken(db);
  await assert.rejects(starPoll(db, 'b'.repeat(48), {}), (e) => e.status === 404);
  assert.deepEqual(await starPoll(db, token, { statusCode: '200%20OK' }), { jobReady: false });
  assert.equal((await printerStatus(db)).kind, 'star');
  await autoPrintReceived(db, order);
  const poll = await starPoll(db, token, { statusCode: '200%20OK', printingInProgress: false });
  assert.deepEqual(poll, { jobReady: true, mediaTypes: ['image/png'], jobToken: 'JG-1-1' });
  assert.deepEqual(await starPoll(db, token, { statusCode: '200 OK', printingInProgress: true }), { jobReady: false });
  const png = await starJob(db, token, new URLSearchParams({ token: 'JG-1-1', type: 'image/png' }));
  assert.deepEqual([...png.slice(1, 4)].map((c) => String.fromCharCode(c)).join(''), 'PNG');
  assert.equal(new DataView(png.buffer).getUint32(16), 576);
  await starDone(db, token, new URLSearchParams({ code: '200 OK', token: 'JG-1-1' }));
  assert.deepEqual(db.jobs().map((j) => j.status), ['done', 'queued']);
  // Out of paper: kept, shown, and tried again later.
  assert.equal((await starPoll(db, token, { statusCode: '200 OK' })).jobToken, 'JG-2-1');
  await starDone(db, token, new URLSearchParams({ code: '410 Out of paper', token: 'JG-2-1' }));
  assert.equal(db.jobs()[1].status, 'queued');
  assert.equal((await starPoll(db, token, { statusCode: '410%20Paper%20Empty' })).jobReady, false);
  assert.equal((await printerStatus(db)).problem, 'Paper Empty');
  assert.equal((await starPoll(db, token, { statusCode: '200 OK' }, Date.now() + 20000)).jobToken, 'JG-2-2');
});

test('Star: a dine-in kitchen slip and its bar slip are two pictures, both printed', async () => {
  const o = { ...ORDER, delivery_type: 'dinein', table_id: 'W1' };
  const t = { kind: 'NEW', voids: [], note: '', created_at: ORDER.created_at, items: [{ qty: 1, name: 'A1. Egg Roll', mods: [], note: '' }, { qty: 1, custom: 'drink', name: 'Coke', mods: [], note: '' }] };
  const pages = xmlToPages(ticketXml(t, o));
  assert.equal(pages.length, 2);
  assert.ok(pages.every((p) => p.rows.length > 100 && p.rows.every((r) => r.length === 576)));
});
