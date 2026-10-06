# Admin analytics

- **Route:** `/admin/analytics` · **File:** `frontend/src/routes/(protected)/admin/analytics/+page.svelte` (+ `+page.server.ts`)
- **Area:** Platform admin

## Purpose
Platform-wide orders, revenue, user growth and business growth over a date range, plus the top-performing businesses.

## Access
- **Who:** `super_admin` (admin layout guard, see [admin README](../README.md)). Backend `GET /admin/analytics` is `@Roles([SUPER_ADMIN])`.
- **Redirects and guards:** inherited. A load error is not caught and falls through to the `(protected)` `+error.svelte`.

## Inputs
- **Route params:** none.
- **Query params:**

  | Param | Meaning | Default |
  |---|---|---|
  | `startDate` | `YYYY-MM-DD` | none (backend default range) |
  | `endDate` | `YYYY-MM-DD` | none (backend default range) |
- **Parent layout data used:** none.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (SSR) | `GET /admin/analytics?startDate&endDate` (`lib/api/admin.ts#getAdminAnalytics`) | `analytics` | Re-runs on every query change. |

`analytics` shape:
- `period.{start,end}` (echoed and displayed);
- `dailyStats[]`: `{date, currency, orders_count, revenue}`, one row per (day, currency);
- `userGrowth[]`: `{date, new_users}`;
- `businessGrowth[]`: `{date, new_businesses}`;
- `topBusinesses[]`: `{name, type, order_count, total_revenue, currency}`.

Numbers arrive as strings and are coerced client-side.

## Client state
- `startDate`, `endDate`: inputs seeded from the URL. They are only applied on "Apply".
- Derived:
  - `totalOrders` = sum of `orders_count`;
  - `totalRevenue` = map currency → sum. Never summed across currencies;
  - `totalNewUsers`, `totalNewBusinesses`;
  - `dailyChartData`: orders per day, folded across currencies;
  - user and business growth series.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Apply date filter | — | `goto(?startDate&endDate)`; an empty value deletes the param | load re-runs | error page |

## UI states
- **Empty:** each chart shows a "no data" message when its series is empty; top businesses shows an empty message.
- **Multi-currency revenue:** one figure per currency.
- **Top businesses:** each one's revenue is formatted in its own currency.

## Realtime
None.

## Validation rules
None client-side. No check that start ≤ end.

## Navigation
- **Reached from:** admin sidebar; quick link on `/admin`.
- **Links / goes to:** none.

## Known issues and rebuild notes
- No start ≤ end validation and no presets. Add them.
- `GET /admin/revenue-breakdown` (`#getAdminRevenueBreakdown`) exists in the client and backend, but no page uses it. Candidate for this page.
- An unhandled load error shows the generic error page. Prefer an inline error with retry.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `ADMIN-ANALYTICS-MF-01` | P2 | No start ≤ end check, no presets. | Validate and add presets. | Known issues |
| `ADMIN-ANALYTICS-MF-02` | P2 | A load error shows the generic error page. | Inline error with retry. | Known issues |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `ADMIN-ANALYTICS-SA-01` | P2 | Revenue breakdown (`GET /admin/revenue-breakdown`, `admin.ts#getAdminRevenueBreakdown`). | existing, unused | Known issues |
