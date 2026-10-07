# Backend API Audit — pre-launch

> **Note (2026-10-07):** the business VIEWER role referenced throughout this audit was removed (see FIX-LOG Decisions). Findings citing VIEWER are historical.

Purpose: one place that lists every backend endpoint, groups them into the flows they actually serve, and records what we found when we went looking for loops, extreme edge cases, caching hazards, and incomplete flows.

Snapshot: branch `feat/customer-auth` @ `b028f64`, 2026-10-05. Base path `/api/v1` (except `/webhook/*`, and Better Auth at `/api/auth` + the customer auth instance, which bypass Nest).

## Files

| File | What it is |
|---|---|
| [01-ENDPOINT-INVENTORY.md](01-ENDPOINT-INVENTORY.md) | **Generated.** Every HTTP route (500 across 59 controllers, incl. never-mounted ones flagged) with handler, access decorators, feature gate, cache TTL, throttle, and source line. |
| [routes.json](routes.json) | Same inventory, machine-readable. |
| [extract-routes.js](extract-routes.js) | Regenerates the two above. Run from the API app: `cd apps/api && node ../../docs/api-audit/extract-routes.js`. Rerun before launch so the inventory matches what ships. |
| [flows/02-orders-payments.md](flows/02-orders-payments.md) | POS orders, KOT/kitchen, tables, QR, payments (Stripe/Razorpay), coupons, tax/e-invoice, receipts, cash drawer. |
| [flows/03-online-ordering-customers.md](flows/03-online-ordering-customers.md) | Storefront, customer OTP auth, online orders, delivery + tracking, loyalty, reviews, order notifications. |
| [flows/04-identity-tenancy-platform.md](flows/04-identity-tenancy-platform.md) | Staff auth, businesses, onboarding, team, franchise, subscriptions + Dodo webhook, super-admin, announcements. |
| [flows/05-catalog-backoffice.md](flows/05-catalog-backoffice.md) | Menu, inventory, purchase orders, expenses, accounting exports, analytics/reports/predictions, CRM/segments/campaigns. |
| [flows/06-scheduling.md](flows/06-scheduling.md) | Appointments, resources, commissions, shifts/leave, reservations, waitlist. |
| [flows/07-ai-agent-mcp.md](flows/07-ai-agent-mcp.md) | In-app AI agent, AI provider admin, MCP server + API keys. |
| [flows/08-cross-cutting-infra.md](flows/08-cross-cutting-infra.md) | Request lifecycle, guards, caching map, crons/queues/outbox/sockets, throttling, CORS/cookies, error handling. |
| [FIX-LOG.md](FIX-LOG.md) | Status of every fix, by phase and batch, plus product decisions. |
| [PRE-DEPLOY-CHECKS.md](PRE-DEPLOY-CHECKS.md) | Migrations, env vars, data checks and ops steps to run before deploying the fixes. |
| [09-frontend-contract.md](09-frontend-contract.md) | Frontend API client vs backend routes: broken calls, routes with no UI, shape mismatches. |

## How to read the inventory "Access" column

Guards run in this order on every Nest route: Throttler → `AuthGuard` → `RolesGuard` → `BusinessAccessGuard` → `FeatureAccessGuard`, then the global `HttpCacheInterceptor`.

| Access shows | Meaning |
|---|---|
| `PUBLIC` | `@AllowAnonymous()` — no session needed. |
| `optional-auth` | Session used if present. |
| `platform: [SUPER_ADMIN]` | `@Roles` — platform-level role on the user. |
| `roles: …` | `@BusinessRoles` — membership role in *this* business must be listed. |
| `any member` | `@BusinessRoles()` with no args. |
| `_auth only_` | No access decorator. Any signed-in user. If the path has `:businessId`, the membership check still runs and **any active role passes, including VIEWER**. If the path uses some other param (e.g. `/business/:id`), the guard does **not** check membership — the service has to. |
| `feature: '…'` | `@RequireBusinessFeature` — 403 `FEATURE_DISABLED` if the business hasn't enabled it. |
| `cache Ns` | `@HttpCacheTTL` — response cached server-side, keyed by URL only. See the caching section below. |

## Platform facts every section relies on

These were verified in code before the domain reviews started; the sections cite them rather than re-deriving them.

