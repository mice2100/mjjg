// Reservations tab on /pos/ (and /jadmin/) (owner, 2026-12): a month calendar, the chosen day's
// reservations beside it, and "Coming up" (from today to the end of next week). Staff add one by
// tapping a day: name, phone, date, time, number of people, special requests.
// API: /api/<role>/reservations (worker/routes/reservations.js).

const RV_FIRST = 10 * 60, RV_LAST = 21 * 60, RV_STEP = 15; // times offered in the form
const RV = { month: null, day: null, list: [], coming: [], range: '', loading: false, upcoming: false };

const rvYmd = (d) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
const rvDate = (ymd) => new Date(`${ymd}T00:00:00Z`);
const rvAdd = (ymd, n) => { const d = rvDate(ymd); d.setUTCDate(d.getUTCDate() + n); return rvYmd(d); };
const rvTime = (min) => { const h = Math.floor(min / 60), m = min % 60; return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
const rvDayLabel = (ymd, long) => rvDate(ymd).toLocaleDateString('en-CA', { timeZone: 'UTC', weekday: long ? 'long' : 'short', month: long ? 'long' : 'short', day: 'numeric' });
// In a day cell: time, people and name of up to RV_CELL reservations ("6:30", no AM / PM), then "+N more".
const RV_CELL = 2;
const rvShort = (min) => `${((Math.floor(min / 60) + 11) % 12) + 1}:${String(min % 60).padStart(2, '0')}`;
const rvPhone = (p) => (p && p.length === 10 ? `${p.slice(0, 3)}-${p.slice(3, 6)}-${p.slice(6)}` : p || '');
// The calendar shows whole weeks, Sunday first.
function rvGrid(month) {
  const first = rvDate(`${month}-01`);
  const start = rvAdd(`${month}-01`, -first.getUTCDay());
  const next = rvDate(`${month}-01`); next.setUTCMonth(next.getUTCMonth() + 1);
  const last = rvAdd(rvYmd(next), -1);
  const days = [];
  for (let d = start; d <= last || days.length % 7; d = rvAdd(d, 1)) days.push(d);
  return days;
}
// Coming up: today to the Saturday of next week.
const rvComingEnd = (today) => rvAdd(today, 13 - rvDate(today).getUTCDay());

async function rvLoad() {
  const today = todayKey();
  RV.month ||= today.slice(0, 7);
  RV.day ||= today;
  const grid = rvGrid(RV.month), from = grid[0], to = grid[grid.length - 1], end = rvComingEnd(today);
  RV.loading = true;
  try {
    const [m, c] = await Promise.all([
      api('GET', `${API}/reservations?from=${from}&to=${to}`),
      api('GET', `${API}/reservations?from=${today}&to=${end}`),
    ]);
    RV.list = m.reservations;
    RV.coming = c.reservations;
    RV.range = `${from}/${to}`;
  } catch (err) {
    toast(err.message);
  } finally {
    RV.loading = false;
    if (U.view === 'resv') render();
  }
}

function rvRow(r, withDay) {
  return `<button class="rvrow" data-act="rvEdit" data-id="${r.id}">
    <span class="rvtime">${withDay ? `<small>${esc(rvDayLabel(r.date))}</small>` : ''}${rvTime(r.time_min)}</span>
    <span class="rvwho"><b>${esc(r.name)}</b><span>${esc(rvPhone(r.phone))}</span>${r.notes ? `<em>${esc(r.notes)}</em>` : ''}</span>
    <span class="rvparty"><b>${r.party}</b><small>${r.party === 1 ? 'person' : 'people'}</small></span>
  </button>`;
}

function viewResv() {
  const today = todayKey();
  if (!RV.month) { rvLoad(); RV.month = today.slice(0, 7); RV.day = today; }
  const grid = rvGrid(RV.month);
  const byDay = new Map();
  for (const r of RV.list) (byDay.get(r.date) || byDay.set(r.date, []).get(r.date)).push(r);
  const monthName = rvDate(`${RV.month}-01`).toLocaleDateString('en-CA', { timeZone: 'UTC', month: 'long', year: 'numeric' });
  const cells = grid.map((d) => {
    const rs = byDay.get(d) || [], people = rs.reduce((n, r) => n + r.party, 0);
    const cls = [d.slice(0, 7) !== RV.month ? 'out' : '', d === today ? 'today' : '', d === RV.day && !RV.upcoming ? 'on' : '', d < today ? 'past' : ''].join(' ');
    return `<button class="rvday ${cls}" data-act="rvDay" data-d="${d}" aria-pressed="${d === RV.day}" aria-label="${esc(rvDayLabel(d, true))}${rs.length ? `, ${rs.length} reservations` : ''}">
      <span class="rvtop"><span class="n">${Number(d.slice(8))}</span>${rs.length > RV_CELL ? `<span class="rvmore">+${rs.length - RV_CELL} more</span>` : ''}</span>
      ${rs.length ? `<span class="rvitems">${rs.slice(0, RV_CELL).map((r) => `<span class="rvitem"><span><b>${rvShort(r.time_min)}</b> <i>${r.party} ppl</i></span><span class="nm">${esc(r.name)}</span></span>`).join('')}</span>` : ''}
    </button>`;
  }).join('');
  const dayList = (byDay.get(RV.day) || []);
  const side = RV.upcoming
    ? `<div class="rvhead"><div><div class="eyebrow">This week and next week</div><h2>Coming up</h2></div></div>
       <div class="rvlist">${RV.coming.length ? RV.coming.map((r) => rvRow(r, true)).join('') : '<div class="empty"><b>No reservations</b><span>Nothing booked until the end of next week.</span></div>'}</div>`
    : `<div class="rvhead"><div><div class="eyebrow">${RV.day === today ? 'Today' : RV.day < today ? 'Past day' : 'Reservations'}</div><h2>${esc(rvDayLabel(RV.day, true))}</h2></div>
         <button class="btn accent" data-act="rvNew" data-d="${RV.day}">+ Add reservation</button></div>
       <div class="rvlist">${dayList.length ? dayList.map((r) => rvRow(r)).join('') : `<div class="empty"><b>No reservations</b><span>Tap “Add reservation” to book this day.</span></div>`}</div>`;
  const comingN = RV.coming.length;
  return `<div class="rvsplit">
    <section class="panel rvcal" aria-label="Calendar">
      <div class="rvbar">
        <button class="btn sm" data-act="rvMonth" data-d="-1" aria-label="Previous month">‹</button>
        <h2>${esc(monthName)}</h2>
        <button class="btn sm" data-act="rvMonth" data-d="1" aria-label="Next month">›</button>
        <span style="flex:1"></span>
        <button class="btn sm" data-act="rvToday">Today</button>
        <button class="btn sm ${RV.upcoming ? 'accent' : ''}" data-act="rvComing" aria-pressed="${RV.upcoming}">Coming up${comingN ? ` <span class="badge">${comingN}</span>` : ''}</button>
      </div>
      <div class="rvweek">${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((w) => `<span>${w}</span>`).join('')}</div>
      <div class="rvgrid">${cells}</div>
      ${RV.loading && !RV.range ? '<div class="muted">Loading…</div>' : ''}
    </section>
    <aside class="panel rvside" aria-label="Reservations">${side}</aside>
  </div>`;
}

// ---------- the form ----------
function rvOpen(r, date) {
  U.re = r
    ? { id: r.id, name: r.name, phone: rvPhone(r.phone), date: r.date, time: String(r.time_min), party: r.party, notes: r.notes || '', tried: false, saving: false, confirmDel: false }
    : { id: null, name: '', phone: '', date: date || RV.day || todayKey(), time: '1080', party: 2, notes: '', tried: false, saving: false, confirmDel: false };
  U.modal = 'resv';
  renderModal();
}
function rvErrors() {
  const E = U.re, e = {};
  if (!E.name.trim()) e.name = 'Enter the name.';
  if (digitsOf(E.phone).length !== 10) e.phone = 'Enter a 10-digit phone number.';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(E.date)) e.date = 'Choose the date.';
  if (!(E.party >= 1)) e.party = 'Enter the number of people.';
  return e;
}
function resvModal() {
  const E = U.re, e = E.tried ? rvErrors() : {};
  const times = [];
  for (let m = RV_FIRST; m <= RV_LAST; m += RV_STEP) times.push(m);
  if (!times.includes(Number(E.time))) times.push(Number(E.time)), times.sort((a, b) => a - b);
  const err = (k) => (e[k] ? `<span class="ferr">${e[k]}</span>` : '');
  const inv = (k) => (e[k] ? 'aria-invalid="true"' : '');
  return sheet(E.id ? 'Edit reservation' : 'New reservation', E.date ? esc(rvDayLabel(E.date, true)) : 'Reservation',
    `<div class="field"><label for="rv-name">Name <span class="req">*</span></label><input id="rv-name" class="input" value="${esc(E.name)}" maxlength="60" autocomplete="off" data-input="rvName" ${inv('name')}>${err('name')}</div>
     <div class="field"><label for="rv-phone">Phone <span class="req">*</span></label><input id="rv-phone" class="input" type="tel" inputmode="tel" value="${esc(E.phone)}" maxlength="14" autocomplete="off" data-input="rvPhone" ${inv('phone')}>${err('phone')}</div>
     <div class="row rvfields">
       <div class="field"><label for="rv-date">Date <span class="req">*</span></label><input id="rv-date" class="input" type="date" value="${esc(E.date)}" data-input="rvDate" ${inv('date')}>${err('date')}</div>
       <div class="field"><label for="rv-time">Time <span class="req">*</span></label><select id="rv-time" class="input" data-input="rvTime">${times.map((m) => `<option value="${m}" ${String(m) === String(E.time) ? 'selected' : ''}>${rvTime(m)}</option>`).join('')}</select></div>
     </div>
     <div class="row"><b>Number of people <span class="req">*</span></b><div class="bigstep"><button type="button" data-act="rvParty" data-d="-1" aria-label="One less">−</button><span>${E.party}</span><button type="button" data-act="rvParty" data-d="1" aria-label="One more">+</button></div>
       <div class="chips">${[2, 4, 6, 8, 10, 12].map((n) => `<button type="button" class="chip ${E.party === n ? 'on' : ''}" data-act="rvPartySet" data-n="${n}">${n}</button>`).join('')}</div></div>${err('party')}
     <div class="field"><label for="rv-notes">Special requests <span class="muted">(optional)</span></label><textarea id="rv-notes" class="input" maxlength="300" data-input="rvNotes" placeholder="High chair, birthday, window table…">${esc(E.notes)}</textarea></div>`,
    (E.id ? (E.confirmDel
      ? '<span class="ferr">Delete this reservation?</span><button class="btn danger" data-act="rvDelete">Yes, delete</button><button class="btn" data-act="rvKeep">Keep</button><span style="flex:1"></span>'
      : '<button class="btn danger ghost" data-act="rvAskDelete">Delete</button><span style="flex:1"></span>') : '')
    + `<button class="btn" data-act="close">Cancel</button><button class="btn accent" data-act="rvSave" ${E.saving ? 'disabled' : ''}>${E.id ? 'Save' : 'Add reservation'}</button>`);
}
async function rvSave() {
  const E = U.re;
  E.tried = true;
  if (Object.keys(rvErrors()).length) { renderModal(); return; }
  E.saving = true; renderModal();
  const body = { name: E.name.trim(), phone: digitsOf(E.phone), date: E.date, time_min: Number(E.time), party: E.party, notes: E.notes.trim() };
  try {
    await api(E.id ? 'PUT' : 'POST', `${API}/reservations${E.id ? `/${E.id}` : ''}`, body);
    toast(E.id ? 'Reservation saved' : `Reservation added: ${body.name}, ${rvDayLabel(body.date)} ${rvTime(body.time_min)}`);
    RV.day = body.date; RV.month = body.date.slice(0, 7); RV.upcoming = false;
    closeModal();
    await rvLoad();
  } catch (err) {
    E.saving = false; renderModal(); toast(err.message);
  }
}
async function rvDelete() {
  const E = U.re;
  try {
    await api('DELETE', `${API}/reservations/${E.id}`);
    toast('Reservation deleted');
    closeModal();
    await rvLoad();
  } catch (err) { toast(err.message); }
}
const rvFind = (id) => [...RV.list, ...RV.coming].find((r) => r.id === Number(id));

