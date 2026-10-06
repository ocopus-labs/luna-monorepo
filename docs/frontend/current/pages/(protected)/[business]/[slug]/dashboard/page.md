# Business dashboard (overview)

- **Route:** `/[business]/[slug]/dashboard` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/dashboard/+page.svelte` (+ `+page.ts`)
- **Area:** `(protected)/[business]/[slug]` / Dashboard

## Purpose
The landing page for a business. It shows headline sales KPIs for a selected period, live floor status, recent order activity, and simple breakdowns: revenue trend, payment methods, orders by hour and top items. It is also where every disabled-feature redirect lands.

## Access
- **Who:** a signed-in staff user with a `BusinessUser` membership. Every role can open the page; the UI applies no role check.
- **Backend per call:** see Data loaded. Most endpoints have no `@BusinessRoles`. `GET /team/shifts/history` is SUPER_ADMIN/FRANCHISE_OWNER/RESTAURANT_OWNER/MANAGER and sits under the class-level `@RequireBusinessFeature('team')`. `GET /tables/stats` is under `@RequireBusinessFeature('tables')`. When either fails (STAFF/VIEWER/ACCOUNTANT, or the feature is off), that widget falls back silently (see UI states).
- **Redirects and guards:** the parent layout redirects to `/` on an invalid business type and to `/dashboard?error=business-unavailable` when the context fetch fails. This page is the target of `?feature_disabled=<slug>` redirects. The layout shows a toast naming the slug and strips the param with `history.replaceState`. See [business-context.md](../../../../../global/business-context.md) and [permissions-and-features.md](../../../../../global/permissions-and-features.md).

## Inputs
- **Route params:** `business` (business type), `slug`.
- **Query params:** `period`: `today` | `yesterday` | `week` | `month` (default `month`; unknown values map to `month`). `feature_disabled` is consumed by the layout.
- **Parent layout data used:** `businessId`, `business` (`settings.currency`, `type`, `slug`), `config.label`/`config.description` (page title "<label> Dashboard"), `userRole` (read-only banner only). See [business-context.md](../../../../../global/business-context.md).

## Data loaded
All calls are made in the universal `load` (`depends('app:dashboard')`) inside one `Promise.all`. They use SvelteKit `fetch`, so they bypass the 30 s client GET cache but are subject to server `@HttpCacheTTL` (see [api-client.md](../../../../../global/api-client.md)).

| When | Call | Purpose | Notes |
|---|---|---|---|
| load | `GET /business/:businessId/orders/stats?period=` + `GET /business/:businessId/payments/summary?period=` (`lib/api/dashboard.ts#getDashboardStats`) | Order counts and net revenue; payment count and amount | **No `.catch`**: if either fails, the whole load falls into the error branch. orders/stats has `@HttpCacheTTL(15)`. Windows are rolling and use **server-local** time (`week` = last 7 days, `month` = same day last month → today). |
| load | `GET /business/:businessId/analytics/dashboard` (`analytics.ts#getAnalyticsDashboard`) | `stats.comparison.{revenueChange,ordersChange,aovChange}` used as KPI deltas | TTL 30 s. The comparison is always **today vs yesterday** in the outlet timezone, whatever `period` is selected. Failure → `null`. |
| load | `GET /business/:businessId/analytics/payments?period=` (`analytics.ts#getPaymentMethodBreakdown`) | Payment-method breakdown (method, amount) | TTL 60 s. Failure → `[]`. |
| load | `GET /business/:businessId/orders/analytics/revenue-trends?days=` (`dashboard.ts#getRevenueTrends`) | Daily `{date, revenue, orders}` series, plus sparklines from the last 14 points | `days` = 1/1/7/30 for today/yesterday/week/month. TTL 300 s. Failure → `[]`. |
| load | `GET /business/:businessId/analytics/hourly` (`analytics.ts#getHourlyBreakdown`) | Orders per hour **for today** (no date sent) | TTL 30 s. Failure → `[]`. |
| load | `GET /business/:businessId/orders/analytics/top-items?limit=5&days=` (`dashboard.ts#getTopSellingItems`) | Top 5 items `{name, quantitySold, revenue}` | TTL 300 s. Failure → `[]`. |
| load | `GET /business/:businessId/orders?limit=10` (`order.ts#getOrders`) | Recent activity feed | Failure → `[]`. |
| load | `GET /business/:businessId/tables/stats` (`table.ts#getTableStats`) | Table occupancy `{occupied, total}` | TTL 15 s; feature `tables`. Failure → `null`. |
| load | `GET /business/:businessId/team/shifts/history?limit=100` (`team.ts#getShiftHistory`) | "On duty" = count of shifts with `status==='active'` | Manager+ and feature `team`. Failure → 0. Only the latest 100 shifts are scanned. |

