# Purchase orders

- **Route:** `/:business/:slug/inventory/purchase-orders` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/inventory/purchase-orders/+page.svelte` (+ `+page.ts`)
- **Area:** Back office / inventory

## Purpose
List purchase orders (POs) to suppliers and move each one through draft → sent → (partially) received, or cancel it.

## Access
- **Who:** staff session with membership. Backend: `@RequireBusinessFeature('inventory')` on all routes.

| Capability | Backend `@BusinessRoles` | UI check |
|---|---|---|
| List / view | any member | none |
| Create, send, receive, cancel | owner, franchise owner, manager | `canModify(userRole)`: hidden only for `viewer`/`accountant`, so staff see the buttons and get a 403 |

- **Redirects and guards:** `/inventory*` feature redirect in `[slug]/+layout.server.ts`. See [global/](../../../../../../global/).

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:** `page` (default 1), `limit` (default 25, clamped 1–100), `status` (`draft|sent|partially_received|received|cancelled`). The load reads `status`, but **the UI never sets it**.
- **Parent layout data used:** `businessId`, `business.settings.currency`, `userRole`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (`depends('app:purchase-orders')`) | `GET /business/:businessId/purchase-orders?status&limit&offset` (`lib/api/purchase-order.ts#getPurchaseOrders`) | `{orders, total}` | Server `@HttpCacheTTL(30)`. On error: empty list plus an `error` that is never shown. |
| open detail | `GET /business/:businessId/purchase-orders/:id` (`#getPurchaseOrder`) | `{purchaseOrder}` with items and `inventoryItem {name, sku, unit}` | Uses the browser client, so the 30s client GET cache applies. |

## Client state
- `orders` is derived from data. `searchQuery` matches `orderNumber` or the raw `supplierId`; `statusFilter` filters by status. Both run client-side over the current page only.
- `viewingOrder`, `detailLoading`, `receivingOrder`, `receiveQuantities: Record<poItemId, number>`, `cancelTargetId`, `isSubmitting`.
- Persistence: none.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| New purchase order | `canModify` | navigate to `./new` | — | — |
| View details (row click) | — | `GET …/purchase-orders/:id` | Detail dialog: number, supplier id, dates, notes, lines (ordered, received, unit price, line total), total | Toast |
| Mark as sent | status `draft` | `PATCH …/purchase-orders/:id/send` (`#markPurchaseOrderSent`) | Toast, close detail, `invalidate('app:purchase-orders')` | Toast |
| Receive items | status `sent` or `partially_received` | `POST …/purchase-orders/:id/receive` (`#receivePurchaseOrderItems`) `{items: [{purchaseOrderItemId, receivedQuantity}]}`, sending only lines with qty > 0 | Toast, close, invalidate | Toast |
| Cancel | status not `received`/`cancelled`; confirm dialog | `PATCH …/purchase-orders/:id/cancel` (`#cancelPurchaseOrder`) | Toast, close detail, invalidate | Toast |
| Paginate | `totalPages > 1` | URL `page` | Reload | — |

## UI states
- Empty: "No purchase orders". The same message shows when the filters match nothing.
- Error: falls back to the empty state.
- Detail: a loading flag is set while a PO is fetched.
- Status labels: Draft, Sent, Partially Received, Received, Cancelled.

## Realtime
None. Every mutation calls `invalidate('app:purchase-orders')`, but the server list cache can still return stale data for up to 30s (FE §4).

## Validation rules
- Receive: each line accepts `0 ≤ qty ≤ remaining` (ordered − already received) and is clamped as you type. At least one line must be > 0.
- Server: the received total can't exceed the ordered quantity (400), and receiving is only allowed from `sent`/`partially_received` (400). The server adds received quantities to inventory stock inside a locked transaction.

## Navigation
- **Reached from:** **no in-app link.** The sidebar lists only Stock and Suppliers, so the page is reachable by URL only.
- **Links / goes to:** `./new`.

## Known issues and rebuild notes
- You can't create a PO from the UI: `./new` depends on the suppliers API, which doesn't exist (FE-06). See [new/page.md](new/page.md).
- The supplier column and search show the raw `supplierId`, because there is no supplier entity to resolve a name from.
- Status filter and search run client-side on one page, although the API supports `status`. Put filters in the URL.
- Auto-reorder rules (`GET`/`POST …/purchase-orders/auto-reorder/rules`, `#getAutoReorderRules` / `#upsertAutoReorderRule`, MANAGER+) have no UI and are never called. Backend auto-reorder creates POs with `supplierId: 'auto-reorder'`.
- Add the page to navigation in the rebuild.
- Show send/receive/cancel to MANAGER+ only. Staff currently see the buttons and get a 403.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `INVENTORY-PURCHASE-ORDERS-MF-01` | P1 | No in-app link; the page is reachable by URL only. | In the inventory nav. | sidebar config |
| `INVENTORY-PURCHASE-ORDERS-MF-02` | P1 | Staff see New/send/receive/cancel and get 403 (backend: BUSINESS_OWNER, FRANCHISE_OWNER, MANAGER). | Gate on MANAGER+. | backend/src/modules/purchase-order/purchase-order.controller.ts:40-200 |
| `INVENTORY-PURCHASE-ORDERS-MF-03` | P1 | Receive can over-credit stock on double-submit or concurrent receives (CAT-08, backend fix queued). | One in-flight receive per PO, each line once; refetch the PO before showing remaining quantities. | CAT-08 |
| `INVENTORY-PURCHASE-ORDERS-MF-04` | P1 | Stale list after send/receive/cancel (server `@HttpCacheTTL(30)`). | Apply the mutation response locally. | backend/src/modules/purchase-order/purchase-order.controller.ts:69, FE §4 |
| `INVENTORY-PURCHASE-ORDERS-MF-05` | P1 | Load errors fall back to "No purchase orders". | Error state with retry. | `inventory/purchase-orders/+page.ts` |
| `INVENTORY-PURCHASE-ORDERS-MF-06` | P1 | Supplier column/search show the raw `supplierId`. | Show the supplier name once suppliers exist; label `auto-reorder` POs. | FE-06 |
| `INVENTORY-PURCHASE-ORDERS-MF-07` | P2 | Status filter and search are client-side on one page; the `status` URL param is never set. | Server `status` filter in the URL. | — |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `INVENTORY-PURCHASE-ORDERS-SA-01` | P2 | Auto-reorder rules editor (`#getAutoReorderRules`, `#upsertAutoReorderRule`). | existing endpoint (cron has no lock and fires for inactive items, CAT-22) | CAT-22 |
