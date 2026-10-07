# PRD 07 — Delivery

- **Status:** Draft · **Owner:** product · **Last updated:** 2026-10-06
- **Scope:** parity with the current app plus every audit fix and launch decision. Planned features that don't exist yet are out of scope (see GAPS.md "Out of scope", including its 2026-10-06 update).
- **Builds on:** [00-foundations.md](00-foundations.md) for personas, roles, tenancy, errors, data-fetching, design system and shared packages. Don't restate those here; reference them by section. Cited sections: §4 capability map, §6 data fetching, §7 errors, §9 realtime, §13 design system.
- **Related PRDs:** [PRD 06](06-online-ordering-customer-accounts.md) (customer side: storefront zone check, delivery fee and minimum order at checkout, the order tracker), [PRD 19](19-public-site-tracking.md) (public delivery tracker page), [03-pos-checkout.md](03-pos-checkout.md) (POS delivery orders), [04-orders-kds.md](04-orders-kds.md) (order detail).

## 1. Problem and goals

Dispatchers assign drivers and move deliveries to done; managers keep the driver roster and draw delivery zones; customers follow a tracking link. Today the delivery pages are orphaned (no nav, no feature guard), assignment creates a **second** delivery row, nothing in the backend ever creates the `pending` row the board expects, zone polygons are typed as raw JSON and tested with swapped axes, delivery fees are never charged, the board never refreshes, and the public tracker bounces to `/login`.

| # | Goal (measurable at launch) |
|---|---|
| G1 | Every delivery order appears on the board exactly once, from creation to a terminal state (e2e: create → assign → deliver; reload at each step shows one card). |
| G2 | A delivery fee shown anywhere equals the fee the server charged (0 client fee arithmetic). |
| G3 | A zone drawn on the map contains exactly the addresses the server matches to it (axis-order test passes on an asymmetric polygon). |
| G4 | Every delivery has a working public tracking link from creation, with the customer name and charged fee populated (page behaviour in PRD 19). |
| G5 | Board changes from another device are visible within 15 s. |

## 2. Personas and roles

> **VIEWER role removed (decision 2026-10-07).** The business `viewer` role no longer exists (existing members were migrated to `staff`). VIEWER columns, rows and criteria below are void; where a read-only rule also names ACCOUNTANT it still applies to ACCOUNTANT.

Personas per 00 §1 (roles §2): dispatcher (STAFF), manager (MANAGER), owner, read-only (ACCOUNTANT), end customer (anonymous, token holder). All delivery routes carry `@RequireBusinessFeature('delivery')`.

| Capability | STAFF | MANAGER+ | ACCOUNTANT | Customer | Backend source |
|---|---|---|---|---|---|
| View active board, drivers, zones | yes | yes | **no** (403) | — | `GET /delivery/active`, `/drivers`, `/zones` STAFF+ |
| Advance status (picked up, in transit, delivered, failed) | yes | yes | no | — | `PATCH /delivery/:id/status` STAFF+ |
| Assign driver | **no** | yes | no | — | `POST /delivery/assign` MANAGER+ |
| Reassign driver (Q60) | no | yes | no | — | reassign endpoint (BE, atomic, audited) MANAGER+ |
| Override the zone fee on a POS delivery order (Q50) | no | yes | no | — | staff quote/create with fee override MANAGER+ |
| Add / edit / (de)activate driver | no | yes | no | — | `POST`, `PATCH /delivery/drivers` MANAGER+ |
| Add / edit zone | no | yes | no | — | `POST`, `PATCH /delivery/zones` MANAGER+ |
| Track a delivery | — | — | — | yes (token) | `GET /delivery/track/:token` anonymous, 5/2 s, 60/min |
| Fee lookup by location | — | — | — | yes | `GET /delivery/fee?businessId&lat&lng` anonymous |

## 3. Scope

