# 06 — Scheduling & Bookings (appointment · resource · commission · schedule · reservation · waitlist)

> Audit date 2026-10-05, branch `feat/customer-auth`. Code read, not executed. Paths are relative to `apps/api/src/modules/` unless they say otherwise.
> **CONFIRMED** means the code path was read end to end and the failure follows from it directly. **SUSPECTED** means it depends on runtime behaviour or on intent that was not verified.
> Endpoint list taken from `docs/api-audit/01-ENDPOINT-INVENTORY.md`. One inventory error: the waitlist tracking route is **`GET /api/v1/waitlist/track/:token`** (`WaitlistTrackingController`, `waitlist.controller.ts:115`), not `/business/:businessId/waitlist/track/:token`.

---

## 1. Overview

| Module | Feature gate | Roles (write / read) | Persistence & concurrency guard | Cached? |
|---|---|---|---|---|
| appointment | `appointments` | `BOOKING_ROLES` = SUPER_ADMIN, FRANCHISE_OWNER, RESTAURANT_OWNER, MANAGER, STAFF, for everything including checkout | `appointments`. Two Postgres `EXCLUDE USING gist` constraints: staff and resource, over `tstzrange(block_start_at, block_end_at)`, `[)` bounds, exempting `cancelled`/`no_show`/NULL. Checkout claim is `updateMany … orderId: null` inside the order transaction. | No |
| resource | `appointments` | Write: MANAGE_ROLES (no STAFF). Read: +STAFF | `resources`, `@@unique(restaurantId,name)`. Delete is blocked once an appointment has used the resource. | No |
| commission | `appointments` | PAYROLL_ROLES (owner, franchise owner, manager, accountant, super admin). Setting a rate: RATE_ROLES (owner, franchise owner, super admin). | `staff_commissions`, written **only** inside `OrderService.createOrder`'s transaction | No |
| schedule | `scheduling` | Templates/shifts/approvals: OWNER, FRANCHISE_OWNER, MANAGER. Roster/leave: +STAFF | `shifts`, `leave_requests`, `overtime_logs`. **No DB overlap constraint.** | No |
| reservation | `reservations` | Writes: OWNER, FRANCHISE_OWNER, MANAGER, STAFF (delete has no STAFF). **GETs: no `@BusinessRoles`, so any member can read** | `reservations`. Conflicts are checked in application code only: **no transaction, no constraint.** | `GET /reservations` 10s, `GET /reservations/stats` 15s |
| waitlist | `reservations` | OWNER, FRANCHISE_OWNER, MANAGER, STAFF. Tracking: PUBLIC | `waitlist_entries`. Positions are recomputed non-atomically. | No |
| waitlist.gateway | none | **No authentication** | socket.io namespace `/waitlist`, room `business:<id>` | n/a |

Guards run before the interceptor. A cache HIT is only served to callers who already passed Auth, Roles, BusinessAccess and Feature for that `businessId`.

### 1.1 Appointment state machine (`appointment.service.ts:56-64`)

| From \ To | confirmed | checked_in | in_progress | completed | cancelled | no_show |
|---|---|---|---|---|---|---|
| scheduled | ✔ | ✔ | | | ✔ | ✔ |
| confirmed | | ✔ | | | ✔ | ✔ |
| checked_in | | | ✔ | ✔ | ✔ | ✔ |
| in_progress | | | | ✔ | ✔ | |
| completed / cancelled / no_show | terminal | | | | | |

| Trigger | Effect |
|---|---|
| `POST /business/:businessId/appointments` | Creates the row as `scheduled`. The exclusion constraint decides whether it fits (409 on conflict). |
| `PATCH …/:id/status {status, reason}` | Moves along the table above and stamps `confirmedAt`/`checkedInAt`/`startedAt`/`completedAt`/`cancelledAt`. `no_show` also writes `cancelledAt`. |
| `PATCH …/:id/reschedule {date,startTime,staffId?,resourceId?}` | Allowed for **every blocking status, including `completed`** (`:355`). The status does not change. |
| `POST …/:id/checkout` | Requires `completed` and `orderId == null`. Creates an Order plus StaffCommission rows and sets `appointment.orderId`, all in one transaction. The status does not change. |
| Automatic transitions | **None.** No job sets `no_show`, no job expires `scheduled`, and no reminders exist. |
| Order cancel/refund | **Has no effect on the appointment.** `orderId` stays pinned. |

### 1.2 Reservation (`reservation.service.ts`)

