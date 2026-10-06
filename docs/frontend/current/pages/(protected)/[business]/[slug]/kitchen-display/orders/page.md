# Kitchen Display — Orders Queue

- **Route:** `/[business]/[slug]/kitchen-display/orders` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/kitchen-display/orders/+page.svelte` (+ `+page.ts`)
- **Area:** Kitchen display system (KDS)

## Purpose
The kitchen works the live ticket queue here: it starts and finishes items, completes orders, and can filter to one kitchen station. New, completed and cancelled tickets get sound and toast alerts.

## Access
- **Who:** staff session with business membership. Neither the page nor any control checks a role.
- **Backend roles:**
  | Endpoint | Roles |
  |---|---|
  | `GET …/orders/active` | none (any member, including VIEWER) |
  | Item status, bulk status, order status | SUPER_ADMIN, FRANCHISE_OWNER, BUSINESS_OWNER, MANAGER, STAFF |
- **Feature gate:** the route prefix `/kitchen-display` maps to `kds` in `[slug]/+layout.server.ts`. If `kds` isn't enabled, the user is redirected (307) to `/[business]/[slug]/dashboard?feature_disabled=kds`. The order endpoints themselves are **not** gated on `kds`. `GET …/kitchen-stations` is gated on `@RequireBusinessFeature('kds')` + plan `@RequireFeature('kitchenDisplay')` (SubscriptionGuard). The sidebar entry also declares `requiredPlan: 'PRO'`. See [permissions-and-features](../../../../../../global/permissions-and-features.md).
- **Redirects and guards:** VIEWER (and the frontend-only `accountant` role) sees every action button but gets 403s. A read-only banner comes from the `[slug]` layout ([app-shell](../../../../../../global/app-shell.md)).

## Inputs
- **Route params:** `business` (business type), `slug`.
- **Query params:** `stationId` — optional kitchen station id. It filters items server-side. Default: all stations.
- **Parent layout data used:** `businessId` ([business-context](../../../../../../global/business-context.md)).

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (`depends('app:orders')`) | `GET /business/:businessId/kitchen-stations` (`lib/api/kitchen-station.ts#getKitchenStations`, dynamic import) | Station selector | Errors are swallowed and the selector is hidden. 403 (feature or plan) looks identical to "no stations". |
| load | `GET /business/:businessId/orders/active[?stationId=]` (`lib/api/order.ts#getActiveOrders`) | Ticket list | Server returns orders with status `active, preparing, ready, serving, pending_approval`, newest first. With `stationId`, each order keeps only items whose `categoryId` is in the station and whose status isn't `ready`. Orders with no such items are dropped, and `_stationMeta {stationName, stationColor, stationItemCount, otherPendingItems}` is added. An unknown or inactive station returns `[]`. Uses SvelteKit `fetch`, so it bypasses the 30s client cache ([api-client](../../../../../../global/api-client.md)). No server `@HttpCacheTTL`. |

On load failure: `orders: []` and `ordersError` is set, but **`ordersError` is never rendered**. The page shows the "All caught up!" empty state instead.

## Client state
- `filter`: `'all' | 'pending' | 'preparing' | 'ready'`, default `all`. Client-side only, not in the URL.
- `currentStationId`: initialised from `data.currentStationId`.
- `optimisticStatuses: Map<"orderId-itemId", status>`: per-item overrides applied over server data. An entry is cleared once server data shows the same status, and reverted on API failure.
- `processingItems: Set<"orderId-itemId">`: in-flight guard. A second click on the same item is ignored.
- `now`: ticks every 1s and drives elapsed minutes.
- `isConnected`, `isFullscreen` (follows `fullscreenchange`), `soundEnabled`.
- **Derived values:**
  - Each ticket maps to `{id: orderNumber, orderId, table: tableNumber || orderType label, type, createdAt (HH:MM), elapsed (min), priority, priorityWeight, readyCount, totalCount, items[{id,name,quantity,notes: modifiers.specialInstructions,status,cancellationReason}], orderSource}`.
  - Sort: priority weight descending (`urgent 3, high 2, normal 1, low 0`, from `constants/domain.ts#PRIORITY_WEIGHTS`), then oldest first.
  - Filter counts:
    | Count | An order counts if… |
    |---|---|
    | pending | any item `pending` |
    | preparing | any item `preparing` |
    | ready | every item `ready` or `served` |
  - Elapsed thresholds: ≥10 min warning, ≥15 min critical.
  - Per-order progress = readyCount / totalCount.
