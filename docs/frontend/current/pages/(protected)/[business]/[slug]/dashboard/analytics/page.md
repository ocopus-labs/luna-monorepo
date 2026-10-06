# Analytics

- **Route:** `/[business]/[slug]/dashboard/analytics` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/dashboard/analytics/+page.svelte` (+ `+page.ts`)
- **Area:** `(protected)/[business]/[slug]` / Dashboard → Analytics

## Purpose
A deeper performance view over a selectable trailing range:
- KPIs
- daily revenue trend
- a 7-day revenue forecast against actuals
- peak hours
- a 7-day × hour revenue heatmap
- top 10 items
- the payment-method mix

## Access
- **Who:** signed-in member. Nav shows it to `owner`/`restaurant_owner`/`manager` only (sidebar and bottom-nav `MANAGE_ROLES`). The route itself has no role guard, so STAFF/VIEWER/ACCOUNTANT can open it by URL.
- **Backend:** most endpoints have no `@BusinessRoles`. `GET /analytics/predictions/forecast` is RESTAURANT_OWNER/FRANCHISE_OWNER/MANAGER, so other roles silently get no forecast. No `@RequireBusinessFeature` on any call.
- **Redirects and guards:** parent layout only (see [business-context.md](../../../../../../global/business-context.md), [permissions-and-features.md](../../../../../../global/permissions-and-features.md)).

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:** `range`: `7d` | `30d` | `90d` | `1y` (default `7d`). This maps to `days` 7/30/90/365 and `period` `week`/`month`/`quarter`/`year`.
- **Parent layout data used:** `businessId`, `business.settings.currency`.

## Data loaded
Everything is fetched in the universal `load` in one `Promise.all` with SvelteKit `fetch`, so there is no client cache; server TTLs apply ([api-client.md](../../../../../../global/api-client.md)).

| When | Call | Purpose | Notes |
|---|---|---|---|
| load | `GET /business/:businessId/orders/stats?period=` + `GET /business/:businessId/payments/summary?period=` (`dashboard.ts#getDashboardStats`) | KPI revenue (net of refunds), orders, AOV | **No catch**: a failure blanks the whole page (see UI states). Server-local rolling window. |
| load | `GET /business/:businessId/orders/analytics/top-items?limit=10&days=` (`dashboard.ts#getTopSellingItems`) | Top 10 items | **No catch.** TTL 300 s. `days` ≤ 366. |
| load | `GET /business/:businessId/orders/analytics/revenue-trends?days=` (`dashboard.ts#getRevenueTrends`) | Daily `{date, revenue, orders}` | **No catch.** TTL 300 s. |
| load | `GET /business/:businessId/analytics/dashboard` (`analytics.ts#getAnalyticsDashboard`) | KPI deltas (`comparison.*Change`) | Today vs yesterday only. Failure → null. |
| load | `GET /business/:businessId/analytics/payments?period=` (`analytics.ts#getPaymentMethodBreakdown`) | Payment mix | Failure → `[]`. |
| load | `GET /business/:businessId/analytics/hourly` (`analytics.ts#getHourlyBreakdown`) | Peak-hours series | **Today only**, whatever the range. |
| load | `GET /business/:businessId/orders/stats` (`order.ts#getOrderStats`, no params) | Cancellation-rate KPI | **Today only**, not the selected range. |
| load | `GET /business/:businessId/analytics/predictions/forecast?days=7` (`analytics.ts#getSalesForecast`) | `{date, predictedRevenue, confidence}[]` | Manager+, TTL 300 s. Failure → `[]`. |
| load | 7 × `GET /business/:businessId/analytics/hourly?date=YYYY-MM-DD` | Heatmap cells `{day, hour, revenue}` for the last 7 days (only `revenue>0` cells kept) | Dates come from `new Date().toISOString()` (UTC date), and the day label from local `getDay()`. |

All paths are verified in `routes.json`.

