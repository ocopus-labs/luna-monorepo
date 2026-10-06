# Tables — Reservations

- **Route:** `/[business]/[slug]/tables/reservations` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/tables/reservations/+page.svelte` (+ `+page.ts`; parent `tables/+layout.svelte`)
- **Area:** Tables / reservations

## Purpose
Staff take and manage table bookings here: create, edit, confirm, cancel and delete them, with an optional table assignment.

## Access
- **Who:** staff session with business membership. The UI doesn't check roles.
- **Backend roles:** the controller carries `@RequireBusinessFeature('reservations')`.
  | Endpoint | Roles |
  |---|---|
  | `GET …/reservations`, `…/reservations/stats` | any member |
  | `POST` create, `PATCH`, `POST …/confirm`, `…/cancel`, `…/seat`, `…/complete` | BUSINESS_OWNER, FRANCHISE_OWNER, MANAGER, STAFF |
  | `DELETE` | BUSINESS_OWNER, FRANCHISE_OWNER, MANAGER |
  | `GET …/tables` | gated on `tables` |
- **Feature gate:**
  - `/tables` → `tables` is checked first, then `/tables/reservations` → `reservations`.
  - If either is missing, the user is redirected to `/[business]/[slug]/dashboard?feature_disabled=<slug>`.
  - The tab is hidden unless `reservations` is enabled (or `enabledFeatures` is empty).
  - See [permissions-and-features](../../../../../../global/permissions-and-features.md).

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:**
  | Param | Meaning | Default |
  |---|---|---|
  | `page` | 1-based page | 1 |
  | `limit` | page size, clamped to 1–100 | 20 |
  | `date` | exact `YYYY-MM-DD`, passed to the server | — |
  | `status` | reservation status, passed to the server | — |

  The UI never sets `date` or `status`. Only hand-written URLs use them.
- **Parent layout data used:** `businessId`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load | `GET /business/:businessId/reservations?limit&offset[&date][&status]` (`lib/api/table.ts#getReservations`) | Current page | Server sorts by `reservationDate` then `reservationTime` **ascending**, so page 1 is the oldest. Returns `{reservations, total}`. Server `@HttpCacheTTL(10)`. SvelteKit `fetch`, so no client cache. |
| load | `GET /business/:businessId/reservations/stats` (`table.ts#getReservationStats`) | `{total, today, upcoming, pending, confirmed, cancelled}` | TTL 15s. **Unused**: the KPIs are recomputed client-side. |
| load (independent; `allSettled`) | `GET /business/:businessId/tables` (`table.ts#getTables`) | Table picker and table names | On failure: `tables: []` |

If the reservations or stats call fails: empty list, zero stats, `page 1`, and `error` is set. **`error` isn't rendered.**

**`Reservation` model:**
- `id`, `tableId?`, `table?`
- `customerName`, `customerPhone?`, `customerEmail?`
- `partySize`, `reservationDate` (`YYYY-MM-DD`), `reservationTime` (`HH:MM`), `duration?`
- `status`: `pending | confirmed | seated | completed | cancelled | no_show`
- `notes?`, `specialRequests?`, `source?`
- Timestamps: `confirmedAt`, `seatedAt`, `completedAt`, `cancelledAt`, plus `cancellationReason?`

## Client state
- `reservations`: local copy, mutated from responses. `tables`.
- **Filters** (client-side, over the **current page only**):
  - `searchQuery`: name, case-insensitive; or phone substring.
  - `dateFilter`:
    | Value | Matches |
    |---|---|
    | `today` | `= today` |
    | `upcoming` (default) | `≥ today` |
    | `past` | `< today` |
    | `all` | everything |
  - `statusFilter`: `all | confirmed | pending | seated | completed | cancelled`. `no_show` isn't offered.
- `today` = `new Date().toISOString().split('T')[0]`, which is the **UTC** date.
- **KPIs** (computed from the loaded page):
  | KPI | Counts |
  |---|---|
  | Today | `date = today`, not cancelled |
  | Upcoming | `date > today`, not cancelled |
  | Pending | `status = pending` |
