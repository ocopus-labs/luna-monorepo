# PRD 05 — Tables, reservations and waitlist

- **Status:** Draft · **Owner:** product · **Last updated:** 2026-10-07 (design amendments, §13)
- **Scope:** parity with the current app plus every audit fix and launch decision. Planned features that don't exist yet are out of scope (see GAPS.md "Out of scope", including its 2026-10-06 update).
- **Builds on:** [00-foundations.md](00-foundations.md) for personas, roles, tenancy, errors, data-fetching, design system and shared packages. Don't restate those here; reference them by section. Cited sections: §4 capability map, §6 data fetching, §7 errors, §9 realtime, §13 design system.
- **Related PRDs:** [03-pos-checkout.md](03-pos-checkout.md) (dine-in order type, table picker, session start), [04-orders-kds.md](04-orders-kds.md) (transfer, split, merge).

## 1. Problem and goals

Hosts and floor staff manage tables, bookings and the walk-in queue. Today the floor view is never refreshed, reservations filter one ascending page on the client (the default "Upcoming" view can look empty), bookings can't be seated or completed, seating a reserved table leaves the reservation untouched, the waitlist "live" badge is always on and its fallback never runs, and dine-in depends on the business type rather than enabled features.

| # | Goal (measurable at launch) |
|---|---|
| G1 | A table's status changed on one device is visible on another within 30 s (on focus: immediately). |
| G2 | Reservation lists are correct at any volume: the "Upcoming" view shows the next bookings first with 500 bookings on file (e2e). |
| G3 | Every reservation can move through its whole lifecycle from the UI (pending → confirmed → seated → completed, plus cancelled and no-show). |
| G4 | The waitlist indicator is never "Live" while the socket is down, and the queue still updates within 15 s by poll. |
| G5 | Every dine-in surface (table pages, POS dine-in, table moves, QR) appears exactly when its feature is enabled, for any business type. |

## 2. Personas and roles

> **VIEWER role removed (decision 2026-10-07).** The business `viewer` role no longer exists (existing members were migrated to `staff`). VIEWER columns, rows and criteria below are void; where a read-only rule also names ACCOUNTANT it still applies to ACCOUNTANT.

Personas per 00 §1 (roles §2): host / floor staff (STAFF), manager (MANAGER), owner (BUSINESS_OWNER, FRANCHISE_OWNER), read-only (ACCOUNTANT). Roles below are copied from the controllers; note that several table routes exclude SUPER_ADMIN.

| Capability | STAFF | MANAGER | BUSINESS_OWNER / FRANCHISE_OWNER | ACCOUNTANT | Backend source |
|---|---|---|---|---|---|
| View tables, stats | yes | yes | yes | yes | `GET /tables`, `/tables/stats` |
| Create / edit table, move tables on the floor plan | no | yes | yes | no | `POST /tables`, `PATCH /tables/:id` (incl. `position`) |
| Change status, end session | yes | yes | yes | no | `PATCH /tables/:id/status`, `POST …/session/end` |
| Delete table | no | **no** | yes | no | `DELETE /tables/:id` owners only |
| Generate table QR (one / all missing), rotate a QR | no | yes | yes | no | `POST /qr/table/:id`, `/qr/tables/all` (also SUPER_ADMIN); rotate **BE-TBL-05** (Q57) |
| View existing QR | yes | yes | yes | yes | `GET /qr/table/:id` |
| Maintenance log | no | yes | yes | no | `POST /tables/:id/maintenance` |
| View reservations, stats | yes | yes | yes | yes | no roles |
| Create / edit / confirm / cancel / seat / complete reservation | yes | yes | yes | no | STAFF+ |
| Delete reservation | no | yes | yes | no | MANAGER+ |
| Waitlist (read and every action) | yes | yes | yes | **no (403 on read)** | all routes STAFF+ |

Feature gates (from `feature-registry.ts`): `tables` (FREE); `reservations` requires `tables`; `qr-ordering` requires `tables`. The reservations and waitlist controllers carry `@RequireBusinessFeature('reservations')`; the table controller `tables`.

## 3. Scope

- **In:**
  - `/tables` → `/tables/layout` — [tables/layout](<../current/pages/(protected)/[business]/[slug]/tables/layout/page.md>)
  - `/tables/reservations` — [tables/reservations](<../current/pages/(protected)/[business]/[slug]/tables/reservations/page.md>)
  - `/tables/waitlist` — [tables/waitlist](<../current/pages/(protected)/[business]/[slug]/tables/waitlist/page.md>)
  - Dine-in capability rules used by the POS, order page and QR ordering.
  - The drag-and-drop floor plan for every business with `tables` enabled (Q55, decision 2026-10-06; extended to cafe, bar and food truck), as a view alongside the card grid (TBL-FR-41..43).
  - Staff-side link sharing for the public waitlist tracker (the tracker page itself is [PRD 19](19-public-site-tracking.md), PUB-FR-25; its MF rows are restated here only where staff behaviour depends on them).
- **Out / non-goals:**
  - SMS to waitlist or reservation guests, including "Notify" by SMS (decision 2026-10-06, SMS deferred). Notify marks the entry notified; the host tells the guest in person and the public tracker shows the status (TBL-FR-35).
  - Anonymous realtime for the waitlist tracker (GAPS §5).
  - Online self-booking of reservations (no backend).

## 4. User stories

| ID | Story |
|---|---|
| TBL-US-01 | As a host, I want to see every table's live status, seated time and running bill, so that I can seat the next party. |
| TBL-US-02 | As a host, I want to seat a booked party at a suitable table and start their order, so that the booking and the table stay in step. |
| TBL-US-03 | As a host, I want upcoming bookings first, filtered by day and status, so that I can plan the shift. |
| TBL-US-04 | As a host, I want to add walk-ins to a queue that updates on every device, and mark them notified when their table is ready, so that I don't lose anyone. (SMS notification deferred, decision 2026-10-06.) |
| TBL-US-08 | As a restaurant manager, I want to arrange tables on a floor plan by dragging them (or with the keyboard), so that the plan matches the room. |
| TBL-US-05 | As a host, I want to share a waitlist tracking link, so that guests can wait elsewhere. |
| TBL-US-06 | As a manager, I want to add and edit tables and print their QR codes, so that guests can order from the table. |
| TBL-US-07 | As an owner of any business type, I want table features to follow what I enabled, so that a bar with tables or a food truck without them both work. |

## 5. Functional requirements

