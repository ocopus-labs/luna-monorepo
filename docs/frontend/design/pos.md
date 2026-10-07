# Design brief: the till (`/[business]/[slug]/pos`)

- **Status:** built 2026-10-07 from [pos-redesign-brief.md](pos-redesign-brief.md) (the build spec), [pos-research.md](pos-research.md) (evidence and the critique of the first build) and the user's references [U01–U03](../design-refs/pos/). This file replaces the first till brief. It records what was built, where the build differs from the brief and why, and what is left.
- **Behaviour** comes from [PRD 03](../prd/03-pos-checkout.md), updated on 2026-10-07 for the order-type action, later rounds, open orders, the new shortcuts and the removal of Park (POS-FR-57, -79..83).
- **Inherits** [catalog.md](catalog.md), [account-area.md](account-area.md) and [auth-onboarding.md](auth-onboarding.md): type, the owner's palette, §5a minimal cards, copy voice.
- **Screens:** [`screens/pos/`](screens/pos/) at 375 / 768 / 1024 / 1280, light and dark, from `apps/web/tests/screens/pos.shots.ts` against the real local API.

## 1. The decisions, as built

1. **Till mode.** The tenant shell steps aside (`shellFocus`): no app rail, bottom nav, planes or page padding. From 1024 the till has its own 64 px rail (Till, Tables, Open orders with a count, Shortcuts, Menu); below that a `≡` in the top bar opens the same destinations and the app nav in a left sheet, with "Leave till" first and "This order isn't sent yet. It's kept on this device." when it isn't. Esc closes the top-most panel and never leaves the till. Full screen is in the view menu.
2. **Tiles by the menu.** Photo tiles (4 across at 1280, 3 at 1024, row tiles at 768) when at least half the available items have photos; compact text tiles otherwise; a per-device override (Automatic / Photos / Compact) in the view menu at the end of the category row. A missing photo shows the item's section glyph (Solar duotone), never a letter. Phones get 64 px rows with the control at the thumb edge: `+` for plain items, `›` for items with choices, an inline stepper once the item is on the order.
3. **Tile data the API backs.** Name, veg / non-veg mark, price, "from" for priced sizes, "Options", "Combo", "Sold out". No "N sold", struck-through prices or "% Off". "Last N left" waits for BE-DR-01. Category chips show counts; their glyphs are a default picked from the section's name until POS tabs have an icon field (BE-POS-10). At 1280 chips are 80 px tiles; below, 48 px pills.
4. **Choices.** Simple items (at most 3 single-pick groups, at most 4 options of at most 4 characters) expand on the tile (U01): round buttons, a stepper, "Add · ₹x"; Enter adds, Esc or a tap outside closes. Everything else opens the modifier panel in the menu's place, with the ticket still in view: required groups first, one 56 px control (radio or toggle), "Not today" for options switched off, a full multi-pick group disabling the rest, a collapsed note link, and a sticky "Add · ₹x". Nothing is red until Add; then the first unmet group scrolls into view and says what it needs. Digits 1–9 pick within the focused group.
5. **The ticket is a list.** One row of chips (order type, table, customer); 56 px lines with quantity, name and the server's line total (the menu figure, muted, before the quote); one muted line of picks or "₹40.00 each". Tapping a line selects it: label / value rows (U01) and a row of Stepper, Choices, Note, Remove. No stepper at rest, one remove. Totals are the quote only: subtotal, discount with Change, service charge, the server's GST lines (collapsed to "CGST + SGST" with a disclosure below 1280), a dashed rule, and a bold total. Tender tiles, then the action.
6. **The action follows the order type.** Dine-in: **Send to kitchen** (F10) creates the order with its table (the server seats it), prints the KOT and clears the till; **Charge** (outline, F7) creates and pays. Takeaway: **Charge** (F10). Dine-in without a table opens the table picker. Park is gone.
7. **Payment in place.** It replaces the menu (a full-height sheet on phones); the ticket stays, read-only, "Paying order 4256". The amount due at 40 px, tender tiles, then per tender: cash with the received amount, fixed rows of quick cash (Exact, next ₹10 / ₹50 / ₹100 / ₹500 / ₹2,000), a 3 × 4 keypad (register entry in paise, `00`), and the change as the hero; UPI with a 240 px QR on a scan-paper well; card with the slip reference; split by amount (Equal with a parts stepper, or Custom), one key for the lot. "Pay a different amount", "Add tip" (₹20 / ₹50 / ₹100 / custom, card and UPI), Pay later.
8. **Paid, in the same place.** A drawn check, "Paid ₹x", the order number with its last segment large (until BE-POS-09), the change to give at 40 px, and one row of Print, WhatsApp, Email and Print KOT; View receipt opens the 80 mm receipt from `GET …/orders/:id/receipt`. Nothing dismisses itself; Enter, a tile or the search starts the next order.
9. **Tables and open orders.** Tables show every table, by section, with free / occupied in words, the server's running total and the minutes seated (warning text after 60 min, a device default until BE-POS-12). A free table is picked; an occupied one offers Pay, Add items and KOT. Open orders (`GET …/orders/active`, unpaid) show the readable number, type and table, items, age, kitchen status and balance, with Pay, KOT and Add items. **Add items** starts a round: the ticket reads "Order 4256 · new round", and Send round sends `POST …/orders/:id/items`.
10. **Phone, one-handed.** Rows, a bottom bar with "n items · view order", the quote total and the primary action; the order sheet has a grabber and Done, with Clear in `⋯` (no collision with close).

