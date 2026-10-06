# Salon / Spa Vertical — Design Spec

**Date:** 2026-07-28
**Branch:** feat/customer-auth
**Status:** proposed — no code written yet
**Scope:** make salon/spa the first genuinely non-restaurant vertical, and in doing so
force the multi-business abstractions to actually carry weight.

---

## 1. Where we actually are

The repo presents itself as multi-business. Measured against the code, the generalization
is roughly three layers deep and then stops.

### Genuinely generic — reuse as-is

| Layer | Evidence |
|---|---|
| **RBAC resource names** | `roles.constants.ts:98-125` uses `operations:*`, `catalog:*`, `scheduling:*`, `staff:*`, `billing:*`. Not restaurant nouns. This is real and it works for any vertical. |
| **Feature gating** | `feature-registry.ts` + `FeatureAccessGuard` are live. Per-type `coreFeatures`/`availableFeatures`/`defaultExtras`/`freeExtraSlots` already enumerate salon, spa, gym, clinic. |
| **Staff rota** | `schedule.service.ts` is much more than clock-in: `ShiftTemplate`, `Shift` (date + start/end), `LeaveRequest` with approval, `getRoster`, `detectConflicts`, overtime. This is the availability substrate a booking system needs. |
| **Money path** | order → pricing → payment → invoice/tax is business-type-neutral. Nothing in it says "food". |
| **Tenant isolation** | `restaurantId` scoping + three global guards. Vertical-independent. |
| **Type column** | `Restaurant.type String @default("restaurant")` (`schema.prisma:18`). |

### Vapor — registry rows with nothing behind them

`appointments`, `services`, `memberships`, `classes` exist **only** as entries in
`FEATURE_REGISTRY`. There is:

- no backend module (`apps/api/src/modules/` has no `appointment/`, `service/`, `membership/`, `class/`)
- no Prisma model (`grep -E "^model (Appointment|Service|Membership|Class)"` → empty)
- no frontend route (`(protected)/[business]/[slug]/` has no `appointments/`, `services/`)

`grep -ril appointment apps/api/src` returns four files, all of them config or label tables.

And those four slugs are the **`defaultExtras`** for exactly the verticals that need them —
`feature-registry.ts:344` (salon), `:360` (spa), `:376` (gym), `:391` (clinic). So the
system auto-enables them on signup.

### P0 — salon/gym/clinic/spa businesses are unreachable today

This is a live bug, not a roadmap gap.

1. Onboarding offers Salon/Spa, Gym/Fitness, Retail, Clinic
   (`business-essentials-step.svelte:52-59`).
2. The business is created with `type: 'salon'`.
3. Every link to it is built as `/${business.type}/${business.slug}/dashboard`
   (`dashboard/+page.svelte:95`, `dashboard/businesses/+page.svelte:183,323`).
4. `[business]/[slug]/+layout.server.ts:41-43` does
   `if (!VALID_BUSINESS_TYPES.includes(business)) redirect(307, '/')`.
5. `VALID_BUSINESS_TYPES` is `['restaurant', 'cafe', 'bar', 'retail']`
   (`frontend/src/lib/types/business.ts:10`). **`salon`, `spa`, `gym`, `clinic` are absent.**

A salon owner completes signup and then gets bounced to `/` from every page of their own
business. Not a broken sidebar link — the whole tenant is inaccessible.

### Four divergent business-type enumerations

| Source | Contents |
|---|---|
| `business-types.config.ts:1-11` | restaurant, cafe, bar, salon, spa, gym, retail, clinic, **other** |
| `feature-registry.ts:277-421` | restaurant, cafe, bar, salon, spa, gym, clinic, **food_truck**, retail |
| `business-adapter.ts:7-8` | restaurant, salon, gym, cafe, **hotel**, clinic, spa |
| `frontend/lib/types/business.ts:10` | restaurant, cafe, bar, retail |

`food_truck` is registry-only (and `business-types.config.ts` spells the same idea
`food-truck` as a *restaurant subtype*). `hotel` is adapter-only. `other` is config-only.
`Restaurant.type` is an unvalidated free-text `String`, so nothing at the DB or API layer
stops a fifth spelling.

### `business-adapter.ts` is mostly dead code

CLAUDE.md describes it as the multi-business generalization mechanism. In practice
`mapBusinessResource`, `canPerformBusinessOperation`, and `getBusinessOperations` are
exported from `lib/auth/index.ts` and **never called**. The only live consumer is
`getResourceLabel` at `team.service.ts:1117`, for permission labels on the team screen.
The real generalization is the generic permission names in `roles.constants.ts`; the
adapter is a label lookup wearing an architecture's clothes.

---

## 2. Why salon/spa first

- **Cheapest real vertical.** Services are ~20–80 rows, so the `menu_items.categories Json`
  blob is *not* a blocker — unlike retail, which `POS-VERTICAL-GAP-AUDIT.md` shows is gated
  on breaking that blob into a relational catalog.
- **Highest reuse.** Appointments reuse the order lifecycle and the whole money path;
  services reuse the menu shape (`MenuItem.preparationTime` is already service duration,
  `modifiers.sizes` is already short-hair/long-hair pricing); staff availability reuses
  `Shift` + `LeaveRequest` + `detectConflicts`.