- **Persistence:** `localStorage['kitchen-sound']` = `'true'|'false'`, default on ([client-storage](../../../../../../global/client-storage.md)).

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Start item | item `pending`, not in flight | `PATCH /business/:businessId/orders/:orderId/items/:itemId/status` `{status:'preparing'}` (`order.ts#updateItemStatus`) | Optimistic `preparing`. Toast "Item marked as preparing". Debounced (400 ms) `invalidate('app:orders')`. | Revert override. Toast "Failed to update item status" (server message dropped). |
| Done item | item `preparing` | same, `{status:'ready'}` | as above | as above |
| Start All | order has ≥1 `pending` item | N parallel `updateItemStatus(…,'preparing')` calls, one per pending item | All optimistic. Toast "Started all N items". Debounced refetch. | Reverts only the failed items. Toast "Failed to start K items". |
| Complete Order | every item `ready`/`served` and no station selected | `PATCH /business/:businessId/orders/:orderId/status` `{status:'completed'}` (`order.ts#updateOrderStatus`) | Plays all-ready sound. Immediate `invalidate`. Toast "Order completed!". | Toast "Failed to complete order". The server allows `→completed` only from `active`, `ready` or `serving`. |
| Station Ready | station selected, all shown items ready | `PATCH /business/:businessId/orders/:orderId/items/bulk-status` `{itemIds, status:'ready'}` (`order.ts#bulkUpdateItemStatuses`), sending only items not already ready/served/cancelled | Toast. Immediate `invalidate`. If there's nothing to send: toast "Station items already ready", no call. | Toast with the server message. |
| Change station | stations exist | `goto(?stationId=…, {replaceState, invalidateAll})` reruns load | — | — |
| Filter tab | — | none | — | — |
| Empty filtered view → "Show all orders" | `filter ≠ all` and 0 results | none | resets filter | — |
| Toggle sound | — | none | persists to localStorage | — |
| Toggle fullscreen | Fullscreen API available | `requestFullscreen` / `exitFullscreen` | — | silently ignored |
| Refresh | — | `invalidate('app:orders')` | — | — |

Cancelled items show as struck through with `cancellationReason` (underscores replaced by spaces) and have no actions. The KDS can't cancel anything.

## UI states
- **Loading:** SvelteKit load blocks navigation. There's no skeleton.
- **Empty:**
  - `filter=all`: "All caught up!".
  - Other filters: "No {filter} orders" plus a "Show all orders" action.
- **Error:** load errors look like an empty queue (see Known issues). Mutation errors appear as toasts.
- **Forbidden / feature-disabled:** handled by the layout redirect (`kds`). A `FEATURE_GRACE_READONLY` or `RATE_LIMITED` response on a mutation only shows the generic toast ([errors](../../../../../../global/errors.md)).
- **Offline:** a "Live"/"Offline" badge reflects `socket.connected` events only. The layout `OfflineIndicator` covers network state ([offline](../../../../../../global/offline.md)). There's no polling fallback.
- **Priority:** `urgent` and `high` tickets are flagged and sorted first. `customer_qr` orders get a QR badge.

## Realtime
See [realtime](../../../../../../global/realtime.md). Namespace `/orders` (shared singleton from `lib/socket.ts`).

| Event | Payload | Handling |
|---|---|---|
| `connect` | — | `isConnected=true`, emit `join:business <businessId>`, toast "Real-time updates connected" |
| `disconnect` / `connect_error` | error | `isConnected=false`. On error, toast "Connection failed: …". |
| `order:created` | full order | Immediate `invalidate('app:orders')`. Sound: priority double-beep if `urgent`/`high`, else chime. Toast "QR Order / New order: {orderNumber} (Table N)". |
| `order:updated` | full order | Debounced (400 ms) invalidate |
| `order:completed` | `{orderId}` | Debounced invalidate, all-ready sound, toast "Order completed" |
| `item:status` | `{orderId,itemId,status,order}` | Debounced invalidate. Cancelled-item sound if `status==='cancelled'`. |

