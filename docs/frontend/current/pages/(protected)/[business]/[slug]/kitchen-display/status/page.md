# Kitchen Display — Hall (Order Status) Display

- **Route:** `/[business]/[slug]/kitchen-display/status` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/kitchen-display/status/+page.svelte` (+ `+page.ts`)
- **Area:** Kitchen display system (KDS)

## Purpose
A read-only, staff-signed-in "now preparing / ready" board for a screen in the hall or at the pickup counter. It auto-scrolls and updates live. (For the anonymous public board, see `(public)/display/[slug]`.)

## Access
- **Who:** staff session with business membership. The page has no actions, so it doesn't check roles.
- **Backend roles:** `GET …/orders/active` and `GET …/orders` have no `@BusinessRoles`, so any member can read them.
- **Feature gate:** the route prefix `/kitchen-display` maps to `kds`. If it's disabled, the user is redirected to `/[business]/[slug]/dashboard?feature_disabled=kds`. The endpoints themselves aren't feature-gated. See [permissions-and-features](../../../../../../global/permissions-and-features.md).
- **Redirects and guards:** only the layout ones.

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:** none.
- **Parent layout data used:** `businessId` ([business-context](../../../../../../global/business-context.md)).

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (`depends('app:orders')`) | `GET /business/:businessId/orders/active` (`order.ts#getActiveOrders`) | Preparing and ready columns | SvelteKit `fetch`, so no client cache. |
| load, in parallel | `GET /business/:businessId/orders?status=completed&limit=20` (`order.ts#getOrders`) | Recently picked-up orders | Same. |

If either call fails, both lists are empty and `ordersError` is set. **`ordersError` is never rendered.**

## Client state
- `now`: ticks every 1s and drives elapsed time and the clock (HH:MM:SS).
- `isConnected`, `isFullscreen`, `soundEnabled`, `controlsVisible`, `newlyReadyIds: Set<orderId>`, `scrollPaused`.
- **Derived values:**
  | Value | Rule |
  |---|---|
  | `preparingOrders` | active orders with any item `pending` or `preparing` |
  | `readyOrders` | active orders where every item is `ready`/`served`, plus completed orders whose `updatedAt` is within 30 min. First 12 kept. |
  | `totalActive` | preparing + ready |
  | Progress | (ready + served) / total items |
- **Display rules:**
  - Short id: last `-` segment of `orderNumber`, upper-cased, prefixed with `#`.
  - Order-type label. Table `T{n}` only for `dine_in`.
  - `urgent`/`high` priority flagged.
  - Elapsed thresholds: 10 and 15 min.
  - Completed orders show "PICKED UP"; others show "READY".
- **Persistence:** `localStorage['hall-sound']` (`'false'` = muted, default on).

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Refresh | — | `invalidate('app:orders')` reruns both loads | — | — |
| Toggle sound | — | none | persists `hall-sound` | — |
| Toggle fullscreen | Fullscreen API | `requestFullscreen` / `exitFullscreen` | — | ignored |
| Move pointer / touch | — | none | Shows the controls bar, which auto-hides after 5s. Pauses auto-scroll for 10s. | — |
| Wheel / touch on a column | — | none | Pauses auto-scroll for 10s | — |

**Auto-scroll:** every 50 ms each column scrolls 1 px, then jumps back to the top when it reaches the bottom.

## UI states
- **Loading:** blocking load, no skeleton.
- **Empty:**
  - Preparing: "Waiting for orders".
  - Ready: "All caught up".
- **Error:** looks the same as empty (see Known issues).
- **Offline:** "Live" vs "Reconnecting" badge from socket `connect`/`disconnect`. There's no `connect_error` handler and no poll ([offline](../../../../../../global/offline.md)).
- **Newly completed:** the order is highlighted for 5s after `order:completed`.
- **Feature-disabled:** layout redirect.

## Realtime
Namespace `/orders` via `lib/socket.ts` ([realtime](../../../../../../global/realtime.md)).

| Event | Handling |
|---|---|
| `connect` | `isConnected=true`, emit `join:business <businessId>` |
| `disconnect` | `isConnected=false` |
| `order:created` | Immediate invalidate, new-order chime |
| `order:updated`, `item:status` | Debounced (400 ms) invalidate |
| `order:completed {orderId}` | Debounced invalidate, all-ready sound, highlight `orderId` for 5s |

**Unmount:** unsubscribes events, emits `leave:business`, calls `disconnectSocket()`, clears all timers and document listeners.

## Validation rules
None.

## Navigation
- **Reached from:** sidebar "Kitchen Display → Hall Display".
- **Links / goes to:** none.

