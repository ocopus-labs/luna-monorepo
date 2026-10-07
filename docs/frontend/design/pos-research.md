# POS research: flows and UIs of the leaders, and an honest look at ours

- **Date:** 2026-10-07 · **Purpose:** evidence for the till redesign ([pos-redesign-brief.md](pos-redesign-brief.md)). This file records what we found. The brief decides what we do.
- **Scope:** the counter and tablet till for Indian restaurants, cafes, bars and food trucks. Covers order entry, modifiers, the ticket, order type and tables, KOT vs charge, discounts, payment, receipt, open orders, errors and offline, keyboard, the phone layout, and full-screen till mode.
- **User direction (2026-10-07):** three references the user likes, saved in [`design-refs/pos/`](../design-refs/pos/):
  - U01, inline modifiers on cafe tiles;
  - U02, the ticket panel with payment tiles;
  - U03, the icon rail with a photo grid.

  §2 reads them, and the brief is anchored on them.
- **Method:**
  - **Refero:** screens, flows and images, looked at directly.
  - **Vendor help centres:** Toast, Square, Lightspeed, Shopify POS, Loyverse, Zettle, SumUp, Clover, Revel, Petpooja, Restroworks.
  - **Platform guidance:** Apple HIG, Material, WCAG 2.2.
  - **Our build:** the current screens at 1280 / 768 / 375 (light) in [`screens/pos/`](screens/pos/), [PRD 03](../prd/03-pos-checkout.md), [pos.md](pos.md), design refs R03/R04, and the API in `apps/api`.

## 0. Coverage and how far to trust it

- **Refero barely covers real registers.** Searches for Toast, Lightspeed, Clover, Loyverse, Zettle, SumUp, Revel and Shopify POS found **no** indexed register screens. Shopify only appears as its merchant admin app.
- **What Refero does have for in-person checkout:**
  - Square's Virtual Terminal ([flow 1942](https://refero.design/flows/1942));
  - Mangomint's checkout side panel ([page](https://refero.design/pages/de37a497-9599-47a7-af35-e7fad5bad5da));
  - GlossGenius's salon checkout ([flow 9976](https://refero.design/flows/9976), [flow 9962](https://refero.design/flows/9962));
  - District's Indian UPI and bill split ([flow 13009](https://refero.design/flows/13009), [screen](https://refero.design/screens/f2498f0b-71b5-41c8-a8af-0ee718a8d8ce)).

  We looked at all of these.
- **Vendor help centres are the strongest source** for behaviour, meaning what a button does and in what order. They almost never give pixel sizes.
  - Where this file gives a measurement, it is our own reading of a screenshot, or a platform rule (HIG, Material, WCAG). Each one is labelled.
  - The only vendor sizing we found is Square's tile setting: **Tall**, a 4-column grid built for density and speed, or **Wide**, 2 columns for long names ([Square: item details settings](https://squareup.com/help/us/en/article/8634-customize-item-details-settings), [Square: set up item grid](https://squareup.com/help/us/en/article/8334-set-up-item-grid)).
