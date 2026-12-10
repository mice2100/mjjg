// Admin site: "Free Gift" section. Spend at least an amount on food and a dish is added free
// (owner, 2026-12). Rules: web/src/lib/gift.js (/js/gift.js); the server: worker/services/giftPromo.js.
// Saved with PUT /api/admin/gift-promo; read from GET /api/admin/menu (gift_promo) at start-up.
'use strict';

const GIFT_MAX = 5;
const ymdToday = () => ymdOf(reginaNow());
const giftDish = (id) => S.byId.get(Number(id));

// The form keeps its own copy (U.gp) until Save. Amounts are dollars as typed.
function gpCopy() {
  const g = S.gift || { on: false, from: '', to: '', tiers: [] };
  return { on: g.on, from: g.from || '', to: g.to || '', tiers: g.tiers.map((t) => ({ min: (t.min_cents / 100).toFixed(2), item_id: t.item_id, qty: String(t.qty || 1) })), err: '', busy: false };
}

// Typed values are read back before any change, so nothing typed is lost.
function readGp() {
  const g = U.gp;
  g.from = $('gp-from')?.value || '';
  g.to = $('gp-to')?.value || '';
  document.querySelectorAll('[data-gp-min]').forEach((el) => { g.tiers[Number(el.dataset.i)].min = el.value; });
  document.querySelectorAll('[data-gp-qty]').forEach((el) => { g.tiers[Number(el.dataset.i)].qty = el.value; });
  document.querySelectorAll('[data-gp-item]').forEach((el) => { g.tiers[Number(el.dataset.i)].item_id = Number(el.value) || null; });
}

function giftState(g) {
  if (!g?.on) return ['off', 'Off'];
  const today = ymdToday();
  if (g.from && today < g.from) return ['soon', `Starts ${g.from}`];
  if (g.to && today > g.to) return ['off', `Ended ${g.to}`];
  return ['on', g.to ? `On until ${g.to}` : 'On'];
}

function giftSection() {
  const g = (U.gp ||= gpCopy());
  const [cls, state] = giftState(S.gift);
  const dishes = (S.webMenu || []).map((i) => [i.id, `${i.code ? i.code + ' ' : ''}${shortName(i.name)} · ${$m(i.price)}`]);
  const rows = g.tiers.map((t, i) => `<div class="mrow gprow">
      <label class="gpmin"><span>Food of at least $</span><input class="input" inputmode="decimal" data-gp-min data-i="${i}" value="${esc(t.min)}" aria-label="Amount for level ${i + 1}"></label>
      <label class="gpqty"><span>gets</span><input class="input" inputmode="numeric" data-gp-qty data-i="${i}" value="${esc(t.qty)}" aria-label="How many for level ${i + 1}"></label>
      <label class="gpitem"><span>free</span><select class="input" data-gp-item data-i="${i}" aria-label="Free dish for level ${i + 1}">
        <option value="">Choose a dish</option>${dishes.map(([id, label]) => `<option value="${id}" ${id === t.item_id ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select></label>
      <button class="btn sm" data-act="gpDrop" data-i="${i}" aria-label="Remove level ${i + 1}">Remove</button></div>`).join('');
  return `<div class="sechead"><div><h2>Free Gift</h2><div class="muted">Spend at least this much on food and the dish is added to the order free (as many as the level gives); the customer chooses to take it.
      Website orders and POS pickup and delivery; not dine-in or Skip. Counted on the food before discounts, tax, delivery fee and tip. With more than one level, only the highest one reached gives its dish.</div></div>
      <span class="pill ${cls === 'on' ? 'ok' : cls === 'soon' ? 'warn' : ''}">${esc(state)}</span></div>
    <div class="mcard" style="max-width:760px">
      <div class="mrow hrow"><span><b>Promotion</b><br><span class="muted">Turn it off at any time; the levels are kept.</span></span>
        <button class="toggle ${g.on ? '' : 'off'}" data-act="gpOn" aria-pressed="${g.on}">${g.on ? 'On' : 'Off'}</button></div>
      <div class="gpdates"><div class="field"><label for="gp-from">First day <span class="muted">(empty = from now)</span></label><input id="gp-from" class="input" type="date" value="${esc(g.from)}"></div>
        <div class="field"><label for="gp-to">Last day <span class="muted">(empty = no end)</span></label><input id="gp-to" class="input" type="date" value="${esc(g.to)}"></div></div>
      <h3>Levels</h3>${rows || '<div class="empty">No levels yet. Add one.</div>'}
      ${g.tiers.length < GIFT_MAX ? '<button class="btn sm" data-act="gpAdd">Add level</button>' : ''}
      ${g.err ? `<div class="ferr" role="alert">${esc(g.err)}</div>` : ''}
      <div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn" data-act="gpReset">Undo changes</button>
        <button class="btn accent" data-act="gpSave" ${g.busy ? 'disabled' : ''}>Save</button></div>
    </div>`;
}

async function saveGift() {
  readGp();
  const g = U.gp;
  const tiers = g.tiers.map((t) => ({ min_cents: Math.round(Number(String(t.min).replace(/[$,\s]/g, '')) * 100), item_id: t.item_id, qty: Number(t.qty) }));
  if (tiers.some((t) => !(Number.isInteger(t.qty) && t.qty >= 1 && t.qty <= 10))) { g.err = 'Each level gives 1 to 10 of its dish.'; render(); return; }
  if (tiers.some((t) => !(t.min_cents > 0))) { g.err = 'Enter an amount for each level.'; render(); return; }
  if (tiers.some((t) => !giftDish(t.item_id))) { g.err = 'Choose a dish for each level.'; render(); return; }
  g.busy = true; g.err = ''; render();
  try {
    S.gift = (await api('PUT', '/api/admin/gift-promo', { on: g.on, from: g.from, to: g.to, tiers })).gift_promo;
    U.gp = null;
    toast('Saved. Tablets show it after a refresh; orders follow it at once.');
  } catch (e) {
    g.busy = false; g.err = e.message;
  }
  render();
}

const GIFT_ACTS = {
  gpOn: () => { readGp(); U.gp.on = !U.gp.on; render(); },
  gpAdd: () => { readGp(); if (U.gp.tiers.length < GIFT_MAX) U.gp.tiers.push({ min: '', item_id: null, qty: '1' }); render(); },
  gpDrop: ({ i }) => { readGp(); U.gp.tiers.splice(Number(i), 1); render(); },
  gpReset: () => { U.gp = null; render(); },
  gpSave: saveGift,
};
