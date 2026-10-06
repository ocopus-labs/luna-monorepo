# Daily expenses

- **Route:** `/:business/:slug/expenses/daily` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/expenses/daily/+page.svelte` (+ `+page.ts`)
- **Area:** Back office / expenses

`/expenses` (`expenses/+page.ts`) has no page of its own and redirects 307 to `/expenses/daily`. `expenses/+layout.svelte` adds only a section nav: Daily · Monthly · Reports.

## Purpose
Record the expenses for one day, approve or reject pending ones, and manage expense categories.

## Access
- **Who:** staff session with membership. Backend: `@RequireBusinessFeature('expenses')` on every route.

| Capability | Backend `@BusinessRoles` | UI check |
|---|---|---|
| List / summary / categories list | any member | none |
| Create expense | owner, franchise owner, manager, staff | none (shown to viewers too) |
| Edit, approve, reject | owner, franchise owner, manager | none |
| Edit category | owner, franchise owner, manager | not exposed (`#updateExpenseCategory` unused) |
| Delete expense, delete category | owner, franchise owner | none |
| Create category | owner, franchise owner, manager | none |
| Mark paid | owner, franchise owner | not exposed |

- **Redirects and guards:** `[slug]/+layout.server.ts` redirects `/expenses*` to `dashboard?feature_disabled=expenses`. See [global/](../../../../../../global/) (permissions, feature gating, errors).

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:** `date` (`YYYY-MM-DD`, defaults to today as a **UTC** date), `page` (default 1), `limit` (default 20, clamped 1–100).
- **Parent layout data used:** `businessId`, `business.settings.currency`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (`depends('app:expenses')`) | `GET /business/:businessId/expenses?startDate=D&endDate=D&limit&offset` (`lib/api/expense.ts#getExpenses`) | `{expenses, total}` for the day | On error: empty list plus an `error` that is never shown. |
| load | `GET /business/:businessId/expenses/categories` (`#getExpenseCategories`, active only) | `{categories}` | — |

## Client state
- `expenses`, `categories` and `selectedDate` are `$state` copies of load data. **They're set once and never re-synced** (see Known issues).
- Derived: `dailyTotal` = Σ amount over the loaded rows; `categoryTotals` per category, non-zero only. Both cover the current page only.
- Add form: `title, description (no input), categoryId, amount, paymentMethod (default cash), vendorName, receiptNumber, notes`.
- Category form: `name, color` (one of 10 preset hex colours, default `#6366f1`), `description`.
- Payment methods: `cash, card, upi, bank_transfer, cheque, other`. Statuses: `pending, approved, rejected, paid`.
- Persistence: none.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Change date | — | `goto('?date=…')` + `invalidate('app:expenses')` | Load re-runs, but the list stays on the old day (bug) | — |
| Add expense | title, amount > 0, category | `POST /business/:businessId/expenses` (`lib/api/expense.ts#createExpense`) `{categoryId, title, amount, expenseDate: selectedDate, paymentMethod, vendorName?, receiptNumber?, notes?}` | Appended locally (status `pending`), toast, form reset | Toast via `userFriendlyError` |
| Edit expense | — | `PATCH /business/:businessId/expenses/:id` (`#updateExpense`) `{title, description, amount, paymentMethod, vendorName, notes}`. Category, date and receipt can't be edited. | Replaced locally | Toast |
| Delete expense | — (**no confirm**) | `DELETE /business/:businessId/expenses/:id` (`#deleteExpense`) | Removed locally | Toast |
| Approve | status `pending` | `POST …/expenses/:id/approve` `{}` (`#approveExpense`) | Row replaced | Toast (400 if not pending) |
| Reject | status `pending`; confirm dialog with required reason | `POST …/expenses/:id/reject` `{reason}` (`#rejectExpense`) | Row replaced | Toast |
| New category | name non-empty | `POST /business/:businessId/expenses/categories` `{name, color, description?}` (`#createExpenseCategory`) | Appended, auto-selected in the add form | Toast |
| Delete category | inside the category dialog (**no confirm**) | `DELETE …/expenses/categories/:id` (`#deleteExpenseCategory`) | Removed; clears the add-form selection if it was selected | Toast |
| Paginate | `totalPages > 1` | `goto('?page=&limit=&date=…')` | Reload | — |

