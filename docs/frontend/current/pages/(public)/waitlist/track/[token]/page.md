# Waitlist tracking

- **Route:** `/waitlist/track/:token` · **File:** `frontend/src/routes/(public)/waitlist/track/[token]/+page.svelte` + `+page.ts`
- **Area:** (public) / customer waitlist status

## Purpose
A walk-in customer on the waitlist sees their queue position, estimated wait and status (waiting, notified or seated).

## Access
- **Who:** anonymous, holding the waitlist token. The backend `GET /waitlist/track/:token` is `@AllowAnonymous`, 3/2s and 60/min.
- **Redirects and guards:** **broken today**. `/waitlist` isn't on the hook's public allowlist, so anonymous visitors are redirected to `/login`.

## Inputs
- **Route params:** `token`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| universal load | `GET /waitlist/track/:token` (`lib/api/waitlist.ts#trackWaitlistPosition`) | `{entry}`: `customerName`, `partySize`, `status`, `position`, `estimatedWaitMinutes`, `notes`, `joinedAt`, `notifiedAt`, `seatedAt` | Load `fetch`, so not cached. A 404 throws "Waitlist entry not found"; anything else throws 500. |
| Every 15s | same, through the shared client | Poll | **The 30s client cache applies**, so it effectively refreshes every 30s (FE §4). Errors are ignored silently. The poll **keeps running after a terminal status**. |

## Client state
- `entry`.
- Derived:
  - `isNext`: position 1 and waiting.
  - `isActive`: waiting or notified.
  - Step index: waiting=0, notified=1, seated=2.
- Elapsed wait is computed from `joinedAt` ("Less than a minute", "N minutes", "Xh Ym").

## User actions
None. There is no way to leave the queue.

## UI states
- **Seated:** confirmation.
- **Cancelled or no-show:** an ended state.
- **Notified:** "table almost ready".
- **Next in line:** shown when the customer is next.
- **Waiting:** shows position, estimated wait, party size, elapsed time and staff notes.
- While active, a step tracker and an "updates every 15 seconds" notice are shown.

## Realtime
Polling only. The `/waitlist` socket namespace disconnects anonymous sockets (FIX-LOG C1).

## Validation rules
None.

## Navigation
- **Reached from:** a link given or sent to the customer by staff (`tables/waitlist`).
- **Links / goes to:** none.

## Known issues and rebuild notes
- Make the route anonymous.
- Poll through an uncached client and stop polling at `seated`, `cancelled` or `no_show`.
- Consider a customer "leave waitlist" action. There is no backend route for it today.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `WAITLIST-TRACK-TOKEN-MF-01` | P0 | Anonymous guests bounce to `/login`, so the tracker is unusable | Must be on the anonymous allowlist; no staff-session lookup | `hooks.server.ts:61-67` |
| `WAITLIST-TRACK-TOKEN-MF-02` | P1 | The 15 s poll goes through the 30 s GET cache and keeps running after a terminal status; errors ignored | Uncached polling via `trackWaitlistPosition` that stops at `seated`/`cancelled`/`no_show`, with an error state | `lib/api/waitlist.ts#trackWaitlistPosition` |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| — | — | Nothing beyond the must-fix rows | — | — |
