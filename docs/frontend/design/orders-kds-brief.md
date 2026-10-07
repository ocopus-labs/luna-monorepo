# Orders and kitchen display: design brief

- **Status:** proposal, 2026-10-07. This is the build spec for the PRD 04 web UI.
  - Behaviour comes from [PRD 04](../prd/04-orders-kds.md); where they disagree, the PRD wins.
  - Places that need a PRD or API change are marked **[PRD]** or **[API]** and listed in §15.
- **Evidence:** [orders-kds-research.md](orders-kds-research.md). References are in [`design-refs/orders/`](../design-refs/orders/) (O01–O05, KDS01–KDS07, HALL01), plus R01, R04 and R17, and the user's POS refs U01–U03.
- **Assumes the parallel `feat/orders-api` lands:**
  - BE-ORD-06 refund idempotency key;
  - BE-29 accept/reject MANAGER+;
  - BE-ORD-05 KDS excludes `pending_approval`;
  - BE-ORD-03 `order:updated` on payment writes, so the detail-page 20 s poll becomes a fallback only;
  - BE-ORD-01 summary aggregate;
  - BE-ORD-02 `completedFrom/To`;
  - BE-47 `paymentStatus` filter;
  - BE-ORD-04 actor names;
  - BE-46 cache bust;
  - BE-DR-05 default target time, so every order can show Late.
- **Inherits the till's visual language** ([pos.md](pos.md), [`screens/pos/`](screens/pos/)):
  - the light, airy canvas;
  - generous radius;
  - the owner's palette with one accent (`primary`);
  - hairline dividers;
  - Inter, with tabular numbers for money and times;
  - order numbers shown as the last 4 characters, emphasised (`shortOrderNumber`).
- **Rules that don't bend:**
  - semantic tokens only;
  - Solar icons via `<Icon>`;
  - cards only for discrete objects. Here those are KDS tickets, table tiles, tender tiles and hall-board numbers, nothing else;
  - INR as `en-IN`, with GST from the server's components;
  - money is bigint paise and server figures only;
  - WCAG 2.2 AA;
  - targets ≥ 44 px, and ≥ 48 px on the KDS, the hall board and the order page's primary actions;
  - light and dark on every screen.

## 1. The decisions

1. **One Orders workspace.**
   - `/orders`, `/orders/pending`, `/orders/pending-approval`, `/orders/history` and `/orders/completed` keep their URLs.
   - They render as route tabs under one "Orders" header: **Overview · Open · Approval · History · Completed**.
   - Tabs carry live counts where the count is a true figure: Open = `orders/active` minus approval; Approval = the server `total`.
2. **One verb per order.**
   - Lists and the detail header show the single legal next action ("Mark ready", "Complete", "Take payment") from the domain transition table.
   - Everything else lives in ⋯.
   - Illegal moves are never rendered (ORD-FR-01).
3. **The order page has two planes.**
   - **Kitchen** (left): items with per-line status, then activity.
   - **Money** (right): bill, payments with nested refunds, self-report, e-invoice.
   - Below 1024 they stack, and a sticky money bar keeps the balance and primary action at the thumb.
4. **The KDS is its own focused surface.**
   - Dark by default, with tiled fixed-width columns.
   - The header band carries identity and age; items are large rows with a status glyph.
   - **One tap steps an item forward**; Back is explicit.
   - Complete has a **3 s undo before it is sent**.
5. **Alerts are honest and everywhere they're needed.**
   - Approval alerts reach MANAGER+ anywhere in the app.
   - Every sound has a visual twin.
   - "Live" only ever reflects the socket manager's state.
6. **The hall board is numbers only.** Two columns, Preparing and Ready, with huge figures and no PII.

## 2. Role gating (PRD 04 §2 as UI)

The capability map (`can()`) decides visibility, computed in server loads. The ✗ cells below mean the control is **not rendered**, not disabled. Disabled is reserved for "allowed but not now", and it always comes with a reason.

> VIEWER role removed (decision 2026-10-07): ignore the VIEWER column and VIEWER masking below.

| Control | STAFF | MANAGER+ | VIEWER | ACCOUNTANT |
|---|---|---|---|---|
| Lists, detail, KDS tickets | ✓ | ✓ | ✓, customer names masked "R••••• S." | ✓ |
| Revenue KPIs and revenue totals | ✗ (not in DOM) | ✓ | ✗ | ✓ |
| Status verbs, item actions, Mark served | ✓ (paid orders: edits disabled with "A manager must change a paid order") | ✓ | ✗ | ✗ |
| Accept / Reject approval | ✗, shown as "Waiting for a manager" | ✓ | ✗ | ✗ |
| Transfer, split | ✓ | ✓ | ✗ | ✗ |
| Merge, delete, void payment, refund, e-invoice generate, export, clear payment guard | ✗ | ✓ | ✗ | e-invoice status read only |
| Discount | ✓ ≤ 20 %, then the manager PIN | ✓ | ✗ | ✗ |
| Confirm / reject self-report | ✓ | ✓ | ✗ | ✗ |
| Reprint KOT, print / send receipt | ✓ | ✓ | ✗ | ✗ |
| KDS | full | full | view-only: no buttons, items not tappable | view-only |

**Grace read-only** (`FEATURE_GRACE_READONLY`):
- Every write control stays visible but is disabled.
- One `ReadOnlyNotice` banner under the page header gives the billing link.
- On the KDS the banner is pinned in the top bar.

## 3. Orders workspace frame (all list tabs)

### 3.1 1280 × 800

```
┌ sidebar ┬──────────────────────────────────────────────────────────────────────────────────┐
│         │ Orders                                    ● Live   [⌕ Order no.   ⏎]  [Export]*   │  page header, 64
│         │ Today, Tue 7 Oct · Asia/Kolkata                                                  │
│         │ [Overview] [Open 14] [Approval •3] [History] [Completed]                          │  route tabs, 48
│         │──────────────────────────────────────────────────────────────────────────────────│
│         │  tab content                                                                     │
```

- **Header:**
  - Title 24/32 semibold, with a 13/18 muted subtitle (business date and timezone).
  - Right side: the `ConnectionIndicator`, then **Jump to order** (ORD-FR-15). Jump to order is a 240 px Input with a `hash` icon, "Order no." placeholder and a `Kbd` "/" hint; Enter → `GET by-number` → navigate, and a miss shows an inline "No order 6E93" under the field.
  - Export (*MANAGER+, History and Completed only) is an outline button.
