// Direct printing on the receipt printer (worker/services/printer.js): the printer fetches its slips
// from the server by itself. POS and kitchen: the red bar when slips are stuck, and the Print menu.
// Admin site: the "Receipt Printer" section.
'use strict';

const printerReady = () => Boolean(S.printer?.on && S.printer.online);

// Shown under the header on the POS and kitchen. Nothing when no printer is connected.
function printerBar() {
  const p = S.printer;
  if (!p?.on || ROLE === 'admin') return '';
  const n = p.waiting ? ` · ${p.waiting} slip${p.waiting > 1 ? 's' : ''} waiting` : '';
  if (!p.online && p.seen_at) return `<b>Printer not connected</b>${n}. Check its power and network cable.`;
  return p.problem ? `<b>Printer: ${esc(p.problem)}</b>${n}. It prints by itself once fixed.` : '';
}

async function printDirect(id, copy) {
  try {
    S.printer = (await api('POST', `${API}/print`, { order_id: id, copy })).printer;
    toast(printerReady() ? 'Sent to the printer' : 'Printer not connected. It prints once the printer is back.');
  } catch (e) {
    toast('Not printed: ' + e.message);
  }
}

// ---------- admin site ----------
async function loadPrinter() {
  if (ROLE !== 'admin') return;
  try { S.printer = (await api('GET', '/api/admin/printer')).printer; } catch { S.printer = null; }
}

function printerSection() {
  const p = S.printer;
  if (!p) return '<div class="sechead"><div><h2>Receipt Printer</h2><div class="muted">Could not load the printer status.</div></div></div>';
  const state = !p.on ? 'Not set up' : p.online ? (p.problem || 'Connected') : p.seen_at ? `Not connected since ${fmtDate(p.seen_at)} ${fmtTime(p.seen_at)}` : 'Waiting for the printer to call in';
  const sw = (k, label, sub) => `<label class="mrow hrow"><span><b>${label}</b><br><span class="muted">${sub}</span></span><input type="checkbox" class="pr-sw" data-printer="${k}" ${p[k] ? 'checked' : ''}></label>`;
  return `<div class="sechead"><div><h2>Receipt Printer</h2><div class="muted">${p.kind === 'epson' ? 'Epson TM-T88VI' : p.kind === 'star' ? 'Star TSP143III (CloudPRNT)' : 'Star TSP143III or Epson TM-T88VI'}. Orders print by themselves, from any tablet.</div></div>
      <div class="row">${p.on ? '<button class="btn sm" data-act="printerTest">Print a test</button>' : ''}<button class="btn sm ${p.on ? '' : 'primary'}" data-act="printerAddress">${p.on ? 'New printer address' : 'Get printer address'}</button></div></div>
    <div class="mcard" style="max-width:760px">
      <div class="mrow hrow"><span>Status</span><b>${esc(state)}</b></div>
      ${p.on ? `<div class="mrow hrow"><span>Slips waiting</span><b>${p.waiting}</b></div>` : ''}
      ${U.printerUrl ? `<div class="callout" style="display:block"><b>Printer address</b> (shown only now; keep it private)<br><code style="word-break:break-all;user-select:all">${esc(U.printerUrl)}</code><br><button class="btn sm" data-act="printerCopy" style="margin-top:8px">Copy</button>
        <p class="muted" style="margin:10px 0 0"><b>Star:</b> open the printer's IP address in a browser on the restaurant Wi-Fi, sign in, go to CloudPRNT, turn it on, paste this address as the Server URL, polling 5 seconds, then Save and restart the printer.</p></div>` : ''}
    </div>
    ${p.on ? `<div class="mcard" style="max-width:760px"><h3>Print automatically</h3>
      ${sw('auto_tickets', 'Kitchen ticket', 'No dish prices. Pickup and delivery end with the total. Changes sent later are not printed.')}
      ${sw('auto_customer', 'Customer receipt', 'For every order, dine-in too.')}
      <p class="muted">Both print when the POS sends an order to the kitchen, or when someone taps Received on an online order. The merchant receipt prints when staff tap Print.</p></div>
      <button class="btn danger sm" data-act="printerOff">Disconnect printer</button>` : ''}`;
}

const printerDo = async (method, path, body, done) => {
  try {
    const data = await api(method, '/api/admin/printer' + path, body);
    S.printer = data.printer;
    U.printerUrl = data.address || (method === 'DELETE' ? null : U.printerUrl);
    if (done) toast(done);
  } catch (e) { toast('Not done: ' + e.message); }
  render();
};
function newPrinterAddress() {
  if (S.printer?.on && !confirm('Make a new address? The printer stops printing until it is given the new one.')) return;
  printerDo('POST', '/address', {});
}
function printerOff() {
  if (confirm('Disconnect the printer? Nothing prints by itself until it is set up again.')) printerDo('DELETE', '', undefined, 'Printer disconnected');
}
async function copyPrinterUrl() {
  try { await navigator.clipboard.writeText(U.printerUrl); toast('Copied'); } catch { toast('Select the address and copy it.'); }
}
document.addEventListener('change', (e) => {
  const k = e.target.dataset?.printer;
  if (k) printerDo('PUT', '', { [k]: e.target.checked }, 'Saved');
});
if (ROLE === 'admin') setInterval(async () => {
  if (document.hidden || !S.loaded || U.modal || location.hash !== '#printer') return;
  await loadPrinter();
  render();
}, 10000);
