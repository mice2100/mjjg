// Staff authentication = Cloudflare Access (Zero Trust), one Access application per role:
//
//   role      pages        API              env var (the application's AUD tag)
//   kitchen   /staff/      /api/kitchen/*   ACCESS_AUD_KITCHEN
//   pos       /pos/        /api/pos/*       ACCESS_AUD_POS
//   admin     /jadmin/     /api/admin/*     ACCESS_AUD_ADMIN
//
// Who may use a role is decided in the Cloudflare dashboard (each application's policy), never
// in this repo. Access checks the sign-in at the edge; this function re-verifies the Access JWT
// and that it was issued for THIS role's application, so a kitchen sign-in can never call the
// admin API even if an Access policy is misconfigured. Fails closed.
//
// The POS and kitchen also accept the store PIN sign-in (auth/pin.js), so tablets need no email.
// Their Access applications can then be removed; the admin site always stays behind Access.

import { createRemoteJWKSet, jwtVerify } from 'jose';
import { HttpError, getCookie, isDev } from '../lib/http.js';
import { PIN_ROLES, checkPinCookie, hasPin } from './pin.js';

export const STAFF_ROLES = ['kitchen', 'pos', 'admin'];

let jwks = null;
let jwksTeam = null;

export async function requireStaff(request, env, role) {
  if (!STAFF_ROLES.includes(role)) throw new HttpError(500, 'Unknown staff role');
  if (PIN_ROLES.includes(role)) {
    const pin = await checkPinCookie(request, env);
    if (pin) return { email: 'store PIN', role, setCookie: pin.renew };
    // Local development skips sign-in until a PIN is set (then the PIN screen can be tried).
    if (isDev(env) && !(await hasPin(env.DB))) return { email: 'dev@localhost', role };
    if (isDev(env)) throw new HttpError(401, 'Staff sign-in required', { pin: true });
  } else if (isDev(env)) {
    return { email: 'dev@localhost', role };
  }

  const team = env.ACCESS_TEAM_DOMAIN; // e.g. 'jadegarden.cloudflareaccess.com'
  // POS and kitchen: an Access sign-in to the admin site also works (managers).
  const auds = [env[`ACCESS_AUD_${role.toUpperCase()}`], PIN_ROLES.includes(role) ? env.ACCESS_AUD_ADMIN : null].filter(Boolean);
  const pinRole = PIN_ROLES.includes(role);
  if (!team || !auds.length) throw new HttpError(pinRole ? 401 : 503, pinRole ? 'Staff sign-in required' : 'Staff access is not configured', pinRole ? { pin: true } : {});

  const token = request.headers.get('Cf-Access-Jwt-Assertion') || getCookie(request, 'CF_Authorization');
  if (!token) throw new HttpError(401, 'Staff sign-in required', pinRole ? { pin: true } : {});

  if (!jwks || jwksTeam !== team) {
    jwks = createRemoteJWKSet(new URL(`https://${team}/cdn-cgi/access/certs`));
    jwksTeam = team;
  }
  try {
    const { payload } = await jwtVerify(token, jwks, { issuer: `https://${team}`, audience: auds });
    return { email: payload.email, role };
  } catch {
    throw new HttpError(401, 'Staff sign-in required', pinRole ? { pin: true } : {});
  }
}
