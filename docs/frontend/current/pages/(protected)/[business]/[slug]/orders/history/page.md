# Orders: history

- **Route:** `/[business]/[slug]/orders/history` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/orders/history/+page.svelte` (+ `+page.ts`)
- **Area:** Tenant app / Orders

## Purpose
A paginated history of orders in every status. Users can filter by date range, filter within the current page, and export to CSV.

## Access
- **Who:** any business member can read the list. `GET …/orders` has no role decorator. Export (`GET …/orders/export`) is limited to `SUPER_ADMIN, FRANCHISE_OWNER, RESTAURANT_OWNER, MANAGER`, but the UI shows the Export button to everyone.
- **Redirects and guards:** handled by the `[slug]` layout only. There's no feature gate. See [permissions-and-features.md](../../../../../../global/permissions-and-features.md).
- **Section nav:** comes from `orders/+layout.svelte` ([../page.md](../page.md)).

## Inputs
- **Route params:** `business`, `slug`.
- **Query params** (all are read by the load and sent to the server):

| Param | Meaning | Default |
|---|---|---|
| `status` | Server-side status filter | none |
| `type` | Server-side `orderType` (`dine_in` / `takeaway` / `delivery`) | none. Nothing in the UI sets it. |
| `from` | `fromDate` sent as given, normally `YYYY-MM-DD` from the date input | none |
| `to` | `toDate` | none |
| `limit` | Page size | `50` |
| `offset` | Row offset | `0` |

- **Parent layout data used:** `businessId`, `business.settings.currency`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (universal); re-runs on any query change | `GET /business/:businessId/orders?status&orderType&fromDate&toDate&limit&offset` (`lib/api/order.ts#getOrders`) | One page of orders plus `total` | The backend filters `createdAt >= fromDate` and `createdAt <= toDate`, newest first. The call uses SvelteKit `fetch`, so the client cache doesn't apply. On error the page shows an empty list, `total: 0`, and sets `ordersError`, which is never rendered. |

## Client state
- `orders` (derived) has these fields: `id` (orderNumber), `orderId`, `customer` (falls back to `'Walk-in'`), `type` (formatted label), `status`, `total` (`pricing.total`), `date`, `time`, `items` (array of names), `orderSource`.
- Client-only filters, applied to the **current page only**:
  - `searchQuery`: 300 ms debounce, matches order number or customer.
  - `statusFilter`: `all`, `active`, `preparing`, `ready`, `serving`, `completed`, `cancelled` or `refunded`.
  - `typeFilter`: `all`, `Dine-In`, `Takeaway` or `Delivery`.
- `startDate` and `endDate`: date inputs. They start empty and are **not** seeded from `?from`/`?to`.
- `stats`, derived from the filtered page:
  - total
  - completed
  - cancelled + refunded
  - revenue: sum of `total` over `completed` orders
- Pagination: `currentPage = offset/limit + 1` and `totalPages = ceil(total/limit)`, both from server `total`.
- Nothing is persisted. Number formats follow [formatting.md](../../../../../../global/formatting.md).

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Change the start or end date | — | `goto` with `from`/`to` set (or removed) and `offset` dropped, `replaceState`. This re-runs the load. | List and pagination replaced | Empty list |
| Search, or change the status or type dropdown | — | none | Filters the current page | — |
| Previous / Next | Only shown when `totalPages > 1`. Disabled at the ends. | `goto` with `offset = (page-1)*limit`; `offset` is removed on page 1 | Page replaced | — |
| View order | — | — | `goto …/orders/:orderId` | — |
| Refresh | — | `invalidate('app:orders')` | Does nothing (see Known issues) | — |
| Export History | — | `exportOrders(businessId, {status: statusFilter≠all, startDate, endDate})`. This is a raw `fetch` to **`/api/business/:businessId/orders/export?status&startDate&endDate`**. The intended route is `GET /business/:businessId/orders/export` (MANAGER+). | `downloadBlob(… 'orders-YYYY-MM-DD.csv')`, toast "Orders exported successfully" | Toast `userFriendlyError(…, 'Failed to export orders')`. **This always happens today**: the path has no `/v1` and ignores `PUBLIC_API_BASE`, so it returns 404 (FE-02). |

## UI states
- **Empty, filtered to nothing, or load error:** all show "No orders found" / "Try adjusting your filters or date range." The user can't tell these apart.
- **Pagination footer:** "Showing {offset+1}–{min(offset+limit,total)} of {total} orders" and "Page X of Y". It's hidden on a single page.
- **Refreshing:** the button is disabled and its icon spins.
- **Forbidden export:** below MANAGER, the export would 403. Today it 404s first.
- **Offline:** not handled ([offline.md](../../../../../../global/offline.md)).

