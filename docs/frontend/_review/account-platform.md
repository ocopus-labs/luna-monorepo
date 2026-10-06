# Review notes: account, billing, setup, franchise and admin pages

Scope: the 34 page docs under `current/pages/(protected)/` for `dashboard/**`, `business/setup`, `franchise/**` and `admin/**`. Checked against `apps/api/src` on `fix/pre-launch-audit`, `docs/api-audit/routes.json` and `FIX-LOG.md` on 2026-10-06.

## Corrections made to the docs

| Doc | Was | Now |
|---|---|---|
| `franchise/README.md`, `[franchiseSlug]/page.md`, `settings`, `franchise/page.md` | The slug lookup ignores franchise status, so a suspended franchise loads and then hits `FRANCHISE_INACTIVE`. | `getUserRole` returns `null` for a franchise that isn't `active`, so `GET /franchise/slug/:slug` 403s with no code. A suspended franchise can't be opened, even by its founding owner, so the `PATCH` reactivation exemption is unreachable from the franchise pages. |
| `franchise/README.md`, `team` | Franchise members reach locations through the fallback (role unspecified). | `franchise_owner` maps to `FRANCHISE_OWNER`; `manager` and `viewer` both map to business `VIEWER` (`mapFranchiseRoleToBusinessRole`). |
| `franchise/README.md` | `analytics/compare` is an alias. | It returns `{comparison: <the /analytics payload>}`. The uncalled client functions are listed. |
| `admin/settings` | The maintenance guard exempts `/api/admin`, so admins may be locked out (unverified). | The exemption is `/api/v1/admin` (fixed in `8c9e52f`), plus `/api/auth`, `/webhook` and `/health`. `/ping` is not exempt. Every setting except `maintenance_mode` is enforced nowhere. |
| `admin/users/[id]` | `routes.json` predates the ban routes. | `POST /admin/users/:id/{ban,unban}` are listed in `routes.json` and replace `/users/users*`. Better Auth admin-plugin HTTP endpoints are disabled. |
| `admin/users` | The impersonation banner is mounted only in the admin layout. | It's mounted in the admin, dashboard, franchise and `[business]` layouts. It fails because of the httpOnly cookie. |
| `business/setup` | Logo upload probably breaks creation (`@IsUrl`). | `data:` logos skip `@IsUrl` and are uploaded on create. On resume, logo and type changes are silently dropped. |
| `dashboard/settings` | FE-11, with details missing. | The `202` says *contact support to cancel*, no endpoint exposes `deletionRequestedAt`, there is no owned-business rule, and the export is returned inline as JSON. Consent types and body are added. |
| `dashboard/billing` | change-plan, described generally. | In-place change happens only for `active` subscriptions with a `dodoSubscriptionId`. A move to free must be a cancel. Cancel happens at period end, with no undo. `returnUrl` is open. |
| `dashboard/security` | — | 2FA sign-in ignores `twoFactorRedirect`, so turning 2FA on locks the user out. |
| `admin/webhooks`, `admin/businesses/[id]` | Two backend behaviours were marked "verify". | Both are now verified: manual retry strands the event, and the edit replaces `address` and `contact` wholesale. |

## Cross-cutting problems (3+ pages)

| # | Problem | Affected pages | Rebuild requirement |
|---|---|---|---|
| 1 | The shared 30 s client GET cache serves pollers and post-mutation reads. | `dashboard/subscriptions/result` (P0), `admin/monitoring`, `admin/ai-providers`, `admin/webhooks`, `admin/settings`, `dashboard/notifications`, `franchise/[slug]` overview, `locations`, `team`, `business/setup` (menu re-read) | No shared GET cache for pollers or for reads after writes. Invalidate explicitly. |
| 2 | Data isn't re-fetched after a mutation: the `depends` key is missing, or the layout data isn't invalidated. | `admin/users/[id]`, `admin/businesses/[id]`, `franchise/[slug]/settings`, `locations`, `team` (header `_count`), `dashboard/billing`, `dashboard/subscriptions/result` | Every mutation names what it invalidates, including layout data. |
| 3 | A load failure looks like an empty state. | `dashboard`, `dashboard/businesses` (summaries), `dashboard/billing` (plans), `dashboard/notifications`, `franchise`, `franchise/[slug]` (businesses), `admin/settings` | A distinct error state with retry everywhere. Never save defaults over data that failed to load. |
| 4 | Backend error codes are shown as raw messages or matched on text. | `franchise/[slug]/team`, `locations`, `settings`, overview, `franchise/setup`, `franchise/create`, `business/setup`, `dashboard/businesses`, `admin/users/[id]`, `admin/subscriptions` | Handle `FRANCHISE_INACTIVE`, `FOUNDING_OWNER_REQUIRED`, `FOUNDING_OWNER_PROTECTED`, `LAST_FRANCHISE_OWNER`, `BUSINESS_SUSPENDED`, `BUSINESS_DELETED`, the plan and location-limit 403s, and `FEATURE_GRACE_READONLY` by code. |
| 5 | Impersonation can't be seen or stopped (the httpOnly `admin_session_token` is read from `document.cookie`). | `admin`, `admin/users`, `admin/users/[id]`, `admin/businesses/[id]`, plus every shell (dashboard, franchise, business) | Server-provided impersonation state, with the stop control in every protected shell. Needs a backend status endpoint. |
| 6 | Admin CSV exports use relative `/api/admin/...` (FE-01). | `admin/users`, `admin/businesses`, `admin/subscriptions`, `admin/audit-logs` | Build every export URL from the API base. |
| 7 | Subscription changes bypass the real flows, or don't reach Dodo. | `dashboard/billing` (checkout for every change: P0, double billing), `dashboard/billing/usage`, `dashboard/subscriptions/result`, `admin/subscriptions` (DB-only cancel and change: P0) | User changes go through `/subscription/change-plan` and `/subscription/cancel`. Admin overrides are labelled until the backend syncs to Dodo. Only `GET /subscription/me` confirms a change. |
| 8 | Copy says *permanent* where the backend soft-deletes or has a grace period. | `dashboard/businesses`, `admin/businesses/[id]`, `dashboard/settings` | Copy matches the backend. Offer restore or cancel where it exists. |
| 9 | The UI's role gating doesn't match the backend's. | `dashboard/businesses` (delete shown to all), `franchise/[slug]/team` (co-owners locked), `franchise/[slug]` nav (unfiltered), `locations` (transfer list includes non-owned), `admin/users/[id]` (role `user` 400s) | Gate from the same rules the backend applies. `GET /business` needs a per-business role (backend). |
| 10 | Suspended or deleted franchises are unreachable or misleading. | `franchise` (listed, dead links), every `franchise/[slug]/*` page (403 at the layout), `dashboard` (franchise locations listed) | Status-aware list. Reactivation from the list. The slug lookup returns status or a code (backend). |
| 11 | Hardcoded catalogues drift from the backend. | `business/setup` (features, slots, templates), `franchise/setup` (templates), `admin/businesses` (5 of 10 types), `admin/plans` (feature keys), `admin/audit-logs` (actions) | Shared domain package, or read from the API (`GET /business/:businessId/features`, `BUSINESS_TYPES`). |
| 12 | Settings save but have no effect. | `dashboard/settings` (language, timezone, date format stripped), `admin/settings` (6 of 7 switches unenforced), `dashboard/notifications` (push flag only) | Don't render a control the backend doesn't honour. |
| 13 | Money is summed or compared across currencies. | `franchise/[slug]` (share across currencies), `franchise/[slug]/analytics` (one axis), `dashboard` (mixed-currency exclusion without FX) | Per-currency buckets everywhere. `admin` already does this correctly. |
| 14 | Dates use the browser's time instead of the business timezone or UTC. | `franchise/[slug]/analytics` (local midnight), `admin/announcements` (UTC prefill shift), `admin/analytics` (no range check) | Shared date utilities with an explicit timezone. |