| Transition | Endpoint | Guarded? |
|---|---|---|
| → `pending` | `POST /reservations` | Table conflict pre-check, outside any transaction |
| pending → `confirmed` | `POST /:id/confirm` | Requires `pending`. Calls `syncTableStatus`. |
| pending/confirmed → `seated` | `POST /:id/seat {tableId?}` | Re-checks the conflict. **No table sync, no session or order created.** |
| seated/confirmed → `completed` | `POST /:id/complete` | Calls `syncTableStatus` |
| any except completed/cancelled → `cancelled` | `POST /:id/cancel {reason?}` | Calls `syncTableStatus` |
| **any → any** (incl. `no_show`, and completed → pending) | `PATCH /:id {status}` (`:257`) | **No state machine, no timestamps, no table sync** |
| hard delete | `DELETE /:id` | **No table sync** |
| auto-seat when a table session starts | `seatActiveReservation()` (`:560`) | **Dead code. Nothing calls it.** |

### 1.3 Waitlist entry (`waitlist.service.ts`)

`waiting` → `notified` (`PATCH /:id/notify`, sends an SMS) → `seated` | `cancelled` | `no_show` (`PATCH /:id/seat|cancel|no-show`, each allowed from waiting or notified). Every transition calls `getActiveQueue` and emits `waitlist:updated` (the full queue, including `customerPhone`) to room `business:<id>`. Notified entries never time out.

### 1.4 Shift / leave / commission ledger

| Entity | States | How they change |
|---|---|---|
| Shift | `scheduled` (default) / `cancelled` | Only `POST /schedule/shifts` and `/shifts/bulk` exist. **There is no update, cancel or delete endpoint**, so nothing ever produces `cancelled`, though availability filters on it. |
| LeaveRequest | `pending` → `approved` / `rejected` | `PATCH …/approve` and `…/reject`, from pending only. There is no withdrawal by staff. Approval **does not touch existing appointments.** |
| StaffCommission | append-only rows | Written in `OrderService.createOrder` (`order/order.service.ts:688-708`). **Never reversed** on cancel, refund or item void. **Cascade-deleted** when the BusinessUser or Order row is deleted (`prisma/schema.prisma:1043-1044`). |

---

## 2. Flows

### F1. Availability → book → reschedule (drag-to-move / week view) → status → checkout → commission

