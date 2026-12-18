# AGENTS.md — Jade Garden (mjjadegarden.com)

> Read this file first. It is the contract for every AI agent and engineer working in this repo.
> If you change architecture, rules or conventions, update this file in the same commit.

---

## 1. What this project is

**Client:** Jade Garden Restaurant, 471 Main St N, Moose Jaw, SK S6H 0W5 · (306) 694-5566 · family-owned since 2019.
**Goal:** replace the slow WordPress/WooCommerce site with one fast Cloudflare stack that serves:

| Area | URL | Users | Status |
|---|---|---|---|
| Customer website + online ordering | `/`, `/order/`, `/gallery/`, `/privacy/` | Public | Built with the restaurant's own photos; needs owner review and auth/Turnstile keys |
| Phone & counter orders, dine-in tables, register & payments (POS) | `/pos/` | POS staff + admins (Cloudflare Access) | Rebuilt 2026-11 on the owner's template design; tested locally, not deployed yet |
| Kitchen display (tickets, online orders, ringtone + Received) | `/staff/` | Kitchen staff + admins (Cloudflare Access) | Rebuilt 2026-11; tested locally, not deployed yet |
| Administration (item options, sold out, combo contents) | `/jadmin/` | Admins only (Cloudflare Access) | Rebuilt 2026-11. Old `/staff/pos/` and `/staff/kitchen/` redirect |
| Order API, customer accounts, coupons | `/api/*` | Website + staff app | Working, unit + e2e tested locally |
| WooCommerce → D1 order import | cron (webhook optional) | Background | Working; all 1042 historic orders imported 2026-11-19; delete after cutover |

**Current phase:** live. Since 2026-12-12 `mjjadegarden.com` and `www` are this Worker, staff use `w2.mjjadegarden.com`, and WordPress takes no orders (its import is off; its 1064 orders are in D1). Still to do: cancel Hostinger and remove the WooCommerce code (§11).

---

## 2. Hard rules (MUST)

1. **All user-facing text is English.** The customer website (`web/src/**`) and the staff/kitchen app (`web/public/staff/`) must be in English only, including labels, buttons, errors, alerts, placeholders, `title` attributes, API error messages (`worker/**`), and seed data descriptions. The owner and developers talk in Chinese. **Never copy Chinese from a conversation into the product.** One exception, asked for by the owner (2026-12): the Chinese dish names in `data/zh-names.json` and the POS categories 中文菜单 and 仅限预定 (pre-order only), shown only on staff screens and the kitchen slip, never on the website or receipts. Code comments and docs should be English too.
2. **The server decides prices.** Clients send only `{id, qty}` items, a delivery type and a coupon code. Totals come from `worker/services/pricing.js`. Never trust a price, discount or total from a request body. One exception, staff only: a POS line with `custom: 'dish' | 'drink'` is not on the menu and carries its own name and price (`customItem` in `worker/services/staffOrders.js`).
3. **Money is integer cents** in D1 and in the Worker (`*_cents`). Convert to dollars only for display (`toStaffOrder`, the website).
4. **No secrets in git.** Use `wrangler secret put` (prod) and `.dev.vars` (local). `.env` is only for `tools/*.py`. A WooCommerce key was committed in the past and **must be rotated** (see §12).
5. **Menu item `id`s in `data/menu.json` are permanent.** Carts, coupons (`free_item_id`) and `FEATURED_ITEM_IDS` reference them. Add new dishes with new ids. Never renumber. Retire a dish by removing it (old orders keep their own copy of name and price).
6. **Schema changes = a new file in `migrations/`** (`0002_….sql`). Never edit an applied migration. Never create or alter tables at runtime.
7. **Staff-only endpoints are split by role**: `/api/kitchen/*` (page `/staff/`), `/api/pos/*` (page `/pos/`) and `/api/admin/*` (page `/jadmin/`). Each is registered with `{ staff: '<role>' }` in `worker/index.js` and protected by its **own Cloudflare Access application** plus JWT verification against that role's AUD (`worker/auth/staff.js`), which fails closed. Who may use a role is set in the Cloudflare dashboard (§10), never in the repo. A new staff endpoint must pick exactly one role.
8. **Escape customer text in the staff app.** It renders with `innerHTML`. In `web/public/staff-app/js/*`, every server string goes through `esc()` where it is rendered; events use `data-act` / `data-input` delegation, so there are no inline `onclick` handlers.
9. **Times:** store UTC ISO strings. Business logic (coupon days and hours, display) uses `America/Regina` (Saskatchewan, CST all year, no DST). Helpers are in `worker/lib/util.js`.
10. **Keep the site launchable without promotions.** Every promotion slot must render nothing when it is empty (see §7).
11. **Photos: publish only the restaurant's own images, as WebP.** Never publish stock photos, images copied from other sites, AI-generated food art, or photos showing identifiable customers (that needs their consent). Use one large and one `-sm` size (see §4a).

---

## 3. Architecture

```
                 Browser (customers)            iPad / kitchen screen (staff)
                         │                                  │
                         ▼                                  ▼
        ┌──────────────────────── Cloudflare (one Worker: "jadegarden") ───────────────────────┐
        │  Static assets (web/dist, built by Astro)     Access: /staff /pos /jadmin and      │
        │    /  /order/  /privacy/  /staff/ /pos/ /jadmin/  /api/{kitchen,pos,admin}/*         │
        │                                                                                      │
        │  worker/index.js  fetch()  → /api/*  (run_worker_first)                              │
        │      public:  config, menu, streets, quote, orders, auth/*, me                       │
        │      staff:   staff/orders (list, create, status)                                    │
        │      hooks:   webhooks/woocommerce, webhooks/clover (HMAC-signed)                    │
        │  worker/index.js  scheduled()  every minute → expire unpaid checkouts;               │
        │                                 WooCommerce REST → D1 (safety net)                   │
        └───────────────────────────────────────┬──────────────────────────────────────────────┘
                                                ▼
        Clover Hosted Checkout ◄──── web orders pay on Clover's page; its webhook marks them paid
                                   Cloudflare D1 (jadegarden-db)
                 customers · customer_identities · orders · counters · coupons · coupon_redemptions · sync_state
```

**Why this shape (decision log):**
- **One Worker instead of Pages + Functions.** Workers support static assets, cron triggers and webhooks in a single deployable. WooCommerce syncing became a background job (cron + webhook), so the **kitchen screen only reads D1** and never calls WooCommerce. Before this change, every kitchen poll from every screen hit WooCommerce, and nothing synced while no screen was open.
- **Astro (static output) for the customer site.** Pages are pre-rendered (fast, SEO-friendly, the full menu is indexable). Components and a typed content collection make promotions safe for agents to edit. There is no SSR adapter and no client framework; small vanilla scripts handle the cart and sign-in.
- **Shared code between the site and the staff app** lives in `web/src/lib/` as dependency-free ES modules. The site imports it normally; the staff app loads it with `import('/js/…')` through a tiny endpoint in `src/pages/js/`. Change search behaviour only in `src/lib/search.js`; both apps follow. Do not paste copies into `staff/index.html`.
- **Tablets** (owner, 2026-12): the top bar has **Full screen** (Fullscreen API, until a reload), and each screen can be installed from Chrome (menu → Add to home screen → Install) as an app that always opens full screen (`staff-app/<role>.webmanifest`, icons in `staff-app/icons/`). Register: an open order takes half the screen in large type, without set-dinner contents, and the Order screen's menu tiles show set dinners by name and price only (owner, 2026-12; the line's options window, the kitchen display and the merchant receipt keep the contents), and order lines show the kitchen short names (`dishShort` in core.js; printed customer receipts keep full names).
- **The staff app is vanilla HTML/CSS/JS with no build step** (`web/public/staff/index.html`, served at `/staff/`, `/pos/` and `/jadmin/`; code in `web/public/staff-app/`: `staff.css`, `js/*.js`), copied as-is by Astro. It was rebuilt in 2026-11 on the owner's template design (brand green) and merged with mice2100's split into three Access-protected sites: the path sets `ROLE` (`core.js`), which picks the API (`/api/<role>/*`) and the tabs: `/pos/` Order · Register · Reservations · Menu (three parts, one at a time: Menu Availability with one category at a time and a Sold out list, Combo Contents, Item Options; `MENU_PARTS` in `menu.js`, owner 2026-12), `/staff/` Kitchen · Register · Menu, `/jadmin/` Orders · Reservations · Settings: Orders is the Register view for managers (no ringtone, no new orders or payments; cancel, complete, reopen, print, and **Delete** for good, owner 2026-12), Settings shows one section at a time from a side menu (`SECTIONS` in `menu.js`, remembered in the URL hash, which opens Settings; option and combo editing only work there). The scripts share one global scope and load in order: `core.js` (state, API, polling, sound, money mirror) → `keyboard.js` (on-screen keyboard: on touch screens every text field gets `inputmode="none"` so the tablet keyboard stays hidden, and a docked keyboard / number pad types into it; the header "Keyboard" button switches back to the tablet keyboard, remembered per device) → `order.js` (order screen + item picker) → `start.js` (phone keypad, customer lookup, address autocomplete, seat picker) → `register.js` (open orders, floor plan, payments, receipts) → `print.js` (thermal receipt, 80 / 58 mm, printed through a hidden frame) → `printer.js` (direct printing on the receipt printer, its admin section) → `kitchen.js` → `menu.js` → `main.js` (render + event wiring). Pickup / delivery time slots come from `web/src/lib/slots.js` (published at `/js/slots.js`).
- **Online payment = Clover Hosted Checkout.** The customer pays on Clover's page, so card data never touches our code (no PCI scope). The whole order goes to Clover as one line item for the exact server total, and Clover's own tip screen stays off. An order becomes paid only on Clover's word: the signed webhook, or, if that is lost, Clover's own payments API (`reconcileCloverPayments`, matched by the line item name `Jade Garden order <id>` and the exact total). The browser never asserts payment; its status polls and the cron just trigger that server-side check.
- **D1 holds two promotion primitives: coupons and the free gift** (§7 C, a setting in `sync_state`, no table). There are no flash-sale, weekly-special or loyalty tables until a real campaign needs them.

