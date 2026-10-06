# Admin overview

- **Route:** `/admin` · **File:** `frontend/src/routes/(protected)/admin/+page.svelte` (+ `+page.server.ts`; parent `admin/+layout.server.ts`, `admin/+layout.svelte`)
- **Area:** Platform admin

## Purpose
Landing page for super admins: platform-wide totals, breakdowns, recent sign-ups and a recent-activity feed, with shortcuts into the admin sections.

## Access
- **Who:** staff session with global role `super_admin`. Backend: `AdminController` class-level `@Roles([SUPER_ADMIN])`.
- **Redirects and guards** (`admin/+layout.server.ts`, applies to every `/admin/*` page; `depends('app:auth')`):
  - no `locals.session` → `307 /login?returnTo=<pathname>` (query string dropped, unlike the `(protected)` root layout);
  - `locals.user.role !== 'super_admin'` → `307 /dashboard`.
- The layout renders `ImpersonationBanner` and the admin sidebar (see [README](README.md) and [auth-and-session.md](../../../global/auth-and-session.md) for session/impersonation).

## Inputs
- **Route params:** none.
- **Query params:** none.
- **Parent layout data used:** `stats` (`PlatformStats` or `null`), `statsError` (bool), `user`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| layout load (SSR) | `GET /admin/stats` (`lib/api/admin.ts#getAdminStats`) | KPIs, breakdowns, recent businesses/users; sidebar badges | Failure is swallowed → `stats: null, statsError: true`. |
| page load (SSR) | `GET /admin/activity-feed?limit=15` (`#getAdminActivityFeed`) | Recent platform activity | Failure → `activities: [], activityFeedError: true`. `since` param supported by API, unused. |

`PlatformStats` fields used: `totalBusinesses`, `totalUsers`, `totalOrders`, `totalRevenue` (money-by-currency map), `growthMetrics.{businessesThisMonth, usersThisMonth, ordersThisMonth, revenueThisMonth}`, `businessesByType`, `businessesByStatus`, `subscriptionStats.{active,total,byPlan}`, `recentBusinesses[]` (`id,name,type,status,createdAt`), `recentUsers[]` (`id,name,email,image,createdAt`).

## Client state
- Derived only (no mutable state):
  - `revenueCurrency`: the single currency when all revenue is in one currency, else `null`.
  - Month-over-month trends: `value` vs `value − thisMonth`.
  - `subscriptionHealth = round(active / max(total,1) × 100)`; >80 good, >50 warning, else bad.
  - Per-type percentage = `count / totalBusinesses`.
- No persistence.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Quick links: Users, Businesses, Analytics, Settings | — | navigation | `/admin/users`, `/admin/businesses`, `/admin/analytics`, `/admin/settings` | — |
| "View all" activity | — | navigation | `/admin/audit-logs` | — |
| Retry (error state) | `stats` is null | `location.reload()` | full reload | — |

## UI states
- **Stats error:** toast "Failed to load platform statistics…", plus an error empty-state with Retry in place of all content.
- **Feed error:** toast "Failed to load activity feed."; the feed renders empty.
- **Empty:** "No businesses yet" / "No users yet" for the recent lists; type/status breakdowns show an empty message when the maps are empty; the by-plan list is hidden when empty.
- **Revenue, multi-currency:** one figure per currency, labelled "across currencies, not converted". Currencies are never summed. In single-currency mode, one figure plus a monthly trend.

## Realtime
None. Static SSR snapshot; counters animate client-side only.

## Validation rules
None (read-only).

## Navigation
- **Reached from:** sidebar "Overview"; the non-admin redirect target for admins.
- **Links / goes to:** the quick links above; `/admin/audit-logs`; the sidebar links to every admin page and back to `/dashboard`.

## Known issues and rebuild notes
- Stats are fetched once per admin layout load and shared with the sidebar. Re-fetching on every admin navigation is acceptable; the rebuild could cache it in the layout.
- Business-type percentages divide by `totalBusinesses`; guard against 0.
- Revenue is money-by-currency. Keep the "never sum across currencies" rule (see [formatting.md](../../../global/formatting.md) formatting).
- The impersonation banner in this layout never shows (httpOnly cookie, see [README](README.md)).

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `ADMIN-MF-01` | P0 | The impersonation banner never shows (httpOnly cookie). | Server-provided impersonation state (ADMIN-USERS-SA-01). | `impersonation-banner.svelte:15` |
| `ADMIN-MF-02` | P2 | Stats errors offer only a full reload; type percentages can divide by 0. | Inline retry; guard 0. | Known issues |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `ADMIN-SA-01` | P2 | Incremental activity feed with `since`. | existing | Data loaded |
