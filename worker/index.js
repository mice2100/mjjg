// Jade Garden Worker entry point.
//   fetch     -> /api/* routes below (everything else is served from web/dist by the assets layer)
//   scheduled -> expire abandoned Clover checkouts, customer backfill, WooCommerce order sync (cron in wrangler.jsonc)

import { HttpError, errorResponse } from './lib/http.js';
import { requireStaff } from './auth/staff.js';
import { STAFF_PAGE, staffRedirect } from './lib/staffHost.js';
import * as pub from './routes/public.js';
import * as account from './routes/account.js';
import * as staff from './routes/staff.js';
import * as pin from './routes/pin.js';
import * as paperMenu from './routes/paperMenu.js';
import * as printer from './routes/printer.js';
import * as storeHours from './routes/storeHours.js';
import * as reservations from './routes/reservations.js';
import * as feedback from './routes/feedback.js';
import { postCloverWebhook, postWooWebhook } from './routes/webhooks.js';
import { syncWooOrders } from './services/woocommerce.js';
import { expireAbandonedCheckouts, reconcileCloverPayments } from './services/orders.js';
import { backfillCustomers } from './services/customers.js';

// [method, path, handler, roles] → one route per role: /api/<role>/<path>, checked against that role's Access app.
function staffRoutes(list) {
  return list.flatMap(([method, path, handler, roles]) => roles.map((role) => [method, `/api/${role}/${path}`, handler, { staff: role }]));
}

// [method, URLPattern pathname, handler, options]
const ROUTES = [
  ['GET', '/api/config', pub.getConfig],
  ['GET', '/api/menu', pub.getMenuRoute],
  ['GET', '/api/availability', pub.getAvailability],
  ['GET', '/api/options', pub.getOptions],
  ['GET', '/api/order-times', storeHours.getOrderTimes],
  ['GET', '/api/set-dinners', pub.getSetDinners],
  ['GET', '/api/streets', pub.getStreets],
  ['POST', '/api/quote', pub.postQuote],
  ['POST', '/api/orders', pub.postOrder],
  ['GET', '/api/orders/:id/status', pub.getOrderStatus],
  ['POST', '/api/orders/:id/feedback', feedback.postFeedback], // the customer's own order (public token)
  ['GET', '/api/paper-menu', paperMenu.getPaperMenu],
  ['GET', '/api/paper-menu/:set/:i.jpg', paperMenu.getPaperMenuPage],

  ['POST', '/api/auth/logout', account.postSignOut], // must precede /api/auth/:provider
  ['POST', '/api/auth/:provider', account.postSignIn],
  ['GET', '/api/me', account.getMe],
  ['PATCH', '/api/me', account.patchMe],

  // Store PIN sign-in for the POS and kitchen tablets (auth/pin.js); the PIN itself is set on the admin site.
  ['POST', '/api/pin/login', pin.postPinLogin],
  ['POST', '/api/pin/logout', pin.postPinLogout],
  ['GET', '/api/admin/pin', pin.getPin, { staff: 'admin' }],
  ['PUT', '/api/admin/pin', pin.putPin, { staff: 'admin' }],
  ['POST', '/api/admin/pin/signout', pin.postPinSignout, { staff: 'admin' }],
  // Opening hours, closed dates, orders per half hour (services/storeHours.js).
  ['GET', '/api/admin/store-hours', storeHours.getStoreHoursRoute, { staff: 'admin' }],
  ['PUT', '/api/admin/store-hours', storeHours.putStoreHours, { staff: 'admin' }],
  ['PUT', '/api/pos/web-wait', storeHours.putWebWait, { staff: 'pos' }], // only the website wait (owner, 2026-12)
  ['PUT', '/api/admin/gift-promo', staff.putGiftPromo, { staff: 'admin' }], // free gift promotion; read with GET /api/admin/menu
  // Paper menu (printed menu as page images) shown at /menu/ (routes/paperMenu.js).
  ['PUT', '/api/admin/paper-menu/:set/:i', paperMenu.putPaperMenuPage, { staff: 'admin' }],
  ['POST', '/api/admin/paper-menu/publish', paperMenu.publishPaperMenu, { staff: 'admin' }],
  ['DELETE', '/api/admin/paper-menu', paperMenu.deletePaperMenu, { staff: 'admin' }],

  // Receipt printer: it polls its secret address itself (services/printer.js); set up on the admin site.
  ['POST', '/api/print/:token', printer.postPrinter],
  ['GET', '/api/print/:token', printer.getPrinterJob], // Star CloudPRNT
  ['DELETE', '/api/print/:token', printer.deletePrinterJob],
  ['GET', '/api/admin/printer', printer.getPrinter, { staff: 'admin' }],
  ['PUT', '/api/admin/printer', printer.putPrinter, { staff: 'admin' }],
  ['DELETE', '/api/admin/printer', printer.deletePrinter, { staff: 'admin' }],
  ['POST', '/api/admin/printer/address', printer.postPrinterAddress, { staff: 'admin' }],
  ['POST', '/api/admin/printer/test', printer.postPrinterTest, { staff: 'admin' }],

  // Staff API: one Cloudflare Access application per role (worker/auth/staff.js).
  //   kitchen  /staff/   → /api/kitchen/*     pos  /pos/  → /api/pos/*     admin  /jadmin/ → /api/admin/*
  ...staffRoutes([
    ['GET', 'orders', staff.getOrders, ['kitchen', 'pos', 'admin']], // orders + kitchen tickets + sold out
    ['GET', 'orders/day', staff.getOrdersDay, ['kitchen', 'pos', 'admin']], // Register calendar: one day's orders
    ['POST', 'orders', staff.postOrder, ['pos']],
    ['PUT', 'orders/:id', staff.putOrder, ['pos']],
    ['PATCH', 'orders/:id', staff.patchOrder, ['kitchen', 'pos', 'admin']], // status, or {received:true}
    ['DELETE', 'orders/:id', staff.removeOrder, ['admin']], // for good (services/deleteOrder.js)
    ['POST', 'orders/:id/payments', staff.postPayment, ['pos', 'admin']],
    ['PATCH', 'tickets/:id', staff.patchTicket, ['kitchen']],
    ['POST', 'print', printer.postPrint, ['kitchen', 'pos', 'admin']], // {order_id, copy} on the receipt printer
    ['GET', 'customers/lookup', staff.getCustomerLookup, ['pos']],
    ['GET', 'menu', staff.getMenuSettings, ['kitchen', 'pos', 'admin']], // option groups + sold out
    ['PUT', 'menu/:id/availability', staff.putAvailability, ['kitchen', 'pos', 'admin']],
    ['PUT', 'options/:id', staff.putOptionGroup, ['admin']],
    ['DELETE', 'options/:id', staff.removeOptionGroup, ['admin']],
    ['GET', 'combos', staff.getCombos, ['kitchen', 'pos', 'admin']],
    ['PUT', 'combos/:id', staff.putCombo, ['admin']],
    ['GET', 'reservations', reservations.getReservations, ['pos', 'admin']], // table reservations (owner, 2026-12)
    ['POST', 'reservations', reservations.postReservation, ['pos', 'admin']],
    ['PUT', 'reservations/:id', reservations.putReservation, ['pos', 'admin']],
    ['DELETE', 'reservations/:id', reservations.removeReservation, ['pos', 'admin']],
    ['GET', 'feedback', feedback.getFeedback, ['admin']], // customer feedback (owner, 2026-12-11)
  ]),

  ['POST', '/api/webhooks/woocommerce', postWooWebhook],
  ['POST', '/api/webhooks/clover', postCloverWebhook],
].map(([method, path, handler, opts = {}]) => ({ method, pattern: new URLPattern({ pathname: path }), handler, opts }));