---

## 4. Repository map

```
AGENTS.md                 ← this file (CLAUDE.md just imports it)
README.md                 ← quick start
TODO.md                   ← detailed plans for larger backlog items (email)
wrangler.jsonc            ← Worker config: assets, D1 binding, cron, public vars
package.json              ← scripts (build, dev, db:*, test, deploy)
.dev.vars.example         ← local secrets template (copy to .dev.vars)
.deploy.env.example       ← Cloudflare API token + account id for scripts/deploy.sh (copy to .deploy.env)
.prod.vars.example        ← production secrets template (copy to .prod.vars)
scripts/printer-setup.sh  ← points the Epson receipt printer at the website (§9); run inside the restaurant's network (the Star is set on its own web page)
scripts/deploy.sh         ← production deploy: setup | deploy | status | rollback (see §10)
.env.example              ← only for tools/*.py
data/
  menu.json               ← SINGLE source of dishes, prices and photo paths (website build, /api/menu, server pricing)
  pos-menu.json           ← dine-in menu, pre-order dishes, hot drinks, alcohol: POS ONLY (ids from 201; `GET /api/<role>/menu` → `pos_menu`). Never on the website: website pricing uses `getMenuItem`, staff code `getPosItem`. `liquor: true` = own tax, `dine_in: true` = dine-in orders only
  zh-names.json           ← the POS category 中文菜单 (after Traditional): `[{id, name}]` in the order of the paper menu "Traditional Chinese Dishes". There and in 仅限预定 the Chinese name is the title and the English one is below; the other categories have no Chinese. A line ordered there has `zh: true` and shows both on the order, the kitchen display and the kitchen slip (Chinese large, English small below); receipts are English. `zh-bitmaps.json` = the names drawn for the printer (no Chinese font in it): run `python3 tools/make_zh_names.py` after a change
  moose_jaw_streets.json  ← street list for POS address autocomplete (/api/streets)
  moose_jaw_hotels.json   ← hotels/motels/B&Bs (name + street address) for the POS address picker (/api/streets → hotels); owner to confirm
  moose_jaw_apartment_buildings.json ← apartment/condo/seniors buildings (name, address, optional `also` addresses): suggested by name or address on the POS and order page, and always charged the apartment delivery fee
  moose_jaw_area_places.json ← towns and 15 Wing outside the city limits with their distance from the restaurant: out-of-town delivery fee (§9)
migrations/               ← D1 schema: 0001_init.sql, 0002_payments.sql, 0003_combos.sql, 0004_customer_addresses.sql, 0005_pos_dinein_payments_options.sql, 0006_dinner_choice_option.sql (see §6)
seed/dev.sql              ← local-only sample coupons
worker/
  index.js                ← router + cron entry
  lib/        http.js (json, errors, readJson), util.js (tax, fees, phone/email, time zone), menu.js
  auth/       staff.js (Cloudflare Access JWT), session.js (customer cookie), providers.js (Google/Apple/Facebook)
  services/   pricing.js (+ tips, pricing.test.js), coupons.js (+ coupons.test.js), orders.js, customers.js,
              clover.js (+ clover.test.js), combos.js (+ combos.test.js), woocommerce.js
  routes/     public.js, account.js, staff.js, webhooks.js
web/                      ← Astro project (npm run build → web/dist)
  astro.config.mjs
  public/staff/index.html ← staff app page; the same file is served at /staff/ (kitchen), /pos/ and /jadmin/, and the path picks the role (ROLE in js/core.js)
  public/staff-app/       ← its code, styles and ringtone (outside the Access apps; no data): staff.css, js/*.js (see §3), ringtone.mp3 (git-ignored, deployed from the owner's machine)
  src/pages/pos/, src/pages/jadmin/ ← republish that same page at /pos/ and /jadmin/
  public/_redirects       ← old URLs (/pos.html, /kitchen.html, /website/*) → new ones (`/menu/`, the old WordPress menu page, is now the paper menu)
  public/images/menu/     ← <menuId>.webp (1200px) + <menuId>-sm.webp (480px) dish photos
  public/images/site/     ← <slug>.webp (1800px) + <slug>-sm.webp (640px) hero, story, gallery photos
  public/_headers, robots.txt, favicon.svg
  src/data/site.js        ← restaurant facts (address, phone, hours), FEATURED_ITEM_IDS, GALLERY/PHOTO
  src/data/gallery.json   ← generated photo list (src, thumb, size, group, English alt text)
  src/content.config.js   ← promotions collection schema
  src/content/promotions/ ← one .md per live promotion (_example.md = template, never published)
  src/components/         ← Header, Footer, PromoSlot, SignInDialog
  src/layouts/Base.astro
  src/pages/              ← index, order, gallery, privacy, 404
  src/scripts/            ← account.js (sign-in), order.js (cart/checkout)
  src/lib/search.js       ← fuzzy dish + street search SHARED by /order/ (bundled) and the staff app (+ search.test.js)
  src/pages/js/search.js.js ← publishes src/lib/search.js unbundled at /js/search.js for the staff app
  src/styles/global.css   ← design tokens; reuse them
docs/architecture_and_guide.md ← POS search algorithm, printer hardware, cutover SOP
tools/wc_inspect.py       ← read-only WooCommerce debugging
tools/import_old_site_images.py ← re-imports photos from the old WordPress site (see §4a)
assets/old-site-webp/     ← git-ignored local archive of ALL old-site images as WebP (reference only, not published)
```

### 4a. Images

