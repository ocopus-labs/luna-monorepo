# Orders: pending approval

- **Route:** `/[business]/[slug]/orders/pending-approval` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/orders/pending-approval/+page.svelte` (+ `+page.ts`)
- **Area:** Tenant app / Orders

## Purpose
The approval queue for customer-originated orders (online storefront and QR table ordering) that wait in `pending_approval` before reaching the kitchen. Staff approve or reject each one.

## Access
- **Who:** any business member can read the queue (`GET …/orders` has no role decorator). Approve and reject both call `PATCH …/orders/:orderId/status`, which allows `SUPER_ADMIN, FRANCHISE_OWNER, RESTAURANT_OWNER, MANAGER, STAFF`.
- **The UI does no role check:** VIEWER and ACCOUNTANT see working-looking Approve/Reject buttons and get a 403.
- **Inconsistency:** the dedicated `POST …/orders/:orderId/accept` and `/reject` endpoints are MANAGER and above. This page goes through the generic status endpoint instead, so STAFF can approve and reject here. See [permissions-and-features.md](../../../../../../global/permissions-and-features.md).
- **Redirects and guards:** `[slug]` layout only. There's no feature gate.
- **Section nav:** comes from `orders/+layout.svelte` ([../page.md](../page.md)).

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:** none.
- **Parent layout data used:** `businessId`, `business.id`, `business.settings.currency`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (universal), `depends('app:pending-approval-orders')` | `GET /business/:businessId/orders?status=pending_approval` (`lib/api/order.ts#getOrders`) | The queue | No `limit` is sent, so the backend default of **50** applies, and the returned `total` is ignored. Uses SvelteKit `fetch` (no client cache). On error: `orders: []`, `ordersError` set but never rendered. |

## Client state
- `orders: Order[]`: a mutable copy of load data, used for optimistic removal. An `$effect` resets it whenever `data.orders` changes.
- `rejectDialogOpen`, `rejectTarget: Order | null`, `rejectReason: string`, `isRefreshing`.
- `pendingCount = orders.length`. It's shown as a badge when > 0.
- Display helpers:
  - `timeAgo` (`Ns ago` / `N min ago` / `Nh ago`, not ticking).
  - `itemsSummary` (first three as `qty x name`, then `+N more`).
  - `phoneLast4` (masked `···1234`). Only the customer's name and the last four digits of the phone are shown.
- No persistence.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Approve | — | Optimistically removes the order, then `PATCH /business/:businessId/orders/:orderId/status` `{status:'active'}` (`#updateOrderStatus`) | Toast "Order {n} approved" | Puts the order back at the top of the list. Toast `userFriendlyError(…, 'Failed to approve order')` |
| Reject | — | Opens the dialog "Reject Order" with an optional reason textarea and the copy "The customer will be notified." | — | — |
| Confirm reject | — | Closes the dialog, removes the order optimistically, then `PATCH …/status` `{status:'cancelled', reason?}` | Toast "Order {n} rejected" | Puts the order back. Toast with the friendly error |
| Refresh | — | `invalidate('app:pending-approval-orders')` (works) | List replaced from the server | — |

Neither action is guarded against double clicks while in flight. The optimistic removal hides the buttons, which in practice prevents a second click.

## UI states
- **Empty (or load error):** "No pending orders" / "New online orders will appear here automatically." A load error looks identical to an empty queue.
- **Count badge:** visible when the queue isn't empty.
- **Refreshing:** button disabled, label "Refreshing…".
- **Forbidden:** read-only roles only find out from the 403 toast after the optimistic removal rolls back.
- **Offline:** not handled ([offline.md](../../../../../../global/offline.md)).

## Realtime
On mount the page calls `connectSocket()`. See [realtime.md](../../../../../../global/realtime.md); the `business:<id>` room is joined by `[business]/+layout.svelte`, not here.

| Source | Behaviour |
|---|---|
| `order:created` | Prepends the order if `status === 'pending_approval'` and (`orderType === 'online'` or `orderSource === 'online'`), and it isn't already listed. |
| `order:updated` | Removes any listed order whose new status isn't `pending_approval`, including changes made on another terminal. |
| No socket (`connectSocket()` returns null) | `setInterval` every **30 s** runs `invalidate('app:pending-approval-orders')`. That load uses SvelteKit `fetch`, so the 30 s client cache isn't involved. |

