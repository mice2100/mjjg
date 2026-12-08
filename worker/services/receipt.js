// Slips for the receipt printer as ePOS-Print XML (Epson TM-T88VI, 80 mm paper, built-in font A = 42
// characters per line). Same content and layout as the browser receipt in web/public/staff-app/js/print.js:
// change both together. The kitchen ticket has large dish names and no prices.
// The printer only has Latin characters: everything else is replaced, and all text is escaped here.

import { getMenu, getMenuItem } from '../lib/menu.js';
import { RESTAURANT_TIME_ZONE } from '../lib/util.js';

const COLS = 42;
const RESTAURANT = ['JADE GARDEN RESTAURANT', '471 Main St N, Moose Jaw, SK S6H 0W5', '(306) 694-5566'];

export const plain = (s) => String(s ?? '')
  .replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[‐-―−]/g, '-')
  .replace(/×/g, 'x').replace(/[·•]/g, '-').replace(/…/g, '...')
  .normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .replace(/\s+/g, ' ').replace(/[^\x20-\x7e]+/g, '?');
const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const shortName = (name) => String(name || '').replace(/^[A-Z]{1,2}\d+[A-Za-z]?\.?\s+/, '');
let byName = null;
function kitchenName(id, name) {
  byName ||= new Map(getMenu().map((m) => [m.name.toLowerCase(), m]));
  return (id != null ? getMenuItem(id) : byName.get(String(name || '').toLowerCase()))?.short || '';
}
// Same rule as gfText / isGfLine in staff-app core.js.
const gfText = (n) => /gluten[\s-]*free|^gf$/i.test(n) && !/:\s*no\b/i.test(n);
const isGf = (it) => (it.mods || []).some((m) => gfText(m.n ?? m)) || gfText(shortName(it.name));

