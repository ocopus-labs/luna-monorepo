# Tables — Waitlist

- **Route:** `/[business]/[slug]/tables/waitlist` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/tables/waitlist/+page.svelte` (+ `+page.ts`; parent `tables/+layout.svelte`)
- **Area:** Tables / walk-in queue

## Purpose
The host manages the walk-in queue here: add parties, notify them (SMS when a phone number is on file), seat them, cancel them, or mark them as no-shows. The queue updates live across devices.

## Access
- **Who:** staff session with business membership. The UI doesn't check roles.
- **Backend roles:** the controller carries `@RequireBusinessFeature('reservations')`. Every route (`POST /waitlist`, `GET /waitlist/active`, `PATCH /:id/{notify,seat,cancel,no-show}`) is limited to BUSINESS_OWNER, FRANCHISE_OWNER, MANAGER and STAFF, so **VIEWER can't even load the queue** (403).
- **Feature gate:**
  - `/tables` → `tables` is checked, then `/tables/waitlist` → `reservations`.
  - If either is missing, the user is redirected to `/[business]/[slug]/dashboard?feature_disabled=<slug>`.
  - The tab is hidden unless `reservations` is enabled (or the feature list is empty).
  - See [permissions-and-features](../../../../../../global/permissions-and-features.md).

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:** none.
- **Parent layout data used:** `businessId`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load | `GET /business/:businessId/waitlist/active` (`lib/api/waitlist.ts#getActiveWaitlist`) | `{queue: WaitlistEntry[]}` | SvelteKit `fetch`, so no client cache. On failure: `queue: []`, and `error` is set but **not rendered**. A VIEWER's 403 looks like an empty queue. |
| poll fallback (see Realtime) | same call through the default client | Refresh | **Goes through the 30s client GET cache.** |

**`WaitlistEntry` model:**
- `id`, `customerName`, `customerPhone?`, `partySize`
- `status`: `waiting | notified | seated | cancelled | no_show`
- `position`, `estimatedWaitMinutes: number|null`, `trackingToken`
- `notes?`, `notifiedAt?`, `seatedAt?`, `joinedAt`

## Client state
- `queue`: replaced wholesale by socket pushes, patched locally after the user's own actions.
- `actionLoading`: the id of the entry with an action in flight. While set, that row's actions are replaced by a spinner.
- **Form:** `customerName`, `customerPhone`, `partySize` (2), `notes`.
- **KPIs:**
  | KPI | Value |
  |---|---|
  | Waiting | count of `waiting` |
  | Notified | count of `notified` |
  | Total | queue length |
  | Est. Wait (Next) | `estimatedWaitMinutes` of the first `waiting` entry, or `--` |
- **Wait time** since `joinedAt`: "Just now", `Nm`, or `Hh Mm`. It's recomputed only when the component re-renders; there's no ticker.
- **Highlight:** the row at position 1.
- **Persistence:** none.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Add to Waitlist | name non-empty (trimmed), party ≥ 1 | `POST /business/:businessId/waitlist` (`waitlist.ts#addToWaitlist`) `{customerName, customerPhone?, partySize, notes?}` (all trimmed) | Appended. Toast "X added to waitlist (position #N)". Dialog closes and the form resets. | Toast via `userFriendlyError` |
| Notify | status `waiting` | `PATCH …/waitlist/:id/notify` (`notifyWaitlistEntry`) | Entry replaced. The server sets `notified` and SMSes the customer if a phone is on file. Toast. | Toast. Server 400 if not `waiting`. |
| Seat | `waiting` or `notified` | `PATCH …/waitlist/:id/seat` (`seatWaitlistEntry`), no body | Removed locally. Toast. | Toast |
| Cancel | `waiting` or `notified` | `PATCH …/waitlist/:id/cancel` (`cancelWaitlistEntry`) | Removed. Toast. **No confirmation.** | Toast |
| No-show | `waiting` or `notified` | `PATCH …/waitlist/:id/no-show` (`markWaitlistNoShow`) | Removed. Toast. **No confirmation.** | Toast |
| Empty-state action | queue empty | — | Opens the Add dialog | — |

Every mutation also triggers a server `waitlist:updated` broadcast, which then replaces `queue`.

## UI states
- **Loading:** blocking load.
- **Empty:** "No one on the waitlist" with an "Add to Waitlist" action.
- **Error / forbidden:** shown as empty (see Known issues).
- **"Live updates" indicator:** shown whenever the queue isn't empty. **It doesn't reflect socket state.**
- **Busy:** a per-row spinner. Add shows a submitting state.
- **Offline:** none ([offline](../../../../../../global/offline.md)).

## Realtime
The page builds its **own** socket.io connection; it doesn't use the `lib/socket.ts` singleton. See [realtime](../../../../../../global/realtime.md).