- **Unblocks clinic for free.** Clinic's `defaultExtras` are the same two slugs. Once
  appointments+services are real, clinic is a labels-and-compliance delta, not a build.
- **It's the honest test.** A second real vertical is what proves the abstractions. Today
  nothing has ever forced them.

Deliberately **not** first: retail (needs the catalog migration), gym (needs recurring
member billing, distinct from the SaaS `subscription` module), clinic (medical-PII
regulatory weight).

---

## 3. Design principles

1. **Appointments are a scheduling layer over `Order`, not a parallel money path.**
   An appointment is how a sale is *booked*; the sale itself stays `Order` → `Payment` →
   invoice. This is non-negotiable — forking the money path would double the surface that
   tax, loyalty, refunds, analytics, and GST reporting have to cover.
2. **Services are catalog rows, reusing the menu module.** Do not build a second catalog.
   Extend `MenuItem` with service fields and relabel; `feature-registry.ts:67` already
   proves relabeling is the pattern.
3. **Real timestamps, not the `Reservation` precedent.** `Reservation.reservationDate` and
   `.reservationTime` are `String` (`schema.prisma:814-815`). That cannot answer "does this
   overlap an existing booking?" in SQL. Appointments use `startAt`/`endAt DateTime` with a
   range index.
4. **Double-booking is prevented in the database, not in application code.** A read-then-write
   overlap check races under concurrent booking (POS + customer-facing widget + staff app).
5. **Customer PII stays on the encrypted path.** Appointments link to `Customer`
   (per-restaurant, AES-256-GCM + blind index), never to a new plaintext table.
6. **Every phase ships behind the existing feature flags.** `appointments` and `services`
   are already registered, already FREE-tier, already in salon/spa/clinic
   `availableFeatures`. No registry changes needed — just implementations behind them.

---

## 4. Phased plan

### Phase 0 — Unblock and unify — **DONE (2026-07-28)**

Shipped. Canonical list is now the ten types in `business-types.config.ts`:
restaurant, cafe, bar, food_truck, salon, spa, gym, retail, clinic, other.

- `food_truck` promoted from dead registry config to a real type; the duplicate
  `food-truck` restaurant subtype removed from both repos.
- `spa` split out in the signup picker (it was a valid backend type nobody could create).
- Added the missing `spa` entry to `BUSINESS_TYPE_CONFIG` and the missing `other` entry to
  `BUSINESS_TYPE_CONFIGS`; removed the unreachable `hotel` from the adapter.
- Deleted `mapBusinessResource`, `canPerformBusinessOperation`, `getBusinessOperations` —
  never called. `business-adapter.ts` is now just `RESOURCE_LABELS` + `getResourceLabel`,
  covering all ten types (`bar` and `retail` had been falling back to raw resource names).
- Dropped the second `BusinessType` union in `lib/auth`; the frontend's two unions collapsed
  into one derived from `VALID_BUSINESS_TYPES`.
- Guards: `apps/api/.../business-types.spec.ts` asserts the three backend lists agree;
  `frontend/scripts/check-business-types.mjs` (wired into `npm run lint`) diffs the frontend
  copy against the backend across the repo boundary.

Original plan follows, for the record.

---

The P0 fix plus the enum cleanup. Ships independently and is worth shipping on its own.

- Make `VALID_BUSINESS_TYPES` derive from one source instead of a hand-typed array, and
  include every type onboarding can produce. Frontend `lib/types/business.ts` and backend
  `business-types.config.ts` must not be able to drift.
- Decide the canonical set. Proposal: **restaurant, cafe, bar, food_truck, salon, spa, gym,
  retail, clinic, other**. Resolve the spelling collisions:
  - `food_truck` vs `food-truck` — pick one (recommend `food_truck`, matching the registry
    key that already has a config) and drop the duplicate restaurant subtype.
  - `hotel` — adapter-only, zero implementation. Remove it, or add it everywhere. Recommend
    remove; add back when someone asks.
  - `other` — must exist in `BUSINESS_TYPE_CONFIGS` too, or it silently falls to
    `DEFAULT_CONFIG` (`feature-registry.ts:439`), which is fine but should be explicit.
- Validate `Restaurant.type` on write against the canonical list.
- Add `BUSINESS_TYPE_CONFIG` entries in the frontend for every canonical type — the
  layout reads `config` and passes it down.
- Delete `mapBusinessResource`, `canPerformBusinessOperation`, `getBusinessOperations` and
  their `lib/auth/index.ts` exports. Keep `getResourceLabel`, extend it to cover `bar`,
  `retail`, `food_truck`, `other`. Correct the CLAUDE.md paragraph that overstates it.
- **Guard against regression:** a spec that asserts every type in the canonical list appears
  in all four places, mirroring `feature-registry.spec.ts` — which exists precisely because
  `ai-assistant` once shipped unreachable the same way.

**Verification:** create a salon via onboarding, land on its dashboard. That is the whole
acceptance test and it fails today.

