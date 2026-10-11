# Public order board, customer trackers and maintenance: design brief

- **Status:** proposal, 2026-10-11. This is the build spec for the rest of [PRD 19](../prd/19-public-site-tracking.md): the public order board (`/display/:slug`), the customer trackers (the QR/online order tracker and the waitlist tracker) and maintenance mode. The marketing site, the first part of PRD 19, has its own brief and is out of scope here.
  - Behaviour comes from PRD 19 (`PUB-FR-15..32`). Where they disagree, the PRD wins unless a decision in §10 says otherwise.
  - Places that need a PRD or API change are marked **[PRD]** or **[API]**. They are listed in §8 (BE-PUB-NN) and §10.1.
- **Builds on:**
  - [00-foundations.md](../prd/00-foundations.md): §5 (route classes, `FND-FR-20/22/26`), §7 (codes), §9 (socket manager, `FND-FR-57..59`), §10 (offline), §11 (storage), §12 (IST, `en-IN`), `FND-FR-88` (a11y, reduced motion).
  - [orders-kds-brief.md](orders-kds-brief.md): §10 (hall board), §11 (realtime), §12 (sounds, `SoundGate`).
  - [online-ordering-brief.md](online-ordering-brief.md): §2.3 and §3 (the tracker, U01 dark status sheet), §5 (states).
  - [platform-admin-brief.md](platform-admin-brief.md): §10 (maintenance, D17).
- **Launch constraints:**
  - India: INR `en-IN`, times in IST (or the business timezone).
  - Restaurants only.
  - **Delivery is deferred.** Trackers cover dine-in QR, takeaway and pickup only. No rider map and no `/delivery/track/:token` route; `PUB-FR-22..24` and `-32` wait for PRD 07.
  - The VIEWER role is gone. Nothing here is role-gated except the owner's board settings (MANAGER+).
