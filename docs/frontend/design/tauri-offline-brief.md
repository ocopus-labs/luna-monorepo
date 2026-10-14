# Tauri desktop/mobile app and offline POS (research and design brief)

Status: **plan, docs only.** This PR changes no app code.
Date: 2026-10-11.

Surfaces:

- `apps/web`: SvelteKit 2.70, Svelte 5 runes, adapter-node SSR.
- `apps/api`: NestJS 12, Prisma 7, Postgres, Socket.IO.
- Packages: `domain`, `contract`, `client-core`, `ui`.
- New, proposed here: `apps/desktop` (Tauri 2) and `apps/hub` logic inside it.

This brief **supersedes the outline in `pwa-brief.md` §8 (Part C)** and turns it into build items. It amends PRD 00 §10 (`FND-FR-65..74`), PRD 03 §5.13 (`POS-FR-53..56`) and PRD 04's offline column. Decisions Q44/Q72 (no offline payments at launch) still stand for the **launch**; this brief plans what comes after.

Read for this brief:

- `CLAUDE.md`
- `docs/frontend/prd/00-foundations.md`: §4 capability map, §5 routing, §8 idempotency, §9 realtime, §10 offline, §11 storage, §16 PWA, §17 security
- `docs/frontend/prd/03-pos-checkout.md` and `04-orders-kds.md`
- `docs/frontend/design/pwa-brief.md` (§4.4 service worker, §8 offline outline), `orders-kds-brief.md`, `pos-redesign-brief.md`
- `apps/web/svelte.config.js`, `src/hooks.server.ts`, `src/routes/(protected)/+layout.server.ts`, `src/routes/(protected)/[business]/[slug]/+layout.server.ts`, `.../pos/+layout.server.ts`, `src/lib/server/*`, `src/lib/pos/print.ts`, `src/lib/pos/PosRegister.svelte`
- `packages/domain/src/capabilities.ts` and `generated/capabilities.json`; `packages/client-core/src/{http,realtime,storage,pos}`
- `apps/api`: `order.service.ts` (`withLockedOrder`, create, `printKot`), `payment.service.ts` (`assignInvoiceNumber`), `tax/utils/invoice-number.ts`, `tax/einvoice/*`, `lib/common/utils/idempotency.util.ts`, `lib/common/services/print.service.ts`, `order.gateway.ts`, `waitlist.gateway.ts`, `lib/auth/auth.config.ts`, `prisma/schema.prisma`
- The PWA phase A work: branch `feat/pwa-installable` is **not pushed**. It exists as uncommitted changes in the local `pwa-a` worktree (service worker, manifest, `/launch`, update prompt, `svelte.config.js` version and `serviceWorker.register: false`). This brief is written to sit on top of it (§3.1).

Sources are listed in §12 and cited inline as `[n]`.

---

## 0. Summary

**What we should build.**

- **One UI codebase, three build targets:**
  - web SSR (today);
  - web PWA (the SSR app plus the phase A service worker);
  - a Tauri SPA, the same Svelte routes built with `adapter-static`.
- Before Tauri can work, the server-only logic in `+layout.server.ts` and `$lib/server/*-access.ts` has to move behind the API. In particular, `can()` over the 488 KB capability manifest becomes a **per-user, per-business filtered capability endpoint**.
- **Offline is scoped to the counter and the kitchen:**
  - POS order capture;
  - KOT;
  - KDS;
  - open orders and tables;
  - and, in a later phase, cash or "confirm later" payments with per-device invoice series.

  Everything else stays online-only.
- **The sync approach is a custom outbox plus a server change feed, not a third-party sync engine.**
  - Writes reuse the idempotency keys the API already enforces on `Order`, `Payment` and `Refund`.
  - Reads come from a versioned "POS snapshot + deltas" endpoint.
  - PowerSync Open Edition is the fallback if the read path grows beyond the POS (§3.5).
- **A LAN hub only in a late phase.** One Tauri counter device runs an embedded HTTP/WebSocket server and is the source of truth while the internet is down. KDS and other tills reach it over the LAN.

**Corrections to what the user was told earlier.**

1. **There is no offline queue today.** The PRD specifies one (`FND-FR-65..74`), but it isn't built. `PosRegister.svelte` only *disables* Send/Charge after 10 s offline ("Offline. You can build the order. Sending and payments wait for the connection."). `pos-redesign-brief.md` §15 lists offline capture as out of scope. Phase 3 starts from zero on the client. The server side is ready, though: `CreateOrderDto.idempotencyKey` is live (`POS_API.idempotentCreate: true`).
2. **There is no thermal or WebUSB printing on the web today.** KOTs and receipts print through `window.print()` on an 80 mm print stylesheet (`apps/web/src/lib/pos/print.ts`). `POS-FR-50`'s WebUSB path isn't built.
   - The API does encode ESC/POS: `PrintService` uses `@point-of-sale/receipt-printer-encoder`, and `GET /orders/:id/thermal-receipt` returns `.bin`.
   - That encoder is plain JS, so the **same encoder can run on the device** to print offline. It's the key enabler for local KOT printing.
3. **Better Auth cookies won't simply work in Tauri.**
   - The session cookie is `SameSite=Lax` with an optional cross-subdomain domain (`auth.config.ts`).
   - A Tauri webview's origin is `http(s)://tauri.localhost` (Windows/Android) or `tauri://localhost` (macOS/iOS), so every API call is cross-site and the cookie isn't sent.
   - Socket.IO authenticates from the handshake cookie (`getSocketUser`).
   - The native app needs a **bearer token**. Better Auth's `bearer` plugin, plus a socket `auth.token`, is the smallest change (§3.3).
4. **E-invoicing (IRN) isn't the blocker it sounded like.**
   - IRNs apply only to **B2B** invoices, and only above ₹5 cr turnover [27].
   - A restaurant's walk-in bills are B2C and never need an IRN.
   - The 30-day reporting limit (AATO ≥ ₹10 cr, since 1 Apr 2025 [28]) is generous next to an offline window of hours to days.
   - So: generate the IRN at sync. The blocker for offline B2B is simply "needs the internet within 30 days", which is trivial.
   - Also note the API's e-invoice module only produces `simulated` IRNs today (`einvoice.service.ts`), so live IRP integration is a separate gap.
5. **A pre-existing GST bug surfaced while checking numbering.**
   - Invoice numbers are `${prefix}/${fy}/${seq4}`, with `fy` = `2026-27`. The default `INV/2026-27/0001` is exactly 16 characters.
   - `invoicePrefix` allows up to 20 characters (`update-tax-settings.dto.ts` `@MaxLength(20)`), and a sequence past 9999 adds digits.
   - So any prefix longer than 3 characters, or the 10,000th invoice of a year, **breaks Rule 46(b)'s 16-character limit** [25].
   - This needs a fix regardless of offline: **OFF-00**, a small pre-launch item (§8).
6. **Code signing.**
   - EV certificates no longer give instant SmartScreen reputation; since Aug 2024 they are treated like OV [17][18].
   - Azure Artifact Signing (the $9.99/mo option) is **not available to Indian organisations** [20].
   - The answer is an **OV certificate on a cloud HSM** (≈ $130–400/yr) plus patience while reputation builds.
7. **PowerSync's Tauri SDK is alpha** (v0.0.4, Mar 2026) [23]. It exists because **IndexedDB/OPFS can be reset across Tauri app updates**, which matters for our own design: Tauri storage must be SQLite on the Rust side, never the webview's IndexedDB.

**Recommendation on timing (§10): post-launch.** Only two items go before launch:

- **OFF-00**, the invoice-number length fix;
- **TAURI-01**, the server-only logic moved behind the API. Optional pre-launch: it's a refactor with security value and no user-visible change.

The full programme through the LAN hub is **14 build items**: roughly 14–20 weeks of serial agent time, or about half that with two agents in parallel, plus a CA review and a pilot (§8). Doing it pre-launch would delay launch for a capability competitors treat as a mature-product feature.

---

## 1. Current state (what blocks an SPA/Tauri build today)

| # | Blocker | Evidence | Size |
|---|---|---|---|
| B1 | **adapter-node SSR.** The app is built and served by Node. | `apps/web/svelte.config.js` uses `adapter-node`. The PWA branch adds `serviceWorker.register: false` and `version.name` but keeps adapter-node. | Config: small. The real work is B2–B4. |
| B2 | **Session in server loads.** `(protected)/+layout.server.ts` reads the session, consent, profile, impersonation and maintenance on the server, forwarding the cookie (`$lib/server/api.ts`). | 65 `+*.server.ts` route files; 53 import `$lib/server/*` or `@ocopus/domain`. Only 16 universal `+*.ts` loads. | Large but mechanical. |
| B3 | **Capability evaluation on the server.** The tenant layout builds the nav with `buildShellNav(context)` (`can()` over `NAV_ITEMS`). Each area's `$lib/server/*-access.ts` (pos, orders, tables, finance, …, 1 092 lines across 19 files) computes booleans from `can()`. | `packages/domain/src/capabilities.ts` imports `generated/capabilities.json`. CLAUDE.md: "The capability manifest must stay out of browser bundles". | Medium. The design is in §3.2. |
| B4 | **Theme injection at SSR.** `hooks.server.ts` replaces `%ocopus.palette%` and `%ocopus.surface%` in `app.html`. | `transformPageChunk` | Small: the SPA sets `data-palette` from the context on boot, with a cached last palette to avoid a flash. |
| B5 | **Cookie auth only.** Better Auth cookie sessions, `SameSite=Lax` (`auth.config.ts`); `FND-FR-104` forbids tokens in web storage; sockets authenticate by handshake cookie (`order.gateway.ts`, `getSocketUser`). | `auth.config.ts` plugins: `emailOTP`, `admin`, `openAPI`, `twoFactor`. There is no `bearer`. | Medium (§3.3) |
| B6 | **CORS and origins.** The API's CORS, Better Auth `trustedOrigins` and the Socket.IO CORS list come from `FRONTEND_URL` (+ `localhost:4173`). | `order.gateway.ts` `cors.origin`; `auth.config.ts` `trustedOrigins` | Small: add the Tauri origins. |
| B7 | **No local data layer.** The storage registry covers `localStorage`/`sessionStorage` only (`storage: 'local' \| 'session'`). There is no IndexedDB, no queue and no snapshot. | `packages/client-core/src/storage/registry.ts` | Large (§3.4) |
| B8 | **Printing is `window.print()`.** KOT/receipt markup (`KotTicket.svelte`) plus print CSS. ESC/POS exists only server-side. | `apps/web/src/lib/pos/print.ts`; `apps/api/src/lib/common/services/print.service.ts` | Medium (§3.10) |
| B9 | **Server-numbered everything.** The order number comes from `generateOrderNumber()`. The daily call number from `assignDailyNumber(tx)` (an upsert counter per business-day). The invoice number from `assignInvoiceNumberInTx` (one `InvoiceCounter` per `(restaurantId, financialYear)`), assigned **when the order becomes fully paid**, inside the payment transaction (ORD-24). | `order.service.ts`; `payment.service.ts` `assignInvoiceNumber`; `tax/utils/invoice-number.ts` | Offline phases only (§3.7) |
| B10 | **Single-writer order mutations.** Every edit, payment, KDS status change or split runs in `withLockedOrder` (`SELECT … FOR UPDATE`). | `order.service.ts` ~L2553 | This is a strength. Offline replays go through the same path. |

What is **already in our favour**:

- **Server idempotency is real and consistent.**
  - `(restaurantId, idempotencyKey)` unique constraints exist on `Order`, `Payment`, `Refund`, `StockTransaction`, `StockCount`, `PurchaseOrder`, `PurchaseReceipt`, `ProductionBatch` and `CustomerMerge` (`schema.prisma`).
  - The API stores a body fingerprint and refuses a reused key with a different body (`IDEMPOTENCY_KEY_REUSED`, `idempotency.util.ts`).
  - So the outbox's at-least-once delivery becomes exactly-once at the server for free.
- **The server re-prices everything** (a money-path rule). An offline order is a *request*; the server decides the total.
- **Stock already tolerates overselling with consent.** `stockOverride` on an order line turns `ITEM_OUT_OF_STOCK` (409, `overridable: true`) into an audited oversell (`order.dto.ts`). Offline replays can set it deliberately (§3.6).
- **`client-core` is framework-agnostic TS.** The sync engine can live there and run in the web and in Tauri unchanged.
- **The PWA phase A shell** (precache, update toast, kiosk reload) gives warm-offline resilience to lazy chunk loads (`pwa-brief.md` §4.4).

---

## 2. Goals and non-goals

### 2.1 Goals

| ID | Goal | Measure |
|---|---|---|
| G1 | A counter PC or tablet keeps taking dine-in and takeaway orders, printing KOTs and showing them on the KDS through an internet outage | 4 h outage drill (§6): 0 lost orders, 0 duplicates, KOT printed for every order |
| G2 | Nothing is recorded twice and nothing is silently re-priced | Sync fuzz (§6): 10 000 random replays/drops → exactly one server row per key; every re-price surfaces as `needs_review` |
| G3 | Native printing and the cash drawer from the desktop app (USB, LAN 9100; Bluetooth on Android) | Print a KOT in < 1 s from tap, drawer kicks on cash payment |
| G4 | A cold start works offline on a device that was signed in within the offline window | Reboot the PC with the network unplugged → the POS opens with the cached menu in < 5 s |
| G5 | GST-compliant invoice numbering offline | Per-device series pass a CA's review; GSTR-1 Table 13 export lists each series [29] |
| G6 | One UI codebase | `apps/desktop` has no Svelte components of its own beyond the native-settings screens |

### 2.2 Non-goals

- Offline settings, reports, analytics, finance, inventory management, team, admin, billing, the AI assistant, online ordering and QR ordering. These stay online-only, disabled with an "offline" reason (`FND-FR-65` rule kept).
- Offline gateway payments (Razorpay or Stripe online checkout). They are impossible by construction.
- Offline card authorisation **through us**. A standalone card terminal (Pine Labs, Paytm or bank EDC) works on its own network; we only *record* it.
- Offline customer creation or lookup, and loyalty and coupon redemption. Encrypted `Customer` PII never goes to the device (`FND-FR-79`, `POS-FR-55`).
- Manager PIN approval offline in phases 1–4. It's possible later against a hub-cached PIN hash, but deferred (§9 D14).
- Electron, and a separate React Native app.
- Running Postgres on the device.

### 2.3 Offline scope by surface