### 5.1 Dine-in capability (feature-driven, not type-driven)

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `TBL-FR-01` | One capability rule set in `packages/domain` decides every dine-in surface from `enabledFeatures` only: `tables` → table pages, POS dine-in order type and table picker (PRD 03 POS-FR-27/28), table transfer/split (PRD 04 ORD-FR-42/43), "Start order" from a table; `reservations` (only with `tables`) → Reservations and Waitlist tabs and routes; `qr-ordering` (only with `tables`) → QR generate/view actions. The business type sets only the defaults at setup. An empty `enabledFeatures` means none. | Matrix test over business types × feature sets: a restaurant without `tables` has no dine-in anywhere; a cafe with `tables` has all of it; `reservations` without `tables` shows nothing. | `POS-NEW-ORDER-MF-12`, GAPS-36, `GLOBAL-PERMISSIONS-AND-FEATURES` §3 item 1 |
| `TBL-FR-02` | Route guards use the same rules: a disabled feature renders the feature-disabled state (with an owner link to settings), never a redirect loop or an empty list. The tab bar hides when only one tab remains. | `/tables/waitlist` with `reservations` off shows the feature-disabled state. | GAPS-36 |
| `TBL-FR-03` | Turning `tables` off while tables have open sessions is a settings concern; the table pages show feature-disabled even then, and open dine-in orders remain reachable from the orders pages. | Disable `tables` with an occupied table: the order is still in Pending. | edge |

### 5.2 Table layout

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `TBL-FR-04` | Tables and stats load independently; KPIs (total, available, occupied, reserved, maintenance, out of service) come from `GET /tables/stats`. Errors show a retry state, not "No tables". | Stats 500: the grid still shows; tables 500: an error with retry. | `TABLES-LAYOUT-MF-06`, `TABLES-LAYOUT-MF-09`, GAPS-13 |
| `TBL-FR-05` | Freshness without table socket events: refetch tables and stats uncached on page focus/visibility, every 30 s while visible, and on `order:created` / `order:updated` / `order:completed` from the shared orders room (00 §9), debounced 1 s. Depends on BE-46 so the server's 10 s cache doesn't return the old state. | Seat a table on device A; device B shows it occupied within 30 s, or at once on focus. | `TABLES-LAYOUT-MF-01`, GAPS-15, BE-46 |
| `TBL-FR-06` | Card grid: search (name/number), status filter, area (`position.section`) filter, sort by number (natural), longest seated, highest bill. Seated time ticks every 60 s; a `null` running total shows "—", never 0. Size label from capacity (≤ 4 Small, ≤ 6 Medium, else Large). | `currentTotal: null` renders "—". | parity |
| `TBL-FR-07` | Card actions by status: `available` → Start order (POS `?table=<id>`); `occupied` → View order, End session & free; `reserved` → Seat party (TBL-FR-08); `maintenance`/`out_of_service` → Set available (STAFF+). | Each status shows exactly its actions. | parity |
| `TBL-FR-08` | Seat party on a `reserved` table finds today's `confirmed`/`pending` reservation for that table (`GET /reservations?date=<today>&status=…`, business timezone) and calls `POST /reservations/:id/seat {tableId}`; with several matches the host picks one; with none, it sets the table `occupied`. Then it offers Start order. | Seat a reserved table with a booking: the reservation becomes `seated` and the table `occupied`. | `TABLES-LAYOUT-MF-05` |
| `TBL-FR-09` | Freeing a table whose session order is still open or unpaid asks for confirmation naming the order and its balance. | Free a table with an unpaid order: the warning shows the amount due. | edge |
| `TBL-FR-10` | Table create and edit share one schema (`packages/validation`): table number and display name required on both, capacity integer 1–50 (Q56; mirrored in the DTO, BE-TBL-04), shape enum, section. Edit works on a deep copy and commits only on Save; Cancel discards. Duplicate-number errors show the server message on the field. | Change the section in edit, Cancel: the grid is unchanged. Blank name on edit is rejected client-side. Capacity 51 is rejected client-side, and by the server with a 400 when sent directly. | `TABLES-LAYOUT-MF-02`, GAPS-41, Q56, BE-TBL-04 |
| `TBL-FR-11` | Status changes are a separate explicit action ("Set status", with confirm for `out_of_service`), not a field inside the edit form. `occupied → available` with a session calls `POST …/session/end`; otherwise `PATCH …/status`. Every failure shows a message. | Status change from the edit dialog is not possible; the separate action reports errors. | `TABLES-LAYOUT-MF-03` |
| `TBL-FR-12` | New-table defaults: next number from the highest trailing integer + 1; section defaults to the current area filter or the first section. Position uses the existing free-slot rule, so a new table appears in a free spot on the floor plan (TBL-FR-41). | Tables T-1..T-4 exist: the add form suggests T-5. | parity |
| `TBL-FR-13` | Role gating per §2 through the capability map: Add/Edit/QR for MANAGER+ (not STAFF); Delete for BUSINESS_OWNER and FRANCHISE_OWNER only; status/session for STAFF+; read-only roles see no actions. | As MANAGER: no Delete. As STAFF: no Add/Edit/QR. | `TABLES-LAYOUT-MF-06`, GAPS-35 |
| `TBL-FR-14` | Delete is disabled for occupied tables and always confirms; the server's 400 for occupied is shown if it races. | Delete an occupied table: disabled with a tooltip. | parity |
| `TBL-FR-15` | QR URLs are stable per table (Q57): view the stored QR (`GET /qr/table/:id`); Generate creates the code for a table that has none; Generate all creates codes only for tables without one and never changes an existing URL, then refetches tables so every card shows its QR; Download PNG; Print through an in-app print route that renders the escaped table name. There is no "Regenerate": a separate **Rotate QR** action (MANAGER+, BE-TBL-05) issues a new URL only on explicit request, behind a warning: "Printed codes for this table will stop working. Reprint and replace them." Only with `qr-ordering` enabled. | Generate all twice: every table's QR URL is unchanged after the second run. Rotate QR on T3 shows the warning; after confirming, T3's URL differs and the old URL no longer opens T3's ordering page. A table named `<b>x</b>` prints the literal text. | `TABLES-LAYOUT-MF-07`, `TABLES-LAYOUT-MF-08`, `TABLES-LAYOUT-SA-01`, Q57, BE-TBL-05 |
| `TBL-FR-16` | Setting `maintenance` or `out_of_service` lets a MANAGER+ add a maintenance log entry (`POST /tables/:id/maintenance`). | The entry appears in the table detail. | `TABLES-LAYOUT-SA-02` (P2) |
| `TBL-FR-17` | Table detail (session, current order, maintenance history) via `GET /tables/:id`. | Opening a card's detail shows the session's order number. | `TABLES-LAYOUT-SA-03` (P2) |
| `TBL-FR-18` | Bulk-create tables (`POST /tables/bulk`) with a count, prefix, capacity and section. | Create 10 tables in one action. | `TABLES-LAYOUT-SA-04` (P2) |
| `TBL-FR-44` | **Table details panel** (P1). Selecting an `occupied` table in either view (cards or floor plan, TBL-FR-41) opens a side panel (a sheet on small screens) with its open order, without leaving the floor: order number, customer (masked per role as PRD 04 `ORD-FR-21`), order type, payment status, item lines with modifiers and each line's kitchen status (`items[].status`), and the server totals (`pricing`), never computed. The order is read through `currentSession.orderId` with `GET …/orders/:orderId` and refreshes with TBL-FR-05. Actions, gated as on the order page: Add items (PRD 04 `ORD-FR-38`), Print bill (receipt as PRD 04 `ORD-FR-67`), Take payment (the shared payment component, PRD 03 POS-FR-35..46) and Open order. A table with no open order shows only its TBL-FR-07 actions. | Given T4 occupied with a 3-line order (one line `ready`), selecting T4 opens the panel with the order number, the three lines with their statuses and the server total. Take payment opens the shared dialog for `balanceDue`; after paying, the panel shows Paid on refetch. As VIEWER, the panel has no actions and the customer name is masked. | `TABLES-LAYOUT-SA-05`, design-refs R04 |
| `TBL-FR-45` | A table's tile (card and floor plan) shows its next booking today: a `reserved` table shows the booking time; an `available` table with a booking later today shows "Booked HH:mm". Data comes from the `reservations[]` embedded in `GET …/tables` (`pending`/`confirmed`/`seated`, ordered by `reservationTime`), times in the business timezone; no per-table reservation request is made. "Today" must be the business-timezone day (BE-DR-08, P1 bug: the server uses its UTC date); until BE-DR-08 ships, the tile shows only bookings whose business-timezone date is today. | Given T2 available with a confirmed booking at 20:00 IST today, its tile shows "Booked 20:00". A booking dated the previous IST day never shows. With BE-DR-08, at 01:00 IST a booking at 13:00 IST that day shows on its table. No `GET /reservations` request is made for tiles. | `TABLES-LAYOUT-SA-06`, design-refs R04, BE-DR-08 |