## Backend work the rebuild depends on

| Need | Pages | Status |
|---|---|---|
| Read the pending deletion (`deletionRequestedAt`), fix the 202 copy, decide the owned-business rule | `dashboard/settings`, `dashboard` | not started |
| Impersonation status (from `ImpersonationSession`) | admin, every shell | not started |
| Slug lookup returns status or `FRANCHISE_INACTIVE` for members of a suspended franchise | `franchise/[slug]/*` | not started |
| The caller's role per business in `GET /business` | `dashboard/businesses`, `dashboard` | not started |
| Admin cancel and change-plan sync to Dodo | `admin/subscriptions` | queued (FIX-LOG, Subscriptions/Dodo) |
| Manual webhook retry re-runs the handler | `admin/webhooks` | not started |
| Push menu fix | `franchise/[slug]/locations` | queued (FIX-LOG, found by the frontend docs) |
| Preferences DTO stores language, timezone and date format | `dashboard/settings` | queued |
| Admin role endpoint accepts the platform role `user` | `admin/users/[id]` | queued |
| Enforce or drop the platform settings | `admin/settings` | not started |
| Allowlist `CreateCheckoutDto.returnUrl` | `dashboard/billing` | not started |
| A real `analytics/compare` (it's an alias today) | `franchise/[slug]/analytics` | optional (the client can make two `/analytics` calls) |

## Dead API functions (no caller in routes or components)

| Function | Endpoint | Note |
|---|---|---|
| `admin.ts#getAdminPlanDetail` | `GET /admin/plans/:id` | — |
| `admin.ts#getAdminSystemHealth` | `GET /admin/health` | Candidate for monitoring (ADMIN-MONITORING-SA-01). |
| `admin.ts#getAdminRevenueBreakdown` | `GET /admin/revenue-breakdown` | Candidate for analytics (ADMIN-ANALYTICS-SA-01). |
| `franchise.ts#getFranchiseById` | `GET /franchise/:id` | — |
| `franchise.ts#deleteFranchise` | `DELETE /franchise/:id` | Needed (FRANCHISE-FRANCHISESLUG-SETTINGS-SA-02). |
| `franchise.ts#updateFranchiseSettings` | `PATCH /franchise/:id/settings` | Needed (FRANCHISE-FRANCHISESLUG-SETTINGS-SA-03). |
| `business.ts#getBusinessTypes` | `GET /business/types` | — |
| `business.ts#getBusinessById` | `GET /business/:id` | — |
| `subscription.ts#cancelSubscription` | `POST /subscription/cancel` | Needed (DASHBOARD-BILLING-SA-02). |
| `notification.ts#registerDeviceToken`, `#removeDeviceToken`, `#getNotificationHistory` | `/business/:businessId/notifications/*` | No push registration anywhere (DASHBOARD-NOTIFICATIONS-MF-02). |

These endpoints have no client function at all: `POST /subscription/change-plan`, `GET /subscription/business/:businessId`, `DELETE /users/me`, `POST /users/me/cancel-deletion`, `POST /users/me/export`, `GET /users/me/consents`, `GET /users/me/consents/effective`, `POST /users/consent/:type/revoke`, `POST /business/:businessId/features/preview-type-change` and `GET /franchise/:id/analytics/compare`.

`node docs/frontend/_coverage.js` now reports only `getBusinessTypes` and `getBusinessById` as unnamed in this scope. Both are dead.
