// Slips for the receipt printer as ePOS-Print XML (Epson TM-T88VI, 80 mm paper, built-in font A = 42
// characters per line). Same content and layout as the browser receipt in web/public/staff-app/js/print.js:
// change both together. The kitchen ticket has large dish names and no prices.
// The printer only has Latin characters: everything else is replaced, and all text is escaped here.

import zhBitmaps from '../../data/zh-bitmaps.json' with { type: 'json' };
import { getMenu, getPosItem, isDrink, zhName } from '../lib/menu.js';
import { RESTAURANT_TIME_ZONE } from '../lib/util.js';
import { deliveryLabel } from '../../web/src/lib/address.js';
import { isPreOrder, shownSlot, slotDateText, WAITING } from '../../web/src/lib/slots.js';

const COLS = 42;
const CHAR_DOTS = 12; // one character of font A
const ZH_HEIGHT = 34; // dots, as in tools/make_zh_names.py
const SMALL_COLS = 56; // font B
const SMALL_DOTS = 9;
const HEAD_RIGHT = 30; // customer column at the top
const RESTAURANT = ['JADE GARDEN RESTAURANT', '471 Main St N, Moose Jaw, SK S6H 0W5', '(306) 694-5566'];

export const plain = (s) => String(s ?? '')
  .replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[‐-―−]/g, '-')
  .replace(/×/g, 'x').replace(/[·•]/g, '-').replace(/…/g, '...')
  .normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .replace(/\s+/g, ' ').replace(/[^\x20-\x7e]+/g, '?');
const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const shortName = (name) => String(name || '').replace(/^[A-Z]{1,2}\d+[A-Za-z]?\.?\s+/, '');
let byName = null;
function menuByName(name) {
  byName ||= new Map(getMenu().map((m) => [m.name.toLowerCase(), m]));
  return byName.get(String(name || '').toLowerCase());
}
const kitchenName = (id, name) => (id != null ? getPosItem(id) : menuByName(name))?.short || '';
// Same rule as gfText / isGfLine in staff-app core.js.
const gfText = (n) => /gluten[\s-]*free|^gf$/i.test(n) && !/:\s*no\b/i.test(n);
const isGf = (it) => (it.mods || []).some((m) => gfText(m.n ?? m)) || gfText(shortName(it.name));

