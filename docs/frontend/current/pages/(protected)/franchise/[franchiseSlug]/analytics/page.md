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

## Design references
Refs: [R09](../../../../../../design-refs/R09-sales-dashboard-activity-feed.png), [R10](../../../../../../design-refs/R10-analytics-top-nav-kpis.png). Adaptation rules and "don't copy" lists: [design-refs/README.md](../../../../../../design-refs/README.md).
- **KPI cards (R10):** network revenue (one figure per currency; at launch one INR bucket, `en-IN`), orders, AOV and locations, from `GET /franchise/:id/analytics`. Deltas come from the FRN-FR-17 two-call compare. "View details" on Locations → `…/locations`.
- **Per-location table (R09's top-products table, adapted):** rank, location, revenue, orders, AOV, share and delta, ranked within each currency (FRN-FR-14). The response carries `businessId` only, with no slug or type, so rows link to `…/locations`, not to a location's business dashboard.
- **Charts (R10):** revenue by location, one chart per currency, with tooltips giving the exact amount. Revenue over time is `FRANCHISE-FRANCHISESLUG-ANALYTICS-SA-02` (needs backend).
- **Activity (R09):** a short recent-activity card from the franchise audit trail, with "View all" → `…/audit-trail` (`FRANCHISE-FRANCHISESLUG-ANALYTICS-SA-03`). It shows no customer personal data (FRN-US-07).
- **Don't copy:** the country map (the per-location rows replace it), conversion rate, channel split and top products. The franchise aggregate has no source or item data.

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
| `FRANCHISE-FRANCHISESLUG-ANALYTICS-SA-02` | P2 | Network revenue and orders over time (daily/weekly series per currency). | needs backend work: `GET /franchise/:id/analytics` returns only totals and per-location sums, no time series | design-refs R09, R10 |
| `FRANCHISE-FRANCHISESLUG-ANALYTICS-SA-03` | P2 | Recent-activity card (the latest few audit entries) with a link to the audit-trail page. | existing `GET /franchise/:id/audit-trail?limit&offset` (any franchise member) | design-refs R09 |