### Phase 1 — Services catalog — **DONE (2026-07-28)**

Shipped as `ocopus-labs/backend#33` and `ocopus-labs/frontend#18`, both merged to `dev`.

- `MenuItem` and both create/update DTOs carry `durationMinutes`, `bufferBeforeMinutes`,
  `bufferAfterMinutes`, `eligibleStaffIds`. `requiresResource` was **not** added — it has no
  consumer until Phase 4 builds resources, and an unread field invites drift.
- The salon template's 16 services got real durations, so a seeded salon has a schedulable
  catalog on day one rather than one needing a duration typed into every row before Phase 2
  can offer a slot.
- `/services` 307s into the shared `/menu` implementation; `$lib/utils/catalog.ts` supplies
  the per-vertical vocabulary (Menu / Services / Catalog). One implementation, three names.
- The catalog's feature gate became business-type-aware. A flat prefix→slug map cannot say
  "gated on `menu` here, `services` there", and gating a salon's catalog on `menu` would have
  307'd the owner to `?feature_disabled=menu` — a feature their vertical cannot enable, so
  the banner offered no way out.
- Found and fixed the same drift class one layer down: the per-type starter categories were
  inline in `menu.service.ts` with a `hotel` key for an uncreatable type and no `food_truck`
  or `other`. Missing was silent — the fallback seeded those verticals with Appetizers and
  Main Course. Now `config/default-categories.ts` + a 15-test spec.
- Verified: backend `tsc` clean, **999 tests / 72 suites** (up from 984); frontend `check` at
  21 errors, identical to baseline.

Original plan follows, for the record.

---

Reuse the menu module rather than building a second catalog.

- Extend the `MenuItem` interface (`menu/interfaces/menu.interface.ts`) with service fields:
  - `durationMinutes` — booking length. Distinct from `preparationTime`; keep both, since
    a service can have buffer/turnaround separate from chair time.
  - `bufferBeforeMinutes` / `bufferAfterMinutes` — cleanup/setup, excluded from the price
    but included in the occupied slot.
  - `eligibleStaffIds: string[]` — which staff can perform it. Empty = anyone.
  - `requiresResource?: string` — chair/room/equipment, for Phase 4.
- Seed data: add a `salon` and `spa` branch to `getTemplatesForBusinessType`
  (`menu-templates.ts:1519`) and to the `categoryMap` in `menu.service.ts:1341` — spa already
  has categories there, salon does not. Salon: Hair, Colour, Nails, Skin, Packages, Products.
- Frontend route `(protected)/[business]/[slug]/services/` — a thin relabeled view over the
  menu API, not a fork of it. Add `'/services': 'services'` to `ROUTE_FEATURE_MAP`.
- Kitchen-shaped fields (`isVegetarian`, `spiceLevels`, `requiresKitchen`, `foodCost`) are
  hidden by business type in the UI. They stay in the model — this phase does not touch the
  JSON blob's shape.

**Why not a `Service` model:** it would duplicate pricing, tax codes, modifiers, availability,
and inventory linkage, and it would need its own path through order creation. The cost of the
extra fields on `MenuItem` is far lower than a second catalog the money path has to learn.

### Phase 2 — Appointments core *(~2–2.5 weeks)* — **DONE (2026-08-03)**

All five commits shipped, plus a sixth on the backend. What landed:

1. `wallClockStringToUtc` / `wallClockMinutesToUtc` / `businessHoursWindowsFor` /
   `@IsTimeZone()` wired into the business DTOs.
2. `Appointment` model, `btree_gist`, and the `EXCLUDE USING gist` overlap constraint —
   verified against the live database across 14 cases (back-to-back allowed, buffer-only
   overlap rejected, `cancelled`/`no_show` free the slot, zero-length and reversed windows
   rejected by CHECK).
3. Pure `availability.ts` with the DST tests, which found a real bug: on a spring-forward
   day the non-existent 02:00 wall clock composes to the 03:00 instant, yielding a
   duplicate slot and a zero-length booking that violates the CHECK constraint — a 500 at
   booking time. Fixed with a round-trip guard on the start side only.
4. Service, controller and DTOs. `staffId`/`customerId` are checked against the tenant
   because the FK cannot: `appointments.staff_id` references `business_users(id)` with no
   tenant component, and the live database accepts a cross-tenant assignment.
5. Backend: `list`/`get` join the customer, name only.
6. Frontend: the day diary, booking dialog, status actions, reschedule, nav entries.

**Two corrections to what this section said before it was built:**

- The exclusion violation surfaces as a **`PrismaClientUnknownRequestError`** with `code`
  and `meta` both `undefined` — not a `PrismaClientKnownRequestError`. There is no code to
  match on at all; SQLSTATE `23P01` and the constraint name exist only inside the message
  text, wrapped in a `ConnectorError(...)` string. String matching is the only signal
  available. Probed against the live database after a test passed against a shape that
  never occurs.
- `tstzrange(start_at, end_at)` does not compile against Prisma's default `TIMESTAMP(3)`;
  the columns must be `@db.Timestamptz(3)`, which is what shipped.

