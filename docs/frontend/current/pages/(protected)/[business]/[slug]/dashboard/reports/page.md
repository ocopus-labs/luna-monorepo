# Reports

- **Route:** `/[business]/[slug]/dashboard/reports` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/dashboard/reports/+page.svelte` (+ `+page.ts`)
- **Area:** `(protected)/[business]/[slug]` / Dashboard → Reports

## Purpose
A period sales report: summary KPIs, tax and discount totals, a daily ledger, payment reconciliation, top items and staff performance. It can be exported as a CSV/PDF of this view. The page also has a "Quick Export" grid with six downloadable reports (sales, inventory, staff, tax, expenses, customers).

## Access
- **Who:** signed-in member. Nav shows it to `owner`/`restaurant_owner`/`manager` (`MANAGE_ROLES`). No route-level role guard.
- **Backend:**
  - `GET /analytics/report` requires RESTAURANT_OWNER/FRANCHISE_OWNER/MANAGER. Because all four load calls share one `Promise.all`, **any other role gets an all-zero page**.
  - Quick-export endpoints are SUPER_ADMIN/FRANCHISE_OWNER/RESTAURANT_OWNER/MANAGER.
  - `inventory/export` also requires feature `inventory`, `expenses/export` feature `expenses`, `team/export` feature `team`, and `customers/export` the class-level `CUSTOMER_PII_ROLES`.
- **Redirects and guards:** parent layout only ([permissions-and-features.md](../../../../../../global/permissions-and-features.md)).

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:**
  - `period`: `today` | `yesterday` | `week` | `month` | `quarter` | `year` (default `month`).
  - `startDate` / `endDate` (`YYYY-MM-DD`) are passed through by `load`. There is no UI to set them, and changing the period drops them.
- **Parent layout data used:** `businessId`, `business.settings.currency`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load | `GET /business/:businessId/analytics/report?period&startDate&endDate` (`analytics.ts#getFullReport`) | `report.dailyTrend[]`, `report.staffPerformance[]` (also `salesSummary`, `paymentMethods`, `topItems`, unused here) | Manager+. TTL 120 s. |
| load | `GET /business/:businessId/analytics/sales?…` (`analytics.ts#getSalesSummary`) | `summary` {totalRevenue, totalOrders, averageOrderValue, totalTax, totalDiscount, netRevenue} | TTL 60 s. |
| load | `GET /business/:businessId/analytics/top-items?…&limit=10` (`analytics.ts#getTopSellingItemsAnalytics`) | Top 10 `{itemName, category, quantitySold, revenue}` | TTL 120 s. |
| load | `GET /business/:businessId/analytics/payments?…` (`analytics.ts#getPaymentMethodBreakdown`) | `{method, count, amount, percentage}[]` | TTL 60 s. |

All four share one `Promise.all` with no per-call catch. Any failure returns zeroed `salesSummary`, empty lists and `error` (never rendered). Windows use the outlet timezone and are rolling (`month` = the 1st of last month → today; `week` = the last 7 days). Calls use SvelteKit `fetch`, so there is no client cache ([api-client.md](../../../../../../global/api-client.md)).

## Client state
- `report`, `salesSummary`, `topItems`, `paymentBreakdown`, `period`: `$state` **seeded once from `data`** (see Known issues).
- `reportContentEl` (DOM ref to the report section, used for PDF).
- `isExporting` (header PDF), `downloadingReport` (title of the quick export in progress).
- `reportPeriods` / `reportFormats`: per quick-export card, default `month` / `pdf`. The card period options are week/month/quarter/year.
- Derived: ledger totals (sum of orders and revenue, total ÷ orders for average), payment totals (sum of count and amount, share fixed at "100 %").
- Persistence: none.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Change period | — | `goto('?period=…')` (pushes history; drops other params) | Load reruns, **but the displayed numbers do not update** (only labels change) | — |
| Header "PDF" | report section rendered | client-side `downloadPdf(reportContentEl, 'report-<period>-<today>.pdf')` (html2pdf, A4 portrait) | Toast "PDF report downloaded successfully" | Toast "Failed to export PDF report" |
| Header "CSV" | — | client-side `downloadCsv('report-<period>-<today>.csv')`, columns `Section,Metric,Value`; rows for Sales Summary, Daily Sales (3 rows/day), Top Items (revenue + qty), Payment Methods (amount, count, %), Staff Performance (revenue, orders, avg). UTF-8 BOM. | Toast success | Toast error |
| Quick export, format PDF | — | the **same full-page PDF** as the header, named `<title-slug>-<today>.pdf`. The card's period is ignored. | Toast "<title> PDF downloaded" | "Report content not available…" |
| Quick export "Sales Report" CSV | — | `GET /api/business/:businessId/orders/export?startDate&endDate` (`order.ts#exportOrders`, raw `fetch`) | `downloadBlob` `sales-report-<today>.csv` | Toast "Failed to download Sales Report…" (**always fails today, FE-02**) |
| "Inventory Report" CSV | — | `GET /api/business/:businessId/inventory/export` (`inventory.ts#exportInventory`). The period is ignored. | `inventory-report-<today>.csv` | FE-02 404 |
| "Staff Performance" CSV | — | `GET /api/business/:businessId/team/export` (`team.ts#exportTeamMembers`). This is the team roster, not performance. The period is ignored. | `staff-performance-<today>.csv` | FE-02 404 |
| "Tax Summary" CSV | — | `GET /api/business/:businessId/tax/export?from&to&format=csv` (`tax.ts#exportTaxReport`) | `tax-summary-<today>.csv` | **FE-03 404** |
| "Expense Report" CSV | — | `GET /api/business/:businessId/expenses/export?startDate&endDate` (`expense.ts#exportExpenses`) | `expense-report-<today>.csv` | FE-02 404 |
| "Customer Insights" CSV | — | `GET /api/business/:businessId/customers/export` (`customer.ts#exportCustomers`). This is the customer list (PII), and the period is ignored. | `customer-insights-<today>.csv` | FE-02 404 |

