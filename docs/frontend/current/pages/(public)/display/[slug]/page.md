# Public order display board

- **Route:** `/display/:slug` · **File:** `frontend/src/routes/(public)/display/[slug]/+page.svelte` + `+page.ts` (bare `display/+layout.svelte`, no header or footer)
- **Area:** (public) / customer-facing order status screen (TV/kiosk)

## Purpose
A wall screen at the business lists order numbers as "Preparing" and "Ready", and chimes when an order becomes ready.

## Access
- **Who:** anonymous. The backend `GET /display/:slug/queue` is `@AllowAnonymous`, 5/2s and 60/min. The socket room `join:display` is unauthenticated by design and only carries change pings with no PII (FIX-LOG C1).
- **Redirects and guards:** **broken today**. `/display` isn't on the hook's public allowlist, so an unattended screen without a staff session is redirected to `/login`. It only works on a device signed in as staff.

## Inputs
- **Route params:** `slug`, the business slug.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| universal load | `GET /display/:slug/queue` (`lib/api/display.ts#getDisplayQueue`) | `{businessName, businessLogo, businessId, orders[]}`. Each order has `{id, orderNumber, status:'preparing'\|'ready', orderType, updatedAt}`. | Load `fetch`, so not cached. A 404 throws "Business not found"; anything else throws 500. |
| Every 10s | same, through the shared client | Poll fallback. It also refreshes the name and logo. | **The 30s client GET cache applies**, so this effectively refreshes every 30s (FE §4). |
| On `display:changed` | same | Refetch after a ping | **Also cached.** A ping within 30s of the last fetch returns stale data, which defeats the socket. |

## Client state
- `orders`, `businessName`, `businessLogo`.
- Derived `preparingOrders` and `readyOrders`.
- `lastReadyIds: Set`: drives the chime when a new id appears in ready.
- `readyTimers: Map<id, timeout>`: each ready order is hidden 5 minutes after it became ready. For orders already ready at load, the remaining time is computed from `updatedAt`.
- `currentTime`: a clock ticking every 1s.
- Display formatting:
  - The order number shows the part after the first `-`, uppercased (`ORD-ABC123-WXYZ` → `ABC123-WXYZ`).
  - Order type labels are Dine In, Takeaway, Delivery and Online.
- The chime is a three-tone Web Audio sequence. Errors are ignored.

## User actions
None. The screen is passive.

## UI states
- An empty state per column.
- Logo when available. The `<title>` is "Order Display - {businessName}".

## Realtime
- `connectSocket()` (`lib/socket.ts`), then `join:display <slug>`. It joins on every `connect` event and immediately if already connected, because rooms don't survive a reconnect.
- On `display:changed {orderId, status}`, it refetches the queue.
- Cleanup: unsubscribes, emits `leave:display <slug>` and clears all timers.
- If the socket fails, the 10s poll continues on its own.
- Socket client details: see [global/](../../../../global/).

## Validation rules
None.

## Navigation
- **Reached from:** a URL configured by staff on the screen device.
- **Links / goes to:** none.

## Known issues and rebuild notes
- **Make the route anonymous.** Kiosk screens have no staff session.
- **The refetch must bypass the client cache**, both on `display:changed` and in the poll (FE §4).
- **Auto-hide bug:**
  1. The 5-minute removal only drops the order locally and deletes it from `lastReadyIds`.
  2. The next poll or refetch returns it again, because the server still lists it as ready.
  3. It reappears, re-chimes and is rescheduled.
  
  Fix this either by filtering by age on the server, or by keeping a client "hidden" set that survives refetches.
- The `AudioContext` is created without a user gesture. Browsers block autoplay until the screen is interacted with, so offer a one-time "enable sound" action.
- Consider applying the `{orderId, status}` from the ping directly, rather than doing a full refetch.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `DISPLAY-SLUG-MF-01` | P0 | Kiosk screens without a staff session bounce to `/login`, so the board cannot run unattended | Must be on the anonymous allowlist; no staff-session lookup | `hooks.server.ts:61-67` |
| `DISPLAY-SLUG-MF-02` | P1 | Poll and `display:changed` refetch go through the 30 s GET cache, so the socket ping usually re-renders stale data | Uncached refetch; optionally apply `{orderId, status}` from the ping directly | `display/[slug]/+page.svelte:219-224`; FE §4 |
| `DISPLAY-SLUG-MF-03` | P1 | Orders auto-hidden after 5 min reappear and re-chime on the next refetch | Server-side age filter, or a client hidden set that survives refetches | this page |
| `DISPLAY-SLUG-MF-04` | P1 | `join:display` ack ignored, so `NOT_FOUND` is silent | Read the ack and show "board not found" | `lib/socket.ts` |
| `DISPLAY-SLUG-MF-05` | P2 | `AudioContext` blocked without a gesture | One-time "enable sound" action | this page |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| — | — | Nothing beyond the must-fix rows | — | — |