| # | Call | Who | What happens server-side | Tx / sockets |
|---|---|---|---|---|
| 1 | `GET /api/v1/business/:businessId/appointments/availability?date&serviceId&staffId?&granularityMinutes?` | BOOKING_ROLES | Reads the outlet tz and hours, the service (`MenuService.getItemById`, tenant scoped), shifts for the day (status ≠ cancelled) minus **whole-day** approved leave, blocking appointments overlapping the day, and active eligible resources. The pure `generateSlots` drops past slots, DST gaps and buffer overlaps. | Read only. **Not cached.** |
| 2 | `POST /api/v1/business/:businessId/appointments` `{date,startTime,services[{menuItemId,staffId?}],staffId?,resourceId?,customerId?,source?,notes?}` | BOOKING_ROLES | Validates staff, customer and resource against the tenant. The server derives the window from catalog durations and buffers, rejecting anything that crosses midnight. If no resource is given and a service needs one, `pickResource` chooses it. Inserts the row and an audit entry in one transaction. **Re-validates none of** the following: shift, leave, business hours, past time, staff eligibility, resource eligibility. | `$transaction`. EXCLUDE turns `23P01` into a 409. No socket. |
| 3 | `GET …/appointments?from&to&staffId?&resourceId?&status?` | BOOKING_ROLES | Half-open `[from, to+1d)` in the outlet tz. **No range cap, no pagination.** | Not cached |
| 4 | `PATCH …/appointments/:id/reschedule` | BOOKING_ROLES | Re-derives the window from the **stored snapshot**, which has no buffers (see SCH-03). Keeps the existing resource unless a new one is sent. | `$transaction`. EXCLUDE turns a clash into a 409. |
| 5 | `PATCH …/appointments/:id/status` | BOOKING_ROLES | Transition table check, then `update where {id}`. The update does not re-check the previous status. | `$transaction` |
| 6 | `POST …/appointments/:id/checkout` (no body) | BOOKING_ROLES, **STAFF included** | Status must be `completed`. Advisory `orderId` check. Re-prices from the catalog **now** (`repriceForCheckout`). Then `OrderService.createOrder(orderType 'dine_in', orderSource/channel 'appointment', performedBy[], allowUnavailableItems)`. Inside that transaction: Order, OrderItems, StaffCommission rows (`resolveCommissions` drops foreign-tenant staff ids), and the conditional claim `appointment.updateMany where orderId null`. After commit it emits `order.created`, and the audit row is written outside the transaction. | One transaction. `order.created` reaches the order listeners and the `/orders` socket. |
| 7 | Payment | (existing order/payment flow) | — | — |
| 8 | `GET /commissions?from&to`, `GET /commissions/staff/:businessUserId?from&to` | PAYROLL_ROLES | Sums `staff_commissions` by `earnedAt` (the order's createdAt). **Does not filter on order status or refunds.** | Not cached |
| 9 | `PUT /commissions/staff/:businessUserId/rate` | RATE_ROLES | Writes the member default. Percentage ≤ 100; flat has no cap. Applies to future orders only; rows are frozen. | No transaction (single update plus audit) |

### F2. Shift planning & leave → availability

| # | Call | Who | Effect | Availability impact |
|---|---|---|---|---|
| 1 | `POST /schedule/templates` | OWNER/FO/MGR | Creates a template | none |
| 2 | `POST /schedule/shifts` / `/shifts/bulk` | OWNER/FO/MGR | `detectConflicts` (application level, ±1 day, overnight-aware), then inserts. **`businessUserId` is not tenant-checked.** Bulk runs sequentially with partial success. | The shift becomes a working window. **Overnight shifts (end ≤ start) are dropped** by `staffFor` (`appointment.service.ts:949`). |
| 3 | `GET /schedule/conflicts` | OWNER/FO/MGR | Same check, read only | — |
| 4 | `GET /schedule/roster?startDate&endDate` | +STAFF | Every staff member's shifts, with name and email | — |
| 5 | `POST /schedule/leave-requests` | +STAFF | Uses `req.businessUser.id`. **Franchise-fallback users get a 400** (fail closed, correct). | none until approved |
| 6 | `GET /schedule/leave-requests` | +STAFF | STAFF are filtered to their own rows. A missing `id` returns 400 (fail closed). MANAGER and above see all. | — |
| 7 | `PATCH /schedule/leave-requests/:id/approve` | OWNER/FO/MGR (self-approval possible) | Sets status `approved` | The **whole day** disappears from new availability. **Existing appointments on those days are untouched and nobody is told.** |

### F3. Table reservation → seat → order

| # | Call | Effect | Gap |
|---|---|---|---|
| 1 | `POST /reservations` | Checks the table is in the tenant, runs the conflict pre-check (same date only, 90-min default), creates `pending`. Phone and email are AES-encrypted. | Concurrent creates both pass (SCH-07). No capacity check. Past dates accepted. |
| 2 | `POST /:id/confirm` | → confirmed. `syncTableStatus` marks the table `reserved` if the reservation is for "today" (UTC). | "Today" is computed in UTC (SCH-15) |
| 3 | `POST /:id/seat {tableId?}` | → seated, optional table swap | The old table is not un-reserved and the new table is not marked occupied. No table session. No `reservationId` on Order. |
| 4 | Order taken through the normal table/POS flow | — | **No linkage from reservation to order.** `seatActiveReservation` is never called, so starting a table session does not seat the reservation. |
| 5 | `POST /:id/complete` | → completed, `syncTableStatus` | — |

### F4. Walk-in waitlist → notify → seat

| # | Call / event | Effect |
|---|---|---|
| 1 | `POST /waitlist` | Position = max(active) + 1, read outside any transaction. 128-bit `trackingToken`. ETA = mean(joined→seated over the last 20 similar-sized parties) × (queue length + 1). Emits `waitlist:updated`. |
| 2 | Frontend `tables/waitlist/+page.svelte:205` connects to `/waitlist` and on `connect` emits `join:business <businessId>`. On `waitlist:updated` it assigns `queue`, with no refetch, so **no loop**. | The server accepts the join without any authentication (SCH-01) |
| 3 | `PATCH /waitlist/:id/notify` | DB status → notified, **then** `sendSms` (outside any transaction). Emits. |
| 4 | `PATCH /waitlist/:id/seat` / `cancel` / `no-show` | Status change, `recalculatePositions` (`$transaction` of N updates), emits. **Seat does not assign a table or create a session.** |
| 5 | `GET /api/v1/waitlist/track/:token` (public, throttled 3/2s, 60/min) | Returns name, party size, status, position, ETA, **staff `notes`**, timestamps |

---

## 3. Findings

Severity: **Critical** = exploitable or a data breach before launch. **High** = money or integrity loss in normal use. **Medium** = wrong behaviour under plausible conditions. **Low** = hygiene or edge.

### 3a. Authz / tenant

| ID | Sev | Status | Location | Failure scenario | One-line fix | Suggested test |
|---|---|---|---|---|---|---|
| SCH-01 | **Critical** | CONFIRMED | `waitlist/waitlist.gateway.ts:14-48` | The `/waitlist` namespace has no `handleConnection` auth and `join:business` accepts any string. An anonymous client (CORS does not stop non-browser clients) connects, emits `join:business <anyBusinessId>`, and receives every queue change with **customer names and plaintext phone numbers** (`waitlist.service.ts:175-183` returns full rows). Business ids appear in public URLs. The `/orders` gateway (`order/order.gateway.ts`) has the same shape and should be checked by the orders auditor. | In `handleConnection`, authenticate the socket using the Better Auth session cookie. In `join:business`, verify a `BusinessUser` (or franchise) membership before `client.join`. Emit a PII-free projection. | Socket test: no cookie → connection refused. Valid user of business A joining B → error, no events received. |
| SCH-02 | **High** | CONFIRMED | `schedule/schedule.service.ts:63-121` (`businessUserId` used at :99 unchecked). Acknowledged at `appointment/appointment.service.ts:599-601`. | A manager of tenant A posts a shift with tenant B's `businessUserId`. The FK has no tenant component, so it inserts. The response `include`s B's member `user.name` and `email` (a cross-tenant PII read), and B's member appears in A's roster and availability. | Before conflict detection, `findFirst({ id: dto.businessUserId, restaurantId, status: 'active' })` and 400 if it is missing. | Spec: `createShift` with a foreign `businessUserId` → BadRequest, and `prisma.shift.create` is never called. |
| SCH-04 | Medium | CONFIRMED | `appointment.service.ts:345-413`, `:355`, `:800` | Any STAFF can reassign a **`completed`, not yet checked-out** appointment to themselves (`reschedule {staffId: me}`; `completed` is in BLOCKING_STATUSES) and then check out, so the commission goes to them. At create time, per-line `services[].staffId` can name a different in-tenant member from the diary's `staffId`. `performedBy` prefers the line, so commission can be routed silently to someone the diary does not show. | Forbid reschedule when status ∈ {checked_in, in_progress, completed} or `orderId` is set. Restrict per-line `staffId` to the appointment's `staffId` until Phase 4 per-line staffing exists. | Spec: reschedule of a completed appointment → 400. Create with a line `staffId` ≠ `staffId` → 400. |
| SCH-05 | Medium | CONFIRMED | `reservation/reservation.controller.ts:57-98` | `GET /reservations`, `/stats` and `/:id` have no `@BusinessRoles`, so every member role (VIEWER, ACCOUNTANT, KITCHEN…) receives **decrypted** `customerPhone`/`customerEmail`. | Add `@BusinessRoles(OWNER, FO, MANAGER, STAFF)` (and SUPER_ADMIN) to the three GETs. | e2e: a VIEWER GET → 403. |
| SCH-06 | Medium | CONFIRMED | `menu/menu.controller.ts:43` (no `whitelist`) + `menu/menu.service.ts:740` (`...dto` spread) | `CreateMenuItemDto` has no commission fields and the pipe does not strip unknown keys. A **MANAGER** (who is not in RATE_ROLES) can `PATCH /menu/items/:id {commissionType:'percentage', commissionValue:500}`. The per-service rate beats the staff rate, so the result is 500% commission. This sidesteps both the owner-only restriction and the 100% cap. | Add validated `commissionType`/`commissionValue` (0–100 for percentage) to the menu DTOs, gate them to RATE_ROLES, and enable `whitelist: true`. | Spec: MANAGER sets commission fields on an item → stripped or 403. Calculator with 500% → rejected. |
| SCH-20 | Low | CONFIRMED | `common/guards/business-access.guard.ts:111,182` | Membership is cached for 5 minutes, so a STAFF member removed or suspended keeps booking, checking out and reading reservations for up to 5 minutes. | Bust `biz-access:v2:<user>:<biz>` in the TeamService remove/suspend paths. | e2e: remove a member → the next request is 403. |
| SCH-21 | Low | CONFIRMED | `schedule.service.ts:309-348` | A MANAGER can approve their own leave. | Reject when `leaveRequest.businessUserId === approver's businessUser.id` unless the approver is OWNER. | Spec |

### 3b. Money / commission

| ID | Sev | Status | Location | Failure scenario | One-line fix | Suggested test |
|---|---|---|---|---|---|---|
| SCH-08 | **High** | CONFIRMED | Only writer: `order/order.service.ts:688`. Readers: `commission/commission.service.ts:37,150` (no order-status filter) | An appointment is checked out, then the order is cancelled, refunded or has an item voided. The `staff_commissions` rows remain and the payroll report still pays them. Discounts also do not reduce commission (basis is pre-discount, `commission.calculator.ts:65`, documented). | Write negative reversal rows in the cancel, refund and item-cancel transactions (proportional for partial refunds), or filter the report by `order.status NOT IN (cancelled)` and net out refunds. | Spec: checkout → cancel the order → report total = 0. Partial refund → proportional reversal. |
| SCH-09 | **High** | CONFIRMED | `prisma/schema.prisma:1043-1044` (`onDelete: Cascade`) + `team/team.service.ts:771` (`businessUser.delete`) | The owner removes a stylist mid-month. Every `staff_commissions` row for that member is **deleted**, so the unpaid commission disappears from payroll. `commission.service.ts:98-99` expects removed members to remain "still owed the money". Future appointments silently become unassigned (`staff_id ON DELETE SET NULL`) and leave the staff overlap constraint. Shifts and leave are cascade-deleted. | Change the FK to `RESTRICT` (or `SET NULL` plus a name snapshot) in a forward migration, and make team removal a status change (`removed`) rather than a delete. Warn about future appointments. | Integration test: delete a member who has commission → rows survive, or the delete is blocked. |
| SCH-10 | Medium | CONFIRMED | `appointment.service.ts:56-64,505`; `order.service.ts:715-730` | After checkout, cancelling the order leaves `appointment.orderId` set. The appointment can never be checked out again, and nothing marks it as refunded. Conversely, a cancelled appointment cannot be checked out, but `in_progress → cancelled` after the work is done drops the revenue with no audit trail. | When an order linked to an appointment is cancelled, clear `appointment.orderId` (or set a `refunded` flag) in the same transaction. | Spec: cancel the linked order → appointment `orderId` is null and re-checkout succeeds. |
| SCH-11 | Medium | CONFIRMED | `appointment.service.ts:443-448` | `updateStatus` reads then writes with `where:{id}` only. Two concurrent transitions both pass validation. Example: in_progress → completed (then checkout runs) races in_progress → cancelled, and the last write wins, leaving a **cancelled appointment that has an order and commission** (cancelled also frees the slot). | `updateMany({ where: { id, restaurantId, status: existing.status } })` and 409 if count ≠ 1. | Spec: mock `updateMany` count 0 → ConflictException. |
| SCH-12 | Low | CONFIRMED | `commission/commission.service.ts:211-218`, `commission.calculator.ts:96-104` | A flat rate has no upper bound and no sanity check against the line amount (flat 5000 on a ₹500 service). The calculator also never caps a percentage. A value ≥ 1e8 overflows `DECIMAL(10,2)` inside the order transaction, which **fails the whole checkout** with a 500. | `@Max(99999999)` on the DTO, plus clamping commission to ≤ the line amount in the calculator (or flagging it). | Calculator spec: flat > amount → capped. Percentage 150 → rejected. |

### 3c. Double booking / edge cases

| ID | Sev | Status | Location | Failure scenario | One-line fix | Suggested test |
|---|---|---|---|---|---|---|
| SCH-03 | **High** | CONFIRMED | Snapshot written at `appointment.service.ts:305-311` (no `bufferBefore/AfterMinutes`), read at `:832-833` (`?? 0`) | A service has a 15-minute changeover buffer. **Every reschedule (drag-to-move)** recomputes the block as service-only, so the buffer disappears. The next booking can be placed in the cleanup time, and the exclusion constraint allows it because the stored block shrank. This affects both staff and room. | Persist `bufferBeforeMinutes`/`bufferAfterMinutes` in the snapshot. On reschedule, keep `startAt - blockStartAt` and `blockEndAt - endAt` from the existing row, or re-read them from the catalog. | Spec: create a service with 10/15 buffers → reschedule → `blockStartAt = start - 10m` and `blockEndAt = end + 15m`. |
| SCH-07 | **High** | CONFIRMED | `reservation/reservation.service.ts:56-91,104-138` | Two hosts book table T5 for 19:00 at the same moment. Both `findMany` calls see no conflict and both insert. There is no transaction, lock or constraint (contrast appointments). The same applies to `update` and `seat`. | Wrap the check and insert in a `$transaction` with `SELECT … FOR UPDATE` on the table row (or a serializable transaction), or add timestamptz columns plus an EXCLUDE constraint like appointments. | Integration test: two parallel creates → exactly one 201 and one 409. |
| SCH-13 | Medium | CONFIRMED | `appointment.service.ts:261-343` (create), `:345-413` (reschedule) | Availability enforces shift, leave, business hours, "not in the past", eligibility and DST, but **create and reschedule enforce none of these**. A booking can be made for a stylist on approved leave, on their day off, at 03:00 when the salon is closed, in the past, for a service they are not eligible to perform (`eligibleStaffIds`), or into a resource not in `eligibleResourceIds`. A drag in the week view can therefore land anywhere. | Run the chosen window through `generateSlots` (or an `isBookable` helper sharing its rules) and 400 when it is not offered, with an explicit `override: true` for MANAGER+. | Spec: book for a staff member on approved leave → 400. Book yesterday → 400. |
| SCH-14 | Medium | CONFIRMED | `schedule.service.ts:309-348` | Approving leave leaves that stylist's existing appointments in place, with no warning and no list returned. Customers turn up and the stylist is absent. | Have `approveLeaveRequest` return (or block on) the conflicting appointments in `[startDate,endDate]`. The UI then forces a reassign or cancel. | Spec: approve with an overlapping appointment → response lists it. |
| SCH-15 | Medium | CONFIRMED | `reservation.service.ts:477,534,564` (`new Date().toISOString().split('T')[0]`) | "Today" is the **UTC** date. For an IST outlet between 00:00 and 05:29, `syncTableStatus` and `getStats` use yesterday: tables are not marked reserved, the "today" count is wrong, and auto-seat (if it is ever wired) picks the wrong row. Reservation dates and times are naive strings with no outlet timezone anywhere. | Compute today with `formatDateOnlyInTz(new Date(), restaurant.timezone)`. | Spec with a fake clock at 2026-10-05T20:00Z and tz Asia/Kolkata → today = 2026-10-06. |
| SCH-16 | Medium | CONFIRMED | `appointment.service.ts:917-924` | `...(onlyStaffId ? {businessUserId: id} : {})` is followed by `...(eligible.length ? {businessUserId: {in: eligible}} : {})`. The second key overwrites the first, so when a service has an eligible list, the `staffId` filter is ignored and slots for **every** eligible stylist come back. The UI's "Priya's slots" picker shows other stylists' times. | Use `businessUserId: onlyStaffId ?? (eligible.length ? { in: eligible } : undefined)`. | Spec: service with eligible [a,b], query staffId=a → only a's slots. |
| SCH-17 | Medium | CONFIRMED | `reservation.service.ts:257` | `PATCH /reservations/:id {status}` accepts any status from any status (completed → pending, cancelled → seated). It does not stamp `seatedAt`/`cancelledAt` and does not sync the table. It is the only route to `no_show`. | Remove `status` from `UpdateReservationDto` and add `POST /:id/no-show` with a guard. | Spec: PATCH status on a completed reservation → 400. |
| SCH-18 | Low | SUSPECTED | `appointment.service.ts:855-891` | `windowFor` has no DST round-trip guard (only `availability.ts:331` has one). On a spring-forward day, booking 02:00–02:30 can compose both ends to 03:00, the CHECK fails (SQLSTATE 23514, not 23P01), and the user gets a 500. Only matters for DST zones. | Reuse `wallClockOccurs` and 400 on a non-existent wall-clock time. | Spec: tz America/New_York, 2027-03-14 02:00 → 400. |
| SCH-19 | Low | CONFIRMED | `appointment.service.ts:949`, `:603-611` | Overnight shifts (22:00–02:00) are discarded entirely by availability. `assertStaffInTenant` and `staffFor` do not check `BusinessUser.status`, so suspended staff with shifts are still offered and bookable. | Split overnight shifts across the two days, and add `status: 'active'` to both queries. | Spec |
| SCH-22 | Low | CONFIRMED | `reservation.service.ts:56-91`, DTO `^\d{2}:\d{2}$` | 1) A reservation at 23:00 + 90 min on D is never compared with 00:00 on D+1. 2) The regex accepts `25:99`. 3) `partySize` is not checked against `table.capacity`. 4) Past dates are accepted. | Use the strict `HH:mm` regex, check capacity, reject past dates in the outlet tz, and check D±1 for overlap. | Spec per case |
| SCH-23 | Low | CONFIRMED | `reservation.service.ts:381-406, 455-474` | Seating at a different table leaves the original table `reserved`. Deleting a confirmed reservation leaves its table `reserved` all day. | Call `syncTableStatus` for the old and new tables in seat, and in delete. | Spec |
| SCH-24 | Low | CONFIRMED | `reservation.controller.ts:160,186` | The `cancel` and `seat` bodies are untyped inline objects with no DTO. `{"tableId":{"not":"x"}}` becomes a Prisma filter: `findFirst` matches any tenant table, then `update` throws, giving a 500. `reason` can be any type. | Add a `SeatReservationDto {@IsString tableId?}` and a `CancelReservationDto {@IsString @MaxLength reason?}`. | e2e: object `tableId` → 400. |
| SCH-25 | Low | CONFIRMED | `waitlist.service.ts:23-50,271-282` | Concurrent adds read the same max position, producing duplicate positions until the next seat or cancel triggers a recompute. `notify` updates the DB and then calls `sendSms`. If SMS throws, the entry stays `notified` with no SMS sent, and a retry is refused ("Cannot notify … notified"). | Compute the position inside a transaction (or sort by `joinedAt` and derive the position). Send the SMS first, or allow re-notify. | Spec: two parallel adds → distinct positions. |
| SCH-26 | Low | CONFIRMED | `schedule.service.ts:123-148, 239-246, 408-416` | Bulk shifts accept an unbounded array (DoS, N×3 queries, non-atomic). Conflict detection counts `cancelled` shifts. The leave list's date filter matches on `startDate` only, so leave that started before the range but overlaps it is hidden. No DB overlap guard exists for shifts, so concurrent creates can overlap. `IsDateString` accepts an ISO string with an offset, and `new Date()` can then shift the date by a day. | `@ArrayMaxSize(200)`; `status: {not:'cancelled'}`; overlap filter `startDate ≤ end AND endDate ≥ start`; accept `YYYY-MM-DD` only. | Specs |
| SCH-27 | Low | CONFIRMED | `appointment.service.ts:174-198` | `list` has no maximum range and no pagination, so `from=2000-01-01&to=2100-01-01` returns every appointment. | Cap at 62 days. | Spec |