## Design references
Visual references (inspiration, not spec): [R04](../../../../../../../design-refs/R04-floor-plan-table-details.png).
- **Columns from item status (R04):** R04's per-item "In preparation" / "Served" chips collapse to order-level Preparing and Ready, derived from item statuses with cancelled items excluded (ORD-FR-64), labelled with semantic tokens from the status map in `@ocopus/domain`.
- **What the board shows:** order number, table (dine-in) or order type, and status. R04's guest name, items, prices and payment are not copied: the hall screen is unattended (`KITCHEN-DISPLAY-STATUS-MF-05`, ORD-FR-63).
- No late warning on this board: it faces guests.

## Known issues and rebuild notes
- **The shared socket gets broken** (same as the [Orders Queue](../orders/page.md)):
  - The layout already owns a connected `/orders` socket, so `connect` may never fire here and the badge stays "Reconnecting".
  - On unmount, `disconnectSocket()` and `leaveBusiness` tear down the layout's connection.
  - The `connect` / `disconnect` / `fullscreenchange` listeners are never removed.
- **Join failures are ignored.** The server returns a `wsError` ack on a refused `join:business` (FIX-LOG C1), but the board can't tell. Membership isn't re-checked on an open socket.
- **No socket-down fallback.** Add a refetch interval while disconnected that doesn't go through the shared 30s GET cache (FE §4, [09-frontend-contract](../../../../../../../../api-audit/09-frontend-contract.md); README "Rebuild requirements").
- **Orders with a cancelled item fall off both columns.** `isOrderReady` requires every item, including cancelled ones, to be `ready`/`served`. `isOrderPreparing` needs a pending or preparing item. Exclude cancelled items.
- **Orders with zero items** count as ready (`every` on an empty array).
- **The "recent completed" list is approximate.** It's limited to 20 completed orders filtered by `updatedAt` on the client, so orders edited later (refunds, notes) reappear as "PICKED UP". It also relies on the server's default sort.
- **The board receives full orders** with customer data over `business:<id>` just to show numbers. For a hall screen, consider the minimal `join:display <slug>` → `display:changed {orderId,status}` channel instead (README "Rebuild requirements").
- **Load errors are hidden** behind the empty states.
- Hard-coded grey, red, amber and green utility classes break the design-token rule (styling, not behaviour; noted for the guardrail).
- `getSocket` is imported but unused.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `KITCHEN-DISPLAY-STATUS-MF-01` | P1 | Orders with a cancelled item fall off both columns; zero-item orders count as ready. | Exclude cancelled items; treat empty orders explicitly. | `status/+page.svelte` `isOrderReady` / `isOrderPreparing` |
| `KITCHEN-DISPLAY-STATUS-MF-02` | P1 | Same shared-socket breakage as the queue: waits for `connect` (badge stuck "Reconnecting"), tears down the layout socket on unmount, leaks `connect`/`disconnect`/`fullscreenchange` listeners, ignores the `join:business` `wsError` ack. | Reference-counted connection; track the join ack; remove handlers. | `status/+page.svelte:141-187`; FIX-LOG C1 |
| `KITCHEN-DISPLAY-STATUS-MF-03` | P1 | No refresh while the socket is down. | Poll while disconnected, bypassing the shared GET cache. | README "Pollers"; 09-frontend-contract §4 |
| `KITCHEN-DISPLAY-STATUS-MF-04` | P1 | Load errors (either call in `Promise.all`) show as the empty states; `ordersError` is never rendered. | Error state with retry. | `status/+page.ts:13-28` |
| `KITCHEN-DISPLAY-STATUS-MF-05` | P1 | Full orders, including customer data, are pushed to an unattended hall screen just to show numbers. | Use the minimal `join:display <slug>` → `display:changed {orderId, status}` channel (or a numbers-only payload). | README "Public order display" |
| `KITCHEN-DISPLAY-STATUS-MF-06` | P2 | "Recently picked up" = last 20 completed orders filtered on `updatedAt`, so later edits (refunds, notes) resurface them. | Filter on completion time, server-side. | `status/+page.ts:13` |
| `KITCHEN-DISPLAY-STATUS-MF-07` | P2 | Hard-coded colour utilities; unused `getSocket` import. | Design tokens; remove dead import. | `status/+page.svelte:27` |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `KITCHEN-DISPLAY-STATUS-SA-01` | P2 | Server filter for "completed since T" (e.g. `completedAt ≥ now − 30 min`) for the ready column. | Needs backend work (only `status` / `limit` today) | MF-06 |