All the paths above are verified in `docs/api-audit/routes.json`.

## Client state
- `selectedPeriod` (string, seeded from `data.period`) and `isRefreshing` (bool).
- Derived values:
  - KPI cards:
    - Total Revenue (`orders.totalRevenue`, net of refunds server-side) and its completed count.
    - Total Orders, with the active count.
    - Avg Order Value (revenue ÷ completed orders).
    - Payments (count, "<amount> collected"; the change is always 0).
  - Each card has a delta from `comparison`, and Revenue, Orders and AOV have sparklines when there are at least 2 trend points.
  - Table occupancy %.
  - Order pipeline: active, completed and cancelled. It prefers `orderStats`, which is the same object as `dashboardStats.orders`.
  - Hourly labels in 12-hour form; trend dates as "Mon D"; payment method labels with the first `_` replaced.
- `hasError` = `statsError != null || (!dashboardStats && !analyticsComparison)`.
- Activity feed rows, by order status:
  - `completed` → "<name|Walk-in> paid <total>"
  - `cancelled` → "Order #N cancelled"
  - `active` → "<name> placed order #N"
  - anything else → "Order #N — <name>"
- Activity rows also show a relative time (just now / Nm / Nh / Nd ago).
- Persistence: none. The period lives in the URL. No shared stores.
- Currency comes from `business.settings.currency` (default `USD`). See [formatting.md](../../../../../global/formatting.md).

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Change period | — | `goto(url with ?period=, {replaceState:true})` → load reruns | All period-aware widgets reload | Error branch |
| Refresh / Retry | not already refreshing | `invalidate('app:dashboard')` (all load calls again) | Data replaced | Error branch; the button re-enables |
| New Order | — | navigate `/{type}/{slug}/pos/new-order` | — | — |
| Click a KPI card | — | navigate `{basePath}/orders/history`, `{basePath}/orders/pending`, or `{basePath}/analytics` | — | — |
| Click "View All" / an activity row | — | `{basePath}/orders/pending` / `{basePath}/orders/:id` | — | — |

## UI states
- **Loading:** none on the page. SSR/universal load blocks navigation. Refresh only marks the button as busy.
- **Error:** if `getDashboardStats` throws, an alert shows "Failed to load dashboard data" with the error message (or "Could not connect…") and a Retry action. No other content is shown.
- **Partial data:** each secondary widget has its own empty state:
  - Table occupancy: "No tables" (also shown when the tables feature is off or the call fails).
  - On duty: 0 (also shown for non-managers).
  - Revenue chart, payment chart, hourly chart: empty charts.
  - Activity feed: "No recent activity".
  - Top items: "No sales data yet".
- **Empty (no stats object):** KPI cards show zero values with "No data yet".
- **Forbidden / feature-disabled:** never surfaced. Failing widgets just look empty. FEATURE_DISABLED / PLAN_FEATURE_REQUIRED / RATE_LIMITED are not distinguished (see [errors.md](../../../../../global/errors.md)).
- **Read-only role:** the layout banner (see [app-shell.md](../../../../../global/app-shell.md)). The New Order button is still shown.
- **Offline:** layout indicator only (see [offline.md](../../../../../global/offline.md)). Load fails, so the page shows the error alert.

## Realtime
None. No socket subscription and no polling. The "Live operations" and "Live Activity" sections only refresh on manual refresh or a period change. See [realtime.md](../../../../../global/realtime.md).

## Validation rules
None (read-only page).

## Navigation
- **Reached from:** sidebar "Dashboard → Overview", the post-login business pick, and every `?feature_disabled=` redirect from the `[slug]` layout.
- **Links / goes to:** `pos/new-order`, `orders/history`, `orders/pending`, `orders/:id`, `{basePath}/analytics` (broken, see below).