- **In:**
  - `/delivery/active` — [delivery/active](<../current/pages/(protected)/[business]/[slug]/delivery/active/page.md>)
  - `/delivery/drivers` — [delivery/drivers](<../current/pages/(protected)/[business]/[slug]/delivery/drivers/page.md>)
  - `/delivery/zones` — [delivery/zones](<../current/pages/(protected)/[business]/[slug]/delivery/zones/page.md>)
  - The delivery-side data behind the public tracker [delivery/track/[token]](<../current/pages/(public)/delivery/track/[token]/page.md>); the page itself is [PRD 19](19-public-site-tracking.md).
  - Fee charging rules (CUS-14) as they affect staff surfaces; the customer checkout behaviour is PRD 06.
- **Out / non-goals:**
  - Zone activate/deactivate and delete, driver delete/archive (`DELIVERY-ZONES-SA-01`, `DELIVERY-DRIVERS-SA-01`; BE-50 not queued; GAPS §5 "zone/driver delete").
  - Driver mobile app, live driver location, route optimisation (no backend).
  - Anonymous realtime for the tracker (GAPS §5); it polls.
  - Sending the tracking link by SMS (FIX-LOG decision 2026-10-06, SMS deferred). The link reaches the customer through the order tracker (BE-45) and, when the order has an email, by email.
  - Pincode-based zones and non-Indian address formats (decisions 2026-10-06: map-pin delivery location; India-only launch). Zones are polygons matched against the address pin; fees are INR.

## 4. User stories

| ID | Story |
|---|---|
| DLV-US-01 | As a dispatcher, I want every new delivery order on a board by stage, so that none is forgotten. |
| DLV-US-02 | As a manager, I want to assign an available driver and see the board update, so that dispatch is quick and correct. |
| DLV-US-03 | As a dispatcher, I want to mark a delivery picked up, in transit, delivered or failed, so that the customer and the floor know. |
| DLV-US-04 | As a manager, I want to draw zones on a map with a fee, minimum order and ETA, so that checkout charges the right fee. |
| DLV-US-05 | As a manager, I want to keep the driver roster current, so that only active drivers can be assigned. |
| DLV-US-06 | As a customer, I want a link that shows where my delivery is and who is bringing it, so that I know when to expect it. |
| DLV-US-07 | As a manager, I want to move a delivery to another driver when the first one can't make it, so that the order isn't stuck. |

## 5. Functional requirements

### 5.1 Access and navigation

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `DLV-FR-01` | `/delivery/*` is gated on feature `delivery` in the route guard and the nav (Active, Drivers, Zones entries), from the capability map. Disabled → feature-disabled state; `FEATURE_DISABLED` from any call renders that state, never an empty list. | With `delivery` off: no nav entries; direct URL shows the feature state. With it on: three nav entries. | `DELIVERY-ACTIVE-MF-05`, `DELIVERY-DRIVERS-MF-02`, `DELIVERY-ZONES-MF-02`, GAPS-36 |
| `DLV-FR-02` | Role gates per §2: read-only roles get a forbidden state (no request); STAFF see the board and status actions but no Assign, and read-only drivers/zones; MANAGER+ get everything. | STAFF: no Assign button, no Add driver/zone. VIEWER: forbidden, no 403 request. | `DELIVERY-ACTIVE-MF-04`, `DELIVERY-DRIVERS-MF-01`, `DELIVERY-DRIVERS-MF-02`, `DELIVERY-ZONES-MF-02`, GAPS-35 |
| `DLV-FR-03` | Every page renders one of loading, error (retry), forbidden, feature-disabled, grace read-only, empty, data (00 §6). `FEATURE_GRACE_READONLY` disables writes with a billing link; `RATE_LIMITED` shows retry time. | Force 500 on each page: error with retry. | `DELIVERY-ACTIVE-MF-05`, `DELIVERY-ACTIVE-SA-03`, GAPS-13, GAPS-37 |