- **Add form:** `customerName`, `customerPhone`, `customerEmail`, `reservationDate`, `reservationTime`, `partySize` (2), `tableId`, `notes`.
- **Edit:** `editingReservation` (shallow copy).
- **Confirm dialogs:** cancel (with an optional reason input) and delete.
- **Persistence:** none. Pagination lives in the URL.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| New Reservation | name, date and time filled in | `POST /business/:businessId/reservations` (`table.ts#createReservation`) `{customerName, customerPhone?, customerEmail?, reservationDate, reservationTime, partySize, tableId?, notes?}` | Appended locally. Toast. Form reset. | Toast via `userFriendlyError`, e.g. 409 conflict when the table already has an overlapping booking, or 400 "Table not found" |
| Confirm | status `pending` | `POST …/reservations/:id/confirm` (`table.ts#confirmReservation`) | Row replaced | Toast |
| Edit → Save | — | `PATCH …/reservations/:id` (`table.ts#updateReservation`) `{customerName, customerPhone, customerEmail, reservationDate, reservationTime, partySize, tableId, notes}` | Row replaced. Dialog closes. | Toast |
| Cancel | status not `cancelled`/`completed` | ConfirmDialog with an optional reason, then `POST …/reservations/:id/cancel` `{reason?}` (`table.ts#cancelReservation`) | Row replaced. The server re-syncs the table's status. | Toast |
| Delete | always shown | ConfirmDialog, then `DELETE …/reservations/:id` (`table.ts#deleteReservation`) | Row removed | Toast. STAFF gets 403. |
| Filter / search | — | none | — | — |
| Previous / Next page | `page > 1` / `page < totalPages` | `goto(?page=N&limit=L)` reruns load | — | — |

**Not exposed** even though both the API wrappers and the routes exist:
- Seat: `POST …/seat {tableId}` (`table.ts#seatReservation`)
- Complete: `POST …/complete` (`completeReservation`)
- Reservation detail (`getReservationById`)

There's no no-show action and no `no_show` route.

## UI states
- **Loading:** blocking load.
- **Empty:**
  - "No reservations yet" (+ New Reservation) when the page has none.
  - "No reservations found — Try adjusting your filters" when the filters remove everything.
- **Error:** shows as empty.
- **Footer:** "Showing a to b of total", with Previous/Next.
- **Forbidden:** VIEWER sees every control and gets 403s. STAFF Delete → 403. `FEATURE_DISABLED` is handled by the layout redirect. `FEATURE_GRACE_READONLY` and `RATE_LIMITED` show only as generic toasts ([errors](../../../../../../global/errors.md)).
- **Offline:** none ([offline](../../../../../../global/offline.md)).

## Realtime
None. The list isn't refetched after mutations, only patched locally.

## Validation rules
| Rule | Where |
|---|---|
| Name (trimmed), date and time required on create | Client |
| Edit has no required-field checks | — |
| Party size: `min=1 max=20` | Input attributes only |
| Email field uses `type=email` | Not enforced |
| Overlapping booking on the same table and date | Server: 409 Conflict |
| Confirm only from `pending`; cancel not from `completed`/`cancelled`; seat only from `pending`/`confirmed`; complete only from `seated`/`confirmed` | Server |

## Navigation
- **Reached from:** the tables tab bar (`tables/+layout.svelte`).
- **Links / goes to:** the Layout and Waitlist tabs.

## Design references
Visual references (inspiration, not spec): [R04](../../../../../../../design-refs/R04-floor-plan-table-details.png), [R12](../../../../../../../design-refs/R12-dashboard-team-time-tracker.png).
- **Next-up card (R12 reminder):** the next `pending` or `confirmed` booking today: time, name, party size and table, with Seat (`POST …/reservations/:id/seat`, table picker) and Confirm (`TABLES-RESERVATIONS-SA-02`).
- **KPI cards (R12 hero + cards):** today, upcoming, pending, confirmed and cancelled from `GET …/reservations/stats` (TBL-FR-23), never counted from the loaded page; a card's drill-in arrow sets the matching server filter in the URL.
- **Reserved tables on the floor (R04):** the layout shows a reserved table's booking time (`TABLES-LAYOUT-SA-06`); here, the Seat/assign picker lists only suitable tables (capacity, status, `settings.isReservable`).
- **List:** status badges from the reservation status map (`pending`, `confirmed`, `seated`, `completed`, `cancelled`, `no_show`) and only the actions legal for each state (TBL-FR-24).
- Not copied: R12's team list, time tracker and progress gauge.

