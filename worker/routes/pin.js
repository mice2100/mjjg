// Store PIN sign-in for the POS and kitchen tablets (see auth/pin.js).
//   POST /api/pin/login   {pin}  → sets the jg_staff cookie (public: the PIN is the check, with lockouts)
//   POST /api/pin/logout         → clears it on this tablet
//   GET  /api/admin/pin           → {set, changed_at}             (admin site, Cloudflare Access)
//   PUT  /api/admin/pin   {pin}  → set or change the PIN; every tablet must enter the new one
//   POST /api/admin/pin/signout   → sign out every tablet, PIN unchanged

import { json, readJson } from '../lib/http.js';
import { clearPinCookie, pinLogin, pinStatus, setStaffPin, signOutAllTablets } from '../auth/pin.js';

export async function postPinLogin(request, env) {
  const body = await readJson(request);
  const cookie = await pinLogin(env, request.headers.get('CF-Connecting-IP'), String(body.pin ?? ''));
  return json({ success: true }, { headers: { 'Set-Cookie': cookie } });
}

export async function postPinLogout(request, env) {
  return json({ success: true }, { headers: { 'Set-Cookie': clearPinCookie(env) } });
}

export async function getPin(request, env) {
  return json({ success: true, ...(await pinStatus(env.DB)) });
}

export async function putPin(request, env) {
  const body = await readJson(request);
  await setStaffPin(env.DB, String(body.pin ?? ''));
  return json({ success: true, ...(await pinStatus(env.DB)) });
}

export async function postPinSignout(request, env) {
  await signOutAllTablets(env.DB);
  return json({ success: true });
}
