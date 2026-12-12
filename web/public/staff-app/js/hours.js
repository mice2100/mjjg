// Online ordering hours and order limits (admin site only): weekly hours and closed dates are one
// section, orders per half hour (the usual number, and time slots with their own) another.
// The server applies them to website orders (worker/services/storeHours.js). The POS time picker
// follows the same hours and closed dates (S.hours), but staff can always take an order.
'use strict';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

// POS: hours and closed dates for the time picker. Keeps the last known hours when offline.
async function loadHours() {
  try {
    const r = await fetch('/api/order-times', { cache: 'no-store' });
    if (r.ok) { const t = await r.json(); S.hours = t.hours; S.webWait = t.wait; }
  } catch { /* keep what we have */ }
  waitButton();
}

async function loadStoreHours() {
  if (ROLE !== 'admin') return;
  try { S.sh = await api('GET', '/api/admin/store-hours'); } catch { S.sh = null; }
}

const ymdNow = () => ymdOf(reginaNow());
const ymdLabel = (ymd) => { const d = dateOfYmd(ymd); return `${DOW3[d.getUTCDay()]} ${MON3[d.getUTCMonth()]} ${d.getUTCDate()}`; };
const closureLabel = (c) => `${ymdLabel(c.from)}${c.to !== c.from ? ` to ${ymdLabel(c.to)}` : ''}${c.note ? ` (${c.note})` : ''}`;

function hoursCard() {
  if (ROLE !== 'admin') return '';
  const sh = S.sh;
  if (!sh) return '<div class="sechead"><div><h2>Online ordering hours</h2><div class="muted">Could not load the hours. Reload the page to try again.</div></div></div>';
  const { weekly, closures } = sh.settings, today = ymdNow();
  const closedToday = closures.find((c) => c.from <= today && today <= c.to);
  const week = WEEK_ORDER.map((d) => `<div class="mrow hrow"><span>${WEEKDAYS[d]}</span><b class="${weekly[d].open ? '' : 'h-closed'}">${weekly[d].open ? `${clockLabel(weekly[d].from)} – ${clockLabel(weekly[d].to)}` : 'Closed'}</b></div>`).join('');
  const day = !weekly[reginaNow().getUTCDay()].open ? '' : !closedToday ? '<button class="btn danger sm" data-act="hoursCloseToday">Close today</button>'
    : closedToday.from === closedToday.to ? '<button class="btn sm" data-act="hoursOpenToday">Reopen today</button>' : '';
  return `<div class="sechead"><div><h2>Online ordering hours</h2><div class="muted"><b class="${sh.open ? 'h-open' : 'h-closed'}">${sh.open ? 'The website is taking orders now.' : 'The website is not taking orders now.'}</b> ${esc(sh.message)}</div></div>
      <div class="row">${day}<button class="btn sm primary" data-act="hoursEdit">Edit hours</button></div></div>
    <div class="hgrid"><div class="mcard"><h3>Weekly hours</h3>${week}</div>
      <div class="mcard"><h3>Closed dates</h3>${closures.map((c) => `<div class="mrow hrow"><span>${esc(closureLabel(c))}</span></div>`).join('') || '<p class="muted">None. Add holidays and other days off here.</p>'}</div></div>`;
}

function openHours() {
  U.he = { ...JSON.parse(JSON.stringify(S.sh.settings)), add: { from: '', to: '', note: '' }, err: '', busy: false };
  U.modal = 'hours';
  renderModal();
}

// Typed values live in the page until something redraws the sheet; copy them into U.he first.
function readHours() {
  const H = U.he;
  H.weekly.forEach((d, i) => { if (d.open) { d.from = Number($(`h-from-${i}`).value); d.to = Number($(`h-to-${i}`).value); } });
  H.add = { from: $('h-add-from').value, to: $('h-add-to').value, note: $('h-add-note').value.trim() };
}

