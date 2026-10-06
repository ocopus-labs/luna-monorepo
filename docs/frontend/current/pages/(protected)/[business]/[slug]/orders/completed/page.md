# Orders: completed

- **Route:** `/[business]/[slug]/orders/completed` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/orders/completed/+page.svelte` (+ `+page.ts`)
- **Area:** Tenant app / Orders

## Purpose
Lists completed orders for today, yesterday, or all time, with a count and revenue total. Each row links to the order and to its receipt.

## Access
- **Who:** any business member. `GET …/orders` has no role decorator and no feature gate. The UI does no role checks, and the page is read-only.
- **Redirects and guards:** handled by the `[slug]` layout only.
- **Section nav:** comes from `orders/+layout.svelte` ([../page.md](../page.md)).

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:** `date`, one of `today` (default), `yesterday` or `all`. Any other value applies no date filter.
- **Parent layout data used:** `businessId`, `business.settings.currency`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (universal); re-runs when `?date` changes | `GET /business/:businessId/orders?status=completed&fromDate=…&toDate=…` (`lib/api/order.ts#getOrders`) | Completed orders in range | The range starts at **local** midnight in the browser (SSR uses server time), converted with `toISOString()`. `today` = [00:00 today, 00:00 tomorrow); `yesterday` = [00:00 yesterday, 00:00 today); `all` sends no dates. The backend filters `createdAt`, not completion time. No `limit` is sent, so the **backend default of 50** applies. `total` is returned but unused. A failure yields an empty list and `ordersError`, which is never rendered. |

## Client state
- `orders` (derived) is each order mapped to these fields:

| Field | Value |
|---|---|
| `id` | `orderNumber` |
| `orderId` | `id` |
| `customer` | customer name, or `'Walk-in'` |
| `table` | |
| `type` | `formatOrderType` |
| `total` | `pricing.total` |
| `date`, `time` | from `createdAt` |
| `items` | count |
| `paymentMethod` | `'Paid'` when `paymentStatus === 'paid'`, otherwise the raw paymentStatus |
| `completedAt` | time of `actualCompletionTime`, falling back to `updatedAt` |
| `orderSource` | |

- `searchQuery`: debounced 300 ms. Matches order number or customer name.
- `typeFilter`: `all`, `Dine-In`, `Takeaway` or `Delivery`. Applied client-side.
- `dateFilter`: seeded from `data.dateFilter`.
- Derived totals:
  - "Orders Completed" = `filteredOrders.length`
  - "Total Revenue" = sum of `total` over the filtered list
- Currency formatting: see [formatting.md](../../../../../../global/formatting.md).
- No persistence.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Change date filter | — | `goto(url with ?date=…, {replaceState:true})`, which re-runs load | List replaced | Empty list |
| Search, or filter by type | — | none | Client-side filter | — |
| View order (eye) | — | — | `goto …/orders/:orderId` | — |
| Print receipt | — | — | `goto …/orders/:orderId?print=true`, which opens the detail page's receipt dialog for the latest payment | — |
| Refresh | — | `invalidate('app:orders')` | No effect (see Known issues) | — |

## UI states
- **Empty, no matches, or load error:** all show the same state, "No completed orders". A load error can't be told apart from an empty result.
- **Refreshing:** the button is disabled and reads "Refreshing...".
- **Offline:** not handled ([offline.md](../../../../../../global/offline.md)).

## Realtime
None. There's no socket subscription and no polling ([realtime.md](../../../../../../global/realtime.md)).

## Validation rules
None.

## Navigation
- **Reached from:**
  - the orders section nav ("Completed")
  - the overview's KPI and "Today" rows
- **Links / goes to:** `orders/:orderId`, `orders/:orderId?print=true`.

## Design references
Visual references (inspiration, not spec): [R01](../../../../../../../design-refs/R01-shell-sidebar-transactions-table.png).
- **Page header (R01):** period picker (today, yesterday, all, or a range) over completion time in the business timezone (`ORDERS-COMPLETED-MF-02`); no Export here (History has it).
- **KPI cards (R01):** completed count and net revenue from a server aggregate (`GET …/orders/stats` with `date`/`period`), never summed from the list; revenue is MANAGER+ and ACCOUNTANT only.
- **Table (R01):** order number, customer, type, total (₹), payment status, completed time; row menu: open order, print receipt. Paging uses the server `total` (`ORDERS-COMPLETED-SA-01`).

## Known issues and rebuild notes
- **Refresh is a no-op.** No load declares `depends('app:orders')`, so the refresh never matches anything.
- **Totals are wrong past 50 orders.** "Orders Completed" and "Total Revenue" are computed client-side from at most 50 orders, the backend default page size. A busy day under-reports both. The revenue figure is gross `pricing.total` and ignores refunds. The rebuild should get these numbers from a server aggregate (the stats endpoint, or a summary query that is refund-aware) and paginate the list.
- **"Today" means created today, not completed today.** The range is applied to `createdAt` and uses the browser's timezone. An order created before midnight and completed after it lands in "yesterday". See [formatting.md](../../../../../../global/formatting.md) for business-timezone rules.
- **"Payment" column.** It shows the payment *status* (`Paid`, `partial`, `pending`, `refunded`, `partially_refunded`), not the payment method, and non-`paid` values appear raw and lowercase.
- **Dropdown labels.** `FilterDropdown` uses its "All Time" option to clear the date. That sets the value to `all`, which works. The "Date" placeholder only shows if the value is empty.
- **Dead imports:** `Input`, `IconReceipt`.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `ORDERS-COMPLETED-MF-01` | P1 | "Orders Completed" and "Total Revenue" are summed client-side from at most 50 rows (backend default limit); revenue is gross and ignores refunds. | Server aggregate, refund-aware; paginate the list. | Known issues; FIX-LOG Payments |
| `ORDERS-COMPLETED-MF-02` | P1 | "Today" filters `createdAt` in the browser timezone, not completion time in the business timezone. | Filter on completion time in the business timezone. | formatting.md |
| `ORDERS-COMPLETED-MF-03` | P1 | Load failure renders as an empty list (`ordersError` never shown). | Error state with retry. | Data loaded |
| `ORDERS-COMPLETED-MF-04` | P1 | Refresh calls `invalidate('app:orders')`, which no load registers: a no-op. | Refresh refetches. | `completed/+page.svelte:87` |
| `ORDERS-COMPLETED-MF-05` | P2 | "Payment" column shows the raw lowercase payment status, not the method. | Labelled status (and method). | Known issues |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `ORDERS-COMPLETED-SA-01` | P2 | Pagination / "load more" using the returned `total`. | existing `limit`/`offset` on `GET …/orders` | Known issues |
