# POS redesign brief: the till

- **Status:** proposal, 2026-10-07. It supersedes the look-and-layout parts of [pos.md](pos.md) §3–§4. Behaviour still comes from [PRD 03](../prd/03-pos-checkout.md); where they disagree, the PRD wins, and every place this brief needs a PRD or API change is marked **[PRD]** or **[API]**.
- **Evidence:** [pos-research.md](pos-research.md), including the critique of today's screens (§1).
- **Anchor:** the user's references, U01–U03 in [`design-refs/pos/`](../design-refs/pos/):
  - a slim icon rail;
  - search and staff at the top;
  - a category chip row with counts;
  - photo-forward tiles;
  - a light ticket panel with tender tiles and one big action;
  - a light, airy look with generous radius and one accent.

  We keep that direction and change it only where research or our constraints say so. Each change is stated in §2.
- **Constraints that don't bend:**
  - money is bigint paisa from parse to format;
  - every total is the server quote (the client only does change, quick cash and the even split);
  - owner-chosen brand colour, so we never hard-code a green or orange;
  - Solar icons only;
  - minimal cards: a tile is a card because it's a discrete object, and nothing else on the till is boxed;
  - WCAG 2.2 AA, with every hit area ≥ 48 × 48 px;
  - INR, with GST shown as the server's CGST / SGST (or IGST) lines.
- **Not available (PRD 03 §3, `POS_API` flags):** held/parked carts, coupon codes, loyalty at the till, gateways, offline capture. The brief doesn't design them in; §15 lists what it leaves out.

## 1. The five decisions

1. **Till mode.** The POS drops the app shell and gets its own 64 px icon rail (U03). App navigation is one tap away, not resident.
2. **Two densities, chosen by the menu.**
   - **Photo** tiles (U02/U03) when most items have photos.
   - **Compact** text tiles otherwise.
   - A designed no-photo fallback, never a letter.
3. **The ticket is a list, not a form.** Single-row lines. Select a line to edit it. One remove affordance. Context (type · table · customer) in one row.
4. **Dine-in sends to the kitchen first.** The primary action follows the order type: **Send to kitchen** for dine-in, **Charge** for takeaway. Tender tiles sit in the panel (U02).
5. **Payment happens in place.** The payment surface replaces the menu area, so the ticket stays visible as the reference. The success state lives there too, and the next order starts with a tap on any item.

## 2. Where we depart from U01–U03, and why

| U01–U03 | We do | Reason |
|---|---|---|
| Photos on every tile | Photo tiles only when ≥ 50 % of the active items in the menu have an image; otherwise compact tiles. Per-device override in the till menu ("Tiles: Photos / Compact") | Square's own default is the dense 4-column tile; a half-photographed Indian menu looks broken with photos (research §2, §3) |
| Emoji / illustration per category | A Solar duotone glyph per POS tab, picked by a manager in the POS layout editor; no glyph = text chip | No icon field today **[API]**: add `icon` (Solar registry name) to each `posLayout` tab. No emoji, no illustrations (Solar-only rule) |
| "24 Available • 6 Sold" | "Last 3 left" only when BE-DR-01 returns a low count; never "sold" | Available needs BE-DR-01 **[API]**; sold-today has no endpoint and doesn't change what the cashier does |
| "$26.20 ~~→~~ $21.20" and "20% Off" badge | Not shown | Discounts are order-level in our API; there is no item sale price **[API, not planned]** |
| "/ Portion" | Not shown; "from ₹120" when the item has priced sizes | No unit field |
| Inline chips on every tile (U01) | **Expanding tile** for simple items only (§5.3); the modifier panel for everything else | Inline on every tile cuts items per screen by two-thirds and adds an "Add to cart" tap to plain items |
| "Add To Cart" button | None: tapping the tile adds | One tap for the common case (pos.md §2.3) |
| Modifiers as label/value rows on every line (U01) | One muted line of picks; label/value rows on the **selected** line only | Six rows per coffee pushes the total off screen |
| Thumbnails on every ticket line (U02) | 40 px thumbnails in photo mode at ≥ 1024 only | They cost width the amounts need at 768 and on phones |
| One "Process Transaction" button | Primary follows order type: Send to kitchen (dine-in) or Charge (takeaway) | Dine-in is KOT first, bill later (research §7) |
| Fixed green (U01) / orange (U02) | The business's brand colour via `primary` tokens | Per-business brand |
| "#546234" in the header | "New order" until created; then the order number with its last 4 characters emphasised | No short daily token yet **[API]**: a daily-reset call/token number (Revel-style) |
| Customer Name free-text field | "Customer" row → phone search or quick-add (POS-FR-24) | Customer data is the encrypted `Customer` domain; no free-text PII on the order |

## 3. Till mode

### 3.1 What changes on entry
- **The till requests the focused shell** (`shellFocus: true`, which exists today). The redesign changes what focus means:
  - **no tenant sidebar at any width** (today it returns at `xl`, which is why 1280 shows it);
  - no bottom nav;
  - no page padding;
  - no inset "planes" margin.

  The till is edge to edge on the `background` canvas.