## Client state
- `dateRange` (seeded from `data.dateRange`).
- KPIs:
  - Total Revenue, Total Orders and Avg Order Value come from `stats.orders`, each with a delta labelled "vs last period".
  - Cancellation Rate = `cancelled/total×100` (one decimal) from today's `orderStats`. It is flagged as bad above 10 %, and its trend reads inverted.
- Top items: each item's share of the best seller's quantity, as a %.
- Forecast series: the actual daily revenue, then the predicted points. The first predicted point is a bridge that repeats the last actual value. Confidence shown = mean `confidence` × 100, rounded.
- Payment mix: if only one method exists, the page shows a single-method summary (total amount, "100 % of payments via X") instead of a breakdown.
- Persistence: none. The range lives in the URL.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Change range | — | `goto(?range=…, {replaceState:true})` → load reruns | Page re-renders with new data | Whole page falls to zero/empty (error not shown) |

No exports, no drill-down links.

## UI states
- **Loading:** blocking load, no skeletons.
- **Error:** if any of the three un-caught calls fails, every section renders empty and `analyticsError` is set but **never displayed**:
  - KPIs read 0 with "No data yet".
  - Empty states: "No revenue data for this period", "Not enough historical data to generate forecasts. Analytics data from at least 2 weeks is needed.", "No hourly data for this period", "No revenue data for the last 7 days", "No data for this period".
- **Partial:** each section has its own empty message (above).
- **Forecast missing:** the "not enough historical data" message also shows when the user lacks manager+ (403), which is misleading.
- **Forbidden / feature-disabled / offline:** not distinguished. See [errors.md](../../../../../../global/errors.md) and [offline.md](../../../../../../global/offline.md).

## Realtime
None. No polling.

## Validation rules
None.

## Navigation
- **Reached from:** sidebar "Dashboard → Analytics", bottom-nav "Money → Analytics".
- **Links / goes to:** none.

## Design references
Refs: [R09](../../../../../../../design-refs/R09-sales-dashboard-activity-feed.png), [R10](../../../../../../../design-refs/R10-analytics-top-nav-kpis.png). Adaptation rules and "don't copy" lists: [design-refs/README.md](../../../../../../../design-refs/README.md).
- **KPI cards with "View details" (R10):** Revenue → `dashboard/reports` for the same range. Orders → `orders/history` filtered to the range. Cancellation rate → `orders/history` filtered to the range and to cancelled orders. AOV has no link. Deltas use the previous equivalent period (ANL-FR-13). The whole page is MANAGER+ (ANL-FR-19).
- **Header (R10):** an "Export report" action goes to `dashboard/reports` with the current range, where the server exports live (ANL-FR-27/28). No client PDF on this page.
- **Revenue chart (R10):** daily bars from `revenue-trends`, with the selected or hovered day highlighted. The tooltip shows the exact ₹ (`en-IN`) amount and order count. Forecast points (`predictions/forecast`, MANAGER+) form a separate, labelled series and are never merged into actuals.
- **Breakdowns (R09):** an order-status breakdown (completed, cancelled, active) from the same `orders/stats` response that feeds the cancellation rate, for the screen range. The payment mix comes from `analytics/payments`. R09's sales-by-channel split is `DASHBOARD-ANALYTICS-SA-03` (needs backend). R09's stock badge on top items is omitted, because `top-items` carries no stock status.
- **Don't copy:** conversion rate, visitors by country and the map, and R09's "customer growth" percentage (no FR).

## Known issues and rebuild notes
- **Mixed windows:**
  - The KPIs, trend, top items and payments follow `range`.
  - Peak hours and cancellation rate are **today only**.
  - The heatmap is always the last 7 days.
  - The deltas are today vs yesterday, yet labelled "vs last period".

  The rebuild should drive every widget from one range and use a real prior-period comparison.
