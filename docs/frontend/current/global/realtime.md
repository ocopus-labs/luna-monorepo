# Realtime (Socket.IO)

Two backend gateways exist. The frontend reaches `/orders` through `frontend/src/lib/socket.ts` (a shared singleton) and `/waitlist` through an ad-hoc socket in one page.

## 1. Connection

| Aspect | `/orders` (`lib/socket.ts:30-62`) | `/waitlist` (`tables/waitlist/+page.svelte:202-214`) |
|---|---|---|
| URL | `{PUBLIC_API_BASE origin}/orders` | `{origin}/waitlist` |
| Options | `withCredentials`, `autoConnect: false`, transports websocket then polling, reconnect 10× at 1-5 s, timeout 10 s | the same, but `autoConnect: true` |
| Instances | **One per tab**, lazily created, with socket.io-client imported dynamically | one per page mount |
| Auth | Better Auth cookie on the handshake. The backend resolves the user per socket (`getSocketUser`). Anonymous sockets are **allowed**. | Anonymous sockets are **disconnected** with an `error` event `{code:'UNAUTHENTICATED'}` (`backend/src/modules/waitlist/waitlist.gateway.ts:56-66`) |
| CORS | `frontendOrigins()` plus `http://localhost:4173` | same |

## 2. Contract

### `/orders` namespace (`backend/src/modules/order/order.gateway.ts`)

| Client → server | Payload | Rule | Ack |
|---|---|---|---|
| `join:business` | `businessId: string` | Needs a staff session (otherwise `UNAUTHENTICATED`), active membership through `resolveBusinessMembership` (direct or franchise, otherwise `FORBIDDEN`), and a business that isn't blocked (otherwise `BUSINESS_SUSPENDED` / `BUSINESS_DELETED`). Joins room `business:<id>`. (`:92-133`) | `{event:'joined',data:{businessId}}` or `{event:'error',data:{code,message}}` |
| `leave:business` | `businessId` | — (`:135-146`) | `{event:'left'}` |
| `join:display` | `slug: string` | Anonymous. Looks up the business by slug (`NOT_FOUND` if missing) and joins `display:<businessId>`. (`:149-166`) | `{event:'joined:display',data:{slug}}` |
| `leave:display` | `slug` | — (`:168-182`) | `{event:'left:display'}` |

| Server → client | Room | Payload | Trigger |
|---|---|---|---|
| `order:created` | `business:<id>` | full order (with customer PII) | `emitOrderCreated` (`:200`) |
| `order:updated` | `business:<id>` | full order | `emitOrderUpdated` (`:206`) |
| `item:status` | `business:<id>` | `{orderId, itemId, status, order}` | `emitItemStatusChanged` (`:212`) |
| `order:completed` | `business:<id>` | `{orderId}` | `emitOrderCompleted` (`:222`) |
| `menu:published` | `business:<id>` | `{businessId}` | `@OnEvent('menu.published')` (`:230-239`) |
| `subscription:plan_changed` | `business:<id>` | `{businessId, userId, previousPlan, newPlan, isUpgrade}` | `backend/src/lib/events/order.listener.ts:103-122` |
| `display:changed` | `display:<id>` | `{orderId, status}` only, with no PII. Sent on create, update and complete (`:188-196`). | — |

**The frontend never reads acks.** `joinBusiness` and `joinDisplay` emit without a callback (`socket.ts:78-109`), so `FORBIDDEN`, `BUSINESS_SUSPENDED` and the other error codes are silently ignored. `joinBusiness` and `leaveBusiness` are also **no-ops when the socket isn't connected yet**: they check `sock?.connected`, so callers must re-join on `connect`.

### `/waitlist` namespace (`waitlist.gateway.ts`)

| Event | Payload / rule |
|---|---|
| → `join:business`, `leave:business` | Same membership and status rules as `/orders` (`:79-123`) |
| ← `waitlist:updated` | The full queue array (guest names and phones), sent to `business:<id>` (`:139`) |

The public `/waitlist/track/<token>` page **never connects**. It polls HTTP.

## 3. Consumers

