// Store PIN: the sign-in screen on the POS and kitchen tablets, and the PIN settings on the admin site.
// The server keeps a tablet signed in for 7 days, then asks for the PIN again (worker/auth/pin.js).
'use strict';

// ---------- sign-in screen (POS + kitchen) ----------
const PIN = { el: null, digits: '', busy: false, msg: '' };
const PIN_LEN = 4; // same as worker/auth/pin.js

function showPinScreen() {
  if (ROLE === 'admin' || PIN.el) return;
  const el = document.createElement('div');
  el.className = 'pinwrap';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', 'Enter the store PIN');
  document.body.appendChild(el);
  document.body.classList.add('pin-locked');
  PIN.el = el;
  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-pin]');
    if (b) pinKey(b.dataset.pin);
  });
  document.addEventListener('keydown', pinKeydown, true);
  drawPin();
}

function pinKeydown(e) {
  if (!PIN.el) return;
  if (/^\d$/.test(e.key)) pinKey(e.key);
  else if (e.key === 'Backspace') pinKey('del');
  else if (e.key === 'Enter') pinKey('ok');
  else return;
  e.preventDefault();
  e.stopPropagation();
}

function drawPin() {
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'del', '0', 'ok'];
  const label = { del: '⌫', ok: 'Enter' };
  const dots = Array.from({ length: PIN_LEN }, (_, i) => `<span class="pindot ${i < PIN.digits.length ? 'on' : ''}"></span>`).join('');
  PIN.el.innerHTML = `<div class="pinbox">
    <div class="pinbrand">Jade Garden <small>${esc(ROLE_TITLE[ROLE])}</small></div>
    <h2>Enter the store PIN</h2>
    <div class="pindots" aria-label="${PIN.digits.length} digits entered">${dots}</div>
    <div class="pinmsg" role="status">${esc(PIN.msg)}</div>
    <div class="pinpad">${keys.map((k) => `<button type="button" class="pinkey ${k === 'ok' ? 'ok' : ''}" data-pin="${k}" ${PIN.busy ? 'disabled' : ''} aria-label="${k === 'del' ? 'Delete' : label[k] || k}">${label[k] || k}</button>`).join('')}</div>
    <div class="muted pinhelp">Ask a manager for the PIN. This tablet stays signed in for 7 days.</div>
  </div>`;
}

async function pinKey(k) {
  if (PIN.busy) return;
  if (k === 'del') PIN.digits = PIN.digits.slice(0, -1);
  else if (k === 'ok') return pinSubmit();
  else if (PIN.digits.length < PIN_LEN) PIN.digits += k;
  PIN.msg = '';
  drawPin();
  if (PIN.digits.length === PIN_LEN) pinSubmit(); // the 4th digit signs in
}

async function pinSubmit() {
  if (PIN.digits.length < PIN_LEN) { PIN.msg = `The PIN has ${PIN_LEN} digits`; drawPin(); return; }
  PIN.busy = true; PIN.msg = 'Checking…'; drawPin();
  try {
    const res = await fetch('/api/pin/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
      body: JSON.stringify({ pin: PIN.digits }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok) { PIN.msg = 'Signed in'; drawPin(); location.reload(); return; }
    PIN.msg = data.error || `Could not sign in (${res.status})`;
  } catch {
    PIN.msg = 'No connection. Check the Wi-Fi and try again.';
  }
  PIN.busy = false; PIN.digits = ''; drawPin();
}

// ---------- admin site: set / change the PIN ----------
async function loadPinStatus() {
  if (ROLE !== 'admin') return;
  try { S.pin = await api('GET', '/api/admin/pin'); } catch { S.pin = null; }
}

function pinCard() {
  if (ROLE !== 'admin') return '';
  const st = S.pin;
  const when = st?.changed_at ? new Date(st.changed_at).toLocaleString('en-CA', { dateStyle: 'medium', timeStyle: 'short' }) : '';
  return `<div class="sechead"><div><h2>Store PIN</h2><div class="muted">${!st ? 'Could not load the PIN status.'
      : st.set ? `POS and kitchen tablets sign in with this PIN (no email). Last changed ${esc(when)}.` : 'No PIN yet. Set one so POS and kitchen tablets can sign in without email.'}</div></div>
      <div class="row">${st?.set ? '<button class="btn danger sm" data-act="pinSignout">Sign out all tablets</button>' : ''}
      <button class="btn sm primary" data-act="pinEdit">${st?.set ? 'Change PIN' : 'Set PIN'}</button></div></div>`;
}

// Who can open which site. People with email access are managed in Cloudflare (AGENTS.md §10), not here.
const accessNote = () => `<div class="mcard" style="max-width:760px"><h3>User access</h3>
    <div class="mrow hrow"><span>POS and kitchen tablets</span><b>Store PIN, asked once a week</b></div>
    <div class="mrow hrow"><span>This admin page</span><b>Manager email sign-in</b></div>
    <p class="muted">Manager emails are added or removed in Cloudflare Zero Trust, under Access groups.</p></div>`;

function pinModal() {
  const E = U.pinEdit;
  const body = `${E.err ? `<div class="callout">${esc(E.err)}</div>` : ''}
    <div class="field"><label for="pin-new">New PIN (4 digits)</label><input id="pin-new" class="input" type="password" inputmode="numeric" autocomplete="new-password" maxlength="4" pattern="[0-9]*"></div>
    <div class="field"><label for="pin-again">Type it again</label><input id="pin-again" class="input" type="password" inputmode="numeric" autocomplete="new-password" maxlength="4" pattern="[0-9]*"></div>
    <div class="muted">After a change, every POS and kitchen tablet asks for the new PIN once.</div>`;
  return sheet(S.pin?.set ? 'Change store PIN' : 'Set store PIN', 'POS and kitchen sign-in', body,
    `<button class="btn" data-act="close">Cancel</button><button class="btn accent" data-act="pinSave">Save PIN</button>`, true);
}

async function savePin() {
  const a = $('pin-new').value.trim(), b = $('pin-again').value.trim();
  const E = U.pinEdit;
  if (!/^\d{4}$/.test(a)) E.err = 'The PIN must be 4 digits.';
  else if (a !== b) E.err = 'The two PINs are not the same.';
  else {
    try {
      S.pin = await api('PUT', '/api/admin/pin', { pin: a });
      U.modal = null; U.pinEdit = null;
      toast('PIN saved. Tablets ask for it once.');
      renderModal(); render();
      return;
    } catch (e) { E.err = e.message; }
  }
  renderModal();
}

async function signoutTablets() {
  if (!confirm('Sign out every POS and kitchen tablet? They will ask for the PIN again.')) return;
  try { await api('POST', '/api/admin/pin/signout'); toast('All tablets signed out'); } catch (e) { toast(e.message); }
}