### 5.2 Active deliveries board

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `DLV-FR-04` | The board shows non-terminal deliveries in four columns (Pending, Assigned, Picked up, In transit) with counts, from `GET /delivery/active`. Cards show the order number (linked to the order page), driver or "Unassigned", customer name, address (Indian format with pincode) with an "Open in maps" link built from the address `lat`/`lng` when present, phone, fee (business currency, INR at launch) and elapsed time ticking every 30 s. | A card's order number opens `/orders/:orderId`; a card whose address has `lat`/`lng` shows a maps link to exactly that point. | `DELIVERY-ACTIVE-SA-02`, GAPS-45, BE-24 |
| `DLV-FR-05` | **One delivery per order.** The backend must create a `pending` delivery when a delivery order is created (with customer name, phone, address and the charged fee, CUS-16) and `POST /delivery/assign` must update that row (BE-14). The board keys cards by `orderId`; if two rows for one order arrive, it shows one card (the most advanced) and logs the anomaly. **Release blocker:** BE-14 and BE-DLV-01. | E2E: create a delivery order → one Pending card; assign → the same card moves to Assigned; reload → still one card. | `DELIVERY-ACTIVE-MF-01`, BE-14, BE-DLV-01 |
| `DLV-FR-06` | Assign (MANAGER+, Pending only): the driver picker is fetched fresh (uncached) on open with `status=available` and active drivers, shown as "name (vehicle)"; confirm sends `{orderId, driverId}`. After success the board and the driver list refetch. "Driver is currently busy" (400) refetches the picker and keeps the dialog open; 404 shows the server message. | Assign driver D, reopen the picker for another order: D isn't listed. | `DELIVERY-ACTIVE-MF-01`, `DELIVERY-ACTIVE-MF-03` |
| `DLV-FR-07` | Status actions follow the server transitions, offered per card: `assigned` → Picked up, Failed; `picked_up` → In transit, Failed; `in_transit` → Delivered, Failed. Failed and Delivered confirm. Terminal cards leave the board; the server frees the driver. 400 on an illegal move shows the message and refetches. | Each status shows exactly its actions; Mark failed removes the card and frees the driver. | `DELIVERY-ACTIVE-SA-01` |
| `DLV-FR-28` | Reassign driver (MANAGER+, Q60): on an `assigned` or `picked_up` card, "Reassign" opens the fresh available-driver picker (as DLV-FR-06) and calls the reassign endpoint (BE), which swaps the driver atomically (old driver freed, new driver busy, same delivery row) and writes an audit entry. STAFF don't see the action. A busy-driver 400 keeps the dialog open and refetches the picker. | Given an assigned delivery with driver A, when a manager reassigns to B, then the same card shows B, A is `available` in the picker, B is not, the board still has one card for the order, and the audit trail lists the reassignment with the actor. STAFF: no Reassign control. | Q60; BE (reassign endpoint) |
| `DLV-FR-08` | Freshness: no delivery socket events exist, so the board polls uncached every 15 s while visible, refetches on focus, and refetches on `order:created` / `order:updated` events for delivery orders from the shared orders room (00 §9). Refresh is a real refetch. View state derives from query data, never a stale local copy. | Advance a delivery on device A: device B shows it within 15 s. | `DELIVERY-ACTIVE-MF-02`, `DELIVERY-ACTIVE-MF-06`, GAPS-15, GAPS-16 |
| `DLV-FR-09` | Copy / share the customer tracking link (`/delivery/track/:trackingToken`, absolute public URL) from each card. | Copy gives a URL that opens with no cookies. | `DELIVERY-ACTIVE-SA-02` |
| `DLV-FR-10` | Customer name, phone and address are rendered from responses only and never stored client-side or in SW caches. | Storage audit: none present. | `DELIVERY-ACTIVE-MF-07`, GAPS-57 |

