# Orders and kitchen display research: how the leaders do it, and what we take

- **Date:** 2026-10-07.
- **Purpose:** evidence for [orders-kds-brief.md](orders-kds-brief.md), the design brief for [PRD 04](../prd/04-orders-kds.md). This file records what we found; the brief decides what we build.
- **Why research first:** the first POS build was rejected for looking like a generic shop cart. It was accepted after a research-led rebuild ([pos-research.md](pos-research.md), [pos-redesign-brief.md](pos-redesign-brief.md)). Orders and the KDS get the same treatment before any UI exists.
- **Scope:**
  - order manager lists (live queue, open orders, approval queue, history, completed);
  - order detail (timeline, per-line kitchen status, payments, refunds, self-report, edits, table moves, cancel);
  - the kitchen display;
  - the hall (customer) status board.
- **References saved:** [`design-refs/orders/`](../design-refs/orders/) (O01–O05, KDS01–KDS07, HALL01). The user's POS refs U01–U03 and the general refs R01, R04 and R17 also apply.

## 0. Sources and how far to trust them

- **Refero has no kitchen displays and no restaurant order managers.** Searches for KDS, kitchen tickets, order queues and restaurant order lists returned only consumer order-history pages, plus kanban boards (Weekrise, Linear, Marathon). We used Refero only for the back-office patterns it does cover:
  - **GlossGenius** sales history with its detail panel and refund flow ([flow 9978](https://refero.design/flows/9978); O01, O02). This is the closest match to "find a paid sale, refund it by a chosen method".
  - **Teachable** transaction page and refund ([flow 9629](https://refero.design/flows/9629); O03).
  - **Patreon** refund confirm ([flow 1287](https://refero.design/flows/1287)).
  - **PayPal** activity detail with refund lines.
  - **Attio** record activity timeline (O04).
  - **Shopify** admin detail header (O05).
- **Vendor documentation is the main source for the kitchen.** It's strong on behaviour and on what's on screen, and weak on pixel sizes. Screenshots came from the vendors' own help pages:
  - **Toast:** [KDS overview](https://doc.toasttab.com/doc/platformguide/platformKDSOverview.html), [Recall and unfulfill](https://doc.toasttab.com/doc/platformguide/adminRedisplayingTickets.html), [KDS quick reference](https://doc.toasttab.com/doc/platformguide/adminKdsConfigQuickRef.html), [Orders Hub approval](https://support.toasttab.com/en/article/Approving-Online-Orders-Manually-14928108550801), [Order Ready Board](https://support.toasttab.com/en/article/Order-Ready-Board-Overview-Configuration).
  - **Square:** [Complete and recall with Square KDS](https://squareup.com/help/us/en/article/8171-complete-orders-with-square-kds), [Set up Square KDS (timers and alerts)](https://squareup.com/help/us/en/article/7944-get-started-with-square-kds-android), [Fulfil orders, Order Manager](https://squareup.com/help/us/en/article/6649-delivery-and-pickup-integrations-with-square-for-restaurants), [Manage customer refunds](https://squareup.com/help/us/en/article/6116-process-refunds).
  - **Lightspeed K-Series:** [Using KDS 2.0](https://k-series-support.lightspeedhq.com/hc/en-us/articles/22708154090267-Using-the-Kitchen-Display-System-2-0).
  - **Fresh KDS:** [display views](https://www.fresh.technology/kds-features/classic-view), [Order Tracker](https://www.fresh.technology/kds-features/order-tracker), [FAQ](https://www.fresh.technology/blog/kitchen-display-system-faqs).
  - **Shopify:** [POS order management](https://help.shopify.com/en/manual/sell-in-person/shopify-pos/order-management), [refunds](https://help.shopify.com/en/manual/fulfillment/managing-orders/refunding-orders), [order timeline](https://help.shopify.com/en/manual/fulfillment/managing-orders/managing-order-details).
  - **Stripe:** [Refunds](https://docs.stripe.com/refunds), [Understanding refund statuses](https://support.stripe.com/questions/understanding-refund-statuses), [Fix your pending refund](https://support.stripe.com/questions/fix-your-pending-refund).
- **India:**
  - Petpooja and Restroworks (Posist) publish marketing pages, not manuals. Treat them as directional:
    - [Petpooja KDS](https://www.petpooja.com/poss/kitchen-display-system);
    - [Petpooja online orders](https://www.petpooja.com/poss/online-order-management-software);
    - [Petpooja token management](https://www.petpooja.com/poss/online-order-token-management);
    - [Restroworks KDS](https://www.restroworks.com/kitchen-display-system/).
  - Zomato's partner terms give the acceptance windows ([online ordering terms](https://www.zomato.com/policies/online-ordering/), [order inaction](https://www.zomato.com/developer/integration/docs/getting-started/development-for-integration/live-order-flow/order-inaction/)).
- **Readability and touch:** two KDS design case studies ([gwenndesign](https://gwenndesign.medium.com/product-design-case-study-kitchen-display-system-52a5e9cab81e), [minqicheah](https://medium.com/@minqicheah123/the-process-of-designing-a-kitchen-display-system-for-restaurants-64257fed60bf)), a menu-board legibility guide ([seenlabs](https://seenlabs.com/blog/digital-menu-legibility-typography-contrast-standards-for-qsr-signage)), Fresh on [tablet vs monitor](https://www.fresh.technology/blog/tablet-or-monitor-choosing-the-best-kitchen-display-screen), and NN/g's 1 cm touch-target rule ([UXmatters summary](https://www.uxmatters.com/mt/archives/2013/03/common-misconceptions-about-touch.php)).
- **Our side:**
  - [PRD 04](../prd/04-orders-kds.md) and [00 foundations](../prd/00-foundations.md) §6, §7, §9 and §13;
  - the old pages in [`current/pages/…/orders`](<../current/pages/(protected)/[business]/[slug]/orders/page.md>) and [`kitchen-display`](<../current/pages/(protected)/[business]/[slug]/kitchen-display/orders/page.md>);
  - the built POS ([pos.md](pos.md), [`screens/pos/`](screens/pos/));
  - the API in `apps/api/src/modules/order/`.
- **Every measurement here is our own reading of a screenshot or a platform rule.** The vendors don't publish sizes.

## 1. What the old app got wrong (from the page docs and PRD 04 §10)

The old pages are archived, so there are no screenshots to critique. The page docs record behaviour:
- **Freshness:**
  - Only the approval queue was live, and it dropped QR orders.
  - Refresh was a no-op on three lists.
  - Every failure rendered as an empty state, and the KDS showed "All caught up!" on a 500.
- **Money:**
  - The refund dialog discarded the chosen method and reason.
  - A pending gateway refund looked like an error.
  - Refund was offered only on `completed` payments, up to the full amount.
  - Add payment sat beside an open customer self-report.
  - Revenue was summed on the client over one page.
- **Transitions:**
  - Complete was offered on `preparing`, which always 400s.
  - Cancelled items blocked KDS completion.
  - Start all fired N parallel calls.
- **Missing flows:** the order page had no item edit, discount, cancel, split, merge or transfer UI. The API had all of them.
- **Infrastructure:** the KDS tore down the app-wide socket and leaked handlers.
- **Privacy:** the hall board received full orders, PII included, on an unattended screen.
- **Visual:** the docs describe generic cards and badges with raw snake_case statuses, plus a KDS made of white cards with small text.

None of this is a design to keep. The rebuild starts from the references below.

## 2. Order manager lists

### 2.1 What the leaders do
- **Square Order Manager** ([fulfil orders](https://squareup.com/help/us/en/article/6649-delivery-and-pickup-integrations-with-square-for-restaurants)):
  - One list, with status filter tabs: All / Active (needs accepting or in progress) / In progress / Ready / Completed (completed or cancelled).
  - Further filters: order type, order source and payment source.
  - Opening an order shows an **information panel** with **Mark as… → In progress / Ready / Picked up**, and "Select items" when items finish at different times.
  - Bulk mode: **Edit orders → select → Mark as ready / complete / Print**.
  - Each order has an **Activity log**: created, payments, status changes, items added, removed or updated, refunds.
- **Toast Orders Hub:**
  - Tabs: Needs Approval (only in manual-approval mode), Active, Scheduled, and more.
  - A blue dot with the count marks the approval tab, and a bell icon sits on the left.
  - Approving sends ASAP orders to Active and later orders to Scheduled.
  - Third-party orders auto-approve and skip the queue.
- **Shopify POS:**
  - One Orders screen for online and in-person orders, with review, note, re-issue receipt and "take more payment" on partly paid orders.
  - Refunds come from the order, and the most you can refund to a method is what was paid with it.
  - The order **Timeline** logs payment events that expand for detail, which helps with troubleshooting.
- **Lightspeed K-Series:** the KDS filter rows double as a status summary: "All 4 · New 4 · Preparing 0 · Ready to collect 0 · On hold 0 · Completed 1", then a second row by order type (KDS06).
- **GlossGenius (O01):** a sales table with a **docked right panel** for the selected sale (items, subtotal, tip, total, payment, refund lines, overflow ⋯, one primary "Send receipt"). The list stays visible while you work the record.
- **R01 / R17 (general refs):**
  - R01: page header (title, period, Export, one primary), KPI cards with "vs last period" deltas, a table with page size and numbered pagination, and a right rail.
  - R17: a plain-figure KPI strip, dense rows with status pills, and inline row expansion instead of a new page.

### 2.2 What we adopt and reject

| Pattern | Decision | Why |
|---|---|---|
| Status tabs with counts on one list (Square, Lightspeed) | **Adopt** for Open orders and the KDS: counts from the full `orders/active` result | One glance gives the shape of the floor. The counts come from an unpaginated result, so they're true (ORD-FR-07) |
| Separate pages per status (old app) | **Keep the PRD routes**, but present them as **one Orders workspace with route tabs**: Overview · Open · Approval · History · Completed | Users think "Orders", not five pages. Each tab is still its own URL (PRD §3) |
| Docked detail panel (GlossGenius O01, R04) | **Adopt on Open orders at ≥ 1280** as a peek panel; full detail stays at `/orders/[id]` | Floor staff check "is T4 ready, what's due" without losing the queue. Deep work (refunds, edits) needs the full page |
| Inline row expansion (R17) | **Adopt for History and Approval** | Managers verify items before accepting. History lookups ("what did T4 have?") shouldn't need navigation |
| "Mark as…" menu (Square) | **Reject the menu; show the one legal next action as a button**, with the rest in ⋯ | The transition table (ORD-FR-01) leaves at most two forward moves. One visible verb ("Mark ready") is faster than a menu |
| Bulk "Edit orders → select → mark" (Square) | **Reject at launch** | No bulk order-status endpoint, and N calls hit the throttle |
| KPI cards with deltas (R01) | **Adopt as a plain-figure strip (R17), not boxed cards** | Minimal-cards rule. The delta is text plus a status token (ORD-FR-73) |
| Client-side page totals (old app) | **Reject.** Only the BE-ORD-01 aggregate | FND-FR-38 |
| Activity log on every order (Square, Shopify) | **Adopt** (§4) | Reconciliation and disputes |

## 3. Approval queue (QR and online orders) and alerts

### 3.1 What the leaders do
- **Toast:** a notification chime plus a blue dot with the count on the Needs Approval tab. POS pop-up notifications for new online orders open the order. Auto-print is the recommended backstop, because a missed chime means a missed order. Approvers need a specific permission.
- **Zomato** (the norm Indian staff know): the partner must accept or reject **within 2 minutes** under the ordering terms, or the order may be cancelled. POS integrations get about **5 minutes** before auto-reject as "timed out", and repeated rejections can take the outlet offline. The partner app is known for ringing until someone acts; the docs don't describe that behaviour.
- **Petpooja:**
  - Its pitch is "accept all online orders from one screen".
  - It also offers an auto-accept app.
  - Its token add-on announces "food ready" by voice.
  - Users report aggregator sync lag at weekend rushes.
- **Square:** the "Active" filter includes orders that still need accepting, so they aren't a separate destination.

### 3.2 What we adopt and reject

| Pattern | Decision | Why |
|---|---|---|
| Chime plus count badge (Toast) | **Adopt.** A badge on the Orders nav item and on the Approval tab; a chime on `order:created` with `pending_approval` (ORD-FR-49) | Visual and audio together (NFR accessibility). The badge covers a muted device (edge case 8) |
| A chime only on the queue page | **Extend:** MANAGER+ sessions get the alert anywhere in the app, as a persistent toast with **View** (not Accept: approving needs to see the items) | A manager on the dashboard or POS would otherwise miss QR orders. This needs the shell to hold the orders room (§ brief 9) **[PRD]** |
| Ring until accepted (Zomato habit) | **Adopt as an opt-in device setting**, "Remind every minute while orders wait", **on by default for MANAGER+ on the Approval page** | QR diners are seated and waiting, and staff expect a repeat. Otherwise it's one chime per order, per the PRD **[PRD]** |
| Waiting-time escalation | **Adopt:** the waiting age shows on each row, with `warning` from 2 min and `destructive` from 5 min, as text, not colour alone | Mirrors the aggregator windows staff already work to |
| Auto-accept | **Reject at launch** | Not in the PRD. The business can already choose to auto-accept QR orders in its ordering settings (PRD 06) |
| Accept without seeing items | **Reject.** The row expands inline with items, modifiers, notes and the total before Accept | Approval is a check that the kitchen can make it, not a formality |

## 4. Order detail

### 4.1 What the leaders do
- **R04 (user-cited in PRD 04):**
  - A table-details panel with an "Unpaid" badge, guest, order number, type and table.
  - A **"Late served" warning**.
  - Item lines with qty, modifiers and **per-item status** (Served, In preparation).
  - "Add items", a payment summary, print bill, print, and "Payment now →".
- **GlossGenius (O01, O02):**
  - Items, subtotal, tip and total, then a **Payment** row (amount · time · method).
  - After a refund, a **Refund −amount · time · method** row directly below it. The total isn't rewritten.
  - Actions: ⋯ (Book again, Refund) plus one primary.
- **Shopify (O05):** the header is ← #number, status pill, "More actions ▾" and **one** dark primary. The timeline logs payment events that expand. Refund details carry the gateway reference (ARN).
- **Attio (O04):** an activity feed in the main column (actor + change + relative time, grouped by week, "Show all changes"), with details in a right rail.
- **Square:** the activity log covers creation, payments, every status change, items added, removed or updated, and refunds, with the cashier who did each.
- **Teachable (O03):** label-column sections with hairlines. "Refundable" is stated in words: "This transaction has been fully refunded."

### 4.2 What we adopt and reject

| Pattern | Decision | Why |
|---|---|---|
| Two-column record: items and activity left, money right (O01, O04, R04) | **Adopt** at ≥ 1024. A single column with a sticky money bar at < 1024 | The kitchen side and the money side are different jobs. Keeping the bill visible while editing items matches the POS ticket |
| Header: number, status, ⋯ More, one primary (O05) | **Adopt.** The primary is the one legal next step (Take payment, Mark ready, Complete) | One primary, as on the till |
| Refund as a line under its payment (O01) | **Adopt.** Refunds nest under the payment they came from, with their own status (completed, **pending at gateway**, failed) | The balance never reopens (ORD-FR-34). The pending state must be visible on reload (ORD-FR-33) |
| Per-line kitchen status with "Mark served" (R04) | **Adopt** (ORD-FR-51) | Floor staff serve from the order page |
| "Late served" warning (R04) | **Adopt** only from `estimatedCompletionTime` (ORD-FR-55, BE-DR-05) | No fake thresholds |
| Timeline grouped and collapsible (O04, Shopify) | **Adopt**, from the server `auditTrail` with actor names (BE-ORD-04) | — |
| Avatar and initials for the customer (O01) | **Reject.** Text only, masked for VIEWER (Q46) | No letter placeholders (POS rule). PII minimum |

## 5. Refunds

### 5.1 What the leaders do
- **Stripe:**
  - The refund defaults to the full amount and can be lowered for a partial refund.
  - Choosing a reason is required, and "Other" requires a note.
  - Statuses: `pending`, `requires_action`, `succeeded`, `failed`, `canceled`.
  - Hovering "Refund pending" explains why (bank processing, payment not settled, insufficient balance), and it auto-fails after 45 days.
  - A partially refunded payment can be refunded again later.
- **Square:**
  - ••• → Issue refund.
  - Refund the whole sale, **itemised** (tick items; tax and discounts follow), or a **refund amount** with a reason.
  - The refund record shows the reason, amount, time and **cashier**.
- **Shopify:** refunds are capped per method at what that method paid. A refund shows "Pending" for up to 2 business days.
- **GlossGenius (O02):** "Refund amount" is prefilled, with "Max refundable amount: $168" under it, then "Refund to: Cash", then one "Refund" button. Success shows a confirmation, and the panel gains the refund line.
- **Patreon:** a separate confirm step with an irreversibility warning.

### 5.2 What we adopt and reject

| Pattern | Decision | Why |
|---|---|---|
| Prefilled max with "Up to ₹x refundable" under it (O02, Stripe) | **Adopt** (ORD-FR-31). Remaining = amount − completed − pending refunds | — |
| "Refund to" choice (O02) | **Adopt** as a TenderTiles-style single choice: **Original method** (gateway payments only), Cash, UPI, Card, Other (ORD-FR-32) | Indian counters often refund cash against a UPI or card payment |
| Required reason | **Adopt as optional free text plus quick chips** ("Customer complaint", "Wrong item", "Overcharged", "Order cancelled"); the chips fill the text | The PRD makes the reason optional (≤ 1000). Chips make it usually present without forcing it |
| A separate confirm step (Patreon) | **Adopt as a second view in the same dialog**: "Refund ₹70.00 in cash", plus what happens next ("Hand the cash to the customer" / "Goes back to the customer's UPI in 5–7 days") | ORD-FR-32 requires the method to be named. One dialog keeps the attempt key in one place |
| Pending explained in words (Stripe) | **Adopt:** "Refund pending at the gateway — don't refund this another way", with refund disabled on that payment (ORD-FR-33) | The double-refund risk is the goal G2 |
| Itemised refund (Square) | **Reject at launch:** amount only | No API for item refunds. Removing items on a paid order already yields "Refund X due" (ORD-FR-35), which covers the common case |
| Success modal (O02 step 5) | **Reject.** A toast with the amount, plus the new refund line appearing in place | No modal stacks; the result is visible where it belongs |

## 6. Edits, discounts, transfer, split, merge, cancel

- **What the leaders do:**
  - Square: "Select items" within an order to mark some ready.
  - Lightspeed: hold and cancel only from a long-press menu.
  - Shopify: lets staff "cancel and refund unfulfilled items" from the order view, and shows in-progress returns per item.
  - None of the docs show transfer, split or merge UIs in detail. Toast and Square do them on the POS floor plan by drag or "Move to table".
- **What we take:**
  - **Line actions follow the POS ticket pattern** (pos-redesign-brief §6): tap a line to select it, which reveals that line's actions (stepper, Cancel item with a reason, Mark served). There is never a row of icons on every line.
  - **Add items reuses the till's menu area and modifier panel** in a wide sheet. Staff learn one picker.
  - **Table moves use the till's TableTile grid** inside a sheet. Split adds an item checklist above it. Merge lists eligible open orders as radio rows, and orders with payments aren't listed (Q54).
  - **Cancel follows Shopify's lead in naming what happens to the money:** with payments, `REFUND_REQUIRED` turns the dialog into "Refund ₹x first", with a link per refundable payment (ORD-FR-37).
- **What we reject:** drag-to-move on the order page. That belongs to the floor plan (PRD 05).

## 7. Kitchen display

### 7.1 Ticket layout
- **Toast (KDS01–03):**
  - The header carries the server and check number, the dining option, the fire timer and PAID / NOT PAID. The header colour changes by age at configurable levels (for example yellow at 5 min, orange at 10, pink at 15), and new or changed tickets flash.
  - The body has course separators, qty + name at large size, and modifiers indented in a second colour.
  - Done items get a green check, and a yellow dot means "some stations done".
  - An optional border colour by dining behaviour.
- **Lightspeed (KDS04):**
  - Header fields (collection code, server, type, covers) as rows, which can be condensed to icons.
  - Course blocks with a **placed › started › done** timestamp row.
  - **One action button per item** that steps it ▶ start → bell ready → ✓ collected.
  - Ticket colour by status (New grey, Preparing blue, Ready green, On hold brown, Cancelled red).
  - Notes in blue, allergens in red.
  - Delayed and late tickets pulse orange and red.
- **Fresh (KDS07):**
  - A coloured header with the name, placed time and elapsed `00:02:30`.
  - An order-type chip (For here / Curbside / To go) and a ⋯ menu per ticket.
  - Items as a qty badge + name, with modifiers in teal below.
- **Petpooja:** timestamp, table, items, modifiers ("no onion", "extra spicy") and "a colour flag once the dish crosses its target prep time".

**Adopt:**
- the header band as the ticket's identity and age: number, place, elapsed, status words;
- **large qty + name**, with modifiers on their own lines in `muted-foreground` and **notes and allergy words in the `warning` text token with a note icon**;
- **per-item status glyph** plus a tap target per item (Lightspeed);
- a placed time plus elapsed (Fresh).

**Reject:**
- Lightspeed's four-row header table, which takes a third of the ticket for metadata;
- Toast's coloured modifier blocks: arbitrary colours, which break the token rule;
- PAID / NOT PAID on prep tickets, because cooks don't act on it. It shows only at a pass/expo view; at launch that's the all-stations view, as a small text label.

### 7.2 Density, layout and screens
- **Toast:**
  - Dynamic (ticket height follows its items) or grid (fixed rows × columns, tickets spanning cells).
  - Tickets fill top-left downward, then column by column, with **CONTINUED** where a ticket overflows into the next column (KDS03).
  - Text size S / M / L / XL and light or dark per device.
  - Swipe to scroll, with first/last buttons and a ticket count; the old paging is deprecated.
- **Lightspeed:** ticket zoom, Full / Condensed header, light/dark, "Direct line" (full tickets, gaps below) vs "Equal" (equal sections, truncated). FIFO, oldest on the left.
- **Fresh:** Tiled (most tickets, top-to-bottom then left-to-right), Classic (one horizontal rail like paper), Split (two rows by order type), Take-out. Each in light, dark or system.

**Adopt:**
- **dynamic-height tiles in fixed-width columns, filling column by column**, with a continuation block for tickets taller than a column;
- per-device **text size** (M / L / XL) and **theme** (dark default);
- **no paging and no hidden scrolling.** When tickets overflow the screen, a "+5 more →" edge chip scrolls one page horizontally;
- the KDS case studies' rule: minimise touches and avoid scrolling with greasy hands.

**Reject:** Classic single-row and Split layouts at launch. One layout done well is enough; the brief sizes it per screen.

### 7.3 Bump, recall and undo
- **Square:**
  - Tap an item to complete it, or tap the ticket banner to complete the whole ticket.
  - **3 s to undo by tapping again.**
  - A Completed tab with **Recall** at the bottom of each ticket.
  - Expo vs prep propagation is configurable.
- **Toast:**
  - Double-tap or swipe down to fulfil.
  - Recall reopens the last fulfilled ticket and marks it **RECALLED** in red.
  - "Show recently fulfilled" lists done tickets in green.
  - An item edited after fulfilment un-fulfils it.
- **Lightspeed:** tap the item button to step it. Double-tap or long-press the ticket for status. A **↺ undo for 5 s** after completing an item or ticket (KDS06 toast). The completed archive clears at end of shift.

**Our server constraint:** item moves backwards are legal (`ready → preparing → pending`), but **`completed` is terminal** (§5.1 of PRD 04). So:
- **Items:** one tap steps forward. **Back** is explicit, reached by long-press or the item ⋯, and works any time before the item is served.
- **Complete order:** a **3-second pending commit** on the button ("Completing… Undo 3"). Nothing is sent until it ends, so undo is real (Square / Lightspeed behaviour without a server recall).
- **Recently done:** a drawer of orders completed in the last 30 min, view-only with Reprint KOT. True recall needs an API change, listed as a decision for the user.

**Reject:** double-tap and swipe gestures as the only path. They are invisible and conflict with scrolling. A visible button is always present.

### 7.4 Station routing and all-day
- **Toast:** prep stations see only their items; the expediter sees everything and turns a ticket green when all stations are done. Single- or two-level expo, assembly lines, load balancing.
- **Square:** completing on prep clears other prep screens but shows a check on expo.
- **Petpooja and Restroworks:** station-wise running orders and brand-wise KDS for cloud kitchens.
- **All-day counts:**
  - Toast's All Day View: by item, or item + modifiers, and a **production-items strip** of up to 30 counts at the bottom (KDS01, KDS03).
  - Lightspeed's **Items list** side panel, grouped New / Preparing, with bulk bump (KDS05).
  - Fresh's ingredient all-day counts are a paid tier.

**Adopt:**
- `?stationId` from the Select;
- the station's colour on the header strip, mapped to a `chart-n` token;
- **"Waiting on other stations (N items)"** (ORD-FR-54);
- an **All-day panel** (Lightspeed style, right side, toggle) counting non-ready, non-cancelled item quantities by name across the loaded queue, grouped Queued / Preparing.

**Reject:**
- the bottom production strip at 1280, because it costs a ticket row. It's offered at 1920 as an option;
- bulk bump from the all-day panel at launch.

### 7.5 Priority, elapsed time and lateness
- **Vendors:** Toast uses configurable warning colours by age; Square yellow and red timers in minutes; Lightspeed delayed/late with a pulsing glow; Petpooja a colour flag past the dish's target time.
- **Ours, per PRD:** sort by priority weight, then oldest; warning at 10 min and critical at 15 min elapsed; **Late** when past `estimatedCompletionTime`.

**Adopt:**
- the elapsed band tints the header with `warning-soft` / `destructive-soft`, **with the elapsed text and a clock icon**, so colour isn't the only cue;
- **Late** as a solid `destructive` text pill in the header;
- priority as an **Urgent / High** word pill plus a 4 px left edge (`destructive` / `warning`).

**Reject:** pulsing glows. They're distracting over a 12 h shift, and reduced motion would kill them anyway. A single 2-pulse ring on arrival only.

### 7.6 Sound
- **Vendors:** Toast plays sounds for a new ticket, ready at expo, an item change and an item void. Square has "Play sound when new tickets arrive". Lightspeed has a bell ding and a checklist for when it's silent (device volume, muted tab, sound permission, another app playing).
- **Ours:** the PRD set of new order chime, urgent/high double beep, cancelled item and all ready (ORD-FR-58), plus the visible **"Sound is blocked — tap to enable"** control.

**Adopt:**
- Lightspeed's troubleshooting copy, in the sound popover;
- synthesised Web Audio tones, no audio files;
- **each sound distinct in pitch and rhythm**, so a cook can tell new from cancelled without looking.

### 7.7 Readability and touch (greasy hands, 2 m)
- **Sources:**
  - KDS case studies: greasy hands, so keep interactions minimal and avoid scrolling.
  - Touch targets: 1 cm minimum; for moving or distracted users ≥ 8 mm with ≥ 8–10 mm spacing. Capacitive screens are poor with gloves or wet hands, and some kitchens prefer **bump bars**.
  - Text at 0.6–2 m: body ≥ 18–24 pt and headings 36–48 pt, roughly 20 % larger than desktop, medium+ weight, no all-caps body, contrast ≥ 4.5:1 (7:1 preferred), anti-glare screens.
- **Adopt:**
  - **item rows ≥ 56 px tall, and the full width is the hit area**; ticket action ≥ 56 px; 12 px between tickets;
  - **item text 20 px at M, 24 px at L, 28 px at XL**; header number 28 / 32 / 36;
  - medium/semibold weights; no all-caps except the 3–5 letter "LATE" pill;
  - **keyboard and bump-bar operation** (most USB bump bars are HID keyboards), mapped in the brief.

## 8. Hall (customer) status board

- **Fresh Order Tracker (HALL01):** a TV with two columns, **Preparing** (muted) and **Ready** (accent), with large names. Bumping moves an order from Preparing to Ready, and bumping again removes it. Landscape or portrait. Logo and colours. It runs on a Fire TV stick.
- **Toast Order Ready Board:** In Progress / Order Ready, with theme, orientation, font size, sort and "how long ready orders stay". It's driven only by the expediter, so a kitchen without expo can't use it (a forum complaint).
- **Petpooja tokens:** a voice announcement when food is ready.

**Adopt:**
- two columns, Preparing and Ready, with **order numbers** (callable, the last 4 characters as on the till) in huge tabular figures;
- the business name and logo;
- Ready at the brand accent;
- an optional ready chime;
- "Ready" items stay until completed.

**Reject:**
- names. The hall gets no PII (ORD-FR-63).
- voice announcements at launch.

**Gap:** the API's display queue returns only `preparing` and `ready` orders by **order** status. PRD ORD-FR-64 defines Preparing by item status and adds "Picked up" (completed ≤ 30 min). That needs a small API change, or the PRD has to drop the column (brief amendments).

## 9. Summary: the ten things we take

1. **One Orders workspace** with route tabs, counts and a live indicator; the PRD routes stay as URLs.
2. **One legal next action per order**, as a verb button, from the domain transition table; everything else in ⋯.
3. **Peek panel on Open orders** at ≥ 1280; inline expansion on Approval and History.
4. **The order page as two planes:** kitchen (items with per-line status, activity) on the left, money (bill, payments with nested refunds, self-report, e-invoice) on the right.
5. **Refunds nest under their payment** with a status in words. A two-step dialog names the method. Pending at gateway blocks a second refund.
6. **Approval alerts work everywhere for MANAGER+**, escalate visibly at 2 and 5 min, and can repeat.
7. **KDS:** dark-first tiled columns, a header band for identity and age, large items with a status glyph, one tap per step, and an explicit Back.
8. **Complete with a 3 s undo** before anything is sent; "Recently done" view-only.
9. **All-day side panel**, station strip, sounds distinct by meaning, and bump-bar keys.
10. **Hall board:** two columns of big numbers, no PII.