## Design references
Refs: [R08](../../../../../../design-refs/R08-pos-dashboard-kpis-low-stock.jpg), [R09](../../../../../../design-refs/R09-sales-dashboard-activity-feed.png), [R10](../../../../../../design-refs/R10-analytics-top-nav-kpis.png), [R11](../../../../../../design-refs/R11-bento-dashboard-ask-ai.png), [R12](../../../../../../design-refs/R12-dashboard-team-time-tracker.png), [R14](../../../../../../design-refs/R14-quick-start-locked-dashboard.png). Adaptation rules and "don't copy" lists: [design-refs/README.md](../../../../../../design-refs/README.md).
- **KPI row (R08, R10, R12):** one hero card for net revenue over the screen range (`orders/stats`), then orders, AOV and payments collected. Each card has a delta (previous equivalent period, or "vs yesterday" on Today only; ANL-FR-13) and a drill-in: Revenue and Orders go to `orders/history` for the same range, AOV and Payments go to `dashboard/analytics` (ANL-FR-14). Revenue, AOV and Payments render only for MANAGER+ and ACCOUNTANT (ANL-FR-38); STAFF and VIEWER see order counts by status in those slots. R08's expense and net-profit cards are `BIZ-DASHBOARD-SA-05`.
- **Charts (R08, R09, R10):** R08's "Daily orders" chart is `orders/analytics/revenue-trends` for the range. Hovering or selecting a day highlights it, and the tooltip shows the exact ₹ amount (`en-IN`) and the order count. The payment-method mix is `analytics/payments`, bucketed by the `@ocopus/domain` method list. R08's "Auto update" toggle is the ANL-FR-15 live refresh (socket or 30 s poll), not a user setting. R09's sales-by-channel split is `BIZ-DASHBOARD-SA-04` (needs backend).
- **Operational rail (R08, R12):** recent orders from `GET …/orders?limit=10`, with status pills and a link to `orders/:id` (no amounts for STAFF/VIEWER). Staff on duty for MANAGER+ with `team` on (ANL-FR-16). Low stock is `BIZ-DASHBOARD-SA-03` (`inventory` on). The next reservation fills R12's reminder card (`BIZ-DASHBOARD-SA-08`, `reservations` on). R12's time tracker is the shell clock-in/out (PRD 11 TEAM-FR-28), not a dashboard card. A card whose role or feature is missing is not rendered and its request is not made (ANL-FR-07); it never shows as zero.
- **Assistant prompt (R11):** a one-line "Ask about your business" input. It opens a new assistant session with the typed question as the first message (`BIZ-DASHBOARD-SA-07`). Shown only for `AGENT_ROLES` with `ai-assistant` on.
- **First run (R14):** a launch checklist above the KPIs while any applicable step is open. Each step is read from real data, never from the client-written `onboarding` flags (`BIZ-DASHBOARD-SA-06`). Until the first order exists, the KPI area is one empty state with a single next action. Quick actions are New order, Add menu item, Share online-ordering link (when online ordering is on in settings) and Add reservation (`reservations` on), each gated by role.
- **Don't copy:** R09's conversion rate and visitors-by-country map; R08's "Total products" tile (no FR); R11's mic, mood rating and lock tile; any total counted from a paged list such as `orders?limit=10`.

## Known issues and rebuild notes
- **Broken link:** the Avg Order Value and Payments KPI cards link to `/{type}/{slug}/analytics`, but no such route exists. The page lives at `dashboard/analytics`, so these links 404.
- **Mislabelled deltas:** the change % always compares today with yesterday (`/analytics/dashboard`), even when the period is "This Month". The rebuild needs a period-over-period comparison endpoint, or should label the delta "vs yesterday".
- **Period semantics:**
  - "This Week" / "This Month" are rolling windows (last 7 days; same date last month → today), not calendar periods.
  - `orders/stats` and `payments/summary` use server-local time, while the `/analytics/*` endpoints use the outlet timezone. Numbers can disagree around midnight.
  - "Orders by Hour" is always today, and top items for "yesterday" covers yesterday plus today (`days=1` from start-of-day minus one).
