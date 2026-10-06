# Account dashboard

- **Route:** `/dashboard` · **File:** `frontend/src/routes/(protected)/dashboard/+page.svelte` (+ `+page.ts`; section layout `dashboard/+layout.server.ts`, `+layout.svelte`)
- **Area:** `(protected)/dashboard`: account-level home across every business the user belongs to

## Purpose
This is the signed-in user's home page. It rolls up revenue and activity across all their businesses for a chosen period, and links into each business, franchise, the setup wizard and billing.

## Access
- **Who:** any signed-in staff user. There's no role check: the data is scoped server-side to the caller's own memberships.
- **Redirects and guards:**
  - `(protected)/+layout.server.ts` and `dashboard/+layout.server.ts` both `307` to `/login?returnTo=<path>` when there's no session.
  - The dashboard layout check drops `url.search` from `returnTo`. The protected layout keeps it.
  - See [auth-and-session.md](../../../global/auth-and-session.md) and [app-shell.md](../../../global/app-shell.md).

## Inputs
- **Route params:** none.
- **Query params:** `period`, one of `today | 7d | 30d | month | year`. Defaults to `7d`, and invalid values are coerced to `7d` (`toDashboardPeriod`). It's kept in the URL so the view can be shared and survives a reload.
- **Parent layout data used** (`dashboard/+layout.server.ts`, shared by every `/dashboard/*` page):
  - `businesses`
  - `subscription`
  - `franchises`
  - `incompleteOnboarding`

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| layout (server) | `GET /business` (`lib/api/business.ts#getUserBusinesses`) | Businesses the user belongs to | `depends('app:user-businesses')`. If it fails, the whole layout returns `businesses: []` with no `franchises`. |
| layout (server) | `GET /subscription/me` (`subscription.ts#getMySubscription`) | Current plan, used for the plan label and the upgrade prompt | Failure → `null`. |
| layout (server) | `GET /franchise` (`franchise.ts#getUserFranchises`) | Franchises section | Failure → `[]`. |
| layout (server) | `GET /onboarding/incomplete` (`onboarding.ts#listIncompleteOnboarding`) | Resume-setup banner | `depends('app:onboarding')`. Failure → `[]` (non-essential). |
| page load (universal) | `GET /account/dashboard?period=<p>` (`account-dashboard.ts#getAccountDashboard`) | Portfolio rollup | `depends('app:account-dashboard')`. Resolves to `null` when the user has no businesses. On error, sets `dashboardError` (never rendered, see notes). |

The response shape (`AccountDashboard`) has these fields:
- `currency`
- `mixedCurrency`
- `totals.{revenue, orders, avgOrderValue, newCustomers, refunds}`, each `{value, change%}`
- `revenueSeries`
- `byBusiness[]`, with `revenue`, `share`, `orders`, `avgOrderValue`, `revenueChange`, `status` (`open | attention | closed`) and `statusNote`
- `peakHours`
- `topItems`
- `activity[]`, with `kind` (`order | refund | staff | stock | payout`), `businessName`, `minutesAgo` and an optional `amount`

## Client state
- `period`: taken from `data.period`. Changing it calls `goto(url with ?period=…, {replaceState, keepFocus, noScroll})`, which re-runs the load.
- `isLoadingPeriod`: true while navigating to this same route, so the page shows its skeleton during a period change.
- Derived values:
  - `revenueShare`: `byBusiness` joined to business names by id.
  - `currency` and locale come from `dashboard.currency`, defaulting to `INR`.
  - `excludedBusinessCount` = `businesses.length − byBusiness.length` when `mixedCurrency` is true.
  - `isFreePlan`: plan slug is `free`, or there's no subscription.
- Money formatting: full currency for table values. The compact form uses Cr/L for INR and M/K for other currencies.
- Persistence: `sessionStorage['dismiss-upgrade-prompt'] = 'true'` hides the upgrade strip for the browser session. `ResumeSetupBanner` stores dismissed business ids in `localStorage['onboarding-banner-dismissed']` (per device, permanent).
- Session: `useSession()` supplies the first name for the greeting.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Change period | — | re-runs page load | New figures | Rollup null → shows the "create first business" empty state (see notes) |
| Add business | — | — | Goes to `/business/setup` | — |
| Continue setup (banner) | business in `incompleteOnboarding` and not dismissed | — | Goes to `/business/setup` | — |
| Dismiss setup banner | — | none (localStorage only) | Hidden on this device | — |
| Open business row | — | — | Goes to `/{type}/{slug}/dashboard` | — |
| View all businesses | — | — | Goes to `/dashboard/businesses` | — |
| Open franchise | franchises.length > 0 | — | Goes to `/franchise/{slug}` | — |
| Upgrade / manage plan | — | — | Goes to `/dashboard/billing` | — |
| Dismiss upgrade strip | free plan | none | Hidden for the session | — |

## UI states
- **Loading:** shown when `!data.businesses` or a period change is in flight. The skeleton mirrors the hero, the 4 KPIs and the chart row.
- **Empty:** shown when `dashboard === null`. Displays a "Create your first business" prompt with an action to `/business/setup`.
- **Mixed currency:** a warning gives the count of businesses left out of the totals. There's no FX conversion.
- **Populated:** the page shows these sections:
  - Hero with total revenue and trend, the top performer and the plan
  - Per-business share
  - KPIs: orders, AOV, new customers, refunds
  - Revenue trend chart
  - Revenue-by-business table
  - Activity feed
  - Peak hours
  - Top items
  - Franchises, only if any exist
  - Upgrade strip, only on the free plan and when not dismissed
