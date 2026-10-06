# Orders: pending (open orders)

- **Route:** `/[business]/[slug]/orders/pending` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/orders/pending/+page.svelte` (+ `+page.ts`)
- **Area:** Tenant app / Orders

## Purpose
The working list of open orders (`active`, `preparing`, `ready`, `serving`). Staff search, filter, open, print or mark complete from here.

## Access
- **Who:** any business member. `GET …/orders/active` has no role decorator. Marking complete calls `PATCH …/orders/:orderId/status`, which allows `SUPER_ADMIN, FRANCHISE_OWNER, RESTAURANT_OWNER, MANAGER, STAFF`. The UI hides the complete button with `canModify(userRole)`, which is false for `viewer` and `accountant`.
- **Redirects and guards:** `[slug]` layout only. There's no feature gate. See [permissions-and-features.md](../../../../../../global/permissions-and-features.md).
- **Section nav:** comes from `orders/+layout.svelte` (documented in [../page.md](../page.md)).

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:** none.
- **Parent layout data used:** `businessId`, `userRole`, `business.settings.currency`, `business.id`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (universal) | `GET /business/:businessId/orders/active` (`lib/api/order.ts#getActiveOrders`) | All open orders, including `pending_approval` | Not paginated. Uses SvelteKit `fetch`, so there's no client GET cache. On error the list is `[]` and `ordersError` is set to the message, but **`ordersError` is never rendered**. No `depends()` is declared. |

## Client state
- `orders` (derived): load data minus `pending_approval`, mapped to `{id: orderNumber, orderId, customer: customerInfo.name || 'Walk-in', table: tableNumber || 'Table' (dine-in) || orderType, type: formatOrderType(orderType), status, total: pricing.total, date, time, items: count, orderSource}`.
- `searchQuery` (debounced 300 ms, by `SearchInput`), `statusFilter` (`all|active|preparing|ready|serving`), `typeFilter` (`all|Dine-In|Takeaway|Delivery`, matched against the formatted type label).
- `filteredOrders`: case-insensitive search on order number and customer name, combined with both filters, all client-side.
- `desktopView: 'table' | 'cards'`. It's persisted in **localStorage `orders:pending:desktop-view`**, read once after mount to avoid a hydration mismatch, and written on every change. It applies only at the desktop breakpoint; mobile always uses cards. See [client-storage.md](../../../../../../global/client-storage.md).
- `isRefreshing`, `pulling` (pull-to-refresh), `completeDialogOpen`, `completeTargetId`.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Refresh (button, or pull down more than 80 px from scroll-top on touch) | not already refreshing | `invalidate('app:orders')` | — (see Known issues: no-op) | — |
| Search / filter / toggle view | — | none | List re-filters; view preference saved | — |
| Open order (card link, table eye icon) | — | — | `goto …/orders/:orderId` | — |
| Print (table only) | — | — | `goto …/orders/:orderId?print=true`, which opens that order's receipt dialog for its latest payment | — |
| Mark complete (table only) | `canModify(role)`; status not completed/cancelled/refunded | Confirm dialog "Mark Order as Complete", then `PATCH /business/:businessId/orders/:orderId/status` `{status:'completed'}` (`#updateOrderStatus`) | Toast "Order marked as completed!", dialog state cleared, `invalidate('app:orders')` | Toast `userFriendlyError(…, 'Failed to complete order.')` |
| Accept / reject QR order | status `pending_approval` and `orderSource === 'customer_qr'` | `POST …/orders/:orderId/accept` (`#acceptQrOrder`) / `POST …/orders/:orderId/reject` `{reason}` (`#rejectQrOrder`, reason from `window.prompt`) | Toast, then `invalidateAll()` | Toast with `err.message` |

The accept/reject branches are **unreachable** because `pending_approval` orders are filtered out first. The code says so itself. The backend restricts both endpoints to MANAGER and above.

## UI states
- **Empty / no matches / load error:** all show the same empty state, "No active orders" / "Orders will appear here when placed." A load error is indistinguishable from an empty list.
- **Refreshing:** the refresh button is disabled and shows "Refreshing...". On mobile a pull indicator shows "Release to refresh" or "Refreshing...".
- **Read-only role:** no complete button. View and print remain.
- **Offline:** not handled by the page ([offline.md](../../../../../../global/offline.md)).
- **Mutation errors:** see [errors.md](../../../../../../global/errors.md). `userFriendlyError` replaces the server's 400/409 text with a generic per-status message.

## Realtime
None. There's no socket subscription and no polling, although the app shell joins `business:<id>` ([realtime.md](../../../../../../global/realtime.md)). New orders and KDS status changes don't appear until the user navigates away and back.

