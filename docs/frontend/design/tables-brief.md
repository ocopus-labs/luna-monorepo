# Tables, reservations and waitlist: design brief

- **Status:** proposal, 2026-10-07. This is the build spec for the PRD 05 web UI.
  - Behaviour comes from [PRD 05](../prd/05-tables-reservations-waitlist.md); where they disagree, the PRD wins.
  - Places that need a PRD or API change are marked **[PRD]** or **[API]** and listed in §14.
- **Evidence:** [tables-research.md](tables-research.md). References in [`design-refs/tables/`](../design-refs/tables/) (T01–T12), plus R04, R12, R17 and the user's U01–U03.
- **Assumes the parallel `feat/tables-api` lands:**
  - BE-DR-08 today's reservations by the business timezone;
  - BE-TBL-01 the reservation transition table, and seat / complete / no-show / cancel, with seating starting the table session;
  - BE-TBL-02 sort, server filters and pagination;
  - BE-TBL-04 limits (capacity 1–50, party 1–50, notes ≤ 500);
  - BE-TBL-05 a stable QR URL per table plus rotate;
  - BE-TBL-06 waitlist seat starts a session with no order;
  - BE-46 fresh reads after writes;
  - BE-TBL-03 `table:updated` socket events;
  - dine-in gated on the `tables` feature.
- **Roles:** VIEWER is being removed app-wide (user decision), so it isn't designed for. The read-only role left is ACCOUNTANT.
- **Inherits the till's and orders' visual language** ([pos.md](pos.md), [orders-kds.md](orders-kds.md), [`screens/pos/`](screens/pos/), [`screens/orders/`](screens/orders/)):
  - the light, airy canvas with the inset page surface;
  - generous radius (tiles 16, panels 20);
  - the owner's palette with one accent (`primary`);
  - hairline dividers, minimal cards;
  - Inter with tabular numbers for money, times and table numbers;
  - order numbers as the last 4 characters, emphasised (`shortOrderNumber`).
- **Rules that don't bend:**
  - per-business accent only (`primary`), semantic tokens only; categorical accents (`info`) only with their dark pairs;
  - Solar icons via `<Icon>`, never Lucide;
  - cards only for discrete objects: here **table tiles, the "Next up" booking, timeline bars and QR print tents**, nothing else;
  - INR as `en-IN`, money from the server only (`currentTotal`, `pricing`);
  - all dates and times in the business timezone (default Asia/Kolkata), "today" as a business date key;
  - targets ≥ 44 px everywhere and **≥ 48 px** on the floor, the host rail and the waitlist (host-stand surfaces);
  - light and dark on every screen; WCAG 2.2 AA; status always in words.

## 1. The decisions

1. **One Tables workspace.** `/tables/layout`, `/tables/reservations` and `/tables/waitlist` keep their URLs and render as route tabs under one "Tables" header: **Floor · Reservations · Waitlist** (`PageTabs`). Counts: Floor "6 free" (stats), Reservations "12 today" (stats `today`), Waitlist "5" (waiting + notified, live). Tabs hide per TBL-FR-01/-02; with one tab left the bar hides.
2. **The floor is a room, not a grid of boxes.** The plan draws each table at its position and shape with chairs, calm neutral free tables and **one saturated state, occupied, in the business accent**. Status is always a word on the tile. A Cards view is the same data as tiles grouped by section.
3. **Select a table, see everything, act once.** Selecting a table opens its details panel (R04): the open order with per-item kitchen status and server totals for an occupied table, today's bookings for any table, and **one primary action per status** (Start order · Seat party · Take payment · Set available).
4. **The host stand is one screen.** At ≥ 1024 the floor gets a foldable **host rail** with today's bookings and the waitlist. Seating is **tap-to-seat**: pick a party in the rail, the plan highlights the tables that fit, tap one, confirm. An optional full-screen **Host view** gives the plan the whole tablet.
5. **The book is day-first.** Reservations open on Today with a date stepper, as a list grouped by time slot with covers per slot. A **Timeline** by table shows the same day at ≥ 1024, including walk-ins already seated, so the host sees a 19:30 booking colliding with a party still on T6.
6. **The waitlist is about two numbers.** Each party shows **waiting for N min · quoted ~M**; the waited figure warns as it nears the quote and turns destructive past it (T10). Add is inline and takes seconds. Notify is honest: no SMS, the host tells the guest and can share the tracking link.
7. **Layout editing is a mode.** MANAGER+ press "Edit layout": the canvas shows its grid, tables become draggable and keyboard-movable, and the details panel becomes the table editor. Every drop saves one PATCH; a failed save stays visible with Retry / Revert.
8. **QR codes stay put.** View, download, print (two A4 layouts) and **Rotate** one table on purpose behind a warning. Changing a table's number when it has a printed code warns first.

## 2. Role gating (PRD 05 §2 as UI)

The capability map (`can()`) decides visibility in server loads. ✗ means **not rendered**; "disabled" is only for "allowed but not now" and always carries a reason.

| Control | STAFF | MANAGER | BUSINESS_OWNER / FRANCHISE_OWNER | ACCOUNTANT |
|---|---|---|---|---|
| Floor, stats, details panel (read) | ✓ | ✓ | ✓ | ✓, no actions; customer names masked per PRD 04 ORD-FR-21 |
| Start order, Seat walk-in, Seat party, View order, Take payment, Add items, Print bill | ✓ | ✓ | ✓ | ✗ |
| Set status, End session & free | ✓ | ✓ | ✓ | ✗ |
| Move table (transfer, PRD 04 ORD-FR-42) | ✓ | ✓ | ✓ | ✗ |
| Add / edit table, Edit layout, bulk add, maintenance log | ✗ | ✓ | ✓ | ✗ |
| Delete table | ✗ | ✗ | ✓ (disabled while occupied, with a tooltip) | ✗ |
| QR: view, copy link, download | ✓ | ✓ | ✓ | ✓ (`qr-ordering` on) |
| QR: generate missing, print sheets, rotate | ✗ | ✓ | ✓ | ✗ |
| Reservations: view, stats | ✓ | ✓ | ✓ | ✓ |
| Reservations: create / edit / confirm / seat / complete / no-show / cancel | ✓ | ✓ | ✓ | ✗ |
| Reservations: delete | ✗ | ✓ | ✓ | ✗ |
| Waitlist tab, page and host-rail tab | ✓ | ✓ | ✓ | ✗ (no tab, forbidden on direct URL, no request) |

- **SUPER_ADMIN** is excluded from several table routes server-side; the capability map hides what the manifest denies, so nothing extra is designed.
- **Grace read-only** (`FEATURE_GRACE_READONLY`): every write control stays visible but disabled; one `ReadOnlyNotice` under the header with the billing link; Edit layout disabled with the reason.
- **Feature-disabled:** `tables` off → every tab shows `FeatureDisabledState` (owner link to Settings → Features). `reservations` off → Reservations and Waitlist tabs and the host rail are absent; direct URLs show the feature state. `qr-ordering` off → no QR entries anywhere.

## 3. Workspace frame (all three tabs)

### 3.1 1280 × 800

```
┌ sidebar ┬───────────────────────────────────────────────────────────────────────────────────┐
│         │ Tables                                         ● Live   [# Find table  /]  [⋯]*   │  header 64
│         │ Tue 7 Oct · IST                                                                    │  13/18 muted
│         │ [Floor 6 free] [Reservations 12 today] [Waitlist 5]                                │  PageTabs 48
│         │────────────────────────────────────────────────────────────────────────────────────│
│         │ tab content                                                                        │
```

