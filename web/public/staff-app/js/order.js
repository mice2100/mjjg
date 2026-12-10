// Order screen: categories | dish tiles | the order being taken (the "draft").
// A draft is local until it is sent to the kitchen, held, or paid; then the server stores it
// as an open order (status 'pending') that any iPad can reopen from Register.
'use strict';

function newDraft(type, extra = {}) {
  return {
    id: null, type, source: type === 'dinein' ? 'Walk-in' : 'Phone', skip: '', cutlery: 0, chopsticks: 0, table: null,
    name: '', phone: '', addr: '', place: 'house', notes: '', dnote: '', slot: '', lines: [], disc: null, paid: 0, gift: false,
    pendingVoids: [], removed: [], dirty: false, created_at: new Date().toISOString(), ...extra,
  };
}

function draftFromOrder(o) {
  const utensil = (k) => (o.utensils || []).find((u) => u.k === k)?.qty || 0;
  return {
    id: o.id, type: o.delivery_type, source: o.source, skip: o.skip_no || '', cutlery: utensil('cutlery'), chopsticks: utensil('chopsticks'), table: o.table_id,
    name: o.customer_name, phone: digitsOf(o.customer_phone), addr: o.delivery_address, notes: o.customer_notes, dnote: o.delivery_note || '',
    place: o.delivery_place || guessPlace(o.delivery_address),
    slot: /^(ASAP|Pick Up|Dine-in)$/i.test(o.delivery_time_slot || '') ? '' : o.delivery_time_slot || '',
    lines: o.items.filter((it) => (it.id != null || it.custom) && !it.gift).map((it) => ({
      ...(it.custom ? { custom: it.custom, name: it.name } : {}), ...(it.zh ? { zh: true } : {}),
      uid: it.uid, id: it.id, qty: it.qty, sent: it.sent, note: it.note, disc: it.disc, price: it.price,
      mods: it.mods.map((m) => ({ g: m.g, n: m.n, price: m.price })),
    })),
    gift: o.items.some((it) => it.gift), // the customer took the free gift
    giftSent: ((g) => g ? { id: g.id, qty: Math.min(g.sent, g.qty) } : null)(o.items.find((it) => it.gift && it.sent > 0)), // gift the kitchen has
    disc: o.order_discount, paid: cents(o.paid), pendingVoids: o.pending_voids || [], removed: [],
    dirty: false, created_at: o.created_at,
  };
}

// Another iPad (or a payment) changed the open order: follow it unless we have unsaved edits.
function syncDraftFromServer() {
  const d = U.draft;
  if (!d || !d.id || d.dirty) return;
  const o = S.orders.find((x) => x.id === d.id);
  if (!o) return;
  if (o.status !== 'pending') {
    U.draft = null;
    toast(`${o.id} was closed on another screen`);
    return;
  }
  U.draft = draftFromOrder(o);
}

const touch = () => { U.draft.dirty = true; };

// Free gift promotion (/jadmin/ → Free Gift, rules in /js/gift.js): offered here when the order reaches a level;
// staff ask the customer and tap Add (d.gift). The server adds the $0 line itself when the order is saved.
function giftNow(d) {
  if (!S.giftLib || !S.gift?.on || !d.lines.length) return { tier: null, next: null };
  return S.giftLib.giftFor(S.gift, { deliveryType: d.type, skip: Boolean(d.skip), subtotalCents: d.lines.reduce((s, l) => s + grossCents(l), 0) });
}
// Kitchen changes the gift makes: gifts to send, sent ones to take back (like withGift on the server).
function giftPending(d) {
  const tier = d.gift ? giftNow(d).tier : null;
  const qty = tier ? S.giftLib.giftQty(tier) : 0, sent = d.giftSent?.qty || 0;
  const keep = tier && d.giftSent?.id === tier.item_id ? Math.min(sent, qty) : 0;
  return qty - keep + (sent - keep);
}
function giftRow(d) {
  const { tier, next } = giftNow(d);
  if (!tier && !next) return '';
  const name = (t) => esc(shortName(S.byId.get(t.item_id)?.name || ''));
  const q = (t) => S.giftLib.giftQty(t), named = (t) => (q(t) > 1 ? `${q(t)}× ` : '') + name(t);
  return (tier && d.gift ? `<div class="line giftline"><span class="lmain"><span class="lq">${q(tier)}×</span><span class="lbody"><span class="lname">${name(tier)} <span class="pill gift">Free gift</span></span></span></span>
      <div class="lright"><span class="lprice">FREE</span><button class="btn sm" data-act="giftOff">Remove</button></div></div>`
    : tier ? `<div class="giftoffer"><span>Free gift: <b>${named(tier)}</b><br><span class="muted">Ask the customer if they want it.</span></span><button class="btn sm accent" data-act="giftOn">Add free gift</button></div>` : '')
    + (next ? `<div class="gifthint">${$c(next.short_cents)} more for ${q(next) > 1 ? named(next) + ' free' : 'a free ' + name(next)}</div>` : '');
}