- **Unmount:** removes the four event handlers, emits `leave:business`, calls `disconnectSocket()`, clears timers.
- There's no polling. Sounds are synthesised with Web Audio (`utils/kds-sounds.ts`) and gated by `soundEnabled`.
- The server (FIX-LOG C1) authenticates the session from the handshake, and `join:business` checks active membership. A refused join returns a `wsError` ack (`UNAUTHENTICATED`, `FORBIDDEN`, `BUSINESS_SUSPENDED`, `BUSINESS_DELETED`) that the client ignores.

## Validation rules
None client-side.

Server rules:
- Item transitions follow `ITEM_STATUS_TRANSITIONS` (no backwards moves).
- Items can be changed only when the order is `active`, `preparing` or `ready`. `pending_approval` orders are listed but their item actions fail.
- Order status follows a state machine. Conflict → 409 "Order is already …".

## Navigation
- **Reached from:** sidebar "Kitchen Display → Orders Queue" (`requiredFeature: 'kds'`), bottom nav "KDS".
- **Links / goes to:** none (self-contained). There's no `/kitchen-display` index page, so the parent URL has no route.

## Design references
Visual references (inspiration, not spec): [R04](../../../../../../../design-refs/R04-floor-plan-table-details.png).
- **Per-item status (R04):** each ticket lists items with quantity, modifiers and notes, and the item status badge (`pending`, `preparing`, `ready`, `served`, `cancelled`) from the status map in `@ocopus/domain`. Start, Done, Back and Served act through `PATCH …/orders/:orderId/items/:itemId/status` (or `…/items/bulk-status`), as ORD-FR-51.
- **Ticket header:** order number, table (`tableNumber`) or order type, elapsed time and priority; progress is ready over non-cancelled items.
- **Late warning (R04 "late served"):** today's thresholds are fixed (10 and 15 min, ORD-FR-55). A late flag against the order's own target uses `estimatedCompletionTime` when present (`KITCHEN-DISPLAY-ORDERS-SA-03`).
- Not copied: R04's floor plan, prices, payment summary and "Payment now". The KDS shows no money and takes no payment.

## Known issues and rebuild notes
- **`_stationMeta` is dropped.** The ticket mapping doesn't copy `_stationMeta`, so "Waiting on other stations (N items)" never renders. In station mode the server excludes `ready` items, so "Station Ready" can only appear optimistically just before the ticket disappears.
- **Cancelled items block completion.** `allReady` requires every item, including cancelled ones, to be `ready`/`served`. An order with any cancelled item never offers "Complete Order", even though the server derives `ready` from non-cancelled items only. In the rebuild, exclude cancelled items (match `deriveOrderStatus`).
- **Load errors are hidden.** `ordersError` is never shown, so a failed load reads as "All caught up!". Show an error with retry.
- **The shared socket gets broken.**
  - The `[business]` layout already connects the `/orders` singleton and joins the room. When the KDS mounts on an already-connected socket, `connect` never fires, so the badge stays "Offline" and the "connected" toast never shows.
  - On unmount the KDS calls `leaveBusiness` + `disconnectSocket()`, which kills the layout's connection, so `subscription:plan_changed` stops for the rest of the session.
  - `socket.on('connect' | 'disconnect' | 'connect_error')` handlers are never removed, so they pile up on every visit (duplicate joins and toasts).
  - In the rebuild: reference-count the connection and track the join ack, not `connected`.
