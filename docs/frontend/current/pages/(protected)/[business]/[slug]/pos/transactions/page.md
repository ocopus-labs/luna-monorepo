# POS: Transactions

- **Route:** `/[business]/[slug]/pos/transactions` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/pos/transactions/+page.svelte` (+ `+page.ts`)
- **Area:** Tenant app / POS

## Purpose
A paginated list of payment records (payments, not orders) with status and method filters, a search over the current page, a CSV export of the current page, and a link to each payment's order.

## Access
- **Who:** staff session, business member.
  - Backend `GET /payments` and `GET /payments/summary` have **no `@BusinessRoles`** and no feature gate, so any business member, VIEWER included, can call them.
  - The UI has no role check either. The sidebar entry is POS → Transactions, with no `allowedRoles`.
- **Redirects and guards:** the parent `[slug]` layout only. See [permissions-and-features](../../../../../../global/permissions-and-features.md).

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:**

| Name | Meaning | Default |
|---|---|---|
| `page` | 1-based page number, minimum 1 | 1 |
| `limit` | Page size, from 1 to 100 | 20 |
| `status` | `completed`, `pending`, `refunded` or `failed` (the UI options; anything is passed through) | all |
| `method` | `card`, `cash`, `upi`, `net_banking`, `wallet`, `razorpay` or `stripe` | all |

- **Parent layout data used:**
  - `business.id`
  - `business.settings.currency`, used for formatting. See [formatting](../../../../../../global/formatting.md).

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (universal `+page.ts`, `depends('app:transactions')`) | `GET /business/:businessId/payments?limit&offset&status&method` (`lib/api/payment.ts#getPayments`) | Page of payments plus `total` | Called with the SvelteKit `fetch`, so it **bypasses** the 30s client GET cache (see [api-client](../../../../../../global/api-client.md)). Offset is (page − 1) × limit. The backend also accepts `fromDate` and `toDate`, but they are unused. |
| load | `GET /business/:businessId/payments/summary` (`getPaymentSummary`) | `pendingAmount` card | There is no date param, so the backend uses **today**, with the day boundaries in server-local time. Only `pendingAmount` is shown. |

If either call fails, both results are replaced by empty data. Nothing tells the user an error occurred.

## Client state
- `searchQuery`: text filter over the **current page only**. It matches `paymentNumber`, `orderNumber` or `customerInfo.name`, case-insensitive.
- `filteredPayments`: derived from the search.
- `totalAmount`: derived. It is Σ `completed` amounts minus Σ `refunded` amounts, over `filteredPayments`.
- The average is `totalAmount / filteredPayments.length`.
- `isRefreshing`.
- **Persistence:** none. Filters live in the URL.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Refresh | — | `invalidate('app:transactions')` re-runs load | List updated | Silent (empty list) |
| Export | — | none (client CSV) | Downloads `transactions-YYYY-MM-DD.csv`. Columns: Payment ID, Order Number, Customer, Method, Amount, Status, Date (ISO). **Current page plus search only.** | — |
| Search | — | none | Filters the current page | — |
| Filter by status or method | — | `goto('?…&page=1')` → load | — | — |
| Paginate (Previous, Next, up to 5 page numbers in a window around the current page) | `totalPages > 1` | `goto('?page=N')` | — | — |
| View (eye icon) | `payment.orderId` set | none | `goto('/<business>/<slug>/orders/<orderId>')` | Toast "No order linked to this payment" |

## UI states
- **Loading:** the universal load blocks navigation. There is no skeleton.
- **Empty or error:** both show "No transactions found / Transactions will appear here after payments are processed". A failed load looks the same as an empty one.
- **Summary missing:** the Pending Amount card is hidden.
- **Forbidden or feature-disabled:** not applicable, because the routes are ungated.
- **Offline:** load fails, which falls back to the empty state.

## Realtime
No socket events and no polling. The list is refreshed only by the Refresh button or by navigation.

## Validation rules
- Query params are clamped on the client: page ≥ 1, limit from 1 to 100.
- No other rules apply.

## Navigation
- **Reached from:** Sidebar POS → Transactions. It is not in the bottom nav.
- **Links / goes to:** the order detail page, `/[business]/[slug]/orders/[orderId]` (see [orders/[orderId]](<../../orders/[orderId]/page.md>)).

## Design references
Visual references (inspiration, not spec): [R01](../../../../../../../design-refs/R01-shell-sidebar-transactions-table.png).
- **Page header (R01):** title and subtitle, a period picker that drives both the list (`fromDate`/`toDate`) and the summary (`date`/`period`) in the business timezone, and Export (`GET …/payments/export`, MANAGER+ only, hidden otherwise). There is no primary "Add" action: payments are recorded against an order. R01's "Main wallet" selector is the shell's business switcher, not a page control.
- **KPI cards (R01):** net collected, refunded and pending from `GET …/payments/summary` for the selected period, in ₹ (`en-IN`). Nothing is summed from the loaded page (`POS-TRANSACTIONS-MF-01`). A delta against the previous period needs a server comparison (`POS-TRANSACTIONS-SA-07`).
- **Table (R01):** payment number, order number (links to the order), customer, date and time (business timezone), amount, method and status badge from the payment status map in `@ocopus/domain`. R01's signed amounts become refunds shown as negative with their refund status; category icons are not copied.
- **Paging (R01):** "Showing N of total" and numbered pages from the server `total` with `limit`/`offset`; the page-size select sets `limit` (≤ 100). Order is the server's (newest first): `GET …/payments` takes no sort param, so R01's sortable Date/Time headers are not copied.
- **Row menu (R01):** open order, view or resend receipt (`POS-TRANSACTIONS-SA-04`), and "Review on order" for a pending self-report (`POS-TRANSACTIONS-SA-03`). No refund here.
- **Right rail (R01):** the expense breakdown becomes a payment-method mix from the summary's `byMethod` (`POS-TRANSACTIONS-SA-06`); the subscriptions list is not copied. STAFF's own-shift view (POS-FR-74) shows no KPIs, rail or Export.

