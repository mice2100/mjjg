// Rendering, event wiring (data-act / data-input / data-change) and start-up.
'use strict';

// Re-rendering replaces the HTML; keep the field being typed in and its caret.
function captureFocus() {
  const a = document.activeElement;
  if (!a || !a.matches('input, textarea, select')) return null;
  return { id: a.id, key: a.dataset.input, i: a.dataset.i, start: a.selectionStart, end: a.selectionEnd };
}
function restoreFocus(f) {
  if (!f) return;
  const el = f.id ? $(f.id) : document.querySelector(`[data-input="${f.key}"]${f.i != null ? `[data-i="${f.i}"]` : ''}`);
  if (!el) return;
  el.focus({ preventScroll: true });
  try { if (f.start != null) el.setSelectionRange(Math.min(f.start, el.value.length), Math.min(f.end, el.value.length)); } catch { /* not a text field */ }
}

function render() {
  const open = S.orders.filter((o) => o.status === 'pending').length;
  const kds = S.loaded ? openTicketCount() : 0;
  const admin = ROLE === 'admin';
  const TAB = { register: ['register', 'Order'], tables: ['tables', admin ? 'Orders' : 'Register', open], kds: ['kds', 'Kitchen', kds], resv: ['resv', 'Reservations', RV.coming.filter((r) => r.date === todayKey()).length], menu: ['menu', admin ? 'Settings' : 'Menu'] };
  $('tabs').innerHTML = ROLE_VIEWS[ROLE].map((v) => TAB[v]) // each site's own tabs, in its own order
    .map(([v, n, b]) => `<button class="tab ${U.view === v ? 'on' : ''}" data-act="view" data-v="${v}" aria-current="${U.view === v}">${n}${b ? `<span class="badge">${b}</span>` : ''}</button>`).join('');
  // New online orders waiting to be acknowledged (the ringtone plays until "Received").
  const waiting = unreceived();
  $('ringbar').hidden = !waiting.length;
  $('ringbar').innerHTML = waiting.map((o) => `<div class="ringrow"><span><b>New online order ${esc(orderNo(o))}</b> · ${TYPES[o.delivery_type] || ''}${/\d/.test(o.delivery_time_slot || '') ? ` · <b>${esc(o.delivery_time_slot)}</b>` : ''}${o.customer_name ? ' · ' + esc(o.customer_name) : ''} · ${$m(o.total)}</span>
    <span class="row"><button class="btn sm" data-act="viewOrder" data-id="${esc(o.id)}">Details</button><button class="btn sm accent" data-act="received" data-id="${esc(o.id)}">Received</button></span></div>`).join('');
  const trouble = printerBar();
  $('printbar').hidden = !trouble;
  $('printbar').innerHTML = trouble;
  const focus = $('modal').hidden ? captureFocus() : null;
  const keep = {};
  document.querySelectorAll('[data-keep]').forEach((e) => (keep[e.dataset.keep] = e.scrollTop));
  $('main').innerHTML = !S.loaded ? `<div class="empty">${esc(S.loadError || 'Loading the menu…')}</div>`
    : U.view === 'register' ? viewRegister() : U.view === 'tables' ? viewTables() : U.view === 'kds' ? viewKds() : U.view === 'resv' ? viewResv() : ROLE === 'admin' ? viewAdmin() : viewMenu();
  document.querySelectorAll('[data-keep]').forEach((e) => { if (keep[e.dataset.keep] != null) e.scrollTop = keep[e.dataset.keep]; });
  restoreFocus(focus);
}