function hoursModal() {
  const H = U.he;
  const opts = (sel) => Array.from({ length: 37 }, (_, i) => 360 + i * 30).map((m) => `<option value="${m}" ${m === sel ? 'selected' : ''}>${m === 1440 ? 'Midnight' : clockLabel(m)}</option>`).join('');
  const week = WEEK_ORDER.map((i) => {
    const d = H.weekly[i];
    return `<div class="hday"><b>${WEEKDAYS[i]}</b><button type="button" class="toggle ${d.open ? '' : 'off'}" data-act="hoursDay" data-i="${i}" aria-pressed="${d.open}">${d.open ? 'Open' : 'Closed'}</button>
      ${d.open ? `<span class="hspan"><select id="h-from-${i}" class="input" aria-label="${WEEKDAYS[i]} opens">${opts(d.from)}</select><span>to</span><select id="h-to-${i}" class="input" aria-label="${WEEKDAYS[i]} closes">${opts(d.to)}</select></span>` : '<span></span>'}</div>`;
  }).join('');
  const closures = H.closures.map((c, i) => `<div class="mrow hrow"><span>${esc(closureLabel(c))}</span><button type="button" class="btn sm" data-act="hoursDropDate" data-i="${i}">Remove</button></div>`).join('');
  const min = ymdNow();
  const body = `${H.err ? `<div class="callout" role="alert">${esc(H.err)}</div>` : ''}
    <h3>Weekly hours</h3><div class="hweek">${week}</div>
    <h3>Closed dates</h3>${closures || '<p class="muted">No closed dates.</p>'}
    <div class="hadd"><div class="field"><label for="h-add-from">First day closed</label><input id="h-add-from" class="input" type="date" min="${min}" value="${esc(H.add.from)}"></div>
      <div class="field"><label for="h-add-to">Last day closed (if more than one)</label><input id="h-add-to" class="input" type="date" min="${min}" value="${esc(H.add.to)}"></div>
      <div class="field"><label for="h-add-note">Reason customers see (optional)</label><input id="h-add-note" class="input" maxlength="60" placeholder="Christmas" value="${esc(H.add.note)}"></div>
      <button type="button" class="btn" data-act="hoursAddDate">Add date</button></div>`;
  return sheet('Online ordering hours', 'Website orders', body,
    `<button class="btn" data-act="close">Cancel</button><button class="btn accent" data-act="hoursSave" ${H.busy ? 'disabled' : ''}>Save</button>`);
}

// Moves the date being typed into the list. False (with a message) when it is not valid.
function takeClosure() {
  const H = U.he, a = H.add;
  H.err = '';
  if (!a.from && !a.to && !a.note) return true;
  if (!a.from) H.err = 'Choose the first day you are closed.';
  else if (a.to && a.to < a.from) H.err = 'The last closed day cannot be before the first.';
  if (H.err) return false;
  H.closures.push({ from: a.from, to: a.to || a.from, note: a.note });
  H.closures.sort((x, y) => x.from.localeCompare(y.from));
  H.add = { from: '', to: '', note: '' };
  return true;
}

async function putHours(settings) {
  S.sh = await api('PUT', '/api/admin/store-hours', settings);
}

async function saveHours() {
  const H = U.he;
  readHours();
  if (H.busy || !takeClosure()) { renderModal(); return; } // a date typed but not added is saved too
  if (H.weekly.some((d) => d.open && d.from >= d.to)) H.err = 'Each day must open before it closes.';
  if (H.err) { renderModal(); return; }
  H.busy = true;
  renderModal();
  try {
    const { settings } = await api('GET', '/api/admin/store-hours'); // keep the order limits as they are now
    await putHours({ ...settings, weekly: H.weekly, closures: H.closures });
    closeModal();
    toast('Saved. The website follows it now.');
    render();
  } catch (e) {
    H.err = e.message; H.busy = false;
    if (U.modal === 'hours') renderModal(); else toast(e.message);
  }
}

// One-tap buttons work on fresh settings, so they never undo a change made on another device.
async function changeToday(close) {
  const today = ymdNow();
  if (close && !confirm('Stop website orders for the rest of today? Orders already placed stay.')) return;
  try {
    const { settings } = await api('GET', '/api/admin/store-hours');
    const closures = settings.closures.filter((c) => !(c.from === today && c.to === today));
    if (close) closures.push({ from: today, to: today, note: '' });
    await putHours({ ...settings, closures });
    toast(close ? 'Closed for today' : 'Open again today');
  } catch (e) { toast(e.message); }
  render();
}