### 5.3 Drivers

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `DLV-FR-11` | List with search (name, phone) and filters (availability `available/busy/offline`, active/inactive); stats (total, active, available, busy, offline). Availability is server-set and read-only in the UI. | Filter Busy shows only busy drivers. | parity |
| `DLV-FR-12` | Add and edit (MANAGER+) share one schema: name required, phone required in E.164 (normalised from local input; default region IN at launch), vehicle type from the `packages/domain` enum (`motorcycle, bicycle, car, van, scooter`); unknown stored values display as-is. | Phone "98765 43210" saves as `+919876543210`; an invalid phone is rejected on add and edit. | `DELIVERY-DRIVERS-MF-03`, GAPS-41, FIX-LOG 2026-10-06 (India-only launch) |
| `DLV-FR-13` | Activate / deactivate (MANAGER+). Deactivating a `busy` driver warns that their current delivery stays assigned. | Deactivate a busy driver: the warning shows; they disappear from the assign picker. | parity |
| `DLV-FR-14` | Availability freshness: refetch on focus and after any assignment or terminal status change made from this app. | Assign on the board, switch to Drivers: the driver shows busy. | `DELIVERY-DRIVERS-MF-04` |

### 5.4 Zones

Storage stays `polygon: [lat, lng][]` (≥ 3 vertices, ordered, implicitly closed).

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `DLV-FR-15` | Map editor on `LocationMap` (`PUBLIC_MAP_TILE_URL`): draw, move and delete vertices; ≥ 3 vertices; self-intersecting rings rejected with a message; existing zones drawn read-only for context. A coordinate list (lat, lng per row) is available as an accessible alternative to the map. | Drawing a bow-tie shape blocks Save with "The zone outline crosses itself". Keyboard users can enter vertices in the list. | `DELIVERY-ZONES-MF-04` |
| `DLV-FR-16` | Axis order is pinned in `packages/contract` as `type LatLng = readonly [lat: number, lng: number]`. One helper converts to and from map-library / GeoJSON order (`[lng, lat]`); no other code reorders coordinates. | Unit: round-trip a known polygon through the helper; a lint rule bans array destructuring of polygon points outside the helper. | CUS-15, GAPS-31 |
| `DLV-FR-17` | "Test a point" in the editor: the manager drops a pin (or types an address and pins it) and the app calls the server (`GET /delivery/fee?businessId&lat&lng`), showing the matched zone and fee; the client never runs its own point-in-polygon for fees. Customer addresses are matched the same way: the address's saved `lat`/`lng` (BE-24, decision 2026-10-06 map pin) against the polygon zones. Axis test: on a tall, thin polygon, a point inside it matches and its mirror (lat/lng swapped) doesn't — passes once BE-24 fixes CUS-15. | Asymmetric fixture passes against the fixed backend; a pin outside every zone shows "No zone covers this point". | CUS-15, BE-24, Q1 |
| `DLV-FR-18` | Overlapping zones are rejected (Q61): before save the editor warns when the new or edited zone overlaps another active zone, naming it; on save the backend rejects an overlap with 400 and the overlapping zone, which the editor shows inline and highlights on the map. The zone stays unsaved. | Given zone A, when a manager saves zone B overlapping A, then the request returns 400, the message names A, A is highlighted, and `GET /delivery/zones` is unchanged. A non-overlapping edit saves. | `DELIVERY-ZONES-MF-03`, Q61 |
| `DLV-FR-19` | Create and edit share one schema: name required; delivery fee and minimum order ≥ 0 as decimal strings in business-currency minor-unit precision (no floats); estimated minutes integer ≥ 1. Edit sends the full payload (the server validates it as a create). | Edit with a blank fee is rejected client-side; the request body carries `"40.00"`-precision values, never `39.999999`. | `DELIVERY-ZONES-MF-01`, GAPS-41 |
| `DLV-FR-20` | Fee, minimum and average fee render with the business currency formatter; no hard-coded currency glyph. At launch every business is INR with `en-IN` formatting (decision 2026-10-06, India-only launch); other currencies are hidden, not removed. | An INR business shows "₹40.00" and "₹1,20,000.00" (lakh grouping); a JPY fixture still formats as "¥40" in the unit test. | `DELIVERY-ZONES-MF-05`, GAPS-45 |