### 5.2a Floor plan (restaurants)

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `TBL-FR-41` | **Floor-plan view** (Q55, decision 2026-10-06). For any business with `tables` enabled (all four launch food types), the layout page offers "Floor plan" and "Cards" views (device preference; floor plan is the default). The plan renders every table at its stored `position` (x, y within its `section`), with its shape, number, capacity and status as text plus a token colour (00 §13), one tab per section. It uses the same data, freshness (TBL-FR-05), card actions (TBL-FR-07) and role gating (TBL-FR-13) as the grid; selecting a table opens the same action menu. Other business types see only the card grid. | Given a restaurant with 12 tables in two sections, the floor plan shows two section tabs and each table at its stored position with its status text. Seat a table on device A: device B's floor plan shows it occupied within 30 s. A business of another type with `tables` (at launch: `cafe` or `bar`) sees no floor-plan toggle. | Q55, `TABLES-LAYOUT-MF-04`, decision 2026-10-06 |
| `TBL-FR-42` | **Drag to arrange** (MANAGER+, "Edit layout" mode only; STAFF and read-only roles can't move tables). Dragging (pointer or touch) snaps to a grid and keeps tables inside the canvas and from overlapping; dropping saves the new position with `PATCH /tables/:id {position}`. A failed save keeps the table at its new spot marked "Not saved" with Retry and Revert (`TABLES-LAYOUT-MF-04`); leaving edit mode with unsaved moves asks first. A concurrent move from another device is applied on the next refetch unless a local move is pending. | As MANAGER, drag T4 and drop: one PATCH with the new position; reload shows T4 there. Force the PATCH to 500: T4 shows "Not saved" with Retry; Revert returns it. As STAFF, no "Edit layout" control and tables can't be dragged. | Q55, `TABLES-LAYOUT-MF-04`, GAPS-35 |
| `TBL-FR-43` | **Keyboard and screen-reader alternative.** In edit mode every table is focusable (Tab order by number); Space or Enter picks a table up, arrow keys move it one grid step (Shift+arrow: 5 steps), Enter drops and saves, Escape cancels the move. Each pick-up, move and drop is announced in an `aria-live` region ("Table 4 moved to row 3, column 5"). Outside edit mode, arrows move focus between tables and Enter opens the action menu. Touch targets ≥ 44 × 44 px. | Keyboard-only e2e: focus T2, Space, Right ×3, Enter → one PATCH with x + 3 steps; Escape mid-move restores the old position with no request. Screen-reader test hears the move announcement. axe: no serious violations in both modes. | Q55, 00 §13 |

#### Floor plan API (BE-TBL-07, 2026-10-07)

The backend for a realistic plan: rooms, room objects, table rotation and seat layout, and one atomic save. Geometry rules and bounds live in `@ocopus/domain` (`floor-plan.ts`): `FLOOR_LIMITS`, `FLOOR_FIXTURE_KINDS`, `FLOOR_FIXTURE_COLORS`, `DEFAULT_FIXTURE_SIZES`, `defaultTableSize`, `defaultSeatLayout`, `seatLayoutError`, `boxOutsideCanvas`.

- **Areas** (`FloorArea`): a room or floor with a canvas (`width` × `height` layout units, default 1200 × 800, 400–10000), `gridSize`, an optional background image (`POST /uploads/images` with `purpose: floor_plan`, then `backgroundImageUrl`) with opacity, scale, offset and lock, and a `layoutVersion`. Every table has an `areaId`; `position.section` stays as a grouping inside the area. `position.floor` is gone: the migration turned each business's distinct floors into areas (plus "Main floor" for the rest), and a `floor` sent on a table write files the table under the area of that name.
- **Reads:** `GET /business/:id/floor-areas` returns `{areas: [{…area, tables, fixtures}], unassignedTables}` in one call; the tables are the `GET /tables` rows (status, today's bookings, live `currentTotal`) with `dimensions` always set. `GET …/floor-areas/:areaId` returns `{area}`. Not cached. Same roles as `GET /tables`.
- **Writes (MANAGER+):** `POST`/`PATCH`/`DELETE …/floor-areas[/:areaId]`; `DELETE` is refused with 409 `FLOOR_AREA_NOT_EMPTY` while tables remain. Fixtures: `POST …/:areaId/fixtures`, `PATCH`/`DELETE …/:areaId/fixtures/:fixtureId`.
- **Atomic save:** `PUT …/floor-areas/:areaId/layout {expectedVersion, tables: [{id, x, y, width, height, rotation, shape, seatLayout?, section?}], fixtures: [...full set]}`. A stale `expectedVersion` is 409 `FLOOR_LAYOUT_CONFLICT` (`details.currentVersion`); unknown or repeated ids, items off the canvas and a seat layout that doesn't add up to the capacity are 400 `FLOOR_LAYOUT_INVALID` (`details.ids`). The single-table `PATCH /tables/:id` still works and also bumps the version.
- **Realtime:** `floor:updated {areaId, layoutVersion, reason}` on the business room after every committed layout change (`reason`: `layout`, `area_created`, `area_updated`, `area_deleted`, `fixture`, `table`). An editor with unsaved changes should warn on a newer version rather than reload over them.
- **Combining tables** for a large party is a follow-up: it needs one session across several tables and order completion that frees all of them.

### 5.3 Table sessions

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `TBL-FR-19` | A dine-in order's table session starts with order creation (PRD 03 POS-FR-29, BE-POS-02); the layout shows the session's order number, start time, item count and running total from the server. | After a dine-in order, the table card shows the order within one refresh cycle. | `POS-NEW-ORDER-MF-13` |
| `TBL-FR-20` | Completing an order frees its table server-side; transfer and split (PRD 04) move sessions. The layout refetches on the related order events (TBL-FR-05). | Complete an order: its table shows available after the refetch. | parity |

### 5.4 Reservations

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `TBL-FR-21` | Filters run on the server and live in the URL: view preset (today → `date`; upcoming → `startDate = today`; past → `endDate = yesterday`; all), `status` (every status incl. `no_show`), page/limit. "Today" is the business-timezone date. Pagination keeps every filter. | 500 bookings, default Upcoming: page 1 shows the next bookings from now; paging keeps `status`. | `TABLES-RESERVATIONS-MF-01`, `TABLES-RESERVATIONS-MF-03`, `TABLES-RESERVATIONS-MF-06`, GAPS-17, GAPS-46 |
| `TBL-FR-22` | Sort order: upcoming and today ascending by date/time; past descending (needs BE-TBL-02; until then past is ascending with a note). | Past view lists yesterday's last booking first (after BE-TBL-02). | `TABLES-RESERVATIONS-MF-01` |
| `TBL-FR-23` | KPIs (today, upcoming, pending, confirmed, cancelled) come from `GET /reservations/stats`. | KPIs don't change when paging. | `TABLES-RESERVATIONS-MF-01` |
| `TBL-FR-24` | Lifecycle actions offered strictly per state: `pending` → Confirm, Seat, Cancel, No-show; `confirmed` → Seat, Complete, Cancel, No-show; `seated` → Complete; `completed`/`cancelled`/`no_show` → none. Seat opens a table picker (TBL-FR-26) and calls `POST …/seat {tableId}`, then offers Start order. No-show uses `PATCH …/:id {status: 'no_show'}` (server transition check: BE-TBL-01). Cancel takes an optional reason. | Each status shows exactly its actions; Seat → reservation `seated`, table `occupied`. | `TABLES-RESERVATIONS-MF-02` |
| `TBL-FR-25` | Create and edit share one schema: name required (trimmed), phone optional (E.164 when present, +91 default), email optional (valid when present), date and time required and in the business timezone (Asia/Kolkata default), party size integer 1–50, table optional, notes ≤ 500 characters (Q56; the same limits enforced in the DTOs, BE-TBL-04). A 409 overlap shows the server message on the table field; a 400 "Table not found" refetches tables. | Edit with a blank name is rejected; party 51 and notes of 501 characters are rejected client-side and by the server (400) when sent directly; an overlapping booking shows the server text by the table field. | `TABLES-RESERVATIONS-MF-03`, GAPS-41, Q56, BE-TBL-04 |
| `TBL-FR-26` | The table picker (create, edit, seat) offers only tables with `capacity ≥ partySize`, within `settings.minPartySize..maxPartySize` when set, `settings.isReservable !== false`, and not `maintenance`/`out_of_service`; for Seat, only `available` or `reserved`. "Show all tables" overrides with a warning. | Party of 6: 4-seat tables are hidden by default. | `TABLES-RESERVATIONS-MF-08` |
| `TBL-FR-27` | Delete is MANAGER+ only and confirms; read-only roles see no actions. | STAFF see no Delete. | `TABLES-RESERVATIONS-MF-05`, GAPS-35 |
| `TBL-FR-28` | Every mutation refetches the list and stats uncached (BE-46 for the server's 10 s cache); no local patching that can drift. | Confirm, then reload at once: confirmed. | `TABLES-RESERVATIONS-MF-07`, GAPS-15 |
| `TBL-FR-29` | Reservation detail (`GET /reservations/:id`) with timestamps (confirmed, seated, completed, cancelled + reason) and source. | Detail shows the cancellation reason. | `TABLES-RESERVATIONS-SA-01` (P2) |
| `TBL-FR-30` | Error, empty ("No reservations yet" vs "No reservations match these filters") and forbidden states are distinct. | Force 500: error with retry. | `TABLES-RESERVATIONS-MF-04` |
| `TBL-FR-46` | "Next up" card at the top of the reservations page: the earliest booking today (business-timezone date) still `pending` or `confirmed`, from `GET …/reservations?date=<business today>&status=confirmed` and `…&status=pending`, sorted by `reservationTime` ascending (earliest of the two results). It shows guest name, party size, time and table, with Seat (TBL-FR-24 table picker) and, for `pending`, Confirm; actions follow TBL-FR-24 role gating, so read-only roles see the card without actions. With no such booking it says "No more bookings today". It refetches after every mutation (TBL-FR-28). | Given today's bookings at 19:00 (confirmed), 19:30 (pending) and 18:30 (cancelled), the card shows the 19:00 booking with Seat and no Confirm; after seating it, the card shows 19:30 with Confirm and Seat. At 00:30 IST the requests use the IST date. | `TABLES-RESERVATIONS-SA-02`, design-refs R12 |

### 5.5 Waitlist

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `TBL-FR-31` | Waitlist is STAFF+: read-only roles get no Waitlist tab and a forbidden state on direct URL; no request is made. | As VIEWER, `/tables/waitlist` shows forbidden and no 403 request appears. | `TABLES-WAITLIST-MF-04` |
| `TBL-FR-32` | The page uses the shared socket manager (00 §9) on the `/waitlist` namespace — no ad-hoc connection: acquire `business:<id>`, read the join ack, replace the queue on `waitlist:updated`, release on unmount. The live indicator is the manager's state; `UNAUTHENTICATED`/`FORBIDDEN` acks or a server disconnect render the matching state. | Unmount before connect completes: no socket remains open. Server refuses the join: the indicator says not live and the reason. | `TABLES-WAITLIST-MF-03`, `TABLES-WAITLIST-MF-05`, GAPS-33, GLOBAL-REALTIME-MF-06 |
| `TBL-FR-33` | Fallback: while disconnected, refused, or erroring, poll `GET /waitlist/active` uncached every 15 s; on reconnect, refetch once. | Block the socket: a party added on another device appears within 15 s. | `TABLES-WAITLIST-MF-01`, `TABLES-WAITLIST-MF-02`, GAPS-34 |
| `TBL-FR-34` | Add to waitlist: name required (trimmed), phone optional (E.164, +91 default), party size integer 1–50, notes optional ≤ 500 (Q56, BE-TBL-04); the toast shows the assigned position. | Add returns position #3: toast says #3. Party 0 or 51 is rejected client-side and by the server. | parity, Q56 |
| `TBL-FR-35` | Actions by status: `waiting` → Notify, Seat, Cancel, No-show; `notified` → Seat, Cancel, No-show. Notify marks the entry `notified` and always says "Marked as notified — tell the guest in person. Their tracking page shows their table is ready." No SMS is sent at launch and no copy mentions SMS (decision 2026-10-06, SMS deferred). Cancel and No-show confirm (or offer a 5 s undo that delays the request). Per-row busy state. | No-show asks for confirmation; Notify (with or without a phone on file) shows the in-person copy and no "SMS" text renders anywhere on the page. | `TABLES-WAITLIST-MF-07`, FIX-LOG 2026-10-06 (SMS deferred) |
| `TBL-FR-36` | Seat to a table (with `tables` enabled): pick an `available` table (same suitability rules as TBL-FR-26), call `PATCH /waitlist/:id/seat`; the table becomes `occupied` with a session started and no order yet (Q58, BE-TBL-06), then Start order (POS `?table=`) attaches the first order to that session. The card shows "Seated HH:MM, no order yet". Without `tables`, Seat only marks the entry seated. | Seat to T3: entry leaves the queue, T3 is `occupied` with a session and no order, and doesn't appear in the POS table picker; Start order opens the POS with T3 and the created order becomes the session's order. | `TABLES-WAITLIST-SA-01`, Q58, BE-TBL-06 |
| `TBL-FR-37` | Wait time since `joinedAt` ticks every 30 s; KPIs (waiting, notified, total, next estimate) from the current queue; position 1 highlighted. | Leave the page open 2 min: wait times advance. | `TABLES-WAITLIST-MF-06` |
| `TBL-FR-38` | Copy / share the guest tracking link `/waitlist/track/:trackingToken` (absolute URL from the public origin). | Copy puts the public URL on the clipboard; it opens without a staff session. | `TABLES-WAITLIST-SA-02`, `WAITLIST-TRACK-TOKEN-MF-01` |
| `TBL-FR-39` | Codes: `FEATURE_DISABLED` → feature state; `FEATURE_GRACE_READONLY` → actions disabled with billing link; `RATE_LIMITED` → retry time; 400 on an illegal transition → server message and refetch. | Each code has a component test. | `TABLES-WAITLIST-SA-03`, GAPS-19 |

### 5.6 PII

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `TBL-FR-40` | Reservation and waitlist names, phones and emails are rendered from server responses only and never written to client storage or SW caches; forms clear on close. Phones are shown in full only on these STAFF+ screens. | Storage audit after a session: no guest name/phone/email. | `TABLES-RESERVATIONS-MF-09`, `TABLES-WAITLIST-MF-08`, GAPS-57 |

## 6. Data and contracts

**Endpoints** (prefix `/api/v1/business/:businessId`):

| Method + path | Use |
|---|---|
| `GET /tables`, `GET /tables/stats`, `GET /tables/:id`, `GET /tables/number/:n` | Read |
| `POST /tables`, `POST /tables/bulk`, `PATCH /tables/:id`, `DELETE /tables/:id` | Manage |
| `PATCH /tables/:id/status {status}`, `POST /tables/:id/session/start {orderId?, orderNumber?}` (order optional for a waitlist seat, **BE-TBL-06**), `POST /tables/:id/session/end` | Status, sessions |
| `POST /tables/:id/maintenance` | Maintenance log |
| `GET /qr/table/:id`, `POST /qr/table/:id`, `POST /qr/tables/all` (missing codes only), `POST /qr/table/:id/rotate` (**BE-TBL-05**) | Table QR, stable URL per table (Q57); all need `qr-ordering` |
| `GET /reservations?date&startDate&endDate&fromTime&status&tableId&sort&limit&offset` → `{reservations, total, limit, offset}`, `GET /reservations/stats`, `GET /reservations/:id` | Read |
| `POST /reservations`, `PATCH /reservations/:id`, `POST /reservations/:id/{confirm,cancel,seat,complete,no-show}`, `DELETE /reservations/:id` | Lifecycle (`RESERVATION_TRANSITIONS`; 400 `RESERVATION_INVALID_TRANSITION`, 409 `RESERVATION_STATUS_CONFLICT` / `TABLE_NOT_AVAILABLE`) |
| `GET /waitlist/active`, `POST /waitlist`, `PATCH /waitlist/:id/{notify,seat,cancel,no-show}` (`seat {tableId?}`) | Waitlist (`WAITLIST_TRANSITIONS`; 400 `WAITLIST_INVALID_TRANSITION`, 409 `WAITLIST_STATUS_CONFLICT` / `TABLE_NOT_AVAILABLE`) |
| `GET /waitlist/track/:token` (anonymous, PRD 19 public tracker) | Guest link target |

**Contract types:** `Table` (status, position, shape, settings, currentSession with nullable `currentTotal`), `TableStats`, `Reservation` (status incl. `no_show`, timestamps, `cancellationReason`), `ReservationStats`, `WaitlistEntry` (status, position, `estimatedWaitMinutes: number | null`, `trackingToken`).

**Domain constants:** `TABLE_STATUSES`, `TABLE_SHAPES`, `RESERVATION_STATUSES` + allowed actions per status, `WAITLIST_STATUSES` + actions, feature dependencies (`reservations` and `qr-ordering` need `tables`), capability rules (TBL-FR-01), size labels.

**Validation:** table (number, name, capacity 1–50, shape, position within the canvas grid), reservation (name, E.164 phone with +91 default, email, business-zone date/time, party 1–50, notes ≤ 500), waitlist entry (name, phone, party 1–50, notes ≤ 500). The same limits live in the backend DTOs (Q56, BE-TBL-04).

**Client state:** queries `tables`, `tableStats`, `reservations(filters)`, `reservationStats`, `waitlist.active`; floor-plan pending moves (memory only, TBL-FR-42). No persistence beyond device view preferences (incl. `tables.layout.view`); no PII stored.

**Realtime:** `/waitlist` namespace: `join:business` (ack) → `waitlist:updated` (full active queue). Tables: `table:updated {tableId, status, reason}` on the `/orders` business room after every committed table change (BE-TBL-03); the floor view can refetch on it instead of on order events.

## 7. States and errors

| Screen | Loading | Empty | Error | Forbidden | Feature-disabled | Grace read-only | Offline |
|---|---|---|---|---|---|---|---|
| Layout (cards / floor plan) | skeleton cards or plan | "No tables yet" + Add (MANAGER+) | retry | — | `tables` off | actions and edit layout disabled | stale marker, actions and edit layout disabled |
| Reservations | skeleton rows | none vs no matches | retry | — | `reservations` off | actions disabled | as above |
| Waitlist | skeleton rows | "No one waiting" + Add | retry | ACCOUNTANT | `reservations` off | actions disabled | poll fallback, then error |

| Code / response | Behaviour |
|---|---|
| 409 reservation overlap | Server text on the table field (TBL-FR-25). |
| 400 illegal reservation/waitlist transition | Server text, refetch. |
| 400 delete occupied table | Server text. |
| `FEATURE_DISABLED`, `FEATURE_GRACE_READONLY`, `RATE_LIMITED`, `BUSINESS_SUSPENDED` | 00 §7. |
| Socket `UNAUTHENTICATED`, `FORBIDDEN` (and server disconnect) | TBL-FR-32. |

## 8. Non-functional requirements

| Area | Requirement |
|---|---|
| Freshness | Tables ≤ 30 s (focus: immediate); waitlist ≤ 2 s connected, ≤ 15 s fallback; reservations fresh after every mutation. |
| Performance | Layout with 200 tables renders ≤ 1 s (cards and floor plan); a drag follows the pointer at 60 fps on a mid-range tablet; reservation pages ≤ 100 rows. |
| Accessibility | Cards and rows keyboard-reachable with visible focus; status conveyed by text, not colour alone; touch targets ≥ 44 px; ticking timers not announced each tick. |
| Timezone | "Today", date filters, reservation date/time entry and display in the business timezone, default Asia/Kolkata (GAPS-46). |
| Security / tenancy | All requests scoped by `businessId`; print route escapes all user text. |
| PII | TBL-FR-40. |

## 9. Edge cases

1. **Two hosts seat the same reserved table:** the second `seat` returns 400; the message shows and both screens refetch.
2. **A reservation's table is deleted:** the reservation shows "Table removed — pick another" and Seat requires a new table.
3. **Booking made for "today" near midnight in Asia/Kolkata (UTC+5:30):** it appears under Today by the business date, not the UTC date.
4. **Waitlist guest seated while offline:** the action fails with a network error; the row stays and the host retries (no offline queue for this area).
5. **`estimatedWaitMinutes: null`:** shows "—", never 0.
6. **`tables` disabled while reservations exist:** reservation pages show feature-disabled; existing data is untouched.
7. **Free a table whose order is unpaid:** TBL-FR-09 warning; the order remains open in Pending.
8. **QR rotated after printing:** the Rotate warning says printed codes stop working (TBL-FR-15); Generate all never changes an existing code.
11. **Two managers move the same table on the floor plan:** last write wins on the server; the other device sees the new position on its next refetch unless its own move is still pending, which then saves over it.
12. **Waitlist party seated, then no order is started:** the table stays `occupied` with an empty session until End session & free (TBL-FR-09 doesn't warn, as there is no order).
9. **Party size above every table's capacity:** the picker is empty with "No table fits N — show all tables".
10. **Waitlist `waitlist:updated` arrives while a row action is in flight:** the queue is replaced; the busy row's spinner clears when its own request resolves.

## 10. Changes vs. today

| Today (cite) | Rebuild | Why |
|---|---|---|
| Dine-in follows the business type (`POS-NEW-ORDER-MF-12`) | Follows `enabledFeatures` everywhere (TBL-FR-01) | Dine-in impossible with `tables` off |
| Empty `enabledFeatures` = all tabs shown | Empty = none | GAPS-36 consistency |
| Layout never refreshes (`TABLES-LAYOUT-MF-01`) | Focus + 30 s + order-event refetch (TBL-FR-05) | Stale floor |
| Shallow-copy edit leaks; status saved inside edit (`TABLES-LAYOUT-MF-02`, `TABLES-LAYOUT-MF-03`) | Deep-copy edit, separate status action (TBL-FR-10, -11) | Phantom edits |
| Seat party ignores the reservation (`TABLES-LAYOUT-MF-05`) | Seats the reservation (TBL-FR-08) | Bookings stuck `confirmed` |
| No role gating (`TABLES-LAYOUT-MF-06`) | Capability map (TBL-FR-13) | 403s |
| Unescaped print window (`TABLES-LAYOUT-MF-07`) | Print route, escaped (TBL-FR-15) | HTML injection |
| Client filters over one ascending page (`TABLES-RESERVATIONS-MF-01`) | Server filters, upcoming first (TBL-FR-21..23) | Empty "Upcoming" |
| No seat/complete/no-show (`TABLES-RESERVATIONS-MF-02`) | Full lifecycle (TBL-FR-24) | Bookings never finish |
| UTC "today" (`TABLES-RESERVATIONS-MF-03`) | Business timezone | Wrong day near midnight |
| Ad-hoc waitlist socket, fake "Live", cached fallback that never runs (`TABLES-WAITLIST-MF-01`, `TABLES-WAITLIST-MF-02`, `TABLES-WAITLIST-MF-03`, `TABLES-WAITLIST-MF-04`, `TABLES-WAITLIST-MF-05`) | Shared manager, ack-driven indicator, uncached poll (TBL-FR-32, -33) | Stale queue |
| Seat ignores tables (`TABLES-WAITLIST-SA-01`) | Seat to a table → Start order (TBL-FR-36) | Floor out of step |
| Tracking link never shown (`TABLES-WAITLIST-SA-02`) | Copy/share (TBL-FR-38) | Guests can't track |
| Floor plan parked, not rendered (`TABLES-LAYOUT-MF-04`) | Drag-and-drop floor plan for restaurants with keyboard alternative (TBL-FR-41..43) | Q55 |
| Regenerate changes printed QR codes | Stable QR per table; explicit Rotate with warning (TBL-FR-15) | Q57 |
| Notify claims "SMS sent" | In-person copy, no SMS (TBL-FR-35) | SMS deferred |
| No order view, booking time or next-up booking on the floor (`TABLES-LAYOUT-SA-05`, `TABLES-LAYOUT-SA-06`, `TABLES-RESERVATIONS-SA-02`) | Table details panel (TBL-FR-44), next booking on tiles (TBL-FR-45, BE-DR-08), "Next up" card (TBL-FR-46) | Design references R04, R12 (promoted 2026-10-06) |

## 11. Dependencies and open questions

**Backend dependencies**

| ID | Status | Needed for |
|---|---|---|
| BE-46 Bust `@HttpCacheTTL` on table/reservation writes | **done** (tables batch): the four reads are no longer cached | TBL-FR-05, -28 |
| BE-53 Authenticated `/waitlist` socket with acks | done | TBL-FR-32 |
| BE-POS-02 (PRD 03) Table session started in `createOrder` | done (POS batch) | TBL-FR-19 |
| **BE-TBL-01** (new) `PATCH /reservations/:id` validates status transitions (today it writes any `status`, including `no_show` from `completed`) | **done** (tables batch): `RESERVATION_TRANSITIONS` in `@ocopus/domain`; `POST …/:id/no-show` added; seat starts the linked table session | TBL-FR-24 |
| **BE-TBL-02** (new) Sort direction on `GET /reservations` (descending for past) | **done** (tables batch): `sort`, multi-`status`, `tableId`, `fromTime`, `total`/`limit`/`offset` | TBL-FR-21, -22 |
| **BE-TBL-03** (new, optional) Table status socket events, replacing the order-event refetch | **done** (tables batch): `table:updated {tableId, status, reason}` on the `/orders` business room | TBL-FR-05 |
| **BE-TBL-04** (new) DTO limits: table capacity 1–50, reservation and waitlist party 1–50, notes ≤ 500 | **done** (tables batch) | TBL-FR-10, -25, -34 |
| **BE-TBL-05** (new) Stable table QR URL; `qr/tables/all` creates missing codes only; explicit rotate endpoint (MANAGER+, audited) | **done** (tables batch): `POST /qr/table/:id/rotate`; QR orders carry `tableToken` | TBL-FR-15 |
| **BE-TBL-06** (new) Waitlist seat starts a table session with no order; the first order created for the table attaches to it | **done** (tables batch): `PATCH /waitlist/:id/seat {tableId}` | TBL-FR-36 |
| **BE-DR-08** (P1, bug) `GET /tables` embeds "today's" reservations by the business timezone, not the server's UTC date | done (release-blocker batch; re-verified in the tables batch) | TBL-FR-45 |

**Open questions:** none; all resolved (see [OPEN-QUESTIONS.md](OPEN-QUESTIONS.md)).

- Resolved: Q55 → drag-and-drop floor plan in launch for restaurants (decision 2026-10-06; TBL-FR-41..43).
- Resolved: Q56 → capacity 1–50 seats, party 1–50, notes 500 characters, enforced in the DTOs (TBL-FR-10, -25, -34, BE-TBL-04).
- Resolved: Q57 → QR URLs are stable per table; a new URL only on explicit "Rotate", with a warning (TBL-FR-15, BE-TBL-05).
- Resolved: Q58 → a waitlist party seated at a table with no order makes the table `occupied` with a session started (TBL-FR-36, BE-TBL-06).

## 12. Release criteria

- [ ] Feature matrix e2e (TBL-FR-01): business types × {`tables`, `reservations`, `qr-ordering`} on/off — surfaces appear exactly as specified, including POS dine-in.
- [ ] E2E: seat a reserved table → reservation `seated`, table `occupied`, Start order opens POS with the table.
- [ ] E2E: 500 seeded reservations → Upcoming page 1 shows the next bookings; paging keeps filters; business-zone "today" near midnight.
- [ ] E2E: full reservation lifecycle including no-show and cancel with reason.
- [ ] E2E: waitlist across two devices live; socket blocked → ≤ 15 s poll; indicator not "Live"; unmount before connect leaves no socket.
- [ ] E2E: VIEWER → no Waitlist tab, forbidden state, no request.
- [ ] Role e2e: MANAGER can't delete tables; STAFF can't add/edit/QR; owners can delete.
- [ ] Print route escapes table names (XSS test).
- [ ] E2E floor plan (restaurant and cafe): drag and keyboard move each save one position; failed save shows Retry/Revert; STAFF can't edit layout; a business with `tables` disabled shows neither view.
- [ ] E2E QR: Generate all twice keeps URLs; Rotate warns and changes only that table's URL.
- [ ] E2E: waitlist seat → table occupied with an empty session → Start order attaches the order; no SMS copy on the waitlist page.
- [ ] DTO limits (BE-TBL-04): out-of-range capacity, party size and notes return 400.
- [ ] Storage audit: no guest PII persisted.
- [ ] axe scan with no serious violations on all three pages.


## 13. Amendments (2026-10-07, design)

These come from [tables-research.md](../design/tables-research.md) and [tables-brief.md](../design/tables-brief.md). The main session made the decisions on 2026-10-07. They are **defaults and can be changed**. The tables API (#58) and the VIEWER removal (#57) are on dev. Where a row above names VIEWER, read ACCOUNTANT (the read-only role).

**Decisions**

| # | Decision | Effect |
|---|---|---|
| D1 | Host view: a full-screen floor in the focused shell, opt-in per device, from the floor's ⋯ menu or `H`. | TBL-FR-47 |
| D2 | Host rail beside the plan at ≥ 1024 px, showing today's bookings and the live waitlist, with tap-to-seat. | TBL-FR-48 |
| D3 | Below 640 px the floor opens on Cards; the plan is one tap away, with pinch-zoom. | TBL-FR-41 (amended) |
| D4 | Seat walk-in on a free table: starts a session with no order and an optional guest count. | TBL-FR-07 (amended) |
| D5 | Waitlist Cancel and No-show use a 5 s undo, and the request is sent only after it. No dialog. | TBL-FR-35 (amended) |
| D6 | The reservations Timeline ships at launch: read and create only, no drag. | TBL-FR-49 |
| D7 | New bookings are confirmed on save; a "Confirm now" checkbox is on by default. | TBL-FR-25 (amended) |
| D8 | The floor plan matches the real room: areas with their own size and optional photo, tables sized by seats and shape with one chair per seat, room fixtures, and a real layout editor (user feedback 2026-10-07). | TBL-FR-41, -42 (amended), TBL-FR-50, -51 |

**New and amended requirements**

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `TBL-FR-07` (amended) | `available` offers Start order **and Seat walk-in**. Seat walk-in calls `session/start` with an optional `customerCount`. Freeing a table with no order, or with a paid order, gives a 5 s undo; freeing an unpaid one keeps the TBL-FR-09 confirm. | Seat walk-in on T1 makes it seated with "No order yet", and Start order opens the POS on T1. | D4 |
| `TBL-FR-25` (amended) | The booking form has a duration (60–180 min in the picker; the API allows 15–480), suitable tables as chips, and "Confirm now", on by default for new bookings. | A new booking with Confirm now is `confirmed`; with it off, `pending`. | D7 |
| `TBL-FR-35` (amended) | Cancel and No-show hide the row and send the request after 5 s unless Undo is pressed. Leaving the page during that window sends it. Share link uses the device share sheet; no copy mentions SMS. | Undo within 5 s sends no request and the party is back. | D5 |
| `TBL-FR-37` (amended) | The waited time tracks the quote: `warning` within 5 min of it, `destructive` past it. A notified party warns after 10 min. On desktop, Add is an inline band with party chips. | A party waiting 16 min on a 15 min quote shows the waited time in the destructive tone. | brief §6 |
| `TBL-FR-41` (amended) | The plan is an SVG in layout units, one tab per **area**. Until the floor-plan API lands, the areas are the sections on a 1200 × 800 canvas. Tables draw at their stored or default size (`defaultTableSize` in `@ocopus/domain`), rotated, with one chair, stool or bench per seat by shape and `seatLayout`. Tones: seated in the accent (the only saturated state), booked `info`, out hatched; status is always in words. Text stays upright and constant-size; small tables show only the label. Hit targets are ≥ 48 px at fit zoom. When tables would be too small, the plan suggests Cards. Phones default to Cards (D3). | A 2-top renders smaller than a 4-top, which renders smaller than a 6-top rectangle. A 6-top rectangle draws six chairs. | D3, D8 |
| `TBL-FR-42` (amended) | **Layout editor** (MANAGER+, ≥ 768 px). It has: a palette of tables by shape and seats and of fixtures; a grid quick start; select, Shift-click and marquee; drag with smart guides and grid snap; resize handles and a 15° rotate knob (Shift for free); align, distribute, duplicate and delete; undo and redo; zoom and pan; a properties panel. **Save is explicit:** one atomic `PUT …/floor-areas/:areaId/layout` with `expectedVersion`. A 409 `FLOOR_LAYOUT_CONFLICT` offers "Reload latest" and keeps the draft. Leaving with unsaved changes asks first. Before the API lands, tables save one by one, and the editor says that rotation, fixtures and the photo aren't saved yet. This replaces the per-drop PATCH. | Move two tables and press Save: one save; reload shows both moved. A conflicting version shows "Changed elsewhere" and Reload latest. | D8, research §7 |
| `TBL-FR-43` (amended) | Keyboard: the pick-up, move, drop and cancel stay (Space or Enter, arrows, Enter, Escape), with announcements. Arrows also nudge the selection 5 units (Shift ×10). Ctrl+Z / Ctrl+Shift+Z undo and redo, Ctrl+D duplicates, Delete removes, Ctrl+S saves. | Keyboard-only: pick up T2, move it three steps and drop it; Save sends one layout. | D8 |
| `TBL-FR-44` (amended) | The panel also lists the table's other bookings today (up to 3). On a free table it warns when the next booking falls within the turn time. | T2 free with a 20:00 booking at 19:30 and a 90 min turn shows the overrun warning. | brief §4.3 |
| `TBL-FR-47` | Host view (D1): the floor in the focused shell with its own top bar (leave, Live indicator), opt-in per device (`tables.hostView`). | `?host=1` hides the tenant sidebar; Leave restores it. | D1 |
| `TBL-FR-48` | Host rail (D2): today's pending and confirmed bookings, plus the live waitlist with waited and quoted times. It folds to a strip with counts. Seat puts the plan in seating mode: tables that fit (TBL-FR-26) are outlined and the rest fade; tap a table, then confirm. "Show all tables" overrides the fit. | Seat Priya (4) from the rail: only free 4+ tables are pickable; confirm seats her and the table turns seated. | D2 |
| `TBL-FR-49` | Timeline (D6): one day, tables by row, bars as long as the booking `duration` (default 90 min), and a now line. Seated sessions are drawn with their projected end. A booking that overlaps a party still seated is outlined, and its description says so. Clicking an empty cell creates a booking there; a keyboard cell cursor does the same. | A walk-in seated at 19:00 on T4 with a 90 min turn flags T4's 20:00 booking as an overlap. | D6 |
| `TBL-FR-50` | **Areas and the room photo:** each area has a name, size, grid and optional background image. In the editor the image has opacity, scale, offset and lock; in service it shows at no more than 35 %. | An owner adds a photo, sets 50 %, locks it, and traces tables over it. | D8, research §7 |
| `TBL-FR-51` | **Room fixtures:** wall, door (with swing), window, bar counter, service counter, kitchen pass, cashier, pillar, plant, stairs, restroom, entrance, label and zone. Semantic tokens only; not interactive in service. | Fixtures render in light and dark with no raw colours (token guard). | D8 |
| `TBL-FR-52` | Late: a pending or confirmed booking 15 min past its time shows "Late N min" in the list, the rail and Next up. | A 19:00 booking at 19:16 reads "Late 16 min". | brief §5.1 |
| `TBL-FR-53` | Reservations default to Today with a date stepper (`?date=`). The list groups by time slot with booking and guest counts. Reservation views poll every 60 s while a single day is shown, and refetch on `table:updated`. | Stepping to tomorrow puts `?date=` in the URL, and paging keeps it. | brief §5, §10 |
| `TBL-FR-54` | QR codes: a `/tables/qr` page with "Create missing" (existing links never change), links as CSV, and Rotate behind the warning. A print route offers Table tents (A6, 4 per A4) and Stickers (60 mm, 12 per A4), by section or chosen tables, always dark on light. | Print 6 tables as tents: two A4 pages. | TBL-FR-15, brief §7 |

**Routes:** Waitlist lives at `/tables/waitlist` (the nav path changed in `packages/domain/src/nav.ts`), and `/waitlist` redirects there.

**API follow-ups** (not built here; `feat/tables-api` covered BE-DR-08, BE-TBL-01..06 and BE-46)

| ID | Need |
|---|---|
| BE-TBL-07 | Host-set waitlist quote on create, editable later, plus an endpoint to edit a waitlist entry (party size, name, notes). |
| BE-TBL-08 | A "bill printed" marker on the order or session, for the Indian billed-table state. |
| BE-TBL-09 | Table combinations for large parties (seat one party across tables). This may ship with `feat/floor-plan-api`. |
| BE-TBL-10 | Name and phone search on `GET …/reservations`. |
| BE-TBL-11 | The floor-plan API (`feat/floor-plan-api`, in progress): areas with size, grid and photo; table `areaId`, `rotation`, `seatLayout` and the booth, high-top and bar shapes; fixtures; the atomic layout `PUT` with `expectedVersion` and `floor:updated`. The web side sits behind `FLOOR_API.layout`. |