const draftLabel = (d) => d.type === 'dinein' ? (d.table ? 'Table ' + d.table : 'Dine-in (no table)')
  : (d.skip ? 'Skip ' + d.skip : TYPES[d.type]) + (d.name ? ' · ' + d.name : d.phone ? ' · ' + formatPhone(d.phone) : '');

function voidRows(d) {
  const rows = [...d.pendingVoids, ...d.removed];
  for (const l of d.lines) if (l.qty < l.sent) rows.push({ qty: l.sent - l.qty, name: itemName(l) });
  return rows;
}
const unsentCount = (d) => d.lines.reduce((a, l) => a + Math.max(0, l.qty - l.sent), 0) + voidRows(d).length + giftPending(d);
const itemName = (l) => { if (l.custom) return l.name; const it = S.byId.get(l.id); return it ? it.name : 'Item ' + l.id; };
const modsKey = (mods) => mods.map((m) => m.g + ':' + m.n).join('|');

function addLine(item, mods = [], note = '', qty = 1, disc = null, zh = inZhMenu() && Boolean(item.zh)) {
  const d = U.draft;
  const same = d.lines.find((l) => l.id === item.id && modsKey(l.mods) === modsKey(mods) && l.note === note && !l.disc && !disc && Boolean(l.zh) === zh);
  if (same) same.qty += qty;
  else d.lines.push({ uid: uid(), id: item.id, qty, sent: 0, mods, note, disc, ...(zh ? { zh } : {}) });
  touch();
}

function setQty(l, q) {
  const d = U.draft;
  if (q <= 0) {
    if (l.sent > 0) d.removed.push({ qty: l.sent, name: itemName(l) });
    d.lines = d.lines.filter((x) => x !== l);
  } else l.qty = Math.min(50, q);
  touch();
}

// ---------- saving ----------
// "in 20 min" was picked when the call started: count it from the first save.
const countFromNow = (slot) => { const m = /\(in (\d+) min\)/.exec(slot); return m ? pickupIn(m[1]) : slot; };
function draftBody(d, send) {
  return {
    delivery_type: d.type, source: d.source, ...(d.skip ? { skip_no: d.skip, cutlery: d.cutlery, chopsticks: d.chopsticks } : {}), table_id: d.type === 'dinein' ? d.table : null,
    customer_name: d.name, customer_phone: d.phone, delivery_address: d.type === 'delivery' ? d.addr : '', delivery_place: d.place,
    delivery_time_slot: d.type === 'dinein' ? '' : d.id ? d.slot : countFromNow(d.slot),
    customer_notes: d.notes, delivery_note: d.type === 'delivery' ? d.dnote : '', discount: d.disc, send,
    gift: Boolean(d.gift),
    lines: d.lines.map((l) => ({ ...(l.custom ? { custom: l.custom, name: l.name, price: l.price } : {}), ...(l.zh ? { zh: true } : {}), uid: l.uid, id: l.id, qty: l.qty, note: l.note, disc: l.disc, mods: l.mods.map((m) => ({ g: m.g, n: m.n })) })),
  };
}

let saving = false;
async function saveDraft({ send = false, quiet = false } = {}) {
  const d = U.draft;
  if (!d || saving) return false;
  if (!d.lines.length) {
    if (!d.id) { U.draft = null; render(); return true; }
    toast('An order needs at least one item. Cancel it from Register instead.');
    return false;
  }
  saving = true;
  try {
    const r = d.id ? await api('PUT', `${API}/orders/${encodeURIComponent(d.id)}`, draftBody(d, send))
      : await api('POST', `${API}/orders`, draftBody(d, send));
    MINE.add(r.order.id);
    upsertOrder(r.order);
    U.draft = draftFromOrder(r.order);
    if (!quiet) toast(send ? `Sent to kitchen · ${r.order.id}` : `Saved · ${r.order.id}`);
    if (send) refresh();
    return true;
  } catch (e) {
    toast('Not saved: ' + e.message);
    if (/sold out/i.test(e.message)) refresh();
    return false;
  } finally {
    saving = false;
    render();
  }
}

// Leaving the order screen keeps the order: unsaved changes are held (saved, not sent).
async function holdDraft() {
  const d = U.draft;
  if (!d) return true;
  if (d.dirty || (!d.id && d.lines.length)) return saveDraft({ quiet: true }).then((ok) => { if (ok) { toast(`Held · ${U.draft?.id || ''}`); U.draft = null; render(); } return ok; });
  U.draft = null;
  render();
  return true;
}

// ---------- views ----------
function viewRegister() {
  const d = U.draft;
  const all = orderCats();
  if (!U.cat || !all.includes(U.cat)) U.cat = all[0];
  const cats = all.map((c) => `<button class="cat ${!U.q && U.cat === c ? 'on' : ''}" data-act="cat" data-c="${esc(c)}">${esc(c)}<span>${dishesIn(c).length}</span></button>`).join('');
  return `<div class="register ${d ? '' : 'min'}">
    <nav class="cats" aria-label="Menu categories">${cats}</nav>
    <div class="itemcol">
      <div class="isearch"><input id="q" class="input" type="search" placeholder="Search code or name: A1, beef, wonton…" value="${esc(U.q)}" autocomplete="off" autocorrect="off" spellcheck="false" data-input="q">
        ${U.q ? '<button class="btn sm" data-act="clearQ">Clear</button>' : ''}<button class="btn" data-act="customItem" title="A dish or drink that is not on the menu">+ Type item</button></div>
      <section class="items" id="items" data-keep="items">${itemsHtml()}</section>
    </div>
    ${d ? orderPanel(d) : ''}
  </div>${d ? '' : fanHtml()}`;
}