- **Route tabs:**
  - New `PageTabs` in `packages/ui`: links with `aria-current="page"`, 48 px tall, a 2 px `primary` underline for the active tab, and count chips (`muted`, tabular).
  - The Approval count chip is `warning-soft` when > 0 and gets a 6 px `warning` dot. The dot is never the only cue: the number is there too.
- **Live indicator:**
  - Live is `success` dot + "Live".
  - Reconnecting is `warning` + "Reconnecting · updating every 15 s".
  - Offline is `destructive` + "Offline".
  - Refused is "Live updates unavailable". The text is always present, and a tooltip gives the last update time.

### 3.2 375 × 812
- The tenant shell's bottom nav stays. The header collapses to the title + `⌕` (opens jump-to-order in a top sheet) + the Live dot with a text tooltip.
- Tabs become a horizontally scrolling `PageTabs` with a fade edge. Count chips stay.
- Export moves into the header's ⋯.

## 4. Overview (`/orders`)

### 4.1 1280

```
│ Orders today        In the kitchen     Waiting approval     Net revenue · completed*   │  KPI strip (R17): plain figures
│ 42  +4 vs yesterday  9                 3  View →             ₹48,210.00  +₹3,120 vs yest│  32/40 tabular, deltas 13/18
│──────────────────────────────────────────────────────────────────────────────────────────│
│ Live queue                               Open all 14 →│ Needs approval 3        View all →│
│ #C2D4  T4 · Dine-in   3/5 ready ▰▰▰▱▱  12 min  [Mark ready]│ #9F21 QR · T7  ₹640  2 min   │
│ #6E93  Takeaway       Preparing         8 min  [ … ]     │   Masala dosa ×2, Chai ×2    │
│ #A1B0  T2 · Dine-in   Ready             3 min  [Serve]   │   [Reject]   [Accept]        │
│ … up to 8 rows                                           │ #4C11 Online · Pickup …      │
│                                    ~ 760                 │              ~ 360            │
```

- **KPI strip:** four figures on the page surface, with no boxes and hairline vertical separators.
  - Labels 13/18 muted; figures 32/40 semibold tabular.
  - Deltas use text with a `success` / `destructive` text token and an arrow icon: "+4 vs yesterday" (ORD-FR-73).
  - Each figure is its own `Section`. A failed tile shows "—" with a 16 px warning icon and "Couldn't load · Retry" (ORD-FR-05).
  - Revenue shows only for MANAGER+ and ACCOUNTANT. For STAFF the grid has three columns, and no revenue appears in the DOM.
  - "Waiting approval" is a link to the Approval tab.
- **Live queue:**
  - The 8 oldest-first open orders from `orders/active`, as compact rows (same anatomy as §5, 56 px), plus "Open all 14 →".
  - Empty: "Nothing in the kitchen right now." in muted text, with no illustration.
- **Needs approval rail (360):**
  - Up to 5 rows from the same source, each with the first items, the total and the waiting age.
  - MANAGER+ get Reject (outline) and Accept (primary, 48 px). STAFF see "Waiting for a manager" in muted text.
  - Rows link to the Approval tab with that row expanded.
  - The rail is absent when the business has no QR or online ordering (feature `online_ordering` / `qr_ordering` off) and nothing is pending.

### 4.2 375
The KPI strip becomes a 2 × 2 grid of figures (no boxes), then the Needs approval rows (when present), then the live queue as stacked rows (§5.2).

## 5. Open orders (`/orders/pending`)

### 5.1 1280: table + peek panel

```
│ [All 14] [Dine-in 9] [Takeaway 4] [Delivery 1]   [⌕ Search number, table, item]  ☰ Table | ▦ By table │
│──────────────────────────────────────────────────────────────────────────────────────────────────────│
│ Order   Place          Items                      Kitchen            Age      Payment       Total     │ 40 header
│ C2D4    T4 · Dine-in   Masala dosa ×2, Chai…  5   ▰▰▰▱▱ 3/5 ready    12 min   Unpaid ₹540   ₹540.00 [Mark ready] ⋯ │ 56 rows
│ 6E93    Takeaway       Paneer tikka …         2   Preparing          8 min    Paid          ₹310.00 [ … ] ⋯       │
│ A1B0    T2 · Dine-in   …                      4   Ready              3 min ⚑Late Part paid ₹120  …  [Serve] ⋯   │
```

- **Data:** the full `orders/active` (minus `pending_approval`).
  - Search and the type tabs filter client-side over the full set, which is allowed because it isn't paged (ORD-FR-07).
  - Sort: oldest first; the Age column header toggles newest first.
- **Built on `DataTable`:** `mode: 'client'`, `density: 'comfortable'` (56 px rows), and the `rowHref` for detail.
  - **Order:** the last 4 characters at 17/24 semibold tabular. A 13 px source badge (QR / Online) follows when not POS.
  - **Place:** "T4 · Dine-in", or "Takeaway", or "Delivery".
  - **Items:** the first 2 names truncated, plus the count.
  - **Kitchen:** a 5-segment progress bar (from `deriveReadiness`, cancelled excluded) + "3/5 ready" when mixed. Otherwise the order status badge.
  - **Age:** minutes since creation, `warning` text from 10 min and `destructive` from 15 min, plus a `⚑ Late` pill past the target (ORD-FR-55).
  - **Payment:** a status badge, then "₹540 due" when the balance is > 0.
  - **Total:** tabular, right-aligned.
  - **Actions:** the verb button (outline, 40 px in the table, with a 48 px hit area) and ⋯ (Print receipt, Reprint KOT, Open order).
- **Verb map** (from `ORDER_TRANSITIONS` + readiness):
  - `active` and none started → "Start" (preparing);
  - all ready → "Serve" (serving) on dine-in, else "Complete";
  - `ready` / `serving` → "Complete";
  - `preparing` → no forward verb (the kitchen drives it), only ⋯.
  - Complete with `balanceDue > 0` → AlertDialog "₹540.00 is still due. Complete anyway?" with [Take payment] [Complete unpaid] (ORD-FR-02).
- **By table:** groups dine-in rows under a table subheader ("T4 · 2 orders · ₹880 due") using DataTable grouping; takeaway and delivery follow.
- **Peek panel (≥ 1280):**
  - Clicking the row body (not the number link) opens a 400 px right panel inside the page (R04 / O01), leaving the table visible at reduced width.
  - It shows the header, items with per-line status and Mark served, the totals and balance, and [Take payment] [Open order →]. Esc closes it.
  - Below 1280, a row click navigates to the detail.
