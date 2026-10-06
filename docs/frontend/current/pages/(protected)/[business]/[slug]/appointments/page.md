# Appointments diary

- **Route:** `/[business]/[slug]/appointments` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/appointments/+page.svelte` (+ `+page.ts`)
- **Area:** Appointments (salon / spa / clinic)

## Purpose
The front-desk diary. View a day (by stylist or by room) or a week, book appointments against real availability, drag bookings to move them, change status, and check a completed appointment out into an order.

## Access
- **Who:** staff session. Backend `BOOKING_ROLES` on every appointment route: super admin, franchise owner, restaurant owner, manager, staff. VIEWER and ACCOUNTANT get 403 on the list, which fails the whole load (error fallback).
- **Feature gate:** `appointments` (layout map). Backend `@RequireBusinessFeature('appointments')`. Only service verticals list it. Sidebar Appointments → Diary has `requiredFeature: 'appointments'`.
- **UI check:** `canBook = canModify(userRole)` controls New appointment and dragging. The detail dialog's status, move and checkout actions are **not** role-gated in the UI.
- See [global/](../../../../../global/) for timezone utilities, gating and errors.

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:**

| Param | Meaning | Default |
|---|---|---|
| `date` | `YYYY-MM-DD` in the outlet zone | outlet's today (`todayInZone`) |
| `view` | `day` \| `week` | `day` |
| `by` | `stylist` \| `room` (day view only) | `stylist`; forced back to `stylist` when the business has no resources |

- **Parent layout data used:** `businessId`, `userRole`, `business.timezone` (then `settings.timezone`, then `UTC`), `settings.currency` (default `INR`).

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load | `GET /business/:id/appointments?from&to` (`appointment.ts#listAppointments`) | Bookings in range | Week: Monday..Sunday from `date`; day: `from = to = date`. Returns an array. |
| load | `GET /business/:id/team?status=active` (`team.ts#getTeamMembers`) | Staff columns `{id: BusinessUser.id, name}` | Default page size, so large teams are truncated |
| load | `GET /business/:id/menu/items` (`menu.ts#getItems`) | Bookable services | Filtered to `durationMinutes > 0`; the server rejects services without a duration |
| load | `GET /business/:id/resources` (`resource.ts#listResources`) | Chairs and rooms, **including inactive** | `.catch(() => [])` (VIEWER can't read). Enables the room lens. |
| booking dialog | `GET /business/:id/appointments/availability?date&serviceId[&staffId]` (`#getAvailability`) | Free slots `{staffId, resourceId, startAt, endAt, blockStartAt, blockEndAt}` | Clears its own cache key before every call, so it is always live |

`depends('app:appointments')`. All other awaits are in `Promise.all`: any failure gives the error fallback with an empty diary.

## Client state
- Page:
  - `bookingOpen`, `selected` + `detailOpen`.
  - `movingId`: the booking being dragged, dimmed until the reload.
  - Derived: `released` (cancelled/no-show, listed separately, never drawn), `bookedCount`, `isToday`, `step` (1 day or 7).
- Booking dialog (`components/appointments/booking-dialog.svelte`):
  - Fields: `serviceId`, `staffId` (`''` = anyone), `date` (seeded from the diary day), `customer` (`pos/customer-picker`), `notes`, `selectedTime`.
  - Slots: `slots` are grouped into `times` by outlet wall clock, so one time can have several candidate staff. Everything resets each time the dialog opens.
- Detail dialog (`appointment-dialog.svelte`): `pending` status, `reason`, move fields `moveDate`/`moveTime`/`moveStaffId` seeded from the booking, `checkingOut`, `priceChanges`, `checkedOutOrderId`.
- Persistence: date, view and lens are in the URL (linkable, back/forward works).

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Prev/next (day or week), Today, date picker, Day/Week, Stylist/Room | Room lens only in day view with ≥1 resource | `goto('?view&date&by', keepFocus, noScroll)` | reload | |
| Open booking | `canBook`, ≥1 bookable service | | dialog | |
| Pick service/date/staff | | availability GET (re-run on each change; stale responses are ignored) | time grid | inline error text |
| Book | service and time chosen | `POST /business/:id/appointments` (`appointment.ts#createAppointment`, from `booking-dialog.svelte`) `{date, startTime: 'HH:mm', services:[{menuItemId}], staffId: first candidate, resourceId?: slot's room, customerId?, notes?}` | toast, close, `invalidate('app:appointments')` | toast |
| Drag a block | `canBook` and the status occupies the chair (scheduled/confirmed/checked_in/in_progress/completed) | `PATCH /business/:id/appointments/:id/reschedule` (`#rescheduleAppointment`) `{date, startTime, staffId?, resourceId?}` | toast; reload always (success or failure), which is what puts a refused move back | toast |
| Open a booking | click a block or a released row | | detail dialog | |
| Status transition | allowed by `ALLOWED_TRANSITIONS` | `PATCH …/:id/status` (`#updateAppointmentStatus`, from `appointment-dialog.svelte`) `{status, reason?}` (reason ≤ 500, stored as `cancellationReason` with `cancelledAt` on cancelled/no_show) | toast, close, reload | toast |
| Move (form) | `canReschedule(status)` and date and time set | `PATCH …/:id/reschedule` (`#rescheduleAppointment`, from the dialog) `{date, startTime, staffId?}` | toast, close, reload | toast |
| Check out | status `completed`, no `orderId` | `POST …/:id/checkout` `{}` (`#checkoutAppointment`) | If `priceChanges` is non-empty: stay open, list booked vs charged price, offer "open order". Otherwise toast and go to `/orders/:orderId`. | toast (409 if already checked out) |
| Open order | `orderId` present | | `/[business]/[slug]/orders/:orderId` | |

Status transitions (mirrored from the backend):

| From | To |
|---|---|
| scheduled | confirmed, checked_in, cancelled, no_show |
| confirmed | checked_in, cancelled, no_show |
| checked_in | in_progress, completed, cancelled, no_show |
| in_progress | completed, cancelled |
| completed / cancelled / no_show | — |

## Drag-to-move and grid rules
- Day view columns, by stylist: one per active staff member, plus "Unassigned" when needed.
- Day view columns, by room: one per **active** resource. Retired or unknown rooms that still have bookings appear as columns but are not drop targets.
- Week view: 7 day columns with the whole team merged. A column carries a date only (`staffId: null`), so a drop changes only the day and time.
- Snap to 15 minutes. The drop keeps the grab offset and is clamped to the outlet day (no crossing midnight). The setup buffer (`startAt − blockStartAt`) is added back, so `startTime` is the service start.
- A drop on the same day, column and time is a no-op (no request).
- No optimistic move: the block dims (`pendingId`) until the reload.
- Visible window: 09:00–19:00, widened to contain every booking and rounded to whole hours. The now-marker shows only on the outlet's today and updates every minute.
- All times are read and written as outlet date key + wall clock. The client never builds an instant (DST-safe).

## UI states
- **Load error:** the error text is shown above the grid; the diary is empty.
- **No bookable services:** notice "a service needs a duration", and New appointment is disabled.
- **No availability for the day:** explains that availability comes from the roster, with a link "Open the roster" to `team/schedule`.
- **Slots loading:** skeleton. Slot error: inline text.
- **Released bookings:** a collapsible list "N cancelled or no-show".
- **Cancel/no-show reason:** the field only renders while `pending` is set, i.e. after the button was pressed, so in practice no reason can be entered (bug).

## Realtime
None (no socket). Refresh is `invalidate('app:appointments')` after each write. Every appointment write clears the `/business/:id/appointments` client cache (checkout also clears `/orders`), so reloads are fresh. Availability always bypasses the cache.

## Validation rules
- Client: service required; a time must be picked from the offered slots; move needs date and time.
- Server (surface these):
  - 409 when the stylist or the room is already booked (exclusion constraints), with a front-desk message such as "Every room that can take this service is booked at that time."
  - 400 when rescheduling a cancelled/no-show booking, on an invalid transition, on a service without a duration, or on a booking crossing the outlet's midnight.
  - 409 on a second checkout.
  - Checkout only from `completed`.
  - Only active resources can be booked.

## Navigation
- **Reached from:** sidebar Appointments → Diary.
- **Links / goes to:** `team/schedule` (no availability), `orders/:orderId` (after checkout), sibling `appointments/resources` via the sidebar.

## Known issues and rebuild notes
- **Error messages are lost.** The code comments say 409 messages are "shown as-is", but `userFriendlyError` replaces every 409 with "This action conflicts with an existing resource." and every 400 with generic text. The rebuild must show the server message and `code`.
- The booking always takes `candidates[0].staffId` when "Anyone available" is chosen. Expose the candidate choice, or make it explicit.
- The cancel/no-show reason can't be entered (see UI states). Ask for the reason before applying.
- Status, move and checkout actions should respect roles (`BOOKING_ROLES`). VIEWER/ACCOUNTANT should get a read-only or forbidden state, not a load error.
- One booking supports only one service (`services: [{menuItemId}]`), although the API takes several, each with its own `staffId`.
- `listAppointments` drops the `resourceId` filter param it declares. The room lens is week-less.
- Team members load with the default page size. Load every active member.
- Commission is computed at checkout for whoever performed each service. See [team/commissions](../team/commissions/page.md).
- The stored `cancellationReason` is never displayed (released list or dialog). `appointment.ts#getAppointment` (`GET /appointments/:id`) is unused.
- **Backend (open, queued):** SCH-03 (reschedule drops service buffers), SCH-04 (STAFF can reassign a completed, not-checked-out booking to themselves to take the commission), SCH-10 (cancelling the checkout order leaves `orderId` set, so the appointment can't be re-checked-out), SCH-11 (status transitions race), SCH-13 (create/reschedule skip shift, leave, hours, past and eligibility checks, so a drag can land anywhere), SCH-16 (`staffId` filter ignored when a service has an eligible list), SCH-19 (suspended staff still bookable).

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `APPOINTMENTS-MF-01` | P1 | Cancel/no-show reason field only renders after the status button is pressed, so a reason can never be entered. | Ask for the (optional) reason before applying cancelled/no_show; send `reason`. | `appointment-dialog.svelte:88-107,227` |
| `APPOINTMENTS-MF-02` | P1 | 409/400 server messages (stylist/room booked, invalid transition, crosses midnight, already checked out) are replaced by generic text. | Show the server message and handle `code`. | `userFriendlyError`; `appointment.service.ts` |
| `APPOINTMENTS-MF-03` | P1 | VIEWER/ACCOUNTANT reach the page and get a load error; status, move and checkout actions are not role-gated. | Gate the page on `BOOKING_ROLES`; forbidden state for others. | `appointment.controller.ts:44` |
| `APPOINTMENTS-MF-04` | P1 | Any one failing load (team, menu, list) empties the whole diary. | Load independently; show the diary with partial-data warnings. | `+page.ts` `Promise.all` |
| `APPOINTMENTS-MF-05` | P1 | "Anyone available" silently books `candidates[0]`. | Show which stylist will be booked, or let the user pick from the candidates. | `booking-dialog.svelte` |
| `APPOINTMENTS-MF-06` | P1 | Drag-to-move can drop onto a stylist's day off, leave or closed hours, because the server doesn't check (SCH-13). | Only offer drop targets the availability rules allow until SCH-13 lands; then surface the 400. | SCH-13 |
| `APPOINTMENTS-MF-07` | P1 | Team columns load with the default page size; large teams are truncated. | Load every active member. | `+page.ts` |
| `APPOINTMENTS-MF-08` | P2 | `listAppointments` drops its declared `resourceId` param. | Pass filters through. | `appointment.ts` |
| `APPOINTMENTS-MF-09` | P2 | Stored cancellation reason never shown. | Show reason and time on released bookings. | `appointment.ts:58` |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `APPOINTMENTS-SA-01` | P1 | Cancel / no-show reason capture and display. | existing (`UpdateAppointmentStatusDto.reason` → `cancellationReason`) | `appointment.dto.ts:146-155`; `appointment.service.ts:439` |
| `APPOINTMENTS-SA-02` | P1 | Services that need a chair/room (`requiresResource`, `eligibleResourceIds`) are auto-assigned one at booking, and the booking shows which. Requires the service editor toggle (see menu/items). | existing read path (`appointment.service.ts:654,740,1024`); the menu DTO doesn't validate these keys (SCH-06 notes no `whitelist`), so **needs backend work** to make them first-class item fields | `resources/page.md` |
| `APPOINTMENTS-SA-03` | P2 | Multi-service bookings with per-line staff. | existing (`services[]` with `staffId`), but restrict per-line staff to the diary staff until SCH-04 is fixed | `appointment.dto.ts` |
| `APPOINTMENTS-SA-04` | P2 | Appointment detail deep link (`?appointment=:id`). | existing endpoint `GET /appointments/:id` (`#getAppointment`, unused) | `appointment.controller.ts:80` |
| `APPOINTMENTS-SA-05` | P2 | Realtime diary updates across front-desk devices. | needs backend work (no appointment socket events) | — |