- **Connection:** namespace `${PUBLIC_API_BASE minus /api[/vN]}/waitlist`, default `http://localhost:3000`. Options: `withCredentials`, `websocket` then `polling`, 10 reconnect attempts, delay 1–5s, 10s timeout.
- **Events:**
  | Event | Direction | Handling |
  |---|---|---|
  | `connect` | in | emit `join:business <businessId>` |
  | `waitlist:updated` | in, payload: the full active queue `WaitlistEntry[]` | `queue = payload` |
  | `leave:business` + disconnect | out | on effect cleanup |
- **Server rules (FIX-LOG C1):**
  - `/waitlist` authenticates the staff session from the handshake.
  - It **disconnects anonymous sockets**, emitting `error {UNAUTHENTICATED}` first.
  - `join:business` checks active membership.
  - Membership isn't re-checked on an open socket.
- **Polling fallback:** `setInterval(refreshQueue, 30000)`, **only if `import('socket.io-client')` throws**. A socket that fails to connect or drops doesn't start polling. `refreshQueue` swallows errors.

## Validation rules
| Rule | Where |
|---|---|
| Name required (trimmed) | Client |
| Party size ≥ 1 | Client |
| Party size max 50 | Input attribute only |
| Notify only from `waiting`; seat only from `waiting`/`notified` | Server: 400 |

## Navigation
- **Reached from:** the tables tab bar.
- **Links / goes to:** the Layout and Reservations tabs.
- The customer-facing tracker `(public)/waitlist/track/[token]` exists, but this page **doesn't show or share** the `trackingToken` link.

## Known issues and rebuild notes
- **The poller is stale.** `tables/waitlist/+page.svelte:230` polls `GET …/waitlist/active` every 30s through the shared client GET cache (30s TTL keyed by URL), so data can be up to about 60s old (FE §4, [09-frontend-contract](../../../../../../../../api-audit/09-frontend-contract.md)). Pollers must use an uncached request (README "Rebuild requirements"; [api-client](../../../../../../global/api-client.md)).
- **The fallback never runs in practice.** It triggers only when the module import fails, not when the socket is disconnected or `connect_error` fires. In the rebuild: poll (uncached) while disconnected, and refetch on reconnect.
- **The live indicator is misleading.** "Live updates" always shows. Bind it to the actual connection and join-ack state, and handle the server's `UNAUTHENTICATED`/`FORBIDDEN` ack or error.
- **The socket can leak.** If the effect is cleaned up before the async import resolves, the socket is created afterwards and never closed. The page also opens a second socket connection alongside the app-wide `/orders` socket.
- **Wait times don't tick** (no timer).
- **Load errors are hidden.** A VIEWER gets an empty queue instead of a forbidden state.
- **Seat doesn't assign a table** or start a table session or order. Consider linking seating to a table, as on the Layout page.
- **Cancel and No-show** need a confirmation or an undo.
- **No "copy/share tracking link"** for `trackingToken`.
- **Handle error codes:** `FEATURE_DISABLED`, `FEATURE_GRACE_READONLY`, `RATE_LIMITED`.
- **PII:** name and phone are shown in plaintext in this staff view. Don't persist them on the client ([client-storage](../../../../../../global/client-storage.md)).

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `TABLES-WAITLIST-MF-01` | P1 | Poll fallback goes through the 30 s client GET cache (`+page.svelte:230`), so data can be ~60 s old. | Uncached poll. | README pollers; §4 |
| `TABLES-WAITLIST-MF-02` | P1 | Fallback only runs if the module import fails, not on disconnect/`connect_error`; no refetch on reconnect. | Poll while disconnected; refetch on reconnect. | Known issues |
| `TABLES-WAITLIST-MF-03` | P1 | "Live updates" always shown; the `/waitlist` namespace now disconnects anonymous sockets and acks `UNAUTHENTICATED`/`FORBIDDEN`, which are ignored. | Indicator bound to connection + join ack; handle the error acks. | FIX-LOG C1; realtime.md |
| `TABLES-WAITLIST-MF-04` | P1 | VIEWER gets 403 (every route is STAFF+) shown as an empty queue; load errors hidden. | Forbidden state; error state. | routes.json; Access |
| `TABLES-WAITLIST-MF-05` | P1 | Socket leaks if the effect is cleaned up before the async import resolves; a second socket is opened beside the app-wide one. | One managed connection, closed on unmount. | Known issues |
| `TABLES-WAITLIST-MF-06` | P2 | Wait times don't tick. | Timer. | Known issues |
| `TABLES-WAITLIST-MF-07` | P2 | Cancel/No-show have no confirmation or undo. | Confirm or undo. | Known issues |
| `TABLES-WAITLIST-MF-08` | P2 | Name and phone shown in plaintext. | Never persist client-side. | client-storage.md |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `TABLES-WAITLIST-SA-01` | P2 | Seat to a table (start a table session / order). | existing `POST …/tables/:id/session/start` | Known issues |
| `TABLES-WAITLIST-SA-02` | P2 | Copy/share the tracking link. | existing `GET /waitlist/track/:token` (anonymous) | routes.json |
| `TABLES-WAITLIST-SA-03` | P2 | Handle `FEATURE_DISABLED`, `FEATURE_GRACE_READONLY`, `RATE_LIMITED`. | existing guard codes | README Rebuild requirements |