function renderModal() {
  const el = $('modal');
  if (!U.modal) { el.hidden = true; el.innerHTML = ''; delete el.dataset.modal; return; }
  const focus = captureFocus();
  // Keep the sheet where it was scrolled: every keypad tap re-renders it.
  const same = el.dataset.modal === U.modal, top = same ? [...el.querySelectorAll('.sbody')].map((b) => b.scrollTop) : [];
  el.dataset.modal = U.modal;
  el.hidden = false;
  el.innerHTML = { item: itemModal, od: odModal, start: startModal, when: whenModal, custom: customModal, seat: seatModal, view: viewModal, pay: payModal, receipt: receiptModal, group: groupModal, combo: comboModal, choices: choicesModal, pin: pinModal, hours: hoursModal, resv: resvModal, wait: waitModal }[U.modal]();
  if (U.modal === 'start') drawAc();
  el.querySelectorAll('.sbody').forEach((b, i) => { if (top[i]) b.scrollTop = top[i]; });
  restoreFocus(focus);
}

function closeModal() {
  U.modal = null; U.mod = null; U.od = null; U.start = null; U.when = null; U.ci = null; U.pay = null; U.ge = null; U.ce = null; U.choices = null; U.confirmCancel = null; U.pinEdit = null; U.he = null; U.re = null;
  renderModal();
}

// An order with alcohol or a dine-in only dish cannot become pickup or delivery.
function staysDineIn(d, type) {
  const l = type === 'dinein' ? null : d.lines.find(isDineInOnly);
  if (l) toast(`${shortName(itemName(l))} is for dine-in only. Remove it first.`);
  return Boolean(l);
}

function tapItem(id) {
  const item = S.byId.get(Number(id));
  if (!item) return;
  if (S.sold.has(item.id)) { toast(`${shortName(item.name)} is sold out`); return; }
  if (item.dine_in && U.draft?.type !== 'dinein') {
    if (!U.draft) { U.fan = true; render(); }
    toast(`${shortName(item.name)} is for dine-in only${U.draft ? '' : ': start a dine-in order first'}`);
    return;
  }
  if (!U.draft) { openStart('pickup', { pendingItem: item.id }); return; }
  if (asksOptions(item.id)) { openItem(item.id); return; }
  addLine(item);
  render();
}

