# Monthly expenses

- **Route:** `/:business/:slug/expenses/monthly` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/expenses/monthly/+page.svelte` (+ `+page.ts`)
- **Area:** Back office / expenses

## Purpose
Read-only overview of one calendar month: totals by status, daily average, category breakdown, top five expenses, and CSV export.

## Access
- **Who:** any member. Backend: feature `expenses`. List and summary need no role; export needs super admin, franchise owner, owner or manager.
- **UI check:** none (Export is shown to everyone).
- **Redirects and guards:** `/expenses*` feature redirect. See [global/](../../../../../../global/).

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:** `month` (`YYYY-MM`; defaults to the current month in browser local time).
- **Parent layout data used:** `businessId`, `business.settings.currency`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load | `GET /business/:businessId/expenses?startDate=YYYY-MM-01&endDate=YYYY-MM-<last>` (`lib/api/expense.ts#getExpenses`) | Rows for breakdown and top 5 | **No `limit`, so the server default of 20 rows applies.** |
| load | `GET /business/:businessId/expenses/summary?startDate&endDate` (`#getExpenseSummary`) | `{totalAmount, pendingAmount, approvedAmount, paidAmount, categoryBreakdown (keyed by category name), monthlyTrend [{month, amount}]}` | Covers every expense in range, of every status. |
| load | `GET /business/:businessId/expenses/categories` | Names and colours | — |

On error the page gets zeroed summary, empty arrays and an `error` that is never shown.

## Client state
- `expenses`, `summary`, `categories`, `selectedMonth`: `$state` copies of load data, **never re-synced**.
- Derived:
  - category breakdown from the (≤ 20) loaded rows, as a percentage of `summary.totalAmount`;
  - top 5 rows by amount;
  - month-over-month change from the last two `monthlyTrend` points;
  - daily average = `summary.totalAmount / daysInMonth`.
- Persistence: none.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Previous / next month | — | `goto('?month=YYYY-MM')` | Load re-runs; the display doesn't change (bug) | — |
| Export CSV | — | `fetch('/api/business/:businessId/expenses/export?startDate&endDate')` (`#exportExpenses`) | Downloads `expenses-YYYY-MM.csv` | Toast. **Always 404 (FE-02).** |

## UI states
- Cards: Total (with the month-over-month %), Pending approval, Approved ("ready for payment"), Daily average.
- Category breakdown and top expenses each have an empty message.
- The "Monthly Trend" and "Spending by Category" charts are rendered **without data props**, so they are always empty.
- Error: falls back silently to zeros.

## Realtime
None.

## Validation rules
None (read-only).

## Navigation
- **Reached from:** expenses section nav.
- **Links / goes to:** Daily, Reports.

## Design references
Refs: [R01](../../../../../../../design-refs/R01-shell-sidebar-transactions-table.png). Adaptation rules and "don't copy" lists: [design-refs/README.md](../../../../../../../design-refs/README.md).
- **Page header (R01):** title, then the month picker (prev/next, URL `?month`, business-timezone bounds; FIN-FR-37) and Export (MANAGER+; server `expenses/export` with the status filter labelled; FIN-FR-39). The page is read-only, so there is no primary action.
- **KPI cards with deltas (R01):** total (labelled "Pending + approved + paid"; FIN-FR-38), pending, approved, paid and daily average, all from `expenses/summary`. Month-over-month deltas come from a second summary for the previous month (`EXPENSES-MONTHLY-MF-04`).
- **Table (R01):** the top 5 expenses from a server-sorted `limit=5` query. Each row links to `expenses/daily?date=<expenseDate>`.
- **Right rail (R01):** the category breakdown from `summary.categoryBreakdown`, with percentages of the server total.
- **Don't copy:** R01's signed income rows and its "Show 20 of 100" paging (this page has no full list).

## Known issues and rebuild notes
- **FE-02:** export uses a relative `/api/business/...` URL (missing `/v1`), so it 404s everywhere. Build it from the API base.
- **Stale on navigation:** `$state(data.…)` copies mean month navigation never updates the screen. Derive from `data`.
- Breakdown and top 5 use only the first 20 rows, while percentages divide by the full-month total. Use `summary.categoryBreakdown` (keyed by name) and a sorted, limited server query.
- Month-over-month is always 0%, because the summary is fetched for this month only, so `monthlyTrend` has one point. Fetch the previous month as well.
- The charts are placeholders with no data.
- **CAT-09:** the export includes pending and rejected rows. **CAT-17:** export and summary accept unbounded ranges.
- "Current month" and month boundaries use browser time, not the business timezone.
- `summary.totalAmount` includes rejected expenses (the server sums every status); decide whether the rebuild excludes them.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `EXPENSES-MONTHLY-MF-01` | P0 | Export uses a relative `/api/business/…` URL and always 404s. | Build from the API base; MANAGER+ only. | `lib/api/expense.ts:303`, FE-02 |
| `EXPENSES-MONTHLY-MF-02` | P1 | Month navigation never updates the screen (`$state` copies). | Derive from load data. | Known issues |
| `EXPENSES-MONTHLY-MF-03` | P1 | Breakdown and top 5 use the first 20 rows (no `limit`), but percentages divide by the full-month total. | Use `summary.categoryBreakdown` and a server-sorted top-N query. | Known issues |
| `EXPENSES-MONTHLY-MF-04` | P1 | Month-over-month is always 0% (summary has one trend point); charts render with no data. | Fetch the comparison period; real charts or none. | Known issues |
| `EXPENSES-MONTHLY-MF-05` | P1 | Totals and export include rejected and pending expenses unlabelled. | Exclude rejected (or show by status); label what the export contains. | CAT-09, CAT-37 |
| `EXPENSES-MONTHLY-MF-06` | P1 | Export shown to all roles; month boundaries in browser time. | Gate export to MANAGER+; business timezone. | `expense.controller.ts:205` |
| `EXPENSES-MONTHLY-MF-07` | P2 | Load errors fall back silently to zeros. | Error state. | `+page.ts` |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `EXPENSES-MONTHLY-SA-01` | P2 | Show recurring vs one-off split for the month (depends on `EXPENSES-DAILY-SA-01`). | needs backend work (no recurring filter/aggregate) | CAT-06 |
