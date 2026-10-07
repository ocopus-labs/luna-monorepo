# PRD 12 — Appointments and resources

- **Status:** Deferred (kept for the post-launch salon vertical) · **Owner:** product · **Last updated:** 2026-10-06

> **Deferred at launch (decision 2026-10-06: restaurant-only launch).** The launch offers only the food business types (`restaurant`, `cafe`, `bar`, `food_truck`; 00 `FND-FR-113`), none of which offers `appointments`. Every FR in this PRD (`APT-FR-01..38`) is deferred. The PRD is kept unchanged in substance for the post-launch salon vertical; the backend keeps appointments, resources and their routes. **Launch check:** the capability map hides `appointments` (00 `FND-FR-114`): no Appointments or Resources entry in either nav, `/appointments` and `/appointments/resources` render 404, and no request to `…/appointments*` or `…/resources*` is made by any launch surface.

- **Scope:** parity with the current app plus every audit fix and launch decision. Planned features that don't exist yet are out of scope (see GAPS.md "Out of scope", including its 2026-10-06 update).
- **Builds on:** [00-foundations.md](00-foundations.md) for personas, roles, tenancy, errors, data-fetching, design system and shared packages. Shorthand: **F§2** roles & permissions, **F§4** capability map, **F§6** data fetching, **F§7** errors, **F§12** formatting/timezone, **F§13** design system. Checkout hands off to **PRD 03** (orders/POS) and **PRD 13** (payments). Services are catalog rows (**PRD 08**); staff, roster and commission are **PRD 11**.

## 1. Problem and goals

The diary is the front desk of a salon, spa or clinic: book against real availability, move bookings, record what happened, and check the visit out into an order. Design rules from [SALON-VERTICAL-SPEC](../../SALON-VERTICAL-SPEC.md) §3 hold: appointments are a scheduling layer over `Order` (never a parallel money path), double-booking is prevented by the database, and times are stored as instants but read and written as outlet wall clock. Today the cancel/no-show reason can't be entered and is never shown, every 409/400 message is replaced by generic text, "Anyone available" silently books the first candidate, `requiresResource` is never set so rooms are never auto-assigned, and one failing call empties the diary.

| # | Goal (measurable at launch) |
|---|---|
| G1 | Every server conflict or rule message (stylist booked, every room booked, crosses midnight, invalid transition, already checked out) reaches the user verbatim. |
| G2 | A cancel or no-show can carry a reason, and the reason is visible afterwards to anyone who opens the booking. |
| G3 | No appointment is checked out twice, and the charged price always comes from the server (price drift is shown). |
| G4 | Diary dates, "today", slot times and drag targets are correct in the business timezone, including DST transition days, whatever the browser timezone. |
| G5 | Services that require a room get one automatically, and the booking shows which. |

## 2. Personas and roles

> **VIEWER role removed (decision 2026-10-07).** The business `viewer` role no longer exists (existing members were migrated to `staff`). VIEWER columns, rows and criteria below are void; where a read-only rule also names ACCOUNTANT it still applies to ACCOUNTANT.

Personas per F§2 (front desk = STAFF; manager; owner). Feature gate: `appointments` (backend `@RequireBusinessFeature('appointments')` on appointment and resource controllers).

| Capability | Backend | Rebuild UI |
|---|---|---|
| List, availability, get, create, reschedule, status, checkout | `BOOKING_ROLES`: SUPER_ADMIN, FRANCHISE_OWNER, BUSINESS_OWNER, MANAGER, STAFF | same; ACCOUNTANT get the forbidden state and no nav |
| Reschedule a `checked_in`/`in_progress`/`completed` booking, or one with `orderId` | allowed today (SCH-04) | **not offered** to anyone (UI policy until SCH-04 lands server-side), except: a `checked_in` booking may move to another chair or room **at the same time** (Q27; BE-APT-02) |
| Resources list/get | `READ_ROLES`: incl. STAFF | same |
| Resources create/update/delete | `MANAGE_ROLES`: SUPER_ADMIN, FRANCHISE_OWNER, BUSINESS_OWNER, MANAGER | same; STAFF read-only |