// Owner's order for the set dinners (menu ids); other dishes keep the menu order.
const TILE_ORDER = [88, 89, 97, 98, 95, 99, 94, 96, 92, 91, 93, 90];
const tileRank = (i) => { const r = TILE_ORDER.indexOf(i.id); return r < 0 ? 1000 + S.menu.indexOf(i) : r; };

// A dish sold in several choices (menu.json "group"): each choice is its own dish and price.
const choicesOf = (group) => S.menu.filter((m) => m.group === group);
function groupTile(group) {
  const list = choicesOf(group), first = list[0], prices = list.map((m) => m.price);
  const allOut = list.every((m) => S.sold.has(m.id)), lo = Math.min(...prices), hi = Math.max(...prices);
  return `<button class="tile ${allOut ? 'out' : ''}" data-act="choices" data-g="${esc(group)}" ${allOut ? 'disabled aria-disabled="true"' : ''}>
      ${first.code ? `<span class="tcode">${esc(first.code)}</span>` : ''}
      ${list.some((m) => isGf(m.id)) ? '<span class="gfmark" title="Gluten free available" aria-label="Gluten free available">GF</span>' : ''}
      <span class="tname"><b class="dn-short">${esc(shortName(group))}</b><span class="dn-full">${list.map((m) => esc(m.choice)).join(' · ')}</span></span>
      <span class="tmeta"><span>${lo === hi ? $m(lo) : `from ${$m(lo)}`}</span>
        <span class="tflags">${allOut ? '<span class="pill danger">Sold out</span>' : '<span class="pill">Choose</span>'}</span></span>
    </button>`;
}
function choicesModal() {
  const list = choicesOf(U.choices), first = list[0];
  const rows = list.map((m) => {
    const out = S.sold.has(m.id);
    return `<button type="button" class="choice ${out ? 'out' : ''}" data-act="pickChoice" data-id="${m.id}" ${out ? 'disabled' : ''}>
      <span><b>${esc(m.choice)}</b>${m.short ? `<small>${esc(m.short)}</small>` : ''}</span>
      <span class="num">${out ? 'Sold out' : $m(m.price)}</span></button>`;
  }).join('');
  return sheet(`${first.code ? `<span class="tcode" style="font-size:16px">${esc(first.code)}</span> ` : ''}${esc(shortName(U.choices))}`,
    'With one choice of', `<div class="choices">${rows}</div>`, '<button class="btn" data-act="close">Cancel</button>');
}

function itemsHtml() {
  const zhMenu = inZhMenu();
  const list = U.q && S.search ? S.search.searchMenu(S.menu, U.q).slice(0, 60).map((r) => r.item)
    : zhMenu ? dishesIn(U.cat) : dishesIn(U.cat).sort((a, b) => tileRank(a) - tileRank(b));
  if (!list.length) return `<div class="empty">${U.q ? 'No dish matches “' + esc(U.q) + '”.' : 'No dishes.'}</div>`;
  // N1 / N2 / N3 noodles: one card per dish "with one choice of"; a search still finds each choice.
  const shown = new Set();
  return list.map((i) => {
    if (i.group && !U.q && U.cat !== GF_CAT && !zhMenu) {
      if (shown.has(i.group)) return '';
      shown.add(i.group);
      return groupTile(i.group);
    }
    const out = S.sold.has(i.id);
    // Set dinners: what is in them, one per line, in the order the kitchen lists them.
    const combo = (S.combos.get(i.id) || []).map((c) => `<span>${c.qty > 1 ? c.qty + '× ' : ''}${esc(shortName(c.name))}</span>`).join('');
    const opts = asksOptions(i.id), away = i.dine_in && U.draft && U.draft.type !== 'dinein';
    return `<button class="tile ${out || away ? 'out' : ''}" data-act="item" data-id="${i.id}" ${out ? 'disabled aria-disabled="true"' : ''}>
      ${i.code && !zhMenu ? `<span class="tcode">${esc(i.code)}</span>` : ''}
      ${isGf(i.id) && !zhMenu ? '<span class="gfmark" title="Gluten free available" aria-label="Gluten free available">GF</span>' : ''}
      ${zhMenu && i.zh ? `<span class="tname"><b class="dn-short" lang="zh-Hans">${esc(i.zh)}</b><span class="dn-full">${esc(shortName(i.name))}</span></span>` : dishHtml(i.name, i.id, 'tname')}
      ${combo ? `<span class="tdesc tlist">${combo}</span>` : ''}
      <span class="tmeta"><span>${$m(i.price)}</span>
        <span class="tflags">${out ? '<span class="pill danger">Sold out</span>' : away ? '<span class="pill">Dine-in only</span>' : opts ? '<span class="pill">Options</span>' : ''}</span></span>
    </button>`;
  }).join('');
}