The backend routes for the quick exports exist at `/api/v1/business/:businessId/{orders,inventory,team,tax,expenses,customers}/export` (verified in `routes.json`). Only the URL prefix is wrong. Quick-export date ranges are computed client-side in **browser-local time and serialised with `toISOString()`**, so the dates can shift a day for UTC+ zones.

## UI states
- **Loading:** blocking load. Quick-export buttons are disabled while their own download runs, and the header PDF reads "Exporting...".
- **Error / forbidden:** shown as zero KPIs and the empty messages "No payment data for this period" and "No sales data for this period". The ledger and staff sections are hidden. `data.error` is never shown.
- **Empty:** the daily ledger and staff performance are hidden when empty. Payment and top-item tables show the empty messages above.
- **Feature-disabled:** quick-export cards for disabled features (inventory, expenses, team) are still offered and would 403 `FEATURE_DISABLED` once FE-02 is fixed.
- **Offline:** see [offline.md](../../../../../../global/offline.md). Exports fail with a toast.

## Realtime
None.

## Validation rules
None client-side. Server: `days`/window ≤ 366, valid ISO dates.

## Navigation
- **Reached from:** sidebar "Dashboard → Reports", bottom-nav "Money → Reports". The builder's "Back to Reports".
- **Links / goes to:** none. The page has **no link to `reports/builder` or `reports/gst`**, so both are reachable only by URL.

## Design references
Refs: [R07](../../../../../../../design-refs/R07-reports-generate-and-list.png). Adaptation rules and "don't copy" lists: [design-refs/README.md](../../../../../../../design-refs/README.md).
- **Header (R07):** title and period. Then "Custom report" → `reports/builder`, which has no link today (ANL-FR-31). Then "Ask the assistant", only for `AGENT_ROLES` with `ai-assistant` on (`DASHBOARD-REPORTS-SA-05`).
- **Quick-generate cards (R07)** are the ANL-FR-29 export catalogue, not R07's statements: Sales; GST summary (opens `reports/gst`, `gst_india` only); Expenses; Inventory (labelled as a snapshot); Team roster; Customer list (confirms the PII). Each card's "Generate" downloads the server export for the screen range. A card is not shown when its role or feature is missing.
- **Stat cards (R07):** omit "Total / Downloaded / Scheduled reports" and "Last generated". These exports are streamed and never recorded, and scheduling is a PRD 14 non-goal. Only counts an API returns may appear.
- **Generated / saved list (R07):** only two lists exist server-side. Saved builder reports are `DASHBOARD-REPORTS-SA-03`; accounting exports, persisted with a status, are `DASHBOARD-REPORTS-SA-04`. Rows show name, range, format, created on and status. The row menu offers Run or Download, and Delete only for the creator.
- **Don't copy:** balance sheet, cash flow, budget vs actual, and "Scheduled" status chips.

## Known issues and rebuild notes
- **Stale data after a period change (bug):** `report`/`salesSummary`/`topItems`/`paymentBreakdown` are `$state(data.x)`, which only captures the initial value. Because `goto` stays on the same component, changing the period updates the labels but **keeps the old numbers**. CSV/PDF then export stale data under the new period name. Derive these values from `data`.
- **FE-02 / FE-03** ([09-frontend-contract.md](../../../../../../../../api-audit/09-frontend-contract.md)): every quick-export CSV uses a relative `/api/business/...` path (no `/v1`, not `PUBLIC_API_BASE`) and 404s. Build export URLs from the API base (README "Rebuild requirements").
- **Quick export issues:**
  - The PDF option ignores both the card and the period: it prints the on-screen report.
  - "Staff Performance" exports the roster, and "Customer Insights" exports raw customer PII.
  - Inventory, team and customer exports ignore the period.
  - Exports for disabled features are still offered.

  Redesign the exports as typed server reports, gated by role and feature.
