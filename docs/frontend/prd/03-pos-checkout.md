# PRD 03 — POS checkout

- **Status:** Draft · **Owner:** product · **Last updated:** 2026-10-07 (till redesign: [pos-redesign-brief.md](../design/pos-redesign-brief.md))
- **Scope:** parity with the current app plus every audit fix and launch decision. Planned features that don't exist yet are out of scope (see GAPS.md "Out of scope", including its 2026-10-06 update).
- **Builds on:** [00-foundations.md](00-foundations.md) for personas, roles, tenancy, errors, data-fetching, design system and shared packages. Don't restate those here; reference them by section. Cited sections: §4 capability map, §6 data fetching, §7 errors, §8 money paths and idempotency, §9 realtime, §10 offline, §13 design system.
- **Related PRDs:** [04-orders-kds.md](04-orders-kds.md) (order page: refunds, self-reports, item edits), [05-tables-reservations-waitlist.md](05-tables-reservations-waitlist.md) (tables, sessions), [07-delivery.md](07-delivery.md) (delivery fee, dispatch).

## 1. Problem and goals

The POS is the counter's order-entry and payment screen. Today every order with priced modifiers fails (random option ids), totals fall back to the untaxed subtotal, split payment always 400s, retries can record money twice, loyalty points are spent before an order exists, and a gateway charge can be "cancelled" after money was taken.

| # | Goal (measurable at launch) |
|---|---|
| G1 | No order, payment or split is recorded twice. A retry after a timeout, a double click, an offline replay or two tabs replaying yields exactly one row (e2e). |
| G2 | Every total on screen is the server quote for the current cart. No order can be placed and no payment started without a fresh quote (0 client tax code paths; lint ban). |
| G3 | A cart built from the current menu always passes the order-item contract: 0 contract 400s in e2e across item modifiers and modifier-group options. Restored, saved and queued carts are re-resolved before sending. |
| G4 | Once a gateway has taken money, no surface offers a second charge for that order, including after reload. |
| G5 | A cashier can complete a cash takeaway sale with the keyboard only, and every action works by touch at ≥ 44 × 44 px. |

## 2. Personas and roles

> **VIEWER role removed (decision 2026-10-07).** The business `viewer` role no longer exists (existing members were migrated to `staff`). VIEWER columns, rows and criteria below are void; where a read-only rule also names ACCOUNTANT it still applies to ACCOUNTANT.

Personas per 00 §1 (roles §2): cashier (STAFF), shift manager (MANAGER), owner (BUSINESS_OWNER / FRANCHISE_OWNER), read-only (ACCOUNTANT). "STAFF+" = SUPER_ADMIN, FRANCHISE_OWNER, BUSINESS_OWNER, MANAGER, STAFF. "MANAGER+" = the same without STAFF. All gates come from the capability map (00 §4), never role literals.

| Capability | STAFF | MANAGER+ | ACCOUNTANT | Backend source |
|---|---|---|---|---|
| Open POS, quote, create order | yes | yes | **no** (no nav entry, forbidden state) | `POST /orders`, `/orders/quote` STAFF+ |
| Discount ≤ 20 % effective | yes | yes | — | `order.service.ts:606` |
| Discount > 20 % effective | **no** (`DISCOUNT_REQUIRES_MANAGER`), unless a MANAGER+ approves it by PIN on the cashier's device (POS-FR-69..72) | yes | — | `STAFF_MAX_DISCOUNT_PERCENT = 20`; PIN approval **BE-POS-03** |
| Approve a STAFF discount by PIN | no | yes (MANAGER, BUSINESS_OWNER, FRANCHISE_OWNER with a PIN set) | no | **BE-POS-03** (decision 2026-10-06, Q41) |
| Manage POS tabs | no | yes | no | `PUT /menu/pos-layout` MANAGER+ |
| See loyalty panel, redeem | yes (after BE-28) | yes | no | `GET /loyalty/settings` MANAGER+ today; redeem STAFF+ |
| See gateway methods (Stripe, Razorpay) | yes (after BE-28) | yes | no | `GET /payment-credentials` MANAGER+ today |
| Record cash/card/UPI/other, split, gateway charge | yes | yes | no | STAFF+ |
| Print / send receipt, thermal receipt | yes | yes | no | STAFF+ |
| Transactions list (full: every payment, any period, summary) | **no** (Q30) | yes; ACCOUNTANT yes | VIEWER **no** (aggregate KPIs only, PRD 13); ACCOUNTANT yes | `GET /payments` gains a MANAGER+/ACCOUNTANT role check (Q30, BE-new-FIN-03; PRD 13). Any payment row a VIEWER can still reach masks the customer name (Q46). |
| Own-shift transactions (payments the cashier recorded this shift; receipt reprint and lookup) | **yes**, customer data masked (POS-FR-74; decision 2026-10-06) | not needed (they have the full list) | no | STAFF scope on `GET /payments` (server-forced window and recorder, masked customer fields), part of BE-new-FIN-03 |
| Transactions export | no | yes | no | `GET /payments/export` MANAGER+ |

Feature gates: the POS route itself is core (`pos`). Dine-in and the table picker need `tables`; the loyalty panel needs `loyalty`; delivery needs `delivery` (POS-FR-24).

## 3. Scope

