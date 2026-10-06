# PRD 19 — Public site, display board, trackers and maintenance

- **Status:** Draft · **Owner:** product · **Last updated:** 2026-10-06
- **Scope:** parity with the current app plus every audit fix and launch decision. Planned features that don't exist yet are out of scope (see GAPS.md "Out of scope", including its 2026-10-06 update).
- **Builds on:** [00-foundations.md](00-foundations.md) for personas, roles, tenancy, errors, data-fetching, design system and shared packages. Referenced here: **§5** routing & access (the anonymous allowlist this PRD feeds, staff vs customer sessions, `safeReturnTo`), **§7** errors, **§10** offline, **§11** storage & logout hygiene.

## 1. Problem and goals

Everything here is anonymous: marketing pages, the in-store order display board, the delivery and waitlist trackers, and the maintenance page. Today eight of these routes 307 to the staff `/login`, the contact form drops every message while saying "sent", pricing hardcodes fallback prices and omits `ai-assistant`, the board re-chimes hidden orders and refetches through a 30 s cache, trackers poll stale data forever, and the maintenance page never recovers and always lands on `/dashboard`.

| # | Goal (measurable at launch) |
|---|---|
| G1 | Every route in §3 renders with no cookies and never calls the staff session (except the failure-tolerant header check in PUB-FR-02). |
| G2 | The display board runs unattended for 12 h: status changes appear within 2 s while connected and within 10 s while disconnected; no hidden order reappears or re-chimes. |
| G3 | No public page states a capability, price or integration that the backend and `packages/domain` don't back. |
| G4 | After maintenance ends, every user returns to the page they were on (customers to the storefront/tracker, staff to the app) without a reload loop. |

## 2. Personas and roles

| Persona | Session | Pages |
|---|---|---|
| Prospect | none (a staff session may exist and only changes the header) | marketing pages |
| Kiosk screen | none, unattended | `/display/:slug` |
| Delivery customer | delivery token | `/delivery/track/:token` |
| Waitlist guest | waitlist token | `/waitlist/track/:token` |
| Any user during maintenance | any | `/maintenance` |