### 3d. Caching

| Endpoint | TTL | Key | Role-dependent? | Staleness risk | Finding |
|---|---|---|---|---|---|
| `GET /business/:id/reservations` | 10s | `http:` + originalUrl | No (no role or own-row logic, but see SCH-05) | After a create, cancel or seat, other hosts see the old list for up to 10s. **This cannot cause double booking**, because the conflict check reads the DB. The cache is never invalidated on writes. | **SCH-28 (Low, CONFIRMED)**: the response holds **decrypted phone and email** and is stored in the cache store (memory/Redis) in plaintext and sent with `Cache-Control: public` (`http-cache.interceptor.ts:60`), which permits shared or proxy caching. Fix: `private, no-store` for business-scoped data, or drop the TTL on PII endpoints. |
| `GET /business/:id/reservations/stats` | 15s | same | No | Counts lag by 15s, and "today" is UTC (SCH-15) | — |
| `GET …/appointments/availability` | none | — | — | No cache, so **no stale-availability double booking**. The EXCLUDE constraint is the backstop. | OK. Keep it uncached (add a comment or test). |
| All other endpoints in this domain | none | — | — | — | OK |

### 3e. Loops / incomplete flows / dead code

| ID | Sev | Status | Item |
|---|---|---|---|
| — | Info | CONFIRMED | **No loops found.** No socket handler triggers a server write. The frontend waitlist page assigns the pushed queue without refetching. Recurring appointments are not implemented (spec Phase 4 TODO), so there is no generator. Reschedule does not cascade to other bookings. |
| SCH-29 | Low | CONFIRMED | Dead code: `ReservationService.seatActiveReservation` (`:560`) is documented as "called by TableService" but has no callers. Reservations are never linked to a table session or order (no `reservationId` on Order). Waitlist seat assigns no table. |
| SCH-30 | Low | CONFIRMED | Missing exits: there is no shift update/cancel/delete endpoint (the `cancelled` filter is unreachable), no leave withdrawal, no automatic `no_show` or expiry for appointments, reservations or waitlist `notified`, no appointment edit of services or customer after create (add-ons at the chair cannot be charged through checkout), and no reminders. |
| SCH-31 | Low | CONFIRMED | PII hygiene: `WaitlistEntry.customerPhone` is plaintext (unlike Reservation). The public tracking endpoint returns staff `notes` (`waitlist.service.ts:242`). Reservation logs print `customerName` (`reservation.service.ts:151,586`). |

