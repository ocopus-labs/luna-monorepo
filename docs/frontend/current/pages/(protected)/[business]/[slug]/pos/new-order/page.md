# POS: New order

- **Route:** `/[business]/[slug]/pos/new-order` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/pos/new-order/+page.svelte` (+ `+page.ts`, `ssr = false`)
- **Area:** Tenant app / POS

> **Snapshot note (2026-10-06):** this doc describes the **committed** app at frontend `b6504fd`. The working tree also has uncommitted, abandoned POS edits (`src/lib/pos/order-payload.ts`, this page, `OrderTotals`/`OrderSummary`, `types/pos.ts`); they are not the app and are ignored here. Line numbers are from `git show b6504fd:<path>`. The rebuild requirement is the contract in [order-item-contract.md](../../../../../../../prd/_inputs/order-item-contract.md).

## Purpose
This is the counter-staff order entry screen. Staff build a cart from the menu, attach a customer and table, place the order, take payment (cash, card, UPI, other, split, Stripe or Razorpay) and print or send the receipt.

## Access
- **Who:** a staff session that is a member of the business.
  - Backend: `POST /orders` and `POST /orders/quote` allow `SUPER_ADMIN, FRANCHISE_OWNER, RESTAURANT_OWNER, MANAGER, STAFF`. **VIEWER cannot quote or create.**
  - The UI has no role check on the page. Sidebar "POS" has no `allowedRoles`. A VIEWER can open the page, gets a quote error toast on every cart change, and gets "Failed to create order" on submit.
- **Role checks inside the page (UI vs backend):**

| Capability | UI check | Backend |
|---|---|---|
| "Manage tabs" button and dialog | `userRole ∈ {owner, restaurant_owner, manager}` | `PUT /menu/pos-layout`: SUPER_ADMIN, FRANCHISE_OWNER, RESTAURANT_OWNER, MANAGER |
| Loyalty panel | Shown only if `getLoyaltySettings` succeeds and `enabled` | `GET /loyalty/settings` is **MANAGER+** and feature `loyalty`. STAFF get a swallowed 403, so **loyalty is invisible to STAFF.** |
| Stripe and Razorpay methods | Shown only if `GET /payment-credentials` returns an enabled credential | `GET /payment-credentials` is **MANAGER+**. STAFF get a 403, the toast "Failed to load payment gateway credentials" on every dialog open, and **no gateway methods.** |
| Stripe intent and confirm, Razorpay create-order and verify | none | SUPER_ADMIN, FRANCHISE_OWNER, RESTAURANT_OWNER, MANAGER, STAFF (`stripe.controller.ts:45,99`, `razorpay.controller.ts:54,117`) |
| Discount > 20% | none | Below MANAGER → 403 `DISCOUNT_REQUIRES_MANAGER` (`order.service.ts:610`, `STAFF_MAX_DISCOUNT_PERCENT = 20`) |

- **Feature gates:**
  - The route itself is not in `ROUTE_FEATURE_MAP`, so it is always reachable. See [permissions-and-features](../../../../../../global/permissions-and-features.md).
  - Tables (`tables`) and loyalty (`loyalty`) calls are feature-gated on the backend. A disabled feature surfaces as a swallowed 403.
- **Redirects and guards:**
  - The parent `[slug]/+layout.server.ts` redirects to `/dashboard?error=business-unavailable` if the business context fails to load.
  - There are no page-level redirects.

## Inputs
- **Route params:** `business` (business type), `slug`.
- **Query params:**

| Name | Meaning | Default |
|---|---|---|
| `table` | Table id to preselect. Sets `orderType = dine_in` if the id is in the loaded tables. Applied only while no table is selected. | none |
| `tour` | `true` starts the driver.js onboarding tour (once per business). The param is removed with `history.replaceState`. | none |

- **Parent layout data used:**
  - `business` (`id`, `type`, `settings.currency` → region/i18n), `userRole`. See [business-context](../../../../../../global/business-context.md).
  - The mobile layout uses the app shell sidebar (`useSidebar().setOpenMobile`). The bottom nav is hidden on this route. See [app-shell](../../../../../../global/app-shell.md).

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load | `GET /business/:businessId/menu` (`lib/api/menu.ts#getMenu` via `lib/stores/pos-cache.ts#getCachedMenu`) | Categories, items, groups, `posLayout`, `menuVersion` | Three cache layers: in-memory store (5 min TTL, keyed by businessId), then the 30s client GET cache, then IndexedDB fallback (`menu-cache`) on network failure. Any failure returns an empty menu with no error state. `depends('app:menu')`. |
| load (if the business *type* config lists `tables`) | `GET /business/:businessId/tables` (`table.ts#getTables` via `pos-cache#getCachedTables`) | Table picker | Cached 5 min in memory, plus the 30s client cache, plus the server `@HttpCacheTTL(10)`. Feature `tables`. Failure → `[]`. No IndexedDB fallback is used here, although `offline-store` has a `tables-cache`. |
| mount | `GET /business/:businessId/menu/favorites` (`menu.ts#getFavorites`) | Favorite item ids | Failure ignored. Goes through the 30s cache. |
| mount (effect) | `GET /business/:businessId/loyalty/settings` (`loyalty.ts#getLoyaltySettings`) | Is loyalty enabled; `minimumRedemption`; `redemptionRate` | MANAGER+ and feature `loyalty`. Failure ignored. |
| customer selected, loyalty enabled | `GET /business/:businessId/loyalty/customers/:customerId` (`loyalty.ts#getLoyaltyAccount`) | Points and tier | Failure → no loyalty panel. |
| every cart, discount, order-type or customer change (300 ms debounce) | `POST /business/:businessId/orders/quote` (`order.ts#quoteOrder`) | Server pricing: `taxAmount`, `taxRate`, `serviceCharge`, `discountAmount`, `total` | Body `{orderType, customerId, items, discount}`, with no `tableId`. Items built by the page's `buildItemsPayload` (`+page.svelte:679`), which mints `crypto.randomUUID()` option ids, so any quote with priced modifiers 400s. A sequence counter drops stale responses. Errors toast once per distinct message. Writes nothing. Throttle 20/1s, 150/10s (`order.controller.ts:98`). |
| payment dialog open | `GET /business/:businessId/payment-credentials` (`payment-credentials.ts#getPaymentCredentials`) | Which gateways are enabled, public keys | MANAGER+ (see Access). |
| restore (mount) | none | `sessionStorage pos-cart-<businessId>` | Restored **as saved** (`orderItems = parsed`, `+page.svelte:176`): not re-resolved against the menu, so removed items and stale prices go straight into quote/create. |

