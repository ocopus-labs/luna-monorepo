# Custom report builder

- **Route:** `/[business]/[slug]/dashboard/reports/builder` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/dashboard/reports/builder/+page.svelte` (+ `+page.ts`)
- **Area:** `(protected)/[business]/[slug]` / Dashboard → Reports → Builder

## Purpose
A 4-step wizard: pick metrics → pick dimensions → set optional filters → run. It shows a totals summary, a breakdown over the first dimension, and a results table. The user can export CSV and save, share, re-run or delete report configurations.

## Access
- **Who:** signed-in member. Backend `ReportBuilderController` has class-level `@BusinessRoles(RESTAURANT_OWNER, FRANCHISE_OWNER, MANAGER)` on every route (dimensions, metrics, query, saved CRUD). There is no feature gate.
- **UI:** no role check and no nav entry. Other roles reach an empty wizard (load fails → no metrics/dimensions).
- **Redirects and guards:** parent layout only ([permissions-and-features.md](../../../../../../../global/permissions-and-features.md)).

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:** none.
- **Parent layout data used:** `businessId`, `business.settings.currency`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load | `GET /business/:businessId/analytics/reports/dimensions` (`report-builder.ts#getReportDimensions`) | `{key,label,description}[]`: date, menuItem, category, staff, paymentMethod, hour, dayOfWeek | Static list server-side |
| load | `GET /business/:businessId/analytics/reports/metrics` (`report-builder.ts#getReportMetrics`) | `{key,label,description,format}[]`: revenue, orderCount, avgOrderValue, itemQuantity, discountTotal, taxTotal (`format` number/currency/percentage) | Static |
| load | `GET /business/:businessId/analytics/reports/saved` (`report-builder.ts#getSavedReports`) | Reports the user created plus reports marked shared | — |

All three share one `Promise.all`. Any failure leaves all lists empty and sets `error`, which is not rendered. Paths are verified in `routes.json`.

## Client state
- `currentStep` (1–4). `selectedMetrics` and `selectedDimensions` are `Set<string>`.
- Filter fields:
  - `filterStartDate`, `filterEndDate`: date inputs.
  - `filterCategory`, `filterStaffId`, `filterPaymentMethod`: free text.
- `result: ReportResult|null` with `{columns[{key,label,format}], rows[], totals{}, meta{dimensions,metrics,rowCount,executedAt}}`. `isLoading`, `isSaving`.
- Save form: `showSaveInput`, `reportName`, `reportIsShared`.
- `savedReports` is seeded from load and then updated locally.
- Derived:
  - `currentConfig` = `{metrics, dimensions, filters{only non-empty}}`.
  - Chart rows: label = the first dimension's value (`'N/A'` when null), plus one numeric field per metric.
  - Chart series: up to 4, one per metric, labelled from the metric definitions.
- Persistence: none. The wizard state is lost on navigation.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Toggle metric / dimension | — | — | Updates the selection | — |
| Next / step indicator | Step 2 needs ≥1 metric. Step 3 needs ≥1 dimension. Indicator steps beyond `current+1` are disabled. | Entering step 4 calls `runQuery` | — | — |
| Run / Re-run | step 4 | `POST /business/:businessId/analytics/reports/query` body `ReportQueryConfig` (`report-builder.ts#executeReportQuery`) | `result` is set | Toast "Failed to run report query". `result` stays null. |
| Save Report → Save | name non-blank (button disabled otherwise) | `POST /business/:businessId/analytics/reports/saved` `{name, config, isShared}` (`#saveReport`) | Report prepended to the list, toast, form closed | Toast "Failed to save report" |
| Run saved report | — | Restores the config into the wizard, jumps to step 4, then `GET /business/:businessId/analytics/reports/saved/:reportId/run` (`#runSavedReport`) | `result` is set | Toast "Failed to run saved report" |
| Delete saved report | — (**no confirmation**) | `DELETE /business/:businessId/analytics/reports/saved/:reportId` (`#deleteSavedReport`) | Removed locally, toast | Toast. The server 404s ("not owned by you") for shared reports the user didn't create. |
| Export CSV | `result` present | Client-side `downloadCsv('custom-report.csv')`: header = column labels, then all rows, then a TOTAL row (totals per metric) | Toast "CSV exported" | — |
| Back to Reports | — | `goto(pathname without '/builder')` | — | — |

## UI states
- **Loading:** a "Running report query..." placeholder in step 4.
- **No result:** "No results yet — Click Re-run".
- **Results:**
  - KPI tiles: the row count, plus one total per metric, formatted by the metric's format.
  - The breakdown chart only renders when there are 1–50 rows.
  - The table has a TOTAL row.
- **Saved reports list:** shown only on steps 1–3 and only when non-empty. Each entry shows its metric and dimension counts and a "Shared" marker.
- **Load error / forbidden:** the wizard renders with no options, so step 1 cannot proceed. No message is shown.
- **Offline / feature-disabled:** not handled ([errors.md](../../../../../../../global/errors.md)).

## Realtime
None.