- **View preference:** Table / By table is the device pref `orders.pending.view`.
- **Realtime:** rows enter with a 600 ms `primary/8` tint (as the POS's line-in); rows that leave fade out over 160 ms.

### 5.2 375: stacked rows (not cards)

```
│ C2D4  T4 · Dine-in          12 min │  row 1: number 17/24, place, age (right)
│ Masala dosa ×2, Chai ×2 +1  ▰▰▰▱▱ │  row 2: items muted 13/18, readiness bar
│ Unpaid · ₹540 due     [Mark ready] │  row 3: payment, 48 px verb at the thumb edge
│────────────────────────────────────│  hairline
```

Tapping the row opens the detail; the verb and ⋯ are separate 48 px targets. The type tabs become a horizontal chip row.

## 6. Approval (`/orders/pending-approval`)

```
│ 3 waiting · newest alerts play a sound            🔔 Reminders: every minute ▾  ◐ Sound on │
│──────────────────────────────────────────────────────────────────────────────────────────│
│ ▾ 9F21  QR  T7 · Dine-in   Priya S.   4 items   ₹640.00  Unpaid   2 min  [Reject] [Accept]│
│      2  Masala dosa         Large · Ghee roast                         ₹390.00            │  inline expansion (R17)
│      2  Masala chai         Less sugar                                  ₹80.00            │
│      Note: "Allergic to peanuts"                                                         │  warning text token + note icon
│      CGST ₹… · SGST ₹… · Total ₹640.00                                                    │
│ ▸ 4C11  Online  Pickup 7:30 pm  Arjun K.   2 items   ₹420.00  Paid online   5 min  …      │
```

- **Data:** `GET /orders?status=pending_approval` paged with `total` ("50 of 60" + pagination; ORD-FR-46), live by ORD-FR-17.
- **Rows:**
  - The first row auto-expands, and the others expand on click or Enter.
  - The source badge is "QR" or "Online" (`info-soft`), never colour alone.
  - The age ticks each 15 s: `warning` text from 2 min, `destructive` from 5 min ("5 min waiting").
- **Accept (MANAGER+):** primary, 48 px.
  - Optimistic: the row slides out and a toast reads "Accepted 9F21 · sent to the kitchen".
  - Rollback on failure.
  - 409 → remove and toast "Already handled by another manager" (ORD-FR-48).
- **Reject:** opens a Dialog with reason chips ("Item unavailable", "Kitchen closing", "Too busy", "Other") filling an optional Textarea (≤ 500), then [Keep order] [Reject order] (destructive).
  - A prepaid order gets the line "₹420 was paid online. Rejecting will need a refund." When the API returns `REFUND_REQUIRED`, the dialog switches to the refund route (ORD-FR-37 / -48).
- **STAFF:** the same rows with the actions replaced by muted "Waiting for a manager".
- **Sound and reminders:**
  - A chime on each new approval order.
  - The reminder Select (Off / Every minute / Every 2 minutes; device pref `orders.approval.reminder`, default "Every minute" for MANAGER+) repeats the chime while any order has waited > 60 s **[PRD]**.
  - The sound control shows the blocked state until a gesture (§12).
- **Empty:** "No orders waiting. QR and online orders that need a manager show up here."

## 7. History (`/orders/history`) and Completed (`/orders/completed`)

### 7.1 History, 1280

```
│ [Status: Any ▾] [Type: Any ▾] [Payment: Any ▾] [📅 1 Oct – 7 Oct 2026 ▾]   [Clear]             │ filters, all in the URL
│ 1,284 orders · Gross ₹6,42,100.00 · Refunds −₹4,200.00 · Net ₹6,37,900.00*                     │ BE-ORD-01 aggregate strip
│ Order   Placed            Place          Customer     Items  Status      Payment          Total │
│ C2D4    7 Oct, 12:41 pm   T4 · Dine-in   Priya S.     5      Completed   Paid · UPI   ₹540.00 ⌄│ 48 compact rows
│ Show 50 ▾ of 1,284                                                   ‹ 1 2 3 … 26 ›             │
```

- **Built on `DataTable` server mode:** `searchParamsToTableState` / `tableStateToSearchParams` keep the page and size in the URL with the filters (ORD-FR-09).
- **Date range:** new `DateRangePicker` (business timezone, date keys, exclusive next-day end, presets Today / Yesterday / Last 7 days / This month). `to < from` is blocked in the picker; a bad URL shows an inline error above the table instead of rows (edge case 13).
- **Status:** the shared enum, incl. "Needs approval". **Payment** (BE-47): Any / Unpaid / Part paid / Paid / Part refunded / Refunded. Refunds never appear as an order status.
- **Summary strip:**
  - Plain text figures from BE-ORD-01. Revenue figures are MANAGER+ / ACCOUNTANT only; others see the count.
  - It goes to "—" while that query loads or fails, independently of the table.
- **Rows:**
  - Click → detail. The `⌄` (or → on a focused row) expands inline with the items, the payments (method · amount · refunds) and an "Open order" link (R17).
  - ~~Customer names are masked for VIEWER.~~ Dropped (VIEWER removed 2026-10-07).
- **Export (MANAGER+):** header button → `GET /orders/export` with the URL filters, through the client (ORD-FR-12). It shows a spinner in the button and a toast with the file name.
- **Mobile:** stacked rows (number + date / place + status / total). Filters move into a "Filters (2)" bottom sheet, and the summary strip wraps to two lines.

### 7.2 Completed
- The same table and anatomy.
- Instead of the date range: a `SegmentedControl` **Today · Yesterday · All**, on completion time (BE-ORD-02), in the URL as `?range=`.
- The extra "Completed" column shows the completion time.
- Payment shows a status + method ("Paid · Cash + UPI").
- The summary strip comes from BE-ORD-01 over the same range.
- Live (ORD-FR-17) only on Today: new completions insert at the top with a tint.

## 8. Order detail (`/orders/[orderId]`)

### 8.1 1280

```
│ ← Orders                                                                                      │
│ Order …C2D4   [Preparing] [Unpaid]  ⚑ Late by 4 min          [⋯ More]  [Print ▾]  [Take payment ₹540.00] │ 64
│ T4 · Dine-in · POS · Placed 12:41 pm by Ravi · Target 1:05 pm                                  │ 13/18 muted
│───────────────────────────────────────────────┬──────────────────────────────────────────────│
│ Items · 3 of 5 ready             [+ Add items] │ Bill                                         │
│ 2  Masala dosa          Large · Ghee  ✓ Ready │ Subtotal · 5 items              ₹520.00      │
│                                   [Mark served]│ Discount 10% · Change           −₹52.00      │
│ 1  Paneer tikka                     ◔ Preparing│ CGST 2.5%                         ₹11.70     │
│▌1  Lime soda                          ○ Queued │ SGST 2.5%                         ₹11.70     │
│    Note: less ice                              │ ┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄      │
│    [− 1 +]  [Cancel item]  [Mark ready]        │ Total                           ₹491.40      │
│ ~~1  Filter coffee   Cancelled · out of stock~~│                                              │
│                                                │ Payments                                     │
│ Activity                                       │ ┌ Customer reported ₹491.40 by UPI ───────┐ │  self-report (only card here)
│ ● 12:58  Ravi marked Masala dosa ready         │ │ Ref UTR 4021… · reported 12:57 pm        │ │
│ ● 12:41  Ravi sent to kitchen · KOT printed    │ │ Check your bank or UPI app first.        │ │
│ ● 12:40  Order created by Ravi (POS)           │ │ [Reject]          [Confirm received]     │ │
│   Show all 12 ›                                │ └──────────────────────────────────────────┘ │
│                                                │ Paid ₹0.00 · Due ₹491.40                     │
│                                                │ E-invoice · Not generated  [Generate]*       │
│                 ~ 720                          │                 ~ 400                        │
```

#### Header
- "Order …C2D4" (20/28 + emphasised last 4).
- Badges: order status and payment status.
- `⚑ Late by 4 min`: `destructive` text pill, only with a target time.
- Meta line: type · table · source · placed time · staff · target.
- **Primary verb, by priority:**
  1. **Confirm or reject the report** (when a self-report is open; scrolls to and focuses the card);
  2. **Take payment ₹x** (when the balance is > 0 and the status allows);
  3. else the next status verb.
- **Print ▾:** Receipt (latest settled payment; "No payment to print yet" when none, ORD-FR-67), Reprint KOT (ORD-FR-66), Thermal, Send by WhatsApp / Email.
- **⋯ More:** Apply discount, Transfer table, Split items, Merge another order*, Cancel order, Delete order*, Clear payment guard* (only while one is stuck). *MANAGER+ only. Each item appears only when it's legal now.

#### Items (kitchen plane)
- **Line rows:** 56 px, the POS ticket pattern.
  - qty 15/20 semibold, name 15/20, picks 13/18 muted on one line.
  - Kitchen status on the right: glyph + word (`○ Queued`, `◔ Preparing`, `✓ Ready`, `✓✓ Served`), tokens neutral / info / success / muted.
  - Cancelled lines are struck through in `muted-foreground` with "Cancelled · <reason>".
- **Selecting a line** (tap / Enter; one at a time; a 3 px `primary` bar and a `muted` surface) reveals its 48 px action row, offering only legal actions:
  - qty stepper;
  - Cancel item (Dialog with the domain reasons as radio chips + an optional note);
  - Mark ready / Back / **Mark served** (ORD-FR-51; per item transitions; single-flight per item);
  - Remove (unsent / pending only, per the API).
- **Mark served** also shows at rest on ready lines, as an outline 40 px button with a 48 px hit area, so serving is one tap from the page (R04).
- **Settled orders as STAFF:** controls render disabled, with "A manager must change a paid order" under the Items heading (ORD-FR-39).
- **+ Add items:** opens the till's `MenuArea` + `ModifierPanel` in a right `Sheet` 720 px (full height < 1024; a full-screen sheet at 375).
  - Its footer shows the added lines, "Preview total ₹x" from `POST /orders/quote`, and [Add to order].
  - Settled orders as MANAGER: the footer says "This reopens the bill as part paid".
- **"Refund ₹x due"** (`refundRequired`): a `warning` text row at the top of the Payments block and a badge in the header. It links to the refund dialog prefilled (ORD-FR-35).

#### Activity
- A vertical list with a 1 px rail and 8 px dots; the dot is `primary` for money events, `muted-foreground` otherwise.
- Each entry: time 13 tabular, then "<actor> <event>" 14/20 (BE-ORD-04 names; "Staff member" fallback; never a UUID).
- The newest 5 show, then "Show all 12 ›" expands in place.
- Discount approvals read "Discount 30 % approved by Meera" (ORD-FR-71).

#### Money plane
- **Bill:** strictly the server `pricing` (GST lines from `componentTotals`), with the same anatomy as the till ticket totals. "Change" on the discount opens the shared discount dialog with the PIN path (ORD-FR-40 / -71).
- **Payments:** rows of `method icon · method · amount · time · status`.
  - Refunds nest under their payment with a 16 px indent and a hairline connector: `↳ Refund −₹70.00 · Cash · 1:20 pm · Meera`, status word right.
  - Status words: "Refunded" (`muted`), "Pending at gateway" (`warning-soft` badge), "Failed — nothing refunded" (`destructive` text).
  - Row ⋯ (MANAGER+): **Refund** (only when remaining > 0 and no pending refund), View receipt, Void payment.
  - With a pending refund, Refund is replaced by "Refund pending at the gateway — don't refund this another way" in `warning` text, plus a "Check again" link (refetch).
- **Self-report:**
  - The one bordered block on the page (`warning-soft` surface, `warning` 1 px border). It's discrete and needs a decision.
  - Content: amount (24/32), method, reference ("none given"), reported-at (`createdAt`), and the check line.
  - Buttons: [Reject] (outline) [Confirm received] (primary). Both lock while either is in flight.
  - Confirm opens an AlertDialog: "Confirm ₹491.40 by UPI arrived? This marks the bill paid."
  - Reject opens a Dialog with an optional reason ≤ 500.
  - Outcomes follow ORD-FR-28. The 409 copy is inline in the block, not a toast.
- **Balance line:** "Paid ₹x · Due ₹y", or "Paid in full", or "Net paid ₹x after refunds" (never a new due from a refund, ORD-FR-34).
- **Add payment:**
  - The header's "Take payment" or a secondary in the block opens the **shared payment surface** (the till's `PaymentPanel`) in a right `Sheet` 480 px, or a full sheet at 375.
  - The surface keeps its cash keypad, UPI QR, card reference and split, with the same keys and states (ORD-FR-22).
  - **While a self-report is open,** the button is replaced by "Confirm or reject the customer's report first" plus the link "Collect a different payment". That link opens an AlertDialog: "The customer says they already paid ₹491.40. Collecting again may charge them twice." [Back] [Collect anyway] (ORD-FR-29).
  - **While a gateway guard is pending** (BE-POS-06), the block shows the guard: "Checking a ₹491.40 Razorpay payment started 12:59 pm. Don't take payment another way." [Check again]; MANAGER+ also get [Clear payment guard] (Dialog with a required reason, ORD-FR-72).