## Known issues and rebuild notes
- **Filtering and sorting are broken.**
  - The date and status filters run on the client over one ascending page. With the default "Upcoming" filter and more than 20 reservations, page 1 holds the oldest (past) bookings, so the list can look empty while upcoming bookings sit on later pages.
  - The KPIs have the same problem.
  - In the rebuild: send `date`/`startDate`/`endDate`/`status` to the server (the load already supports `date`/`status`), and sort upcoming bookings first.
- **Pagination links drop `date`/`status`** query params.
- **`today` uses the UTC date**, which is wrong near midnight for non-UTC businesses. Use the business timezone ([formatting](../../../../../../global/formatting.md)).
- **Missing workflow:** no Seat (which assigns a table), Complete or No-show actions, so bookings never reach `seated`/`completed` from this UI. Seating a reserved table from the Layout page doesn't update the reservation.
- **Unused data:** `stats` from the server is loaded but unused. The load `error` is never shown.
- **Stale reads:** the server's 10s list cache isn't invalidated, so a reload right after confirm, cancel or seat can briefly show the old state ([09-frontend-contract](../../../../../../../../api-audit/09-frontend-contract.md) §4, "Tables / reservations").
- **The table picker** lists every table regardless of capacity, status or `settings.isReservable`.
- **Role gating:** hide Delete for STAFF and all mutations for read-only roles. Handle the 403 codes from the README "Rebuild requirements".
- **Customer PII:** name, phone and email are entered here. Follow the domain rules in [client-storage](../../../../../../global/client-storage.md) and don't cache or persist them on the client.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `TABLES-RESERVATIONS-MF-01` | P1 | Date/status filters and KPIs run client-side over one ascending page: with >20 bookings the default "Upcoming" view can look empty. | Server-side filters (`date`/`startDate`/`endDate`/`status`), upcoming first; server stats. | Known issues |
| `TABLES-RESERVATIONS-MF-02` | P1 | No Seat, Complete or No-show actions, so bookings never reach `seated`/`completed`. | Full lifecycle: seat (assign table) → complete; no-show. | existing `POST …/seat`, `…/complete`; Known issues |
| `TABLES-RESERVATIONS-MF-03` | P1 | `today` uses the UTC date. | Business timezone. | formatting.md |
| `TABLES-RESERVATIONS-MF-04` | P1 | Load `error` never shown; failure looks empty. | Error state. | Data loaded |
| `TABLES-RESERVATIONS-MF-05` | P1 | No role gating: Delete (MANAGER+) shown to STAFF; mutations shown to read-only roles. | Gate by role; handle README 403 codes. | routes.json |
| `TABLES-RESERVATIONS-MF-06` | P2 | Pagination links drop `date`/`status`. | Keep query params. | Known issues |
| `TABLES-RESERVATIONS-MF-07` | P2 | Server 10 s list cache not invalidated after confirm/cancel/seat. | Fresh read after mutation. | §4 |
| `TABLES-RESERVATIONS-MF-08` | P2 | Table picker ignores capacity, status and `settings.isReservable`. | Filter suitable tables. | Known issues |
| `TABLES-RESERVATIONS-MF-09` | P2 | Customer PII (name, phone, email) entered here. | Never cache or persist client-side. | client-storage.md |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `TABLES-RESERVATIONS-SA-01` | P2 | Reservation detail view. | existing `GET …/reservations/:id` (`getReservationById`) | routes.json |
| `TABLES-RESERVATIONS-SA-02` | P2 | "Next up" card: the next pending or confirmed booking today with Seat and Confirm. | Existing (`GET …/reservations?date=<business today>&status=confirmed` (and `pending`), sorted by `reservationTime` ascending; `POST …/reservations/:id/seat`, `…/confirm`) | design-refs R12 |