- **Petpooja and Restroworks (Posist) publish marketing pages, not manuals.**
  - Petpooja claims a 3-click take-order → KOT → bill flow, a keyboard/touch switch, item shortcodes and station-routed KOTs ([Petpooja billing](https://www.petpooja.com/poss/restaurant-billing-software), [menu management](https://www.petpooja.com/poss/restaurant-menu-management-software), [Digital KOT](https://blog.petpooja.com/glossary/digital-kot/)).
  - Restroworks evidence is user reviews: KOT printing on order punch, a sold-out toggle on the billing screen, and a complaint that discounts and voids wait for an area manager's passcode ([Capterra reviews](https://capterra.com/p/142877/Restroworks/reviews/?page=2), [Software Advice](https://www.softwareadvice.com/retail/restroworks-profile/), [Restroworks KOT blog](https://www.restroworks.com/blog/kot-in-food-and-beverage-service/)).
  - Treat these two as directional only.

## 1. Critique of our current till

Screens: `01`–`09` at 1280, 768 and 375, light. Measurements are read off the 1280 and 768 PNGs.

### 1.1 It reads as a storefront, not a till
- **The app shell stays resident.** At 1280 the full tenant sidebar takes ≈ 268 px, 21 % of the width, including its 12 px inset. It carries:
  - the logo and a FREE plan badge;
  - the business switcher;
  - Dashboard, Orders, Seating, Menu, Customers, Coupons, Campaigns, Reviews and Payments;
  - the user card.

  None of these belong on a till. The inset "planes" frame adds a 12 px rounded margin on every side.
- **The grid gets what is left, about 570 px, so only 3 tile columns fit at 1280.**
  - Six tiles show above the fold.
  - With a 5-item menu, about 60 % of the grid is empty canvas.
  - Square's dense default is 4 columns on a tablet ([Square](https://squareup.com/help/us/en/article/8634-customize-item-details-settings)). U03 shows 4 columns at a similar width.
- **Tiles are product cards.** Each has a 108 px photo band above the name, with a grey **letter placeholder** ("M", "L") when there is no photo.
  - The letter carries no information.
  - It makes a mixed menu look broken: photo, photo, grey block.
  - The tile is ≈ 175 × 200 px for one name and one price.
- **The cart icon in the empty state, "No items yet" and "Bill is empty"** finish the shop metaphor.
- **Brand colour is overused.** Dark green fills:
  - the active tab pill;
  - every count badge;
  - the selected modifier;
  - the Table chip state;
  - Charge.

  Nothing reads as the one primary action.

### 1.2 The bill panel is weak
- **Too much header.** Three rows (≈ 150 px) of context come before the first line:
  - title and Clear;
  - the Dine-in / Takeaway segmented control;
  - Table and Customer.

  The dashed Customer button reads as an empty drop zone.
- **Lines are tall and doubled up.** Each line is ≈ 100 px: name and amount, then a bordered 126 × 46 px stepper on its own row.
  - Masala chai and Paneer tikka have **two delete affordances**: the stepper's minus turns into a red trash at quantity 1, and there is also a trash icon at the right.
  - Only about 3 lines fit at 1280 before scrolling, and 3 at 768.
  - Toast lists check items as single rows; options appear when an item is tapped ([Toast ordering screens](https://support.toasttab.com/en/article/New-POS-Experience-Ordering-Screens)).
- **No unit price or quantity-times-price on the line.** "Masala chai ₹80.00" at qty 2 doesn't say ₹40 each, yet the receipt does.
- **The footer pushes the only action to the edge.**
  - At 768 "Charge ₹535.00" **overflows its button**: the amount is clipped at the right edge (`02-till-sale-768-light`).
  - Disabled Charge is pale green with white text, below 3:1 contrast, so it reads as broken rather than unavailable.
- **The manager-discount notice takes over the footer** (`09`).
  - A yellow card with three stacked buttons in three styles (filled, outline, grey) and three widths.
  - Then "Total unavailable / Discount needs a manager" and a "—" total say the same thing twice.
- **Park sits beside Charge.** That pairs a device-local convenience with the money action. Held orders are also out of scope in PRD 03 §3; pos.md §7 notes they are device-local only.

### 1.3 The flow is pay-first, which is wrong for dine-in
- **Charge is the only primary action, even for Dine-in · Table T2.** The kitchen ticket appears only **after** payment, on the receipt (`08`).
  - Indian dine-in, and Toast/Square table service, run KOT first and the bill later. Toast's Send / Stay / Hold sit above Pay on the check ([Toast Send/Stay/Hold](https://support.toasttab.com/en/article/Differences-Between-the-Send-Stay-and-Hold-Buttons)).
  - Petpooja sells "take order → print KOT → print bill" as its core loop ([Petpooja](https://www.petpooja.com/poss/restaurant-billing-software)).
- **No open-orders surface.** After "pay later" the only way back is F8 for the last unpaid order. A running table can't be found from the till.
- **The table picker hides occupied tables entirely** (`05`). Staff can't see the room, a table's running total or how long it has been seated. Square shows elapsed time and colour on the floor plan ([Square table settings](https://squareup.com/help/us/en/article/8146-customize-table-management-settings)). Our API already returns live totals on occupied sessions (`table.service.ts` "Attach the live order total").

### 1.4 Modifiers
- **A centred 576 px modal over everything**, including the bill.
- **Three different control languages in one dialog:**
  - Size as 74 px radio cards;
  - Chutneys and Add-ons as 54 px chips with a price sub-line;
  - "No onion" as a 48 px chip in a larger font;
  - a 90 px kitchen-note textarea always open.
- **At 375 the Add button is clipped by the screen's bottom edge** and isn't full width (`03-choices-375`). The quantity stepper takes a row of its own.
- **What works:** the group rule on the right ("Pick 1–2 · Required") and the in-place error ("Choose 1 from Chutneys") are right. Keep them.

### 1.5 Payment
- **A modal over the till, and the bill behind it has already reset to "No items yet"** (`06`). The cashier loses the order they're charging.
- **The amount due appears twice.** "Due now ₹535.00" sits above an **"Amount \*"** field prefilled with ₹535.00. That puts partial payment, the rare case, in the main path.
- **Quick cash wraps.** Five chips on two rows, with ₹1,000 orphaned. There's no keypad; typing ₹1000 needs the system keyboard.
- **"Change to give ₹465.00" is 20 px.** The most important number after tendering is the same size as a field label. Square users complain when change-due disappears too fast ([Square community](https://community.squareup.com/t5/Archived-Discussions-Read-Only/How-can-I-set-the-Change-Due-screen-to-display-longer/m-p/172928)). Ours is present but not prominent.
- **At 375 the dialog overflows horizontally.** "₹535.0", "Sp(lit)", "₹465" and the right column are cut off (`06-payment-cash-375`). This is a layout bug, not a design choice.
- **Split works but is form-like.** Parts with a method segment, an amount and cash-received fields. "Adds up" is quiet grey text at the far right.

### 1.6 Receipt and next order
- **The success dialog is mostly a receipt preview.** The useful content is there: lines with picks, ₹40.00 each, cash. But it pushes the next action to the bottom.
- **"New sale ⏎" is right.** Square makes New sale the one primary button on its success screen ([Refero: Square payment recorded](https://refero.design/pages/37d87de4-55ad-4cf9-a7ec-06198eca054c)).
- **The order number "ORD-MUX6YM3N-C2D4" can't be called out at a counter.** Revel issues daily-reset call numbers for this ([Revel quick service settings](https://support.revelsystems.com/hc/en-us/articles/204949825-Quick-Service-Settings)). We have no short number.
- **No GSTIN or GST lines in the sample.** The test business has no tax, so this may be data. PRD 03 POS-FR-49 requires both.

### 1.7 Phone (375)
- **The app bottom nav stays on the till** (Dashboard, Orders, POS, More).
- **A floating "Bill is empty" bar sits over the grid**, on top of the nav.
- **2-column photo cards show 4 items per screen.**
- **In the bill sheet, "Clear" collides with the close ✕** (`02-till-sale-375`).
- **The steppers keep their tablet size**, so 2.5 lines fit before the totals.

### 1.8 What is good and must survive
- **Server-quote discipline:** "Updating…", "Total unavailable", place blocked until the current cart is quoted.
- **Refusal in place:** the required group, the sold-out tile and the manager message.
- **F-key hints next to controls** (F2, F9, Enter).
- **Veg marks.**
- **Sold-out tiles kept in the grid.**
- **An honest split remainder** ("Adds up").
- **The Square-style narrow receipt.**

These are product rules, not styling, and the redesign keeps them.

## 2. The user's references (U01–U03)

These are concept shots (Dribbble-style), not shipping products. They state a **direction**: light, airy, generous radius, soft surfaces, one accent, photo-forward. What they show, and where research agrees or pushes back:

| Element | U01–U03 show | Research | Verdict for us |
|---|---|---|---|
| App nav | Slim icon rail (U03, ~64 px) instead of a sidebar | Every register hides back-office nav on the order screen. Toast and Lightspeed open straight into the order screen; Square switches the whole device into a mode ([Square modes](https://squareup.com/help/us/en/article/8458-use-modes-with-square-point-of-sale)) | **Adopt.** Till rail at ≥ 1024, no rail below. |
| Header | Search at top; staff name, date and avatar top right | Toast: search above the items ([Toast](https://support.toasttab.com/en/article/New-POS-Experience-Ordering-Screens)) | **Adopt**, and add connectivity status and an open-orders count. |
| Categories | Chip row, each with an illustration, name and item count; active one tinted | Toast and Lightspeed: menu → group → item buttons; Loyverse colours categories ([Loyverse](https://help.loyverse.com/help/items-categories)); SumUp: categories along the top ([SumUp](https://help.sumup.com/en-GB/articles/1ZHM8V5zKlAdEriUqiXwHu-item-catalogue)) | **Adopt the row with counts.** No category icon field in our API, so the icon needs one (future). Use a Solar glyph picked by a manager, never emoji or illustrations. |
| Item tile | Large photo, name, "N available • N sold", price "/ Portion", struck-through price with "20% Off", greyed sold-out | Square Tall vs Wide, Loyverse grid vs list, Zettle colour or photo per tile ([Zettle](https://www.zettle.com/gb/help/articles/1165263-product-library)). Photos help recognition for new staff; text and colour tiles fit more per screen | **Adopt photo-forward when the menu has photos.** "Available" needs BE-DR-01. "Sold" needs a new per-item count. Item-level strike prices don't exist (discounts are order-level), so not shown. "/ Portion" only if a unit field exists (it doesn't). |
| Inline modifiers (U01) | Size, ice and sugar chips plus an amount stepper on every tile, then "Add To Cart" | Toast "Open View" shows items and modifiers together ([Toast](https://support.toasttab.com/en/article/New-POS-Experience-Ordering-Screens)). One-touch modifiers, no nested screens ([write-up](https://medium.com/@aziemelasari/ui-ux-case-study-a-pos-restaurant-app-for-efficient-order-management-2044b5151926), anecdotal) | **Partly.** On every tile it costs ≈ 280 px of height per item (4 items per screen) and an extra "Add to cart" tap for plain items. Use it as an **expanding tile** only for simple items (§4.2). |
| Ticket panel | Order number, customer field, lines with thumbnail and small −/+ and price, modifiers as label/value rows, summary with accent discount and tax, dashed divider, bold total | Toast: check on one side, actions at the bottom ([Toast](https://support.toasttab.com/en/article/New-POS-Experience-Ordering-Screens)). Mangomint: checkout as a hairline-divided right column ([Refero](https://refero.design/pages/de37a497-9599-47a7-af35-e7fad5bad5da)) | **Adopt the structure.** Label/value modifier rows only on the selected line (otherwise 6 rows per coffee). Thumbnails only in photo mode at ≥ 1024. The visible stepper may be small, but its hit area is 48 px. |
| Table + payment in panel | "Select Table" row; Cash / Card / UPI-QR tiles; one "Process Transaction" button | Mangomint puts tenders as tiles in the side panel ([Refero](https://refero.design/pages/1a05b861-bc0f-4ffe-99eb-69d8af326c53)). GlossGenius has "Select payment method" at the panel foot ([Refero](https://refero.design/pages/7f2ea9a3-428a-412e-a3a3-2b618f1a528d)) | **Adopt.** Tender tiles in the panel and one primary button. For dine-in the primary becomes **Send to kitchen**, with Charge beside it. |
| Look | Light, airy, generous radius, one accent | — | **Adopt.** The accent is the business's brand colour, not U01's green or U02's orange. |

**Where we disagree, and why:**

1. **Photos are not automatically faster.**
   - Square's own default is the dense 4-column "Tall" tile.
   - Loyverse offers list view for full names.
   - Petpooja's pitch is shortcodes and keyboard.
   - A 5-item test menu looks lovely with photos. A 120-item Indian menu where half the items have no photo does not.
   - So photo mode is the default **only when most items have photos**, with a compact mode one tap away. A good no-photo fallback replaces the letter.
2. **Inline modifiers on every tile slow down the commonest order,** a plain item with no choices: two taps instead of one, and a third of the items per screen.
3. **"Process Transaction" as the only action fails dine-in** (§1.3).
4. **Stock and sold counts on tiles are noise during a rush unless they carry a decision.** "Last 3 left" does. "6 sold" doesn't. We show stock only when BE-DR-01 returns a low count, and never "sold".

## 3. Order entry

### 3.1 What the leaders do
- **Toast:**
  - Menu → group → item buttons, with search and an "Open item" button above the items.
  - The check is on the **left** in Toast's new layout.
  - Modifiers appear at the bottom of the screen; required groups are always prompted first.
  - "Open View" shows items and modifiers at once ([Toast ordering screens](https://support.toasttab.com/en/article/New-POS-Experience-Ordering-Screens), [Toast modifier display](https://support.toasttab.com/en/article/Advanced-Modifier-Configuration)).
- **Square:**
  - Editable item grid with tiles for items, variations and shortcuts, each with a label, colour or optional image. Stock count on the tile when tracked.
  - Variation tiles add a specific size in one tap without opening details.
  - Tile size Tall (4-col, dense) or Wide (2-col) ([Square item grid](https://squareup.com/help/us/en/article/8334-set-up-item-grid), [settings](https://squareup.com/help/us/en/article/8634-customize-item-details-settings)).
- **Lightspeed K-Series:**
  - Register = order summary + **keypad** + menu.
  - Quantity is entered **before** the item: tap 5, then the item ([Lightspeed Register](https://k-series-support.lightspeedhq.com/hc/en-us/articles/360050328394-Understanding-the-Register-screen)).
- **Shopify POS:** "smart grid" of configurable tiles (products, collections, features), several pages, colour per tile, no font control ([Shopify smart grid](https://help.shopify.com/en/manual/sell-in-person/getting-started/smart-grid)).
- **Zettle (PayPal POS):** up to 10 Pages of up to 50 items act as favourites, e.g. a "busy lunchtime" page; tiles get a colour or photo ([PayPal help](https://www.paypal.com/uk/cshelp/article/how-do-i-organise-my-zettle-pos-product-library-using-pages-help1056)).
- **Loyverse:** grid (3 columns, colours, shapes, images) or list (single column, full names and prices); colour per category ([Loyverse layout](https://help.loyverse.com/help/home-sale-screen-layouts), [items](https://help.loyverse.com/help/items-categories)).
- **SumUp:** categories along the top (alphabetical); layouts dragged in the dashboard ([SumUp](https://help.sumup.com/en-GB/articles/1ZHM8V5zKlAdEriUqiXwHu-item-catalogue), [TechRadar review](https://www.techradar.com/reviews/sumup-pos)).
- **Clover Register:** a fixed category-then-items layout that can't be customised ([Clover community](https://community.clover.com/questions/11796/customizing-the-home-register-screen.html)).
- **Petpooja:** item **shortcodes** (e.g. "PBB" for Pav Bhaji Butter) and a keyboard mode for billers ([Petpooja menu management](https://www.petpooja.com/poss/restaurant-menu-management-software)).
- **Restroworks:** a sold-out toggle on the billing front screen (reviews, [Capterra](https://capterra.com/p/142877/Restroworks/reviews/?page=2)).

### 3.2 Patterns to take
- **One tap adds an item with no choices.** No "Add to cart" button. A repeat tap increments, which we already do.
- **The category strip is the main navigation** (all leaders). "All" and "Favourites" are virtual tabs. Saved `posLayout` tabs are the Zettle "pages" idea, and we already have them (POS-FR-05).
- **Search covers the whole menu and accepts barcodes.**
  - Keyboard billers (Petpooja) live in it, so Enter adds the top match.
  - A **quantity prefix** (Lightspeed's "5 then item"): typing `3*` before a search term adds 3. No API needed.
- **Two densities.**
  - Photo tiles when the menu has photos.
  - Compact text tiles (name, price, veg mark) otherwise, or by choice.

  Both have precedents: Square Tall/Wide, Loyverse grid/list.
- **Status on the tile in words:** Sold out, Last N left (when the API has it), Options.

### 3.3 Anti-patterns
- Letter placeholders, and grey boxes where a photo would be.
- An "Add to cart" button on a tile.
- Photo cards at 3 columns on a 1280 screen.
- Menus that drop sold-out items (staff can't tell the guest).
- Modal category pickers.
- Hover-only actions.
- Hiding search behind an icon.

### 3.4 Measurements (platform rules and our reading)
- **Touch targets:**
  - Apple HIG: ≥ 44 × 44 pt ([Apple forum quoting HIG](https://developer.apple.com/forums/thread/687200)).
  - Material: ≥ 48 × 48 dp, ≈ 9 mm, with 8 dp spacing ([Material 3](https://m3.material.io/foundations/designing/structure), [Android](https://support.google.com/accessibility/android/answer/7101858?hl=en)).
  - WCAG 2.2 2.5.8 (AA): 24 × 24 CSS px minimum ([LogRocket summary](https://blog.logrocket.com/ux-design/all-accessible-touch-target-sizes/)).
  - Our POS rule is ≥ 48 px. It applies to the hit area, not the visible glyph.
- **Tiles in U03:** at ≈ 1280, ≈ 178 px wide with a ~4:3 photo. Ours today: 175 × 200 px at 3 columns.
- **Compact tiles:** Square's dense mode is 4 columns on a tablet. Text tiles of ≈ 88–96 px height fit 5 columns in a 760 px grid (our reading).

## 4. Modifiers and required choices

### 4.1 What the leaders do
- **Toast:**
  - Modifiers open at the bottom of the order screen, not over the check.
  - **Required groups are always prompted first** and block Send until chosen.
  - "Open View" shows modifiers inline ([Toast](https://support.toasttab.com/en/article/New-POS-Experience-Ordering-Screens), [Toast modifiers](https://support.toasttab.com/en/article/Advanced-Modifier-Configuration)).
- **Square:**
  - Modifier sets have their own POS tile colour.
  - Variation tiles skip the details screen entirely ([Square item grid](https://squareup.com/help/us/en/article/8334-set-up-item-grid)).
- **U01** puts size, ice and sugar chips and the amount stepper on the tile.
- **Write-ups:**
  - "One-touch modifier buttons: no dropdown nesting, no extra screens between order entry and send."
  - Modifiers should be "impossible to partially fill" ([case study](https://medium.com/@aziemelasari/ui-ux-case-study-a-pos-restaurant-app-for-efficient-order-management-2044b5151926); anecdotal).

### 4.2 Patterns to take
- **The modifier surface keeps the ticket visible.** Toast puts it in the order area, not a modal over the check. Ours covers the bill.
- **One control language:**
  - every option is the same 56 px button;
  - single-pick groups behave as radios;
  - multi-pick groups behave as toggles with a check;
  - the price delta goes on a second line.
- **Required groups come first,** each with its rule at the right ("Pick 1 · Required"). Unmet groups are stated in place, and Add says what's missing ("Choose a chutney").
- **Inline-on-tile (U01) only for simple items:** at most 3 groups, all single-pick, with short labels (S/M/L, 30/60/100) and no required multi-pick. Our version is tap-to-expand: the tile grows in place to show the chips and Add. Everything else uses the panel.
- **Notes and "leave out" go behind a disclosure.** They are rare.

### 4.3 Anti-patterns
- Modals that hide the check.
- Three visual styles for options.
- Always-open textareas.
- Footers that clip on phones.
- Silently accepting an incomplete required group.
- Making every tile a form (U01 everywhere).

## 5. Ticket / cart panel

### 5.1 What the leaders do
- **Toast:**
  - The check carries table, tab name, server, service charge, split, discount and guest count around its edges.
  - Tapping a line gives quantity, repeat, delete and item-level options (dining option, course, split, special request, discount).
  - Hold / Stay / Send at the bottom, then Print and Pay ([Toast](https://support.toasttab.com/en/article/New-POS-Experience-Ordering-Screens)).
- **Lightspeed:**
  - The order summary shows seats and courses, tags, allergens and notes; allergens and notes print on the docket and KDS.
  - "Display mode" switches by course or by seat ([Lightspeed](https://k-series-support.lightspeedhq.com/hc/en-us/articles/360050328394-Understanding-the-Register-screen)).
- **Square:** items move between courses and checks; seat tracking makes split-by-seat automatic ([Square split](https://squareup.com/help/us/en/article/8165-split-a-payment-and-check-with-square-for-restaurants)).
- **GlossGenius and Mangomint:** a plain right column, lines as "1x Women's Haircut $175", hairlines, totals and one payment action at the foot ([Refero](https://refero.design/pages/7f2ea9a3-428a-412e-a3a3-2b618f1a528d), [Refero](https://refero.design/pages/de37a497-9599-47a7-af35-e7fad5bad5da)).
- **Void vs remove:**
  - Toast voids have reasons set in Toast Web and need the void permission or a manager override.
  - Once payment is captured, a check can't be voided, only refunded ([Toast voids](https://support.toasttab.com/en/article/Voiding-Items-Payments-and-Checks), [permissions](https://support.toasttab.com/en/article/Access-Permissions-Reference)).

### 5.2 Patterns to take
- **Compact lines:** quantity, name, amount on one 56 px row, with picks as one muted line underneath.
- **Tap a line to select it.** The selected line expands to show its picks as label/value rows (U01), plus [− qty +], Edit choices, Note and Remove.
- **One remove affordance per line.**
- **Unsent lines are *removed* (with undo). Sent lines are *voided* with a reason.** These are different words and different permissions.
- **Context lives in the panel header as one row of chips:** order type, table, customer.
- **Seats and courses are a full-service feature.** We have no API for them, and the brief doesn't do them.

### 5.3 Anti-patterns
- A stepper row under every line.
- Two trash icons.
- Lines without unit price.
- Three header rows.
- Dashed "drop zone" buttons.
- Discounts or totals computed on the client.

## 6. Order type, tables and the floor

- **Square:**
  - A table is occupied as soon as a cover count is set.
  - Tables turn yellow then red after set times.
  - Long-press and drag moves a check; dropping on an occupied table merges ([Square table settings](https://squareup.com/help/us/en/article/8146-customize-table-management-settings), [floor plan](https://squareup.com/help/us/en/article/6427-building-your-floor-plan), [checks](https://squareup.com/help/us/en/article/6429-check-management-with-square-for-restaurants)).
- **Loyverse:** "predefined tickets" named Table 1, Table 2. Only unused ones are offered; occupied ones are hidden ([Loyverse predefined tickets](https://help.loyverse.com/help/how-use-predefined-open-tickets)). This is our current behaviour, and it's the weakest of the set.
- **R04 (our ref):** floor tabs, a legend, and tables showing the running bill and time seated.
- **Open-source Indian POS write-ups:** a table board with Free / Ordering / In kitchen / Bill printed, the total, the captain and the time open. Send KOT locks the sent items. An order is only created when the first KOT is sent (via the [search summary](https://github.com/Beniljenish/chai-pos/pull/23); low authority).
- **Take:**
  - Order type as a 2–3 option segmented control. Only the enabled types show (POS-FR-27).
  - The table picker shows **every** table by section, with free / occupied status in words.
  - Occupied tables show the running total and minutes seated. The API returns the live total; minutes come from `session.startedAt`.
  - Tapping a free table selects it. Tapping an occupied one opens its open order.

## 7. Send to kitchen (KOT) vs charge

- **Toast:**
  - **Send** fires items and returns to the tables screen.
  - **Stay** fires and stays.
  - **Hold** keeps items from firing.
  - An option sends only after the check is paid, which is the quick-service setup ([Toast Send/Stay/Hold](https://support.toasttab.com/en/article/Differences-Between-the-Send-Stay-and-Hold-Buttons)).
- **Petpooja:** KOT is generated when the order is placed from the billing terminal, the captain app or QR, and routed to station printers ([Digital KOT](https://blog.petpooja.com/glossary/digital-kot/)).
- **Take:**
  - **Takeaway:** primary = **Charge** (pay first, KOT after payment or on create).
  - **Dine-in:** primary = **Send to kitchen**. This creates the order, seats the table and prints the KOT. Charge stays as the secondary action for guests who pay up front.
  - Both exist in the API today: `POST /orders`, `POST /orders/:id/print-kot`, and table seating inside create (`POS_API.tableSessionOnCreate`).

## 8. Discounts and manager approval

- **Toast:**
  - A discount can be set to Manager level. Staff without permission get a manager passcode prompt.
  - The approving manager must hold the permission.
  - A reason may be required ([Toast discounts](https://support.toasttab.com/en/article/Basic-Discount-Configuration), [discounting](https://support.toasttab.com/en/article/Discounting-Items-and-Checks)).
- **Square Virtual Terminal:** discounts come from a searchable list plus "Custom discount" in a small modal ([Refero](https://refero.design/pages/b21e8a6c-a3e9-4b04-b7ae-d93f877ae61b)).
- **Restroworks reviewers complain** that discounts wait for an area manager's passcode with no escalation path ([Capterra](https://capterra.com/p/142877/Restroworks/reviews/?page=2)). Approval must happen **on the cashier's device, now**, which our BE-POS-03 PIN flow already does.
- **Take:**
  - The discount is a line in the totals, never a card.
  - Over the cap, the notice is **one sentence plus a row of three equal buttons**: Manager PIN, Set to 20 %, Remove.
  - The PIN pad is a numeric keypad sheet: 4–6 masked dots, 64 px keys, the manager picked from a list.

## 9. Payment

### 9.1 Cash
- **Toast quick cash:**
  - Amounts beside the keypad, computed from the total: next whole, next 5, next 10 (e.g. $21 / $25 / $30 for $20.43).
  - **Fast Cash** closes exact-cash checks in one tap.
  - Since April 2026, Fast Cash with auto-print skips the change dialog entirely ([Toast payments](https://support.toasttab.com/en/article/Taking-Payments), [platform tenders](https://doc.toasttab.com/doc/platformguide/platformPwfTenders.html), [Fast Cash update](https://updates.toasttab.com/announcements/fast-cash-payments-streamlined-with-removal-of-change-due-dialog)).
- **Square:**
  - Charge → Cash → preset amounts or Custom → Tender → change screen.
  - Merchants complain when change-due vanishes after 1–3 s; Square keeps it until New sale ([Square cash](https://squareup.com/help/gb/en/article/5177-accept-cash-checks-and-other-tender), [community](https://community.squareup.com/t5/Archived-Discussions-Read-Only/How-can-I-set-the-Change-Due-screen-to-display-longer/m-p/172928)).
- **GlossGenius:** a "Collect cash payment" dialog with cash received and "Change: $0.00" ([Refero](https://refero.design/pages/18dcfe07-890a-41b5-9d5b-7bb575d165b6)).
- **PayPal amount entry:** one huge figure and a 3 × 4 keypad, nothing else ([Refero](https://refero.design/screens/cd7c2852-0d70-47d0-b9ea-47eebcb7c8e9)).
- **Take:**
  - Quick cash for INR, in one row or a 3 × 2 grid that never wraps oddly: **Exact**, next ₹10, next ₹50, next ₹100, then ₹500 and ₹2,000 when above the due.
  - An on-screen keypad for custom amounts.
  - **Change due as the biggest figure** once tendered, kept until the next order starts.

### 9.2 UPI and card
- **District (Zomato) payment modal:**
  - "To pay: ₹1363" in the title.
  - Methods in a left list.
  - The UPI QR on the right with app logos and a countdown ([Refero](https://refero.design/pages/84c590ff-cd83-4df5-a313-45260ec61f39)).
- **Ours:** UPI is a static business QR for the amount (`POST /qr/payment`), with an optional UTR. No gateway confirmation, so the cashier confirms. Card is a reference from the external terminal.
- **Take:**
  - QR ≥ 240 px on a white well, even in dark mode.
  - The amount above it at 32 px.
  - "Received" as the primary action, and UTR optional.

### 9.3 Split
- **Square:**
  - Split by item (move items to a new check).
  - By seat (shared items divided evenly).
  - Evenly N ways.
  - Custom portions of an item.
  - Split tender is by amount only ([Square split](https://squareup.com/help/us/en/article/8165-split-a-payment-and-check-with-square-for-restaurants)).
- **Toast:** split evenly, by seat, by item (select items and move them between checks; swipe to view checks). Splitting is a permission; a manager passcode is needed otherwise ([Toast split](https://support.toasttab.com/en/article/Splitting-Checks-by-Item-1492811097734)).
- **District:** "Equal / Custom" segmented, "₹450 split into 2 ✎", "You'll pay ₹225" ([Refero](https://refero.design/screens/f2498f0b-71b5-41c8-a8af-0ee718a8d8ce)).
- **Ours:** `POST /payments/split` takes amount rows only. `POST /orders/:id/split` moves items to another **table**; it doesn't create a bill split. So **by item and by seat need a future API**.
- **Take:**
  - Split by amount: Equal (N ways, stepper) or Custom rows.
  - Each part paid in sequence with its own tender.
  - A live "₹x left".

### 9.4 Tips
- Square and Toast prompt percentages (the highest first) with Custom and No tip ([Refero: Square tip](https://refero.design/pages/ea543478-afcc-4e74-8fd9-f9a3ccc9b5aa), [Toast payments](https://support.toasttab.com/en/article/New-POS-Managing-Payments)).
- Indian counter service rarely tips at the till, but the API takes `tipAmount`.
- **Take:** "Add tip" behind a link on card and UPI, with amounts in rupees. No percentage prompt.

## 10. Receipt, print, share, next order

- **Square:** "Payment recorded", the amount, then **New sale** (primary), Send receipt and Print receipt ([Refero](https://refero.design/pages/37d87de4-55ad-4cf9-a7ec-06198eca054c)). The receipt is a narrow single column with hairlines ([Refero](https://refero.design/pages/9d861019-5ea2-46b3-b60f-d8bd4422f09f)).
- **Toast:**
  - The receipt choice puts **No receipt** first, "since most guests opt out", then Print / Text / Email.
  - The screen can be skipped by setting.
  - Handhelds show "Receipt is being printed" with a New order button ([Toast payments](https://support.toasttab.com/en/article/New-POS-Managing-Payments)).
- **Square quick-service:** returns to the home screen after each sale ([Square passcode thread](https://community.squareup.com/t5/Square-for-Restaurants/How-to-turn-on-require-a-passcode-after-each-transaction-setting/td-p/801072)).
- **Take:**
  - The success state replaces the payment panel in place.
  - It shows change due (cash), the order number and the actions Print · WhatsApp · Email · KOT.
  - **Tapping any menu item starts the next order**, and Enter does the same.
  - The receipt preview is on demand.

## 11. Hold, park, open tabs, the open-orders list

- **Loyverse open tickets:** Save instead of Pay clears the screen. "Open tickets" lists them, sortable by name, amount, time and employee, with search. Edit, split and move go in the overflow. Tickets sync across devices ([Loyverse open tickets](https://help.loyverse.com/help/open-tickets)).
- **Lightspeed:** an Order management screen with Dine-in / pickup / delivery / bar tab tabs, sortable columns, and tap to open on the Register. A tap on the user transfers the order ([Lightspeed](https://k-series-support.lightspeedhq.com/hc/en-us/articles/360050328594-Understanding-the-Order-management-screen)).
- **Square:** one Orders tab for checks, tabs and online orders ([Square](https://squareup.com/help/us/en/article/8421-new-order-and-pay-capabilities-with-square-for-restaurants)).
- **Mangomint:** a sales table on the left with an Open status and a checkout panel on the right ([Refero](https://refero.design/pages/22ee88ce-a726-4412-89b3-cfa513a99595)).
- **Ours:**
  - Held or parked carts are out (PRD 03 §3). The current build's Park is device-local.
  - But **orders that exist and are unpaid are real**: `GET /orders/active`, readable by any member, plus `paymentStatus`.
  - So the till's "open orders" is a list of real unpaid orders, not parked carts.
  - Adding a second round to an open order exists in the API (`POST /orders/:id/items`, repriced server-side inside a transaction) but is scoped out of the till by PRD 03 §3. That needs a PRD change.

## 12. Errors and offline

- **Toast:**
  - A **yellow banner across the top after ~40 s offline**, stating the cause, what works and what doesn't.
  - Unavailable tenders are greyed out ([Toast offline](https://support.toasttab.com/en/article/Using-Toast-in-Offline-Mode), [platform guide](https://doc.toasttab.com/doc/platformguide/platformOfflineMode.html)).
- **Square:**
  - An "Offline payments active" banner with a countdown.
  - "Check network connection" with Try again before switching ([Square offline](https://squareup.com/help/us/en/article/7777-process-card-payments-with-offline-mode)).
- **Ours:** offline capture is out of this pass. So the honest state is a top banner ("Offline. You can build the order; placing it waits for the connection."), keeping the cart, with Send and Charge disabled and a reason given.
- **Errors the till must show in place:**
  - contract 400 on a line;
  - discount over the cap;
  - PIN invalid / locked / expired;
  - rate limited (countdown);
  - unknown create outcome (locked, retry with the same key);
  - table taken;
  - printer missing (WebUSB fallback);
  - grace read-only.

## 13. Keyboard

- **Lightspeed:** quantity before item via the keypad ([Lightspeed](https://k-series-support.lightspeedhq.com/hc/en-us/articles/360050328394-Understanding-the-Register-screen)).
- **Petpooja:** a keyboard mode and item shortcodes ([Petpooja](https://www.petpooja.com/poss/restaurant-menu-management-software)). We found no public key list (searched twice).
- **PRD 03 POS-FR-57:**
  - F1 help, F2 search, F3 / Shift+F3 tabs;
  - F8 pay the last unpaid order, F9 discount, F10 place;
  - Enter, Esc, + / −, Delete;
  - F5 not intercepted.
- **Take:** keep those. Add digits-then-`*` for quantity and tender keys inside payment. New F-keys for Tables and Open orders need a PRD update.

## 14. One-handed phone layout

- **Toast Go 2 handheld:**
  - Menu items first, with the check stacking on top as items are added.
  - The header collapses automatically.
  - **Hold / Stay / Send are locked at the bottom; Print and Pay are always in view** ([Toast](https://support.toasttab.com/en/article/New-POS-Experience-Ordering-Screens)).
- **Square on a phone:** Cash prompts for the amount directly ([Square cash](https://squareup.com/help/gb/en/article/5177-accept-cash-checks-and-other-tender)).
- **Loyverse:** list view on phones.
- **Take:**
  - A list of 64 px rows (thumbnail, name, price, quantity at the thumb edge).
  - Categories as a horizontal chip row.
  - A bottom bar with the item count, total and the primary action, always reachable by thumb.
  - The ticket as a full-height sheet with actions pinned at the bottom.

## 15. Full-screen till mode

- **Square:** the whole device switches into a mode (Full service, Quick service, Bar). Passcodes can be required after each sale. Kiosks are locked with iPad **Guided Access** ([Square modes](https://squareup.com/help/us/en/article/8458-use-modes-with-square-point-of-sale), [device codes](https://squareup.com/help/us/en/article/8339-set-up-device-codes), [kiosk](https://squareup.com/help/us/en/article/8538-set-up-square-kiosk)).
- **Toast and Lightspeed:** the default screen *is* the order screen, set per device ([Lightspeed](https://k-series-support.lightspeedhq.com/hc/en-us/articles/360050328394-Understanding-the-Register-screen)).
- **U03:** a slim icon rail.
- **Take:**
  - The till replaces the app shell with its own 64 px icon rail.
  - App navigation is one tap away in a sheet.
  - An optional browser full screen (Fullscreen API, which needs a user gesture).
  - Device locking is OS-level (Guided Access, Android screen pinning) and goes in the setup docs, not our UI.

## 16. Sources

**Refero:**
- [Square Virtual Terminal flow](https://refero.design/flows/1942)
- [Payment recorded](https://refero.design/pages/37d87de4-55ad-4cf9-a7ec-06198eca054c)
- [Receipt](https://refero.design/pages/9d861019-5ea2-46b3-b60f-d8bd4422f09f)
- [Discount modal](https://refero.design/pages/b21e8a6c-a3e9-4b04-b7ae-d93f877ae61b)
- [Tip modal](https://refero.design/pages/ea543478-afcc-4e74-8fd9-f9a3ccc9b5aa)
- Mangomint: [checkout](https://refero.design/pages/de37a497-9599-47a7-af35-e7fad5bad5da), [payments](https://refero.design/pages/1a05b861-bc0f-4ffe-99eb-69d8af326c53), [sales list](https://refero.design/pages/22ee88ce-a726-4412-89b3-cfa513a99595)
- GlossGenius: [flow](https://refero.design/flows/9976), [edit cart](https://refero.design/pages/7f2ea9a3-428a-412e-a3a3-2b618f1a528d), [payment methods](https://refero.design/pages/b45cf47a-0e9b-48fe-a388-1cc172d85348), [collect cash](https://refero.design/pages/18dcfe07-890a-41b5-9d5b-7bb575d165b6), [quick sale](https://refero.design/flows/9962)
- District: [UPI QR](https://refero.design/pages/84c590ff-cd83-4df5-a313-45260ec61f39), [split bill](https://refero.design/screens/f2498f0b-71b5-41c8-a8af-0ee718a8d8ce)
- [PayPal keypad](https://refero.design/screens/cd7c2852-0d70-47d0-b9ea-47eebcb7c8e9)
- E-commerce counter-examples: [ASOS bag](https://refero.design/pages/82773720-aa88-4b16-ab03-5729e1446bc6), [Instacart cart drawer](https://refero.design/pages/0f44f2c5-4576-465d-9b02-9255e0002171)

**Vendors:**
- **Toast:**
  - [ordering screens](https://support.toasttab.com/en/article/New-POS-Experience-Ordering-Screens)
  - [Send/Stay/Hold](https://support.toasttab.com/en/article/Differences-Between-the-Send-Stay-and-Hold-Buttons)
  - [payments](https://support.toasttab.com/en/article/New-POS-Managing-Payments)
  - [taking payments](https://support.toasttab.com/en/article/Taking-Payments)
  - [tenders](https://doc.toasttab.com/doc/platformguide/platformPwfTenders.html)
  - [Fast Cash](https://updates.toasttab.com/announcements/fast-cash-payments-streamlined-with-removal-of-change-due-dialog)
  - [modifiers](https://support.toasttab.com/en/article/Advanced-Modifier-Configuration)
  - [voids](https://support.toasttab.com/en/article/Voiding-Items-Payments-and-Checks)
  - [permissions](https://support.toasttab.com/en/article/Access-Permissions-Reference)
  - [discounts](https://support.toasttab.com/en/article/Basic-Discount-Configuration)
  - [discounting](https://support.toasttab.com/en/article/Discounting-Items-and-Checks)
  - [split](https://support.toasttab.com/en/article/Splitting-Checks-by-Item-1492811097734)
  - [offline](https://support.toasttab.com/en/article/Using-Toast-in-Offline-Mode)
  - [offline guide](https://doc.toasttab.com/doc/platformguide/platformOfflineMode.html)
- **Square:**
  - [item grid](https://squareup.com/help/us/en/article/8334-set-up-item-grid)
  - [tile size](https://squareup.com/help/us/en/article/8634-customize-item-details-settings)
  - [split](https://squareup.com/help/us/en/article/8165-split-a-payment-and-check-with-square-for-restaurants)
  - [order and pay](https://squareup.com/help/us/en/article/8421-new-order-and-pay-capabilities-with-square-for-restaurants)
  - [table settings](https://squareup.com/help/us/en/article/8146-customize-table-management-settings)
  - [floor plan](https://squareup.com/help/us/en/article/6427-building-your-floor-plan)
  - [checks](https://squareup.com/help/us/en/article/6429-check-management-with-square-for-restaurants)
  - [cash](https://squareup.com/help/gb/en/article/5177-accept-cash-checks-and-other-tender)
  - [change due thread](https://community.squareup.com/t5/Archived-Discussions-Read-Only/How-can-I-set-the-Change-Due-screen-to-display-longer/m-p/172928)
  - [offline](https://squareup.com/help/us/en/article/7777-process-card-payments-with-offline-mode)
  - [modes](https://squareup.com/help/us/en/article/8458-use-modes-with-square-point-of-sale)
  - [device codes](https://squareup.com/help/us/en/article/8339-set-up-device-codes)
  - [kiosk](https://squareup.com/help/us/en/article/8538-set-up-square-kiosk)
  - [passcode thread](https://community.squareup.com/t5/Square-for-Restaurants/How-to-turn-on-require-a-passcode-after-each-transaction-setting/td-p/801072)
- **Lightspeed:** [Register](https://k-series-support.lightspeedhq.com/hc/en-us/articles/360050328394-Understanding-the-Register-screen), [Order management](https://k-series-support.lightspeedhq.com/hc/en-us/articles/360050328594-Understanding-the-Order-management-screen)
- **Shopify:** [smart grid](https://help.shopify.com/en/manual/sell-in-person/getting-started/smart-grid)
- **Loyverse:** [open tickets](https://help.loyverse.com/help/open-tickets), [predefined tickets](https://help.loyverse.com/help/how-use-predefined-open-tickets), [layout](https://help.loyverse.com/help/home-sale-screen-layouts), [items](https://help.loyverse.com/help/items-categories)
- **Zettle / PayPal POS:** [pages](https://www.paypal.com/uk/cshelp/article/how-do-i-organise-my-zettle-pos-product-library-using-pages-help1056), [library](https://www.zettle.com/gb/help/articles/1165263-product-library)
- **SumUp:** [catalogue](https://help.sumup.com/en-GB/articles/1ZHM8V5zKlAdEriUqiXwHu-item-catalogue), [TechRadar](https://www.techradar.com/reviews/sumup-pos)
- **Clover:** [community](https://community.clover.com/questions/11796/customizing-the-home-register-screen.html)
- **Revel:** [QSR orders](https://support.revelsystems.com/hc/en-us/articles/115002633486-Orders-on-the-POS-Overview-QSR), [quick service settings](https://support.revelsystems.com/hc/en-us/articles/204949825-Quick-Service-Settings)
- **Petpooja:** [billing](https://www.petpooja.com/poss/restaurant-billing-software), [menu management](https://www.petpooja.com/poss/restaurant-menu-management-software), [Digital KOT](https://blog.petpooja.com/glossary/digital-kot/)
- **Restroworks:** [KOT blog](https://www.restroworks.com/blog/kot-in-food-and-beverage-service/), [Capterra](https://capterra.com/p/142877/Restroworks/reviews/?page=2), [Software Advice](https://www.softwareadvice.com/retail/restroworks-profile/)

**Platform guidance:**
- [Apple HIG via forum](https://developer.apple.com/forums/thread/687200)
- [Material 3](https://m3.material.io/foundations/designing/structure)
- [Android touch targets](https://support.google.com/accessibility/android/answer/7101858?hl=en)
- [Target-size summary incl. WCAG 2.2](https://blog.logrocket.com/ux-design/all-accessible-touch-target-sizes/)

**Write-ups (anecdotal):**
- [POS restaurant case study](https://medium.com/@aziemelasari/ui-ux-case-study-a-pos-restaurant-app-for-efficient-order-management-2044b5151926)
- [local billing redesign](https://bhk09.medium.com/redesigning-a-local-restaurants-billing-system-pos-ui-ux-case-study-01ad9a8d44ec)