- **≥ 1024: a till rail on the left, 64 px wide, `sidebar` tokens.** Top to bottom:
  - the business logo mark (32 px, the brand tile);
  - **Till** (active);
  - **Tables** (needs `tables`);
  - **Open orders** (badge = count of unpaid open orders);
  - **My shift** (POS-FR-74, when available);
  - spacer;
  - **Shortcuts** (`?`);
  - **Menu** (the app-nav sheet, §3.2).

  Each item is a 48 × 48 hit area with a 24 px icon and a tooltip label. The active item gets a `primary/10` tile with a `primary` icon, as in U03.
- **< 1024:** no rail. The top bar's leading button (`≡`) opens the same destinations in a sheet.
- **The top bar, 64 px, on the menu side only** (the ticket owns its own header):
  - search, flexible up to 480 px;
  - then, right-aligned: the connection dot ("Online" / "Offline" text on hover and in the sheet), the date ("Tue 7 Oct"), the staff name and role in 13 / 16, and the avatar (40 px, opens the account menu).

### 3.2 How it exits
- **"Menu" (rail) or `≡` (top bar) opens the app navigation** as a left sheet: the same `NAV_ITEMS` list as the sidebar, grouped, with "Leave till" at the top. Choosing any destination leaves the till.
- **The cart survives.** It already persists per user and business (POS-FR-14), so leaving and coming back restores it.
- **Leaving with an unsent cart** shows an inline line in the sheet: "This order isn't sent yet. It's kept on this device." It isn't a blocking dialog.
- **Leaving is blocked only by the gateway guard.** With a "Don't charge again" state (POS-FR-44) the sheet's destinations are disabled with the reason.
- **Esc never exits the till.** Esc closes the top-most surface: modifier panel, payment (non-money states only), sheets.
- **Browser full screen:** "Full screen" in the till menu calls `requestFullscreen()` (needs a user gesture), and F11 still works natively. Kiosk locking (iPad Guided Access, Android screen pinning) is a device setup step documented for owners, not UI.

## 4. Layout per breakpoint

Units are px. The canvas is `background`. The ticket is a `card` surface separated by a hairline (`border-l`), not a floating card.

### 4.1 1280 × 800 (desktop till, large Android tablets)

```
┌────┬──────────────────────────────────────────────────────────┬──────────────────────────────┐
│ ◉  │ [⌕ Search items or scan a barcode           F2]  ● Tue 7 Oct  Ravi · Cashier (R) │ New order               ⋯    │
│    │                                                          │ [Dine-in ▾] [Table T2] [+ Customer]
│ ▣  │ ┌All──┐┌Mains┐┌Dosa─┐┌Drinks┐┌Desserts┐┌★ Fav┐   ◧ Tiles │──────────────────────────────│
│Till│ │ 58  ││ 20  ││ 12  ││ 16   ││  6     ││  8  │           │ 1  Masala dosa      ₹195.00  │
│    │ └─────┘└─────┘└─────┘└──────┘└────────┘└─────┘           │    Large · Ghee roast · Tamar│
│ ⊞  │ Mains · 20 items                                          │ 2  Masala chai       ₹80.00  │
│Tbl │ ┌──────────┐┌──────────┐┌──────────┐┌──────────┐          │    ₹40.00 each               │
│    │ │  photo   ││  photo   ││  photo   ││  ◇ icon  │          │ 1  Paneer tikka     ₹260.00  │
│ ☰4 │ │   4:3    ││   4:3    ││   4:3    ││  (no img)│          │                              │
│Open│ │●Masala   ││●Paneer   ││●Masala   ││●Lime soda│          │                              │
│    │ │ dosa     ││ tikka    ││ chai     ││          │          │──────────────────────────────│
│ ◷  │ │₹120 Opt. ││₹260      ││₹40     2 ││₹90       │          │ Subtotal (4 items)  ₹535.00  │
│Shift│└──────────┘└──────────┘└──────────┘└──────────┘          │ Discount 10%        −₹53.50  │
│    │ ┌──────────┐┌──────────┐┌──────────┐┌──────────┐          │ CGST 2.5%            ₹12.04  │
│    │ │ greyed   ││          ││          ││          │          │ SGST 2.5%            ₹12.04  │
│    │ │ Sold out ││   …      ││   …      ││   …      │          │ ┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄  │
│ ?  │ └──────────┘└──────────┘└──────────┘└──────────┘          │ Total              ₹505.58   │
│ ≡  │                                                          │ [Cash][UPI][Card][Split]     │
│    │                                                          │ [Charge ₹505.58] [Send to kitchen ▸]
└────┴──────────────────────────────────────────────────────────┴──────────────────────────────┘
 64        ~816 (grid 4 × 180 photo / 5 × 140 compact)                 400
```