1. **Membership is only checked for `:businessId` routes.** `business-access.guard.ts` reads `request.params.businessId`; when it's absent the guard passes through.
2. **Membership and features are cached for 5 minutes** (`biz-access:v2:{userId}:{businessId}`, `biz-features:{businessId}`). Whether removal or role change invalidates the membership key is covered in section 04.
3. **The HTTP response cache keys on URL alone.** `http-cache.interceptor.ts` builds `http:${originalUrl}`: no user, no role, GET only, and nothing invalidates it on writes.
   - It runs *after* the guards, so a user from another business can't read a cached entry.
   - Within one business, a response that varies by caller's role or identity is served to the next member with the same URL.
   - Edits stay invisible until the TTL runs out.
   - It sends `Cache-Control: public` on authenticated responses, so browsers, the PWA and any shared proxy may store them.
   - Redis is never actually used for it (see INF-03), so each instance holds its own unbounded in-memory copy.
4. **Background work runs outside request scope.** There are 13 crons, 8 BullMQ processors, a 5-second outbox poller, 5 event listeners, and 2 Socket.IO gateways. `TenantContextMiddleware` only seeds tenant scope for `business/:businessId` HTTP routes.

## Findings summary

Severity: **Critical** = data leak, money loss or broken core flow at launch. **High** = likely to hit real users in week one. **Medium** = edge case with real impact. **Low** = hygiene.

| Section | Prefix | Crit | High | Med | Low | Total |
|---|---|---|---|---|---|---|
| 02 Orders & payments | ORD | 3 | 15 | 13 | 10 | 41 |
| 03 Online ordering & customers | CUS | 3 | 10 | 12 | 12 (+1 info) | 38 |
| 04 Identity, tenancy, platform | IDT | 1 | 13 | 18 | 12 | 44 |
| 05 Catalog & back office | CAT | 2 | 11 | 17 | 10 | 40 |
| 06 Scheduling | SCH | 1 | 5 | 10 | 15 | 31 |
| 07 AI agent & MCP | AI | 0 | 6 | 15 | 8 | 29 |
| 08 Cross-cutting infra | INF | 2 | 11 | 13 | 10 (+1 info) | 37 |
| 09 Frontend contract | FE | — | — | — | — | 11 broken call groups (17 call sites) |
| **Total** | | **12** | **71** | **98** | **77** | **260** |

The 12 critical entries are **7 distinct issues**, because several were found from more than one domain. Each was re-read in code during assembly, not just taken from the review:

| # | Issue | IDs | Where |
|---|---|---|---|
| C1 | **Live order and waitlist sockets have no auth.** Anyone can `join:business <id>` and receive full order objects (customer phone, address, tracking token) and waitlist entries. | INF-01, ORD-03, SCH-01 | `order/order.gateway.ts:38-47`, `waitlist/waitlist.gateway.ts:40-48` |
| C2 | **Online Razorpay verify isn't bound to the order.** One genuine cheap payment's signature marks any order in that business paid, and can be replayed. No Payment row is written and the amount isn't checked. | ORD-01, CUS-03 | `customer-order/online-order.service.ts:468-512` |
| C3 | **Customers can self-report payment.** `POST /public/order/track/:token/payment` sets the order `paid` with no gateway proof, even when the Payment row it writes is `pending`. | ORD-02, CUS-02 | `customer-order/customer-order.service.ts:645-722` |
| C4 | **Customer routes are unreachable.** `/customer-auth/me/*`, checkout, payment-intent and Razorpay order creation lack `@AllowAnonymous()`, so the global staff `AuthGuard` returns 401 before `CustomerAuthGuard` / `CheckoutAuthGuard` run. Guest and logged-in checkout are both blocked. | CUS-01 | `customer-auth/customer-me.controller.ts:23-24`, `customer-order/online-order.controller.ts` |
| C5 | **Any signed-in user can send email as the platform**, including branded password-reset mails with an attacker's link. | IDT-01, INF-02 | `mail/mail.controller.ts` |
| C6 | **Every menu edit wipes POS layout and groups.** Callers of `saveMenuData` pass only `categories`, `items` and `modifierGroups`. | CAT-01 | `menu/menu.service.ts:279-289`, `:351`, `:408`, `:456`, `:505` |
| C7 | **Deleting an inventory ingredient blocks completion of every order containing that dish.** The 404 inside the completion transaction rolls it back. | CAT-02 | `inventory/inventory.service.ts:252-258`, `order/order.service.ts:1081` |