### 5.5 Delivery fee charging (CUS-14)

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `DLV-FR-21` | Any delivery fee shown is a line of a server quote or a saved order's pricing; no surface adds a fee to a total. On staff surfaces (POS delivery orders, order detail, board card) the fee comes from the order/quote response. The customer checkout behaviour (pin, zone check, out-of-zone block, minimum order, fee line in the public quote) is PRD 06. | Lint/test: no client code adds `deliveryFee` to a money total. A delivery order's detail shows the same fee as its board card. | GAPS-24, GAPS-31, BE-24, BE-02 |
| `DLV-FR-22` | Zone minimum-order and out-of-zone rejections are shown with the server message wherever an order is placed. | Placing below the zone minimum shows the server text. | GAPS-31 |
| `DLV-FR-23` | Staff POS delivery orders charge the zone fee (Q50): the POS delivery address carries a pin (`lat`/`lng`, same picker as PRD 06 `ONL-FR-65`), the staff quote resolves the zone and fee with the same engine as online (BE-24), and the fee is a quote line. MANAGER+ may override the fee (amount and reason, audited); STAFF can't. Out-of-zone on POS shows the server message; a MANAGER+ override may still place it. | Given a POS delivery order with a pin inside zone A (fee 40), the quote and the created order include 40. STAFF see no override control; a manager override to 0 with a reason is saved and audited, and the board card shows 0. | CUS-14, Q50, BE-24; PRD 03 |

### 5.6 Public tracking link

The tracker page `/delivery/track/:token` (anonymous route, uncached polling, timeline, failed state, `noindex` / `no-referrer`) is specified in [PRD 19](19-public-site-tracking.md) (PUB-FR-01, PUB-FR-03, PUB-FR-22..24, PUB-FR-32 for expired links). This PRD owns the delivery-side data and link the page depends on.

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `DLV-FR-24` | Every delivery has a tracking token from creation (BE-DLV-01), and every staff surface that shows the delivery builds the tracking link as an absolute URL on the public storefront origin (never the API origin). | The copied link opens the PRD 19 tracker with no cookies. | `DELIVERY-TRACK-TOKEN-MF-01`, `DELIVERY-TRACK-TOKEN-MF-02` (page behaviour in PRD 19) |
| `DLV-FR-25` | The delivery row carries the customer name, address and the fee actually charged from the moment it is created (BE-DLV-01, CUS-16), so the tracker and the board never show an empty name or a fee of 0 for a charged order. | Create a delivery order with a fee: the board card and the tracker show the same name and fee. | `DELIVERY-TRACK-TOKEN-MF-03`, CUS-16 |
| `DLV-FR-26` | The customer receives the link: the order tracker links to it for delivery orders (BE-45; PRD 06 `ONL-FR-47`) and, when the order has a customer email, the backend emails it (BE-DLV-01). No SMS at launch (decision 2026-10-06, SMS deferred). Staff can always copy it from the board (DLV-FR-09). | After BE-45, a delivery order's tracker shows "Track delivery". No SMS send is triggered for any delivery. | `DELIVERY-TRACK-TOKEN-SA-01`, BE-45, FIX-LOG 2026-10-06 |
| `DLV-FR-27` | The `failed` state can name the business contact: the tracking response includes the business phone (queued from PRD 06); marking a delivery failed (DLV-FR-07) is what the customer then sees. | Mark failed: the tracker (PRD 19 PUB-FR-24) shows the failed copy with the business phone. | `DELIVERY-TRACK-TOKEN-MF-04` |
| `DLV-FR-29` | Tracking tokens expire 7 days after the delivery reaches `delivered` or `failed`, or the order is cancelled (Q62, BE). Staff surfaces don't offer "Copy link" for an expired delivery; the public tracker shows the expired state (PRD 19 `PUB-FR-32`). | Given a delivery delivered 8 days ago, `GET /delivery/track/:token` returns the expired response and no copy-link control is shown for it; at 6 days the tracker still loads. | Q62; BE (token expiry) |

## 6. Data and contracts

**Endpoints** (staff prefix `/api/v1/business/:businessId`; public prefix `/api/v1`):