// ---------- click actions ----------
const A = {
  ...GIFT_ACTS, // promo.js
  ...RESV_ACTS, // reservations.js
  webWait: ({ k, n }) => setWebWait(k, n), // hours.js
  waitOpen: async () => { await loadHours(); U.modal = 'wait'; renderModal(); }, // another tablet may have changed it
  fbReload: () => { FB = null; render(); },
  giftOn: () => { U.draft.gift = true; touch(); render(); },
  giftOff: () => { U.draft.gift = false; touch(); render(); },
  close: closeModal,
  view: async ({ v }) => { if (!ROLE_VIEWS[ROLE].includes(v)) return; U.view = v; U.fan = false; closeModal(); render(); if (v === 'resv') rvLoad(); },
  osk: () => oskToggle(),
  fullscreen: () => toggleFullscreen(),
  sound: () => {
    // The tap itself unlocks audio; when sound was blocked this button means "enable", not "mute".
    if (sound.on && sound.blocked) { updateRinging(); return; }
    sound.on = !sound.on;
    sound.mutedAt = sound.on ? 0 : Date.now();
    localStorage.setItem('jg_sound_enabled', sound.on);
    if (sound.on) ringBriefly(3000); else updateRinging();
    toast(sound.on ? 'Sound on' : 'Sound off');
  },
  // order screen
  cat: ({ c }) => { U.cat = c; U.q = ''; render(); const it = $('items'); if (it) it.scrollTop = 0; },
  onote: ({ n }) => toggleOrderNote(n),
  clearQ: () => { U.q = ''; render(); },
  item: ({ id }) => tapItem(id),
  choices: ({ g }) => { U.choices = g; U.modal = 'choices'; renderModal(); },
  pickChoice: ({ id }) => { closeModal(); tapItem(id); },
  type: ({ t }) => {
    const d = U.draft;
    if (staysDineIn(d, t)) return;
    if (t !== d.type && pickupOnly(d.slot)) d.slot = '';
    d.type = t;
    if (t === 'dinein') d.source = 'Walk-in';
    touch();
    render();
    if (t === 'delivery' && (!d.phone || !d.addr)) openStart('delivery', { edit: true });
  },
  editCustomer: () => openStart(null, { edit: true }),
  editLine: ({ u }) => { const l = U.draft.lines.find((x) => x.uid === u); if (l) { if (l.custom) openCustom(u); else openItem(l.id, u); } },
  customItem: () => {
    if (U.draft) { openCustom(); return; }
    U.fan = true; render(); toast('Start an order first: pick its type');
  },
  ciKind: ({ k }) => { U.ci.kind = k; renderModal(); },
  ciQty: ({ d }) => { U.ci.qty = Math.min(50, Math.max(1, U.ci.qty + Number(d))); renderModal(); },
  ciSave: ({ more }) => saveCustom(Boolean(more)),
  ciRemove: () => { const l = U.draft?.lines.find((x) => x.uid === U.ci.uid); if (l) setQty(l, 0); closeModal(); render(); },
  inc: ({ u }) => { const l = U.draft.lines.find((x) => x.uid === u); if (l) { setQty(l, l.qty + 1); render(); } },
  dec: ({ u }) => { const l = U.draft.lines.find((x) => x.uid === u); if (l) { setQty(l, l.qty - 1); render(); } },
  utensil: ({ k, d }) => { U.draft[k] = Math.min(50, Math.max(0, U.draft[k] + Number(d))); touch(); render(); },
  minPanel: () => holdDraft(),
  send: () => sendDraft(),
  payAdvance: () => openPay(U.draft.id, true),
  complete: async ({ id }) => {
    if (U.draft && U.draft.id === id && U.draft.dirty && !(await saveDraft({ quiet: true }))) return;
    closeModal();
    await setStatus(id, 'completed');
  },
  orderDisc: openOrderDisc,
  odq: ({ v }) => { U.od = { t: 'pct', v }; renderModal(); },
  odt: ({ t }) => { U.od.t = t; renderModal(); },
  saveOD: () => { U.draft.disc = odValue(); touch(); closeModal(); render(); },
  clearOD: () => { U.draft.disc = null; touch(); closeModal(); render(); },
  // item picker
  opt: ({ g, n }) => {
    const grp = S.groups.find((x) => x.id === g), sel = U.mod.sel[g];
    if (sel.includes(n)) { if (!(grp.min && grp.max === 1)) sel.splice(sel.indexOf(n), 1); }
    else if (grp.max === 1) sel.splice(0, sel.length, n);
    else if (sel.length < grp.max) sel.push(n);
    renderModal();
  },
  cnt: ({ g, d }) => {
    const grp = S.groups.find((x) => x.id === g);
    const n = Math.min(grp.options.length, Math.max(0, counterValue(grp) + Number(d)));
    U.mod.sel[g] = n ? [grp.options[n - 1].name] : [];
    renderModal();
  },
  mq: ({ d }) => { U.mod.qty = Math.min(50, Math.max(1, U.mod.qty + Number(d))); renderModal(); },
  mdt: ({ t }) => { if (t !== U.mod.dt) U.mod.dv = ''; U.mod.dt = t; renderModal(); },
  mSave: saveItem,
  mRemove: () => { const l = U.draft.lines.find((x) => x.uid === U.mod.lineUid); if (l) setQty(l, 0); closeModal(); render(); },
  // new orders
  fan: () => { U.fan = !U.fan; render(); },
  fanPick: ({ t }) => { U.fan = false; render(); if (t === 'dinein') { U.modal = 'seat'; renderModal(); } else openStart(t); },
  seatPick: () => { U.modal = 'seat'; renderModal(); },
  seat: ({ id }) => seatTable(id),
  seatNone: () => seatTable(null),
  table: ({ id }) => seatTable(id),
  key: ({ k }) => keypad(k),
  area: ({ c }) => areaCode(c),
  stype: ({ t }) => {
    U.start.type = t;
    renderModal();
  },
  splace: ({ p }) => { U.start.place = p; renderModal(); },
  tmode: ({ m }) => { const s = U.when; s.changed = true; s.tmode = m; if (m === 'soon' || m === 'date') s.slot = ''; if (m === 'waiting') s.slot = S.slots.WAITING; if (m === 'time' && s.slot === S.slots.WAITING) s.slot = ''; if (m === 'date') s.tdate = null; renderModal(); },
  toff: ({ n }) => { U.when.changed = true; U.when.tmode = 'off'; U.when.slot = pickupIn(n); renderModal(); },
  tdate: ({ d }) => { U.when.changed = true; U.when.tdate = d; U.when.slot = ''; renderModal(); },
  tcal: ({ d }) => { U.when.cal = Math.max(0, Math.min(2, U.when.cal + Number(d))); renderModal(); },
  slot: ({ v }) => { U.when.changed = true; U.when.slot = v; renderModal(); },
  setTime: () => openWhen(),
  whenGo: () => whenGo(),
  place: ({ p }) => { U.draft.place = p; touch(); render(); },
  pickAddr: ({ i }) => { U.start.addrIdx = Number(i); U.start.type = 'delivery'; renderModal(); },
  hotels: () => { U.start.addrIdx = -1; streetSearch(U.start.hotel ? '' : U.start.street, true); },
  acPick: ({ i }) => acPick(Number(i)),
  startGo: () => startGo(),
  reorder: ({ i }) => {
    const s = U.start;
    if (!s.edit) return startGo(Number(i));
    copyOrder(s.lookup.orders[Number(i)]);
    touch();
    closeModal(); render();
  },
  // register
  mpart: ({ k }) => { U.mpart = k; render(); $('main').scrollTop = 0; },
  mcat: ({ c }) => { U.mcat = c; render(); $('main').scrollTop = 0; },
  ocat: ({ c }) => { U.ocat = c; render(); },
  regDayStep: ({ d }) => {
    if (d === '0') { setRegDay(todayKey()); return; }
    const t = new Date(`${regDay()}T18:00:00Z`).getTime() + Number(d) * 86400000;
    setRegDay(dayKey(new Date(t).toISOString()));
  },
  // On the Register tab (wide screens) an order opens on the right-hand side; elsewhere as a pop-up.
  viewOrder: ({ id }) => {
    U.confirmCancel = null;
    if (U.view === 'tables' && !U.modal && !window.matchMedia('(max-width: 860px)').matches) { U.sel = id; render(); return; }
    U.viewId = id; U.modal = 'view'; renderModal();
  },
  unsel: () => { U.sel = null; U.confirmCancel = null; U.confirmDelete = null; render(); },
  open: ({ id }) => openExisting(id),
  payOrder: ({ id }) => openPay(id),
  askCancel: ({ id }) => { U.confirmCancel = id; renderModal(); render(); },
  keepOrder: () => { U.confirmCancel = null; renderModal(); render(); },
  cancelOrder: async ({ id }) => { closeModal(); await setStatus(id, 'cancelled'); },
  askDelete: ({ id }) => { U.confirmDelete = id; U.confirmCancel = null; renderModal(); render(); },
  keepDelete: () => { U.confirmDelete = null; renderModal(); render(); },
  deleteOrder: async ({ id }) => {
    try {
      await api('DELETE', `${API}/orders/${encodeURIComponent(id)}`);
      const o = S.orders.find((x) => x.id === id);
      S.orders = S.orders.filter((x) => x.id !== id);
      S.tickets = S.tickets.filter((t) => t.order_id !== id);
      U.confirmDelete = null; U.sel = null; closeModal(); render();
      toast(`${o ? orderNo(o) : id} deleted`);
    } catch (e) { toast(e.message); }
  },
  reopen: async ({ id }) => { closeModal(); await setStatus(id, 'pending'); },
  print: ({ id }) => printReceipt(id || U.viewId || U.sel, 'customer'),
  printMerchant: ({ id }) => printReceipt(id || U.viewId || U.sel, 'merchant'),
  printKitchen: ({ id }) => printReceipt(id || U.viewId || U.sel, 'kitchen'),
  printerAddress: () => newPrinterAddress(),
  printerTest: () => printerDo('POST', '/test', {}, 'Test sent to the printer'),
  printerOff: () => printerOff(),
  printerCopy: () => copyPrinterUrl(),
  paper: () => { toggleReceiptMm(); render(); if (U.modal) renderModal(); },
  // payment
  pmode: ({ m }) => { U.pay.mode = m; renderModal(); },
  pmeth: ({ m }) => { U.pay.method = m; renderModal(); },
  tq: ({ v }) => { U.pay.tendered = (Number(v) / 100).toFixed(2); renderModal(); },
  pn: ({ d }) => { U.pay.n = Math.min(12, Math.max(2, U.pay.n + Number(d))); renderModal(); },
  asg: ({ u, g }) => { U.pay.assign[u] = g === 'S' ? 'S' : Number(g); renderModal(); },
  payFull: () => {
    const P = U.pay, o = S.orders.find((x) => x.id === P.id), bal = cents(o.balance);
    const tendered = P.method === 'cash' && P.tendered ? cents(P.tendered) : null;
    if (tendered != null && tendered < bal) { toast('Cash received is less than the balance.'); return; }
    takePayment(bal, P.method, 'Full', { tendered });
  },
  payCustom: ({ m }) => {
    const P = U.pay, o = S.orders.find((x) => x.id === P.id), amt = cents(P.custom);
    if (!(amt > 0)) { toast('Enter an amount.'); return; }
    takePayment(Math.min(amt, cents(o.balance)), m, 'Partial');
  },
  payCheck: async ({ i, m }) => {
    const P = U.pay, o = S.orders.find((x) => x.id === P.id);
    if (!SPLITS.has(o.id)) SPLITS.set(o.id, { mode: P.mode, n: P.n, assign: { ...P.assign }, base: cents(o.balance), paid: [] });
    const sp = SPLITS.get(o.id), check = checksFor(o)[Number(i)];
    const before = o.payments.length;
    await takePayment(Math.min(check.amt, cents(o.balance)), m, 'Guest ' + (Number(i) + 1));
    const after = S.orders.find((x) => x.id === o.id);
    if (after && after.payments.length > before && SPLITS.has(o.id)) { sp.paid.push(Number(i)); renderModal(); }
  },
  sendFromPay: async () => {
    const id = U.pay.id;
    if (U.draft?.id === id && asksTime(U.draft)) { closeModal(); sendDraft({ backToPay: true }); return; }
    try {
      const r = await api('PUT', `${API}/orders/${encodeURIComponent(id)}`, { send: true });
      upsertOrder(r.order);
      if (U.draft && U.draft.id === id) U.draft = draftFromOrder(r.order);
      toast('Sent to kitchen');
      refresh();
    } catch (e) { toast('Not sent: ' + e.message); }
    renderModal(); render();
  },
  afterPay: () => {
    const o = S.orders.find((x) => x.id === U.viewId);
    closeModal();
    if (o && o.delivery_type === 'dinein') { U.view = 'tables'; U.ocat = 'dinein'; render(); }
    else { U.view = 'register'; render(); openStart('pickup'); }
  },
  // kitchen
  // Then the order's details open by themselves (owner, 2026-12), unless staff are busy in another window.
  received: async ({ id }) => {
    let ok = false;
    try {
      const r = await api('PATCH', `${API}/orders/${encodeURIComponent(id)}`, { received: true });
      upsertOrder(r.order);
      toast(`${orderNo(r.order)} received`);
      ok = true;
    } catch (e) { toast('Not saved: ' + e.message); }
    updateRinging();
    render();
    if (ok && (!U.modal || U.modal === 'view')) A.viewOrder({ id });
    else if (U.modal === 'view') renderModal();
  },
  bump: ({ id, whole }) => bump(id, whole === '1', true),
  recall: ({ id, whole }) => bump(id, whole === '1', false),
  // menu
  sold: ({ id }) => toggleSold(Number(id)),
  editGroup: ({ g }) => openGroup(g),
  newGroup: () => openGroup(null),
  geRule: ({ r }) => { U.ge.rule = r; renderModal(); },
  geAddOpt: () => { U.ge.opts.push({ n: '', p: '' }); renderModal(); },
  geDelOpt: ({ i }) => { U.ge.opts.splice(Number(i), 1); renderModal(); },
  geItem: ({ id }) => { const s = U.ge.items, n = Number(id); if (s.has(n)) s.delete(n); else s.add(n); renderModal(); },
  geCat: ({ c }) => {
    const its = S.menu.filter((i) => i.category === c), all = its.every((i) => U.ge.items.has(i.id));
    its.forEach((i) => (all ? U.ge.items.delete(i.id) : U.ge.items.add(i.id)));
    renderModal();
  },
  geAll: () => { const all = S.menu.every((i) => U.ge.items.has(i.id)); U.ge.items = new Set(all ? [] : S.menu.map((i) => i.id)); renderModal(); },
  geSave: saveGroup,
  geAskDel: () => { U.ge.confirmDel = true; renderModal(); },
  geDel: deleteGroup,
  editCombo: ({ id }) => openCombo(Number(id)),
  ceQty: ({ i, d }) => { const l = U.ce.lines[Number(i)]; l.qty = Math.min(20, Math.max(1, l.qty + Number(d))); U.ce.dirty = true; renderModal(); },
  ceDel: ({ i }) => { U.ce.lines.splice(Number(i), 1); U.ce.dirty = true; renderModal(); },
  ceAdd: ({ id }) => {
    const m = S.byId.get(Number(id)), l = U.ce.lines.find((x) => x.id === m.id);
    if (l) l.qty++; else U.ce.lines.push({ id: m.id, name: m.name, qty: 1 });
    U.ce.q = ''; U.ce.dirty = true; renderModal();
  },
  ceAddText: () => {
    const name = U.ce.text.trim().replace(/\s+/g, ' ');
    if (!name) return;
    const l = U.ce.lines.find((x) => x.id == null && x.name.toLowerCase() === name.toLowerCase());
    if (l) l.qty++; else U.ce.lines.push({ id: null, name, qty: 1 });
    U.ce.text = ''; U.ce.dirty = true; renderModal();
  },
  ceSave: saveCombo,
  pinEdit: () => { U.pinEdit = { err: '' }; U.modal = 'pin'; renderModal(); setTimeout(() => $('pin-new')?.focus(), 50); },
  pinSave: savePin,
  hoursEdit: openHours,
  hoursDay: ({ i }) => { readHours(); const d = U.he.weekly[i]; d.open = !d.open; renderModal(); },
  hoursAddDate: () => { readHours(); if (takeClosure() && !U.he.closures.length) U.he.err = 'Choose the first day you are closed.'; renderModal(); },
  hoursDropDate: ({ i }) => { readHours(); U.he.closures.splice(Number(i), 1); renderModal(); },
  hoursSave: saveHours,
  limScope: ({ k }) => { limits().scope = U.limScope = k; U.lim.err = ''; render(); },
  limClear: () => { delete U.lim.slots[U.lim.scope]; U.lim.dirty = true; render(); },
  limUndo: () => { U.lim = null; render(); },
  limSave: saveLimits,
  section: ({ k }) => { if (k === 'feedback') FB = null; U.section = k; history.replaceState(null, '', '#' + k); render(); $('main').scrollTop = 0; },
  hoursCloseToday: () => changeToday(true),
  hoursOpenToday: () => changeToday(false),
  pinSignout: signoutTablets,
  pmRemove: removePaperMenu,
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  if (el.closest('#modal') === null && !$('modal').hidden && !el.closest('.top')) return;
  const fn = A[el.dataset.act];
  if (fn) { e.preventDefault(); fn(el.dataset); }
});
// Tapping the dark area around a sheet closes it.
// Only for sheets that hold nothing typed (seat picker, order details, receipt).
$('modal').addEventListener('click', (e) => { if (e.target === $('modal') && ['seat', 'view', 'receipt'].includes(U.modal)) closeModal(); });