## Known issues and rebuild notes
- **Misleading summary cards:**
  - "Total Transactions" is the server `total` across all pages.
  - "Total Amount" and "Average" cover the **current page after search** only.
  - "Pending Amount" is **today only**, while the card says nothing about a period.
  - The rebuild should take every figure from `GET /payments/summary` with an explicit period (`date` or `period=yesterday|week|month`). The day should be in the business timezone.
- **Refund arithmetic:** `totalAmount` subtracts `refunded` payment amounts and ignores `partially_refunded`. FIX-LOG says revenue should be net (gross − refunds), computed on the server. Do not recompute it here.
- **Missing status:** the status filter has no `partially_refunded` option, even though the badge renders it.
- **Search scope:**
  - Search is client-side over a single page. Move it to the server (it would need a backend query param).
  - The CSV export also covers only one page. Use `GET /payments/export` (`payment.controller.ts:116`, **MANAGER+**, filters `status`, `method`, `startDate`, `endDate`: note the list uses `fromDate`/`toDate`) with a URL built from the API base, because FE-02 breaks relative `/api/...` export paths (`payment.ts#exportPayments` is one of them). See [09-frontend-contract](../../../../../../../../api-audit/09-frontend-contract.md).
- **Unused filters:** the backend supports `fromDate` and `toDate`, but there is no date filter in the UI.
- **Load errors:** a failed load is swallowed into an empty list. The rebuild needs a distinct error state with retry. See [errors](../../../../../../global/errors.md).
- **No row actions:** there is no refund or receipt action per row. Refunds happen on the order page. Self-reported payments (`status pending`) should link to the confirm/reject flow on the order page (`POST …/payments/self-reports/:paymentId/{confirm,reject}`).
- **Role:** VIEWER can see all payments, including customer names. Decide whether that is intended.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `POS-TRANSACTIONS-MF-01` | P1 | "Total Amount" and "Average" cover the current page after search; "Pending Amount" is today only, unlabelled. | Every figure from `GET /payments/summary` with an explicit, labelled period (`date` / `period`), day boundaries in the business timezone. | Known issues "Misleading summary cards" |
| `POS-TRANSACTIONS-MF-02` | P1 | `totalAmount` subtracts `refunded` and ignores `partially_refunded`; the client recomputes revenue. | Net revenue (gross − refunds) from the server only. | FIX-LOG "Refunds never reopen" decision |
| `POS-TRANSACTIONS-MF-03` | P1 | Any load failure (in `Promise.all`) becomes an empty list, indistinguishable from "no transactions". | Distinct error state with retry; one failing call must not blank the other. | `+page.ts:15-44` |
| `POS-TRANSACTIONS-MF-04` | P1 | The status filter has no `partially_refunded` option. | Offer every backend payment status. | Known issues "Missing status" |
| `POS-TRANSACTIONS-MF-05` | P1 | Search and CSV export cover the current page only. | Server-side search; export via `GET /payments/export` with the URL built from the API base. | FE-02; `payment.controller.ts:116` |
| `POS-TRANSACTIONS-MF-06` | P2 | VIEWER sees all payments including customer names (`GET /payments` has no roles). | Decide the role; hide customer names from read-only roles if not intended. | `payment.controller.ts:94` |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `POS-TRANSACTIONS-SA-01` | P1 | Date-range filter. | Existing (`fromDate`, `toDate` on `GET /payments`) | Known issues "Unused filters" |
| `POS-TRANSACTIONS-SA-02` | P1 | Server CSV export of the filtered set (MANAGER+ only; hide for others). | Existing (`GET /payments/export`; params `startDate`/`endDate`) | FE-02 |
| `POS-TRANSACTIONS-SA-03` | P1 | Pending self-reported payments flagged in the list, linking to confirm/reject on the order page. | Existing (`POST …/payments/self-reports/:paymentId/{confirm,reject}`) | README "Rebuild requirements"; FIX-LOG C3 |
| `POS-TRANSACTIONS-SA-04` | P2 | Per-row receipt (view / resend). | Existing (`GET /payments/:id/receipt`, `POST /orders/:id/send-receipt`) | Known issues "No row actions" |
| `POS-TRANSACTIONS-SA-05` | P2 | Server-side text search (payment / order number, customer). | Needs backend work (no query param) | Known issues "Search scope" |
| `POS-TRANSACTIONS-SA-06` | P2 | Payment-method mix for the selected period (count and amount per method) beside the list. | Existing (`byMethod{count, amount}` per method in `GET …/payments/summary`) | design-refs R01 |
| `POS-TRANSACTIONS-SA-07` | P2 | Change against the previous period on each KPI card. | Needs backend work: `GET …/payments/summary` returns one period only (`date` or `period=yesterday|week|month`), with no previous-period figures | design-refs R01 |