- **E-invoice (MANAGER+ / ACCOUNTANT read):**
  - A label/value list: status badge ("Simulated — not valid" in `warning`), IRN (mono, truncated + CopyButton), time, e-way bill.
  - Generate buttons per ORD-FR-69.
  - STAFF: the section is absent and no request is made.

### 8.2 Refund dialog (Dialog, 480 px; full-height sheet at 375)

```
Step 1                                          Step 2 (confirm)
┌ Refund UPI payment ───────────────── ✕ ┐     ┌ Refund ₹70.00 in cash ─────────────── ✕ ┐
│ Paid ₹491.40 · 12:59 pm                │     │ Hand ₹70.00 cash to the customer.       │
│ Already refunded ₹30.00                │     │ Payment: UPI ₹491.40 · Order …C2D4      │
│ Amount              Up to ₹461.40      │     │ Reason: Wrong item                      │
│ [ ₹70.00                    ] [Full]   │     │                                         │
│ Refund to                              │     │                                         │
│ [Original UPI*][Cash][UPI][Card][Other]│     │                                         │
│ Reason (optional)                      │     │                                         │
│ (Wrong item)(Overcharged)(Complaint)   │     │                                         │
│ [ textarea                          ]  │     │ [Back]              [Refund ₹70.00]     │
│ [Cancel]                 [Review →]    │     └─────────────────────────────────────────┘
└────────────────────────────────────────┘
```