- **Title** 24/32 semibold; subtitle is the business date and zone label.
- **Live indicator** (`ConnectionIndicator`): on Floor it binds to the tables room (BE-TBL-03); on Waitlist to the `/waitlist` room; on Reservations it is absent (no socket; see §10). Words always: "Live", "Reconnecting · updating every 30 s", "Offline", "Live updates unavailable"; a tooltip gives the last update time.
- **Find table** (Floor only): 200 px `Input` with a `hash` icon, placeholder "Find table", `Kbd` "/". Typing "4" filters the section tabs to the one holding T4 and focuses it; Enter selects it and opens its panel. A miss shows "No table 14" under the field.
- **⋯** (MANAGER+ on Floor): Add table, Add several tables (TBL-FR-18), QR codes (with `qr-ordering`), Host view. Owners also see nothing extra here; Delete lives in the editor.

### 3.2 375 × 812
- Tenant bottom nav stays. Header: title + `⌕` (find, a top sheet) + the Live dot with a text tooltip + ⋯.
- `PageTabs` scroll horizontally with a fade edge; counts stay.

### 3.3 Tablet landscape (1024 × 768, 1180 × 820, 1280 × 800): the host stand
- The tenant sidebar costs 256 px. Two ways to win it back:
  - **Host rail fold:** the rail (§4.4) folds to a 56 px strip with two count badges, so the plan gets the width.
  - **Host view** (⋯ → Host view, or `H`): the floor in the focused shell (`shellFocus`, as the till and KDS), full width, with a 56 px top bar: `≡` (app nav sheet with "Leave host view"), section tabs, legend counts, Live, the clock, Find. Device pref `tables.hostView` remembers it per device. **Decision D1.**

## 4. Floor (`/tables/layout`)

### 4.1 1280: plan + docked panel

```
│ [Main hall 4/8 free] [Patio 2/4] [Bar 0/2]          ○ Free 6  ● Seated 7  ◐ Booked 2  ▨ Out 1   [▦ Plan | ☰ Cards] [Edit layout]* │ 56
│───────────────────────────────────────────────────────────────────────────────┬──────────────────────────────────┤
│   ▫▫          ▫▫            ▫  ▫                                              │ T4 · Main hall          [⋯] [✕]  │
│ ▫┌────┐▫    ▫┏━━━━┓▫     ▫┌──────────┐▫                                       │ Seated 42 min · 4 of 4 seats      │
│  │ T1 │      ┃ T4 ┃       │   T10    │                                        │ Order 6E93  [Preparing] [Unpaid]  │
│  │Free│      ┃42m ┃       │ Booked   │                                        │───────────────────────────────── │
│  │4   │      ┃₹540┃       │ 19:30    │                                        │ 2  Masala dosa   Large   ✓ Ready │
│ ▫└────┘▫    ▫┗━▬▬┛▫     ▫└──────────┘▫                                       │ 1  Paneer tikka         ◔ Prep   │
│   ▫▫          ▫▫            ▫  ▫                                              │ 1  Lime soda            ○ Queued │
│        ◯ T2 free      ⬭ T3 seated 1h 12 ⚑                                    │ [+ Add items]                    │
│                                                                               │ Subtotal ₹520 · CGST · SGST      │
│                                                                               │ Total ₹540.00 · Due ₹540.00      │
│                                                                               │ Today at T4: 20:30 Arjun · 2     │
│                        ~ 780 (canvas fit)                                     │ [Print bill] [Take payment ₹540] │
│                                                                               │           ~ 400                   │
```

- **Toolbar row (56):**
  - **Section tabs:** chips (48 px, `SegmentedControl` style with counts) "Main hall 4/8 free". One tab per `position.section`; tables without a section go under "Floor". With one section the tabs hide and the count joins the legend. Device pref `tables.section` remembers the last tab.
  - **Legend with counts** from `GET /tables/stats` (TBL-FR-04): `○ Free 6 · ● Seated 7 · ◐ Booked 2 · ▨ Out 1` (Out = maintenance + out of service). Each item is a toggle that dims the other states on the plan (a highlight filter, not a hide), `aria-pressed`. A failed stats call shows "—" counts with a warning icon and Retry in its tooltip; the plan still renders.
  - **View switch:** `SegmentedControl` Plan / Cards with icons (device pref `tables.layout.view`, default Plan from 640 px, Cards below).
  - **Edit layout** (MANAGER+, outline): enters §4.5.
- **Canvas:** a 3:2 surface (`muted/40` in light, `muted/30` in dark, radius 20, no border) that **fits the available width and height** (letterboxed, centred). Positions are the stored 1200 × 800 canvas units; tiles are HTML buttons absolutely positioned in percentages, so text stays crisp and accessible. No pan or zoom at ≥ 640.
- **Panel:** 400 px docked on the right at ≥ 1280; the canvas re-fits. Closed by ✕, Esc or selecting the same table again. Below 1280 it is a right `Sheet` (§4.3).

### 4.2 The table tile (plan)

```
 Free (4 seats, square)      Seated (occupied)           Booked (reserved)          Out of service
  ▫  ▫                        ▪  ▪                        ▫  ▫                       ░  ░
▫┌──────┐▫                 ▪┏━━━━━━┓▪                  ▫┌──────┐▫                ░┌──────┐░
 │ T1   │                   ┃ T4   ┃                    │ T10  │                   │▨T7 ▨▨│
 │ Free │                   ┃ 42 m ┃  ← time 15 tabular  │Booked│                   │ Out  │
 │      │                   ┃ ₹540 ┃  ← bill 13 tabular  │19:30 │                   │      │
▫└──────┘▫                 ▪┗▬▬▬▬━━┛▪ ← turn bar 3 px   ▫└──────┘▫                ░└──────┘░
  ▫  ▫                        ▪  ▪                        ▫  ▫                       ░  ░
```

- **Footprint** (canvas units, then scaled): by shape × capacity band:
  - square: ≤2 → 80 × 80, ≤4 → 100 × 100, ≤6 → 120 × 120;
  - rectangle: ≤4 → 140 × 90, ≤6 → 180 × 90, ≤8 → 220 × 100, > 8 → 260 × 110;
  - round: ≤2 → 80, ≤4 → 100, ≤6 → 120, > 6 → 140 diameter;
  - oval: as rectangle with full radius.
  - At 1280 with the panel open the canvas scale is about 0.62, so a 4-seat square is 62 px and its hit area is padded to ≥ 48. Min rendered tile 48 px; if the scale would go below, the plan shows "Zoomed out · Show cards" hint and the Cards view is suggested.
- **Chairs:** 10 × 6 unit rounded marks around the tile, one per seat up to 2 per side on squares / rounds and 4 per long side on rectangles; beyond that the side shows one long bar. Chairs are `border` on free, `primary/35` on seated, `info/35` on booked, `muted-foreground/20` on out. Decorative (`aria-hidden`).
- **Text inside** (only what fits; the panel has the rest):
  - **Name** 15/20 semibold tabular (`displayName` if ≤ 4 characters else `tableNumber`), always.
  - **Status word** 12/16: "Free", "Seated", "Booked", "Out", "Not saved" in edit mode. Seated tiles replace the word with the time: the time *is* the status there, and the accessible name says "T4, seated 42 minutes, ₹540 running".
  - **Seated:** time since `currentSession.startedAt` ("42 m", "1 h 12"), then the bill `currentTotal` in ₹ without paise ("₹540"; "—" when `null`, never ₹0). "No order" for a session with no order (waitlist seat or walk-in). 2-seat tiles show only the time.
  - **Booked:** the booking time ("19:30") for `reserved`; an available table with a later booking today shows "Booked 20:00" under "Free" (TBL-FR-45).
  - **Out:** "Out" with a 6 px diagonal hatch (`repeating-linear-gradient` of `border` on `muted`).
- **Surfaces:**
  - Free: `card`, 1 px `border`.
  - Seated: `primary-soft`-like fill (`primary/10`) with a 1.5 px `primary` border; text `foreground`. This is the only saturated state.
  - Booked: `info-soft` fill, `info` 1 px border, `info-soft-foreground` text.
  - Out: `muted`, hatch, `muted-foreground` text.
  - Selected: 3 px `ring` outline offset 3 px plus a 4 % scale; others stay put.
  - Legend highlight dims non-matching tiles to 35 % opacity.