- **Rules that don't bend:**
  - semantic tokens only, plus the business palette (`--primary` from `settings.palette`); no hex, no `gray-*`;
  - Solar icons via `<Icon>`, never Lucide;
  - `packages/ui` primitives only (our Bits UI library, the repo's shadcn equivalent): `Button`, `IconButton`, `Field.*`, `Switch`, `NativeSelect`, `Skeleton`, `EmptyState`, `ErrorState`, `Alert`, `QrCode`, `CopyButton`, `SoundGate`, `NumberBoard`; never raw controls;
  - **cards only for discrete objects** (here: none on the board; on the trackers only the payment radio cards that already exist);
  - WCAG 2.2 AA; touch targets ≥ 44 px, ≥ 48 px on the board overlay;
  - `prefers-reduced-motion` honoured on every animation listed below.

---

## 1. Current state and gaps

### 1.1 What exists on `dev` (8cd7d4c1)

| Piece | Where | State |
|---|---|---|
| Staff hall board | `apps/web/src/lib/kds/HallBoard.svelte`, mounted at `(protected)/[business]/[slug]/kitchen-display/status/+page.svelte` | Built (orders-kds §10). Three columns (Preparing, Ready, Picked up) via `NumberBoard` (`packages/ui/src/number-board`), `useRoom({kind:'display', slug})`, `SoundGate`, auto-hiding overlay, dark by default. **Staff-only route** (kds feature, PRO). |
| Public board route | `(public)/display/[slug]` | **Missing in `apps/web`.** The old app's route was never ported. |
| Display API | `apps/api/src/modules/order/display.controller.ts`, `display.service.ts` | `GET /api/v1/display/:slug/queue`, `@AllowAnonymous`, 5/2 s · 60/min. Returns `{businessName, businessLogo, businessId, orders[{id, orderNumber, dailyNumber, status, orderType, updatedAt, completedAt}]}`. Refuses suspended/deleted businesses (`assertBusinessPubliclyUsable`). Picked up = completed in the last 30 min (BE-ORD-07). |
| Display socket | `order.gateway.ts:235` `join:display`, `:259` `leave:display`, `:270` `emitDisplayChanged` | Anonymous room `display:<businessId>`; ack `NOT_FOUND` for an unknown slug; ping `{orderId, status}` only (FIX-LOG C1). |
| Order tracker | `(store)/order/track/[token]/+page.server.ts` + `+page.svelte` (488 lines) | Built in the online-ordering domain (U01): dark status sheet, 4 icon steps, pay / self-report / cancel / feedback, uncached poll (`pollIntervalMs`: 10 s, 3 s after a gateway return), paused while hidden, stops at terminal, `aria-live`. `noindex` + `no-referrer` from `hooks.server.ts:30-41`. |
| Order tracker API | `customer-order.controller.ts:163` → `customer-order.service.ts:903 getOrderByToken` | Token = `uuidv4` on a unique index (`orders.tracking_token`). No business-status check on GET, no retention limit, no `timezone`. |
| Waitlist tracker API | `waitlist.controller.ts:128` → `waitlist.service.ts:256 trackPosition` | `GET /api/v1/waitlist/track/:token`, 3/2 s · 60/min. Token = 16 random bytes hex. Returns **`customerName` and staff `notes`**; no business name, logo, palette or timezone; no business-status check; never expires. |
| Waitlist tracker web | `(public)/waitlist/track/[token]` | **Missing.** Staff "Copy link" (`tables/waitlist/+page.svelte:158`, `waitlistTrackingUrl()` in `packages/client-core/src/tables/api.ts:659`) hands guests a URL that **404s today**. |
| Maintenance service | `apps/api/src/modules/maintenance/*`, `lib/common/guards/maintenance.guard.ts` | Built in platform admin B (D17): `{on, message, until}`; 5 s shared cache; super-admin bypass by role; socket handshake refused with `MAINTENANCE`; public `GET /api/v1/maintenance` (exempt); `/ping` deliberately not exempt (503). |
| Maintenance page | `(public)/maintenance/+page.server.ts` + `+page.svelte` | Built (pa20): message, until in IST, polls `GET /maintenance` 30 s → ×1.5 → 120 s, "Continue" to `safeReturnTo(returnTo)`. |
| Maintenance entry | `(protected)/+layout.server.ts:41-53` (SSR redirect), `lib/session/staff.ts:45-50` (staff client 503 → `/maintenance?returnTo=`) | Staff only. |

### 1.2 Gaps

| # | Gap | Evidence | Fix (section) |
|---|---|---|---|
| G1 | **No public board.** A TV without a staff session can't show the board; the only board sits behind staff login and the PRO `kds` feature. | no route; `kitchen-display/+layout.server.ts` | §4.1 |
| G2 | The board is **always public** at the API: anyone with the slug (the storefront URL) can watch a restaurant's order volume all day, and an owner can't switch it off. | `display.controller.ts`, `join:display` has no business check | BE-PUB-01, D1 |
| G3 | **Ready orders never leave the board.** No ready window (Q14) and no `readyAt` on the queue, so an uncollected order sits in Ready until staff complete it. | `display.service.ts` select; `HallBoard.svelte` | BE-PUB-02/03, §4.1.4 |
| G4 | No live/stale indicator on the board; when the socket drops and polls fail, stale numbers stay at full strength forever. While live there is no safety poll (`refetchInterval: false`, `HallBoard.svelte:82`); pings aren't coalesced. | `HallBoard.svelte` | §4.1.6 |
| G5 | The board has no business timezone or palette in its feed: the public page would fall back to the default palette and the browser's clock. `Restaurant.timezone` defaults to `"UTC"`. | `display.service.ts`; `schema.prisma` | BE-PUB-02 |
| G6 | During maintenance a kiosk would be bounced to `/maintenance` (or show a raw error), and never come back by itself. | `staff.ts:45-50` | §6.3 |
| G7 | `join:display` skips the suspended/deleted check that the HTTP route and `join:business` do, has no join rate limit, and runs a DB lookup per join. | `order.gateway.ts:235-251` | BE-PUB-04 |
| G8 | **Waitlist link 404s**, and the API it would call exposes the guest's name and the staff's internal notes to whoever holds the link. | `tables/api.ts:659`; `waitlist.service.ts:256-278` | §5.2, BE-PUB-09 |
| G9 | The order tracker shows `dailyNumber ?? orderNumber` (the full `ORD-…` string when there's no daily number) while the board and receipt use `callNumber()` (daily number, else last 4). The customer is told to listen for a number the tracker doesn't show. | `order/track/[token]/+page.svelte` header; `client-core/src/pos/till.ts:156` | §5.1 |
| G10 | The tracker has no "ready" moment: for takeaway/pickup the screen reads the same as "cooking" with a different headline. No ETA for non-delivery orders (`estimatedCompletionTime` is returned but unused). | tracker `eta` only reads `deliveryEstimatedMinutes` | §5.1.2 |
| G11 | The store client has **no maintenance handler**: storefront and tracker calls during maintenance show "Can't refresh" forever, and the SSR load renders "We can't load your order". | `lib/store/customer.svelte.ts:39-51`; tracker `+page.server.ts` | §6.2 |
| G12 | `safeReturnTo`'s fallback is `/dashboard` (`safe-return-to.ts:9`), so a customer reaching `/maintenance` without `returnTo` is sent into the staff app (then `/login`). | maintenance `+page.svelte` | §6.1 |
| G13 | Maintenance recovery needs a tap ("Continue"), and the backoff has no jitter: when maintenance ends every open tab and TV re-checks in the same second. | maintenance `+page.svelte` | §6.1 |
| G14 | Tracker tokens never expire; an order tracker link from months ago still shows the full bill. | `getOrderByToken` | BE-PUB-08, D10 |
| G15 | `/display/*` and `/waitlist/track/*` aren't in the `noindex` / `no-referrer` lists. | `hooks.server.ts:30-41` | §7 |

---

## 2. Research

Refero has no McDonald's, Starbucks, Swiggy, Zomato or Domino's screens, and no Linear, Stripe or GitHub status pages (searched by name and by pattern; Zomato's District app is indexed but only for cinema and table booking). Those products are described from public knowledge below and carry no IDs. Everything with an ID was opened in Refero.

| ID | Product, screen | What it shows |
|---|---|---|
| HALL01 | in repo `design-refs/orders/HALL01-preparing-ready-board.png` | Preparing/Ready two-column board, Ready emphasised by size and plane. Already the base of `NumberBoard`. |
| `54c45fb3-0b45-459b-b18e-55f1bea15c00` | Drinkit, order "Preparing" sheet | One huge status word under a hero; the call number in a small accent chip ("7 · Mark"); everything else secondary. **Shows the guest's name in the chip**, which we don't do. |
| `bf01d8e9-4e9d-4af4-bae7-1f5d8c75cd2b` | Drinkit, "Order ready. All good?" | The ready moment gets its own headline and a one-tap check-in; feedback is asked at the moment it's relevant, not before. |
| `a7993c03-f5b5-47ea-b5d8-f918e0d22f94` | IKEA, "Ready for pickup" | Vertical step list, the current step bold with one line of instruction ("Your order is ready and waiting at the chosen collection point"), done steps quiet, the next step greyed. A check-circle + headline sets the state before any detail. |
| `854afd65-0c9d-4df1-a481-b3f73c93ffdd`, `562a8568-a464-4a08-9a89-738206889894` | Instacart, pickup ready / complete | Pickup instructions next to the status; the completed state becomes a receipt plus "reorder". Too many cards and promos (avoid). |
| `52ffa34c-09f7-4cb6-b2a0-aa84bc382460` | Uber Eats web tracker | Status card over a full-bleed map. Delivery only, so out of scope; noted to avoid a map-shaped layout for pickup. |
| `9d0b1317-b6b1-4974-ac99-d8650daa790e` | PayPal / DHL tracking | Four-step progress plus an honest "awaiting update" line when nothing has changed. |
| `54855eac-a830-46e1-a998-44444a80f68a` | TikTok, "You're up next" | Queue state as one sentence and one estimate, nothing else. Model for "next in line" on the waitlist tracker. |
| `f98c4c8e-40ea-410c-a9a2-05c0a9f89953` | Google Maps, reservation confirmed | Call and Directions as the only two actions under a confirmed state. Model for the waitlist "table ready" state. |
| `776a9f5e-8146-4484-83b2-c600f4151100` | District (Zomato), booking history, dark | Indian consumer reference: one dark rounded block per booking, a status badge, no clutter. |
| `af192a4a-2867-4dc1-aa2f-ac601d129bdf` | Klarna, "We'll be back soon!" | Big plain headline, one paragraph, a status link. No illustration, no mascot. The tone we want. |
| `e74a3553-52a8-41ed-84ed-1473f0432668` | ClassPass maintenance | Cute illustration + pun headline. What we avoid. |
| `28b25a92-b1b0-4eeb-a7a2-ad3cf2b66e18` | Intercom, "We'll be right with you…" | Minimal waiting state: one icon, one line. |
| `7957c520-682f-4b22-ba1d-d86b77ed661c` | Zendesk status | "No incidents" summary in one line plus **"Updated 2:29 pm"** right under it: the freshness timestamp is the trust signal. |
| `fb3699de-33c3-4017-8a6d-089b8edbd7e7` | OpenSea status | Banner state, then per-service rows. Too much for us (one service), but the banner-first order holds. |
| style `8c5f5afd-6c5e-4c77-a656-7278a11232e0` | 601 Inc. | Oversized numerals as the composition itself on a matte dark canvas, tiny supporting text. Matches the board. |
| style `0528b40d-d5ef-4783-9206-d42fa97ad1d2` | Cron | Near-black canvas, white type, one accent used only for the thing that matters. The board's colour discipline. |

From public knowledge (no Refero ID):

- **McDonald's / Burger King "Now serving" screens:** two columns (Preparing / Ready to collect), numbers only, Ready on a brand-coloured plane, a newly ready number briefly enlarged or flashed before it settles. Usually portrait TVs above the counter.
- **Starbucks app order status:** "We've received your order" → "Preparing" → "Ready", with the pickup location in one line. The ready state says where to go, not just "ready".
- **Swiggy / Zomato trackers:** a top status headline with an ETA, a short step line, the restaurant's call button, the bill collapsed below. Indian users expect an ETA in clock time ("Arriving by 8:42 pm") rather than minutes.
- **Domino's tracker:** five named stages on one horizontal bar, the current stage named in large type; the stage names are the brand's voice.
- **Status pages (Linear, Stripe, GitHub):** a one-line overall state, a timestamp of the last check, a link to updates. GitHub's maintenance banner states the window in the reader's timezone.

### 2.1 What we draw from it

1. **Numbers are the whole board.** No names, no items, no photos. Ready is bigger, brighter and on the brand plane (HALL01, McDonald's).
2. **A ready moment.** A newly ready number gets a short takeover on the board (McDonald's), and the tracker gets its own "Ready, collect at the counter" state with the number large (IKEA, Starbucks, Drinkit).
3. **Say where and when, in clock time.** "Ready by 8:40 pm", "Collect at the counter", "Table 12".
4. **Freshness is visible.** "Updated 8:31 pm" on trackers and maintenance (Zendesk); the board dims stale numbers rather than lying.
5. **Maintenance is calm text.** Headline, one paragraph, when we expect to be back, last checked. It returns by itself.

### 2.2 What we're avoiding

- Illustrations, mascots, 3D heroes, confetti (Drinkit's hero, ClassPass).
- Promo carousels and referral cards on a tracker (Instacart).
- Names in the call chip (Drinkit "7 · Mark"). Never on a public screen.
- A map for pickup orders (Uber Eats).
- Cards around every section. Rows, hairlines and whitespace.
- "Live" badges that are always green.

---

## 3. Scope

| Route | Class (00 §5) | Phase | Notes |
|---|---|---|---|
| `/display/:slug` | public, kiosk | A | New. Shares the board component with the staff hall board. |
| Settings → Order board section | staff (MANAGER+) | A | Toggle, ready window, link + QR. Lives in the existing kitchen/orders settings page (PRD 16). |
| `/order/track/:token` | public (token) | B | Exists. Changes in §5.1. |
| `/waitlist/track/:token` | public (token) | B | New. |
| `/maintenance` + maintenance handling in every shell | public | C | Exists. Changes in §6. |

**Out:** `/delivery/track/:token` and every delivery tracker state (deferred with delivery). The tracker's existing delivery map and courier row stay as they are and get no new work. Web push and SMS notifications. A "leave waitlist" action (PRD 19 §3, no backend). The marketing site.

---

## 4. Public order board (`/display/:slug`)

### 4.1 Board, phase A

#### 4.1.1 Component

Refactor `HallBoard.svelte` into `lib/kds/OrderBoard.svelte` with `mode: 'staff' | 'public'`. Both share `NumberBoard`, the room, the query, the ready window, the takeover and the stale states.

| | Staff hall board (`/kitchen-display/status`) | Public board (`/display/:slug`) |
|---|---|---|
| Client | `browserStaffClient()` | `publicClient()`: no credentials, no 401 redirect, its own 503 handling (§6.3) |
| Columns | Preparing · Ready · Picked up | Preparing · Ready (D5) |
| Ready window | none (staff see everything) | server-filtered (BE-PUB-03) + client clock |
| Overlay | sound, theme, fullscreen, Kitchen | sound, theme, fullscreen (no exit; nowhere to go) |
| Theme | device pref, else app theme | `?theme=dark|light`, then device pref, else **dark** (D9) |
| Palette | tenant layout | from the queue response (BE-PUB-02), painted in SSR via `adoptPalette` |

Route files: `(public)/display/[slug]/+page.server.ts` (SSR first paint, `cache-control: no-store`, palette adoption, 404 → not-found state) and `+page.svelte`. No `(public)` layout chrome: the page is the whole screen.

#### 4.1.2 TV, landscape 1920 × 1080 (also 4K TVs at DPR 2)

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│ ◉ Chai Point                                                                   8:31 pm │  header 96: logo 56, name 40/48 semibold, clock 40 tabular muted
│                                                                                        │
│  Preparing                          │ Ready                                            │  titles 56/64; Ready title in primary
│                                     │ ░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░ │  Ready plane: primary/10 (dark: primary/15)
│  42    43    47                     │   38      41                                     │  Preparing 80/88 semibold, muted-foreground
│  48    51    52                     │   44      39                                     │  Ready 112/120 bold, foreground
│  53                                 │                                                  │  tabular-nums, 4-char max (callNumber)
│                                     │                                                  │
│ Your number is on your receipt and order page. We'll show it here when it's ready.     │  footer 24 muted; status slot right (§4.1.6)
└────────────────────────────────────────────────────────────────────────────────────────┘
```

- Split 40 / 60. Grid wraps; Preparing fits 15 at 1080p, Ready 8. Overflow pages every 8 s (existing auto-scroll), paused 10 s after any touch.
- **Order within a column:** Preparing oldest first (they're next); Ready newest first, so a new number lands at the top-left where the eye is.
- Header and footer never scroll. The clock is `h:mm a` in the business timezone (BE-PUB-02), with Asia/Kolkata when the stored zone is `UTC` or empty (D-time, §10).

#### 4.1.3 TV, portrait 1080 × 1920 (counter-top screens)

Ready on top (58 % of height), Preparing below, same type sizes. Selected by `(orientation: portrait)` and an aspect ratio below 0.8, never by user agent.

#### 4.1.4 Ready window and the takeover

- **Window (Q14):** a ready order leaves the public board `readyWindowMinutes` (default 5, range 1–30) after `readyAt`. The server filters (BE-PUB-03), so a refetch never brings it back; the client also drops it on its own clock between fetches, using `serverTime` from the response to correct for a TV with a wrong clock. This replaces the persisted device hidden set in `PUB-FR-18` **[PRD]**: no storage key, nothing to clear, and edge case 9.1 (ready → preparing → ready) works because `readyAt` resets.
- **Takeover (D8):** when a number enters Ready after the first load, it shows for 6 s in a band across the Ready column at 200/208 bold on solid `primary` with `primary-foreground`, labelled "Ready: 41". Then it settles into the grid with a 2-pulse ring (the existing `fresh` treatment). Up to three queue, 4 s each after the first; more than three in 10 s skip the takeover and just pulse.
- **Reduced motion:** no scale or slide; the band appears and disappears without transition, and the grid number gets a static 3 px `ring-primary` for 6 s instead of pulses.
- **Sound:** the existing `hallReady` two-note, **off by default** (orders-kds §12; D8). `SoundGate` in the overlay; while blocked, the overlay shows "Sound is blocked. Tap to enable". The initial load never chimes; an id chimes once per `readyAt`.

#### 4.1.5 Phone at 375 × 812 (someone opens the link)

Follows the system theme, not dark-by-default. Header 56 (logo 32, name 20/28, clock 16 muted). Ready first, then Preparing, as stacked sections with 32/40 titles; Ready numbers 56/64 on the primary plane, Preparing 40/48. No takeover (a pulse only), no overlay, no sound. Footer copy wraps.

#### 4.1.6 States

| State | Trigger | TV | Phone |
|---|---|---|---|
| Loading | first paint without SSR data | Header with name if known; skeleton columns: Preparing 3 × `Skeleton h-20 w-40`, Ready 2 × `h-28 w-52` on the plane. `aria-busy`. Never a spinner. | same, stacked |
| Empty | no Preparing and no Ready | "No orders right now" 40 muted, centred in the area; columns hidden | 24 muted |
| Column empty | one side empty | Column title stays; "Nothing preparing" / "Nothing ready yet" 32 muted under it | 20 muted |
| Live | room `live` | Footer status slot empty: a healthy board says nothing | — |
| Polling | socket down or join refused (not `NOT_FOUND`) | Footer right: `Icon refresh` + "Updating every 10 s" in 20 muted. Poll 10 s uncached. | 14 muted |
| Stale | no successful fetch for 30 s | Footer right: `warning` dot + "Reconnecting · last update 8:31 pm" in `warning-foreground` | same |
| Stale > 2 min | | Numbers drop to 60 % opacity (keeps ≥ 3:1 on dark; was 40 %, changed in phase B); a full-width `warning-soft` band under the header: "Order updates are delayed. Please check with the counter." | same |
| Offline | `navigator.onLine === false` | Band: "This screen is offline. It will update when it's back." Numbers dimmed. | same |
| Not found | 404 or ack `NOT_FOUND` | `EmptyState` `not-found`, "Board not found", "Check the address on this screen, or turn the board on in Settings." Retries every 60 s (the owner may be turning it on). | same |
| Board off | BE-PUB-01 returns `NOT_FOUND` to anonymous callers | identical to Not found (don't reveal that the business exists) | same |
| Suspended / deleted | 403 `BUSINESS_SUSPENDED` / `BUSINESS_DELETED` | "This board is unavailable." No retry loop faster than 5 min. | same |
| Maintenance | 503 `MAINTENANCE` or socket `MAINTENANCE` | §6.3 | §6.3 |
| Rate limited | 429 | Treated as one failed poll; next interval | — |

Realtime: `display:changed` → coalesce 500 ms → one uncached refetch. Safety poll 60 s while live, 10 s while not (`PUB-FR-17`). On `online` and `visibilitychange` → refetch; the socket manager rejoins.

#### 4.1.7 Kiosk resilience

- **Screen wake lock** (`navigator.wakeLock.request('screen')`), re-requested on `visibilitychange`; silently skipped where unsupported.
- **Daily reload** at 04:00 business time if the page has been open > 12 h and no takeover is showing; also when SvelteKit's `updated` flag reports a new deploy, at the next quiet minute. Covers memory creep and picks up fixes.
- **Never a modal.** No cookie banner, no login, no toast. The only interactive surface is the overlay (appears on pointer move or tap, hides after 5 s; `aria-hidden` when hidden).
- **Burn-in:** none needed for LCD; no pixel-shift tricks.
- **Soak test:** 12 h with timers, listeners and socket rooms counted at start and end (`PUB-NFR` kiosk).

### 4.2 Board settings, phase A (MANAGER+)

A section "Order board" in the existing kitchen/orders settings page (PRD 16), `Field.*` rows, no card:

- **Show the order board on a public screen**: `Switch`, off by default (D1). Description: "Order numbers only. No names or items are shown."
- **Ready orders stay on screen for**: `NativeSelect` 2, 3, 5, 10, 15, 30 minutes (default 5).
- When on: the URL (`https://<web>/display/<slug>`) in a read-only `Input` with `CopyButton`, a `QrCode` (as in `lib/tables/QrDialog.svelte`) "Scan with the TV's browser, or type the address", and "Open board" (`Button variant="outline"`, new tab).
- Writes `settings.display.{publicBoard, readyWindowMinutes}` through the existing settings update (BE-PUB-01 adds the keys to its DTO). No migration.

---

## 5. Customer trackers

### 5.1 Order tracker (`/order/track/:token`), phase B

The page exists and keeps its U01 structure (dark status sheet, steps, rows below). Changes only.

#### 5.1.1 One number everywhere

The header shows `callNumber(order)` large, not `dailyNumber ?? orderNumber`: "Order **41**" with the number 32/36 bold tabular in the sheet. The full order number moves to the order section as small muted text ("Ref ORD-AB12-9F21") for support calls. BE-PUB-07 returns `callNumber` so the server owns the rule.

#### 5.1.2 States (375 is the primary size; desktop keeps the existing two-column layout)

| Status | Sheet headline (existing `statusHeadline` unless noted) | Second line | Number |
|---|---|---|---|
| `pending_approval` | "Waiting for the restaurant to accept your order" | prep estimate if known | 32 |
| `active`, `preparing` | "Cooking" headline as today | **"Ready by 8:40 pm"** from `estimatedReadyAt` (BE-PUB-07) when present; else `statusDetail` | 32 |
| `ready`, takeaway/pickup | **"Ready. Collect at the counter"** (new) | "Show this number at the counter" + "It's on the screen by the counter too" when `business.hasPublicBoard` | **96/96 bold**, centred, on a `primary` disc 160 px |
| `ready`/`serving`, dine-in | "On its way to Table 12" | — | 32 |
| `completed` | "Enjoy your meal" / "Collected" | completion time | 32 |
| `cancelled` | as today (by you / by the restaurant / expired unpaid) | — | 32 |
| expired link (BE-PUB-08) | "This order is closed" | business name, "Order again" | none; no items or bill |
| not found | as today | | |

- The **ready moment** (Drinkit `bf01d8e9`, IKEA `a7993c03`): when the status first becomes `ready` while the page is open: `navigator.vibrate([200, 100, 200])` where supported, `document.title` becomes "Ready · Order 41", the live region announces "Your order is ready. Collect at the counter.", and the opt-in chime plays if the guest tapped **"Alert me when it's ready"** (a `Button variant="outline" size="sm"` under the steps, shown while cooking; the tap unlocks audio). Reduced motion: no disc scale-in, the disc simply appears.
- Feedback stays as is, but for takeaway it moves above the order section once `completed` (asked when relevant).
- **Freshness:** under the step labels, "Updated 8:31 pm" in 12 muted (Zendesk `7957c520`). The existing "Can't refresh right now. Retrying…" line stays and now also appears after 30 s with no successful fetch.
- **Offline:** an `Alert tone="warning"` at the top of the rows: "You're offline. This page will update when you're back." Pay and Cancel disabled while offline.
- **Maintenance:** §6.2.
- **Hidden tab (D12):** instead of pausing, poll every 30 s while hidden until the order is ready or terminal (browsers may stretch it to 60 s), so the title changes and the vibrate fires on return. Stops at terminal as today. **[PRD]** amends the "paused while hidden" rule for the order tracker only.
- **Light/dark:** follows the system; the sheet uses its existing `bg-foreground text-background` / `dark:bg-muted dark:text-foreground` pair. The ready disc is `bg-primary text-primary-foreground` in both.

### 5.2 Waitlist tracker (`/waitlist/track/:token`), phase B, new

Same frame as the order tracker so a guest recognises it: the dark status sheet on top, rows below, no cards.

```
375 × 812
┌──────────────────────────────┐
│ Chai Point            ◉ logo │  13 at 70 %
│ You're 3rd in line           │  headline 24/32 semibold
│ About 15 min · party of 4    │  14 at 70 %
│                              │
│   3                          │  position 96 bold tabular, accent
│ Joined 8:12 pm               │  13 at 60 %
└──────────────────────────────┘
  Updated 8:31 pm · Refresh       row, 13 muted; Refresh = Button variant="link"
  ─────────────────────────────
  Stay nearby. We'll update this page when your table is ready.
  ─────────────────────────────
  Call Chai Point                 tel: link as Button variant="outline" (only if the business phone is returned)
```

| Status | Headline | Detail | Polling |
|---|---|---|---|
| `waiting`, position > 1 | "You're 3rd in line" (ordinal) | "About 15 min" from `estimatedWaitMinutes` when set, "party of 4", "Joined 8:12 pm" | 15 s uncached; 30 s while hidden |
| `waiting`, position 1 | "You're next" (TikTok `54855eac`) | "Please stay close to the entrance" | 15 s |
| `notified` | **"Your table is ready"** | "Please come to the host stand" + Call (Google Maps `f98c4c8e`); vibrate + title + live region once | 15 s |
| `seated` | "You're seated. Enjoy your meal" | — | stops |
| `cancelled` / `no_show` | "This waitlist spot has ended" | "Ask the host if you'd like to join again" | stops |
| expired (BE-PUB-09) | "This link has expired" | business name | none |
| not found | "We couldn't find this waitlist spot" | | none |
| poll failure | keeps last data; "Can't refresh right now. Retrying…" | | backoff to next interval |
| offline / maintenance | as §5.1 / §6.2 | | |

- No guest name and no staff notes on the page (BE-PUB-09). Party size and position are fine: they describe the spot, not the person.
- `noindex`, `no-referrer`, `cache-control: no-store` (§7). SSR first paint like the order tracker; palette from the response.
- Loading: the sheet with `Skeleton` lines in the headline and number positions; rows skeleton below.
- Desktop ≥ 1024: centred 28 rem column on `background`; no second column (nothing to put there).

---

## 6. Maintenance

### 6.1 The page (`/maintenance`), phase C

Keep the shipped `StatusScreen` frame (Klarna `af192a4a`: plain headline, one paragraph). Changes:

- **Copy:** headline "We'll be right back"; message from the platform (`status.message`) or "We're doing some planned maintenance. Your orders and data are safe."; "Expected back around 9:30 pm (IST)" when `until` is set; once `until` has passed: "Taking a little longer than expected. This page checks by itself." Customer and staff read the same copy; nothing mentions the dashboard.
- **Freshness:** "Last checked 9:14:05 pm" in 13 muted under the message, updated on every probe.
- **Probe (D14):** `GET /api/v1/maintenance` (exempt, cached 5 s server-side, carries message and until) instead of `/ping`. First check 10 s after load, then ×1.5 to a 60 s cap, each with ±20 % jitter, plus "Check again" (`Button variant="outline"`, `loading`). On `online` and `visibilitychange` → check now. **[PRD]** amends `PUB-FR-28` and `FND-FR-26`.
- **Return (D15):** when `on` becomes false: "We're back" with a 3 s countdown "Taking you back…" and "Continue now", then `location.assign(returnTo)`. Reduced motion doesn't change it (no animation involved). `returnTo` passes `safeReturnTo(value, '/')` with fallback **`/`**, not `/dashboard` (G12); the landing page already sends a signed-in staff user on to `/dashboard`.
- **Client:** uses `publicClient()`, not `browserStaffClient()` (a public route never needs the staff module).
- Light and dark follow the system; no palette (platform page).

### 6.2 Customer surfaces (storefront, QR, trackers), phase C

- `storeClient()` gets `onMaintenance`: navigate to `/maintenance?returnTo=<path+query>` unless already there (G11).
- `(store)` server loads (`order-online/[slug]/+layout.server.ts`, `order/[slug]/[table]/+layout.server.ts`, both tracker loads) catch a 503 `MAINTENANCE` and `redirect(303, '/maintenance?returnTo=…')`.
- A pending gateway payment on checkout or the tracker survives the round trip: `returnTo` brings the guest back with the attempt in storage, and the tracker resumes its confirming state (ONL-FR-28, PRD 19 edge case 8).

### 6.3 Kiosk board during maintenance, phase A

The board never navigates away (D16). On a 503 `MAINTENANCE` from the queue, or a socket `connect_error` with `MAINTENANCE`:

- Numbers are hidden (stale numbers would mislead), the columns collapse, and the board shows in 48/56: "Order updates are paused for a few minutes", with 28 muted: "Please listen for your number at the counter." Business name and clock stay.
- It checks `GET /api/v1/maintenance` every 60 s ± 20 %; when off, it refetches the queue and rejoins. No reload.

### 6.4 Staff surfaces, phase C

- Already built: SSR redirect in `(protected)/+layout.server.ts` and the staff client handler. Check the KDS and POS (long-lived pages) also take the handler path, not just navigations.
- **Scheduled maintenance banner (P2, needs BE-PUB-11):** when `startsAt` is set and within 24 h, a dismissible `Alert tone="warning"` in the tenant shell: "Planned maintenance tonight, 2:00–2:30 am IST. The POS will be unavailable." Never shown to customers or on the board.

---

## 7. Privacy and security rules

1. **No customer names, phones, emails, addresses, items or amounts on any public screen.** The board shows call numbers only (`callNumber`: daily number, else last 4 of the order number). The queue response carries no customer field, and BE-PUB-02 also drops `businessId`. A regression test asserts the response's key set.
2. **Order numbers only, the same one everywhere:** receipt, tracker header, board.
3. **Trackers show only what the token holder needs.** The order tracker keeps its bill (the holder placed the order) but never the customer's name or phone. The waitlist tracker drops the guest's name and the staff notes (BE-PUB-09).
4. **Tokens are unguessable bearer secrets:** order tracker `uuidv4` (122 random bits, unique index), waitlist 128-bit random hex. Never sequential, never derived from ids. Tokens never appear in socket payloads (already stripped, `ORDER_PII_FIELDS`), logs or analytics. Verified: the API exception filter doesn't log request paths; keep it that way (spec test on the filter).
5. **Headers** (`hooks.server.ts`): `Referrer-Policy: no-referrer` on `/order/track/*`, `/waitlist/track/*` and `/display/*`; `X-Robots-Tag: noindex` plus `<meta name="robots" content="noindex">` on the same three; `cache-control: no-store` on tracker and board SSR responses; `X-Frame-Options: DENY` stays everywhere (D18). No third-party script on these routes (`PUB-FR-03`).
6. **Service worker:** tracker and board API responses are `NetworkOnly`; nothing from them in Cache Storage (the PWA's NetworkFirst rule must exclude `/public/order/track/`, `/waitlist/track/`, `/display/`).
7. **The board is opt-in per business** (D1) so an owner decides whether their order volume is public; switching it off makes the anonymous feed and room answer `NOT_FOUND`, indistinguishable from an unknown slug.
8. **Retention:** an order tracker link stops showing the bill 30 days after the order ends (D10); a waitlist link expires 24 h after the spot ends (D11). Expired responses carry only the business name.
9. **Suspended or deleted businesses** answer every public feed with their blocked code (board, both trackers, `join:display`).

---

## 8. Backend items (BE-PUB-NN)

No migration is needed: every new setting lives in `Restaurant.settings` JSON or a platform setting, and every expiry is computed from existing timestamps. Money paths aren't touched.

### 8.1 P0

| ID | Item | Phase |
|---|---|---|
| BE-PUB-01 | **Board visibility.** `settings.display.publicBoard` (boolean, default `false`; add to the settings DTO with `readyWindowMinutes`). `GET /display/:slug/queue` and `join:display` serve an anonymous caller only when it's on, else `NOT_FOUND`. A staff session that is a member of the business is always served (so the staff hall board keeps working): optional session on the route and the socket's resolved user in the gateway. Spec: off + anonymous → 404 / ack `NOT_FOUND`; off + member → 200; on + anonymous → 200. | A |
| BE-PUB-09 | **Waitlist tracker payload.** Return `{entry: {status, position, partySize, estimatedWaitMinutes, joinedAt, notifiedAt, seatedAt}, business: {name, slug, logo, palette, timezone, phone?}}`. **Remove `customerName` and `notes`.** Refuse suspended/deleted businesses. 24 h after `seated`/`cancelled`/`no_show` → 410 `TRACKING_EXPIRED` with `{business:{name}}` only. PII regression spec on the key set. | B |

### 8.2 P1

| ID | Item | Phase |
|---|---|---|
| BE-PUB-02 | **Queue response shape.** Add `timezone` (stored zone; `Asia/Kolkata` when `UTC` or empty), `palette` (`resolveBusinessPalette`), `readyWindowMinutes` (default 5, 1–30), `serverTime`; per order `readyAt` (from `timestamps.readyAt`, else `updatedAt`), `createdAt`, `callNumber`. Drop `businessId`. Update the generated contract and `fetchDisplayQueue`. | A |
| BE-PUB-03 | **Ready window, server-side.** For anonymous callers, exclude `ready`/`serving` orders whose `readyAt` is older than the window, and don't return the Picked up rows (D5). Members keep the full feed. Spec: window 2 min, order ready 3 min ago → absent; ready → preparing → ready resets `readyAt`. | A |
| BE-PUB-04 | **`join:display` hardening.** Same suspended/deleted check as `join:business` (ack `BUSINESS_SUSPENDED` / `BUSINESS_DELETED`); BE-PUB-01's visibility rule; a per-socket limit (10 joins/min → ack `RATE_LIMITED`); slug → `{id, status, publicBoard}` cached 30 s, busted on settings write. | A |
| BE-PUB-05 | **Queue load.** A 1 s per-slug memo of the queue result, busted by `emitDisplayChanged`, so N boards refetching on one ping cost one query. Keep the 5/2 s · 60/min throttle (a board makes ≤ 1 call per 500 ms coalesced ping plus polls). | A |
| BE-PUB-07 | **Order tracker fields.** `callNumber`; `readyAt`; `estimatedReadyAt` (= `estimatedCompletionTime`, non-delivery only); `business.timezone`; `business.hasPublicBoard`; `business.phone` when the business has set a public contact number (decision in PRD 19 §11 "business contact phone"). Refuse suspended/deleted businesses on GET (cancel already does). | B |
| BE-PUB-08 | **Order tracker retention.** 30 days after the order reaches a terminal status (`actualCompletionTime` or the cancel time), GET returns 410 `TRACKING_EXPIRED` with `{business:{name, slug}}`; cancel/payment/feedback routes 410 too. Spec at 29 and 31 days. | B |
| BE-PUB-10 | **Error codes.** Add `TRACKING_EXPIRED` (410) to `packages/domain/src/errors.ts` and the socket `RefusalCode` union gets `RATE_LIMITED` and `MAINTENANCE`. Regenerate the contract. | A (codes), B (use) |

### 8.3 P2

| ID | Item | Phase |
|---|---|---|
| BE-PUB-06 | `display:changed` adds `callNumber` and `readyAt`, so a board can move a known number between columns without a refetch (the refetch stays for new numbers). Still no PII. | A or later |
| BE-PUB-11 | **Scheduled maintenance.** `platform.maintenance_starts_at` in the maintenance state, settable in the admin console with `until`; `GET /maintenance` returns `{on, message, until, startsAt}`. Drives the staff banner (§6.4). | C |
| BE-PUB-12 | **Optional anonymous tracker room** `join:track <token>` → `track:changed` (no payload), so a tracker refetches immediately instead of every 10 s. Not at launch (GAPS §5 keeps trackers polling); listed so the decision is explicit. | later |

### 8.4 Verified, no work

- `display.service.ts` already refuses suspended/deleted businesses and never selects customer fields.
- `emitDisplayChanged` sends only `{orderId, status}`; `toSocketOrder` strips `trackingToken` from staff rooms.
- `/api/v1/maintenance` is maintenance-exempt and anonymous; the socket middleware refuses non-admins with `MAINTENANCE`.
- The exception filter logs messages and stacks, not request paths, so tracker tokens don't reach logs.

---

## 9. Build plan

Each phase is one agent: an API PR (if any) and a stacked web PR, the web PR never landing first. Branches from `dev`. Servers: the agent runs API and web from its own worktree on free ports (never 6000) and never stops the user's :3000/:5173.

| Phase | API PR | Web PR | Done when |
|---|---|---|---|
| **A. Public order board** | BE-PUB-01..05, -10 (codes); -06 if time allows | `OrderBoard` refactor (staff hall board unchanged in behaviour); `(public)/display/[slug]` (SSR, palette, `publicClient`); ready window + takeover + stale/offline/maintenance states (§4.1.6, §6.3); portrait layout; wake lock and daily reload; overlay (sound, theme, fullscreen); `hooks.server.ts` headers for `/display/*`; Settings "Order board" section (§4.2); SW exclusions | No-cookie Playwright: board renders, network log has no `/api/auth/get-session`. Board off → "Board not found"; staff hall board still works with it off. Ping → new number < 2 s; socket killed → update within 10 s; a ready order leaves after the window and doesn't return across 3 refetches; first load silent. 503 maintenance → paused state → recovers without reload. Shots at 1920×1080, 1080×1920, 1280×800, 375×812, light and dark, reduced motion |
| **B. Customer trackers** | BE-PUB-07, -08, -09 | Order tracker: `callNumber` header, ready moment (disc, vibrate, title, "Alert me"), `estimatedReadyAt`, "Updated" line, offline alert, expired state, hidden-tab slow poll; new `(public)/waitlist/track/[token]` (SSR + all §5.2 states); headers for `/waitlist/track/*` | Staff "Copy link" opens a working tracker; the waitlist response has no `customerName`/`notes` (spec + e2e); trackers stop polling at terminal (network log); an order 31 days closed shows "This order is closed" with no bill; ready on a takeaway shows the 96 px number matching the board. Shots at 375×812 and 1280×800, light and dark |
| **C. Maintenance end to end** | BE-PUB-11 (P2, optional) | Maintenance page: jittered probe on `/api/v1/maintenance`, "Last checked", overdue copy, auto-return with countdown, fallback `/`, `publicClient`; `storeClient` `onMaintenance`; `(store)` loads redirect on 503; KDS/POS long-lived pages verified; staff scheduled banner if BE-PUB-11 lands | Staging toggle on/off: a storefront guest, a tracker, a staff POS user and a TV board each end up back where they were (board without navigating); `returnTo=//evil.com` → `/`; a guest mid-Dodo checkout returns to the confirming tracker. Shots of the page in on / overdue / back states, light and dark |

Sequencing: A and B are independent (A touches `order/display*`, the gateway and settings; B touches `customer-order` and `waitlist`). Both add codes to `packages/domain/src/errors.ts`: land A's BE-PUB-10 first, rebase, regenerate the contract. C depends on nothing but should land after B so the tracker's maintenance path is tested with the new states. Platform admin C (revenue) is merged; no overlap with `maintenance.service.ts` beyond BE-PUB-11's extra key.

### 9.1 Tests

- **API (unit):** BE-PUB-01 visibility matrix; BE-PUB-03 window edges; BE-PUB-04 suspended ack and join limit; BE-PUB-05 memo busted by an emit; BE-PUB-08 at 29/31 days; BE-PUB-09 key set and 24 h expiry; queue key-set regression (no customer field, no `businessId`).
- **Web (unit/component):** ready-window clock with a skewed `serverTime`; takeover queue (3 max, burst skip); ping coalescing (10 pings → 1 fetch); stale thresholds (30 s, 2 min); maintenance backoff with jitter bounds; `safeReturnTo(…, '/')`.
- **E2E:** the "Done when" rows; axe on `/display/:slug`, both trackers and `/maintenance`; keyboard reaches the board overlay; live regions announce tracker changes.
- **Soak:** the 12 h board run (A's release criterion, PRD 19 §12), on a real TV browser before launch.

---

## 10. Decisions (default — confirm)

| # | Decision | Recommended default |
|---|---|---|
| D1 | Public board visibility | **Off by default**, one switch per business in Settings; staff members of the business always get the feed. **default — confirm** |
| D2 | Board URL | Keep `/display/:slug` (PRD). Alternative: a rotatable opaque key (`/display/<key>`) so a competitor can't find it from the storefront URL; adds a settings action and a column. **default — confirm** |
| D3 | Plan gating | The public board is available on every plan (part of `orders`), not tied to the PRO `kds` feature; counter-service cafés without a KDS need it most. The staff hall board stays under `kds`. **default — confirm** |
| D4 | Ready window | Per business, default 5 min, choices 2/3/5/10/15/30; enforced on the server; replaces PRD 19's persisted device hidden set. **default — confirm** |
| D5 | Public columns | Preparing and Ready only; "Picked up" stays on the staff hall board. **default — confirm** |
| D6 | Order types on the board | Every type except delivery (deferred). No per-type filter at launch. **default — confirm** |
| D7 | The number | `callNumber` (daily number, else last 4 of the order number) on the receipt, tracker and board. **default — confirm** |
| D8 | Ready moment on the board | 6 s takeover band per new ready number (max 3 queued); chime opt-in and **off by default**. **default — confirm** |
| D9 | Board theme | Dark by default on TVs, `?theme=light` or the overlay switch per device; phones follow the system. **default — confirm** |
| D10 | Order tracker retention | Full view until 30 days after the order ends, then "This order is closed" with only the business name. **default — confirm** |
| D11 | Waitlist tracker | No guest name, no staff notes; link expires 24 h after the spot ends. **default — confirm** |
| D12 | Hidden-tab polling (order and waitlist trackers) | Keep a 30 s poll while hidden until ready/terminal, instead of pausing (PRD), so the ready alert can fire. **default — confirm** |
| D13 | Customer ready alert | Vibrate + tab title + live region; sound only after "Alert me"; no web push or SMS at launch. **default — confirm** |
| D14 | Maintenance probe | `GET /api/v1/maintenance` (exempt, has message and until) instead of `/ping`; 10 s → ×1.5 → 60 s with ±20 % jitter. **default — confirm** |
| D15 | Maintenance return | Automatic, 3 s after recovery with "Continue now"; fallback `/` when `returnTo` is missing or unsafe. **default — confirm** |
| D16 | Board during maintenance | Stays on the board with numbers hidden and "Order updates are paused"; never navigates; recovers without a reload. **default — confirm** |
| D17 | Scheduled maintenance notice | Staff-only banner when a start time is set (needs BE-PUB-11); nothing for customers. P2. **default — confirm** |
| D18 | Embedding | `X-Frame-Options: DENY` stays on `/display`; signage players open the URL directly. **default — confirm** |
| D19 | Board clock zone | The business timezone; `Asia/Kolkata` when the stored zone is the schema default `UTC`. **default — confirm** |
| D20 | Kiosk upkeep | Screen wake lock; reload once a day at 04:00 business time (and after a deploy) when idle. **default — confirm** |

### 10.1 Amendments to write into PRDs

- **PRD 19:** `PUB-FR-17` adds the 60 s safety poll and the stale/offline thresholds (§4.1.6). `PUB-FR-18` becomes a server-side ready window from `readyAt` (D4), with no device storage key; drop the hidden-set row from §6 client state. `PUB-FR-19` chime opt-in, off by default (D8); adds the takeover. `PUB-FR-20` timezone fallback (D19); the Live indicator shows only when degraded. New FR: board visibility switch (D1, BE-PUB-01). New FR: board during maintenance (D16). `PUB-FR-22..24`, `-32` marked deferred with delivery. `PUB-FR-25` hidden-tab slow poll (D12); `PUB-FR-26` drops "staff notes", adds "You're next" and the expired state (D11). `PUB-FR-28` probe and backoff (D14); `PUB-FR-29` fallback `/` and automatic return (D15). `PUB-FR-31` replaced by the maintenance endpoint's message/until (built) plus BE-PUB-11.
- **PRD 06:** the tracker's ready moment, `callNumber` header, `estimatedReadyAt`, retention (D10), hidden-tab poll (D12), maintenance redirect for `(store)`.
- **PRD 00:** `FND-FR-26` probes `/api/v1/maintenance`; `FND-FR-22`'s fallback is a parameter, `/` for public and customer routes.
- **PRD 16:** the "Order board" settings section (§4.2).