## 2. Where the build differs from the brief

| Brief | Built | Why |
|---|---|---|
| Payment header "← Back to order" | No back: the order already exists, so "Pay later" (and Esc) is the way out | Going back to an editable cart after create would invite a second order |
| Defaults on an expanding tile: the menu default, else the first option | Required groups only; optional ones start empty | Preselecting "Hot" on an optional spice level changes the order without anyone choosing it |
| Order note in `⋯` | Not offered; `⋯` has Priority and Clear | `CreateOrderDto` has no order-level note; line notes cover the kitchen |
| GST lines "CGST 2.5 %" | "CGST" | The quote returns component amounts, not per-component rates; the till does no tax maths |
| My shift in the rail | Not shown | POS-FR-74 isn't built (needs BE-new-FIN-03) |
| A second round's KOT shows that round | The server's KOT for the whole order, marked as a reprint | `print-kot` prints the order; a per-round ticket needs an API |
| Swipe left reveals Remove | Swipe left selects the line, which shows Remove | One remove affordance, wherever it's reached from |
| Offline banner after 10 s | Built (Send and Charge off with the reason); offline capture is out of scope | PRD 03 §5.13 is a later pass |

## 3. Motion

Tile press scales to 0.98; the in-order count pops when it changes; a new line slides in and tints briefly; panels slide 16 px from the right with a fade; the success check draws in; a missed required group's header pulses once. With reduced motion, panels and the success state fade for 100 ms and everything else is instant. No shakes, counting numbers or sounds.

## 4. Keyboard

F1 / `?` shortcuts, F2 search (Enter adds the first match), F3 / Shift+F3 sections, F4 tables, F6 open orders, F7 Charge on dine-in, F8 the last unpaid order, F9 discount, F10 the primary action, `n*` then an item adds n, ↑ / ↓ on the ticket, `+` / `−` / Delete / Enter on a line, 1–9 in the choices panel, digits / Backspace / Alt+1…5 / Enter in payment, Esc for the top panel. A USB scanner works whenever the cursor isn't in a text field. Key hints show from 1024 on devices with a keyboard.

## 5. New primitives (packages/ui)

`ItemTile` (photo / row / compact, glyph fallback, count pill inside, long press), `TenderTiles`, `Keypad`, `OptionGroup` (single / multi, regular / round), `TableTile`, `TillRail`, and a compact `QuantityStepper`. Icons: backspace, tune, dish, chat, wifi-off, fullscreen, share, cup, tea, dessert, bottle, open-orders, shift.

## 6. Left for later (API and PRD)

- **BE-POS-09** a daily short order number; **BE-POS-10** an icon on POS tabs; **BE-POS-11** bill split by item or seat; **BE-POS-12** business settings for "Print KOT on create" (per device today) and the seated-time warning; **BE-DR-01** "Last N left"; **BE-46** the 10 s tables cache (the till marks a table it just seated itself meanwhile).
- `SendReceiptDto` exports with no properties in the contract; the client sends `{ channel, recipient }` as the API validates.
- Gateways, loyalty, coupons, a server-side pending gateway attempt and offline capture stay behind `POS_API` flags or PRD changes.
- Transactions and My shift are the next POS screens.