**Not yet done:** both migrations are authored and applied locally only. The overlap
migration is the first in this repo's history to need `CREATE EXTENSION` privilege on the
deploy role — `entrypoint.sh` retries 30× and then exits 1, so a role without it fails the
deploy loudly rather than silently skipping the constraint.

**Unblocked (2026-08-04).** Three further commits made the diary actually bookable, and two
of the three were found by running the chain against the dev database rather than against
fixtures:

7. `BusinessAccessGuard` selected only `role` and `permissions`, so `req.businessUser.id`
   was `undefined` everywhere. Filing leave always 400'd, and the STAFF branch of the
   leave-request list silently dropped its own-rows-only filter — every staff member could
   read the whole business's leave history, reasons included. Both handlers now fail closed
   when there is genuinely no membership row (the franchise-owner case).
8. The frontend schedule client was rewritten against the real contract. `userId` →
   `businessUserId` was the blocking part; retyping also surfaced that `ShiftTemplate` has
   no `isActive` column (the template list filtered on it, hiding every template),
   `LeaveRequest` has `approvedBy`/`approvedAt` rather than a `reviewer` relation that does
   not exist, and `getOvertimeReport` is wrapped in `{ report }`. Roster rows now come from
   the active team, so a week nobody has been rostered for is still clickable.
9. **`generateSlots` returned nothing for an outlet with no configured opening hours.**
   `settings.businessHours` is optional and onboarding never asks for it, so that is the
   state every business is in on day one — the intersection with an empty window list was
   empty on every date, forever. Fail-closed was right for "configured and shut on this
   day" and wrong for "said nothing at all"; `hasBusinessHours()` now separates the two.
   Malformed-but-present still counts as configured.

Verified end to end against the live dev database inside a rolled-back transaction: a shift
written with a `BusinessUser.id` is accepted, the same row written with a user-account id is
refused by the FK (so the old payload could never have worked), `staffFor`'s query finds it,
and the engine produces 15 bookable slots.

**Week view and drag-to-move (2026-08-04).** The other half of item 6's "day/week calendar",
built on `DevRohit06/big-calendar-svelte` (MIT) — its drag geometry and Pragmatic
drag-and-drop layer, not the calendar itself.

*Why not vendor it.* Its helpers compose times with `startOfDay` and `set(day, { hours })`
from date-fns, which read the **browser's** zone. This diary is built the other way round —
every time is the outlet's, so a manager in Dubai sees a Kolkata salon's own clock — and
reusing them would have reintroduced exactly the bug class the DST tests above exist to
catch. It turns out not to be needed: a drag yields a date key and a wall-clock minute,
which is precisely what `PATCH /appointments/:id/reschedule` already takes, because the
server composes the instant. No instant is ever built on the client, so there is nothing
for a timezone to be wrong about. What was taken is the part that never had a date in it —
`minutesFromOffset`, slot snapping, and the draggable/drop-target attachments.

*One grid, two meanings.* A column carries a date and a staff id, and that is the only
difference between the views: in the day view a column is a stylist and dragging across
reassigns the work; in the week view a column is a date and the same drag moves the booking
to another day. One drop handler, no branch. The Unassigned column is deliberately not a
drop target — `reschedule` reads an omitted `staffId` as "keep" and the API has no way to
express clearing one, so a drop there would silently do nothing.

*The drop target is the column, not the slot.* The original registers every quarter-hour
separately — 40 targets a column, 280 across a week. Here the minute comes from the pointer
offset, which the original already needed for its create-drag. Same snapping, and the
indicator still lands on the exact minute.

*No optimistic move.* Two exclusion constraints can 409 a drop, so the block dims where it
is and the reload afterwards is what moves it. That reload runs on failure too, which is
what puts a refused booking back.

*Not built: resize.* Dragging an edge means "this took 90 minutes, not 60", and duration
here comes from the services booked rather than from the block — so it needs a backend
field, not a handle.

Original design notes follow.

---

**DESIGN RESOLVED (2026-07-29)**

Seven read-only surveys of the surrounding subsystems settled the open questions below.
Where this section and the original plan (kept after it) disagree, this section wins.

**What already exists and must be used, not rebuilt:**

- `zonedWallClockToUtc(y, m, d, tz, h, min, s)` — `src/lib/common/utils/date.util.ts:140`.
  Zero-dependency, Intl-based, and already correct across both DST failure modes (it
  resolves twice and verifies by reading back, taking the earlier instant on an ambiguous
  fall-back hour and snapping forward through a spring-forward gap). 23 tests, including
  `America/Santiago` and `America/Havana`, which transition *at midnight*.
  **Do not add date-fns / luxon / dayjs.** The backend has no date library at all, by
  choice; a second one would fork the definition of a business day.
- Half-open ranges `[start, end)` everywhere, per `InstantRange` (`date.util.ts:31`). Range
  queries use `lt` on the end bound. `lte` double-counts an appointment starting exactly on
  a day boundary.
- `parseDateOnlyInTz(dateStr, tz)` (`date.util.ts:347`) is how a `?date=YYYY-MM-DD` param
  becomes a day window. Never `new Date(str)` — the frontend sends browser-local date
  strings in 43 places and will keep doing so.