The processing of the menu in load:
- Keeps only `isActive` categories (sorted by `sortOrder`) and `isAvailable` items (sorted).
- Computes `requiresKitchen` as item value, else category value, else `true`.
- Maps modifiers into `sizes`, `spiceLevels`, `preparation`, `addOns` and `removals`. **`milkTypes` is dropped**, and so are `isCombo` and `comboComponents`.

## Client state
- **Cart:** `orderItems: ExtendedOrderItem[]`. Each line has this shape:

| Field | Meaning |
|---|---|
| `id` | Random UUID. Each add creates a new line; identical items are **not merged**. |
| `menuItemId` | Menu item id |
| `name`, `image` | From the menu item |
| `basePrice` | Base price of the item |
| `price` | Unit price = base + size + spice + add-ons |
| `quantity` | ≥ 1 |
| `modifiers` | `{size, spiceLevel, preparation[], addOns[], removals[], specialInstructions}`, chosen options by **name** (display) |
| `_modifierPrices` | `{sizePrice?, spiceLevelPrice?, addOnPrices?{name: price}}`, looked up **by name** in the item's own `sizes/spiceLevels/addOns` at add time (`confirmAddToOrder`, `+page.svelte:487`). No option ids are kept; `menu.modifierGroups[].options[]` are never searched. |

- **Quantity rules:**
  - The cart `±` buttons clamp at a minimum of 1. Removing a line is a separate action, with a 5 s "Undo" toast.
  - The customization dialog quantity also has a minimum of 1.
  - There is no maximum. The server requires `quantity ≥ 1`.
- **Order context:**
  - `orderType: 'dine_in' | 'takeaway' | 'delivery'` (default `dine_in`). The UI labels are mapped.
  - `selectedTable: Table | null`
  - `selectedCustomer: Customer | null`
- **Discount:** `showDiscount`, `discountType: 'percentage' | 'fixed'`, `discountValue`. The payload sends `{type, value}` only when `showDiscount && value > 0`.
- **Loyalty:** `loyaltySettings`, `customerLoyalty`, `loyaltyDiscount`, plus the redeem dialog state.
- **Pricing:**
  - `subtotal = Σ price × quantity` is computed on the client and used for display only.
  - `quote` holds the server pricing; `isQuoting` shows an "Updating…" indicator on the total.
  - `taxes`, `taxRate`, `serviceCharge` and `discount` come from `quote`. `totalPayment = quote?.total ?? subtotal` (`+page.svelte:400`): with no quote (failed or in flight) the **untaxed subtotal** is shown as the total.
  - Nothing blocks ordering while the quote is missing or in flight. Offline, orders are queued unpriced.
- **Post-order state:** `currentOrderId`, `currentOrderNumber`, `currentOrderTotal`, `currentBalanceDue`, `currentPaymentId`, `currentPaymentChange`.
- **Menu view:**
  - `selectedTabId` / `selectedTab`
  - `searchQuery` → `debouncedSearchQuery` (300 ms)
  - `favoriteIds`
  - `cartQuantityMap` (menuItemId → quantity, used for card badges)
- **Persistence** (see [client-storage](../../../../../../global/client-storage.md)):