Sources: [appointments](../current/pages/(protected)/[business]/[slug]/appointments/page.md#access), [appointments/resources](../current/pages/(protected)/[business]/[slug]/appointments/resources/page.md#access). Gates via `can(action)` (F§4).

## 3. Scope

- **In:**
  - Diary: [appointments](../current/pages/(protected)/[business]/[slug]/appointments/page.md): day view by stylist or by room, week view, booking with availability, drag-to-move and move form, status transitions incl. cancel/no-show with reason, released list, checkout.
  - Resources: [appointments/resources](../current/pages/(protected)/[business]/[slug]/appointments/resources/page.md): chairs, rooms, equipment.
  - Resource auto-assignment from the service's `requiresResource` / `eligibleResourceIds` (the toggle itself is PRD 08 `CAT-FR-17`).
  - Commission attribution on checkout (display; computation is server-side, report in PRD 11).
  - Realtime diary across devices via appointment socket events, with 60 s polling as the fallback (Q29; APT-FR-07).
- **Out / non-goals:**
  - **Everything in this PRD at launch** (decision 2026-10-06: restaurant-only launch). The launch business types don't offer `appointments`, so the diary, resources, appointment checkout and commission attribution are deferred to the post-launch salon vertical; the backend keeps them.
  - Customer self-booking, deposits/prepaid bookings, recurring appointments, reminders, no-show fees, packages (SALON spec "Deferred").
  - Editing services or customer on an existing booking (SCH-30).
  - Multi-service booking (APT-FR-15, P2): deferred post-launch (Q28); book services separately.
  - Changing the time or stylist of a `checked_in` booking (only a same-time chair/room change is allowed; Q27).

## 4. User stories

- `APT-US-01`: As front desk, I want to see today's diary by stylist or by room and book into a free slot, so that nobody is double-booked.
- `APT-US-02`: As front desk, I want to choose which stylist gets an "anyone available" booking.
- `APT-US-03`: As front desk, I want to drag a booking to a new time or stylist and be told plainly if it can't go there.
- `APT-US-04`: As front desk, I want to record why a client cancelled or didn't show, and see it later.
- `APT-US-05`: As front desk, I want to check a finished appointment out into an order and take payment.
- `APT-US-06`: As a manager, I want to manage chairs and rooms, and have services that need a room get one automatically.
- `APT-US-07`: As an owner, I want commission credited to whoever performed the service.

## 5. Functional requirements

### 5.1 Diary

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `APT-FR-01` | **Deferred (decision 2026-10-06: restaurant-only launch).** Gated on `appointments` and `BOOKING_ROLES`; ACCOUNTANT get the forbidden state, not a load error. | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch: VIEWER opening the diary sees "You don't have access"; no list request. | `APPOINTMENTS-MF-03`; GAPS-35; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `APT-FR-02` | **Deferred (decision 2026-10-06: restaurant-only launch).** URL state `?date=YYYY-MM-DD&view=day\|week&by=stylist\|room` (business tz); default date = `todayInZone(businessTz)`; `by=room` only in day view with ≥ 1 resource; back/forward works. | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch: Browser in UTC-8, business Asia/Kolkata at 07:00 IST: default date is the IST date. `by=room` with 0 resources falls back to stylist. | appointments "Inputs"; F§12; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `APT-FR-03` | **Deferred (decision 2026-10-06: restaurant-only launch).** Settled independent loads (F§6): appointments, every active team member (paged through), bookable services (`durationMinutes > 0`), resources. A failing secondary call shows a partial-data warning; the diary still renders bookings. | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch: Team 500: bookings render in an "Unassigned/unknown stylist" layout with a warning; services 500: New appointment disabled with the error. 130 active staff → 130 columns available. | `APPOINTMENTS-MF-04`, `-MF-07`; GAPS-13; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `APT-FR-04` | **Deferred (decision 2026-10-06: restaurant-only launch).** Day by stylist: one column per active staff member, plus "Unassigned" when needed. Day by room: one column per active resource; retired/unknown rooms that still hold bookings appear but aren't drop targets; the list query passes `resourceId` when filtering. Week: 7 day columns, team merged. | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch: Retired room with a booking shows a non-droppable column. | appointments "Drag-to-move and grid rules"; `APPOINTMENTS-MF-08`; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `APT-FR-05` | **Deferred (decision 2026-10-06: restaurant-only launch).** Visible window 09:00–19:00 widened to contain every booking, rounded to hours; now-marker only on the business's today, updated every minute. | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch: A 08:15 booking widens the grid to 08:00. | grid rules; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `APT-FR-06` | **Deferred (decision 2026-10-06: restaurant-only launch).** Released bookings (cancelled, no-show) listed separately with status, **reason** and `cancelledAt` (business tz); never drawn on the grid. | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch: A no-show with reason "Client unwell" shows that text and time in the released list and the detail. | `APPOINTMENTS-MF-09`, `-SA-01`; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `APT-FR-07` | **Deferred (decision 2026-10-06: restaurant-only launch).** Realtime freshness (Q29): the diary listens for `appointment:created` / `appointment:updated` on the business room (BE-APT-03) and refetches the affected range on each event. While the socket is disconnected (or before BE-APT-03 is deployed), it falls back to refetch on window focus and every 60 s while visible, uncached. After every write, refetch the list (no shared cache). | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch: Two browsers with sockets connected: a booking made in A appears in B within 2 s with no poll request. With websockets blocked: it appears within 60 s or on focus. On reconnect the visible range is refetched once. | GAPS-15, GAPS-34; `APPOINTMENTS-SA-05`; Q29; BE-APT-03; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `APT-FR-08` | **Deferred (decision 2026-10-06: restaurant-only launch).** Query ranges ≤ 62 days. | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch: Week view requests 7 days; no request exceeds 62. | SCH-27; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `APT-FR-09` | **Deferred (decision 2026-10-06: restaurant-only launch).** Booking detail deep link `?appointment=:id` via `GET /appointments/:id`. | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch: Opening the link shows the detail even if it's outside the visible range. | `APPOINTMENTS-SA-04`; FIX-LOG 2026-10-06 (restaurant-only launch) |

### 5.2 Booking and availability

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `APT-FR-10` | **Deferred (decision 2026-10-06: restaurant-only launch).** Booking dialog: service (bookable only; "a service needs a duration" when none), date (default diary day), staff ("Anyone" or a specific active member), customer (encrypted `Customer` picker; PII per CLAUDE.md), notes ≤ 500. Availability (`GET availability?date&serviceId[&staffId]`) is fetched uncached on every change; stale responses are discarded. No availability → explanation and link to the roster (PRD 11). | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch: Changing service twice quickly renders only the latest response. | appointments "Booking dialog", "UI states"; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `APT-FR-11` | **Deferred (decision 2026-10-06: restaurant-only launch).** **Resource auto-assignment:** for a service with `requiresResource`, the slot's `resourceId` is sent and the dialog and the booking show the assigned room; no slot is offered when no eligible active resource is free ("Every room that can take this service is booked"). | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch: Service requiring a room, 2 eligible rooms, 1 booked: the slot shows the free room; the created booking carries it. | `APPOINTMENTS-SA-02`, `APPOINTMENTS-RESOURCES-SA-01`; PRD 08 `CAT-FR-17`; BE-18; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `APT-FR-12` | **Deferred (decision 2026-10-06: restaurant-only launch).** **"Anyone available"** groups slots by wall-clock time; for a chosen time the dialog shows the candidate stylist(s) and lets the user pick; the default pick is visible before Book. | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch: A time with two candidates shows both names; the request's `staffId` equals the shown choice. | `APPOINTMENTS-MF-05`; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `APT-FR-13` | **Deferred (decision 2026-10-06: restaurant-only launch).** When a specific stylist is chosen, only that stylist's slots are shown (client filters by `staffId` until SCH-16 fixes the server). | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch: Service with eligible [A, B], stylist A chosen → no B slots rendered. | SCH-16; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `APT-FR-14` | **Deferred (decision 2026-10-06: restaurant-only launch).** Book sends `{date, startTime: 'HH:mm', services: [{menuItemId}], staffId, resourceId?, customerId?, notes?}`; single in-flight; on 409 the server message is shown verbatim, availability refreshes and the dialog stays open with input intact. | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch: Two front desks book the same slot: one 201, the other sees "This stylist is already booked at that time." and refreshed slots. | `APPOINTMENTS-MF-02`; GAPS-19; SCH test scenarios; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `APT-FR-15` | **Deferred (decision 2026-10-06: restaurant-only launch; also Q28, multi-service booking is post-launch).** (P2) Multi-service booking: several services in one booking, each line's staff restricted to the booking's stylist. | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch, when the salon vertical ships: the booking dialog offers exactly one service and no "Add another service" control is rendered; every `POST appointments` built by the UI has `services.length === 1`. | `APPOINTMENTS-SA-03`; SCH-04; Q28; FIX-LOG 2026-10-06 (Q28; restaurant-only launch) |
| `APT-FR-16` | **Deferred (decision 2026-10-06: restaurant-only launch).** Suspended or removed staff and inactive resources are never offered (pickers, columns as drop targets). | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch: Suspending a stylist removes them from pickers on next load. | SCH-19; resources "Only active resources can be booked"; FIX-LOG 2026-10-06 (restaurant-only launch) |

### 5.3 Status

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `APT-FR-17` | **Deferred (decision 2026-10-06: restaurant-only launch).** Only allowed next statuses are offered, from `ALLOWED_TRANSITIONS` in `packages/domain` (scheduled → confirmed/checked_in/cancelled/no_show; confirmed → checked_in/cancelled/no_show; checked_in → in_progress/completed/cancelled/no_show; in_progress → completed/cancelled; terminal: completed, cancelled, no_show). | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch: A `completed` booking offers no status changes; `in_progress` offers completed and cancelled only. | appointments "Status transitions"; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `APT-FR-18` | **Deferred (decision 2026-10-06: restaurant-only launch).** **Cancel / no-show reason:** choosing cancelled or no_show opens a confirm step with an optional reason (≤ 500) **before** the request; the request sends `{status, reason?}`; the reason is then shown in the detail and released list (APT-FR-06). | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch: Cancel with reason "Rescheduled by phone" → request body has the reason; reopening the booking shows it. | `APPOINTMENTS-MF-01`, `-MF-09`, `-SA-01`; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `APT-FR-19` | **Deferred (decision 2026-10-06: restaurant-only launch).** Cancelling `in_progress` (work started) warns "No order will be created for work already done." | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch: Warning shown; requires confirm. | SCH-10; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `APT-FR-20` | **Deferred (decision 2026-10-06: restaurant-only launch).** A status race (409 after SCH-11; or a 400 invalid transition) refetches the booking and shows the server message. | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch: Two tabs: complete vs cancel → the loser sees the message and the final status. | SCH-11; FIX-LOG 2026-10-06 (restaurant-only launch) |

### 5.4 Move (drag and form)

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `APT-FR-21` | **Deferred (decision 2026-10-06: restaurant-only launch).** Drag-to-move for `scheduled` and `confirmed` bookings (and not when `orderId` is set): 15-minute snap, keeps the grab offset, clamped to the outlet day, the setup buffer (`startAt − blockStartAt`) added back so `startTime` is the service start; same day/column/time is a no-op. A `checked_in` booking (no `orderId`) can be dragged only horizontally in the day-by-room view, to another active chair/room at the **same** start time (Q27); its time and stylist are locked. | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch: Dragging a `completed` booking is impossible; a drop on its origin sends no request. Dragging a `checked_in` booking to another room at the same time sends `{resourceId}` only and succeeds; dropping it at a different time snaps back with "A checked-in booking can only change chair or room" and no request. | grid rules; SCH-04; Q27; BE-APT-02; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `APT-FR-22` | **Deferred (decision 2026-10-06: restaurant-only launch).** No optimistic move: the block dims until the response; a refused move snaps back and the server message is shown verbatim. | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch: Force 409 → block returns to origin, message "Every room that can take this service is booked at that time." visible. | `APPOINTMENTS-MF-02`; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `APT-FR-23` | **Deferred (decision 2026-10-06: restaurant-only launch).** Drop targets follow availability: on drag start, fetch availability for the service across the visible columns/day and highlight valid start times; drops elsewhere are refused client-side with "Not available (off shift, on leave, or closed)". Once SCH-13 is enforced server-side, the server 400 is shown instead. Availability that counts the dragged booking against itself needs BE-APT-01. | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch: Drop onto a stylist's leave day is refused without a request. | `APPOINTMENTS-MF-06`; SCH-13; BE-APT-01; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `APT-FR-24` | **Deferred (decision 2026-10-06: restaurant-only launch).** Keyboard/touch alternative: the detail's Move form (date, time from availability slots, stylist, room if the service requires one). For a `checked_in` booking the form shows only the room/chair picker (Q27). | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch: A keyboard-only user can move a booking end to end; for a `checked_in` booking only the room picker is enabled. | appointments "Move (form)"; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `APT-FR-25` | **Deferred (decision 2026-10-06: restaurant-only launch).** Reschedule preserves service buffers (the UI sends service start; buffers are server-side). | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch: After moving a 15-min-buffer service, booking into the old buffer edge returns 409 (requires SCH-03). | SCH-03; FIX-LOG 2026-10-06 (restaurant-only launch) |

### 5.5 Checkout and commission

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `APT-FR-26` | **Deferred (decision 2026-10-06: restaurant-only launch).** Check out is offered only for `completed` bookings without `orderId`; it calls `POST /appointments/:id/checkout {}` (no client prices, no body), single in-flight, keyed per attempt where the client supports it (F§6). | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch: Double-click → one request; the response's `orderId` is stored. | appointments "Check out"; SALON spec Phase 3; money-path rule; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `APT-FR-27` | **Deferred (decision 2026-10-06: restaurant-only launch).** If the response has `priceChanges`, the dialog stays open listing booked → charged per service with an "Open order" action; otherwise navigate to the order. Payment is then taken on the order (PRD 03 order detail, PRD 13 payments); the diary never takes payment itself. | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch: Service repriced after booking: dialog shows ₹800 → ₹900. | SALON spec Phase 3 "Price drift is surfaced"; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `APT-FR-28` | **Deferred (decision 2026-10-06: restaurant-only launch).** 409 "already checked out" → fetch the booking and offer "Open order". A deleted service blocks checkout with the server message. | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch: Second till checking out the same booking lands on the existing order. | appointments validation; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `APT-FR-29` | **Deferred (decision 2026-10-06: restaurant-only launch).** When the linked order is cancelled, the booking shows "Order cancelled"; re-checkout is offered only after SCH-10 clears `orderId`. | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch: Fixture: cancelled linked order → badge shown, no checkout button until SCH-10. | SCH-10; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `APT-FR-30` | **Deferred (decision 2026-10-06: restaurant-only launch).** The booking detail shows who performed each service (commission attribution) and, for PAYROLL roles, links to that member's commission statement (PRD 11 `TEAM-FR-48`). Commission itself is computed server-side inside the order transaction. | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch: Owner sees "Performed by Priya · View commission"; STAFF sees the name only. | SALON spec Phase 4; PRD 11; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `APT-FR-31` | **Deferred (decision 2026-10-06: restaurant-only launch).** Orders created from appointments are labelled with the vertical vocabulary (e.g. "Appointment" / "In salon"), not "Dine In", wherever PRD 03 renders order type. | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch: Salon order list shows no "Dine In" for checkout orders. | SALON spec Phase 3 "Known wart"; GAPS-48; FIX-LOG 2026-10-06 (restaurant-only launch) |

### 5.6 Resources

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `APT-FR-32` | **Deferred (decision 2026-10-06: restaurant-only launch).** List all resources (active and inactive), sorted by `sortOrder`, with type (`chair`, `room`, `equipment`, `other` from `packages/domain`), status and the services that use it (derived from catalog items' `eligibleResourceIds`/`requiresResource`). Error, empty and data states. | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch: 500 → error with retry, not "No chairs or rooms yet". A room listed in 2 services shows both. | `APPOINTMENTS-RESOURCES-MF-03`, `-SA-02`; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `APT-FR-33` | **Deferred (decision 2026-10-06: restaurant-only launch).** Create/edit (MANAGE_ROLES): name trimmed 1–100 (unique; 409 `"<name>" already exists` shown on the field), type, `sortOrder` integer ≥ 0, notes ≤ 500. Edits send only changed fields; clearing notes is explicit. STAFF read-only. | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch: STAFF see no Add/Edit/Retire/Remove; unchanged notes aren't sent. | `APPOINTMENTS-RESOURCES-MF-01`, `-MF-02`, `-MF-04`; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `APT-FR-34` | **Deferred (decision 2026-10-06: restaurant-only launch).** Retire (`inactive`) and bring back. Remove is refused (409) once any appointment used the resource; the refusal shows the server message and offers Retire. | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch: Remove a used room → "has N appointments; mark it inactive instead" + Retire button. | `APPOINTMENTS-RESOURCES-MF-02`; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `APT-FR-35` | **Deferred (decision 2026-10-06: restaurant-only launch).** From each resource, link to the services that should use it (opens the service editor's resource section, PRD 08 `CAT-FR-17`). Retiring a resource that is the only eligible one for a service warns "N services will have no bookable room". | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch: Retire the only "Laser room" → warning names the service. | `APPOINTMENTS-RESOURCES-SA-01`; FIX-LOG 2026-10-06 (restaurant-only launch) |

### 5.7 Timezone and DST

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `APT-FR-36` | **Deferred (decision 2026-10-06: restaurant-only launch).** All reads and writes use business-tz date keys and wall-clock `HH:mm`; the client never builds a booking instant. Slot instants from availability are displayed in the business tz. | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch: Playwright with `timezoneId` ≠ business tz: diary, slots and created booking times identical to a same-tz run. | appointments grid rules; F§12; GAPS-46; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `APT-FR-37` | **Deferred (decision 2026-10-06: restaurant-only launch).** DST: nonexistent wall-clock times (spring forward) are never offered; a server 400 for one is shown, never a 500 path. Repeated times (fall back) show an offset label to disambiguate. Asia/Kolkata (the launch default) has no DST; the handling stays because the code is zone-generic. | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch: Unit/e2e with America/New_York 2027-03-14: no 02:00–02:59 slots; 2027-11-07 shows two "01:30" slots labelled EDT/EST. | SCH-18; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `APT-FR-38` | **Deferred (decision 2026-10-06: restaurant-only launch).** Bookings that would cross the outlet's midnight are refused client-side (drag clamp, form validation) and server 400 is shown. | At launch: none (the whole PRD is deferred; see the note at the top). Post-launch: A 23:30 booking of a 60-min service is refused with "Must finish by midnight". | appointments validation; FIX-LOG 2026-10-06 (restaurant-only launch) |

## 6. Data and contracts

**Endpoints** (prefix `/api/v1/business/:businessId`):

| Method + path | Use |
|---|---|
| `GET appointments?from&to[&resourceId]` | list (≤ 62 days) |
| `GET appointments/availability?date&serviceId[&staffId]` | slots `{staffId, resourceId, startAt, endAt, blockStartAt, blockEndAt}`; never cached |
| `GET appointments/:id` | detail |
| `POST appointments` | book |
| `PATCH appointments/:id/reschedule {date, startTime, staffId?, resourceId?}` | move |
| `PATCH appointments/:id/status {status, reason?}` | status |
| `POST appointments/:id/checkout {}` → `{orderId, priceChanges?}` | checkout |
| `GET/POST resources` · `GET/PATCH/DELETE resources/:id` | resources |
| `GET team?status=active` (paged) · `GET menu/items` (bookable services) | pickers |
| `GET commissions/staff/:id` | link target (PRD 11) |

- **`packages/contract`:** `Appointment` (incl. `cancellationReason`, `cancelledAt`, `orderId`, `resourceId`, per-service `staffId`), `AvailabilitySlot`, `CreateAppointmentRequest`, `RescheduleRequest`, `StatusUpdateRequest`, `CheckoutResponse {orderId, priceChanges[]}`, `Resource`, `ResourceRequest`.
- **`packages/domain`:** appointment statuses, `ALLOWED_TRANSITIONS`, "occupies the chair" statuses, movable statuses (`scheduled`, `confirmed`), resource types and statuses, `BOOKING_ROLES`, `MANAGE_ROLES`, `READ_ROLES`, vocabulary for appointment-sourced orders.
- **`packages/validation`:** `bookingSchema`, `rescheduleSchema` (same-day, before midnight), `statusReasonSchema` (≤ 500), `resourceSchema`.
- **`packages/client-core`:** keys `appointments.range(from, to, filters)`, `appointments.detail(id)`, `appointments.availability(date, service, staff)` (no cache, last-request-wins), `resources.list`; writes invalidate `appointments.*` (checkout also `orders.*`), resource writes invalidate `resources.*` and `appointments.*`. Business-tz helpers (`todayInZone`, `dateKey`, `wallClockOccurs`) from F§12. No persistence (customer PII never stored client-side, GAPS-57).
- **Realtime:** `appointment:created` / `appointment:updated` on the business room (BE-APT-03), consumed per APT-FR-07; polling fallback when disconnected.

## 7. States and errors

| Screen | loading | empty | error (retry) | forbidden | feature-disabled | grace read-only | offline |
|---|---|---|---|---|---|---|---|
| Diary | grid skeleton | "No bookings today" + New (if bookable services) | bookings error; partial warnings for team/services/resources | ACCOUNTANT | `appointments` | booking, move, status, checkout disabled with billing link | read-only last data, writes disabled |
| Booking dialog | slot skeleton | no slots: roster explanation + link | inline | — | — | not openable | not openable |
| Resources | yes | "No chairs or rooms yet" + Add (MGR+) | yes | — | `appointments` | writes disabled | read-only |

| Code / status | Behaviour |
|---|---|
| 409 staff/room booked (exclusion constraint) | verbatim message; refresh availability; dialog stays open / block snaps back |
| 400 invalid transition, reschedule of cancelled/no-show, crosses midnight, no duration, past/outside availability (SCH-13) | verbatim message |
| 409 already checked out | open existing order |
| 409 resource duplicate name / in use | field message / offer Retire |
| 400 nonexistent DST time | verbatim; refresh slots |
| `FEATURE_DISABLED`, `FEATURE_GRACE_READONLY`, `BUSINESS_SUSPENDED`, `RATE_LIMITED`, codeless 403 | F§7 |

## 8. Non-functional requirements

- **Performance:** day view with 20 columns and 200 bookings renders ≤ 500 ms on a mid-range tablet; drag at 60 fps; availability response applied ≤ 100 ms.
- **Accessibility:** every drag action has a keyboard path (APT-FR-24); bookings are focusable with status and time in their accessible name; status colour is never the only signal (F§13); touch targets ≥ 44 px on tablets.
- **Money:** checkout never sends prices; totals, tax and payment follow PRD 03/13.
- **PII:** customer data comes only from the encrypted `Customer` path; nothing persisted client-side.
- **Tenancy:** staff, resource and service ids come only from this business's lists.
- **Timezone:** APT-FR-36..38; tests run with a browser tz different from the business tz.

## 9. Edge cases

1. Stylist suspended with future bookings: their column still shows existing bookings (read-only) labelled "Inactive"; they can't receive new ones.
2. Leave approved over existing bookings: bookings stay; PRD 11 `TEAM-FR-41` lists them; the diary shows a "Stylist on leave" marker on those columns/days.
3. Resource retired with future bookings: bookings keep the room; column is non-droppable.
4. Service deleted after booking: checkout blocked with the server message; status changes still allowed.
5. Service marked unavailable after booking: checkout still works (availability lifted at checkout, SALON spec Phase 3).
6. Week view drop: changes only date and time (`staffId` unchanged).
7. Booking near midnight after a long service: refused (APT-FR-38).
8. Two-currency franchise: not applicable (one currency per business).
9. Customer picker with a customer deleted meanwhile: booking keeps `customerId: null` and shows "Walk-in".
10. Availability request in flight when the dialog closes: response discarded.

## 10. Changes vs. today

| Today (cite current doc / MF ID) | Rebuild | Why |
|---|---|---|
| Reason field unreachable (`APPOINTMENTS-MF-01`) | Reason step before cancel/no-show (APT-FR-18) | `cancellationReason` stored but never set |
| Reason never displayed (`APPOINTMENTS-MF-09`) | Shown in detail and released list (APT-FR-06) | |
| Generic 409/400 text (`APPOINTMENTS-MF-02`, resources `-MF-02`) | Verbatim messages (APT-FR-14/22/34) | Front-desk guidance lives in the message |
| Ungated actions, load error for VIEWER (`APPOINTMENTS-MF-03`, resources `-MF-01`) | Role matrix (APT-FR-01/33) | |
| One failed call empties diary (`APPOINTMENTS-MF-04`) | Settled loads, partial warnings (APT-FR-03) | GAPS-13 |
| "Anyone" books `candidates[0]` (`APPOINTMENTS-MF-05`) | Visible, choosable candidate (APT-FR-12) | |
| Drag lands anywhere (`APPOINTMENTS-MF-06`) | Availability-limited targets (APT-FR-23) | SCH-13 |
| Completed bookings draggable | Only scheduled/confirmed (APT-FR-21) | SCH-04 commission theft |
| Team truncated (`APPOINTMENTS-MF-07`) | All active staff (APT-FR-03) | |
| `resourceId` filter dropped (`APPOINTMENTS-MF-08`) | Passed (APT-FR-04) | |
| `requiresResource` never set (`APPOINTMENTS-SA-02`) | Auto-assignment shown (APT-FR-11) | |
| No refresh across devices | Appointment socket events, 60 s polling fallback (APT-FR-07) | Q29 |
| `checked_in` bookings can't change chair | Same-time chair/room move (APT-FR-21) | Q27 |
| Checkout order labelled "Dine In" | Vertical label (APT-FR-31) | SALON spec wart |

## 11. Dependencies and open questions

- **Backend dependencies:**

| ID | Status | Needed for |
|---|---|---|
| BE-18 validate `requiresResource`/`eligibleResourceIds`; `createItem` keeps service fields (CAT-03) | queued | APT-FR-11 |
| SCH-03 reschedule keeps buffers | queued (high) | APT-FR-25 |
| SCH-04 forbid reschedule of checked_in/in_progress/completed or checked-out | queued | APT-FR-21 (UI enforces meanwhile) |
| SCH-10 clear `orderId` when the linked order is cancelled | queued | APT-FR-29 |
| SCH-11 status transition race → 409 | queued | APT-FR-20 |
| SCH-13 create/reschedule enforce shift, leave, hours, past, eligibility | queued | APT-FR-23 |
| SCH-16 availability `staffId` filter | queued | APT-FR-13 |
| SCH-18 DST nonexistent time → 400 | queued | APT-FR-37 |
| SCH-19 suspended staff excluded; overnight shifts | queued | APT-FR-16 |
| SCH-27 list range cap | queued | APT-FR-08 |
| BE-52 order balance/payment rules (done) | done | APT-FR-27 handoff |
| **BE-APT-01** (proposed) `excludeAppointmentId` on availability, so a move can target slots overlapping its own current block | not queued | APT-FR-23 |
| **BE-APT-02** (proposed) with SCH-04: allow a resource-only reschedule of a `checked_in` booking at the same time; refuse any time/staff change | not queued; decided (Q27); **deferred** (restaurant-only launch) | APT-FR-21, -24 |
| **BE-APT-03** (proposed) appointment socket events `appointment:created` / `appointment:updated` on the business room | not queued; decided (Q29); **deferred** with this PRD (restaurant-only launch) | APT-FR-07 |

**Open questions:** none; all resolved (see [OPEN-QUESTIONS.md](OPEN-QUESTIONS.md)).
- Resolved: Q27 → a `checked_in` booking may move to another chair or room at the same time only; time changes stay scheduled/confirmed-only (APT-FR-21, -24; BE-APT-02).
- Resolved: Q28 → multi-service booking is out of launch scope (P2); APT-FR-15 deferred.
- Resolved: Q29 → appointment socket events at launch, with 60 s polling as the fallback (APT-FR-07; BE-APT-03).

## 12. Release criteria

At launch the only criterion is the launch check in the note at the top (no nav, 404 routes, no appointment or resource requests). The list below applies when the salon vertical ships.

- [ ] E2E: book → confirm → check in → complete → check out → pay on the order (PRD 13) → commission line appears for the performer (PRD 11).
- [ ] Concurrency: two parallel bookings of the same slot → one success, one verbatim 409; two parallel checkouts → one order.
- [ ] Cancel and no-show with reason → reason visible in detail and released list.
- [ ] Resource auto-assignment e2e with a `requiresResource` service (BE-18 deployed).
- [ ] Timezone/DST suite: browser tz ≠ business tz; spring-forward and fall-back days.
- [ ] Role matrix: STAFF books/moves/checks out; ACCOUNTANT forbidden; STAFF read-only on resources.
- [ ] Drag a completed booking: not possible; drop on unavailable target: refused without a request; `checked_in` booking moves room at the same time only.
- [ ] Two devices: a booking appears via socket event within 2 s; with websockets blocked, within 60 s.
- [ ] a11y: keyboard move flow; axe clean on diary, dialogs and resources.