- **Metric semantics (server):**
  - `analytics/sales` `totalRevenue` = gross `pricing.total` of all non-cancelled orders, including unpaid and active ones, with refunds not netted.
  - `netRevenue` = revenue − tax. The UI labels it "after tax & discounts", which is wrong: discounts are already inside `total`.

  This conflicts with the verified rule that revenue is net (gross − refunds) and that refunded orders (`partially_refunded`/`refunded`) must stay in reports with refunds shown. The rebuild should show gross, refunds and net separately, and needs the backend to align `/analytics/sales` and `/analytics/report` with `sumNetRevenue`.
- **Labels:** period labels say "This Week/Month/Quarter/Year", but the windows are rolling. Either rename them or switch the backend to calendar windows.
- **Feature gate not enforced:** the registry's `analytics` feature lists `/dashboard/reports`, but neither the backend nor `ROUTE_FEATURE_MAP` enforces it (see the [analytics page](../analytics/page.md)).
- **Errors:** handle `error` (show it with retry). Hide the page or sections for roles below manager instead of rendering zeros. Handle `FEATURE_DISABLED` / `RATE_LIMITED` on exports.
- **Freshness:** server TTL 60–120 s ([09-frontend-contract.md](../../../../../../../../api-audit/09-frontend-contract.md) §4).
- **Delivery:** client PDF via html2pdf/html2canvas includes a CSS colour-conversion workaround (oklch). A server-generated PDF would be more reliable.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `DASHBOARD-REPORTS-MF-01` | P0 | Report values are `$state(data.x)` snapshots: changing the period updates labels but keeps the old numbers, and CSV/PDF export stale data under the new period name. | Derive from `data`; exports use the shown period. | Known issues |
| `DASHBOARD-REPORTS-MF-02` | P1 | Every quick-export CSV uses relative `/api/business/...` and 404s. | Build export URLs from the API base. | FE-02, FE-03 |
| `DASHBOARD-REPORTS-MF-03` | P1 | `/analytics/sales` `totalRevenue` is gross `pricing.total` of every non-cancelled order (unpaid and active included, refunds not netted); `netRevenue` = revenue − tax but labelled "after tax & discounts". | Show gross, refunds and net separately; backend must align `/analytics/sales` and `/analytics/report` with `sumNetRevenue`. | `analytics.service.ts:186-200`; FIX-LOG Payments |
| `DASHBOARD-REPORTS-MF-04` | P1 | `/analytics/report` is manager+ and shares one `Promise.all` with no catch, so other roles get an all-zero page; `error` never rendered. | Gate page to manager+; independent loads; error state. | Access |
| `DASHBOARD-REPORTS-MF-05` | P1 | Quick exports: PDF ignores card and period; "Staff Performance" exports the roster; "Customer Insights" exports raw customer PII; inventory/team/customer exports ignore the period; disabled-feature exports still offered. | Typed server reports gated by role (customer export `CUSTOMER_PII_ROLES`) and feature. | Known issues; pii-and-compliance |
| `DASHBOARD-REPORTS-MF-06` | P1 | Feature `analytics` not enforced (see `DASHBOARD-ANALYTICS-MF-04`). | Enforce. | feature-registry.ts |
| `DASHBOARD-REPORTS-MF-07` | P2 | Labels say "This Week/Month/Quarter/Year" but windows are rolling. | Rename or calendar windows. | Known issues |
| `DASHBOARD-REPORTS-MF-08` | P2 | Client PDF via html2pdf with an oklch workaround. | Server-generated PDF. | Known issues |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `DASHBOARD-REPORTS-SA-01` | P2 | Generate/view the stored daily analytics snapshot for a date (manager+). | existing `GET …/analytics/daily/:date`, `POST …/analytics/daily/generate`; `analytics.ts#getDailyAnalytics`, `#generateDailyAnalytics` have no caller | coverage |
| `DASHBOARD-REPORTS-SA-02` | P2 | Handle `FEATURE_DISABLED` / `RATE_LIMITED` on exports. | existing guard codes | README Rebuild requirements |
| `DASHBOARD-REPORTS-SA-03` | P2 | "Saved reports" list on the hub (name, creator, shared, created on). Run opens the result in `reports/builder`. MANAGER+. | existing `GET …/analytics/reports/saved`, `GET …/analytics/reports/saved/:reportId/run` (OWN/FO/MGR) | design-refs R07 |
| `DASHBOARD-REPORTS-SA-04` | P2 | Generated-exports history (R07 table): accounting exports with provider, range, format, generated on, status (`generating`/`ready`/`failed`/`downloaded`) and re-download. Doubles as the ACCOUNTANT entry. | existing `GET …/accounting/exports`, `GET …/accounting/exports/:id/download` (OWN/FO/MGR/ACCOUNTANT). Sales/GST/expense/inventory exports are streamed and not persisted; listing them needs backend work (an export-run record) | design-refs R07 |
| `DASHBOARD-REPORTS-SA-05` | P2 | "Ask the assistant" header action that opens a new assistant session. | existing `POST …/agent/sessions` (`AGENT_ROLES`, feature `ai-assistant`) | design-refs R07 |