// One-tap notes for the whole order; tapping again takes it out.
const ORDER_NOTES = ['No extra MSG', 'No onion', 'Less oil', 'Less salt'];
const noteParts = (d) => d.notes.split(',').map((x) => x.trim()).filter(Boolean);
const hasNote = (d, n) => noteParts(d).some((x) => x.toLowerCase() === n.toLowerCase());
function toggleOrderNote(n) {
  const d = U.draft;
  d.notes = (hasNote(d, n) ? noteParts(d).filter((x) => x.toLowerCase() !== n.toLowerCase()) : [...noteParts(d), n]).join(', ');
  touch();
  render();
}

// No plain "Pay" button (owner, 2026-12): it closed the order at once and was tapped by mistake. "Pay in advance"
// records the payment and keeps the order open until staff complete it.
function orderPanel(d) {
  const T = draftTotals(d), pend = unsentCount(d);
  const seg = Object.entries(TYPES).map(([k, n]) => `<button class="${d.type === k ? 'on' : ''}" data-act="type" data-t="${k}" aria-pressed="${d.type === k}">${n}</button>`).join('');
  let fields;
  if (d.type === 'dinein') {
    const opts = TABLES.map((t) => {
      const other = openTableOrder(t.id);
      const busy = other && other.id !== d.id;
      return `<option value="${t.id}" ${d.table === t.id ? 'selected' : ''} ${busy ? 'disabled' : ''}>Table ${t.id}${busy ? ' (occupied)' : ''}</option>`;
    }).join('');
    fields = `<div class="field wide"><label for="f-table">Table</label><select id="f-table" class="input" data-change="table"><option value="">No table</option>${opts}</select></div>`;
  } else {
    const who = d.skip ? `<b>${esc(d.skip)}</b>` : [d.name, d.phone ? formatPhone(d.phone) : ''].filter(Boolean).map(esc).join(' · ') || '<span class="muted">No customer name</span>';
    const noTime = asksTime(d) && isDefaultTime(d);
    fields = `<div class="field wide"><label>${d.skip ? 'Skip order' : 'Customer'}</label>
      <div class="row" style="justify-content:space-between;flex-wrap:nowrap"><span>${who}${d.type === 'delivery' ? `<br><span class="muted">${d.addr ? esc(d.addr) : '<span class="st-danger">No delivery address</span>'}${d.dnote ? `<br>Driver: ${esc(d.dnote)}` : ''}</span>` : ''}</span>
      <button class="btn sm" data-act="editCustomer">${d.name || d.phone || d.skip ? 'Edit' : 'Add'}</button></div>
      <div class="row" style="justify-content:space-between;flex-wrap:nowrap"><span class="muted" style="font-size:13px">${d.type === 'delivery' ? 'Deliver' : 'Pick up'}: ${noTime ? 'asked when you send it' : `<b class="st-unsent">${esc(d.slot || S.slots.soonText(d.type))}</b>`}</span>
      <button class="btn sm" data-act="setTime">${noTime ? 'Set time' : 'Change'}</button></div>
      ${d.type === 'delivery' ? `<div class="chips" role="group" aria-label="Delivery to">${Object.entries(PLACES).map(([k, n]) => `<button class="chip ${d.place === k ? 'on' : ''}" data-act="place" data-p="${k}" aria-pressed="${d.place === k}">${n} · ${$c(DELIVERY_FEES[k])}</button>`).join('')}</div>` : ''}</div>`;
  }
  const sorted = [...d.lines].sort((a, b) => lastRank(a) - lastRank(b)), liquorAt = sorted.findIndex(isLiquor);
  const lines = sorted.map((l, i) => {
    const nq = l.qty - l.sent;
    const chip = l.sent === 0 ? '<span class="pill st-new">New</span>' : nq > 0 ? `<span class="pill st-new">+${nq} new</span>` : '<span class="pill st-sent">Sent</span>';
    return `${i === liquorAt ? '<div class="liqhead">Alcohol</div>' : ''}<div class="line">
      <button class="lmain" data-act="editLine" data-u="${l.uid}" aria-label="Edit ${esc(itemName(l))}">
        <span class="lq">${l.qty}×</span>
        <span class="lbody">
          <span class="lname">${dishHtml(itemName(l), l.id, 'dn', isGfLine({ name: itemName(l), mods: l.mods }), zhOf(l))} ${chip}</span>
          ${l.mods.length ? `<span class="lmods">${l.mods.map((m) => modHtml(m.n, modPriceCents(m) ? ' +' + $c(modPriceCents(m)) : '')).join(' · ')}</span>` : ''}
          ${l.note ? `<span class="lnote">Note: ${esc(l.note)}</span>` : ''}
          ${l.disc ? `<span class="ldisc">${discLabel(l.disc)} −${$c(lineDiscCents(l))}</span>` : ''}
        </span>
      </button>
      <div class="lright">
        <span class="lprice">${l.disc ? `<s>${$c(grossCents(l))}</s>` : ''}${$c(netCents(l))}</span>
        <span class="step"><button data-act="dec" data-u="${l.uid}" aria-label="One less">−</button><span>${l.qty}</span><button data-act="inc" data-u="${l.uid}" aria-label="One more">+</button></span>
      </div>
    </div>`;
  }).join('');
  // Skip customers may ask for these: always below the drinks.
  const utensils = !d.skip ? '' : [['cutlery', 'Cutlery'], ['chopsticks', 'Chopsticks']].map(([k, n]) => `<div class="line"><span class="lname">${n}</span>
      <span class="step"><button data-act="utensil" data-k="${k}" data-d="-1" aria-label="One less ${n}">−</button><span>${d[k]}</span><button data-act="utensil" data-k="${k}" data-d="1" aria-label="One more ${n}">+</button></span></div>`).join('');
  const voids = voidRows(d).map((v) => `<div class="voidrow"><span>Void for kitchen: ${v.qty}× ${esc(shortName(v.name))}</span></div>`).join('');
  const paidInfo = T.paid ? `<div class="trow"><span>Paid so far</span><span>−${$c(T.paid)}</span></div><div class="trow"><b>Balance due</b><b>${$c(T.balance)}</b></div>` : '';
  const doneLabel = d.type === 'delivery' ? 'Out for delivery' : d.type === 'dinein' ? 'Close check' : 'Picked up';
  const can = d.lines.length > 0;
  return `<section class="panel" aria-label="Current order">
    <div class="ohead">
      <div><div class="eyebrow">${d.id ? esc(d.id) : 'New order'} · ${sourceText(d.source)}opened ${fmtTime(d.created_at)}${d.dirty ? ' · <span class="st-unsent">not saved</span>' : ''}</div><h2>${esc(draftLabel(d))}</h2></div>
      <button class="minbtn" data-act="minPanel" aria-label="Put this order aside" title="Put this order aside (it is kept)">−</button>
    </div>
    <div class="pscroll" data-keep="pscroll">
    ${d.skip ? '' : `<div class="seg" style="grid-template-columns:repeat(3,1fr)" role="group" aria-label="Order type">${seg}</div>`}
    <div class="ofields">${fields}
      <div class="field wide"><label for="f-note">Note for the whole order <span class="muted">(printed for the kitchen)</span></label>
        <input id="f-note" class="input" value="${esc(d.notes)}" placeholder="e.g. No extra MSG, no onion" data-input="onote" maxlength="200" autocomplete="off">
        <div class="chips">${ORDER_NOTES.map((n) => `<button class="chip ${hasNote(d, n) ? 'on' : ''}" data-act="onote" data-n="${esc(n)}" aria-pressed="${hasNote(d, n)}">${esc(n)}</button>`).join('')}</div></div></div>
    <div class="lines">${lines || '<div class="empty"><b>No items yet</b><span>Tap a dish to add it. Tap a line to add options, a note or a discount.</span></div>'}${giftRow(d)}${utensils}${voids}</div>
    </div>
    <div class="totals">
      ${liquorAt < 0 || T.itemDisc || d.disc ? `<div class="trow"><span>${liquorAt < 0 ? 'Food subtotal' : 'Subtotal'}</span><span>${$c(T.sub)}</span></div>` : ''}
      ${T.itemDisc ? `<div class="trow disc"><span>Item discounts</span><span>−${$c(T.itemDisc)}</span></div>` : ''}
      ${d.disc ? `<div class="trow disc"><span>Order discount (${discLabel(d.disc)}) <button class="x" data-act="clearOD" aria-label="Remove order discount">✕</button></span><span>−${$c(T.orderDisc)}</span></div>` : ''}
      ${(liquorAt < 0 ? [[TAX_NAME, T.foodTax]] : splitRows(T).filter(([n]) => !n.endsWith('total'))).map(([n, v, b]) => `<div class="trow">${b ? `<b>${n}</b><b>${$c(v)}</b>` : `<span>${n}</span><span>${$c(v)}</span>`}</div>`).join('')}
      ${T.fee ? `<div class="trow"><span>Delivery fee · ${PLACES[d.place] || PLACES.house}</span><span>${$c(T.fee)}</span></div>` : ''}
      <div class="trow big"><span>Total</span><span>${$c(T.total)}</span></div>
      ${d.skip ? '<div class="trow"><span class="muted">Our menu prices. The customer paid on Skip.</span></div>' : paidInfo}
    </div>
    <div class="actions">
      <button class="btn" data-act="orderDisc" ${!can ? 'disabled' : ''}>Discount</button>
      ${d.skip ? `<button class="btn accent" data-act="complete" data-id="${esc(d.id || '')}" ${!d.id || pend ? 'disabled' : ''}>Paid on Skip · Picked up</button>`
        : can && T.balance <= 0 && d.id && !d.dirty ? `<button class="btn accent" data-act="complete" data-id="${esc(d.id)}">Paid · ${doneLabel}</button>`
        : `<button class="btn" data-act="payAdvance" ${!can ? 'disabled' : ''}>Pay in advance · ${$c(T.balance)}</button>`}
      <button class="btn primary pay" data-act="send" ${!pend || saving ? 'disabled' : ''}>${pend ? `Send to kitchen · ${pend}` : 'All sent to kitchen'}</button>
    </div>
  </section>`;
}