// ---------- website wait (owner, 2026-12-11) ----------
// The shortest time the website offers: "45 minutes" for pickup, "60+ minutes" for delivery. Busy kitchen
// (Skip and phone orders too): tap a longer wait; it applies to new website orders at once.
// Managers on /jadmin/, staff with the top bar's "Web wait" button on the POS (owner, 2026-12).
function waitRows(wait) {
  const C = S.slots.WEB_WAIT_CHOICES;
  const row = (type, name, cur) => `<div class="wrow"><b>${name}</b><div class="chips">${C[type].map((n) => `<button type="button" class="chip ${n === cur ? 'on' : ''}" data-act="webWait" data-k="${type}" data-n="${n}" aria-pressed="${n === cur}">${n}${type === 'delivery' ? '+' : ''} min</button>`).join('')}</div></div>`;
  return row('pickup', 'Pickup', wait.pickup) + row('delivery', 'Delivery', wait.delivery);
}

function waitCard() {
  const { settings } = S.sh;
  return `<div class="mcard lcard"><h3>Website wait</h3>
    <p class="muted">The shortest time website customers can choose. Busy? Tap a longer time; new website orders follow it at once. Orders already placed keep their time. The POS is not affected.</p>
    ${waitRows({ pickup: S.slots.webWait(settings, 'pickup'), delivery: S.slots.webWait(settings, 'delivery') })}</div>`;
}

// POS top bar: the wait website customers get now; orange while it is longer than usual, so nobody forgets it.
function waitButton() {
  const b = $('waitBtn'), w = S.webWait;
  if (!b || ROLE !== 'pos') return;
  b.hidden = !w || !S.slots;
  if (b.hidden) return;
  b.textContent = `Web wait: ${w.pickup} / ${w.delivery} min`;
  b.classList.toggle('busy', w.pickup > S.slots.WEB_PICKUP_LEAD_MIN || w.delivery > S.slots.WEB_DELIVERY_LEAD_MIN);
}

function waitModal() {
  return sheet('Website wait', 'Online orders',
    `<div class="muted">The shortest time website customers can choose. Busy? Tap a longer time; new website orders follow it at once. Set it back when it is quiet. Orders already placed keep their time.</div>
    ${waitRows(S.webWait)}`, '<span style="flex:1"></span><button class="btn accent" data-act="close">Done</button>');
}

async function setWebWait(type, n) {
  if (ROLE === 'pos') {
    try {
      S.webWait = (await api('PUT', '/api/pos/web-wait', { type, minutes: Number(n) })).wait;
      toast(`Website ${type}: ${n}${type === 'delivery' ? '+' : ''} minutes`);
    } catch (e) { toast('Not changed: ' + e.message); }
    waitButton();
    if (U.modal === 'wait') renderModal();
    return;
  }
  try {
    const { settings } = await api('GET', '/api/admin/store-hours'); // fresh, so nothing else is undone
    await putHours({ ...settings, [type === 'delivery' ? 'web_delivery_min' : 'web_pickup_min']: Number(n) });
    toast(`Website ${type}: ${n}${type === 'delivery' ? '+' : ''} minutes`);
  } catch (e) { toast(e.message); }
  render();
}

// ---------- orders per half hour ----------
// U.lim holds what is typed until it is saved: { scope, limit: text, slots: { <scope>: { <minute>: text } } }.
// Scopes: 'all' (every day), '0'–'6' (a weekday) or a date (today only). See limitAt in slots.js.
function limits() {
  if (!U.lim) {
    const { limit, slot_limits: own } = S.sh.settings;
    U.lim = { scope: U.limScope || 'all', limit: limit == null ? '' : String(limit), slots: {}, dirty: false, err: '', busy: false };
    for (const [k, slots] of Object.entries(own)) U.lim.slots[k] = Object.fromEntries(Object.entries(slots).map(([m, n]) => [m, String(n)]));
  }
  return U.lim;
}

// What a half hour takes when its own box is empty.
function usualFor(L, scope, min) {
  const weekday = /^\d{4}-/.test(scope) ? String(dateOfYmd(scope).getUTCDay()) : null;
  const n = (weekday && L.slots[weekday]?.[min]) || (scope !== 'all' && L.slots.all?.[min]) || L.limit;
  return n || 'No limit';
}

