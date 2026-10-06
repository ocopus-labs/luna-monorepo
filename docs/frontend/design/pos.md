# Design brief: the till (`/[business]/[slug]/pos`)

- **Scope:** the POS order-entry and payment screen. Item grid on the saved POS layout, search and barcode, the modifier picker, the bill (order type, table, customer, lines, discount, server totals), park and resume, payment (cash, card, UPI, other digital, split), the receipt and the kitchen ticket, keyboard and touch. Transactions (`/pos/transactions`), gateways, loyalty, coupons and delivery are not in this pass (§7).
- **Behaviour** comes from PRD 03 (and PRD 00 §6–§8, §13). This brief decides how it looks, moves and reads. Where they disagree, the PRD wins.
- **Inherits** [auth-onboarding.md](auth-onboarding.md), [account-area.md](account-area.md) and [catalog.md](catalog.md): type, space, the owner's palette, §5a minimal cards, copy voice, motion, the tenant shell. Only what is new or different is here.
- **Screens:** `docs/frontend/design/screens/pos/` (375 / 768 / 1280, light and dark), produced by `apps/web/tests/screens/pos.shots.ts` against the real local API.
- **API:** the POS batch (PR #52): server-priced lines with `lines[]` on the quote, `ORDER_ITEM_INVALID` with a line index, table seating inside create, `GET …/orders/:id/receipt`, `POST …/orders/:id/print-kot`, idempotent create, manager PIN approval.

## 1. What we looked at, and what we took

| Source | Took | Left |
|---|---|---|
| design-refs R03 (POS grid and order panel) | Category chips over a grid of item tiles with an availability badge; an order panel that sets order type and table first; modifier tags and a stepper on each line; a discount row; totals; one primary action | Photos on every tile (we show them only when the menu has them); a bordered card per bill line; the panel as a floating card |
| design-refs R04 (floor plan, table panel) | Tables grouped by section, status in words | The floor canvas (that is PRD 05's page) |
| Square "Taking payment" ([flow](https://refero.design/flows/1942)) and its printable receipt ([page](https://refero.design/pages/9d861019-5ea2-46b3-b60f-d8bd4422f09f)) | Tender first, then the amount; the amount due as the largest figure in the dialog; a narrow single-column receipt with hairlines between header, lines, totals and payments | Card-reader steps, signature, the tip screen |
| Mangomint checkout sidebar ([page](https://refero.design/pages/de37a497-9599-47a7-af35-e7fad5bad5da)) | The bill as a right-hand column on the same surface, divided by a hairline rather than boxed | Its table of past sales beside the till |

## 2. Principles (in addition to the earlier briefs)

1. **The server's figure, or no figure.** Every total on the till is the quote for the current cart; the line amounts are the quote's `lines[]` once quoted (the menu price, muted, before). While a quote is in flight the last one stays, dimmed, with "Updating…"; when it fails there is "Total unavailable" and Charge is disabled. Payment always charges the created order's `balanceDue`. Money is bigint paisa from the parser to the formatter; the only client sums are change, quick cash amounts and an even split.
2. **A work surface, not a page.** The till takes the whole plane (`ShellPlanes focus`): no page padding, no content column, the rail only from `xl` so a tablet keeps its width for the grid and the bill. Below `xl` the top bar keeps a nav button; phones keep the bottom nav.
3. **One tap for the common case.** An item with no choices goes straight on the bill; tapping it again bumps the quantity. Only items with options open the picker.
4. **Refuse in place.** A required group, a full multi-pick group, an option switched off, a line the server refused: each is stated on the thing itself, in words, and the control that would fail is disabled, never a toast after the fact.
5. **Keyboard and touch are both first-class.** Every action has a 48 px target and an F-key; nothing needs hover.

## 3. Layout

- **Tablet and desktop (≥ 768):** the grid on the left scrolls on its own; the bill is a fixed-height right column (18 rem at `md`, 22 rem at `lg`, 24 rem at `xl`) with a hairline on its left, its lines scrolling between a fixed header (order type, table, customer) and a fixed footer (discount, totals, Park, Charge). The till fits the viewport: Charge is always in view.
- **Phones (< 768):** the grid fills the screen; a sticky "View bill · n items · ₹total" bar sits above the bottom nav and opens the same bill in a bottom sheet.
- **Grid:** auto-fill columns from 8 rem (two on a phone, three at 768, four from 1024). Tiles are the one card on the till: they are discrete, tappable objects.

## 4. Screen decisions

### Menu side
- **Search** at the top (48 px, `F2`, "Search items or scan a barcode"). It searches the whole menu, not the tab; Enter adds the first match; ↓ moves into the grid; Esc clears it.
- **Tabs** as pills: All, Favourites (when there are some, with a star), then the saved POS layout (or every active category). Each shows its count. ←/→ move between tabs; F3 / Shift+F3 from anywhere.
- **Tile:** veg / non-veg mark, the name (two lines), a quiet detail line ("Choose options", "Combo · …"), the price, and small badges (Combo, Instant for an item with no kitchen ticket). A count badge at the top-left says how many are on the bill. Sold out stays in the grid, greyed, with "Sold out" in text, and can't be added.
- **Tile menu** (managers): Add to favourites, Mark sold out / Mark available. Reached by the ⋯ button or the context-menu key / Shift+F10 on a focused tile.
- **Edit POS tabs** (managers): an icon link to the catalog's POS layout page.

### Modifier picker
- A dialog with the item name, its menu price and description in the header; sections divided by hairlines: Size (radio cards), Spice level, each linked group with its rule on the right ("Pick 1–2 · Required"), Add-ons, Leave out ("No onion"), and a kitchen note.
- Pick-one groups are radio cards; multi-pick groups are toggle buttons with a check and the price under the name. A full group disables the rest; an option off on the menu shows "Not available today" and can't be picked.
- The footer has the quantity stepper and "Add · ₹210.00" (menu price × quantity). Pressing Add with a rule unmet shows the reason under that section and scrolls to it.

### Bill
- Header: "Current sale · 3 items", Parked · n (when there are parked sales), Clear (asks first). Order type as a segmented control (only when there is a choice: takeaway always, dine-in when `tables` is on). Table and customer as dashed buttons until chosen.
- Lines: name, picks as a muted line ("Large · Ghee roast · Tamarind · No onion"), the note with a note icon, the amount right-aligned, then the stepper (minus becomes remove at 1) and Edit for items with options. A flagged line shows the server's reason in the warning token and "Choose again".
- Footer: the discount row ("Add discount" / "10% off · Change", F9), totals (subtotal, discount in the success token, service charge, the server's GST lines such as CGST and SGST, total at 24 px), notices, then Park (outline) and Charge (primary, the total on the right edge).
- Notices stack above the actions, one sentence each: the menu changed (removed lines, options to choose again, old → new price), a price moved since it was rung up, the discount needs a manager (with Manager approval, Set to 20 %, Remove), "Discount approved by …", "Choose a table to place a dine-in order", the create error, and the locked state after an unknown outcome ("Retry sends the same order, so it can't be placed twice").

### Payment
- The amount due is the biggest thing in the dialog. Tender as a segmented control (the business's tenders, then Split). Enter records the exact balance in the default tender.
- **Cash:** quick amounts (Exact, then the next round notes), cash received, and "Change to give" in 20 px.
- **Card:** slip reference (required) and tip. **UPI:** the business's UPI QR for the amount on a scan-paper well, and an optional UTR. **Other digital:** an optional reference.
- **Split:** two parts by default, cash first then the next tender, each with its method, amount and cash received or reference; Add part, Split evenly, and a live "₹x left to assign / Adds up".
- A part payment keeps the dialog open on the new balance. "Pay later" (or Esc) saves the order unpaid; F8 reopens it.

### Receipt and kitchen ticket
- The receipt from `GET …/orders/:id/receipt`: business name, address and GSTIN, invoice and order number, type and table, time in the business zone, lines with their picks, totals with the server's GST lines, and every payment (cash with what was handed over and the change, tip). Print sends only the receipt, 80 mm wide; New sale is focused, so Enter starts the next one.
- **Kitchen ticket:** from the receipt, or from the "saved unpaid" toast. It prints the server's KOT (`print-kot`); the second print comes back marked "REPRINT".

### Parked sales
- Park (F4) asks for a name, prefilled ("Table 4 · 3 items"). Parked sales (F6) lists them with type, item count and time; Resume parks the open sale in its place; Discard asks inline.

## 5. States

Loading mirrors the till (search bar, tab pills, a tile grid, the bill outline). A failed menu read shows the error with Retry, never an empty grid; an empty menu teaches with "Add an item" for managers. VIEWER and ACCOUNTANT get "You can't use the till" with no menu or quote request; POS off and grace read-only have their own notices. The bill's quote states are §2.1.

## 6. New primitives (packages/ui)

- **ItemTile:** the POS item card (veg slot, detail, price, badges, bill count, sold out, a side menu slot).
- **QuantityStepper:** − n + with remove-at-minimum and announced quantity; 44 / 48 px.
- **SegmentedControl:** a radio group drawn as a track; order type, tender, split method.
- **Kbd:** shortcut hints.
- **Icons:** printer, hold, user-add, customer, keyboard, qr, cart, note, card, split, takeaway, favourite, time, hash.

## 7. Open items

- **Gateways (Stripe, Razorpay)**, **loyalty redemption**, **coupon codes** and a **server-side pending gateway attempt** aren't on the API yet; the till hides them (`POS_API` flags in client-core).
- **Parked sales are device-local.** There is no server-side held order (PRD 03 §3); a sale parked on one till can't be resumed on another.
- **Delivery** isn't offered from the till: it needs the address, map pin and zone-fee capture of PRD 07 (BE-24).
- **`GET …/tables` is cached for 10 s** (BE-46): the till marks a table it just seated as occupied itself until the server's list agrees.
- **Offline** capture and replay (PRD 03 §5.13) are out of this pass.
- **Transactions** (`/pos/transactions`, own-shift view) are the next POS screen.