const money = (n) => '$' + Number(n || 0).toFixed(2);
const when = (iso, opts) => plain(new Date(iso).toLocaleString('en-US', { timeZone: RESTAURANT_TIME_ZONE, ...opts }));
const stamp = (iso) => when(iso, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const KIND = { delivery: 'DELIVERY', dinein: 'DINE-IN', pickup: 'PICK UP' };
const orderNo = (o) => (o.id.startsWith('WC-') ? '#' + o.id.slice(3) : o.id);
const slotText = (o) => (o.delivery_time_slot && !/^(ASAP|Pick ?Up|Dine-in)$/i.test(o.delivery_time_slot) ? o.delivery_time_slot : 'ASAP');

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

class Slip {
  constructor() {
    this.out = ['<text lang="en"/>', '<text smooth="true"/>', '<text font="font_a"/>'];
    this.now = {};
  }
  // Text attributes stay on until changed, so only changes are sent.
  style({ align = 'left', w = 1, h = 1, em = false, rev = false } = {}) {
    const n = this.now;
    if (n.align !== align) this.out.push(`<text align="${align}"/>`);
    if (n.w !== w || n.h !== h) this.out.push(`<text width="${w}" height="${h}"/>`);
    if (n.em !== em || n.rev !== rev) this.out.push(`<text reverse="${rev}" ul="false" em="${em}" color="color_1"/>`);
    this.now = { align, w, h, em, rev };
    return this;
  }
  // Text that already went through plain(): padding and indents are kept.
  raw(text) { if (text) this.out.push(`<text>${xml(text)}</text>`); return this; }
  nl() { this.out.push('<text>&#10;</text>'); return this; }
  line(text, style = {}) {
    for (const l of wrap(text, Math.floor(COLS / (style.w || 1)))) this.style(style).raw(l).nl();
    return this;
  }
  indent(text, style = {}, by = 2) {
    const width = Math.floor(COLS / (style.w || 1)) - by;
    wrap(text, width).forEach((l) => this.style(style).raw(' '.repeat(by) + l).nl());
    return this;
  }
  rule(ch = '-') { return this.style().raw(ch.repeat(COLS)).nl(); }
  row(left, right, style = {}) {
    const width = Math.floor(COLS / (style.w || 1)), r = plain(right);
    const ls = wrap(left, width - r.length - 1);
    ls.forEach((l, i) => this.style(style).raw(i ? l : l.padEnd(width - r.length) + r).nl());
    return this;
  }
  // "1x  GF  Gluten Free Combo            $14.95": quantity, GF in white on black, the dish, the price.
  dish(qty, gf, name, price, style) {
    const width = Math.floor(COLS / (style.w || 1)), q = `${qty}x `, r = plain(price || '');
    const lead = q.length + (gf ? 5 : 0);
    const ls = wrap(name, width - lead - (r ? r.length + 1 : 0));
    ls.forEach((l, i) => {
      if (i) this.style(style).raw(' '.repeat(q.length) + l).nl();
      else {
        this.style(style).raw(q);
        if (gf) this.style({ ...style, rev: true }).raw(' GF ').style(style).raw(' ');
        this.raw(r ? l.padEnd(width - lead - r.length) + r : l).nl();
      }
    });
    return this;
  }
  gap(dots = 12) { this.out.push(`<feed unit="${dots}"/>`); return this; }
  done() { return `<epos-print xmlns="http://www.epson-pos.com/schemas/2011/03/epos-print">${this.out.join('')}<feed line="1"/><cut type="feed"/></epos-print>`; }
}

const discLabel = (d) => (d.t === 'pct' ? (d.v >= 100 ? 'Comp' : `${d.v}% off`) : `${money(d.v / 100)} off`);

/** o: toStaffOrder shape (dollars). copy 'merchant' also lists what is in a set dinner. */
export function receiptXml(o, copy, { again = false, at = new Date().toISOString() } = {}) {
  const s = new Slip();
  if (again) s.line('POSSIBLE DUPLICATE', { align: 'center', rev: true });
  s.line(RESTAURANT[0], { align: 'center', em: true, h: 2 });
  s.line(RESTAURANT[1], { align: 'center' }).line(RESTAURANT[2], { align: 'center' }).rule();
  s.line(orderNo(o), { align: 'center', em: true, h: 2 });
  s.line(`[ ${KIND[o.delivery_type] || 'ORDER'}${o.table_id ? ` - TABLE ${o.table_id}` : ''} ]`, { align: 'center', em: true });
  s.row('Date', stamp(o.created_at));
  if (o.delivery_type !== 'dinein') {
    s.row(o.delivery_type === 'delivery' ? 'Deliver at' : 'Pick up at', slotText(o)).rule();
    if (o.delivery_type === 'delivery' && o.delivery_address) s.line(o.delivery_address, { em: true });
    if (o.customer_phone) s.line(o.customer_phone, { em: true, h: 2 });
    if (o.customer_name) s.line(o.customer_name);
  }
  if (o.customer_notes) s.line(`NOTE: ${o.customer_notes}`, { em: true });
  s.rule('=');
  for (const it of o.items) {
    const short = kitchenName(it.id, it.name), full = shortName(it.name);
    s.dish(it.qty, isGf(it), short || full, it.free ? 'FREE' : money(it.price * it.qty), { em: true });
    if (short) s.indent(full);
    for (const m of it.mods || []) if (!gfText(m.n)) s.indent(`- ${m.n}${m.price ? ` +${money(m.price)}` : ''}`);
    if (copy === 'merchant') for (const c of it.components || []) s.indent(`- ${c.qty * it.qty}x ${shortName(c.name)}`);
    if (it.note) s.indent(`* ${it.note}`);
    if (it.disc) s.row(`  ${discLabel(it.disc)}`, `-${money(it.disc_amount)}`);
  }
  s.rule();
  const itemDisc = o.items.reduce((sum, it) => sum + Math.round((it.disc_amount || 0) * 100), 0);
  const orderDisc = Math.round(o.discount * 100) - itemDisc;
  s.row('Food subtotal', money(o.subtotal));
  if (itemDisc) s.row('Item discounts', `-${money(itemDisc / 100)}`);
  if (orderDisc > 0) s.row(o.coupon_code ? `Coupon ${o.coupon_code}` : 'Discount', `-${money(orderDisc / 100)}`);
  s.row('GST/PST (11%)', money(o.tax));
  if (o.delivery_fee > 0) s.row(o.delivery_place === 'apartment' ? 'Delivery (apt/hotel)' : 'Delivery', money(o.delivery_fee));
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
  if (o.status === 'cancelled') s.gap().line('CANCELLED', { align: 'center', em: true, h: 2 });
  else if (paid) s.gap().line(o.payment_status === 'paid' ? 'PAID ONLINE' : 'PAID', { align: 'center', em: true, h: 2 });
  return s.gap().line('Thank you!', { align: 'center' }).line(`Printed ${stamp(at)}`, { align: 'center' }).done();
}

const TICKET = { NEW: '', ADD: 'ADD-ON', VOID: 'VOID', CHANGE: 'CHANGE' };

/** t: toTicket shape (mods are names). Large letters, no prices. */
export function ticketXml(t, o, { again = false } = {}) {
  const s = new Slip(), big = { em: true, w: 2, h: 2 };
  if (again) s.line('POSSIBLE DUPLICATE', { align: 'center', rev: true });
  if (TICKET[t.kind]) s.line(` ${TICKET[t.kind]} `, { ...big, align: 'center', rev: true });
  s.line(orderNo(o), { ...big, align: 'center' });
  s.line(`${KIND[o.delivery_type] || ''}${o.table_id ? ` - TABLE ${o.table_id}` : ''}`, { ...big, align: 'center' });
  s.row(o.delivery_type === 'dinein' ? 'Dine-in' : o.customer_name || o.customer_phone || '', stamp(t.created_at));
  if (o.delivery_type !== 'dinein') s.line(`${o.delivery_type === 'delivery' ? 'Deliver' : 'Pick up'}: ${slotText(o)}`, { em: true, h: 2 });
  s.rule('=');
  if (t.note) s.line(`!! ${t.note}`, { em: true, h: 2 });
  if (o.customer_notes && t.kind === 'NEW') s.line(`NOTE: ${o.customer_notes}`, { em: true, h: 2 });
  for (const it of t.items) {
    const short = kitchenName(it.id ?? null, it.name), full = shortName(it.name);
    s.dish(it.qty, isGf(it), short || full, '', big);
    if (short) s.indent(full);
    for (const m of it.mods || []) if (!gfText(m)) s.indent(`- ${m}`, { em: true, h: 2 });
    for (const c of it.components || []) s.indent(`- ${c.qty * it.qty}x ${shortName(c.name)}`, { h: 2 });
    if (it.note) s.indent(`** ${it.note}`, { em: true, h: 2 });
    s.gap(10);
  }
  if (t.voids.length) {
    s.line(' VOID - DO NOT MAKE ', { em: true, h: 2, rev: true });
    for (const v of t.voids) s.dish(v.qty, false, kitchenName(null, v.name) || shortName(v.name), '', big);
  }
  return s.done();
}

export function testXml(at = new Date().toISOString()) {
  return new Slip()
    .line(RESTAURANT[0], { align: 'center', em: true, h: 2 }).rule()
    .line('Printer connected', { align: 'center', em: true, w: 2, h: 2 })
    .gap().dish(1, true, 'Gluten Free Combo', '$14.95', { em: true })
    .indent('- This is a test. No order was made.')
    .rule().line(stamp(at), { align: 'center' }).done();
}