function limitsCard() {
  const head = (right = '') => `<div class="sechead"><div><h2>Orders per time slot</h2><div class="muted">How many orders the kitchen takes in each half hour. When one is full, website customers must choose a later time. Phone, counter and WordPress pickups and deliveries count too, but are never refused.</div></div>${right}</div>`;
  if (!S.sh) return head() + '<p class="muted">Could not load the settings. Reload the page to try again.</p>';
  if (!U.lim?.dirty) U.lim = null; // nothing typed: show what is saved now
  const L = limits(), today = ymdNow(), { settings } = S.sh;
  if (/^\d{4}-/.test(L.scope) && L.scope !== today) L.scope = today; // the page stayed open past midnight
  const isDate = L.scope === today, all = L.scope === 'all';
  const has = (k) => Object.values(L.slots[k] || {}).some((v) => v !== '');
  const chip = (k, name) => `<button type="button" class="chip ${L.scope === k ? 'on' : ''}" data-act="limScope" data-k="${k}" aria-pressed="${L.scope === k}">${name}${has(k) ? ' <span aria-label="has its own numbers">●</span>' : ''}</button>`;
  const days = all ? settings.weekly.filter((d) => d.open) : isDate ? [S.slots.hoursOn(settings, today)].filter(Boolean) : [settings.weekly[L.scope]].filter((d) => d.open);
  const from = Math.min(...days.map((d) => d.from)), to = Math.max(...days.map((d) => d.to));
  const rows = [];
  for (let m = from; days.length && m < to; m += 30) {
    const v = L.slots[L.scope]?.[m] ?? '';
    rows.push(`<label class="lrow ${v !== '' ? 'own' : ''}"><span>${S.slots.slotLabel(m)}</span><input id="lim-${m}" class="input" inputmode="numeric" maxlength="3" autocomplete="off" data-input="limSlot" data-m="${m}" value="${esc(v)}" placeholder="${esc(usualFor(L, L.scope, m))}"></label>`);
  }
  const what = all ? 'every day' : isDate ? `today only (${ymdLabel(today)})` : `every ${WEEKDAYS[L.scope]}`;
  const closed = isDate ? 'The restaurant is closed today.' : all ? 'No day is open. Set the weekly hours first.' : `The restaurant is closed on ${WEEKDAYS[L.scope]}s.`;
  const busy = S.sh.today.map((t) => {
    const n = S.slots.limitAt(settings, today, t.start_min);
    return `<span class="hslot ${n != null && t.orders >= n ? 'full' : ''}">${esc(t.label)} <b>${t.orders}${n != null ? ` / ${n}` : ''}</b></span>`;
  }).join('');
  return `${head()}
    ${L.err ? `<div class="callout" role="alert">${esc(L.err)}</div>` : ''}
    ${waitCard()}
    <div class="mcard lcard"><h3>Usual number</h3>
      <label class="lrow"><span>Orders in every half hour<small class="muted">Leave empty for no limit</small></span><input id="lim-usual" class="input" inputmode="numeric" maxlength="3" autocomplete="off" data-input="limUsual" value="${esc(L.limit)}" placeholder="No limit"></label></div>
    <div class="mcard lcard"><h3>Change certain time slots</h3>
      <div class="chips">${chip('all', 'Every day')}${WEEK_ORDER.map((d) => chip(String(d), WEEKDAYS[d])).join('')}${chip(today, 'Today only')}</div>
      <p class="muted">These numbers apply <b>${what}</b>. An empty box uses the grey number. 0 stops website orders for that half hour. Today only comes before a weekday, and a weekday before Every day.</p>
      ${rows.length ? `<div class="lgrid">${rows.join('')}</div>` : `<p class="muted">${closed}</p>`}
      ${has(L.scope) ? '<button type="button" class="btn sm" data-act="limClear">Clear these numbers</button>' : ''}</div>
    <div class="lsave"><button class="btn accent" data-act="limSave" ${L.busy || !L.dirty ? 'disabled' : ''}>Save</button><button class="btn" data-act="limUndo" ${L.busy || !L.dirty ? 'disabled' : ''}>Undo changes</button><span class="muted" id="lim-note">${L.dirty ? 'Not saved yet' : ''}</span></div>
    <div class="mcard lcard"><h3>Orders today</h3><div class="hslots">${busy || '<span class="muted">No pickup or delivery orders today yet.</span>'}</div></div>`;
}

// Typing does not redraw the page; only the buttons and the grey numbers change.
function limTyped() {
  U.lim.dirty = true;
  document.querySelectorAll('[data-input="limSlot"]').forEach((el) => {
    el.placeholder = usualFor(U.lim, U.lim.scope, el.dataset.m);
    el.closest('.lrow').classList.toggle('own', el.value.trim() !== '');
  });
  document.querySelectorAll('[data-act="limSave"], [data-act="limUndo"]').forEach((b) => { b.disabled = false; });
  if ($('lim-note')) $('lim-note').textContent = 'Not saved yet';
}