const RESV_ACTS = {
  rvDay: ({ d }) => { RV.day = d; RV.upcoming = false; if (d.slice(0, 7) !== RV.month) { RV.month = d.slice(0, 7); rvLoad(); } render(); },
  rvMonth: ({ d }) => { const x = rvDate(`${RV.month}-01`); x.setUTCMonth(x.getUTCMonth() + Number(d)); RV.month = rvYmd(x).slice(0, 7); render(); rvLoad(); },
  rvToday: () => { const t = todayKey(); RV.month = t.slice(0, 7); RV.day = t; RV.upcoming = false; render(); rvLoad(); },
  rvComing: () => { RV.upcoming = !RV.upcoming; render(); rvLoad(); },
  rvNew: ({ d }) => rvOpen(null, d),
  rvEdit: ({ id }) => { const r = rvFind(id); if (r) rvOpen(r); },
  rvParty: ({ d }) => { U.re.party = Math.min(200, Math.max(1, U.re.party + Number(d))); renderModal(); },
  rvPartySet: ({ n }) => { U.re.party = Number(n); renderModal(); },
  rvSave: () => rvSave(),
  rvAskDelete: () => { U.re.confirmDel = true; renderModal(); },
  rvKeep: () => { U.re.confirmDel = false; renderModal(); },
  rvDelete: () => rvDelete(),
};
const RESV_INPUT = {
  rvName: (v) => { U.re.name = v; },
  rvPhone: (v, el) => { const f = formatPhone(digitsOf(v).slice(0, 10)); U.re.phone = f; if (el.value !== f) el.value = f; },
  rvDate: (v) => { U.re.date = v; renderModal(); },
  rvTime: (v) => { U.re.time = v; },
  rvNotes: (v) => { U.re.notes = v; },
};