| Key | Store | Content | Lifetime and restore |
|---|---|---|---|
| `pos-cart-<businessId>` | sessionStorage | `orderItems` JSON | Written 500 ms after each change and removed when the cart is empty. Restored once on mount if it is a non-empty array, unchanged (see Data loaded). **Only the lines are saved.** Order type, table, customer and discount are lost on reload. |
| `first-order:<businessId>` | localStorage | `'true'` | Set after the first successful order. Triggers confetti and a toast. |
| `tour-completed:<businessId>` | localStorage | `'true'` | Set when the tour is dismissed |
| IndexedDB `restaurantpro-offline` → `offline-orders` | IndexedDB | Queued `CreateOrderPayload` | See Offline below and [offline](../../../../../../global/offline.md) |
| IndexedDB → `menu-cache` | IndexedDB | Last menu snapshot | Offline fallback for the menu |

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Select tab (All, Favorites, category, group) | — | none | Filters the grid | — |
| Swipe left or right on the grid (≥ 100 px) | touch | none | Moves to the next or previous tab | Broken when a saved `posLayout` exists (ids mismatch) |
| Search | — | none | Filters by name or description after 300 ms, case-insensitive | — |
| Tap an item with no modifiers | item available | none | Adds a line with qty 1 (quick add) | — |
| Tap an item with modifiers | — | none | Opens the customization dialog with the first size and first spice level preselected | — |
| Customization dialog: confirm | — | none | Adds a line at the chosen qty and modifiers. The dialog shows a live price × qty. | — |
| Toggle favorite (card context menu) | — | `POST /menu/favorites` `{menuItemId}` (`menu.ts#addFavorite`) or `DELETE /menu/favorites/:menuItemId` (`menu.ts#removeFavorite`), `+page.svelte:258-273` | Optimistic update | Rolled back silently |
| Scan barcode | dialog open. USB wedge: ≥ 4 chars then Enter within 100 ms per key. Camera: `BarcodeDetector`. 1.5 s duplicate cooldown. | `GET /menu/lookup?barcode=` (`lookupMenuItemByBarcode`) | Adds the item to the cart. If it is not in the loaded POS menu, a raw line is added **without availability or modifier checks**. The dialog closes. | Toast "No menu item found for barcode" |
| Change qty or remove a line | — | none (triggers a re-quote) | Remove shows an Undo toast | — |
| Choose order type | — | none (triggers a re-quote) | The table row appears only for Dine-In when `supportsTable` | — |
| Select table | `supportsTable` | none | Only `status = available` tables can be picked. Tables are grouped by `position.section`. | — |
| Find customer by phone | phone not empty | `GET /customers/search/phone/:phone` (`findCustomerByPhone`) | Shows the match and lets staff select it | Not found → offers quick add |
| Quick-add customer | name not empty | `POST /customers` `{name, phone}` | Created and selected | `userFriendlyError` toast |
| Toggle discount switch | — | none | Sets `showDiscount`. **There is no input for type or value.** Only loyalty redemption sets them (dead UI). | — |
| Redeem loyalty points | customer has points ≥ `minimumRedemption` | `POST /loyalty/customers/:customerId/redeem` `{points}` (`loyalty.ts#redeemLoyaltyPoints`, `+page.svelte:639`) | Points are deducted **immediately**. The result sets a fixed discount = `discountAmount` and updates the local balance. | Toast with the message. Client checks: below minimum, or more than the balance. |
| Place order (button or F10) | cart not empty. Dine-in with `supportsTable` needs a table, otherwise the table picker opens. | none | Opens "Confirm Order" with item count and `totalPayment` (the subtotal if no quote) | — |
| Confirm order (online) | `!isSubmitting` (double-submit guard) | `POST /business/:businessId/orders` (`order.ts#createOrder`). Body: `orderType`, `customerId`, `tableId` and `tableNumber` (dine-in), `customerInfo{name,phone,email}`, `items`, `discount`. **No idempotency key** (the backend has none for create). | Toast with the order number. Starts the table session (below). Opens the Payment dialog with `pricing.total` and `balanceDue` from the response. | Generic toast "Failed to create order". **The server's 400 message (unknown option, price mismatch) and error codes are not surfaced.** |
| Confirm order (`navigator.onLine === false`) | — | IndexedDB `queueOfflineOrder` (payload built now, with generated option ids) | Toast "saved offline". Clears the cart and customer. **No payment step.** Replay (`offline-sync.ts`) sends the stored payload unchanged: not re-resolved against the menu, no key. | — |
| Auto-start the table session (dine-in) | the order was created | `POST /business/:businessId/tables/:tableId/session/start` `{orderId, orderNumber}` (`table.ts#startTableSession`; feature `tables`, STAFF+) | — | `console.warn` only. A second, non-atomic request: the order can exist with the table still `available`. |
| Manage tabs (managers) | isManager | `PUT /menu/pos-layout` `{tabs}` | Calls `clearApiCache('/menu')`, invalidates the pos-cache menu and `invalidate('app:menu')` | Toast |
| Start tour | `?tour=true` and not completed | none | Steps: table selector (if tables), menu grid, send order | — |

### Payment dialog (`lib/components/pos/PaymentDialog.svelte`)
- **Reset on open, or whenever `balanceDue` changes:**
  - mode becomes single and method becomes cash
  - amount = cashReceived = balanceDue
  - the split defaults to two entries: cash ⌊½⌋ and card for the rest
- **Methods:** `cash`, `card`, `upi`, plus `stripe` if an enabled Stripe credential has a `publishableKey`, plus `razorpay` if an enabled credential has a `keyId`, plus `other`.
- **Data:** `GET /payment-credentials` once per open (MANAGER+, see Access).

