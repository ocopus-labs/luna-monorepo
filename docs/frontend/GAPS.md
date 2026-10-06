# Frontend rebuild: cross-cutting gaps

One prioritised list of the problems that span pages, plus the launch-scope gaps, for the from-scratch rebuild (SvelteKit 2 + Svelte 5 runes, pnpm/Turborepo, shared `packages/domain`, `packages/contract`, `packages/validation`, `packages/client-core`, `packages/ui` on Bits UI, and the `apps/web` shell). The current app will not ship, so every row here is a rebuild requirement, not a fix.

Inputs: the five notes in [`_review/`](_review/), the `## Must fix in the rebuild` / `## Should add` tables in [`current/global/`](current/global/), the [README](README.md) "Rebuild requirements", and [`FIX-LOG.md`](../api-audit/FIX-LOG.md) (Decisions table and the "Found by the frontend docs (backend side)" queue row). Snapshot 2026-10-06, branch `fix/pre-launch-audit`.

**How to read IDs.** `X-MF-nn` / `X-SA-nn` are rows in `current/pages/**/page.md` or `current/global/*.md`. Review notes are cited as `ops #n` ([operations](_review/operations.md)), `cat X-nn` ([catalog-people-ai](_review/catalog-people-ai.md)), `set Xn` ([settings](_review/settings.md)), `acct #n` ([account-platform](_review/account-platform.md)), `pub #n` ([public-customer-global](_review/public-customer-global.md)). `DASHBOARD-*` IDs exist twice (account `dashboard/` and business `[slug]/dashboard/`), so they carry `(acct)` or `(biz)`.

## 1. Summary

### Row totals (script count over `current/**/*.md`, 967 rows, 119 page docs + 12 global docs)

| Table | P0 | P1 | P2 | Total |
|---|---|---|---|---|
| Must fix, pages | 83 | 398 | 158 | 639 |
| Must fix, global | 19 | 50 | 13 | 82 |
| Should add, pages | 23 | 87 | 117 | 227 |
| Should add, global | 5 | 12 | 2 | 19 |
| **All** | **130** | **547** | **290** | **967** |

Every one of the 119 page docs has at least one row. Seven IDs collide (`DASHBOARD-MF-01..05`, `DASHBOARD-SA-01..02`); rename one set when the PRDs cite them.

"Affected pages" counts below are page docs with at least one MF/SA row matching the gap's keyword set (scripted, so approximate, marked `~`). Exact counts are given where the members were listed by hand.

### The 10 problems that matter most

1. **Duplicate money writes**: no idempotency key on order create, online checkout, QR place, split payment or AI approval resume, and a new payment key per call (GAPS-23).
2. **Totals the server won't charge**: online/QR totals exclude tax and service charge, POS falls back to the subtotal, and POS sends random modifier ids (GAPS-24, GAPS-25).
3. **Staff and customer auth is broken**: 2FA users are locked out, password reset sends nothing, `returnTo` is an open redirect, and a customer 401 lands on the staff login (GAPS-01..04).
4. **Public routes bounce to `/login`**: display board, delivery and waitlist tracking, contact, blog, privacy, terms and integrations (GAPS-09).
5. **A failed or forbidden load looks like "no data"**, and two settings pages can save defaults over the real config (GAPS-13, GAPS-14).
6. **No shared capability map**: role, feature and plan gates disagree with the backend everywhere, so actions 403 (GAPS-35, GAPS-36, GAPS-38).
7. **Error codes are discarded**: 26 required, 5 handled, and `userFriendlyError` hides the server message (GAPS-19).
8. **Stale data**: a shared 30 s GET cache feeds pollers and post-save reads, and invalidation keys are no-ops. A paid subscription shows as cancelled (GAPS-15, GAPS-16).
9. **Data outlives the user**: logout leaves queued orders, priced menus and SW-cached authenticated API responses (PII included) for the next user (GAPS-06, GAPS-51, GAPS-55).
10. **Billing and admin changes bypass Dodo**: every plan change opens a new checkout (double billing), and admin cancel only edits the DB (GAPS-30).

## 2. Cross-cutting gaps

Columns: Owner = `domain` / `contract` / `validation` / `client-core` / `ui` (packages), `shell` (`apps/web` shell), `backend`.

### Auth & session