Listeners and the timer are removed `onDestroy`. Approving or rejecting doesn't re-fetch; the local list is the source of truth until the next load. A socket that's connected but not working never falls back to polling.

## Validation rules
- Reject reason is optional. The textarea enforces no length limit; the backend `UpdateOrderStatusDto.reason` is optional.
- Server: `pending_approval` can only move to `active` or `cancelled`. The write is conditional on the status, so a concurrent decision returns 409, shown as the generic conflict text. Cancelling with net paid > 0 returns 400 `REFUND_REQUIRED` (for example, an online order already paid by gateway). The UI shows only the generic 400 message; it must tell staff to refund first.

## Navigation
- **Reached from:** the orders section nav "Approval", and the overview's "Review now" and "Awaiting approval" row.
- **Links / goes to:** nothing. Rows aren't links, so there's no way to open the full order from here.

## Design references
Visual references (inspiration, not spec): [R01](../../../../../../../design-refs/R01-shell-sidebar-transactions-table.png).
- **Page header (R01):** title with the server `total` of `pending_approval` orders ("50 of 60"); no period picker, no Export.
- **Table (R01):** order number, source badge (Online or QR, from `orderSource`), customer, items, total (₹, `en-IN`), age. Row actions are Approve and Reject under the agreed role policy (`ORDERS-PENDING-APPROVAL-MF-02`), hidden for read-only roles; the row opens the order.
- **Paging:** numbered pages from the server `total` (`limit`/`offset`). Any nav badge for this page uses the same server `total`, never a client count.

## Known issues and rebuild notes
- **QR orders don't arrive live.** The `order:created` filter accepts only `online` orders. Customer QR orders (`orderSource: 'customer_qr'`), which the overview explicitly says need acceptance, appear only after a manual Refresh. They do *disappear* live, through `order:updated`. The rebuild should accept any `pending_approval` order, whatever its source.
- **Capped at 50** by the backend default limit, with no pagination or "more" indicator.
- Approve and reject bypass the MANAGER-only `/accept` and `/reject` endpoints. Decide on one path and one role policy. Hide the actions for read-only roles.
- Handle `REFUND_REQUIRED` explicitly (README "Rebuild requirements": error codes). `userFriendlyError` swaps 400/409 bodies for generic text ([errors.md](../../../../../../global/errors.md)).
- `ordersError` is never shown. There's a TODO for an audio ping on new orders.
- The badge always says "Online", even for QR orders.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `ORDERS-PENDING-APPROVAL-MF-01` | P1 | `order:created` filter accepts only `online` orders, so customer QR orders (the main approval case) appear only after Refresh. | Accept any `pending_approval` order regardless of source. | `pending-approval/+page.svelte:141-145` |
| `ORDERS-PENDING-APPROVAL-MF-02` | P1 | Approve/reject use `PATCH …/status` (STAFF+) while `POST …/accept` and `/reject` are MANAGER+: two role policies. | One path and one policy (backend decision); UI gates to it. | routes.json; Access |
| `ORDERS-PENDING-APPROVAL-MF-03` | P1 | No role check: viewer/accountant see working buttons and get 403. | Hide for read-only roles. | Access |
| `ORDERS-PENDING-APPROVAL-MF-04` | P1 | `REFUND_REQUIRED` and other 400/409 bodies replaced by generic text on reject. | Handle the code (route to refund) and show messages. | README error codes; errors.md |
| `ORDERS-PENDING-APPROVAL-MF-05` | P1 | Capped at 50 (backend default), `total` ignored, no "more" indicator. | Paginate or show the count. | Data loaded |
| `ORDERS-PENDING-APPROVAL-MF-06` | P1 | Load failure looks like an empty queue. | Error state. | Data loaded |
| `ORDERS-PENDING-APPROVAL-MF-07` | P2 | Badge always says "Online", even for QR orders. | Source-specific badge. | Known issues |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `ORDERS-PENDING-APPROVAL-SA-01` | P2 | Audio/visual alert on a new approval request. | existing `order:created` | TODO in page |