- **Amount:** `MoneyInput` in paise, `0 < x ≤ remaining`. Remaining comes from `GET /payments/:id/refunds` (completed + pending). "Full" fills the remaining.
- **Refund to:** TenderTiles. "Original UPI / Razorpay / Stripe" appears only for gateway payments, and only original-method refunds go to the gateway (ORD-FR-32).
- **Step 2:** the confirm copy names the method and what happens next. For gateway: "Goes back to the customer's account in 5–7 working days."
- **Key and in-flight state:** one `newAttemptKey()` per dialog attempt, held in a client-core refund-attempt store keyed by payment id (ORD-FR-36, edge case 14).
  - While in flight, the dialog locks with "Refunding…".
  - An unknown outcome (timeout, network, 5xx) locks it on "Checking refund…", retrying the same key with backoff. Close stays available, and reopening resumes the attempt.
  - Throttle 429: "Try again in 2 s" countdown on the button.
- **Outcomes:**
  - 200 → close, toast "Refunded ₹70.00 in cash", the refund line appears.
  - 503 / 409 pending codes → close, and the payment shows Pending at gateway.
  - 422 → stays on step 2 with "Nothing was refunded: <reason>" (`destructive` text) and [Back].

### 8.3 Other dialogs and sheets
- **Cancel order:**
  - An AlertDialog with an optional reason and [Keep order] [Cancel order].
  - On `REFUND_REQUIRED` it switches in place to: "₹491.40 has been paid. Refund the payments first, then cancel." It lists each refundable payment with [Refund], and after refunds Cancel is offered again (ORD-FR-37).
- **Delete:** an AlertDialog. On `ORDER_HAS_PAYMENTS`: "This order has payments or an invoice, so it stays in your records." [Cancel order instead].
- **Transfer:** a right Sheet with the till's `TableTile` grid (free / reserved selectable, others disabled), then [Move to T6].
- **Split:**
  - Step 1 is an item checklist (`Checkbox` rows, cancelled lines not selectable, "2 of 4 selected").
  - Step 2 is the table grid.
  - Selecting all items shows "That moves the whole order — Transfer instead" and switches the action. After success, the new order opens.
- **Merge (MANAGER+):** radio rows of eligible open orders (not paid, not approval), then confirm: "Move B's items into this order? B will be cancelled and T2 freed."
- **409 on any write:** a toast "Changed by someone else — updated", then refetch (ORD-FR-03). Dialogs reset their open state on failure (ORD-FR-25).

### 8.4 375 and 768
- **< 1024, one column:** header (number, badges, Late, meta); Items; Bill; Payments; Activity; E-invoice.
- **Sticky bottom bar** (72 + safe area): "Due ₹491.40" (or "Paid in full") and the primary verb. ⋯ More opens a bottom sheet with the same list. Print sits in the header's ⋯ on phones.
- Line action rows wrap to two lines of 48 px buttons.

## 9. Kitchen display (`/kitchen-display/orders`)

### 9.1 Surface
- **Focused shell** (`shellFocus`, as the till): no tenant sidebar, bottom nav or page padding.
- `/kitchen-display` redirects to `/kitchen-display/orders`.
- **Theme:** dark by default regardless of the app's light/dark preference. Device pref `kds.theme` (Dark / Light / Match app), applied by scoping `.dark` to the KDS root.
- **Top bar, 56 px:**

```
┌ ≡  [Station: All stations ▾]  [All 12][New 5][Cooking 4][Ready 3]     ● Live  12:58  🔊  ▤ All-day  ↺ Recently done  ⛶ ┐
```

  - `≡` opens the app-nav sheet with "Leave kitchen display".
  - The station `Select` (ORD-FR-62, in the URL as `?stationId`).
  - Filter `SegmentedControl` with counts (`touch` size, 48 px; ORD-FR-55 all / pending / preparing / ready; labels **New / Cooking / Ready**).
  - The Live indicator.
  - The clock (HH:MM, 20 tabular).
  - The sound control (§12).
  - All-day toggle, Recently done, Fullscreen, and ⋯ (Text size M / L / XL, Theme, Keyboard keys).
- **Ticket area:** fills the rest. Tickets are cards (discrete objects) on the `background` canvas.

### 9.2 Ticket anatomy

```
┌▌ C2D4             12:41 ┐   header band, 64: number 28/32 bold tabular · elapsed m:ss 24 tabular right
│▌ T4 · Dine-in   [QR] [URGENT] │   place 17/24 · source and priority word pills
│▌ ⏱ 12 min  ⚑ LATE          │   age line (only when ≥ 10 min or late)
├──────────────────────────┤
│ ○  2  Masala dosa         │   item row ≥ 56: glyph 24 · qty 20 bold · name 20/26 semibold
│        Large · Ghee roast │   modifiers 16/22 muted, one per line when > 2
│        ✎ No onion         │   note: warning text token + note icon
│ ◔  1  Paneer tikka        │   preparing: primary glyph
│ ✓  1  Lime soda           │   ready: success glyph, name muted
│ ✕  ~~1 Filter coffee~~    │   cancelled: struck, "Cancelled" 14
├──────────────────────────┤
│ Waiting on Bar (2 items)  │   station meta, 14 muted (ORD-FR-54)
│ [ Start all ]   or  [ Complete ]  or  [ Station ready ] │  56 full width
└──────────────────────────┘
```

