# 09 — Frontend ↔ Backend Contract

Compares every call in `frontend/src/lib/api/` (plus direct `fetch` / `authClient` calls) against the backend routes. Read-only sweep; items marked _unverified_ need one curl to confirm. IDs are `FE-NN`.

**Summary:** 411 of 419 literal-URL calls match. **17 call sites fail at runtime or are wired to the wrong place.** None of them are tracked in `docs/FRONTEND-API-PENDING.md`.

> The extractor bugs this sweep found (multiple controllers per file, comment-quoted decorators, controllers outside `src/modules`) are fixed. `routes.json` now has 500 routes across 59 controllers and flags the never-mounted `src/email/` controller.

## 1. Frontend calls with no working backend route

| ID | Frontend | Sends | Backend truth | Impact |
|---|---|---|---|---|
| FE-01 | `frontend/src/lib/api/admin.ts:658,674,688,708` | `GET /api/admin/{users,businesses,subscriptions,audit-logs}/export` | `admin/admin.controller.ts:225,87,432,343` → `/api/v1/admin/.../export` | **404 in dev and prod.** The `/v1` is missing and nothing rewrites it. |
| FE-02 | `customer.ts:183`, `expense.ts:303`, `inventory.ts:371`, `order.ts:435`, `payment.ts:298`, `team.ts:229` | `GET /api/business/:id/{…}/export` | `customer.controller.ts:141`, `expense.controller.ts:205`, `inventory.controller.ts:103`, `order.controller.ts:159`, `payment.controller.ts:114`, `team.controller.ts:81` | **404 everywhere.** Same cause. Five of these have UI callers. |
| FE-03 | `tax.ts:227` (CSV branch) | `GET /api/business/:id/tax/export?format=csv` | `tax/tax.controller.ts:110` | CSV export 404s; the JSON branch works. |
| FE-04 | `accounting.ts:65`, `components/global/cookie-consent.svelte:23` | Hardcoded `/api/v1/...` relative to the current origin | `accounting.controller.ts:90`, `auth.controller.ts:90` | Works in dev through the Vite proxy. **Broken in prod**, where `PUBLIC_API_BASE` is a different origin. The consent POST fails silently, so no consent is ever recorded server-side. |
| FE-05 | `routes/maintenance/+page.svelte:12` | `GET /api` | No such route; the probe should be `GET /ping` | The maintenance page never auto-recovers. |
| FE-06 | `inventory.ts:313-358` (6 calls) | `/business/:id/suppliers…` | **No backend at all**: no controller and no `Supplier` model | The suppliers page is dead. `purchase-orders/new/+page.ts:10` loads suppliers in the same `Promise.all` as inventory items, so **no purchase order can be created** from the UI. |
| FE-07 | `admin.ts:342,350` | `POST /users/:id/ban`, `/unban` | `auth/auth.controller.ts:296,312` → `/users/users/:userId/ban` | 404, so admin ban/unban is broken. |
| FE-08 | `notification.ts:15-17` | `DELETE …/device-token/:token` | `notification.controller.ts:46` expects the token in the body | 404. Latent: no UI calls it yet. |
| FE-09 | `menu.ts:269` | `PATCH …/menu/items/bulk-price` | `menu.controller.ts:635` is **shadowed** by `@Patch('items/:itemId')` at `:533` | Bulk price update never works. |
| FE-10 | `segment.ts:58` | `GET …/customers/segments` | `segment.controller.ts:36` is shadowed by `customer.controller.ts:194` `@Get(':customerId')`, because `customer.module.ts:25` registers `CustomerController` first | Segments and campaigns pages break. _High confidence, unverified._ |
| FE-11 | `dashboard/settings/+page.svelte:107` | `authClient.deleteUser()` | The backend flow is `DELETE /users/me` (30-day grace period plus anonymisation) | Probably errors, since Better Auth `deleteUser` isn't enabled. If it were enabled, it would hard-delete and skip anonymisation. _Unverified._ |

## 2. Backend routes with no frontend caller (incomplete flows)