- **Timezones:**
  - The heatmap dates use the browser's UTC date (wrong day for UTC+ zones before 05:30 in IST, and so on).
  - `orders/stats` and `payments/summary` use server-local time.
  - `/analytics/*` uses the outlet timezone.

  Pass outlet-timezone dates consistently (see [formatting.md](../../../../../../global/formatting.md)).
- **Request fan-out:** the heatmap makes 7 sequential-day requests. The rebuild needs a single range/heatmap endpoint.
- **Error handling:** `analyticsError` is dead state. Show an error with retry, and hide manager-only widgets (forecast) for other roles instead of showing "not enough data".
- **Feature gate not enforced:** the backend registry defines feature `analytics` with `routes: ['/dashboard/analytics', '/dashboard/reports']`. But no analytics endpoint has `@RequireBusinessFeature('analytics')`, and the frontend `ROUTE_FEATURE_MAP` has no entry, so turning the feature off changes nothing. The rebuild should enforce it in both places.
- **Access:** non-manager roles can reach the page by URL. The rebuild should gate it consistently with the nav (manager+), or document what lower roles may see.
- **Revenue:** revenue is net of refunds server-side. Don't recompute it from order totals.
- **Freshness:** server `@HttpCacheTTL` (30–300 s) means changing range back and forth can show cached data (FE §4, [09-frontend-contract.md](../../../../../../../../api-audit/09-frontend-contract.md)).

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `DASHBOARD-ANALYTICS-MF-01` | P1 | Three core calls (`getDashboardStats`, top items, revenue trends) have no catch: one failure blanks the page; `analyticsError` is dead state. | Independent loads; error with retry. | Data loaded |
| `DASHBOARD-ANALYTICS-MF-02` | P1 | Mixed windows: KPIs follow `range`, peak hours and cancellation rate are today only, heatmap last 7 days, deltas today vs yesterday labelled "vs last period". | One range for every widget; real prior-period comparison. | Known issues |
| `DASHBOARD-ANALYTICS-MF-03` | P1 | Heatmap dates come from the browser UTC date, labels from local `getDay()`; stats endpoints use server-local time, `/analytics/*` outlet time. | Outlet-timezone dates everywhere. | formatting.md |
| `DASHBOARD-ANALYTICS-MF-04` | P1 | Feature `analytics` (registry `routes: ['/dashboard/analytics','/dashboard/reports']`) is enforced nowhere: no `@RequireBusinessFeature('analytics')`, no `ROUTE_FEATURE_MAP` entry. | Enforce in backend and route guard; handle `FEATURE_DISABLED`. | feature-registry.ts; Known issues |
| `DASHBOARD-ANALYTICS-MF-05` | P1 | Nav shows it to manager+, but the route is open by URL; forecast (manager+) silently shows "not enough data" for others. | Gate the page consistently (manager+) or hide manager-only widgets. | Access |
| `DASHBOARD-ANALYTICS-MF-06` | P2 | Heatmap fans out 7 requests. | Single range/heatmap endpoint. | Known issues |
| `DASHBOARD-ANALYTICS-MF-07` | P2 | Server TTLs (30-300 s) return cached data on range toggles. | Fresh data or visible "as of" time. | §4 |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `DASHBOARD-ANALYTICS-SA-01` | P1 | Heatmap/range analytics in one call. | needs backend work | Known issues |
| `DASHBOARD-ANALYTICS-SA-02` | P2 | Staff performance panel (manager+). | existing `GET …/analytics/staff`; `analytics.ts#getStaffPerformance` has no caller | coverage |
| `DASHBOARD-ANALYTICS-SA-03` | P2 | Revenue and orders by order source (POS, online, QR, delivery) for the range. | needs backend work: no source/channel aggregate over `orders.order_source` / `order_channel` | design-refs R09 |
| `DASHBOARD-ANALYTICS-SA-04` | P2 | "View details" drill-in on each KPI card, and an "Export report" header link to `dashboard/reports` with the same range. Today the page has no links and no export. | existing (navigation only; the target pages exist) | design-refs R10 |