| Flow | Behaviour | Call |
|---|---|---|
| Cash | The cash-received input has quick buttons: Exact, and ceil-to-100 plus 0/100/200/500. Change = received − amount. Valid when received ≥ amount. | `POST /business/:businessId/payments` (`createPayment`) `{orderId, amount, method:'cash', cashReceived = amount + change, idempotencyKey}`. Throttled to 1 per 2 s and 5 per 10 s. Roles: STAFF+. |
| Card | **Transaction reference is required**, otherwise an inline error. **The reference is never sent to the API**, and neither is the UPI UTR. | same, `method:'card'` |
| UPI | Shows a QR, regenerated 500 ms after amount changes. If none is available it shows "Configure in Settings > UPI Payments". UTR is optional. | `POST /business/:businessId/qr/payment` `{amount, transactionNote}` (`generatePaymentQr`), then `createPayment` with `method:'upi'` |
| Other | — | `createPayment` with `method:'other'` |
| Partial payment | Amount can be less than balance (0 < amount ≤ balanceDue). After success the dialog stays open with the new balance and an info toast. | — |
| Split | ≥ 2 entries, each with method (cash/card/upi/other) and amount > 0. Cash entries need cash received ≥ amount. The sum must equal balanceDue within 0.01. Has "Split evenly" and add/remove (minimum 2). | `POST /business/:businessId/payments/split` (`payment.ts#createSplitPayment`) `{orderId, payments[{amount, method, cashReceived}]}`. **No idempotency key, but `CreateSplitPaymentDto.idempotencyKey` is required (`payment.dto.ts:129`), so every split payment fails with 400** and a generic toast. Throttled like single payments. |
| Stripe | Lazy-loads Stripe.js and mounts a Card Element | 1. `POST /business/:businessId/payments/stripe/create-intent` `{amount, orderId}` (`stripe.ts#createStripeIntent`). The server caps the amount at the balance and uses the order currency. 2. `stripe.confirmCardPayment`. 3. If `succeeded`: `POST /business/:businessId/payments/stripe/confirm` `{intentId, orderId}` (`stripe.ts#confirmStripePayment`), retried (see below). The webhook `/webhook/stripe/:businessId` also settles server-side. |
| Razorpay | Lazy-loads `checkout.razorpay.com/v1/checkout.js` | 1. `POST /business/:businessId/razorpay/create-order` `{orderId, amount}` (major units; `razorpay.ts#createRazorpayOrder`). 2. The widget opens. 3. The handler calls `POST /business/:businessId/razorpay/verify-payment` `{orderId, razorpay_order_id, razorpay_payment_id, razorpay_signature}` (`razorpay.ts#verifyRazorpayPayment`), retried. Dismissing the widget is not an error; `payment.failed` shows an inline error. |
| Tip | An input exists and is shown in the summary | **Discarded.** The page ignores `tipAmount` and nothing is sent, although `CreatePaymentDto` accepts `tipAmount` and `transactionReference` (≤ 255). |

- **Gateway "don't charge again" guard:**
  - Once the gateway has taken money, the dialog switches to a confirm-only state (`gatewayConfirm`).
  - Backoff is `[0, 1, 2, 4, 8]` s.
  - A definitive 4xx (anything except 408, 425 and 429) → `failed`, with the message.
  - Running out of attempts → `delayed`, with a "Check again" button.
  - Both states show "Don't charge the customer again" and hide the Pay buttons.
  - On success, the page receives `alreadyRecorded: true` and **never records a manual payment.** If `refundRequired` is set, a warning toast shows the excess amount.
- **After a payment** (page handlers):
  - When `remainingBalance ≤ 0`, the receipt dialog opens. For a split payment it opens on the **first** payment id.
  - Otherwise the balance is updated and the dialog stays open.
  - Errors show a generic toast; codes are not handled.
- **Cancel or close the dialog:**
  - Cancel, Escape, the overlay, and "Close" in the gateway state all call `handlePaymentCancel`.
  - It shows the toast "Order … saved. You can pay later from the orders list" and clears the cart, customer and loyalty.
  - It also clears `currentOrderId`, which makes F8 useless.

### Receipt dialog (`ReceiptDialog.svelte`)
| Action | Call |
|---|---|
| Load | `GET /business/:businessId/payments/:paymentId/receipt` (`generateReceipt`) and `GET /payments/:paymentId` (`getPaymentById`). The second resolves orderId and pre-fills email and phone. Then `GET /orders/:orderId/receipt-deliveries` (`getReceiptDeliveries`) for history. |
| Print | `window.print()` |
| Download PDF | html2pdf on the client, 80 mm wide |
| Thermal print | Raw `fetch(${PUBLIC_API_BASE \|\| '/api/v1'}/business/:businessId/orders/:orderId/thermal-receipt, {credentials:'include'})` → ESC/POS bytes. Sent to a WebUSB printer (class 7). Falls back to downloading `receipt-<orderId>.bin`. |
| Send via email or WhatsApp | `POST /orders/:orderId/send-receipt` `{channel, recipient}`, then reload the history. Roles: STAFF+. |
| Close | Clears all order state: cart, customer, loyalty, order and payment ids |

**KOT:** this page does not print a KOT. Kitchen routing happens on the server when the order is created (see the KDS page). `KotPrintView` is not used here.
**Not supported here:** held or parked orders, editing an existing order, coupons (`DiscountDto.code` exists on the backend but is never sent), manual service charge, and delivery address capture.

### Keyboard shortcuts (`lib/utils/keyboard-shortcuts.ts`)
Shortcuts are ignored while focus is in an input, textarea, select or contenteditable element. Matching keys call `preventDefault`.

| Key | Effect |
|---|---|
| F1 | Shortcut help |
| F2 | Focus search (found by its placeholder text) |
| F3 | **No-op**, although it is listed as "Cycle category" |
| F5 | Clear the cart and its storage. No confirm and no undo. It also blocks browser reload. |
| F8 | Open payment if `currentOrderId` is set. Effectively dead (see above). |
| F10 | Place order (opens the confirm) |
| Escape | Closes help, customization, confirm, table picker and redeem. **Not** payment or receipt. |

## UI states
- **Loading:**
  - There is no page skeleton; `load` blocks navigation.
  - "Updating…" shows next to the total while a quote is in flight.
  - The payment dialog shows "Loading payment options…" while credentials load.