| Module | Routes | Verdict |
|---|---|---|
| auth | `DELETE /users/me`, `POST /users/me/cancel-deletion`, `POST /users/me/export` | **Incomplete.** No staff deletion or export UI (see FE-11). |
| auth | `GET /users/me/consents`, `GET /users/me/consents/effective`, `POST /users/consent/:type/revoke` | **Incomplete.** Users can't view or withdraw consent. |
| customer-auth | `POST /customer-auth/me/export`, `DELETE /customer-auth/me`, `POST …/cancel-deletion` | **Incomplete.** No end-customer data export or delete on the storefront. |
| subscription | `POST /subscription/change-plan`, `GET /subscription/business/:businessId` | **Likely incomplete.** No upgrade or downgrade path in the UI. |
| business | `POST /business/:businessId/features/preview-type-change` | Likely incomplete. |
| franchise | `GET /franchise/:id/analytics/compare` | Likely incomplete. |
| delivery | `GET /delivery/fee` (public) | Optional; checkout uses zone config instead (and see CUS-14). |
| business | `GET /business/slug/:slug` | Superseded by `/slug/:slug/context`. Remove it. |
| auth (legacy admin) | `/users/users*` (list, get, role, permissions grant/revoke, ban, unban), `/users/verify-email`, `/users/profile`, `/users/permissions/check` | Superseded by `/admin/*`. These are gated on the global role only, and `listUsers` returns every email on the platform. See IDT-32. |
| mail | `POST /mail/{send,welcome,verify,reset-password,notify}` | **Pre-launch blocker**: any logged-in user can send email as the platform. See IDT-01 / INF-02. |
| email | `POST /email/*` | Dead code; `EmailModule` is never imported. |
| infra, webhooks, mcp | `/`, `/ping`, `/health`, `/webhook/*`, `/mcp` | Intended. |

## 3. Request/response shape checks

| Check | Result |
|---|---|
| List pagination (16 list endpoints) | OK: `{<plural>, total}` on both sides. Query keys diffed automatically, 0 unread. |
| Single-entity and mutation envelopes (~150 functions) | OK, apart from FE-09. |
| Payment, expense and order-status enums | OK (the backend set is a superset). |
| Global `ValidationPipe` | `whitelist: true` without `forbidNonWhitelisted`, so extra fields are silently stripped. DTOs typed as interfaces aren't validated at all (see IDT-01). |
| Feature gating | All slugs exist in the registry, and the frontend redirects for disabled features. |
| _Not verified_ | Field-level DTO-vs-type checks on non-money create payloads. |

## 4. Caching and freshness

The frontend client caches **every browser GET for 30s, keyed by URL** (`frontend/src/lib/api/client.ts:73,159`). Only `appointment.ts`, `commission.ts` and `resource.ts` ever clear it.

| Poller | Interval | Endpoint | Effect |
|---|---|---|---|
| `dashboard/subscriptions/result/+page.svelte:46` | 2s × 15 | `GET /subscription/me` | **Only one real request.** If the webhook lands after it, a successful payment is shown as "cancelled". |
| `(order)/order/track/[trackingToken]/+page.svelte:26` | 10s | `GET /public/order/track/:token` | Effectively refreshes every 30s. |
| `(public)/display/[slug]/+page.svelte:182` | 10s | `GET /display/:slug/queue` | Effectively 30s (socket-down fallback). |
| `(public)/waitlist/track/[token]/+page.svelte:15` | 15s | `GET /waitlist/track/:token` | Effectively 30s. |
| `admin/monitoring/+page.svelte:66` | 10s | `GET /admin/live-stats` | Effectively 30s. |
| `tables/waitlist/+page.svelte:230` | 30s | `GET …/waitlist/active` | Up to ~60s stale. |

The server-side `@HttpCacheTTL` is never invalidated, which breaks refresh-after-mutation:

| Page | Cached GET (TTL) | Effect |
|---|---|---|
| `inventory/stock/+page.svelte:256-338` | `GET /inventory` (30s) | New items and stock changes don't appear after save. |
| `menu/modifiers/+page.svelte:42,105` | `GET /menu/modifier-groups` (60s) | A new group appears, then disappears when the stale list returns. |
| `team/+page.svelte:140` | `GET /team` (60s) | Saved permissions don't show. |
| Tables / reservations | 10s | Briefly stale after seat or cancel. _Inferred._ |

## Prioritised fixes

| P | Fix | Repo |
|---|---|---|
| P0 | Lock down or remove `MailController`; delete `src/email/`. | backend |
| P0 | Build suppliers, or decouple `purchase-orders/new` from it. | backend / frontend |
| P0 | Build export, accounting and consent URLs from `PUBLIC_API_BASE` (as `ReceiptDialog.svelte:213` does). | frontend |
| P0 | Give pollers an uncached client, or clear the cache before each poll (subscription result first). | frontend |
| P1 | Move `items/bulk-price` and `bulk-availability` above `items/:itemId`. | backend |
| P1 | Register `SegmentController` before `CustomerController`. Curl first to confirm. | backend |
| P1 | Fix the ban/unban paths, or add audited `/admin/users/:id/ban` and retire `/users/users/*`. | both |
| P1 | Wire account deletion to `DELETE /users/me`; add UI for cancel-deletion, export and consents, plus the storefront equivalents. | frontend |
| P1 | Invalidate `http:` keys per business on writes, or drop `@HttpCacheTTL` from mutated lists; send `Cache-Control: private`. | backend |
| P2 | `removeDeviceToken`: send the token in the body; point the maintenance probe at `/ping`. | frontend |