// ---------- typing ----------
const INPUT = {
  ...RESV_INPUT, // reservations.js
  q: (v) => { U.q = v; const it = $('items'); if (it) { it.innerHTML = itemsHtml(); it.scrollTop = 0; } },
  ciName: (v) => { U.ci.name = v; },
  ciPrice: (v) => { U.ci.price = v.replace(',', '.'); },
  ciNote: (v) => { U.ci.note = v; },
  mnote: (v) => { U.mod.note = v; },
  mdv: (v) => {
    U.mod.dv = v;
    const t = $('m-total');
    if (t) t.textContent = $c(netCents({ id: U.mod.itemId, qty: U.mod.qty, mods: modMods(), disc: modDisc() }));
  },
  odv: (v) => { U.od.v = v; const t = $('od-amt'); if (t) t.textContent = '−' + $c(discCents(odValue(), draftTotals(U.draft).after)); },
  phone: (v) => setStartPhone(digitsOf(v)),
  name: (v) => { U.start.name = v; },
  skipno: (v, el) => { U.start.skipNo = digitsOf(v).slice(0, 5); if (el.value !== U.start.skipNo) el.value = U.start.skipNo; },
  notes: (v) => { U.start.notes = v; },
  dnote: (v) => { U.start.dnote = v; },
  onote: (v) => { U.draft.notes = v; touch(); },
  apt: (v) => {
    const had = startPlace();
    U.start.apt = v;
    if (startPlace() !== had) renderModal(); // an apt / room number switches the fee to apartment
  },
  street: (v) => { U.start.street = v; U.start.hotel = null; streetSearch(v); },
  tendered: (v) => {
    U.pay.tendered = v;
    const o = S.orders.find((x) => x.id === U.pay.id), bal = cents(o.balance), t = cents(v), el = $('chg');
    if (el) el.textContent = t >= bal ? $c(t - bal) : '—';
  },
  custom: (v) => { U.pay.custom = v; },
  geName: (v) => { U.ge.name = v; },
  geN: (v, el) => { U.ge.opts[Number(el.dataset.i)].n = v; },
  geP: (v, el) => { U.ge.opts[Number(el.dataset.i)].p = v; },
  ceQ: (v) => { U.ce.q = v; renderModal(); },
  ceText: (v) => { U.ce.text = v; },
  limUsual: (v) => { limits().limit = v.trim(); limTyped(); },
  limSlot: (v, el) => { const L = limits(); (L.slots[L.scope] ||= {})[el.dataset.m] = v.trim(); limTyped(); },
};
document.addEventListener('input', (e) => {
  const fn = INPUT[e.target.dataset.input];
  if (fn) fn(e.target.value, e.target);
});
document.addEventListener('change', (e) => {
  if (e.target.dataset.change === 'regday') { setRegDay(e.target.value); return; }
  if (e.target.dataset.change === 'table') {
    U.draft.table = e.target.value || null;
    touch();
    render();
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && U.modal && U.modal !== 'pay') { closeModal(); return; }
  if (e.target.dataset.input === 'street' && U.start && U.start.ac.list.length) {
    const ac = U.start.ac;
    if (e.key === 'ArrowDown') { e.preventDefault(); ac.i = (ac.i + 1) % ac.list.length; drawAc(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); ac.i = (ac.i - 1 + ac.list.length) % ac.list.length; drawAc(); }
    else if (e.key === 'Enter' && ac.i >= 0) { e.preventDefault(); acPick(ac.i); }
  } else if (e.key === 'Enter' && U.modal === 'start' && e.target.matches('input')) {
    e.preventDefault();
    startGo();
  }
});
window.addEventListener('beforeunload', (e) => {
  if (U.lim?.dirty || (U.draft && (U.draft.dirty || (!U.draft.id && U.draft.lines.length)))) { e.preventDefault(); e.returnValue = ''; }
});