- **Revenue:** server revenue is net (gross − refunds, statuses `partially_refunded`/`refunded` included). The rebuild must not recompute revenue client-side from `pricing.total`. "Payments … collected" is gross payment amount, not net of refunds.
- **Freshness:** refresh can return server-cached data (`@HttpCacheTTL` 15–300 s, never invalidated; FE §4 in [09-frontend-contract.md](../../../../../../../api-audit/09-frontend-contract.md)). The "Live" sections need realtime (order/table socket events) or short polling on an uncached client.
- **On-duty count** downloads the last 100 shifts to count active ones. The rebuild needs a dedicated count, or `GET /team/shifts/current`-style data.
- **Error codes:** errors are swallowed per widget. The rebuild should tell a forbidden widget (hide it), a disabled feature (hide it), and a real failure (show it) apart. It should handle `FEATURE_DISABLED`, `FEATURE_GRACE_READONLY`, `PLAN_FEATURE_REQUIRED` and `RATE_LIMITED` (see `docs/frontend/README.md` "Rebuild requirements").
- **Role-aware widgets:** hide the On Duty widget for roles that cannot call shift history, and the table widget for verticals without `tables`.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `BIZ-DASHBOARD-MF-01` | P1 | Avg Order Value and Payments KPI cards link to `/{type}/{slug}/analytics`, which doesn't exist (404). | Link to `dashboard/analytics`. | Known issues |
| `BIZ-DASHBOARD-MF-02` | P1 | KPI deltas always compare today with yesterday, whatever period is selected. | Period-over-period comparison, or label "vs yesterday". | `/analytics/dashboard`; Known issues |
| `BIZ-DASHBOARD-MF-03` | P1 | `getDashboardStats` has no catch inside the `Promise.all`: one failure of `orders/stats` or `payments/summary` blanks the whole dashboard. | Load widgets independently; per-widget error. | `dashboard/+page.ts`; Data loaded |
| `BIZ-DASHBOARD-MF-04` | P1 | Per-widget failures are swallowed: a 403 (STAFF on shift history), a disabled feature (`tables`, `team`) and a real error all look like zero. | Hide forbidden/disabled widgets by role and feature; show real errors. Handle `FEATURE_DISABLED`, `FEATURE_GRACE_READONLY`, `PLAN_FEATURE_REQUIRED`, `RATE_LIMITED`. | Access; README Rebuild requirements |
| `BIZ-DASHBOARD-MF-05` | P1 | Mixed time bases: `orders/stats` and `payments/summary` use server-local rolling windows; `/analytics/*` use the outlet timezone; "Orders by Hour" is always today; top items for "yesterday" includes today. | One range, outlet timezone, calendar or explicitly rolling, for every widget. | Known issues; formatting.md |
| `BIZ-DASHBOARD-MF-06` | P1 | "Live" sections are server-cached 15-300 s and never invalidated; no realtime. | Realtime (order/table events) or short uncached polling. | 09-frontend-contract §4 |
| `BIZ-DASHBOARD-MF-07` | P2 | "Payments collected" is gross payment amount, shown next to net revenue. | Label gross vs net, or show net of refunds. | Known issues |
| `BIZ-DASHBOARD-MF-08` | P2 | On-duty count downloads the last 100 shifts to count active ones (wrong past 100). | Dedicated count endpoint. | Known issues |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `BIZ-DASHBOARD-SA-01` | P2 | Peak-hours widget for the selected range. | existing `GET …/orders/analytics/peak-hours`; `dashboard.ts#getPeakHours` has no caller | coverage |
| `BIZ-DASHBOARD-SA-02` | P2 | On-duty count without shift-history download. | needs backend work (current-shift count endpoint) | Known issues |
| `BIZ-DASHBOARD-SA-03` | P2 | Low-stock card: the first few items below minimum stock with their quantity, and "View all" → `inventory/stock` low-stock view. Hidden when `inventory` is off. | existing `GET …/inventory/low-stock` (feature `inventory`, any member; returns every low item, lowest stock first) | design-refs R08 |
| `BIZ-DASHBOARD-SA-04` | P2 | Revenue and orders by order source (POS, online, QR, delivery) for the range, MANAGER+ and ACCOUNTANT. | needs backend work: no endpoint groups by `orders.order_source` / `order_channel` (`analytics/*` and `orders/analytics/*` have no source split) | design-refs R09 |
| `BIZ-DASHBOARD-SA-05` | P2 | Expenses and net-profit KPIs for the range (MANAGER+, `expenses` on). Profit = net revenue − approved and paid expenses; rejected never counted. | existing `GET …/expenses/summary?startDate&endDate` (feature `expenses`, no role guard, so the UI gates it); use `approvedAmount + paidAmount` until BE-new-FIN-04 changes `totalAmount` | design-refs R08 |
| `BIZ-DASHBOARD-SA-06` | P1 | First-run launch checklist and empty dashboard (OWN/FO/MGR). Each step is derived from data: menu items exist (`GET …/menu/items?limit=1` → `total`); tax/GSTIN set (`GET …/tax/settings`); payments ready (`GET …/payment-credentials`, the 00 `FND-FR-52` readiness summary); hours set (business context `settings`); tables added (`GET …/tables/stats` → `total`, `tables` on); team invited (`GET …/team`, `team` on). Each step links to its settings or catalog page. The card goes away when every applicable step is done. | existing endpoints above (six reads). A single setup-status endpoint would be optional backend work. `GET …/onboarding` is not a source: its `completed` flags are written by the client | design-refs R14 |
| `BIZ-DASHBOARD-SA-07` | P2 | Assistant prompt on the dashboard that starts a new session with the typed question (`AGENT_ROLES`, `ai-assistant` on). | existing `POST …/agent/sessions` + `POST …/agent/sessions/:sessionId/chat`; the assistant side of the hand-off is `ASSISTANT-SA-03` | design-refs R11 |
| `BIZ-DASHBOARD-SA-08` | P2 | Next-reservation card (time, party size, table) linking to `tables/reservations`. Hidden when `reservations` is off. | existing `GET …/reservations?date=<today>&limit=` (sorted by date, then time). The card shows the first row still ahead of now; adding a `from` filter: needs backend work | design-refs R12 |
| `BIZ-DASHBOARD-SA-09` | P2 | Recent activity feed from audit logs (who changed menu, settings, refunds), MANAGER+. | needs backend work: no business-scoped audit-log read (only `GET /admin/businesses/:id/audit-logs`, super admin, and `GET /franchise/:id/audit-trail`) | design-refs R09 |