- **Empty menu:**
  - Shows "No items found / Try a different search term".
  - **The same state shows when the menu failed to load.** There is no distinct error.
- **Empty cart:** "No items yet". Place Order is disabled. The mobile summary bar is hidden.
- **Quote error:** one toast per distinct message. The untaxed subtotal is shown as the total and Place Order stays enabled.
- **Forbidden:** a 403 on optional calls (loyalty, credentials, tables) silently hides the feature. The credentials 403 shows a toast.
- **Feature disabled:** a disabled `tables` feature makes the tables list empty. Because `supportsTable` comes from the business *type* and not from `enabledFeatures`, **dine-in cannot be placed at all** (no table can be picked). The staff member must switch to takeaway.
- **Offline:**
  - The menu comes from IndexedDB.
  - Submitting queues the order.
  - `OfflineIndicator` in the `[slug]` layout shows the pending count and syncs on `online` (`lib/utils/offline-sync.ts`, which replays `createOrder`).
  - **Quote calls fail offline**, so no total is shown; the order is queued unpriced.
  - The offline branch is chosen only by `navigator.onLine`. A failed request while "online" is not queued.
- **Read-only (VIEWER):** the `ReadOnlyBanner` is shown, but the actions are not disabled.

## Realtime
- **Socket:** `menu:published` → `invalidateMenuCache()` plus `invalidate('app:menu')`, which reloads the menu. It does **not** clear the 30s client GET cache, so the reload can return the stale menu for up to 30 s. See [realtime](../../../../../../global/realtime.md) and [api-client](../../../../../../global/api-client.md).
- **No polling.**
- **Tables:** after an order is placed or a table session starts, `tablesCache` is not invalidated. The table can still show as `available` in the picker for up to 5 min.
- **Refresh after mutation:** favorites `GET` is cached 30 s, so a toggle can be undone on the next load within that window.

## Validation rules
- **Client:**
  - The cart must be non-empty.
  - Dine-in needs a table when `supportsTable`.
  - Payment: 0 < amount ≤ balanceDue; cash received ≥ amount; card reference is required.
  - Split: ≥ 2 entries; Σ = balance within 0.01; each amount > 0; cash received ≥ amount.
  - Loyalty redeem: minimumRedemption ≤ points ≤ balance.
  - Customer: phone is required to search; name is required to quick-add.
- **Order-item contract** (pinned by `order-money.spec.ts`; full text in [order-item-contract.md](../../../../../../../prd/_inputs/order-item-contract.md)):
  - `menuItemId` + `basePrice` = the item's **current** price (mismatch → 400).
  - `modifiers.size` / `spiceLevel` = one option `{id, name, price}`; `addOns` = array of options. `preparation`, `removals` (`string[]`) and `specialInstructions` are not priced.
  - Every option `id` must be a real option of this business's menu: the item's own `sizes/spiceLevels/addOns`, **or any `menu.modifierGroups[].options[]`**; `price` must equal its current price. Never names alone, never generated ids.
  - Errors are readable 400s, e.g. `Unknown size modifier "Large" for "Burger"`, `Price mismatch for size "Large": submitted 0, actual 20`. Show them.
  - Saved carts (session, local, offline queue) must be re-resolved against the current menu before sending.
  - Tax, service charge, discount amount and total come only from the server; `taxRate` / `serviceCharge` request fields are ignored. Quote failure → "total unavailable" and ordering blocked. Charge the created order's `balanceDue`.
- **Server rules the UI must surface:**
  - Quote and create both reprice from the menu (see contract above). A stale cached menu triggers these 400s.
  - Items are limited to 1–200 per quote. Name ≤ 255; `specialInstructions` ≤ 1000; quantity ≥ 1; basePrice ≥ 0.
  - Discount: percentage > 100 → 400; fixed > subtotal → 400; effective % > 20 below MANAGER → 403 `DISCOUNT_REQUIRES_MANAGER`.
  - Payments: `GATEWAY_METHOD_NOT_MANUAL` (400) if razorpay or stripe is sent to `POST /payments`; `idempotencyKey` is required on both `POST /payments` and `/payments/split`; `PAYMENT_NOT_APPLIED` from Razorpay/Stripe settlement (money taken but not applied, e.g. order already paid); `RATE_LIMITED` (throttle 1 per 2 s, 5 per 10 s). (`PAYMENTS_UNAVAILABLE` is raised only by online checkout, not POS.)
  - Access: `FEATURE_DISABLED`, `FEATURE_GRACE_READONLY`.
  - See [errors](../../../../../../global/errors.md).

## Navigation
- **Reached from:**
  - Sidebar POS → New Order.
  - Bottom nav "POS".
  - The dashboard CTA.
  - `tables/layout`, with `?table=<id>` (including after seating a reservation).
  - The onboarding review step, with `?tour=true`.
- **Links / goes to:**
  - Opens the mobile navigation sheet.
  - **Never navigates after submit.** The flow stays on the page: order → payment → receipt → cleared cart.
  - The cancel toast points the user to the Orders list.