| Method + path | Use |
|---|---|
| `GET /delivery/active` | Board (non-terminal, incl. `driver`, `order {id, orderNumber, status}`, `zone`) |
| `POST /delivery/assign {orderId, driverId}` | Assign (must update the pending row: BE-14) |
| `PATCH /delivery/:id/status {status}` | Advance / fail |
| reassign endpoint (BE, Q60; path set by backend) | Reassign driver, atomic and audited (DLV-FR-28) |
| `GET /delivery/drivers?status`, `POST /delivery/drivers`, `PATCH /delivery/drivers/:id` | Roster |
| `GET /delivery/zones`, `POST /delivery/zones`, `PATCH /delivery/zones/:id` | Zones (full payload on PATCH) |
| `GET /delivery/track/:token` (public) | Tracker |
| `GET /delivery/fee?businessId&lat&lng` (public) | Zone + fee lookup by pin (editor test, PRD 06 checkout) |

**Contract types:** `Delivery` (status, `trackingToken`, `deliveryFee` as decimal string, timestamps), `DeliveryDriver`, `DeliveryZone` (`polygon: LatLng[]`, `deliveryFee`, `minOrderAmount`, `estimatedMinutes`, `isActive`), `LatLng`, `PublicDeliveryTracking` (incl. an expired state, Q62). Addresses on delivery orders carry `lat`/`lng` (BE-24).

**Domain constants:** `DELIVERY_STATUSES` + transition table (`pending → assigned`; `assigned → picked_up | failed`; `picked_up → in_transit | failed`; `in_transit → delivered | failed`), `DRIVER_STATUSES`, `VEHICLE_TYPES`, poll intervals (board 15 s, tracker 20 s).

**Validation:** driver (name, E.164 phone, vehicle enum), zone (name, ≥ 3 vertices, no self-intersection, decimal money ≥ 0, integer minutes ≥ 1).

**Client state:** queries `deliveries.active`, `drivers(filter)`, `zones`, `publicDelivery(token)`. No persistence; no PII stored.

**Realtime:** none for delivery. The board refetches on `/orders` `order:created` / `order:updated` for `orderType = delivery` and polls (BE-DLV-02 would add delivery events).

## 7. States and errors

| Screen | Loading | Empty | Error | Forbidden | Feature-disabled | Grace read-only | Offline |
|---|---|---|---|---|---|---|---|
| Board | skeleton columns | "No active deliveries" / per column "None" | retry | read-only roles | `delivery` off | actions disabled | stale marker |
| Drivers | skeleton rows | "No drivers yet" (+ Add for MANAGER+) / no matches | retry | read-only roles | `delivery` off | writes disabled | stale marker |
| Zones | map + list skeleton | "No delivery zones yet" | retry | read-only roles | `delivery` off | writes disabled | map tiles may fail: list still works |

| Code / response | Behaviour |
|---|---|
| 400 "Driver is currently busy" | Refetch picker, keep dialog (DLV-FR-06). |
| 404 order / driver not found or inactive | Server message; refetch board and drivers. |
| 400 invalid delivery transition | Server message; refetch. |
| 400 zone overlaps another zone (Q61) | Inline message naming the overlapping zone; highlight it (DLV-FR-18). |
| `FEATURE_DISABLED`, `FEATURE_GRACE_READONLY`, `RATE_LIMITED`, `BUSINESS_SUSPENDED` | 00 §7. |

## 8. Non-functional requirements

| Area | Requirement |
|---|---|
| Freshness | Board ≤ 15 s; pollers uncached and paused while the tab is hidden. Tracker freshness: PRD 19. |
| Map | Tile source from config only (`PUBLIC_MAP_TILE_URL`, attribution shown); the editor works with tiles failing (coordinate list). Polygons up to 200 vertices edit smoothly. |
| Money | Decimal strings in minor-unit precision; `Intl` currency formatting (GAPS-45). |
| Accessibility | Board operable by keyboard (cards focusable, actions in order); map editor has the coordinate-list alternative; status conveyed in text; touch targets ≥ 44 px. |
| Security / tenancy | Staff calls scoped by `businessId`; tracker token never logged client-side or sent to third parties. |
| PII | DLV-FR-10; driver phones are staff-entered PII, shown only to STAFF+ screens. |