- **Dish photo:** put `web/public/images/menu/<id>.webp` and `<id>-sm.webp` in place, then set `"image": "/images/menu/<id>.webp"` on the item in `data/menu.json`. The home page and `/order/` use the `-sm` file automatically. Dishes without a photo show a blank space on `/order/`.
- **Site photos** (hero, Our story, gallery) are listed in `web/src/data/gallery.json` (`group`: `food` | `room` | `buffet`). Pages pick them by `slug` through `PHOTO[slug]` in `site.js`.
- **Logo:** `web/public/images/site/logo.webp` (the owner's printed-menu lettering in the brand green and gold, English and Chinese, transparent background, chosen 2026-12; the one place Chinese appears on purpose). `favicon.svg` is its first character on the brand green. The header height is `--header-h` in `global.css`.
- **Converting:** `magick in.jpg -auto-orient -strip -resize 1800x1800\> -quality 80 out.webp` (ImageMagick 7, also reads HEIC from iPhones).
- **Old-site import:** `python3 -I tools/import_old_site_images.py` downloads the WordPress media library and archives every real image to `assets/old-site-webp/`. It republishes only the curated `SITE_PHOTOS` list and product photos matched to `menu.json` by name. Of 327 old-site images, about 120 were blank theme placeholders, and many others were stock or copied from other restaurants and recipe blogs. Those are deliberately not published.

---

## 5. API reference

All bodies are JSON. POST/PATCH **require** `Content-Type: application/json`, which also blocks form-based CSRF. Errors return `{ success: false, error }` with a proper status code.

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/api/config` | – | Public settings: sign-in client ids, Turnstile site key, fee, tax rate, `tip_choices`, `online_payment` |
| GET | `/api/menu` | – | `{menu:[{id,code,name,price,category}]}` from `data/menu.json` |
| GET | `/api/streets` | – | `{streets, hotels, apartment_buildings, area}`: Moose Jaw street names, hotels `[{name, address, type}]`, apartment buildings and places outside the city `[{name, names?, km}]` |
| POST | `/api/quote` | optional session | Cart preview: `{items:[{id,qty,mods?:[{g,n}]}], delivery_type, coupon_code?, tip?, customer_email?, customer_phone?}` → `{quote}` (includes `tip_cents` and `tip_options`, the amount for every tip button). Reports coupon problems in `coupon_message` instead of failing; `delivery_place`, `delivery_label`, and `address_error` for an address the website cannot deliver to (§9) |
| POST | `/api/orders` | optional session, Turnstile if configured | Place a web order. Needs `customer_name`, `customer_phone`, `customer_email`, plus `delivery_address` for delivery; optional `tip` (`none`\|`5`\|`10`\|`15`\|`round`). Returns `{order, payment_url}` with `WEB-####`; the browser goes to `payment_url` (Clover). A coupon problem → 409 `{coupon_error:true}`. Clover down → 502. No Clover key in production → 503 |
| GET | `/api/orders/:id/status?t=<public_token>` | token | The customer's own order: `{status, payment_status, total_cents, …}`. Polled after Clover redirects back; while `awaiting`, it also asks Clover's payments API, in case the webhook is lost |
| POST | `/api/auth/google` · `apple` · `facebook` | – | Body: `{credential}` / `{id_token, name}` / `{access_token}`. The token is verified server-side, then the `jg_session` cookie is set |
| POST | `/api/auth/logout` | – | Clears the session cookie |
| GET / PATCH | `/api/me` | session | Read or update name, phone, default_address, marketing_opt_in |
| GET | `/api/options` | – | Option groups `{groups:[{id,name,min,max,options,item_ids}]}` for the website's choice window; staff-only groups (`STAFF_ONLY_GROUPS` in options.js: requests) are left out and refused in website orders |
| GET | `/api/set-dinners` | – | `{contents:{<menu id>:[plain dish names]}}`, set-dinner contents for customers |
| GET | `/api/availability` | – | `{sold_out:[menu id]}`; the order page greys these out (30 s cache) |
| GET | `/api/order-times` | – | Is the website taking orders now: `{open, message, asap, slots:[{start_min,label,full,delivery}], hours}` (never cached). `?id=&t=` leaves out the customer's own unpaid order. `POST /api/orders` takes `time_slot` (`'asap'` or a `start_min`) and `time_day` (`''` = today, or a `YYYY-MM-DD` from `days`, the next open days for ordering ahead); closed or full → 409 `{slot_error:true}` |
| GET / POST / PUT / DELETE | `/api/pos/reservations[/:id]` · `/api/admin/reservations[/:id]` | pos, admin | Table reservations (owner, 2026-12): `?from=&to=` (YYYY-MM-DD) lists them; body `{name, phone (10 digits), date, time_min (minutes after midnight, Moose Jaw), party, notes?}` (`worker/services/reservations.js`, + test) |
| POST | `/api/orders/:id/feedback?t=<public_token>` | token | Customer feedback on using the website (not the food) from the confirmation page, tap choices (`web/src/lib/feedback.js`): `{rating: 5 Easy \| 3 OK \| 1 Hard, choices: ["Paying online", …], comment?}`, one per order (sending again changes it). Read on `/jadmin/` → Customer Feedback (`GET /api/admin/feedback`: newest 200 + 90-day average; `worker/services/feedback.js`, migration 0027) |
| GET / PUT | `/api/admin/store-hours` | admin | Weekly hours, closed dates, orders per half hour and the website wait: `{weekly:[7×{open,from,to}], closures:[{from,to,note}], limit, slot_limits, web_pickup_min, web_delivery_min}` (waits from `WEB_WAIT_CHOICES`) (see §9). GET also returns today's orders per half hour |
| PUT | `/api/pos/web-wait` | pos | `{type:'pickup'\|'delivery', minutes}` (from `WEB_WAIT_CHOICES`): only the website wait, from the POS top bar's **Web wait** button (orange while longer than 45 / 60; owner, 2026-12). Returns `{wait:{pickup,delivery}}` |
| GET | `/api/kitchen/orders` · `/api/pos/orders` · `/api/admin/orders` | kitchen, pos, admin | All pending orders plus the last 7 days, staff shape (dollars, `time` in local time, `payments`, `paid`, `balance`, `table_id`, POS line fields `uid/sent/mods/note/disc`), plus `tickets` (open + last 12 h) and `sold_out`. `?since=<iso>` returns only orders and tickets changed after that time (max 500 each); the app polls this way and reloads fully every 10 minutes |
| GET | `/api/kitchen/orders/day` · `/api/pos/orders/day` | kitchen, pos | `?date=YYYY-MM-DD`: every order of that business day (Moose Jaw time, UTC-6). The Register calendar uses it for days older than the last week. The Register shows one day at a time; earlier days and their still-open orders are grey |
| GET | `/api/paper-menu` · `/api/paper-menu/<set>/<i>.jpg` | – | Paper menu shown at `/menu/` (flip, swipe, pinch / double-tap zoom, full screen): `{set, count, pages:[{w,h}], updated_at}` and each page as a JPEG (cached a year; a new upload gets a new `set`). Stored in KV `PAPER_MENU` (`worker/routes/paperMenu.js`) |
| PUT / POST / DELETE | `/api/admin/paper-menu/<set>/<i>` · `/api/admin/paper-menu/publish` · `/api/admin/paper-menu` | admin | Upload on `/jadmin/` ("Paper Menu" section): the browser turns a PDF (pdf.js in `staff-app/vendor/pdfjs`) or photos into 2000 px JPEG pages, PUTs each as `image/jpeg`, then publishes `{set, pages}`; the old set is deleted. DELETE takes the paper menu down |
| POST | `/api/pin/login` · `/api/pin/logout` | – | Store PIN sign-in for the POS and kitchen tablets: `{pin}` → `jg_staff` cookie (7 days, then the PIN again). 5 wrong PINs lock that address for 15 min; 30 in an hour pause PIN sign-in for everyone. A staff API 401 with `pin:true` makes the app show the PIN screen (`js/pin.js`) |
| GET / PUT | `/api/admin/pin` | admin | `{set, changed_at}` / `{pin}` (4 digits) sets or changes the PIN; every tablet must enter the new one. `POST /api/admin/pin/signout` signs out all tablets. Only a PBKDF2 hash is kept (D1 `sync_state` `staff_pin`) |
| POST | `/api/pos/orders` | pos | POS order: `{delivery_type:'dinein'\|'pickup'\|'delivery', source, table_id?, customer_*, discount?:{t:'pct'\|'amt',v}, lines:[{uid,id,qty,mods:[{g,n}],note,disc?}], send?}` → `ORD-####`. Dine-in needs nothing, pickup a name or phone, delivery a phone + address. `send:true` also makes a kitchen ticket. The older `{items:[{id,qty}]}` body still works |
| PUT | `/api/pos/orders/:id` | pos | Change an open POS order (same fields, all optional). The server reprices, keeps each line's `sent` count by `uid`, and queues voids for sent items that were removed. `send:true` sends every change as one ticket. Refused if the new total is below what was already paid |
| DELETE | `/api/admin/orders/:id` | admin | Delete an order for good with its payments, kitchen tickets, print jobs and coupon use; customer stats recomputed (`worker/services/deleteOrder.js`). The id is kept in D1 `sync_state` `deleted_orders` (last 500): `GET …/orders?since=` returns `deleted` ids so every screen drops it, and the WordPress import never brings it back. Money is not refunded |
| PATCH | `/api/kitchen/orders/:id` · `/api/pos/orders/:id` · `/api/admin/orders/:id` | kitchen, pos, admin | `{received:true}` acknowledges a new online order (stops the ringtone), or `{status:'pending'\|'completed'\|'cancelled'}`. Completing or cancelling also clears its open kitchen tickets; reopening a dine-in check fails if its table is taken |
| POST | `/api/pos/orders/:id/payments` | pos | In-store payment `{method:'cash'\|'card', amount, tendered?, label?, close?}` (dollars). Never more than the balance; `close:true` completes the order when it reaches $0 |
| PATCH | `/api/kitchen/tickets/:id` | kitchen | `{done:true\|false}` bump or recall a kitchen ticket |
| POST | `/api/print/<token>` | secret address | Only for the receipt printer. Epson (Server Direct Print, form-encoded): `GetRequest` → slips as ePOS-Print XML or an empty body; `SetResponse` → results. Star (CloudPRNT, JSON poll `{statusCode, printingInProgress}`) → `{jobReady, mediaTypes:['image/png'], jobToken:'JG-<job>-<try>'}`. Unknown token → 404 |
| GET / DELETE | `/api/print/<token>` | secret address | Star CloudPRNT only: `GET ?type=image/png&token=` → the slip as a PNG (`X-Star-Cut: full; feed=true`); `DELETE ?code=200%20OK&token=` (or GET with `delete`) → printed or not |
| POST | `/api/kitchen/print` · `/api/pos/print` | kitchen, pos | `{order_id, copy:'customer'\|'merchant'}` queues a receipt on the printer |
| PUT | `/api/admin/gift-promo` | admin | Free gift promotion `{on, from, to, tiers:[{min_cents, item_id}]}` (§7 C); read with `GET /api/admin/menu` (`gift_promo`, also on the kitchen and POS) |
| GET / PUT / DELETE | `/api/admin/printer` | admin | Status and switches `{auto_tickets, auto_customer}`; DELETE disconnects. `POST …/address` makes a new secret address (shown once, only its hash is kept), `POST …/test` prints a test slip |
| GET | `/api/<role>/menu` | kitchen, pos, admin | `{groups (option groups), sold_out, can_edit}` |
| PUT | `/api/<role>/menu/:id/availability` | kitchen, pos, admin | `{sold_out:true\|false}` for one menu id |
| PUT / DELETE | `/api/admin/options/:id` | admin | Create (`:id` = `new`), edit or delete an option group `{name, min:0\|1, max, options:[{name,price_cents}], item_ids}` |
| GET | `/api/pos/customers/lookup?phone=` | pos | POS phone lookup: `{found, name, email, notes, addresses[] (most recent first), last_delivery_type, stats, orders[]}` (staff order shape, every channel). Index seeks only: customers by phone → their orders, `customer_addresses`, stored stats |
| GET | `/api/<role>/combos` | kitchen, pos, admin | `{combos:[{combo_id, components:[{id,code,name,qty}]}], can_edit}` (`can_edit` only for admin) |
| PUT | `/api/admin/combos/:id` | admin | `{components:[{id,qty}\|{name,qty}]}` replaces what combo `:id` contains; `[]` clears it |
| POST | `/api/webhooks/woocommerce` | HMAC (`WC_WEBHOOK_SECRET`) | WooCommerce "Order created/updated" webhook |
| POST | `/api/webhooks/clover` | `Clover-Signature` HMAC (`CLOVER_WEBHOOK_SECRET`) | Clover Hosted Checkout payment webhook. `APPROVED` → order paid |

Order numbers come from one D1 counter (`counters.order`), so WEB-1001 and ORD-1002 never collide.

---

## 6. Data model (D1)

See `migrations/0001_init.sql` for exact columns and comments.

- **customers**: one per person, shared by the website and the POS. `email` (unique, lowercase) is the retention key; `phone` (digits only) is the POS key. `marketing_opt_in` and `marketing_opt_in_at` record CASL consent.
  - **Every order with a phone or email is linked** (`orders.customer_id`): web and POS orders when created, WooCommerce imports when imported (`linkOrderCustomer`), older orders by the cron job `backfillCustomers` (runs once, `sync_state.customer_backfill_cursor = 'done'` when finished).
  - `order_count`, `total_spent_cents`, `first_order_at`, `last_order_at` are **recomputed** from the customer's own orders after every change (`refreshCustomerStats`): orders not cancelled and `in_store` or `paid`. Never increment them by hand.
- **customer_addresses** (0004): every delivery address a customer used, keyed by `addressKey()`; `last_used_at` orders the POS address list.
- **customer_identities**: `(provider, provider_user_id) → customer_id`. One customer can link Google, Apple and Facebook. Linking happens by provider id first, then by verified email.
- **orders**: every channel. `source ∈ Web | Phone | Walk-in | WooCommerce`. `items_json` is a snapshot `[{id, code, name, price_cents, qty, free?, mods?}]` (WooCommerce imports keep the customer's line options as `mods` `{g:'wc', n:"Label: choice"}`, price 0 because WooCommerce includes it in the line price), all money in `*_cents`. `skip_no` (migration 0021) = Skip's order number on a SkipTheDishes order typed in by staff; the row's `source` stays `Walk-in` (CHECK list) and `toStaffOrder` reports it as `Skip`.
  - `payment_status`: `in_store` (staff collects: POS, unconfirmed WooCommerce, local dev), `awaiting` (web order sent to Clover, **hidden from the kitchen**), `paid` (Clover webhook, or a WooCommerce order that came through), `expired` (never paid; order cancelled, coupon redemption deleted). `checkout_session_id` / `payment_id` link to Clover. `public_token` lets the customer's browser read its own status. Skip orders are stored as `paid` (the customer paid Skip).
  - Every cron run first asks Clover about `awaiting` orders (lost-webhook backup), then expires unpaid web orders after 60 minutes, or right away when the same email + phone checks out again. A payment that still arrives later revives the order (back to `pending`, coupon re-reserved). Customer `order_count` / `total_spent_cents` count a web order only once it is paid.
  - `tip_cents` / `tip_choice`: web orders only.
- **coupons / coupon_redemptions**: see §7.
- **combos** (0003): what a combo menu item contains, `components_json` = `[{id|null, name, qty}]` (menu dish or free-text line). Edited in the staff app's Combos tab; display only, the combo's price stays in `data/menu.json`. `createOrder` copies the contents into each combo line of `items_json` (`components`), so the kitchen sees them even if the combo changes later.
- **counters**: sequential order numbers. **sync_state**: WooCommerce sync cursor.
- **POS additions (0005)**: `orders.table_id`, `guests`, `staff_discount_json`, `pending_voids_json`, `closed_at`. A POS order stays `pending` while it is open (a seated table, or a pickup / delivery not yet gone out). Its `items_json` lines also carry `uid`, `sent`, `mods` `[{g, group, n, price_cents}]`, `note`, `disc`, `disc_cents`, `base_cents`; `price_cents` is per unit with options.
  - **order_payments**: cash / card taken in store. Balance = `total_cents − SUM(amount_cents)` (a Clover-paid web order has balance 0).
  - **kitchen_tickets**: one row per "Send to kitchen" (`NEW`, `ADD`, `VOID`, `CHANGE`) with `done_at`. Web, WooCommerce and classic-app orders have none; the kitchen screen shows the whole order and "Done" completes it.
  - **option_groups**: staff-editable options (`min_choices` 1 = required, `max_choices`, `options_json` with `price_cents`, `item_ids_json`). The server prices options from this table (`resolveMods` in `services/options.js`).
  - **menu_availability**: `sold_out = 1` blocks a dish on every channel (`assertAvailable` in pricing and POS) until staff restock it.
  - Logic: `worker/services/staffOrders.js` (+ `staffOrders.test.js`), `worker/services/options.js`.
- **reservations** (0025): table reservations taken on the POS (`date`, `time_min`, `name`, `phone`, `party`, `notes`). Not linked to orders or tables.
- **feedback** (0027): `order_id` (one per order), `rating` (5 / 3 / 1), `choices` (JSON array of texts from `web/src/lib/feedback.js`), `comment`. **orders.web_wait_min** (0026): the website wait a website order without a chosen time was given.
- **print_jobs** (0018): one row per slip for the receipt printer (`queued → sent → done`, or `failed`); `dedupe_key` makes automatic slips print once. Kept 14 days.
- **Staff discounts** (line or whole order, % or $) are staff-only inputs; the server computes the amounts and caps them. Coupons are still the only discount customers can use.

Progressive profiling:
- **Signed-in** customers: checkout updates their phone, address and name.
- **Guests** matched by email or phone only fill **empty** fields, so a guest cannot overwrite someone else's details.
- Guest checkout still creates or links a customer by email. This captures every online customer's email even without sign-in.

---

### 6a. Staff POS new-order flow

On `/pos/`, the **+** button (Order and Register tabs) offers Dine in (pick a free table on the seat picker or the Register → Dine-in floor plan), Pick Up and Delivery. Pick Up and Delivery open the **phone step** below; a walk-in pickup can skip the phone and give a name. Tapping a dish adds it at once unless it has a required option group; tapping a line opens options, note, quantity and line discount. **+ Type item** adds a dish or drink that is not on the menu (name, price, quantity, note; owner, 2026-12); typed drinks stand with the drinks at the bottom, dishes and drinks are taxed like food (11%). Juice, tea and coffee are dine-in only (`dine_in` in `data/pos-menu.json`; owner, 2026-12). **Alcohol** (menu or typed) is dine-in only too (`assertDineIn`) and has no PST: GST 5% + LCT 10% on the price before tax (Saskatchewan bulletins PST-33, LCT-1), stored in `liquor_gst_cents` and `lct_cents` (both inside `tax_cents`, migration 0023). Kitchen slips list dishes, then sides and sauces; takeout slips (online, pickup, delivery, Skip) have drinks and utensils in an **OTHER** block below a line. Dine-in drinks and alcohol (`isDrink`) are not on the kitchen slip: the same print job cuts a second slip headed **BAR**. The kitchen display shows both parts. Dine-in receipts list drinks and alcohol below a line, without a heading, and every alcohol has a white on black **ALC** tag before its name (receipt, bar slip, kitchen display); the POS order panel has an Alcohol heading. Receipts total **Food & drinks** and **Alcohol** apart (`split`, `cashUp` in `worker/services/orders.js`), because staff enter them separately in the cash register. Corona Zero has no alcohol: it is listed, taxed and totalled with the drinks. **Send to kitchen** saves the order and makes a ticket of what changed; the first time, a pickup or delivery is asked for its time (the `when` sheet in `js/start.js`; owner, 2026-12: the size of the order decides how long it takes), counted from that moment; the "−" button puts the order aside (saved, not sent) so another can be taken. Register lists every open order (POS, website, WordPress shown as `#<WordPress number>`), with payment: pay in full, split evenly, split by item, or custom amounts, by cash (change due) or card, and a printable receipt. **Reservations** (owner, 2026-12, `staff-app/js/reservations.js`): a month calendar (each day shows the time, number of people and name of its first two reservations, and "+N more"), tap a day to see and add them (name, phone, date, time every 15 min 10 AM–9 PM, number of people, special requests); **Coming up** lists today to the end of next week (weeks start on Sunday); the tab's badge counts today's. **Skip** (owner, 2026-12, until Skip approves a POS integration) is for orders copied by hand from the Skip tablet: Skip's order number (5 digits, required; the same one is refused twice within 12 hours), optional name and note, then the dishes, and how many Cutlery / Chopsticks the customer asked for (`orders.cutlery`, `orders.chopsticks`, migration 0022; always below the drinks). It is always a pickup, already paid, with no delivery fee. Amounts on screen are our menu prices, not Skip's payout.

The **phone step**: an on-screen keypad (`inputmode="none"`, so the iPad keyboard stays hidden; a physical keyboard still works). At 10 digits the app calls `/api/pos/customers/lookup`, fills the name, preselects pickup/delivery from the last order and the most recent address, and lists the order history. **Reorder** copies an old order into the cart (matched to today's menu by id, then code, then name; prices are today's; free coupon items are skipped). A saved address is sent exactly as stored; "New address" falls back to the street autocomplete. That autocomplete also offers hotels (typing a name, or the 🏨 Hotels button lists them all); a hotel address needs a room number and is stored as `<Hotel>, <street>, Room <n>, Moose Jaw, SK`.

**Time:** the confirm window has one time picker: minutes (pickup 15 default / 20 / 25 / 30 / 45; the website's shortest pickup and delivery wait is set on `/jadmin/` → Busy Times & Limits → Website wait (owner, 2026-12-11; default 45 / 60, `webWait` in slots.js), delivery 45+ default / 60 / 75) or a 30-minute slot, with day buttons for the next open days. Slots start at the next half hour after now and stay inside take-out hours (11:00–20:00, closed Mondays). The logic is `web/src/lib/slots.js` (shared like `search.js`, published at `/js/slots.js`, tested in `slots.test.js`); the hours and closed dates come from `/jadmin/` (§9), with defaults in that file. The chosen text is stored as-is in `orders.delivery_time_slot`; a later day is stored as `Fri Nov 20 · 6:30 – 7:00 PM`.

**Caller ID hook:** opening `/pos/#call=3065551234` (or calling `startOrderForPhone()`) starts this lookup. An order already in progress is never replaced. The store has a landline, so the planned bridge is a USB caller-ID modem on the counter PC that opens that URL (backlog).

Combo editing lives only on `/jadmin/` (admin role). The kitchen and POS screens only display what a combo contains.

## 7. Promotions & coupons playbook

The owner will keep trying new ideas. There are two layers, and most requests touch only one:

**A. Advertising a promotion on the website = content.** Copy `web/src/content/promotions/_example.md` to a new file and edit it. Fields:
- `placement` is one of:
  - `announcement`: thin bar above the header on every page
  - `hero`: card beside the hours on the home page
  - `home-feature`: row of offer cards under the hero
  - `order-banner`: top of the menu on `/order/`
- `starts_at` / `ends_at`: checked at build time and again in the browser, so promotions start and stop on time without a rebuild.
- Also: `coupon_code`, `cta_label`, `cta_href`, `priority`.

Delete the file to retire the promotion. An empty slot renders nothing. Style new promo variations with the tokens in `global.css` (`--lacquer` is reserved for offers).

**B. Giving a discount = one row in `coupons`.** No deploy is needed:
```sql
-- wrangler d1 execute jadegarden-db --remote --command "<SQL>"
INSERT INTO coupons (code, description, discount_type, discount_value, max_discount_cents, min_subtotal_cents,
  first_order_only, requires_account, max_per_customer, max_redemptions, channels, conditions_json,
  starts_at, ends_at, is_active, created_at, updated_at)
VALUES ('SNOWDAY', 'Free delivery on snow days', 'free_delivery', 0, NULL, 2500,
  0, 0, 1, 100, 'Web', '{"days_of_week":[2,3,4]}',
  '2026-12-01T06:00:00Z', '2026-12-02T06:00:00Z', 1, datetime('now'), datetime('now'));
```
| Column | Meaning |
|---|---|
| `discount_type` | `percent` (value = whole %), `fixed` (value = cents), `free_delivery`, `free_item` (`free_item_id` = menu id) |
| `min_subtotal_cents`, `max_discount_cents` | threshold and cap |
| `starts_at`, `ends_at`, `is_active` | window and kill switch |
| `max_redemptions` | total uses (NULL = unlimited). `max_per_customer` matches email **or** phone |
| `first_order_only` | no previous non-cancelled order by that email or phone, from any channel |
| `requires_account` | must be signed in. Use this for "members-only" offers that grow registrations |
| `channels` | `Web`, or `Web,Phone` to let the POS use it later |
| `conditions_json` | `days_of_week` [0–6, 0 = Sunday], `hours` {from,to} in local time, `delivery_types` [...], `required_item_ids` [...]. **Unknown keys make the coupon invalid** (fail closed) |

**Adding a new kind of rule:** add a key to `CONDITION_CHECKS` in `worker/services/coupons.js`, add a test in `coupons.test.js`, and document it in the table above. Do not put promotion logic in the browser.

**C. Free gift for spending enough (owner, 2026-12)**, set on `/jadmin/` → Free Gift (`staff-app/js/promo.js`), stored in D1 `sync_state` `gift_promo`, effective at once. Up to 5 levels `{min_cents, item_id, qty}` (a website menu dish, 1–10 of it), on/off and optional first / last day (Moose Jaw dates). Website orders and POS pickup / delivery only; never dine-in or Skip. Counted on the food subtotal before discounts, tax, delivery fee and tip, like a coupon's minimum; only the highest level reached gives its dish, `qty` of it (a bigger level of the same dish sends the kitchen only the extra ones). **The customer chooses** (owner, 2026-12): the gift is offered, never added by itself. The website shows "Free gift: … [Add]" (then "FREE [Remove]"), sent as `want_gift: true` to `/api/quote` and `/api/orders`; the POS order panel shows "Add free gift" for staff to ask the customer (`gift: true` in the POS order body; an update without `gift` keeps what the order had). Rules: `web/src/lib/gift.js` (published at `/js/gift.js`); server: `worker/services/giftPromo.js` (+ `giftPromo.test.js`). The server adds the gift as a $0 line `{free: true, gift: true}` only when it was asked for and earned (website: `buildQuote` for `source: 'Web'`, which also returns `gift_offer`; POS: `withGift` on every create / update, which keeps its `sent` count and voids a sent gift that changes or goes away). Clients never send it (ignored if they do); the website shows the gift and "Add $X more for a free …" from the quote (`gift`, `next_gift`), the POS order panel shows the same from `/js/gift.js` before saving. Not sent to Clover as a line. A sold-out gift dish is still given (staff decide).

**Not implemented on purpose (add only when the owner commits to it):** automatic discounts without a code (would need an `auto_apply` column), stacking multiple coupons, loyalty points, flash-sale countdowns, weekly-specials pricing. Each one needs a migration plus pricing changes. Do not fake them in front-end code.

---

## 8. Customer accounts & retention

- **Sign-in options:** Google, Apple and Facebook. The Worker verifies every token (`worker/auth/providers.js`). The browser never asserts identity on its own.
- **Configuration:** a provider button appears only when its id is set in `wrangler.jsonc` vars (`GOOGLE_CLIENT_ID`, `APPLE_SERVICES_ID`, `FACEBOOK_APP_ID`) and its secret is set where needed (`FACEBOOK_APP_SECRET`). With no provider configured, the site launches with guest checkout only and every account UI element hides itself.
- **Session:** `jg_session` is an HttpOnly cookie holding an HS256 JWT signed with `SESSION_SECRET`, valid for 90 days.
- **Email without social sign-in:** guest checkout requires an email, so every web order captures one. Passwordless email login (magic link) is a backlog item and needs an email-sending service.
- **CASL (Canada's anti-spam law):** marketing email needs express opt-in. The checkbox is unchecked by default, and unchecking it never clears an earlier consent. Export a mailing list with `SELECT email, name FROM customers WHERE marketing_opt_in = 1`. Never email customers who did not opt in.
- **Apple users:** Apple may give a `privaterelay.appleid.com` address. Treat it like any other email.

---

## 9. Business rules

- Tax: GST 5% + PST 6% = **11%** of food only: `(subtotal − food discounts)`, rounded to the cent. The delivery fee and tips are **not** taxed (a free-delivery coupon discounts the fee, not the taxed food).
- Tips (website): No tip (default), 5%, 10%, 15% of food after discount (before tax and delivery), or "Round up", which tops the total up to the next whole dollar ($0 if already whole). The client sends only the choice; `tipCents()` in `pricing.js` computes the amount.
- Delivery fee (owner, 2026-12; untaxed; pickup and dine-in are free), all in `web/src/lib/address.js` (shared by the Worker, the order page and the staff app; `deliveryFee`, `deliveryLabel`):
  - **Inside Moose Jaw: $7 to a house, $8 to an apartment, condo or hotel.** Apartment = a unit / apt / suite / room / `#` number, a hotel from `data/moose_jaw_hotels.json`, or a building in `data/moose_jaw_apartment_buildings.json` (owner adds buildings whose customers often leave out the unit); anything else is a house.
  - **Outside the city limits, by straight-line distance from the restaurant: up to 10 km $10, 10–15 km $20, 15–30 km $40.** Decided by a place the address names, from `data/moose_jaw_area_places.json` (15 Wing / Bushell Park, Pasqua, Caronport, Belle Plaine …, each with its `km`; add places there). There is no geocoding: free map data has no Moose Jaw house numbers, and 15 Wing uses street names the city has too, so "15 9 Ave SW" alone is priced as Moose Jaw. Places are suggested by the address autocomplete on the website and the POS.
  - **Large orders** (food subtotal before discounts): at least $300 → $10, $600 → $15, $1000 → $20. The highest applicable fee wins.
  - The website takes only addresses it can price (`addressProblem`): over 30 km, a rural address (RR, land location, highway) or no known Moose Jaw street / hotel / building / town → "please call us" (`/api/quote` `address_error`, `POST /api/orders` 400). The website cannot choose the place; staff can on the POS (House / Apartment / three out-of-town chips, with a warning for those addresses; over 30 km defaults to 15–30 km). The place is stored in `orders.delivery_place` (migration 0024; older orders: `placeOfFee`).
- Payment: web orders are **paid online by card through Clover before the kitchen sees them**. No money is collected at the door. The staff app shows "Paid online — do not collect" or "Collect $X". WordPress orders that came through (`processing` / `completed`) are paid too (owner, 2026-12; migration 0020); `on-hold` ones are not. POS phone and walk-in orders are still paid in store. Clover declines most Debit Mastercards online (20 of 23 in the 60 days to 2026-12-06; Visa Debit works) and has no documented setting to hide debit, so the checkout says so (`data-pay-note`); remove that note once Clover fixes it.
- New online orders (website and WordPress) loop the ringtone `web/public/staff-app/ringtone.mp3` (the owner's file; git-ignored, so deploy from a machine that has it) on every staff screen, with an orange banner, until someone taps **Received** (the order's details then open by themselves; `PATCH /api/<kitchen|pos>/orders/:id {received:true}` → `orders.received_at`, migration 0007). Kitchen tickets sent from another iPad play it for a few seconds.
- Set dinners are split into `Dinner for One` and `Family Dinners` (data/menu.json categories). Extra people (option groups, migration 0007): Platter for Three or More and Dinner for Six +$15.95 per person, Dinner for Eight +$16.37 per person. The website offers the same options in a choice window (`openChoice` in `src/scripts/order.js`): dishes with a required choice, a paid option, the spice level or gluten free (a single optional choice is a tick box); the POS opens the same window for those (`asksOptions` in staff-app core.js; requests stay on the line edit). Extra people as a − / + count. Set-dinner contents keep counts, sauce sizes and containers for staff only; customers see plain names on the website; the printed customer receipt leaves the contents out and the merchant receipt keeps them (`web/src/lib/customerNames.js`, `/api/set-dinners`, `/js/customerNames.js`). The **Gluten Free** category (website and POS order screen, just before the traditional dishes) is not in `menu.json`: it repeats every GF dish (`gf` on the website, the `gluten_free` option group on the POS), and adding a dish from it ticks "Gluten free". Gluten free order lines carry a solid GF badge everywhere (on staff screens the "Gluten free" option is then not repeated under the dish, `shownMods`; owner, 2026-12) (`isGfLine`, `modHtml` in staff-app core.js; boxed on printed receipts; `.ln-gf` in the website cart). `menu.json` flags: `gf` (GF badge), `spicy` (chilli icon on the website), `group` + `choice` (N1–N3 noodles: one card / heading, each choice its own dish and price).
- **Receipt printer** (2026-12, Epson TM-T88VI, `worker/services/printer.js`, layout in `receipt.js`): the printer asks the Worker for slips every 5 seconds, so no computer or bridge is needed. **Star TSP143III** (owner bought it 2026-12-16 to replace the Epson; the Skip tablet prints on it too): the same secret address works for both, the Worker tells them apart by the request (Epson form, Star CloudPRNT JSON; `/jadmin/` shows which one called). The Star prints pictures only, so `worker/services/raster.js` draws the Epson XML from `receipt.js` as a 576-dot PNG with the letters in `data/slip-font.json` (`python3 tools/make_slip_font.py`, Menlo), one slip a poll; a dine-in kitchen + bar slip is two pictures (`printer_page` in `sync_state`). Its setup: printer's web page (its IP on the restaurant network) → CloudPRNT on, Server URL = the address from `/jadmin/`, polling 5 s. Confirmed working in the restaurant on 2026-12-16: this TSP143IIILAN has CloudPRNT and prints `image/png` (Star's current docs list only the TSP100IV). The Epson is retired. Each order prints two slips by itself, after "Send to kitchen" (POS) or **Received** (online): a kitchen ticket (short names only, no dish prices, no set-dinner contents; deliveries end with subtotal, delivery fee, tip, total and PAID (nothing when unpaid), used to settle with the driver; pickups the same without the delivery fee; not dine-in or Skip; `KITCHEN_DISH` in receipt.js for dishes without a `short`) and the customer receipt (every order type, dine-in too; the merchant receipt only when staff ask for it). The pickup or delivery time stands centred at the end of every slip, above PAID / "Thank you!"; PRE-ORDER stays at the top. Changes sent later print no kitchen slip (staff correct the paper by hand), only a corrected receipt. A note for the whole order (`customer_notes`, on the POS order panel for every order type, on the website "Note for the kitchen") stands above the first dish and below the last one; a delivery's note for the driver (`orders.delivery_note`, migration 0019) stands under the address. WordPress orders are translated when shown (`worker/lib/wooView.js`: our dish names matched by name and never by code, short option texts, 12-hour times, the delivery fee with its tax ($6.31 shows as $7, total unchanged); D1 keeps what WordPress sent). Their single note goes to the driver when it is clearly about the delivery, otherwise it is the order note; a "Low Mein or Shanghai" dish without a choice (only imports before 2026-11-25) prints as `CK LM or SH` with `?? ASK`, like a Dinner for Two / Four without one. Orders for another day or an hour or more ahead are marked PRE-ORDER (`isPreOrder` in slots.js). Both slips can be switched off on `/jadmin/` → Receipt Printer. Print buttons use it while it is online, otherwise the browser's print window. Out of paper or cover open: the slip is kept and retried, with a red bar on the POS and kitchen screens; no answer: sent again marked POSSIBLE DUPLICATE (3 tries); slips older than an hour never print. Cancelling an order prints nothing. A printing problem never fails an order. Setup: get the address on `/jadmin/`, then `bash scripts/printer-setup.sh <printer IP>` in the restaurant's network. The customer receipt has full dish names only; the merchant copy keeps the kitchen name on top. Addresses print on one line without the city (small font, double height), the driver note below in small letters. `receipt.js` and `staff-app/js/print.js` show the same receipt: change both.
- Order ids: `WEB-####` (website), `ORD-####` (POS phone, walk-in or dine-in), `WC-<wooId>` (imported from WordPress; the staff app shows it as `#<wooId>`, the number staff see in WordPress). On the printed slips: `Online Order - ####` (website and WordPress) and `Order - ####` (POS). Skip orders have no customer name or phone and no PICK UP line on slips (owner, 2026-12), an `ORD-` id, but show as `Skip ####` on screens and `Skip Order - ####` on slips; the customer's slip shows that number larger than the date, has no prices and says PAID ON SKIP.
- POS payments: the order panel has only **Pay in advance** (all order types); it records the payment and the order stays open until staff complete it. The plain Pay button, which also closed the order, was removed because it was tapped by mistake (owner, 2026-12).
- **Waiting Outside** (pickup time, POS only; owner, 2026-12): stored as that text (`WAITING` in slots.js), counts in the half hour it was ordered; the kitchen slip has WAITING OUTSIDE in white on black in place of the time, at the end. The bar slip uses the double-size small font (28 characters a line). Dish lines (owner, 2026-12-17) are as large as possible while every dish of the slip stays on one line (`dishSize` in receipt.js: one size per slip, 10 to 56 characters a line; on receipts the price counts too). On the kitchen slip the options are double-size small font, the notes and the time double-size normal font (21 characters a line). On both receipts the notes are double-size small font, options and contents double height; the driver note is bold normal size. The kitchen time is split under its label ("Deliver:" / "Fri Dec 18" / "11:00 - 11:30 AM", or "Pick up (25 min):" / "5:10 PM").
- Dine-in kitchen slip: the large `DINE-IN - TABLE W1` line is centred, white on black (owner, 2026-12). The Print menu offers the customer receipt, the merchant receipt and the kitchen slip (dine-in: kitchen and bar slips) for every order; the last prints the whole order as it is now, only on the receipt printer (no browser version). With alcohol, the customer receipt has one subtotal and two tax lines; the merchant receipt keeps the two totals for the cash register.
- Dish order: on every screen and slip the dishes stand as ordered, then Other (O1–O6, `Sides & Sauces`), then Drinks (owner, 2026-12): `inSlipOrder` in `worker/lib/menu.js`, applied in `toStaffOrder` and `toTicket`.
- Kitchen status: `pending → completed` (or `cancelled`). A WooCommerce re-sync never moves a kitchen-completed order back to pending. A WooCommerce cancellation always wins.
- **Online ordering hours** (2026-12, `worker/services/storeHours.js`, rules in `web/src/lib/slots.js`): the website takes orders for today only during opening hours (default Tue–Sun 11:00–20:00, closed Mondays). **Ordering ahead** (owner, 2026-12-16): customers can also pick one of the next open days, up to `WEB_DAYS_AHEAD` (7) days, and any half hour of it (Day + Time pickers on `/order/`; `orderTimes().days`, `time_day` in `POST /api/orders`), also when today is closed; stored as `Fri Dec 18 · 6:00 – 6:30 PM` (PRE-ORDER on slips), counted toward that half hour's limit. Staff see and Receive it when it is placed. Managers change weekly hours, closed dates and **orders per half hour** (empty = no limit) on `/jadmin/`. Single half hours can have their own number (`slot_limits`, 0 = no website orders then) for today only, a weekday or every day; the most specific one wins (`limitAt` in slots.js). All of it is stored in D1 `sync_state` `store_hours`, effective at once. Nobody is shown "ASAP" (owner, 2026-12): an order without a chosen time is stored as `ASAP` / `Pick Up` and shown everywhere as the website wait it was placed with (`orders.web_wait_min`, migration 0026; pickup default 45, delivery 60+; POS 15 / 45+) after it was placed or paid (`shownSlot` in slots.js, applied in `toStaffOrder`). Those orders fill the half hour they are placed in. When it is full the customer must pick a later half hour; the server never moves an order by itself. Phone, counter and WordPress pickups / deliveries count toward the limit but are never refused; dine-in does not count; an unpaid checkout holds its place for 20 minutes. The POS time picker follows the same hours and closed dates. The old WordPress site does not know about any of this.
- Hours shown as text on the website are separate (`web/src/data/site.js`): Tue–Sun. Buffet lunch 11:00–15:00, supper 16:00–19:45, take-out and delivery 11:00–20:00. Closed Mondays.

---

## 10. Develop, test, deploy

```bash
npm install
cp .dev.vars.example .dev.vars          # set ENVIRONMENT=development (skips staff auth locally)
npm run db:migrate && npm run db:seed   # local D1
npm run dev                             # builds the site, then wrangler dev on http://localhost:8787
npm run dev:web                         # optional: Astro hot reload on :4321, proxies /api → :8787
npm test                                # coupon, tax, tip and Clover unit tests
npm run cron:local                      # run the cron handler once against wrangler dev
```
`wrangler dev` serves the `web/dist` it found at startup. After `npm run build`, restart it.

**Before you finish a change:** `npm test`, `npm run build`, and a smoke test of `/`, `/order/` (place an order) and `/staff/` (see it arrive, mark it completed) and `/pos/`.

**Deploying = `npm run deploy`** (`scripts/deploy.sh`). It refuses uncommitted changes (`ALLOW_DIRTY=1` overrides), runs the tests, builds, backs up D1 to `backups/` and applies migrations **only when some are pending**, deploys with the git sha as the version tag, then smoke tests the public pages and checks that the staff pages and APIs (`/staff/`, `/pos/`, `/jadmin/`, `/api/kitchen|pos|admin/*`) are **not** public. `npm run deploy:status` shows versions, secrets and migrations. `npm run deploy:rollback` restores the previous code version only (never D1), so **migrations must be additive**: the old code must still run on the new schema.

Credentials: `.deploy.env` (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, optional `DEPLOY_URL`), or `npx wrangler login`. Secrets: `.prod.vars`, sent with every deploy. Empty lines keep the value already in Cloudflare, and names outside the script's `SECRET_NAMES` list are rejected. Both files are git-ignored.

**First production deploy (checklist):**
1. Fill in `.deploy.env`, then `npm run deploy:setup`. It finds or creates `jadegarden-db`, writes its id into `wrangler.jsonc` (and commits it), generates `SESSION_SECRET` in `.prod.vars`, and deploys. The site is live on `jadegarden.<subdomain>.workers.dev`.
2. Secrets: fill in `.prod.vars` (`WC_*`, `TURNSTILE_SECRET_KEY`, `CLOVER_*`, and `FACEBOOK_APP_SECRET` if Facebook is used), then `npm run deploy`.
3. Cloudflare Zero Trust → three Access applications on `<host>`: **Kitchen** (`/staff`, `/api/kitchen`), **POS** (`/pos`, `/api/pos`), **Admin** (`/jadmin`, `/api/admin`). Policies reference Access groups (**Kitchen staff**, **POS staff**, **Admins**): Kitchen allows Kitchen staff + Admins, POS allows POS staff + Admins, Admin allows Admins only. Login method: One-time PIN. Put the team domain in `ACCESS_TEAM_DOMAIN` and each application's AUD in `ACCESS_AUD_KITCHEN` / `ACCESS_AUD_POS` / `ACCESS_AUD_ADMIN`. Until then that role's API refuses every request. Adding or removing a person = edit the group (Zero Trust → Access controls → Access groups), no deploy. **Store PIN (2026-12):** the POS and kitchen also accept the store PIN (`worker/auth/pin.js`), set by a manager on `/jadmin/`. Once a PIN is set, the Kitchen and POS Access applications can be removed so tablets need no email; the Admin application must stay. Without a valid PIN cookie or Access token those APIs still refuse (fail closed). Local dev skips sign-in until a PIN is set in the local D1.
4. Turnstile widget (hostname = the deploy host) → `TURNSTILE_SITE_KEY` var plus the secret.
5. Clover: set `CLOVER_MERCHANT_ID` (the 13-character merchant UUID, **not** the numeric processor MID) and `CLOVER_ENV` in `wrangler.jsonc`. In the Clover Merchant Dashboard → Ecommerce → Hosted Checkout, set the webhook URL `https://<host>/api/webhooks/clover`, click Generate, and store the Signing Secret as `CLOVER_WEBHOOK_SECRET`. Keep Clover's own tipping **off**. Test with a real card for $1 worth of food, then refund it in Clover.
6. WooCommerce webhook (**optional**): the cron already pulls new and changed orders every minute, so the kitchen sees them within about a minute. A webhook only makes that instant: Settings → Advanced → Webhooks, "Order created" and "Order updated" → `https://<host>/api/webhooks/woocommerce`, using the same secret as `WC_WEBHOOK_SECRET`. Skipped for now.

`<host>` is `w2.mjjadegarden.com` during dual-run (custom domain in `wrangler.jsonc` `routes`). `workers_dev` and preview URLs are **off**: Access cannot protect workers.dev, so w2 is the only public host. Access uses the one-time PIN identity provider; users are managed through the three Access groups. The Cloudflare token lives in the environment as `CF_ACCOUNT_TOKEN` / `CF_ACCOUNT_ID` (mise); `scripts/deploy.sh` maps them to `CLOUDFLARE_*`. Clover runs in **production** (`CLOVER_ENV`, real cards are charged) since 2026-12; local dev stays on the sandbox through `.dev.vars`. The live keys must be deployed together with the live merchant id (`.prod.vars`). Clover's return URL follows the request's own origin, so the site works on any host. Moving to a new host means updating the Access application, the Turnstile hostnames and both webhook URLs.

---

## 11. Cutover plan

1. **Now (dual-run):** the Worker runs on `w2.mjjadegarden.com`, with Clover live (real cards are charged). Staff use `/staff/` (kitchen) and `/pos/` (phone orders); managers use `/jadmin/`. WordPress keeps taking customer orders, which flow in through the cron (`WC_STORE_URL` is `https://www.mjjadegarden.com`; the apex was rate limited with 429 by Hostinger while proxied). Historic WooCommerce orders were imported once: everything before the import day is `completed`, because the old system never set statuses.
2. **Owner review:** the owner checks the website copy, hours, menu prices, privacy policy and photos. Place real test orders.
3. **Cutover (done 2026-12-12; the old DNS records are saved in `old-dns-records.txt` next to the repo folder)** (nothing in Clover, Access or the printer changes, because w2 stays):
   1. Turnstile widget "Jade Garden order form": add `mjjadegarden.com` (covers `www`) next to `w2.mjjadegarden.com`. Without it no one can order on the new address.
   2. Write down the DNS records of `mjjadegarden.com` and `www` (A / AAAA / CNAME, for a rollback). Stop WordPress taking orders and wait 2 minutes for the last import.
   3. `wrangler.jsonc`: add `{ "pattern": "mjjadegarden.com", "custom_domain": true }` and the same for `www` to `routes`, and set `WC_STORE_URL` to `""` (it would otherwise ask our own Worker for WordPress orders). `npm run deploy` replaces the old web DNS records by itself when its output is piped. **Never touch MX, SPF, DMARC or autodiscover / autoconfig** while the mailbox exists. It only received WordPress orders, so the owner cancels the Hostinger hosting and mailbox a week or two later (2026-12; the website no longer shows an email address). The **domain is registered at Webnames (webnames.ca), not Hostinger, and must keep renewing**.
   4. Staff pages stay on w2: the public domain redirects `/staff/`, `/pos/`, `/jadmin/` there (`worker/lib/staffHost.js`). `_redirects` maps the old WordPress URLs.
4. **After cutover:** remove the WooCommerce part of `scheduled()` (keep the cron: it expires unpaid Clover checkouts), `worker/services/woocommerce.js`, `routes/webhooks.js` and the WC secrets. Then shut down WordPress. Optionally import past WooCommerce customers into `customers` with `marketing_opt_in = 0`.

---

## 12. Open items / backlog (priority order)

1. **Rotate the WooCommerce API key** (`ck_4376…` was committed in git history and is still active). Create a new **read-only** key and delete the old one in WordPress.
2. Production setup per §10 (D1 id, secrets, Access, Turnstile, Clover). Clover live keys were checked on 2026-12-06 (payments API and checkout creation both work).
3. Owner content review: photos for the 67 dishes that still have none (only 48 of 115 had product photos on the old site; see §4a), dish descriptions in `data/menu.json` (add a `description` field), and confirmation of hours, delivery area and privacy text.
4. Ordering ahead: done 2026-12-16 (§9). Possible next step: a confirmation email the day before.
5. Refunds: done by hand in the Clover dashboard today. If staff cancel a paid order, they must refund it in Clover (the kitchen "cancel" does not refund).
6. Customer notifications: order confirmation email, subscriptions and coupon campaigns (plan in `TODO.md`), plus optional SMS when an order is ready.
7. Caller ID: USB caller-ID modem (landline) on the counter PC + a tiny local script that opens `/pos/#call=<number>` (see §6a).
8. Kitchen printing: built (§9, Receipt printer). SkipTheDishes: solved without integration (2026-12-16): the Skip tablet prints on the Star TSP143III itself.
9. Passwordless email sign-in (magic link) and a simple `/account/` page with order history.
10. Move the menu into D1 plus a staff menu editor, only once the owner wants to edit prices without a deploy.