| Consumer | Events | Join | Teardown |
|---|---|---|---|
| `[business]/+layout.svelte:35-63` | `subscription:plan_changed` → toast and `invalidateAll()` | `join:business` on every `connect`, plus immediately if already connected | `leave:business` and listener cleanup |
| KDS orders `kitchen-display/orders/+page.svelte:~130-199` | `order:created`, `order:updated`, `order:completed`, `item:status`. Toasts on connect and disconnect, plus sounds. | own `join:business` on connect | **`leaveBusiness` + `disconnectSocket()`** |
| KDS hall `kitchen-display/status/+page.svelte:~120-188` | same set | same | **`leaveBusiness` + `disconnectSocket()`** |
| Pending approval `orders/pending-approval/+page.svelte:137-170` | `order:created` (prepends when `pending_approval` and online), `order:updated` (removes when it leaves that status) | relies on the layout's join | removes listeners |
| POS new order `pos/new-order/+page.svelte:251-271` | `menu:published` → `invalidateMenuCache()` and `invalidate('app:menu')` | relies on the layout | removes the listener |
| Public display `(public)/display/[slug]/+page.svelte:199-245` | `display:changed` → refetches `getDisplayQueue(slug)` over HTTP | `join:display` on every connect | `leave:display` |
| Waitlist `tables/waitlist/+page.svelte:193-238` | `waitlist:updated` → replaces the queue | `join:business` on connect | `leave:business` and disconnect |

Defects:
- **KDS kills the shared socket.** Leaving either KDS page disconnects the tab-wide `/orders` socket and leaves the business room. A manual `disconnect()` turns off auto-reconnect, so the layout's `subscription:plan_changed` and every later page's listeners stay dead until some page calls `connectSocket()` again.
- `menu:published` invalidates `pos-cache` but not the 30 s client GET cache, so `getMenu` can still return the old menu ([api-client.md](api-client.md) §3).
- The display board's refetch goes through the 30 s GET cache, so a `display:changed` ping often re-renders stale data.
- The pending-approval page uses `socket` truthiness (always true in the browser) to choose between sockets and polling, so its polling fallback (§4) never runs.
- The waitlist polling fallback only runs if the dynamic `import('socket.io-client')` throws. A connection failure or an `UNAUTHENTICATED` disconnect leaves the page with no updates.

## 4. Polling (fallback or primary)

| Page | Interval | Call | Cached? |
|---|---|---|---|
| `(public)/display/[slug]` | 10 s (plus a 1 s clock tick) | `getDisplayQueue` | yes (30 s), so effectively 30 s |
| `(order)/order/track/[trackingToken]` | 10 s | `getOrderTracking` | yes, so effectively 30 s |
| `(public)/waitlist/track/[token]` | 15 s | `trackWaitlistPosition` | yes, so effectively 30 s |
| `(public)/delivery/track/[token]` | none; manual Refresh button only (`+page.svelte:88,244`) | delivery tracking getter | yes |
| `orders/pending-approval` | 30 s `invalidate('app:pending-approval-orders')`, only when there's no socket (never, see above) | load `fetch` | no |
| `tables/waitlist` | 30 s `refreshQueue` (import failure only) | — | — |
| `team/+page.svelte:70` | 30 s (relative-time refresh) | — | — |
| `dashboard/subscriptions/result` | interval `getMySubscription` until active | cached | yes |
| `admin/monitoring` | interval refresh | — | — |
| `maintenance` | 30 s `fetch('/api')` (wrong URL, see [app-shell.md](app-shell.md) §8) | raw | no |
| Service worker | update check every 1 h (`pwa-update-prompt.svelte:17`) | — | — |

For the rebuild: one socket manager with ref-counted room joins, ack handling (surface `BUSINESS_SUSPENDED` and the others), automatic re-join on reconnect, and pollers that bypass every cache.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `GLOBAL-REALTIME-MF-01` | P0 | KDS calls `disconnectSocket()` on exit, killing the tab-wide socket and the plan-change listener | Ref-counted socket manager: pages acquire and release rooms and never disconnect the shared socket | `kitchen-display/orders/+page.svelte:198`; `status/+page.svelte:187` |
| `GLOBAL-REALTIME-MF-02` | P1 | Join acks never read; `FORBIDDEN`, `BUSINESS_SUSPENDED`, `BUSINESS_DELETED`, `NOT_FOUND` ignored | Emit with an ack callback and surface the code | `socket.ts:78-109` |
| `GLOBAL-REALTIME-MF-03` | P1 | `joinBusiness` is a no-op before connect; rejoin on reconnect is per-caller | The manager tracks desired rooms and rejoins on every `connect` | `socket.ts` |
| `GLOBAL-REALTIME-MF-04` | P1 | Realtime refetches and pollers go through the 30 s GET cache | Refetch with no cache | `(public)/display/[slug]/+page.svelte:219-224` |
| `GLOBAL-REALTIME-MF-05` | P1 | Pending-approval polling fallback never runs; waitlist fallback only on import failure | Poll on disconnect or refused join | §3 |
| `GLOBAL-REALTIME-MF-06` | P2 | Ad-hoc `/waitlist` socket per page | Same manager for every namespace | `tables/waitlist/+page.svelte:202-214` |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `GLOBAL-REALTIME-SA-01` | P2 | Anonymous push for order, delivery and waitlist tracking pages (today they poll) | needs backend work (only `join:display` is anonymous) | §2 |
