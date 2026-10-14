# PWA: installable staff app, web push, offline POS (design brief)

Status: **plan, docs only.** No app code changes in this PR.
Owner surfaces: `apps/web` (SvelteKit 2.70, Svelte 5 runes, adapter-node), `apps/api` (NestJS 11, BullMQ, Prisma).
Scope agreed with the user (2026-10-11):

- **A. Installable app.** Planned in full.
- **B. Web push for staff.** Planned in full.
- **C. Offline POS.** Outline only. There are no build items for it.

Read for this brief:

- `CLAUDE.md`
- `docs/frontend/prd/00-foundations.md`: §9 realtime, §10 offline, §11 storage, §16 PWA
- `docs/frontend/GAPS.md`: GAPS-40, -50, -55, -56 and the "Out of scope" row on push
- `docs/frontend/current/global/pwa-and-platform.md`: the inventory of the archived frontend
- `docs/frontend/design/public-display-tracking-brief.md`: §4.1.7 kiosk resilience, D20
- `docs/frontend/design/qr-ordering-simple-brief.md`: the staff accept flow and §8
- `apps/web/svelte.config.js`, `vite.config.ts`, `src/hooks.server.ts`, `src/app.html`, `src/lib/display/kiosk.svelte.ts`
- `apps/api/src/modules/notification/**` and `src/lib/queues/**`

UI rules for every screen below:

- Use `packages/ui` primitives only: `Button`, `IconButton`, `Field.*`, `Switch`, `NativeSelect`, `TimeInput`, `Sheet`, `Dialog`, `Alert`, `Toast`, `Skeleton`, `EmptyState`, `ErrorState`, `Badge`.
- Icons are Solar, through the `@ocopus/ui` icon registry.
- Colours come from palette tokens only.
- Cards stay minimal. Copy is plain. Nothing decorative.

---

## 1. Current state

### 1.1 The new web app (`apps/web`) has no PWA at all

| Item | State | Ref |
|---|---|---|
| Service worker | None. No `src/service-worker.*`, and `kit.serviceWorker` is unset. SvelteKit would auto-register one only if the file existed. | `apps/web/svelte.config.js` |
| Manifest | None. `app.html` links only `favicon.svg`. There is no `theme-color` meta and no `apple-touch-icon`. | `apps/web/src/app.html`, `apps/web/static/` (only `favicon.svg`) |
| Install prompt | None | — |
| Update detection | SvelteKit's `updated` from `$app/state`. It is used **only** by the order board's kiosk reload, which calls `updated.check()` every 30 min. | `apps/web/src/lib/display/kiosk.svelte.ts` |
| Kiosk upkeep | `useWakeLock()` and `useKioskReload()` reload at 04:00 business time after 12 h open, or after a deploy, when the board is not busy (`shouldReloadKiosk`, `packages/client-core/src/orders/board.ts:260`). They are used by `OrderBoard.svelte`, which backs both the staff hall board (`kitchen-display/status`) and `/display/[slug]`. **The KDS itself (`KitchenDisplay.svelte`) has a fullscreen toggle (`:461`) but no wake lock and no daily reload.** POS has a fullscreen toggle (`PosRegister.svelte:1205`). | as listed |
| Dev and live serving | `vite dev`. `/api`, `/socket.io` and `/webhook` are proxied same-origin (`vite.config.ts`). The live site is `vite preview` of the build behind a Cloudflare tunnel on `frontend.rohitk06.in`. Preview inherits `server.proxy`, so **the API is same-origin in the live setup.** | `apps/web/vite.config.ts` |
| Headers | `hooks.server.ts` sets `nosniff`, `x-frame-options: DENY`, and `noindex` where relevant. Static files under `static/` and `_app/` are served **before** `handle` runs, so they don't get these headers. | `apps/web/src/hooks.server.ts:15-57` |
| App name | `PUBLIC_APP_NAME`, a runtime env var (zod, default `Ocopus`) | `apps/web/src/lib/env-schema.ts:21` |
| Tokens | `--background`, `--primary` and the others are in `oklch` in `packages/ui/src/styles.css`. Palettes are set with `data-palette` on `<html>`, and dark mode with `.dark`. | `packages/ui/src/styles.css:32-46, 92-110, 156+` |
| Account notification prefs | `/dashboard/notifications` covers email only. Push is deliberately absent (AUTH-FR-34, GAPS-40 "push toggle" hidden). | `apps/web/src/routes/(protected)/dashboard/notifications/+page.svelte`, `packages/client-core/src/account/model.ts:187` |
| In-app approval alerts | `ApprovalAlerts.svelte` plays a chime per new waiting order and a 60 s reminder, with a toast that has a View button. It holds the `/orders` room. | `apps/web/src/lib/orders/ApprovalAlerts.svelte` |

### 1.2 Old service workers are still registered in the field

The archived `ocopus-labs/frontend` used `@vite-pwa/sveltekit`. It ran Workbox `generateSW` with `registerType: 'prompt'`. It registered **`/sw.js` at scope `/`** from `pwa-update-prompt.svelte:12-31`, and checked for updates every hour (`docs/frontend/current/global/pwa-and-platform.md` §1).

Evidence it still lives in browsers:

1. **The live server logs repeated `GET /sw.js` 404s.** Browsers re-fetch the registered script on navigations within scope, at most once every 24 h per registration, and also on push or sync events. A 404 makes the update check fail. The old worker then **stays installed and active**, because a failed update never unregisters it.
2. Its runtime caches, from the inventory doc:

   | Cache | Pattern and strategy |
   |---|---|
   | `google-fonts-cache`, `gstatic-fonts-cache` | CacheFirst, 1 year |
   | `sveltekit-data-cache` | `__data.json`, NetworkFirst, 1 h, **not cleared on logout** |
   | `api-cache` | `/api/*`, NetworkFirst, 10 s timeout, **30 min**, credentials included |
   | `workbox-precache-v2-<origin>/` | the old app shell |

   (CLAUDE.md says the API cache was 5 min. The verified config is 30 min.)
3. **Why this matters now.** Workbox applies its unanchored `/api` regex only to same-origin requests. In the old production setup the API was cross-origin, so the rule was inert. **In the live setup today the API is same-origin.** On any browser that still runs the old worker, `/api/v1/**` responses can be stored in `api-cache` and **served for up to 30 min after a 10 s network timeout**. That is the exact cross-user and cross-tenant hazard in GAPS-55. Retiring the old worker is therefore a security fix, not tidying. It ships first (PWA-01).

### 1.3 The API already has a push path, but for Firebase, unconfigured

| Item | State | Ref |
|---|---|---|
| `FirebasePushProvider` | Uses `firebase-admin` 14 (modular API). It initialises only if `FIREBASE_PROJECT_ID` is set, and otherwise logs "push notifications disabled". **Not configured anywhere.** It sends FCM *registration tokens*, not Web Push subscriptions. | `apps/api/src/modules/notification/providers/firebase-push.provider.ts` |
| `push` BullMQ queue and `PushProcessor` | 3 attempts, exponential backoff 5 s. Each job holds one `token`, and the processor updates `notification_logs`. | `apps/api/src/lib/queues/push.processor.ts`, `queues.module.ts` |
| `NotificationService.sendPush()` | Fans out over `device_tokens` (`userId`, `restaurantId`, `active`). It writes one `notification_logs` row per token, with `recipient = token`. | `notification.service.ts:51-90` |
| `POST`/`DELETE business/:businessId/notifications/device-token` | Registers or removes an opaque token string with a `platform` value | `notification.controller.ts` |
| `DeviceToken` model | `token`, `platform`, `active`. **No room for Web Push keys** (`p256dh`, `auth`). | `prisma/schema.prisma:3230` |
| Only caller | `InventoryNotificationListener`: owners get a "count variance" push. Today it silently does nothing. | `inventory-notification.listener.ts` |
| Order events | `order.created` and `order.status_changed` are emitted by the order service, mirrored into the `order-events` queue (`order.listener.ts`), and consumed by loyalty, the realtime gateway and the customer SMS listener. `catalog.stock_state` and `inventory.count_variance_alert` exist too. | `src/lib/events/*.ts` |

There is no native mobile app, and none is planned in any PRD. Firebase brings a Google project, service-account secrets, and a client SDK on the web; it buys nothing that standard Web Push doesn't. → Retire it (D-B1).

### 1.4 Specs this brief amends

| Spec | Today | This brief |
|---|---|---|
| `FND-FR-99` | Precache static, NetworkOnly API | Kept. It is made concrete in §4.4 and adds navigations (offline page only). |
| `FND-FR-100` | **Two manifests**: staff, plus a storefront manifest scoped to `/order-online/<slug>/` | **One staff manifest.** No manifest and no install on guest or public pages (user decision). The storefront manifest is deferred; GAPS-56 is recorded as deferred. **confirm** |
| `FND-FR-102` | Update prompt, install prompt with persisted dismissal | Kept and detailed in §5. |
| `FND-FR-76` | `signOutEverywhere()` deletes SW runtime caches | Adds step 2b: unsubscribe this device's push subscription, server and browser (§6.9). |
| PRD 00 non-goals | "push notifications and notification centre" | Push becomes in scope for **staff**. The notification centre stays out. |
| GAPS §5 | "No device-token registration, no SW push handler" | Moves into scope with PUSH-xx. |

---

## 2. Platform matrix (October 2026)

### 2.1 Install

| Platform | Install path | Our prompt | Notes |
|---|---|---|---|
| Android Chrome, Edge, Samsung Internet | `beforeinstallprompt`, then our own **Install** button. The menu item "Install app" also works. | Custom button | Chrome criteria: HTTPS; a manifest with `name`/`short_name`, 192 and 512 icons, `start_url` and `display`; plus an engagement heuristic (one tap and 30 s cumulative). **A service worker is not required for installability.** [web.dev install criteria] |
| Desktop Chrome and Edge (Win, mac, Linux, ChromeOS) | Same; the address-bar install icon | Custom button | Shortcuts appear in the taskbar or dock context menu. |
| Desktop Firefox 143+ (Windows only) | "Web apps" / taskbar tabs from the address-bar button. No `beforeinstallprompt`. | Instructions only | It is not a full PWA: Mozilla is not implementing the full spec (badging and so on). Not in the Microsoft Store build before 150. [Mozilla support; gHacks] |
| Firefox Android | Menu → Install | Instructions only | — |
| iOS / iPadOS Safari 26 | Share → **Add to Home Screen**. "Open as Web App" is **on by default** for every site. | Instructions sheet (§5.3) | No `beforeinstallprompt`. The Home Screen app has its **own storage**, so the user signs in again inside it. Manifest icons and settings are used when present. [MacRumors; idownloadblog; Michael Tsai] |
| iOS 16.4–18 Safari | Share → Add to Home Screen. Opens standalone only when the manifest says `display: standalone`. | Instructions sheet | Third-party iOS browsers can add to the Home Screen from iOS 16.4. We tell people to use Safari, because it is the reliable path. |
| macOS Safari 17+ | File → **Add to Dock** | Instructions only | — |

### 2.2 Web Push