## 9. Edge cases

1. **Legacy duplicate rows (created before BE-14):** the board shows one card per order (the most advanced row); a one-off cleanup migration script runs before launch and is listed in `docs/api-audit/PRE-DEPLOY-CHECKS.md` (Q59).
2. **Delivery order cancelled before assignment:** the pending delivery must leave the board (BE-DLV-01 must close it); until then the card shows the order's `cancelled` status and no actions.
3. **Driver deactivated while assigned:** the card keeps the driver; a manager reassigns it to another driver (DLV-FR-28, Q60).
4. **Two managers assign the same pending delivery:** the second gets busy/conflict from the server; the board refetches and shows the first assignment.
5. **Zone edited while a checkout is in progress:** the server's fee at order time wins; staff surfaces show the order's recorded fee.
6. **Polygon with duplicate consecutive vertices:** collapsed before save.
7. **Map tiles blocked (offline or provider down):** the coordinate list stays usable; Save still validates.
8. **Order cancelled after the customer got the link:** the delivery is closed by the backend (BE-DLV-01) and the tracker shows its terminal state (PRD 19).

## 10. Changes vs. today

| Today (cite) | Rebuild | Why |
|---|---|---|
| Delivery pages orphaned, no route guard (`DELIVERY-ACTIVE-MF-05`) | Nav + guard on `delivery` (DLV-FR-01) | Unreachable / empty on 403 |
| Assign creates a second row; nothing creates the pending row (`DELIVERY-ACTIVE-MF-01`) | One row per order, created at order time, updated on assign (DLV-FR-05) | Duplicates; empty Pending column |
| Refresh no-op, no realtime (`DELIVERY-ACTIVE-MF-02`, `DELIVERY-ACTIVE-MF-06`) | Poll + order-event refetch (DLV-FR-08) | Stale board |
| Stale driver picker (`DELIVERY-ACTIVE-MF-03`) | Fresh on open, refetch after assign (DLV-FR-06) | "Busy" errors |
| STAFF see Assign / driver / zone writes (`DELIVERY-ACTIVE-MF-04`, `DELIVERY-DRIVERS-MF-01`) | MANAGER+ only (DLV-FR-02) | 403s |
| No "Mark failed", no tracking link (`DELIVERY-ACTIVE-SA-01`, `DELIVERY-ACTIVE-SA-02`) | Added (DLV-FR-07, -09) | Terminal state missing |
| Raw JSON polygon, unchecked edit numerics (`DELIVERY-ZONES-MF-01`, `DELIVERY-ZONES-MF-04`) | Map editor, shared schema, decimal money (DLV-FR-15, -19) | Bad data |
| Swapped polygon axes server-side (CUS-15) | Pinned `LatLng` contract + server-only matching (DLV-FR-16, -17) | Wrong zone / fee |
| Fees never charged (CUS-14) | Fee only from server pricing (DLV-FR-21) | Under-charging |
| No reassign; overlap only warned; tokens never expire | Reassign endpoint (DLV-FR-28); overlap rejected (DLV-FR-18); tokens expire 7 days after the end (DLV-FR-29) | Q60, Q61, Q62 |
| Tracker data empty (name, fee 0) and link never sent (`DELIVERY-TRACK-TOKEN-MF-03`, `DELIVERY-TRACK-TOKEN-SA-01`) | Populated at creation, link delivered (DLV-FR-24..26); page fixes in PRD 19 | Customers can't track |

## 11. Dependencies and open questions

**Backend dependencies**