- **Turn bar:** 3 px along the inside bottom edge (inside the radius) on seated tiles: width = elapsed / turn time, capped at 100 %. Turn time = `settings.defaultTurnoverTime`, else 90 min (`TURN_DEFAULT_MIN` in `@ocopus/domain`). `primary` until the turn, then `warning`, and the time text turns `warning-soft-foreground` with a 12 px `late` icon. **[PRD]** The bar is decorative; the words carry it.
- **Live change:** a tile whose status changed on refetch gets a 600 ms `primary/8` tint pulse (none under reduced motion). New tiles fade in.

### 4.3 Details panel (TBL-FR-44, -07, -08, -45)

Same component as a docked panel (≥ 1280) and a right `Sheet` 400 px (768–1279) or a bottom sheet with a grabber (< 768, up to 92 % height). Header, then sections separated by hairlines, then a sticky footer with at most two buttons (primary right, 48 px).

**Header (all statuses):** "T4" 20/28 semibold + section 13 muted; a line "4 seats · Seated 42 min" or "4 seats · Free"; ⋯ menu; ✕.

| Status | Body | Footer |
|---|---|---|
| **Occupied with an order** | Order line "Order **6E93**" (link) + order status and payment badges ("Unpaid", "Part paid ₹200", "Paid"); guest name (masked for ACCOUNTANT); the item lines from `GET …/orders/:orderId` using the orders `OrderLines` anatomy compacted to 48 px rows: qty, name, picks muted, `ItemStatusGlyph` + word; **+ Add items** (outline; opens the Add items sheet from the order page, `MenuArea` + `ModifierPanel`, PRD 04 ORD-FR-38); totals strictly from `pricing` (subtotal, discount, service charge, CGST/SGST collapsed with a disclosure, Total, Paid, **Due**); **Today at T4** (other bookings, ≤ 3) | [Print bill] (outline, receipt per ORD-FR-67) · [**Take payment ₹540.00**] primary (the shared `PaymentPanel` in a Sheet); when paid in full: [Open order] · [**End & free table**] |
| **Occupied, no order** (waitlist seat, walk-in) | "Seated 12:40 · no order yet", guests if known, the guest name when seated from the list | [End & free] (outline) · [**Start order**] (POS `?table=`) |
| **Available** | "Free · 4 seats"; Today at T4 (≤ 3 bookings, each with time, name, party, status); a warning row when the next booking is within the turn time: "Booked 19:30 — a party seated now may overrun it" (`warning` text) | [Seat walk-in] (outline) · [**Start order**] |
| **Reserved** | The matching booking(s) for today (TBL-FR-08): time, name, party, notes (`note` icon, `warning` text for allergies is the guest's words only), status; several → radio rows | [Set free] (outline, only when no booking matches) · [**Seat party**] |
| **Maintenance / out of service** | Status word, the last maintenance entry (TBL-FR-16), "Add note" (MANAGER+) | [**Set available**] |

- **⋯ menu:** Move to another table (STAFF+, occupied with order; the orders `TableMoveSheet`), Set status… (TBL-FR-11; a small Dialog with radio rows Available / Maintenance / Out of service, confirm for Out of service), View QR (with `qr-ordering`), Edit table (MANAGER+, enters §4.5 with this table selected), Open order.
- **Seat walk-in:** a compact popover (Dialog at < 768): "Guests" `QuantityStepper` (1..capacity, default capacity ≤ 4 else 2) + optional name, then [Seat] → `POST …/session/start {customerCount}` (BE-TBL-06 path). Toast "T1 seated · Start order" with the action. **[PRD]**
- **Seat party** on a reserved table: one booking → `POST /reservations/:id/seat {tableId}` immediately; several → pick one first. On success the panel turns into "Occupied, no order" with Start order primary.
- **End & free** (`POST …/session/end`):
  - with an unpaid or part-paid order → `ConfirmDialog`: "Order 6E93 still has ₹540.00 due. Free T4 anyway? The order stays open in Orders." [Keep table] [Free table] (TBL-FR-09);
  - with no order or paid in full → no dialog; it frees at once with an undo toast "T4 is free · Undo (5)" that re-seats by `session/start` within 5 s (T05). **[PRD]**
- **Data:** the order is read through `currentSession.orderId` and refetched with TBL-FR-05 and on `order:updated` for that id. Loading: line skeletons mirroring 3 rows and the totals. Order 404 (moved / deleted): "This order moved or was closed" + [Refresh table].
- **Kitchen status words** come from the domain `ITEM_STATUS_META` (Queued / Preparing / Ready / Served / Cancelled).

### 4.4 Host rail (≥ 1024, `reservations` enabled)

```
┌ Up next ────────────── [⟨] ┐
│ [Bookings 6] [Waitlist 5]   │  SegmentedControl, 48
│ ─────────────────────────── │
│ 19:00  Priya S.         4   │  row 64: time 17 tabular · name 15 · party
│        T6 · Confirmed  [Seat]│
│ 19:15  Arjun K.  Late 6 m 2  │  warning text
│        No table        [Seat]│
│ ─────────────────────────── │
│ + New booking                │
└─────────────────────────────┘   320 px, folds to a 56 px strip with the two counts
```

- **Bookings tab:** today's `pending` + `confirmed` from `GET /reservations?date=<business today>&status=…` sorted by time (the "Next up" source), then a "Seated today" disclosure. Each row: time, name, party, table or "No table", status / Late. Primary per row: **Seat** (or Confirm for pending, with Seat in ⋯). "+ New booking" opens the reservation sheet (§5.4).
- **Waitlist tab:** the live queue (§6 anatomy, compact): position, name, party, waited / quoted, Notify or Seat. "+ Add to waitlist" opens the add sheet.
- **Tap-to-seat (seating mode):** pressing Seat on a rail row (or on the reservations / waitlist pages at ≥ 1024 when the floor is open in this tab) puts the plan in **seating mode**:
  - a banner over the canvas: "Seating Priya S. · 4 guests — pick a table" [Cancel] (Esc);
  - tables that fit (TBL-FR-26 suitability: capacity ≥ party, within min/max party, reservable, `available` or `reserved` for a booking, `available` for the waitlist) keep full opacity and get a 2 px dashed `primary` outline; others dim to 35 % and aren't selectable; the booking's own pre-assigned table is pre-selected;
  - tap a table → an inline confirm in the banner "Seat at T6?" [Seat] → `POST …/seat` or `PATCH …/waitlist/:id/seat`;
  - "Show all tables" in the banner overrides suitability with a `warning` line ("T2 has 2 seats for 4 guests");
  - no table fits → the banner says "No free table fits 6 · Show all tables".
- Fold state is device pref `tables.hostRail` (default open at ≥ 1280, folded at 1024–1279).
- Without `reservations` the rail is absent; the plan takes the width.

### 4.5 Edit layout (MANAGER+, ≥ 768 only; TBL-FR-42, -43)

```
│ Editing layout · Main hall   Drag tables or use the arrow keys        [+ Add table]  [Done] │  banner 56, muted surface
│ ┌ dotted 20-unit grid ──────────────────────────────────────────────┐ ┌ T4 ──────────────────┐ │
│ │     ┌────┐                                                         │ │ Name     [Window 4 ] │ │
│ │     │ T4 │ ← selected, 3 px ring, drag handle cursor               │ │ Number   [T4       ] │ │
│ │     └────┘  ⚠ Not saved  [Retry] [Revert]                          │ │ Seats    [− 4 +]     │ │
│ │                                                                    │ │ Shape    ▢ ◯ ▭ ⬭     │ │
│ └────────────────────────────────────────────────────────────────────┘ │ Section  [Main hall▾]│ │
│                                                                         │ [Delete]* [Cancel][Save]│
```

- **Entering:** the toolbar becomes a `muted` banner with the section name and the hint; status colours fade to neutral (every tile shows only its name and seats) so the room's shape reads; the canvas draws a dotted grid every 20 units (`border` dots, 1 px). The host rail folds.
- **Dragging:** pointer or touch on a tile drags it (touch: after 150 ms hold, so scrolling the page still works on tablets); the tile follows at 60 fps (transform only), snaps to 20 units, stays inside the canvas and doesn't overlap another tile (the drop target shows `destructive` outline and "Overlaps T5" when it would; dropping there returns the tile). Drop → one `PATCH /tables/:id {position}`; the tile shows a 16 px spinner corner while in flight.
- **Failed save:** the tile stays where dropped with a `warning-soft` chip "Not saved" and [Retry] [Revert] under it (TBL-FR-42). Done with unsaved moves → `ConfirmDialog` "2 moves didn't save. Leave anyway?" [Stay] [Discard moves].
- **Keyboard (TBL-FR-43):** Tab order by table number; Space / Enter picks up (tile lifts: shadow-sm + ring), arrows move one grid step, Shift+arrow 5 steps, Enter drops and saves, Esc cancels with no request. A `LiveRegion` announces "Picked up T4", "T4 row 3, column 5", "T4 saved" / "T4 not saved".
- **Inspector (the panel):** selecting a tile in edit mode turns the details panel into the table editor (deep copy; Save commits, Cancel discards; TBL-FR-10):
  - `Field` Name (required), Number (required; server duplicate error on the field), Seats `QuantityStepper` 1–50, Shape (4 icon radio cards, 48 px), Section `Combobox` with "Create 'Rooftop'";
  - Reservable `Switch` and Min / Max party (collapsed "Booking rules" disclosure), Turn time `Select` 45 / 60 / 75 / 90 / 120 / 150 min;
  - **Number change warning** when the table has a QR code: "Printed QR codes for T4 point to its number. Changing it to T14 stops them working; reprint after saving." (`warning` Alert, shown until BE-TBL-05's stable URL ships, then removed) **[API]**;
  - Delete (owners only, destructive ghost, disabled while occupied with "Free the table first"; `ConfirmDialog`).
- **Add table:** a new tile appears at the free-slot position in the current section (TBL-FR-12) with the inspector open and the next number suggested ("T13"); nothing is created until Save.
- **Below 768:** no Edit layout control; the ⋯ shows "Arrange tables on a tablet or computer" as disabled text. Add / edit via the inspector still works in Cards view (as a sheet).

### 4.6 Cards view (and every phone by default)

```
1280                                                 375
│ Main hall · 4 of 8 free                          │ │ Main hall · 4 of 8 free           │
│ ┌──────┐ ┌──────┐ ┌──────┐ ┌──────┐ ┌──────┐     │ │ ┌───────────────┐┌──────────────┐ │
│ │T1    │ │T4  ● │ │T10 ◐ │ │T2    │ │T7  ▨ │     │ │ │T1             ││T4      42 m  │ │
│ │Free  │ │42 m  │ │19:30 │ │Free  │ │Out   │     │ │ │Free · 4 seats ││₹540 · Unpaid │ │
│ │4 seats│ │₹540  │ │Priya·4│ │Booked│ │      │     │ │ │               ││▬▬▬▬▬━━━      │ │
│ └──────┘ └──────┘ └──────┘ │20:00 │ └──────┘     │ │ └───────────────┘└──────────────┘ │
```

- The till's `TableTile`, extended (§12): statuses free / occupied / reserved / unavailable, a booking line, a turn bar and a "no order" variant. 152 × 112 at ≥ 1024 (auto-fill grid, gap 12), 2 columns at 375 (tiles 160 × 104).
- Grouped by section with a 15/20 semibold header and "4 of 8 free"; filters in a row above: search (name/number), status `Select`, sort `Select` (Number · Longest seated · Highest bill; TBL-FR-06; device pref).
- Tapping a tile opens the same details panel / sheet.

### 4.7 Phones (375)
- Default view **Cards** (device pref honoured if the user picks Plan). **[PRD]**
- Plan on a phone: fit-to-width with **pinch-zoom and pan** (1×–3×), a "Fit" button, no chairs below 0.5 scale. Tapping a tile opens the bottom sheet.
- The legend collapses into the section header line ("6 free · 7 seated · 2 booked · 1 out").
- No host rail; Reservations and Waitlist are their own tabs.

## 5. Reservations (`/tables/reservations`)

### 5.1 1280: Today, list view

```
│ ┌ Next up ─────────────────────────────────────────────────────────────┐                       │
│ │ 19:00 · in 18 min   Priya Sharma · 4 guests · T6 · Confirmed     [Seat] │  the one card (R12)   │
│ └───────────────────────────────────────────────────────────────────────┘                       │
│ Today 18 · Upcoming 42 · Pending 3 · Confirmed 15 · Cancelled 2                                 │  StatStrip, compact
│ [Today][Upcoming][Past][All]   ‹ Tue 7 Oct ›  [📅]   [Status: Active ▾] [⌕ Name or phone]  [☰ List | ▤ Timeline] [+ New booking] │
│─────────────────────────────────────────────────────────────────────────────────────────────────│
│ 19:00 · 3 bookings · 11 guests                                                                  │  slot header 13 muted
│ 19:00  Priya Sharma      +91 98•••• 3210   4   T6     Confirmed    ✎ Window seat   [Seat]  ⋯   │  56 rows
│ 19:00  Rohan Mehta       +91 99•••• 1122   2   —      Pending                      [Confirm] ⋯ │
│ 19:15  Arjun K.          —                 5   T10    Confirmed  ⚑ Late 6 min      [Seat]  ⋯   │
│ 20:30  Neha Gupta        …                 2   T4     Seated 20:31                 [Complete] ⋯│
│ Showing 1–20 of 64                                                     ‹ 1 2 3 4 ›             │
```

- **Next up card** (TBL-FR-46): the earliest today `pending`/`confirmed`; "in 18 min" relative, or "Late 6 min". Seat (primary 48), plus Confirm for pending. Empty: "No more bookings today" in muted text in the card's place. ACCOUNTANT sees it without actions.
- **StatStrip** (compact: label 13 muted, figure 20/28 tabular, inline): from `/reservations/stats` (TBL-FR-23); "—" with Retry per figure on failure.
- **Filters (URL state, TBL-FR-21):**
  - Preset `SegmentedControl`: Today · Upcoming · Past · All. Today shows a **date stepper** `‹ Tue 7 Oct ›` and a calendar popover (new `DateInput`), so any single day can be viewed (`?date=`); stepping off today shows a "Today" link.
  - Status `Select`: Active (pending + confirmed + seated, default for Today/Upcoming), All, and each status including No-show.
  - Search name or phone → server (`q`, BE-TBL-02) **[API if absent]**.
  - View switch List / Timeline: Timeline only when one day is shown and the width is ≥ 1024; otherwise disabled with a tooltip "Timeline shows one day".
- **Rows (`DataTable` server mode, 56 px comfortable):**
  - Time 17/24 semibold tabular; slot headers group rows by `reservationTime` (Today and single-day views only; Upcoming groups by date "Wed 8 Oct · 9 bookings · 26 guests").
  - Name 15/20; phone 13 muted, full (STAFF+ screens, TBL-FR-40); email in the detail only.
  - Party with a `customers` icon; Table name or "—"; a deleted table reads "Table removed" in `warning` (edge case 2).
  - Status `StatusBadge` from `RESERVATION_STATUS_META`: Pending (`warning-soft`), Confirmed (`info-soft`), Seated (`primary` soft), Completed (`muted`), Cancelled (`muted`, struck time), No-show (`destructive-soft`).
  - **Late:** confirmed / pending 15 min past the time → `⚑ Late 6 min` in `warning` text (`LATE_AFTER_MIN` 15). **[PRD]**
  - Notes: first 32 characters with a `note` icon, full in the expansion.
  - **One verb** per row from `RESERVATION_ACTIONS` (TBL-FR-24): pending → Confirm; confirmed → Seat; seated → Complete; terminal → none. ⋯ holds the rest that are legal now: Seat (pending), Edit, No-show, Cancel…, Delete* (MANAGER+), Copy phone.
  - Row click / `→` expands inline (R17): notes, special requests, source, created / confirmed / seated / completed / cancelled times and reason (TBL-FR-29), [Edit].
- **Past:** sorted newest first (BE-TBL-02); verbs none except ⋯ Edit for same-day corrections.
- **Empty:** "No bookings yet" + New booking (when none at all), versus "No bookings match. Clear filters" (TBL-FR-30). Today with none: "Nothing booked for today."

### 5.2 1280: Timeline (one day)

```
│             17:00   17:30   18:00   18:30   19:00   19:30 ┊ 20:00   20:30   21:00   21:30   22:00 │  sticky 40, 30-min labels, 15-min ticks
│ No table · 2  ┌Rohan M · 2 ┐            ┌Arjun K · 5 ⚑┐   ┊                                       │  unassigned lane
│ MAIN HALL 8   ─────────────────────────────────────────────┊──────────────────────────────────────│  section header, covers booked
│ T1 · 4        ░░░░ closed ░░                ┌Priya S · 4 · Confirmed──────┐                      │
│ T4 · 4        ▓▓▓ Seated walk-in · 42 m ▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓┊▓▓▓▓┐  ┌Neha · 2 ───────┐            │  overrun warning
│ T6 · 6                     ┌Kapoor · 6 · Pending ┄┄┄┄┄┄┐  ┊                                      │  dashed = pending
│ T10 · 8                                                   ┊ (hover: + New booking 20:00)         │
│ PATIO 4  ...                                               ┊ now line, primary 2 px + "19:42" chip │
```

- **Rows:** tables grouped by section (header shows section name and booked covers), 48 px each; name + seats in a 120 px sticky column. A top **No table** lane holds unassigned bookings (stacked when they overlap).
- **Time axis:** from the business's opening time to closing for that date (business hours), else 10:00–24:00; 30-min labels, 15-min ticks; closed periods hatched (T08). Horizontal scroll with the axis and the table column sticky; on open, scrolls so "now − 1 h" is at the left on today, else the first booking.
- **Bars** (cards: discrete objects; radius 10; 40 px tall; text "Name · party · status" truncating, time in the tooltip and accessible name):
  - Pending: `card` with a 1.5 px dashed `info` border.
  - Confirmed: `info-soft` fill, `info` border.
  - Seated: `primary/12` fill, `primary` border.
  - Completed: `muted`, `muted-foreground` text.
  - Cancelled / no-show: hidden; a "Show cancelled" `Switch` reveals them struck.
  - Length = `duration` ?? 90 min.
  - **Current sessions** from `GET /tables` draw as `primary/12` bars with a hatched tail from `startedAt` to `startedAt + turn`, labelled "Seated · 42 m" (walk-ins and seated bookings alike, deduplicated with the seated reservation).
  - **Overlap:** when a current session's projected end passes a booking's start on the same table, both get a 1.5 px `destructive` outline and the booking reads "Overlaps · T4 still seated" in its tooltip and its row in the list. **[PRD]**
- **Now line:** 2 px `primary` with a time chip at the top (today only), moving each minute.
- **Interactions:** click / Enter a bar → the booking detail `Sheet` with its verbs (same set as the list). Click an empty cell (STAFF+) → New booking prefilled with that table, date and the cell's 15-min time; the hovered cell shows "+ 19:30" in `primary` text (T07). Arrow keys move a cell cursor (↑/↓ table, ←/→ 15 min), Enter creates there; Tab moves between bars in time order.
- **No drag to move or resize at launch.** Edit changes time and table.

### 5.3 375: list only

```
│ ┌ Next up ──────────────────────┐ │
│ │ 19:00 · in 18 min       [Seat]│ │
│ │ Priya Sharma · 4 · T6         │ │
│ └───────────────────────────────┘ │
│ [Today][Upcoming][Past][All] →    │  chips scroll
│ ‹ Tue 7 Oct ›        [Filters 1]  │
│ 19:00 · 3 bookings · 11 guests    │
│ 19:00  Priya Sharma          4    │  row 1: time, name, party
│ T6 · Confirmed · ✎ Window  [Seat] │  row 2: table, status, note, 48 px verb
│───────────────────────────────────│
│                     [+ New booking]│  floating 56 px button above the bottom nav
```

- Stats become a single scrolling line under the title. Filters (status, search) in a "Filters" bottom sheet. Rows tap to a detail bottom sheet; the verb and ⋯ are separate 48 px targets.

### 5.4 New / edit booking (Sheet 480 right; full-height sheet at 375)

- **Fields** (`Field` + one zod schema from `packages/validation`, TBL-FR-25):
  - Guest name (required, trimmed); Phone (`Input` with a fixed "+91" prefix, E.164 on blur; optional); Email (optional, collapsed under "Add email");
  - Date (`DateInput`, business date key, min today for new) and Time (`TimeInput` 24 h, 15-min steps; quick chips for the next 4 slots on today);
  - Party: chips 1–8 and "More" → `QuantityStepper` to 50;
  - Duration `Select` 60 / 90 / 120 / 150 / 180 min (default 90, the API default);
  - Table: the suitable tables as 48 px chips "T6 · 6 seats" with "Any table" first (TBL-FR-26) and "Show all tables" (then a `warning` line for each unsuitable pick); a table with a conflict that day shows "Booked 19:00–20:30" muted under its chip;
  - Notes `Textarea` with a 0/500 counter.
- **Errors:** client-side per field; 409 overlap → the server message on the Table field ("T6 is booked 19:00–20:30") with the chips refreshed; 400 "Table not found" → refetch tables, clear the pick (TBL-FR-25); other 400 `details` mapped per FND-FR-43.
- **Footer:** [Cancel] [Save booking] (primary). New bookings are created `pending`; a "Confirm now" `Checkbox` (default on for phone bookings) also calls confirm after create. **[PRD]**
- Forms clear on close and never persist (TBL-FR-40).

### 5.5 Lifecycle dialogs
- **Seat** (TBL-FR-24, -26): at ≥ 1024 with the floor available → tap-to-seat on the plan inside a Sheet showing the section tabs and plan (or the host rail if the user is on Floor); else the table picker Sheet (the `TableTile` grid filtered by suitability, pre-assigned table selected, "Show all tables"). Then the success state in the sheet: "Priya seated at T6" [Start order] [Done].
- **Cancel:** Dialog with reason chips (Guest cancelled · No reply · Restaurant closed · Other) filling an optional reason, [Keep booking] [Cancel booking] (destructive).
- **No-show:** `ConfirmDialog` "Mark Priya as a no-show? This frees T6 for tonight." [Back] [No-show].
- **Complete:** no dialog; toast "Completed".
- **Delete (MANAGER+):** `ConfirmDialog`, destructive.
- **Illegal transition 400:** server message as a toast + refetch (TBL-FR-39). **Two hosts seat the same booking:** the second gets the 400; "Already seated by someone else" + refetch (edge case 1).

## 6. Waitlist (`/tables/waitlist`)

### 6.1 1280

```
│ 5 waiting · 2 notified · next quote about 15 min                       ● Live   [Share tracker info] │
│ ┌ Add a party ────────────────────────────────────────────────────────────────────────────────────┐ │  inline form row, not a card: a muted band
│ │ Party (1)(2)(3)(4)(5)(6)(7)(8+)   Name [            ]  Phone +91 [          ]  Note [       ] [Add]│ │
│ └─────────────────────────────────────────────────────────────────────────────────────────────────┘ │
│ #1 ▌ Kapoor family        6   Waiting 22 min · quoted ~15     +91 98•••• 3210  "by the window"  [Notify] [Seat] ⋯ │  64 rows
│ #2   Arjun K.             2   Waiting 14 min · quoted ~20                                        [Notify] [Seat] ⋯ │
│ #3   Neha G.              4   Notified 3 min ago · waited 18 min                                 [Seat]         ⋯ │
│ #4   Rahul                3   Waiting 2 min · no quote yet                                       [Notify] [Seat] ⋯ │
```

- **Header line** from the current queue (TBL-FR-37): waiting, notified, next estimate ("—" when null). `ConnectionIndicator` bound to the `/waitlist` room (TBL-FR-32).
- **Add (TBL-FR-34):** a `muted/50` band (not a card) under the header, always visible on ≥ 1024: party chips 1–8 (48 px round, `OptionGroup` round) and "8+" → stepper to 50; Name (required); Phone (+91 prefix, optional); Note (optional, ≤ 500, single line with a counter on focus); [Add] primary. Enter in any field adds. Success: toast "Kapoor family added · #5 in line", the form clears and Name refocuses.
- **Rows (64 px, `divide-y`):**
  - Position "#1" 15 tabular; position 1 gets a 3 px `primary` left bar (highlight, not colour-only: "#1" is the text).
  - Name 15/20 semibold; party with the `customers` icon.
  - **Wait line:** "Waiting 22 min · quoted ~15" (T10). Waited text: `foreground` normally, `warning-soft-foreground` within 5 min of the quote, `destructive` past it (`QUOTE_WARN_MIN` 5). No quote → "no quote yet". Notified rows: "Notified 3 min ago · waited 18 min", the notified part `warning` after 10 min (`NOTIFIED_WARN_MIN` 10). **[PRD]**
  - Phone 13 muted, full; note in quotes, muted, truncated.
  - Status shown by the wait line's words plus a `Badge` "Notified" (`info-soft`) on notified rows.
  - **Verbs (TBL-FR-35):** waiting → [Notify] (outline) + [Seat] (primary); notified → [Seat] (primary). ⋯: Copy tracking link, Share link (Web Share API on devices that have it: opens the phone's share sheet so the host can send it via WhatsApp themselves), Cancel, No-show.
  - **Notify:** marks notified; toast "Marked as notified — tell the guest in person. Their tracking page shows their table is ready." (exact PRD copy; nothing mentions SMS).
  - **Cancel / No-show:** the row collapses and a toast "Kapoor family removed · Undo (5)" counts down (T05); the request is sent after 5 s unless undone (PRD allows the delayed-request undo). Leaving the page during the countdown sends it.
  - **Seat (TBL-FR-36):** with `tables` → the table picker (Sheet with the suitable `available` tiles; at ≥ 1024 with the plan in a host-rail context, tap-to-seat) → `PATCH /waitlist/:id/seat {tableId}`; success sheet "Kapoor family seated at T10 · no order yet" [Start order] [Done]. Without `tables` → seats immediately with an undo toast.
  - Per-row busy: the verbs become a `Spinner` + the action word ("Seating…"); a `waitlist:updated` replacing the queue keeps the row's busy state until its own request resolves (edge case 10).
- **Live arrival:** a new row slides in with a `primary/8` tint (600 ms); removed rows fade out (160 ms).
- **Empty:** "No one waiting. Add a party when the floor is full." with Name focused in the add band.

### 6.2 375

```
│ 5 waiting · 2 notified    ● Live │
│ #1 Kapoor family            6    │  row 1: position, name, party
│ Waiting 22 min · quoted ~15      │  row 2: wait line (tone)
│ [Notify]            [Seat]       │  row 3: two 48 px buttons, Seat right (thumb)
│──────────────────────────────────│
│                [+ Add a party]   │  56 px floating button above the bottom nav
```

- Add opens a bottom sheet: party chips in a 4 × 2 grid of 56 px, Name, Phone, Note, sticky [Add to waitlist].
- ⋯ per row is a 48 px icon button at the right of row 1.

### 6.3 Tracking link (TBL-FR-38)
- Copy puts the absolute public URL (`PUBLIC_SITE_ORIGIN` + `/waitlist/track/:token`) on the clipboard with a "Link copied" toast. "Share tracker info" in the header opens a small Dialog explaining what the guest sees, with a sample QR of the business's waitlist landing **only if PRD 19 provides one**; otherwise the button is absent. **[PRD]**

## 7. QR codes (`/tables/qr`, MANAGER+; `qr-ordering` on)

### 7.1 Page (from Floor ⋯ → QR codes; a sub-route under the Floor tab with a back link)

```
│ ← Floor                                                                                        │
│ QR codes                       12 of 14 tables have a code     [Generate missing (2)] [Print ▾] │
│ [All sections ▾]  [Download links (CSV)]                                                       │
│ ┌──┐ T1 · Main hall     …/order/masala-junction/T1    Created 3 Oct    [Copy] [Download] ⋯       │  56 rows, 40 px QR thumb
│ └──┘                                                                                           │
│ ┌──┐ T4 · Main hall     No code yet                                    [Generate]               │
```

- QR thumbnails render locally from the stored URL (`QrCode` from `packages/ui`), not from `dataUrl`.
- **Generate missing** → `POST /qr/tables/all` (missing only), then refetch; toast "Created 2 codes. Existing codes didn't change."
- **⋯ per row:** View (the T12 dialog), Print this table, **Rotate code…**.
- **Rotate:** `ConfirmDialog`, destructive: "Rotate T4's code? Printed codes for this table will stop working. Reprint and replace them." [Keep code] [Rotate code] → BE-TBL-05; success toast with [Print new code].

### 7.2 Table QR dialog (T12)
480 px Dialog (bottom sheet at 375): title "T4 · QR code"; a 240 px QR on the `scan-paper` well with "Scan to order" under it in `scan-ink`; the URL in mono 13 with `CopyButton`; [Download PNG] [Print]. STAFF and ACCOUNTANT see this view only (no Generate / Rotate).

### 7.3 Print route (`/tables/qr/print?layout=tent|sticker&section=&ids=`)
- A print-only page in the focused shell: a toolbar (Layout `SegmentedControl` Tent / Sticker, Section `Select`, [Print]) hidden under `@media print`.
- **Tent:** A6 portrait cells, 4 per A4 (2 × 2), cut marks; each: business logo (if set) + name 14, "Scan to order" 24 semibold, QR 60 mm, table name 40 bold, the short URL 9 mono, "Pay at the table or the counter" 10 muted.
- **Sticker:** 60 × 60 mm, 12 per A4 (3 × 4): QR 44 mm + table name 14 bold.
- Black on white always, ignores dark mode; all user text escaped (Svelte text nodes only; XSS test with `<b>x</b>`).

## 8. States (00 §6.1), per section

| Section | loading | error | forbidden | feature-disabled | empty | other |
|---|---|---|---|---|---|---|
| Floor plan | the canvas surface with a 4 × 3 grid of 100-unit tile skeletons (positions aren't known before the first load), the toolbar's tabs and legend as skeletons | ErrorState in the canvas + Retry; previous plan kept with "Not updated since 19:42" when stale | — | `tables` off | "No tables yet" + Add table (MANAGER+), or "Ask a manager to add tables" | grace read-only; offline: stale marker, actions disabled |
| Stats / legend | count skeletons (24 × 16) | "—" counts + Retry tooltip | — | — | zeros are data | — |
| Details panel | header + 3 line skeletons + totals skeleton | per-part ErrorState (order failed: table actions still shown) | actions hidden (ACCOUNTANT) | — | "Free · 4 seats" | order moved / closed; no order yet |
| Host rail | 4 row skeletons per tab | row-area ErrorState + Retry | Waitlist tab absent for ACCOUNTANT | absent with `reservations` off | "No more bookings today" / "No one waiting" | socket reconnecting: the Waitlist tab count shows a `warning` dot + "Updating every 15 s" |
| Reservations list | `DataTable` skeleton rows (time, name, party, table, status columns) | ErrorState + Retry, filters kept | — | `reservations` off | none at all vs no matches vs nothing today | Late rows; table removed |
| Timeline | sticky axis + 8 row skeletons with 2 bar skeletons | ErrorState in the grid | — | — | "Nothing booked on Wed 8 Oct" over the empty grid (empty cells still create) | overlaps |
| Next up | card skeleton | the card shows "Couldn't load · Retry" | — | — | "No more bookings today" | — |
| Waitlist | 5 row skeletons | ErrorState + Retry (poll keeps trying) | ForbiddenState for ACCOUNTANT, no request | `reservations` off | "No one waiting…" | refused socket: indicator says why; `FEATURE_GRACE_READONLY` add band disabled |
| QR page | row skeletons with 40 px squares | ErrorState | ForbiddenState (STAFF on direct URL) | `qr-ordering` off | "No tables yet" | generating: button spinner |

Codes (TBL-FR-39, 00 §7): `RATE_LIMITED` disables the control with a countdown; 409 without code → server message + refetch; `BUSINESS_SUSPENDED` → the blocked screen.

## 9. Motion
- Panel and sheets slide 16 px + fade, 200 ms ease-out (as the till).
- Tile status change: 600 ms `primary/8` pulse; selection scale 1.04 over 120 ms.
- Drag: transform only, no transition while dragging; drop snaps over 80 ms.
- Waitlist row in / out: tint 600 ms, fade 160 ms. Undo countdown drains a 2 px underline in the toast.
- Timeline now line moves without animation each minute.
- `prefers-reduced-motion`: fades only (100 ms), no pulses, no scale.

## 10. Realtime and polling

| Screen | Source | Events → action | Fallback poll (not live) | Also |
|---|---|---|---|---|
| Floor (plan, cards, panel, host rail bookings) | `business:<id>` room via the client-core socket manager (BE-TBL-03 `table:updated`, plus `order:created` / `order:updated` / `order:completed`) | coalesced 400 ms → uncached refetch of `tables` + `tableStats`; `order:updated` for the panel's order id → refetch that order; `table:updated` also invalidates today's reservations (a seat changes both) | 30 s while visible | focus / visibility → immediate refetch (TBL-FR-05) |
| Waitlist page and host-rail Waitlist tab | `/waitlist` namespace, `business:<id>` (new `waitlistSocketManager` in client-core, same `createSocketManager`) | `waitlist:updated` → replace the queue (full payload) | 15 s uncached `GET /waitlist/active` while not live or refused for a non-auth reason (TBL-FR-33) | on reconnect: one refetch; `FORBIDDEN` / `UNAUTHENTICATED` → section state, poll stops |
| Reservations | none | every mutation refetches list + stats + Next up uncached (TBL-FR-28) | **60 s** on Today / a single day while visible **[PRD]** | focus refetch |
| QR | none | refetch after generate / rotate | — | — |

- **Tickers:** one shared clock per page: 30 s for waited times (TBL-FR-37), 60 s for seated times and Late, 60 s for the now line. Ticking text is not announced (`aria-live` off on those spans).
- **Optimism:** none on table status or reservations (server truth after each write, BE-46). Waitlist Cancel / No-show hide the row during the undo window only.
- Leaving a screen releases its rooms and handlers; the socket stays for the shell.
- If BE-TBL-03 doesn't land, the same room still delivers the order events and the 30 s poll covers the rest (TBL-FR-05 as written).

## 11. Keyboard

| Screen | Keys |
|---|---|
| Workspace | `1`–`3` switch tab (not in inputs) · `/` find table (Floor) or search (Reservations) · `H` Host view (Floor) · Esc closes the top-most panel or sheet |
| Floor, view mode | arrows move focus to the nearest table in that direction · Enter / Space open the panel · `[` / `]` previous / next section · `V` Plan / Cards · digits then Enter jump to a table · `E` Edit layout (MANAGER+) |
| Details panel | `S` the primary action (Start order / Seat / Set available) · `P` Take payment · `A` Add items · Esc close |
| Seating mode | arrows move between fitting tables · Enter picks, Enter again confirms · `A` show all tables · Esc cancels |
| Edit layout | Tab by number · Space / Enter pick up · arrows 1 step, Shift+arrows 5 · Enter drop + save · Esc cancel the move · Delete opens delete confirm (owners) · `N` add table · `D` done |
| Reservations | `N` new booking · `T` today · ← / → previous / next day (single-day views) · `L` / `G` list / timeline · ↑ / ↓ rows · → expand · Enter the row's verb · timeline: arrows move the cell cursor, Enter creates |
| Waitlist | `N` focus Add name · ↑ / ↓ rows · `R` notify (ready) · `S` seat · `C` cancel (with undo) · `U` undo the last removal |

Every gesture has a key or a visible control; focus is always visible (3 px `ring`). Key hints (`Kbd`) show from 1024 on devices with a fine pointer.

## 12. Components and modules

### Reuse as is
- `PageTabs`, `StatStrip`, `ConnectionIndicator`, `SegmentedControl` (with counts), `DataTable` (server mode, URL state, expanding, `cardRow` at 375), `Badge` / `StatusBadge`, `Sheet`, `Dialog`, `ConfirmDialog`, `Popover`, `DropdownMenu`, `Tooltip`, `Select`, `Combobox`, `Input`, `Textarea`, `Switch`, `Checkbox`, `QuantityStepper`, `OptionGroup` (round chips), `TimeInput`, `QrCode`, `CopyButton`, `EmptyState`, `ErrorState`, `Skeleton`, `Spinner`, `Kbd`, `Alert`, `Toaster` (action + duration), `ItemStatusGlyph`, `Icon`.
- From the app: `SectionView`; `lib/payment/PaymentPanel`; the orders `OrderLines` (compact variant) and `TableMoveSheet`; the Add items sheet (`MenuArea` + `ModifierPanel`); `ReceiptDocument` for Print bill; `AgeText`; `useOrdersLive` pattern; `money()`, `shortOrderNumber`.

### Extend in `packages/ui`
- **`TableTile`:** add `reserved` status and the `booking` line ("19:30 · Priya · 4" / "Booked 20:00"), a `turn` prop (0–1 + over) for the turn bar, a `noOrder` variant, `dimmed`, and a `fits` (seating-mode dashed outline). Keep its API for the till.
- **`SegmentedControl`:** an `icon`-only option with a label for the Plan / Cards switch (if not already).
- **Toast:** a `countdown` option that renders "Undo (5)" and drains (used by waitlist and End & free).

### Add to `packages/ui` (each with a story, unit test and axe test)
- **`FloorPlan`:** presentational canvas: `tables[]` (id, name, shape, capacity, x, y, tone, lines, turn, selected, fits, dimmed, pending/error state), `mode: 'view' | 'seat' | 'edit'`, `gridStep`, events `onselect`, `onmove(id, x, y)`, `oncancelmove`; owns fit-to-view scaling, chairs, drag with snapping / bounds / overlap, the keyboard model and the `LiveRegion` announcements; pinch-zoom only on coarse pointers below 640.
- **`DateInput`** (00 §13.1; business date keys) and **`DateStepper`** (‹ label › + Today + calendar popover).
- **`Timeline`:** sticky axis + row header grid with lanes, bars (`tone`, `dashed`, `outline`), hatched ranges, a now line, the cell cursor, `onbar`, `oncell(rowId, minutes)`.
- **`LiveRegion`** (00 §13.1) if not present.
- **`ShapePicker`:** 4 icon radio cards for table shape.
- **Icons to add to the registry** (Solar): chair / seat, table-round, table-rect, layout-edit (ruler-pen), floor-plan (map), hatch-out (forbidden-circle), walk-in (user-plus-rounded), qr-print (printer + qr), rotate (restart), timeline (calendar-split), queue (users-group-rounded).

### Add to `packages/client-core`
- **`tables/`:** `tablesKeys` (list, stats, table(id), qr(id)), fetchers and mutations (create, bulk, update, position, status, session start / end, maintenance, delete, qr get / generate / generate-missing / rotate), `parseTable` (section default "Floor", turn time, booking list), `nextTableNumber`, `findFreePosition` (the 20-unit rule), `sizeBand`.
- **`reservations/`:** keys (list(filters), stats, nextUp(date), byId), fetchers and mutations, URL ↔ filter mapping with business-date presets (`zonedDayStart`, `dateKey`).
- **`waitlist/`:** keys, fetchers and mutations, `waitlistSocketManager(apiBase)` on `/waitlist`, and the Svelte binding `useWaitlistLive` (same shape as `useOrdersLive`).
- **`seating`:** `suitableTables(tables, {partySize, purpose: 'booking' | 'seat-booking' | 'seat-waitlist'})` with reasons for unsuitable ones (TBL-FR-26).
- **storage registry:** `tables.layout.view`, `tables.section`, `tables.hostRail`, `tables.hostView`, `tables.cards.sort`, `reservations.view`.

### Add to `packages/domain`
- `TABLE_STATUS_META`, `RESERVATION_STATUS_META`, `WAITLIST_STATUS_META` as `{label, tone, icon}` (labels: Free / Seated / Booked / Maintenance / Out of service; Pending / Confirmed / Seated / Completed / Cancelled / No-show; Waiting / Notified / Seated / Cancelled / No-show).
- `RESERVATION_ACTIONS` and `WAITLIST_ACTIONS` per status, CI-diffed against BE-TBL-01's transition table.
- `dineInCapabilities(enabledFeatures)` (TBL-FR-01) used by nav, routes and the POS.
- Thresholds: `TURN_DEFAULT_MIN` 90, `LATE_AFTER_MIN` 15, `QUOTE_WARN_MIN` 5, `NOTIFIED_WARN_MIN` 10; `TABLE_CANVAS` {w: 1200, h: 800, step: 20}; poll intervals (30 / 15 / 60 s).
- **Nav fix:** `nav.ts` has Waitlist at `/waitlist`; PRD 05 §3 says `/tables/waitlist`. Point it at `/tables/waitlist` (and keep a redirect).

### Routes
`tables/+layout.server.ts` (capabilities, tabs, counts) · `tables/+page.ts` (→ `layout`) · `tables/layout/+page.svelte` · `tables/reservations/+page.svelte` · `tables/waitlist/+page.svelte` · `tables/qr/+page.svelte` · `tables/qr/print/+page.svelte` (`shellFocus`, print CSS) · Host view via `tables/layout?host=1` (`shellFocus`).

### Screens harness
`apps/web/tests/screens/tables.shots.ts` → `docs/frontend/design/screens/tables/`, light and dark:
- Floor plan at 1280 (panel closed / occupied panel / free panel / reserved panel), 1024 landscape with the host rail and seating mode, Host view at 1180 × 820, edit layout with a "Not saved" tile, cards at 1280 and 375, plan at 375;
- Reservations list at 1280 / 375, timeline at 1280 with an overlap, new-booking sheet with a 409, seat sheet;
- Waitlist at 1280 / 375 with an over-quote row, notified row, undo toast, refused socket;
- QR page, QR dialog, print route (tent and sticker);
- loading, error, empty, feature-disabled, read-only (ACCOUNTANT) for each tab.

## 13. Copy

- Status words: Free, Seated, Booked, Out (tile) / Out of service (panel), No order.
- Times: "42 m", "1 h 12" on tiles; "Seated 42 min" in text; booking "19:30"; Late "Late 6 min"; waitlist "Waiting 22 min · quoted ~15".
- Money: "₹540" on tiles, "₹540.00" in the panel; `currentTotal: null` → "—".
- No "SMS", "text" or "message sent" anywhere in this area.
- Sentence case, no exclamation marks, no "Oops".

## 14. Decisions and PRD 05 amendments

### Decisions for the user (recommended default first)
- **D1, Host view.** Offer a full-screen Host view (focused shell, like the till) for the host-stand tablet? **Default: yes**, opt-in per device from ⋯ and remembered. Alternative: no focused mode; the host rail folds instead.
- **D2, host rail and tap-to-seat on the floor.** Put today's bookings and the waitlist beside the plan at ≥ 1024 and seat by picking a party then a table? **Default: yes** (Toast / Resy / SevenRooms all do). Alternative: keep the three pages separate as the PRD has them; seating always via a picker sheet.
- **D3, phones default to Cards.** PRD says the plan is the default view. **Default: Cards below 640 px, Plan from 640**, user can switch. Alternative: Plan everywhere with pinch-zoom.
- **D4, Seat walk-in.** Add "Seat walk-in" on a free table (session with no order, optional guests) next to Start order? **Default: yes.** Alternative: Start order only, as the PRD has it.
- **D5, waitlist Cancel / No-show.** **Default: a 5 s undo that delays the request** (no dialog). Alternative: a confirm dialog each time. (PRD allows both.)
- **D6, reservations Timeline at launch.** **Default: yes, read + create, no drag.** Alternative: list only at launch.
- **D7, new bookings confirmed on save.** **Default: a "Confirm now" checkbox, on by default** (phone bookings are confirmed on the call). Alternative: always `pending`, confirm separately.

### Amendments to write into PRD 05
1. **TBL-FR-41 (extend):** tile anatomy and tokens per brief §4.2 (accent for seated only, `info` for booked, hatch for out; chairs; the turn bar with `settings.defaultTurnoverTime` or 90 min; tiles ≥ 48 px rendered). Phones default to Cards (D3); Edit layout only at ≥ 768.
2. **TBL-FR-44 (extend):** the panel shows the table's other bookings today (≤ 3) and, for a free table, a warning when the next booking is within the turn time; primary action per status as §4.3.
3. **TBL-FR-07 (extend):** `available` → Start order **and Seat walk-in** (session start with optional `customerCount`, BE-TBL-06 path) (D4). End & free with no order or a paid order uses a 5 s undo instead of a confirm; unpaid keeps the TBL-FR-09 confirm.
4. **New FR, host rail and seating mode (D1, D2):** today's bookings and the live waitlist beside the plan at ≥ 1024; Seat from the rail highlights suitable tables (TBL-FR-26) and seats on tap + confirm; optional Host view in the focused shell.
5. **TBL-FR-21 (extend):** Today has a date stepper for any single day (`?date=`); the list groups by time slot with booking and guest counts; Search by name / phone on the server.
6. **New FR, Timeline (D6):** one day, tables × time, bars by `duration` (default 90), current sessions drawn with a projected end, overlaps between a projected session and a booking flagged in text; click an empty cell to create; keyboard cell cursor; no drag.
7. **New FR, Late:** a pending / confirmed booking 15 min past its time shows "Late N min" in the list, rail and Next up card.
8. **TBL-FR-25 (extend):** duration field (60–180 in the picker; API 15–480); "Confirm now" on create (D7); suitable tables as chips with that day's booked windows.
9. **TBL-FR-37 (extend):** waited vs quoted thresholds (warn within 5 min of the quote, destructive past it; notified warns after 10 min). Inline add band on ≥ 1024 with party chips.
10. **TBL-FR-35:** Cancel / No-show use the 5 s delayed-request undo (D5). Share link via the device share sheet, with no SMS wording.
11. **Reservations freshness (TBL-FR-28, extend):** poll 60 s on single-day views while visible, and invalidate today's reservations on `table:updated`.
12. **TBL-FR-15 (extend):** QR page `/tables/qr`; print layouts Tent (A6, 4 per A4) and Sticker (60 mm, 12 per A4) by section; Download links (CSV); the table-number-change warning until BE-TBL-05 ships.
13. **§3 / nav:** Waitlist's nav path is `/waitlist` in `packages/domain/src/nav.ts`; align it with `/tables/waitlist`.
14. **§2:** drop the VIEWER column (role removed); ACCOUNTANT stays read-only.

### API gaps (not blocking launch)
- **[API]** A host-set waitlist quote (on create and editable) and a waitlist entry edit endpoint (party size, notes, name).
- **[API]** A "bill printed" marker on the order or session, for the Indian "billed" table state.
- **[API]** Table combinations for large parties (seat one party across tables).
- **[API]** `GET /reservations` text search (`q`) if BE-TBL-02 doesn't include it.
- **[API]** Business-hours for the timeline axis per date (reuse settings hours if exposed in the business context).
