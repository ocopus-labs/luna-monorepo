# Delivery: design brief

- **Status:** proposal, 2026-10-08. The build spec for the PRD 07 web UI and the API fixes behind it.
  - Behaviour comes from [PRD 07](../prd/07-delivery.md); where they disagree, the PRD wins.
  - Backend gaps are listed in §8 as **BE-DLV-NN** with their status; decisions are in §9.
- **Assumes merged:** PRD 06 online ordering (#64 API, #65 web): one delivery row per order created inside the order transaction (BE-DLV-01, BE-14), the axis fix and zone fee on online and POS orders (BE-24, CUS-15), the order tracker's delivery token (BE-45), `LocationPicker` (Leaflet, `PUBLIC_MAP_TILE_URL`).
- **Roles:** VIEWER is gone app-wide. ACCOUNTANT is read-only finance and gets **forbidden** on every delivery screen (no request is made; the API answers 403 `ROLE_REQUIRED` anyway).
- **Inherits** the till, orders/KDS and tables language ([pos.md](pos.md), [orders-kds.md](orders-kds.md), [tables-brief.md](tables-brief.md)): the inset page surface, radius 16 for tiles and 20 for panels, the owner's palette with one accent (`primary`), hairline dividers, Inter with tabular numbers, order numbers as the emphasised last 4 characters (`shortOrderNumber`).
- **Rules that don't bend:**
  - per-business accent and semantic tokens only (`lint:guards`); categorical accents only with their dark pairs; zone outlines use `chart-1..8`;
  - Solar icons through `<Icon>`; never Lucide;
  - cards only for discrete objects: here **delivery tickets on the board and driver options in the assign picker**, nothing else (the roster is rows, the zone list is rows, the details panel is a sheet with dividers);
  - money only from the server (`deliveryFee` decimal strings, the quote's `pricing.deliveryFee`), formatted `en-IN` INR; no client fee arithmetic;
  - targets ≥ 44 px; light and dark on every screen; WCAG 2.2 AA; status always in words.

## 1. Research

### 1.1 Sources

| Ref | What we took |
|---|---|
| Onfleet dispatcher dashboard ([map & sidebar](https://support.onfleet.com/hc/en-us/articles/360023669612-Map-Sidebar), [assignment](https://support.onfleet.com/hc/en-us/articles/360023910111-Task-Assignment), [status](https://support.onfleet.com/hc/en-us/articles/20509786766228-Task-Status)) | Unassigned work sits at the top and is the thing the dispatcher acts on; each status has one colour used identically in the list and on the map; a "zoom to fit" control; a table view as the dense alternative. |
| Linear board (refero `ccd45807`), Marathon desk (`0ef30cb0`) | Columns with a count in the header, compact tickets with one line of meta, empty columns that stay as narrow slots instead of disappearing. |
| Mapbox Studio dataset editor (`1cb58cc0`, `ef798c82`, flow 9683 "Drawing polygon on map") | Polygon drawing as a mode: a left panel with the feature's properties, the map owning the canvas, draggable vertex handles, mid-edge handles to insert, Save/Cancel pinned. |
| OneSoil field editor (`5abcbc3d`, `a8c066a0`) | A bottom bar with the shape's name and Cancel / Save while editing on a full-bleed map; non-edited shapes stay visible but quiet. |
| Swiggy / Zomato restaurant partner apps (delivery partner assigned, "rider arriving") | Elapsed time is the loudest number on a ticket; a rider is shown by name + vehicle, never by id. |
| Our merged tables floor (`screens/tables/`) | Full-bleed canvas with a foldable side panel; selection opens a details panel with one primary action. |

### 1.2 What we're avoiding

- A kanban of fat cards with avatars, tags and progress bars (generic project-management look). Tickets are dense and typographic.
- A map that decorates: the board is the tool; the map pane is an aid you can close.
- Any client-side fee maths or point-in-polygon for fees. The editor's "Test a point" asks the server.
- Raw JSON polygons, swapped axes, "copy link" for an expired delivery.

## 2. Routes and navigation

| Route | Screen | Who |
|---|---|---|
| `/delivery` | redirects to `/delivery/active` | |
| `/delivery/active` | Dispatch board | STAFF+ |
| `/delivery/drivers` | Driver roster | STAFF+ (read); MANAGER+ write |
| `/delivery/zones` | Zones map + editor | STAFF+ (read); MANAGER+ write |

- One "Delivery" nav entry (feature `delivery`, `NAV_ITEMS` already has it, route `delivery/active`); the three screens are **route tabs** under one header: **Board · Drivers · Zones** (`PageTabs`), with live counts (Board: active deliveries; Drivers: available now).
- Guard: the tenant layout's `can()` decides; `delivery` off → the feature-disabled state; ACCOUNTANT → forbidden. Both render without a request.

## 3. Dispatch board (`/delivery/active`)

### 3.1 Layout

- **Header row:** title "Delivery", tabs, then on the right the `ConnectionIndicator` (Live / Polling every 15 s / Offline), a "Map" toggle (≥ 1024) and Refresh.
- **Stage columns:** **Pending · Assigned · Picked up · On the way · Done** (Done = delivered and failed in the last 12 hours, newest first, collapsed to its header below 1280). Column header: stage name, count, hairline under it. Empty column: a quiet "None" line; the column keeps its width.
- **Tickets** (the one card on the board, a discrete actionable object):
  - line 1: `#A1F2` short order number (link to `/orders/:orderId`), right-aligned elapsed time since created ("12 min"), warning colour from 30 min, destructive from 45 min; ticks every 30 s;
  - line 2: customer name (or "Guest"), fee on the right (`₹40.00`, from `deliveryFee`), "Free" when 0;
  - line 3: address, two lines max, muted;
  - line 4: driver ("Ravi · Scooter") or "Unassigned" in warning; an "Awaiting approval" chip when the online order isn't accepted yet; "Order cancelled" when the order is cancelled and the row hasn't closed;
  - footer: the one next action as a full-width button (Pending: **Assign** for MANAGER+, nothing for STAFF; Assigned: **Picked up**; Picked up: **On the way**; On the way: **Delivered**). Failed lives in the details panel and the ticket's overflow menu.
- **Details panel** (a right `Sheet` at < 1280, a docked panel at ≥ 1280 replacing the map pane while open): order number + status in words, customer name, phone (`tel:`), address with "Open in maps" (only with a pin, to exactly `lat,lng`), fee, zone + ETA, driver with Reassign (MANAGER+, assigned/picked up), a timeline (Created, Assigned, Picked up, Delivered/Failed with times), **Copy tracking link** (hidden when expired), and the actions: next step, **Mark failed** (confirm + optional reason).
- **Map pane** (≥ 1024, toggle, default on at ≥ 1280): the active deliveries with a pin, as numbered dots in their stage colour, the business's zones as faint outlines; hovering a ticket lifts its dot, clicking a dot selects the ticket. Without pins it shows "No pinned addresses on the board" and stays small.
- **Mobile (375):** the columns become a stage `SegmentedControl` (with counts) over one list; the panel is a full-height sheet. 768: two columns visible with horizontal scroll snap.

### 3.2 Interactions

- **Assign / Reassign** (MANAGER+): a dialog with the drivers fetched **fresh on open** (`status=available`, active only) as radio cards: name, vehicle, phone last four. Confirm → `POST /delivery/assign` or `POST /delivery/:id/reassign {driverId, reason?}`. "Driver is currently busy" refetches the list and keeps the dialog open; `DELIVERY_ALREADY_ASSIGNED` closes it and refetches the board with the server message. No drivers available → the dialog says so with a link to Drivers.
- **Advance**: one tap, optimistic is **not** used (one server truth); the button shows a spinner, the board refetches on success and on `delivery:updated`.
- **Fail / Delivered** confirm (`AlertDialog`); fail takes an optional reason (≤ 200).
- **Keyboard:** tickets are focusable buttons in reading order; Enter opens the panel; the next action is the first focusable control inside the ticket.
- **Freshness:** the `/orders` business room; `delivery:updated` (BE-DLV-02) and `order:created`/`order:updated` coalesce (400 ms) into one uncached refetch; while the socket isn't live, poll every 15 s while visible; refetch on focus and on reconnect.
- **One card per order:** the board keys tickets by `orderId`; a duplicate row (legacy) shows once, the most advanced, and logs a console warning.

### 3.3 States

| State | Board |
|---|---|
| Loading | Skeleton columns mirroring 2–3 tickets each (`Shimmer` with placeholder tickets) |
| Empty | "No active deliveries" with the icon, a line on how deliveries arrive (POS or online), and Done still shown when it has rows |
| Error | `ErrorState` with Retry inside the `Section` |
| Forbidden / feature off | From the layout; no request |
| Grace read-only | Actions disabled with "Billing is overdue" and a billing link |
| Offline | Stale marker in the indicator; actions disabled |

## 4. Drivers (`/delivery/drivers`)

- A page of **rows** (no cards): stats strip first (`StatStrip`: Total · Active · Available · Busy · Offline), then search (name, phone) and filters (availability `SegmentedControl`: All / Available / Busy / Offline; a "Show inactive" switch).
- Row: name, phone (formatted `+91 98765 43210`), vehicle, availability in words with a status dot, active switch (MANAGER+), Edit (MANAGER+). Inactive rows are muted.
- Add / Edit in a right `Sheet` with one schema: name (required), phone (required; local input normalised to E.164, default region IN), vehicle (`Select` from `VEHICLE_TYPES`, unknown stored values shown as-is).
- Deactivating a **busy** driver: confirm "Ravi has a delivery in progress. It stays assigned to them; reassign it from the board if needed."
- Availability is server-set and read-only (D3).
- States: skeleton rows; "No drivers yet" (+ Add for MANAGER+); "No drivers match"; error with retry.

## 5. Zones (`/delivery/zones`)

### 5.1 Layout

- **Full-bleed map** (Leaflet, `PUBLIC_MAP_TILE_URL`, attribution shown) with a **left panel** (320 px at ≥ 1024; a bottom sheet on mobile):
  - list of zones as rows: colour swatch, name, fee, minimum order, ETA; selecting one fits the map to it;
  - "Add zone" (MANAGER+);
  - **Test a point**: a toggle; tap the map to drop a pin; the app calls `GET /delivery/fee` and shows "Inside Koramangala · ₹40.00 · min ₹200.00 · ~35 min" or "No zone covers this point".
- Zones draw with their `chart-N` colour at low fill; the selected zone is stronger.

### 5.2 Editor (MANAGER+)

- Editing is a mode. The panel becomes the form: name, delivery fee (`MoneyInput`, decimal string), minimum order, ETA minutes, and the **coordinate list** (lat, lng per row, editable, add/remove row) as the keyboard alternative.
- On the map: click to add a vertex at the end; drag a vertex to move it; drag a mid-edge handle to insert; click a vertex then Delete (or the row's remove) to delete; Undo; "Clear". Other zones stay drawn, read-only, faint.
- Client checks (shared helpers from `@ocopus/domain`): ≥ 3 vertices, duplicate consecutive vertices collapsed, **self-intersection** blocks Save ("The zone outline crosses itself"), **overlap** with another zone warns before saving ("Overlaps Indiranagar") and highlights it.
- Save → `POST`/`PATCH` (full payload). A 400 `DELIVERY_ZONE_OVERLAP` shows inline with the server message, highlights `details.zoneId` on the map, and keeps the draft. `DELIVERY_ZONE_INVALID_POLYGON` shows inline.
- Tiles failing: the coordinate list still works and Save still validates; a note says the map isn't loading.

### 5.3 States

Map + list skeleton; "No delivery zones yet" ("Without zones every delivery is free and any address is accepted"); error with retry.

## 6. POS delivery fee

- The POS delivery panel (address + pin, PRD 03 POS-FR-30) shows the fee as a **quote line** from the server (`pricing.deliveryFee`), with the zone name and ETA from `deliveryZone`. Out-of-zone / pin-required / below-minimum show the server message and block Charge.
- MANAGER+ get **Override fee** (amount + reason) which is sent as `deliveryFeeOverride` on quote and create; the server audits it. STAFF see no control.

## 7. Components

- Reuse: `PageTabs`, `SegmentedControl`, `StatStrip`, `Sheet`, `Dialog`, `AlertDialog`/`ConfirmDialog`, `RadioGroup`, `Field`, `Input`, `MoneyInput`, `NumberInput`, `Select`, `Switch`, `Skeleton`, `ConnectionIndicator`, `CopyButton`, `EmptyState`, `ErrorState`, `StatusBadge`, `Icon`.
- App (`apps/web/src/lib/delivery/`): `DispatchBoard`, `DeliveryTicket`, `DeliveryPanel`, `AssignDialog`, `DeliveryMap` (board pane), `ZoneMap` + `ZoneEditor` (Leaflet, lazy), `DriverSheet`, `live.svelte.ts`.
- `@ocopus/domain`: `geo.ts` (`LatLng = readonly [lat, lng]`, `toLeafletLatLng`, `toGeoJsonRing`, `fromGeoJsonRing`, `normalizeRing`, `ringSelfIntersects`, `ringsOverlap`, `pointInRing`) used by the API and the web; `DELIVERY_TRANSITIONS`, `VEHICLE_TYPES`, `DELIVERY_POLL_MS = 15000`, `DELIVERY_TRACKING_TTL_DAYS = 7`, `DELIVERY_UPDATED_SOCKET_EVENT`.
- Icons to add: `driver` (scooter / `scooter`), `vehicle`, `zone` (`map-point-wave`), `route`, `deliver-done`.

## 8. API gaps (BE-DLV-NN)

| ID | Gap | PRD | Status |
|---|---|---|---|
| BE-DLV-01 | Pending delivery row at order creation, inside the order transaction, with name, phone, address, pin and charged fee; closed on cancel. | DLV-FR-05, -25 | **fixed** (PRD 06 batch) |
| BE-DLV-02 | No delivery socket events. `delivery:updated {deliveryId, orderId, status, reason}` on the business room after each write commits (created, assigned, reassigned, status, cancelled). No PII. | DLV-FR-08, G5 | **fixed** |
| BE-DLV-03 | No reassign. `POST /delivery/:id/reassign {driverId, reason?}` MANAGER+: only `assigned`/`picked_up`; one transaction claims the new driver (conditional), swaps the row, frees the old driver, writes an audit row with the actor. | DLV-FR-28, Q60 | **fixed** |
| BE-DLV-04 | Zone polygon untyped (`Json`, `@IsArray`). Now `[lat, lng][]` validated: 3–200 vertices, finite, lat/lng ranges, duplicate consecutive vertices collapsed, no self-intersection (`DELIVERY_ZONE_INVALID_POLYGON`); one geometry module in `@ocopus/domain` shared with the web; asymmetric-polygon axis test. | DLV-FR-15..17, G3 | **fixed** |
| BE-DLV-05 | Overlapping zones only warned (client-side). Create/update reject an overlap with another active zone: 400 `DELIVERY_ZONE_OVERLAP`, `details {zoneId, zoneName}`. | DLV-FR-18, Q61 | **fixed** |
| BE-DLV-06 | Zone money as floats. `deliveryFee`/`minOrderAmount` are decimal strings with ≤ 2 dp (`"40.00"`); responses already serialise Decimal as strings. | DLV-FR-19 | **fixed** |
| BE-DLV-07 | POS delivery fee override. `deliveryFeeOverride {amount, reason}` on the staff quote and create, MANAGER+ only (403 `DELIVERY_FEE_OVERRIDE_FORBIDDEN`); it replaces the zone fee and lets an out-of-zone / no-pin / below-minimum order through; the order audit trail and an audit row record amount, reason, zone fee and actor. | DLV-FR-23, Q50 | **fixed** |
| BE-DLV-08 | Tracking tokens never expire. New `deliveries.ended_at` set on delivered/failed/cancelled; `GET /delivery/track/:token` answers `{state: 'expired', business}` 7 days after (no customer, driver or address data); the order tracker stops handing out an expired token; staff responses carry `trackingExpiresAt`. | DLV-FR-29, Q62, PUB-FR-32 | **fixed** |
| BE-DLV-09 | Tracking response thin. Adds `state`, `orderNumber`, `business {name, phone}` (failed copy, DLV-FR-27), driver `{name, vehicleType, phone}` only (no ids, no roster status). | DLV-FR-27, PUB-FR-23..24 | **fixed** |
| BE-DLV-10 | Status writes not race-safe and unaudited. Transitions are conditional on the current status inside a transaction that frees the driver; `failed` takes an optional `reason`; each change writes an audit row. | DLV-FR-07 | **fixed** |
| BE-DLV-11 | Driver input unchecked. Phone normalised to E.164 (IN default), vehicle from `VEHICLE_TYPES`; availability is server-derived (active → available/busy, inactive → offline), `status` no longer settable; `?status` validated; new drivers start available. | DLV-FR-11..13 | **fixed** |
| BE-DLV-12 | Board response leaked the whole order (customer JSON, items). `GET /delivery/active` returns a typed `DeliveryBoardResponseDto` with `order {id, orderNumber, status, orderType}`, driver, zone, `trackingExpiresAt`, plus `recent` (terminal in the last 12 h, ≤ 30). | DLV-FR-04 | **fixed** |
| BE-DLV-13 | `GET /delivery/fee` took unvalidated floats (`NaN` passed) and ignored the feature toggle. Query DTO with `IsLatitude`/`IsLongitude`; a business without `delivery` enabled answers `available: false`. | DLV-FR-17 | **fixed** |
| BE-DLV-14 | Legacy duplicate rows (Q59). The `20261006120000` migration deletes them; a report + driver-unstick script (`apps/api/prisma/scripts/delivery-duplicates.sql`) is listed in PRE-DEPLOY-CHECKS §3. | §9.1, Q59 | **fixed** |
| BE-DLV-15 | Email the tracking link (DLV-FR-26). The order status messages already carry the order tracker URL, which links the delivery tracker (BE-45). A dedicated delivery email is not built. | DLV-FR-26 | deferred |
| BE-DLV-16 | GST on delivery charges (composite supply). Fee stays untaxed, as today. | FIX-LOG BE-24 open | deferred (product) |
| BE-DLV-17 | Zone activate/deactivate, zone and driver delete (BE-50). | out of scope | deferred |

## 9. Decisions

| # | Decision | Default |
|---|---|---|
| D1 | Workspace | One "Delivery" nav entry, route tabs Board · Drivers · Zones. |
| D2 | Board columns | Pending · Assigned · Picked up · On the way · **Done (last 12 h)**. Done shows delivered and failed so a dispatcher can see what just finished. **default — confirm** (PRD says terminal cards leave the board; they leave the active columns). |
| D3 | Driver availability | Server-derived: active and free → available, on a delivery → busy, inactive → offline. No manual "off shift" at launch. New drivers start available. **default — confirm.** |
| D4 | Map pane on the board | Toggle; on by default at ≥ 1280, off below. |
| D5 | Elapsed thresholds | Warning at 30 min, destructive at 45 min since the order was created. **default — confirm.** |
| D6 | Fail reason | Optional, ≤ 200 chars, audited; not shown to the customer. |
| D7 | Fee override effect | A MANAGER+ override replaces the zone fee and lets out-of-zone, no-pin and below-minimum delivery orders through (PRD DLV-FR-23); STAFF get 403. |
| D8 | Expired tracker response | 200 `{state: 'expired', business {name}}`, no PII; not-found stays 404. |
| D9 | Zone colours | `chart-1..8` by zone order; selected zone at higher fill. |
| D10 | Realtime | `delivery:updated` on the `/orders` business room; poll 15 s only while the socket isn't live (as the tables floor). |
| D11 | Polygon limit | 3–200 vertices (PRD §8 smooth editing up to 200). |
| D12 | Overlap rule | Any area overlap between active zones is rejected; touching edges are allowed. |