| ID | Status | Needed for |
|---|---|---|
| BE-14 Assign updates the pending delivery instead of creating one | queued | DLV-FR-05 (**release blocker**) |
| BE-24 Zone check with correct axes against the address pin (`lat`/`lng` on addresses), delivery fee charged on online **and** POS delivery orders with MANAGER+ override, store hours (CUS-14/15) | queued | DLV-FR-17, -21, -22, -23 (**release blocker** for any fee display) |
| BE-02 Public quote incl. delivery fee | queued | DLV-FR-21 (customer side, PRD 06) |
| BE-45 Order tracking response includes the delivery token (CUS-16) | queued | DLV-FR-26 |
| BE-46 Bust `@HttpCacheTTL` on writes | not queued | DLV-FR-08 |
| BE-50 Zone `isActive` in DTO, zone and driver delete | not queued | out of scope at launch |
| Business phone on the tracking response (queued from PRD 06) | queued | DLV-FR-27 |
| **BE-DLV-01** (new) Create a `pending` Delivery row when a delivery order is created (customer name, phone, address with pin, charged fee; CUS-16), close it when the order is cancelled, and email the tracking link to the customer when an email exists (no SMS) | not queued | DLV-FR-05, -24..26 (**release blocker**) |
| Reassign endpoint, atomic and audited (Q60) | decided, not queued | DLV-FR-28 |
| Reject overlapping zones with 400 naming the overlap (Q61) | decided, not queued | DLV-FR-18 |
| Tracking tokens expire 7 days after delivered/failed/cancelled (Q62) | decided, not queued | DLV-FR-29, PRD 19 PUB-FR-32 |
| One-off cleanup of duplicate delivery rows, as a migration script listed in PRE-DEPLOY-CHECKS (Q59) | decided, not queued | DLV-FR-05 edge case 1 |
| **BE-DLV-02** (new, optional) Delivery socket events (`delivery:updated`), replacing the poll | not queued | DLV-FR-08 |

**Open questions:** none; all resolved (see [OPEN-QUESTIONS.md](OPEN-QUESTIONS.md)).

- Resolved: Q50 (was Q1) → yes, POS delivery orders charge the zone fee through the same zone/fee engine as online (BE-24); MANAGER+ may override. DLV-FR-23.
- Resolved: Q59 (was Q2) → yes, a one-off cleanup migration script, listed in PRE-DEPLOY-CHECKS. §9 edge case 1.
- Resolved: Q60 (was Q3) → a reassign endpoint, atomic and audited. DLV-FR-28.
- Resolved: Q61 (was Q4) → the backend rejects overlaps (400 with the overlapping zone). DLV-FR-18.
- Resolved: Q62 (was Q5) → tokens expire 7 days after delivered/cancelled (and failed). DLV-FR-29.
- Also applied: Q1 / decision 2026-10-06 map-pin delivery location (DLV-FR-04, -17, -23); SMS deferred (DLV-FR-26 link by tracker and email only); India-only launch (DLV-FR-12, -20).

## 12. Release criteria

- [ ] E2E: delivery order (POS and online) → one Pending card → assign → same card Assigned → picked up → in transit → delivered; reload at each step shows one card.
- [ ] E2E: Mark failed frees the driver; the picker shows them available again.
- [ ] E2E: a manager reassigns an assigned delivery: one card, old driver available, new driver busy, audit entry present; STAFF have no Reassign.
- [ ] E2E: saving an overlapping zone returns 400 naming the other zone; nothing is saved.
- [ ] E2E: a POS delivery order with a pin inside a zone carries the zone fee; a manager override is audited.
- [ ] Tracking token older than 7 days after delivery shows the expired state (PRD 19).
- [ ] E2E: STAFF have no Assign / driver / zone writes; VIEWER gets forbidden with no request; `delivery` off hides nav and shows the feature state.
- [ ] Axis test: asymmetric polygon drawn in the editor matches inside points and rejects their lat/lng mirror via `GET /delivery/fee` (after BE-24).
- [ ] Unit: `LatLng` ↔ GeoJSON helper round-trip; zone schema rejects floats beyond currency precision and non-integer minutes.
- [ ] E2E: a delivery fee shown on the board, order detail and receipt is the same server value; no client fee arithmetic (lint).
- [ ] E2E: the link copied from a board card opens the PRD 19 tracker with no cookies and shows the customer name and charged fee (after BE-DLV-01).
- [ ] Storage audit: no customer PII persisted.
- [ ] axe scan: no serious violations; coordinate-list alternative usable by keyboard.