| Platform | Works? | Conditions |
|---|---|---|
| Android Chrome, Edge, Samsung, Firefox | Yes | Permission is requested on a user gesture. It works with the browser closed, depending on battery optimisation. |
| Desktop Chrome, Edge, Firefox | Yes | Delivered while the browser process is running. Chrome on Windows and mac keeps a background process only if the user allows it. |
| **iOS / iPadOS 16.4+** | **Only inside a Home Screen web app** | The manifest must have `display: standalone` (or fullscreen). Permission is requested from a user gesture inside the installed app. **No silent push**: every push must show a notification, or WebKit may revoke the subscription. [WWDC22 "Meet Web Push for Safari"; OneSignal iOS guide] |
| iOS / iPadOS 18.4+, macOS 15.5+ | Yes, plus **Declarative Web Push** | A payload with `"web_push": 8030`, `notification.title` and `navigate` displays even when no SW handler runs. A SW, if present, still gets the `push` event and may replace the notification. Our payload uses this format so it works both ways (§6.6). [WebKit "Meet Declarative Web Push"] |
| macOS Safari 16.1+ (Ventura+) | Yes, in the browser, no install needed | User gesture for permission. Delivered when Safari isn't running. [WebKit Safari 16.1] |

**The iOS bottom line.** A waiter on an iPhone gets push only after all of these:

1. Adding the app to the Home Screen.
2. Opening it from the icon.
3. Signing in there. The storage is separate from Safari.
4. Tapping **Turn on** in Settings › Notifications.

Our UI must walk them through it (§5.3, §5.4). Don't fail silently.

---

## 3. Decisions (recommended defaults)

Every row marked **default — confirm** is repeated in §11.

### A. Installable app

| # | Decision | Default |
|---|---|---|
| D-A1 | SW implementation | **SvelteKit's built-in `src/service-worker.ts`** with `$service-worker` (`build`, `files`, `version`), hand-written in about 150 lines. **No `@vite-pwa/sveltekit` or Workbox.** We need precache plus one navigation fallback plus push. Workbox's value is runtime-caching recipes, and we explicitly don't want runtime caching of data. The bundle and config surface stay small, and the code ports directly to SvelteKit 3 (§4.10). |
| D-A2 | Registration | `kit.serviceWorker.register: false`. We register manually from the **staff shell only** (`(protected)` layout), in production builds only (`!dev`). Guests on `(store)` and `(public)` never get a SW from us. That spares them a multi-MB precache on mobile data. |
| D-A3 | Old SW | Serve a **kill-switch at `/sw.js`** (§4.1). Keep it **at least 6 months**, then remove it once `/sw.js` hits are 0 for 60 consecutive days. **default — confirm** |
| D-A4 | Manifest | **One static-shape staff manifest**, rendered by a `+server.ts` route at `/manifest.webmanifest` so `PUBLIC_APP_NAME` is read at runtime. `id: "/?app=staff"`, `start_url: "/launch?source=pwa"`, `scope: "/"`, `display: "standalone"`. |
| D-A5 | Per-business branding | **Not at launch.** The app is branded with the platform name and icon. The business's palette tints the open app, as it already does. Per-tenant manifests are D-A5b, deferred (§4.3). **default — confirm** |
| D-A6 | Where install is offered | The account **UserMenu** has an "Install app" item. Account › Notifications has a **This device** section. Never on `(store)`, `(public)`, `/display`, the trackers, or auth pages. **No auto-popping banner.** One quiet dismissible hint is shown once, on the POS/KDS/Orders home, after the third staff session on the device. **default — confirm** |
| D-A7 | Shortcuts | **POS, Orders, Kitchen display**. They resolve per role and business through `/launch/<surface>`. The manifest is the same for every user, so all three shortcuts are always listed. A role that can't open a surface is redirected by the target route to its role home, with a notice (§4.2). |
| D-A8 | Update flow | Toast: "New version available" with a **Reload** button. `skipWaiting` runs only on the tap. The POS defers while a cart, payment or offline sync is in flight. Kiosk surfaces apply the update at their existing reload moment. Keep the N-1 precache so old tabs keep working (§5.2). |
| D-A9 | Kiosk | The KDS gets the same `useWakeLock` and `useKioskReload` as the boards. We add a separate `fullscreen` manifest for the KDS **later, if asked**. Not at launch. **default — confirm** |
| D-A10 | Offline fallback | A static, data-free `/offline.html`, precached and served **only** when a staff navigation fails at the network layer. |
| D-A11 | Caching headers | The SW script, `/sw.js` and the manifest are sent with `Cache-Control: no-cache`. A **Cloudflare cache-bypass rule** is added for them. |

### B. Web push

| # | Decision | Default |
|---|---|---|
| D-B1 | Provider | **Standard Web Push with VAPID** via the `web-push` npm library. **Retire `FirebasePushProvider`**, the `firebase-admin` dependency, `FIREBASE_*` env, `DeviceToken` and the device-token endpoints. They have no callers that work, and there is no native app. **default — confirm** **Amended (native brief §6.2, D-N5):** one `push` module with three channels, `webpush \| fcm \| apns`. Firebase and `DeviceToken` are still retired; FCM comes back later only as the `fcm` channel of `push_subscriptions` (FCM HTTP v1). PUSH-01 below already has the channel columns. |
| D-B2 | Who can subscribe | Business roles STAFF and up, including ACCOUNTANT for money-free events. Super admin and platform roles get no business events. Customers never. |
| D-B3 | Granularity | A **device** subscription, with **per-business** preferences on that device: enabled, per-event toggles and quiet hours. One device can serve several businesses. |
| D-B4 | Events at launch | E1 New QR order waiting; E2 Order waiting for a manager; E3 Order ready (to its waiter); E4 Stock count variance (port of the existing listener); E5 Low stock (off by default). **Cash drawer: not at launch.** **default — confirm** |
| D-B5 | Off-shift staff | For **STAFF**, E1 and E3 are sent only while the user is **clocked in** (`StaffShift.clockInAt` open). If the business doesn't use clock-in, they are sent during its **opening hours**. Managers and owners follow their own toggles and quiet hours. **default — confirm** |
| D-B6 | Quiet hours | Per device and business, in the business timezone. Off by default. **During quiet hours nothing is sent to that device.** Nothing is queued or digested. **default — confirm** |
| D-B7 | Payload privacy | Order number (daily number), table label, item **count**, age. **No customer name, phone, address, items or amounts.** E4 has no amount either. |
| D-B8 | Tab already open | Always call `showNotification`, because Safari and Chrome require it. If a focused window of the same business exists, show it **silent** and post a message so the page shows its own toast. The page already chimes via the socket. |
| D-B9 | Lock-screen actions | **No "Accept" action button** on the notification at launch. A tap opens the app on the order. **default — confirm** |
| D-B10 | Bursts | E1 uses one notification per business (`tag`) whose body carries the live waiting count. E3 uses one per order. Push `Topic` replaces undelivered messages. |
| D-B11 | Escalation | If a QR order is still waiting after **3 min**, MANAGER and up get one E2 "still waiting" push. **default — confirm** |
| D-B12 | Endpoint and keys at rest | `endpoint` and `auth` are encrypted with `encryptField` (`src/lib/crypto/field-encryption.ts`). Lookup is by `address_hash` (SHA-256; named `endpoint_hash` before the channel amendment, §6.4). FCM/APNs tokens are encrypted the same way, in `token_ciphertext`. `p256dh` is a public key and stays plain. **default — confirm** |
| D-B13 | Logging | One `notification_logs` row per **event fan-out** (`type: push`, `channel: webpush`, `recipient: "<n> devices"`, metadata counts). It is never per device and never holds the endpoint. |

---

## 4. Part A: installable app, technical design

### 4.1 The kill-switch `/sw.js` (PWA-01, ships first)

**Route.** Add `apps/web/src/routes/sw.js/+server.ts`, a `GET` that returns JS. It is not a static file, so `hooks.server.ts` runs and we control the headers. Response headers:

- `content-type: text/javascript; charset=utf-8`
- `cache-control: no-cache, no-store, must-revalidate`
- `service-worker-allowed: /`

Each hit increments an in-process counter, logged hourly as `sw_killswitch_hits=<n>`. There is no IP and no UA.

```js
// /sw.js: retires the archived frontend's Workbox worker (pwa-brief §4.1).
// Deletes ONLY the old caches, never ours (prefix "ocopus-shell-").
const OLD = /^(workbox-|google-fonts-cache$|gstatic-fonts-cache$|sveltekit-data-cache$|api-cache$)/;
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => OLD.test(k)).map((k) => caches.delete(k)));
    await self.registration.unregister();
  })());
});
// Deliberately no fetch handler: every request goes to the network.
```

How it plays out:

- The browser's next update check gets a 200 with a different byte-for-byte script, so it installs the new one. `skipWaiting` activates it at once.
- On activation it deletes the old caches and unregisters itself.
- Pages it controls now have **no fetch handler**, so they hit the network. The registration then disappears when those pages close.
- **We do not force a reload** with `clients.navigate`. A POS mid-order must not lose its cart, and once `api-cache` is gone the hazard is gone.

**Interaction with the new SW.** Both use scope `/`, and a scope holds one registration.

- If a staff device registers `/service-worker.js` first, that replaces the old script on the same registration, and `/sw.js` is never fetched again. Our new SW's `activate` deletes the old caches too, using the same `OLD` regex.
- There is a rare race: a kill-switch activation finishes **after** our registration on the same scope and unregisters it. The next staff page load simply registers again. Documented, and acceptable.

**Duration.** At least 6 months after release. Remove it after 60 days of zero hits, and replace it with a 404 plus `clear-site-data` only if hits recur.

**Not used: `Clear-Site-Data: "cache", "storage"`.** It would also wipe the POS offline queue (IndexedDB, FND-FR-65) and device settings.

### 4.2 Manifest, icons and `/launch` (PWA-02, PWA-03)

**`/manifest.webmanifest`** is a `+server.ts` route (`content-type: application/manifest+json`, `cache-control: no-cache`):

```json
{
  "id": "/?app=staff",
  "name": "${PUBLIC_APP_NAME}",
  "short_name": "${PUBLIC_APP_NAME}",
  "description": "Point of sale, orders and kitchen display",
  "start_url": "/launch?source=pwa",
  "scope": "/",
  "display": "standalone",
  "orientation": "any",
  "background_color": "<--background light, as hex>",
  "theme_color": "<--background light, as hex>",
  "icons": [
    { "src": "/icons/icon-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any" },
    { "src": "/icons/icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any" },
    { "src": "/icons/maskable-512.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable" },
    { "src": "/icons/maskable-192.png", "sizes": "192x192", "type": "image/png", "purpose": "maskable" },
    { "src": "/icons/monochrome-512.png", "sizes": "512x512", "type": "image/png", "purpose": "monochrome" }
  ],
  "shortcuts": [
    { "name": "Point of sale", "short_name": "POS", "url": "/launch/pos", "icons": [{ "src": "/icons/shortcut-pos-96.png", "sizes": "96x96" }] },
    { "name": "Orders", "url": "/launch/orders", "icons": [{ "src": "/icons/shortcut-orders-96.png", "sizes": "96x96" }] },
    { "name": "Kitchen display", "short_name": "Kitchen", "url": "/launch/kds", "icons": [{ "src": "/icons/shortcut-kds-96.png", "sizes": "96x96" }] }
  ],
  "prefer_related_applications": false
}
```

Notes on the fields:

- **`id`** is fixed. It is the app's identity, and changing it later creates a second app. Per spec, `id` falls back to `start_url` if absent, so we set it explicitly with a leading `/` [W3C Manifest §id].
- **Colours.** The manifest needs literal colours, so a tiny build-time script (`apps/web/scripts/manifest-colors.mjs`) converts the `ledger` palette's `--background` from oklch to hex. Nothing is hand-typed.
  - In `app.html` we add two `<meta name="theme-color">` tags, `media="(prefers-color-scheme: light|dark)"`, from the same token values.
  - The tenant layout updates a single theme-color meta at runtime to the active palette's `--background` when `.dark` toggles.
  - The title bar therefore matches the page. It is not a coloured brand bar.
- **Icons** are generated from the brand mark by `apps/web/scripts/icons.mjs` (sharp, dev dependency) and committed under `static/icons/`.
  - **Maskable:** the mark is scaled to fit inside the 40%-radius safe circle on a solid `--primary` fill, with no transparent pixels inside the safe zone [W3C Manifest, maskable safe zone].
  - **Monochrome:** alpha only.
  - We also add `apple-touch-icon` 180×180 (opaque, `--primary` fill) for iOS before 15.4 and as belt and braces. iOS ignores maskable.
  - `favicon.svg` stays.
- **The `<link rel="manifest">`** is rendered **only** in the `(protected)` root layout `<svelte:head>`. It is absent on `(store)`, `(public)`, `(auth)`, `/display` and the trackers, so the browser never offers install there.
  - Exception: `(auth)/login` also carries the link. Someone who opens the installed app signed out lands on login, and Chrome evaluates installability per page. Login is a staff page. **confirm**
- **Shortcuts** work on Chromium on Android, Windows, mac and ChromeOS. iOS and Firefox ignore them.

**`/launch` and `/launch/<surface>`** live at `src/routes/launch/[[surface]]/+server.ts`. It is a static route, so it wins over `(protected)/[business]`. It does a server redirect, never a page:

1. No session → `/login?returnTo=/launch/<surface>`.
2. Read the `ocopus_last_ws` cookie. It is device-scoped, `SameSite=Lax`, `HttpOnly`, has a 1-year expiry, and holds `<type>/<slug>`. `TenantShell` sets it on every tenant navigation.
3. Validate the cookie against `fetchBusinesses()`. If it's missing, or the user lost access, use the only business, or `/dashboard` (the business picker) when there are several.
4. Surface:

   | Surface | Target |
   |---|---|
   | `pos` | `…/pos/new-order`, if the capability map allows POS |
   | `orders` | `…/orders` |
   | `kds` | `…/kitchen-display/orders` |
   | none | the **last surface** if it was KDS or the hall board (`ocopus_last_surface` cookie: kiosks reopen where they were). Otherwise the role home: STAFF → POS, ACCOUNTANT → finance home, MANAGER and up → business dashboard. |

5. A surface the role can't open → the role home, with `?notice=surface-unavailable`, which shows a one-line toast.
6. `source=pwa` is kept only for analytics (standalone launch counts). It is never stored.

Both cookies are added to the storage registry (`FND-FR-75`) as **device** keys, so they survive sign-out. They contain no PII. Sign-out keeps them; a different user is still validated against their own businesses.

### 4.3 Per-business branding: options

| Option | How | Pros | Cons |
|---|---|---|---|
| **1. One platform manifest (default)** | §4.2 | Simple and cacheable. One install covers every business, which matches the business switcher. Identity is stable. | The icon reads as the platform, not the restaurant. |
| 2. Dynamic per-tenant manifest | `/b/<slug>/manifest.webmanifest`, linked from tenant layouts, with `id: "/?app=staff&b=<slug>"`, the business name and the business logo as icons | The owner sees their brand on the Home Screen | We'd have to generate opaque 192/512 maskable PNGs from arbitrary logos server-side (sharp, cache and invalidate). It means one installed app **per business**, with separate storage on iOS and separate sign-ins. The manifest swaps on client navigation between businesses, which Chromium handles inconsistently. Chrome applies name and icon changes lazily and may ask the user. **iOS snapshots the name and icon at Add-to-Home-Screen time and never updates them.** Staff switching businesses inside one app breaks the mental model. |
| 3. Hybrid | Platform manifest; the business name on the app's title (`<title>`) and splash via theme | Cheap | The splash still shows the platform icon. |

**Recommendation.** Option 1 now. Option 3's title is already true today. Option 2 becomes a post-launch item (PWA-L1) only if owners ask, and only for single-business accounts. **default — confirm**

### 4.4 The service worker (`apps/web/src/service-worker.ts`, PWA-04)

```ts
/// <reference types="@sveltejs/kit" />
/// <reference no-default-lib="true"/>
/// <reference lib="esnext" />
/// <reference lib="webworker" />
import { build, files, version } from '$service-worker';
const sw = self as unknown as ServiceWorkerGlobalScope;

const SHELL = `ocopus-shell-${version}`;
const OLD_FOREIGN = /^(workbox-|google-fonts-cache$|gstatic-fonts-cache$|sveltekit-data-cache$|api-cache$)/;
// Precache: hashed build output (minus source maps) + fonts, icons, offline page.
const PRECACHE = [
  ...build.filter((p) => !p.endsWith('.map')),
  ...files.filter((p) => /^\/(icons\/|offline\.html$|favicon\.svg$)/.test(p)),
];
const PRECACHED = new Set(PRECACHE);
```

| Request | Handling |
|---|---|
| `GET` same-origin, URL in `PRECACHED` | **CacheFirst** from `SHELL` (these are content-hashed, so they never go stale) |
| `GET` same-origin `/_app/immutable/*` not in the list (rare: a lazy chunk added by a deploy while the old SW is still active) | Network, then put into `SHELL` (still immutable and safe) |
| `/api/**`, `/api/auth/**`, `/api/customer-auth/**`, `/socket.io/**`, `/webhook/**`, any `__data.json`, any non-GET, any cross-origin | **Not intercepted** (no `respondWith`). This is true NetworkOnly: the browser handles it as if no SW existed. |
| Navigation (`request.mode === 'navigate'`) | `fetch(request)` (navigation preload enabled). **On a network error only** (not on 4xx or 5xx), respond with the cached `/offline.html`. The HTML response is **never** stored. |
| Everything else (`/manifest.webmanifest`, `/sw.js`, `static/*` not listed) | Not intercepted |

Lifecycle:

- **`install`** runs `caches.open(SHELL).addAll(PRECACHE)`. **No `skipWaiting()` here.** The new worker waits (§5.2).
- **`activate`**:
  1. Delete caches matching `OLD_FOREIGN`.
  2. Delete `ocopus-shell-*` caches **except the current one and the one immediately before it**. The N-1 rule: tabs still on the previous version can lazy-load their chunks after the switch. The server has already deleted them.
  3. Run `registration.navigationPreload.enable()`.
  4. Run `clients.claim()`. That is safe here, because nothing changes for already-loaded pages.
- **`message`**: `{type: 'SKIP_WAITING'}` → `skipWaiting()`. `{type: 'CLEAR_RUNTIME'}`, sent at sign-out, is a no-op today because we have no runtime data caches. It is kept so FND-FR-76 has a hook.
- **`push`** and **`notificationclick`** are §6.6.

**Precache budget.** CI prints the precache byte total (`PWA-11`). It warns over 4 MB and fails over 8 MB. If admin or chart chunks dominate, we move them to the "on first use" row rather than add route filtering.

**What is never in Cache Storage:** HTML, `__data.json`, any `/api` response, any image under `/media` or uploads (they may show customer-uploaded content), and the manifest. This satisfies FND-FR-99 and GAPS-55 by construction. There is no allow-list to keep in sync.

**Amended by read-layer-brief §7.3 (READ-05, part C):** the one exception is our own Cloudinary cloud's `catalog-images`, `business-logos` and `floor-plans` at the preset sizes, kept in `ocopus-img-v1` as CORS responses only (never avatars, never an opaque response). They are business-public photos (the storefront serves the same ones), pruned by reference and wiped on sign-out (`CLEAR_RUNTIME`).

### 4.5 Registration (PWA-05)

In `svelte.config.js`:

```js
kit: {
  serviceWorker: { register: false },
}
```

`register: false` matters because the default auto-registers on every page, including guest pages. Registration then happens in `$lib/pwa/register.svelte.ts`, imported by `(protected)/+layout.svelte`:

- Only `if (!dev && 'serviceWorker' in navigator && isSecureContext)`.
  - A TV opening the board over `http://<LAN-ip>` has no secure context. It gets no SW, and that's fine.
- `navigator.serviceWorker.register('/service-worker.js', { scope: '/', updateViaCache: 'none' })`.
- It exposes a rune store: `pwa.state` (`unsupported | registering | active | update-ready | error`), `pwa.waiting`, `pwa.installable` (deferred `beforeinstallprompt`), `pwa.installed` (`matchMedia('(display-mode: standalone)')` or `navigator.standalone`), and `pwa.platform` (`ios-safari | ios-other | android | desktop-chromium | firefox | safari-mac`).
- Update checks run on `visibilitychange → visible`, at most once every 30 min, plus **when SvelteKit's `updated.current` flips true**. `kit.version.pollInterval` is set to 30 min in config, so the `updated` signal works app-wide, not only on kiosk pages. On either signal we call `registration.update()`.

### 4.6 Kiosk and fullscreen (PWA-08)

| Surface | Today | Change |
|---|---|---|
| Hall board (`kitchen-display/status`), `/display/[slug]` | `useWakeLock`, `useKioskReload`, and a fullscreen toggle | `useKioskReload` also applies a waiting SW before reloading (§5.2). The hall board is under `(protected)`, so it has the SW. `/display` has no SW from us. |
| **KDS** (`kitchen-display/orders`, `KitchenDisplay.svelte`) | Fullscreen toggle only | **Add `useWakeLock()` and `useKioskReload(tz, busy)`.** `busy` = a ticket is mid-bump, or the bump animation or sound is playing. The reload preserves the station filter (it is already a device key). |
| POS | Fullscreen toggle | No kiosk reload, because a cashier is present. The update toast applies (§5.2). |

**Fullscreen.**

- The `Fullscreen` toggle uses `document.documentElement.requestFullscreen({ navigationUI: 'hide' })`. It is kept as is.
- In an installed standalone app on Android it gives true fullscreen.
- On iOS, `requestFullscreen` on the document is unsupported (iPhone) or limited (iPad), so the toggle is **hidden** when `document.fullscreenEnabled` is false. Standalone already removes the browser chrome.

**Device kiosk guidance.** The "Kitchen display" settings help (Settings › Kitchen stations) gains a short "Set up a kitchen tablet" disclosure:

- **Android:** install the app, open the KDS, use screen pinning (Settings › Security › App pinning), and set Display › Screen timeout to max. The wake lock covers the rest.
- **iPad:** Add to Home Screen, then Guided Access (Settings › Accessibility).
- **Chrome OS / Windows:** the managed kiosk mode of your device management, pointing at `/launch/kds`.

The text is static, with no new APIs.

**A KDS-only fullscreen manifest** (`display: fullscreen`, `start_url: /launch/kds`, its own `id`) is deferred to PWA-L2. **default — confirm**

### 4.7 Offline fallback page (PWA-06)

`apps/web/static/offline.html` is self-contained:

- Inline CSS uses token values copied at build by the same colour script, light and dark through `prefers-color-scheme`.
- The Solar `wifi-off` glyph is inline SVG.
- **No data and no JS** besides one `online` listener that reloads.

See §5.5 for the copy. It is served only for failed staff navigations (§4.4). The POS's in-app offline behaviour (FND §10 queue) is unchanged and lives inside the already-loaded app.

