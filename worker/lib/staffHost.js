// The staff pages stay on w2 (Cloudflare Access, printer and tablets are set up there), so the public
// domain only points there. Staff APIs on the public domain still check the PIN / Access token.
const PUBLIC_HOSTS = ['mjjadegarden.com', 'www.mjjadegarden.com'];
const STAFF_ORIGIN = 'https://w2.mjjadegarden.com';

export const STAFF_PAGE = /^\/(staff|pos|jadmin)\//; // also in "run_worker_first" (wrangler.jsonc)

/** Where a staff page on this host should go instead, or null to serve it here. */
export const staffRedirect = (url) => (PUBLIC_HOSTS.includes(url.hostname) ? STAFF_ORIGIN + url.pathname + url.search : null);