const openTableOrder = (tableId) => S.orders.find((o) => o.status === 'pending' && o.delivery_type === 'dinein' && o.table_id === tableId);

// ---------- item picker (options, quantity, note, line discount) ----------
function openItem(itemId, lineUid) {
  const d = U.draft, item = S.byId.get(itemId);
  const l = lineUid ? d.lines.find((x) => x.uid === lineUid) : null;
  const sel = {};
  for (const g of groupsFor(itemId)) sel[g.id] = l ? l.mods.filter((m) => m.g === g.id).map((m) => m.n) : [];
  // A dish tapped in the Gluten Free category starts with that option on.
  if (!l && !U.q && U.cat === GF_CAT && sel.gluten_free) sel.gluten_free = [S.groups.find((g) => g.id === 'gluten_free').options[0].name];
  U.mod = { itemId, lineUid, sel, qty: l ? l.qty : 1, note: l ? l.note : '', dt: l && l.disc ? l.disc.t : 'none',
    dv: l && l.disc ? (l.disc.t === 'amt' ? (l.disc.v / 100).toFixed(2) : String(l.disc.v)) : '', tried: false, item, zh: l ? Boolean(l.zh) : inZhMenu() };
  U.modal = 'item';
  renderModal();
}

// ---------- a dish or drink that is not on the menu (owner, 2026-12): staff type its name and price ----------
function openCustom(lineUid = null) {
  const l = lineUid ? U.draft.lines.find((x) => x.uid === lineUid) : null;
  // A search that found nothing is usually the name.
  const typed = !l && U.q && S.search && !S.search.searchMenu(S.menu, U.q).length ? U.q.trim() : '';
  U.ci = { uid: lineUid, sent: l ? l.sent : 0, kind: l ? l.custom : U.cat === 'Drinks' ? 'drink' : U.cat === 'Alcohol' && U.draft.type === 'dinein' ? 'alcohol' : 'dish', name: l ? l.name : typed,
    price: l ? Number(l.price).toFixed(2) : '', qty: l ? l.qty : 1, note: l ? l.note : '', tried: false };
  U.modal = 'custom';
  renderModal();
  if (!l) $(typed ? 'ci-price' : 'ci-name')?.focus();
}
function customErrors() {
  const C = U.ci, e = {}, p = cents(C.price);
  if (!C.name.trim()) e.name = 'Type the name.';
  else if (/[^\u0020-\u024f\u2010-\u2026]/.test(C.name)) e.name = 'Use English letters: the printer cannot print other characters.';
  if (!(p > 0 && p <= 500000)) e.price = 'Enter the price.';
  return e;
}
function customModal() {
  const C = U.ci, e = C.tried ? customErrors() : {};
  const kinds = [['dish', 'Dish'], ['drink', 'Drink'], ...(U.draft.type === 'dinein' ? [['alcohol', 'Alcohol']] : [])].map(([k, n]) => `<button type="button" class="chip ${C.kind === k ? 'on' : ''}" data-act="ciKind" data-k="${k}" aria-pressed="${C.kind === k}">${n}</button>`).join('');
  return sheet(C.uid ? 'Edit item' : 'Type an item', 'Not on the menu',
    `<div class="chips" role="group" aria-label="Dish, drink or alcohol">${kinds}</div>
     ${C.kind === 'alcohol' ? `<span class="muted">Dine-in only. Taxed with GST ${LIQUOR_GST}% + LCT ${LCT}%, no PST.</span>` : ''}
     <div class="field"><label for="ci-name">Name <span class="req">*</span></label><input id="ci-name" class="input" value="${esc(C.name)}" maxlength="60" autocomplete="off" data-input="ciName" ${C.sent ? 'disabled' : ''} ${e.name ? 'aria-invalid="true"' : ''}>${e.name ? `<span class="ferr">${e.name}</span>` : ''}
       ${C.sent ? '<span class="muted">The kitchen already has it. To change the name, remove it and type a new one.</span>' : ''}</div>
     <div class="field"><label for="ci-price">Price for one, before tax <span class="req">*</span></label><input id="ci-price" class="input" style="max-width:180px" inputmode="decimal" value="${esc(C.price)}" placeholder="0.00" maxlength="8" autocomplete="off" data-input="ciPrice" ${e.price ? 'aria-invalid="true"' : ''}>${e.price ? `<span class="ferr">${e.price}</span>` : ''}</div>
     <div class="row"><b>Quantity</b><div class="bigstep"><button type="button" data-act="ciQty" data-d="-1" aria-label="One less">−</button><span>${C.qty}</span><button type="button" data-act="ciQty" data-d="1" aria-label="One more">+</button></div></div>
     <div class="field"><label for="ci-note">Note for the kitchen <span class="muted">(optional)</span></label><input id="ci-note" class="input" value="${esc(C.note)}" maxlength="200" autocomplete="off" data-input="ciNote"></div>`,
    C.uid ? '<button class="btn danger ghost" data-act="ciRemove">Remove</button><span style="flex:1"></span><button class="btn" data-act="close">Cancel</button><button class="btn accent" data-act="ciSave">Update</button>'
      : '<button class="btn" data-act="close">Cancel</button><button class="btn" data-act="ciSave" data-more="1">Add and type another</button><button class="btn accent" data-act="ciSave">Add to order</button>');
}
function saveCustom(more) {
  const C = U.ci, d = U.draft;
  C.tried = true;
  if (Object.keys(customErrors()).length) { renderModal(); return; }
  const fields = { custom: C.kind, name: C.name.trim().replace(/\s+/g, ' '), price: cents(C.price) / 100, note: C.note.trim() };
  const l = C.uid && d ? d.lines.find((x) => x.uid === C.uid) : null;
  if (l) { Object.assign(l, fields); setQty(l, C.qty); }
  else if (d && !C.uid) d.lines.push({ uid: uid(), id: null, qty: C.qty, sent: 0, mods: [], disc: null, ...fields });
  if (d) touch();
  U.q = '';
  closeModal();
  render();
  if (more && U.draft) { toast(`Added: ${fields.name}`); openCustom(); U.ci.kind = C.kind; renderModal(); }
}