async function saveLimits() {
  const L = U.lim;
  if (!L || L.busy) return;
  const num = (v, min) => /^\d{1,3}$/.test(v) && Number(v) >= min && Number(v) <= 200;
  const slot_limits = {};
  L.err = L.limit !== '' && !num(L.limit, 1) ? 'The usual number must be from 1 to 200, or empty for no limit.' : '';
  for (const [k, slots] of Object.entries(L.slots)) {
    for (const [m, v] of Object.entries(slots)) {
      if (v === '') continue;
      if (!num(v, 0)) { L.err = `${S.slots.slotLabel(Number(m))}: enter a number from 0 to 200, or leave it empty.`; L.scope = k; }
      (slot_limits[k] ||= {})[m] = Number(v);
    }
  }
  if (L.err) { render(); return; }
  L.busy = true;
  render();
  try {
    const { settings } = await api('GET', '/api/admin/store-hours'); // keep the hours and closed dates as they are now
    await putHours({ ...settings, limit: L.limit === '' ? null : Number(L.limit), slot_limits });
    U.lim = null;
    toast('Saved. The website follows it now.');
  } catch (e) { L.err = e.message; L.busy = false; }
  render();
}

// Keep the order counts on the admin page fresh.
if (ROLE === 'admin') setInterval(async () => { if (!document.hidden && S.loaded && !U.modal) { await loadStoreHours(); if (!U.modal) render(); } }, 60000);

// ---------- customer feedback (owner, 2026-12-11) ----------
// What website customers said on the confirmation page (worker/services/feedback.js). Loaded when opened.
let FB = null;
async function loadFeedback() {
  try { FB = await api('GET', '/api/admin/feedback'); } catch (e) { FB = { error: e.message }; }
  if (U.section === 'feedback') render();
}
function feedbackCard() {
  const head = (sub) => `<div class="sechead"><div><h2>Customer feedback</h2><div class="muted">${sub}</div></div><button class="btn sm" data-act="fbReload">Refresh</button></div>`;
  if (!FB) { loadFeedback(); return head('Loading…'); }
  if (FB.error) return head(esc(FB.error));
  const RATE = { 5: ['😀', 'Easy'], 3: ['🙂', 'OK'], 1: ['🙁', 'Hard'] };
  const face = (n) => { const [i, t] = RATE[n] || ['', `${n} / 5`]; return `<span class="fbface" aria-hidden="true">${i}</span><b>${esc(t)}</b>`; };
  const sub = FB.count_90d
    ? `Last 90 days, ${FB.count_90d} ${FB.count_90d === 1 ? 'answer' : 'answers'}: ${FB.ratings.map((r) => `${r.icon} ${esc(r.label)} <b>${r.count}</b>`).join(' · ')}. Website customers are asked after ordering.`
    : 'No feedback yet. Website customers are asked after ordering.';
  const top = FB.choices?.length ? `<div class="mcard"><h3>What could be better (last 90 days)</h3><div class="chips">${FB.choices.map((c) => `<span class="pill">${esc(c.choice)} <b>${c.count}</b></span>`).join('')}</div></div>` : '';
  const rows = FB.feedback.map((f) => `<div class="mrow fbrow"><div>${face(f.rating)} · <b>${esc(f.order_id)}</b> · ${esc(f.customer_name || '')} · ${f.delivery_type === 'delivery' ? 'Delivery' : 'Pickup'}${f.total_cents != null ? ` · ${$c(f.total_cents)}` : ''}
      <span class="muted"> · ${esc(new Date(f.created_at).toLocaleString('en-CA', { timeZone: 'America/Regina', dateStyle: 'medium', timeStyle: 'short' }))}</span>
      ${f.choices.length ? `<div class="chips fbchoices">${f.choices.map((c) => `<span class="pill">${esc(c)}</span>`).join('')}</div>` : ''}
      ${f.comment ? `<p class="fbcomment">${esc(f.comment)}</p>` : ''}</div></div>`).join('');
  return head(sub) + top + `<div class="mcard">${rows || '<p class="muted">Nothing here yet.</p>'}</div>`;
}