export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);
      if (STAFF_PAGE.test(url.pathname)) {
        // wrangler dev reports the first route (mjjadegarden.com) as its host, so production only.
        const to = env.ENVIRONMENT === 'production' ? staffRedirect(url) : null;
        return to ? Response.redirect(to, 302) : env.ASSETS.fetch(request);
      }
      let pathMatched = false;
      for (const route of ROUTES) {
        const match = route.pattern.exec(url);
        if (!match) continue;
        pathMatched = true;
        if (route.method !== request.method) continue;
        const staffUser = route.opts.staff ? await requireStaff(request, env, route.opts.staff) : null;
        const res = await route.handler(request, env, match.pathname.groups, staffUser);
        if (staffUser?.setCookie) res.headers.append('Set-Cookie', staffUser.setCookie); // PIN sign-in renewed
        return res;
      }
      throw new HttpError(pathMatched ? 405 : 404, pathMatched ? 'Method not allowed' : 'Not found');
    } catch (err) {
      return errorResponse(err);
    }
  },

  async scheduled(controller, env, ctx) {
    // Ask Clover about unpaid orders first, so a lost webhook never gets a paid order expired.
    ctx.waitUntil(
      reconcileCloverPayments(env)
        .catch((err) => console.error('Clover payment check failed:', err.message))
        .then((paid) => paid?.length && console.log('Paid via Clover check:', paid.map((o) => o.id).join(', ')))
        .then(() => expireAbandonedCheckouts(env.DB))
        .then((n) => n && console.log('Expired unpaid checkouts:', n))
        .catch((err) => console.error('Checkout expiry failed:', err.message))
    );
    // Links older orders to customers until it reports done (then one cheap read per run).
    ctx.waitUntil(
      backfillCustomers(env.DB)
        .then((r) => r.processed && console.log('Customer backfill:', JSON.stringify(r)))
        .catch((err) => console.error('Customer backfill failed:', err.message))
    );
    ctx.waitUntil(
      syncWooOrders(env)
        .then((r) => r.imported && console.log('WooCommerce sync:', JSON.stringify(r)))
        .catch((err) => console.error('WooCommerce sync failed:', err.message))
    );
  },
};