function modMods() {
  const M = U.mod;
  return groupsFor(M.itemId).flatMap((g) => g.options.filter((o) => M.sel[g.id].includes(o.name)).map((o) => ({ g: g.id, n: o.name, price: o.price_cents / 100 })));
}
const modMissing = () => groupsFor(U.mod.itemId).filter((g) => U.mod.sel[g.id].length < g.min);
function modDisc() {
  const M = U.mod, v = parseFloat(M.dv) || 0;
  if (M.dt === 'pct' && v > 0) return { t: 'pct', v: Math.min(100, Math.round(v)) };
  if (M.dt === 'amt' && v > 0) return { t: 'amt', v: Math.round(v * 100) };
  if (M.dt === 'comp') return { t: 'pct', v: 100 };
  return null;
}

// A "+1 person / +2 people / …" group priced n × the first option: shown as a quantity.
const isCounter = (g) => g.min === 0 && g.max === 1 && g.options.length > 1
  && g.options.every((o, i) => new RegExp(`^\\+${i + 1}\\b`).test(o.name) && o.price_cents === g.options[0].price_cents * (i + 1));
const counterValue = (g) => { const i = g.options.findIndex((o) => U.mod.sel[g.id].includes(o.name)); return i + 1; };

function itemModal() {
  const M = U.mod, item = M.item, miss = M.tried ? modMissing() : [];
  const groups = groupsFor(item.id).map((g) => {
    if (isCounter(g)) {
      // Extra people: a quantity stepper (0 to the last option) instead of one button per count.
      const n = counterValue(g), each = g.options[0].price_cents;
      return `<div class="grp"><h3>${esc(g.name.replace(/\s*\(.*\)\s*$/, ''))} <span class="pill">${$c(each)} each</span></h3>
        <div class="row"><div class="bigstep"><button type="button" data-act="cnt" data-g="${esc(g.id)}" data-d="-1" aria-label="One fewer" ${n ? '' : 'disabled'}>−</button><span>${n}</span>
          <button type="button" data-act="cnt" data-g="${esc(g.id)}" data-d="1" aria-label="One more" ${n < g.options.length ? '' : 'disabled'}>+</button></div>
          <span class="muted num">${n ? `+${$c(each * n)}` : 'None added'}</span></div></div>`;
    }
    const rule = g.min ? 'Required · choose one' : g.max === 1 ? 'Optional · choose one' : 'Optional · choose any';
    const opts = g.options.map((o) => `<button type="button" class="opt ${M.sel[g.id].includes(o.name) ? 'on' : ''}" data-act="opt" data-g="${esc(g.id)}" data-n="${esc(o.name)}">${esc(o.name)}${o.price_cents ? ` <small>+${$c(o.price_cents)}</small>` : ''}</button>`).join('');
    return `<div class="grp ${miss.includes(g) ? 'missing' : ''}"><h3>${esc(g.name)} <span class="pill">${rule}</span></h3><div class="chips">${opts}</div></div>`;
  }).join('');
  const line = { id: item.id, qty: M.qty, mods: modMods(), disc: modDisc() };
  const discChips = [['none', 'No discount'], ['pct', '% off'], ['amt', '$ off'], ['comp', 'Comp (free)']]
    .map(([k, n]) => `<button type="button" class="chip ${M.dt === k ? 'on' : ''}" data-act="mdt" data-t="${k}">${n}</button>`).join('');
  const combo = (S.combos.get(item.id) || []).map((c) => `<li>${c.qty}× ${esc(shortName(c.name))}</li>`).join('');
  return sheet(`${item.code ? `<span class="tcode" style="font-size:16px">${esc(item.code)}</span> ` : ''}${M.zh ? `<span lang="zh-Hans">${esc(item.zh)}</span>` : esc(shortName(item.name))}`,
    `${M.zh ? esc(shortName(item.name)) : esc(item.category)} · ${$m(item.price)}`,
    `${combo ? `<div><div class="eyebrow">Includes</div><ul class="inclist">${combo}</ul></div>` : ''}
     ${groups}
     <div class="row"><b>Quantity</b><div class="bigstep"><button data-act="mq" data-d="-1" aria-label="One less">−</button><span>${M.qty}</span><button data-act="mq" data-d="1" aria-label="One more">+</button></div></div>
     <div class="field"><label for="m-note">Note for the kitchen</label><input id="m-note" class="input" value="${esc(M.note)}" placeholder="e.g. extra crispy, allergy: peanuts" data-input="mnote" maxlength="200"></div>
     <div class="grp"><h3>Line discount</h3><div class="row"><div class="chips">${discChips}</div>
       ${M.dt === 'pct' || M.dt === 'amt' ? `<input id="m-dv" class="input" style="width:110px" inputmode="decimal" value="${esc(M.dv)}" placeholder="${M.dt === 'pct' ? 'Percent' : 'Dollars'}" data-input="mdv">` : ''}</div></div>
     <div class="bal"><span class="muted">Line total</span><strong id="m-total">${$c(netCents(line))}</strong></div>`,
    `${M.lineUid ? '<button class="btn danger ghost" data-act="mRemove">Remove</button><span style="flex:1"></span>' : ''}
     <button class="btn" data-act="close">Cancel</button><button class="btn accent" data-act="mSave">${M.lineUid ? 'Update' : 'Add to order'}</button>`, true);
}