const money = (n) => '$' + Number(n || 0).toFixed(2);
const when = (iso, opts) => plain(new Date(iso).toLocaleString('en-US', { timeZone: RESTAURANT_TIME_ZONE, ...opts }));
const stamp = (iso) => when(iso, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const KIND = { delivery: 'DELIVERY', dinein: 'DINE-IN', pickup: 'PICK UP' };
// On paper: "Online Order - 1018" (website and WordPress), "Order - 1017" (POS).
const orderNo = (o) => (o.skip_no ? `Skip Order - ${o.skip_no}` : `${/^(WEB|WC)-/.test(o.id) ? 'Online Order' : 'Order'} - ${o.id.replace(/^[A-Z]+-/, '')}`);
const paidText = (o) => (o.skip_no ? 'PAID ON SKIP' : o.payment_status === 'paid' ? 'PAID ONLINE' : 'PAID');
const slotText = (o) => plain(slotDateText(shownSlot(o.delivery_time_slot, o.delivery_type, o.created_at, o.source === 'Web', o.web_wait_min), o.created_at).replace(/\s*·\s*/, ', ').replace('(in ', '('));
const typeText = (o) => `${KIND[o.delivery_type] || 'ORDER'}${o.table_id ? ` - TABLE ${o.table_id}` : ''}`;
// Deliveries stay in town: the slips leave out the city, also in hotel names ("Best Western Plus Moose Jaw").
const street = (a) => a.replace(/,\s*Moose Jaw(,?\s*(SK|Saskatchewan))?([\s,]+[A-Z]\d[A-Z] ?\d[A-Z]\d)?(,?\s*Canada)?\s*$/i, '').replace(/\s+Moose Jaw(?=,|$)/gi, '');
// oneLine: name and phone together when they fit.
const nameAndPhone = (o, oneLine) => {
  const both = `${o.customer_name}  ${o.customer_phone}`;
  if (oneLine && o.customer_name && o.customer_phone && plain(both).length < HEAD_RIGHT) return [[both, { em: true }]];
  return [...(o.customer_name ? [[o.customer_name, {}]] : []), ...(o.customer_phone ? [[o.customer_phone, { em: true }]] : [])];
};
const customer = (o, oneLine = false) => (o.delivery_type === 'dinein' ? [] : [
  ...nameAndPhone(o, oneLine),
  ...(o.delivery_type === 'delivery' && o.delivery_address ? [[street(o.delivery_address), { em: true, h: 2, small: true }]] : []),
  ...(o.delivery_type === 'delivery' && o.delivery_note ? [[`Note: ${o.delivery_note}`, { em: true }]] : []),
]);

/** Splits text into lines of at most `width` characters, at spaces where possible. */
export function wrap(text, width) {
  const out = [];
  let line = '';
  for (let word of plain(text).trim().split(' ')) {
    while (word.length > width) {
      if (line) { out.push(line); line = ''; }
      out.push(word.slice(0, width));
      word = word.slice(width);
    }
    if (!line) line = word;
    else if (line.length + 1 + word.length <= width) line += ' ' + word;
    else { out.push(line); line = word; }
  }
  if (line) out.push(line);
  return out.length ? out : [''];
}

const colsOf = (style) => Math.floor((style.small ? SMALL_COLS : COLS) / (style.w || 1)); // characters on one line

class Slip {
  constructor() {
    this.out = ['<text lang="en"/>', '<text smooth="true"/>', '<text font="font_a"/>'];
    this.now = {};
  }
  // Text attributes stay on until changed, so only changes are sent.
  style({ align = 'left', w = 1, h = 1, em = false, rev = false, small = false } = {}) {
    const n = this.now;
    if (n.align !== align) this.out.push(`<text align="${align}"/>`);
    if (Boolean(n.small) !== small) this.out.push(`<text font="${small ? 'font_b' : 'font_a'}"/>`);
    if (n.w !== w || n.h !== h) this.out.push(`<text width="${w}" height="${h}"/>`);
    if (n.em !== em || n.rev !== rev) this.out.push(`<text reverse="${rev}" ul="false" em="${em}" color="color_1"/>`);
    this.now = { align, w, h, em, rev, small };
    return this;
  }
  // Top of both slips: order number and type on the left, customer on the right (right-aligned).
  // Below the left side the whole width is free: the address and the driver note take one line each, in the small font (the address double height).
  head(left, right) {
    const rows = [];
    for (const [text, style] of right) {
      const l0 = left[rows.length];
      if (l0) {
        const room = COLS - 1 - Math.ceil((plain(l0[0]).length * (l0[1].small ? SMALL_DOTS : CHAR_DOTS)) / CHAR_DOTS);
        for (const l of wrap(text, Math.min(HEAD_RIGHT, room))) rows.push([l, style]);
        continue;
      }
      const small = style.small || plain(text).trim().length > COLS;
      for (const l of wrap(text, small ? SMALL_COLS : COLS)) rows.push([l, { ...style, small }]);
    }
    for (let i = 0; i < Math.max(left.length, rows.length); i++) {
      if (left[i]) this.style(left[i][1]).raw(left[i][0]);
      if (rows[i]) {
        const [text, style] = rows[i];
        this.style(style).out.push(`<text x="${COLS * CHAR_DOTS - text.length * (style.small ? SMALL_DOTS : CHAR_DOTS)}"/>`);
        this.raw(text);
      }
      this.nl();
    }
    return this;
  }
  // Text that already went through plain(): padding and indents are kept.
  raw(text) { if (text) this.out.push(`<text>${xml(text)}</text>`); return this; }
  nl() { this.out.push('<text>&#10;</text>'); return this; }
  line(text, style = {}) {
    // White on black gets a space on both sides.
    for (const l of wrap(text, colsOf(style) - (style.rev ? 2 : 0))) this.style(style).raw(style.rev ? ` ${l} ` : l).nl();
    return this;
  }
  indent(text, style = {}, by = 2) {
    const width = colsOf(style) - by;
    wrap(text, width).forEach((l) => this.style(style).raw(' '.repeat(by) + l).nl());
    return this;
  }
  rule(ch = '-') { return this.style().raw(ch.repeat(COLS)).nl(); }
  row(left, right, style = {}) {
    const width = colsOf(style), r = plain(right);
    const ls = wrap(left, width - r.length - 1);
    ls.forEach((l, i) => this.style(style).raw(i ? l : l.padEnd(width - r.length) + r).nl());
    return this;
  }
  // "1x  GF  Gluten Free Combo            $14.95": quantity, GF in white on black, the dish, the price.
  // Alcohol has ALC in the place of GF.
  dish(qty, gf, name, price, style, liquor = false) {
    const width = colsOf(style), q = `${qty}x `, r = plain(price || '');
    const tag = gf ? ' GF ' : liquor ? ' ALC ' : '', lead = q.length + (tag && tag.length + 1);
    const ls = wrap(name, width - lead - (r ? r.length + 1 : 0));
    ls.forEach((l, i) => {
      if (i) this.style(style).raw(' '.repeat(q.length) + l).nl();
      else {
        this.style(style).raw(q);
        if (tag) this.style({ ...style, rev: true }).raw(tag).style(style).raw(' ');
        this.raw(r ? l.padEnd(width - lead - r.length) + r : l).nl();
      }
    });
    return this;
  }
  // "1x 烤鸭" in large type, as one picture: the printer's font has no Chinese (tools/make_zh_names.py).
  // False when it cannot be drawn (no picture, or wider than the paper); the slip then has the English name.
  zhDish(qty, gf, name) {
    const parts = [...`${qty}x `, ...(gf ? ['GF'] : []), name].map((k) => zhBitmaps[k]);
    if (!parts.every(Boolean)) return false;
    const width = parts.reduce((sum, b) => sum + b.w, 0);
    if (width > COLS * CHAR_DOTS) return false;
    const bytes = parts.map((b) => atob(b.data));
    let rows = '';
    for (let y = 0; y < ZH_HEIGHT; y++) parts.forEach((b, i) => { rows += bytes[i].slice(y * b.w / 8, (y + 1) * b.w / 8); });
    this.style().out.push(`<image width="${width}" height="${ZH_HEIGHT}" color="color_1" align="left" mode="mono">${btoa(rows)}</image>`);
    return true;
  }
  otherHead(rule) { if (rule) this.gap(10).rule(); return this.line('OTHER', { align: 'center', em: true, rev: true }).gap(6); }
  gap(dots = 12) { this.out.push(`<feed unit="${dots}"/>`); return this; }
  cut() { this.style().out.push('<feed line="1"/><cut type="feed"/>'); this.now = {}; return this; } // the next slip states its own type
  done() { return `<epos-print xmlns="http://www.epson-pos.com/schemas/2011/03/epos-print">${this.out.join('')}<feed line="1"/><cut type="feed"/></epos-print>`; }
}

// Dish sizes, largest first (owner, 2026-12-17: as large as possible, but every dish on one line).
// Characters a line: 10, 14, 18, 21, 28, 42, 56.
const DISH_SIZES = [{ w: 4, h: 4 }, { w: 3, h: 3 }, { w: 3, h: 3, small: true }, { w: 2, h: 2 }, { w: 2, h: 2, small: true }, { h: 2 }, { h: 2, small: true }]
  .map((x) => ({ em: true, ...x }));
// Characters of a dish line as Slip.dish prints it: "2x  GF  NAME  $9.95".
const dishChars = (qty, gf, name, price = '', liquor = false) =>
  `${qty}x `.length + (gf ? 5 : liquor ? 6 : 0) + plain(name).trim().length + (price ? plain(price).length + 1 : 0);
/** The largest dish size where every one of these dish lines fits on one line (the smallest when none does). */
export const dishSize = (chars) => DISH_SIZES.find((st) => colsOf(st) >= Math.max(0, ...chars)) || DISH_SIZES.at(-1);

const discLabel = (d) => (d.t === 'pct' ? (d.v >= 100 ? 'Comp' : `${d.v}% off`) : `${money(d.v / 100)} off`);

/** o: toStaffOrder shape (dollars). copy 'merchant' also lists what is in a set dinner. */
export function receiptXml(o, copy, { again = false, at = new Date().toISOString() } = {}) {
  const s = new Slip();
  const prices = !(o.skip_no && copy === 'customer'); // Skip has its own prices: the customer already paid those
  if (again) s.line('POSSIBLE DUPLICATE', { align: 'center', rev: true });
  s.line(RESTAURANT[0], { align: 'center', em: true, h: 2 });
  s.line(RESTAURANT[1], { align: 'center' }).line(RESTAURANT[2], { align: 'center' }).rule();
  s.head([[orderNo(o), o.skip_no ? { em: true, h: 2 } : { small: true }], ...(o.skip_no ? [] : [[typeText(o), { small: true, em: o.delivery_type === 'dinein' }]])], [[stamp(o.created_at), { small: true }], ...customer(o, true)]);
  if (o.delivery_type !== 'dinein') {
    if (isPreOrder(o.delivery_time_slot, o.created_at)) s.rule().gap(6).line('PRE-ORDER', { align: 'center', em: true, h: 2, rev: true }).gap(6);
  }
  // The pickup or delivery time stands at the end, above PAID and "Thank you!" (owner, 2026-12).
  const time = () => s.line(`${o.delivery_type === 'delivery' ? 'Deliver' : 'Pick up'}: ${slotText(o)}`, { align: 'center', em: true, h: 2, small: true });
  // A note for the whole order stands above the first dish and again below the last one, on both slips.
  // Dishes as large as they fit on one line with the price (dishSize); notes in the double-size small font.
  const dishName = (it) => (copy === 'merchant' && kitchenName(it.id, it.name)) || shortName(it.name);
  const priceOf = (it) => (!prices ? '' : it.free ? 'FREE' : money(it.price * it.qty));
  const dishStyle = dishSize([...o.items.map((it) => dishChars(it.qty, isGf(it), dishName(it), priceOf(it), it.liquor)),
    ...(o.utensils || []).map((u) => dishChars(u.qty, false, u.name))]);
  const noteStyle = { em: true, w: 2, h: 2, small: true }, sub = { h: 2 };
  const note = () => o.customer_notes && s.gap(6).line(`** ${o.customer_notes} **`, { ...noteStyle, align: 'center' }).gap(6);
  s.rule('=');
  note();
  // Dine-in: drinks and alcohol (marked) below a line (owner, 2026-12).
  const otherAt = o.delivery_type === 'dinein' ? o.items.findIndex(isDrink) : -1;
  for (const [i, it] of o.items.entries()) {
    if (i === otherAt && i) s.gap(6).rule();
    const short = copy === 'merchant' ? kitchenName(it.id, it.name) : '', full = shortName(it.name); // customers read full names
    s.dish(it.qty, isGf(it), short || full, priceOf(it), dishStyle, it.liquor);
    if (short) s.indent(full, sub);
    for (const m of it.mods || []) if (!gfText(m.n)) s.indent(`- ${m.n}${m.price && prices ? ` +${money(m.price)}` : ''}`, sub);
    if (copy === 'merchant') for (const c of it.components || []) s.indent(`- ${c.qty * it.qty}x ${shortName(c.name)}`, sub);
    if (it.note) s.indent(`* ${it.note}`, noteStyle);
    if (it.disc && prices) s.row(`  ${discLabel(it.disc)}`, `-${money(it.disc_amount)}`);
  }
  for (const u of o.utensils || []) s.dish(u.qty, false, u.name, '', dishStyle);
  note();
  s.rule();
  if (!prices) {
    time();
    return s.gap().line(o.status === 'cancelled' ? 'CANCELLED' : paidText(o), { align: 'center', em: true, h: 2 })
      .gap().line('Thank you!', { align: 'center' }).line(`Printed ${stamp(at)}`, { align: 'center' }).done();
  }
  const itemDisc = o.items.reduce((sum, it) => sum + Math.round((it.disc_amount || 0) * 100), 0);
  const orderDisc = Math.round(o.discount * 100) - itemDisc;
  const sp = copy === 'merchant' ? o.split : null; // two totals for the cash register; customers get one (owner, 2026-12)
  if (!sp || o.discount) s.row(o.split ? 'Subtotal' : 'Food subtotal', money(o.subtotal));
  if (itemDisc) s.row('Item discounts', `-${money(itemDisc / 100)}`);
  if (orderDisc > 0) s.row(o.coupon_code ? `Coupon ${o.coupon_code}` : 'Discount', `-${money(orderDisc / 100)}`);
  if (!sp) {
    if (!o.split || o.split.food) s.row('GST/PST (11%)', money(o.food_tax));
    if (o.split) s.row('Alcohol GST/LCT (15%)', money(o.liquor_gst + o.lct));
  } else {
    if (o.discount) s.rule();
    if (sp.food) s.row('FOOD & DRINKS', money(sp.food), { em: true }).row('  GST/PST (11%)', money(o.food_tax)).row('  Food & drinks total', money(sp.food_total), { em: true }).rule();
    s.row('ALCOHOL', money(sp.liquor), { em: true }).row('  GST (5%)', money(o.liquor_gst)).row('  LCT (10%)', money(o.lct)).row('  Alcohol total', money(sp.liquor_total), { em: true });
  }
  if (o.delivery_fee > 0) s.row(deliveryLabel(o.delivery_place, Math.round(o.subtotal * 100), true), money(o.delivery_fee));
  if (o.tip > 0) s.row('Tip', money(o.tip));
  s.rule('=').row('TOTAL', money(o.total), { em: true, h: 2 });
  const paid = o.payment_status === 'paid' || o.balance <= 0;
  if (o.payments.length) {
    s.rule();
    for (const p of o.payments) {
      s.row(`${p.label} ${p.method.toUpperCase()}`, money(p.amount));
      if (p.tendered != null) s.row('  Cash received', money(p.tendered)).row('  Change', money(p.change));
    }
    if (!paid) s.row('Balance due', money(o.balance), { em: true });
  }
  if (o.delivery_type !== 'dinein') { s.rule(); time(); }
  if (o.status === 'cancelled') s.gap().line('CANCELLED', { align: 'center', em: true, h: 2 });
  else if (paid) s.gap().line(paidText(o), { align: 'center', em: true, h: 2 });
  return s.gap().line('Thank you!', { align: 'center' }).line(`Printed ${stamp(at)}`, { align: 'center' }).done();
}

// Only on the kitchen slip: dishes without a "short" in menu.json, and set-dinner choices, as the kitchen writes them.
const KITCHEN_DISH = { 95: 'COMBO', 94: 'DIN 2', 96: 'DIN 3', 92: 'DIN 4', 91: 'DIN 5', 93: 'DIN 6', 90: 'DIN 8',
  47: 'Spicy Egg FR', 63: 'SHR TOMATO', 80: 'SHR EGG' };
// WordPress orders that do not say which noodle (worker/lib/wooView.js).
const KITCHEN_EITHER = { 'House Special': 'SP', Chicken: 'CK', Beef: 'BF', Shrimp: 'SHR', 'BBQ Pork': 'BBQ' };
const KITCHEN_MOD = { 'Sweet & Sour Pork': 'S/S PK', 'Chicken Balls': 'CKB' };
function slipDish(it) {
  const either = KITCHEN_EITHER[/^(.+) Low Mein or Shanghai Noodles$/.exec(it.name)?.[1]];
  if (either) return `${either} LM or SH`;
  const id = it.id ?? menuByName(it.name)?.id;
  return KITCHEN_DISH[id] || kitchenName(id ?? null, it.name) || shortName(it.name);
}

// WordPress sends the noodle and the Dinner for Two / Four choice; if one is ever missing the slip says so.
const missingChoice = (it) => (/ Low Mein or Shanghai Noodles$/.test(it.name) ? 'LM or SH'
  : [92, 94].includes(it.id) && !(it.mods || []).some((m) => KITCHEN_MOD[m]) ? 'CKB or S/S PK' : '');

/** Kitchen slip, printed once per order (owner, 2026-12): short names only, no dish prices, no
 *  set-dinner contents; pickups and deliveries end with the amounts. Later changes are not printed: staff correct the paper by hand.
 *  Dine-in drinks go on a second slip, cut off for the bar. t: toTicket shape. */
export function ticketXml(t, o, { again = false } = {}) {
  const s = new Slip(), food = t.items.filter((it) => !isDrink(it)), drinks = t.items.filter(isDrink);
  if (o.delivery_type !== 'dinein') kitchenSlip(s, t, o, { food, below: drinks, again });
  else {
    if (food.length || !drinks.length) kitchenSlip(s, t, o, { food, again });
    if (food.length && drinks.length) s.cut();
    if (drinks.length) kitchenSlip(s, t, o, { food: drinks, again, bar: true, notes: !food.length });
  }
  return s.done();
}

function kitchenSlip(s, t, o, { food, below = [], again, bar = false, notes: withNotes = true }) {
  // Double size of the printer's small font (owner, 2026-12): 28 characters a line, so a drink and its ALC tag fit on one.
  // Food dishes as large as they all fit on one line (dishSize; owner, 2026-12-17); their options in the double-size
  // small font; notes and the time double size of the normal font (21 characters a line).
  const big = { em: true, w: 2, h: 2, small: true }, mid = { em: true, h: 2, small: true };
  const huge = dishSize(food.map((it) => dishChars(it.qty, isGf(it), slipDish(it), '', it.liquor))), large = { em: true, w: 2, h: 2 }, tall = { em: true, h: 2 };
  if (again) s.line('POSSIBLE DUPLICATE', { align: 'center', rev: true });
  s.head([[orderNo(o), { em: true }], ...(o.skip_no ? [] : [[typeText(o), { em: true }]])], customer(o)).gap(8); // Skip: always picked up, no PICK UP line (owner, 2026-12)
  s.line(stamp(t.created_at));
  if (o.delivery_type === 'dinein') {
    s.gap(6).line(typeText(o), { ...big, align: 'center', rev: true }).gap(6); // owner, 2026-12
    if (bar) s.line('BAR', { ...big, align: 'center' });
  } else if (isPreOrder(o.delivery_time_slot, o.created_at)) s.gap(6).line('PRE-ORDER', { ...big, align: 'center', rev: true }).gap(6);
  s.rule('=');
  const notes = withNotes ? [o.customer_notes, t.note].filter(Boolean) : []; // about the food: not for the bar
  const note = () => notes.forEach((n) => s.line(`** ${n} **`, { ...(bar ? mid : large), align: 'center' }));
  if (notes.length) { note(); s.rule(); }
  const dish = (it, main, sub, noteStyle = sub) => {
    // Ordered from the Chinese menu: the Chinese name large, the English one small below (owner, 2026-12).
    if (it.zh && s.zhDish(it.qty, isGf(it), zhName(it.id))) s.indent(slipDish(it), { em: true }, 5);
    else s.dish(it.qty, isGf(it), slipDish(it), '', main, it.liquor);
    for (const m of it.mods || []) if (!gfText(m)) s.indent(`- ${KITCHEN_MOD[m] || m}`, sub);
    if (o.source === 'WooCommerce' && missingChoice(it)) s.indent(`?? ASK: ${missingChoice(it)}`, mid);
    if (it.note) s.indent(`** ${it.note}`, noteStyle);
  };
  food.forEach((it, i) => { if (i) s.gap(10); bar ? dish(it, big, mid) : dish(it, huge, big, large); });
  // Takeout: drinks and utensils below a line, in smaller type.
  const utensils = o.utensils || [];
  if (below.length || utensils.length) {
    s.otherHead(food.length > 0);
    below.forEach((it, i) => { if (i) s.gap(4); dish(it, mid, { em: true }); });
    utensils.forEach((u, i) => { if (i || below.length) s.gap(4); s.dish(u.qty, false, u.name, '', mid); });
  }
  if (notes.length) { s.rule(); note(); }
  // Deliveries: the kitchen slips are used to settle with the driver at the end of the day (owner, 2026-12).
  // Pickups end the same way (owner, 2026-12), without a delivery fee. Not Skip: the customer paid Skip's prices.
  const away = o.delivery_type === 'delivery';
  if (o.delivery_type !== 'dinein' && !o.skip_no) {
    s.gap(10).rule().row('Subtotal', money(o.subtotal));
    if (away) s.row('Delivery', money(o.delivery_fee));
    if (away || o.tip > 0) s.row('Tip', money(o.tip));
    s.row('TOTAL', money(o.total), tall);
  }
  // The time comes last, above PAID (owner, 2026-12).
  if (o.delivery_type !== 'dinein') {
    s.gap(10).rule();
    if (o.delivery_time_slot === WAITING) s.gap(6).line('WAITING OUTSIDE', { ...big, align: 'center', rev: true }).gap(6);
    else slipTime(s, `${away ? 'Deliver' : 'Pick up'}:`, slotText(o), { ...mid, align: 'center' }, { ...large, align: 'center' });
    if (!o.skip_no && (o.payment_status === 'paid' || o.balance <= 0)) s.line(o.payment_status === 'paid' ? 'PAID ONLINE' : 'PAID', { ...mid, align: 'center' });
  }
}

// The time on the kitchen slip in large type (owner, 2026-12-17), the label above it:
// "Deliver:" / "Fri Dec 18" / "11:00 - 11:30 AM", and for the first free time "Pick up (25 min):" / "5:10 PM".
function slipTime(s, label, text, small, large) {
  const soon = /^(.*?)\s*\((\d+\+? min)\)$/.exec(text), dated = /^(\w{3} \w{3} \d{1,2}), (.+)$/.exec(text);
  if (soon) s.line(`${label.slice(0, -1)} (${soon[2]}):`, small).line(soon[1], large);
  else if (dated) s.line(label, small).line(dated[1], large).line(dated[2], large);
  else s.line(label, small).line(text, large);
}

export function testXml(at = new Date().toISOString()) {
  return new Slip()
    .line(RESTAURANT[0], { align: 'center', em: true, h: 2 }).rule()
    .line('Printer connected', { align: 'center', em: true, w: 2, h: 2 })
    .gap().dish(1, true, 'Gluten Free Combo', '$14.95', { em: true })
    .indent('- This is a test. No order was made.')
    .rule().line(stamp(at), { align: 'center' }).done();
}
