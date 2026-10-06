# QR table checkout

- **Route:** `/order/:slug/:tableNumber/checkout` · **File:** `frontend/src/routes/(order)/order/[slug]/[tableNumber]/checkout/+page.svelte` (no load)
- **Area:** (order) / QR self-ordering

## Purpose
The diner enters their name and phone, optionally prepays, and places the table order. They are then taken to the tracker.

## Access
- **Who:** anonymous.
- **Redirects and guards:** none. With an empty or missing cart the page still renders, and "Place order" shows "Your cart is empty". There is no redirect back to the menu.

## Inputs
- **Route params:** `slug`, `tableNumber`.
- **Storage read:** `sessionStorage['cart:${slug}:${tableNumber}']` and `sessionStorage['business:${slug}']`, both written by the menu page.

## Data loaded
None. The business comes from sessionStorage. If the page is opened directly (new tab), `businessInfo` is null: prepay is treated as off and the currency as INR.

## Client state
- `cart`, `businessInfo`.
- `customerName`, `customerPhone`, `errorMessage`, `isSubmitting`.
- Derived flags:
  - `requirePrepayment = business.ordering.requirePrepayment`.
  - `hasDodo = business.paymentMethods.dodo`.
- `step: 'identify' | 'payment' | 'confirm'`. The flow depends on the settings:

| Settings | Steps |
|---|---|
| Postpay | identify → confirm → place |
| Prepay + Dodo | identify → confirm → place → redirect to the Dodo checkout |
| Prepay, no Dodo | identify → payment (UPI deep link) → confirm → place |

- `upiDeepLink`, `isLoadingUpi`.
- `cartTotal`: client-side, no tax.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Continue (identify) | Name non-empty, phone passes the regex | If prepay and no Dodo: `POST /public/order/:slug/payment-qr` `{amount: cartTotal, note: "Order for Table N"}` (`#generateCustomerPaymentQr`) | `upiDeepLink = result.upiString` (a `upi://pay?...` link). Goes to the payment step. | `upiDeepLink=null`, and the page says "UPI not configured, pay at counter" |
| Pay with UPI app | deep link present | Opens the `upi://` URL | — | — |
| "I've completed payment" / "Pay at counter instead" | payment step | **None** (no self-report is sent) | Goes to confirm | — |
| Place order | cart not empty | `POST /public/order/:slug/place` `{tableNumber, customerName, customerPhone, items[{menuItemId, name, quantity, basePrice, modifiers?}]}` (`#placeCustomerOrder`), throttled 1/5s, 5/min, 20/h | Removes the cart from sessionStorage. If prepay + Dodo: `POST /public/order/pay/:trackingToken/checkout` `{returnUrl: origin + '/order/track/:token'}`, then `window.location = checkoutUrl`. Otherwise (or if Dodo fails): `goto('/order/track/:trackingToken')` | `errorMessage = err.message` |
| Back | — | — | payment → identify; confirm → payment or identify; identify → menu | — |

## UI states
- A step indicator with 2 or 3 steps.
- An error banner.
- UPI loading, link or not-configured.
- On the confirm step with Dodo, a "you'll be redirected to secure payment" notice. The button reads "Redirecting to payment…" or "Placing Order…".

## Realtime
None.

## Validation rules
- Name is required.
- Phone must match `^\+?[\d\s-]{7,20}$`. It isn't normalised.
- Server side:
  - Per-phone cooldown.
  - Reprice.
  - `selfOrderEnabled`.
  - The QR self-order phone is now encrypted into `Customer` (payments batch, CUS-09, rework in progress).

## Navigation
- **Reached from:** the QR menu.
- **Links / goes to:** the Dodo hosted checkout, `/order/track/:token`, back to the menu.

## Known issues and rebuild notes
- **The UPI prepay step is honour-system.** "I've completed payment" sends nothing, the order is placed unpaid, and the amount is the client cart total, which excludes tax. Two options:
  - Place the order first and generate the QR for the **server** total (CUS-29: anonymous callers can mint a UPI QR for any amount; it should be derived from a tracking token).
  - Or have "I've paid" call `POST /public/order/track/:trackingToken/payment` (self-report). That now creates a **pending** payment that staff confirm or reject (FIX-LOG C3), and the tracker then shows "Awaiting confirmation".
- **If the Dodo checkout fails after placing,** the customer lands on the tracker unpaid with no message. Tell them they can use "Pay Now" there or pay at the counter.
- Show server totals: tax and service charge (FIX-LOG GST decision). The current total under-reports.
- Dodo `returnUrl` isn't validated server-side (CUS-29). Always send a same-origin URL.
- Don't let the place button be pressed twice: it is only disabled while in flight, and the throttle (1/5s) is the only guard.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `ORDER-SLUG-TABLENUMBER-CHECKOUT-MF-01` | P0 | "I've completed payment" sends nothing: the self-report route `POST /public/order/track/:trackingToken/payment` is never called (`createCustomerPayment` is dead), so staff never see a pending report | Place the order first, then "I've paid" calls the self-report route, which creates a pending payment that staff confirm or reject; tracker shows "Awaiting confirmation" | `checkout/+page.svelte`; FIX-LOG C3; `lib/api/customer-order.ts:140` |
| `ORDER-SLUG-TABLENUMBER-CHECKOUT-MF-02` | P0 | UPI QR is generated for the client cart total (no tax) before the order exists | Generate the QR for the server total/balance of the placed order | CUS-29 |
| `ORDER-SLUG-TABLENUMBER-CHECKOUT-MF-03` | P0 | Duplicate orders on retry: no idempotency key; only an in-flight disable and the 1/5s throttle | One idempotency key per checkout attempt, reused on retry | FIX-LOG queued "Idempotent order creation" |
| `ORDER-SLUG-TABLENUMBER-CHECKOUT-MF-04` | P1 | Business info read from sessionStorage; a direct open falls back to INR and prepay off | Load the public business by slug | `checkout/+page.svelte:60` |
| `ORDER-SLUG-TABLENUMBER-CHECKOUT-MF-05` | P1 | Dodo failure after placing lands on the tracker unpaid with no message | Explain and offer Pay Now / pay at counter | this page |
| `ORDER-SLUG-TABLENUMBER-CHECKOUT-MF-06` | P1 | Empty cart still renders the form | Redirect to the menu | this page |
| `ORDER-SLUG-TABLENUMBER-CHECKOUT-MF-07` | P2 | Phone not normalised | E.164 normalisation | CUS-09 |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `ORDER-SLUG-TABLENUMBER-CHECKOUT-SA-01` | P0 | Public quote shown before placing (tax, service charge) | needs backend work | README rebuild requirements |
| `ORDER-SLUG-TABLENUMBER-CHECKOUT-SA-02` | P0 | Idempotency key on `POST /public/order/:slug/place` | needs backend work | FIX-LOG queued |
| `ORDER-SLUG-TABLENUMBER-CHECKOUT-SA-03` | P1 | Order item contract for the QR payload | existing POS contract; QR needs backend work (CUS-17) | `order-item-contract.md` |