// ---------- start-up ----------
async function loadReference() {
  const [menu, streets, search, address, slots, giftLib, settings, combos] = await Promise.all([
    fetch('/api/menu').then((r) => r.json()),
    fetch('/api/streets', { cache: 'no-cache' }).then((r) => r.json()), // the lists change; do not use an old copy
    import('/js/search.js'),
    import('/js/address.js'),
    import('/js/slots.js'),
    import('/js/gift.js'),
    api('GET', `${API}/menu`),
    api('GET', `${API}/combos`),
  ]);
  S.webMenu = menu.menu || []; // free gift dishes: website menu only
  S.menu = [...(menu.menu || []), ...(settings.pos_menu || [])]; // pos_menu: dine-in menu and drinks, not on the website
  S.byId = new Map(S.menu.map((i) => [i.id, i]));
  S.zhMenu = settings.zh_menu || [];
  for (const d of S.zhMenu) if (S.byId.has(d.id)) S.byId.get(d.id).zh = d.name;
  S.byName = new Map(S.menu.map((i) => [i.name.toLowerCase(), i]));
  // Sidebar order chosen by the owner; categories not listed go last.
  const CAT_ORDER = ['Dinner for One', 'Family Dinners', 'Appetizers', 'Soup', 'Fried Rice', 'Noodles', 'Vegetables', 'Chicken', 'Beef',
    'Pork', 'Seafood', 'Sides & Sauces', 'Drinks', 'Alcohol', 'Traditional Chinese Food', '仅限预定'];
  const rank = (c) => { const i = CAT_ORDER.findIndex((p) => c.toLowerCase().startsWith(p.toLowerCase())); return i < 0 ? CAT_ORDER.length : i; };
  S.cats = [...new Set(S.menu.map((i) => i.category))].sort((a, b) => rank(a) - rank(b));
  S.streets = streets.streets || [];
  S.hotels = streets.hotels || [];
  S.search = search;
  S.address = address;
  S.slots = slots;
  S.giftLib = giftLib;
  S.gift = settings.gift_promo || null;
  S.buildings = streets.apartment_buildings || [];
  S.area = streets.area || []; // towns outside the city, by distance
  S.groups = settings.groups;
  S.sold = new Set(settings.sold_out);
  S.canEditOptions = settings.can_edit;
  S.combos = new Map(combos.combos.map((c) => [c.combo_id, c.components]));
  S.canEditCombos = Boolean(combos.can_edit);
  await Promise.all([loadHours(), loadStoreHours(), loadPinStatus(), loadPaperMenu(), loadPrinter()]); // all but loadHours: admin site only
}

async function init() {
  document.querySelector('.brand small').textContent = ROLE_TITLE[ROLE];
  document.title = 'Jade Garden ' + ROLE_TITLE[ROLE];
  tick();
  setInterval(tick, 15000);
  setInterval(() => { if (!U.modal) render(); }, 60000); // minute counters
  soundButton();
  oskButton();
  paperButton();
  setSync();
  render();
  try {
    await loadReference();
    S.loaded = true;
    if (ROLE_VIEWS[ROLE].includes('resv')) rvLoad(); // the tab's badge: reservations today
  } catch (e) {
    S.loadError = 'Could not load the menu: ' + e.message + ' Check the connection and reload.';
    render();
    return;
  }
  render();
  handleCallHash();
  if (!can.orders) return;
  await refresh({ full: true });
  setInterval(() => refresh(), POLL_MS);
  if (ROLE === 'pos') setInterval(loadHours, 60000); // the Web wait button
  keepAwake();
  // Back from a sleeping screen or another app: fetch new orders, then check the 5-minute reminder at once.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { unlockAudio(); keepAwake(); refresh().then(tick); } });
}

init();