- **In:**
  - `/[business]/[slug]/pos/new-order`: cart, quote, discount, customer, loyalty, order types and tables, create, payment, receipt, KOT, offline queue, keyboard and touch. Current: [pos/new-order](<../current/pages/(protected)/[business]/[slug]/pos/new-order/page.md>).
  - `/[business]/[slug]/pos/transactions`: payments list, summary, export for MANAGER+ and ACCOUNTANT; the own-shift view for STAFF (POS-FR-74). Current: [pos/transactions](<../current/pages/(protected)/[business]/[slug]/pos/transactions/page.md>).
  - `/[business]/[slug]/pos/menu`: legacy redirect. Current: [pos/menu](<../current/pages/(protected)/[business]/[slug]/pos/menu/page.md>).
  - The shared payment component and gateway state machine (also used by PRD 04's order page).
- **Out / non-goals:**
  - Held/parked carts, including a device-local "park" (removed 2026-10-07: dine-in's Send to kitchen plus the Open orders list covers the need, POS-FR-81). Editing or voiding existing lines from the POS (edits and voids live on the order page, PRD 04). Adding a later round to an open order **is** in scope (POS-FR-80).
  - Offline payments of any kind, including offline cash intent (Q44, Q72: out of launch; offline orders queue unpaid and are paid after sync).
  - A bespoke `milkTypes` modifier kind: the field is migrated into a regular modifier group by the backend (Q45, BE-POS-08), so the POS treats it as any group and has no special UI.
  - Currencies other than INR, tax regimes other than GST and non-Indian address formats: hidden at launch (decision 2026-10-06, India-only launch). The code stays generic (ISO currency, `Intl` formatting); only the options are hidden.
  - SMS receipts or SMS notifications of any kind (decision 2026-10-06, SMS deferred). Receipts go by email or WhatsApp only (POS-FR-51).
  - The `other` manual tender: it isn't in the shared `settings.paymentMethods` value set (Q66).
  - Translations (GAPS §5).
  - Appointment checkout and any service-vertical POS surface (decision 2026-10-06: restaurant-only launch; PRD 12 is deferred). The POS sells catalog items only.
  - For STAFF: payment summaries, revenue totals, export, refunds and other cashiers' payments (Q30, Q33); STAFF get only the own-shift view (POS-FR-74).

## 4. User stories

| ID | Story |
|---|---|
| POS-US-01 | As a cashier, I want to build a cart from the menu by tap, search or barcode, so that I can take an order quickly. |
| POS-US-02 | As a cashier, I want the total I see to be exactly what the server will charge, so that the customer is never surprised. |
| POS-US-03 | As a cashier, I want a restored or offline cart to tell me what changed on the menu, so that I don't send stale prices. |
| POS-US-04 | As a cashier, I want to give a discount and be told clearly when a manager must approve it, so that I don't lose the order. |
| POS-US-05 | As a cashier, I want to redeem a customer's points against this order only, so that points are never lost if the order is abandoned. |
| POS-US-06 | As a cashier, I want to take cash, card, UPI, split or gateway payments, with the card reference, UTR and tip recorded, so that the books reconcile. |
| POS-US-07 | As a cashier, I want the screen to stop me charging again after a gateway took the money, even if the tab reloads, so that no customer is charged twice. |
| POS-US-08 | As a cashier, I want orders I take while offline to sync once, with any re-pricing shown, so that nothing is lost or duplicated. |
| POS-US-09 | As a cashier, I want to run the whole sale from the keyboard or by touch, so that I'm fast on any till. |
| POS-US-10 | As a manager, I want a transactions list with server totals for a labelled period and an export, so that I can reconcile a shift. |
| POS-US-11 | As a cashier, I want to find a payment I took this shift and reprint its receipt, so that I can answer a customer at the counter without calling a manager. |

## 5. Functional requirements

### 5.1 Access and page states

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `POS-FR-01` | POS is reachable only by roles that can quote and create. | Given VIEWER or ACCOUNTANT, the POS nav entry is absent; a direct URL renders the forbidden state; no `orders/quote` request is made. | `POS-NEW-ORDER-MF-11`, GAPS-35 |
| `POS-FR-02` | Access-state codes render states, not toasts. | `FEATURE_GRACE_READONLY` → place and pay disabled with the billing link; `BUSINESS_SUSPENDED` / `BUSINESS_DELETED` → shell screen (00 §7); `FEATURE_DISABLED` on `tables`/`loyalty` hides only that sub-feature. | `POS-NEW-ORDER-MF-08`, GAPS-10, GAPS-37 |

### 5.2 Menu and catalogue

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `POS-FR-03` | Menu loads through a keyed query (00 §6) with distinct error and empty states. | A 500 on `GET /menu` shows an error with retry, not "No items found". Offline, the device snapshot is used and labelled "Offline menu from HH:MM". | `POS-NEW-ORDER-MF-15`, GAPS-13 |
| `POS-FR-04` | `menu:published` refetches the menu with no cache, then re-resolves the open cart (POS-FR-10). | After a publish on another device, the next quote uses the new menu within one round trip; no stale-menu contract 400. | `POS-NEW-ORDER-MF-15`, GAPS-15 |
| `POS-FR-05` | Tabs (All, Favorites, categories, groups, saved `posLayout`) share one id space; tap, swipe and F3 move between the same tabs. | With a saved layout, swipe left/right and F3 / Shift+F3 select the next/previous saved tab. | `POS-NEW-ORDER-MF-18` |
| `POS-FR-06` | Favorites toggle optimistically and settle from the mutation response. | Toggle, then reload within 30 s: the state matches the server. Failure rolls back with a toast. | `POS-NEW-ORDER-MF-20` |
| `POS-FR-07` | Item cards keep `isCombo`, `comboComponents` and `requiresKitchen` from the menu payload and render their badges. | A combo item shows its combo badge and components; an item with `requiresKitchen = false` shows "Instant". | `POS-NEW-ORDER-MF-18` |
| `POS-FR-08` | Barcode scan (USB wedge: ≥ 4 chars + Enter within 100 ms/key; camera via `BarcodeDetector`; 1.5 s duplicate cooldown) adds only available items in the loaded menu, and opens the modifier dialog when the item has modifiers. | Scanning an unavailable item shows "Not available"; scanning an item with sizes opens the dialog; no raw line is added. | `POS-NEW-ORDER-MF-16` |
| `POS-FR-09` | "Manage tabs" is shown to MANAGER+ only and invalidates the menu query on save. | STAFF see no button; after a manager saves, the grid shows the new tabs without reload. | GAPS-35 |
| `POS-FR-75` | Unavailable items (`isAvailable = false` in `GET …/menu`) stay in the grid as disabled "Sold out" cards instead of being dropped on load, so staff can tell a customer the item is off. A sold-out card can't be added by tap, search or scan (POS-FR-08). MANAGER+ get "Mark sold out" / "Mark available" in the card's menu (`POST …/menu/items/:itemId/toggle-availability`), then the menu query is invalidated; STAFF and below see no toggle. The badge uses a status token with text (00 §13), never a hard-coded colour. | Given an item with `isAvailable: false`, its card renders disabled with "Sold out" and tapping it adds no line. As MANAGER, "Mark available" sends one toggle request and the card becomes addable after the menu refetch. As STAFF, no toggle control renders. | `POS-NEW-ORDER-SA-09`, design-refs R03 |
| `POS-FR-76` | "Last N left" badge on an available item linked to inventory, using a remaining-stock count returned by the menu read (BE-DR-01; the low threshold is decided server-side). The client never derives the count from recipes or inventory reads. Until BE-DR-01 ships, cards show only Available or Sold out (POS-FR-75). | With BE-DR-01 and the menu returning a remaining count of 3 for an item, its card shows "Last 3 left"; an item without a count shows no stock badge. Without BE-DR-01: no "Last N" badge renders and the POS makes no inventory request. | `POS-NEW-ORDER-SA-10`, design-refs R03, BE-DR-01 |

### 5.3 Cart model (order-item contract)

The cart is a `packages/client-core` store. Lines hold **references**, never client prices, per [order-item-contract.md](_inputs/order-item-contract.md).

| Line field | Type | Rule |
|---|---|---|
| `lineId` | string | Local only, never sent. |
| `menuItemId` | string | The menu item `id`. |
| `quantity` | int ≥ 1 | |
| `sizeId`, `spiceLevelId` | option id \| null | Resolved from the item's own `modifiers.sizes[]/spiceLevels[]` or any `menu.modifierGroups[].options[]`. |
| `addOnIds` | option id[] | Same resolution. |
| `preparation`, `removals` | string[] | Not priced. |
| `specialInstructions` | string ≤ 1000 | Not priced. |
| `resolvedAt` | menu `menuVersion` | The menu version the line was last resolved against. |

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `POS-FR-10` | One builder `buildOrderItems(cart, menu)` in `packages/client-core` produces the request items: `basePrice` = current item `price`; `size`/`spiceLevel` = one option object `{id, name, price}` copied unchanged from the menu; `addOns` = array of such objects. It never emits a name-only option or a generated id. | Unit tests against a fixture menu cover item options and modifier-group options; a property test asserts every emitted `id` exists in the menu. E2E: an order with a size, an item add-on and a group add-on is created. | `POS-NEW-ORDER-MF-02`, GAPS-25, order-item contract |
| `POS-FR-11` | Re-resolve the cart against the current menu on restore, on menu refresh and before offline replay. Each line ends in one outcome: unchanged; price changed (shown old → new); option gone (line flagged "Choose again", place blocked until fixed); item gone or unavailable (line removed with a notice). Then re-quote. | Fixture: remove an add-on, change a size price, delete an item, then restore the cart: the three outcomes are shown, and the first quote after restore has no contract 400. | `POS-NEW-ORDER-MF-22`, `POS-NEW-ORDER-MF-05`, GAPS-25 |
| `POS-FR-12` | Adding a line identical to an existing one (same item, option ids, preparation, removals, instructions) increments its quantity. | Two quick-adds of the same item give one line with qty 2. | `POS-NEW-ORDER-MF-19` |
| `POS-FR-13` | Quantity ≥ 1; at most 200 lines (server limit). Removing a line has a 5 s undo. Clearing the cart needs a confirm. | The 201st distinct line is refused with a message; "Clear cart" asks first; F5 is not intercepted. | `POS-NEW-ORDER-MF-18`, server DTO |
| `POS-FR-14` | The full order context (lines, order type, `tableId`, `customerId`, discount, attempt key) persists per user + business through the storage registry (00 §11) and survives reload. No customer name, phone or email is stored. | Reload mid-order: type, table, customer and discount are restored (customer details refetched by id). Storage inspection shows no PII. | `POS-NEW-ORDER-MF-19`, GAPS-51, GAPS-57 |
| `POS-FR-15` | After the receipt closes, "pay later", or an offline save, every piece of order context resets: lines, discount, order type to the default, table, customer, loyalty, attempt keys. | Complete a dine-in order with a 10 % discount and a redemption; the next cart has no discount, no redemption and no table. | `POS-NEW-ORDER-MF-09` |

### 5.4 Quote and totals

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `POS-FR-16` | Every change to lines, order type, customer or discount requests `POST /orders/quote`, debounced 300 ms; stale responses are dropped by sequence; a 429 backs off per `Retry-After` (throttle 20/1 s, 150/10 s). | Typing quantity 1→5 quickly sends ≤ 2 quotes; an older response arriving last is ignored. | `POS-NEW-ORDER-MF-03`, GAPS-24 |
| `POS-FR-17` | Displayed money is the quote's `pricing` only (subtotal, discount, service charge, tax, total), in INR formatted with `en-IN` grouping (00 §12). Tax is shown as the server's GST lines (CGST + SGST, or IGST) when the quote returns them, else one "GST" line. The app has no tax or service-charge maths. | Lint/CI fails on `TaxCalculator`, `calculateOrderTotal` or any tax-rate multiplication in `apps/web` and `packages/*`. A quote of 123456.5 renders "₹1,23,456.50"; a quote with CGST 9 + SGST 9 renders two tax lines with the server amounts. | GAPS-24, FIX-LOG Decision 2026-10-06 (India-only launch, GST) |
| `POS-FR-18` | Place order and Pay are blocked unless a quote has succeeded for the **current** cart hash. While quoting: "Updating…"; on failure: "Total unavailable" plus the reason and Retry. Never the subtotal. | Force the quote to 500: no total is shown and Place order is disabled. Edit the cart during an in-flight quote: Place stays disabled until the new quote lands. | `POS-NEW-ORDER-MF-03`, FIX-LOG Decision 2026-10-06 |
| `POS-FR-19` | Contract 400s from quote or create are shown verbatim, attached to the offending line where the message names it. | `Price mismatch for size "Large"…` appears on the Burger line, and that line is flagged for re-resolve. | `POS-NEW-ORDER-MF-08`, order-item contract |
| `POS-FR-20` | Payment charges the created order's `balanceDue`. If the created total differs from the last quote, show "Total updated to X" before the payment dialog. | Stub create to return a different total: the notice shows and the dialog opens with the new `balanceDue`. | order-item contract |

### 5.5 Discounts

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `POS-FR-21` | Discount entry: type (percentage / fixed) and value, with hints for ≤ 100 %, fixed ≤ quote subtotal, and (for STAFF) the 20 % effective limit. The quote shows the resulting `discountAmount`. | A STAFF member entering 25 % sees the limit hint before submitting; the quote reflects valid values. | `POS-NEW-ORDER-SA-04` |
| `POS-FR-22` | `DISCOUNT_REQUIRES_MANAGER` (from quote or create) keeps the cart and shows the server message with four choices: **Manager approval** (POS-FR-69), set to the maximum allowed, remove the discount, or place without it so a MANAGER+ applies it on the order page (`POST /orders/:id/discount`, PRD 04). | STAFF, 25 %: the order is not created; choosing "Set to 20 %" re-quotes and places; choosing "Manager approval" opens the PIN dialog. MANAGER at 25 % never sees the message. | `POS-NEW-ORDER-SA-04`, `POS-NEW-ORDER-MF-08`, `ORDERS-ORDERID-SA-02`, Q41 |
| `POS-FR-23` | Percentage > 100 or fixed > subtotal 400s are shown as field errors. | Fixed 999 on a 100 subtotal shows the server message under the value field. | server rule |
| `POS-FR-69` | **Manager PIN approval dialog.** "Manager approval" opens a dialog on the cashier's device listing the business's MANAGER+ members who have a PIN set (name only); the manager picks themselves and enters their PIN (masked, numeric, 4–6 digits). Submitting calls the approval endpoint (**BE-POS-03**) with the manager, the PIN and the discount being approved (type, value, cart hash or order id). Members without a PIN aren't listed; if none have one, the choice shows "No manager has set a PIN" and the other three choices remain. | Given STAFF with a 25 % discount and a manager with a PIN, when the manager enters the correct PIN, then the dialog closes and the order is placed with 25 %. Given no manager has a PIN, the dialog lists nobody and shows the notice. The PIN field never echoes digits and has `autocomplete="off"`. | decision 2026-10-06 (manager PIN), Q41, BE-POS-03, `POS-NEW-ORDER-SA-04` |
| `POS-FR-70` | **Single-use approval token.** On a correct PIN the server returns a short-lived, single-use approval token bound to the business, the approving manager and the discount (type + value) for this cart or order. The client immediately retries the failed quote/create (or `POST /orders/:id/discount`) with the token and the same attempt key (POS-FR-32). The token is held in memory only for that retry and dropped after it, on cart change, or on dialog close; it is never persisted, logged or reused. A changed discount or cart after approval needs a new approval. | Approve 25 %, then change the discount to 30 % before placing: the request is sent without the token and returns `DISCOUNT_REQUIRES_MANAGER` again. Replay the same token on a second order: the server refuses it and the UI shows "Approval expired — ask again". Storage inspection after the sale shows no token. | Q41, BE-POS-03 |
| `POS-FR-71` | **Wrong PIN, lockout and expiry.** A wrong PIN shows "Incorrect PIN" and clears the field without revealing which part was wrong; the server-enforced attempt limit (proposed: 5 wrong PINs per manager → that manager's approvals locked for 15 min) returns a lock code, shown as "Too many attempts. Try another manager or wait N min." An expired token (server TTL, proposed 120 s) returns an expiry code; the UI asks for approval again and keeps the cart. Codes branched on: `MANAGER_PIN_INVALID`, `MANAGER_PIN_LOCKED`, `MANAGER_APPROVAL_EXPIRED` (names fixed by BE-POS-03). | Enter a wrong PIN: "Incorrect PIN", field empty, cart unchanged. Stub `MANAGER_PIN_LOCKED` with a retry time: the message shows the wait and the manager is disabled in the list. Stub `MANAGER_APPROVAL_EXPIRED` on create: the PIN dialog reopens and the cart is intact. | Q41, BE-POS-03 |
| `POS-FR-72` | **Audit and privacy.** The approval is audited server-side (approving manager, cashier, order, discount, time); after placement the order page shows "Discount approved by <manager>" from the server's audit or discount record. The PIN is never stored on the device (no storage registry key, no form autofill, no logging or analytics of the field), and it is sent only to the approval endpoint over HTTPS. PIN setup is `TEAM-FR-52` and owner reset is `TEAM-FR-53` ([PRD 11](11-team-scheduling-commissions.md) §5.8); the backend stores PINs hashed per manager (BE-POS-03). | After an approved order, the order page shows the approver's name. Network log: the PIN appears only in the approval request body. Storage and console logs contain no PIN after the flow. | Q41, BE-POS-03, 00 §17 |
| `POS-FR-73` | **Coupon code at the till.** The discount panel accepts a coupon code (`discount.code`) as an alternative to a manual discount. The staff quote and create paths validate it with the same rules and per-customer limits as online, inside the order transaction (BE-POS-05, Q47); invalid, expired or over-limit codes show the server message under the field and the quote stays without the coupon. If the server applies the STAFF cap to a coupon and returns `DISCOUNT_REQUIRES_MANAGER`, POS-FR-22 applies. | Enter a valid code: the quote shows the coupon discount and the order is created with it. Enter an expired code: the server message shows under the field; Place uses the quote without it. A code limited to one use per customer, used twice for the same customer: the second is refused. | `POS-NEW-ORDER-SA-07` (P2), Q47, BE-POS-05 |

### 5.6 Customer and loyalty

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `POS-FR-24` | Find customer by phone (`GET /customers/search/phone/:phone`), select, or quick-add (`POST /customers`, name required). Server errors are shown as messages. | Unknown phone offers quick-add; a duplicate-phone error shows its message. | `POS-NEW-ORDER-MF-08` |
| `POS-FR-25` | STAFF see the loyalty panel (enabled, `minimumRedemption`, `redemptionRate`, points, tier) through the masked STAFF read (BE-28). An expected 403 never toasts. | As STAFF with loyalty enabled, the panel shows; with `loyalty` disabled it is absent and no error appears. | `POS-NEW-ORDER-MF-10`, `POS-NEW-ORDER-SA-03`, BE-28 |
| `POS-FR-26` | Redemption is bound to the order: selecting points only adds a pending redemption to the cart; points are deducted by the server inside order creation, and reversed by the server if the order is cancelled. Abandoning the cart or closing the payment dialog spends nothing. A redemption is a payment-like credit, not a discount, so it never counts toward the 20 % STAFF cap (Q40). Ships only with BE-POS-01; until then the redeem control is hidden. | Select 200 points, clear the cart: the balance is unchanged. Place with 200 points, then cancel the order: the balance is restored. STAFF with a 20 % discount plus a redemption: no `DISCOUNT_REQUIRES_MANAGER`. | `POS-NEW-ORDER-MF-06`, GAPS-28 |

### 5.7 Order types and tables

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `POS-FR-27` | Order types come from `enabledFeatures`, not the business type: takeaway always; dine-in iff `tables`; delivery iff `delivery` (Q48). The default is dine-in when available, else takeaway. | A restaurant with `tables` off offers takeaway only and can place orders. A salon with `tables` on offers dine-in. | `POS-NEW-ORDER-MF-12`, GAPS-36 |
| `POS-FR-28` | The dine-in table picker lists `available` tables grouped by `position.section`, refetched (uncached) each time it opens and after every create. `?table=<id>` preselects and switches to dine-in. Dine-in can't be placed without a table. | Seat table T1 on device A; on device B the picker no longer offers T1 when reopened. | `POS-NEW-ORDER-MF-15`, `TABLES-LAYOUT-MF-01` |
| `POS-FR-29` | The table session starts atomically with order creation (BE-POS-02). Until that lands, the client calls `POST /tables/:id/session/start` after create and, on failure, shows a persistent "Order #n created but table T isn't marked occupied — Retry" notice. | Stub session start to 500: the notice shows and Retry succeeds. | `POS-NEW-ORDER-MF-13` |
| `POS-FR-30` | Delivery orders capture `customerInfo.address` (Indian format with a 6-digit pincode) and phone (both required), plus a delivery location (map pin, lat/lng; PRD 07). The staff quote and create charge the zone delivery fee through the same zone/fee engine as online (BE-24, Q50); the fee appears only as a quote line (PRD 07 `DLV-FR-21`). A location outside every active zone shows the server's out-of-zone message and blocks placement. MANAGER+ may override the fee (amount ≥ 0, reason required, audited); STAFF can't. | Delivery with no address or pin can't be placed. Given a pin inside a zone with fee ₹40, the quote shows a ₹40 delivery line and the order is created with it. A pin outside all zones blocks Place with the server message. STAFF sees no fee override; MANAGER overriding to ₹0 with a reason places an order with fee 0. | `POS-NEW-ORDER-SA-05`, GAPS-31, Q50, BE-24, decision 2026-10-06 (map pin, India-only) |
| `POS-FR-31` | Optional order priority (`low/normal/high/urgent`) and estimated minutes. | Priority `urgent` sorts first on the KDS (PRD 04). | `POS-NEW-ORDER-SA-06` (P2) |

### 5.8 Order creation and idempotency

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `POS-FR-32` | Confirming "Place order" mints one attempt key for the cart (00 §8), persisted with it, and sends it on every retry until a definitive response. After an unknown outcome (timeout, network error, 5xx) the cart is locked until a retry with the same key resolves it. Depends on BE-01. | Drop the create response at the proxy, retry: one order exists and the UI shows it. Two rapid clicks send one request. | `POS-NEW-ORDER-SA-01`, `POS-NEW-ORDER-MF-05`, GAPS-23, BE-01 |
| `POS-FR-33` | The confirm step shows item count, order type, table and the quote total. | The confirm total equals the visible quote total. | `POS-NEW-ORDER-MF-03` |
| `POS-FR-34` | Create errors branch on code (00 §7): contract 400 (POS-FR-19), `DISCOUNT_REQUIRES_MANAGER` (POS-FR-22), `FEATURE_DISABLED`, `FEATURE_GRACE_READONLY`, `RATE_LIMITED` (retry time), `BUSINESS_SUSPENDED`. No generic "Failed to create order" when a message exists. | Each code has a test showing its specific copy. | `POS-NEW-ORDER-MF-08`, GAPS-19 |

### 5.9 Payment

The payment component lives in `packages/ui` + `packages/client-core` and is shared with the order page (PRD 04 `ORD-FR-17`).

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `POS-FR-35` | Manual tenders offered are exactly those enabled in `settings.paymentMethods`, from the one shared value set in `packages/domain` (`cash`, `card`, `upi`, `digital`; onboarding writes the same values, Q66). Stripe / Razorpay are offered when enabled, read through the masked STAFF read (BE-28). `GATEWAY_NOT_CONFIGURED` hides that method. No error toast for STAFF. | Given `paymentMethods = [cash, upi]`, only Cash and UPI are offered (plus configured gateways). As STAFF with Razorpay enabled, Razorpay is offered and no credentials error appears. | `POS-NEW-ORDER-MF-10`, `POS-NEW-ORDER-SA-02`, BE-28, Q66 |
| `POS-FR-36` | One idempotency key per payment attempt (method + amount + order), reused on every retry until a definitive result; split uses one key for the whole split. | Time out a cash payment and retry: one payment row. A split succeeds (no 400 for a missing key). | `POS-NEW-ORDER-MF-01`, `POS-NEW-ORDER-MF-04`, GAPS-23 |
| `POS-FR-37` | Cash: `cashReceived ≥ amount`, quick amounts (Exact, next round, +₹100/+₹200/+₹500; INR at launch, amounts from a per-currency table so the code stays generic), change shown; `cashReceived` sent. | Amount 230, received 500 → change 270 shown and sent `cashReceived = 500`. | parity |
| `POS-FR-38` | Card: `transactionReference` required (≤ 255) and sent. UPI: QR from `POST /qr/payment`; UTR optional and sent as `transactionReference`. Tip sent as `tipAmount` on single payments. Split rows carry their own reference. | Request bodies, typed from `packages/contract`, include the fields; a round-trip test reads them back from `GET /payments/:id`. | `POS-NEW-ORDER-MF-14`, GAPS-28 |
| `POS-FR-39` | Partial payment: `0 < amount ≤ balanceDue`; after success the dialog stays open with the new balance. | Pay 100 of 300: dialog shows 200 due. | parity |
| `POS-FR-40` | Split: ≥ 2 rows (any enabled manual tender, POS-FR-35), each > 0, cash rows `cashReceived ≥ amount`, Σ = `balanceDue` exactly in minor units; "Split evenly" distributes the remainder to the last row. | 100.00 split three ways gives 33.33 / 33.33 / 33.34 and submits. | `POS-NEW-ORDER-MF-01`, currency-and-time |
| `POS-FR-41` | Manual payments never send `razorpay` or `stripe`; a `GATEWAY_METHOD_NOT_MANUAL` response is logged as a client bug and shown as "Use the gateway option". | Contract test: the manual builder's method type excludes gateway methods. | `POS-NEW-ORDER-MF-08` |
| `POS-FR-42` | `RATE_LIMITED` / 429 (payments 1/2 s, 5/10 s) shows when to retry, disables Pay until then, and keeps the attempt key. | Hit the throttle: a countdown shows; the retry uses the same key. | GAPS-21 |

### 5.10 Gateway payments (Stripe, Razorpay)

One client-core state machine, shared with PRD 04 and [PRD 06](06-online-ordering-customer-accounts.md) (00 §8): `idle → creating → awaiting_customer → confirming → settled | delayed | failed`.

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `POS-FR-43` | Stripe: `POST /payments/stripe/create-intent {amount, orderId}` → `confirmCardPayment` → on `succeeded`, `POST /payments/stripe/confirm {intentId, orderId}`. Razorpay: `POST /razorpay/create-order` → widget → handler → `POST /razorpay/verify-payment`. Confirm/verify retries with backoff 0, 1, 2, 4, 8 s; a 4xx other than 408/425/429 is definitive. | Stub verify with 503 ×3 then 200: settled after the 4th try. Stub 409: `failed` at once. | `POS-NEW-ORDER-MF-07`, GAPS-26 |
| `POS-FR-44` | From the moment the gateway may have taken money (Stripe `succeeded`, Razorpay handler fired), the "Don't charge the customer again" state applies: no Pay button for that order on any surface; Escape, overlay click and Close don't dismiss it; it never runs "pay later". Exits: `settled` → receipt; `delayed` → "Check again" or "Leave for now" (the guard stays, and the order page shows it). | Press Escape during `confirming`: nothing closes. In `delayed`, "Leave for now" returns to an empty cart, and opening the order shows the guard with Check again. | `POS-NEW-ORDER-MF-07`, README "Gateway payment results" |
| `POS-FR-45` | The pending gateway attempt is stored **on the server per order** (BE-POS-06, Q43): `{orderId, gateway, amount, startedAt}` plus the Stripe `intentId` or the Razorpay `razorpay_order_id`, `razorpay_payment_id` and `razorpay_signature`, so every device that opens the order sees the guard. The client also keeps a copy per user + business in the storage registry until the server record is confirmed written (and as the only record until BE-POS-06 lands). On POS or order-page load it resumes confirm with backoff. The server clears the attempt automatically on settlement (confirm/verify success, or the order's payments include that gateway payment), on a definitive failure, or when the order is fully paid or cancelled. A manual clear is MANAGER+ only, from the order page (PRD 04), and audited. | Kill the tab after Stripe `succeeded`; reload: the guard shows "Confirming payment" and resumes; no Pay button. Open the same order on a second device: the guard shows there too, with no Pay button. Stub a definitive failure: the guard clears on both devices. As STAFF, no manual clear control exists. | `POS-NEW-ORDER-MF-07`, FIX-LOG C2, Q43, BE-POS-06 |
| `POS-FR-46` | Settlement outcomes: `alreadyRecorded` → no manual payment is recorded; `refundRequired` → persistent warning with the excess and a link to the order; `PAYMENT_NOT_APPLIED` → `failed` with "Money was taken but not applied. Refund it from the order page." Dismissing the gateway widget **before** payment is not an error and returns to method choice. | Each outcome has a component test with the required copy. | `POS-NEW-ORDER-MF-07`, `POS-NEW-ORDER-MF-08` |

### 5.11 Self-reported payments

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `POS-FR-47` | When the POS opens payment for an existing order (e.g. from a table) that has an open self-report, Pay is replaced by "Customer reported a payment of X — confirm or reject it first" with a link to the order page (confirm/reject lives there, PRD 04 `ORD-FR-18`). | Create a self-report via the public tracker, open that order's payment from the POS: no Pay button, the link shows. | `POS-NEW-ORDER-SA-08`, `ORDERS-ORDERID-MF-04`, GAPS-27 |

### 5.11a Order-type-driven action, rounds and open orders (2026-10-07)

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `POS-FR-79` | The ticket's primary action follows the order type. **Dine-in:** primary is **Send to kitchen** (F10): create the order with its table and attempt key (the server seats the table, BE-POS-02), print the KOT from `POST /orders/:id/print-kot`, reset the till, and toast "Order C2D4 sent · Table T2" with a Pay action. Secondary is **Charge** (outline, F7): create, then pay in place. **Takeaway:** primary is **Charge** (F10). Dine-in without a table opens the table picker instead of sending. | Dine-in, T2, Send: one `POST /orders` with `tableId`, one `print-kot`, no `session/start`; the ticket is empty and T2 shows occupied. Takeaway: F10 opens payment for the created order. | brief §6, research §7 |
| `POS-FR-80` | **Later rounds.** From an occupied table or the Open orders list, "Add items" starts a round for that order: the ticket shows "Order C2D4 · new round" with type and table fixed; its total is the quote for the round. "Send round" sends `POST /orders/:id/items` (repriced server-side, the order must still be `active`) and prints the KOT (the API prints the whole order, marked as a reprint, until a per-round KOT exists). | Add a round of 1 Lime soda to an open dine-in order: one `POST /orders/:id/items` with the menu's ids and prices; the order's balance grows by the server's amount. A preparing order shows the server's "Cannot modify a non-active order". | brief §10, §11 |
| `POS-FR-81` | **Open orders** replace Park: `GET /orders/active`, unpaid only, newest first, tabs All / Dine-in / Takeaway with counts; each row shows the readable order number, type and table, items, age, kitchen status in words and the balance due, with Pay, KOT and Add items (dine-in, still `active`). The rail shows the count. | A dine-in order sent and unpaid appears with its balance; after it is paid it leaves the list. | brief §11 |
| `POS-FR-82` | **Print KOT on create** for takeaway: when on, the KOT prints as soon as a takeaway order is created; when off it is offered on the success state. Until a business setting exists this is a per-device setting in the till's view menu (default off). | With the setting on, Charge on takeaway calls `print-kot` once after create. | brief §6, §16 |
| `POS-FR-83` | **Payment in place.** Payment replaces the menu area (a full-height sheet on phones); the ticket stays visible, read-only, labelled "Paying order C2D4". Success replaces payment in the same place: "Paid ₹x", the readable order number (the last segment of the order number, large, until a daily short number exists), the change to give as the largest figure, and one row of Print, WhatsApp, Email and Print KOT. Nothing auto-dismisses; Enter, tapping an item or the search starts the next order. | Charge, Exact cash, Record: the ticket keeps its lines until the next order starts; change stays on screen until then. | brief §8, §9 |

### 5.12 Pay later, receipt and KOT

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `POS-FR-48` | Closing the payment dialog before any gateway money is taken leaves the order open, toasts "Order #n saved unpaid" with a link, and resets the cart. F8 reopens payment for the last unpaid order taken in this session. | Close, then press F8: the dialog reopens for that order with its current `balanceDue`. | `POS-NEW-ORDER-MF-18` |
| `POS-FR-49` | After full payment the receipt covers the whole order, from the per-order receipt endpoint (BE-POS-07, Q49) listing every payment; the per-payment receipt stays for single payments (POS-FR-67). The receipt shows the business GSTIN and the server's GST lines (CGST + SGST, or IGST) in INR. | Split cash + card: the receipt lists both payments. A receipt for an intra-state sale shows separate CGST and SGST amounts equal to the order's server pricing. | `POS-NEW-ORDER-MF-17`, Q49, BE-POS-07, decision 2026-10-06 (India-only, GST) |
| `POS-FR-50` | Receipt output: browser print, PDF (80 mm), thermal ESC/POS from `GET /orders/:id/thermal-receipt` fetched through the API client (URL from the API base, 401/503 policies apply) and sent over WebUSB (printer class 7), falling back to downloading `receipt-<orderNumber>.bin`. | With no WebUSB, the `.bin` downloads; the request URL starts with `PUBLIC_API_BASE`. | `POS-NEW-ORDER-MF-21`, GAPS-52 |
| `POS-FR-51` | Send receipt by email or WhatsApp (`POST /orders/:id/send-receipt {channel, recipient}`), recipient pre-filled from the customer; delivery history read uncached and refreshed after send. | After send, the history shows the new delivery without reopening. | `ORDERS-ORDERID-MF-12` |
| `POS-FR-52` | Kitchen routing stays server-side (KDS, PRD 04). After create, "Print KOT" is offered; the first print uses `POST /orders/:id/print-kot` (BE-POS-04, Q42) and later prints use `POST /orders/:id/reprint-kot`, audited as a reprint. Both print from the server's `kot` payload, never the client cart, with one outcome message. | First Print KOT calls `print-kot`; the second calls `reprint-kot`. Print shows only non-cancelled items from the response; a blocked pop-up shows one warning and no success toast. | `ORDERS-ORDERID-MF-16`, Q42, BE-POS-04 (P2) |

### 5.13 Offline

Queue mechanics (keying, states, cross-tab lock, 401 pause, replay triggers) are 00 §10. POS-specific rules:

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `POS-FR-53` | An order is queued when the device is offline, or when create fails with no response (network error/timeout). The queued record reuses the attempt key from POS-FR-32, so a replay of an order that did reach the server dedupes. | Kill the network after the request leaves: the order is queued with the same key; replay yields one order. | `POS-NEW-ORDER-MF-05`, GLOBAL-OFFLINE-MF-01, BE-01 |
| `POS-FR-54` | Offline capture is allowed without a total: the cart shows "Total calculated when back online", no payment step is offered, and the queued order is labelled unpriced. | Offline: Place is enabled, the confirm shows "unpriced", and the payment dialog doesn't open. | GLOBAL-OFFLINE §1, POS-FR-18 exception |
| `POS-FR-55` | Queued records hold contract fields and `customerId` only, never `customerInfo` name/phone/email. Quick-adding a customer is unavailable offline. | IndexedDB inspection after an offline order shows no phone or name. | GAPS-57 |
| `POS-FR-56` | Before replay, each record is re-resolved (POS-FR-11) and re-quoted. Unchanged → sent with its key. Changed or failed → `failed` with the reason, plus edit (opens it in the cart) and discard. After sync, the server total is shown next to the capture time. | Change a price while offline, reconnect: the order is held as "Needs review"; after confirming, it syncs and shows the re-priced total. | `POS-NEW-ORDER-MF-05`, GAPS-50, GLOBAL-OFFLINE-MF-02, -MF-06 |

### 5.14 Keyboard and touch

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `POS-FR-57` | Shortcuts (ignored while typing in a text field, except F-keys and Esc): F1 or `?` help; F2 focus search; F3 / Shift+F3 next/previous tab; F4 tables; F6 open orders; F7 Charge (dine-in, when F10 sends to the kitchen); F8 pay last unpaid order; F9 discount; F10 the primary action (POS-FR-79); `n*` then an item adds n; ↑/↓ move the ticket's line selection; in payment, digits and Backspace type cash received, Alt+1…5 choose a tender, Enter records (nothing typed = exact cash); in the modifier panel 1–9 pick the n-th option of the focused group; Esc closes the top-most panel and never leaves the till; Enter confirms the focused dialog; Esc closes non-money dialogs only; on a focused cart line `+`/`-` change qty and Delete removes it (with undo). F5 is not intercepted. | Keyboard-only e2e: search → add → place → cash Exact → receipt, with no pointer. The help dialog lists exactly the shortcuts that work. | `POS-NEW-ORDER-MF-18`, G5 |
| `POS-FR-58` | Barcode wedge input works while focus is anywhere except a text field, and never types into the search box. | Scan with focus on the grid: item added, search unchanged. | parity |
| `POS-FR-59` | Touch: targets ≥ 44 × 44 px; swipe between tabs; long-press opens the item context menu (favorite); no hover-only actions; layout works from 768 px portrait tablets up, with a sticky summary bar on narrow screens. | Axe/size audit on tablet viewport: no target below 44 px. | 00 §13 |
| `POS-FR-60` | Focus and announcements: dialogs trap focus and return it on close; after adding an item, focus returns to the search or grid; total changes and errors are announced through an `aria-live` region. | Screen-reader test hears "Total 230.00" after a quote and the contract error text after a failed create. | 00 §13 |

### 5.15 Transactions and legacy route

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `POS-FR-61` | The **full** transactions page is MANAGER+ and ACCOUNTANT only (Q30): VIEWER has no nav entry and a direct URL renders the forbidden state with no `GET /payments` call; STAFF at the same URL get the own-shift view instead (POS-FR-74), never the full list. Filters live in the URL and run on the server: status (every payment status, including `partially_refunded`), method, `fromDate`/`toDate` as an exclusive next-day bound in the business timezone, page/limit. | `?status=partially_refunded&from=2026-10-01&to=2026-10-01` returns that day's rows in the business zone (Asia/Kolkata default). As VIEWER, `/pos/transactions` shows the forbidden state. As STAFF, it renders the own-shift view and no request without `scope=own_shift` is made. | `POS-TRANSACTIONS-MF-04`, `POS-TRANSACTIONS-SA-01`, GAPS-46, Q30, Q46 |
| `POS-FR-62` | Summary figures come from `GET /payments/summary` for an explicit, labelled period (`date` or `period`); the page sums nothing. Revenue is net (gross − refunds) from the server. | The summary label names the period; changing the page doesn't change the totals. | `POS-TRANSACTIONS-MF-01`, `POS-TRANSACTIONS-MF-02`, GAPS-29 |
| `POS-FR-63` | List and summary load independently; each has its own error with retry. | Summary 500: the list still renders. | `POS-TRANSACTIONS-MF-03`, GAPS-13 |
| `POS-FR-64` | Export uses `GET /payments/export` (MANAGER+, hidden otherwise) with the URL filters mapped to `startDate`/`endDate`, URL built from the API base. | As MANAGER the CSV matches the filtered set; STAFF see no Export. | `POS-TRANSACTIONS-MF-05`, `POS-TRANSACTIONS-SA-02`, GAPS-52 |
| `POS-FR-65` | Text search ships only as server search (BE-47); until then the search box is absent rather than page-local. | No client-side filtering of the current page exists. | `POS-TRANSACTIONS-MF-05`, `POS-TRANSACTIONS-SA-05`, GAPS-17 |
| `POS-FR-66` | Open self-reports show "Awaiting confirmation" and link to the order page; every row with an order links to it. | A pending self-report row has the badge and link. | `POS-TRANSACTIONS-SA-03` |
| `POS-FR-67` | Per-row receipt view and resend. | Row action opens the receipt for that payment. | `POS-TRANSACTIONS-SA-04` (P2) |
| `POS-FR-68` | `/pos/menu` is a route-level 308 to `/menu/items` preserving the query; no placeholder page. | `/pos/menu?x=1` lands on `/menu/items?x=1`. | `POS-MENU-MF-01` |
| `POS-FR-74` | **STAFF own-shift transactions** (decision 2026-10-06, refining Q30). STAFF get a "My shift" transactions view on the POS (nav entry under POS, and `/pos/transactions` for a STAFF session) for receipt reprint and lookups. **Window:** from the start of the cashier's open clock-in shift (PRD 11 `TEAM-FR-28`) or, with no open shift, from the start of today in the business timezone, up to now. **Rows:** only payments the signed-in user recorded in that window, newest first, paged on the server. The window and the recorder are **enforced by the server** (`GET /payments?scope=own_shift`, BE-new-FIN-03); the client sends no date bounds or user id, and never builds this view by filtering or masking an unscoped list. **Masking:** customer name masked as the first letter plus bullets (`R•••••`); no phone, email or address in the row, the detail or the receipt preview, and masking is applied by the server response. **Each row:** time (business tz), order number linked to the order page (PRD 04), amount, method, status incl. refund state, self-report "Awaiting confirmation" badge. **Actions:** view and reprint the receipt (browser print, PDF, thermal; POS-FR-49/50, per-order receipt when BE-POS-07 lands) and resend it to a recipient typed by the cashier (never pre-filled from customer data). **Lookups:** server-side status and method filters, and jump to an order by its number. **Not shown:** summary or revenue totals, other cashiers' payments, export, refund or void actions. Until BE-new-FIN-03 with the STAFF scope is deployed, the view renders "Not available yet" and makes no `GET /payments` call. | Given STAFF clocked in at 18:00 IST who took 3 payments (and a colleague took 2), when they open My shift at 21:00, then exactly their 3 rows show, each customer name is masked (`R•••••`), no row contains a phone number, and the only list request is `GET /payments?scope=own_shift…` with no `fromDate`, `toDate` or user parameter. A payment they took yesterday is absent. Reprint opens the receipt for a row; resend requires a typed recipient. No summary card, Export or Refund control renders. As MANAGER the same route shows the full list (POS-FR-61). With BE-new-FIN-03 not deployed: "Not available yet" and no payments request. | Q30, Q33, Q46; decision 2026-10-06 (STAFF own-shift transactions); `POS-TRANSACTIONS-SA-04`; BE-new-FIN-03; FIX-LOG 2026-10-06 |
| `POS-FR-77` | Payment-method mix beside the full transactions list (MANAGER+ and ACCOUNTANT, POS-FR-61): count and amount per method from `byMethod` in `GET …/payments/summary`, for the same labelled period as POS-FR-62. Method labels come from the shared tender value set (`cash`, `card`, `upi`, `digital`); amounts in INR with `en-IN` grouping (00 §12). The page sums nothing. Not part of the STAFF own-shift view (POS-FR-74). | Given `byMethod` with cash {count 12, amount 8400} and upi {count 5, amount 3150.5}, the mix shows "Cash · 12 · ₹8,400.00" and "UPI · 5 · ₹3,150.50". Changing the list page doesn't change it; changing the period refetches it. A summary 500 shows the mix's own error with retry while the list renders (POS-FR-63). On My shift, no mix renders. | `POS-TRANSACTIONS-SA-06`, design-refs R01 |
| `POS-FR-78` | Each summary KPI card shows its change against the previous equal period (e.g. this week vs last week) from prior-period figures returned by `GET …/payments/summary` (BE-DR-10). The client never computes a delta from list rows or by subtracting a second summary call. The delta is signed, as amount and percentage, with a text label ("vs last week") and a status token, not colour alone. Until BE-DR-10 ships, the cards show no delta. | With BE-DR-10, net ₹11,200 against a prior ₹10,000 shows "+₹1,200.00 (+12 %) vs last week"; a prior period of zero shows "New" instead of a percentage. Without BE-DR-10: no delta renders and one summary request is made per period. | `POS-TRANSACTIONS-SA-07`, design-refs R01, BE-DR-10 |

## 6. Data and contracts

**Endpoints** (prefix `/api/v1/business/:businessId`; types in `packages/contract`):

| Method + path | Use | Contract type / note |
|---|---|---|
| `GET /menu`, `GET /menu/favorites`, `POST/DELETE /menu/favorites[/:id]`, `GET /menu/lookup?barcode=`, `PUT /menu/pos-layout` | Catalogue | `Menu`, `PosLayout` |
| `POST /orders/quote` | Totals | `QuoteOrderRequest` (`orderType`, `customerId`, `items`, `discount`) → `{pricing, currency}` |
| `POST /orders` | Create | `CreateOrderRequest` + `idempotencyKey` (**BE-01**) + loyalty redemption (**BE-POS-01**) + optional `managerApprovalToken` (**BE-POS-03**) + `discount.code` validated (**BE-POS-05**) + delivery location and MANAGER+ fee override (**BE-24**) |
| Manager approval (path fixed by **BE-POS-03**, proposed `POST /orders/discount-approvals`) | PIN approval | `{managerBusinessUserId, pin, discount, cartHash \| orderId}` → `{approvalToken, expiresAt}`; list of PIN-enabled managers (names only) |
| `POST /orders/:id/print-kot` (**BE-POS-04**), `POST /orders/:id/reprint-kot`, `GET /orders/:id/thermal-receipt`, `POST /orders/:id/send-receipt`, `GET /orders/:id/receipt-deliveries` | KOT / receipts | `KotPayload` from the reprint response |
| `GET /tables`, `POST /tables/:id/session/start` | Tables | interim, until **BE-POS-02** |
| `GET /customers/search/phone/:phone`, `POST /customers` | Customer | |
| `GET /loyalty/settings`, `GET /loyalty/customers/:id` | Loyalty | STAFF read via **BE-28** |
| `GET /payment-credentials` | Gateway availability | masked STAFF read via **BE-28** |
| `POST /payments`, `POST /payments/split` | Manual payments | `CreatePaymentRequest {orderId, amount, method, cashReceived?, transactionReference?, tipAmount?, idempotencyKey}`; `CreateSplitPaymentRequest {orderId, payments[{amount, method, cashReceived?, transactionReference?}], idempotencyKey}` |
| `POST /qr/payment` | UPI QR | |
| `POST /payments/stripe/create-intent`, `/payments/stripe/confirm`, `POST /razorpay/create-order`, `/razorpay/verify-payment` | Gateway | `GatewaySettlementResult {alreadyRecorded, refundRequired?}` |
| Per-order receipt (**BE-POS-07**), `GET /payments/:id/receipt`, `GET /payments/:id` | Receipt | per-order receipt lists every payment (POS-FR-49, Q49); per-payment receipt kept (POS-FR-67) |
| Pending gateway attempt per order (**BE-POS-06**) | Guard | read on order load; written when the gateway may have taken money; MANAGER+ audited clear |
| `GET /payments`, `GET /payments/summary`, `GET /payments/export` | Transactions | MANAGER+ and ACCOUNTANT (Q30); list `fromDate/toDate`; export `startDate/endDate` |
| `GET /payments?scope=own_shift[&status&method&limit&offset]` (STAFF scope, **BE-new-FIN-03**) | Own-shift transactions (POS-FR-74) | server forces the window (open shift start, else business-day start) and `recordedBy = caller`; customer fields masked in the response; any other `GET /payments` call by STAFF is 403 |

**Domain constants** (`packages/domain`): `ORDER_TYPES`, `PAYMENT_METHODS` (manual vs gateway split), `PAYMENT_STATUSES`, `ORDER_PRIORITIES` + weights, `STAFF_MAX_DISCOUNT_PERCENT = 20`, `QUOTE_THROTTLE`, `PAYMENT_THROTTLE`, `MAX_ORDER_LINES = 200`, gateway backoff `[0,1,2,4,8]`.

**Validation** (`packages/validation`): discount (type enum, value > 0, ≤ 100 for percent), payment amount (minor units, `0 < x ≤ balanceDue`), cash received ≥ amount, card reference 1–255, split sum = balance, special instructions ≤ 1000, customer quick-add (name required, phone E.164 defaulting to +91 Indian mobile), delivery address (Indian format, 6-digit pincode), manager PIN (4–6 digits, never persisted).

**Client state** (`packages/client-core`):

| Store / key | Scope | Persistence | Invalidated by |
|---|---|---|---|
| `posCart` (lines + context + attempt key) | user + business | storage registry, 00 §11 (survives reload; cleared on sign-out) | order reset (POS-FR-15) |
| `gatewayGuard[orderId]` | user + business | storage registry (survives reload; sign-out warns first) | settlement observed (POS-FR-45) |
| `offlineOrders` | user + business | IndexedDB per 00 §10 | replay outcome |
| `menuSnapshot` | business | IndexedDB, device | `menu:published`, sign-out |
| queries: `menu`, `favorites`, `tables`, `quote(cartHash)`, `loyaltyAccount(customerId)`, `paymentMethods` | — | memory | per 00 §6 |

**Realtime** (00 §9): `menu:published` on room `business:<id>` (namespace `/orders`). No table events exist, so the table picker refetches on open.

## 7. States and errors

| Screen | Loading | Empty | Error (retry) | Forbidden | Feature-disabled | Grace read-only | Offline |
|---|---|---|---|---|---|---|---|
| New order | skeleton grid + cart | "No items in this menu" | menu error with retry | ACCOUNTANT screen | sub-features hidden (`tables`, `loyalty`, `delivery`) | place/pay disabled + billing link | snapshot menu, unpriced capture |
| Payment dialog | "Loading payment options" | — | inline per method | — | gateway hidden | blocked | not offered |
| Transactions | skeleton rows | "No payments in this period" | per section | VIEWER (STAFF get the own-shift view) | — | read-only (list works) | error state |
| My shift (STAFF) | skeleton rows | "No payments this shift yet" | error with retry | — | — | list and reprint work | error state; no cached rows |

**Codes this area branches on** (copy and behaviour; mapping mechanics in 00 §7):

| Code / response | Behaviour |
|---|---|
| Contract 400 (unknown option, price mismatch) | Server text on the line; line flagged for re-resolve (POS-FR-19). |
| `DISCOUNT_REQUIRES_MANAGER` (403) | POS-FR-22. |
| `MANAGER_PIN_INVALID`, `MANAGER_PIN_LOCKED`, `MANAGER_APPROVAL_EXPIRED` (BE-POS-03) | POS-FR-71. |
| `GATEWAY_METHOD_NOT_MANUAL` (400) | POS-FR-41. |
| `GATEWAY_NOT_CONFIGURED` | Hide that method. |
| `PAYMENT_NOT_APPLIED` (409) | Gateway `failed`, guard stays (POS-FR-46). |
| `RATE_LIMITED` / 429 | Retry countdown, key kept (POS-FR-42). |
| `FEATURE_DISABLED`, `FEATURE_GRACE_READONLY`, `PLAN_FEATURE_REQUIRED` | States per 00 §7. |
| `BUSINESS_SUSPENDED`, `BUSINESS_DELETED` | Shell screen. |
| Payment 400 (exceeds balance, order paid/cancelled) | Refetch order, show the message, update `balanceDue`. |

## 8. Non-functional requirements

| Area | Requirement |
|---|---|
| Performance | Tap-to-line ≤ 50 ms; quote result rendered ≤ 300 ms after the response; menu of 500 items renders the first tab ≤ 1 s on a mid-range tablet. Item grid virtualised above 200 items. |
| Money | All arithmetic the client still does (split remainder, change) in integer minor units for the business currency (`currency-and-time` skill); formatting via `Intl` for any ISO code (GAPS-45). |
| Idempotency | Keys per 00 §8; never regenerated on retry; retries only for GETs and keyed writes (GAPS-18). |
| Offline | 00 §10; POS-FR-53..56. |
| Accessibility | POS-FR-57..60; WCAG 2.2 AA contrast; every money value has a text equivalent. |
| Security / tenancy | All calls scoped by `businessId` from context; storage scoped user + business; sign-out wipes cart, guard (after warning), queue (after warning) and snapshot (GAPS-06). |
| PII | No customer name/phone/email/address in any client storage or SW cache (GAPS-57). |
| Audit | Server-side only (discounts, payments, KOT reprint); the UI shows no "logged" claim the server didn't make. |

## 9. Edge cases

1. **Quote in flight when Place is pressed:** Place is disabled; it enables when the matching quote lands.
2. **Menu published while the payment dialog is open:** the order exists, so payment continues against `balanceDue`; the next cart re-resolves.
3. **Option id regenerated by a menu edit** (until BE-04): the line is flagged "Choose again"; it never sends the stale id.
4. **Loyalty redemption on top of a 20 % STAFF discount:** a redemption is not a discount and never counts toward the cap (Q40, POS-FR-26).
5. **Create timed out, then the cashier edits the cart:** the cart stays locked until the keyed retry resolves (POS-FR-32).
6. **Gateway widget closed after the customer paid on their phone (Razorpay):** the handler may not fire. The order page's settlement check (webhook) records it; the POS shows the order as unpaid until then, and the gateway's own records are the source. The server-side pending attempt (POS-FR-45, Q43) keeps the guard on every device meanwhile.
14. **Manager approves, then the cashier edits the cart:** the token is dropped (POS-FR-70); a new approval is needed if the discount is still over the cap.
15. **Manager PIN approval while offline:** not possible; the approval needs the server. The cashier can lower the discount or queue the order without it.
7. **Two devices charging the same order:** the server caps intents at the balance; the second device's manual payment 400s "already paid", which refetches and shows paid.
8. **Partial payment, then the table is transferred:** POS-FR-48's F8 uses the order id, not the table.
9. **Barcode for an item in a hidden tab:** added if available, regardless of the selected tab.
10. **Offline order for a table that got occupied meanwhile:** replay fails with the server message; the record is `failed` with edit (pick another table) or discard.
11. **Sign-out with a pending gateway guard or queued orders:** a blocking warning lists them; signing out anyway keeps the server state (the guard resumes from the order page on next sign-in by any user who opens the order).
12. **Split row of 0.00 after "Split evenly" on a tiny balance:** rows below the currency minor unit are removed; at least 2 rows must remain or split is disabled.
13. **Customer quick-added, then the order is queued offline:** not possible; quick-add needs a connection (POS-FR-55).

## 10. Changes vs. today

| Today (cite) | Rebuild | Why |
|---|---|---|
| `crypto.randomUUID()` option ids, name lookup (`POS-NEW-ORDER-MF-02`) | Real option ids via one builder (POS-FR-10) | Every modifier order 400s |
| `quote?.total ?? subtotal`, ordering allowed (`POS-NEW-ORDER-MF-03`) | Quote-only totals, place/pay blocked (POS-FR-16..18) | Server-charged total must be shown |
| Session cart restored as saved (`POS-NEW-ORDER-MF-22`) | Re-resolved with visible outcomes (POS-FR-11) | Stale prices 400 |
| Payment key per call; split without key (`POS-NEW-ORDER-MF-01`, `POS-NEW-ORDER-MF-04`) | Key per attempt (POS-FR-36) | Duplicate money; split broken |
| Points deducted before the order exists (`POS-NEW-ORDER-MF-06`) | Redemption inside order creation (POS-FR-26) | Points lost on abandon |
| Gateway Close runs "pay later"; Escape closes while confirming; not persisted (`POS-NEW-ORDER-MF-07`) | Non-dismissable, persisted guard (POS-FR-44, -45) | Double charges |
| Tip, card ref, UTR dropped (`POS-NEW-ORDER-MF-14`) | Sent (POS-FR-38) | Reconciliation |
| Generic failure toasts (`POS-NEW-ORDER-MF-08`) | Code-driven states (§7) | Staff can't act on errors |
| Context leaks into the next order (`POS-NEW-ORDER-MF-09`) | Full reset (POS-FR-15) | Wrong table/discount on next sale |
| STAFF see no gateways/loyalty (`POS-NEW-ORDER-MF-10`) | Masked STAFF reads (BE-28) | Feature parity for cashiers |
| `supportsTable` from business type (`POS-NEW-ORDER-MF-12`) | From `enabledFeatures` (POS-FR-27) | Dine-in unplaceable with `tables` off |
| Dead discount switch | Discount entry + manager path, incl. in-place manager PIN approval (POS-FR-21, -22, -69..72) | SA-04, Q41 |
| Offline replay without key or re-resolve (`POS-NEW-ORDER-MF-05`) | Keyed, re-resolved, reviewable (POS-FR-53..56) | Duplicates, silent re-pricing |
| F3 no-op, F8 dead, F5 clears cart | Working shortcut set (POS-FR-57) | Cashier speed |
| Transactions: page-local totals/search/export (`POS-TRANSACTIONS-MF-01`, `POS-TRANSACTIONS-MF-02`, `POS-TRANSACTIONS-MF-03`, `POS-TRANSACTIONS-MF-04`, `POS-TRANSACTIONS-MF-05`) | Server summary, filters and export (POS-FR-61..65) | Wrong figures |
| Delivery always offered at POS | Offered iff `delivery` enabled (Q48), with the zone fee charged (Q50) | One slug per capability (GAPS-36) |
| Unavailable items dropped from the grid; no stock badge, payment-method mix or period deltas (`POS-NEW-ORDER-SA-09`, `POS-NEW-ORDER-SA-10`, `POS-TRANSACTIONS-SA-06`, `POS-TRANSACTIONS-SA-07`) | Sold-out cards with a MANAGER+ toggle, "Last N left" (BE-DR-01), method mix, prior-period deltas (BE-DR-10) (POS-FR-75..78) | Design references R01, R03 (promoted 2026-10-06) |

## 11. Dependencies and open questions

**Backend dependencies**

| ID | Status | Needed for |
|---|---|---|
| BE-01 Idempotency key on `CreateOrderDto` | queued | POS-FR-32, -53 (**release blocker**) |
| BE-04 Stable modifier option ids | queued | POS-FR-10, -11 (**release blocker**) |
| BE-28 STAFF masked reads (gateways + public keys, loyalty settings) | decided, not queued | POS-FR-25, -35 |
| BE-46 Bust `@HttpCacheTTL` on writes | not queued | POS-FR-28 freshness |
| BE-47 Transactions text search | not queued | POS-FR-65 |
| BE-51 Quote endpoint, strict POS contract | done (`391c1fd`) | POS-FR-10..20 |
| BE-52 Gateway settlement, self-report flow | done (`f8599ec`) | POS-FR-43..47 |
| **BE-POS-01** (new) Loyalty redemption bound to the order: redemption field on create, applied in the order transaction, reversed on cancel | not queued | POS-FR-26 (redeem hidden until it lands) |
| **BE-POS-02** (new) Start the table session inside `createOrder` for dine-in | not queued | POS-FR-29 |
| **BE-POS-03** (new) Manager PIN approval: hashed PIN per manager (set/reset), approval endpoint issuing a short-lived single-use token bound to business + manager + discount, attempt limit/lockout, audit row, `managerApprovalToken` accepted by quote/create/`POST /orders/:id/discount`, list of PIN-enabled managers | **decided** (2026-10-06), not queued | POS-FR-22, -69..72; PRD 04 order-page discount |
| **BE-POS-04** (new) `POST /orders/:id/print-kot` for the first KOT print | decided (Q42), not queued | POS-FR-52 |
| **BE-POS-05** (new) Coupon validation (`discount.code`, per-customer limits) on the staff quote and create paths, inside the order tx | decided (Q47), not queued | POS-FR-73 |
| **BE-POS-06** (new) Pending gateway attempt stored per order, auto-cleared on settlement or definitive failure, MANAGER+ audited manual clear | **done** (`fix/orders-money-followups`): created by our create-intent / create-order, armed by confirm / verify, 409 `GATEWAY_ATTEMPT_PENDING` on other payments; the POS payment panel and the order page read it. The web never starts a gateway charge itself yet (POS-FR-43 is unbuilt), so there is no device copy. | POS-FR-45; PRD 04 |
| **BE-POS-07** (new) Per-order receipt listing every payment | decided (Q49), not queued | POS-FR-49 |
| **BE-POS-08** (new) Migrate `milkTypes` into a regular modifier group and drop the field | decided (Q45), not queued | §3 |
| BE-24 Zone fee and delivery location (lat/lng) on the **staff** quote/create, MANAGER+ fee override | decided (Q50), queued | POS-FR-30 |
| Q30 role check on `GET /payments` (MANAGER+ and ACCOUNTANT; PRD 13 **BE-new-FIN-03**), plus a STAFF `scope=own_shift` (server-forced window and recorder, masked customer fields; needs the recording user on each payment) | decided, not queued | POS-FR-61, POS-FR-74 |
| **BE-DR-01** Menu read exposes a remaining-stock count for items linked to inventory | queued (FIX-LOG) | POS-FR-76 |
| **BE-DR-10** Prior-period comparison on `GET /payments/summary` | queued (FIX-LOG) | POS-FR-78 |
| **BE-POS-09** (new) Daily-reset short order number (call number) on create | **done** (`feat/orders-kds-followups`, BE-ORD-11) | POS-FR-83 (until then the last segment of the order number is shown) |
| **BE-POS-10** (new) `icon` (Solar registry name) on each `posLayout` tab | not queued | Category chips and the no-photo tile glyph (until then a default glyph from the tab's name) |
| **BE-POS-11** (new) Bill split by item or by seat | not queued | Split beyond amounts (POS-FR-40 stays by amount) |
| **BE-POS-12** (new) Business settings: "Print KOT on create" and a seated-time warning threshold | not queued | POS-FR-82 (per device until then); table picker warning (60 min device default) |
| BE-46 (above) | not queued | The till marks a table it just seated as occupied itself while `GET /tables` is cached (10 s) |

**Open questions:** none; all resolved (see [OPEN-QUESTIONS.md](OPEN-QUESTIONS.md)).

- Resolved: Q40 → a loyalty redemption is a payment-like credit bound to the order, not a discount; it doesn't count toward the 20 % STAFF cap (POS-FR-26).
- Resolved: Q41 → manager PIN approval at the till via a short-lived, single-use, audited server token (decision 2026-10-06; POS-FR-69..72, BE-POS-03).
- Resolved: Q42 → add `print-kot` for the first print; `reprint-kot` stays audited as a reprint (POS-FR-52, BE-POS-04).
- Resolved: Q43 → pending gateway attempts stored server-side per order; cleared automatically on settlement or definitive failure; manual clear MANAGER+ and audited (POS-FR-45, BE-POS-06).
- Resolved: Q44 → offline cash intent stays out of launch; offline orders queue unpaid (§3, POS-FR-54).
- Resolved: Q45 → `milkTypes` migrated into a regular modifier group; the bespoke field is dropped (BE-POS-08, §3).
- Resolved: Q46 → VIEWER doesn't see customer names (masked), consistent with Q30; the transactions list is MANAGER+ and ACCOUNTANT (POS-FR-61).
- Refined 2026-10-06: Q30 → STAFF keep an own-shift transactions view with masked customer data for receipt reprint and lookups (POS-FR-74); the full list stays MANAGER+ and ACCOUNTANT.
- Resolved: Q47 → staff quote/create validate coupon codes with the same rules and per-customer limits as online, inside the order transaction (POS-FR-73, BE-POS-05).
- Resolved: Q48 → the POS delivery order type depends on the `delivery` feature (POS-FR-27).
- Resolved: Q49 → add a per-order receipt listing every payment; keep the per-payment receipt (POS-FR-49, -67, BE-POS-07).
- Resolved: Q50 → POS delivery orders charge the zone fee through the same engine as online (BE-24); MANAGER+ may override (POS-FR-30).
- Resolved: Q66 → the POS tender list comes from `settings.paymentMethods` with one shared value set (`cash`, `card`, `upi`, `digital`) (POS-FR-35).

## 12. Release criteria

- [ ] E2E: cart with an item size, an item add-on and a modifier-group add-on → quote → create → cash → receipt (0 contract 400s).
- [ ] E2E: quote forced to fail → Place and Pay disabled, "Total unavailable" shown.
- [ ] E2E: dropped create response + retry → one order (BE-01). Double-click Place → one request.
- [ ] E2E: cash payment timeout + retry → one payment; split payment succeeds with one key.
- [ ] E2E: Stripe `succeeded`, tab killed, reload → guard shown, confirm resumes, no Pay offered; same for Razorpay.
- [ ] E2E: offline order with a price change → "Needs review" → confirm → one order with the re-priced total shown; two tabs replaying → one order.
- [ ] E2E: STAFF 25 % discount → `DISCOUNT_REQUIRES_MANAGER` choices; MANAGER 25 % succeeds.
- [ ] E2E (BE-POS-03): STAFF 25 % → manager PIN approval → order placed with 25 % and approver shown; wrong PIN, lockout and expired-token paths; replayed token refused; no PIN or token in storage.
- [ ] E2E: POS delivery order charges the zone fee from the map pin; out-of-zone pin blocks Place; MANAGER fee override audited.
- [ ] E2E: redemption selected then cart cleared → balance unchanged (when BE-POS-01 ships).
- [ ] E2E: `tables` disabled → takeaway places; VIEWER → forbidden, no quote calls.
- [ ] E2E (BE-new-FIN-03): STAFF My shift shows only their own payments since clock-in with masked customer names and no phone; reprint works; no summary, export or refund; a STAFF request to `GET /payments` without `scope=own_shift` returns 403; VIEWER gets the forbidden state on `/pos/transactions`.
- [ ] Keyboard-only sale e2e; axe scan with no serious violations; touch-target audit ≥ 44 px.
- [ ] Unit: `buildOrderItems` and re-resolve fixtures; split remainder in minor units for INR (launch currency), plus JPY and EUR fixtures so the code stays currency-generic.
- [ ] Contract round-trip tests for `CreatePaymentRequest` (reference, tip) and `CreateSplitPaymentRequest` (key).
- [ ] Storage audit after a session: no customer PII in IndexedDB, localStorage, sessionStorage or Cache Storage.
- [ ] `money-path-reviewer` sign-off on the client payment and quote paths.
