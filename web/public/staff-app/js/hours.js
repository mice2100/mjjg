// Online ordering hours (admin site only): weekly hours, closed dates and orders per half hour.
// The server applies them to website orders (worker/services/storeHours.js). The POS time picker
// follows the same hours and closed dates (S.hours), but staff can always take an order.
'use strict';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

// POS: hours and closed dates for the time picker. Keeps the last known hours when offline.
async function loadHours() {
  try {
    const r = await fetch('/api/order-times', { cache: 'no-store' });
    if (r.ok) S.hours = (await r.json()).hours;
  } catch { /* keep what we have */ }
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
  const { weekly, closures, limit } = sh.settings, today = ymdNow();
  const closedToday = closures.find((c) => c.from <= today && today <= c.to);
  const week = WEEK_ORDER.map((d) => `<div class="mrow hrow"><span>${WEEKDAYS[d]}</span><b class="${weekly[d].open ? '' : 'h-closed'}">${weekly[d].open ? `${clockLabel(weekly[d].from)} – ${clockLabel(weekly[d].to)}` : 'Closed'}</b></div>`).join('');
  const busy = sh.today.map((t) => `<span class="hslot ${limit != null && t.orders >= limit ? 'full' : ''}">${esc(t.label)} <b>${t.orders}${limit != null ? ` / ${limit}` : ''}</b></span>`).join('');
  const day = !weekly[reginaNow().getUTCDay()].open ? '' : !closedToday ? '<button class="btn danger sm" data-act="hoursCloseToday">Close today</button>'
    : closedToday.from === closedToday.to ? '<button class="btn sm" data-act="hoursOpenToday">Reopen today</button>' : '';
  return `<div class="sechead"><div><h2>Online ordering hours</h2><div class="muted"><b class="${sh.open ? 'h-open' : 'h-closed'}">${sh.open ? 'The website is taking orders now.' : 'The website is not taking orders now.'}</b> ${esc(sh.message)}</div></div>
      <div class="row">${day}<button class="btn sm primary" data-act="hoursEdit">Edit hours and limit</button></div></div>
    <div class="hgrid"><div class="mcard"><h3>Weekly hours</h3>${week}</div>
      <div class="mcard"><h3>Closed dates</h3>${closures.map((c) => `<div class="mrow hrow"><span>${esc(closureLabel(c))}</span></div>`).join('') || '<p class="muted">None. Add holidays and other days off here.</p>'}</div>
      <div class="mcard"><h3>Orders per half hour: ${limit == null ? 'no limit' : limit}</h3>
        <p class="muted">When a half hour is full, website customers must choose a later time. Phone, counter and WordPress pickups and deliveries count too, but are never refused.</p>
        <div class="hslots">${busy || '<span class="muted">No pickup or delivery orders today yet.</span>'}</div></div></div>`;
}

function openHours() {
  U.he = { ...JSON.parse(JSON.stringify(S.sh.settings)), add: { from: '', to: '', note: '' }, err: '', busy: false };
  U.modal = 'hours';
  renderModal();
}

// Typed values live in the page until something redraws the sheet; copy them into U.he first.
function readHours() {
  const H = U.he;
  H.limit = $('h-limit').value.trim();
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
    <div class="field"><label for="h-limit">Orders per half hour (leave empty for no limit)</label><input id="h-limit" class="input" inputmode="numeric" maxlength="3" style="max-width:140px" value="${esc(H.limit ?? '')}"></div>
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
  if (H.limit !== '' && !/^[1-9]\d{0,2}$/.test(H.limit)) H.err = 'Orders per half hour must be a number from 1 to 200, or empty for no limit.';
  else if (H.weekly.some((d) => d.open && d.from >= d.to)) H.err = 'Each day must open before it closes.';
  if (H.err) { renderModal(); return; }
  H.busy = true;
  renderModal();
  try {
    await putHours({ weekly: H.weekly, closures: H.closures, limit: H.limit === '' ? null : Number(H.limit) });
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

// Keep the order counts on the admin page fresh.
if (ROLE === 'admin') setInterval(async () => { if (!document.hidden && S.loaded && !U.modal) { await loadStoreHours(); if (!U.modal) render(); } }, 60000);
