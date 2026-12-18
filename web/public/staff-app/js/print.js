// The receipt printer draws the same layout itself (worker/services/receipt.js): change both together.
// Receipt printing on a thermal roll printer (80 mm or 58 mm paper), from mice2100's version:
// a narrow black-and-white receipt goes through a hidden frame, so the staff screen is never
// printed. In the print dialog choose the receipt printer and set Margins to "None".
// The paper width is remembered per device (the "Paper: 80 mm" button in the top bar).
// Two copies with the same layout (owner, 2026-12): the merchant receipt also lists what is in a
// set dinner, with counts, as staff read them. "Gluten free" is only the GF badge, not a second line.
'use strict';

const RESTAURANT = { name: 'JADE GARDEN RESTAURANT', address: '471 Main St N, Moose Jaw, SK S6H 0W5', phone: '(306) 694-5566' };

function receiptMm() {
  try { return localStorage.getItem('jg_receipt_mm') === '58' ? 58 : 80; } catch { return 80; }
}
function toggleReceiptMm() {
  const next = receiptMm() === 80 ? 58 : 80;
  try { localStorage.setItem('jg_receipt_mm', String(next)); } catch { /* private mode */ }
  toast(`Receipt paper: ${next} mm`);
  paperButton();
}
function paperButton() {
  const b = $('paperBtn');
  if (b) b.textContent = `Paper: ${receiptMm()} mm`;
}
// One Print button; tapping it pops up what can be printed (owner, 2026-12). Dine-in drinks have their own bar slip.
const printButtons = ({ id, delivery_type: type }) => `<span class="printwrap"><button class="btn" type="button" data-print-toggle aria-haspopup="menu">Print</button>
  <span class="printmenu" role="menu"><button class="pmitem" role="menuitem" data-act="print" data-id="${esc(id)}">Customer receipt</button><button class="pmitem" role="menuitem" data-act="printMerchant" data-id="${esc(id)}">Merchant receipt</button><button class="pmitem" role="menuitem" data-act="printKitchen" data-id="${esc(id)}">${type === 'dinein' ? 'Kitchen &amp; bar slips' : 'Kitchen slip'}</button></span></span>`;
document.addEventListener('click', (e) => {
  const wrap = e.target.closest('.printwrap');
  document.querySelectorAll('.printwrap.open').forEach((w) => { if (w !== wrap) w.classList.remove('open'); });
  if (!wrap) return;
  if (e.target.closest('[data-print-toggle]')) {
    // Opens to the right of the button's left edge, or to the left when the window or panel ends there.
    const box = wrap.closest('.sfoot') || document.body;
    wrap.classList.toggle('toleft', wrap.getBoundingClientRect().left + wrap.querySelector('.printmenu').offsetWidth > box.getBoundingClientRect().right - 8);
    wrap.classList.toggle('open');
  }
  else if (e.target.closest('.pmitem')) wrap.classList.remove('open');
});

// Deliveries stay in town: receipts leave out the city (street() in worker/services/receipt.js).
const streetOnly = (a) => a.replace(/,\s*Moose Jaw(,?\s*(SK|Saskatchewan))?([\s,]+[A-Z]\d[A-Z] ?\d[A-Z]\d)?(,?\s*Canada)?\s*$/i, '').replace(/\s+Moose Jaw(?=,|$)/gi, '');

// The order number on paper (orderNo() in worker/services/receipt.js).
const paperNo = (o) => (o.skip_no ? `Skip Order - ${o.skip_no}` : `${/^(WEB|WC)-/.test(o.id) ? 'Online Order' : 'Order'} - ${o.id.replace(/^[A-Z]+-/, '')}`);