- **Width:** 296 px fixed. Radius 16. A 1 px `border` on `card`. No shadow.
- **Left edge (4 px):**
  - priority urgent → `destructive`, high → `warning`;
  - else the station colour (as `chart-n`) on the station view;
  - else none.
- **Header band surface by age:**
  - < 10 min → `muted`;
  - 10–15 → `warning-soft` (text `warning-soft-foreground`);
  - ≥ 15 → `destructive-soft`.
  - Past target → also the solid `destructive` "LATE" pill.
  - The text and the clock icon carry the meaning; colour reinforces it.
- **Elapsed:** m:ss under 60 min, then "1 h 04". It ticks from one shared 1 s clock (a single `setInterval` for the whole board).
- **Items:**
  - The whole row is the target.
  - **Tap steps forward:** pending → preparing → ready. A ready item shows "Served" in its ⋯ (STAFF+, Q52).
  - **Long-press (500 ms), the row's ⋯ (48 px, right), or the `B` key** opens Back / Served.
  - Optimistic, with revert on failure and single-flight per item (in flight: the glyph becomes a spinner, further taps ignored). The response codes follow ORD-FR-57; "Already served" on the terminal 400 (edge case 6).
- **Footer action, one at a time:**
  - **Start all** (any pending; one bulk call, ORD-FR-52);
  - **Station ready** (station selected and all shown items done; bulk);
  - **Complete** (no station, all non-cancelled items ready/served, status allows; ORD-FR-53).
  - The button is `primary` for Start all and Complete, and outline for Station ready.
- **Complete commits after 3 s:** the button becomes "Completing · Undo (3)" with a draining `primary` underline. Tapping it, or `U`, cancels. Then it sends `PATCH status completed`, and the ticket fades out in 200 ms. **[PRD]**
- **Arrival:** a new ticket gets a 2-pulse `primary` ring (2 × 300 ms) and the chime. Under reduced motion it's a static ring for 3 s.
- **Long tickets:** if a ticket is taller than the column, it continues at the top of the next column with a "C2D4 · continued" header band (Toast).
- **View-only roles:** no glyph targets, no footer, and "View only" in the top bar.

### 9.3 Layout per screen