### 4.8 Headers and CDN (PWA-07)

| Path | Header | Who sets it |
|---|---|---|
| `/sw.js` | `cache-control: no-cache, no-store, must-revalidate` | the `+server.ts` route |
| `/manifest.webmanifest` | `cache-control: no-cache` | the `+server.ts` route |
| `/service-worker.js` | `cache-control: no-cache`; `service-worker-allowed: /` | Static, served before `handle`. adapter-node has no hook for it, so: (a) `node build` behind our own server sets it via a tiny wrapper (`apps/web/server.js` using `handler` from `build/handler.js` with a header middleware for this path), and (b) in the live `vite preview` setup, a `preview.headers`-style middleware plugin in `vite.config.ts` (`configurePreviewServer`). |
| `/_app/immutable/*` | `public, max-age=31536000, immutable` | adapter-node already does this |

**Cloudflare (the live tunnel).** By default Cloudflare caches `.js` at the edge, and an edge-cached `service-worker.js` would delay updates for hours.

- **Add a Cache Rule** "bypass cache" for `/service-worker.js`, `/sw.js` and `/manifest.webmanifest` on `frontend.rohitk06.in` and on the production host. This is config, not code. It is a checklist item in PWA-07 and the deploy runbook.
- Verify with `curl -sI https://frontend.rohitk06.in/service-worker.js | grep -i cf-cache-status`: it must show `BYPASS` or `DYNAMIC`.

### 4.9 Dev vs preview vs prod

| Mode | SW | Manifest | Install | Push |
|---|---|---|---|---|
| `vite dev` (:5173) | **Not registered** (`dev` guard). SvelteKit serves `/service-worker.js` in dev, but we never register it. Set `PUBLIC_PWA_DEV=1` to force registration for local debugging (module SW, Chromium only). | Served | Chrome allows install on `localhost` | Works on `localhost` (a secure context) with dev VAPID keys |
| `vite preview` (live `frontend.rohitk06.in` via Cloudflare tunnel, HTTPS) | Registered (a production build) | Served | Yes | Yes. VAPID keys are in the API env for that host. |
| `node build` (prod image) | Registered; the wrapper sets the SW headers | Served | Yes | Yes |

Deploys must be **atomic per version**: old immutable files may vanish, and the N-1 cache covers open tabs. `kit.version.name` defaults to a timestamp. We set it to the git SHA (`process.env.GIT_SHA ?? Date.now()`) so `version`, cache names and the update toast's "what changed" link agree.

### 4.10 SvelteKit 3 note

The SvelteKit 3 migration guide removes `$service-worker`:

- `version` moves to `$app/env`.
- `assets`, `immutable` and `prerendered` move to `$app/manifest`.
- The SW becomes a separate TS project (`src/service-worker/tsconfig.json` extends `$app/tsconfig/service-worker`).
- It registers as `type: 'module'`.
- Config moves to the `sveltekit()` plugin options [SvelteKit 3 migration].

Keep the SW in **one file**, with imports confined to the top 3 lines, so the migration is a 10-line change. Don't build on `$service-worker`'s `prerendered` (we have none).

---

## 5. Screens (Part A)

### 5.1 Install entry points

**UserMenu item** (`$lib/shell/UserMenu.svelte`, in the account dropdown below Theme):

| State | Render |
|---|---|
| `pwa.installed` | Hidden |
| `pwa.installable` (Chromium deferred prompt) | Item: `download` icon, **Install app**. Tap → `deferred.prompt()`. On `accepted`, toast "Installed. Open it from your home screen or app list." |
| iOS Safari, not standalone | Item **Add to Home Screen** → opens the iOS sheet (§5.3) |
| iOS other browser | Same item → the sheet, with the "Open this page in Safari first" variant |
| Firefox Windows, Safari mac | Item **Install app** → a small `Popover` with one line: "Use the app button in the address bar" / "Choose File › Add to Dock" |
| Unsupported or unknown | Hidden |

**Account › Notifications › "This device"**, at the top of `/dashboard/notifications`. It is a `SettingsSection` with two rows; the push row is §6.8.

- **App** row:
  - Label "App on this device".
  - Description: "Installed" or "Open the POS, orders and kitchen display like an app, full screen, from your home screen."
  - Trailing: `Button variant="outline" size="sm"` **Install**, or **How to install** on iOS, or the text "Installed" with a `check` icon.

**One-time hint.** On a staff surface home (POS new-order, Orders, KDS), after the 3rd staff session on the device and when `installable || ios-not-standalone`:

- An inline `Alert` (info, dismissible), **not a modal**: "Install {appName} on this device for full-screen use and order alerts." Actions **Install** and **Not now**.
- Dismissal is a device key `installHintDismissedAt`. It is never shown again, and the menu item stays. This meets FND-FR-102's persisted dismissal.
- Never on kiosk boards. Never during an open cart.

States: loading isn't applicable (synchronous checks). If `prompt()` rejects, toast "Couldn't open the install prompt. Use your browser's menu › Install app."

### 5.2 Update toast (PWA-09)