### Themes that cut across sections

These show up repeatedly; fixing each pattern once closes several findings.

1. **Payments are verified on the client side only.** The Stripe and Razorpay webhooks verify signatures and then do nothing (ORD-04/05, CUS-05). Refunds are recorded locally and never sent to a gateway. The online Stripe amount comes from the client (CUS-04). A paid order can be cancelled, edited or have its payment deleted while staying `paid`.
2. **Read-then-write without locks or unique keys.** Examples: concurrent payments overpay (ORD-06), loyalty is awarded through three paths (INF-08, CUS-11, ORD), points redemption double-spends (CUS-10), PO receive over-credits stock (CAT-08), table reservations double-book (SCH-07), and approved AI money tools run twice (AI-06).
3. **Multi-instance is not safe yet.**
   - Redis is configured but never used: cache-manager v7 ignores `store:`, and the throttler has no storage (INF-03/04).
   - Crons have no locks, so loyalty expiry and recurring expenses run once per instance (INF-07, CAT-06).
   - Sockets have no Redis adapter (INF-11).
   - **Until this is fixed, run a single app instance.**
4. **Retries that don't retry.** The Dodo webhook retry cron and the admin "Retry" only flip a status; nothing reprocesses the event (IDT-09, INF-16). The account-anonymisation cron fails on an FK every night and retries forever (IDT-05).
5. **Revocation lag.** The membership cache (`biz-access:v2`, 5 min) is never cleared (IDT-10, INF-13). API keys survive member removal and can't be revoked by the owner (AI-02). `Restaurant.status` (suspended/deleted) is never enforced (IDT-03).
6. **Privilege inflation by lower roles.**
   - Any member can mint API keys with any scope (AI-01/03).
   - A MANAGER can grant themselves permissions or change other managers' roles (IDT-02).
   - A franchise `manager` becomes MANAGER at every location (IDT-13).
   - STAFF can apply discounts over 100% (ORD-07).
   - STAFF and VIEWER can read revenue and expenses.
7. **Tenant ids trusted from the body:** tables (ORD), shift staff (SCH-02), PO inventory items (CAT-07), and MCP tool calls, which run with no tenant scope (AI-09). Tenant isolation is in log-only mode and covers 17 of 53 models (INF-19).
8. **Caching:** the server cache never leaks across tenants, because guards run first. Its problems are:
   - `Cache-Control: public` on tenant data.
   - It is never invalidated, which breaks the UI right after saves (FE §4).
   - The frontend's own 30s GET cache turns every poller into one request (FE §4).
   - Junk query params bypass the cache on uncapped analytics ranges.
9. **Half-built flows:**
   - Suppliers (no backend; blocks PO creation, FE-06).
   - Campaign sending is a stub (CAT).
   - SMS OTP only logs to the console (CUS-07).
   - Delivery zones have lat/lng swapped and delivery fees are never charged (CUS-14/15).
   - No timeout or refund for orders the restaurant never accepts (CUS-13).
   - No plan change or downgrade UI, no data-export/delete/consent UI.
   - The AI assistant's `create-order` tool always fails (AI-20).
   - Commission is never reversed on refunds (SCH-08).
10. **Ops:**
    - The Docker healthcheck hits `/api`, which 404s (INF-10).
    - There are no shutdown hooks, so deploys re-run queue jobs and resend SMS/email (INF-09).
    - The trust-proxy default may put all users in one rate-limit bucket (INF-05/06).

### Docs that disagree with the code

- `CLAUDE.md` gives throttle limits of 3/1s, 20/10s, 100/60s and a 5-minute PWA API cache. The code has 15/100/300 and 30 minutes (INF-37).

## Next steps for the research pass

- Turn every **SUSPECTED** finding into a reproduction (an e2e or unit test) or close it.
- Work through each section's "Test scenarios to run before launch" checklist against staging.
- Rerun `extract-routes.js` after fixes, then diff `routes.json` to confirm no route lost its guard.