| Screen | Columns × ticket width | Gap / padding | Text size default | Notes |
|---|---|---|---|---|
| 1280 × 800 landscape (10–11" tablet) | 4 × 296 | 12 / 16 | M: items 20/26, number 28 | about 8–10 average tickets visible |
| 1920 × 1080 landscape (TV, 24"+ monitor) | 6 × 296 at M; 5 × 352 at L | 16 / 24 | **L** auto when width ≥ 1600 and `pointer: fine` is absent: items 24/30, number 32 | Optional bottom all-day strip (device pref) |
| 1024 × 768 | 3 × 312 | 12 / 16 | M | — |
| 768 portrait / 375 phone | 1 column of full-width tickets, vertical scroll | 12 / 12 | M | Supported for checking, not designed for a station. A one-time hint: "Use landscape on a tablet for the kitchen" |

- **Fill order:** tickets flow column by column, top to bottom, sorted by priority weight then oldest (ORD-FR-55).
- **Overflow:** when tickets overflow horizontally, a 48 px "+5 more ›" chip pins to the right edge and scrolls one screen. There's no paging and no vertical scroll at ≥ 1024.
- **All-day panel:**
  - A 320 px right panel that pushes the columns (one fewer column).
  - Two groups, New and Cooking. Rows are "qty · name" at 20/26 with modifiers aggregated only when identical, sorted by qty.
  - It counts non-cancelled, non-ready item quantities across the loaded queue for the current station. That's computed client-side over the full unpaginated `orders/active` (ORD-FR-07 allows it) **[PRD]**.
  - Tapping a row highlights the matching items on tickets for 3 s.
- **Recently done:** a right Sheet listing orders completed in the last 30 min (`GET /orders?status=completed&completedFrom=` BE-ORD-02): number, place, completed time, items collapsed, and [Reprint KOT]. View-only (see §15 decision D1).

### 9.4 KDS states
- **Loading:** skeleton tickets: 4 / 6 columns of 2 card skeletons each, mirroring the header band and 3 item rows.
- **Error:** ErrorState in the ticket area, "Couldn't load tickets. Retrying every 10 s." [Retry]. Never "All caught up" (ORD-FR-60).
- **Empty (success only):** "All caught up" with the kitchen icon (duotone 48, `muted-foreground`) and "New orders appear here with a chime."
- **Feature / plan:** `kds` disabled → FeatureDisabledState with the owner's settings link. `PLAN_FEATURE_REQUIRED` → UpgradeState (ORD-FR-50).
- **Stations list 403:** the Select is replaced by its reason, never "no stations".
- **Station deleted:** "This station no longer exists" + [Show all stations] (edge case 7).
- **Socket refused:**
  - `BUSINESS_SUSPENDED` / `DELETED` → the suspended screen, with no polling (edge case 12).
  - `FORBIDDEN` → forbidden.
  - `UNAUTHENTICATED` → the sign-in sheet.

## 10. Hall board (`/kitchen-display/status`)

```
┌ ◉ Chai Point                                                        12:58 ┐   56: logo 40 + name 24/32
│ Preparing                         │ Ready                                  │   column titles 32/40; Ready in primary
│                                   │                                        │
│   C2D4    6E93    A1B0            │    9F21        4C11                    │   numbers: 72/80 bold tabular (1920);
│   77B2    D0E1                    │    (new: pulses 2×)                    │   Ready numbers 96/104 on a primary-soft well
│                                   │                                        │
│ Order numbers match your receipt.                                          │   footer 20 muted
```

- **Full-screen, focused shell.** Dark by default (`hall.theme`).
- **Two columns:**
  - Preparing (40 %, `muted-foreground` numbers).
  - Ready (60 %, `foreground` numbers on a `primary/10` surface, with a `primary` column title). The emphasis comes from size and position as well as colour.
- **Numbers:** the last 4 characters (the receipt shows the same emphasis). New Ready numbers pulse twice and optionally chime (`hall.sound`, off by default).
- **Sizes:** 1280 → Preparing 56, Ready 72. 1920 → 72 / 96. Grid wraps; overflow auto-scrolls every 8 s, paused 10 s after any interaction (ORD-FR-65).
- **Controls:** fullscreen, sound, theme and exit live in an overlay bar that appears on pointer move or tap and auto-hides after 5 s.
- **Data:** `join:display <slug>` + `display:changed` → refetch `GET display/:slug/queue`, uncached, with a 10 s poll while not live. No PII reaches the board (ORD-FR-63).
- **"Picked up":** not shown until the queue returns recent completions **[API]**, see D3.
- **States:** loading skeleton columns; "Board not found" (`NOT_FOUND`); error with auto-retry; empty "No orders right now" in 32 muted.

## 11. Realtime and polling

| Screen | Room | Events → action | Fallback poll (not live) | On reconnect |
|---|---|---|---|---|
| Overview, Open, Approval, Completed (Today), Detail, KDS | `business:<id>` via the client-core socket manager (`acquire`/`release`, FND-FR-57) | `order:created`, `order:updated`, `order:completed`, `item:status` → coalesced 400 ms, uncached refetch of the affected query keys; `item:status` patches the KDS ticket in place when the order is loaded | 15 s (lists), 10 s (KDS), 20 s (detail) | One refetch |
| History | none | Refetch on focus and Refresh only | — | — |
| Hall | `display:<slug>` | `display:changed` → refetch the queue | 10 s | One refetch |
| Shell (MANAGER+ only) | `business:<id>` (shared, ref-counted) | `order:created` with `pending_approval` → nav badge count refetch (server `total`) + alert toast unless on the Approval page **[PRD]** | 30 s count poll | One refetch |

- The detail page also refetches payments on BE-ORD-03 `order:updated`. Its 20 s poll runs only while not live.
- **Leaving any screen releases the room and its handlers.** The socket stays connected for the shell (ORD-FR-59; e2e: three KDS visits leave one handler set).
- **Optimistic writes ignore their own echo:** the refetch reconciles, and the item override clears when server data matches (as in the old KDS's `optimisticStatuses`).

## 12. Sounds

One `AlertSounds` engine in client-core: Web Audio oscillators, no files, a gain capped at 0.6, and a 150 ms minimum gap with de-duplication per event id.

| Sound | Where | Pattern | Visual twin |
|---|---|---|---|
| New order | KDS | two rising tones (660 → 880 Hz, 120 ms each) | 2-pulse ring on the ticket |
| Urgent / high new order | KDS | double beep ×2 (880 Hz, 80 ms) | ring + URGENT pill |
| Item cancelled | KDS | one low tone (330 Hz, 250 ms) | the struck item flashes `destructive-soft` 1 s |
| All ready | KDS | three-note chime (523, 659, 784 Hz) | ticket footer turns to Complete |
| Approval waiting | Approval, shell (MANAGER+) | bell-like (784 Hz + harmonic, 400 ms); repeats per reminder setting | count badge, alert toast |
| Ready on hall | Hall (opt-in) | soft two-note | number pulse |

- **Unlocking:**
  - Before the first gesture, the sound control reads **"Sound is blocked — tap to enable"** (a `warning-soft` pill, 48 px). Any tap unlocks it and plays a 50 ms confirmation tick.
  - Mute is the device pref `kds.sound` / `hall.sound` / `orders.approval.sound`.
  - The popover lists the checks: device volume, muted tab, another app playing.
- **No other sounds in the area by default.** Payments and refunds stay silent.

## 13. Keyboard and bump bars

| Screen | Keys |
|---|---|
| Orders workspace | `/` jump to order · `1`–`5` switch tab (not in inputs) · ↑/↓ move the row focus · Enter open · → expand the row (History, Approval) · Space open the peek (Open) · Esc close peek / dialog |
| Approval (MANAGER+) | ↑/↓ row · Enter expand · `A` accept the focused, expanded row · `R` reject (opens the dialog). A and R act only on an expanded row, so nothing is accepted unseen |
| Order detail | `P` take payment · ↑/↓ line selection in Items · Enter line actions · `S` mark the selected line served · `?` shortcuts |
| KDS (and USB bump bars, which send keystrokes) | ←/→ or `1`–`9` select a ticket (a 3 px `ring` focus outline) · ↑/↓ select an item within the ticket · Space/Enter step the item (or the ticket's footer action when no item is selected) · `B` back · `U` undo complete · `A` all-day · `F` fullscreen · `M` mute |

Focus is always visible. Every gesture has a key or a visible control.

## 14. Components and modules

### Reuse as is
- `DataTable` (client and server mode, URL state, expanding, grouping, `cardRow` for 375);
- `SegmentedControl`;
- `Badge` / `StatusBadge`;
- `TenderTiles`;
- `TableTile`;
- `Keypad`;
- `MoneyInput`;
- `Dialog`, `Sheet`, `Select`, `Combobox`, `Tooltip`, `Toast`;
- `EmptyState`, `ErrorState`, `Skeleton`, `Progress`, `Kbd`, `CopyButton`, `Checkbox`;
- the app's `SectionView`;
- from the POS:
  - `PaymentPanel`: lift into `apps/web/src/lib/payment/` so the till and the order page share it;
  - `MenuArea` + `ModifierPanel` for Add items;
  - `KotTicket` and `ReceiptDocument` for printing;
  - `ApprovalDialog` and `DiscountDialog`;
  - `money()`, `shortOrderNumber`.

### Add to `packages/ui` (each with a story, unit test and axe test)
- **`PageTabs`:** route-link tabs with count chips.
- **`AlertDialog`** (00 §13.1).
- **`DateRangePicker`:** business-timezone date keys and presets.
- **`Pagination`:** promote the DataTable's internal one.
- **`StatStrip`:** plain KPI figures with label, value, delta text, tone, and a per-item unknown state.
- **`ActivityList`:** timeline rows with dot tone, "show all".
- **`DescriptionList`.**
- **`ConnectionIndicator`:** takes a state prop. `ui` can't import client-core, so the app passes the rune value.
- **`KitchenTicket`:** presentational: header band (tone, edge, pills, elapsed snippet), item rows (glyph, qty, name, picks, note, state, `onstep`, `onmenu`, long-press), footer snippet, `continued` variant, `viewOnly`.
- **`ItemStatusGlyph`:** queued / preparing / ready / served / cancelled / in-flight.
- **`ElapsedText`:** formats ms, with tone from thresholds passed in.
- **`NumberBoard`:** the hall column grid.
- **`SoundGate`:** blocked / on / muted pill with a popover.
- **`SegmentOption.count`**, added to `SegmentedControl`.

### Add to `packages/client-core`
- **`realtime/`:** the socket manager (`createSocketManager`, `acquire(room, handlers) → release`, ack-code mapping, desired-room rejoin, fallback-poll hook). The `svelte/` rune `connectionState`. Adds the `socket.io-client` dependency.
- **`orders/`:**
  - `ordersKeys` (active, list(filters), stats(date), summary(filters), order(id), payments(orderId), refunds(paymentId), kitchenStations, displayQueue(slug));
  - fetchers and mutations (status, items, bulk, accept/reject, discount, transfer/split/merge, cancel, delete, self-report confirm/reject, refund, void, e-invoice);
  - `parseOrder` / `parseOrderSummary`;
  - 409 → `changedElsewhere` classification.
- **`orders/refund-attempts.ts`:** key per payment until a definitive result (ORD-FR-36).
- **`sound/`:** the `AlertSounds` engine + `unlockAudio()`.
- **`format`:** `formatElapsed`, `lateBy(target, now)`.
- **`storage/registry`:** the keys `kds.sound`, `kds.theme`, `kds.textSize`, `kds.allDay`, `hall.sound`, `hall.theme`, `orders.pending.view`, `orders.approval.reminder`, `orders.approval.sound`.

### Add to `packages/domain`
- `ORDER_TRANSITIONS` and `ITEM_TRANSITIONS`, with a CI diff against `order.service.ts`;
- `deriveReadiness`, `nextOrderVerb(order)`;
- `PRIORITY_WEIGHTS`, `KDS_THRESHOLDS` {warn 10, critical 15}, `APPROVAL_THRESHOLDS` {warn 2, critical 5};
- `POLL_INTERVALS`;
- `isOpenSelfReport`;
- status meta maps: `ORDER_STATUS_META`, `ITEM_STATUS_META`, `PAYMENT_STATUS_META`, `REFUND_STATUS_META` as `{label, tone, icon}`. Labels: Sent / Needs approval / Preparing / Ready / Served / Completed / Cancelled / Refunded; Queued / Preparing / Ready / Served / Cancelled; Unpaid / Part paid / Paid / Part refunded / Refunded.

  Replace the local map in `OpenOrdersPanel`.
- A `badge` field on `NavItem` (`'pendingApprovals'`), with its count fetched by the shell for MANAGER+.

### Screens harness
`apps/web/tests/screens/orders.shots.ts` and `kds.shots.ts`:
- every state in §8 and §9.4;
- 375 / 768 / 1024 / 1280 light and dark;
- the KDS also at 1920 × 1080;
- written to `docs/frontend/design/screens/orders/` and `…/kds/`.

### States checklist (00 §6), per section

| Area | loading | error | forbidden | empty | data | other |
|---|---|---|---|---|---|---|
| Overview KPIs | figure skeletons | per-figure "—" + Retry | — | 0 is data | figures + deltas | yesterday failed → no delta |
| Open / Approval / History / Completed | DataTable skeleton rows | ErrorState + Retry (stale rows kept, "Not updated since 12:58") | ForbiddenState | per-tab copy | rows | grace read-only banner; offline stale marker |
| Detail parts (order, payments, refunds, e-invoice, activity) | per-part skeleton | per-part error | actions hidden | — | — | self-report open; gateway guard; refund pending; refund due; settled (STAFF) |
| KDS / hall | ticket / column skeletons | ErrorState + auto-retry | view-only | "All caught up" | tickets | sound blocked; reconnecting; suspended; station gone |

## 15. PRD 04 amendments and decisions

### Decisions for the user
- **D1, recall.** `completed` is terminal on the server, so the KDS can't truly recall a completed order. Proposal: ship a 3 s undo before commit plus a view-only "Recently done". Alternative: an API change allowing `completed → ready` within 10 min, MANAGER+ or the KDS, audited, which gives Toast/Square-style Recall. **Which?**
- **D2, approval reminder.** Repeat the approval chime every minute while an order waits (Zomato-style, default on for MANAGER+), or play once per order as PRD ORD-FR-49 says?
- **D3, hall "Picked up".** The display queue returns only `preparing` / `ready` by order status. ORD-FR-64 wants item-based Preparing (which includes `active`) and a 30-min "Picked up" column. Options: (a) **[API]** the queue includes `active` as Preparing and recent completions by `actualCompletionTime`; (b) drop "Picked up" and treat `active` as not yet on the board.
- **D4, Completed vs History.** Keep both tabs (per the PRD), or fold Completed into History with a "Date by: placed / completed" control (one fewer tab)? The brief keeps both.
- **D5, KDS theme.** Should the KDS default to dark regardless of the app's light/dark setting? The brief says yes.

### Amendments to write into PRD 04
1. **ORD-FR-58/53 (new FR):** Complete on the KDS waits 3 s with Undo before sending. Item Back stays explicit (long-press, ⋯, `B`).
2. **ORD-FR-49:** MANAGER+ get the approval alert anywhere in the app (the shell holds the orders room), as a toast with View. Waiting age escalates at 2 / 5 min. Reminder per D2.
3. **ORD-FR-55 (extend):** an all-day panel computed over the full active queue for the selected station. Device prefs for text size (M / L / XL; L auto ≥ 1600 px), theme, and the all-day strip at ≥ 1600 px.
4. **NFR (new):** KDS keyboard and bump-bar keys (§13). Approval `A`/`R` only on an expanded row.
5. **ORD-FR-07:** a peek panel at ≥ 1280. "Card layout" means stacked rows (minimal-cards rule). The verb map comes from `nextOrderVerb`.
6. **ORD-FR-46:** rows expand inline with items, notes and totals before Accept. Reject reason chips.
7. **ORD-FR-32:** reason quick chips. The confirm step says what happens next per method.
8. **ORD-FR-54:** the station colour renders as a `chart-n` token (the API stores free colour): map it, or store a token index **[API]**.
9. **00 §14 / domain:** `NavItem.badge` for the approval count. Status meta maps and thresholds in `@ocopus/domain` (listed in §14 above).
10. **ORD-FR-63/65:** the hall board shows the last 4 characters of the order number. A short daily token (POS brief follow-up) replaces it when it exists **[API]**.
11. **Out of scope, stated:** itemised refunds, bulk order status, drag table moves on the order page, auto-accept, voice announcements.
