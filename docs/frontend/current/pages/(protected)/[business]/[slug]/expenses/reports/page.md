# Expense reports

- **Route:** `/:business/:slug/expenses/reports` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/expenses/reports/+page.svelte` (+ `+page.ts`)
- **Area:** Back office / expenses

## Purpose
Expense analysis over a date range: total, monthly average, highest and lowest month, category analysis, status split. Exports to CSV or PDF, generated client-side.

## Access
- **Who:** any member. Backend: feature `expenses`; summary and categories need no role.
- **UI check:** none.
- **Redirects and guards:** `/expenses*` feature redirect. See [global/](../../../../../../global/).

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:** `startDate`, `endDate` (`YYYY-MM-DD`). Default range: the last 90 days, ending today (UTC dates).
- **Parent layout data used:** `businessId`, `business.settings.currency`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load | `GET /business/:businessId/expenses/summary?startDate&endDate` (`lib/api/expense.ts#getExpenseSummary`) | Totals by status, `categoryBreakdown` (**keyed by category name**), `monthlyTrend` | — |
| load | `GET /business/:businessId/expenses/categories` | Category names and colours | — |

On error: zeroed summary, plus an `error` that is never shown.

## Client state
- `summary`, `categories`, `startDate`, `endDate`: `$state` copies of load data, never re-synced. `dateRange` (`7d|30d|90d|1y`, default `90d`; not read from the URL). `isExporting`. `reportContentEl` is the PDF capture root.
- Derived:
  - category analysis: `categoryBreakdown` entries looked up **by id** in `categories`, with % of total and `trend` hard-coded to 0;
  - monthly average over `monthlyTrend`;
  - highest and lowest month;
  - overall trend % from the first to the last trend month.
- Persistence: none.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Change range | — | `goto('?startDate=&endDate=')` | Load re-runs; the display doesn't change (bug) | — |
| Export CSV | — | none: built client-side (`lib/utils/export#downloadCsv`). Rows: Section/Metric/Value covering summary totals, monthly average, category amounts and %, monthly trend | Downloads `expense-report-YYYY-MM-DD.csv`, toast | Toast |
| Export PDF | — | none: client-side capture of the report container (`#downloadPdf`) | Downloads `expense-report-YYYY-MM-DD.pdf`, toast | Toast |

## UI states
- Stat cards: Total (with trend), Monthly average, Highest month, Lowest month (`-` when there's no data).
- The "Expense Trend" chart shows a static "Chart will be available when analytics data is connected" message. "Spending Distribution" and "Monthly Comparison" charts render without data.
- Category analysis has an empty message. Status breakdown shows total, pending, approved and paid.
- Error: falls back silently to zeros.

## Realtime
None.

## Validation rules
None.

## Navigation
- **Reached from:** expenses section nav.
- **Links / goes to:** Daily, Monthly.

## Design references
Refs: [R07](../../../../../../../design-refs/R07-reports-generate-and-list.png). Adaptation rules and "don't copy" lists: [design-refs/README.md](../../../../../../../design-refs/README.md).
- The R07 entry for this page is the hub's Expenses quick-generate card (`dashboard/reports`, ANL-FR-29). The header here has the range picker (presets and custom, business timezone, ≤ 366 days; FIN-FR-40) and one Export CSV (server `expenses/export`, MANAGER+; `EXPENSES-REPORTS-SA-01`).
- R07's stat cards become the summary figures: total (rejected excluded; FIN-FR-38), monthly average, and the highest and lowest month from `summary.monthlyTrend`.
- **Not adopted:** R07's generated-reports list and its scheduled/downloaded counts, because expense exports are streamed, not persisted.
- **Don't copy:** PDF format chips (client PDF is removed) and the budget-vs-actual card (no FR).

## Known issues and rebuild notes
- **Category key mismatch:** the backend keys `categoryBreakdown` by category **name**, but the page looks it up by **id**, so every row is labelled "Other" and gets the fallback colour.
- **Stale on navigation:** range changes never update the screen (`$state` copies). The range picker also ignores the URL, so it resets to 90d.
- The charts are placeholders, and the category `trend` is always 0.
- PDF export rasterises the page. The rebuild should produce exports from data, not from DOM capture.
- Date defaults are UTC. Use the business timezone ([global/](../../../../../../global/)).
- The server-side CSV export (`GET …/expenses/export`, MANAGER+) isn't used here. Monthly uses it, but through a broken URL (FE-02).

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `EXPENSES-REPORTS-MF-01` | P1 | `categoryBreakdown` is keyed by name but looked up by id, so every row is "Other". | Match the backend key (or have the backend return ids). | Known issues |
| `EXPENSES-REPORTS-MF-02` | P1 | Range changes never update the screen; the range picker ignores the URL. | Derive from load data; range comes from the URL. | Known issues |
| `EXPENSES-REPORTS-MF-03` | P1 | Charts are placeholders; category `trend` hard-coded 0. | Real data or remove. | Known issues |
| `EXPENSES-REPORTS-MF-04` | P1 | Ranges are UTC and unbounded (`1y` and custom ranges hit an uncapped summary). | Business timezone; cap the range client-side to the backend limit. | CAT-17 |
| `EXPENSES-REPORTS-MF-05` | P1 | Totals include rejected expenses. | Exclude or split by status. | CAT-37 |
| `EXPENSES-REPORTS-MF-06` | P2 | PDF export rasterises the DOM. | Generate exports from data. | Known issues |
| `EXPENSES-REPORTS-MF-07` | P2 | Load errors fall back silently to zeros. | Error state. | `+page.ts` |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `EXPENSES-REPORTS-SA-01` | P2 | Server CSV export of raw rows (MANAGER+), with status filter. | existing endpoint (`GET …/expenses/export?status`) | Known issues |