## Validation rules
- **Client:** ≥1 metric and ≥1 dimension. Save requires a trimmed name.
- **Server (`ReportQueryDto`):**
  - `metrics` and `dimensions` are non-empty string arrays from the allowed key sets (otherwise 400 `Invalid metric/dimension: x`).
  - Filters: `startDate`/`endDate` are ISO dates; `category`, `staffId`, `paymentMethod` and `orderStatus` are strings.
  - Results are limited to 1000 rows.
- **Server errors:** a query failure returns 400 "Failed to execute report query".

## Navigation
- **Reached from:** URL only. No page links here.
- **Links / goes to:** `dashboard/reports`.

## Design references
Refs: [R07](../../../../../../../../design-refs/R07-reports-generate-and-list.png). Adaptation rules and "don't copy" lists: [design-refs/README.md](../../../../../../../../design-refs/README.md).
- R07's "Generate custom report" lands here from the hub (ANL-FR-31). The 4-step wizard stays. Metrics and dimensions come from `analytics/reports/metrics` / `dimensions`.
- R07's generated-reports table becomes the saved-report list (`GET …/analytics/reports/saved`): name, creator, shared, created on. The row menu has Run (uncached `saved/:reportId/run`, ANL-FR-33) and, for the creator only, Delete (ANL-FR-35). No status or format column: runs are synchronous and not stored, and the only format is a CSV of the shown result (ANL-FR-36).
- **Don't copy:** stat cards (total, downloaded, scheduled) and scheduling. There is no backend for them, and scheduling is a PRD 14 non-goal.

## Known issues and rebuild notes
- **Saved-run caching:** `runSavedReport` is a browser GET through the shared client, so it is **cached for 30 s by URL**. Re-running a saved report within 30 s returns the old result ([api-client.md](../../../../../../../global/api-client.md); FE §4 in [09-frontend-contract.md](../../../../../../../../../api-audit/09-frontend-contract.md)).
- **Filters:**
  - The `paymentMethod` filter is accepted by the DTO but **ignored** by the backend `buildWhereClauses`.
  - `staffId` expects a raw user id typed by hand, and `category` is free text that must match exactly.
  - `endDate` is compared as `<= 'YYYY-MM-DD'::timestamptz` (midnight), so the end day is effectively excluded.

  The rebuild should use pickers (staff, category, method) and send an inclusive end.
- **Revenue semantics:** the `revenue` metric = `SUM(pricing.total)` of every non-cancelled order. That includes unpaid and active orders, and refunds are not netted. `avgOrderValue` and `discountTotal` use `SUM(DISTINCT …)` on the item join, which under-counts equal values. These conflict with the net-revenue rule (gross − refunds, refunded orders kept). Flag for the backend, and the rebuild should label the figures accurately.
- **Missing options:** no `orderStatus` or sort UI, although the DTO supports `orderStatus` and `sortBy`. No update of a saved report (create/delete only).
- **Delete:** add a confirmation, and only offer delete for reports the user owns (`createdBy`).
- **Errors:** `error` from load is dead. Show it, and gate the page for manager+ in the UI.
- **Labels:** `staff`/`menuItem` labels are restaurant-specific. Use vertical labels ([business-context.md](../../../../../../../global/business-context.md)).

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `DASHBOARD-REPORTS-BUILDER-MF-01` | P1 | `runSavedReport` is a browser GET through the 30 s client cache: re-running within 30 s returns the old result. | Uncached run. | api-client.md; §4 |
| `DASHBOARD-REPORTS-BUILDER-MF-02` | P1 | `revenue` metric = `SUM(pricing.total)` of every non-cancelled order (unpaid included, refunds not netted); `avgOrderValue`/`discountTotal` use `SUM(DISTINCT …)` and under-count. | Backend aligns with net revenue; UI labels figures accurately. | Known issues |
| `DASHBOARD-REPORTS-BUILDER-MF-03` | P1 | `paymentMethod` filter accepted but ignored by `buildWhereClauses`; `endDate` excludes the end day. | Backend applies the filter; UI sends an inclusive end. | Known issues |
| `DASHBOARD-REPORTS-BUILDER-MF-04` | P1 | No role gate or nav entry: non-managers get an empty wizard; load `error` is dead state. | Gate manager+; error state. | Access |
| `DASHBOARD-REPORTS-BUILDER-MF-05` | P2 | `staffId` is a hand-typed user id; `category` free text. | Pickers for staff, category, method. | Known issues |
| `DASHBOARD-REPORTS-BUILDER-MF-06` | P2 | Delete has no confirmation and is offered on reports the user doesn't own. | Confirm; only for `createdBy` = user. | Known issues |
| `DASHBOARD-REPORTS-BUILDER-MF-07` | P2 | `staff`/`menuItem` labels are restaurant-specific. | Vertical labels. | business-context.md |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `DASHBOARD-REPORTS-BUILDER-SA-01` | P2 | `orderStatus` filter and sort UI. | existing DTO fields `orderStatus`, `sortBy` | Known issues |
| `DASHBOARD-REPORTS-BUILDER-SA-02` | P2 | Edit a saved report. | needs backend work (no update route) | routes.json |