**Resolved decisions:**

1. **`start_at` / `end_at` are `TIMESTAMPTZ`**, mapped `@db.Timestamptz(3)`, diverging
   deliberately from every other `DateTime` in the schema (Prisma emits `TIMESTAMP(3)`,
   i.e. *without* time zone). The spec's original `tstzrange(...)` does not compile against
   a plain Prisma column — that mismatch is why. The alternative, `tsrange` over
   UTC-by-convention columns, is correct only while every session's `TimeZone` setting
   agrees; the exclusion constraint is evaluated *by the database*, so the database must
   know what the values mean. Two columns, confined, documented.
2. **A booking may not cross outlet-local midnight** in this phase. `durationMinutes` (≤1440)
   plus two buffers (≤480 each) admits a 32-hour appointment, which every downstream
   assumption — business hours, shifts, the day calendar — would have to handle. Reject at
   the DTO with a clear message; revisit if a spa asks.
3. **Slots step in wall-clock minutes, re-resolved through `zonedWallClockToUtc` each step**,
   not by adding milliseconds. A booking grid is a local-time artefact: the salon means
   10:00, 10:15, 10:30 as *they* experience them. The consequence is that a spring-forward
   day genuinely has one hour less capacity, which is true, and the tests assert the count.
4. **Slot granularity is a request parameter** (default 15, restricted to 5/10/15/20/30/60),
   not a constant. Salons differ and it costs nothing to accept.
5. **Two migrations, not one.** `…_add_appointments` (extension + table + indexes + FKs) and
   `…_add_appointment_overlap_constraint` (the `EXCLUDE`). This repo has no
   down-migrations — corrections ship as new forward migrations — so the constraint most
   likely to need revising is isolated where it can be dropped and re-added alone.
6. **`completed` still blocks the slot.** The constraint exempts only `cancelled` and
   `no_show`. A finished appointment still consumed that chair; an overlap with one is a
   data error, not history.

**New shared helpers (both belong in `src/lib/common/utils/`, not in the module):**

- `wallClockStringToUtc(day, 'HH:mm', tz)` — validates against the same regex the shift DTOs
  use (`/^([01]\d|2[0-3]):[0-5]\d$/`) and delegates to `zonedWallClockToUtc`. There are
  currently **three** hand-rolled `HH:mm` parsers in the repo (`account.util.ts:228`,
  `schedule.service.ts:508`, inline at `reservation.service.ts:73`), one of which returns
  `NaN` silently. This is the "one helper, not each call site" mitigation the risk register
  asks for, and it did not exist.
- `businessHoursWindowsFor(hours, tz, date)` — returns explicit `[startUtc, endUtc)` windows,
  empty when unconfigured. Extracted from `isOpenNow` (`modules/account/account.util.ts:289`),
  whose **fail-open default is right for a dashboard badge and dangerous for bookings**.
  Keep its crossing-midnight handling and its defensive parsing; drop the default-to-open.
  Day keys are capitalised English weekday names and must be compared case-insensitively —
  the repo already contains both `Monday` and `monday` fixtures.

**Gotchas the surveys found, each of which is a silent wrong answer:**

- `Shift.date` is `@db.Date`, which Prisma returns as **UTC midnight**. Feed
  `getUTCFullYear/Month/Date` into the composer. Passing it through `formatDateOnlyInTz`
  shifts it a day west for any negative-offset outlet.
- `ScheduleService.timesOverlap` (`schedule.service.ts:502`) compares naked minutes-of-day
  and returns *no conflict* for any window crossing midnight, so a 22:00–02:00 shift
  contains nothing and conflicts with nothing. **Do not reuse `detectConflicts`.** Write
  appointment-native overlap on real instants.
- `isValidTimeZone` (`date.util.ts:74`) exists and is never called. `Restaurant.timezone`
  accepts any 50-character string and fails at *read* time inside `Intl` — which, once
  bookings depend on it, is a 500 in the booking flow rather than a wrong dashboard number.
  Wire it into the business DTOs as part of this phase.
- The slot maths goes in a **pure, Prisma-free `availability.ts`** that imports `date.util`
  *directly*, not through the `src/lib/common` barrel — the barrel re-exports ESM-only
  Better Auth decorators that ts-jest cannot load (`account.util.ts:6-9` documents this).
  This is what makes the mandatory DST tests cheap enough to actually write.
- `durationMinutes` is optional and lives in the `menu_items` JSON blob, so it cannot be
  joined on and a service without one is representable. Reject that at booking time with a
  clear error rather than defaulting to zero and generating infinite empty slots.

**Customer linkage:** `Appointment.customerId` → `Customer` (the encrypted path), mirroring
`Order`. **No FK to `EndCustomer`** — reach the global identity via `Customer.endCustomerId`.
No customer name, phone or email anywhere on the appointment row, `notes` included; the
`Order.customerInfo` / `Reservation.customerName` plaintext snapshots are the P0 precedent
being avoided, not copied. A spec asserts the persisted `services` JSON contains no customer
keys, so "just add the phone for the reminder SMS" fails a test rather than a review.