## Realtime
None. There's no polling and no socket handling ([realtime.md](../../../../../../global/realtime.md)).

## Validation rules
- No client validation. Start can be after end; the result is just empty.
- `limit` and `offset` are `parseInt`'d from the URL without bounds checks.

## Navigation
- **Reached from:**
  - the orders section nav "History"
  - the overview's "Total orders" link
  - the overview's "Cancelled" link (`?status=cancelled`)
- **Links / goes to:** `orders/:orderId`.

## Design references
Visual references (inspiration, not spec): [R01](../../../../../../../design-refs/R01-shell-sidebar-transactions-table.png).
- **Page header (R01):** title, a date-range picker that writes `from`/`to` to the URL (business timezone, end day inclusive), and Export (`GET …/orders/export`, MANAGER+ only, URL built from the API base). No primary action.
- **Filters:** status (order statuses from `@ocopus/domain`), order type and payment status all go to the server through the URL (`status`, `orderType`, `paymentStatus` on `GET …/orders`). Free-text search isn't offered until the server takes a search param; it is never applied to one page.
- **KPI cards (R01):** only from a server aggregate for the current filter (`ORDERS-HISTORY-MF-05`); with none available, show no cards rather than sums of the loaded page.
- **Table (R01):** order number, customer, type, status badge, payment status, total (₹, `en-IN`), date and time; row menu: open order, print receipt (`orders/:id?print=true`). "Showing N of total", page-size select (`limit`) and numbered pages from the server `total`. Order is the server's (newest first); R01's sortable headers aren't copied.

## Known issues and rebuild notes
- **FE-02:** export URL is relative `/api/business/...` and 404s everywhere ([09-frontend-contract.md](../../../../../../../../api-audit/09-frontend-contract.md) §1). Build it from the API base (README "Rebuild requirements": exports). Gate the button to MANAGER+.
- **The end date excludes the chosen day.** `to=YYYY-MM-DD` is parsed as midnight at the start of that day, and the server filters `createdAt <= toDate`. Send an exclusive next-day bound, or an end-of-day bound in the business timezone.
- **Two filter systems disagree:**
  - URL `status`/`type` filter on the server.
  - The dropdowns filter only the current page on the client, and don't write to the URL.
  - `…/history?status=cancelled` (from the overview) shows "All Status" in the dropdown while the server list is cancelled-only.
  - Export uses the dropdown status, not the URL status.
  - After a reload, the date inputs appear blank even though `from`/`to` are still applied.

  The rebuild should drive every filter from the URL and the server.
- Stats and revenue are computed from one page of at most `limit` rows, client-filtered, so they aren't history totals. Revenue is gross and ignores refunds.
- The status filter is missing `pending_approval`. It offers `refunded`, which the order state machine never transitions into: refunds change the payment status (`partially_refunded`/`refunded`), not the order status.
- **Refresh is a no-op:** nothing declares `depends('app:orders')`.
- **Dead imports:** `Card`.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `ORDERS-HISTORY-MF-01` | P1 | Export URL is relative `/api/business/...` and 404s everywhere. | Build from the API base. | FE-02 |
| `ORDERS-HISTORY-MF-02` | P1 | Export button shown to every role; backend is MANAGER+. | Gate to MANAGER+. | routes.json `GET …/orders/export` |
| `ORDERS-HISTORY-MF-03` | P1 | Two filter systems: URL filters run server-side, dropdowns filter one page client-side and don't write the URL; export uses the dropdown; dates look blank after reload. | Every filter in the URL, applied server-side. | Known issues |
| `ORDERS-HISTORY-MF-04` | P1 | End date excludes the chosen day (`createdAt <= midnight`). | Exclusive next-day bound in the business timezone. | Known issues |
| `ORDERS-HISTORY-MF-05` | P1 | Stats and revenue come from one client-filtered page; gross, ignores refunds. | Server aggregate for the filter; refund-aware. | Known issues; FIX-LOG |
| `ORDERS-HISTORY-MF-06` | P1 | Load failure renders as an empty list. | Error state. | Data loaded |
| `ORDERS-HISTORY-MF-07` | P2 | Status filter lacks `pending_approval` and offers `refunded`, which is a payment status. | Order statuses from the shared enum; refunds via a payment-status filter. | domain-constants.md |
| `ORDERS-HISTORY-MF-08` | P2 | Refresh is a no-op (`app:orders` never registered). | Real refetch. | `history/+page.svelte:129` |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `ORDERS-HISTORY-SA-01` | P2 | Filter by payment status (`partially_refunded`, `refunded`) to find refunds. | existing endpoint: `GET …/orders?paymentStatus=` (`order.controller.ts` ~L131) | Known issues |