function saveItem() {
  const M = U.mod;
  M.tried = true;
  if (modMissing().length) { renderModal(); return; }
  const d = U.draft;
  if (M.lineUid) {
    const l = d.lines.find((x) => x.uid === M.lineUid);
    if (l) {
      l.mods = modMods(); l.note = M.note.trim(); l.disc = modDisc();
      setQty(l, M.qty);
      touch();
    }
  } else addLine(M.item, modMods(), M.note.trim(), M.qty, modDisc());
  U.modal = null; U.mod = null;
  renderModal(); render();
}

// ---------- whole-order discount ----------
function openOrderDisc() {
  const d = U.draft;
  U.od = { t: d.disc ? d.disc.t : 'pct', v: d.disc ? (d.disc.t === 'amt' ? (d.disc.v / 100).toFixed(2) : String(d.disc.v)) : '' };
  U.modal = 'od';
  renderModal();
}
function odValue() {
  const v = parseFloat(U.od.v) || 0;
  if (!(v > 0)) return null;
  return U.od.t === 'pct' ? { t: 'pct', v: Math.min(100, Math.round(v)) } : { t: 'amt', v: Math.round(v * 100) };
}
function odModal() {
  const D = U.od, T = draftTotals(U.draft), v = parseFloat(D.v) || 0;
  return sheet('Discount whole order', `Items after item discounts ${$c(T.after)}`,
    `<div class="chips">${[10, 15, 20, 25].map((p) => `<button class="chip ${D.t === 'pct' && v === p ? 'on' : ''}" data-act="odq" data-v="${p}">${p}% off</button>`).join('')}</div>
     <div class="row"><div class="chips">${[['pct', '% off'], ['amt', '$ off']].map(([k, n]) => `<button class="chip ${D.t === k ? 'on' : ''}" data-act="odt" data-t="${k}">${n}</button>`).join('')}</div>
       <input id="od-v" class="input" style="width:120px" inputmode="decimal" value="${esc(D.v)}" placeholder="${D.t === 'pct' ? 'Percent' : 'Dollars'}" data-input="odv"></div>
     <div class="bal"><span class="muted">Discount</span><strong id="od-amt">−${$c(discCents(odValue(), T.after))}</strong></div>
     <p class="muted" style="margin:0">Applied before tax. Item discounts stay as they are.</p>`,
    `${U.draft.disc ? '<button class="btn danger ghost" data-act="clearOD">Remove discount</button>' : ''}<button class="btn accent" data-act="saveOD">Apply discount</button>`);
}

// ---------- floating "new order" button ----------
const FAN = [['dinein', 'Dine in', 98, 36], ['pickup', 'Pick Up', 125, 24], ['delivery', 'Delivery', 151, 12], ['skip', 'Skip', 177, 0]];
function fanHtml() {
  const R = 150, rad = (x) => (x * Math.PI) / 180;
  return `<div class="fanwrap ${U.fan ? 'open' : ''}">
    <div class="fanscrim" data-act="fan"></div>
    <div class="fan">${FAN.map(([t, n, a, r], i) => `<button class="fanitem" data-act="fanPick" data-t="${t}" tabindex="${U.fan ? 0 : -1}"
      style="--dx:${(R * Math.cos(rad(a))).toFixed(1)}px;--dy:${(-R * Math.sin(rad(a))).toFixed(1)}px;--r:${r}deg;--i:${i}">${n}</button>`).join('')}</div>
    <button class="fab" data-act="fan" aria-expanded="${U.fan}" aria-label="New order"><svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" fill="none"/></svg></button>
  </div>`;
}