---

## 4. Test scenarios to run before launch

**Concurrency / double booking**
- [ ] Two parallel `POST /appointments` for the same stylist and slot → one 201, one 409 with the staff message. Repeat for the same resource with different stylists → 409 with the resource message.
- [ ] Back-to-back 10:00–11:00 and 11:00–12:00 → both 201 (half-open).
- [ ] Service with 15-minute buffers: book 10:00, reschedule to 10:30, then try to book a second appointment at the old buffer edge → must be **409** (fails today, SCH-03).
- [ ] Two parallel `POST /reservations` for the same table and time → exactly one succeeds (fails today, SCH-07).
- [ ] Two parallel `POST /appointments/:id/checkout` → one order, and the losing order does not exist.
- [ ] Parallel `PATCH status` completed vs cancelled from in_progress → one 409 (SCH-11).

**Booking rules**
- [ ] Book a stylist on approved leave, off shift, outside business hours, in the past, for an ineligible service → expect 400 (SCH-13).
- [ ] Availability with `staffId` on a service with `eligibleStaffIds` → only that stylist (SCH-16).
- [ ] DST zone, spring-forward 02:00 booking → 400, not 500 (SCH-18).
- [ ] Booking whose block crosses midnight → 400.
- [ ] Service with no duration → 400. Duration 1440 + buffer → crosses midnight → 400.
- [ ] Inactive resource passed explicitly → 400. A service needing a resource when none exist → 400 with the setup message.