## Validation rules
- Client: none. Mark complete is offered for every non-terminal status.
- Server transitions (`order.service.ts#updateOrderStatus`):

| From | Allowed to |
|---|---|
| `active` | `preparing`, `completed`, `cancelled` |
| `preparing` | `ready`, `cancelled` |
| `ready` | `serving`, `completed`, `cancelled` |
| `serving` | `completed`, `cancelled` |

  So **completing a `preparing` order returns 400** "Cannot transition order from 'preparing' to 'completed'", which the UI shows as the generic 400 text. Completing an order that's already `completed` returns 409. The write is conditional on the status read under the lock, so a concurrent change returns 409 "changed by someone else". There's no payment check: unpaid orders can be completed. Completion frees the table and deducts inventory.

## Navigation
- **Reached from:** the orders section nav "Pending", the overview KPI/queue links, the mobile bottom nav "Orders" (`/orders/pending`), the dashboard's "View All", and the order detail's back-button fallback.
- **Links / goes to:** `orders/:orderId`, `orders/:orderId?print=true`.

## Design references
Visual references (inspiration, not spec): [R01](../../../../../../../design-refs/R01-shell-sidebar-transactions-table.png).
- **Page header (R01):** title, table/cards view toggle and Refresh; the primary action is "New order". No period picker or Export: this is the open-orders list.
- **Table (R01):** order number, table or order type, item count, status badge from the order status map in `@ocopus/domain`, total (₹), elapsed time. The row menu offers only the server-legal next status (`ORDERS-PENDING-MF-03`), print and open; the card layout has the same actions (`ORDERS-PENDING-MF-05`).
- **Filter chips:** status and type, applied to the complete `GET …/orders/active` response (it isn't paged), so chip counts are counts of what the server returned.
- No KPI cards: the overview owns them.

## Known issues and rebuild notes
- **Refresh is a no-op.** `invalidate('app:orders')` only matches a `depends('app:orders')`, which this load never declares (only the KDS loads do). So the Refresh button, pull-to-refresh, and the reload after "Mark complete" don't re-fetch, and a completed order stays in the list. Fix this with `depends()` or by refetching directly.
- No realtime on the primary open-orders list. The rebuild should consume `order:created`, `order:updated` and `order:completed`, or poll through an uncached client (README "Rebuild requirements"; §4 of [09-frontend-contract.md](../../../../../../../../api-audit/09-frontend-contract.md)).
- Offer only the server-legal next statuses (the table above). Today the UI offers "complete" on `preparing`, which always fails.
- `ordersError` is computed and then discarded. Render a real error state.
- Card view has no complete or print actions; table view does. Mobile users can't complete from this page.
- `ConfirmDialog` receives `open` one-way and closes itself on confirm. If the API call fails, `completeDialogOpen` stays `true`, so the next click doesn't reopen the dialog until the user cancels. Pressing Escape doesn't call `onCancel` either.
- The page title "Manage and track all your restaurant orders" is vertical-specific copy.
- Dead code: the QR accept/reject branches, and the `Input` and `invalidateAll` imports, which only the dead branch uses.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `ORDERS-PENDING-MF-01` | P1 | Refresh, pull-to-refresh and the reload after "Mark complete" call `invalidate('app:orders')`, which no load registers, so a completed order stays listed. | Refetch after mutation. | `pending/+page.svelte:149,192` |
| `ORDERS-PENDING-MF-02` | P1 | No realtime on the open-orders list. | Socket events or an uncached poll. | README pollers; §4 |
| `ORDERS-PENDING-MF-03` | P1 | "Complete" offered on `preparing`, which the server always rejects. | Offer only legal next statuses. | Known issues |
| `ORDERS-PENDING-MF-04` | P1 | `ordersError` discarded: failure looks empty. | Error state. | Data loaded |
| `ORDERS-PENDING-MF-05` | P1 | Card (mobile) view has no complete or print actions. | Same actions in every layout. | Known issues |
| `ORDERS-PENDING-MF-06` | P2 | Failed completion leaves `ConfirmDialog` stuck open; Escape doesn't cancel. | Two-way dialog state. | Known issues |
| `ORDERS-PENDING-MF-07` | P2 | Vertical-specific copy ("restaurant orders"). | Business-type labels. | business-adapter |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `ORDERS-PENDING-SA-01` | P2 | Group open dine-in orders by table. | existing `GET …/orders/by-table/:tableId`; `order.ts#getOrdersByTable` has no caller | coverage |