| Capability | Backend gate (cited) |
|---|---|
| Plans and prices | `GET /subscription/plans`, anonymous, `@HttpCacheTTL(300)` ([pricing](../current/pages/(public)/pricing/page.md)) |
| Display queue | `GET /display/:slug/queue` (incl. the business's ready window, Q14), `@AllowAnonymous`, 5/2s · 60/min; socket `join:display <slug>` → `display:changed {orderId, status}`, no PII (FIX-LOG C1) ([display](../current/pages/(public)/display/[slug]/page.md)) |
| Delivery tracking | `GET /delivery/track/:token`, `@AllowAnonymous`, 5/2s · 60/min ([delivery](../current/pages/(public)/delivery/track/[token]/page.md)) |
| Waitlist tracking | `GET /waitlist/track/:token`, `@AllowAnonymous`, 3/2s · 60/min; `/waitlist` socket refuses anonymous ([waitlist](../current/pages/(public)/waitlist/track/[token]/page.md)) |
| Maintenance probe | `GET /ping` (503 = maintenance) ([maintenance](../current/pages/maintenance/page.md)) |

No business roles apply.

## 3. Scope

- **In:** [landing `/`](../current/pages/(public)/page.md), [`/about`](../current/pages/(public)/about/page.md), [`/blog`](../current/pages/(public)/blog/page.md), [`/integrations`](../current/pages/(public)/integrations/page.md), [`/pricing`](../current/pages/(public)/pricing/page.md), [`/privacy`](../current/pages/(public)/privacy/page.md), [`/terms`](../current/pages/(public)/terms/page.md), [`/contact`](../current/pages/(public)/contact/page.md), [`/display/:slug`](../current/pages/(public)/display/[slug]/page.md), [`/delivery/track/:token`](../current/pages/(public)/delivery/track/[token]/page.md), [`/waitlist/track/:token`](../current/pages/(public)/waitlist/track/[token]/page.md), [`/maintenance`](../current/pages/maintenance/page.md).
- **Out / non-goals:** a contact/lead endpoint (decision: `mailto:`); the `/blog` route and its links unless approved posts exist (Q12); an integrations "coming soon" directory and landing testimonials/stats without real content (GAPS §5); anonymous realtime for trackers (GAPS §5, they poll); a "leave waitlist" action (no backend); SMS as a marketed integration or channel (FIX-LOG decision 2026-10-06, SMS deferred); non-Indian prices, currencies and countries on marketing pages (decision 2026-10-06, India-only launch; hidden, the code stays generic); non-food business types and service-vertical features (appointments, commissions, services) on marketing and pricing pages (decision 2026-10-06, restaurant-only launch). Delivery-token expiry is now in scope as a tracker state (Q62, PUB-FR-32); the expiry itself is backend.

### Anonymous allowlist (input to 00-foundations §5)

Every route below is public: no staff-session lookup, no redirect to `/login`, no maintenance redirect from the shell hook except as in PUB-FR-27.

| Route | Session behaviour | Owner PRD |
|---|---|---|
| `/` | optional staff session: signed-in staff → `/dashboard`, super admin → `/admin`; lookup failure renders the page | 19 |
| `/about`, `/blog` (only when approved posts exist, Q12), `/integrations`, `/pricing`, `/privacy`, `/terms`, `/contact` | optional staff session for the header only | 19 |
| `/display/:slug` | none | 19 |
| `/delivery/track/:token` | none | 19 |
| `/waitlist/track/:token` | none | 19 |
| `/maintenance` | none required | 19 |
| `/order-online/:slug`, `/order-online/:slug/checkout` | customer session optional | [06](06-online-ordering-customer-accounts.md) |
| `/order-online/:slug/account` | customer session required; signed out → storefront sign-in, never `/login` | [06](06-online-ordering-customer-accounts.md) |
| `/order/:slug/:tableNumber`, `/order/:slug/:tableNumber/checkout`, `/order/track/:trackingToken` | none | [06](06-online-ordering-customer-accounts.md) |
| `/unsubscribe/:token` | none | [10](10-customers-loyalty-campaigns.md) CRM-FR-33 |

## 4. User stories

- `PUB-US-01`: As a prospect, I want accurate prices, modules and integrations, so that what I buy matches what I saw.
- `PUB-US-02`: As a prospect, I want to email sales or support in one click.
- `PUB-US-03`: As a restaurant owner, I want a TV to show preparing/ready orders all day without a staff login.
- `PUB-US-04`: As a customer, I want my delivery and waitlist status to update by itself.
- `PUB-US-05`: As a shopper bounced to maintenance, I want to land back in the storefront when it's over.

## 5. Functional requirements

### 5.1 Routing

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `PUB-FR-01` | Every allowlisted route renders anonymously | Playwright with no cookies: each route in §3 returns 200 (or its own 404 state) and the network log has no staff session request, except the header check in PUB-FR-02. | GAPS-09; `GLOBAL-APP-SHELL-MF-01`; `GLOBAL-README-MF-01`; `DISPLAY-SLUG-MF-01`; `DELIVERY-TRACK-TOKEN-MF-01`; `WAITLIST-TRACK-TOKEN-MF-01`; `CONTACT-MF-02`; `BLOG-MF-01`; `INTEGRATIONS-MF-01`; `PRIVACY-MF-01`; `TERMS-MF-01` |
| `PUB-FR-02` | Marketing header session is optional and failure-tolerant | The header shows "Dashboard" for a signed-in staff user on every marketing page, including `/pricing`. A session lookup error or timeout renders the signed-out header; it never blocks or redirects. Landing keeps the signed-in redirect (staff → `/dashboard`, super admin → `/admin`). | `PRICING-MF-01`; GAPS-07 |
| `PUB-FR-03` | Token and kiosk pages don't leak tokens | `/display/*`, `/delivery/track/*`, `/waitlist/track/*` send `Referrer-Policy: no-referrer` and `noindex`; no third-party scripts or analytics receive the URL. | security (tokens are bearer secrets) |

### 5.2 Marketing pages

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `PUB-FR-04` | Landing business types and claims | Business types render from `BUSINESS_TYPES` in `packages/domain` filtered by the launch config (`restaurant`, `cafe`, `bar`, `food_truck`; decision 2026-10-06, restaurant-only launch, 00 `FND-FR-113`) with adapter labels ("Hotel" can't appear unless it's added there); no salon, spa, gym, clinic or retail copy, imagery or feature claim (appointments, commissions, services) ships at launch. No testimonial, statistic or uptime claim ships without an approved source in the content files. | `PUBLIC-LANDING-MF-01`, `-MF-02`; GAPS-48 |
| `PUB-FR-05` | Content in files | About, privacy, terms, blog posts and integration copy live in content files (mdsvex/markdown), not component arrays. | `ABOUT-MF-01` |
| `PUB-FR-06` | Blog ships only with approved posts (Q12) | If approved posts exist in the content files at build time: `/blog` lists them and each post has its own route. If none: no `/blog` route (404) and no blog link in header or footer. No `#` links either way. Test: build with an empty posts directory → `/blog` 404 and no `/blog` href anywhere; build with one approved post → list and post routes render. | `BLOG-MF-02`; GAPS §5; Q12; FIX-LOG 2026-10-06 (defaults) |
| `PUB-FR-07` | Integrations from maintained config | The page lists only shipped integrations from one config in `packages/domain` (at launch: Razorpay, Stripe, Dodo, UPI, GST invoicing, thermal printers, email, REST API, webhooks, MCP server), each with a shipped/beta flag; no "coming soon" entries and no SMS (decision 2026-10-06, SMS deferred). Test: rendered list equals the config's shipped entries; no entry mentions SMS. | `INTEGRATIONS-MF-02`; GAPS §5; FIX-LOG 2026-10-06 |
| `PUB-FR-08` | Pricing tiers from the API | Prices, currency and limits per plan come from `GET /subscription/plans`; names, highlights and FAQ from content. `-1` → "Unlimited". Yearly shown as per-month equivalent with saving % only when > 0. Formatted with `Intl` in the plan's currency; at launch plans are INR and the locale is `en-IN` (decision 2026-10-06, India-only launch), read from the plan rather than hardcoded. Test: a plan fixture `{currency:'INR', priceMonthly:'149900'}` (minor units) renders "₹1,499"; a non-INR fixture still formats in its own currency in the unit test. | `PRICING` Data loaded; GAPS-45; FIX-LOG 2026-10-06 |
| `PUB-FR-09` | Modules and comparison from `packages/domain`; add-on prices from the plans API | Module catalogue, `minimumTier`, `dependsOn` and per-type availability (`forTypes`) come from the feature registry in `packages/domain`, including `ai-assistant`. Modules unavailable for a type say so (e.g. `qr-ordering` restaurant only). CI diffs the package against `feature-registry.ts`. Add-on module prices come from the plans API (Q15, the same source as billing), never from content or component code; an add-on the API doesn't price shows no amount. Test: cI diff green; mocked plans API with an add-on price renders it; removing it from the mock removes the amount. | `PRICING-MF-02`; GAPS-38, GAPS-48; `GLOBAL-PERMISSIONS-AND-FEATURES-SA-01`; Q15 |
| `PUB-FR-10` | No hardcoded fallback prices | If `GET /subscription/plans` fails, tier cards render without amounts, with "Prices are temporarily unavailable" and Retry; CTAs still work. No `TIER_FALLBACK` numbers exist. | `PRICING` UI states |
| `PUB-FR-11` | Plan carried into sign-up | Tier CTAs go to `/register?plan=<slug>`; enterprise → `/contact`. (Register reading `plan` is owned by the staff auth PRD.) | `PRICING-MF-02` |
| `PUB-FR-12` | Contact is `mailto:` | No form. Support and sales links are `mailto:` to addresses from config, with a prefilled subject: support uses `PUBLIC_SUPPORT_EMAIL`; sales uses `PUBLIC_SALES_EMAIL` when set and falls back to `PUBLIC_SUPPORT_EMAIL` otherwise (Q13). No placeholder phone or city; anything not in config is omitted. The FAQ stays. Nothing ever claims a message was sent. Test: with `PUBLIC_SALES_EMAIL` unset, the sales link's `href` is `mailto:<PUBLIC_SUPPORT_EMAIL>?subject=…`; with it set, it uses the sales address. | `CONTACT-MF-01`, `-MF-03`, `-SA-01`; BE-07 decision; GAPS-40; Q13 |
| `PUB-FR-13` | Privacy describes the real data rights | States: customer data export, account deletion after a 30-day grace with cancel (storefront account); staff export and deletion, blocked while the user owns an active business; staff-initiated export and erase of a business's customer record on request (Q9); email marketing consent and unsubscribe for campaign messages (no SMS at launch, decision 2026-10-06); AI-provider processing disclosure; India's DPDP Act as the governing regime (India-only launch). Legal sign-off recorded before launch. Test: legal sign-off recorded; the page names each listed right and doesn't mention SMS marketing. | `PRIVACY-MF-02`; FIX-LOG Decisions 2026-10-06 (account deletion, campaigns, SMS deferred, India-only launch, Q9); GAPS-58, GAPS-59 |
| `PUB-FR-14` | Terms reviewed | Legal sign-off recorded before launch. | `TERMS-MF-02` |

### 5.3 Public order display board

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `PUB-FR-15` | Load | `GET /display/:slug/queue` → business name, logo, preparing and ready columns. 404 → "Board not found". Other errors → retry with backoff, keeping the last data on screen. | display Data loaded |
| `PUB-FR-16` | Join through the socket manager and read the ack | Acquire `join:display <slug>` via the client-core socket manager; it rejoins on every `connect`. The ack is read: `NOT_FOUND` → "Board not found"; any other refusal → polling mode. Releasing the page emits `leave:display`. | `DISPLAY-SLUG-MF-04`; GAPS-33; `GLOBAL-REALTIME-MF-02`, `-MF-03` |
| `PUB-FR-17` | Uncached refresh on ping, polling fallback | On `display:changed`, refetch the queue with no client or SW cache (pings within 500 ms coalesce into one request). While disconnected or refused, poll uncached every 10 s; while connected, a safety poll every 60 s. Test: a ping 5 s after the last fetch renders the new status. | `DISPLAY-SLUG-MF-02`; GAPS-15, GAPS-34; `GLOBAL-REALTIME-MF-04`, `-MF-05` |
| `PUB-FR-18` | Auto-hide survives refetches | A ready order is hidden N minutes after it became ready (from `updatedAt` for orders already ready at load), where N is the business's display ready window from the queue response (per-business setting, default 5 min, Q14; settings page in PRD 16). Hidden ids are held in a set (persisted per slug on the device, no PII) that every refetch filters against; a hidden order never reappears. An id leaves the set only if the order's status changes away from `ready`. Test: with the window set to 2 min, an order ready 3 min ago is hidden; with no setting returned, the 5-min default applies; a hidden order doesn't return across 3 refetches. | `DISPLAY-SLUG-MF-03`; Q14 |
| `PUB-FR-19` | Chime only for new, visible ready orders | The chime plays when an id enters "ready" after the initial load, is not hidden, and hasn't chimed before. Initial load is silent. A one-time "Enable sound" control unlocks audio; a "Sound off" indicator shows while blocked. | `DISPLAY-SLUG-MF-03`, `-MF-05`; GAPS-49 |
| `PUB-FR-20` | Display details | Live/polling indicator from socket state; clock in the business timezone (Asia/Kolkata by default at launch); order number shown as the part after the first `-`, uppercased; order type labels from `packages/domain`. Test: clock shows business time with the browser in UTC. | display Client state; GAPS-34, GAPS-46 |
| `PUB-FR-21` | Unattended resilience | Recovers from backend outage, network loss and sleep/wake without a manual reload: on `online` and `visibilitychange` it refetches and rejoins. Screen never shows a login, cookie banner or modal other than "Enable sound". | GAPS-09; DISPLAY-SLUG purpose |

### 5.4 Delivery tracking

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `PUB-FR-22` | Load and auto-refresh | `GET /delivery/track/:token`; not found → "We couldn't find this delivery". Poll uncached every 30 s (and on Refresh), paused while hidden, stopped at `delivered`, `failed` or expired (PUB-FR-32). Test: network log: no request after a terminal or expired state. | `DELIVERY-TRACK-TOKEN-MF-02`; GAPS-15 |
| `PUB-FR-23` | Show only present data | Steps pending → assigned → picked up → in transit → delivered with timestamps where present; driver card (name, vehicle, `tel:` call) only when a driver exists; ETA from `createdAt + estimatedMinutes` only when both are set; empty name/phone/fee fields are omitted, never shown blank or as 0. | `DELIVERY-TRACK-TOKEN-MF-03`; CUS-16 |
| `PUB-FR-24` | Failed delivery | `failed` → "Delivery couldn't be completed — contact the restaurant" with the business phone when the response carries it. | `DELIVERY-TRACK-TOKEN-MF-04` |
| `PUB-FR-32` | Expired delivery link (Q62) | Tracking tokens expire 7 days after the delivery is delivered, failed or cancelled (backend). An expired token renders "This tracking link has expired" with the business name when returned, no customer, driver or address data, and no polling. Distinct from not found. Test: given a delivery delivered 8 days ago, the tracker shows the expired state, the page contains no customer name, address or driver phone, and no further requests are made; at 6 days it loads normally. | Q62; [07-delivery.md](07-delivery.md) DLV-FR-29 |

### 5.5 Waitlist tracking

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `PUB-FR-25` | Load and uncached polling | `GET /waitlist/track/:token`; not found state. Poll uncached every 15 s, paused while hidden, stopped at `seated`, `cancelled` or `no_show`. A failed poll keeps the last data and shows "Can't refresh — retrying". | `WAITLIST-TRACK-TOKEN-MF-02`; GAPS-15 |
| `PUB-FR-26` | States | Waiting (position, estimated wait, party size, elapsed time, staff notes), next in line, notified ("Your table is almost ready"), seated, ended (cancelled/no-show). Status changes are announced in a polite live region. | waitlist UI states |

### 5.6 Maintenance

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `PUB-FR-27` | Entry with a return path | Users arrive from the shell's maintenance rule (staff on protected routes; super admins and `/admin` exempt) or from any API client (staff or customer) receiving `503 {maintenance:true}`. Both send `/maintenance?from=<path+query>`. | `MAINTENANCE-MF-02`; GAPS-11; `GLOBAL-APP-SHELL-MF-06` |
| `PUB-FR-28` | Probe `/ping` | Probe `${PUBLIC_API_BASE}/ping` with backoff (5 s doubling to 60 s) plus a "Check again" button; the same probe and TTL as the shell rule. Any status other than 503 = recovered; a network error = still unavailable. Test: backend returns 200 → redirect within one interval. | `MAINTENANCE-MF-01`; `GLOBAL-APP-SHELL-MF-08`; GAPS-11, GAPS-52; FE-05 |
| `PUB-FR-29` | Recover to the right place | `from` passes `safeReturnTo` (00-foundations §5). Customer paths (`/order-online/*`, `/order/*`, trackers) return there with no staff session call. Staff paths return to the original path (and the shell then applies its own session rules). Missing or invalid `from` → `/` (anonymous) or `/dashboard` (staff session). No redirect loop if maintenance resumes: the next 503 sends the user back here with the same `from`. | `MAINTENANCE-MF-02` |
| `PUB-FR-30` | Page content | Explains the maintenance and that the page retries itself; no staff-only wording for customers. | `MAINTENANCE` purpose |
| `PUB-FR-31` | Announcement and ETA (P2) | When `GET /announcements/active` returns a `maintenance` announcement to anonymous callers, show its message and ETA in the business-neutral browser zone. | `MAINTENANCE-SA-01` |

## 6. Data and contracts

| Page | Endpoints / sources |
|---|---|
| Pricing | `GET /subscription/plans` → `Plan {slug, priceMonthly, priceYearly, currency, maxLocations, maxTeamMembers, maxOrdersPerMonth}` plus add-on module prices (Q15); `packages/domain` feature registry and slug→tier map |
| Landing, contact | `packages/domain` `BUSINESS_TYPES` + labels; config `PUBLIC_SUPPORT_EMAIL`, optional `PUBLIC_SALES_EMAIL` (falls back to support, Q13) |
| Integrations | `packages/domain` integrations config |
| Display | `GET /display/:slug/queue` → `{businessName, businessLogo, businessId, readyWindowMinutes (default 5, Q14), orders[{id, orderNumber, status, orderType, updatedAt}]}`; socket `join:display`/`leave:display` (ack codes), event `display:changed {orderId, status}` |
| Delivery | `GET /delivery/track/:token` → `DeliveryTracking` (all PII fields optional; expired state, Q62) |
| Waitlist | `GET /waitlist/track/:token` → `WaitlistEntry` |
| Maintenance | `GET ${PUBLIC_API_BASE}/ping`; `GET /announcements/active` (P2) |

- **Client state (`packages/client-core`):** socket manager (ref-counted rooms, rejoin, acks); uncached poller utility (interval, pause on hidden, stop predicate, backoff on error); display hidden-id set (device scope, per slug, no PII, registered in the §11 storage registry). No shared GET cache.
- **Validation:** none (no forms).

## 7. States and errors

| Screen | Loading | Empty | Error | Other |
|---|---|---|---|---|
| Pricing | skeleton cards | — | prices unavailable + Retry | — |
| Display | logo + "Loading orders" | "No orders preparing" / "No orders ready" per column | keeps last data + reconnecting indicator | board not found; sound blocked |
| Delivery tracker | skeleton | — | keeps last data + "Can't refresh" | not found; failed; expired link |
| Waitlist tracker | skeleton | — | keeps last data + "Can't refresh" | not found; ended |
| Maintenance | — | — | — | checking; recovered (redirecting) |

Offline (00-foundations §10): trackers and the board show "Offline — will update when you're back" and resume on `online`; marketing pages are static and work from cache.

| Code / status | Behaviour |
|---|---|
| socket ack `NOT_FOUND` | Board not found |
| socket ack other refusal / disconnect | Polling mode |
| 404 on tracker or queue | Not-found state |
| 429 / `RATE_LIMITED` | Back off to the next interval |
| 503 `{maintenance:true}` | PUB-FR-27 |

## 8. Non-functional requirements

- **Performance:** marketing pages prerendered (pricing SSR with the plans call); LCP ≤2.0 s on 4G mobile; JS for marketing pages limited to the header and the billing toggle.
- **Kiosk:** 12 h soak with no memory growth beyond 20 % and no leaked timers or socket listeners.
- **Accessibility:** WCAG 2.2 AA on marketing pages; trackers announce status changes; the board uses large, high-contrast text readable at 3 m.
- **Security/PII:** PUB-FR-03; the delivery response contains the customer address and driver phone, so nothing from it is cached in Cache Storage or logged.
- **i18n/currency/time:** English only; plan currency via `Intl` (INR with `en-IN` at launch, India-only launch decision 2026-10-06); board clock in the business timezone (default Asia/Kolkata) where a business exists.
- **SEO:** marketing pages indexable with titles and descriptions; token pages and the board `noindex`.

## 9. Edge cases

1. Order moves ready → preparing (staff mistake) → ready: removed from the hidden set on the first change, then treated as newly ready (chimes once).
2. Board loads with 30 orders already ready, 10 of them older than the ready window (default 5 min): those 10 are hidden immediately; no chime.
3. Socket connects but the join is refused (slug renamed): board polls; on 404 it shows "Board not found".
4. Many pings in one second (rush): one refetch.
5. Delivery assigned but the backend left name/phone empty (CUS-16): driver card hides empty fields.
6. Waitlist entry deleted by staff: next poll 404 → not-found state, polling stops.
7. `from=//evil.com` on maintenance: resolves to `/` or `/dashboard`.
8. Customer arrives at maintenance from checkout with a Razorpay payment pending: recovers to checkout, which resumes verification ([06](06-online-ordering-customer-accounts.md) ONL-FR-28).
9. Plans API returns a plan slug not in content: card shows API name and numbers with generic copy; unknown slug maps to FREE in the capability map.
10. `PUBLIC_SUPPORT_EMAIL` unset in a build: build-time env validation fails (00-foundations env schema).

## 10. Changes vs. today

| Today (cite) | Rebuild | Why |
|---|---|---|
| 8 public routes 307 to `/login` (`GLOBAL-APP-SHELL-MF-01`) | Explicit allowlist, §3 | GAPS-09 |
| Contact form fakes success (`CONTACT-MF-01`) | `mailto:` links; sales falls back to support | BE-07 decision; Q13 |
| Fallback prices hardcoded; `ai-assistant` missing (`PRICING-MF-02`) | API prices only; registry-driven modules | GAPS-38 |
| Integrations stale (`INTEGRATIONS-MF-02`) | Maintained config, shipped only | accuracy |
| "Hotel" and placeholder stats on landing (`PUBLIC-LANDING-MF-01`, `-02`) | `BUSINESS_TYPES`; sourced claims only | GAPS-48 |
| Board refetch through 30 s cache; hidden orders re-chime (`DISPLAY-SLUG-MF-02`, `-03`) | Uncached refetch; persistent hidden set | GAPS-15 |
| Join ack ignored (`DISPLAY-SLUG-MF-04`) | Ack-driven states | GAPS-33 |
| Delivery tracker manual refresh only (`DELIVERY-TRACK-TOKEN-MF-02`) | Uncached auto-poll, stops at terminal | GAPS-15 |
| Waitlist poll never stops, errors silent (`WAITLIST-TRACK-TOKEN-MF-02`) | Stops at terminal; error state | GAPS-15 |
| Maintenance probes `/api`, lands on `/dashboard` (`MAINTENANCE-MF-01`, `-02`) | `${API_BASE}/ping`; return to `from` | GAPS-11 |

## 11. Dependencies and open questions

**Backend dependencies**

| ID | Needed for | Status |
|---|---|---|
| BE-07 | Contact | decided: `mailto:`, no backend |
| BE-53 | `join:display` / `display:changed` | done |
| BE-55 | Maintenance guard exempts `/admin` | done (`8c9e52f`) |
| BE-14, CUS-16 | Delivery rows populated; token sent to the customer (PUB-FR-23) | queued |
| BE-45 | Order tracker links to the delivery tracker | queued ([06](06-online-ordering-customer-accounts.md)) |
| not in GAPS §3 | Business contact phone on the delivery tracking response (PUB-FR-24) | **not queued** |
| not in GAPS §3 | `GET /announcements/active` readable anonymously (PUB-FR-31) | verify |
| Q14 | Per-business display ready window (default 5 min) in settings and on `GET /display/:slug/queue` (PUB-FR-18) | decided (default), not queued |
| Q15 | Add-on module prices on `GET /subscription/plans` (PUB-FR-09) | decided (default), not queued |
| Q62 | Delivery tracking token expiry and an expired response (PUB-FR-32) | decided (default), not queued |

**Open questions:** none; all resolved (see [OPEN-QUESTIONS.md](OPEN-QUESTIONS.md)).

- Resolved: Q12 → blog hidden unless approved posts exist (decision 2026-10-06). PUB-FR-06.
- Resolved: Q13 → sales contact falls back to `PUBLIC_SUPPORT_EMAIL`; `PUBLIC_SALES_EMAIL` used only if set (decision 2026-10-06). PUB-FR-12.
- Resolved: Q14 → per-business ready window, default 5 minutes. PUB-FR-18.
- Resolved: Q15 → add-on prices from the plans API. PUB-FR-09.
- Also applied: Q62 delivery tokens expire (PUB-FR-32); SMS deferred (PUB-FR-07, -13); India-only launch (PUB-FR-08, -13, -20).

## 12. Release criteria

- [ ] Playwright, no cookies: every §3 route renders; no staff session request (PUB-FR-01).
- [ ] Pricing renders prices from a mocked plans API; with the API down, no amounts appear.
- [ ] CI: `packages/domain` feature registry matches `feature-registry.ts`; `BUSINESS_TYPES` check passes.
- [ ] Board e2e: ping → update < 2 s; socket killed → poll within 10 s; hidden order never returns across 3 refetches; initial load silent.
- [ ] Board 12 h soak on a kiosk device, no reload.
- [ ] Trackers stop polling at terminal states (network log); an expired delivery token shows the expired state with no PII.
- [ ] Build with no approved posts: no `/blog` route or link. Sales `mailto:` falls back to the support address when `PUBLIC_SALES_EMAIL` is unset.
- [ ] Maintenance: toggle on/off in staging → staff and storefront users return to their `from` path.
- [ ] Legal sign-off on privacy and terms recorded.
- [ ] a11y: axe clean on all routes; trackers announce status changes.