A single persistent `toast` (no timeout, bottom-right on desktop, top on mobile so it isn't under the POS bill panel).

| State | Copy | Actions |
|---|---|---|
| `update-ready`, idle page | **New version available** · "Reload to update. Takes a second." | `Button size="sm"` **Reload** · `IconButton` close ("Later": hides until the next visible→hidden→visible cycle, max once per 2 h) |
| `update-ready`, POS with a non-empty cart, an open payment, or a `syncing` offline replay | **New version available** · "We'll reload when this order is done." | **Reload when done** (the tap is the consent: sets `pendingApply`) · **Later** |
| `pendingApply` and the cart is empty / payment settled / replay idle | — | Posts `SKIP_WAITING` automatically, because the user already tapped |
| `controllerchange` in **this** tab after our tap | — | `location.reload()` once (guarded by a module flag) |
| `controllerchange` caused by **another** tab | **Updated in another tab** · "Reload to keep things in sync." | **Reload** · **Later**. The N-1 cache keeps this tab working. |
| Kiosk surfaces (KDS, hall board) | Never shown | `useKioskReload` posts `SKIP_WAITING` and waits for `controllerchange` (max 5 s), then reloads at its existing moment: 04:00 business time after 12 h, or the next quiet minute after `updated` |
| Offline when Reload is tapped | "You're offline. We'll update when you're back online." | Defers until the `online` event |

The toast's Reload is a `Button`, never a raw element. Focus is not stolen. It is announced via the toast's live region.

### 5.3 iOS "Add to Home Screen" sheet

A `Sheet` (bottom on phones, `Dialog` on iPad), titled **Add {appName} to your Home Screen**:

1. "Tap **Share** (`share` glyph) at the bottom of Safari." On iPad, the top right. On iOS 26: "Tap ••• then **Share**."
2. "Scroll and tap **Add to Home Screen** (`add-square` glyph). Keep **Open as Web App** on."
3. "Open {appName} from your Home Screen and sign in again. The app keeps its own sign-in."
4. A footnote, shown only when push is relevant: "Order alerts on iPhone and iPad work only in the Home Screen app."

There are no screenshots; the illustrations are the two Solar glyphs inline in the steps. A variant for **iOS non-Safari** (`ios-other`) adds "Open this page in Safari first" with a `CopyButton` for the URL. Primary action: **Done**.

New registry icons needed: `share` → Solar `share`, `add-square` → `add-square`, `smartphone` → `smartphone-2`, `monitor` → `monitor`. Regenerate the glyphs.

### 5.4 iOS push gating inside the sheet flow

In Account › Notifications on iOS Safari **not** standalone, the push row shows the disabled state:

- `Switch` disabled.
- Description: "On iPhone and iPad, alerts need the Home Screen app."
- Link button **How to install** → §5.3.

### 5.5 Offline page (`/offline.html`)

- Centered, max width 28 rem, `--background` page.
- `wifi-off` glyph, 32 px, in `muted-foreground`.
- **You're offline**.
- Body: "{appName} can't reach the internet. Orders you already started in the POS are saved on this device and will sync when you're back."
  - Only that statement is true at launch (FND §10). There are no counts, because we can't read IndexedDB without JS. This is a deliberate trade-off.
- `Retry` button (styled to match `Button`; plain HTML is allowed here because it is a static file outside Svelte. The guard script's scope is `src/`).
- Auto-reload on `online`.

---

## 6. Part B: web push

### 6.1 Architecture

```
domain event (order.created / order.status_changed / inventory.* / timer)
  └─ PushEventListener (@OnEvent, after commit, never throws)
       └─ webpush-fanout queue: job {event, businessId, orderId?, …}  (jobId dedupe)
            └─ FanoutProcessor: resolve recipients (role, membership, shift, prefs, quiet hours)
                 → build payload per locale (en) → one webpush-send job per subscription
                      └─ SendProcessor: web-push.sendNotification(sub, payload, {TTL, urgency, topic})
                           ├─ 201 → lastSuccessAt, failureCount = 0
                           ├─ 404 / 410 → delete subscription (cascade prefs)
                           ├─ 413 → log error (bug), no retry
                           ├─ 429 / 5xx / network → BullMQ retry (3, exp backoff 2 s), honour Retry-After
                           └─ 400 / 401 / 403 → failureCount++, VAPID misconfig alarm; disable sub at 5
```

- **Module:** `apps/api/src/modules/push/`, containing `push.module.ts`, `push.controller.ts`, `push-business.controller.ts`, `push.service.ts`, `push-events.listener.ts`, `push-recipients.ts` (pure, unit-tested), `push-payload.ts` (pure), `config/push.config.ts`, `dto/`, `index.ts`.
- **Queues** live in `src/lib/queues/`, alongside the existing processors:
  - `webpush-fanout`: attempts 3, `removeOnComplete: 500` so the jobId dedupe window is about the last 500 fan-outs.
  - `webpush-send`: attempts 3, backoff exponential 2 s; a BullMQ `limiter` of `{ max: 50, duration: 1000 }` per worker is plenty.
- The old `push` queue and `PushProcessor` are deleted in PUSH-10.
- **Library:** `web-push` (MIT). It does VAPID JWT signing and aes128gcm payload encryption. Alternative: implement on WebCrypto, but there's no reason to.

### 6.2 Event catalogue

| ID | Event | Trigger | Recipients (server-computed) | Default | TTL | Urgency | Topic / tag | Title · body | Deep link |
|---|---|---|---|---|---|---|---|---|---|
| E1 | **New QR order waiting** | `order.created` with `orderSource = customer_qr` and `status = pending_approval` | Members who **can accept it**, using the same predicate as the accept guard (`ORDER_APPROVAL_REQUIRES_MANAGER`). Today that's MANAGER and up; STAFF and up once QR brief §8 item 1 lands. STAFF must be on shift (D-B5). | On | 600 s | high | topic `qr-<businessIdShort>`; tag `qr-waiting:<businessId>` | "QR order · Table 4" · "#41 · 3 items. 2 orders waiting to accept." | `/<type>/<slug>/orders/pending-approval?focus=<orderId>` |
| E2 | **Order waiting for a manager** | (a) `order.created` `pending_approval` that only MANAGER and up can accept (online pickup/delivery; QR while the relaxation isn't live); (b) the 3-min escalation of E1 (delayed job, cancelled on accept/reject) | MANAGER and up (and owners) | On | 900 s | high | tag `approval:<orderId>` | "Waiting for a manager" · "#41 · Table 4 · waiting 3 min" | same |
| E3 | **Order ready** | `order.status_changed` → `ready` (dine-in or takeaway at the counter) | `order.staffId` (the waiter who owns it) if they're opted in and on shift. For QR orders, the **acceptor**: needs `acceptedById` recorded on accept (PUSH-05 adds it; one column). Nobody else; the hall board covers the floor. | On | 300 s | high | topic `rdy-<orderIdShort>`; tag `ready:<orderId>` | "Ready to serve · Table 4" · "#41 is ready at the pass." | `/<type>/<slug>/orders/<orderId>` |
| E4 | **Stock count variance** | `inventory.count_variance_alert` (existing) | Owners (as today) | On | 21 600 s | normal | tag `count:<countId>` | "Count C-12 posted" · "Total variance is over your alert limit. Open the variance report." (no amount) | `/<type>/<slug>/inventory/variance?count=<countId>` |
| E5 | **Low stock** | `catalog.stock_state` → `low` or `out` | MANAGER and up with `inventory:read` | **Off** | 21 600 s | low | tag `stock:<businessId>` (one rolling notification) | "Low stock" · "3 items are low: Paneer, Milk, +1." Item names are catalogue data, not PII. | `/<type>/<slug>/inventory/stock?filter=low` |

Per-event rules:

- **E1 coalescing.** The fan-out reads the current `pending_approval` QR count for the body. A second order within the TTL replaces the undelivered push (Topic) and the displayed one (tag, `renotify: true` so it chimes again).
- **E5 throttling.** At most one per item per business day. Changes within 10 min are batched with a delayed job keyed `stock:<businessId>`.
- **Not at launch:**
  - **Cash drawer.** "Drawer still open after closing" needs a scheduler, and "variance at close" happens with the manager present. Revisit with Finance. **confirm**
  - Reservations and waitlist, new online delivery orders (delivery is deferred), payments.
- **Gating.** Each event is offered only when its feature is on: E1 needs QR ordering, E4 and E5 need inventory (`@RequireBusinessFeature` slugs from `feature-registry.ts`). It is also checked at send time.
- **Money.** No event carries a money total (memory: staff never see totals; lock screens are public).

### 6.3 Recipient resolution (pure, `push-recipients.ts`)

For each `(event, businessId, order?)`:

1. Find active `BusinessUser` rows for the business with the event's role set. Business suspended or deleted → nobody.
2. Join each user's subscriptions that have a `push_subscription_businesses` row for this business with `enabled` and `events[event]` true.
3. **Shift rule (D-B5):** for STAFF and E1/E3, keep only users with an open `StaffShift` (`clockOutAt IS NULL`). If the business has had no shifts in 30 days, fall back to "within opening hours" (`business-hours.util.ts`).
4. **Quiet hours (D-B6):** drop device rows whose window contains `now` in the business timezone.
5. **Self-suppression:** E3 is never sent to the user who marked it ready. E1/E2 are never sent to the user who placed a staff-side order (not applicable to QR).
6. **Per-user cap:** at most **30 pushes per user per business per hour**. Over the cap, one summary push is sent instead ("12 more alerts. Open {appName}.") and the rest are dropped. Tracked in Redis (`INCR` with a 1 h TTL).
7. **Per-business cap:** 1 000 pushes per hour. Above that, log a warning and stop (abuse brake, for example a QR spam storm; the QR blocklist is the first line).

### 6.4 Data model: hand-authored migration (PUSH-01)

`apps/api/prisma/migrations/20261112100000_web_push/migration.sql`. Hand-authored because of dev-DB drift: never `prisma migrate dev`. Then run `prisma generate`, `prisma db execute`, and `prisma migrate resolve --applied`. **Not applied to staging or prod from this branch.**

```sql
BEGIN;

-- One row per push subscription: a browser profile (webpush) or a native app install (fcm / apns).
-- Channels per the native apps brief §6.2 (D-N5), so native push needs no second migration.
CREATE TABLE "push_subscriptions" (
  "id"               TEXT PRIMARY KEY,
  "user_id"          TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "channel"          TEXT NOT NULL DEFAULT 'webpush', -- webpush | fcm | apns
  "address_hash"     TEXT NOT NULL,             -- sha256(endpoint) for webpush, sha256(token) for fcm/apns, hex; lookup + uniqueness
  "endpoint"         TEXT,                      -- webpush only: encryptField(endpoint)  (D-B12)
  "p256dh"           TEXT,                      -- webpush only: public key, base64url
  "auth"             TEXT,                      -- webpush only: encryptField(auth secret)
  "token_ciphertext" TEXT,                      -- fcm/apns only: encryptField(FCM registration token or APNs device token)
  "app_version"      TEXT,                      -- native only: "1.4.0 (142)"; null for browsers
  "device_id"        TEXT,                      -- native only: the paired device (TAURI-03 `devices`); null for browsers. FK added by the TAURI-03 migration, which creates `devices`
  "expiration_time"  TIMESTAMP(3),
  "device_label"     TEXT NOT NULL,             -- "Pixel 8 · Chrome", user-editable, ≤ 60 chars
  "platform"         TEXT NOT NULL,             -- android | ios | ipados | macos | windows | linux | chromeos | other
  "browser"          TEXT,                      -- webpush only: chrome | edge | firefox | safari | samsung | other; null for native
  "standalone"       BOOLEAN NOT NULL DEFAULT false,
  "last_success_at"  TIMESTAMP(3),
  "last_failure_at"  TIMESTAMP(3),
  "failure_count"    INTEGER NOT NULL DEFAULT 0,
  "disabled_at"      TIMESTAMP(3),              -- set after 5 consecutive non-410 failures
  "created_at"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"       TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ps_channel" CHECK ("channel" IN ('webpush', 'fcm', 'apns')),
  CONSTRAINT "ps_channel_shape" CHECK (
    ("channel" = 'webpush' AND "endpoint" IS NOT NULL AND "p256dh" IS NOT NULL AND "auth" IS NOT NULL
                           AND "browser" IS NOT NULL AND "token_ciphertext" IS NULL)
    OR
    ("channel" IN ('fcm', 'apns') AND "token_ciphertext" IS NOT NULL
                           AND "endpoint" IS NULL AND "p256dh" IS NULL AND "auth" IS NULL)
  )
);
CREATE UNIQUE INDEX "push_subscriptions_address_hash_key" ON "push_subscriptions"("address_hash");
CREATE INDEX "push_subscriptions_user_id_idx" ON "push_subscriptions"("user_id");
CREATE INDEX "push_subscriptions_device_id_idx" ON "push_subscriptions"("device_id");

-- Per-business preferences for one device. Tenant-scoped by restaurant_id.
CREATE TABLE "push_subscription_businesses" (
  "subscription_id"  TEXT NOT NULL REFERENCES "push_subscriptions"("id") ON DELETE CASCADE,
  "restaurant_id"    TEXT NOT NULL REFERENCES "restaurants"("id") ON DELETE CASCADE,
  "enabled"          BOOLEAN NOT NULL DEFAULT true,
  "events"           JSONB NOT NULL DEFAULT '{}',   -- {"qr_waiting":true,"manager_approval":true,…}
  "quiet_start"      TEXT,                          -- "22:00" business tz, null = off
  "quiet_end"        TEXT,                          -- "07:00"
  "created_at"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"       TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("subscription_id", "restaurant_id"),
  CONSTRAINT "psb_quiet_pair" CHECK (("quiet_start" IS NULL) = ("quiet_end" IS NULL)),
  CONSTRAINT "psb_quiet_fmt"  CHECK ("quiet_start" IS NULL OR ("quiet_start" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "quiet_end" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'))
);
CREATE INDEX "push_subscription_businesses_restaurant_id_idx" ON "push_subscription_businesses"("restaurant_id");

-- E3 for QR orders: who accepted it (PUSH-05).
ALTER TABLE "orders" ADD COLUMN "accepted_by_id" TEXT REFERENCES "users"("id") ON DELETE SET NULL;

COMMIT;
```

- **Channels (native brief §6.2).** Phase B only writes `channel = 'webpush'`. The `fcm` and `apns` columns stay empty until the native apps ship (NAT-02); they exist now so that work needs no migration of this table. `address_hash` replaces the old `endpoint_hash` name: the same SHA-256 lookup, over the endpoint for web push and over the token for FCM/APNs. PUSH-02 accepts a body discriminated by `channel`, and the SSRF allow-list applies to `webpush` only (FCM/APNs tokens are opaque and are sent to fixed Google/Apple hosts). PUSH-04's sender is one interface with one implementation per channel.
- The `events` JSON keys are validated against a server-side `PUSH_EVENTS` constant. A missing key means the event's default.
- **Multi-business users:** one subscription, many rows. Rows are created **only** for businesses the user opts in to on that device.
- **Membership removal:** when a `BusinessUser` is removed or suspended, delete that user's rows for that business (team service hook). Membership is also re-checked at send time (§6.3 step 1), so a missed hook can't leak.
- **Same browser, new user:** `PUT /push/subscriptions` with an `address_hash` owned by another user **transfers** the row: `user_id` is replaced and all business rows are deleted. The browser endpoint belongs to whoever is signed in and asking. Sign-out unsubscribes anyway (§6.9).
- **Later migration (PUSH-10):** drop `device_tokens`. That happens after the Firebase code is removed, as a separate migration.

### 6.5 API (PUSH-02, PUSH-03)

All endpoints sit under the global prefix `api/v1`, behind the standard guard stack. Rate limits use the 3-tier throttler plus `@Throttle` where noted.

**User-scoped** (`push.controller.ts`, `@Controller('push')`; session required; no business):

| Method | Path | Body / query | Returns | Notes |
|---|---|---|---|---|
| `GET` | `/push/config` | — | `{ enabled: boolean, vapidPublicKey: string \| null }` | `enabled = false` when VAPID env is missing. The UI then hides push (GAPS-40: never a fake toggle). |
| `PUT` | `/push/subscriptions` | `UpsertPushSubscriptionDto` | `PushDeviceDto` | Upsert by `address_hash`; transfer rule §6.4. `@Throttle` 10/min per user. Max **10 subscriptions per user**; the oldest by `last_success_at` is evicted. |
| `GET` | `/push/subscriptions` | — | `PushDeviceDto[]` | The caller's devices. **Never returns the endpoint or keys.** |
| `PATCH` | `/push/subscriptions/:id` | `{ deviceLabel }` | `PushDeviceDto` | The owner only |
| `DELETE` | `/push/subscriptions/:id` | — | `204` | The owner only. Used for "Remove device" and sign-out. |
| `DELETE` | `/push/subscriptions` | `{ endpoint }` | `204` | Sign-out path when the client has the endpoint but lost the id. Hashed server-side. |
| `POST` | `/push/subscriptions/:id/test` | — | `{ queued: true }` | `@Throttle` 3/min. A notification "Test alert. Alerts are working on this device." with no business data. |

**Business-scoped** (`push-business.controller.ts`, `@Controller('business/:businessId/push')`, so `BusinessAccessGuard` enforces membership and sets `req.businessUser`; `@BusinessRoles(STAFF, ACCOUNTANT, MANAGER, RESTAURANT_OWNER, FRANCHISE_OWNER)`):

| Method | Path | Body | Returns | Notes |
|---|---|---|---|---|
| `GET` | `/business/:businessId/push/subscriptions/:id` | — | `PushBusinessPrefsDto` | `404` if the subscription isn't the caller's. `events` lists **only events this role can receive and whose feature is on**, each with its default and current value. |
| `PUT` | `/business/:businessId/push/subscriptions/:id` | `UpdatePushBusinessPrefsDto` | `PushBusinessPrefsDto` | Creates or updates the row. Unknown event keys or events not allowed for the role → `400 PUSH_EVENT_NOT_ALLOWED`. |
| `DELETE` | `/business/:businessId/push/subscriptions/:id` | — | `204` | Turns this business off on this device |

Every query filters by `restaurantId = :businessId` and `subscription.userId = session.user.id`.

DTOs (class-validator; mirrored into `packages/contract`):

```ts
class PushKeysDto { @IsBase64Url() @Length(80, 100) p256dh: string; @IsBase64Url() @Length(16, 32) auth: string; }
class UpsertPushSubscriptionDto {
  @IsUrl({ protocols: ['https'], require_tld: true }) @MaxLength(1024) endpoint: string;   // + allow-list of push-service hosts (below)
  @ValidateNested() @Type(() => PushKeysDto) keys: PushKeysDto;
  @IsOptional() @IsInt() expirationTime?: number | null;
  @IsString() @MaxLength(60) deviceLabel: string;
  @IsIn(PLATFORMS) platform: Platform; @IsIn(BROWSERS) browser: Browser; @IsBoolean() standalone: boolean;
}
interface PushDeviceDto { id; deviceLabel; platform; browser; standalone; createdAt; lastSuccessAt; failureCount; disabled: boolean; businessIds: string[] }
class UpdatePushBusinessPrefsDto {
  @IsBoolean() enabled: boolean;
  @IsObject() events: Partial<Record<PushEventKey, boolean>>;
  @IsOptional() @Matches(HHMM) quietStart?: string | null; @IsOptional() @Matches(HHMM) quietEnd?: string | null;
}
interface PushBusinessPrefsDto { businessId; enabled; quietStart; quietEnd; timezone; events: { key: PushEventKey; label: string; description: string; enabled: boolean; default: boolean }[] }
```

- **Endpoint allow-list (SSRF guard).** We POST to whatever URL a client gives us, so we accept only the known push services: `*.googleapis.com` (FCM web push: `fcm.googleapis.com`), `*.push.services.mozilla.com`, `*.notify.windows.com`, `*.push.apple.com` (`web.push.apple.com`). Anything else → `400 PUSH_ENDPOINT_NOT_ALLOWED`. The list lives in `push.config.ts`.
- **Env** (documented in `apps/api/.env.example`; zod-validated at boot):
  - `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` (base64url P-256; generate once with `npx web-push generate-vapid-keys`; **never log**).
  - `VAPID_SUBJECT` (`mailto:` the support address, or the https site URL; Apple rejects a missing or invalid subject).
  - Optional `PUSH_ENABLED=false` kill switch.
  - Rotating keys invalidates every subscription. The client detects a mismatched `applicationServerKey` and resubscribes (§6.7).

### 6.6 Payload and service-worker handling (PUSH-06)

The payload is ≤ 1 KB JSON, encrypted aes128gcm by `web-push`. It uses the **Declarative Web Push** shape, so Safari 18.4+ can show it without our SW, and our SW handles it everywhere else:

```json
{
  "web_push": 8030,
  "notification": {
    "title": "QR order · Table 4",
    "body": "#41 · 3 items. 2 orders waiting to accept.",
    "navigate": "https://app.example.com/restaurant/spice-route/orders/pending-approval?focus=ord_…",
    "tag": "qr-waiting:biz_…",
    "lang": "en",
    "silent": false,
    "app_badge": "2"
  },
  "ocopus": { "v": 1, "event": "qr_waiting", "businessId": "biz_…", "orderId": "ord_…", "sentAt": 1760000000000 }
}
```

`navigate` is built server-side from `primaryFrontendUrl()` plus a route we own. It is never derived from client input.

**`push` handler:**

1. Parse the payload. If it is malformed, show "New alert. Open {appName}." (never skip showing).
2. `clients.matchAll({ type: 'window', includeUncontrolled: true })`. A client that is **focused and visible** and whose URL is under `/<type>/<slug>/` for this business counts as "in app".
3. `showNotification(title, { body, tag, renotify: true, icon: '/icons/icon-192.png', badge: '/icons/monochrome-96.png', data: { url: navigate, ...ocopus }, silent: inApp, timestamp: sentAt })`.
4. If in app, `postMessage({ type: 'push', ...ocopus })` to that client. `ApprovalAlerts` then shows its existing toast and invalidates queries. The socket has usually done it already, so the message dedupes on `orderId`.
5. `navigator.setAppBadge?.(app_badge)` where supported.
6. Wrap everything in `event.waitUntil(...)`.

**`notificationclick`:**

1. `notification.close()`.
2. Compute `url = new URL(data.url)`. Reject it if it isn't same-origin; fall back to `/launch`.
3. If a window client exists under scope, `focus()`, then `postMessage({ type: 'navigate', url })`. The page calls `goto()`, keeping SPA state (POS cart). If the page doesn't answer within 1 s, `client.navigate(url)`.
4. Otherwise `clients.openWindow(url)`. On iOS this opens the Home Screen app.
5. If the session has expired, the protected layout redirects to `/login?returnTo=…` via `safeReturnTo` (FND).

There is also a **`pushsubscriptionchange`** handler (Firefox fires it; others rarely). It resubscribes with the stored `applicationServerKey` and `PUT`s the new endpoint, using the old endpoint to find the row. Elsewhere the client does this on app start (§6.7).

### 6.7 Client subscription logic (PUSH-07)

This is `$lib/pwa/push.svelte.ts` plus `client-core` contract calls.

- **`supported`** = `'PushManager' in window && 'Notification' in window && serviceWorker` registered and active, and `GET /push/config` enabled. On iOS it also requires `pwa.installed`.
- **Turn on** (always from a click):
  1. `Notification.requestPermission()`.
  2. If granted, `registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })`.
  3. `PUT /push/subscriptions` with a label from UA-CH or UA, for example "Pixel 8 · Chrome" or "iPhone · Home Screen app".
  4. Store the subscription id as device key `pushSubscriptionId`.
  5. `PUT /business/:id/push/subscriptions/:sid` for the **current business**, with role defaults.
- **On app start** (staff layout, when permission is `granted`):
  - `pushManager.getSubscription()`. If it is null, or its `options.applicationServerKey` differs from the config key, resubscribe silently and PUT (permission is already granted, so no prompt).
  - If permission is `denied`, show the denied state. Never prompt again.
  - Re-PUT once a day so `updated_at` reflects liveness.
- **Turn off for this business:** `DELETE /business/:id/push/subscriptions/:sid`.
- **Turn off on this device:** `subscription.unsubscribe()`, then `DELETE /push/subscriptions/:sid`, then clear the device key.

### 6.8 Screen: Account › Notifications › "Alerts on this device" (PUSH-08)

It lives in the "This device" section of `/dashboard/notifications`, under the App row (§5.1). It is labelled "on this device" (FND-FR-78). Layout: one `SettingsSection`, rows separated by borders, with no nested cards.

**Row "Order alerts on this device"** (`bell` icon):

| State | Description text | Control |
|---|---|---|
| Loading | — | `Skeleton` (row-shaped) |
| Push not configured (`enabled: false`) | Whole row hidden | — |
| Unsupported browser | "This browser can't show alerts." | none |
| iOS, not installed | "On iPhone and iPad, alerts need the Home Screen app." | `Button variant="link"` **How to install** → §5.3 |
| `default` permission | "Get a notification for new QR orders and orders that are ready, even when {appName} is closed." | `Button size="sm"` **Turn on** |
| Requesting | — | `Button` with `Spinner`, disabled |
| `denied` | "Alerts are blocked for this site. Allow notifications in your browser or system settings, then reload." Plus a platform-specific one-liner (Chrome: lock icon › Site settings; iOS: Settings › Notifications › {appName}). | none |
| Granted and subscribed | "On · {deviceLabel}" | `Button variant="outline" size="sm"` **Send test** · `Button variant="ghost" size="sm"` **Turn off** |
| Subscribe error | `Alert` destructive inline: "Couldn't turn on alerts. Try again." | **Try again** |

**Per-business block** (shown when subscribed). One `Field.Field` group per business the user belongs to, ordered current business first:

- **Header row:** `BusinessMark` + business name + `Switch` "Alerts from {business}".
- **When on**, a list of `Switch` rows, one per allowed event, with label and description:
  - "New QR orders": "When a table orders and it's waiting for someone to accept."
  - "Waiting for a manager": "Orders only a manager can accept, and QR orders still waiting after 3 minutes." (MANAGER and up)
  - "Order ready": "When an order you took is ready at the pass."
  - "Stock count variance": "When a posted count is over your alert limit." (owners)
  - "Low stock": "Once a day per item, when stock runs low." (MANAGER and up, off by default)
- **Footnote** for STAFF (from D-B5): "You'll get order alerts only while you're clocked in." Or "…during opening hours" when the business doesn't use clock-in.
- **Quiet hours:** `Switch` "Quiet hours". When on, two `TimeInput` fields (`Field.Label` "From" and "To"), shown in the business timezone with a `Field.Description` "Times are in {business timezone}. No alerts on this device during these hours."
- Each change saves immediately, with an optimistic `Switch` that rolls back with a toast on error. No page Save button; this matches the existing pattern for toggles.
- **Loading:** a `Shimmer` that mirrors two placeholder business blocks.
- **Error:** an `ErrorState` with retry, inside the block only (FND-FR-34).

**Sub-section "Other devices"** (collapsible, shown when there is more than one device): a list of `deviceLabel` · platform glyph (`smartphone` / `monitor`) · "Last alert 2 h ago" or "Not reached since 3 Oct" (when `failureCount > 0`), each with an `IconButton` **Remove** (`trash`, confirm dialog: "Stop alerts on {label}?").

**Discoverability.** The business shell's UserMenu gets "Notifications on this device", which links to `/dashboard/notifications#device`. The one-time install hint (§5.1) mentions alerts. **No permission prompt is ever shown on page load.**

### 6.9 Sign-out and identity switch

Amend `FND-FR-76` with a new step **2b**, run before the staff `signOut`:

1. If `pushSubscriptionId` exists, `DELETE /push/subscriptions/:id`. This is best effort, with a 3 s timeout.
2. Then `subscription.unsubscribe()`.
3. Then remove the device key.

If the API call fails (offline), the server prunes the row later through the transfer rule, or through a `410` once the browser has unsubscribed. Impersonation start and stop do the same, so an admin never receives the impersonated user's alerts.

### 6.10 Delivery reliability

- **TTL** per event (§6.2). Stale alerts are worse than none: an "order ready" push 20 min late is noise.
- **Urgency.** `high` for E1–E3 lets Android deliver in Doze. `normal` or `low` for inventory [RFC 8030 §5.3].
- **Topic** (≤ 32 base64url chars) replaces undelivered pushes per business or order [RFC 8030 §5.4].
- **What is not guaranteed.** Push is a nudge, not the system of record. Orders still surface via socket, poll fallback (FND-FR-60) and in-app chimes. Desktop delivery needs the browser running, and Android battery savers can delay delivery. Settings copy never promises delivery ("You'll usually get…" is avoided; we just describe the trigger).
- **Observability.** Counters per event: `push_sent`, `push_pruned_410`, `push_failed{status}`. The admin monitoring page gets a single "Web push" tile (sent and failure rate, 24 h) in a later admin pass. The **`/test` endpoint** gives staff a self-check.

### 6.11 Firebase: retire (PUSH-10)

Remove:

- `FirebasePushProvider`
- `firebase-admin` from `apps/api/package.json`
- `FIREBASE_PROJECT_ID`, `FIREBASE_PRIVATE_KEY`, `FIREBASE_CLIENT_EMAIL` from config and `.env.example`
- the `push` queue and `PushProcessor`
- the `device-token` endpoints and DTOs
- `NotificationService.sendPush`. `InventoryNotificationListener` moves to the push module's E4.
- the MCP `notification.tools.ts` references, if any touch push

Then drop `device_tokens` (migration `…_drop_device_tokens`). `NotificationLog` stays, used by SMS and email, and push fan-out summaries per D-B13.

The `channel` comment is updated: `twilio | resend | webpush`.

---

## 7. Security and privacy

| Topic | Rule |
|---|---|
| Cached data | The SW never stores HTML, `__data.json`, `/api/**` or media. Only content-hashed build assets, fonts, icons and `offline.html` are stored. This holds by construction (§4.4) and is tested (PWA-10). |
| Old SW | The kill-switch removes the old `api-cache` and `sveltekit-data-cache`, which today can hold another user's or tenant's responses (§1.2). |
| Sign-out | Runtime caches: none to clear, but the hook is kept. The push subscription is deleted server-side and unsubscribed locally (§6.9). Device keys stay. |
| Push payload | Daily order number, table label, item count, waiting count, store item names (E5). **No customer name, phone, address, order items, notes or amounts.** No `Customer` data ever enters the push path, so it is outside the PII-encryption boundary. Payloads are encrypted end to end (aes128gcm). The push service sees only size, TTL, urgency and topic, and topics are random-looking short ids, not order numbers. |
| Lock screen | Copy assumes the screen is visible to anyone at the counter. Nothing in it is worth stealing. No action buttons (D-B9). |
| Subscription secrets | `endpoint` and `auth` are encrypted at rest (D-B12). The endpoint is never returned by the API or logged. Logs reference subscription ids. VAPID private key in env only, never logged. Key rotation is a runbook step. |
| SSRF | The endpoint host is allow-listed (§6.5). |
| Tenant isolation | Business prefs live behind `business/:businessId/…` with `BusinessAccessGuard`. Every query is scoped by `restaurantId` **and** `userId`. Recipients are recomputed from live membership and roles at send time. Membership removal deletes rows. |
| Role and money | Events offered per role. Server-side `PUSH_EVENT_NOT_ALLOWED`. STAFF never get money (memory: staff see only accessible; no totals). |
| Abuse | QR spam can't fan out unbounded: per-user 30/h and per-business 1 000/h caps, on top of the existing QR blocklist, seated-table gate and limits. |
| Deep links | Built server-side. In the SW they are checked same-origin, and in the page through `safeReturnTo`. |
| Consent | Push is opt-in per device, per business and per event, from a user gesture. Prompts are never on load. Data minimisation suits DPDP-style expectations. There is no marketing push; push is operational only. Marketing consent is not involved. |
| CSP | The SW is same-origin. No `worker-src` changes are needed beyond `'self'`. Add `manifest-src 'self'` when the CSP lands (FND-FR-107). |

---

## 8. Part C: offline POS (outline only, no build items)

**Where we are.** FND §10 already specifies a warm-offline queue for **POS order creation only**:

- an IndexedDB queue keyed by user and business
- idempotency keys (BE-01)
- `pending → syncing → synced | failed`
- a single replayer across tabs
- a re-priced total shown after sync
- **no offline payments** (Q44/Q72)

There is no cold offline boot. This brief adds a precached shell, which makes a *warm* app resilient to lazy-chunk loads while offline. It still doesn't let a cold start reach the POS offline, because the POS route's `load` needs the API.

**Why "real" offline POS is big.**

1. **Cold boot.** The POS route would need a client-only load path reading a menu snapshot from IndexedDB, plus a session cached offline. That conflicts with "never cache HTML with session data" and with Better Auth cookie sessions. Doing it means a separate offline shell route and a signed, expiring offline grant per device.
2. **Idempotent sync of more than orders.** Offline payments (cash at least) need their own idempotency keys. The server must accept order and payment pairs in order, and replays must tolerate partial success (order created, payment failed).
3. **Conflicts.** Prices, modifiers, taxes and item availability can change while a device is offline. The server re-prices (a money-path rule). The cashier then has to settle a re-priced order with a customer who has already left. Table state can collide too: two devices seat or move the same table. That needs per-entity merge rules or server-wins with a visible conflict queue.
4. **Stock.** Inventory deductions happen in the order transaction. Offline sales can oversell, so we need deferred deduction with negative-stock tolerance and a variance trail.
5. **Invoice numbering.** GST invoice numbers must be sequential with no gaps per series. Offline devices can't draw from the server sequence, so we need per-device sub-series (`<device>-<n>`), or numbering at sync time with an offline "draft receipt" that is not a tax invoice. That is a compliance decision (Finance and GST).
6. **Payments.** UPI and card need the network. Offline is cash only, with cash-drawer reconciliation across devices and a hard cap per offline period.
7. **Security.** Offline data (menu with prices, queued orders with customer names or phones) on shared tablets needs encryption at rest in IndexedDB, wipe on sign-out, and a maximum offline age.
8. **Testing.** Airplane-mode E2E, multi-device conflict fixtures, clock skew, and long soak runs.

**What it would take** (rough phases, for a future PRD):

- (1) cold-boot offline shell plus device offline grant
- (2) offline cash payments with keys (revives FND-FR-72)
- (3) the invoice-numbering decision and implementation
- (4) deferred stock with an oversell report
- (5) a conflict UI
- (6) device management (named devices, remote wipe)

**Estimate:** 4–6 agent phases plus a compliance review. **Not planned.**

---

## 9. Testing

**Playwright** (`apps/web/tests/pwa/*.spec.ts`), run against `vite build && vite preview` (the SW needs a build), Chromium project:

| Test | Asserts |
|---|---|
| `kill-switch.spec` | Pre-register a fixture Workbox-like SW at `/sw.js` with caches `api-cache` and `workbox-precache-v2-x`. Swap the route to the kill-switch and reload. `navigator.serviceWorker.getRegistrations()` is empty after activation, `caches.keys()` has neither old cache, and **the page wasn't reloaded** (a window marker survives). |
| `sw-cache-scope.spec` | Sign in as user A, browse POS, Orders and Settings. Then `caches.keys()` → only `ocopus-shell-<version>`. Every cached request URL matches `/_app/immutable/` or the listed static files. **No URL containing `/api`, `__data.json`, or `text/html` content-type.** |
| `sw-not-on-guest.spec` | Fresh context: open `/order/<slug>/<table>` and `/display/<slug>`. No registration and no `<link rel=manifest>`. |
| `offline-fallback.spec` | Warm staff session, then `context.setOffline(true)`, then a hard navigation to `/…/orders`. The offline page renders with "You're offline". Going online reloads it. A 500 from the server is **not** replaced by the offline page. |
| `update-flow.spec` | Build v1 and serve it. Rebuild v2 with a changed `version` and serve it. Trigger `registration.update()`. The toast appears and the waiting worker exists. With a POS cart, the toast says "when this order is done", and Reload-when-done applies only after the cart clears. On tap → `controllerchange` → one reload. A second tab shows "Updated in another tab". The N-1 cache still exists. |
| `kiosk-update.spec` | KDS with fake timers at 03:59 → 04:00 business time and a waiting worker: it reloads once, the waiting worker becomes active, and no toast was shown. |
| `manifest.spec` | `GET /manifest.webmanifest` is valid JSON with name = `PUBLIC_APP_NAME`, a fixed `id`, maskable 512, 3 shortcuts and `cache-control: no-cache`. The icon files exist with the stated sizes (decode PNG headers). |
| `launch.spec` | `/launch` signed out → login with returnTo. STAFF → POS. Manager → dashboard. `/launch/kds` for a role without KDS → role home with the notice. A stale `ocopus_last_ws` for a lost business → picker. |
| `push-subscribe.spec` | Chromium with `permissions: ['notifications']`. Turn on → `PUT /push/subscriptions` body shape (endpoint is https, keys present). Business row created. Turn off → DELETE plus `getSubscription()` null. Sign out → DELETE called. iOS emulation (`userAgent` iPhone, not standalone) → "needs the Home Screen app" state, and **no `requestPermission` call**. |
| `push-handler.spec` | Dispatch a synthetic push into the SW via CDP (`ServiceWorker.deliverPushMessage`) with a fixture payload. `registration.getNotifications()` has the title and tag. Focused app tab → notification `silent` and the page receives the `push` message. Click (via `notificationclick` dispatch in the SW) → the tab navigates to the deep link. A malformed payload still shows the generic notification. |

**Lighthouse and installability** (CI job `web-pwa-audit`, against preview):

- Lighthouse 12 removed the PWA category and its installability audits. Installability is therefore checked through Chrome DevTools Protocol from Playwright instead:
  - `Page.getInstallabilityErrors` must return an empty list on `/login` and on a staff page, and a non-empty list on `/order/<slug>/<table>` (no manifest there, by design).
  - `Page.getAppManifest` must parse with no errors and resolve `id`.
- `@lhci/cli` still runs the performance and best-practices categories on `/login` and the POS, so we see the SW's effect on repeat loads.
- The **precache size report** is a separate script (`PWA-11`).

**API unit tests** (Jest, `test-author` conventions):

- `push-recipients.spec`:
  - role sets per event
  - STAFF off-shift exclusion, with the hours fallback
  - quiet hours across midnight (22:00–07:00)
  - disabled business row
  - event toggle default vs explicit
  - membership removed / suspended business → nobody
  - self-suppression
  - per-user cap → summary
- `push-payload.spec`:
  - **no PII**: a fixture order with a customer name and phone → the payload JSON contains neither, nor any amount
  - deep link built from `primaryFrontendUrl`
  - topic ≤ 32 base64url characters
  - size < 1 KB
- `send.processor.spec`: 201 updates `last_success_at`; 404/410 delete; 429/5xx rethrow (retry); 401/403 increments and disables at 5; 413 no retry.
- `push.controller.spec` / `push-business.controller.spec`:
  - ownership checks (another user's id → 404)
  - endpoint allow-list
  - transfer on an existing `address_hash`
  - `PUSH_EVENT_NOT_ALLOWED` for a STAFF asking for E4
  - tenant scoping (business B prefs not readable via business A route)
- An E2E smoke (`test:e2e` backend): create a QR order → a fan-out job is queued with the expected recipients (with `web-push` mocked).

---

## 10. Build items

Each phase is sized for one agent, with one PR into `dev`. Phase A must ship before B; A1 ships first on its own because it is a security fix.

### Phase A1: retire the old SW (1 small agent; ship immediately)

| ID | Item | Done when |
|---|---|---|
| PWA-01 | `src/routes/sw.js/+server.ts` kill-switch (§4.1) with no-store headers and a hit counter log | `kill-switch.spec` green; `curl -I /sw.js` → 200, `no-store` |
| PWA-07a | Cloudflare Cache Rule bypass for `/sw.js` (runbook entry plus a one-time manual step on `frontend.rohitk06.in`; agent documents, the user applies) | `cf-cache-status` not `HIT` |

### Phase A2: installable shell (1 agent)

| ID | Item | Done when |
|---|---|---|
| PWA-02 | Icon pipeline `scripts/icons.mjs` (sharp, dev dep): any 192/512, maskable 192/512 (safe zone), monochrome 96/512, apple-touch 180, shortcut 96 ×3; committed to `static/icons/`. Colour script `scripts/manifest-colors.mjs` (oklch → hex from `ledger`). | Icons pass maskable.app preview by eye; sizes asserted by `manifest.spec` |
| PWA-03 | `/manifest.webmanifest` route; manifest link in `(protected)` layout and `(auth)/login`; theme-color metas (light/dark) and runtime update on palette/dark change; `apple-touch-icon` | `manifest.spec`, `sw-not-on-guest.spec` (manifest part) |
| PWA-03b | `/launch/[[surface]]` redirect route; `ocopus_last_ws` / `ocopus_last_surface` device cookies set by `TenantShell`; storage registry entries | `launch.spec` |
| PWA-04 | `src/service-worker.ts` per §4.4 (precache, N-1, navigation fallback, OLD_FOREIGN cleanup, message handler); `static/offline.html` (PWA-06) | `sw-cache-scope.spec`, `offline-fallback.spec` |
| PWA-05 | `kit.serviceWorker.register: false`; `kit.version` = git SHA, `pollInterval` 30 min; `$lib/pwa/register.svelte.ts` rune store (state, installable, installed, platform) registered from `(protected)/+layout.svelte` in prod only | Registration only on staff pages; `sw-not-on-guest.spec` |
| PWA-07 | SW headers: preview middleware in `vite.config.ts` and the `node build` wrapper (`server.js`); runbook Cloudflare rule for `/service-worker.js` and `/manifest.webmanifest` | `curl -I` checks in the runbook; Playwright header assertion |

### Phase A3: install, update and kiosk UX (1 agent)

| ID | Item | Done when |
|---|---|---|
| PWA-08 | KDS: `useWakeLock` and `useKioskReload` in `KitchenDisplay.svelte` with a `busy` predicate; `useKioskReload` applies the waiting SW before reload; fullscreen toggle hidden when `!document.fullscreenEnabled`; "Set up a kitchen tablet" help in Settings › Kitchen stations | `kiosk-update.spec`; 12 h soak per PUB-NFR (timers and listeners stable) |
| PWA-09 | Update toast with the state table in §5.2, incl. the POS defer predicate (cart non-empty, payment open, replay syncing) exported from POS and offline modules | `update-flow.spec` |
| PWA-10 | Install entry points: UserMenu item, Account › Notifications "This device › App" row, the one-time hint with device-key dismissal, the iOS sheet (§5.3) and its variants; new icon registry entries `share`, `add-square`, `smartphone`, `monitor` | Screens at 375×812, 768×1024 and 1440×900, light and dark; axe clean; `ui-convention-enforcer` clean |
| PWA-11 | CI: precache size report (warn at 4 MB, fail at 8 MB); Lighthouse audits job (§9) | CI job green on `dev` |

### Phase B1: push backend (1 agent)

| ID | Item | Done when |
|---|---|---|
| PUSH-01 | Migration `…_web_push` (§6.4, with the `channel`/token columns from the native brief §6.2) via `prisma-migration-author` protocol; Prisma models `PushSubscription`, `PushSubscriptionBusiness`, `Order.acceptedById` | `prisma generate` and `tsc` clean; the PR notes it is not applied to staging or prod |
| PUSH-02 | `modules/push`: config (zod VAPID env, allow-list), `push.controller` (user-scoped) and `push-business.controller` (business-scoped) per §6.5; DTOs; encryption of endpoint and auth; transfer rule; 10-device cap; `/test` | Controller specs (§9) green; `tenant-isolation-auditor` clean |
| PUSH-03 | Contract types in `packages/contract` and client-core endpoint functions (`fetchPushConfig`, `upsertPushSubscription`, …) | `typecheck` across workspace |
| PUSH-04 | Queues `webpush-fanout` and `webpush-send`; `SendProcessor` with status handling (§6.1); `web-push` dependency; Redis per-user and per-business caps | `send.processor.spec` green |
| PUSH-05 | `push-recipients.ts` and `push-payload.ts` (pure); `PushEventsListener` for E1, E2 (incl. the 3-min delayed escalation, cancelled on accept/reject), E3, E4 (ported), E5 (batched, daily per item); record `acceptedById` on accept; membership-removal hook deletes prefs | `push-recipients.spec`, `push-payload.spec` (no-PII fixture), money/pii reviewers clean |

### Phase B2: push client (1 agent)

| ID | Item | Done when |
|---|---|---|
| PUSH-06 | SW `push`, `notificationclick` and `pushsubscriptionchange` handlers (§6.6); page-side message bridge (`navigate` → `goto`, `push` → ApprovalAlerts toast dedupe); app badge | `push-handler.spec` |
| PUSH-07 | `$lib/pwa/push.svelte.ts` (§6.7): support detection incl. iOS standalone, subscribe/unsubscribe, start-up resubscribe on key mismatch, daily re-PUT; `signOutEverywhere` step 2b and impersonation hooks | `push-subscribe.spec` incl. sign-out |
| PUSH-08 | Account › Notifications "Alerts on this device", per-business blocks, quiet hours, other devices (§6.8); UserMenu link; all states | Screens at 375/768/1440, light and dark; axe; `ui-convention-enforcer` clean |

### Phase B3: retire Firebase (1 small agent; after B1 is merged)

| ID | Item | Done when |
|---|---|---|
| PUSH-10 | Remove `FirebasePushProvider`, `firebase-admin`, `FIREBASE_*`, the `push` queue, `PushProcessor`, the device-token endpoints and DTOs, and `sendPush`; migration `…_drop_device_tokens`; docs (`.env.example`, PRD 00 non-goals, GAPS §5 row → done) | `tsc`, Jest and lint per file green; `grep -r firebase apps/api/src` is empty |

### Post-launch (not scheduled)

- PWA-L1: per-tenant manifest, for single-business accounts (§4.3).
- PWA-L2: KDS fullscreen manifest.
- PWA-L3: storefront manifest (FND-FR-100 remainder).
- PUSH-L1: cash-drawer alerts.
- PUSH-L2: Accept action on the lock screen, with re-auth.
- PUSH-L3: admin "Web push" monitoring tile.

---

## 11. Default — confirm

1. **D-A3:** keep the `/sw.js` kill-switch for at least 6 months, then remove it after 60 days with 0 hits.
2. **FND-FR-100 change:** **one staff manifest only.** No storefront manifest and no install on guest/QR/public pages. The storefront manifest is deferred (PWA-L3).
3. **Manifest link on `(auth)/login` too**, so a signed-out installed app stays installable.
4. **D-A5:** no per-business manifest or branding at launch; one platform-branded app.
5. **D-A6:** install is offered in the UserMenu, in Account › Notifications, and as a one-time inline hint after the 3rd session. Never a modal, never on kiosk boards.
6. **`/launch` landing:** reopen the last KDS or hall board on kiosks. Otherwise STAFF → POS, ACCOUNTANT → finance, MANAGER and up → business dashboard.
7. **D-A8:** Reload only on tap. The POS offers "Reload when done". Kiosks apply at 04:00 or the next quiet minute after a deploy. The N-1 cache is kept.
8. **D-A9:** add wake lock and daily reload to the KDS. No separate KDS fullscreen manifest at launch.
9. **D-B1:** retire Firebase and `DeviceToken` entirely, in favour of standard Web Push with VAPID.
10. **D-B4:** launch events are E1 QR waiting, E2 manager approval (plus the 3-min escalation), E3 order ready (to the order's waiter or acceptor), E4 count variance (owners), and E5 low stock (off by default). **No cash-drawer push.**
11. **D-B5:** STAFF get E1/E3 only while clocked in, or within opening hours when the business doesn't use clock-in.
12. **D-B6:** quiet hours are per device and business, mute everything, and are not queued.
13. **D-B9:** no Accept button on the notification.
14. **D-B11:** escalate a QR order still waiting after 3 min to managers.
15. **D-B12:** encrypt `endpoint` and `auth` at rest.
16. **Caps:** 30 pushes per user per business per hour (then one summary), 1 000 per business per hour, 10 devices per user.
17. **Push settings live in Account › Notifications** (`/dashboard/notifications`, "This device"), not in a new business Settings page.

---

## 12. Sources

- Chrome installability criteria: [web.dev, "What does it take to be installable?"](https://web.dev/articles/install-criteria)
- Web App Manifest (icons `purpose`, maskable safe zone, `id`, `start_url`, `scope`, `shortcuts`): [W3C Web Application Manifest](https://www.w3.org/TR/appmanifest/)
- SvelteKit service worker (`$service-worker`: `build`, `files`, `version`): [SvelteKit docs, $service-worker](https://svelte.dev/docs/kit/$service-worker), [Service workers](https://svelte.dev/docs/kit/service-workers)
- SvelteKit 3 SW changes: [Migrating to SvelteKit v3](https://svelte.dev/docs/kit/migrating-to-sveltekit-3)
- iOS Web Push (16.4+, Home Screen only, requirements): [OneSignal, iOS web push setup](https://documentation.onesignal.com/docs/en/web-push-for-ios), [MobiLoud, PWAs on iOS 2026](https://www.mobiloud.com/blog/progressive-web-apps-ios/), [Notificare, Web Push in iOS: Add to Home Screen](https://notificare.com/blog/2024/09/16/web-push-in-ios-add-to-home-screen/)
- Declarative Web Push (iOS/iPadOS 18.4, macOS 15.5): [WebKit, "Meet Declarative Web Push"](https://webkit.org/blog/16535/meet-declarative-web-push/)
- Safari Web Push, no silent push, user gesture, macOS Ventura: [WWDC22 "Meet Web Push for Safari"](https://developer.apple.com/videos/play/wwdc2022/10098/), [WebKit Features in Safari 16.1](https://webkit.org/blog/13399/webkit-features-in-safari-16-1/)
- iOS 26 "Open as Web App" default: [MacRumors, iOS 26 Add Web App](https://www.macrumors.com/how-to/save-safari-bookmark-web-app-iphone-home-screen/), [iDownloadBlog](https://www.idownloadblog.com/2025/06/17/apple-ios-26-safari-web-apps-home-screen-bookmarks/), [Michael Tsai, Web Apps in iOS 26](https://mjtsai.com/blog/2025/10/03/web-apps-in-ios-26/)
- Firefox web apps on Windows (143+): [Mozilla Support, Use web apps in Firefox for Windows](https://support.mozilla.org/en-US/kb/web-apps-firefox-windows), [gHacks, Firefox 143](https://www.ghacks.net/2025/09/16/mozilla-firefox-143-0-adds-support-for-progressive-web-apps-copilot-on-sidebar-important-dates-in-the-address-bar/)
- Push protocol TTL, Urgency, Topic: [RFC 8030](https://www.rfc-editor.org/rfc/rfc8030.html)
- Web Push libraries and 404/410 pruning: [web.dev, Sending messages with web push libraries](https://web.dev/articles/sending-messages-with-web-push-libraries), [Pushpad, Web Push errors explained](https://pushpad.xyz/blog/web-push-errors-explained-with-http-status-codes)