**Money / commission**
- [ ] Checkout after a catalog price change → `priceChanges` populated and the order uses the current price.
- [ ] Checkout when a service was deleted from the catalog → 400.
- [ ] Checkout → cancel order → commission report shows 0 (fails today, SCH-08). The appointment can be re-checked out (SCH-10).
- [ ] Checkout with an order-level discount → commission basis = line total (documented). Confirm with the business owner.
- [ ] Remove a team member who has commission → the report still shows their earnings (fails today, SCH-09).
- [ ] STAFF reschedules a completed appointment to themselves → 400 (fails today, SCH-04).
- [ ] MANAGER PATCHes a menu item with `commissionValue: 500` → rejected (fails today, SCH-06).
- [ ] `PUT rate` percentage 101 → 400. Flat 1e9 → 400. Non-owner → 403.
- [ ] Foreign-tenant `services[].staffId` → no commission row.

**Authz / tenant**
- [ ] Anonymous socket.io client on `/waitlist` emits `join:business <id>` → must receive nothing (fails today, SCH-01).
- [ ] `POST /schedule/shifts` with another tenant's `businessUserId` → 400 (fails today, SCH-02).
- [ ] VIEWER `GET /reservations` → 403 (fails today, SCH-05).
- [ ] STAFF `GET /schedule/leave-requests` → own rows only. Franchise-fallback user → 400 on create and on the STAFF list. FRANCHISE_OWNER list → all rows.
- [ ] STAFF `GET /commissions` → 403. ACCOUNTANT → 200. MANAGER `PUT rate` → 403.
- [ ] Appointment create with another tenant's `staffId`, `resourceId` or `customerId` → 400 each.
- [ ] Removed member → 403 within one request after removal (SCH-20).

**Time / tz**
- [ ] Reservation stats and table sync at 00:30 IST → "today" = the IST date (fails today, SCH-15).
- [ ] Appointment list `from=to` (single day) in a UTC−5 outlet → includes 23:30 local bookings.

**Lifecycle**
- [ ] Reservation PATCH `status` completed → pending → rejected (SCH-17). Seat on a different table → the old table is no longer `reserved` (SCH-23).
- [ ] Waitlist notify with an SMS provider failure → the entry is retryable (SCH-25). Two parallel adds → distinct positions.
- [ ] Leave approval overlapping existing appointments → conflicts surfaced (SCH-14).

---

### Finding counts

| Severity | Count | IDs |
|---|---|---|
| Critical | 1 | SCH-01 |
| High | 5 | SCH-02, SCH-03, SCH-07, SCH-08, SCH-09 |
| Medium | 10 | SCH-04, SCH-05, SCH-06, SCH-10, SCH-11, SCH-13, SCH-14, SCH-15, SCH-16, SCH-17 |
| Low | 15 | SCH-12, SCH-18, SCH-19, SCH-20, SCH-21, SCH-22, SCH-23, SCH-24, SCH-25, SCH-26, SCH-27, SCH-28, SCH-29, SCH-30, SCH-31 |