## UI states
- Empty: "No expenses for this day"; the category summary says "No expenses for this day".
- Error: falls back silently to empty.
- Forbidden: shown only as 403 toasts (no client gating).

## Realtime
None. After a mutation the list is patched locally from the response; it is not refetched.

## Validation rules
- Client: title and amount > 0 required, category required; amount input `min=0 step=0.01`; reject reason required.
- Server (`create-expense.dto.ts`): `title` max 100, `description` max 500, `amount ≥ 0.01`, `paymentMethod` enum, `vendorName` max 100, `receiptNumber` max 50, `receiptUrl` URL, plus recurring fields `isRecurring`, `recurringFrequency` (`DAILY`/`WEEKLY`/`MONTHLY`/`YEARLY`), `recurringEndDate` (also accepted by `UpdateExpenseDto`). Server does not stop the creator approving their own expense (CAT-37).

## Navigation
- **Reached from:** sidebar Expenses (`/expenses` → here); bottom nav Expenses; section nav.
- **Links / goes to:** Monthly, Reports (section nav).

## Design references
Refs: [R01](../../../../../../../design-refs/R01-shell-sidebar-transactions-table.png). Adaptation rules and "don't copy" lists: [design-refs/README.md](../../../../../../../design-refs/README.md).
- **Page header (R01):** title, then the day picker (URL `?date`, business timezone; FIN-FR-29), Export (MANAGER+; `GET …/expenses/export` for that day, URL from the API base; FIN-FR-39) and one primary "Add expense" (OWN/FO/MGR/STAFF; hidden for VIEWER and ACCOUNTANT).
- **KPI cards (R01):** day total, pending and approved/paid from `GET …/expenses/summary?startDate=D&endDate=D` (FIN-FR-30), never summed from the visible page. The delta vs the previous day is `EXPENSES-DAILY-SA-07`.
- **Table (R01):**
  - Columns: category (name and colour), title and vendor, amount (₹, `en-IN`), payment method (`EXPENSE_PAYMENT_METHODS` labels), status pill (domain status map) and creator.
  - Row menu: Edit, Approve and Reject for MANAGER+ (never on the user's own expense); Mark paid and Delete for owners, with a confirm.
  - Page size and numbered pagination use the server `total`.
  - Status/category filters and sortable columns are `EXPENSES-DAILY-SA-06`.
- **Right rail (R01):** the category breakdown, from `summary.categoryBreakdown` (keyed by name) rather than from the page's rows.
- **Don't copy:** R01's signed income/expense mix (this page shows expenses only). The plan card and wallet selector belong to the app shell.

## Known issues and rebuild notes
- **Stale list on navigation:** `expenses`/`categories` are `$state(data.…)`. Changing the date or the page re-runs the load, but the reused component keeps the first day's rows. Derive from `data`.
- **Pagination drops the date:** the links build `date=${{ selectedDate }}`, which serialises as `[object Object]`.
- Daily total and category totals cover only the current page (20 rows). Use `GET /expenses/summary` for the day.
- "Today" is the browser's UTC date, not the business timezone ([global/](../../../../../../global/) formatting/time).
- No role gating: hide edit/approve/reject from staff and viewers, delete from non-owners, and create from viewers.
- Deleting an expense or a category has no confirmation.
- **CAT-06:** recurring expenses exist server-side (DTO fields plus the 1 AM `expense:recurring` cron, whose period maths were rewritten in the Phase 2 infra batch), but this UI can't create or edit a recurring expense. Add it to the add/edit form.
- Mark-paid (`POST …/expenses/:id/mark-paid`, owners only, `#markExpenseAsPaid`), the pending queue (`GET …/expenses/pending`, MANAGER+, `#getPendingExpenses`), single reads (`#getExpenseById`, `#getExpenseCategoryById`) and category edit (`#updateExpenseCategory`) exist in `lib/api/expense.ts` but nothing calls them.
- Pagination bug confirmed: `+page.svelte:464,472` interpolate `${{ selectedDate }}`.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `EXPENSES-DAILY-MF-01` | P0 | List and categories are `$state(data…)` copies, so changing the date or page shows the first day's rows. Entries get added against a day the user isn't looking at. | Derive from load data; the visible list always matches the selected date. | `+page.svelte:52` |
| `EXPENSES-DAILY-MF-02` | P1 | Pagination links serialise the date as `[object Object]`. | Keep `date` in pagination URLs. | `+page.svelte:464,472` |
| `EXPENSES-DAILY-MF-03` | P1 | Daily and category totals cover only the current page (20 rows). | Use `GET …/expenses/summary` for the day. | Known issues |
| `EXPENSES-DAILY-MF-04` | P1 | "Today" is the browser's UTC date, not the business timezone. | Business-timezone dates. | `+page.ts` |
| `EXPENSES-DAILY-MF-05` | P1 | No role gating: viewers see create; staff see edit/approve/reject; non-owners see delete. All 403. | Gate per the Access table. | `expense.controller.ts` |
| `EXPENSES-DAILY-MF-06` | P1 | Load errors fall back silently to an empty day. | Error state distinct from empty; handle `FEATURE_DISABLED` / `FEATURE_GRACE_READONLY`. | `+page.ts` |
| `EXPENSES-DAILY-MF-07` | P1 | Delete expense and delete category have no confirmation. | Confirm destructive actions. | Known issues |
| `EXPENSES-DAILY-MF-08` | P2 | Creator can approve their own expense (server allows it). | Hide Approve on own expenses (and ask backend to enforce). | CAT-37 |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `EXPENSES-DAILY-SA-01` | P1 | Recurring-expenses UI: set `isRecurring`, `recurringFrequency` (DAILY/WEEKLY/MONTHLY/YEARLY) and `recurringEndDate` on create/edit; show which rows are recurring templates vs. auto-generated; stop a recurrence. | create/edit: existing (DTO fields, `expense:recurring` cron, CAT-06 fixed); a "list recurring templates" filter: needs backend work (`GET …/expenses` has no `isRecurring` query) | CAT-06, CAT-23 |
| `EXPENSES-DAILY-SA-02` | P1 | Pending-approval queue for managers (`#getPendingExpenses`). | existing endpoint (`GET …/expenses/pending`, MANAGER+) | coverage |
| `EXPENSES-DAILY-SA-03` | P1 | Mark paid for owners (`#markExpenseAsPaid`). | existing endpoint (`POST …/expenses/:id/mark-paid`) | coverage |
| `EXPENSES-DAILY-SA-04` | P2 | Edit category (`#updateExpenseCategory`), edit category/date/receipt on an expense, receipt upload (`receiptUrl`). | existing endpoints / DTO fields | coverage |
| `EXPENSES-DAILY-SA-05` | P2 | Expense detail view (`#getExpenseById`). | existing endpoint | coverage |
| `EXPENSES-DAILY-SA-06` | P2 | Status and category filter on the day list (R01 filter), kept in the URL. | existing `GET …/expenses?status&categoryId`. Sortable columns: needs backend work (`findAll` always orders by `expenseDate desc`; no sort param) | design-refs R01 |
| `EXPENSES-DAILY-SA-07` | P2 | Day KPI deltas vs the previous day. | existing: a second `GET …/expenses/summary` for the previous day | design-refs R01 |