## Design references
Visual references (inspiration, not spec): [R03](../../../../../../../design-refs/R03-pos-product-grid-order-panel.png), [R04](../../../../../../../design-refs/R04-floor-plan-table-details.png).
- **Item grid (R03):** the category chips are the existing tabs (All, Favorites, categories, groups, saved `posLayout`), with search over name and description. Each card shows image, name, price and an availability badge driven only by the item's `isAvailable` from `GET …/menu`: "Available" or "Sold out" (`POS-NEW-ORDER-SA-09`). No "Last N items" badge: no menu read returns a remaining count (`POS-NEW-ORDER-SA-10`). Tapping a card quick-adds, or opens the modifier dialog when the item has options.
- **Order panel header (R03):** customer (phone lookup or quick add), order type and table come first. Order types follow `enabledFeatures` (POS-FR-27), not R03's fixed "Dine in"; the table select lists `available` tables from `GET …/tables`, grouped by `position.section`.
- **Cart lines (R03):** "N items" with "Clear all" (undoable), then lines with modifier tags from the chosen options, a quantity stepper (minimum 1) and Edit, which reopens the modifier dialog with the line's option ids so the line stays contract-shaped.
- **Promo row (R03):** opens the coupon or manual-discount flow (`POS-NEW-ORDER-SA-04`, `-SA-07`). A manual discount over the STAFF limit needs a manager PIN (BE-POS-03, POS-FR-69). The row shows the discount the quote applied, never a client-side percentage.
- **Totals (R03):** every figure comes from `POST …/orders/quote`, in `priceOrder` order: subtotal → discount → service charge → per-line GST shown as CGST + SGST (or IGST) → total, in ₹ with `en-IN` grouping. R03's single "Tax (8%)" line is not copied. The primary action is "Place order", disabled until a quote for the current cart has succeeded (`POS-NEW-ORDER-MF-03`).
- **Table pick (R04):** a floor view of the same `GET …/tables` data (section tabs, status legend) can stand in for the plain table list; only `available` tables are selectable.

## Known issues and rebuild notes
- **Totals:**
  - The current page already uses `POST /orders/quote` (FIX-LOG 2026-10-06). Keep it as the only source of totals.
  - The GST order of operations is: subtotal − discount → service charge on the discounted subtotal → tax on (discounted subtotal + service charge).
  - The rebuild must **block "Place order" and payment until a fresh quote has succeeded for the current cart**. Today the page falls back to the untaxed subtotal.
  - `quoteOrder` and `orders/quote` are not in `docs/api-audit/routes.json`, which is an older snapshot. The route exists at `order.controller.ts:98`.
- **Option ids:** `buildItemsPayload` (`+page.svelte:679`) builds `crypto.randomUUID()` ids for every size/spice/add-on, so every quote and order with priced modifiers 400s. Option lookup is by name and ignores `menu.modifierGroups[].options[]`. A restored session cart and the offline queue are sent unresolved.
- **Discount UI is dead:**
  - The switch has no type or value input.
  - The rebuild needs percentage and fixed inputs, client hints for the server limits (≤ 100%, ≤ subtotal, 20% for STAFF), and handling for 403 `DISCOUNT_REQUIRES_MANAGER` (offer a manager override).
- **State leaks between orders:**
  - After payment, cancel or offline save, `showDiscount`, `discountType`, `discountValue`, `orderType` and `selectedTable` are **not reset**.
  - A loyalty discount carries into the next customer's order.
  - The next order defaults to the now-occupied table.
- **Loyalty redemption:**
  - Redemption spends points before any order exists and is not linked to the order.
  - Abandoning the order, cancelling payment, or switching off the discount loses the points.
  - The rebuild should redeem as part of order creation, or reverse the redemption on abandon.
- **Role mismatches:**
  - `GET /loyalty/settings` and `GET /payment-credentials` are MANAGER+. STAFF therefore never see loyalty or gateway methods, and get an error toast in the payment dialog.
  - The rebuild needs a staff-safe "enabled gateways and public keys" endpoint, or a widened role.
- **Idempotency:**
  - `createPayment` makes a **new** `idempotencyKey` per call, so a user retry after a timeout is not protected.
  - `createSplitPayment` sends no key at all, and the backend now requires one, so **split payment is broken (400)**.
  - Offline sync replays `createOrder` with no key, so a crash between create and remove duplicates the order.
  - The rebuild should keep one key per payment attempt and per queued order.
- **Gateway flow:**
  - The backoff and "don't charge again" logic is correct and matches the README rebuild requirement.
  - "Close" in the `delayed` state runs the generic cancel. That clears the cart and shows the "pay later" toast, which is misleading.
  - Closing during `confirming` through Escape or the overlay is possible, because only the button is disabled.
  - Persist the pending gateway confirmation (intent or Razorpay ids) so a reload can resume it (compare FIX-LOG C2 "Checkout persists the Razorpay response").
- **Data the dialog collects but never sends:** the tip, the card transaction reference and the UPI UTR. `CreatePaymentDto` and the split item DTO already accept `transactionReference` (≤ 255) and `CreatePaymentDto` accepts `tipAmount`; send them.
- **Error handling:** create and payment failures show generic toasts. Handle: `PAYMENT_NOT_APPLIED`, `GATEWAY_METHOD_NOT_MANUAL`, `RATE_LIMITED`, `FEATURE_DISABLED`, `FEATURE_GRACE_READONLY`, `DISCOUNT_REQUIRES_MANAGER`, `BUSINESS_SUSPENDED`, plus the readable 400s of the item contract.
- **Table session:** started by a second client request after create; failure is only logged. Should be part of order creation on the server.
- **Self-reported payments:** the confirm/reject flow (`POST /payments/self-reports/:paymentId/{confirm,reject}`, body `expectedUpdatedAt`, STAFF+, throttled 1 per 2 s) belongs on the order page, not here. If a POS order shows a pending self-report, link to it.
- **Caching:**
  - The `menu:published` handler must also clear the client GET cache, as Manage Tabs does. See [09-frontend-contract §4](../../../../../../../../api-audit/09-frontend-contract.md).
  - The tables list goes through three caches (5 min in memory, 30 s client, 10 s server `@HttpCacheTTL`), so occupancy is stale.