- **No fallback when the socket is down.** Add a periodic refetch while disconnected. Per README "Rebuild requirements", pollers must not go through the shared GET cache (FE §4 in [09-frontend-contract](../../../../../../../../api-audit/09-frontend-contract.md)).
- **Membership isn't re-checked on an open socket** (FIX-LOG C1 follow-up). A removed staff member keeps receiving tickets until they reconnect.
- **No role gating.** VIEWER sees every action and gets 403s. Hide mutations for read-only roles.
- **Errors aren't classified.** Handle `FEATURE_DISABLED`, `FEATURE_GRACE_READONLY` and `RATE_LIMITED` instead of generic toasts. Start All fires N parallel requests (`Promise.allSettled`), which can hit the global throttle (15/1s, 100/10s, 300/60s per `app.module.ts:89`), so prefer `bulk-status`.
- **Station selector:** a station 403 (plan `kitchenDisplay` missing) is silently treated as "no stations". The selector is a raw `<select>`.
- `getSocket` is imported but unused.
- **`pending_approval` tickets** (QR orders awaiting acceptance) are listed with Start/Done buttons that always fail server-side.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `KITCHEN-DISPLAY-ORDERS-MF-01` | P1 | Cancelled items count against `allReady`, so an order with any cancelled item never offers "Complete Order". | Exclude cancelled items (match server `deriveOrderStatus`). | `orders/+page.svelte:552` |
| `KITCHEN-DISPLAY-ORDERS-MF-02` | P1 | `ordersError` is never rendered; a failed load reads as "All caught up!". | Error state with retry. | `+page.ts`; Known issues |
| `KITCHEN-DISPLAY-ORDERS-MF-03` | P1 | The page reuses the layout's `/orders` socket but waits for `connect` (badge stuck "Offline"), then `disconnectSocket()` + `leave:business` on unmount kill the layout connection; `connect`/`disconnect`/`connect_error` handlers are never removed and pile up. | Reference-counted shared connection; track the `join:business` ack (incl. `wsError` `UNAUTHENTICATED`/`FORBIDDEN`/`BUSINESS_SUSPENDED`/`BUSINESS_DELETED`), not `connected`; remove every handler. | `orders/+page.svelte:142-198`; FIX-LOG C1 |
| `KITCHEN-DISPLAY-ORDERS-MF-04` | P1 | No refresh while the socket is down: the queue silently freezes. | Poll while disconnected, bypassing the shared GET cache. | README "Pollers"; 09-frontend-contract §4 |
| `KITCHEN-DISPLAY-ORDERS-MF-05` | P1 | `_stationMeta` is dropped by the ticket mapping, so "Waiting on other stations" never renders; with server-excluded `ready` items, "Station Ready" only flashes optimistically. | Carry `_stationMeta`; design station mode around server filtering. | `orders/+page.svelte:696`; `order.service` `getActiveOrders` |
| `KITCHEN-DISPLAY-ORDERS-MF-06` | P1 | Mutation errors are generic ("Failed to update item status"); `FEATURE_GRACE_READONLY`, `RATE_LIMITED`, 409 transition conflicts are not distinguished. | Classify errors and show the server message. | `orders/+page.svelte:334,385` |
| `KITCHEN-DISPLAY-ORDERS-MF-07` | P1 | A station-list 403 (feature `kds` or plan `kitchenDisplay`) is treated as "no stations". | Show the plan/feature reason. | `kitchen-station.controller.ts:28-29` |
| `KITCHEN-DISPLAY-ORDERS-MF-08` | P1 | VIEWER sees every action and gets 403s. | Hide mutations for read-only roles. | Access section |
| `KITCHEN-DISPLAY-ORDERS-MF-09` | P1 | `pending_approval` tickets show item actions the server rejects. | Hide item actions (or show accept/reject) for `pending_approval`. | `order.service` item-change rule |
| `KITCHEN-DISPLAY-ORDERS-MF-10` | P2 | Start All fires N parallel item calls and can hit the throttle. | Use `PATCH …/items/bulk-status`. | `orders/+page.svelte:352` |
| `KITCHEN-DISPLAY-ORDERS-MF-11` | P2 | An open socket keeps receiving tickets after the member is removed. | Handle server-side revocation (backend follow-up) and a forced leave on the client. | FIX-LOG C1 follow-up |
| `KITCHEN-DISPLAY-ORDERS-MF-12` | P2 | Raw `<select>` station picker; unused `getSocket` import. | Shared Select; remove dead import. | `orders/+page.svelte:49,456` |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `KITCHEN-DISPLAY-ORDERS-SA-01` | P2 | Reprint KOT for a ticket. | Existing (`POST …/orders/:orderId/reprint-kot`, `order.ts#reprintKot`) | `order.controller.ts:546` |
| `KITCHEN-DISPLAY-ORDERS-SA-02` | P2 | Accept / reject a `pending_approval` QR order from the KDS (if the kitchen is the approver). | Existing (`POST …/orders/:orderId/{accept,reject}`) | `order.controller.ts:562,581` |
| `KITCHEN-DISPLAY-ORDERS-SA-03` | P2 | "Late" flag on a ticket (and on the table/order panels) when it passes its own target time, not only the fixed 10/15-minute elapsed bands. | Partial: `Order.estimatedCompletionTime` exists but is set only when `estimatedMinutes` is sent on create (the POS doesn't send it, `POS-NEW-ORDER-SA-06`). Needs backend work for a default target: menu `preparationTime` isn't copied onto order items and there is no business-level prep SLA setting | design-refs R04 |