| Surface | Phase 2 (read) | Phase 3 (capture) | Phase 4 (pay) | Phase 5 (LAN hub) |
|---|---|---|---|---|
| POS menu, categories, modifiers, tax rules | cached, labelled "Offline menu from HH:MM" | yes | yes | from the hub |
| POS create order (takeaway, dine-in) | — | queued, **estimated** total | yes | committed on the hub, numbered by the hub |
| Add a round to an open order | — | only for orders created on **this device** offline, or orders cached before the outage (§3.6) | yes | yes (hub owns all orders) |
| KOT print | — | local ESC/POS from the order payload | yes | yes |
| Receipt print | — | "Provisional bill — not a tax invoice" | tax invoice with the device series number | hub series |
| Payments | — | none (unpaid, paid after sync: today's Q44 rule) | cash; card on a standalone terminal (reference typed); static UPI QR "confirm later" | same |
| Tables (seat, move, free) | read | seat on create only; no move or merge | + free on full payment | full, hub-owned |
| KDS (bump item, ready, served) | read cached active orders | local bump on the same device only | — | full, via the hub |
| Orders list | open orders cached | + local queued orders | + paid | hub |
| Cash drawer | — | — | open/close blind count is **online only**; cash sales accumulate locally and reconcile on sync | — |
| Everything else | offline state | — | — | — |

### 2.4 Offline scope by role

| Role | Offline |
|---|---|
| STAFF (cashier, waiter, cook) | POS capture, KOT, KDS, own orders, cash/terminal/UPI-confirm-later tender (phase 4). **No totals or money summaries** (the "staff see only accessible" rule holds offline too: the local store holds no aggregates for STAFF). |
| MANAGER | Same as STAFF, plus voiding a line on a not-yet-synced local order (phase 4) and seeing the device's offline cash total. Discounts above the STAFF cap need a manager **signed in on that device** (no PIN offline, D14). |
| OWNER / FRANCHISE_OWNER | Same as MANAGER. Owner surfaces (settings, reports, billing) stay online-only. |
| ACCOUNTANT | Nothing offline (finance is online-only). |
| SUPER_ADMIN / impersonation | **Never offline.** Impersonation sessions get no offline grant (§3.3). |

### 2.5 What POS vendors allow offline (benchmark)

| Vendor | How long | What works offline | What doesn't | Kitchen during an outage |
|---|---|---|---|---|
| Petpooja | "Five days" on every build except POS Lite [34] | Billing; the Captain app re-syncs failed KOTs | — (not documented) | POS Local is an on-prem server [34] |
| Toast | Enters offline after 40 s. Recommends back online within 24 h, 3 days max for card auths [30] | Orders, store-and-forward card payments with an optional per-transaction limit | Gift cards, loyalty, house accounts, text-to-pay, new pre-auths [30] | An auto-elected wired hub relays to the KDS over the LAN; online orders stop [31] |
| Square | Readers reconnect every 24 h; payments expire after 72 h [32] | Card payments with a cap (US $1–50 000 configurable) | — | No local hub; users report network printers and KDS failing [32b] |
| Lightspeed | O-Series: ≤ 7 days recommended | K-Series "TrueSync" keeps kitchen and bar flowing | EFTPOS needs a manual tender | Local sync |
| Restroworks (Posist) | ~48 h (reviews only) [36] | Through an in-outlet IoT server | — | On-prem device |
| Loyverse | Until reconnect; logout blocked while unsynced [35] | Sales queued "Unsynced" | Integrated card, refunds, customers, inventory | KDS and customer display over the LAN [35] |

Our target sits at the Toast/Loyverse level: a 72 h default window, cash/terminal/UPI-later tenders, a hub for the kitchen, and no loyalty or gateways offline. Petpooja's 5 days is reachable by configuration (D4).

---

## 3. Architecture

### 3.1 Build targets

```
                   packages/ui  packages/client-core (+ new: sync/, local-store/, print/)
                         \            |
apps/web  (routes, components)  ──────┼──────────────────────────────┐
   │                                  │                              │
   ├─ target "web-ssr"  : adapter-node (today) ── browser            │
   ├─ target "web-pwa"  : same build + service worker (PWA phase A)  │
   └─ target "spa"      : adapter-static, ssr=false, fallback index.html
                                     │
                         apps/desktop (Tauri 2: src-tauri/ Rust, capabilities/, plugins)
                           ├─ Windows x64 (first)
                           ├─ Android tablet (second)
                           └─ macOS / iOS (later, not planned)
```

- **One route tree, two adapters.** `svelte.config.js` picks the adapter from `KIT_TARGET=spa|node`. The PWA branch already reads `KIT_OUT_DIR` from env, so this follows the same pattern.
  - In `spa` mode, the root `+layout.ts` sets `export const ssr = false` and `prerender = false` [1].
  - Every `+*.server.ts` must be gone or have a universal twin. That is why TAURI-01/02 convert them to universal `+layout.ts`/`+page.ts` loads calling `client-core`.
  - SvelteKit fails the static build if any server load remains, which is a useful CI check.
- **Does `web-ssr` stay SSR?** Yes. Public, storefront and marketing-adjacent routes (`(public)`, `(store)`) benefit from SSR and must never touch the staff session (`FND-FR-20`). Staff routes move to universal loads, which run on the server for the first request in SSR mode and in the browser afterwards. Nothing regresses for the web.
- **The SPA build contains only staff routes.** `(public)` and `(store)` are excluded from the Tauri bundle with a route filter (a `KIT_TARGET=spa` check in a `+layout.ts` that 404s, plus `config.kit.files` exclusion if needed). A Tauri app has no reason to ship the storefront.
- **Remote shell vs bundled SPA.** I recommended a bundled SPA earlier. I keep it, with a twist: **TAURI-02 ships a "remote shell" first** as a stepping stone.
  - The Tauri window loads `https://app.<domain>` with `remote.urls` capabilities for the print/drawer commands only [2].
  - That gets native printing to counters in weeks, independent of the SPA refactor.
  - It can't run offline and is retired at phase 2.
  - Security: a remote origin with IPC is a bigger attack surface, so the remote capability grants **only** `print_escpos`, `open_drawer` and `list_printers`. Never sql, fs, shell or updater.

### 3.2 Moving server-only logic behind the API

**Why the manifest stays out of the browser.**

`generated/capabilities.json` is 488 KB. For every route it lists:

- path and method;
- controller and handler names;
- the **source file path**;
- the exact role lists;
- feature slugs and throttle limits.

Shipping it would:

- publish an annotated map of the whole API, including admin, platform and unmounted routes;
- weigh about 60 KB gzipped on every client;
- make the client the authority on what it may do.

Filtering only for display is fine, but the full map is a reconnaissance gift. The API enforces access anyway, so the browser only needs **answers**, not the **rules**.

**Design: `GET /business/:businessId/capabilities` (new, BE-TAURI-01).**

- It returns the evaluated capability set for **this caller in this business**:

  ```json
  {
    "version": "<manifestHash>:<contextHash>",
    "role": "staff",
    "tier": "pro",
    "grace": false,
    "allowed": ["pos.sell", "pos.pay", "orders.list", "kds.view", "..."],
    "denied": { "settings.tax.edit": "role", "kds.view": "plan" }
  }
  ```

  - `allowed` holds only ids, never paths.
  - `denied` is limited to ids the nav or UI must explain (plan and feature reasons). Pure `role` denials are omitted (hidden in the UI anyway).
- Ids are the **UI capability ids** we define in `packages/domain` (e.g. `pos.sell`, `pos.tables`, `orders.approve`), not route keys. A new `packages/domain/src/ui-capabilities.ts` maps each UI id to the `businessRoute(...)` checks the `*-access.ts` files do today.
  - That mapping moves verbatim from `apps/web/src/lib/server/*-access.ts` into `domain`.
  - It is evaluated **on the API** with the same `can()`.
  - The `*-access.ts` files become thin readers of the returned set.
- The nav: `GET /business/:businessId/nav` returns the resolved `ShellNav` (groups, items, bottom slots) for the caller, or the client computes it from `NAV_ITEMS` filtered by `allowed`. **Default: compute in the client from `allowed`.** `NAV_ITEMS` holds no route secrets, so it can ship in the bundle.
- `packages/domain` gets a **browser entry** (`@ocopus/domain/browser`) that excludes `capabilities.ts` and `generated/`.
  - An ESLint rule plus a bundle check fail CI if `capabilities.json` appears in `apps/web` client chunks or the Tauri bundle. It's a grep of the build output for a known manifest key.
  - This codifies today's CLAUDE.md rule.
- Caching: the response carries an `ETag` = `version`. It is invalidated by `subscription:plan_changed`, role-change and feature-toggle socket events (`FND-FR-63`), and stored in the local store for offline cold boot (§3.4), scoped to user and business.
- **Security reasoning.**
  - The client is never trusted: every API route still runs `AuthGuard`, `RolesGuard`, `BusinessAccessGuard` and `FeatureAccessGuard`.
  - The capability endpoint only spares the UI from guessing.
  - It returns per-user data, so it is `Cache-Control: private, no-store` at the HTTP layer and is never put in a service-worker cache (`FND-FR-99`).
  - Offline, the cached set can only *hide or show* controls. The server re-checks at sync, so a revoked role during an outage yields `failed(403)` records, which is acceptable.
- Other server-only reads move to existing endpoints called from universal loads:
  - session, consent, profile, impersonation and maintenance (`client-core` already has `fetch*` helpers);
  - the business context;
  - POS settings.

  No new endpoints are needed for those.

### 3.3 Auth and session in Tauri

| Option | Verdict |
|---|---|
| Cookies through the webview (`credentials: 'include'`) | **No.** `tauri.localhost` → API is cross-site. `SameSite=Lax` cookies aren't sent on cross-site `fetch`, and `SameSite=None` would weaken the web app's CSRF posture. Webview cookie jars on Android are also unreliable across updates. |
| Route all HTTP through the Rust side (`tauri-plugin-http` with a cookie jar) | Workable, but it puts every API call through IPC and makes Socket.IO awkward. Rejected as the main path. |
| **Better Auth `bearer` plugin + device-bound session** | **Chosen.** The plugin returns the session token in `set-auth-token` on sign-in and accepts `Authorization: Bearer`. It is the same session row server-side, so revocation, 2FA, ban and impersonation rules all apply. |

Design (BE-TAURI-02, TAURI-03):

1. **Sign-in** in the app uses the same Better Auth flows (password, TOTP, email OTP).
   - Google OAuth uses a loopback or deep-link redirect (`tauri-plugin-deep-link`, scheme `ocopus://auth/callback`). Default: **email/password + OTP only in v1 of the desktop app**; Google later.
2. The API enables `bearer()` **only for requests that also carry a registered device header** (`x-ocopus-device: <deviceId>` + `x-ocopus-device-sig`, §5.2). That stops a stolen web cookie from being replayed as a bearer token (it would be the same token) from an unregistered context.
   - Browsers keep cookie auth.
   - `FND-FR-104` (no tokens in web storage) stays true for the web.
3. **Token storage.** The OS keychain via the Rust side (`keyring` crate: Windows Credential Manager, Android Keystore), exposed to JS only as an opaque `get_session_token` command limited to the main window.
   - Never `localStorage`.
   - Stronghold is an option, but its passphrase has to come from somewhere; the OS keystore is simpler. **default — confirm**
4. **Socket.IO.** The client passes `auth: { token }`. `getSocketUser` accepts `handshake.auth.token` as a Better Auth bearer (same `getSession` call with an `Authorization` header). This is a small change in `order.gateway.ts`/`waitlist.gateway.ts` helpers.
5. **Refresh.** Better Auth sessions slide: `expiresIn` 7 days, `updateAge` 1 day. The app pings `get-session` on start and hourly while online, which slides the expiry. A 401 pauses the outbox (`FND-FR-70`) and shows sign-in **over** the POS, keeping the cart and queue.
6. **The offline grant.** Being offline isn't a session; it is a **device grant**.
   - On every online start, the API issues a signed short-lived grant (JWT, Ed25519, server key): `{userId, businessIds[], role per business, capabilitySetHash, deviceId, exp = now + offlineWindow}`.
   - The app stores it with the token.
   - While offline, the app accepts a user's local unlock only if the grant hasn't expired.
   - Default `offlineWindow` = **72 h** (Square: 72 h hard limit [32]; Toast: 24 h recommended, 3 days max [30]; Petpooja advertises 5 days [34]). It is configurable per business, 24 h to 5 days. **default — confirm**
7. **Shared counter devices and staff switching.**
   - A device is **registered to a business** by an owner or manager (QR or code pairing, §5.2).
   - Staff then sign in with email+password online, or with a **4–6 digit device PIN** they set on that device.
   - The PIN unlocks their cached grant offline. It is verified locally against an Argon2id hash stored in the encrypted DB, with a lockout after 5 tries.
   - Switching staff doesn't drop the device's cached menu, only the user-scoped data.
   - This mirrors how counters actually run (Petpooja and Toast use per-staff PINs on a shared device).
8. **Impersonation and super admins:** no grant, no offline, no device PIN.

### 3.4 Local data layer and storage adapters

New in `packages/client-core`:

```
client-core/src/local/
  store.ts          // LocalStore interface: get/put/query/tx/watch, per-scope namespaces
  schema.ts         // tables + versions (shared by both adapters)
  adapters/
    idb.ts          // IndexedDB (web PWA) via idb; encrypted values (§3.11)
    tauri-sqlite.ts // invokes Rust commands: sqlite via rusqlite + SQLCipher in src-tauri
    memory.ts       // tests
client-core/src/sync/
  outbox.ts  replayer.ts  snapshot.ts  deltas.ts  conflicts.ts  numbering.ts
client-core/src/print/
  escpos.ts         // wraps @point-of-sale/receipt-printer-encoder (moved/shared with the API)
  kot.ts receipt.ts // pure: order payload -> bytes
```

- **Why not `tauri-plugin-sql` from JS?** Its JS API is `execute(sql)` from the webview, which means granting `sql:allow-execute` to the window [3]. That turns any XSS into arbitrary SQL against the money queue. We expose **typed Rust commands** instead (`outbox_enqueue`, `snapshot_apply`, `orders_local_list`, …) with SQL inside Rust and no generic `execute`.
  - The webview gets the commands, not SQL.
  - This also gives us SQLCipher (via `rusqlite` with the `bundled-sqlcipher` feature), which `tauri-plugin-sql` (sqlx) doesn't support out of the box.
- **Why not IndexedDB inside Tauri?** WebView storage can be cleared by the OS, or reset across app updates (the reason PowerSync built a native Tauri SDK [23]). Tauri always uses SQLite on the Rust side.
- **Web PWA** uses IndexedDB through the same interface. Browsers may evict it, so the PWA requests `navigator.storage.persist()` and says honestly that "this browser may clear offline data". **The PWA offline target is phase 3 only** (capture-and-queue, `FND-FR-65` as specified). Payments and invoice series offline are **Tauri only**, because eviction would lose numbered invoices, which is a compliance failure. **default — confirm**
- **Tables (logical schema):**

| Table | Scope | Content | Cleared |
|---|---|---|---|
| `device` | device | deviceId, business binding, keys, printer config | never (remote wipe only) |
| `grants` | user | token handle, offline grant, PIN hash | sign-out |
| `capabilities` | user+business | the §3.2 set | sign-out, business switch keeps it |
| `snapshot_meta` | business | snapshot version, taken at, menu version | wipe |
| `menu_*` (items, categories, modifiers, prices, tax rules, stations) | business | from the POS snapshot | wipe; replaced per snapshot |
| `tables`, `floor` | business | table list, status | wipe |
| `staff_directory` | business | id, display name, role (no email/phone) | wipe |
| `orders_open` | business | active orders (server copies) | rolling |
| `orders_local` | business | orders created offline (client ids, local numbers) | after `synced` + 7 days |
| `outbox` | business (+ userId per record) | mutations (§3.5) | after `synced` + 7 days |
| `invoice_series` | device+business | allocated block, next number, FY | never until closed |
| `print_jobs` | device | pending KOT/receipt jobs | after printed |
| `audit_local` | device | offline actions log (who/what/when) | after upload |

- **No PII.** The snapshot carries no `Customer` rows. An offline order holds only a `customerId` already on an open order, never a name or phone (`POS-FR-55`, `FND-FR-79`). Dine-in guest names typed on the till are allowed only if the field is "Table label/notes" (free text). We add the PII warning to that field. **default — confirm**

### 3.5 The sync engine (chosen approach) and outbox semantics

**Options compared.**

| Option | License / cost | Maturity (Oct 2026) | Postgres fit | Multi-tenant scoping | Writes | Fit for us |
|---|---|---|---|---|---|---|
| **Custom outbox + idempotent API + snapshot/delta reads** | ours | n/a; idempotency already in prod | native | our guards, unchanged | through the existing endpoints (re-priced, `withLockedOrder`) | **Best.** Small read set, money writes must hit the domain services anyway |
| PowerSync (Open Edition self-host / Cloud) | Service FSL-1.1 → Apache after 2 y; SDKs Apache/MIT. Cloud free tier, Pro from $49/mo [21][22] | Mature on web/mobile; **Tauri SDK alpha v0.0.4** [23] | Logical replication; Postgres bucket storage possible | Sync Streams parameterised by JWT claims [22] | Upload queue → **your** API (`uploadData`) | Good read path, but one more stateful service plus a replication slot, an FSL license and an alpha Tauri SDK. **Fallback** if reads grow |
| ElectricSQL | Apache-2.0; Cloud reads free, writes metered [24] | 1.0 GA Mar 2025 | Logical replication "shapes" | Shape `where` clauses, auth by a proxy we'd write | Not provided (your API) | Read-only shapes over HTTP; no SQLite client store in Tauri; we'd still build the store and outbox |
| Rocicorp Zero | Apache-2.0, self-host | 1.0 Jun 2026, now 1.9 [26] | zero-cache replica | Permissions in Zero's own layer | Mutators on Zero's server | Opinionated: duplicates our NestJS domain logic in mutators. Poor fit for a big existing API |
| Replicache | Free, maintenance mode [26] | archived standalone | — | — | — | No |
| RxDB | Core Apache; SQLite/encryption storages are premium ($99–239/mo) [26] | Mature | Custom replication handler | ours | ours | Pays for what SQLCipher gives free; no gain over custom |
| TinyBase / LiveStore / Triplit | MIT / Apache / AGPL | TinyBase v10; LiveStore 0.4; Triplit acquired, effectively unmaintained [26] | Weak | — | — | No |
| CRDTs (Automerge, Yjs) | MIT | Mature for documents | Poor | — | Merges are automatic | **Wrong model.** Money and invoices need a single authority and explicit conflicts, not merges |

**Why custom.**

1. **Writes are commands, not row changes.** "Create order with these lines and this key" must run `createOrder` (re-price, seat table, stock, KOT audit, daily number) inside its transaction. Every engine above leaves writes to our API anyway, so the write half is custom whatever we pick.
2. **The read set is small and bounded:** the menu (versioned and published), tables, open orders, kitchen stations, the staff directory, tax and settings. That is one snapshot of under 1 MB for a typical outlet, plus deltas from events we already emit (`order:*`, `item:status`, `menu:published`).
3. **No new infrastructure.** No logical replication slot on the production Postgres, which is a real operational risk: an abandoned slot retains WAL until the disk fills. No extra service to run, monitor and secure.
4. **Tenancy stays in our guards.** A sync engine's rules are a second authorisation layer to keep in step with `BusinessAccessGuard`.
5. **Revisit trigger:** if offline scope grows to catalog editing, inventory counts or multi-day disconnected operation across many entities, re-evaluate **PowerSync Open Edition**, once its Tauri SDK is ≥ 1.0.

**Read path.**

- `GET /business/:id/pos/snapshot` returns `{version, takenAt, menu, modifiers, taxRules, settings(pos, tax, invoice), stations, tables, staffDirectory, openOrders, capabilities}`, gzip, with an `ETag`. It is role-filtered: STAFF don't get open-order totals beyond what the till already shows them.
- `GET /business/:id/pos/changes?since=<cursor>` returns ordered changes (`order`, `table`, `menu`, `stock-availability`) from a new `change_log` table (§5.4). It returns `410 SNAPSHOT_TOO_OLD` beyond its retention (7 days), and the client then re-snapshots.
- While online, socket events trigger `changes?since` (coalesced, `FND-FR-61`). On reconnect it runs first. While online, the UI reads TanStack Query as today. The local store is fed in the background, and the POS switches its query source to the local store only when the connection state ≠ `live` for more than 10 s. **Default: the POS/KDS always read from the local store, kept fresh by the deltas** ("local-first" for those 4 surfaces only), so the online and offline code paths are the same. This is more work in phase 2 but removes a mode switch where bugs hide. **default — confirm**

**Write path (outbox).**

Record:

```ts
{
  id: uuid,                       // = idempotencyKey of the primary command
  seq: number,                    // per-device monotonic
  deviceId, userId, businessId,
  kind: 'order.create' | 'order.addItems' | 'order.kot' | 'payment.record' | 'table.free' | 'kds.itemStatus' | 'order.voidLine',
  clientRef: { localOrderId, localNumber?, invoiceNo? },
  dependsOn: string[],            // outbox ids that must sync first (payment → order)
  payload,                        // contract DTO shape (packages/contract), never computed totals as truth
  capturedAt, capturedEstimate,   // client clock + estimate shown to the cashier
  status: 'pending' | 'syncing' | 'synced' | 'needs_review' | 'failed',
  attempts, lastError, serverIds: { orderId?, paymentId? }, serverTotal?
}
```

Rules:

1. **Per-business FIFO by `seq` with dependencies.** A payment never syncs before its order. If an order goes `needs_review`, its dependants wait. One replayer per device: Web Locks on the web (`FND-FR-69`), a single Rust-side worker in Tauri.
2. **At least once, deduplicated by key.** Network error or 5xx → retry with backoff (1 s → 60 s, jittered). Responses are idempotent (`idempotentReplay: true`).
3. **Commands carry intent, not results.**
   - `order.create` sends lines (`menuItemId`, `optionIds`, `qty`, `notes`), `orderType`, `tableId`, `stockOverride: true` on lines captured offline, and `clientCapturedAt`.
   - The server re-prices. If the server total ≠ `capturedEstimate`, the record still **commits** (the food has been served). The difference is shown, and the order is flagged `repriced_after_offline` for the manager (see §3.6 for when we hold instead).
4. **Local id → server id mapping.** `order.addItems` and `payment.record` for a local order reference `localOrderId`. The replayer rewrites to `serverIds.orderId` once its dependency syncs.
5. **Classification of failures.**
   - 4xx business rule (`TABLE_OCCUPIED`, `ITEM_UNAVAILABLE` when not overridable, `ORDER_NOT_ACTIVE`) → `needs_review` with Edit/Discard (`FND-FR-67`).
   - 401 → pause the whole outbox (`FND-FR-70`).
   - 403/`FEATURE_DISABLED`/`BUSINESS_*` → `failed`.
   - `IDEMPOTENCY_KEY_REUSED` → `failed` plus a bug report; it should never happen.
6. **Nothing is lost silently.**
   - A record can't be deleted while `pending`.
   - Sign-out with pending records follows `FND-FR-74`.
   - "Discard" on a paid local order needs a MANAGER and is written to `audit_local`, which uploads.
7. **Clock.** Server time is authoritative. The app records `clientCapturedAt` and the device's last-known skew (from the `Date` header). Orders keep `clientCapturedAt` as `placedAt` for reports (a new nullable column), so a 2 pm offline sale doesn't show as 6 pm.

### 3.6 Conflict rules per entity

Principle: **the server (or, in phase 5, the hub) is the single writer. Devices send commands; there are no merges.** Each rule below says who wins and what the human sees.

| Entity | Offline operation | Conflict | Rule |
|---|---|---|---|
| **Order (new, offline-created)** | create, add rounds, void a line, pay | none: the device owns it until synced | Server commits on replay. Re-price within ±₹1 or ±1 % → auto-accept, show "Re-priced". Larger → still commit (the goods were sold) but flag for manager review, and never auto-charge a difference. A price-*increase* difference on an already-paid offline order is written off as a discount line `offline_price_adjustment` (audited), because the customer paid what the bill said. **default — confirm** |
| **Order (existed before the outage)** | add a round, KOT | another device may also edit it (without a hub) | Without a hub: allowed only on the device that **owns the table session** (the creator or last editor per `orders_open.lastDeviceId`) or with a confirm "Another till may be changing this order". Replay goes through `withLockedOrder`; `ORDER_NOT_ACTIVE` → `needs_review`. With a hub: no conflict, because the hub serialises. |
| **Order status from the KDS** | bump item/ready | the cloud may have moved it (an online QR order on another device) | Item status is monotonic (`pending < preparing < ready < served`). Replay applies `max(server, client)`; a regression is ignored, never applied. `completed`/`cancelled` on the server wins. |
| **Tables** | seat on create; free on full payment | two devices seat the same table | First committed wins (`TABLE_OCCUPIED`). The loser's order goes `needs_review` → "Table T4 was taken: pick another or merge". No offline move or merge without a hub. |
| **Menu items, prices, availability** | read only | changed in the cloud during the outage | No offline edits. Re-price on replay per above. An item 86'd online during the outage → the line is committed with `stockOverride`, plus a flag. |
| **Stock** | implicit deduction by sale | oversell | Lines replay with `stockOverride: true` and reason `offline`. The ledger records the movement (`StockTransaction`, idempotent). A daily "Sold while offline beyond stock" report goes to inventory managers. |
| **Payments** | record cash / terminal / UPI-confirm-later | duplicate tender, wrong amount | Each payment has its own key, `dependsOn` the order. The server's `recomputeOrderPaymentState` decides paid/partial/over. Overpayment → `refundRequired` (existing). |
| **Invoice numbers** | assigned on the device (phase 4) | none by construction (disjoint series) | §3.7 |
| **Cash drawer** | sessions open/close online only | an offline cash sale outside a session | Cash payments made offline attach to the session open at `clientCapturedAt` if one existed. Otherwise they go to an "offline cash" bucket the manager assigns at the next close. |
| **Customer / loyalty / coupons** | none | — | Not offline. |

### 3.7 Per-device invoice series (phase 4)

**Today.**

- One counter per `(restaurantId, financialYear)` (`InvoiceCounter`).
- The number is assigned in the payment transaction when the order becomes fully paid (`payment.service.ts` `assignInvoiceNumber`).
- The format is `PREFIX/2026-27/0001` (`tax/utils/invoice-number.ts`).

**Law.**

- Rule 46(b) allows "one or multiple series", ≤ 16 characters, using letters, digits, `-` and `/`, "unique for a financial year" [25].
- A new series each FY is GSTN advice [25].
- GSTR-1 **Table 13 is mandatory from May 2025**: it reports each series with from/to, total, cancelled and net [29].

**Design.**

- **A series = `(restaurantId, gstin, financialYear, seriesCode)`.**
  - The cloud keeps series `"" (main)`.
  - Each **registered device** that may sell offline gets its own `seriesCode`, a 2-character id assigned at registration (`A1`, `A2`, … `Z9`).
- **Compact format (fixes OFF-00 at the same time):** `{seriesCode}{fy2}{/}{seq}`.

  ```
  main series:   INV2627/000123      (14)   prefix ≤ 4 chars, fy "2627", seq 6
  device series: A12627/000045       (13)
  ```

  - The validator enforces ≤ 16 at settings save: `prefix ≤ 4`, seq width 6 → room for 999 999 per series per FY.
  - Existing businesses keep their current numbers for FY 2026-27, because changing mid-year is allowed but confusing. The new format starts at the next FY, **unless** the current string exceeds 16, in which case the fix applies now. **CA — confirm**
- **Pre-allocated, not leased per invoice.** A device owns its series outright. It needs no blocks from the server because the series is disjoint by construction. It counts locally, and the server records `lastNumberSeen` on sync.
  - If a device is lost, its series is **closed**; the numbers after the last synced one are reported as "not issued", which requires CA guidance.
  - If a device is wiped and re-registered, it gets a **new** series code (never reuse).
- **When numbers are assigned.**
  - Online: the cloud assigns main-series numbers, unchanged.
  - Offline on a device: the device assigns from its series at full payment, mirroring ORD-24.
  - **An order paid offline keeps its device number forever.** The server stores `invoiceNumber` plus `invoiceSeriesCode` and doesn't renumber, since renumbering an issued invoice is not allowed.
- **Gaps and voids.** A device number is "issued" the moment the bill prints. A void after printing produces a cancelled document (counted in Table 13 "cancelled"), never a reused number.
- **Unique constraint.** `@@unique([restaurantId, invoiceNumber])` stays. Disjoint series codes make collisions impossible; the constraint is the backstop.
- **Multiple GSTINs.** Today a business has one GSTIN. Franchise outlets are separate businesses. No change.
- **Provisional bills in phase 3 (no offline payments).** The device prints a "Bill — not a tax invoice — Order #42" (pre-bill), with no invoice number. The tax invoice is numbered by the cloud when payment is recorded after sync. This is how many restaurants already work with pre-bills. **CA — confirm** that a pre-bill handed to a guest who then pays in cash offline, with the tax invoice issued later, is acceptable. If not, offline cash in phase 3 is "pay after sync" only (today's Q44 rule), which is what phase 3 does anyway.

### 3.8 Offline payments (phase 4)

| Tender | Offline | How it's confirmed | Risk control |
|---|---|---|---|
| **Cash** | yes | cashier records it; drawer kicks | per-device offline cash shown to the manager; reconciled at session close |
| **Card on a standalone terminal** (bank EDC, Pine Labs, Paytm) | yes, if the terminal itself has connectivity (it usually has its own SIM) | cashier types the last 4 and the approval code, or marks "terminal approved" | the payment is recorded `method: card_terminal`, `verification: manual`; reconcile against the terminal's settlement report |
| **UPI via a static QR** | the payer's phone pays; we can't see it | "Confirm later": recorded `pending_confirmation` with the payer's UTR or last 4 if typed. A soundbox's audio confirmation is the practical signal. | reuses the existing **self-report "Awaiting confirmation"** flow (`POS-FR-74` badge) for manager confirmation after sync. The invoice is still issued (the sale happened), and an unconfirmed UPI becomes a receivable. |
| **Gateway (Razorpay/Stripe), dynamic UPI intent** | **no** | — | hidden offline |
| **Loyalty / coupons / gift** | **no** | — | hidden offline |
| **Split** | cash + terminal + UPI-later only | per part | each part has its own key |

Limits:

- A per-business offline cap: default **₹50 000 per device per offline period** and **₹10 000 per transaction for UPI-later** (Toast and Square use per-transaction caps [30][32]). Going over needs a MANAGER signed in on the device. **default — confirm**
- UPI Lite X (true offline NFC, ₹500/txn) and UPI 123PAY are not merchant-integrable for us today [33]. Out of scope.

### 3.9 The LAN hub (phase 5)

**Why.** Phases 2–4 make each device autonomous. They don't make the **kitchen** see a new order when the internet is down, because the KDS gets orders from the cloud socket. Toast solves this with an auto-elected wired "hub" device [31], Petpooja and Restroworks with an on-prem server [34][36], and Loyverse runs its KDS over the LAN [35]. Square has none [32b].

**Design.**

- **Hub role.** One Tauri **desktop** device per outlet is designated hub by a manager in settings: "This PC is the hub". Election is **manual**, not automatic. Auto-election (Toast) is clever, but its failure modes in small restaurants (Wi-Fi tablets, two subnets) are worse than a clear owner. **default — confirm**
- **What it runs.** An embedded `axum` HTTP + WebSocket server in `src-tauri` on port `47800` (configurable), bound to the LAN interface only [39].
  - It advertises `_ocopus-hub._tcp.local` via `mdns-sd` [38].
  - Clients also keep the last hub IP and accept a manually typed IP.
- **Always on, not only offline.** The hub runs continuously. Online, it relays cloud events locally (so a LAN KDS gets orders sooner), and it holds the outlet's local store as the **outlet replica**. A mode that only kicks in during an outage is a mode that's never tested.
- **Source of truth while the cloud is unreachable.**
  - Tills send commands to the **hub** (same outbox record shape).
  - The hub commits them to its SQLite, assigns hub-side order and daily numbers, and the **hub series** invoice numbers.
  - It fans out to KDS and tills over WebSocket, then forwards its own outbox to the cloud in order when the internet returns.
  - Tills' own outboxes drain to the hub. Without a hub, they drain to the cloud.
- **Ownership rule.**
  - Online: the cloud is the authority, and the hub is a cache and relay.
  - Cloud unreachable for > 40 s (Toast's threshold [30]): the hub becomes the authority for **new** commands. Tills see "Offline — kitchen still connected".
  - On reconnect: the hub drains its outbox before accepting cloud authority back. Tills keep sending to the hub until the drain completes, then return to the cloud.
- **Failover.**
  - The hub dies while offline: tills fall back to **per-device autonomy** (phase 3/4 behaviour, their own series). The KDS shows "Kitchen link lost — print KOTs".
  - Printing is the safety net: **KOTs always print locally at the till as well** whenever the KDS can't be reached. This is a setting; default on during offline.
  - Hot-standby hubs are not planned. Two hubs would need consensus; rejected.
- **Security on the LAN.**
  - Pairing: a device joins the hub by scanning a QR or typing a 6-digit code shown on the hub. That establishes a mutual key (X25519).
  - All LAN traffic is authenticated per message (Ed25519 device signatures) and encrypted (Noise or TLS with a hub self-signed certificate pinned at pairing).
  - The hub never accepts unpaired devices. Guests on the restaurant Wi-Fi can't reach anything useful.
- **Web clients (PWA, browser KDS) and the hub.**
  - Chrome's Local Network Access (Chrome 142+) lets an HTTPS page reach a private IP or `.local` host only after a user permission prompt. WebSockets are covered from Chrome 147 [37].
  - The page can't use the hub's pinned certificate, and mixed content is relaxed only for private-IP or `.local` targets.
  - **Default: hub clients are Tauri apps only** (Windows till and Android KDS/tablet). A browser KDS keeps the cloud socket plus the poll fallback, and loses the kitchen during an outage, which is today's behaviour. Revisit browser hub clients after LAN-02. **default — confirm**

### 3.10 Printing (KOT and receipt)

| Path | Where | Transport | Offline | Notes |
|---|---|---|---|---|
| **Native (Tauri desktop)** | Rust command `print_escpos(printerId, bytes)` | LAN raw TCP 9100; USB via the Windows spooler RAW (`OpenPrinter`/`WritePrinter`) or direct USB (`nusb`); serial COM | yes | Bytes are built in TS by `client-core/print` (same encoder as the API's `PrintService`). Rust only moves bytes, so there's one layout implementation. The `escpos` crate covers Network/USB/serial/Windows usbprint [8]. `tauri-plugin-thermal-printer` (WinAPI raw spooler, CUPS, Android BT SPP) is the reference [9]; **we write a small first-party plugin** rather than depend on a 0.x community plugin for a money-path device. **default — confirm** |
| **Native (Tauri Android)** | Kotlin plugin | Bluetooth SPP/RFCOMM, LAN 9100, USB OTG | yes | Bluetooth Classic needs the native plugin, because Web Bluetooth can't reach SPP [12] |
| **Cash drawer** | `open_drawer(printerId)` | `ESC p 0 25 250` (`1B 70 00 19 FA`) through the printer's RJ11 port [13] | yes | Windows spooler drivers can swallow the pulse; use RAW/"print directly" [13]. Kick on a cash tender and on a manager "Open drawer" (audited). |
| **Web PWA** | browser | WebUSB (Chromium; **fails on Windows when the vendor driver owns the device** [11]), Web Serial (desktop Chromium), LAN printers unreachable (no raw TCP in browsers) | queue only | Keep `window.print()` as the universal fallback (today's path). Add WebUSB/Web Serial for Android/ChromeOS counters as `POS-FR-50` says. Not a priority: printing is the main reason to choose the desktop app. |
| **Server print** (`GET …/thermal-receipt`) | API | — | no | Kept for the web and for reprints. |

- **Printer routing.** Per device: `receiptPrinter`, `kotPrinters[]` mapped to kitchen stations (station → printer). The station-to-printer map is **device config in phase 1**, then a business setting (BE-POS-12 neighbour) so the hub can route. The KOT for station X prints only that station's lines.
- **KOT numbering offline.** Use the local order number (`A1-0042`) plus the daily call number assigned locally from a device-prefixed sequence. The cloud's `assignDailyNumber` stays authoritative online, and replay keeps the offline call number in a `clientCallNumber` field so the kitchen and the guest's slip agree.
- **Audit.** `POST /orders/:id/print-kot` today audits the first print. Offline prints are recorded in `audit_local` and replayed as an `order.kot` outbox command with `printedAt` (the server's `printKot` accepts an optional `printedAt` and `source: 'offline'`).

### 3.11 Encryption at rest

| Store | Mechanism | Key |
|---|---|---|
| Tauri SQLite | **SQLCipher** (AES-256) via `rusqlite` `bundled-sqlcipher` | 256-bit random DB key, wrapped by the OS keystore (Windows DPAPI/Credential Manager, Android Keystore) |
| Session token, offline grant | OS keystore | — |
| Web IndexedDB | values encrypted with AES-GCM (WebCrypto) under a **non-extractable** `CryptoKey` stored in IndexedDB | Protects against casual disk reads and other origins, not against code running in our origin. Stated honestly in the PWA. |

- **Sign-out and staff switching.**
  - User-scoped rows (grants, capabilities, the user's drafts) are deleted.
  - Business rows stay while the **device** stays registered to that business (the till needs the menu for the next cashier).
  - "Unregister device" (owner, from Settings › Devices or the device itself) deletes everything except unsynced outbox records. Those must sync or be explicitly discarded by a manager.
- **Remote wipe.** The device registry has `revokedAt`. On the next contact the device wipes after syncing (or immediately, with "discard unsynced", if the owner chooses). A lost device that never reconnects is protected by SQLCipher plus the grant expiry.
- **The maximum offline age** of the snapshot is the grant window (72 h default). Past it, the POS refuses new orders until it reconnects. This bounds staleness and abuse.

### 3.12 Updates

- **Tauri updater** with mandatory signature (Ed25519; the private key in CI secrets and in an offline backup, because **losing it strands every install** [6]).
  - The endpoint is our API: `GET /desktop/updates/{{target}}/{{arch}}/{{current_version}}` returns 204 or JSON. Artifacts live on object storage or CDN (R2/S3).
  - A dynamic endpoint gives staged rollout (percentage per business) and rollback via a custom comparator [6].
- **Never update mid-service.**
  - The app checks hourly. It downloads in the background and installs only when: the outbox is empty, no order is open on this device, and either it's off-hours (default 04:00 local, like the PWA's kiosk reload) or the user taps "Restart to update".
  - Windows `installMode: passive` [6].
- **Web-content updates.** The bundled SPA updates only with the app. That's simpler and versioned with the Rust side. No OTA web bundles. **default — confirm**
- **API compatibility.**
  - The app sends `x-ocopus-client: desktop/1.4.2`.
  - The API keeps a `minDesktopVersion`. Below it, the API answers `426 CLIENT_TOO_OLD` and the app forces the update, but **only after its outbox has drained**. Sync endpoints stay backward-compatible for 2 minor versions.

---

## 4. The Tauri app (`apps/desktop`)

### 4.1 Shell

- `apps/desktop/src-tauri/` (Rust) plus `tauri.conf.json`. `frontendDist` points at `apps/web/build-spa` (`KIT_TARGET=spa`) [1]. In development, `devUrl` is `http://localhost:5174`, a separate SPA dev server, so the existing :5173 dev server is untouched.
- Windows:
  - `main`: the POS/KDS/staff app.
  - `customer-display`: optional second-screen window (later).
  - No other windows. Capabilities are bound by window label [2].
- Native settings screens (printers, hub, device registration, updates) are Svelte routes under `/device/**`, present only in the SPA build and gated by `isTauri()`.

### 4.2 Permissions (capabilities)

`capabilities/main.json` grants, to window `main` only, with no remote URLs after phase 2:

- `core:default`, `core:window:allow-set-fullscreen`
- our commands: `local_*` (store), `outbox_*`, `print_escpos`, `open_drawer`, `list_printers`, `device_*`, `hub_*`, `session_token_get`
- `updater:default`, `autostart:allow-enable|disable|is-enabled`, `notification:default`, `deep-link:default`
- **Not granted:** `shell:*`, `fs:*` (beyond the app-data dir via our own commands), `sql:*`, `http:*` (the webview's `fetch` reaches the API under CSP), `process:allow-restart` except through the updater flow.

The CSP in `tauri.conf.json`:

- `default-src 'self'`
- `connect-src` = the API origin, the socket origin, and `ws://<hub>` (the paired hub only, added at runtime via an IPC-proxied socket rather than CSP widening)
- no `unsafe-eval`
- `script-src 'self'`

The theme bootstrap is inlined with a hash, as `FND-FR-107` plans for the web.

### 4.3 Plugins

| Plugin | Use | Phase |
|---|---|---|
| `single-instance` | One till per PC; a second launch focuses the first | 1 |
| `window-state` | Restore size/position (not for kiosk) | 1 |
| `autostart` | Start on boot (counters, KDS) | 1 |
| `updater` | §3.12 | 1 |
| `deep-link` | `ocopus://` for pairing and OAuth later | 1 |
| `notification` | QR order waiting, sync failures | 3 |
| `barcode-scanner` | **Mobile only** [3]; on desktop, USB scanners act as keyboards, so it isn't needed | Android, later |
| `http` | Not used (webview fetch) | — |
| `shell` | Not used | — |
| `sql` | Not used (typed Rust commands with SQLCipher, §3.4) | — |
| `stronghold` | Not used (OS keystore) | — |
| own `ocopus-print` | ESC/POS, drawer, printer list | 1 |
| own `ocopus-store` | SQLCipher store, outbox worker | 2 |
| own `ocopus-hub` | axum, mdns-sd, pairing | 5 |

### 4.4 Kiosk and autostart

- Tauri has **no built-in kiosk mode** [7]: fullscreen, no decorations and always-on-top are combined by hand.
- Real lockdown on Windows is **Assigned Access / Shell Launcher** (Windows 10/11 Pro/Enterprise/IoT) [7b]. We document it and ship a "Kiosk" toggle (fullscreen, hide cursor on the KDS, block Alt+F4 inside the app, a PIN-gated exit).
- Android: screen pinning or Lock Task mode via a device-owner provisioning QR (later, with an MDM).

### 4.5 Signing and distribution

| Platform | Choice | Cost | Notes |
|---|---|---|---|
| **Windows (first)** | **OV code-signing certificate on a cloud HSM** (SSL.com eSigner, or a DigiCert/Sectigo token) | ~$129–400/yr plus ~$15/mo cloud signing [16] | Since June 2023 keys must live in hardware or cloud HSM [15]; max validity 460 days from Mar 2026 [15]. **EV gives no SmartScreen advantage since Aug 2024** [17][18], so don't pay for EV. Azure Artifact Signing ($9.99/mo) would be ideal but **India isn't eligible** [20]. Expect "Windows protected your PC" warnings for the first few hundred installs while reputation builds; onboarding copy and an install video must say so. |
| WebView2 | **`embedBootstrapper`** (+1.8 MB) [14]; Windows 10 (1803+)/11 already ship it | — | `offlineInstaller` (+127 MB) as a separate "offline installer" download for sites with bad internet |
| Installer | NSIS `.exe` (per-machine), plus MSI for IT-managed sites | — | ~5–10 MB app size [14b] |
| **Android (second)** | Play Store with Play App Signing [19] and an APK for sideloading on POS hardware (Sunmi, PAX, iMin, which run Android) | $25 one-off | Tauri mobile is stable since 2.0 (Oct 2024) but "younger than desktop" [4][5]. Budget for native plugin work: printing (BT SPP), Keystore. |
| macOS / iOS | Not planned | $99/yr Apple Developer if ever [19b] | Notarization required [19b] |
| Linux | Not planned | — | — |

Distribution: a download page in the web app (Settings › Devices › "Get the desktop app"), the update feed on our API, and no Microsoft Store at first. The Store does give SmartScreen-free installs, though; consider it after launch. **default — confirm**

### 4.6 Android tablet support

- **Targets:**
  - Android POS terminals with a built-in printer (Sunmi V2/T2, iMin): via a Sunmi/iMin SDK plugin later, or LAN/BT ESC/POS now.
  - Generic tablets as KDS or waiter devices.
- **Plan:** Android ships at **TAURI-06**, after the Windows till is proven. Before that, Android users use the PWA (phase A), which covers KDS and waiter use online.

---

## 5. Server/API changes (design only)

### 5.1 Endpoints

| ID | Endpoint | Purpose | Guards |
|---|---|---|---|
| BE-TAURI-01 | `GET /business/:businessId/capabilities` | Per-user evaluated capability set (§3.2) | Auth + BusinessAccess; `private, no-store` |
| BE-TAURI-02 | Better Auth `bearer()` plugin + `x-ocopus-device` binding; socket `handshake.auth.token` | Native sessions (§3.3) | the device must be registered and not revoked |
| BE-TAURI-03 | `POST /business/:businessId/devices/pair` (manager+ creates a 10-min code) · `POST /devices/register` (device presents code + public key) · `GET/PATCH/DELETE /business/:businessId/devices[/:id]` (list, rename, revoke/wipe) · `POST /devices/:id/heartbeat` | Device registry | MANAGER+ for management; device signature for heartbeat |
| BE-TAURI-04 | `POST /devices/:id/offline-grant` | Signed offline grant (§3.3 step 6) | session + device |
| BE-OFF-01 | `GET /business/:businessId/pos/snapshot` | Read snapshot (§3.5) | STAFF+, feature `pos` |
| BE-OFF-02 | `GET /business/:businessId/pos/changes?since=` | Delta feed | STAFF+ |
| BE-OFF-03 | `POST /business/:businessId/sync/batch` | Optional: up to 50 outbox commands in order, one response per command (each still its own transaction and idempotency key). Cuts round-trips after a long outage. Phase 3 can start with the existing per-command endpoints. | STAFF+ |
| BE-OFF-04 | `createOrder` accepts `clientCapturedAt`, `clientCallNumber`, `offlineDeviceId`, `stockOverrideReason: 'offline'`; `printKot` accepts `printedAt`, `source` | Offline provenance | existing |
| BE-OFF-05 | `POST /business/:businessId/payments` accepts `invoiceNumber` + `invoiceSeriesCode` **only** from a device whose series it is, validated (format, series owned, number > lastNumberSeen or a known gap) | Device invoice numbers (§3.7) | STAFF+ + device |
| BE-OFF-06 | `GET /business/:businessId/tax/document-series?fy=` | GSTR-1 Table 13 data per series (from/to/total/cancelled) | ACCOUNTANT/OWNER |
| BE-OFF-00 | Invoice-number format fix: compact format, `invoicePrefix` ≤ 4, total ≤ 16, unit tests | Rule 46 (pre-existing bug) | — |
| BE-TAURI-05 | `GET /desktop/updates/:target/:arch/:version` | Updater feed with staged rollout | public, rate-limited |
| BE-LAN-01 | `POST /devices/:id/hub` (designate, MANAGER+) | Hub registration | MANAGER+ |

Every new query is scoped by `restaurantId` (tenant rule). Device rows hold no PII.

### 5.2 Device identity

- On first run the device generates an Ed25519 keypair (private key in the OS keystore).
- Registration binds `publicKey` to `(restaurantId, deviceId)`.
- The device signs `x-ocopus-device-sig = sign(method|path|date|bodyHash)` on sync and payment calls. The server verifies, which rejects a token lifted from the device but used elsewhere.
- Optional at first: required for invoice-numbered payments (BE-OFF-05), recommended elsewhere.

### 5.3 Idempotency (already there; what changes)

- Keep `(restaurantId, idempotencyKey)` on `Order`, `Payment`, `Refund` and the inventory models.
- Add a key to the commands that don't have one yet but go through the outbox:
  - `order.addItems` (`POST /orders/:id/items`);
  - KDS `items/bulk-status`;
  - table free.

  They get the same fingerprint rule via a generic `IdempotentCommand` table (`restaurantId, key, kind, fingerprint, responseJson, createdAt`), so non-create commands can replay their first response. Retention: 30 days.

### 5.4 Migrations (hand-authored, design only)

Per CLAUDE.md: hand-author `migration.sql`, `prisma generate`, `db execute`, `migrate resolve --applied`. Never `migrate dev`. **Not applied to staging/prod in these PRs.**

```sql
-- OFF-00: none (format change is code; existing numbers untouched)

-- TAURI-03: device registry
CREATE TABLE devices (
  id uuid PRIMARY KEY,
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name text NOT NULL,
  platform text NOT NULL,              -- windows | android
  public_key text NOT NULL,
  app_version text,
  series_code char(2),                 -- assigned when offline payments are enabled
  is_hub boolean NOT NULL DEFAULT false,
  last_seen_at timestamptz,
  registered_by uuid NOT NULL,
  revoked_at timestamptz,
  wipe_requested_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, series_code)
);
CREATE INDEX ON devices (restaurant_id);
CREATE TABLE device_pairing_codes (code_hash text PRIMARY KEY, restaurant_id uuid NOT NULL, created_by uuid NOT NULL, expires_at timestamptz NOT NULL, used_at timestamptz);

-- OFF (phase 2): change feed
CREATE TABLE change_log (
  id bigserial PRIMARY KEY,
  restaurant_id uuid NOT NULL,
  entity text NOT NULL,                -- order | table | menu | availability
  entity_id uuid NOT NULL,
  op text NOT NULL,                    -- upsert | delete
  version bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON change_log (restaurant_id, id);   -- written in the same tx as the change; pruned after 7 days

-- OFF (phase 3): offline provenance + generic command idempotency
ALTER TABLE orders ADD COLUMN client_captured_at timestamptz, ADD COLUMN offline_device_id uuid, ADD COLUMN client_call_number int;
CREATE TABLE idempotent_commands (restaurant_id uuid NOT NULL, key text NOT NULL, kind text NOT NULL, fingerprint text NOT NULL, response jsonb, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (restaurant_id, key));

-- OFF (phase 4): invoice series
ALTER TABLE invoice_counters ADD COLUMN series_code text NOT NULL DEFAULT '';
ALTER TABLE invoice_counters DROP CONSTRAINT invoice_counters_restaurant_id_financial_year_key;  -- name per actual schema
ALTER TABLE invoice_counters ADD CONSTRAINT invoice_counters_series_key UNIQUE (restaurant_id, financial_year, series_code);
ALTER TABLE orders ADD COLUMN invoice_series_code text;   -- '' = main
CREATE TABLE invoice_series_events (id uuid PRIMARY KEY, restaurant_id uuid NOT NULL, series_code text NOT NULL, financial_year text NOT NULL, kind text NOT NULL, number text, created_at timestamptz NOT NULL DEFAULT now());  -- issued | cancelled | closed | gap
```

`change_log` is written by a Prisma extension or explicit calls in the order/table/menu services, inside the same transaction (money-path rule: side-effects in the order transaction).

---

## 6. Testing

| Layer | What | How |
|---|---|---|
| Unit (`client-core`) | outbox ordering, dependencies, id rewrite, failure classes, 401 pause, re-price classification, series numbering, FY rollover at 1 April 00:00 business tz, ≤ 16 chars | Vitest with the `memory` adapter; property-based (`fast-check`) for ordering |
| Unit (API) | snapshot/changes scoping (tenant), device signature, series validation, `IdempotentCommand` replay, invoice format | Jest (money-path tests mandatory) |
| **Sync fuzz** | Random interleavings of: capture, drop the request before/after commit, duplicate sends, reorder within the allowed partial order, a 401 mid-batch, a menu change mid-outage, two devices seating one table | A harness running the real API (test DB) with a chaos proxy (toxiproxy) between the client-core replayer and the API. Invariants: one row per key; sum of payments = sum recorded; no number reused in a series; every non-synced record is `pending/needs_review/failed` (never vanished). Nightly: 10 000 iterations. |
| Offline E2E (web) | Playwright `context.setOffline(true)`; reload offline (cold start from SW + IndexedDB, phase 3 PWA); queue → reconnect → one order | every PR touching `sync/` |
| Offline E2E (Tauri) | `tauri-driver` + WebDriver on Windows CI; network cut via the Windows firewall rule in the test VM | nightly |
| Printer mocks | (1) a TCP 9100 listener that captures bytes and decodes them with an ESC/POS parser into text and asserts on it; (2) a "virtual USB" Rust trait mock; (3) golden byte files for KOT/receipt per locale | unit + E2E |
| Hub | 1 hub + 3 clients in-process; kill the hub mid-order; partition; clock skew ±10 min | Rust integration tests + a Playwright scenario |
| Soak | 8 h simulated service: 600 orders, 3 outages of 20–60 min | before each phase release |
| Manual drill | Real restaurant pilot: unplug the router at lunch | phase 3, 4 and 5 exit criteria |

---

## 7. Risks

| # | Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| R1 | **The SPA refactor regresses the web app** (65 server load files, capability gating everywhere) | Medium | High | TAURI-01 first, behind no flag but with a per-route test that the capability set equals today's `*-access.ts` output for every persona fixture (snapshot parity). Ship it alone. |
| R2 | **GST compliance of device series and pre-bills is wrong** | Medium | High (penalties, re-issuing) | CA sign-off is the gate for phase 4; Table 13 export built in the same phase; never renumber an issued invoice. |
| R3 | **Duplicate or lost money records** | Low (idempotency exists) | Very high | The fuzz harness is an exit criterion; `IDEMPOTENCY_KEY_REUSED` alerts; nothing deletable while pending. |
| R4 | **Re-pricing disputes** (offline bill ≠ server total) | Medium | Medium | Commit the sale, write off price increases on paid orders, flag for the manager; keep the snapshot fresh (the grant window). |
| R5 | **Hub complexity** (authority hand-off, partitions) | High | High | Phase 5 last, manual election, no dual hubs, local KOT printing as the fallback, "always on" hub so the path is exercised daily. Consider skipping phase 5 if pilots show phases 3–4 plus local KOT printing are enough. |
| R6 | **SmartScreen warnings scare owners**, no Azure signing in India | High at first | Medium | OV + cloud HSM, install guide, Microsoft Store later, reputation builds with volume. |
| R7 | **Windows USB printer driver hell** (vendor drivers, spooler eating the drawer pulse) | High | Medium | Prefer LAN printers in the onboarding copy; RAW spooler path as default for USB; a printer test page in device settings; a support matrix (Epson TM-T82, TVS RP3160, Everycom, Rugtek: common in India). |
| R8 | **Tauri mobile maturity** | Medium | Medium | Android after Windows; keep the PWA for Android KDS until then. |
| R9 | **Lost updater signing key** strands installs | Low | Very high | Key in a secrets manager plus an offline escrow; documented rotation (ship a new key in an update signed by the old one). |
| R10 | **Shared-device data exposure** | Medium | Medium | SQLCipher, no PII in the store, user-scoped wipe, remote revoke, grant expiry. |
| R11 | **Effort underestimated.** Offline is where POS vendors spend years | High | High | Phases are independently shippable and useful; stop after phase 3 if that is enough for pilots. |
| R12 | **Stale capability set offline** after a role is revoked | Low | Low | Commands re-checked at sync → `failed(403)`; grant expiry bounds it. |
| R13 | **Clock skew** on cheap tablets (wrong FY or day for numbering) | Medium | Medium | Record skew; refuse offline invoice numbering if the device clock differs from the last server time by > 10 min, or the FY boundary is ambiguous (within 1 h of 1 April 00:00). |
| R14 | **Logical-replication-style ops risks** if we later adopt PowerSync/Electric | — | High | Avoided by the custom approach; listed for the revisit decision. |

---

## 8. Phased build plan (one agent per item)

Effort: **S** ≈ 1–2 agent-days, **M** ≈ 3–5, **L** ≈ 6–10. These are honest ranges for one focused agent including tests and review fixes; not counting CA turnaround or pilot time.

### Phase 0: pre-launch hygiene (can ship now)

| ID | Item | Effort |
|---|---|---|
| **OFF-00** | Fix invoice-number length (Rule 46 ≤ 16): compact format, `invoicePrefix` ≤ 4 validation, migration-free, unit tests, Settings › Tax copy. **CA — confirm format.** | S |

### Phase 1: SPA split + Tauri shell with printing (online)

| ID | Item | Effort |
|---|---|---|
| **TAURI-01** | BE-TAURI-01 capability endpoint; move `*-access.ts` maps to `packages/domain/ui-capabilities.ts`, evaluated server-side; `@ocopus/domain/browser` entry; bundle check that the manifest never ships. The web keeps SSR but reads the endpoint. Persona parity tests. | L |
| **TAURI-02** | Convert staff `+*.server.ts` loads to universal loads (session, consent, context, nav, per-area access); `KIT_TARGET=spa` adapter-static build of staff routes; theme bootstrap without `transformPageChunk`. CI builds both targets. | L |
| **TAURI-03** | BE-TAURI-02/03: Better Auth `bearer`, device registry and pairing, socket token auth, CORS/trusted origins for Tauri, Settings › Devices (list, rename, revoke). | M |
| **TAURI-04** | `apps/desktop`: Tauri shell (Windows), capabilities, single-instance, autostart, window-state, deep-link, keystore token storage, sign-in, device PIN, updater feed (BE-TAURI-05), CI signing (OV cloud HSM) and NSIS/MSI. | L |
| **TAURI-05** | `ocopus-print` plugin: LAN 9100, Windows RAW spooler, USB (nusb), serial; drawer kick; printer settings and test page; `client-core/print` shared encoder (moved from the API's `PrintService`, which then imports it); KOT station routing per device. | M |

*Exit:* a Windows counter runs the till online with native KOT/receipt printing and the drawer.

### Phase 2: offline read

| ID | Item | Effort |
|---|---|---|
| **OFF-01** | `client-core/local` store interface + IndexedDB and memory adapters + `ocopus-store` (SQLCipher, typed commands). **Built** (read-layer parts A and B, read-layer-brief §16a/§16b): KV half only, on the named-statement allow-list `client-core/local-store/statements.json` shared with `@ocopus/capacitor-store`; the outbox/`orders_local` tables and `tx` come with OFF-02/phase 3 | M |
| **OFF-02** | BE-OFF-01/02 snapshot + `change_log` + changes feed (tenant tests); client snapshot/delta sync; POS/KDS read from the local store; offline grant (BE-TAURI-04); cold start offline | L |

*Exit:* pull the cable, reboot, and the till opens with the menu, tables and open orders.

### Phase 3: offline capture, local KOT, sync

| ID | Item | Effort |
|---|---|---|
| **OFF-03** | Outbox + replayer (per-business FIFO, dependencies, id rewrite, failure classes) in `client-core/sync`; BE-OFF-04 provenance fields; `IdempotentCommand` for `addItems`, bulk-status and table free; review UI ("Needs review" list, Edit/Discard, re-priced notices) | L |
| **OFF-04** | Offline POS flows: create, rounds on local orders, local KOT print and call numbers, pre-bill print, KDS local bump; offline banner states; PWA variant (IndexedDB, `FND-FR-65..74` as specified); fuzz harness and offline E2E | L |

*Exit:* a 4 h outage drill with 0 lost and 0 duplicate orders. Payments are taken after sync (Q44 rule kept).

### Phase 4: offline payments + per-device invoices + reconciliation (Tauri only)

| ID | Item | Effort |
|---|---|---|
| **OFF-05** | Invoice series per device (migration, BE-OFF-05/06, device numbering, FY rollover, Table 13 export, cancelled tracking). **Gate: CA sign-off.** | M |
| **OFF-06** | Offline tenders (cash, terminal, UPI-confirm-later), caps, drawer reconciliation of offline cash, manager review of unconfirmed UPI, write-off line for re-price on paid orders | L |

*Exit:* a pilot restaurant runs a lunch service offline end to end, and the CA reviews the GSTR-1 export.

### Phase 5: LAN hub

| ID | Item | Effort |
|---|---|---|
| **LAN-01** | `ocopus-hub`: axum + WebSocket, mdns-sd, pairing (QR/code, keys), hub designation (BE-LAN-01), hub store and outbox, cloud relay while online | L |
| **LAN-02** | Authority hand-off (cloud ↔ hub), tills and KDS as hub clients, failover to device autonomy, hub series numbering, hub tests and partition drills | L |

*Exit:* internet down and LAN up → the kitchen keeps receiving orders.

### Later

| ID | Item | Effort |
|---|---|---|
| **TAURI-06** | Android build: Kotlin print plugin (BT SPP, USB OTG), Keystore, Play signing, Sunmi/iMin printer SDK | L |
| TAURI-07 | Microsoft Store listing; Google OAuth via deep link; customer-facing display window | M |
| OFF-07 | Manager PIN approval offline (hub-cached hash) | M |

**Totals.**

| Scope | Agent phases | Calendar time, one agent at a time |
|---|---|---|
| Phase 0–1 | 6 items | ~5–7 weeks |
| Phase 2–3 | 4 items | ~4–6 weeks |
| Phase 4 | 2 items, plus the CA | ~2–3 weeks + CA |
| Phase 5 | 2 items | ~3–4 weeks |
| **Everything through phase 5** | **14 items** | **~14–20 weeks serial**, about half with two agents in parallel where the dependencies allow (TAURI-01/02 ∥ TAURI-03; TAURI-05 ∥ OFF-01) |

My earlier "5 phases" framing undersold this. The SPA split alone is two large items.

---

## 9. Default — confirm

Items marked **CA** need the user's chartered accountant; **Legal** needs legal input.

1. **D1:** Timing: post-launch, except OFF-00 (pre-launch) and optionally TAURI-01 (§10).
2. **D2:** Sync: custom outbox + snapshot/changes; PowerSync Open Edition only if the offline scope grows (revisit when its Tauri SDK is ≥ 1.0).
3. **D3:** The POS and KDS always read from the local store, even online (one code path).
4. **D4:** The offline window (grant expiry) is 72 h by default, configurable 24 h – 5 days per business.
5. **D5:** Native auth: the Better Auth `bearer` plugin bound to a registered device; token in the OS keystore; web keeps cookies.
6. **D6:** Shared counters: device registered to a business; staff unlock with a per-device PIN offline.
7. **D7:** The PWA gets phase 3 offline (capture and queue) only; offline payments and invoice series are Tauri-only.
8. **D8 (CA):** Per-device invoice series `{2-char device code}{FY 4}/{6-digit seq}` (e.g. `A12627/000045`), the main series `{prefix ≤ 4}{FY 4}/{6-digit seq}`, new series each FY, series never reused, lost-device series closed and the unused range reported.
9. **D9 (CA):** OFF-00: change the current format now only where it exceeds 16 characters, otherwise at the next FY (1 Apr 2027).
10. **D10 (CA):** A "pre-bill, not a tax invoice" printed offline in phase 3, with the tax invoice issued by the cloud at payment after sync.
11. **D11 (CA):** A UPI "confirm later" payment gets its tax invoice at the sale; an unconfirmed UPI becomes a receivable, not a cancelled invoice.
12. **D12 (CA):** B2B invoices taken offline get their IRN at sync (within the 30-day IRP window for AATO ≥ ₹10 cr [28]); B2C needs no IRN; dynamic B2C QR (AATO > ₹500 cr) is out of scope [27b]. Also confirm that the API's e-invoice module (`simulated` today) needs a real IRP/GSP integration before any customer above ₹5 cr is onboarded. This is a separate gap.
13. **D13:** Offline caps: ₹50 000 per device per offline period, ₹10 000 per UPI-later transaction; above that a manager on the device.
14. **D14:** No manager-PIN approval offline until OFF-07; a manager must be signed in on the device.
15. **D15:** Re-price after sync: commit the sale; differences on paid orders are written off as an audited `offline_price_adjustment`; ±₹1/1 % auto-accepted silently.
16. **D16:** Offline oversell: lines replay with `stockOverride` (reason `offline`); a daily oversell report.
17. **D17:** Hub: manual designation of one wired Windows PC, always on, no dual hubs; hub clients are Tauri apps only (no browser LNA at first).
18. **D18:** Printing: our own small `ocopus-print` plugin (not a community plugin); one shared TS ESC/POS encoder for the API and devices.
19. **D19:** Windows first (NSIS + MSI, WebView2 embed bootstrapper, OV cert on cloud HSM; no EV); Android second; no macOS/iOS.
20. **D20:** Bundled SPA updates only with the app (no OTA web bundles); install at 04:00 or on tap, never with an open order or a pending outbox.
21. **D21 (Legal):** Device data and the DPDP Act: the device stores staff display names and order data (no customer PII). Confirm that the device registry plus remote wipe and our ToS ("the outlet is responsible for devices it registers") are adequate. Also, the per-device PIN is a credential: confirm the staff-consent language.
22. **D22 (Legal):** Desktop app EULA and auto-update consent (Windows installs software that updates itself), plus the third-party notices for the Rust crates (Apache/MIT; SQLCipher community edition is BSD-style).
23. **D23:** Remote shell interim (TAURI-04 can load the hosted URL with only print/drawer IPC) before the SPA lands, if counters need native printing before phase 2.

---

## 10. Order versus the remaining launch work: pre- or post-launch?

**Post-launch.** The reasons:

1. **Launch scope already says so.** PRD 00 and PRD 03 put offline payments out of launch (Q44/Q72), and there is no cold offline boot. The remaining launch work is still open:
   - the PWA phase A, uncommitted;
   - push;
   - PRD 15 AI;
   - marketing review;
   - the Razorpay billing move;
   - the load-benchmark follow-ups.

   Each of those is closer to revenue.
2. **Size.** 14 items, ~14–20 serial agent-weeks plus a CA cycle and a pilot. Even phase 1 alone (the SPA split, auth and shell) is 5–7 weeks and touches every staff route, which is risky right before a launch.
3. **Competitors treat offline as a mature-product feature,** and most Indian restaurants' first question is "does it print KOTs and bill fast", not "does it survive a 5-day outage". The cheaper answer at launch is:
   - the PWA (installable, resilient shell);
   - good reconnect behaviour (already built);
   - honest copy: "needs internet, a 4G hotspot works".
4. **What should happen before launch.**
   - **OFF-00** (S): a real compliance bug today, independent of offline.
   - **TAURI-01** (L), optional: moving capability evaluation behind an endpoint removes the "manifest in server loads only" constraint, and every later client (Tauri, mobile, third-party) needs it. It has no user-visible change. Pick it up only if a launch-blocking agent slot is idle.
5. **Suggested order after launch:**
   1. phase 1 (desktop till with native printing, the most-requested piece by Windows counters);
   2. phases 2–3, offline capture;
   3. the pilot;
   4. phase 4 after CA sign-off;
   5. phase 5 **only if** pilots show kitchens are hurt by outages despite local KOT printing at the till.

---

## 11. Amendments to existing specs (when the build starts)

- **PRD 00 §10:**
  - `FND-FR-65` gains `deviceId`, `seq`, `dependsOn`, `kind`.
  - `FND-FR-72` is revived for Tauri in phase 4.
  - The "no cold offline boot" non-goal is lifted for Tauri (phase 2) and for the PWA (phase 3).
- **PRD 00 §17 `FND-FR-104`:** "no tokens in web storage" stays for the web; native apps keep their token in the OS keystore.
- **PRD 00 §4 / CLAUDE.md:** "compute capability-dependent data in server loads" becomes "read the evaluated capability set from `GET /business/:id/capabilities`; the manifest never ships to clients".
- **PRD 03 `POS-FR-50`:** native printing path added; WebUSB stays optional.
- **PRD 04:** KDS offline column, LAN hub in phase 5.
- **`pwa-brief.md` §8:** superseded by this brief.

---

## 12. Sources

Tauri and platform

- [1] Tauri: SvelteKit guide. https://v2.tauri.app/start/frontend/sveltekit/
- [2] Tauri: capabilities and security. https://v2.tauri.app/security/capabilities/
- [3] Tauri: plugin list and SQL plugin. https://v2.tauri.app/plugin/ · https://v2.tauri.app/plugin/sql/ · https://v2.tauri.app/plugin/stronghold/
- [4] Tauri 2.0 stable (Oct 2024). https://v2.tauri.app/blog/tauri-20/
- [5] Tauri mobile maturity (third-party). https://blog.codercops.com/blog/tauri-2-desktop-mobile-apps-rust-web-2026 · https://rustify.rs/articles/rust-tauri-vs-electron-2026 · https://tech-insider.org/tauri-tutorial-cross-platform-rust-app-2026/
- [6] Tauri updater. https://v2.tauri.app/plugin/updater/
- [7] Tauri window API (no kiosk built-in), issue #15453. https://v2.tauri.app/reference/javascript/api/namespacewindow/ · https://github.com/tauri-apps/tauri/issues/15453
- [7b] Windows kiosk / Assigned Access. https://learn.microsoft.com/en-us/windows/iot/iot-enterprise/customize/kiosk-mode
- [14] Tauri Windows installer and WebView2 modes. https://v2.tauri.app/distribute/windows-installer/
- [14b] Tauri bundle size (third-party). https://tech-insider.org/tauri-vs-electron-2026/

Printing

- [8] `escpos` crate. https://github.com/fabienbellanger/escpos-rs · https://docs.rs/escpos
- [9] tauri-plugin-thermal-printer; tauri-plugin-esc-pos; printer plugin proposal. https://github.com/luis3132/tauri-plugin-thermal-printer · https://lib.rs/crates/tauri-plugin-esc-pos · https://github.com/tauri-apps/plugins-workspace/issues/3340
- [10] Raw printer on Windows. https://github.com/qzind/tray/wiki/Setting-Up-A-Raw-Printer-in-Windows
- [11] WebUSB / Web Serial and the Windows driver problem. https://developer.chrome.com/docs/capabilities/serial · https://wicg.github.io/webusb/ · https://github.com/NielsLeenheer/WebUSBReceiptPrinter
- [12] Web Bluetooth can't reach SPP. https://lists.w3.org/Archives/Public/public-web-bluetooth/2024Jan/0002.html
- [13] Cash drawer kick command. https://www.proxynodes.com/guides/cash-drawer-kick-command · https://www.smartlab.at/tabshop-pos/escpos-codes/

Signing

- [15] Code-signing hardware-key rule (2023), 460-day validity (2026). https://www.gogetssl.com/wiki/industry-changes/code-signing-2023/
- [16] OV/EV prices. https://www.ssl.com/products/software-integrity/code-signing/ov/ · https://www.ssldragon.com/ssl-certificates/code-signing/ · https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options
- [17] EV no longer gets instant SmartScreen reputation. https://learn.microsoft.com/en-us/answers/questions/1846647/program-requirements-microsoft-trusted-root-program · https://knowledge.digicert.com/alerts/ev-signed-application-showing-microsoft-defender-smartscreen-warnings
- [18] ToDesktop PSA. https://www.todesktop.com/blog/posts/windows-apps-psa-ev-certs-do-not-grant-immediate-reputation-anymore
- [19] Play App Signing. https://developer.android.com/guide/app-bundle/faq
- [19b] Apple notarization. https://developer.apple.com/news/?id=06032019i
- [20] Azure Artifact Signing pricing and eligibility (not India). https://azure.microsoft.com/en-us/products/artifact-signing · https://learn.microsoft.com/en-us/answers/questions/5890809/inquiry-regarding-azure-trusted-signing-geographic

Sync engines

- [21] PowerSync licensing and Open Edition. https://powersync.com/legal/licensing-terms · https://powersync.com/blog/powersync-open-edition-release · https://ratemypricing.vercel.app/powersync-com-pricing
- [22] PowerSync setup, Sync Streams, web SDK. https://docs.powersync.com/intro/setup-guide · https://docs.powersync.com/sync/overview · https://docs.powersync.com/client-sdks/reference/javascript-web
- [23] PowerSync Tauri SDK alpha. https://docs.powersync.com/client-sdks/reference/tauri · https://releases.powersync.com/announcements/introducing-the-powersync-tauri-sdk-alpha
- [24] ElectricSQL. https://electric.ax/pricing · https://electric.ax/blog/2026/04/02/electric-cloud-pricing · https://queryplane.com/blog/electricsql-postgres-sync-engine/
- [26] Zero, Replicache, RxDB, TinyBase, LiveStore, Triplit, Automerge. https://zero.rocicorp.dev/docs/release-notes/1.0 · https://zero.rocicorp.dev/docs/open-source · https://rxdb.info/premium/ · https://tinybase.org/ · https://github.com/livestorejs/livestore · https://supabase.com/blog/triplit-joins-supabase · https://github.com/automerge/automerge

India GST and UPI

- [25] CGST Rule 46; GSTN advisory on new series each FY. https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/rules/cgst_rules/active/chapter6/rule46_v1.00.html · https://taxguru.in/goods-and-service-tax/advisory-gst-taxpayers-invoice-series-wef-1st-april-2019.html
- [27] E-invoicing threshold ₹5 cr (Notification 10/2023) and exemptions. https://taxguru.in/goods-and-service-tax/invoicing-applicable-1st-august-2023.html · https://www.indiafilings.com/learn/gst-e-invoicing-recent-amendment (restaurants are not in the exempt list; this is an inference, not an explicit source)
- [27b] B2C dynamic QR (AATO > ₹500 cr). https://cleartax.in/s/e-invoicing-qr-code-b2c-transactions
- [28] 30-day IRN reporting limit for AATO ≥ ₹10 cr from 1 Apr 2025. https://einvoice6.gst.gov.in/content/revised-time-limit-for-e-invoice-reporting-for-businesses-with-aato-of-%E2%82%B910-crores-above/
- [29] GSTR-1 Table 13 mandatory (May 2025). https://www.taxscan.in/attention-gstr-1-1a-filers-new-filing-rules-you-must-follow/522913 · https://busy.in/gst/a-guide-to-gstr-1/
- [33] UPI Lite / Lite X / 123PAY limits. https://www.business-standard.com/finance/news/rbi-enhances-upi-lite-wallet-limits-updates-offline-payments-framework-124120401144_1.html · https://www.deccanherald.com/technology/npci-developing-offline-upi-feature-for-payments-without-internet-4082826

POS vendors

- [30] Toast offline mode and offline card payments. https://doc.toasttab.com/doc/platformguide/adminOfflineCCPayments.html · https://support.toasttab.com/en/article/Using-Toast-in-Offline-Mode
- [31] Toast local sync hub and KDS offline. https://doc.toasttab.com/doc/platformguide/platformOfflineModeLocalSync.html · https://doc.toasttab.com/doc/platformguide/platformOfflineKDSDevices.html
- [32] Square offline payments. https://squareup.com/help/us/en/article/7777-process-card-payments-with-offline-mode · https://developer.squareup.com/docs/mobile-payments-sdk/ios/offline-payments
- [32b] Square: no LAN hub (forum). https://community.squareup.com/t5/Payments-Troubleshooting/Can-you-use-an-ethernet-kitchen-printer-when-in-offline-mode/m-p/682402
- [34] Petpooja five-day offline and POS Local. https://blog.petpooja.com/operations-workflows/must-try-features-petpooja-pos/ · https://blog.petpooja.com/industry-business-guides/petpooja-pos-local-that-keeps-data-in-house/
- [35] Loyverse offline. https://support.loyverse.com/en/articles/3178196-offline-use-of-loyverse-pos
- [36] Restroworks reviews (no official doc). https://www.capterra.com/p/142877/Restroworks/reviews/
- Lightspeed: https://www.lightspeedhq.com/uk/blog/lightspeed-restaurant-k-series/ · https://o-series-support.lightspeedhq.com/hc/en-us/articles/31329361292571-Working-with-Lightspeed-Offline

LAN

- [37] Chrome Local Network Access. https://developer.chrome.com/blog/local-network-access · https://developer.chrome.com/release-notes/142 · https://steeleobrienconsulting.com/blog/chrome-local-network-access/
- [38] `mdns-sd` crate. https://crates.io/crates/mdns-sd
- [39] axum WebSocket example. https://github.com/tokio-rs/axum/blob/main/examples/websockets/src/main.rs

Gaps in the research:

- Toast's full offline operations page returned 403.
- There is no official Lightspeed K-Series or Restroworks offline feature list.
- The restaurant e-invoicing position is inferred from the exemption list.
- Platform matrices for the community printer plugins were not verified page by page.