- **Thermal receipt:** the URL is built from `PUBLIC_API_BASE` (correct; it is cited as the model fix for FE-04). The fallback `'/api/v1'` only works same-origin.
- **Dead or broken code:**
  - F3 does nothing.
  - F8 is unreachable.
  - Swipe tab ids don't match saved-layout tab ids.
  - `milkTypes`, `isCombo`, `comboComponents` and `requiresKitchen` are dropped before reaching the cards, so the "Instant" and combo badges never render.
  - `loyaltyDiscount` is written but never read.
  - The `itemCounts` and `filteredMenuItems` deriveds are functions inside `$derived`, so they don't memoise.
- **Other issues:**
  - The barcode fallback adds items that are not in the available POS menu (unavailable items) without checking modifiers.
  - `supportsTable` should come from `enabledFeatures.includes('tables')`, not from the business-type config.
  - Cart lines are never merged. Consider merging identical lines.
  - Persist the order type, table and customer along with the cart.
  - VIEWER should get a read-only POS, or no POS entry at all.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `POS-NEW-ORDER-MF-01` | P0 | Split payment sends no `idempotencyKey`; the DTO requires it, so every split payment 400s behind a generic toast. | Send one key per split attempt; reuse it on retry. | `+page.svelte:920`, `lib/api/payment.ts:175`, `payment.dto.ts:129` |
