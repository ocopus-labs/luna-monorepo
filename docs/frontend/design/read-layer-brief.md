# Client read layer: local data, images and offline reads (research and design brief)

Status: **plan, docs only.** This PR changes no app code.
Date: 2026-10-12.

Scope: **reads only.** This covers everything a device keeps locally so screens render fast and survive a flaky or missing connection: API data, images, fonts, icons and the app shell. **Writes, the outbox, optimistic updates and conflicts are out of scope.** They get their own brief. This brief only leaves seams for them (§11).

Surfaces:

- `apps/web`: SvelteKit 2.70, Svelte 5 runes, adapter-node SSR. PWA phase A has shipped, with a hand-written service worker in `src/service-worker.ts` and the policy in `src/lib/pwa/cache-policy.ts`.
- `packages/client-core`: TanStack Query core (`query/client.ts`, `query/keys.ts`), the staff, customer and public clients (`http/clients.ts`), the socket manager (`realtime/*`) and the storage registry (`storage/registry.ts`).
- `apps/api`: NestJS 12, Socket.IO gateways (`order.gateway.ts`, `waitlist.gateway.ts`), Cloudinary uploads (`lib/common/upload/cloudinary.service.ts`, `modules/media/media.constants.ts`).
- Future shells: Tauri 2 desktop (`tauri-offline-brief.md`, PR #150) and Capacitor 8 mobile (`native-apps-brief.md`, PR #157).

Read for this brief:

- `CLAUDE.md`
- `docs/frontend/prd/00-foundations.md`: §6 data layer, §9 realtime, §10 offline, §11 storage hygiene
- `docs/frontend/design/pwa-brief.md`: §4.4 service worker scope, §7 security, §8 offline outline
- `docs/frontend/design/tauri-offline-brief.md` (branch `docs/tauri-offline-brief`): §3.2 capabilities, §3.4 local store, §3.5 snapshot/changes, §3.11 encryption, phase 2 (OFF-01, OFF-02), D3, D4
- `docs/frontend/design/native-apps-brief.md` (branch `docs/native-apps-brief`): §4.4 named-statement allow-list, NAT-12
- Code: `packages/client-core/src/{query,http,realtime,storage,pos,orders,tables,business}`; `apps/web/src/{service-worker.ts,lib/pwa/*,lib/session/staff.ts,lib/pos/PosRegister.svelte,lib/kds/*,lib/orders/live.svelte.ts,lib/catalog/ItemThumb.svelte,lib/shell/BusinessMark.svelte}`; `packages/ui/src/item-tile/ItemTile.svelte`; `apps/web/src/routes/(protected)/[business]/[slug]/+layout.server.ts` and `pos/+layout.server.ts`; `apps/api/src/modules/order/order.gateway.ts`, `menu/menu.service.ts`, `lib/common/utils/business-settings.util.ts`, `lib/common/interceptors/http-cache.interceptor.ts`
- PR #158 (`feat/web-business-menu-images`, merged to `dev`): logo and menu photos across the app

Sources are listed in §17 and cited inline as `[n]`.

---

## 0. Summary

**What we should build.**

- **One read cache with three tiers, all disposable.** The server stays the single source of truth. Losing the cache only means downloading again.
  1. **Memory:** TanStack Query, as today.
  2. **Persisted data:** an opt-in, per-query persister. It sits on one `StorageAdapter` interface in `client-core`: IndexedDB on the web/PWA, SQLite through typed commands in Tauri and Capacitor.
  3. **Images:** the HTTP cache. On the web there is also a separate service-worker image cache; on native, a disk image cache. **No app-imposed size or count caps** (user decision 2026-10-12): the browser/OS quota is the only ceiling, and pruning is by reference, not by size (§4.9).
- **Only a small, named set of queries persists (class A):**
  - the POS menu, favorites and tender settings;
  - kitchen stations;
  - tables and the floor layout;
  - open/active orders, as a projection with the PII stripped;
  - stock states;
  - the business list and context, as a projection.

  That is under ~1 MB per business. Everything else is memory-only (B) or never cached at all (C: money, Customer PII, admin). **The class is declared next to the query key, deny-by-default, and enforced by a test.**
- **Persist the wire DTO, not the parsed view.** The POS view models hold `bigint` money and `Map`s (`pos/model.ts`), which can't be serialised. Class-A queries store the raw response and parse in `select`.
- **Freshness is event-driven, with a cheap version check on reconnect.**
  - The socket events we already emit invalidate by key.
  - A new `GET /business/:id/sync-state` returns per-family versions, so a device back after 2 h refetches only what changed, with jitter so ten tills behind one NAT don't trip the per-IP throttle.
  - Two missing server signals are added: a `catalog:changed` revision on every menu write, and `settings:changed`.
  - Two existing signals that the web ignores today get wired up: `menu:published` and `subscription:plan_changed`.
- **Images get much cheaper and faster by transforming at delivery.**
  - Today every thumbnail downloads the stored original: up to 1600 px for catalog photos and 500 px for logos (PR #158 uses full `secure_url`s).
  - A Cloudinary URL builder in `client-core` adds per-use presets with `f_auto,q_auto`, at 1x/2x only.
  - On a sample image that is roughly **15–25× fewer bytes per tile** (§7.7).
  - The SW gets a separate image cache, stale-while-revalidate, only our cloud's folders, with no size cap: images no longer referenced by the current menu, logos or floor plans are pruned instead. It requires **CORS image requests**, because opaque responses each count ~7 MB against quota.
  - Menu tile prefetch runs on unmetered connections only.

**Findings worth knowing (corrections to assumptions).**

1. **On today's SSR web, persisted data can't give a cold offline boot.**
   - A staff page can't render without its server loads (session, context, nav, access).
   - The SW correctly never stores HTML or `__data.json`.
   - Even a warm tab fails as soon as it navigates to a route with its own `+page.server.ts`/`+layout.server.ts`.
   - What persistence *does* give the SSR web is an instant warm boot (the menu paints from IndexedDB in ~tens of ms while the network refetches) and resilience while a page stays open.
   - **A cold offline boot on the web waits for TAURI-02** (universal loads + a data-free SPA shell). We don't build a separate offline POS route (§6).
2. **Menu edits emit no realtime signal.**
   - Item, category and modifier writes in `menu.service.ts` emit nothing.
   - Only an explicit publish emits `menu:published`, and the web doesn't listen to it (`menu:published` and `subscription:plan_changed` appear nowhere in `apps/web/src`, although FND-FR-63 requires both).
   - A second till learns about a price change only through its 30 s `staleTime` on mount or focus.
   - Persisting the menu makes this worse unless BE-READ-02 lands first, so it is a pre-launch item (§13).
3. **Persisting `GET /menu` needs a cost check for STAFF.** The menu DTO still declares legacy `ingredients[].costPerUnit` and `foodCost` (`menu-response.dto.ts` L93–96). New writes no longer set them, but old documents may still carry them. READ-00 verifies the read strips them before any STAFF device persists the menu (the "staff see only accessible" rule).
4. **Open orders carry `customerInfo` and `deliveryAddress` over HTTP.** The socket payload already strips them (`toSocketOrder`, `ORDER_PII_FIELDS`). The persisted projection must reuse that same list, moved to `@ocopus/domain`, and also drop `customer.name`.
5. **Cloudinary delivery is CORS-ready and immutable.** A probe on 2026-10-12 of a versioned transformed URL returned:
   - `Access-Control-Allow-Origin: *`;
   - `Cache-Control: private, no-transform, immutable, max-age=2592000`;
   - `Timing-Allow-Origin: *`;
   - `Vary: Accept,User-Agent,Save-Data`.

   Two consequences: the SW must match with `ignoreVary` and prefetch with the image `Accept` header, or every prefetch misses (§7.4). And `transferSize` is measurable from Resource Timing (§10).
6. **Anyone can mint transformations of our public images and burn credits.** Each new URL variant is a billable transformation [11]. We should turn on **strict transformations** and allow only our preset strings [14] (D-R10).
7. **`signOutEverywhere` posts `CLEAR_RUNTIME` and navigates away immediately.** Once the SW holds image caches, the message can be lost. The sign-out has to await an acknowledgement, with a timeout (§9.2).

**Timing.**

- Pre-launch (small, high value, no offline promise):
  - **READ-00**: audit and measure (S).
  - **READ-01**: Cloudinary URL builder, presets and strict transformations (S/M).
  - **BE-READ-02 + the missing listeners**: correctness of the POS today (S).
- Post-launch, in order: READ-02..07 (warm-boot persistence, freshness, SW image cache, measurement), then READ-08 after TAURI-02 (PWA cold-boot read), then READ-09/10 with OFF-01/NAT-12 (native adapters and the image disk cache).
- Total: ≈ 12 items, ~35–50 agent-days serial (§13).

---

## 1. Current state

| # | Fact | Evidence | Consequence for the read layer |
|---|---|---|---|
| S1 | **No shared GET cache, stale immediately.** `createQueryClient` sets `staleTime: 0`, `gcTime: 5 min`, `refetchOnWindowFocus: true`, and the HTTP client sends `cache: 'no-store'`. | `client-core/src/query/client.ts`, `http/clients.ts` | Persistence is purely additive: queries opt in. The browser HTTP cache never holds API JSON, which is correct. |
| S2 | **Queries run only in the browser.** The root layout builds one `QueryClient` per tab with `enabled: browser`. SSR renders no query data. | `apps/web/src/routes/+layout.svelte` | A persisted cache can't cause hydration mismatches. SSR always sends skeletons for query-driven sections, and the client fills them in (§4.4). |
| S3 | **Keys are hierarchical and business-first.** `['biz', businessId, …]`; `releaseBusiness` and `clearAllQueries` exist. Families: `posKeys`, `ordersKeys`, `tablesKeys`, `floorKeys`, `catalogKeys`, `inventoryKeys`, `financeKeys`, `analyticsKeys`, `customerKeys`, `adminKeys` … (27 families). | `query/keys.ts`, `*/api.ts` | The class registry can be keyed on the family prefix (§4.8). |
| S4 | **Parsed views are not JSON-safe.** `PosMenu` has `priceMinor: bigint`, `optionPrices: ReadonlyMap<string, bigint>` and `byId: Map`. `fetchPosMenu` parses inside the `queryFn`. | `client-core/src/pos/model.ts`, `pos/api.ts` | Persist the raw DTO and parse in `select` (§4.3). |
| S5 | **Server-only loads gate every staff route.** Session, context, nav and per-area access come from `+layout.server.ts` and `$lib/server/*-access.ts`. The POS tender list loads in `pos/+layout.server.ts`. | Tauri brief §1 B2/B3 | They aren't queries, so they can't be persisted today. After TAURI-01/02 they become queries (capability set, context) and join class A as projections. |
| S6 | **The SW stores no data.** It precaches hashed build output, icons and `offline.html`. It never intercepts `/api/**`, `__data.json` or cross-origin requests. Navigations get the network, with `offline.html` on a network error only. | `service-worker.ts`, `cache-policy.ts` `fetchDecision` | Cloudinary images are cross-origin, so they bypass the SW today. The image cache is a new, separately named branch (§7.3). |
| S7 | **Storage registry covers local/session storage only.** `storage: 'local' \| 'session'`; user keys `u:<userId>:`; `clearUserStorage`, `adoptUser`. | `client-core/src/storage/registry.ts` | It gains `storage: 'idb'` entries and namespace-level wipes (§4.5). FND-FR-75 already anticipates `idb` and `cache`. |
| S8 | **Socket events (server → web).** `order:created`, `order:updated`, `item:status`, `order:completed`, `table:updated`, `floor:updated {areaId, layoutVersion}`, `catalog:stock_state {changes}`, `menu:published`, `subscription:plan_changed` (room `business:<id>`); `display:changed` (display rooms); `waitlist:updated` (full queue). Order payloads are PII-stripped (`toSocketOrder`). | `order.gateway.ts` L476–580, `waitlist.gateway.ts` L161 | These drive invalidation (§5.1). The web listens to all of them **except `menu:published` and `subscription:plan_changed`**. |
| S9 | **Version fields exist, but are partial.** `business.settings.versions[section]` covers 14 sections (BE-SET-02), bumped on each versioned save and present in the business context. `menuVersion` is bumped only by publish. `layoutVersion` exists per floor area. | `business-settings.util.ts`, `settings.ts`, `menu.service.ts` L1414, `table.service.ts` | Enough for the settings and the floor; the menu needs a revision on every write (BE-READ-02). |
| S10 | **Menu writes are silent.** `updatedAt` is set per item, category and group, but no event is emitted. Only `publishMenu` emits `menu.published`. | `menu.service.ts` | Other tills and the KDS see edits only on refetch (staleTime 30 s, on mount and focus). |
| S11 | **Images are full-size.** Uploads store a limited original: avatar 512, catalog 1600, floor 2400, logo 500 (`crop: limit`, `q_auto`). The web renders `secure_url` straight into 40–64 px thumbs, 4:3 tiles (`width=360`) and a 272 px hero. There is no `srcset` and no delivery transformation anywhere in `apps/web`, `packages/ui` or `client-core`. | `cloudinary.service.ts`, `media.constants.ts`, `ItemThumb.svelte`, `ItemTile.svelte`, `BusinessMark.svelte`, `store/ItemSheet.svelte` | READ-01 is the largest single speed and cost win (§7.7). |
| S12 | **Placeholders exist.** `ItemThumb` and `BusinessMark` render the initial on a quiet tile when there is no image or it fails (`onerror`). `ItemTile` shows a category icon. | same | Keep this. It is the agreed placeholder, so we don't add a blur-up at launch (§7.5). |
| S13 | **Per-IP throttles are shared by every till behind one NAT.** HTTP is 15/1s, 100/10s, 300/60s; sockets have separate per-handler limits. | `CLAUDE.md` | Reconnect catch-up must be staggered and minimal (§5.3). |
| S14 | **Fonts and icons are bundled.** `@fontsource-variable/inter` is imported by the root layout and hashed into `_app/immutable/assets`. Solar icons are compiled components. `QrCode` renders client-side in `packages/ui`. | `+layout.svelte`, `packages/ui` | Already offline-safe through the precache (§8). |
| S15 | **Maps only on guest pages.** Leaflet with `PUBLIC_MAP_TILE_URL` (OSM default) on the storefront checkout, address fields and order tracking. | `env-schema.ts`, `store/LocationPicker.svelte` | No SW on guest pages (D-A2), and OSM forbids prefetch and offline use [16]. Tiles stay HTTP-cache-only (§8). |

---

## 2. Goals, non-goals and recorded decisions

### 2.1 Goals

| ID | Goal | Measure |
|---|---|---|
| RG1 | The POS and KDS paint real content instantly on a warm boot | POS menu grid visible < 1 s after navigation start on a warm device (persisted cache + SW shell); < 2.5 s cold on 4G on a ₹10k Android tablet (§10.2) |
| RG2 | A connection blip never blanks a screen | With the socket down and the API failing for 5 min, every class-A surface keeps rendering its last data with an honest age label |
| RG3 | Freshness after reconnect is fast and cheap | After 2 h offline, the device is current within 5 s of reconnect, using ≤ 1 + (changed families) requests, staggered |
| RG4 | Nothing sensitive is written to the device | A storage scan after a full STAFF and MANAGER session finds no Customer phone/email/address, no money aggregate and no admin data in IndexedDB, Cache Storage, localStorage or sessionStorage (extends FND-FR-79's test) |
| RG5 | Images cost less and load faster | Bytes per POS cold fill and per QR guest session drop ≥ 10×; Cloudinary credits per business per month are tracked |
| RG6 | One design across web, PWA, Tauri and Capacitor | The same `StorageAdapter`, class registry and image presets on every target; only the adapters differ |

### 2.2 Non-goals

- Offline writes, the outbox, optimistic updates, replay and conflicts: the next brief.
- A web cold offline boot before TAURI-02 (§6).
- Persisting reports, analytics, finance, cash drawer, payments, billing, admin, Customer data, the assistant transcript or settings forms.
- A sync engine (PowerSync, Electric). The Tauri brief's custom snapshot + changes decision (D2) stands. This brief's version check is its read-side precursor.
- Caching images for guests in a SW: guests get no SW (pwa-brief D-A2). They benefit from transformed URLs and the HTTP cache.
- Offline maps.

### 2.3 Decisions already agreed (recorded, not reopened)

| # | Decision |
|---|---|
| A1 | The server is the single source of truth. The read cache is disposable: losing it means downloading again. |
| A2 | Durable local data (future unsynced writes) lives only in native SQLite (Tauri, Capacitor), never in the browser. The browser cache is read-only and evictable. |
| A3 | One storage adapter interface in `client-core`, with an IndexedDB adapter (web/PWA) and SQLite adapters (Tauri Rust side, Capacitor). |
| A4 | Never cache money reports, admin data or Customer PII unencrypted. Cache only what the server returned to this user (STAFF never see money totals). |
| A5 | Key by user + business, and wipe on sign-out and on business switch. |
| A6 | A build-version buster (interpreted in §4.2 as the build's *data* version; D-R4). |
| A7 | Refresh via socket events and `versions.*`; BroadcastChannel across tabs. |
| A8 | Images are not stored in IndexedDB. They use the HTTP cache, Cloudinary versioned URLs, right-sized transforms and a separate SW image cache (stale-while-revalidate, only our Cloudinary account), plus a menu thumbnail prefetch. On native: a disk image cache. **Amended 2026-10-12 by the user:** no app-imposed caps on any cache (the ~300 images / ~30 MB LRU and the native limits are dropped); the browser/OS quota is the only ceiling, with reference-based pruning and a "Clear saved data" action (§4.9). When an image is missing: a placeholder with the item's initial. |

---

## 3. Inventory of what is read

**Classes.**

- **A: persist and show instantly.** Written to the device's read cache, restored on boot, labelled with its age when it's not fresh.
- **B: memory only.** TanStack Query in memory, default `gcTime`, dropped on reload, business switch and sign-out.
- **C: never cached.** Not persisted, `gcTime` ≤ 60 s, never in the SW, cleared on business switch and role change. This is money, PII and admin data. A class-C query stays in memory only for as long as the screen shows it.

**Size** is an estimate for a typical 150-item outlet (READ-00 measures it). **Rate** is how often it changes during service.

| Surface | Reads (query family) | Roles | Size | Change rate / who changes it | Live signal today | Class | Why |
|---|---|---|---|---|---|---|---|
| **POS** | Menu `GET …/menu` (`posKeys.menu`, also the catalog's key) | STAFF+ | 150–400 KB raw JSON | Low during service; managers edit | **none on edit**; `menu:published` on publish (unhandled) | **A** | The till can't sell without it; prices are needed to build a cart (the server re-prices anyway, FND-FR-47). Must be cost-free for STAFF (finding 3). |
| POS | Favorites `…/menu/favorites` | user | < 2 KB | Rare, user | none | **A** (user scope) | Instant tile order. |
| POS | Tender list (`settings.paymentMethods`) | STAFF+ | < 1 KB | Rare, owner | `versions.paymentMethods` | **A** after TAURI-02 (a server load today) | Needed to open the till. |
| POS | Tables `…/tables` (`posKeys.tables`) | STAFF+ | 20–40 KB | High (seat/free) | `table:updated` | **A** | Dine-in needs the floor status; volatile, so short maxAge. |
| POS | Open orders (`posKeys.openOrders`) | STAFF+ | 50–150 KB | High | `order:*`, `item:status` | **A as a projection** | Rounds and pay-later need them. `customerInfo`, `deliveryAddress`, `trackingToken`, `customer.name` stripped (finding 4). |
| POS | Stock states (`inventoryKeys.stockStates`) | STAFF+ (`inventory` on) | 5–20 KB | Medium | `catalog:stock_state` | **A** | Sold-out tiles; carries no costs (inventory brief §5.3). Short maxAge. |
| POS | Quote (`posKeys.quote`) | STAFF+ | 2 KB | Per cart change | n/a | **C** | Money computed per cart; a stale quote must never be shown (FND-FR-48). |
| POS | Customer (`posKeys.customer`), loyalty summary, coupons applicable, approvers | STAFF+ | small | per use | none | **C** (customer, loyalty) / **B** (coupons, approvers) | Customer PII (encrypted domain). Coupons and approvers are short-lived and staff-scoped. |
| POS | Receipt, order (`posKeys.order`, `.receipt`) | STAFF+ | 5 KB | per order | `order:updated` | **B** | Receipts carry the business block and customer GSTIN/contact; printed from memory. |
| **KDS** | Active orders per station (`['biz',id,'orders','kds',station]`, `ordersKeys.active`) | STAFF+ | 30–120 KB | Very high | `order:*`, `item:status` + 10 s poll when not live | **A as a projection** | Kitchen screens are kiosks. A reload during a blip must not blank the board. |
| KDS | Stations (`ordersKeys.stations`) | STAFF+ | < 2 KB | Rare | none (manager edit) | **A** | Station filter and routing. |
| KDS | Recent / today (`ordersKeys.recent`) | STAFF+ | 20–60 KB | High | `order:*` | **B** | Secondary panel. |
| **Tables / floor** | Floor areas (`floorKeys.areas`: layout, fixtures, background URL) | STAFF+ | 50–200 KB | Low (editor) | `floor:updated {layoutVersion}` | **A** | Large and stable; the version-gated refetch is already designed. |
| Tables | Table list / stats (`tablesKeys.list`, `.stats`) | STAFF+ | 20–40 KB | High | `table:updated` | **A** (list) / **B** (stats) | The list is the same data as the POS tables. Stats are cheap to refetch. |
| Tables | Reservations, waitlist (`tablesKeys.reservations*`, `.waitlist`) | STAFF+ | 5–50 KB | Medium | `waitlist:updated` (full queue) | **B** | Guest names and phones (personal data). Memory only. |
| **Orders** | Lists, summary, stats, approvals, approval count | STAFF+ (summary MANAGER+) | 20–200 KB | High | `order:*` + 15 s poll | **B** (lists, approvals) / **C** (summary, stats with totals) | History isn't needed to sell. Approvals carry QR guest contact. Summaries are money. |
| Orders | Detail, payments, refunds, e-invoice | STAFF+ | 5–20 KB | Medium | `order:updated` | **B** (detail) / **C** (payments, refunds, e-invoice) | Detail carries contact data for the role that may see it; payment rows are money records. |
| **Menu / catalog editor** | Items, categories, modifier groups, POS layout, item detail | MANAGER+ | as menu | Editor writes | none | **B** (forms); shares the class-A menu key | The editor must always refetch on mount; recipe and costing are **C** (food cost is money). |
| **Settings** | Business, tax, ordering, QR, online ordering, loyalty, inventory, display, assistant, payment credentials | OWNER/MANAGER | small | Rare | `versions.*` in context | **B** (forms) / **C** (payment credentials, tax registration) | Forms must load fresh for `expectedVersion`. Only the POS-relevant slices (tenders, service-charge flag, tax display) are copied into class A, through the POS bundle. |
| **Business context / capabilities** | `GET /business/slug/:slug/context`, the switcher list; after TAURI-01, `GET /business/:id/capabilities` | all | 5–15 KB | Rare | `subscription:plan_changed` (unhandled), `versions.*` | **A as a projection** after TAURI-02 (SSR server load today) | Needed to render the shell offline. Projection: business identity, palette, timezone, currency, role, tier, features and the capability set. Billing and plan money fields are stripped. |
| **Customers** | Lists, detail, merge, DSR | MANAGER+ | — | — | none | **C** | Encrypted Customer PII (CLAUDE.md, FND-FR-79). |
| **Inventory** | Stock levels, counts, purchasing, suppliers, valuation | MANAGER+ | 20–300 KB | Medium | `catalog:stock_state` (partly) | **B** (levels, counts) / **C** (valuation, costs, purchasing) | Costs are money; counts are work-in-progress forms. |
| **Finance / analytics** | Home live, reports, trends, cash drawer, expenses, GST, payments, exports | OWNER/MANAGER/ACCOUNTANT | — | — | home: `order:*` | **C** | Money aggregates (A4). STAFF's own expenses and the blind drawer count are **B** at most. |
| **Team / schedule / clock** | Members, invites, shifts, time clock | MANAGER+ (own clock: STAFF) | small | Low | none | **B** | Staff contact data is personal data. |
| **Account** | Profile, sessions, linked accounts, consent, billing, plans | user | small | Rare | none | **B** (profile, consent) / **C** (sessions, billing, plans) | Session lists and billing are sensitive. |
| **Assistant** | Conversations, messages | OWNER | — | — | stream | **C** | Transcripts may hold encrypted Customer data (CLAUDE.md). |
| **QR guest / storefront** | Public menu, cart (localStorage, already registered), order tracking, display board | anonymous / end customer | 100–300 KB | Low | `display:changed` (board) | **B** | Guest phones have no SW (D-A2). End-customer PII is never written (FND-FR-79). Images are the win here (§7). |
| **Platform admin** | Everything under `/admin` | SUPER_ADMIN | — | — | none | **C**, and **persistence fully off** for the session | Admin data; impersonation never persists anything (Tauri §2.4). |
| **In flight (other agents)** | Call-waiter events; aggregator orders | STAFF+ | small | High | new events | **B** for call-waiter; aggregator orders follow the open-order projection | Register their events in the event map (§5.1) when they merge. |

**Totals for class A per user+business:** ≈ 0.4–1 MB raw JSON (menu-dominated), ≈ 0.5–1.3 MB stored with encryption overhead and metadata. This agrees with the Tauri brief's "snapshot under 1 MB" (§3.5).

### 3.4 Class B kept on owners' and managers' devices (OFF-04b, user decision 2026-10-16)

The user reversed "money is never persisted" for one case (offline-write-brief §18.4): an owner's or manager's device keeps today's business figures so the dashboard and Owner home show them offline. These families are **class B with `persistFor: 'manager'`** in `query/classes.ts`, not class A:

| Family | Key | Projection | maxAge |
|---|---|---|---|
| Owner home today | `ownerKeys.today` | none (server aggregate) | 24 h |
| Approvals waiting | `ownerKeys.approvals` | none (staff requester names) | 24 h |
| The owner's alerts | `ownerKeys.alerts` | none | 24 h |
| Outlets today | `ownerKeys.outletsToday` (the account rollup, saved under the business on screen) | `outletsNoMoney` (names, open state, order counts; no net sales, bills or total, since a demotion in another outlet wouldn't wipe this copy) | 24 h |
| Dashboard home / overview | `analyticsKeys.home`, `.overview` (per date range) | none | 24 h |
| Payments list / summary | `financeKeys.paymentList`, `.paymentSummary` | `paymentNoPii` (an allowlist of row fields; guest name, gateway id and transaction reference written as null; an unknown shape isn't written at all) | 24 h |

Rules: `user+business` scope in the same encrypted store (AES-GCM per user on the web, SQLCipher in the apps); `persistentQuery` writes and shows them only when the namespace was reconciled for a MANAGER+ role (`mayPersistFor`, checked on every read, write and cross-tab adopt; never STAFF, never ACCOUNTANT); a demotion wipes the namespace (§9.2); a 403 on one wipes it like class A. `readiness.svelte.ts` saves them on MANAGER+ **personal** devices whenever the business opens online (a shared till doesn't), and "Ready for offline" needs today's figures and the dashboard there. A projection that doesn't recognise its input returns `SKIP_PERSIST` and nothing is written (fail closed). Owner home stays behind the owner lock. The read-cache schema hash (`read-cache-version.mjs`) now covers these routes too, so a shape change busts the copies. `test/read-classes.test.ts` pins the list.

---

## 4. Data cache design

### 4.1 Layers

```
 screen (Svelte)        createQuery({ ...persistentQuery(posMenuQuery(biz)) })
   │
 client-core/query      class registry (A/B/C)  ·  persistentQuery() helper  ·  event map
   │                      │
   │                    client-core/read/       ReadCache: codec, maxAge, buster, pruning, BroadcastChannel
   │                      │
   │                    client-core/local/      StorageAdapter (shared with OFF-01)
   │                      ├─ adapters/idb.ts            web / PWA (idb, AES-GCM values)
   │                      ├─ adapters/tauri-sqlite.ts   Rust ocopus-store, SQLCipher, named statements
   │                      ├─ adapters/capacitor-sqlite.ts  @ocopus/capacitor-store, SQLCipher
   │                      └─ adapters/memory.ts         tests, SSR, impersonation
   │
 client-core/media      Cloudinary URL builder + presets  ·  prefetch planner
   │
 service worker         shell precache (today)  +  ocopus-img-v1 (new)
```

`client-core` stays framework-free. Only the query wiring helpers sit in `src/svelte/**` (the ESLint boundary is unchanged).

### 4.2 TanStack Query persistence

**Choice: a per-query persister, opt-in, wrapped by us.**

| Option | How | For us |
|---|---|---|
| `persistQueryClient` + `createAsyncStoragePersister` [2] | Dehydrates the **whole client** into one blob, throttled to 1/s, restores everything at boot. `shouldDehydrateQuery` filters. | One blob mixes namespaces, so wiping one business means rewriting the blob. The menu (400 KB) is rewritten on every unrelated query change. Boot waits for the whole restore. **Rejected.** |
| **`experimental_createQueryPersister`** [1] (`@tanstack/query-persist-client-core`) | **One entry per query** (`prefix-queryHash`). Wraps the `queryFn`, so it restores lazily on first use and persists after each successful fetch. `networkMode` defaults to `offlineFirst`, so a restore works with no network. `restoreQueries(filters)`, `removeQueries(filters)` and `persisterGc()` need `entries` on the storage. | Matches namespacing (the prefix carries user + business), selective wipes and per-family maxAge. **Chosen**, behind our own wrapper because the API is marked experimental (pin the patch version; D-R1). |
| Our own minimal persister | The same idea with no dependency | Fallback if the experimental API churns. The wrapper makes the swap local to `client-core/read`. |

**How it is wired.**

- **The class registry** (`client-core/src/query/classes.ts`, new) maps a key-family prefix to its class and policy:

  ```ts
  export const READ_CLASSES = {
    'biz/*/menu':              { class: 'A', maxAge: H(72), revalidateAfter: M(5),  scope: 'business', projection: 'menuForRole' },
    'biz/*/pos/favorites':     { class: 'A', maxAge: D(30), revalidateAfter: M(30), scope: 'user+business' },
    'biz/*/pos/tables':        { class: 'A', maxAge: H(12), revalidateAfter: 0,     scope: 'business' },
    'biz/*/pos/open-orders':   { class: 'A', maxAge: H(12), revalidateAfter: 0,     scope: 'business', projection: 'orderNoPii' },
    'biz/*/orders/kds/*':      { class: 'A', maxAge: H(12), revalidateAfter: 0,     scope: 'business', projection: 'orderNoPii' },
    'biz/*/kitchen-stations':  { class: 'A', maxAge: D(7),  revalidateAfter: M(30), scope: 'business' },
    'biz/*/tables/floor-areas':{ class: 'A', maxAge: D(7),  revalidateAfter: 'version', scope: 'business' },
    'biz/*/tables/list':       { class: 'A', maxAge: H(12), revalidateAfter: 0,     scope: 'business' },
    'biz/*/inventory/stock-states': { class: 'A', maxAge: H(1), revalidateAfter: 0, scope: 'business' },
    'biz/*/pos/quote/*':       { class: 'C' },
    'biz/*/finance/**':        { class: 'C' },
    // … every family listed; anything unlisted is B (memory) — never A by default
  } as const;
  ```

- **`persistentQuery(def)`** returns `{ persister, gcTime, meta: { readClass: 'A' } }` only if the registry says A for that key. It throws in development if a caller asks to persist a B or C key.
- **The default for unlisted keys is B.** A **unit test** walks every exported `*Keys` builder with fixture ids and asserts that none of the families in the C list is reachable by `persistentQuery` (deny-by-default).
- **The persister prefix** is `rc:v<READ_SCHEMA>:u:<userId>:b:<businessId>:` (user scope: `rc:v<n>:u:<userId>:`). The storage key is `prefix + queryHash`.

**maxAge, gcTime and staleness.**

| Setting | Value | Note |
|---|---|---|
| `maxAge` (per family, registry) | 72 h for the menu (= the offline window D4 in the Tauri brief), 12 h for volatile families (one business day), 7 days for stations and floor, 1 h for stock states, 30 days for favorites | Past `maxAge` an entry is deleted on read and never shown. |
| In-memory `gcTime` for class A | 30 min | Persisted data survives memory GC [1]. There is no need for `gcTime ≥ maxAge` (that advice is for the whole-client persister [2]). |
| `staleTime` | unchanged per screen (menu 30 s, open orders 15 s, tables 0) | A restored entry that is stale refetches immediately while it is shown (`refetchOnRestore` default) [1]. |
| `gcTime` for class C | 60 s | Set by `readQuery()` for C families. |

**Buster (A6).**

- `buster = READ_CACHE_VERSION`, a build-time constant equal to `hash(READ_SCHEMA number + the OpenAPI response schemas of class-A endpoints + projection version)`.
- It is generated by `pnpm contract:generate` next to the contract types, so a deploy that changes no class-A shape keeps every device's cache warm. A shape change busts it automatically.
- The literal git SHA would also satisfy A6, but it would cold-start every device on every deploy (several a day), which defeats RG1 (D-R4).

**Dehydrate filters.** Only `status === 'success'` queries are persisted. Never errors, never `pending`. No `setQueryData` result is persisted automatically [1]. The write brief decides when an optimistic value may be persisted (§11).

### 4.3 What gets stored: the wire DTO, projected

- **Class-A `queryFn`s return the raw response** (`Schema<'MenuResponseDto'>` etc.) after a **projection**:
  - `menuForRole` deletes legacy `ingredients`, `foodCost` and any cost field when the context role is STAFF, as a belt-and-braces measure on top of the server fix (READ-00);
  - `orderNoPii` deletes the `ORDER_PII_FIELDS` and `customer.name`.
- The view model is built in `select: parsePosMenu`. TanStack memoises `select` per data reference, so parsing runs once per fetch or restore, not per render.
- Raw DTOs are JSON-safe, versioned by the contract (the buster) and identical across web and native adapters.
- **The projections live in `@ocopus/domain`**, so the API's `toSocketOrder` and the client share one list. Moving `ORDER_PII_FIELDS` and `SOCKET_CUSTOMER_FIELDS` there is part of READ-03.

### 4.4 Coexisting with SSR today and with the SPA/Tauri build later

**SSR web today.**

1. The server renders the shell and server-load data (context, nav, access, tenders). Query sections render their `Skeleton`.
2. On hydration, `createQuery` for a class-A key calls the persister, which reads IndexedDB (one `get`, ~5–30 ms on a mid tablet) and fills the section before the network returns. The network refetch then replaces it.
3. No hydration mismatch is possible, because the server never had query data (S2).
4. To avoid a one-frame skeleton flash on the POS, `PosRegister` awaits `restoreQueries(queryClient, { queryKey: ['biz', id] })` for the class-A families in an `$effect.pre` gate, with a **150 ms cap**. Past the cap it renders skeletons and lets the restore land when it lands.

**After TAURI-02 (universal loads, SPA target).**

- Staff `+layout.ts`/`+page.ts` call `queryClient.ensureQueryData(def)` with the same persisted definitions:
  - online, it resolves from the network (or a fresh restore);
  - offline, it resolves from the persister thanks to `offlineFirst`.
- The context and capability set become class-A projections (S5). This is the path to the cold boot (§6).

**Server side.** The persister is constructed only when `browser` is true. On the server `storage` is `undefined` and the persister is a no-op [1]. `memory.ts` is used in Vitest.

**Impersonation, SUPER_ADMIN and `/admin`.** The `ReadCache` is created in `disabled` mode: every `persistentQuery` degrades to memory-only. This is checked once at shell boot from the session (`impersonation != null` or the admin route group).

### 4.5 The storage adapter interface (shared with OFF-01)

The read cache needs a namespaced KV store. OFF-01's relational store (outbox tables, orders_local) is a superset that comes later, on the same adapters. The interface is **KV first**, with the native SQL shape kept behind it as named statements (native brief §4.4).

```ts
// client-core/src/local/store.ts
export type Scope = 'device' | 'user' | 'business';

export interface Namespace {
  readonly scope: Scope;
  readonly userId?: string;        // required for user/business
  readonly businessId?: string;    // required for business
  readonly area: 'rc' | 'meta' | 'img-index' | (string & {}); // read cache, metadata, image reference index; OFF-01 adds more
}

export interface StoredEntry {
  readonly schema: number;          // READ_SCHEMA at write
  readonly buster: string;          // READ_CACHE_VERSION at write
  readonly writtenAt: number;       // server-adjusted epoch ms (§5.4)
  readonly expiresAt: number;       // writtenAt + maxAge
  readonly codec: 'json' | 'json+aesgcm';
  readonly bytes: number;           // payload length, for accounting
  readonly payload: Uint8Array;     // encoded (and maybe encrypted) value
  readonly meta?: Readonly<Record<string, string | number>>; // e.g. revision, role
}

export interface Usage { readonly bytes: number; readonly entries: number }

export interface StorageAdapter {
  readonly kind: 'idb' | 'tauri-sqlite' | 'capacitor-sqlite' | 'memory';
  /** false for IndexedDB: the browser may evict it (A2). */
  readonly durable: boolean;
  readonly atRest: 'none' | 'webcrypto-values' | 'sqlcipher';

  open(): Promise<void>;
  close(): Promise<void>;

  get(ns: Namespace, key: string): Promise<StoredEntry | undefined>;
  getMany(ns: Namespace, keys: readonly string[]): Promise<(StoredEntry | undefined)[]>;
  set(ns: Namespace, key: string, entry: StoredEntry): Promise<void>;
  setMany(ns: Namespace, entries: readonly (readonly [string, StoredEntry])[]): Promise<void>; // atomic
  delete(ns: Namespace, key: string): Promise<void>;
  keys(ns: Namespace, prefix?: string): Promise<string[]>;

  /** Drop everything matching: all of a user, one user+business, one area, or everything except `device`. */
  clear(selector: NamespaceSelector): Promise<{ entries: number }>;
  usage(selector?: NamespaceSelector): Promise<Usage>;

  /** Quota and persistence (web); native returns { persisted: true }. */
  quota(): Promise<{ usage: number; quota: number; persisted: boolean } | null>;
  requestPersistence(): Promise<boolean>;
}

export type NamespaceSelector =
  | { readonly all: true; readonly keepDevice: boolean }
  | { readonly userId: string; readonly businessId?: string; readonly area?: string };
```

**Above the adapter: `ReadCache`** (`client-core/src/read/cache.ts`):

- **Codec:** `JSON.stringify` → UTF-8 → optionally `Cipher.encrypt(bytes, aad = ns + key + buster)`.
- **Validation:** `expiresAt` and `buster` are checked on read. A mismatch is deleted and returns `undefined`.
- **Size accounting:** a per-namespace `meta` record holds `{bytes, entries, lastUsedAt}`, updated in the same `setMany`.
- **No size caps.** There is no per-business or per-device budget. Entries leave only by `maxAge`, buster/schema change, wipe triggers (§9.2), reference-based pruning (§4.9) or the quota-pressure path below. Per-namespace `{bytes, entries, lastUsedAt}` is kept only to show storage use on Settings › This device and to order quota-pressure eviction.
- **The TanStack facade:** an `AsyncStorage`-shaped object (`getItem`, `setItem`, `removeItem`, `entries`) bound to one namespace, which is what `experimental_createQueryPersister` expects [1].
- **Encryption hook:**

  ```ts
  export interface Cipher {
    readonly id: string;                 // key id, stored in StoredEntry.meta.kid
    encrypt(plain: Uint8Array, aad: Uint8Array): Promise<Uint8Array>; // iv ‖ ciphertext ‖ tag
    decrypt(sealed: Uint8Array, aad: Uint8Array): Promise<Uint8Array>;
  }
  ```

  On the web: AES-GCM-256 with a **per-user, non-extractable** `CryptoKey` [18], kept in the `device-keys` store under `u:<userId>`. On native: an identity cipher, because SQLCipher encrypts the whole database (§9.3).

- **Versioning:** `READ_SCHEMA` covers the envelope; the buster covers the payload shapes. An IndexedDB `onupgradeneeded` from schema *n* to *n+1* **drops the `rc` area** rather than migrating it (it's disposable, A1). OFF-01's durable areas will migrate properly.
- **Registry:** `storage/registry.ts` gains `{ name: 'read-cache', storage: 'idb', scope: 'business', pii: false, clearOn: 'business-switch' }` and `{ name: 'device-keys', storage: 'idb', scope: 'user', pii: false, clearOn: 'logout' }`. The existing lint rule ("direct `indexedDB` use outside the registry is an error", FND-FR-75) covers the adapter.

### 4.6 IndexedDB adapter (web/PWA)

| Library | Size | Fit |
|---|---|---|
| **`idb`** [4] | ~1.2 kB brotli; typed schemas, transactions, cursors, indexes | **Chosen.** We need a compound key `[nsKey, key]`, an index on `nsKey` for namespace wipes and usage, and atomic multi-puts. |
| `idb-keyval` [5] | ~0.5 kB; `entries`, `setMany`, `createStore` | Too thin: one store per DB name, no index, so a namespace wipe would scan everything. |
| Dexie [6] | ~30 kB; live queries, schemas | More than a disposable KV needs. Reconsider only if the web ever gets a relational offline store, which A2 rules out. |

- **Database** `ocopus-local`, version = `READ_SCHEMA`. Stores:
  - `entries`: keyPath `[ns, key]`, index `ns`;
  - `meta`: keyPath `ns`;
  - `device-keys`: keyPath `userId`, values are `CryptoKey`s, which are structured-clonable.
- **`navigator.storage.persist()`** [7][30] is called once, after the first successful POS or KDS load, on installed PWAs (`display-mode: standalone`). Chromium and Safari decide silently from engagement or Home Screen install; Firefox prompts [7][8]. The result is shown in Settings › This device ("Saved data may be cleared by the browser" when it was refused).
- **Quota and eviction:**
  - Chromium allows up to 60% of the disk per origin [7]. Eviction is all-or-nothing per origin and LRU across best-effort origins [7].
  - Safari may evict script-written storage of origins without interaction for a while. Home Screen apps are a factor in granting `persist()` [8]; the 7-day rule is documented by MDN [7].
  - Handling:
    - `QuotaExceededError` on a write → run the §4.9 pressure path: evict least-recently-used **unreferenced** entries first (other businesses' namespaces not open in any tab, stale schema/buster leftovers, unreferenced images), retry, repeat until the write fits or nothing unreferenced is left. If it still doesn't fit, skip persisting that entry (it stays in memory) and count `rc_quota_skip`. **Never fail the UI**: the cache is a cache.
    - **Eviction detection:** a `meta` sentinel written at first boot. If it is missing on a later boot while the device-scoped localStorage `last-user` says this user was here, count `rc_evicted` (§10.3).
- **Transactions are short and per call.** Reads never block on writes from another tab, and IndexedDB serialises writers per store.
- **Private mode or blocked storage:** `open()` fails → fall back to `memory` and mark `ReadCache.degraded`, with no UI noise.

### 4.7 SQLite adapters (shape only, built with OFF-01 / NAT-12)

Both native shells implement the same `StorageAdapter`. Behind it sit the **named-statement allow-list** (native brief §4.4) and the **typed Rust commands** (Tauri brief §3.4). No generic `execute` is reachable from the webview.

```sql
-- client-core/local/statements.ts → statements.json (generated into Rust and Kotlin/Swift)
-- kv.get        SELECT schema, buster, written_at, expires_at, codec, bytes, payload, meta FROM kv WHERE ns = ?1 AND key = ?2
-- kv.put        INSERT INTO kv(ns,key,schema,buster,written_at,expires_at,codec,bytes,payload,meta) VALUES (…) ON CONFLICT(ns,key) DO UPDATE SET …
-- kv.del        DELETE FROM kv WHERE ns = ?1 AND key = ?2
-- kv.keys       SELECT key FROM kv WHERE ns = ?1 AND key >= ?2 AND key < ?3
-- kv.clear_ns   DELETE FROM kv WHERE ns GLOB ?1          -- selector compiled to a GLOB on the ns string
-- kv.usage      SELECT COUNT(*), COALESCE(SUM(bytes),0) FROM kv WHERE ns GLOB ?1
CREATE TABLE IF NOT EXISTS kv (
  ns TEXT NOT NULL, key TEXT NOT NULL,
  schema INTEGER NOT NULL, buster TEXT NOT NULL,
  written_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  codec TEXT NOT NULL, bytes INTEGER NOT NULL, payload BLOB NOT NULL, meta TEXT,
  PRIMARY KEY (ns, key)
) WITHOUT ROWID;
```

| Shell | Adapter | Store | Notes |
|---|---|---|---|
| Tauri (Windows first) | `adapters/tauri-sqlite.ts` → `invoke('store_run', { id, params })` | `ocopus-store` crate, `rusqlite` + `bundled-sqlcipher` (Tauri §3.4/§3.11) | Never the webview's IndexedDB: it can be reset across updates (Tauri brief finding 7). `durable: true`, `atRest: 'sqlcipher'`. |
| Capacitor (Android, then iOS) | `adapters/capacitor-sqlite.ts` → `@ocopus/capacitor-store` `run(id, params)` | SQLCipher (`net.zetetic:sqlcipher-android`, SQLCipher via SPM), key wrapped by Keystore/Keychain (native §4.4) | `@capacitor-community/sqlite` [31] supports SQLCipher but exposes generic `execute`, so it's rejected for the same XSS reason. |

The `kv` table is the read cache. OFF-01 adds its own tables (outbox, orders_local, snapshot_meta …) to the same database.

### 4.8 Enforcement summary

| Rule | Mechanism |
|---|---|
| Only class-A families persist | `persistentQuery()` checks the registry and throws in dev; unit test over every key builder; deny-by-default |
| No PII or money on disk | Projections in `@ocopus/domain`; RG4 storage-scan E2E (phone/email/GSTIN regexes over all stores, extending FND-FR-79's test) |
| No direct IndexedDB use | The FND-FR-75 lint rule extended to `indexedDB`/`caches` |
| STAFF cache = what STAFF were sent | The cache stores only responses to this user's own requests. Nothing is fetched "for later" with another role's view. Role is part of the namespace `meta`, and a mismatch wipes it (§9.2). |

### 4.9 Space: no caps, reference-based pruning (user decision 2026-10-12)

The app sets **no size or count limit** on any cache: data, SW images, native data or images, or prefetch. Limits would make large menus and multi-outlet owners lose photos or offline data silently, so the only ceiling is the browser or OS quota.

1. **The quota is the ceiling.**
   - Web: request `navigator.storage.persist()` (§4.6), so a persistent origin isn't evicted under ordinary pressure [7][30].
   - On `QuotaExceededError` (data or images), the **pressure path** runs:
     1. evict least-recently-used **unreferenced** entries first: other businesses or users not open in any tab, stale schema/buster leftovers, and images no current data references;
     2. retry the write;
     3. if it still doesn't fit, don't persist that entry (memory keeps it), count `rc_quota_skip` and move on.
   - **Never fail the UI**, and never evict anything the current screen or the current business references.
2. **Pruning by reference, not by size.**
   - **Images:** each namespace reports the image URLs its current class-A data references (menu items, logos, floor-plan backgrounds) after every refresh (`IMAGE_REFS`). A cached image or variant that no namespace references any more (an old photo, a removed item, an old preset string) is deleted.
   - **Data:** entries from an older schema or buster are deleted at boot (`persisterGc`), as are entries past `maxAge`.
   - **Unopened namespaces:** a business or user namespace not opened on this device for **30 days** (proposed N; D-R14) is deleted, together with images only it referenced.
   - **Never evicted:** anything referenced by a namespace opened within N days, and anything on screen.
3. **Settings › This device.**
   - Storage used per business (data + images, from the `meta` usage records and the image index), plus the total from `navigator.storage.estimate()`.
   - Whether storage is persistent ("This browser may clear saved data" when `persist()` was refused).
   - The "Save menu photos for offline use" toggle (§7.4).
   - **"Clear saved data"**, per business or for everything except device settings. It wipes that business's namespaces and the images only it referenced; the next open downloads them again (A1).
   - Native shows the same screen, fed by the adapters' `usage()`.
4. **Safari/iOS and native.**
   - When tracking prevention is on, Safari may delete script-written storage of a site with no user interaction in 7 days of browser use [7].
   - That applies to **non-installed sites**. An installed Home Screen web app and our native apps (Tauri, Capacitor) are not subject to that rule, and WebKit treats Home Screen install as a factor when granting `persist()` [8].
   - Native apps have **no app cap**. Their data lives in the app's own SQLCipher database. The OS may still clear the app's *cache* directory under disk pressure (where the image cache lives), which only means re-downloading images.

---

## 5. Freshness and invalidation

### 5.1 Socket events → keys

Handlers run through one table in `client-core/src/read/events.ts`, so pages don't each invent their own. Refetches stay **coalesced** (≥ 250 ms, FND-FR-61), and only **active** queries refetch. Inactive persisted entries are marked stale (`invalidateQueries({ refetchType: 'none' })`), so they revalidate on next use.

| Event (room `business:<id>`) | Payload | Keys invalidated | Patch in place? |
|---|---|---|---|
| `order:created` / `order:updated` | order (PII-stripped) | `ordersKeys.active/*`, `posKeys.openOrders`, KDS station keys, `ordersKeys.recent`, `ordersKeys.approvalCount`; `ordersKeys.order(id)` | Optional later: upsert into KDS/open-order lists from the payload. It is already PII-free, so it can be persisted. Default: refetch, as today. |
| `item:status` | `{orderId, itemId, status, order}` | KDS station keys, `posKeys.openOrders`, `ordersKeys.order(id)` | Same |
| `order:completed` | `{orderId}` | as `order:updated` | Remove from active lists |
| `table:updated` | `{tableId, status, reason}` | `posKeys.tables`, `tablesKeys.list`, `tablesKeys.stats` | — |
| `floor:updated` | `{areaId, layoutVersion, reason}` | `floorKeys.areas` **only if** `layoutVersion` > the stored one | — |
| `catalog:stock_state` | `{changes[]}` | `inventoryKeys.stockStates` | Yes: patch states (already done by `stock.svelte.ts`) |
| `menu:published` | `{businessId}` | `posKeys.menu` (+ favorites), then re-resolve open carts (FND-FR-63) | **Not handled by the web today. Add it.** |
| **`catalog:changed`** (new, BE-READ-02) | `{businessId, revision, scope: 'items'\|'categories'\|'modifiers'\|'layout'}` | `posKeys.menu` if `revision` > the stored revision | — |
| `subscription:plan_changed` | — | reload the context (`invalidate('app:business-context:<slug>')`), and after TAURI-01 the capability set; drop now-unreachable families | **Not handled by the web today. Add it.** |
| **`settings:changed`** (new, BE-READ-03) | `{businessId, versions: {section: n}}` | context; POS tenders if `paymentMethods` moved; open settings forms show "Someone saved this section" | — |
| `waitlist:updated` (`/waitlist`) | full queue | `tablesKeys.waitlist` (`setQueryData`, memory only) | Yes (class B) |
| `display:changed` (display rooms) | `{orderId, status, …}` | board queue | — |
| call-waiter / aggregator (in flight) | TBD | call-waiter: its own B key; aggregator orders arrive as `order:*` | — |

**Membership and role changes** have no event today (FND-FR-64). A 403 or `BUSINESS_*` on any request releases the rooms **and wipes that business namespace** (§9.2). A proper `member:changed` to a per-user room is a backend follow-up (BE-READ-05, optional).

### 5.2 `versions.*` and the sync-state check (BE-READ-01)

`GET /business/:businessId/sync-state` is new. It is `private, no-store`, guards are STAFF+ membership, and it is **never** `@HttpCacheTTL`. It costs ≈ 1 small query:

```json
{
  "serverTime": "2026-10-12T10:42:07.120Z",
  "menu":      { "revision": 1842, "publishedVersion": 3.4 },
  "settings":  { "paymentMethods": 4, "tax": 2, "serviceCharge": 1, "display": 3 },
  "floor":     { "areas": { "a1": 17, "a2": 9 } },
  "stations":  { "revision": 6 },
  "capabilities": { "hash": "…" },
  "client":    { "minVersion": "2026.10.1" }
}
```

- Each persisted class-A family stores its version in `StoredEntry.meta` (`menu.revision`, `floor.areas[id]`, …).
- On boot, reconnect, and focus after > 10 min hidden, the client compares the two and refetches only changed families. Volatile families (open orders, tables, KDS, stock states) always refetch on reconnect: they change too fast for a version to save anything.
- `serverTime` feeds the skew estimate (§5.4).
- `client.minVersion` lets an old cached shell know it must reload (the same idea as Tauri §3.12's `426`).
- This endpoint is the **read-side precursor of OFF-02's `changes?since=<cursor>`**. When the change log lands, `sync-state` returns the cursor too, and the reconcile step calls the feed instead of refetching families.

### 5.3 Reconnection catch-up (example: a tablet offline for 2 h)

1. The socket manager goes `reconnecting → live`, or the `online` event fires and a probe succeeds.
2. **Wait for jitter:** a uniform 0–3 s random delay, plus 0–2 s extra if `document.hidden`. Ten tills behind one NAT share the per-IP limits (15/1s, 100/10s; S13), and an unjittered reconnect storm after an ISP outage is exactly when we'd hit them.
3. `GET sync-state` (1 request).
4. Refetch in priority order, at most 3 concurrently:
   1. what the current screen shows (open orders / KDS station / tables);
   2. the menu, if its revision moved;
   3. stock states;
   4. the floor areas whose version moved;
   5. everything else lazily, on next use.

   The rooms are rejoined by the socket manager already (FND-FR-58).
5. Re-resolve any open cart against the new menu (FND-FR-50; the cart is not part of the read cache).
6. Clear the "saved data" labels as each family lands.

A device that was offline longer than a family's `maxAge` throws that family away at step 4 and shows its loading state. That is honest and rare (72 h for the menu).

### 5.4 Clock skew

- `dataUpdatedAt` in TanStack Query uses the client clock. Cheap tablets drift and sometimes boot at 1970 or at the last-shutdown time.
- **Skew estimate:** `skew = serverTime − (t_send + t_recv)/2` from `sync-state`, or from the `Date` response header.
  - When the API is cross-origin (`PUBLIC_API_BASE` set), `Date` is **not** a CORS-safelisted response header [21]. Either the API adds `Access-Control-Expose-Headers: Date` (BE-READ-01 includes it) or we rely on `serverTime`.
  - The estimate is kept in the `device` scope.
- `StoredEntry.writtenAt = Date.now() + skew`. Age and expiry are computed as `(Date.now() + skew) − writtenAt`.
- **Negative or absurd ages** (device clock jumped back, or > maxAge × 10): treat the age as **unknown**. Show "Saved earlier" instead of a time, and revalidate as soon as possible. Never extend `maxAge` because of a bad clock: unknown age plus no network shows the data only within the session that restored it.
- Times are formatted in the **business timezone**, never the device's (FND-FR-83).

### 5.5 The "last updated" rule

The goal is to be honest without nagging. The label sits **in the existing connection indicator** (FND-FR-59) of the POS top bar, KDS header and floor toolbar. It is not a banner.

| Condition | Shown |
|---|---|
| Socket `live`, and the last refetch of every visible class-A family succeeded | Nothing extra ("Live" as today) |
| Data came from the persisted cache and a refetch is in flight, < 2.5 s since boot | Nothing (grace period, so a normal warm boot never flashes a label) |
| Not live, or the last refetch failed, and the oldest visible family is older than its **quiet threshold** (volatile families: 60 s; menu, floor, stations: 10 min) | Indicator text: **"Offline · saved 10:42"** (business tz, `HH:mm`; "saved yesterday 22:10" across midnight) |
| Same, and older than 30 min (volatile) or 6 h (stable) | Escalate to the section: a quiet inline note above the grid or board: "Showing saved data from 10:42. Orders from other devices may be missing." |
| Unknown age (§5.4) | "Offline · saved earlier" |
| Past `maxAge`, or the namespace was evicted | The section's own empty or offline state: "Menu unavailable offline. Connect to load it." (FND-FR-73 wording) |

Rules:

- The label never appears on class-B or class-C screens. They show their normal error and retry state.
- Prices on a stale menu carry no extra badge. The quote is always live, and the server re-prices (FND-FR-47/48). The till already blocks Send/Charge after 10 s offline.

### 5.6 Multi-tab (BroadcastChannel)

- **One channel per user:** `ocopus-rc:<userId>`. A tab joins after its session is known.
- **Messages carry no data:**
  - `{type:'written', ns, key, revision}` → other tabs mark that exact query stale. If it is active, they re-read it from the store with no network (`refetch` goes through the persister's restore).
  - `{type:'wipe', selector}` → other tabs drop their memory queries for the selector and, for a full wipe, hard-navigate to `/login`.
  - `{type:'signout'}`.
- We don't use `broadcastQueryClient` [3]:
  - it is experimental and breaks in patch releases;
  - it broadcasts full data, which is large and duplicates the store;
  - it can't clone our parsed views (`bigint`, `Map`).
- **GC, pruning and quota-pressure eviction run under a Web Lock** (`ocopus-rc-gc`) [19], so two tabs don't evict concurrently. Reads and writes need no lock (IndexedDB serialises them).
- One socket per tab stays as today. Sharing one socket through a leader tab would save per-IP socket budget but adds failure modes. Revisit only if multi-tab tills hit `RATE_LIMITED` (D-R17).

### 5.7 Background refresh cadence

| Class / family | While visible and live | While visible, not live | Hidden tab | On focus / mount |
|---|---|---|---|---|
| A volatile (open orders, tables, KDS, stock states) | socket events only | existing fallback polls (`POLL_INTERVALS`: KDS 10 s, lists 15 s) | none, except kiosk KDS (`refetchIntervalInBackground`) | refetch if stale (`staleTime` as today) |
| A stable (menu, favorites, stations, floor, tenders) | events + `sync-state` every 30 min | `sync-state` probe every 60 s; full refetch only on change | none | `sync-state` if hidden > 10 min |
| B | events where wired, else on mount | area PRD poll intervals | none | refetch if stale |
| C | on mount only | none | none | refetch on mount; `gcTime` 60 s |

The **image prefetch** runs after a menu refetch lands with a new revision (§7.6), never on a timer.

---

## 6. Cold boot offline (read only)

### 6.1 What each target can show with no network after a reload

| Target | After a reload with no network | Why |
|---|---|---|
| **SSR web, browser tab** | The browser's own offline error. There is no SW for guests, and staff without an installed SW get none. | Nothing intercepts the navigation. |
| **SSR web + PWA SW (today, and after READ-02..06)** | **`/offline.html`**: "You're offline". **No data.** | Staff navigations need the server loads (session, context, nav, access); the SW never stores HTML or `__data.json` (pwa-brief §4.4, by design). The persisted cache is there but unreachable, because no route can render without its server load. |
| SSR web, **warm tab** (page already open) | The open POS/KDS keeps working on memory + persisted data. **Navigating** to a route with a server load (POS → Orders) fails with a SvelteKit error, because `__data.json` is network-only. Navigating among routes whose server loads don't re-run may work. | SvelteKit refetches `__data.json` when a server load must run. |
| **PWA after TAURI-02 + READ-08** | POS (menu, tables, open orders: read only), KDS (cached active orders), floor, from the persisted cache, labelled "Offline · saved 10:42". Other routes show their "offline" state. | The SW serves a precached, **data-free SPA shell** for staff navigations on a network error; universal loads resolve class-A data from the persister (`offlineFirst`). |
| **Tauri** (OFF-02) | Same surfaces from the SQLCipher store. The local store feeds the POS/KDS even online (D3). Cold start offline < 5 s (Tauri G4). | Bundled SPA, durable store, offline grant (Tauri §3.3). |
| **Capacitor** (NAT-12) | Same as Tauri. | Bundled SPA (`https://localhost` on Android, `capacitor://localhost` on iOS); SQLCipher store. |

### 6.2 Decision: no separate offline POS route on the SSR web

- **Option X: a prerendered, `ssr=false` `/offline/pos` route** that the SW serves for `/[business]/[slug]/pos*` on a network failure. It would read a persisted context projection and the menu.
  - It would give a read-only cold POS before TAURI-02.
  - But it is a **second boot path for the till**: no server loads, its own access logic and its own nav. It drifts from the real POS, and TAURI-02 makes it redundant within the same programme.
  - It also needs the same offline gate as the SPA (§6.3).
  - **Rejected** (D-R12).
- **Option Y (chosen): wait for TAURI-02.**
  - Once staff loads are universal, the SW's navigation branch changes from "network, else `offline.html`" to "network, else the precached SPA shell" (`/_app/shell.html`, built with `ssr = false`, no data). The precache list and the "never store HTML" rule both still hold: the shell is a build artefact with no user data, like `offline.html`.
  - Guest prefixes keep `navigate-network`.
- **Until then, be honest:**
  - The PWA's value from this brief is warm-boot speed (RG1), blip resilience (RG2) and images.
  - Copy stays "needs internet; a 4G hotspot works" (Tauri §10).
  - `offline.html` is unchanged.

### 6.3 The offline read gate (PWA, READ-08)

Cookies are httpOnly and can't be validated offline. A cached shell that shows data with no session check would show A's menu to whoever picks up the tablet after A's session was revoked. The gate:

- On every successful online boot, the client stores a **session projection** in the user scope:
  - `{userId, displayName, businesses: [{id, slug, role}], offlineReadUntil}`;
  - `offlineReadUntil` = server-issued `min(session.expiresAt, now + offlineWindow)`.

  It contains no token and is encrypted like the rest. It can be served by `sync-state` or by the TAURI-01 capability endpoint.
- Offline, universal loads accept the projection only if:
  - `offlineReadUntil > now + skew`;
  - the `last-user` device key matches;
  - the business is in the list.

  Otherwise they show the offline page.
- **Read only:** every mutation control is disabled with the existing "offline" reason. The write brief decides what an offline *grant* unlocks; Tauri §3.3 step 6 has the signed grant for that.
- `offlineWindow` defaults to the Tauri D4 window (72 h; D-R13). It is bounded by the Better Auth session (`expiresIn` 7 d, `updateAge` 1 d).

---

## 7. Images

### 7.1 Where images come from

- **Upload:**
  - `MediaService` → `CloudinaryService.uploadImageBuffer`, folder per purpose: `catalog-images` 1600, `avatars` 512, `floor-plans` 2400. Logos go through `uploadImage` to `business-logos`, 500.
  - Each upload gets an incoming transformation (`crop: limit`, `q_auto`, `f_auto`) and a random public id. **Every new upload therefore has a new, versioned URL** (`…/image/upload/v<ts>/<folder>/<id>.<ext>`).
  - URLs are content-addressed in practice, so immutable caching is safe [13].
  - Replacing an item photo stores a new URL in the menu document. Nothing is overwritten in place, so no CDN invalidation is needed [15].
- **Delivery today:** the `secure_url` as stored, rendered into 40–272 CSS px boxes (S11).

### 7.2 Cloudinary URL builder (`client-core/src/media/cloudinary.ts`)

```ts
export type ImagePreset = 'thumb' | 'tile' | 'hero' | 'logo' | 'avatar' | 'print' | 'floor';
export interface ImageRef { readonly src: string; readonly srcset?: string; readonly width: number; readonly height: number; readonly cacheable: boolean }

/** `null` src → null (caller renders the initial placeholder). Non-Cloudinary or foreign-cloud URLs pass through untouched, `cacheable: false`. */
export function imageRef(src: string | null, preset: ImagePreset, opts?: { dpr?: 1 | 2 }): ImageRef | null;
```

- **Parsing:** `https://res.cloudinary.com/<cloud>/image/upload/[<existing transformations>/]v<version>/<public_id>.<ext>`.
  - It accepts only `cloud === PUBLIC_CLOUDINARY_CLOUD_NAME` (a new public env var, validated in `env-schema.ts`).
  - It inserts the preset segment right after `/upload/` and keeps the `v<version>`.
  - Data URIs, other hosts, other clouds and unversioned URLs pass through unchanged (`cacheable: false`).
- **Canonical strings.** Cloudinary treats `w_300,c_scale` and `c_scale,w_300` as **different** transformations, both for billing and for strict mode [11][14]. So the builder emits exactly one string per preset and DPR, from a frozen table, and unit tests snapshot the strings.
- **DPR is capped at 2:** `srcset="<1x> 1x, <2x> 2x"`, so the browser picks one. We never use `dpr_auto` or `w_auto`: each produces several derived assets per URL [11].
- **Presets** (CSS box → delivered pixels):

| Preset | Used by | Box (CSS px) | 1x | 2x | Transformation (canonical) |
|---|---|---|---|---|---|
| `thumb` | `ItemThumb` (40), `ItemTile` thumb (64), BarList rows, order lines | ≤ 64 square | 64 | 128 | `c_fill,g_auto,h_{n},w_{n}/f_auto,q_auto` |
| `tile` | `ItemTile` frame (4:3, ≈ 160–240 wide on tablets), storefront `MenuItemRow` | ≤ 240 × 180 | 240×180 | 480×360 | `ar_4:3,c_fill,g_auto,w_{n}/f_auto,q_auto` |
| `hero` | storefront `ItemSheet` (272 round), POS `ModifierPanel` header | ≤ 320 square | 320 | 640 | `c_fill,g_auto,h_{n},w_{n}/f_auto,q_auto` |
| `logo` | `BusinessMark` xs–xl (24–64), store header | ≤ 64 | 64 | 128 | `c_pad,b_transparent,h_{n},w_{n}/f_auto,q_auto` (keeps alpha; never cropped) |
| `avatar` | `Avatar` | ≤ 64 | 64 | 128 | `c_fill,g_face,h_{n},w_{n}/f_auto,q_auto` |
| `print` | receipt logo, QR tent cards | fixed | 256 | — | `c_fit,w_256/e_grayscale/f_png,q_auto` (thermal printers dither grey better than colour; PNG for print engines) |
| `floor` | floor-plan background | canvas | 1600 | 2400 | `c_limit,w_{n}/f_auto,q_auto` |

- **`f_auto,q_auto`** on every delivery URL, per Cloudinary's own guidance [12]. `f_auto` picks AVIF/WebP/JPEG per browser, so **one URL may yield up to 3 derived assets** [11]. Pinning `f_webp` would cap that at one, but costs ~20–30% more bytes than AVIF on Chrome. Bandwidth dominates our cost (§7.7), so the default is `f_auto` (D-R11).
- **Components:**
  - `ItemThumb`, `BusinessMark`, `ItemTile` (`packages/ui` takes a ready `ImageRef`, never imports `client-core`: the boundary rule), `Avatar`, `store/*` and the receipt adopt `imageRef`.
  - Every `<img>` from our cloud gets **`crossorigin="anonymous"`**, explicit `width`/`height` (no layout shift), `decoding="async"`, and `loading="lazy"` except the first visible row (`fetchpriority="high"` for the first 8 POS tiles).
- **Strict transformations (D-R10):**
  - Turn on strict transformations for the account [14] and allow exactly the preset strings above, via the Admin API (`allowed_for_strict: true` on each parameter string), scripted in READ-01 (`tools/cloudinary/allow-presets.mjs`, run by a human with the API secret, never in CI).
  - `f_auto` can't go inside a *named* transformation; the documented way is a chained string (`…/f_auto`) allowed from the Log tab or the API [14]. The script asserts that a non-listed variant 404s.
  - This stops anyone from minting `w_4000,e_…` variants of our public photos on our bill.
  - Originals (no transformation) stay reachable, as today.
- **Eager generation on upload** (optional, D-R11b): ask for the `tile@1x/2x` and `thumb@1x/2x` derivatives at upload (`eager` with `eager_async: true`). They cost the same as on-the-fly [11] but remove first-view latency on the till. The API's `upload()` gains the eager list from the same preset table, so the preset table moves to `@ocopus/domain` (the API and the client read one list).

### 7.3 The service-worker image cache (web/PWA staff shell)

| Aspect | Rule |
|---|---|
| Name | `ocopus-img-v1`. Not per deploy: images survive deploys. `cachesToDelete` keeps deleting only `OLD_FOREIGN_CACHES` and old `ocopus-shell-*`, so it never touches this one (add a unit test). `-v1` only changes if the entry format changes. |
| Matched requests | New `fetchDecision` branch **before** the cross-origin `pass`: `method GET` ∧ `destination === 'image'` ∧ `url.origin === 'https://res.cloudinary.com'` ∧ path starts with `/<our cloud>/image/upload/` ∧ contains a preset string from the table ∧ contains `/v\d+/` ∧ folder ∈ {`catalog-images`, `business-logos`, `floor-plans`}. **Avatars are excluded**: staff faces are personal data, and they are tiny and HTTP-cached anyway. Everything else is `pass`, as today. |
| Strategy | **Stale-while-revalidate** (A8). Serve the cached entry at once. Revalidate in the background **only when the entry is older than its `max-age`** (Cloudinary sends `immutable, max-age=2592000` for versioned URLs; observed 2026-10-12), so in practice it is cache-first for versioned URLs and spends no bandwidth on revalidating immutable bytes. A miss goes to the network, then stores. |
| What may be stored | `status === 200` ∧ `response.type === 'cors'` ∧ `content-type` starts `image/` ∧ `content-length` ≤ 1 MB ∧ not redirected. **Opaque responses are never stored**: Chromium counts each as ~7 MB of quota [9], so a 300-photo menu would "use" ~2 GB of quota. That's why every `<img>` must be CORS (`crossorigin="anonymous"`; Cloudinary answers `Access-Control-Allow-Origin: *`). |
| Lookup | `cache.match(request, { ignoreVary: true, ignoreSearch: false })` [22]. Cloudinary sends `Vary: Accept,User-Agent,Save-Data`, and a prefetch issued with a different `Accept` would otherwise never match. Safe because the device and its `Accept` are the same. |
| Limits and pruning | **No entry or byte cap** (user decision 2026-10-12). The SW keeps an index in IndexedDB (`ocopus-local` / `img-index`: `{url, bytes, lastUsedAt, refs}`, device scope), where `refs` lists the namespaces whose current data references the URL. Each hit updates `lastUsedAt` (batched, at most 1 write per URL per minute). After every menu, logo or floor-plan refresh the page posts `IMAGE_REFS {ns, urls}`. URLs no longer referenced by any namespace (an old photo, an old preset string, a deleted item) are deleted. A `QuotaExceededError` runs the §4.9 pressure path (LRU among unreferenced images first) and retries. If the image still doesn't fit it simply isn't stored (it was already displayed from the network). |
| Wipes | `CLEAR_RUNTIME` (sign-out, FND-FR-76 step 6) deletes `ocopus-img-v1` and the index. The page **awaits** the SW's ack on a `MessageChannel`, with a 1 s timeout, before `location.assign` (finding 7). Business switch: no wipe needed, because the photos are business-public (the storefront shows the same ones) and only render when the current business's data references them (D-R7). |
| Kiosk/KDS | The KDS shows no photos; nothing changes there. |

The pwa-brief's rule "no image under `/media` or uploads" (§4.4, `cache-policy.ts` header) is **amended** (§16). Our Cloudinary folders hold only images a business's own staff uploaded for display (menu, logo, floor plan), the same ones the public storefront serves. Avatars stay excluded.

### 7.4 Prefetch rules

- **Trigger:** a `posKeys.menu` fetch succeeds with a new `revision` on a device that has the SW (the staff PWA). The page posts `PREFETCH_IMAGES {urls}` to the SW.
- **What:** the **whole current menu**: the `tile` (or `thumb`, per the device's density setting) URLs at the device's DPR for every item, plus logos. Visible category first, then the others. There is no per-run count cap; URLs already cached are skipped. No `hero` and no `floor` (the floor plan loads when opened).
- **When:**
  - not if `navigator.connection.saveData === true` [20];
  - not if `effectiveType` is `slow-2g`/`2g`/`3g`;
  - not if `type === 'cellular'` where exposed;
  - only while `document.visibilityState === 'visible'` or the SW is otherwise idle;
  - concurrency 2;
  - on a `QuotaExceededError`, run the §4.9 pressure path once; if the image still doesn't fit, stop this run (no UI error);
  - Safari and Firefox don't expose `connection`, so they prefetch only after the first manual view of the menu (the visible category).
- **How:** the SW `fetch(url, { mode: 'cors', credentials: 'omit', headers: { Accept: IMAGE_ACCEPT } })`, where `IMAGE_ACCEPT` is copied from the first real image request it intercepted (falling back to `image/avif,image/webp,image/apng,image/*,*/*;q=0.8`). `Accept` is CORS-safelisted, so there's no preflight [21].
- **Setting:** Settings › This device › "Save menu photos for offline use", on by default. A device-scoped key with the "on this device" label (FND-FR-78).

### 7.5 Placeholders, blur-up and broken images

- **Placeholder:** the item's initial on `bg-muted` (`ItemThumb`, `BusinessMark`) or the category icon tile (`ItemTile`), as today. That is the agreed design (A8).
- **Blur-up:** not at launch. A blurred LQIP is one more derived asset per image, which costs transformations, and it fights the calm design.
  - Optional later: ask Cloudinary for the dominant colour at upload (`colors: true`), store it with the image (`image: {url, color}`) and paint it as the box background while loading. Zero extra delivery cost.
- **Broken image:** `onerror` → the placeholder, as today. Also count `img_error{preset}` (sampled 10%) so a strict-mode misconfiguration, which shows up as a wave of 404s, is visible within minutes (§10.3).
- **Fallback chain:** for one `onerror` per URL per session, retry once with the **untransformed** `secure_url`. This covers a missing allow-list entry or a broken preset string, so the photo still shows (at full size), and it is reported.

### 7.6 Native image disk cache (shape only)

| Shell | Mechanism | Limits |
|---|---|---|
| Tauri | A Rust custom URI scheme `ocopus-img://<sha256(url)>` registered with `register_asynchronous_uri_scheme_protocol` [23]. The JS builder maps our Cloudinary URLs to it when `isTauri`. The handler serves from `<app_cache_dir>/img/` or fetches the allow-listed Cloudinary URL with `reqwest`, stores it, and serves it. The reference index is in the same `ocopus-store` (`kv` area `img-index`). | **No app cap.** Reference-based pruning (§4.9); OS disk pressure is the only ceiling |
| Capacitor | Android: `WebViewClient.shouldInterceptRequest` for our cloud's URLs. iOS: a `WKURLSchemeHandler` for `ocopus-img:`. The bundled iOS app has **no service worker** (`capacitor://localhost` can't register one [17]), so a native cache is required there. A `prefetch(urls)` plugin method does the same as §7.4. | **No app cap.** Same pruning. Android/iOS may purge the app's *cache* directory under disk pressure; images are then re-downloaded (disposable, A1) |
| Both | Same allow-list (cloud, folders, presets), same prefetch rules (`saveData`, unmetered from the native connectivity API), wiped on sign-out with the rest of the user's data | Storage used shown on Settings › This device |

### 7.7 Cost and bandwidth impact (Cloudinary)

**Plans** (cloudinary.com/pricing, read 2026-10-12) [10]:

| Plan | Price | Credits/month |
|---|---|---|
| Free | $0 | 25 |
| Plus | $99/mo monthly, or $89/mo yearly | 225 |
| Advanced | $249/mo monthly, or $224/mo yearly | 600 |
| Enterprise | quote | — |

One credit = **1 000 transformations, or 1 GB storage, or 1 GB image bandwidth** [10].

**Counting rules** [11]:

- A transformation is counted **once**, when a derived asset is first generated. Repeat requests to the same URL are free.
- Each upload (with an incoming transformation) counts as one.
- `f_auto` can produce one derivative per format.
- `dpr_auto` gives 2 per URL; `w_auto` can give 20+.

**Sample measurement** (2026-10-12): Cloudinary's demo image, original 864×576 / 110 KB JPEG, delivered as `w_160,h_160,c_fill,f_auto,q_auto` = **8.7 KB**.

**Assumptions for one business** (to be measured in READ-00): 150 photographed items; stored originals average 250 KB (1600 px limit + `q_auto`); a 2x tile or thumb averages 18 KB; 3 till devices with ~4 cache refills a month (sign-outs, evictions); 1 000 QR or online guest sessions a month, each viewing ~25 tiles and 2 heroes.

| | Today (full-size URLs) | With READ-01 presets |
|---|---|---|
| Bytes per POS cold fill (150 tiles) | ≈ 37 MB | ≈ 2.7 MB |
| Bytes per guest session | ≈ 6.8 MB | ≈ 0.6 MB |
| Bandwidth/month/business | ≈ 0.45 GB (tills) + 6.8 GB (guests) ≈ **7.2 GB ≈ 7.2 credits** | ≈ 0.03 + 0.6 ≈ **0.65 GB ≈ 0.65 credits** |
| Transformations, one-time per business | 150 (uploads) | 150 uploads + 150 × ~8 derivatives (3 presets × 1–2 DPR × 1–3 formats, as actually requested) ≈ **1 350 ≈ 1.4 credits** |
| Storage | 150 × 250 KB ≈ 0.04 credits | same |
| **Steady state per business** | **≈ 7.3 credits/month** | **≈ 0.7 credits/month** (+ ≈ 1.4 once) |
| Businesses on the Free plan (25) | ≈ 3 | ≈ 30 (fewer during onboarding months) |
| Businesses on Plus (225) | ≈ 30 | ≈ 300 |

Guest menus dominate the cost. **Transforming at delivery cuts the bill by about 10×**, and the SW cache matters less for cost than for till speed.

Watch items:

- Every new preset string is a new derivative per image. Keep the table small and change it rarely (a change re-derives every image on first view).
- Turn on a **usage alert at 70% of monthly credits** in the Cloudinary console (D-R15).
- Strict transformations cap URL-tampering abuse [14].

---

## 8. Other assets

| Asset | Where it lives | Offline | Notes |
|---|---|---|---|
| App shell (JS/CSS chunks) | SW precache `ocopus-shell-<version>` + N-1 (today) | yes | Unchanged. The precache report is PWA-11 (warns at 4 MB, never fails). |
| Fonts (Inter variable) | Bundled by Vite into `_app/immutable/assets`, so in the precache | yes | No Google Fonts. Nothing to add. |
| Icons (Solar) | Compiled Svelte components in the bundle | yes | — |
| PWA icons, favicon, manifest | Precache (icons, favicon); the manifest is network (`pass`) | icons yes | Unchanged. |
| SPA fallback shell (after TAURI-02) | Precache, data-free | yes | READ-08 (§6.2). |
| QR codes (table tents, UPI) | Rendered client-side by `packages/ui` `QrCode` from data | yes (if the data is cached) | The UPI payload is built from settings (class B); not offline. |
| Receipts / KOT | Rendered from the order in memory (`ReceiptDocument`, `KotTicket`) + `window.print()`; the API's ESC/POS `.bin` on demand | while the order is in memory | Never cached: receipts can carry customer GSTIN or contact details (class B/C). Offline printing is the write brief's and Tauri §3.10's concern. |
| Invoice PDFs (billing, admin) | Downloaded on demand (`InvoiceList`) | no | Class C. The SW never stores downloads (navigations to `/api/**` are `navigate-network`). |
| CSV/XLSX exports | `no-store` from the API | no | Class C. |
| Map tiles (`LocationMap`, `LocationPicker`) | HTTP cache only, guest pages only | no | OSM: honour cache headers, **no prefetch, no offline use** [16]. Never in a SW cache. A paid tile host doesn't change that (config-only). |
| Floor-plan background images | Cloudinary `floor` preset → SW image cache (staff) | yes, once viewed | — |
| Avatars | Cloudinary `avatar` preset, HTTP cache only | browser-dependent | Personal data; excluded from the SW cache (§7.3). |
| Sounds (KDS, hall) | Bundled assets in the precache | yes | Unlock-on-gesture rule unchanged (FND-FR-86). |

---

## 9. Security and privacy

### 9.1 Namespacing

| Scope | Namespace | Holds |
|---|---|---|
| device | `rc:v<n>:device:` | skew estimate, image reference index, eviction sentinel, `last-user` (localStorage, already registered) |
| user | `rc:v<n>:u:<userId>:` | favorites (per business key), session projection (READ-08), cipher key (`device-keys`) |
| business | `rc:v<n>:u:<userId>:b:<businessId>:` | class-A families for that user in that business. **The cache is per user even for business data**, so STAFF A and MANAGER B on one till never share an entry: each holds exactly what the server returned to them (A4). |

The meta record of each business namespace stores `{role, capabilityHash, createdAt}`.

### 9.2 Wipe triggers

| Trigger | What is wiped | Notes |
|---|---|---|
| **Sign-out** (`signOutEverywhere`, every entry point) | All `u:<userId>` namespaces; the user's cipher key (crypto-shred); `ocopus-img-v1` + its index (await the ack); memory queries; user localStorage keys (today) | Device scope stays. The order is FND-FR-76's, with step 5 now concrete. |
| **Identity switch** (`adoptUser`, crash before logout) | All namespaces of the previous user | FND-FR-77. Future unsynced writes are the write brief's concern; they live only in native SQLite (A2). |
| **Business switch** | That user's namespace for the business being left (A5); memory via `releaseBusiness` (today) | Re-entering the business re-downloads, < 1 MB. |
| **Role change** (context `role` ≠ namespace `meta.role`, or `capabilityHash` changed in `sync-state`) | That business namespace | Before anything renders from it. |
| **403 / `FORBIDDEN` / `BUSINESS_SUSPENDED` / `BUSINESS_DELETED`** for the current business | That business namespace; release rooms (FND-FR-64) | — |
| **401** | Memory queries; the persisted data is **locked** (not read) until the **same** user signs in again; wiped after 24 h locked or when a different user signs in | Mirrors the queue rule (FND-FR-70). A cashier whose session expired gets an instant warm boot after signing in again. |
| **Impersonation start/stop** | Everything except device scope; persistence disabled for the impersonated session | §4.4 |
| **Device removal** (native: `revokedAt` in the device registry, Tauri §3.11) | Everything on next contact | The web has no device registry; sign-out is its wipe. |
| **Buster or schema change** | Stale entries on read; the whole `rc` area on schema upgrade | A1 |
| **`maxAge` passed** | The entry, on read and by `persisterGc` at boot | — |

### 9.3 Encryption at rest

| Store | Mechanism | Protects against | Does not protect against |
|---|---|---|---|
| Web IndexedDB (`rc` values) | AES-GCM-256, per-user **non-extractable** `CryptoKey` in IndexedDB [18]; AAD = namespace + key + buster | Reading values through DevTools or an export of the profile's IndexedDB without running our origin's JS; copying a value between namespaces (AAD); **crypto-shredding**: deleting the user's key makes leftovers unreadable even if a wipe is interrupted | Code running in our origin (XSS can just call `decrypt`); someone using the unlocked browser profile on the device; forensic recovery of the key bytes, which a non-extractable key does **not** encrypt on disk (non-extractable only blocks `exportKey`). State this honestly in the security notes. |
| Web SW image cache | none | — | Not needed: business-public images only, no avatars. |
| Tauri / Capacitor | SQLCipher AES-256, DB key wrapped by the OS keystore (Tauri §3.11, native §4.4) | Disk reads of a stolen or lost device | Malware running as the user while the app is unlocked |

Is web encryption worth it given the limits? The persisted set holds no PII and no aggregates (§4.3), so the residual risk is "a person with the device sees this outlet's menu, tables and open order numbers", which is low. The cost is ~5–15 ms per MB on a mid tablet and some complexity. **Default: on** (cheap, gives crypto-shred, and keeps one code path with native's encrypted store; D-R3).

### 9.4 Shared devices

- Counter tablets are shared. Namespacing per user means cashier B never reads cashier A's cache, but each new cashier downloads once (< 1 MB plus images already in the device-scoped cache, which survives until sign-out).
- Device-scoped images survive a cashier change only if nobody signs out (a PIN switch is native-only, Tauri §3.3).
- Kiosk KDS screens sign in as a station user, so their cache follows that user.
- **Never** show another user's data while one user is "locked" (401): the lock covers memory and disk.

### 9.5 DPDP notes

Under the DPDP Act 2023 and the DPDP Rules 2025 [25]:

- **Data minimisation and purpose:** the device cache holds operational business data, not personal data. Customer phone, email, address, name and GSTIN are stripped or never persisted. Staff names appear only as order "taken by" labels if the API already sends them. Guest names on the waitlist and reservations are memory-only.
- **Security safeguards** (the Rules require "reasonable security safeguards", including encryption where appropriate): encryption at rest on native, and on the web with honest limits; wipes on sign-out and revocation; short `maxAge`.
- **Retention:** a read cache older than its `maxAge` is deleted; nothing persists after sign-out.
- **Legal — confirm:** that "operational menu, table and open-order data cached on a business's own devices" needs no extra notice beyond the existing staff privacy notice (D-R18).

### 9.6 What never leaves the server (into any client store)

- Customer PII: phone, email, address, name, GSTIN, DSR exports.
- Money aggregates: reports, analytics, cash-drawer totals, expense totals, GST summaries.
- Payment records, refunds, payment credentials, billing and plans.
- Admin data and impersonation sessions.
- The capability manifest (Tauri §3.2).
- Assistant transcripts.
- Session tokens on the web (FND-FR-104). The web stores no token, ever; the offline gate (§6.3) holds a projection, not a credential.

---

## 10. Budgets and measurement

### 10.1 Storage on the device (no app caps)

**User decision (2026-10-12): no app-imposed size or count limits.** Caps cause UX problems: a large menu or a multi-outlet owner silently loses photos or offline data. They also hit large businesses hardest. So:

| What | Ceiling | Kept small by |
|---|---|---|
| Class-A data | the browser/OS quota only (Chromium allows up to ~60% of disk per origin [7]); expected ≈ 1 MB per user+business | `maxAge`, buster/schema drops, wipe triggers (§9.2), pruning of namespaces unopened for 30 days (§4.9) |
| SW image cache | the browser quota only; expected ≈ 3–6 MB for a 150-item menu at 1x/2x tiles | reference-based pruning: only images referenced by the current menu, logos and floor plans stay (§4.9) |
| SW shell | precache + N-1 | PWA-11 (warns at 4 MB, never fails): a build report, not a device cache cap |
| Tauri / Capacitor data and images | **no app cap**; OS disk only | the same pruning rules |

Expected total on a web device: tens of MB. It is measured and shown per business on Settings › This device (§4.9), and `navigator.storage.estimate()` is logged (§10.3).

### 10.2 Boot-time targets (reference device: a ₹10k Android tablet, e.g. 4 GB RAM, Helio G-class, Chrome stable)

| Scenario | Target | Measured from → to |
|---|---|---|
| POS warm boot, online (SW + persisted cache) | **< 1.0 s** to the menu grid with real tiles | `navigationStart` → `pos:menu-visible` (first 8 tiles painted) |
| POS cold boot, online, 4G (no caches) | **< 2.5 s** to the menu grid; images may still stream | same |
| Restore from IndexedDB, menu (400 KB, encrypted) | < 60 ms p75 | `rc:restore:start` → `rc:restore:end` |
| KDS reload during a socket blip | board visible < 1.5 s with "Offline · saved" | `navigationStart` → `kds:board-visible` |
| Reconnect after 2 h offline | current < 5 s; ≤ 1 + changed-family requests | `socket:live` → last refetch settled |
| SPA cold boot offline (PWA, READ-08) | < 2.5 s | — |
| Tauri cold boot offline | < 5 s (Tauri G4) | — |

### 10.3 Metrics to log

Client marks via `performance.mark` are always on. Shipping them to a server needs a small endpoint (BE-READ-04, optional; D-R16): `POST /api/v1/telemetry/client`, batched, sampled, rate-limited, no PII, no business data.

- **Boot:** `pos:menu-visible`, `kds:board-visible` durations; warm vs cold; device class (`deviceMemory`, `hardwareConcurrency`).
- **Read cache:** restore hit/miss per family; restore ms; bytes per namespace; entries; `persisted` flag; quota usage; `rc_evicted` (sentinel missing); `QuotaExceededError` count; decrypt failures; buster/schema drops.
- **Freshness:** time shown as "saved" per surface; age when shown; reconnect catch-up duration and request count; `RATE_LIMITED` responses during catch-up.
- **Images:** SW hit rate; bytes served from cache vs network (Resource Timing `transferSize`, readable cross-origin because Cloudinary sends `Timing-Allow-Origin: *`); prefetch runs, bytes and skips (save-data, metered); `img_error{preset}`; fallback-to-original count.
- **Cloudinary:** monthly credits by type (console/API), reviewed monthly against §7.7.

### 10.4 How to test

| Layer | What | How |
|---|---|---|
| Unit (`client-core`) | Class registry deny-by-default; projections strip every PII field; codec round trip; AAD binding; buster/maxAge/skew math (negative ages, 1970 clocks); reference-based pruning (never evicts a referenced entry); quota-pressure path (unreferenced LRU first, then skip, UI unaffected); 30-day unopened pruning; namespace wipes; event map → keys; reconcile plan from a `sync-state` diff; URL builder canonical strings (snapshot), foreign URLs untouched, DPR cap | Vitest with the `memory` adapter + `fake-indexeddb` |
| Unit (web) | `cache-policy.ts` new `image` decision (our cloud only, presets only, folders only, avatars excluded, opaque never stored, `ignoreVary`); `cachesToDelete` never deletes `ocopus-img-v1` | Vitest, as today's `cache-policy.test.ts` |
| Unit (API) | `sync-state` tenant scoping and role guard; `catalog:changed` emitted once per committed write (after commit, coalesced); `settings:changed` carries the versions; menu read strips cost fields for STAFF | Jest |
| E2E warm boot | POS loads → reload → tiles render from the cache before `GET /menu` resolves (route the request with a 2 s delay) | Playwright `page.route` |
| E2E offline | Warm POS → `context.setOffline(true)` [27] → the label appears after the threshold; Send/Charge blocked; KDS reload shows the saved board (after READ-08 for reloads); `offline.html` before READ-08 | Playwright |
| E2E throttled | 4G profile (CDP `Network.emulateNetworkConditions`), cold and warm boot budgets | Playwright + CDP, on the perf runner |
| Eviction | Clear IndexedDB / Cache Storage mid-session and between boots (CDP `Storage.clearDataForOrigin` [28]) → no crash, loading states, `rc_evicted` counted; `QuotaExceededError` simulated with a stub adapter | Playwright + unit |
| Multi-tab | Two tabs: tab A refetches the menu → tab B updates without a network call; sign-out in A → B lands on `/login`; GC lock contention | Playwright, two pages in one context |
| Privacy scan (RG4) | After STAFF and MANAGER sessions with QR orders containing a phone and address: scan IndexedDB, Cache Storage, localStorage, sessionStorage for phone/email/GSTIN/pincode-with-address regexes and for report keys | Playwright, extending FND-FR-79's test |
| Sign-out | A works, signs out → B signs in → no A namespace, no image cache, no A data in the UI | Extends FND-FR-76's E2E |
| Images | Strict mode: a non-allowed variant 404s and the fallback shows the original; prefetch skipped with `saveData` (stubbed `navigator.connection`); prefetch covers the whole menu; a removed photo's cached image is pruned after the next menu refresh; a simulated `QuotaExceededError` never breaks image display | Playwright + a script against a test cloud |
| Device lab | Reference tablet + one low-end phone: the §10.2 numbers | Manual, per phase exit |

---

## 11. Seams for the write brief

What the read layer exposes, so the outbox and optimistic updates plug in without a redesign:

1. **Query-key ownership.**
   - Each class-A family has exactly one **owner module** in `client-core` (`pos/api.ts` owns `posKeys.menu`, `orders/api.ts` the KDS keys …).
   - The owner exports `readMenu`/`applyMenuChange`-style functions.
   - Writers (mutations today, the outbox later) never `setQueryData` on a key they don't own. They call the owner's `apply*` hook.
   - The registry records the owner, and a lint rule (`no-foreign-setQueryData`) can enforce it later.
2. **Local-apply hooks.**
   - `ReadCache.apply(ns, key, updater, { persist: boolean, provenance: 'server' | 'local' })` updates memory and, if allowed, the store, in one place.
   - `provenance: 'local'` marks the entry as an **overlay**: shown, never persisted as server truth, and replaced on the next server fetch. The write brief decides when an overlay may persist; on native it would be the outbox's own table, not the read cache (A2).
3. **Revisions everywhere.** Every class-A entry stores the server revision it came from (`meta.revision`). An optimistic update can then be rebased (server revision moved → refetch, re-apply pending local intents), and conflicts can be detected without guessing.
4. **A change-log cursor slot.**
   - `sync-state` already returns per-family versions. When OFF-02 adds `change_log`, it adds `cursor`.
   - `ReadCache` stores `meta.cursor` per business namespace, and the reconcile step (§5.3) switches from "refetch changed families" to "apply `changes?since=cursor`".
   - Same API on the client; only the reconcile implementation changes.
5. **The adapter is the same one OFF-01 extends.**
   - `StorageAdapter` + named statements: the outbox adds tables and `tx` on native.
   - On the web, A2 keeps durable writes out of IndexedDB. The FND-FR-65 warm queue, if it is ever built, would sit in its own registry entry `pos-queue` (`clearOn: never` until synced), not in the `rc` area.
6. **The event map is the single place socket events touch the cache.** The outbox replayer hooks in there to suppress echo refetches for its own just-synced commands (match by `idempotencyKey` in `order:created`/`updated`, a field to add then).
7. **Freshness state is observable.** `ReadCache.freshness(familyKey)` returns `{source: 'server'|'persisted'|'overlay', age, live}`, which the write brief's "queued" and "re-priced" UI can reuse.
8. **The offline gate is separable.** §6.3's read gate is a function `canReadOffline(userId, businessId)`. The write brief's grant becomes `canWriteOffline(...)` beside it, backed by the Tauri §3.3 signed grant.

---

## 12. Server/API changes (design only)

| ID | Change | Guards / notes |
|---|---|---|
| **BE-READ-00** | Menu read strips legacy `ingredients[].costPerUnit` and `foodCost` from `GET /business/:id/menu` for roles without `catalog:costing` (or for all roles, if no screen needs them from this endpoint; recipe and costing have their own endpoints) | Unit test: STAFF fixture → no cost keys. Money-path adjacent: tests mandatory. |
| **BE-READ-01** | `GET /business/:businessId/sync-state` (§5.2); `Access-Control-Expose-Headers: Date` on API responses | STAFF+ membership; `private, no-store`; never `@HttpCacheTTL`; every query scoped by `restaurantId` |
| **BE-READ-02** | `menu.revision` (monotonic integer on the menu record, bumped in the same transaction as every catalog write: items, categories, modifier groups, POS layout, favorites excluded) + `catalog:changed {businessId, revision, scope}` emitted **after commit**, coalesced per business (≤ 1 per 500 ms) | Migration: one column on the menu record (hand-authored, per CLAUDE.md; not applied to staging/prod in the PR). No PII in the payload. |
| **BE-READ-03** | `settings:changed {businessId, versions}` after a versioned settings save (`bumpSettingsVersions` callers) | Room `business:<id>`; only section names and numbers |
| **BE-READ-04** (optional) | `POST /api/v1/telemetry/client`: batched client metrics (§10.3), sampled, ≤ 10/min per session, schema-validated, no free text | Authenticated staff only; stored as aggregates |
| **BE-READ-05** (optional, follows FND-FR-64) | `member:changed` to a per-user room on role change or removal | Lets the client wipe immediately instead of on the next 403 |
| Cloudinary | Strict transformations on; allow-list script; optional eager derivatives at upload from the shared preset table (§7.2) | Ops task with the account owner; the API secret is never in CI |

---

## 13. Phased plan

Effort: **S** ≈ 1–2 agent-days, **M** ≈ 3–5, **L** ≈ 6–10 (same scale as the Tauri and native briefs). "Pre" = can or should ship before launch.

| ID | Item | Effort | Depends on | Exit criteria | When |
|---|---|---|---|---|---|
| **READ-00** | Audit and measure: real payload sizes for the menu, floor, open orders and KDS on staging (read-only through the API; never the DB); BE-READ-00 cost strip; confirm CORS and cache headers for **our** cloud; publish the class table (§3) as `client-core/src/query/classes.ts` with B as the default and the deny-list test | S | — | Sizes recorded in this brief; STAFF menu has no cost keys; the class test passes on today's keys | **Pre** |
| **READ-01** | Cloudinary URL builder + preset table in `@ocopus/domain`; `PUBLIC_CLOUDINARY_CLOUD_NAME`; adopt in `ItemThumb`, `ItemTile`, `BusinessMark`, `Avatar`, store and receipt components (`crossorigin`, `srcset`, `width`/`height`, priority hints); fallback to the original on error; strict-transformations allow-list script and a runbook; optional eager derivatives on upload | M | READ-00 (cloud name) | Bytes per POS cold fill and per guest session ≥ 10× lower (§7.7); a non-listed variant 404s; no visual regression in Storybook/axe | **Pre** (cost and speed for every user, including guests) |
| **READ-01b** | Missing listeners + BE-READ-02 (`menu.revision`, `catalog:changed`) + BE-READ-03 (`settings:changed`); wire `menu:published`, `catalog:changed` and `subscription:plan_changed` (FND-FR-63) | S | — | Editing a price on one device updates a second till within 1 s; a plan change unlocks nav without a reload | **Pre** (a correctness gap today) |
| **READ-02** | `client-core/local`: `StorageAdapter` interface, `idb` adapter, `memory` adapter, namespacing, `meta` usage accounting, reference-based and 30-day pruning, quota-pressure path (§4.9), `persist()` request, eviction sentinel, AES-GCM `Cipher` with a per-user key; registry entries; lint extended to `indexedDB`/`caches` | M | — | Unit suite (§10.4) green; `fake-indexeddb` eviction, pruning and quota tests (a referenced entry is never evicted); no direct `indexedDB` use outside the adapter | Post (or pre if a slot is idle) |
| **READ-03** | Query persistence: `persistentQuery()` wrapper over `experimental_createQueryPersister` (pinned); raw-DTO + `select` refactor for the class-A families; projections (`menuForRole`, `orderNoPii`) in `@ocopus/domain`, with `toSocketOrder` importing the same list; buster from `contract:generate`; POS/KDS restore gate (150 ms cap); impersonation/admin disable; wipe triggers (§9.2) in `signOutEverywhere`, `adoptUser`, business switch, role change, 403/401; Settings › This device (storage used per business, "Clear saved data", persistence state, the photo-prefetch toggle) | M | READ-02 | Warm POS boot < 1 s on the reference tablet; privacy scan (RG4) green; sign-out E2E green | Post |
| **READ-04** | Freshness: event map module (§5.1), BE-READ-01 `sync-state` + reconcile with jitter and priorities, skew estimate, the "saved 10:42" indicator states (§5.5) in the connection indicator (a `packages/ui` primitive with story and axe test), BroadcastChannel protocol + GC Web Lock | M | READ-03, READ-01b | Two-tab and reconnect E2E green; 2 h-offline reconcile within 5 s and ≤ 1 + N requests; no `RATE_LIMITED` with 10 simulated tills behind one IP | Post |
| **READ-05** | SW image cache `ocopus-img-v1`: `fetchDecision` image branch, SWR-by-max-age, CORS-only storage, `ignoreVary`, IndexedDB reference index + `IMAGE_REFS` pruning, quota-pressure path, `CLEAR_RUNTIME` with ack; whole-menu prefetch planner + `PREFETCH_IMAGES`; device setting | M | READ-01, READ-02 | Image E2E (§10.4) green; no cap, unreferenced images pruned, quota pressure never breaks display; prefetch skipped on save-data; hit rate ≥ 90% on the second boot | Post |
| **READ-06** | Measurement: performance marks, a perf runner with the 4G profile and the reference device numbers, optional BE-READ-04 telemetry endpoint and a dashboard query | S (M with BE-READ-04) | READ-03 | §10.2 table filled in with measured numbers; budgets enforced in CI as warnings | Post |
| **READ-07** | Hardening pass: storage-scan E2E across all roles, eviction chaos, Safari/iOS PWA run (persist, eviction), docs (PRD 00 amendments §16) | S | READ-03..05 | All §10.4 rows green on Chrome, Safari iOS PWA and Firefox | Post |
| **READ-08** | PWA cold-boot read: the SW serves the data-free SPA shell for staff navigations on a network error; universal loads resolve class-A data `offlineFirst`; session projection + `offlineReadUntil` gate (§6.3); context and capability projections persisted; `offline.html` kept for routes without offline support | M | **TAURI-02**, TAURI-01, READ-03/04 | Reload offline → POS (read only) and KDS render saved data < 2.5 s; an expired gate shows the offline page; a different user sees nothing | Post (with Tauri phase 2) |
| **READ-09** | Native KV adapters: the `kv` table + named statements in `ocopus-store` (Tauri) and `@ocopus/capacitor-store`; `tauri-sqlite.ts`, `capacitor-sqlite.ts`; read cache running on both | M | OFF-01 (Rust store), NAT-12 (Capacitor store) | The same unit suite passes against both adapters (contract tests); RG4 scan of the SQLCipher DB | With OFF-01 / NAT-12 |
| **READ-10** | Native image disk cache: Tauri `ocopus-img://` protocol, Capacitor interceptors and iOS scheme handler, whole-menu prefetch, reference-based pruning (no app cap), storage use reported to Settings › This device, wipe | M | READ-01, TAURI-04 / NAT-03 | Images offline after the first view on both shells; unreferenced images pruned; wiped on sign-out | With TAURI-04 / NAT-03 |
| (OFF-02) | Snapshot + changes + "POS/KDS read from the local store" (D3) | L | READ-03/04/09 | Tauri brief | Tauri phase 2 |

**How this maps to the Tauri and native items.**

- READ-02 is OFF-01's KV half and its web adapter.
- READ-09 is the KV half of OFF-01's and NAT-12's native stores.
- READ-04's `sync-state` and revisions are OFF-02's read-side precursor; OFF-02's `changes?since` replaces the per-family refetch.
- READ-08 is OFF-02's "cold start offline" for the PWA.
- After this brief, OFF-01 is "add the relational/outbox tables and `tx`" and OFF-02 is "snapshot + change feed + always read from the store".

**Totals.**

| Scope | Items | Serial agent-days |
|---|---|---|
| Pre-launch (READ-00, 01, 01b) | 3 | ≈ 6–9 |
| Web read layer (READ-02..07) | 6 | ≈ 18–27 |
| Cold boot + native (READ-08..10) | 3 | ≈ 9–15 (after their dependencies) |
| **All READ items** | **12** | **≈ 33–51**; with two agents, READ-05 ∥ READ-04 and READ-01 ∥ READ-02 |

---

## 14. Risks

| # | Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| RR1 | A mis-classified query persists PII or money | Medium | High | Deny-by-default registry, projections in `domain`, RG4 storage scan in CI, review checklist entry |
| RR2 | `experimental_createQueryPersister` changes in a patch release | Medium | Low | Pinned version; our wrapper; own minimal persister as the fallback (§4.2) |
| RR3 | A stale menu misleads a cashier | Medium | Medium | Server re-prices and the quote is live (FND-FR-47/48); BE-READ-02 events; age labels; 72 h ceiling |
| RR4 | Safari/iOS evicts the PWA's storage | Medium | Low | The cache is disposable (A1); `persist()` on install; installed Home Screen PWAs and native apps aren't subject to the 7-day rule (§4.9); eviction metric; native shells for kiosks |
| RR4b | Disk use grows on low-storage tablets (16–32 GB, often near full), since there are no app caps | Medium | Medium | Reference-based pruning keeps only what current data references; namespaces unopened for 30 days are pruned; the quota-pressure path never breaks the UI; Settings › This device shows usage per business with "Clear saved data"; `estimate()` usage is tracked in metrics, so a real problem shows up |
| RR5 | Opaque image responses blow the quota | Medium if missed | Medium | CORS-only storage rule + `crossorigin` on every `<img>` + unit test |
| RR6 | Strict transformations misconfigured → broken photos | Low | Medium | Allow-list script with a 404 self-test; fallback to the original; `img_error` alerting |
| RR7 | Cloudinary credits overrun as guests grow | Medium | Medium | Delivery transforms (10× cut), strict mode, 70% alert, Plus plan at ~30 businesses on Free |
| RR8 | Reconnect herd trips per-IP limits | Medium | Medium | Jitter, `sync-state` first, priorities, concurrency 3; tested with 10 simulated tills |
| RR9 | Clock skew shows wrong ages or keeps data too long | Medium | Low | Server-adjusted times, unknown-age state, never extend maxAge |
| RR10 | Web encryption gives a false sense of security | Low | Low | Documented limits (§9.3); no PII stored anyway |
| RR11 | Buster churn cold-starts every device on deploys | Low (with the contract-hash buster) | Medium | D-R4; a metric of buster drops per deploy |
| RR12 | Persisted parsed views break on `bigint`/`Map` | High if done naively | Medium | Raw DTO + `select` rule (§4.3), a unit test that JSON-round-trips every class-A payload |

---

## 15. Decisions for the user (default — confirm)

1. **D-R1:** Persist with TanStack's per-query persister (`experimental_createQueryPersister`), pinned and wrapped, opt-in per family, not the whole-client persister.
2. **D-R2:** IndexedDB through `idb` (not `idb-keyval`, not Dexie).
3. **D-R3:** Encrypt persisted values on the web too (AES-GCM, a per-user non-extractable key, crypto-shred on sign-out), with its limits stated.
4. **D-R4:** The "build-version buster" is the build's **data version** (a hash of the class-A response schemas + projection version), generated by `contract:generate`, rather than the git SHA, so ordinary deploys keep caches warm.
5. **D-R5:** maxAge: menu 72 h (= Tauri D4), volatile families 12 h, stock states 1 h, stations and floor 7 days, favorites 30 days.
6. **D-R6:** The class table in §3 as written. In particular: open orders and KDS boards persist **as a projection without any customer field, including the name**; reservations and waitlist are memory-only; the catalog editor and settings forms are memory-only.
7. **D-R7:** On business switch, wipe that user's data namespace (A5) but **keep** the SW image cache; on sign-out, wipe the image cache too (FND-FR-76).
8. **D-R8:** On 401, lock (don't delete) the persisted data for up to 24 h for the same user; wipe on a different user or after 24 h.
9. **D-R9:** "Saved data" labelling per §5.5: in the connection indicator after 60 s (volatile) / 10 min (stable) not-live, escalating to an inline note after 30 min / 6 h; nothing during the 2.5 s boot grace.
10. **D-R10:** Turn on Cloudinary **strict transformations** with our preset allow-list.
11. **D-R11:** Presets per §7.2 with `f_auto,q_auto` and DPR 1x/2x only (no `dpr_auto`/`w_auto`). **D-R11b:** eager-generate tile and thumb derivatives at upload.
12. **D-R12:** No separate offline POS route on the SSR web; the web cold boot waits for TAURI-02 (READ-08).
13. **D-R13:** The PWA's offline read window equals the Tauri offline window (72 h default), bounded by the session expiry.
14. **D-R14 (decided by the user 2026-10-12):** **No app-imposed cache limits anywhere** (data, SW images, native images, prefetch). The browser/OS quota is the only ceiling. Pruning is reference-based. Quota pressure evicts unreferenced LRU entries first and never fails the UI. Settings › This device shows usage per business with "Clear saved data". **Confirm:** unopened namespaces are pruned after **N = 30 days**.
15. **D-R15:** A Cloudinary usage alert at 70% of monthly credits; plan the move to Plus at ≈ 25 active businesses (≈ 30 fit on Free with transforms).
16. **D-R16:** Build the small client-telemetry endpoint (BE-READ-04) in READ-06, or keep metrics lab-only for now.
17. **D-R17:** Keep one socket per tab (no leader-tab socket sharing) until multi-tab tills hit `RATE_LIMITED`.
18. **D-R18 (Legal):** Confirm that operational data cached on a business's own devices (menu, tables, open order numbers; no customer PII) needs no extra notice beyond the staff privacy notice.
19. **D-R19:** Pre-launch scope: READ-00, READ-01, READ-01b only. Everything else post-launch, in the order of §13.

---

## 16. Amendments to existing specs (when the build starts)

- **PRD 00 §6:** add the A/B/C classes, `persistentQuery()`, "persist the wire DTO, parse in `select`", and the owner-module rule for query keys.
- **PRD 00 §9 FND-FR-63:** the web must handle `menu:published` and `subscription:plan_changed` (not implemented today), plus the new `catalog:changed` and `settings:changed`.
- **PRD 00 §10 FND-FR-73:** the "menu snapshot" is the class-A menu entry in the read cache, per user + business, cleared on logout. "Menu unavailable offline" wording kept.
- **PRD 00 §11 FND-FR-75/76:**
  - the registry gains `idb` entries (`read-cache`, `device-keys`);
  - `signOutEverywhere` step 5 clears the user's `rc` namespaces and cipher key;
  - step 6 clears `ocopus-img-v1` and **awaits the SW ack**;
  - business switch and role change wipe per §9.2.
- **`pwa-brief.md` §4.4 and `cache-policy.ts`:**
  - "never stores … media" becomes "never stores media except our Cloudinary cloud's `catalog-images`, `business-logos` and `floor-plans` at preset sizes, in `ocopus-img-v1`, CORS responses only";
  - after TAURI-02, the navigation fallback is the data-free SPA shell for staff routes (READ-08).
- **`tauri-offline-brief.md` §3.4/§3.5:**
  - `LocalStore` builds on `StorageAdapter` (§4.5), with the `kv` table + named statements;
  - `snapshot_meta`/`menu_*` may initially be the read cache's class-A entries;
  - OFF-02's changes feed plugs into the reconcile step (§5.2/§11).
- **`native-apps-brief.md` §4.4:** the `kv.*` statements join the shared allow-list; iOS needs the native image cache (no SW in `capacitor://`).
- **`CLAUDE.md`:**
  - "images use `imageRef(src, preset)` from `client-core`; never render a raw Cloudinary `secure_url`";
  - "persist only class-A families via `persistentQuery()`".

---

## 16a. Part A as built (READ-00, READ-01, READ-01b, BE-READ-01/02; 2026-10-14)

Branch `feat/read-layer-a`. What landed, what was measured, and where it differs from the design above.

### Landed

- **READ-00 audit.**
  - `GET …/menu`, `GET …/menu/items`, `GET …/menu/items/:id`, the barcode lookup, publish and every item mutation response go through `menuForRole` / `withoutMenuItemCost` (`@ocopus/domain` `read-layer.ts`). Legacy `ingredients[]` (with `costPerUnit`) and `foodCost` are dropped **for every role** (no screen reads them from these routes). Staff commission rules (`commissionType`/`commissionValue`) are dropped for every role below manager. The MCP menu resource and `get-full-menu` tool use the same projection. Unit tests (controller over HTTP) and a Playwright check plant legacy cost in the stored blob on `pos_test` and assert a STAFF read has none.
  - The public storefront menus were already allow-listed (`id`, `name`, `price`, `image`, …) and carry no cost.
  - `ORDER_PII_FIELDS`, `SOCKET_CUSTOMER_FIELDS` and `toSocketOrder` moved to `@ocopus/domain`; the gateway imports them (behaviour unchanged). New `toPersistedOrder`: the socket projection, plus the customer reduced to `{id}` (no name); `deliveryNotes`, `feedback`, `delivery`, `payments` and `receiptDeliveries` dropped; `staff` reduced to `{id, name}`. `toPersistedTable` drops `reservations` (guest names, notes).
  - The class registry is `client-core/src/query/classes.ts`, deny-by-default, with `test/read-classes.test.ts` walking every exported key builder. Correction to §4.2: the KDS key is `['biz', id, 'orders', 'kds', station]` (class A, `orderNoPii`); `ordersKeys.active` is the orders workspace list (QR approvals with guest contact), so it stays **B**. `tables/list` persists only through `toPersistedTable`.
- **READ-01.** Preset table in `@ocopus/domain` `media.ts` (one canonical string per preset and DPR, snapshot-tested); `imageRef()` in `client-core/src/media/cloudinary.ts`; `PUBLIC_CLOUDINARY_CLOUD_NAME` (empty = pass-through). A new `packages/ui` primitive `Img` renders `srcset`, `width`/`height`, async decoding, `crossorigin="anonymous"` only for our cloud, and the fallback chain (transformed, then the original once, then the placeholder). Adopted in `ItemThumb`, `BusinessMark`, `ItemTile`, `Avatar`, `BarList`, the POS menu, ticket, modifier panel and receipt, the KDS header, the storefront rows, sheet and header, both trackers, unsubscribe, and the floor canvas background (`floor`, rendering only; the stored URL is what the editor saves).
- **READ-01b / BE-READ-02.** `menu_items.revision` (migration `20261115100000_menu_revision`), bumped in the same transaction as every catalog write (`saveMenuData`, and the franchise menu push); `catalog:changed {businessId, revision, scopes}` emitted after commit, coalesced per business (at most one per 500 ms; the trailing emit carries the highest revision and the union of scopes). `GET …/menu` returns `revision`. The tenant shell holds the business room (`useBusinessSignals`) and handles `menu:published`, `catalog:changed` (skipped when the cached menu is already at that revision) and `subscription:plan_changed` (reloads `app:business-context:<slug>`, invalidates the billing reads, toasts).
- **BE-READ-01.** `GET /business/:businessId/sync-state` (any member, `private, no-store`): `serverTime`, `menu {revision, publishedVersion}`, `settings` (section versions only), `floor.areas`, `stations.version` (count plus last update; there is no station revision column), `capabilities.hash` (the capability set version), `client.minVersion` (`CLIENT_MIN_VERSION`, null when unset). `Access-Control-Expose-Headers: date` for web and device origins. Client: `fetchSyncState`, `diffSyncState`, `clockSkewMs`.
- **Local store (§4.5/§4.6).** `client-core/src/local/`: the `StorageAdapter` interface, the envelope (`READ_SCHEMA`, buster, expiry, codec, bytes, meta), namespacing (`u/<user>/b/<business>/@<area>`, ids URI-encoded), memory and `idb` adapters (one contract suite runs against both; an envelope upgrade drops the rows), `openLocalStore` (memory fallback) and the wipe triggers. Sign-out and support sessions wipe every user namespace and await the service worker's `CLEAR_RUNTIME_DONE` (1 s cap; finding 7 fixed); an identity switch wipes before adopting the new user; a business switch wipes the namespace being left; the tenant layout reconciles the namespace owner (role + capability hash) and wipes on a change. `IDB_STORES` in the storage registry.

### Not in part A (part B)

- READ-02 remainder: the AES-GCM `Cipher` and per-user key (the `device-keys` store exists and is crypto-shredded on wipe, but values are `json` today), `meta` usage accounting, quota-pressure eviction, 30-day pruning, the `persist()` request, the eviction sentinel, and the lint rule for `indexedDB`/`caches`.
- READ-03: the per-query persister and the raw-DTO + `select` refactor of the class-A query functions (projections run on the wire DTO; `OrderView.customerName` shows why a parsed view must never be persisted), the POS/KDS restore gate, the buster from `contract:generate`, Settings › This device, the 401 lock, wiring `namespaceActionForError` (403 / blocked business → wipe) into the client's error path, and awaiting `reconcileBusinessLocal` before the first restore.
- READ-04..07 as planned; BE-READ-03 `settings:changed`.

### Measured (READ-00)

`tools/read-layer/measure-payloads.mjs` reads the class-A endpoints through the API with a staff session and reports raw/gzip bytes, item counts and the cost/PII key checks, plus image bytes per preset with the delivery headers. **Run it against staging** to fill §3's size column. The numbers below are a synthetic 149-item menu on `pos_test` (a description, two sizes and an add-on per item, one image URL):

| Read | Raw | Gzip | Cost keys | PII keys |
|---|---|---|---|---|
| `GET …/menu` (149 items) | 114.8 KB | 17.4 KB | no | no |
| `GET …/sync-state` | 0.2 KB | 0.2 KB | no | no |

Images (Cloudinary's demo account, 3 samples of an 864 × 576 JPEG, averages, `Accept: image/avif,…`): original 107 KB; `thumb` 1.7 KB (1x) / 6.5 KB (2x); `tile` 12.0 / 24.4 KB; `hero` 16.6 / 25.7 KB. That is 4–60× fewer bytes than the original, depending on preset and DPR. Delivery headers on a transformed versioned URL: `Access-Control-Allow-Origin: *`, `Cache-Control: private, no-transform, immutable, max-age=2592000`, `Vary: Accept,User-Agent,Save-Data`, `Timing-Allow-Origin: *` (as in finding 5). For our own cloud's headers, run the harness with `CLOUDINARY_CLOUD=<our cloud>`.

### Cloudinary strict transformations (D-R10): steps for the account owner

1. Set `PUBLIC_CLOUDINARY_CLOUD_NAME` (web, every deploy; baked into the SPA build) to the API's `CLOUDINARY_CLOUD_NAME`. Until then every image is shown as stored.
2. `pnpm --filter @ocopus/domain build`, then `node tools/cloudinary/allow-presets.mjs` lists the 13 preset strings. With `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY` and `CLOUDINARY_API_SECRET` in the environment (never in CI), `--apply` marks each one `allowed_for_strict` through the Admin API.
3. In the Cloudinary console: Settings › Security › **Strict transformations: enabled**.
4. `node tools/cloudinary/allow-presets.mjs --probe <one of our versioned image URLs>`: every preset must answer 200 and `w_123` must be refused.
5. Set a **usage alert at 70 %** of monthly credits (D-R15).

If strict mode is switched on before step 2, resized photos 404; the web retries the original URL once, so photos still show (at full size) while the allow-list is fixed.

### Deviations from the design

- `catalog:changed` carries `scopes: [...]` instead of a single `scope`, because a coalesced emit can fold several writes.
- Legacy cost is dropped for every role, not only for roles without `catalog:costing` (§12 allowed either). Commission rules are dropped below manager (not in the brief; the staff money rule).
- The QR table tents keep the stored colour logo instead of the grey `print` preset (tents go to colour printers); receipts use `print`.
- Storefront square surfaces (`MenuItemRow`, recommended items) use `hero` instead of `tile`: they render square, and `tile` is 4:3.

---

## 16b. Part B as built (READ-02..05, BE-READ-03, OFF-01 native adapters; 2026-10-14)

Branch `feat/read-layer-b`.

### Landed

- **Warm-boot persistence (READ-02/03).** Our own per-query persister (`client-core/src/read/persist.ts`, the §4.2 fallback to `experimental_createQueryPersister`, D-R1): `persistentQuery(def, { cache, queryClient })` refuses anything not class A, wraps the query function, restores a fresh entry on the first run (painting it at once and refetching right after), writes only successful network answers, and runs the policy's projection on the **raw wire DTO** before writing (`menuForRole`, `toPersistedOrder`, `toPersistedTable`). `networkMode: 'offlineFirst'`, `gcTime` 30 min, `refetchOnReconnect: false` (the catch-up below owns reconnects). Persisted now: the POS menu, favorites, tables, open orders and stock states, the KDS board and stations (also the Captain floor's table read and the order page's menu read, which share those keys). The class-A query functions return the raw DTO (`fetchPosMenuRaw`, `fetchOpenOrdersRaw`, `fetchPosTablesRaw`, `fetchActiveOrdersRaw`, `fetchStationsRaw`) and the screens parse in `select` (`posMenuSelect`, `openOrdersSelect`, `posTablesSelect`, `kdsOrdersSelect`, `stationsSelect`). The `ReadCache` (`read/cache.ts`) owns the codec, validation, the boot gate, the 401 lock, space, and tab notices.
- **Boot gate.** A business namespace is read or written only after the tenant layout's `reconcileBusinessLocal` (role + capability hash, wiping on a change) opened its gate; a read waiting longer than 4 s is a miss, a failed reconcile keeps the namespace shut for the session, and a wipe or a mid-session role change shuts it again until the next reconcile.
- **Projections tightened (`READ_PROJECTION_VERSION` 2).** The PII audit found the raw `GET …/orders/active` and `GET …/tables` carry more than part A's projections removed: `toPersistedOrder` now also drops `auditTrail` (it repeats the guest name, a delivery address and payment ids), `qrDeviceHash`, `idempotencyKey`/`idempotencyHash`, and reduces an included `table` to `{id, tableNumber, displayName}` (the full row has the QR token, the session PIN and its device HMACs); `toPersistedTable` is an allow-list (no `reservations`, `qrToken`, `qrCode`, `maintenanceLog`; the session keeps only the running bill fields). The till's `pos/tables` key now uses it, and a test requires a projection on every class-A family except the four known to carry nothing personal. Server-side follow-up (not in this PR): `getActiveOrders` and `TableService.findAll` send the full table row to staff, and `toSocketOrder` doesn't reduce `table`, so the order room likely carries the QR token too.
- **Buster (D-R4).** `pnpm contract:generate` now also runs `packages/contract/scripts/read-cache-version.mjs`, which hashes the 200-response schemas of the seven class-A routes and every schema they reference into `READ_CACHE_SCHEMA_HASH`; `READ_CACHE_VERSION` = `s<READ_SCHEMA>.p<READ_PROJECTION_VERSION>.<hash>`.
- **401 lock, 403 wipe.** The staff client's 401 policy locks the cache (a device-scope `lock` record) before going to sign-in; the same user signing back in unlocks it, another user or 24 h wipes it (D-R8). A 403 or `BUSINESS_SUSPENDED`/`BUSINESS_DELETED` on a **class-A** read wipes that business namespace and tells the user's other tabs. Deviation: §9.2 says "any request"; a 403 on an unrelated feature read (a STAFF screen probing a manager-only route) would otherwise wipe the till's menu over and over.
- **Encryption at rest (§9.3, tauri §3.11).** Web: AES-GCM-256 per value under a per-user non-extractable `CryptoKey` in `device-keys`, AAD = namespace ‖ key ‖ buster; a store that seals values never trusts a plain row; sign-out deletes the key (crypto-shred). Native: SQLCipher (below), plain JSON values.
- **Freshness (READ-04/05).** BE-READ-03 `settings:changed {businessId, versions, sections}` is emitted after commit by every `bumpSettingsVersions` caller (business identity/settings, tax, UPI, loyalty, QR ordering, online ordering, inventory, aggregators, assistant, daily summary) and relayed by the order gateway (section names and numbers only; a unit test checks the GSTIN never rides along). The shell reloads the context on it and the till refetches its tender list when `paymentMethods` moved. `createFreshness` (`read/freshness.ts`) runs in the tenant shell: a return to `live` or the browser's `online` waits a 0–3 s jitter (+0–2 s hidden), asks `sync-state`, refetches the volatile families on screen and only the stable families whose versions moved (at most 3 at a time; inactive ones are just marked stale); stable families are checked every 30 min while live and every 60 s while not; focus after 10 min away checks too; `serverTime` feeds the skew. The "Offline · saved 10:42" label (§5.5) is in the KDS `ConnectionIndicator` (new `saved` prop) and the till's status pill, escalating to an inline note after 30 min / 6 h. BroadcastChannel `ocopus-rc:<userId>` carries data-free notices: another tab's write is re-read from the store for the menu-like families (the order and table families are only marked stale, because their stored copy is stripped of the guest name the fuller in-memory copy shows); a wipe drops the queries; a sign-out sends every tab to `/login`. GC, pruning and quota eviction run under the `ocopus-rc-gc` Web Lock.
- **Storage hygiene (§4.9).** No caps. Per-business usage from the adapter, a device-scope directory of `{user|business → last opened}`; `QuotaExceededError` (or `SQLITE_FULL`) evicts the least recently opened namespaces not opened in the last hour, never the current business, retries, else skips (`quotaSkip`); namespaces unopened for 30 days and stale envelopes are pruned at sign-in; an eviction sentinel counts `evicted`. `navigator.storage.persist()` is asked once after the first class-A write, on an installed PWA only (native stores answer true). **Account › This device › Saved data** (`SavedDataSection.svelte`): bytes per business, whether the browser may clear it, "Clear" per business and "Clear all saved data", in the browser and in both apps.
- **OFF-01 native adapters.** One TypeScript adapter, `createNativeSqlAdapter(bridge)`, over the named-statement allow-list `packages/client-core/local-store/statements.json` (six `kv.*` statements + the `kv` table migration). Selectors, usage and wipes are computed in TypeScript from `kv.namespaces`, so each native side is `open`/`run`/`batch`/`close`. The SPA picks the adapter by shell (`detectRuntime()`); a native store that fails to open falls back to memory, never to the WebView's IndexedDB.
  - **Tauri** (`apps/desktop/src-tauri/src/store.rs`): `rusqlite` with `bundled-sqlcipher-vendored-openssl`, `local.db` in the local app-data folder, a raw 256-bit key in Windows Credential Manager (`store-key`, DPAPI) through the existing `SecretStore`; commands `store_open`, `store_run`, `store_batch`, `store_close`, granted to the `main` window only. The SQL is `include_str!`'d from the shared JSON; unknown ids or ill-typed parameters are refused with `STORE_BAD_CALL`. A key that no longer opens the file starts a fresh store.
  - **Capacitor** (`packages/capacitor-store`, `@ocopus/capacitor-store`): our own plugin (D18: small enough to own; `@capacitor-community/sqlite` exposes a generic `execute`), `net.zetetic:sqlcipher-android` 4.19.1 with a raw key wrapped by an AES-GCM Android Keystore key in app-private preferences (backup is off). The allow-list ships as an asset copy; a client-core test keeps it byte-identical to the source.
  - **Conformance.** The StorageAdapter contract suite now runs against memory, IndexedDB and the native adapter over Node's SQLite executing the exact allow-listed SQL (`test/native-store.test.ts`); `cargo test` covers the Rust side (allow-list refusals, atomic batches, the file is SQLCipher and unreadable as plain SQLite, survives a restart with its key, a lost key starts fresh); the plugin's JVM tests run `KvStore` over JDBC SQLite (SQLCipher's native library only loads on a device).

### Not in part B (part C)

- READ-05 (SW image cache, `IMAGE_REFS` pruning, prefetch) and READ-10 (native image disk caches); READ-06 measurement and BE-READ-04; READ-07 hardening; READ-08 (PWA cold-boot read, session projection, offline gate).
- Persisting the tables workspace list and floor areas (class A in the registry, not yet wired), and the business context/capability projections (after TAURI-02's offline read gate).
- The lint rule against direct `indexedDB`/`caches` use outside the registry.
- A per-user room `member:changed` (BE-READ-05); the 403 wipe covers it on the next read.
- Building the Tauri app needs a Windows-native Perl for the vendored OpenSSL (CI's Windows runner has Strawberry Perl; a dev machine without one installs it, or points `PATH` at a portable copy).

---

## 16c. Part C as built (READ-05..08, BE-READ-04/05; 2026-10-14)

Branch `feat/read-layer-c`.

### Landed

- **READ-05 service-worker image cache (§7.3/§7.4).** `ocopus-img-v1`, a new `image` branch in `fetchDecision` before the cross-origin `pass`: `GET`, `destination: image`, `mode: cors`, our cloud, a preset string from the frozen table (never `avatar`), a `v<version>` segment, folder in `catalog-images` / `business-logos` / `floor-plans` (`cachedImageKey`, `client-core/src/media/image-cache.ts`). Cache first, background revalidation only past `max-age` (`needsRevalidation`), stored only as a CORS 200 image ≤ 1 MB, matched with `ignoreVary`. The worker has no runtime env, so the cloud rides on the registration URL (`/service-worker.js?cloud=<name>`; none = no image cache). `cachesToDelete` never touches it (tested). The worker half is `$lib/pwa/sw-image-cache.ts` (Cache Storage, `fetch` and the index injected, unit-tested); the page half is `$lib/pwa/offline-images.ts`.
  - **Reference pruning (§4.9, no caps).** After every menu or floor-plan success (a query-cache subscription) and every tenant shell load (the logo), the page posts `IMAGE_REFS {ns: <user>|<business>, kind, tails}`; the worker stores the set in the local store's IndexedDB (device scope, area `img-index`) and deletes cached URLs whose photo key (`v<ver>/<folder>/<id>`) no set names. **Deviation:** a folder is judged only once a set of its kind (`menu` → `catalog-images`, `logo` → `business-logos`, `floor` → `floor-plans`) has reported, so a logo report never prunes menu photos whose menu hasn't reported yet (the e2e found that race). Sets older than 30 days stop protecting their photos. A `QuotaExceededError` prunes and retries once, else the image isn't kept. **Deviation:** no `lastUsedAt` LRU: once unreferenced photos are gone, everything left is referenced by a namespace opened within 30 days, which §4.9 says is never evicted.
  - **Prefetch (§7.4).** A menu success with a new `revision` posts `PREFETCH_IMAGES` with the whole menu at the till's preset (`tile`, or `thumb` with the compact density) and the screen's DPR, the first category first, plus the logo. Skipped with Save-Data, on 2G/3G or cellular, while hidden, without a connection API (Safari, Firefox: only viewed photos), or when "Save menu photos for offline use" (Account › This device › Saved data, device key `photo-prefetch`, on by default) is off. The worker fetches two at a time with the `Accept` of the first real image request.
  - **Wipes.** `CLEAR_RUNTIME` (sign-out, support sessions) deletes `ocopus-img-v1` and the index before acking. "Clear all saved data" clears it too; clearing one business posts empty reference sets, so the photos only it referenced go.
- **READ-10 native image disk cache: not built.** The Tauri URI scheme and the Capacitor interceptors are a Rust and Kotlin change of their own. Today both WebViews keep viewed Cloudinary photos in their HTTP cache (`immutable, max-age=2592000`), so a photo already shown appears offline; there is no prefetch, pruning or sign-out wipe of those copies yet. The "Save menu photos" switch is hidden in the apps.
- **READ-06 / BE-READ-04 measurement (§10.3; D-R16: built).** `performance.mark` for `pos-menu-visible` and `kds-board-visible` always; a sampled 10 % of sessions (`CLIENT_METRIC_SAMPLE_RATE`) send boot times (only within 30 s of navigation start), read-cache counter deltas, image requests, cache hits and transfer bytes from Resource Timing, prefetch counts and `navigator.storage.estimate()` usage, every 5 minutes and when the tab hides (`$lib/local/telemetry.ts`, `client-core/src/read/telemetry.ts`). Never while offline. `POST /api/v1/telemetry/client` (`TelemetryModule`): signed-in staff, `@ActorThrottle` 10 batches per user per minute, a closed DTO (metric names from `@ocopus/domain` `CLIENT_METRICS`, `shell`, `boot`, a memory bucket; numbers 0 to 1e10; at most 40 per batch; no free text, ids or URLs). **Storage decision:** aggregates only (count, sum, min, max per metric and tag set) per instance, written to the log as one `client-telemetry {…}` line a minute; no table, no migration. A dashboard query sums the lines. `img_error` and fallback counts are not wired (the `Img` primitive has no error callback yet).
- **READ-07 hardening.** ESLint refuses `indexedDB` and `caches` (the globals and `window.` / `self.` / `globalThis.`) in `apps/web` except the service worker and tests, and in `client-core` except `src/local/**` and the SPA's device-key store (`src/native/stores.ts`). PRD 00 FND-FR-75 and pwa-brief §4.4 amended. Part B's storage scan still covers STAFF; part C's e2e adds the shell and session rows (sealed).
- **READ-08 cold-boot offline read (§6.3), app builds only.** Online, the tenant layout saves (after its reconcile, never while offline) the **shell snapshot**: the business context through an allow-list (`toPersistedContext`: identity, palette, timezone, currency, features, role, tier, plan name; no billing dates, plan source or past-due dates) and the evaluated capability set (answers only), as class-A rows `['biz', id, 'shell', 'context' | 'capabilities']` (72 h); and the **session projection** in the user scope (`{userId, displayName, businesses: [{id, slug, type, name, role}], offlineReadUntil, skewMs}`, no token, no email), with `offlineReadUntil = min(session.expiresAt, server now + 72 h)`. Both are sealed like the rest (AES-GCM on IndexedDB, SQLCipher in the apps).
  - With no network, the protected layout accepts the projection only for the device's `last-user`, inside its window (`canReadOffline`); the read cache binds that user **offline** (a 401 lock is never lifted, no pruning, no writes); the tenant layout opens the business namespace for the owner it was last reconciled for (`readNamespaceOwner`, no wipe) and renders from the saved shell; `/start` opens the remembered business in its mode (the till when the mode has nothing saved). Anything else is the existing "Can't reach the server" screen.
  - **Read only.** Every non-GET request is refused in the page before it leaves (`guardOfflineWrite`, wired into the SPA's API transport; it fails like a dropped connection). On screen: the offline banner (`OfflineBanner`, in the shell and inside the till and the KDS); the till's tiles don't add, the ticket is locked, Send, Charge, Pay, rounds, KOT and the drawer are disabled or hidden; the KDS gets `act`, `complete` and `reprintKot` false and its indicator says offline; no approval alerts, guest calls, clock or assistant. The offline *grant* (writes, money) stays OFF-02.
  - When the connection is back (`online`, or a 30 s check) every load runs against the server again and the shell leaves offline mode.
  - The SSR web is unchanged (§6.2): `offline.html` on a network error, no offline POS route.
- **Leftovers from part B.** The tables workspace list (`tablesKeys.list`) and the floor plan (`floorKeys.areas`) persist through raw fetchers and `select` (`fetchTablesRaw` / `tablesSelect`, `fetchFloorAreasRaw` / `floorAreasSelect`). **Projection change (`READ_PROJECTION_VERSION` 3):** floor areas had been listed as safe to store unprojected, but the plan's tables are full rows (today's bookings with guest names, the session); they now go through `toPersistedFloorAreas` (every table through `toPersistedTable`), and `toPersistedTable` also keeps the geometry (`dimensions`, `rotation`, `seatLayout`) and the booking rules from `settings` (never its free-text `notes`).
- **BE-READ-05 `member:changed`.** `TeamService` emits `member.changed {userId, businessId, lostAccess}` after every role, permission, status, removal or leave change, and the platform console's ownership transfer for both owners; the order gateway sends `member:changed {businessId}` to the member's own room `user:<id>` (joined with the first business room) and, on removal or suspension, makes their sockets leave the business room and its member display room. The shell wipes that business namespace in every tab of the user, empties its image reference sets (its photos go), and for the open business reloads the context (a new role, or the no-access screen). Not wired: account deletion (sessions end anyway) and the waitlist gateway's room (left to its next join's membership check).
- **Accepted risk (D-R13).** A member demoted while their device is off can, on a cold offline start within the 72 h window, still see their old role's saved copy read only (for a manager-turned-STAFF: commission rules on menu items; legacy cost is dropped for every role). Writes are refused, and the next online boot reconciles and wipes it.

### Not in part C

- READ-10 native image disk caches (above).
- A Tauri or Capacitor run of the cold offline start: the SPA path was exercised in Chromium against the built `build-spa`; the native shells run the same code over their SQLCipher store (part B verified the store survives an offline restart).
- `img_error` and fallback counters; a dashboard over the telemetry lines.
- Safari/iOS PWA and Firefox runs (the READ-07 device lab).

---

## 17. Sources

TanStack Query

- [1] TanStack Query: `experimental_createQueryPersister`. https://tanstack.com/query/latest/docs/framework/react/plugins/createPersister
- [2] TanStack Query: `persistQueryClient`. https://tanstack.com/query/latest/docs/framework/react/plugins/persistQueryClient
- [3] TanStack Query: `broadcastQueryClient` (experimental). https://tanstack.com/query/latest/docs/framework/react/plugins/broadcastQueryClient

Browser storage

- [4] `idb` (Jake Archibald). https://github.com/jakearchibald/idb
- [5] `idb-keyval`. https://github.com/jakearchibald/idb-keyval
- [6] Dexie.js. https://dexie.org
- [7] MDN: Storage quotas and eviction criteria. https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria
- [8] WebKit: Updates to storage policy (Safari 17). https://webkit.org/blog/14403/updates-to-storage-policy/
- [9] Chrome for Developers (Workbox): Understanding storage quota (opaque response padding). https://developer.chrome.com/docs/workbox/understanding-storage-quota
- [30] MDN: `StorageManager.persist()`. https://developer.mozilla.org/en-US/docs/Web/API/StorageManager/persist

Cloudinary

- [10] Cloudinary pricing (read 2026-10-12). https://cloudinary.com/pricing
- [11] Cloudinary: How are transformations counted? https://cloudinary.com/documentation/transformation_counts
- [12] Cloudinary: Optimize images (`f_auto`, `q_auto`, responsive). https://cloudinary.com/documentation/image_optimization
- [13] Cloudinary: Image transformations (versions in delivery URLs). https://cloudinary.com/documentation/image_transformations
- [14] Cloudinary: Control access to media, strict transformations. https://cloudinary.com/documentation/control_access_to_media#strict_transformations
- [15] Cloudinary: Invalidate cached assets on the CDN. https://cloudinary.com/documentation/invalidate_cached_media_assets_on_the_cdn
- Probe, 2026-10-12: `curl -I -H "Origin: https://app.example.com" https://res.cloudinary.com/demo/image/upload/w_160,h_160,c_fill,f_auto,q_auto/v1/sample.jpg` returned `Access-Control-Allow-Origin: *`, `Cache-Control: private, no-transform, immutable, max-age=2592000`, `Vary: Accept,User-Agent,Save-Data`, `Timing-Allow-Origin: *`, 8 659 bytes (original 109 669 bytes).

Maps, shells, platform APIs

- [16] OSM Foundation: Tile usage policy. https://operations.osmfoundation.org/policies/tiles/
- [17] Capacitor: service workers on iOS (`capacitor://` scheme), issues #7069 and #4122. https://github.com/ionic-team/capacitor/issues/7069 · https://github.com/ionic-team/capacitor/issues/4122
- [18] MDN: `SubtleCrypto.generateKey()` and `CryptoKey.extractable`. https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/generateKey · https://developer.mozilla.org/en-US/docs/Web/API/CryptoKey/extractable
- [19] MDN: BroadcastChannel and the Web Locks API. https://developer.mozilla.org/en-US/docs/Web/API/BroadcastChannel · https://developer.mozilla.org/en-US/docs/Web/API/Web_Locks_API
- [20] MDN: `NetworkInformation.saveData`. https://developer.mozilla.org/en-US/docs/Web/API/NetworkInformation/saveData
- [21] Fetch Standard: CORS-safelisted response headers and request headers. https://fetch.spec.whatwg.org/#cors-safelisted-response-header-name · https://fetch.spec.whatwg.org/#cors-safelisted-request-header
- [22] MDN: `Cache.match()` (`ignoreVary`). https://developer.mozilla.org/en-US/docs/Web/API/Cache/match
- [23] Tauri: `Builder::register_asynchronous_uri_scheme_protocol`. https://docs.rs/tauri/latest/tauri/struct.Builder.html#method.register_asynchronous_uri_scheme_protocol
- [24] Capacitor: `convertFileSrc`. https://capacitorjs.com/docs/basics/utilities#convertfilesrc
- [31] `@capacitor-community/sqlite` (SQLCipher support). https://github.com/capacitor-community/sqlite

Compliance and tooling

- [25] MeitY: Data protection framework (DPDP Act 2023, DPDP Rules 2025). https://www.meity.gov.in/data-protection-framework
- [26] SvelteKit: Service workers; Single-page apps. https://svelte.dev/docs/kit/service-workers · https://svelte.dev/docs/kit/single-page-apps
- [27] Playwright: `browserContext.setOffline()`. https://playwright.dev/docs/api/class-browsercontext#browser-context-set-offline
- [28] Chrome DevTools Protocol: `Storage.clearDataForOrigin`. https://chromedevtools.github.io/devtools-protocol/tot/Storage/#method-clearDataForOrigin