- **Widths:** rail 64; menu area 816 (24 px side padding, 16 px gaps); ticket 400.
- **Grid:**
  - **Photo:** 4 columns ≈ 180 px (U03's density), photo 4:3 = 135 px, tile ≈ 228 px tall, about 10 tiles above the fold.
  - **Compact:** 5 columns ≈ 140 × 96 px, about 25 tiles above the fold.
- **The category row** is 80 px tiles (icon 24, name 14/600, count 12) in a horizontal scroller, with the active one `primary/10` and a `primary` ring. Without icons it's 48 px pills.

### 4.2 1024 × 768 (iPad landscape, 10" Android landscape)

```
┌────┬───────────────────────────────────────────┬──────────────────────────┐
│ ◉  │ [⌕ Search or scan            F2]  ● Ravi (R)│ New order            ⋯   │
│ ▣  │ [All 58][Mains 20][Dosa 12][Drinks 16][…] ◧ │ [Dine-in ▾][T2][+ Cust]  │
│ ⊞  │ ┌────────┐┌────────┐┌────────┐              │ 1 Masala dosa   ₹195.00  │
│ ☰4 │ │ photo  ││ photo  ││ ◇ icon │              │ 2 Masala chai    ₹80.00  │
│ ◷  │ │●Name   ││●Name   ││●Name   │              │ 1 Paneer tikka  ₹260.00  │
│    │ │₹120    ││₹260    ││₹90     │              │──────────────────────────│
│    │ └────────┘└────────┘└────────┘              │ Subtotal        ₹535.00  │
│    │ ┌────────┐┌────────┐┌────────┐              │ CGST / SGST      ₹24.08  │
│ ?  │ │   …    ││   …    ││   …    │              │ Total           ₹505.58  │
│ ≡  │ └────────┘└────────┘└────────┘              │ [Cash][UPI][Card][Split] │
│    │                                             │ [Charge] [Send to kitchen]│
└────┴─────────────────────────────────────────────┴──────────────────────────┘
 64              600                                    360
```

- **Widths:** rail 64; menu 600; ticket 360.
- **Grid:** photo 3 columns ≈ 176 px; compact 4 columns ≈ 132 × 96.
- **Categories:** the chip row drops its icons when space is short, and the count stays.
- **GST:** with two components and a 360 ticket, the lines collapse to "CGST + SGST ₹24.08" with a disclosure. Expanded, they show both server amounts.
- **Actions:** two buttons side by side, both 56 px high. The secondary (Charge on dine-in) is outline.

### 4.3 768 × 1024 (iPad / tablet portrait)

```
┌──────────────────────────────────────────────────────────┐
│ ≡  [⌕ Search or scan                      F2]   ● (R)    │  64
├───────────────────────────────┬──────────────────────────┤
│ [All 58][Mains][Dosa][Drinks]›│ New order             ⋯  │
│ ┌──────────────┐┌────────────┐│ [Dine-in ▾][T2][+ Cust]  │
│ │▢ Masala dosa ││▢ Paneer    ││──────────────────────────│
│ │  ₹120  Opt.  ││  tikka ₹260││ 1 Masala dosa   ₹195.00  │
│ └──────────────┘└────────────┘│   Large · Ghee roast     │
│ ┌──────────────┐┌────────────┐│ 2 Masala chai    ₹80.00  │
│ │▢ Masala chai ││◇ Lime soda ││ 1 Paneer tikka  ₹260.00  │
│ │  ₹40       2 ││  ₹90       ││                          │
│ └──────────────┘└────────────┘│──────────────────────────│
│   … 2 columns of row tiles    │ Subtotal        ₹535.00  │
│                               │ CGST + SGST      ₹24.08  │
│                               │ Total           ₹505.58  │
│                               │ [Cash][UPI][Card][Split] │
│                               │ [Charge][Send to kitchen]│
└───────────────────────────────┴──────────────────────────┘
            432                            336
```

- **No rail.** The `≡` button opens the till destinations and the app nav.
- **Widths:** ticket 336; menu 432.
- **Tiles become row tiles** (U01's horizontal layout): a 64 px square thumbnail (or the fallback glyph) on the left; name, price and badges on the right; 2 columns × ≈ 200 × 88 px. Compact mode uses 3 text columns ≈ 136 × 88.
- **The category row** is pills only (48 px), scrolling horizontally with a fade edge and a `›` affordance.

### 4.4 375 × 812 (phone, one-handed)

```
┌───────────────────────────────┐
│ ≡  Chai Point     ● Tue  (R)  │  56
│ [⌕ Search or scan          ]  │  48
│ [All 58][Mains][Dosa][Drin…]› │  48
├───────────────────────────────┤
│ ▢  Masala dosa         ₹120 › │  64  (› = has options)
│    Large, chutney…            │
│ ▢  Paneer tikka        ₹260 + │  64
│ ▢  Masala chai     [− 2 +]    │  64  (in ticket: stepper at thumb edge)
│ ◇  Lime soda            ₹90 + │  64
│ ▢  Filter coffee   Sold out   │  64  (disabled)
│ …                             │
├───────────────────────────────┤
│ 4 items · ₹505.58   [Charge ▸]│  72  (+ safe-area inset)
└───────────────────────────────┘
```

- **Layout:** a list of 64 px rows, with a 48 px thumbnail or fallback glyph, the name at 15/20, the price at 15 tabular, and a trailing control at the right (thumb) edge:
  - `+` (48 × 48) for plain items;
  - `›` for items with options (opens the modifier sheet);
  - an inline `[− n +]` once the item is in the ticket.
- **No app bottom nav.** The bottom bar (72 px + safe area) shows "n items · ₹total" (the quote total, or "Updating…") and the primary action for the order type.
  - Tapping the left part opens the ticket as a full-height sheet.
  - Its header holds the order-type, table and customer chips. Its footer pins totals, tenders and the actions, so the thumb never travels to the top to finish an order.
- **Search and categories stay at the top.** Typing needs the keyboard, which covers the bottom half anyway.
- **The ticket sheet's close control is a grabber plus a "Done" text button in its header row, with Clear moved into `⋯`.** This fixes today's Clear / ✕ collision.

## 5. Tiles

### 5.1 Photo tile (U02/U03)
- **Card:** `card` surface, 1 px `border`, radius 16, no shadow at rest.
- **Photo:**
  - 4:3, `object-cover`, radius 12 inside a 6 px inset (U03's soft inner frame).
  - `loading="lazy"` with explicit width and height, so the grid doesn't shift.
  - Images come from the menu payload, served at 2× tile width.
- **Body (12 px padding):**
  - **Line 1:** the veg / non-veg mark (14 px square, the FSSAI convention: `success` for veg, `destructive` for non-veg, with a text label for screen readers), then the name at 15/20 semibold, at most 2 lines with an ellipsis.
  - **Line 2:** the price at 16/20 semibold `tabular-nums`, then a muted 12/16 qualifier: "from" for priced sizes, "Options" with a 16 px tune icon for items that open choices, "Combo" for combos.
  - **Right of line 2 (optional):** a status badge, "Last 3 left" (`warning-soft`, BE-DR-01 only).
- **In-ticket count:** a 28 px `primary` pill with `primary-foreground` digits, **inside** the photo's top-right corner, 8 px from both edges. Today's badge hangs off the tile's corner like a notification. The tile also gets a 2 px `primary` ring.
- **Sold out:**
  - photo `grayscale opacity-60`;
  - the name in `muted-foreground`;
  - a "Sold out" badge (`muted` surface, text, not colour alone) over the photo's bottom-left;
  - `aria-disabled="true"`;
  - the tile stays focusable, so managers can open its menu.
- **Pressed:** `scale(0.98)` and the `accent` surface for 80 ms. On release the add is confirmed by the count pill updating with a 120 ms scale pulse.
- **Long-press (500 ms), the `⋯` key or Shift+F10 opens the tile menu:** Add to favourites; Mark sold out / Mark available (MANAGER+ only, POS-FR-75).

### 5.2 Compact tile and the no-photo fallback
- **Compact tile:** 96 px tall, radius 14, 12 px padding.
  - The veg mark and name (15/20, 2 lines) at the top.
  - The price and qualifier at the bottom.
  - The count pill top-right.
  - A 3 px left edge in the POS tab's glyph colour (`chart-1…8`) when the manager has set tab icons, otherwise none.
- **No-photo fallback inside a photo grid:** the 4:3 area becomes a `muted` surface with:
  - the item's POS tab glyph (Solar duotone, 32 px, `muted-foreground`), or a generic `dish` glyph;
  - the veg mark in the corner.

  It never shows a letter or initials. The fallback matches the photo's radius and size, so rows stay aligned.
- **Auto density:** photo mode when ≥ 50 % of *active, available* items in the current menu have images; otherwise compact. It's decided per menu (not per tab), so switching tabs doesn't change the grid. The per-device override in the till menu is stored in the device settings registry.

### 5.3 Expanding tile (U01, simple items only)
- **Eligible items:**
  - at most 3 modifier groups;
  - all single-pick;
  - each with at most 4 options;
  - every option label ≤ 4 characters (S / M / L, 30 / 60 / 100, Hot / Iced);
  - no priced option above ₹0, or prices shown.
- **On tap:**
  1. The tile expands in place to span 2 columns (photo mode) or 2 × 2 cells (compact). Neighbours reflow with a 160 ms layout transition.
  2. Groups show as rows: label 12/16 muted, then 48 px round option buttons (U01's S M L). Defaults are preselected from the menu's default option, else the first.
  3. A footer row shows the quantity stepper (48 px hit areas) and "Add · ₹x".
- **Enter or Add adds the line. Esc or a tap outside collapses the tile without adding.**
- **Everything else opens the modifier panel (§7).** If a menu has no eligible items this never appears.

## 6. Ticket panel

```
┌ New order                                        ⋯ ┐  56   title 17/24, ⋯ = Clear, Note on order, Priority
│ [Dine-in ▾]  [Table T2]    [Add customer]     │  56   one row of 48 px chips
├────────────────────────────────────────────────────┤
│ 1   Masala dosa                          ₹195.00   │  56   qty 15/20 tabular semibold, name 15/20, amount 15 tabular
│     Large · Ghee roast · Tamarind                  │       picks 13/18 muted, one line, ellipsis
│ 2   Masala chai                           ₹80.00   │
│     ₹40.00 each                                    │
│▌1   Paneer tikka                         ₹260.00   │  selected: 3 px primary bar + muted surface
│     Spice            Medium                        │  label/value rows (U01) on the selected line only
│     Note             Less oil                      │
│     [−  1  +]   [Choices]  [Note]       [Remove]│  48 px row of line actions
├────────────────────────────────────────────────────┤
│ Subtotal · 4 items                        ₹535.00  │  14/20
│ Discount · 10%                     Change −₹53.50  │  success token for the amount, "Change" is a 48 px link target
│ CGST 2.5%                                  ₹12.04  │  one line per server component
│ SGST 2.5%                                  ₹12.04  │
│ ┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄ │  dashed hairline (U02)
│ Total                                     ₹505.58  │  24/32 bold tabular
│ [▤ Cash] [▦ UPI] [▭ Card] [⫶ Split]                │  64 px tender tiles (U02)
│ [ Charge ₹505.58 ]        [ Send to kitchen  F10 ] │  56 px; primary on the right
└────────────────────────────────────────────────────┘
```

- **Header.**
  - Row 1: "New order" (or the order number once created), and `⋯` with Clear (asks first), Order note and Priority (POS-FR-31).
  - Row 2: the order-type chip, a dropdown with only the enabled types (POS-FR-27); the table chip (dine-in only); the customer chip.
  - Unset chips are outline with a muted label, not dashed. A set chip shows its value.
- **Lines:**
  - A single 56 px row with quantity, name and amount, then one muted line of picks, or "₹40.00 each" when qty > 1.
  - The amount is the quote's `lines[]` once quoted. Before that it's the menu price in `muted-foreground` (PRD rule).
  - Tapping a line selects it, and only one is selected at a time. The selected line shows its picks as label/value rows (U01), then the action row: stepper, Choices (only for items with options), Note, Remove.
  - Remove has a 5 s undo toast (POS-FR-13).
  - On touch, swipe left on a line also reveals Remove. Keyboard: arrow keys move the selection, `+` / `−` change quantity, Delete removes.
  - **No per-line stepper at rest. No second trash icon.**
- **Thumbnails** (photo mode, ≥ 1024 only): 40 px, radius 8, before the quantity.
- **Flags on a line,** in the line itself:
  - "Choose again" (option gone) and the server's contract-400 text (POS-FR-19), in the `warning` text token with a 16 px icon, and the line's Choices action highlighted;
  - "Price changed ₹120 → ₹130".
- **Totals:**
  - strictly the quote's `pricing`;
  - the GST lines from `taxBreakdown.componentTotals` (one line when there is a single component or a flat rate);
  - the service charge when present;
  - the discount as a line with "Change".
  - **While quoting,** the last figures stay at 60 % opacity, with "Updating…" replacing the Total label's suffix.
  - **On failure:** "Total unavailable" with the reason and a Retry link. Both actions are disabled and say why in their tooltip and `aria-describedby`.
- **Tender tiles (U02):**
  - Cash, UPI, Card and Digital (from `settings.paymentMethods`, POS-FR-35), plus Split. 64 px tall, icon 24 + label 13.
  - Single-select. The default is the business's first tender.
  - The selection sets which payment surface opens first. It doesn't record anything.
- **Actions:**
  - **Dine-in:**
    - Primary is **Send to kitchen** (F10). It creates the order with the table and its attempt key, prints the KOT (`print-kot`), resets the till and toasts "Order 6E93 sent · Table T2 · Pay".
    - Secondary is **Charge ₹x** (outline): create, then pay now.
  - **Takeaway:** primary is **Charge ₹x** (F10). The KOT is printed from the success state, or automatically after create when the business enables "Print KOT on create" **[PRD]**.
  - The primary is always the right-hand, 56 px, `primary` button. Its label never truncates: the amount moves to a second line at < 360 px panel width.
- **Notices** go above the totals, at most one visible at a time, in priority order:
  1. unknown-outcome lock;
  2. manager discount;
  3. menu changed;
  4. table needed;
  5. approval granted.

  Each is one sentence plus at most three equal-width 48 px buttons in a row. The manager notice reads "25 % is over your 20 % limit." [Manager PIN] [Set to 20 %] [Remove]. Its "Total unavailable" line isn't repeated.
- **Removed: Park.** Held carts are out of scope. Dine-in's Send to kitchen plus Open orders covers the real need, and the device-local park in today's build is dropped.

## 7. Modifier panel

- **Where:**
  - **≥ 768:** it replaces the **menu area**, not the whole screen, and slides in from the right in 200 ms. The ticket stays visible and live.
  - **< 768:** a full-height bottom sheet.
- **Header (64 px):** Back (←, 48), the item name 17/24 with its veg mark, the menu price muted, and the description at 13/18 at most 2 lines (expandable).
- **Body:**
  - Groups stack top to bottom: **required groups first**, then optional, then "Leave out", then Note.
  - Each group has a header row: the name at 15/20 semibold on the left, the rule on the right at 13/18 ("Pick 1 · Required", "Pick up to 2", "Optional").
  - **Options are one control size everywhere:** 56 px tall, min 112 px wide, radius 12, a label at 15/20 and a price delta at 13/18 muted ("+₹40", nothing when free, never "No extra charge").
    - Single-pick groups behave as a radio group (arrow keys).
    - Multi-pick groups behave as toggles with a 16 px check.
    - Selected: `primary/10` surface, a 1.5 px `primary` border and `foreground` text.
  - A full multi-pick group disables the rest with "Up to 2" restated.
  - An option switched off shows "Not today" and is disabled.
  - **Leave out:** toggles on the same 56 px control.
  - **Note:** collapsed to a "+ Add a note for the kitchen" link. It opens a 2-line Textarea with quick chips from the business's preset notes, if any.
- **Footer (72 px, sticky, full width, safe-area aware):** the quantity stepper (48 px hit areas) and **Add · ₹x**, full remaining width, primary. ₹x is menu price × quantity; the server reprices on quote.
  - With a required group unmet, Add stays enabled but on press scrolls to the first unmet group, pulses its header once (150 ms) and shows "Choose a chutney" under it.
  - It doesn't pre-show red errors before the first press.
- **Keyboard:**
  - Tab moves between groups and arrows within a group;
  - digits 1–9 pick the n-th option of the focused group;
  - Enter adds;
  - Esc goes back without adding.
- **Editing a line** opens the same panel prefilled. Its button reads "Update line · ₹x".

## 8. Payment

The payment surface replaces the **menu area** (≥ 768) or is a full-height sheet (< 768). The ticket stays visible but **locked** (a `muted` overlay at 40 % with "Paying order 6E93"), because the order now exists and the till can't edit it. The surface is not a centred modal.

```
┌ ← Back to order        Order …6E93 · Takeaway                         ┐
│                                                                        │
│   Due                                                                  │
│   ₹505.58                                    40/48 bold tabular        │
│                                                                        │
│   [▤ Cash] [▦ UPI] [▭ Card] [⫶ Split]        64 px, same tiles as panel│
│                                                                        │
│   Cash received                                                        │
│   ₹1,000.00                                  32/40 tabular, live       │
│   [ Exact ] [ ₹510 ] [ ₹550 ] [ ₹600 ]       64 px quick cash          │
│   [ ₹1,000 ] [ ₹2,000 ]                                                │
│   ┌─────┬─────┬─────┐                                                  │
│   │  1  │  2  │  3  │                        keypad 3×4, keys 72×64    │
│   │  4  │  5  │  6  │                        digits 24/32               │
│   │  7  │  8  │  9  │                                                  │
│   │ 00  │  0  │  ⌫  │                                                  │
│   └─────┴─────┴─────┘                                                  │
│   Change to give            ₹494.42          32/40 success token        │
│                                                                        │
│   Pay a different amount · Add tip                   48 px text links  │
│   [            Record ₹505.58 cash             Enter ]   56 px primary │
│   Pay later                                          ghost             │
└────────────────────────────────────────────────────────────────────────┘
```

- **Due** is the created order's `balanceDue` (POS-FR-20). If it differs from the last quote, "Total updated to ₹x" shows under it once.
- **Cash:**
  - Quick amounts from an INR table:
    - **Exact**;
    - the next ₹10;
    - the next ₹50;
    - the next ₹100;
    - then ₹500 and ₹2,000 when they exceed the due;
    - de-duplicated, at most 6, in a grid that wraps in fixed rows of 4 at ≥ 1024 and 3 below. No orphans: the last row is padded with empty cells.
  - The keypad enters cash received in paise-safe integer entry ("00" key for round rupees). Hardware digits type into it too.
  - Change due appears as soon as received ≥ due.
  - Enter with nothing typed records exact cash (Toast's Fast Cash).
- **UPI:**
  - The QR (`POST /qr/payment`) at 240 px on a white well with a 16 px quiet zone, white even in dark mode.
  - The amount above it at 32 px.
  - "UTR (optional)" Input below.
  - Primary "Received ₹505.58".
  - No timer, because we can't confirm UPI ourselves.
- **Card:** "Card slip reference" (required, POS-FR-38) with the hardware keypad, "Add tip", and primary "Record card ₹505.58".
- **Split (by amount only):**
  - A segmented control: **Equal** (a "Split into [− 2 +]" stepper) or **Custom**.
  - Rows show "Part 1 · Cash · ₹252.79", each with its tender tile row and amount.
  - A live "₹0.00 left" in `success` when it adds up, or "₹x left to assign" in `warning`.
  - One idempotency key for the whole split (POS-FR-36); Equal puts the remainder on the last part (POS-FR-40).
  - Split by item or seat isn't offered **[API]**: it needs a bill-split endpoint; `POST /orders/:id/split` moves items to a table.
- **Partial payment** is behind "Pay a different amount" and opens the keypad on the amount. After success the surface stays on the new balance (POS-FR-39).
- **Tip:** "Add tip" opens a row of ₹20 / ₹50 / ₹100 / Custom chips for card and UPI, sent as `tipAmount`. No percentage prompt and no customer-facing tip screen.
- **Pay later** (Esc in non-money states) leaves the order open, toasts "Order 6E93 saved unpaid · Pay" and returns to an empty till. F8 reopens it (POS-FR-48).
- **Rate limited:** the primary shows a countdown ("Try again in 4 s") and keeps its key (POS-FR-42).

## 9. Post-payment state

- **The payment surface turns into the success state in place.** It doesn't open a new dialog:
  - a 48 px success check (draw-in 200 ms);
  - "Paid ₹505.58";
  - the order number with the last 4 emphasised in 24/32 mono-tabular ("ORD-MUX6YM3N-**C2D4**"), so it can be read out. A daily token replaces this **[API]**.
- **Cash: "Change to give ₹494.42" at 40/48.** It's the biggest thing on screen and stays until the next order starts. Square users complain when change-due disappears.
- **Actions, in one row of 56 px buttons:**
  - **Print receipt** (primary when a printer is configured, else outline);
  - **WhatsApp**;
  - **Email** (POS-FR-51; the recipient is pre-filled from the customer when one is attached);
  - **Print KOT** (takeaway, when not printed yet);
  - "View receipt" (a link: opens the 80 mm preview in a sheet, from `GET …/orders/:id/receipt`, with GSTIN and GST lines).
- **Next order:**
  - **"New order ⏎"** sits as a large ghost button at the bottom.
  - **Enter, or tapping any tile or search, starts the next order immediately.** The tapped item becomes its first line, and the success state slides out.
  - The till resets all order context (POS-FR-15).
  - No auto-dismiss timer.

## 10. Table picker

- **Opens from:** the table chip, the rail's Tables item (F4 **[PRD]**), or automatically when Send to kitchen is pressed on dine-in without a table.
- **Where:** it replaces the **menu area** (≥ 768) or is a full sheet (< 768), refetched uncached on open (POS-FR-28).
- **Header:**
  - "Tables";
  - section tabs from `position.section` ("Inside 8 · Patio 4"), as 48 px pills;
  - a legend in words: **Free · Occupied**.
- **Table tiles:** 112 × 96 px at ≥ 1024, 96 × 88 below. They're cards, because tables are discrete selectable objects.
  - **Free:** `card` surface with a 1 px `border`. Shows the table name (17/24 semibold) and "4 seats" (13/18 muted).
  - **Occupied:** `muted` surface. Shows:
    - the name;
    - the running total from the session's live order total (15 tabular, server figure);
    - the minutes seated from `session.startedAt` ("42 min", 13/18). It turns `warning` text after a threshold set per business, as in Square's yellow/red **[PRD]**, with the text kept, not colour alone.
  - **Maintenance:** disabled, with "Unavailable".
- **Tapping a free table** selects it, returns to the menu and updates the chip.
- **Tapping an occupied table** opens its open order (§11), with Pay / Print KOT / Open order page. Adding items to it is out until the PRD allows `POST /orders/:id/items` from the till **[PRD]**; the API exists and reprices server-side.
- **Not built:** the floor canvas (PRD 05 owns it) and drag to move or merge. Transfer and merge APIs exist (`/transfer`, `/merge`) but belong to the order page.

## 11. Open orders

This replaces Park and the "only F8" path. The panel opens from the rail item with a count badge (F6 **[PRD]**), in the menu area at ≥ 768 and as a sheet below.
- **Data:** `GET /orders/active`, any member, filtered client-side to `paymentStatus ≠ paid`, newest first, and refetched on open and on the orders socket.
- **Tabs:** All · Dine-in · Takeaway, each with a count.
- **Rows, as plain rows with hairline dividers:**
  - the order's last 4 (mono, 17/24);
  - the type and table ("Dine-in · T2");
  - the item count;
  - the age ("18 min");
  - the kitchen status as a text badge (Preparing / Ready / Served, from order status);
  - the **balance due** (tabular, right-aligned).
- **Row actions, 48 px:** **Pay** (opens §8 on that order), **KOT** (print or reprint), and `⋯` → Open order page.
- **Self-reported payment:** a row with one shows "Customer reported ₹x" and its Pay is replaced by "Review on order page" (POS-FR-47).
- **Empty:** "No open orders. Orders sent to the kitchen and not yet paid show here."

## 12. Keyboard shortcuts

These are kept from POS-FR-57: F1 help, F2 search, F3 / Shift+F3 tabs, F8 pay the last unpaid order, F9 discount, F10 the primary action (Send to kitchen or Charge), Enter, Esc (non-money only), `+` / `−` / Delete on the selected line, and F5 is not intercepted.

**New** (each needs a PRD 03 update **[PRD]**):

| Key | Action |
|---|---|
| F4 | Tables |
| F6 | Open orders |
| F7 | Charge (when F10 is Send to kitchen on dine-in) |
| ↑ / ↓ in the ticket | Move the line selection; Enter opens Choices |
| `n*` then search / scan | Add n of the next item (Lightspeed's quantity-first) |
| In payment: digits, Backspace | Type cash received / amount |
| In payment: Alt+1…4 | Choose the n-th tender tile |
| In payment: Enter | Record; with nothing typed, exact cash |
| In the modifier panel: 1–9 | Pick the n-th option of the focused group |
| `?` | Shortcuts (same as F1) |

Each primary control shows its key as a `Kbd` hint at ≥ 1024. Hints are hidden on touch-only devices (`pointer: coarse` and no keyboard used this session).

## 13. Motion and feedback

| Event | Feedback | Duration |
|---|---|---|
| Tile press | `scale(0.98)` + `accent` surface | 80 ms in, 120 ms out |
| Item added | New line slides in from the top of the list and its row tints `primary/8` for 600 ms; tile count pill pulses | 160 ms |
| Quantity change | The qty digit swaps with a 4 px vertical slide; the amount crossfades | 120 ms |
| Quote in flight | Totals at 60 % opacity + "Updating…"; no spinners on numbers, no counting animations | — |
| Panel swap (modifiers, payment, tables, open orders) | Slide from the right over the menu area, 16 px offset + fade | 200 ms ease-out |
| Required group missed | Header pulses once, scrolls into view | 150 ms |
| Payment success | Check draws, amount fades up 8 px | 200 ms |
| Error / refusal | No shake. A text line in place with an icon; `aria-live="assertive"` only for money and create failures | — |
| Barcode scan | Line added as above; optional device beep in settings, off by default | — |

- **`prefers-reduced-motion`:** all slides become 100 ms fades, and pulses are removed.
- **Haptics:** `navigator.vibrate(10)` on add, on Android only, behind the same device setting.
- **Announcements:** the total and errors are announced through the existing live region (POS-FR-60).

## 14. States to cover

Every state needs a screen in `apps/web/tests/screens/pos.shots.ts` at 375 / 768 / 1024 / 1280, light and dark.

| Area | States |
|---|---|
| Till | loading (skeleton mirroring rail, top bar, chips, tiles, ticket); menu error with Retry; empty menu (managers: "Add an item"); forbidden (VIEWER/ACCOUNTANT); grace read-only (actions disabled + billing link); POS off |
| Tiles | photo; no-photo fallback; compact; in ticket (count); options; combo; sold out; last N left (BE-DR-01); expanding (simple item); focus-visible |
| Ticket | empty ("Tap an item or scan to start", no cart icon); 1 line; 30 lines (scroll with sticky totals); selected line; flagged line (choose again / contract 400 / price changed); quoting; quote failed; discount applied; discount over cap with PIN choices; approval granted; table needed; unknown-outcome lock |
| Order type | takeaway only; dine-in + takeaway; dine-in without table on Send |
| Modifiers | required unmet after Add; full multi-pick; option off; with note; edit line; long option labels; 375 sheet with keyboard open |
| Manager PIN | approver list; no approvers with a PIN; wrong PIN; locked (wait N min); expired |
| Payment | cash empty; cash tendered + change; exact; UPI QR; card reference; split equal / custom / doesn't add up; partial then balance; total updated; rate limited; self-report blocks Pay; payment error (400 already paid → refetch) |
| Success | cash with change; non-cash; printer missing (download `.bin` fallback); print blocked; WhatsApp/email sent and failed |
| Tables | all free; mixed; long-seated (warning text); none free; tables feature off (chip hidden) |
| Open orders | empty; list; self-reported row; refetch error |
| Connectivity | offline banner (yellow `warning-soft` bar under the top bar after 10 s without connection: "Offline. You can build the order. Sending and payments wait for the connection.", with Send/Charge disabled); reconnecting; session expired mid-order (cart kept, sign-in sheet) |

## 15. What we deliberately don't do

- **No full app sidebar or bottom nav on the till,** and no plan badges, business switcher or user card in the till chrome.
- **No letter or initial placeholders, no emoji or illustrations,** no stock photos for items without one.
- **No "Add to cart" buttons, cart icons or shop vocabulary.** It's an order, a ticket, a bill.
- **No inline modifier chips on every tile.** Only the expanding tile for simple items.
- **No per-line stepper at rest and no second delete icon.**
- **No "N sold", strike-through prices or "% Off" badges on tiles.** No API, and no decision for the cashier.
- **No cards for sections, totals, notices or form groups.** Tiles, table tiles and tender tiles are the only cards on the till.
- **No client tax, discount or total maths** (lint-banned). No total shown that the server didn't quote.
- **No parked or held carts, coupon codes, loyalty redemption, gateway (Stripe/Razorpay) payments or offline order capture at the till.** These wait for their `POS_API` flags or a PRD change.
- **No split by item or by seat, and no seats or courses** **[API]**.
- **No adding a second round to an open order from the till** **[PRD]**: the API exists (`POST /orders/:id/items`). No item voids from the till: voids, with reasons, live on the order page (PRD 04).
- **No percentage tip prompts and no customer-facing display.**
- **No auto-dismissing success or change-due screens, no shake animations, no counting-number animations, no sounds by default.**
- **No hover-only actions.** Every gesture (long-press, swipe) has a visible or keyboard alternative.

## 16. API and PRD follow-ups

| Need | Type | For |
|---|---|---|
| `icon` (Solar registry name) on each `posLayout` tab | [API] small | Category chips with glyphs, fallback tile glyph |
| Daily-reset short order token / call number | [API] | Callable order numbers on success, open orders, KOT |
| Remaining-stock count (BE-DR-01) | [API] queued | "Last N left" |
| Bill split by item / seat | [API] | Split beyond amounts |
| Allow `POST /orders/:id/items` from the till (second round on a running table) | [PRD] (API exists, reprices server-side) | Adding to open dine-in orders |
| Primary action follows order type; Send to kitchen = create + `print-kot` | [PRD] wording (APIs exist) | §6 |
| New shortcuts F4 / F6 / F7, quantity prefix, payment keys | [PRD] | §12 |
| Remove device-local Park from the till | [PRD] / pos.md update | §6 |
| "Print KOT on create" for takeaway; seated-time warning threshold | [PRD] + business setting | §6, §10 |

## 17. New or changed primitives (`packages/ui`)

- **ItemTile:**
  - `variant: photo | row | compact`;
  - photo fallback slot (glyph);
  - in-ticket pill inside the bounds;
  - sold-out and stock badge slots;
  - an expanding mode.

  Replaces the current tile's letter placeholder and the overhanging badge.
- **TenderTile:** a 64 px selectable tile, used in the ticket and the payment surface.
- **Keypad:** 3 × 4, 64 px keys, `00` key, emits integer paise. Shared by cash, partial amount and the manager PIN (masked variant).
- **OptionButton:** the single 56 px modifier control (radio / toggle), with a price sub-line.
- **TableTile:** free / occupied / unavailable, with total and elapsed slots.
- **TillRail:** a 64 px icon rail on `sidebar` tokens, with badge support.
- **Existing:** `QuantityStepper` gains a compact visual (32 px glyph buttons) with 48 px hit areas. `SegmentedControl` and `Kbd` are unchanged.
- **Icons to add to the registry:** chef-hat (KOT), table, receipt-list (open orders), backspace, wallet (cash), qr, card, split, tune (options), dish (fallback), whatsapp-style chat, wifi-off.
