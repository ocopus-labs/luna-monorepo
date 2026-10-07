# Tables, reservations and waitlist research: how the leaders do it, and what we take

- **Date:** 2026-10-07.
- **Purpose:** evidence for [tables-brief.md](tables-brief.md), the design brief for [PRD 05](../prd/05-tables-reservations-waitlist.md). This file records what we found; the brief decides what we build.
- **Why research first:** the first POS build was rejected as generic and accepted after a research-led rebuild ([pos-research.md](pos-research.md)). Orders and the KDS went the same way ([orders-kds-research.md](orders-kds-research.md)) and were accepted. The host stand gets the same treatment before any UI exists.
- **Scope:**
  1. the floor (plan and cards, statuses, time seated, covers, sections, seat / clear / move, the table details panel);
  2. the reservations book (list and timeline, the day, the lifecycle, limits, notes, conflicts);
  3. the walk-in waitlist (quote, notify, seat into a table, live updates);
  4. table QR codes (print sheets, rotation);
  5. host-stand use on tablets and phones.
- **References saved:** [`design-refs/tables/`](../design-refs/tables/) (T01–T12). R04, R12 and R17 and the user's U01–U03 also apply.

## 0. Sources and how far to trust them

- **Refero has no restaurant host tools.** Searches for floor plans, seating, reservation books, waitlists and host stands returned consumer booking pages (Fresha, Volkshotel, District), project timelines (Wrike) and whiteboards (Excalidraw, Zapier). We used Refero for the patterns it does cover:
  - **GlossGenius** day calendar and its waitlist side panel ([flow 9975](https://refero.design/flows/9975), [flow 9974](https://refero.design/flows/9974); T08, T09). A salon book is the closest Refero has to a reservation book.
  - **Stripe** payment-link QR dialog (T12) and **Square** "QR code created" for the QR surface.
  - **Zapier / FlowMapp** dotted-grid canvases for the layout editor's edit-mode surface (not saved; the pattern is generic).
- **Vendor documentation is the main source,** strong on behaviour and on-screen content, weak on sizes. Screenshots are from the vendors' help pages:
  - **Toast Tables:** [Use Toast Tables](https://support.toasttab.com/en/article/Using-Toast-Tables-Waitlist) (statuses, turn-time border, party cards, quote colours, notify, seating, undo, multi-select, conflicts), [Create service areas and table setup](https://support.toasttab.com/en/article/Creating-Service-Areas-and-Table-Setup-1493049150430), [Manage tables with Toast POS](https://support.toasttab.com/en/article/New-POS-Managing-Tables), [Mobile Order & Pay FAQ](https://support.toasttab.com/en/article/Toast-Mobile-Order-and-Pay-FAQs) and [Get started with Mobile Order & Pay](https://support.toasttab.com/en/article/Setting-Up-Toast-Mobile-Order-and-Pay) (table QR signs).
  - **Square for Restaurants:** [Create a floor plan](https://squareup.com/help/us/en/article/6427-building-your-floor-plan), [Customize table management settings](https://squareup.com/help/us/en/article/8146-customize-table-management-settings) (yellow / red timers, merged tables), [Manage seats](https://squareup.com/help/us/en/article/8583-manage-seats-in-your-restaurant), the Community thread on [editing the floor plan from the POS](https://community.squareup.com/t5/Feature-Requests/Edit-Change-floor-plan-directly-from-the-POS-rather-than-having/idi-p/792453).
  - **Lightspeed K-Series:** [Understanding the Tables screen](https://k-series-support.lightspeedhq.com/hc/en-us/articles/360050328494-Understanding-the-Tables-screen) (T02), [Managing reservations at the POS](https://k-series-support.lightspeedhq.com/hc/en-us/articles/38042219443483-Managing-reservations-at-the-POS).
  - **OpenTable for Restaurants (GuestCenter):** [Seat guests with the mobile app](https://support.opentable.com/s/article/mobileapp?language=en_US), [Manage reservations](https://support.opentable.com/s/article/Manage-reservations-on-OpenTable?language=en_US), [Turn times](https://support.opentable.com/s/article/turn-times?language=en_US), [Table combinations](https://support.opentable.com/s/article/Managing-Table-Combinations-in-GuestCenter-1505260705090?language=en_US). The Timeline article didn't render for our fetcher; its content is summarised in search results only.
  - **SevenRooms:** [Table management](https://sevenrooms.com/platform/table-management/), [Reservations and waitlist](https://sevenrooms.com/platform/reservations-waitlist/). Marketing pages, directional only.
  - **Resy OS:** [Waitlist](https://helpdesk.resy.com/en_us/how-to-manage-your-waitlist:-adding-messaging-and-seating-guests-BJHGGvmId) (via search summary; the page itself didn't render), [Mobile waitlist](https://helpdesk.resy.com/en_us/how-to-use-mobile-waitlist-rkj_bD7Iu).
  - **Yelp Guest Manager:** [Waitlist management](https://business.yelp.com/resources/articles/waitlist-management/?domain=restaurants), [Product news](https://business.yelp.com/restaurants/products/guest-manager-product-news/).
  - **TablesReady:** [Waitlist features](https://www.tablesready.com/features/waitlist/), [Restaurant waitlist software](https://www.tablesready.com/restaurant-waitlist-software/).
  - **Eat App:** [Table management](https://restaurant.eatapp.co/table-management) (T07), [Preventing double bookings](https://restaurant.eatapp.co/blog/how-to-prevent-double-bookings-in-restaurants).
  - **Dojo Bookings / ResDiary:** [Dojo bookings](https://dojo.tech/virtual-queues-bookings/), [Dojo developer docs](https://docs.dojo.tech/bookings/introduction), [ResDiary booking diary](https://resdiary.com/blog/restaurant-booking-diary).
- **India:** Petpooja and Restroworks (Posist) publish marketing pages, not manuals: [Petpooja Table Reservation Manager](https://www.petpooja.com/poss/table-reservation-manager), [its blog post](https://blog.petpooja.com/industry-business-guides/table-reservation-manager-restaurant-booking-app/), [Petpooja billing](https://www.petpooja.com/poss/restaurant-billing-software), [Restroworks table management](https://www.restroworks.com/restaurant-table-management-software/). Treat as directional. Neither publishes its colour legend.
- **Our side:** PRD 05 and PRD 00 §6, §7, §9, §13; PRD 03 POS-FR-27..29 (dine-in, table picker); PRD 04 ORD-FR-42..44 (transfer, split, merge); the old page docs under [`current/pages/…/tables`](<../current/pages/(protected)/[business]/[slug]/tables/layout/page.md>); the built till ([pos.md](pos.md)) and orders ([orders-kds.md](orders-kds.md)); the API in `apps/api/src/modules/{table,reservation,waitlist,qr}`.
- **Every measurement here is our reading of a screenshot or a platform rule.** Vendors don't publish sizes.

## 1. What the old app and the API tell us

### 1.1 The old pages (archived, behaviour only)
- **Floor:** a card grid that never refreshed; the drag-and-drop plan existed but was parked; status saved from inside the edit dialog; seating a reserved table ignored the booking; no role gating; the QR print window was unescaped.
- **Reservations:** filters ran on one ascending page on the client, so "Upcoming" could look empty; "today" was the UTC date; seat, complete and no-show existed in the API but not the UI; errors rendered as empty.
- **Waitlist:** its own ad-hoc socket; a "Live" badge that was always on; a 30 s poll that only ran if the socket library failed to import; Cancel and No-show with no confirmation; "SMS sent" copy.
- **Visual:** generic cards and badges, raw snake_case statuses. Nothing to keep.

### 1.2 Facts from the API that shape the design
| Fact (source) | Consequence |
|---|---|
| `position {x, y, section?, floor?}` are table **centres** in a logical **1200 × 800** canvas, clamped to [50, W−50] × [50, H−50]; the parked editor snapped to 20 units (old page doc, `table.interface.ts`) | The plan renders a fixed-aspect 3:2 canvas scaled to fit; positions stay in canvas units; the grid step is 20 units. `floor` is never set; sections drive tabs. |
| `shape`: `square | round | rectangle | oval`; `dimensions` exists but nothing sets it; size was derived from capacity bands (≤2, ≤4, ≤6, ≤8, >8) | Tile footprint from shape × capacity band; no resize handles at launch. |
| `currentSession {orderId, orderNumber, startedAt, customerCount?, currentTotal: number|null, itemCount}`; `currentTotal` is resolved at read time (`table.interface.ts`) | Tiles can show bill and time without extra requests. Covers only when `customerCount` exists; otherwise seats. |
| `settings {minPartySize, maxPartySize, isReservable, defaultTurnoverTime}` | Suitability filtering (TBL-FR-26) and a per-table turn time for the turn bar. |
| `GET /tables` embeds today's `reservations[]` (pending / confirmed / seated) | Tiles show "Booked 20:00" with no per-table request (TBL-FR-45). |
| Reservation `duration` (DTO 15–480 min, default 90, `reservation.service.ts`); `checkTableConflict` rejects overlapping windows on one table with 409 | A timeline can draw real bar lengths; conflicts are prevented on write, so the UI shows the server's 409 rather than drawing red overlaps as normal. |
| Reservation `source` (`manual`, `online`, `phone`), `specialRequests`, `cancellationReason` | Source and requests are display fields in the detail. |
| Waitlist `estimatedWaitMinutes` is computed once at join from the last 20 seated parties of similar size × queue position, and is `null` with no history (`waitlist.service.ts`). There's no host-entered quote and no update endpoint | The "quote" is the server estimate, often `null` on a new business. A host-set quote is an API gap. |
| Table QR URL is `${base}/order/${slug}/${tableNumber}` (`qr.service.ts`); `tables/all` regenerates every table today | Renaming a table's number breaks its printed code until BE-TBL-05 makes URLs stable. The edit form must warn. |
| No table merge / combine endpoint; PRD 04 merge combines **orders** | Combined tables for large parties are out at launch. |
| No "dirty" / "clearing" table status; `end session` → `available` | We don't invent a cleaning state. |

## 2. The floor

### 2.1 What the leaders do
- **Toast Tables** ([Use Toast Tables](https://support.toasttab.com/en/article/Using-Toast-Tables-Waitlist); T01, T03–T06):
  - The host home is **a party list on the left and the floor plan in the main area**, with Table view and Flow view at the top, filters for date, area, party size and time added, and "Add to Waitlist" bottom-right. A list drawer folds the list away (T06).
  - Statuses: Available, Seated, Ordered, Paid (from POS data), Dirty, Blocked.
  - A **progress-bar border** shows elapsed turn time against the configured turn time; red past it (T03).
  - Tapping a free table offers **Seat Walk in** and Change Table Status (T04). A table card lists its **next three bookings**.
  - Status changes come with a **30 s undo toast** ("Reseat Party 29s", T05) instead of a confirm.
  - **Multi-select** seats one party across several tables or blocks tables.
  - On the POS (not the host app), table colours track the kitchen: red held, yellow sent, green fulfilled.
- **Square for Restaurants:** the plan is **edited in the Dashboard, not on the POS** ([Create a floor plan](https://squareup.com/help/us/en/article/6427-building-your-floor-plan)); you drag elements onto a grid; sections hold up to 100 tables. Colour timers: "Turn yellow after" / "Turn red after" a set time since the check opened ([settings](https://squareup.com/help/us/en/article/8146-customize-table-management-settings)). **Merge Tables** from the floor (Register only); merged tables show linked and occupied, each check intact.
- **Lightspeed K-Series** (T02): a calm light plan on a tinted canvas, number large, seat dots, floor tabs with a table count, and a **Covers / Total / Time / Status** switch that changes the one metric shown on occupied tiles. A red band under the time when an order has been open a long time. Tapping a free table starts an order; an occupied one opens it.
- **OpenTable:** seat from the plan with **Seat now / Partially seat / Pre-assign**; seated-table status menu (Entrée, Cleared, Paid); an **Availability view** draws the next three potential turns per table as dotted boxes ([turn times](https://support.opentable.com/s/article/turn-times?language=en_US), [mobile app](https://support.opentable.com/s/article/mobileapp?language=en_US)).
- **SevenRooms:** one "host stand view" with real-time status and spend; mobile seating by dragging a party onto a table, then Seat ([table management](https://sevenrooms.com/platform/table-management/)).
- **Petpooja / Restroworks:** vacant / occupied / billed (bill printed) / blocked, colour-coded; "table turns green the moment the bill is settled"; move, merge and split table orders from the table view. The billed state matters in India, where the bill is printed at the table before payment.
- **R04 (user ref):** floor tabs, a three-word legend, tiles with chairs drawn around them, the running bill and time seated on occupied tiles, the booking time on reserved ones, and a right **Details** panel with the open order, per-item status, Add items, payment summary, print and **Payment now**.

### 2.2 What we adopt and reject

| Pattern | Decision | Why |
|---|---|---|
| Plan at true position and shape, section tabs (Toast T01, Lightspeed T02, R04) | **Adopt** (TBL-FR-41). Tabs carry "free of total" counts | The host thinks spatially; counts per section answer "where can I seat 4?" |
| Calm plan: neutral free tables, one saturated state (T02, R04) | **Adopt.** Free = `card` + hairline; occupied = the business accent (`primary` soft fill + border); reserved = `info-soft`; out of service = `muted` with a hatch and the word | Per-business accent only, semantic tokens. Colour reinforces text, never replaces it |
| Chairs drawn around tables (R04, T01) | **Adopt** as small marks per seat, capped per side | It makes the plan read as a room, not a grid of boxes; capacity is visible without text |
| One-metric switch Covers / Total / Time (T02) | **Reject** at launch. Tiles ≥ 4 seats show time **and** bill (R04); 2-seat tiles show time, bill in the panel | One less control; R04 shows both and our tiles are large enough |
| Turn-time progress border (T03) | **Adapt** to a 3 px **turn bar** inside the tile's bottom edge (any shape), `primary`, `warning` past the turn time; the minutes are text | A border can't follow ovals in CSS cleanly; the bar is legible and shape-agnostic |
| Yellow / red timers (Square) | **Adopt** as the turn bar's warning state, with the turn time from `settings.defaultTurnoverTime`, else 90 min (the reservation default) | One threshold, from data we have |
| Kitchen-progress colours on tables (Toast POS) | **Reject** on the tile; per-item kitchen status lives in the details panel | Too many colour meanings on one tile. The panel shows readiness in words (PRD 04 glyphs) |
| "Billed" state (Petpooja, Restroworks) | **Adopt in words**: an occupied tile shows "Part paid" / "Paid" from the order's payment status in the panel; a "Bill printed" tile state is an **[API]** gap | Indian service prints the bill before paying; we can't know it was printed today |
| Seat Walk in on a free table (Toast T04) | **Adopt** beside Start order: it starts a session with no order (BE-TBL-06's session path) and an optional guest count | Hosts seat first and the server orders later; the same empty-session state as a waitlist seat |
| Undo toast with countdown instead of confirm (Toast T05) | **Adopt** for low-risk reversible actions (clear a table with no order, waitlist cancel / no-show). **Keep a confirm** for freeing a table with an unpaid order (TBL-FR-09) | Speed at the stand; money stays guarded |
| Next three bookings on a table card (Toast) | **Adopt** in the details panel ("Today at T6": up to 3); the tile shows only the next one (TBL-FR-45) | The embedded `reservations[]` already has them |
| Multi-select / merge tables (Toast, Square, Petpooja) | **Reject at launch** **[API]** | No combine endpoint; PRD 04 merge combines orders, not tables |
| Dirty / cleaning state (Toast) | **Reject** | Not in the model; an extra tap per turn |
| Edit the plan only in the back office (Square) | **Reject the split, keep the safety:** editing lives behind an explicit "Edit layout" mode for MANAGER+ (TBL-FR-42), on screens ≥ 768 px | Owners fix the plan from the floor; mode prevents accidental drags during service |
| Pan and zoom canvas (old parked editor) | **Fit-to-view by default** at ≥ 768; pinch / zoom only on phones | At 1024+ the whole section fits; panning is a cost the host shouldn't pay |
| Details panel with the open order (R04) | **Adopt** (TBL-FR-44), 400 px docked at ≥ 1280, a sheet below | The host and the floor staff answer "what's on T4, what's due" without leaving the floor |

## 3. The reservations book

### 3.1 What the leaders do
- **Four views are standard.** Eat App: timeline, smart grid (15-min slots), floor and list ([table management](https://restaurant.eatapp.co/table-management); T07). OpenTable: List, Floor plan, Timeline. SevenRooms: a **grid view** of the whole shift for assigning bookings and walk-ins. Toast: list, floor and **Timeline / Flow view**.
- **Timeline anatomy** (T07, OpenTable): tables as rows grouped by area, time across, a **current-time line** (green in OpenTable, a time chip in Eat App), bookings as bars whose length is the **turn time**, colour and icon by status; click an empty slot to create (Eat App); long-press to drag start or end (Toast).
- **Conflicts:** Toast turns **both** overlapping bookings red on the plan and the Reservation tab; fix by moving a party or shortening the turn in the timeline. Eat App blocks double bookings at save time.
- **Lifecycle words:** OpenTable uses **Arrived, Partially seated, Seated, Running late** (with minutes), Finished, Cancelled, No-show; statuses stay editable until the end of the day. Lightspeed: Scheduled / Seated / Unsuccessful.
- **Pacing:** OpenTable and Toast flow controls cap covers per 15-minute window; SevenRooms' pre-shift report shows party sizes and peaks.
- **The list:** Toast sorts by **"Next up"** by default; Cal.com and GlossGenius show bookings as rows with time first.
- **GlossGenius** (T08): a light day grid, fixed time column, a date stepper with Today, hatched closed hours, bars with time + name + service.

### 3.2 What we adopt and reject

| Pattern | Decision | Why |
|---|---|---|
| Day-first book with a date stepper and Today (T08) | **Adopt** as the default ("Today"), with Upcoming / Past / All as presets (TBL-FR-21) | Hosts plan the shift; the presets keep the PRD's views |
| List grouped by time slot with covers per slot (Toast "Next up", pacing reports) | **Adopt** as the default view: slot headers "19:00 · 3 bookings · 11 guests" | Pacing at a glance without a flow-control feature |
| Timeline by table (T07, OpenTable, Toast) | **Adopt for a single day at ≥ 1024**, read and create only; bar length from `duration` (default 90) | It's the only view that shows whether a 19:30 booking collides with a walk-in still on T6 |
| Seated walk-ins on the timeline | **Adopt:** draw current sessions as "Seated" bars from `startedAt` to `startedAt + turn` | The common real conflict is a walk-in overrunning a booking |
| Drag bars to move / resize (Toast) | **Reject at launch** | A drag that 409s mid-service is worse than Edit; keyboard parity is costly. Edit stays one tap |
| Click an empty slot to create (Eat App) | **Adopt**, prefilled table + time | Phone bookings land in seconds |
| Red overlapping bookings (Toast) | **Adapt:** the server rejects overlaps (409), so normal data has none. Overlaps that do exist (seated walk-in running into a booking, a booking with no table) get a `destructive` outline and "Overlaps 19:30 booking" in text | Show the real risk, not a state the API prevents |
| Running late with minutes (OpenTable) | **Adopt:** a confirmed / pending booking 15 min past its time reads "Late 12 min" (`warning`) | Prompts a call or a no-show without auto-acting |
| Arrived / Partially seated (OpenTable) | **Reject** | Not in the status model; Seat covers it |
| Flow controls / covers caps | **Reject** (no backend) | Out of scope |
| "Next up" card (R12, TBL-FR-46) | **Adopt** as the one card on the page | A discrete thing with two actions |

## 4. The walk-in waitlist

### 4.1 What the leaders do
- **Quote and elapsed together.** Toast party cards show **waited / quoted** ("17m/5m"); the timer turns **yellow within 5 min of the quote and red past it** (T10). Resy counts down from the quote and then **counts up in red** past zero. Toast shows the host the same "Live Wait Duration" range the guest sees (T11).
- **Quotes:** Resy has the host scroll a party-size and quote picker when adding; TablesReady has a default quote per setting and predicted quotes by party size; Yelp predicts with ML and counts a quote accurate within ±5 min.
- **Adding is fast:** party size, name, phone, optional description ("Red hat by bar", Resy). Toast labels a nameless party "Walk-in".
- **Notify:** one button sends "table ready" by SMS; Toast greys it out without a phone; guests reply 1 / 9; Toast auto-closes a notified party after 15 min.
- **Seat:** drag the party onto an open table, or select it and Seat; can't drop onto a seated table (Toast, TablesReady, SevenRooms).
- **GlossGenius** puts the waitlist in a **side panel** next to the schedule (T09).

### 4.2 What we adopt and reject

| Pattern | Decision | Why |
|---|---|---|
| Waited / quoted on one line (T10, Resy) | **Adopt:** "Waiting 17 min · quoted ~15". Waited turns `warning` within 5 min of the quote and `destructive` past it; with no quote, waited only | The core number at the stand |
| Host-entered quote (Resy, TablesReady) | **[API] gap.** At launch show the server estimate as "about N min" and "—" when null (edge case 5) | No quote field on create, no update endpoint |
| Fast add (Resy, Toast) | **Adopt** an inline add row on ≥ 1024 (party chips 1–8+, name, phone, note) and a bottom sheet on phones; Enter adds | Seconds per party at the door |
| "Walk-in" for a nameless party (Toast) | **Reject** | The PRD requires a name (TBL-FR-34) |
| Notify by SMS (all vendors) | **Reject (deferred).** Notify marks `notified`; copy says "tell the guest in person"; Share link lets the host send the tracking page through their own phone | Decision 2026-10-06 |
| Auto-close notified after 15 min (Toast) | **Reject**; instead "Notified 12 min ago" turns `warning` after 10 min | No silent state changes |
| Drag a party onto a table (Toast, SevenRooms) | **Adapt to tap-to-seat:** select the party, then pick a highlighted table (the plan or a picker) | Works with touch, mouse and keyboard the same way; no drop-target hunting |
| Waitlist beside the floor (T06, T09) | **Adopt** in the host rail on the floor (brief §4) as well as its own page | Seating from the queue needs the plan in view |

## 5. Table QR codes

### 5.1 What the leaders do
- **Toast** generates **table signs per service area or table** in a wizard: print a PDF yourself, order printed tents (US only), or **download the QR images or per-table URLs** for your own design ([Order & Pay FAQ](https://support.toasttab.com/en/article/Toast-Mobile-Order-and-Pay-FAQs)).
  - Codes are tied to the **table number**: deleting and recreating a table with the same number keeps the sign working; **changing a table's number needs a new sign**. Duplicate names can't get a code.
  - There is **no regenerate**: you rerun the sign tool.
- **Stripe** (T12) and **Square** show one QR in a dialog with Copy link and Download.
- **Petpooja** Scan & Order sells printed standees per table.
- Print size: QR guidance for print commonly puts the minimum near 2 × 2 cm at arm's length; table tents typically print the code at 5–7 cm (our reading; no vendor publishes a number).

### 5.2 What we adopt and reject

| Pattern | Decision | Why |
|---|---|---|
| Per-table QR dialog with Copy and Download (T12) | **Adopt** from the table's ⋯ and the QR page | One object, two actions |
| Print sheets per section (Toast) | **Adopt** an in-app print route (TBL-FR-15) with two layouts: **Table tent** (A6, 4 per A4) and **Sticker** (6 × 6 cm, 12 per A4), filterable by section | Owners print at a local shop or on an office printer; A4 is the Indian default |
| Download the URLs (Toast) | **Adopt** as "Download links (CSV)" on the QR page | Lets an owner use a printer's own design |
| Codes keyed by table number (Toast; our API today) | **Warn** in the editor when the number of a table with a code changes; BE-TBL-05 makes the URL stable | A printed code breaking silently is the worst QR failure |
| Regenerate all (old app) | **Reject.** Generate missing only; **Rotate** one table on purpose behind a warning (Q57) | Stable codes |

## 6. Host stand and phones

### 6.1 What the leaders do
- Toast Tables, Resy OS, OpenTable, SevenRooms and Eat App all **run the host stand on an iPad in landscape**, with the plan as the main area and a list beside it. Eat App's Android release notes add "table suggestions for tablets" and drag-and-drop on tablets.
- Phones get the **list first**: OpenTable's and ResDiary's phone apps show bookings with status, table, covers and notes; seating picks a table from a list.
- Square keeps layout editing off the POS entirely.

### 6.2 What we adopt and reject

| Pattern | Decision | Why |
|---|---|---|
| Landscape tablet host stand: list rail + plan (T06) | **Adopt** a host rail (Bookings · Waitlist) on the floor at ≥ 1024, foldable, plus an optional full-screen **Host view** | The stand is a 10–11" tablet; the tenant sidebar costs 256 px of it |
| Phone: list first | **Adopt:** at < 640 the floor defaults to **Cards** (2-column tiles by section); the plan is available with pinch-zoom; edit layout is not offered | A 1200-unit plan at 343 px makes a 4-seat table 30 px wide |
| Phone actions at the thumb | **Adopt** the POS / orders pattern: sheets with a grabber and a sticky primary action | Consistency with the till |

## 7. Realistic floor plans and the layout editor (added 2026-10-07)

The user's feedback on the first plan: every table looked the same whatever its seats, and the plan didn't match the room. This round looks at how the leaders make the plan **seat-accurate** and **room-accurate**, and what their editors offer.

### 7.1 What the leaders do
- **Toast** (Toast Web → Front of house → Service areas & tables → Edit tables; [Create service areas and table setup](https://support.toasttab.com/en/article/Creating-Service-Areas-and-Table-Setup-1493049150430); T13):
  - A palette of **table shapes** and of **Barriers & Labels**: thick walls, outlined zones and text labels, "to fully customize your dining rooms to match your exact layout". The help video traces a patio with barriers around each table and a label resized to the sidewalk.
  - Selecting an element shows a bottom **properties bar**: number, size, width, height, revenue centre. "Drag a table off to delete."
  - Toast warns that **small tables may not have room to show the table time**, and that decorative borders around tables can make them hard to tap. Handhelds rotate the layout to portrait.
  - The host app (T01) draws tables at their true shape and relative size, with chairs.
- **OpenTable** ([Create and manage floor plans](https://support.opentable.com/s/article/Adding-Copying-and-Adjusting-Floor-Plans-in-GuestCenter-1505261563862?language=en_US)):
  - An **Elements** menu; drag a table onto the plan, or select one and **Duplicate**.
  - **Drag-select a box** to multi-select, then set name, type and min/max party for all of them.
  - A **rotate icon on top of each table**. Changes appear only after **Publish updates**: an explicit save.
  - **Table combinations** are made by Shift/Ctrl-selecting tables in their own tab.
- **Resy OS** ([Floor plan editor](https://helpdesk.resy.com/en_us/floor-plan-editor-SJ5M493VY), via search summary): **blue dots resize the shape and an orange dot rotates it**.
- **SevenRooms**: an iPad editor that clones tables, rotates **to the exact degree**, **one-click aligns** several tables, adds rectangular tables and **structural elements**, changes dimensions and text, and has a **grid background** for lining tables up ([Mobile 4.0 blog](https://sevenrooms.com/blog/mobile-4-0/)). For new venues their design team **rebuilds the plan from an uploaded photo or file** ([upload your floorplan](https://go.sevenrooms.com/SendSafely-AE_LPSendSafely.html)). The photo is a reference for a person, not a layer in the editor.
- **Eat App** ([Floor layout setup](https://restaurant.eatapp.co/knowledge/floor-layout-set-up-guide), [Resizing](https://restaurant.eatapp.co/knowledge/resizing-tables), [Rotating](https://restaurant.eatapp.co/knowledge/rotating-tables)):
  - Rooms, a shape selector, and **click and drag on the floor to draw a custom size**.
  - **Corner handles resize; sides stay equal unless you hold Shift**, which makes rectangles and ovals. A rotate icon turns the table.
  - **Save room** is explicit. A newer "editor for shapes and images" is announced but not documented.
- **Square**: the plan is edited in the Dashboard by dragging onto a grid, with sections of up to 100 tables ([Create a floor plan](https://squareup.com/help/us/en/article/6427-building-your-floor-plan)). There's no POS editing, and no background or fixtures are documented.
- **Lightspeed K-Series** (T02): the service view is a calm light plan with seat dots under each number, so capacity is visible at a glance.
- **Tracing over a plan** is standard in room planners, though not in restaurant tools ([RoomSketcher](https://www.roomsketcher.com/features/pro-features/draw-from-a-blueprint/), T15; [Floorplanner manual](https://cdn.floorplanner.com/static/brochures/FloorplannerManualEN.pdf)):
  - Import a JPG, PNG or PDF of a blueprint or a sketch.
  - **Set the scale from one known wall length**, then trace walls over it.
  - Show or hide the blueprint while working.
- **General canvas editors** (Excalidraw on Refero, T14): eight resize handles plus a rotate knob on the selection frame; a top toolbar; a properties panel beside the canvas; zoom, undo and redo bottom-left.

### 7.2 What we adopt and reject

| Pattern | Decision | Why |
|---|---|---|
| Table size from seats and shape (Toast, OpenTable, Eat App) | **Adopt** a shared `defaultTableSize(shape, seats)` in `@ocopus/domain`. A 2-top is 70, a 4-top 85–90 and a 6-top rectangle 190 × 75 (layout units ≈ cm). Stored `width`/`height` override it | Different tables have to look different, and the API and the editor must agree |
| One chair per seat (T01, R04, Lightspeed seat dots) | **Adopt**: evenly around rounds and ovals; per side on squares and rectangles (or `seatLayout`); benches for booths; stools along one edge for high-tops and the bar | Capacity reads at a glance, and the plan reads as a room |
| Barriers and labels (Toast), structural elements (SevenRooms) | **Adopt** fixtures: walls, doors with swing, windows, bar, service counter, kitchen pass, cashier, pillar, plant, stairs, restrooms, entrance, label and zone. Drawn as quiet architectural shapes in semantic tokens; not interactive in service | The room has to be recognisable, and the tables still have to be the focus |
| Upload a room photo as a reference (SevenRooms) and trace over it (room planners) | **Adopt in the editor**: a photo or blueprint per area, with opacity, scale, offset and lock. Service shows it faint, at no more than 35 % | Owners can trace their real room themselves, with no wait for an onboarding team |
| Scale from a known wall length (RoomSketcher, Floorplanner) | **Defer**: a numeric scale % at launch; "measure a wall" is a follow-up | The numeric control is enough to line a photo up with the room size |
| Corner and side handles, a rotate knob, Shift for free shapes (Resy, Eat App, T14) | **Adopt**: eight handles and a rotate knob; rotation snaps to 15° with Shift for free; Alt drags without snapping | It's the vocabulary every editor shares |
| Drag-select box and multi-select (OpenTable) | **Adopt** marquee and Shift-click. Align and distribute (SevenRooms one-click align) | Rows of tables need to line up |
| Grid background (SevenRooms) | **Adopt** a dotted grid in edit mode, plus **smart guides** to other objects' edges and centres | Guides do the work a grid alone can't |
| Duplicate (OpenTable, SevenRooms clone) | **Adopt** Ctrl+D, with copies taking the next table numbers | — |
| Publish / Save room (OpenTable, Eat App) | **Adopt** an explicit Save with Saved / Saving… / Not saved — Retry, atomic with `expectedVersion`; on a 409, "Reload latest" keeps the draft until the user chooses. Replaces the per-drop PATCH | One layout is one decision; a half-saved room is worse than an unsaved one |
| Drag a table off to delete (Toast) | **Reject**: Delete key and button | Accidental deletes in a busy service |
| Draw a custom table size by dragging on the floor (Eat App) | **Reject at launch**: palette presets plus resize | Marquee owns drag-on-floor |
| Small tables can't show the time (Toast) | **Adopt the lesson**: text is upright and a constant screen size; under about 54 px the lines drop to the label and the panel has the rest; below about 40 px at fit the plan suggests Cards | Readable at every size |
| Table combinations (OpenTable, Square merge) | **Follow-up** with the floor-plan API, if it ships them | — |

## 8. Summary of what's new for the PRD
Proposed amendments are listed at the end of the brief (§14). The main ones: Seat walk-in; the host rail and Host view; phones default to cards; the reservations timeline; waitlist waited-vs-quote thresholds; undo instead of confirm for waitlist Cancel / No-show; the QR print layouts and the number-change warning; and the API gaps (host quote, bill-printed state, table combining, waitlist entry edit).