function thermalHtml(o, mm, copy = 'customer') {
  const merchant = copy === 'merchant';
  const prices = merchant || !o.skip_no; // Skip has its own prices
  const money = (n) => '$' + Number(n).toFixed(2);
  const row = (l, r, cls = '') => `<div class="row ${cls}"><span class="l">${l}</span><span class="r">${r}</span></div>`;
  const kind = o.delivery_type === 'delivery' ? 'DELIVERY' : o.delivery_type === 'dinein' ? 'DINE-IN' : 'PICK UP';
  const printed = new Date().toLocaleString('en-CA', { timeZone: 'America/Regina', dateStyle: 'medium', timeStyle: 'short' });
  const short = (it) => (merchant ? shortOf(it.id ?? it.name) : ''); // customers read full names
  const otherAt = drinksAt(o); // dine-in: drinks and alcohol below a line
  const items = o.items.map((it, i) => `${i === otherAt ? i ? '<hr>' : '' : ''}
    <div class="item">${row(`<b>${it.qty} &times; ${isGfLine(it) ? '<span class="gf">GF</span> ' : ''}${it.liquor ? '<span class="gf">ALC</span> ' : ''}${esc(short(it) || shortName(it.name))}</b>`, !prices ? '' : it.free ? 'FREE' : money(it.price * it.qty))}
      ${short(it) ? `<div class="sub">${esc(shortName(it.name))}</div>` : ''}
      ${(it.mods || []).filter((m) => !gfText(m.n)).map((m) => `<div class="sub">- ${esc(m.n)}${m.price && prices ? ' +' + money(m.price) : ''}</div>`).join('')}
      ${merchant ? (it.components || []).map((c) => `<div class="sub">- ${c.qty * it.qty}&times; ${esc(shortName(c.name))}</div>`).join('') : ''}
      ${it.note ? `<div class="sub big">* ${esc(it.note)}</div>` : ''}
      ${it.disc && prices ? row(`&nbsp;&nbsp;${discLabel(it.disc)}`, '-' + money(it.disc_amount)) : ''}
    </div>`).join('') + (o.utensils || []).map((u) => `<div class="item">${row(`<b>${u.qty} &times; ${esc(u.name)}</b>`, '')}</div>`).join('');
  const itemDisc = o.items.reduce((s, it) => s + cents(it.disc_amount), 0);
  const orderDisc = cents(o.discount) - itemDisc;
  const totals = [
    !o.split || o.discount || !merchant ? row(o.split ? 'Subtotal' : 'Food subtotal', money(o.subtotal)) : '',
    itemDisc ? row('Item discounts', '-' + money(itemDisc / 100)) : '',
    orderDisc > 0 ? row(o.coupon_code ? `Coupon ${esc(o.coupon_code)}` : 'Discount', '-' + money(orderDisc / 100)) : '',
    o.split && !merchant ? (o.split.food ? row('GST/PST (11%)', money(o.food_tax)) : '') + row('Alcohol GST/LCT (15%)', money(o.liquor_gst + o.lct)) // the two totals are for the cash register
      : o.split ? orderSplit(o).map(([n, v, b]) => (n === 'Alcohol' ? '<hr>' : '') + (b ? row(`<b>${esc(n)}</b>`, `<b>${money(v / 100)}</b>`) : row(`&nbsp;&nbsp;${n}`, money(v / 100)))).join('') : row('GST/PST (11%)', money(o.food_tax)),
    o.delivery_fee > 0 ? row(S.address ? S.address.deliveryLabel(o.delivery_place, cents(o.subtotal), true) : 'Delivery', money(o.delivery_fee)) : '',
    o.tip > 0 ? row('Tip', money(o.tip)) : '',
  ].join('');
  const pays = (o.payments || []).map((p) => row(`${esc(p.label)} ${esc(p.method.toUpperCase())}`, money(p.amount))
    + (p.tendered != null ? row('&nbsp;&nbsp;Cash received', money(p.tendered)) + row('&nbsp;&nbsp;Change', money(p.change)) : '')).join('');
  const stamp = o.skip_no ? 'PAID ON SKIP' : o.payment_status === 'paid' ? 'PAID ONLINE' : o.balance <= 0 ? 'PAID' : ''; // unpaid: the total says it
  const note = o.customer_notes ? `<div class="note">** ${esc(o.customer_notes)} **</div>` : ''; // whole order: above and below the dishes
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(orderNo(o))}</title><style>
    @page { size: ${mm}mm auto; margin: 0; }
    * { box-sizing: border-box; color: #000 !important; background: none !important; }
    html, body { margin: 0; padding: 0; }
    body { width: ${mm === 58 ? 48 : 72}mm; margin: 0 auto; padding: 3mm 0 6mm; font: ${mm === 58 ? 11 : 13}px/1.35 "Courier New", Courier, monospace; }
    .c { text-align: center; }
    .brand { font: 800 ${mm === 58 ? 12 : 18}px/1.3 Arial, Helvetica, sans-serif; white-space: nowrap; }
    .addr { font: ${mm === 58 ? 9.5 : 13}px/1.35 Arial, Helvetica, sans-serif; white-space: nowrap; }
    .head { display: flex; justify-content: space-between; gap: 8px; }
    .head .no { font-size: ${mm === 58 ? 9.5 : 11}px; white-space: nowrap; }
    .head .when { font-size: ${mm === 58 ? 9.5 : 11}px; white-space: nowrap; }
    .head .skipno { font: 800 ${mm === 58 ? 14 : 18}px/1.2 Arial, Helvetica, sans-serif; }
    .head .to { font: 800 ${mm === 58 ? 12 : 15}px/1.25 Arial, Helvetica, sans-serif; }
    .head .who { text-align: right; max-width: 70%; }
    .tag { display: inline-block; border: 2px solid #000; padding: 1px 8px; font: 800 ${mm === 58 ? 11 : 13}px Arial, sans-serif; margin: 2px 0; }
    hr { border: 0; border-top: 1px dashed #000; margin: 6px 0; }
    hr.solid { border-top: 2px solid #000; }
    .row { display: flex; justify-content: space-between; gap: 8px; }
    .row .l { flex: 1; word-break: break-word; }
    .row .r { white-space: nowrap; text-align: right; }
    .item { margin: 6px 0; font-size: ${mm === 58 ? 15 : 18}px; } /* two sizes larger than the rest (owner, 2026-12-17) */
    .item .l b { font: 800 ${mm === 58 ? 15 : 18}px/1.35 Arial, Helvetica, sans-serif; } /* narrow: "GF Gluten Free Combo" fits one line on 80 mm */
    .sub { padding-left: 14px; font-size: ${mm === 58 ? 13 : 15}px; }
    .sub.big { font-weight: 700; font-size: ${mm === 58 ? 15 : 18}px; }
    .gf { display: inline-block; border: 2px solid #000; padding: 0 4px; font: 800 ${mm === 58 ? 11 : 13}px/1.2 Arial, sans-serif; }
    .grand { font: 800 ${mm === 58 ? 15 : 18}px/1.3 Arial, Helvetica, sans-serif; margin-top: 3px; }
    .note { padding: 0 5px; margin: 5px 0; font-weight: 800; font-size: ${mm === 58 ? 15 : 18}px; text-align: center; }
    .pay { text-align: center; font: 800 ${mm === 58 ? 14 : 17}px Arial, sans-serif; border: 2px solid #000; padding: 4px; margin-top: 6px; }
    .foot { margin-top: 8px; font-size: ${mm === 58 ? 10 : 11}px; }
  </style></head><body>
    <div class="c"><div class="brand">${RESTAURANT.name}</div>
      <div class="addr">${RESTAURANT.address}</div><div class="addr">${RESTAURANT.phone}</div></div>
    <hr>
    <div class="head"><div class="no">${o.skip_no ? `<b class="skipno">${esc(paperNo(o))}</b>` : esc(paperNo(o)) + '<br>'}${o.skip_no ? '' : o.delivery_type === 'dinein' ? `<b>${kind}${o.table_id ? ' · TABLE ' + esc(o.table_id) : ''}</b>` : kind}</div>
      ${o.delivery_type !== 'dinein' ? `<div class="who">${[`<span class="when">${fmtDate(o.created_at)} ${fmtTime(o.created_at)}</span>`, [esc(o.customer_name || ''), o.customer_phone ? `<b>${esc(o.customer_phone)}</b>` : ''].filter(Boolean).join('&nbsp; '), o.delivery_type === 'delivery' ? `<b class="to">${esc(streetOnly(o.delivery_address || ''))}</b>` : '',
        o.delivery_type === 'delivery' && o.delivery_note ? `<b>Note: ${esc(o.delivery_note)}</b>` : ''].filter(Boolean).join('<br>')}</div>` : `<div class="who when">${fmtDate(o.created_at)} ${fmtTime(o.created_at)}</div>`}</div>
    ${o.delivery_type !== 'dinein' && S.slots.isPreOrder(o.delivery_time_slot, o.created_at) ? '<hr><div class="c"><span class="tag">PRE-ORDER</span></div>' : ''}
    <hr class="solid">
    ${note}${items}${note}
    <hr>
    ${prices ? `${totals}<hr class="solid">${row('TOTAL', money(o.total), 'grand')}` : ''}
    ${pays ? '<hr>' + pays + (stamp ? '' : row('<b>Balance due</b>', `<b>${money(o.balance)}</b>`)) : ''}
    ${o.delivery_type !== 'dinein' ? `${prices ? '<hr>' : ''}<div class="c"><b>${o.delivery_type === 'delivery' ? 'Deliver' : 'Pick up'}: ${esc(S.slots.slotDateText(o.delivery_time_slot, o.created_at).replace('(in ', '('))}</b></div>` : ''}
    ${stamp ? `<div class="pay">${stamp}</div>` : ''}
    <div class="c foot">Thank you!<br>Printed ${printed}</div>
  </body></html>`;
}

// On the receipt printer when it is connected (printer.js), otherwise through the browser's print window.
function printReceipt(id, copy = 'customer') {
  const o = S.orders.find((x) => x.id === id);
  if (!o) return;
  if (copy === 'kitchen' || printerReady()) { printDirect(id, copy); return; }
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;';
  frame.srcdoc = thermalHtml(o, receiptMm(), copy);
  frame.onload = () => {
    frame.contentWindow.focus();
    frame.contentWindow.print();
    setTimeout(() => frame.remove(), 60000); // keep it while the print dialog is open
  };
  document.body.appendChild(frame);
}