| `POS-NEW-ORDER-MF-02` | P0 | `buildItemsPayload` sends `crypto.randomUUID()` modifier ids and looks options up by name in the item's own lists only (not `menu.modifierGroups[].options[]`), so every quote and order with priced modifiers 400s. | Follow [order-item-contract.md](../../../../../../../prd/_inputs/order-item-contract.md): real option ids from the item **or** any modifier group, current prices, never names alone. | `+page.svelte:487,679`; order-item contract |
| `POS-NEW-ORDER-MF-03` | P0 | `totalPayment = quote?.total ?? subtotal`: the untaxed subtotal is shown, and ordering allowed, when the quote fails or is in flight. | Totals only from `POST /orders/quote` (debounced, stale responses dropped). Quote failure → "total unavailable" and Place order/payment blocked. Charge the created order's `balanceDue`. | `+page.svelte:400`; FIX-LOG 2026-10-06 |
| `POS-NEW-ORDER-MF-04` | P0 | `createPayment` makes a fresh `idempotencyKey` on every call, so a user retry after a timeout can record the payment twice. | One key per payment attempt, kept until a definitive result. | `lib/api/payment.ts:170` |
| `POS-NEW-ORDER-MF-05` | P0 | Offline replay re-sends the stored payload with no key and without re-resolving it against the menu: a crash between create and remove duplicates the order; stale ids or prices 400. | Key per queued order; re-resolve the cart against the current menu (and re-quote) before replay; surface per-order failures. | `lib/utils/offline-sync.ts:24`; order-item contract "Saved carts" |
| `POS-NEW-ORDER-MF-06` | P0 | Loyalty points are redeemed (deducted) before an order exists and aren't linked to it; abandoning, cancelling payment or switching off the discount loses the points. | Redeem as part of order creation, or reverse on abandon. | `+page.svelte:622-660` (`handleRedeemPoints`) |
| `POS-NEW-ORDER-MF-07` | P0 | Gateway "Close" in the `delayed` state runs the generic cancel (clears cart, "pay later" toast); Escape/overlay can close during `confirming`; the pending gateway confirmation isn't persisted across reload. | Keep the "don't charge again" state until resolved; non-dismissable while confirming; persist intent / Razorpay ids and resume verify with backoff after reload. | `PaymentDialog.svelte:341-460`; README "Gateway payment results"; FIX-LOG C2 |
| `POS-NEW-ORDER-MF-08` | P1 | Create and payment failures show "Failed to create order / process payment"; the contract's readable 400s (unknown option, price mismatch) and codes are hidden. | Show the server message for 400s; handle `DISCOUNT_REQUIRES_MANAGER`, `GATEWAY_METHOD_NOT_MANUAL`, `PAYMENT_NOT_APPLIED`, `RATE_LIMITED`, `FEATURE_DISABLED`, `FEATURE_GRACE_READONLY`, `BUSINESS_SUSPENDED`. | `+page.svelte:814,905,943` |
| `POS-NEW-ORDER-MF-09` | P1 | Discount, discount type, order type, selected table and loyalty discount aren't reset after payment, cancel or offline save; the next order inherits them (and the now-occupied table). | Reset all order context after each order. | `+page.svelte` `handlePaymentCancel`, receipt close |
| `POS-NEW-ORDER-MF-10` | P1 | STAFF get 403 on `GET /payment-credentials` and `GET /loyalty/settings` (MANAGER+): no gateway methods, no loyalty, and an error toast on every payment-dialog open. | Staff see enabled gateways and loyalty (SA-02/03); no toast for an expected 403. | `payment-credentials.controller.ts:38`; `PaymentDialog.svelte:249` |
| `POS-NEW-ORDER-MF-11` | P1 | VIEWER can open the page; quote 403s on every cart change and create 403s. | No POS entry (or a read-only view) for VIEWER. | Access section |
| `POS-NEW-ORDER-MF-12` | P1 | `supportsTable` comes from the business-type config; with feature `tables` disabled the table list is empty and dine-in can't be placed. | Derive from `enabledFeatures.includes('tables')`. | `+page.ts` |
| `POS-NEW-ORDER-MF-13` | P1 | The table session is started by a second client call after create; failure only `console.warn`s, leaving the table `available`. | Start the session atomically in order creation (needs backend), or surface the failure. | `+page.svelte:795` |
| `POS-NEW-ORDER-MF-14` | P1 | Tip, card transaction reference and UPI UTR are collected but never sent, although the DTOs accept `tipAmount` / `transactionReference`. | Send them. | `PaymentDialog.svelte:543-552`; `payment.dto.ts:87-95` |
| `POS-NEW-ORDER-MF-15` | P1 | `menu:published` reloads through the 30 s GET cache (stale menu, then contract 400s); tables pass through 3 caches (5 min, 30 s, 10 s), so occupancy is stale. | Bypass the shared GET cache on realtime refresh; invalidate tables after create / session start. | Realtime section; 09-frontend-contract §4 |
| `POS-NEW-ORDER-MF-16` | P1 | Barcode fallback adds an item that isn't in the loaded POS menu (unavailable) with no modifier check. | Only add available items; open the modifier dialog when required. | `+page.svelte:296` |
| `POS-NEW-ORDER-MF-17` | P2 | Split-paid orders open the receipt on the first payment only. | Receipt per order (all payments). | `+page.svelte:929` |
| `POS-NEW-ORDER-MF-18` | P2 | Dead code: F3 no-op, F8 unreachable, swipe ids mismatch saved tabs, `milkTypes`/`isCombo`/`comboComponents`/`requiresKitchen` dropped, `loyaltyDiscount` unused, non-memoised deriveds. | Remove or implement. | Known issues "Dead or broken code" |
| `POS-NEW-ORDER-MF-19` | P2 | Identical lines never merge; order type, table and customer aren't persisted with the cart. | Merge identical lines; persist the full order context. | Known issues "Other issues" |
| `POS-NEW-ORDER-MF-20` | P2 | Favorite toggles can be undone by the 30 s cached `GET /menu/favorites`. | Update from the mutation response. | Realtime section |
| `POS-NEW-ORDER-MF-21` | P2 | The thermal receipt fallback `'/api/v1'` works same-origin only. | Build from the API base. | `ReceiptDialog.svelte`; FE-04 |
| `POS-NEW-ORDER-MF-22` | P1 | The sessionStorage cart is restored as saved (`orderItems = parsed`), not re-resolved: removed items, changed prices and old option data go straight into quote/create and 400. | Re-resolve restored carts against the current menu (drop missing lines with a notice, re-take prices and option ids), then re-quote. | `+page.svelte:172-180`; order-item contract "Saved carts" |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `POS-NEW-ORDER-SA-01` | P0 | Idempotent order creation (key per cart / queued order) so retries and offline replay can't duplicate orders. | Needs backend work (no key on `CreateOrderDto`) | MF-05 |
| `POS-NEW-ORDER-SA-02` | P1 | Staff-safe "enabled gateways + public keys" read for the payment dialog. | Needs backend work (or widen `GET /payment-credentials` with masked output) | MF-10 |
| `POS-NEW-ORDER-SA-03` | P1 | Staff-safe loyalty settings read (enabled, `minimumRedemption`, `redemptionRate`). | Needs backend work (or widen `GET /loyalty/settings`) | MF-10 |
| `POS-NEW-ORDER-SA-04` | P1 | Manual discount entry (percentage / fixed) with hints (≤ 100 %, ≤ subtotal, 20 % for STAFF) and a manager-override path on `DISCOUNT_REQUIRES_MANAGER`. Today the switch has no inputs. | Existing (`discount` on quote/create; `order.service.ts:606`) | Known issues "Discount UI is dead" |
| `POS-NEW-ORDER-SA-05` | P1 | Customer address capture for `orderType = delivery`. | Existing (`customerInfo.address`, `order.dto.ts:56`) | "Not supported here" |
| `POS-NEW-ORDER-SA-06` | P2 | Order priority (`low/normal/high/urgent`) and estimated minutes at the till; the KDS already sorts by priority. | Existing (`CreateOrderDto.priority`, `estimatedMinutes`) | `order.dto.ts:220-227` |
| `POS-NEW-ORDER-SA-07` | P2 | Coupon code at the till. | Existing DTO field (`DiscountDto.code`); confirm the POS path validates coupons | "Not supported here" |
| `POS-NEW-ORDER-SA-08` | P2 | A link to the order page when a POS order has a pending self-reported payment (confirm/reject lives there). | Existing (`POST …/payments/self-reports/:paymentId/{confirm,reject}`) | README "Rebuild requirements" |
| `POS-NEW-ORDER-SA-09` | P2 | Show unavailable items as disabled "Sold out" cards instead of dropping them in load, so staff can tell a customer an item is off; MANAGER+ can toggle availability from the card's menu. | Existing (`isAvailable` on items in `GET …/menu`; `POST …/menu/items/:itemId/toggle-availability`, MANAGER+) | design-refs R03 |
| `POS-NEW-ORDER-SA-10` | P2 | "Last N left" badge for items whose stock runs low. | Needs backend work: no menu read exposes a remaining count; it would be computed from the item's `ingredients[].inventoryItemId` / `quantityUsed` against `InventoryItem.currentStock` | design-refs R03 |