- **Error:** there's no distinct error state (see notes).
- **Layout-level banners** (dashboard `+layout.svelte`): impersonation, announcements, subscription. Announcements come from `GET /announcements/active` and are dismissed with `POST /announcements/:id/dismiss` (`announcement.ts#getActiveAnnouncements` / `#dismissAnnouncement`, in `components/global/announcement-banner.svelte`; the same banner is mounted in the franchise and `[business]` layouts). See [app-shell.md](../../../global/app-shell.md) and [errors.md](../../../global/errors.md).

## Realtime
None. There's no polling or socket. The data is fresh for each navigation.

## Validation rules
None (read-only).

## Navigation
- **Reached from:** after login, the sidebar, and the redirect target of several pages.
- **Links / goes to:**
  - `/business/setup`
  - `/dashboard/businesses`
  - `/dashboard/billing`
  - `/{type}/{slug}/dashboard`
  - `/franchise/{slug}`

## Design references

Visual references (inspiration, not spec; see [design-refs/README.md](../../../../design-refs/README.md)): [R14](../../../../design-refs/R14-quick-start-locked-dashboard.png)

- **No business yet (R14 locked dashboard):** one next action, "Create your first business", which goes to `/business/setup`. No zero-valued KPI tiles behind it, and it is never shown for a load error (`DASHBOARD-MF-02`).
- **Resume setup (R14 "1/3 Quick start"):** one card per business from `GET /onboarding/incomplete`. Each card shows the business name, "N of M steps" and the names of skipped steps, all from the returned `state`, with Continue to `/business/setup?resume=<businessId>` (`DASHBOARD-SA-04`).
- **Plan badge (R14 "Basic"):** the plan `displayName` from `GET /subscription/me`, linking to `/dashboard/billing`. Plan-state banners follow `DASHBOARD-SA-02`.
- **Business rows:** like R14's switcher, each shows the business name with the caller's role and status (`DASHBOARD-MF-04`).
- **Not here:** R14's quick actions (share link, add booking, …) are business-scoped. They belong on `[business]/[slug]/dashboard`, not on the account dashboard.

## Known issues and rebuild notes
- **Load errors look like "no businesses".** `dashboardError` is returned but never rendered. A failed `/account/dashboard` call shows "Create your first business" to a user who has businesses. Render an error state with a retry instead.
- **The layout's catch-all hides partial failures.** If `GET /business` fails, every `/dashboard/*` page sees zero businesses. The rebuild should distinguish "failed" from "empty".
- **Business-type icon map** covers all 10 `VALID_BUSINESS_TYPES`. Keep it driven by the shared type list (see [business/setup](../business/setup/page.md)).
- **Business URLs** are built as `/{business.type}/{business.slug}`. This is the tenant routing contract.
- **Dismissed setup banners** are device-local by design. The server record is untouched, so support tooling and lifecycle email still see it.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `DASHBOARD-MF-01` | P0 | The impersonation banner never appears (httpOnly cookie), so an impersonating admin has no way back. | Banner driven by server-provided impersonation state, with a working stop. | `impersonation-banner.svelte:15`, [admin/users](../admin/users/page.md) |
| `DASHBOARD-MF-02` | P1 | A failed `/account/dashboard` load shows *Create your first business*; `dashboardError` is never rendered. | Error state with retry, distinct from empty. | `dashboard/+page.ts:18` |
| `DASHBOARD-MF-03` | P1 | The layout catch-all turns a failed `GET /business` into zero businesses on every `/dashboard/*` page. | Separate failed from empty in layout data. | `dashboard/+layout.server.ts` |
| `DASHBOARD-MF-04` | P1 | Suspended businesses and locations of suspended franchises appear and link into a refusal. | Show status on rows; handle `BUSINESS_SUSPENDED`, `BUSINESS_DELETED`, `FRANCHISE_INACTIVE` on open. | `business.service.ts#getUserBusinesses`, README error codes |
| `DASHBOARD-MF-05` | P2 | The dashboard layout drops `url.search` from `returnTo`. | Keep the full path and query. | `dashboard/+layout.server.ts` |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `DASHBOARD-SA-01` | P1 | Pending account-deletion banner with the scheduled date and a cancel action (`POST /users/me/cancel-deletion`). | Cancel exists; reading `deletionRequestedAt` needs backend work. | FE-11, [settings](settings/page.md) |
| `DASHBOARD-SA-02` | P1 | Plan-state banners from `GET /subscription/me`: `past_due` (portal link), cancel scheduled (date), feature grace read-only (`FEATURE_GRACE_READONLY`). | existing | README error codes, [billing](billing/page.md) |
| `DASHBOARD-SA-03` | P2 | Show the user role and status on franchise cards (`userRole`, `status` are in `GET /franchise`). | existing | [franchise](../franchise/page.md) |
| `DASHBOARD-SA-04` | P1 | Resume-setup cards show progress ("N of M steps", skipped steps named) and resume at the right step on any device. | existing: `GET /onboarding/incomplete` returns `state` (`currentStepId`, `furthestStepId`, `completed`, `skippedStepIds`) per business | design-refs R14 |