**Conflict handling:** the application pre-checks to return a friendly message; the
constraint is what makes it correct under concurrency. The violation is **SQLSTATE 23P01**,
*not* Prisma's `P2002` — the `e.code === 'P2002'` idiom used elsewhere will not catch it, and
there is no existing exclusion constraint in the repo to copy from. `isOverlapConflict()`
needs its own unit test.

**Cross-tenant writes:** `staffId` and `customerId` arrive in the request body and must be
verified against `restaurantId` before use. The schedule module validates `templateId` and
not `businessUserId`, which is a live cross-tenant write path — do not inherit it.

**Commit plan** (each independently reviewable and green):

1. `wallClockStringToUtc` + `businessHoursWindowsFor` + `isValidTimeZone` wired into the
   business DTOs. Pure utilities, full DST tests. No appointments yet.
2. Schema + both migrations + generated types. No endpoints.
3. `availability.ts` (pure) + its DST / non-IST / midnight-transition tests.
4. Service + controller + DTOs + tenant-scoping and conflict-mapping tests.
5. Frontend: route, day calendar, booking dialog, nav entry.

**Known blockers found outside this phase' scope,** listed because Phase 2 sits next to them:
the schedule module is broken end to end (`req.businessUser` carries no `id`, so
`POST leave-requests` always 400s; the frontend client sends `userId` where the DTO requires
`businessUserId`, so no shift can be created from the UI at all), and there is no calendar or
timeline component anywhere in the frontend to reuse — the staff roster is an inline
`<table>` whitelisted out of the design-token guardrail.

*Confirmed while building commit 5, and worse than first described.* The schedule drift is
not one field name: `getRoster` returns a bare array of
`{ businessUserId, businessUser, days }`, while the frontend client declares
`{ roster: [{ userId, user, shifts }], startDate, endDate }` — a different envelope, a
different key and a different nesting. The id is the substantive part: `Shift.businessUserId`
and `Appointment.staffId` are both `BusinessUser.id`, and the schedule page carries
`user.id` throughout (`teamMembers.find((m) => m.userId === shiftUserId)`), so renaming the
field alone would write the wrong id and availability would still never match. The day view
built here already keys its columns on `BusinessUser.id`, which is the correct side.

**Fixed 2026-08-04** in commits 7–9 above, along with a third blocker neither survey caught:
availability returned nothing for any outlet that had never configured opening hours, which
is every outlet on day one.

Original plan follows, for the record.

---

The one genuinely new module. `apps/api/src/modules/appointment/` per the standard layout.

**New model:**

```
model Appointment {
  id              String    @id @default(uuid())
  restaurantId    String    @map("restaurant_id")
  appointmentNumber String  @unique @map("appointment_number")
  customerId      String?   @map("customer_id")      // → Customer (encrypted path)
  staffId         String?   @map("staff_id")         // → BusinessUser
  orderId         String?   @unique @map("order_id") // set at checkout, Phase 3
  startAt         DateTime  @map("start_at")
  endAt           DateTime  @map("end_at")
  status          String    @default("scheduled")
  // scheduled | confirmed | checked_in | in_progress | completed | cancelled | no_show
  services        Json      // [{ menuItemId, name, price, durationMinutes, staffId? }]
  notes           String?   @db.Text
  source          String    @default("pos")  // pos | online | phone | walk_in
  ...cancellation/confirmation timestamps, audit trail
}
```

Indexes: `[restaurantId, startAt]`, `[restaurantId, status]`, `[restaurantId, staffId, startAt]`,
`[customerId]`.

**Double-booking prevention — in the DB.** Since migrations here are hand-authored SQL
anyway (dev-DB drift protocol), add a real exclusion constraint:

```sql
CREATE EXTENSION IF NOT EXISTS btree_gist;
ALTER TABLE appointments ADD CONSTRAINT appointments_no_staff_overlap
  EXCLUDE USING gist (
    restaurant_id WITH =,
    staff_id WITH =,
    tstzrange(start_at, end_at) WITH &&
  ) WHERE (status NOT IN ('cancelled', 'no_show') AND staff_id IS NOT NULL);
```

Application code still checks first to return a friendly conflict, but the constraint is what
makes it correct under concurrency. Catch the Postgres exclusion violation and surface it as a
`ConflictException`.

**Availability engine** — the piece with real logic. Given a date, a service (hence duration
+ buffers), and optionally a staff member, return bookable slots by intersecting:

1. business opening hours (`Restaurant.settings`)
2. staff `Shift` rows for that date (`Shift.date` + `startTime`/`endTime` strings — note
   these are strings and must be composed against the outlet timezone, not the server's)
3. approved `LeaveRequest` rows overlapping the date
4. existing non-cancelled `Appointment` rows for that staff member
5. the service's `eligibleStaffIds`

`schedule.service.ts:210 detectConflicts` already exists for shift-vs-shift; check whether it
generalizes before writing a second conflict checker.

**Timezone is a live hazard.** `Restaurant.timezone` exists and is authoritative
(`schema.prisma:34`), and `docs/` records that dashboards still get this wrong. Slot
generation is exactly where a UTC/local mix-up produces bookings an hour off. Store
`startAt`/`endAt` as UTC `DateTime`, compute slots in the outlet timezone, and unit-test
across a DST boundary and a non-IST outlet.

**Endpoints** (`@RequireBusinessFeature('appointments')`, `operations:*` permissions):
list/calendar by date range, availability query, create, reschedule, cancel, status
transitions, per-staff day view.

**Frontend:** `(protected)/[business]/[slug]/appointments/` — day/week calendar, booking
dialog (customer → service → staff → slot), status actions. Add
`'/appointments': 'appointments'` to `ROUTE_FEATURE_MAP`. shadcn primitives and semantic
tokens only; `Shimmer` for the calendar's loading state.

### Phase 3 — Appointment → checkout *(~1 week)* — **DONE (2026-08-04)**

Where the vertical becomes a business rather than a calendar. **This is money-path work:
mandatory unit tests, server-side reprice, side-effects inside the order transaction.**

- "Check out" on a completed appointment creates an `Order` from its services and links it
  back via `Appointment.orderId`.
- Prices are re-read from the catalog server-side at checkout. Never trust the price snapshot
  stored in `Appointment.services` — that snapshot is for display and dispute history only.
- Then the existing flow carries it: payment, split payment, tax, invoice numbering, loyalty
  accrual, analytics. Nothing new.
- `orderChannel`/`orderSource` gain an appointment value so analytics can separate booked
  revenue from walk-in.
- Deposits / prepaid bookings: **defer.** It's a partial-payment-before-fulfilment flow with
  its own refund semantics. Note it, don't build it.

**What shipped.** `POST /appointments/:id/checkout`, taking no body — every input is either
the appointment or the catalog, both read server-side. `AppointmentService.checkout` is
deliberately short: it contributes *which* services and *for whom*, and `OrderService` does
the money. It reuses `createOrder` rather than assembling an order itself, which is what
keeps tax, currency stamping, the order-limit check, the `OrderItem` dual-write, the audit
row and the outbox event from forking a third time — `customer-order` and `online-order`
already build orders inline, and that is the shape this was not going to add to.

**The concurrency answer, verified against the live database rather than assumed.**
`CreateOrderOptions.appointmentId` claims the appointment *inside the order transaction*,
as a conditional `updateMany` on `orderId: null`, written last. Two tills checking the same
appointment out at once: the second blocks on the row lock, then matches no rows, throws,
and takes its own half-written order down with it. A post-commit link would instead leave an
orphan order with real money on it. Seven probes against the dev DB confirm each step,
including that the second transaction genuinely blocks and that the losing order never
exists.

**Two decisions worth writing down:**

- **Availability is lifted at checkout, prices are not** (`allowUnavailableItems`). An
  unavailable service means "nobody may book this now" — a treatment withdrawn because the
  stylist who performed it has left. It cannot also mean "never invoice the appointment
  where it was performed yesterday". A tampered price is still refused, and a service
  *deleted* from the catalog still blocks: there is no price to re-read, and falling back to
  the snapshot is the exact thing this path exists to prevent.
- **Price drift is surfaced, not swallowed.** Where the catalog has moved since booking, the
  response carries `priceChanges` and the dialog holds open showing quoted → charged. The
  front desk should not learn about it from the customer's reaction.

**Known wart, deliberately left:** the order is written with `orderType: 'dine_in'`, the
only on-premises bucket the schema has, so a salon's order list and receipt read "Dine In".
`orderSource`/`orderChannel` are what analytics splits on, per the bullet above; the label
belongs in the frontend's `catalogVocabulary` alongside Menu→Services, not in a fifth
`OrderType` value rippling through fifteen display sites.

**Not built, as planned:** deposits and prepaid bookings. Also not built: per-line staff
attribution on the order. It is not needed — Phase 4 commission joins order → appointment →
`staffId`, which the `orderId` link already makes possible.

### Phase 4 — Salon operational depth *(~2 weeks)* — **commission DONE (2026-08-04)**

Only after 0–3 are shipped and a real salon is using them.

- **Staff commission** — the single most-requested salon feature and the most common reason
  a salon rejects a generic POS. Percentage or flat, per service or per staff member,
  computed at checkout, reported per pay period. Money path: tests mandatory.

  **Shipped.** Rates default per member with a per-service override; precedence runs
  service > staff, and a service rate of **0** is a real override (`!= null`, not
  truthiness) meaning "this row earns nothing". The arithmetic is a pure function
  (`commission.calculator.ts`) called from inside the order transaction, so a rolled-back
  order leaves no payout behind.

  *History is frozen deliberately.* Every input — basis, rate type, rate value, which rule
  won — is a column rather than a join. Reading the rate live from `business_users` would
  mean renegotiating a stylist's split silently restates every period they have ever
  worked, which is the payout equivalent of converting last quarter's revenue at today's
  FX rate.

  *Two things to know.* Commission is computed on the **line total, before any order-level
  discount** — apportioning a whole-bill discount is a policy question (stylist's
  commission or salon's margin?) that salons disagree on, so no guess is made and
  `basis_amount` is stored on every row. A salon that discounts heavily is therefore
  over-paying against net revenue until that is settled. And it attaches to **appointment
  checkout only**, where the performer is unambiguous; a walk-in POS order names nobody, so
  `CreateOrderOptions.performedBy` is the seam a per-line staff picker would use.

  *Same tenant hole as the diary.* `staff_commissions.business_user_id` references
  `business_users(id)` with no tenant component, so a foreign staff id is **dropped**, not
  merely left rateless — otherwise a per-service rate would still fire and attribute the
  earning to it. Rates are served from the payroll-gated report and deliberately not from
  the team-member response, which every role including STAFF can read.
- **Resources** — chairs, rooms, equipment. A second exclusion constraint on `resourceId`,
  same shape as the staff one.

  **Shipped (2026-08-04).** One `Resource` table for all three kinds — the constraint is
  "this thing can only be in one place at a time", which is the same sentence for a chair,
  a room and a laser. Deliberately a *second* EXCLUDE rather than a wider one: a booking may
  have a stylist and no room, or a room and no stylist, and folding both columns into one
  would make each exempt the other's NULL and protect neither. Verified against the live
  database, including that the two fire independently.

  *`requiresResource` is explicit, not inferred.* `eligibleStaffIds` uses empty-means-any,
  which is right there because somebody always performs the service. A consultation may need
  no room, so the same convention here would mean the day a salon adds its first treatment
  room, every service in the catalog silently starts consuming it.

  *A filter that had to go.* `busyBlocks` carried `staffId: { not: null }`. An unstaffed
  booking still holds its room, and keeping it would have offered that room to somebody
  else.

  *Third instance of the same tenant hole.* `appointments.resource_id` references
  `resources(id)` with no tenant component — like `staff_id` and
  `staff_commissions.business_user_id`. Unchecked, one salon's booking would hold another
  salon's room against its real owner's diary, because the constraint keys on
  `(restaurant_id, resource_id, …)`.

  *Still to do:* per-resource columns in the diary — a room-by-room day, the view a salon
  with three treatment rooms actually wants. Both halves of the seam now exist: `list`
  accepts a `resourceId` filter, `reschedule` already takes a `resourceId`, and since the
  week view the grid column carries its own meaning rather than assuming a stylist. It is a
  third column kind, not a third grid.
- **Customer service history** on the customer record — past appointments, formulas
  (colour mixes), preferences, allergies. Reads from the encrypted `Customer` path.
- **Recurring appointments** — "every 4 weeks".
- **Reminders** — SMS/email before the appointment. The `notification` and `mail` modules
  already exist; this is wiring, not building.

### Deferred beyond this spec

Customer-facing self-service booking (the `customer-auth` work on this branch is the
foundation for it), package/course sales with visit decrementing, waitlist for cancelled
slots, no-show fees.

---

## 5. Sizing

| Phase | Estimate | Ships value alone? |
|---|---|---|
| 0 — unblock + unify enums | 1–2 days | Yes — fixes a P0 |
| 1 — services catalog | ~1 wk | Partially |
| 2 — appointments core | 2–2.5 wks | Yes — a bookable salon |
| 3 — checkout integration | ~1 wk | Yes — a sellable salon |
| 4 — commission, resources, history | ~2 wks | Yes — a competitive salon |
| **Total** | **~6–7 weeks solo** | |

Phase 0 is worth doing this week regardless of whether the rest proceeds — the product
currently sells four business types it cannot open.

---

## 6. Risks

| Risk | Mitigation |
|---|---|
| Timezone errors in slot generation | Compute in `Restaurant.timezone`; store UTC; DST + non-IST unit tests |
| `Shift.startTime`/`endTime` are strings | Parse against the outlet timezone in one helper, not at each call site |
| Concurrent double-booking | Postgres exclusion constraint, not an application read-then-write |
| Appointment checkout forks the money path | Hard rule: appointments never compute final prices; `Order` does |
| Extending `MenuItem` bloats a JSON blob already flagged in the retail audit | Services are 20–80 rows; revisit only if the retail catalog migration happens |
| Migrations under dev-DB drift | Hand-author SQL, `db execute`, `migrate resolve --applied` — never `migrate dev` |
| Scope creep into gym/clinic mid-build | Clinic is nearly free *after* Phase 3. Do not start it during. |

---

## 7. Open questions

1. **Canonical business-type list** — confirm the ten proposed, and the `food_truck` /
   `hotel` / `other` resolutions in Phase 0.
2. **Existing salon/gym/clinic tenants** — does production have any businesses with those
   `type` values, currently locked out? Phase 0 should check before it changes routing.
3. **`Reservation` vs `Appointment`** — keep separate (recommended: reservations are
   party-size table holds, appointments are staff-time bookings; merging them would make both
   worse), or unify later?
4. **Commission in Phase 4 or Phase 3?** It's the salon-defining feature. If salons are the
   sales target *now*, it may belong in the sellable slice.
5. **Pricing** — do `appointments`/`services` stay FREE-tier as registered, or become the
   paid "Salon module" of the à-la-carte wedge?