| ID | Pri | Problem today | Required rebuild behaviour (testable) | Owner | Affected pages | Sources |
|---|---|---|---|---|---|---|
| GAPS-01 | P0 | One global 401 handler, so a customer 401 sends the shopper to staff `/login` | Separate staff and customer API clients with their own 401 policy. Test: an expired customer session at checkout stays on `/order-online/:slug` and reopens customer sign-in | client-core, shell | 2: `ORDER-ONLINE-SLUG-CHECKOUT-MF-04`, `ORDER-ONLINE-SLUG-ACCOUNT-MF-01` | `GLOBAL-AUTH-AND-SESSION-MF-01`, `GLOBAL-API-CLIENT-MF-01`, `GLOBAL-APP-SHELL-MF-02`; pub #2 |
| GAPS-02 | P0 | `returnTo` unvalidated and fed into the Google `callbackURL` (open redirect); franchise/admin/dashboard guards drop it or its query | One `safeReturnTo()`: same-origin path starting with a single `/`, otherwise `/dashboard`. Every guard passes path and query. Test: `//evil.com` and `https://evil.com` resolve to `/dashboard` | client-core, shell | 4: `LOGIN-MF-02`, `CONTACT-MF-02`, `LOGIN-MF-03`, `BLOG-MF-01` | `GLOBAL-AUTH-AND-SESSION-MF-02`, `GLOBAL-APP-SHELL-MF-07`; pub #3 |
| GAPS-03 | P0 | Sign-in ignores `twoFactorRedirect` (2FA users can't sign in); enabling 2FA sends the empty change-password field | On `twoFactorRedirect`, show TOTP and backup-code steps (optional trust-device). The enable flow asks for the password itself. E2E: enable 2FA, sign out, sign in with TOTP | shell | 3: `LOGIN-MF-01`, `DASHBOARD-SECURITY-MF-01`, `-MF-02`, `-SA-01` | `GLOBAL-AUTH-AND-SESSION-MF-03`; pub #4 |
| GAPS-04 | P0 | Password reset is dead: no `/forget-password` route, no `sendResetPassword` | One working reset path (mechanism per BE-06). E2E: request, email, reset, sign in | shell, backend | 2: `FORGET-PASSWORD-MF-01`, `RESET-PASSWORD-MF-01` | pub #5; FIX-LOG queue |
| GAPS-05 | P0 | Impersonation banner reads an httpOnly cookie, so it never shows and can't be stopped; start/stop clear no caches | Banner driven by server impersonation state (BE-08) in every protected shell. Stop calls `POST /admin/impersonate/stop`, wipes every client cache, hard-redirects | shell, client-core, backend | 5: `ADMIN-USERS-MF-01`, `ADMIN-USERS-ID-MF-01`, `ADMIN-MF-01`, `DASHBOARD-MF-01`, `ADMIN-USERS-SA-01` | `GLOBAL-AUTH-AND-SESSION-MF-04`, `-MF-08`, `GLOBAL-BUSINESS-CONTEXT-SA-01`; acct #5 |
| GAPS-06 | P0 | Logout leaves IndexedDB (queued orders, priced menu), `sveltekit-data-cache`, per-user keys and stores; public-header logout only calls `signOut()` | One `signOutEverywhere()` used by every logout: clears the GET cache, every SW cache, IndexedDB (after warning about unsynced orders), per-user keys and in-memory stores. Test: user B on the same device sees nothing of user A | client-core | 2 (+every staff page): `BUSINESS-SETUP-MF-01`, `SETTINGS-NOTIFICATIONS-MF-02` | `GLOBAL-AUTH-AND-SESSION-MF-05`, `-MF-06`, `GLOBAL-CLIENT-STORAGE-MF-01`, `-MF-02`; pub #19 |
| GAPS-07 | P1 | API outage in `getSession` looks like "logged out"; `reason=session-expired` and banned state ignored; current session guessed as `sessions[0]` | Network/5xx shows a retry screen, not `/login`. Login explains expired and banned. Current session matched by server id | shell | 3: `LOGIN-MF-04`, `LOGIN-SA-02`, `DASHBOARD-SECURITY-MF-03` | `GLOBAL-APP-SHELL-MF-09`, `GLOBAL-AUTH-AND-SESSION-MF-07`, `-SA-01`, `-SA-02` |
| GAPS-08 | P0 | Customer phone OTP unusable (`googleOnly`, console SMS, new-phone and bind 500s); `PHONE_VERIFICATION_REQUIRED` read from `body.code` | Phone step reads `err.data.code`; ships only once BE-23 lands, otherwise checkout doesn't require it | client-core, backend | 2: `ORDER-ONLINE-SLUG-CHECKOUT-MF-05`, `ORDER-ONLINE-SLUG-MF-04` | `GLOBAL-ERRORS-MF-02`; pub #12 |

### Routing & access

| ID | Pri | Problem today | Required rebuild behaviour (testable) | Owner | Affected pages | Sources |
|---|---|---|---|---|---|---|
| GAPS-09 | P0 | Anonymous allowlist is 3 prefixes; 8 public routes 307 to `/login` | Per-route `public` flag. Test: every `(public)`, `(order)`, `order-online` and `/maintenance` route renders with no cookies and never calls the staff session | shell | 8: `DISPLAY-SLUG-MF-01`, `DELIVERY-TRACK-TOKEN-MF-01`, `WAITLIST-TRACK-TOKEN-MF-01`, `CONTACT-MF-02`, `BLOG-MF-01` | `GLOBAL-APP-SHELL-MF-01`, `GLOBAL-README-MF-01`; pub #1 |
| GAPS-10 | P1 | Context failure collapses suspended, deleted, 404 and network into one toast; `[business]` URL segment used as the type | Distinct suspended, deleted, no-access and retryable screens by code; redirect to canonical `/{business.type}/{slug}` | shell, contract | ~9: `SETTINGS-MF-04`, `DASHBOARD-BUSINESSES-MF-03`, `DASHBOARD-MF-04` | `GLOBAL-APP-SHELL-MF-04`, `-MF-05`, `GLOBAL-BUSINESS-CONTEXT-MF-02`, `-MF-03` |
| GAPS-11 | P1 | Maintenance probe uses relative `/api` (never recovers), always lands on `/dashboard`; `(auth)` layout contradicts hooks | Probe `${API_BASE}/ping` with backoff; return to the original URL; one maintenance rule | shell | 1: `MAINTENANCE-MF-01` | `GLOBAL-APP-SHELL-MF-06`, `-MF-08`; pub #14 |
| GAPS-12 | P1 | Suspended franchises listed with dead links; the slug lookup 403s even the founding owner | Status-aware franchise list; suspended state with reactivation for the founding owner (needs BE-33) | shell, backend | ~6: `FRANCHISE-FRANCHISESLUG-MF-01`, `FRANCHISE-MF-01`, `FRANCHISE-FRANCHISESLUG-SA-01`, `FRANCHISE-FRANCHISESLUG-TEAM-MF-02` | acct #10 |

### Data fetching & freshness

| ID | Pri | Problem today | Required rebuild behaviour (testable) | Owner | Affected pages | Sources |
|---|---|---|---|---|---|---|
| GAPS-13 | P0 | A load error, 403 or disabled feature renders as empty or zero; one failure in a `Promise.all` blanks the page; `error` computed but never shown | Settled per-call loads. Every section renders exactly one of loading, error (retry), forbidden, feature-disabled, read-only, empty, data. Test: a 403 on one call leaves the others rendered | client-core, ui | ~55: `TEAM-MF-02`, `MENU-ITEMS-MF-04`, `INVENTORY-PURCHASE-ORDERS-NEW-MF-01`, `DASHBOARD-REPORTS-GST-MF-02`, `BIZ-DASHBOARD-MF-04` | `GLOBAL-API-CLIENT-MF-05`, `GLOBAL-ERRORS-MF-03`; ops #2, cat X-01, set X2, acct #3 |
| GAPS-14 | P0 | After a failed load, settings forms show defaults that can be saved over the real config | A section whose load failed can't be submitted. Test: force the GET to 500, Save is disabled | client-core, ui | 2: `SETTINGS-ONLINE-ORDERING-MF-01`, `SETTINGS-PAYMENTS-MF-02` | set X2; acct #3 |
| GAPS-15 | P0 | Shared 30 s client GET cache (never invalidated) plus server `@HttpCacheTTL` serve pollers, socket refetches and post-save reads | No shared GET cache. Caching is opt-in per query with explicit keys; pollers and realtime refetches always hit the network; writes invalidate their keys; backend busts its cache on writes (BE-46). Test: poll result changes within one interval | client-core, backend | ~44: `DASHBOARD-SUBSCRIPTIONS-RESULT-MF-01`, `TABLES-WAITLIST-MF-01`, `ASSISTANT-MF-03`, `DISPLAY-SLUG-MF-02`, `WAITLIST-TRACK-TOKEN-MF-02` | `GLOBAL-API-CLIENT-MF-03`, `GLOBAL-REALTIME-MF-04`, `GLOBAL-README-MF-04`; FE §4; ops #6, cat X-04, set X7, acct #1, pub #6 |
| GAPS-16 | P0 | `invalidate('app:…')` keys nobody `depends()` on; `$state(data.x)` snapshots ignore reloads (reports export old numbers, expenses posted to the wrong day) | Every load declares its keys; every mutation names the keys it refreshes, including layout data; view state is derived from load data. Lint: no `$state(data.` | client-core, shell | ~37: `DASHBOARD-REPORTS-MF-01`, `EXPENSES-DAILY-MF-01`, `DELIVERY-ACTIVE-MF-02`, `CASH-DRAWER-MF-01`, `ADMIN-USERS-ID-MF-02` | `GLOBAL-API-CLIENT-MF-04`; ops #5, cat X-08, set X8, acct #2 |
| GAPS-17 | P1 | Search, filters, averages and totals computed over the loaded page or a 50/100-row cap | Server-side search, filter, pagination and aggregates (missing params in BE-48). Test: a match on page 2 is found | client-core, backend | ~16: `REVIEWS-MF-01`, `ORDERS-COMPLETED-MF-01`, `MENU-ITEMS-MF-07`, `INVENTORY-STOCK-MF-06` | cat X-05; ops #9 |
| GAPS-18 | P1 | No timeout, abort or retry; JSON `Content-Type` on every request; no multipart | Default timeout with `AbortSignal`; automatic retry only for GETs and keyed writes; FormData uploads | client-core | global only | `GLOBAL-API-CLIENT-MF-06`, `-MF-07` |

### Errors & codes

| ID | Pri | Problem today | Required rebuild behaviour (testable) | Owner | Affected pages | Sources |
|---|---|---|---|---|---|---|
| GAPS-19 | P0 | 26 required codes, 5 handled (plus 8 more the backend emits); `userFriendlyError` replaces server messages for 400/409/503 | Typed `ApiError {status, code, message, details}` and a code enum in `packages/contract`; a per-code handler map; otherwise the server message for 400/409, then status text. Test: every code in README "Rebuild requirements" and `errors.md` §2 has a handler | contract, client-core | ~68: `POS-NEW-ORDER-MF-08`, `ORDERS-ORDERID-MF-05`, `ORDERS-PENDING-APPROVAL-MF-04`, `TEAM-MF-05`, `COUPONS-MF-03` | `GLOBAL-ERRORS-MF-01`, `-SA-02`, `GLOBAL-API-CLIENT-SA-03`; ops #1, cat X-03, acct #4, pub #20 |
| GAPS-20 | P1 | Guard 403s carry no code (`BusinessAccessGuard`, `validateBusinessAccess`, `SubscriptionGuard`, API-key `@BusinessRoles`) | A codeless 403 is treated as "role required"; backend adds codes (BE-15, BE-31, BE-32) | client-core, backend | 12 (settings): `SETTINGS-API-KEYS-MF-02`, `SETTINGS-TAX-MF-03`, `ASSISTANT-MF-01` | set X1 |
| GAPS-21 | P1 | 429 / `RATE_LIMITED` / `OTP_RATE_LIMITED` show a generic sentence | Show when to retry; disable resubmit until then | client-core | ~15: `DELIVERY-ZONES-MF-02`, `POS-NEW-ORDER-MF-08` | `GLOBAL-ERRORS-MF-04` |
| GAPS-22 | P1 | One-way dialog `open` stays stuck after a failed action; destructive actions without confirmation; copy says "permanent" where the backend soft-deletes | Dialog state is two-way and resets on failure; every destructive action confirms; copy matches backend semantics (grace, restore) | ui | ~13: `ADMIN-USERS-ID-MF-04`, `EXPENSES-DAILY-MF-07`, `DASHBOARD-BUSINESSES-MF-02`, `DASHBOARD-SETTINGS-MF-03` | ops #12; acct #8 |

### Money paths & idempotency

| ID | Pri | Problem today | Required rebuild behaviour (testable) | Owner | Affected pages | Sources |
|---|---|---|---|---|---|---|
| GAPS-23 | P0 | No key on order create, online checkout, QR place or split payment; `createPayment` mints a key per call; offline replay re-sends without one; AI approval resume can run twice | One key per user attempt, stored with the attempt and reused on every retry (order, checkout, QR place, payment, split, queued offline order, approval resume). Backend dedupes (BE-01, BE-22). Test: a retried request after a timeout yields one row | client-core, contract, backend | 17: `POS-NEW-ORDER-MF-01`, `-MF-04`, `-MF-05`, `ORDERS-ORDERID-MF-03`, `ORDER-ONLINE-SLUG-CHECKOUT-MF-01`, `ASSISTANT-SESSIONID-MF-01` | `GLOBAL-OFFLINE-MF-01`, `-SA-01`, `GLOBAL-API-CLIENT-SA-01`; ops #7; pub #7; FIX-LOG queue |
| GAPS-24 | P0 | Online/QR totals are client subtotals without tax or service charge; POS shows `quote?.total ?? subtotal` and allows ordering; client tax maths exists | Every displayed total comes from a server quote (staff `POST …/orders/quote`; public quote BE-02). No placement while the quote is loading or failed. Delete `TaxCalculator`/`calculateOrderTotal` | client-core, backend | 9: `POS-NEW-ORDER-MF-03`, `ORDER-ONLINE-SLUG-CHECKOUT-MF-02`, `ORDER-SLUG-TABLENUMBER-MF-01`, `ORDER-SLUG-TABLENUMBER-CHECKOUT-MF-02`, `ORDER-ONLINE-SLUG-MF-02` | `GLOBAL-FORMATTING-MF-03`, `GLOBAL-API-CLIENT-SA-02`; README; FIX-LOG Decision 2026-10-06; pub #8 |
| GAPS-25 | P0 | POS sends `randomUUID()` option ids looked up by name; carts store client-priced lines; restored, saved and offline carts aren't re-resolved; reorder drops modifiers; option ids regenerate on menu edit | Cart lines hold only contract fields (item id, option ids, qty, notes, removals). Saved/restored/queued carts are re-resolved against the current menu and changed lines surfaced. Backend keeps ids stable (BE-04) and validates online/QR strictly (BE-03) | domain, contract, client-core, backend | ~16: `POS-NEW-ORDER-MF-02`, `POS-NEW-ORDER-MF-22`, `ORDER-ONLINE-SLUG-SA-01`, `ORDER-SLUG-TABLENUMBER-SA-01`, `MENU-MODIFIERS-MF-02` | `GLOBAL-CLIENT-STORAGE-SA-01`; cat X-11; pub #15; `prd/_inputs/order-item-contract.md` |
| GAPS-26 | P0 | Gateway "Close" while `delayed` runs the generic cancel; Escape closes during `confirming`; nothing warns about a missing gateway, missing webhook secret, or prepayment with no payment path; webhook URL fallback is wrong | Gateway state machine in client-core (creating, awaiting customer, confirming, delayed, settled, failed) with backoff and a "don't charge again" state; never re-request after capture. One "payments readiness" summary from `GET …/payment-credentials`, reused on online ordering, payment methods, gateways and credentials; enabling `online` or prepayment is blocked without a working path | client-core, ui | ~13: `POS-NEW-ORDER-MF-07`, `SETTINGS-PAYMENTS-CREDENTIALS-MF-01`, `SETTINGS-ONLINE-ORDERING-MF-02`, `SETTINGS-PAYMENTS-MF-01` | README; set X4 |
| GAPS-27 | P0 | "I've paid" never calls the self-report route (`createCustomerPayment` dead); staff can Add Payment next to an open self-report | QR flow posts `POST /public/order/track/:token/payment`; tracker shows "Awaiting confirmation"; staff confirm/reject pinned by `expectedUpdatedAt`; Add Payment hidden while a report is open | client-core, ui | 6: `ORDER-SLUG-TABLENUMBER-CHECKOUT-MF-01`, `ORDER-TRACK-TRACKINGTOKEN-MF-01`, `ORDERS-ORDERID-MF-04` | README; FIX-LOG C3; pub #11 |
| GAPS-28 | P0 | Payment and refund payloads drop captured fields (card ref, UTR, tip, refund reason and method); loyalty points deducted before the order exists | Request builders typed from `packages/contract`, round-trip tested; redemption bound to the order (applied at create, reversed on abandon) | contract, client-core | 2: `ORDERS-ORDERID-MF-01`, `-MF-02`, `POS-NEW-ORDER-MF-06` | ops |
| GAPS-29 | P0 | Revenue summed client-side over capped pages or from gross `pricing.total`; GST view/export omits credit notes and net liability; customer pages don't model refund states | Server aggregates only, refund-aware (gross, refunds, net), in the business timezone (BE-26). GST shows credit notes and net liability. Customer pages show `partial`, `partially_refunded`, `refunded`, `refundRequired`, cancelled-prepaid | client-core, backend | ~22: `DASHBOARD-REPORTS-GST-MF-01`, `SETTINGS-TAX-EXPORT-MF-02`, `DASHBOARD-REPORTS-MF-03`, `ORDERS-COMPLETED-MF-01`, `ORDER-TRACK-TRACKINGTOKEN-MF-03` | ops #9; pub #17; FIX-LOG Decisions 2026-10-05 (refunds, GST) |
| GAPS-30 | P0 | Every plan change opens a new Dodo checkout (double billing); move to free 400s; result page polls through the cache; admin cancel/change only edit the DB | User changes go through `POST /subscription/change-plan`; to free = `POST /subscription/cancel` with confirm and period-end date; only uncached `GET /subscription/me` confirms. Admin overrides labelled DB-only until BE-09 | client-core, shell, backend | ~15: `DASHBOARD-BILLING-MF-01`, `-MF-03`, `DASHBOARD-SUBSCRIPTIONS-RESULT-MF-01`, `ADMIN-SUBSCRIPTIONS-MF-01`, `ADMIN-WEBHOOKS-MF-01` | acct #7 |
| GAPS-31 | P0 | Store hours, delivery zones and delivery fee ignored by client and server; polygon axes swapped | Checkout blocks when closed or outside every zone; fee comes from the quote. Depends on BE-24 | client-core, backend | 4: `ORDER-ONLINE-SLUG-MF-01`, `ORDER-ONLINE-SLUG-CHECKOUT-MF-03`, `-MF-06` | pub #9, #10 |
| GAPS-32 | P0 | Service charge (taxable for every business) can't be set; nothing shows which tax rate is in effect | Service-charge field with "taxed after discount" help (BE-05); "rate in effect" (regime, else `settings.taxRate`) wherever a rate is shown | ui, backend | 4: `SETTINGS-SA-01`, `SETTINGS-TAX-SA-01`, `SETTINGS-TAX-MF-02`, `SETTINGS-ONLINE-ORDERING-SA-02` | set X5; FIX-LOG Decisions 2026-10-05/06 |

### Realtime

| ID | Pri | Problem today | Required rebuild behaviour (testable) | Owner | Affected pages | Sources |
|---|---|---|---|---|---|---|
| GAPS-33 | P0 | KDS `disconnectSocket()` kills the tab-wide socket; handlers leak; join acks (`UNAUTHENTICATED`, `FORBIDDEN`, `BUSINESS_SUSPENDED`…) ignored; rejoin per caller; ad-hoc `/waitlist` socket | Ref-counted socket manager per namespace: pages acquire/release rooms, the manager rejoins on every `connect` and surfaces ack codes. Test: leaving KDS keeps the plan-change listener alive | client-core | ~15: `KITCHEN-DISPLAY-ORDERS-MF-03`, `TABLES-WAITLIST-MF-03`, `DISPLAY-SLUG-MF-04`, `TABLES-LAYOUT-MF-01` | `GLOBAL-REALTIME-MF-01`, `-02`, `-03`, `-06`; FIX-LOG C1; ops #8; pub #21 |
| GAPS-34 | P1 | No polling fallback on disconnect or refused join; "Live" badges hard-coded; QR orders filtered out of pending approval | Uncached poll while disconnected or refused; live indicator from socket state; event filters on status, not channel | client-core, ui | ~17: `ORDERS-MF-01`, `ORDERS-PENDING-APPROVAL-MF-01`, `TABLES-WAITLIST-MF-01`, `DELIVERY-TRACK-TOKEN-MF-02` | `GLOBAL-REALTIME-MF-05`; ops #8 |

### Gating (roles, features, plans)

| ID | Pri | Problem today | Required rebuild behaviour (testable) | Owner | Affected pages | Sources |
|---|---|---|---|---|---|---|
| GAPS-35 | P0 | 77 role literals, invented `owner`, no `franchise_owner`; UI gates on `canModify` or nothing while the backend needs MANAGER+ or owner-only; two navs drift | One capability map in `packages/domain`, generated from `roles.constants.ts`, controller `@BusinessRoles`, `feature-registry.ts` and the tier map. Routes, both navs and actions call `can(action)`. CI test diffs the map against the backend | domain, shell, backend | ~63: `TEAM-MF-03`, `TABLES-LAYOUT-MF-06`, `ORDERS-ORDERID-MF-08`, `COUPONS-MF-04`, `MENU-CATEGORIES-MF-02` | `GLOBAL-PERMISSIONS-AND-FEATURES-MF-01`, `-MF-02`, `-MF-05`, `-MF-08`, `-SA-01`, `GLOBAL-APP-SHELL-MF-10`, `GLOBAL-README-SA-01`; ops #3, cat X-02, set X1, acct #9, pub #22 |
| GAPS-36 | P0 | Feature gates disagree: `/delivery`, loyalty, coupons, reviews missing from the route map; coupons/reviews nav-gated on `orders`; team/schedule on `team` not `scheduling`; empty `enabledFeatures` = all on (route) / all off (nav); `inventory` 403 empties the salon catalog | One slug per page in the capability map, enforced by route guard, nav and backend `@RequireBusinessFeature`; empty list = none enabled; `FEATURE_DISABLED` renders a state, never an empty list | domain, shell, backend | ~22: `MENU-ITEMS-MF-04`, `TEAM-SCHEDULE-MF-01`, `COUPONS-MF-06`, `REVIEWS-MF-03`, `DELIVERY-ZONES-MF-02` | `GLOBAL-APP-SHELL-MF-03`, `GLOBAL-PERMISSIONS-AND-FEATURES-MF-07`, `-SA-03`; ops #4, cat X-10, set X3 |
| GAPS-37 | P1 | Grace period only displayed; writes 403 with `FEATURE_GRACE_READONLY` elsewhere | Grace = read-only: writes disabled with an explanation and billing link on every gated page | shell, ui | ~18: `SETTINGS-FEATURES-MF-04`, `DELIVERY-ZONES-MF-02`, `ASSISTANT-SESSIONID-MF-03` | `GLOBAL-PERMISSIONS-AND-FEATURES-MF-06` |
| GAPS-38 | P0 | Plan check uses the caller's own plan (managers locked out of kitchen stations); API-keys page has no plan/role gate; plan logic is `free` vs anything; pricing catalogue omits `ai-assistant` | Plan resolved from the business owner's tier in the capability map (unknown slug = FREE); `PLAN_FEATURE_REQUIRED` renders an upgrade state; BE-15 | domain, backend | ~5: `SETTINGS-KITCHEN-STATIONS-MF-01`, `SETTINGS-API-KEYS-MF-03`, `PRICING-MF-02` | `GLOBAL-PERMISSIONS-AND-FEATURES-MF-04`, `-SA-01`; set X3 |
| GAPS-39 | P0 | Permission editor can't revoke role defaults; manager invite picker offers manager/accountant (`TEAM_ROLE_ESCALATION`); API-key `destructive` offered to managers; admin role picker offers `user` | Editor sends the remaining subset or `resetToRoleDefaults: true`, never `[]`; managers invite staff/viewer only; key scopes server-driven, `destructive` owners only | client-core, ui | 3: `TEAM-MF-01`, `TEAM-MF-04`, `SETTINGS-API-KEYS-MF-01`, `ADMIN-USERS-ID-MF-03` | `GLOBAL-PERMISSIONS-AND-FEATURES-MF-03`, `-SA-02`; README |
| GAPS-40 | P0 | UI shipped for flows the backend doesn't complete: campaign send stub, suppliers (no backend), contact form fake success, AI create-order tool, scheduled campaigns, unenforced admin settings, stripped preferences, push toggle | The capability map marks unbacked flows unavailable and the UI hides them; no fake success. Each is either built (BE table) or listed in §5 | domain, shell | ~9: `CUSTOMERS-CAMPAIGNS-MF-01`, `INVENTORY-SUPPLIERS-MF-01`, `CONTACT-MF-01`, `ADMIN-SETTINGS-MF-01`, `DASHBOARD-SETTINGS-MF-02` | cat X-13; acct #12 |

### Forms & validation

| ID | Pri | Problem today | Required rebuild behaviour (testable) | Owner | Affected pages | Sources |
|---|---|---|---|---|---|---|
| GAPS-41 | P0 | Edit skips checks create enforces (blank name, blank price saved as `null`); NaN and floats sent for integers and money | One schema per DTO in `packages/validation`, used for create and edit and kept in step with backend DTOs (BE tightening in BE-18); decimal-safe money | validation, backend | ~58: `MENU-ITEMS-MF-02`, `MENU-CATEGORIES-MF-03`, `DELIVERY-ZONES-MF-01`, `COUPONS-MF-07` | cat X-06 |
| GAPS-42 | P0 | Writes drop fields: item create loses combo/duration/staff/resource/tax/barcode (CAT-03); emptied optional fields can't be cleared | Request types generated from the contract; clearing sends `null`; round-trip test for every editable field | contract, backend | ~32: `MENU-ITEMS-MF-01`, `COUPONS-MF-01`, `MENU-ITEMS-SA-02` | cat; FIX-LOG queue |
| GAPS-43 | P0 | Multi-step writes aren't atomic: feature swap is disable-then-enable; campaign send double-sends | Atomic backend endpoint (BE-25, BE-20) or a compensating rollback in client-core | backend, client-core | 4: `SETTINGS-FEATURES-MF-01`, `CUSTOMERS-CAMPAIGNS-MF-03`, `POS-NEW-ORDER-MF-13` | set backend findings |
| GAPS-44 | P0 | Free-string enums: UK VAT never maps (`GB` vs `uk`), regime and currency accept any string, `nexusStates` has no input | Country, regime, currency and state lists from `packages/domain`; only listed ids sent; unknown stored value shown as an error (BE-40) | domain, backend | 4: `BUSINESS-SETUP-MF-02`, `SETTINGS-TAX-MF-01`, `SETTINGS-TAX-MF-04`, `FRANCHISE-SETUP-MF-02` | FIX-LOG queue |

### Formatting, i18n & currency/timezone

| ID | Pri | Problem today | Required rebuild behaviour (testable) | Owner | Affected pages | Sources |
|---|---|---|---|---|---|---|
| GAPS-45 | P1 | Hardcoded INR / `en-IN` / `$` / USD fallback, or no currency formatting | `Intl` formatter for any ISO code from business context, never USD fallback. Test with JPY, INR, EUR | client-core | ~16: `CASH-DRAWER-MF-03`, `DELIVERY-ZONES-MF-05`, `COUPONS-MF-09`, `DASHBOARD-REPORTS-GST-MF-04` | `GLOBAL-FORMATTING-MF-01`; ops #11, cat X-14 |
| GAPS-46 | P1 | Dates in browser zone or UTC (81 direct `toLocale*`); end dates exclude the chosen day; coupon dates shift a day | All formatting and range queries through business-timezone utilities; ranges are `[start, nextDayStart)` in the business zone | client-core | ~25: `ORDERS-HISTORY-MF-04`, `COUPONS-MF-02`, `TEAM-SCHEDULE-MF-05`, `TABLES-RESERVATIONS-MF-03` | `GLOBAL-FORMATTING-MF-02`; cat X-09; acct #14 |
| GAPS-47 | P1 | Money summed or charted across currencies | Per-currency buckets wherever totals span businesses | client-core | 2: `FRANCHISE-FRANCHISESLUG-MF-02`, `FRANCHISE-FRANCHISESLUG-ANALYTICS-MF-01` | acct #13 |
| GAPS-48 | P1 | Hardcoded catalogues drift (types incl. "Hotel", features, statuses, audit actions); invented `qr_order`, `owner`, `invited`; vertical copy says "menu" everywhere | `packages/domain` generated from backend constants with a CI diff; labels from `business-adapter` vocabulary | domain | ~23: `PUBLIC-LANDING-MF-01`, `DASHBOARD-BILLING-MF-05`, `MENU-CATEGORIES-MF-06` | `GLOBAL-DOMAIN-CONSTANTS-MF-01..04`; acct #11 |
| GAPS-49 | P2 | i18n vestigial (`t()` never called); KDS `AudioContext` never unlocked | English only at launch, switcher removed; sound unlocked on first gesture with a "sound blocked" state | shell | 1: `KITCHEN-DISPLAY-ORDERS` (sounds) | `GLOBAL-FORMATTING-MF-04`, `-MF-05`; pub #23 |

### Offline & storage

| ID | Pri | Problem today | Required rebuild behaviour (testable) | Owner | Affected pages | Sources |
|---|---|---|---|---|---|---|
| GAPS-50 | P0 | Offline queue: no key, rejected orders stay `pending` forever, a 401 redirects mid-replay, replay only while that business is open, re-pricing hidden | Queue in client-core keyed by user + business; states pending, syncing, failed (reason), synced; edit and discard; cross-tab lock; pause on 401; replay on start and focus for every accessible business; show the re-priced total | client-core | 2: `POS-NEW-ORDER-MF-05`, `-MF-09`, `-SA-01`, `KITCHEN-DISPLAY-ORDERS-MF-03` | `GLOBAL-OFFLINE-MF-01..06`, `-SA-01`, `-SA-02` |
| GAPS-51 | P0 | Storage keys not scoped by user (onboarding wizard resumes another account's business); pending payment in sessionStorage; business passed via sessionStorage; device prefs look account-level; `past-due` banner dismissed forever | Storage registry in client-core: each key declares scope (user, business, device) and cleanup; pending online orders recovered by server order id in any tab; critical banners return per billing event | client-core | 5: `BUSINESS-SETUP-MF-01`, `ORDER-ONLINE-SLUG-CHECKOUT-MF-09`, `POS-NEW-ORDER-MF-22`, `SETTINGS-NOTIFICATIONS-MF-01` | `GLOBAL-CLIENT-STORAGE-MF-01`, `-03`, `-04`, `-05`, `GLOBAL-BUSINESS-CONTEXT-MF-05` |

### Exports & URLs

| ID | Pri | Problem today | Required rebuild behaviour (testable) | Owner | Affected pages | Sources |
|---|---|---|---|---|---|---|
| GAPS-52 | P0 | Relative `/api/...` URLs (no `/v1`, wrong origin) for exports, accounting download, maintenance probe and the webhook URL fallback (`:5173`→`:3000`): all 404 in prod | One URL builder from `PUBLIC_API_BASE` / `PUBLIC_BACKEND_URL`; blob downloads go through the client so 401/503 apply. Lint bans string literals starting `/api/` | client-core | ~25: `CUSTOMERS-MF-01`, `INVENTORY-STOCK-MF-01`, `EXPENSES-MONTHLY-MF-01`, `SETTINGS-TAX-EXPORT-MF-01`, `SETTINGS-PAYMENTS-CREDENTIALS-MF-02` | `GLOBAL-API-CLIENT-MF-02`; FE-01..05; ops #10, cat X-07, set X6, acct #6 |
| GAPS-53 | P1 | Exports not role- or feature-gated, built client-side with wrong content; "Customer Insights" exports raw PII | Exports are server reports, gated through the capability map; PII exports limited to `CUSTOMER_PII_ROLES` | client-core, domain | ~23: `DASHBOARD-REPORTS-MF-05`, `DASHBOARD-REPORTS-GST-MF-05`, `SETTINGS-ACCOUNTING-MF-02` | ops #10, #13 |
| GAPS-54 | P1 | UPI/table QR images from a third-party service | QR codes generated locally | ui | 1: `SETTINGS-ONLINE-ORDERING-MF-04` | set X6 |

### PWA/platform

| ID | Pri | Problem today | Required rebuild behaviour (testable) | Owner | Affected pages | Sources |
|---|---|---|---|---|---|---|
| GAPS-55 | P0 | SW caches authenticated `/api/*` (30 min, NetworkFirst) and `__data.json` (1 h), including customer PII; can serve another user or tenant | NetworkOnly for `/api/**`, customer-auth and `__data.json`; explicit opt-in only for public reads; caches cleared on logout | shell | 2: `ORDER-ONLINE-SLUG-MF-06`, `ORDER-ONLINE-SLUG-ACCOUNT-MF-03` | `GLOBAL-PWA-AND-PLATFORM-MF-01`, `-02`; CUS-25; pub #18 |
| GAPS-56 | P1 | Storefront install opens `/dashboard`; env vars undocumented; `PUBLIC_AGENT_MOCK` serves fixtures in any build; install dismissal not kept | Separate storefront manifest/`start_url`; env schema validated at boot and documented; mock flag dev-only | shell | 1: `ASSISTANT-MF-06` | `GLOBAL-PWA-AND-PLATFORM-MF-03..05` |

### PII & security

| ID | Pri | Problem today | Required rebuild behaviour (testable) | Owner | Affected pages | Sources |
|---|---|---|---|---|---|---|
| GAPS-57 | P0 | Segment preview shows ciphertext; end-customer PII rendered with no rule against caching or persisting it | End-customer PII never written to client storage or SW caches; only decrypted server output shown (BE-19). Test: no phone/email in IndexedDB, localStorage or Cache Storage after a session | client-core, backend | ~7: `CUSTOMERS-SEGMENTS-MF-02`, `DASHBOARD-REPORTS-MF-05`, `TABLES-WAITLIST-MF-08` | ops #13; CLAUDE.md PII rule |
| GAPS-58 | P0 | Staff delete calls an unconfigured Better Auth `deleteUser`; storefront has no export/delete/cancel UI; no consent or unsubscribe for the encrypted `Customer` record | Staff: `DELETE /users/me` (202), pending banner with date, cancel, consent history/withdraw. Storefront: export, delete with 30-day grace, cancel. Campaigns only reach consented customers (BE-12, BE-20) | shell, backend | ~10: `DASHBOARD-SETTINGS-MF-01`, `DASHBOARD-SETTINGS-SA-01`, `ORDER-ONLINE-SLUG-ACCOUNT-SA-01..03`, `CUSTOMERS-CAMPAIGNS-MF-02` | `GLOBAL-DOMAIN-CONSTANTS-SA-01`; cat X-12; pub #16 |
| GAPS-59 | P1 | No disclosure that business and customer data go to third-party AI providers; no owner opt-out | Disclosure in the assistant and settings; opt-out once AI-11 lands | shell, backend | 1: `ASSISTANT-SA-01` | AI-11 |

**Rows by priority:** P0 39 · P1 19 · P2 1 · total 59.

## 3. Backend dependencies

Status: **queued** = in FIX-LOG (Phase 2 batch or the "Found by the frontend docs" row); **done** = landed (commit where FIX-LOG records one); **not queued** = found by the frontend notes, must be added to FIX-LOG; **needs decision** = a product/API choice is open.

| ID | Pri | Needed for | Change | Status |
|---|---|---|---|---|
| BE-01 | P0 | GAPS-23, GAPS-50; `POS-NEW-ORDER-SA-01`, `ORDER-ONLINE-SLUG-CHECKOUT-SA-01`, `ORDER-SLUG-TABLENUMBER-CHECKOUT-SA-02`, `GLOBAL-OFFLINE-SA-01` | Idempotency key on `CreateOrderDto`, `POST /order-online/:slug/checkout`, `POST /public/order/:slug/place`; server dedupe. Confirm `CreateSplitPaymentDto.idempotencyKey` matches the contract | queued |
| BE-02 | P0 | GAPS-24, GAPS-31; `ORDER-ONLINE-SLUG-CHECKOUT-SA-02`, `ORDER-SLUG-TABLENUMBER-SA-02` | Throttled public quote for online and QR reusing `priceOrder` (tax, service charge, coupon, delivery fee) | queued |
| BE-03 | P0 | GAPS-25; `ORDER-SLUG-TABLENUMBER-SA-01` | Strict option-id validation in `online-order.service.ts:96` and `customer-order.service.ts:68` (CUS-17) | queued |
| BE-04 | P0 | GAPS-25; `MENU-MODIFIERS-MF-02` | Keep modifier option ids stable on update (`menu.service.ts:1109-1112`) | queued |
| BE-05 | P0 | GAPS-32; `SETTINGS-SA-01`, `SETTINGS-TAX-SA-01` | `serviceCharge` (percent 0–100 or fixed) in the business settings DTO | queued |
| BE-06 | P0 | GAPS-04; `FORGET-PASSWORD-MF-01` | Wire Better Auth `sendResetPassword`, or adopt the email-OTP reset | queued; **needs decision** (mechanism) |
| BE-07 | P0 | GAPS-40; `CONTACT-MF-01`, `CONTACT-SA-01` | Anonymous, throttled contact/lead endpoint, or a `mailto:` | **needs decision** |
| BE-08 | P0 | GAPS-05; `ADMIN-USERS-SA-01` | Impersonation status (from `ImpersonationSession`) on the session or business context | queued |
| BE-09 | P0 | GAPS-30; `ADMIN-SUBSCRIPTIONS-MF-01` | Admin cancel and change-plan call Dodo | queued |
| BE-10 | P0 | GAPS-30; `ADMIN-WEBHOOKS-MF-01` | Manual webhook retry re-runs the handler and stays in auto-retry | queued |
| BE-11 | P0 | `ADMIN-BUSINESSES-ID-MF-01` | Admin business edit merges `address`/`contact` | queued |
| BE-12 | P0 | GAPS-58; `DASHBOARD-SETTINGS-SA-01`, `DASHBOARD-SA-01`, `ORDER-ONLINE-SLUG-ACCOUNT-SA-03` | Expose `deletionRequestedAt` (staff and customer profile, CUS-20/21); fix the 202 copy; owned-business rule | queued; **needs decision** (owned-business rule) |
| BE-13 | P0 | `FRANCHISE-FRANCHISESLUG-LOCATIONS-MF-01` | Franchise push-menu must not write the template key into item categories | queued |
| BE-14 | P0 | `DELIVERY-ACTIVE-MF-01` | `POST /delivery/assign` updates the pending row instead of creating a second | queued |
| BE-15 | P0 | GAPS-20, GAPS-38; `SETTINGS-KITCHEN-STATIONS-MF-01` | `SubscriptionGuard` resolves the business owner's plan and returns `PLAN_FEATURE_REQUIRED` | queued |
| BE-16 | P0 | `CUSTOMERS-SEGMENTS-MF-01`, `CUSTOMERS-CAMPAIGNS-MF-04` | Segments list route shadowed by `customers/:customerId` (FE-10/CAT-14) | queued |
| BE-17 | P0 | `MENU-ITEMS-MF-03` | `items/bulk-price` shadowed by `items/:itemId` (FE-09) | queued |
| BE-18 | P0 | GAPS-41, GAPS-42; `MENU-ITEMS-MF-01`, `-MF-02`, `APPOINTMENTS-RESOURCES-SA-01` | `createItem` keeps combo/duration/staff/resource/tax/barcode (CAT-03); validate `requiresResource`/`eligibleResourceIds`; `@IsNotEmpty` on update DTOs | queued |
| BE-19 | P0 | GAPS-57; `CUSTOMERS-SEGMENTS-MF-02` | Segment preview decrypts (CAT-27) | queued |
| BE-20 | P0 | GAPS-40, GAPS-43, GAPS-58; `CUSTOMERS-CAMPAIGNS-MF-01..03`, `-SA-01`, `CUSTOMERS-SA-01` | Real dispatch, atomic send with unique recipients, `Customer` consent field, unsubscribe route (CAT-11/12) | queued; **needs decision** (launch scope) |
| BE-21 | P0 | GAPS-40; `INVENTORY-SUPPLIERS-MF-01`, `INVENTORY-PURCHASE-ORDERS-NEW-MF-01` | Suppliers controller and model (FE-06) | queued; **needs decision** (build vs free-text supplier at launch) |
| BE-22 | P0 | GAPS-23, GAPS-59; `ASSISTANT-SESSIONID-MF-01`, `-SA-01`, `ASSISTANT-SA-01` | Approval resume idempotent (AI-06); fix `create-order` tool (AI-20); provider opt-out (AI-11) | queued (AI batch) |
| BE-23 | P0 | GAPS-08; `ORDER-ONLINE-SLUG-CHECKOUT-MF-05` | Customer phone OTP: SMS provider, new-phone and bind 500s (CUS-06/07/08) | queued |
| BE-24 | P0 | GAPS-31; `ORDER-ONLINE-SLUG-MF-01`, `ORDER-ONLINE-SLUG-CHECKOUT-MF-03` | Enforce store hours, charge delivery fee, zone check with correct axes (CUS-14/15) | queued |
| BE-25 | P0 | GAPS-43; `SETTINGS-FEATURES-MF-01` | Atomic feature-swap endpoint | not queued |
| BE-26 | P1 | GAPS-29; `DASHBOARD-REPORTS-MF-03`, `ORDERS-COMPLETED-MF-01` | `/analytics/sales`, `/analytics/report` and report builder use `sumNetRevenue` | queued |
| BE-27 | P1 | `DASHBOARD-REPORTS-BUILDER-MF-03` | Report builder applies `paymentMethod`; inclusive `endDate` | not queued |
| BE-28 | P1 | GAPS-35; `POS-NEW-ORDER-MF-10`, `-SA-02`, `-SA-03`, `ORDERS-ORDERID-MF-08` | STAFF-readable enabled gateways + public keys, and loyalty settings | not queued; **needs decision** (new endpoint vs masked widening) |
| BE-29 | P1 | `ORDERS-PENDING-APPROVAL-MF-02` | One role policy for approving QR orders (`PATCH …/status` STAFF+ vs `/accept`,`/reject` MANAGER+) | **needs decision** |
| BE-30 | P1 | `DASHBOARD-REPORTS-GST-MF-05`, `-MF-02` | `GET /tax/export` (and `/tax/settings` read) allow ACCOUNTANT | not queued |
| BE-31 | P1 | GAPS-20; `SETTINGS-API-KEYS-MF-02` | Make `API_KEY_ROLE_REQUIRED` reachable (drop `@BusinessRoles` or add the code in the guard) | queued |
| BE-32 | P1 | GAPS-20 | Codes on `BusinessAccessGuard` / `validateBusinessAccess` role 403s | not queued |
| BE-33 | P1 | GAPS-12; `FRANCHISE-FRANCHISESLUG-SA-01` | Slug lookup lets the founding owner read a suspended franchise and returns `FRANCHISE_INACTIVE` (M1 regression) | queued |
| BE-34 | P1 | GAPS-35; `DASHBOARD-BUSINESSES-MF-01` | Caller's role per business in `GET /business` | not queued |
| BE-35 | P1 | GAPS-35; `GLOBAL-BUSINESS-CONTEXT-MF-01`, `-SA-01` | Context returns effective permissions and `franchiseAccess` | not queued |
| BE-36 | P1 | GAPS-40; `DASHBOARD-SETTINGS-MF-02` | Preferences DTO stores language, timezone, date format | fixed (account-area batch) |
| BE-37 | P1 | GAPS-39; `ADMIN-USERS-ID-MF-03` | Admin role endpoint accepts platform role `user` | queued |
| BE-38 | P1 | GAPS-40; `ADMIN-SETTINGS-MF-01` | Enforce or drop the 6 unenforced platform settings | **needs decision** |
| BE-39 | P1 | GAPS-02 (acct `dashboard/billing`) | Allowlist `CreateCheckoutDto.returnUrl` to frontend origins | fixed (account-area batch) |
| BE-40 | P1 | GAPS-44; `SETTINGS-TAX-MF-04` | Validate tax regime and currency against known ids | fixed (account-area batch) |
| BE-41 | P1 | `SETTINGS-ACCOUNTING-MF-02` | Serve accounting exports already `downloaded` (`accounting.service.ts:166`) | not queued |
| BE-42 | P1 | `TEAM-COMMISSIONS-MF-03` | Reverse commission on refund/cancel (SCH-08) | queued |
| BE-43 | P1 | `MENU-MODIFIERS-SA-01`, `MENU-ITEMS-SA-04` | Item ↔ modifier-group link (CAT-32) | queued |
| BE-44 | P1 | GAPS-29; `ORDER-TRACK-TRACKINGTOKEN-SA-02` | Refund automation on reject of prepaid orders (CUS-13) | queued |
| BE-45 | P1 | `DELIVERY-TRACK-TOKEN-SA-01` | Order tracking response includes the delivery token (CUS-16) | queued |
| BE-46 | P1 | GAPS-15 | Bust `@HttpCacheTTL` entries on writes | not queued |
| BE-47 | P1 | GAPS-17; `INVENTORY-STOCK-SA-06`, `POS-TRANSACTIONS-SA-05`, `ORDERS-HISTORY-SA-01` | Search params: inventory name/SKU, transactions text, order `paymentStatus` | not queued |
| BE-48 | P1 | `EXPENSES-DAILY-SA-01`, `TEAM-SCHEDULE-SA-01`, `TEAM-SA-03`, `CASH-DRAWER-SA-01` | Recurring-expense filter; shift/template edit-delete; pending-invitations list; cash-drawer pay-in/payout REST route | not queued |
| BE-49 | P2 | `FRANCHISE-FRANCHISESLUG-ANALYTICS-SA-01` | Real `analytics/compare` (today an alias) | **needs decision** (or two client calls) |
| BE-50 | P2 | `DELIVERY-ZONES-SA-01`, `DELIVERY-DRIVERS-SA-01` | Zone `isActive` in DTO, zone and driver delete | not queued |
| BE-51 | P0 | GAPS-24, GAPS-25 | Staff quote endpoint, strict POS modifier contract, quote throttle, revenue join | done (`391c1fd`) |
| BE-52 | P0 | GAPS-26, GAPS-27, GAPS-29 | Gateway settlement, refunds, self-report confirm/reject, order balance rules (C2, C3, payments batch) | done (`f8599ec`) |
| BE-53 | P0 | GAPS-33, GAPS-09 | Authenticated sockets, `join:display` → `display:changed` (C1); customer routes `@AllowAnonymous` (C4) | done (commit not recorded) |
| BE-54 | P1 | GAPS-10, GAPS-19, GAPS-39 | `BUSINESS_SUSPENDED`/`DELETED`, `TEAM_*`, `resetToRoleDefaults`, ban routes (FE-07), grace read-only (access batch) | done (commit not recorded) |
| BE-55 | P1 | GAPS-11 | Maintenance guard exempts `/api/v1/admin` (IDT-29) | done (`8c9e52f`) |

**BE rows by status:** queued 34 (4 of them also need a decision: BE-06, BE-12, BE-20, BE-21) · not queued 12 (BE-28 also needs a decision) · needs decision only 4 (BE-07, BE-29, BE-38, BE-49) · done 5. Total 55.

### Needs decision

- **BE-07 Contact form:** anonymous lead endpoint, or `mailto:` (FIX-LOG queue row).
- **BE-06 Password reset:** Better Auth `sendResetPassword` link, or the existing email-OTP reset.
- **BE-12 Account deletion:** what happens when the user still owns businesses (block, transfer, or cascade).
- **BE-20 Campaigns:** finish dispatch + consent + unsubscribe before launch, or ship without Send.
- **BE-21 Suppliers:** build the supplier backend, or launch purchase orders with a free-text supplier.
- **BE-28 Staff payment/loyalty reads:** new STAFF-safe endpoint, or widen existing reads with masked output.
- **BE-29 QR order approval:** one role policy (STAFF+ via status, or MANAGER+ via accept/reject).
- **BE-38 Platform settings:** enforce the 6 unenforced switches, or remove them.
- **BE-49 Franchise comparison:** real `analytics/compare`, or two client `/analytics` calls.
- **Menu feature gate (cat X-10):** whether menu routes get `@RequireBusinessFeature('menu'|'services')`.

## 4. Dead code not to port

Generate the API client from `packages/contract`; don't carry these over. Where an endpoint is still wanted, the owning SA row says so; the function itself is not ported.

| Module | Dead functions (no caller in `frontend/src`) | Still wanted by |
|---|---|---|
| `order.ts` | `addItemsToOrder`, `updateItemQuantity`, `removeItemFromOrder`, `cancelItem`, `applyDiscount`, `transferOrder`, `mergeOrders`, `splitOrder`, `deleteOrder`, `getOrderByNumber`, `getOrdersByTable` | `ORDERS-ORDERID-SA-01`, `-SA-02`, `-SA-04`, `ORDERS-SA-01`, `ORDERS-PENDING-SA-01`; `deleteOrder` none (use cancel) |
| `payment.ts` | `getRefunds`, `deletePayment` | `ORDERS-ORDERID-SA-05`, `-SA-06` |
| `table.ts` | `getTableById`, `getTableByNumber`, `addMaintenanceLog`; helpers `cacheTables`/`getCachedTables` | `TABLES-LAYOUT-SA-02`, `-SA-03` |
| `qr.ts` | `getTableQr` | `TABLES-LAYOUT-SA-01` |
| `analytics.ts` / `dashboard.ts` | `getStaffPerformance`, `getDailyAnalytics`, `generateDailyAnalytics`, `getPeakHours` | `DASHBOARD-ANALYTICS-SA-02`, `DASHBOARD-REPORTS-SA-01`, `BIZ-DASHBOARD-SA-01` |
| `cash-drawer.ts` | `getDrawerSession` | `CASH-DRAWER-SA-03` |
| `reviews.ts` | `getItemReviews` | storefront (`REVIEWS-SA-01`) |
| `menu.ts` | `publishMenu`, `getCategoryById`, `getItemById`, `bulkUpdateAvailability`, `getModifierGroupById`, `getPOSLayout`, `reorderCategories` | menu SA rows |
| `inventory.ts` | `getLowStockItems`, `getExpiringItems`, `getInventoryItemById`, `getInventoryItemBySku`, `getStockTransactions`, `lookupInventoryByBarcode`, `scanReceiveInventory`, `getSupplierById` + the 5 supplier functions with no backend (FE-06) | inventory SA rows; suppliers per BE-21 |
| `purchase-order.ts` | `getAutoReorderRules`, `upsertAutoReorderRule` | inventory SA rows |
| `expense.ts` | `getExpenseCategoryById`, `updateExpenseCategory`, `getPendingExpenses`, `getExpenseById`, `markExpenseAsPaid` | expenses SA rows |
| `customer.ts`, `segment.ts`, `campaign.ts` | `getCustomerById`, `getSegmentById`, `getCampaignById` | `CUSTOMERS-CAMPAIGNS-SA-02` |
| `loyalty.ts` | `processReferral` | none |
| `team.ts`, `schedule.ts`, `appointment.ts` | `getTeamMemberById`, `addExistingUser`, `updateTeamMember`, `bulkCreateShifts`, `getShiftConflicts`, `getOvertimeReport`, `getAppointment` | team/schedule SA rows (`PATCH /team/:id`) |
| `admin.ts` | `getAdminPlanDetail`, `getAdminSystemHealth`, `getAdminRevenueBreakdown` | `ADMIN-MONITORING-SA-01`, `ADMIN-ANALYTICS-SA-01` |
| `franchise.ts` | `getFranchiseById`, `deleteFranchise`, `updateFranchiseSettings` | `FRANCHISE-FRANCHISESLUG-SETTINGS-SA-02`, `-SA-03` |
| `business.ts` | `getBusinessTypes`, `getBusinessById` | none (use `packages/domain`) |
| `subscription.ts` | `cancelSubscription` | `DASHBOARD-BILLING-SA-02` |
| `notification.ts` | `registerDeviceToken`, `removeDeviceToken` (wrong URL, FE-08), `getNotificationHistory` | `SETTINGS-NOTIFICATIONS-SA-01`, `GLOBAL-ERRORS-SA-01` |
| `customer-order.ts` | `createCustomerPayment` | GAPS-27 (wire the route) |

Dead constants, helpers and config:

| Item | Location | Note |
|---|---|---|
| `USER_ROLES`, `ORDER_TYPES`, `ORDER_TYPE_LABELS`, `ORDER_STATUSES`, `ORDER_STATUS_LABELS`, `PAYMENT_STATUSES`, `PRIORITY_LEVELS`, `BUSINESS_STATUSES`, `TEAM_STATUSES` | `lib/constants/domain.ts` | Dead and stale; invented `qr_order`, `invited`; replaced by `packages/domain` |
| `SidebarRole` `owner` | `lib/constants/sidebar-data.ts:34` | Role doesn't exist on the backend |
| Prisma UPPERCASE enums | `schema.prisma:1388+` | Unused by any column; don't generate from them |
| `TaxCalculator`, `calculateOrderTotal` | `i18n.ts:386-425,629-651` | Client tax maths, banned by GAPS-24 |
| `CurrencyFormatter`, `NumberFormatter`, `DateTimeFormatter`, `MeasurementConverter`, `InternationalizationUtils`, `formatPrice`, `formatDate(date, region)` | `lib/utils/i18n.ts` / `formatting.ts` | Mostly unused helpers |
| en/hi catalogues, `project.inlang/settings.json`, locale switcher | `lib/i18n`, repo root | `t()` never called; `messages/` missing |
| Storage keys `business-setup-progress`, `tables-cache` | `client-storage.md` §2 | Never written / never read |
| `agent.mock.ts` behind `PUBLIC_AGENT_MOCK` | `lib/api/agent.mock.ts` | Dev-only if kept (`ASSISTANT-MF-06`) |

## 5. Out of scope (planned but unbuilt)

> **Updated 2026-10-06 (product decisions):** campaign dispatch/consent/unsubscribe and supplier CRUD are now **in launch scope** (see FIX-LOG Decisions, BE-20/BE-21). Ignore them in the list below.

PRDs must not pull these in unless the backend lands them first. "Hide" means no UI at launch.

| Feature | Why out | Source |
|---|---|---|
| Campaign dispatch and scheduled sends | Send is a stub; no scheduler executor | `CUSTOMERS-CAMPAIGNS-MF-01`, `-MF-05`; BE-20 decision |
| Supplier CRUD, supplier PO history, migrating free-text `supplierId` | No controller or model | `INVENTORY-SUPPLIERS-SA-01..03`; BE-21 decision |
| AI assistant order creation | Tool always fails | AI-20, `ASSISTANT-SESSIONID-SA-01` |
| Push notifications and in-app notification centre | No device-token registration, no SW push handler | `DASHBOARD-NOTIFICATIONS-MF-02`, `SETTINGS-NOTIFICATIONS-SA-01`, `GLOBAL-ERRORS-SA-01` |
| Translations (hi and others) | i18n vestigial | `GLOBAL-FORMATTING-MF-04` |
| Anonymous realtime for order, delivery and waitlist trackers | Only `join:display` is anonymous; trackers poll | `GLOBAL-REALTIME-SA-01` |
| Realtime appointment diary | No appointment socket events | `APPOINTMENTS-SA-05` |
| Platform admin switches other than maintenance | Enforced nowhere | `ADMIN-SETTINGS-MF-01`; BE-38 |
| Account language/timezone/date-format preferences | Stripped by the DTO until BE-36 | `DASHBOARD-SETTINGS-MF-02` |
| Blog posts, integrations directory, landing testimonials/stats | Placeholder content | `BLOG-MF-02`, `INTEGRATIONS-MF-02`, `PUBLIC-LANDING-MF-02` |
| Period-over-period franchise comparison | `compare` is an alias | `FRANCHISE-FRANCHISESLUG-ANALYTICS-SA-01`; BE-49 |
| P2 Should-add rows that need new backend work: segment/report/promotion edit, review moderation, zone/driver delete, leave-type list, supplier history, KDS "completed since", audit-trail filters, menu conflict detection, payroll CSV, campaign draft edit | Post-launch | `CUSTOMERS-SEGMENTS-SA-01`, `DASHBOARD-REPORTS-BUILDER-SA-02`, `SETTINGS-LOYALTY-SA-02`, `REVIEWS-SA-02`, `DELIVERY-ZONES-SA-01`, `TEAM-SCHEDULE-SA-05`, `KITCHEN-DISPLAY-STATUS-SA-01`, `FRANCHISE-FRANCHISESLUG-AUDIT-TRAIL-SA-01`, `MENU-CATEGORIES-SA-03`, `TEAM-COMMISSIONS-SA-02`, `CUSTOMERS-CAMPAIGNS-SA-02` |

## Decisions resolved (2026-10-06)

Recorded in `docs/api-audit/FIX-LOG.md` → Decisions.

| BE | Decision |
|---|---|
| BE-06 Password reset | Email-OTP reset (Better Auth emailOTP plugin). |
| BE-07 Contact form | `mailto:` at launch. |
| BE-12 Account deletion | Blocked while the user owns any active business; transfer or delete it first. |
| BE-20 Campaigns | **Built before launch:** real dispatch, consent, unsubscribe, idempotent send. Needs an SMS provider (pending). |
| BE-21 Suppliers | **Built before launch:** Supplier model and CRUD; purchase orders reference suppliers. |
| BE-28 Staff payment/loyalty reads | Widen existing reads for STAFF with masked output. |
| BE-29 QR order approval | One MANAGER+ policy for accept, reject and approve. |
| BE-38 Platform admin settings | Remove the 6 no-op switches unless trivially enforceable. |
| BE-49 Franchise comparison | Two client `/analytics` calls. |
| Menu feature gate | `@RequireBusinessFeature` on menu routes, like other modules. |
