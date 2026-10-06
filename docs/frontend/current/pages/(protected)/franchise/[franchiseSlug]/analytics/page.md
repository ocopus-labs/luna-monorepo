# Franchise analytics

- **Route:** `/franchise/[franchiseSlug]/analytics` · **File:** `frontend/src/routes/(protected)/franchise/[franchiseSlug]/analytics/+page.svelte`
- **Area:** Franchise management

## Purpose
Compare revenue, orders and average order value across a franchise's locations for a chosen period.

## Access
- **Who:** any active franchise member (`franchise_owner`, `manager` or `viewer`). There is no plan or feature gate.
- **Redirects and guards:** the same as the `[franchiseSlug]` layout (see [overview](../page.md#access)). An inactive franchise returns 403 `FRANCHISE_INACTIVE`.

## Inputs
- **Route params:** `franchiseSlug`.
- **Query params:** none. The period isn't kept in the URL.
- **Parent layout data used:** `franchise`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| `$effect` on `franchise.id` or `period` | `GET /franchise/:id/analytics?startDate=<ISO>&endDate=<ISO>` (`getFranchiseAnalytics`) | Totals plus the per-location breakdown | The range comes from `rangeFor(period)`. `7d`, `30d` and `90d` start at local midnight (days − 1) days ago. `ytd` starts on 1 January. The end is now. The backend only filters when both dates are present. The URL changes on every run (`endDate` is now), so the 30s cache rarely hits. |

## Client state
- `period` (`'7d' | '30d' | '90d' | 'ytd'`, default `30d`), `analytics`, `loading`, `loadError`.
- Derived:
  - `rankedLocations`: by revenue descending, with `avgOrder` and `share` computed **within the location's own currency**.
  - `topLocation`.
  - `averageOrderValueByCurrency`.
  - `revenueByLocation` for the bar chart: when currencies are mixed, labels get a "(CUR)" suffix.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Change the period | — | Re-fetches analytics | Re-renders | Error state |
| View all locations | — | — | Go to `…/locations` | — |

## UI states
- **Loading:** placeholders for the KPIs, charts and table.
- **Error:** "Couldn't load analytics" (this includes `FRANCHISE_INACTIVE`).
- **Empty:** "No location data for this period".
- **Loaded:**
  - KPIs: network revenue (per currency), total orders, AOV (per currency), and locations (linking to locations).
  - Charts: revenue by location, revenue share.
  - Comparison table: rank, location, revenue, orders, AOV, share.

## Realtime
None.

## Validation rules
None.

## Navigation
- **Reached from:** the franchise section nav ("Analytics").
- **Links / goes to:** `…/locations`.

## Known issues and rebuild notes
- `GET /franchise/:id/analytics/compare` exists but is unused, and the backend implements it as an alias of `/analytics` (FE contract §2: likely incomplete). Don't build against it until it returns real comparison data.
- Bars and pie slices in different currencies share one axis. Even with labels, ₹ and $ bars look comparable. The rebuild should group the charts by currency.
- Revenue includes cancelled and unpaid orders (it sums `pricing.total` over non-deleted orders). Only `active` locations are included.
- Put the period in the URL so it can be bookmarked and shared.
- Date ranges come from browser-local midnight, not the business timezone (see [formatting.md](../../../../../global/formatting.md) for currency and time).

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `FRANCHISE-FRANCHISESLUG-ANALYTICS-MF-01` | P1 | Charts put different currencies on one axis. | Group charts by currency. | Known issues |
| `FRANCHISE-FRANCHISESLUG-ANALYTICS-MF-02` | P1 | Ranges start at browser-local midnight, not the business timezone. | Business-timezone ranges. | formatting.md |
| `FRANCHISE-FRANCHISESLUG-ANALYTICS-MF-03` | P1 | Revenue includes cancelled and unpaid orders. | Label as gross until the backend aligns. | Known issues |
| `FRANCHISE-FRANCHISESLUG-ANALYTICS-MF-04` | P2 | The period isn't in the URL. | Put it in the query. | Known issues |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `FRANCHISE-FRANCHISESLUG-ANALYTICS-SA-01` | P1 | Location comparison: period-over-period per location (current vs previous range) with deltas. `GET /franchise/:id/analytics/compare` exists but only wraps the `/analytics` payload in `{comparison}`, so build it from two `/analytics` calls with different ranges, or extend the backend. | existing (alias); real comparison needs backend work | `franchise.service.ts#getLocationComparison`, 09-frontend-contract §2 |
