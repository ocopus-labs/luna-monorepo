# PRD 06 — Online ordering, QR table ordering and customer accounts

- **Status:** Draft · **Owner:** product · **Last updated:** 2026-10-06
- **Scope:** parity with the current app plus every audit fix and launch decision. Planned features that don't exist yet are out of scope (see GAPS.md "Out of scope", including its 2026-10-06 update).
- **Builds on:** [00-foundations.md](00-foundations.md) for personas, roles, tenancy, errors, data-fetching, design system and shared packages. Don't restate those here; reference them by section. This PRD leans on **§5** (routing & access: the anonymous allowlist, staff vs customer sessions, `safeReturnTo`), **§7** (errors: typed `ApiError`, the code map), **§8** (money paths & idempotency: quote-only totals, the gateway state machine, attempt keys), **§10** (offline) and **§11** (storage & logout hygiene).

## 1. Problem and goals

End customers order from the storefront (`/order-online/:slug`, takeaway and delivery) or from a table QR code (`/order/:slug/:tableNumber`), pay, follow the order, and manage a cross-business customer account. Today the totals shown aren't what the server charges, retries create duplicate orders, closed stores and out-of-zone addresses still take orders, phone sign-in can't be reached, a customer 401 lands on the staff login, and the QR "I've paid" step sends nothing.

| # | Goal (measurable at launch) |
|---|---|
| G1 | No checkout attempt ever creates more than one order. A retried request after a timeout gives one order row (e2e). |
| G2 | Every total a customer sees comes from a server quote and equals the amount charged, including tax, service charge, discount and delivery fee. Zero client tax maths. |
| G3 | No customer is asked to pay again after money has left their account (Razorpay, Stripe, Dodo, self-report). |
| G4 | A closed store, an out-of-zone address or a disabled channel blocks checkout before payment, with a reason. |
| G5 | A customer is never sent to the staff `/login`. No end-customer PII is left in client storage or SW caches after sign-out. |

## 2. Personas and roles

| Persona | Session | Where |
|---|---|---|
| Guest shopper | none | storefront, checkout when `onlineOrdering.authEnabled=false` |
| Signed-in customer | customer Better Auth (`customer.session_token`), never staff (00-foundations §5) | storefront, checkout, account |
| Diner at a table | none | QR menu, QR checkout, tracker |
| Order holder | tracking token (uuid v4) only | `/order/track/:trackingToken` |

| Capability | Guest | Signed-in customer | Backend gate (cited) |
|---|---|---|---|
| Browse menu, config, item reviews | yes | yes | ANON, 5/2s · 30/min ([storefront](../current/pages/order-online/[slug]/page.md)); `onlineOrdering.enabled`; suspended business refused (M4) |
| Online checkout, create payment | only if `authEnabled=false` | yes, via Google sign-in (`requirePhoneVerification` is out of launch scope: decision 2026-10-06, SMS deferred) | `CheckoutAuthGuard` + `@AllowAnonymous` (C4); 1/5s · 5/min · 20/h; 403 `PHONE_VERIFICATION_REQUIRED` ([checkout](../current/pages/order-online/[slug]/checkout/page.md)) |
| Razorpay verify | yes | yes | ANON; idempotent on `razorpay:<payment_id>`, bound by `notes.orderId` (C2) |
| QR menu and place | yes | n/a | ANON, `selfOrderEnabled` (+ `qr-ordering`, CUS-34); place 1/5s · 5/min · 20/h ([QR menu](../current/pages/(order)/order/[slug]/[tableNumber]/page.md)) |
| Track, Pay Now (Dodo), self-report, feedback | token holder | token holder | ANON; track 3/2s · 60/min; pay 2/5s · 10/min; feedback 1/5s · 3/min ([tracker](../current/pages/(order)/order/track/[trackingToken]/page.md)) |
| Account: profile, addresses, orders, reorder, loyalty, sessions, export, delete | no | yes | `CustomerAuthGuard` + `@AllowAnonymous` ([account](../current/pages/order-online/[slug]/account/page.md)) |
| Submit item review | no | yes, own completed order | `CustomerAuthGuard`, 3/2s · 15/min, upsert per item (F7) |

## 3. Scope

- **In:**
  - [`/order-online/:slug`](../current/pages/order-online/[slug]/page.md): menu, order type, cart, store hours, item reviews, sign-in.
  - [`/order-online/:slug/checkout`](../current/pages/order-online/[slug]/checkout/page.md): Google sign-in gate or guest, details, map-pin address and zone, quote, coupon, Stripe, Razorpay, Dodo, cash, success.
  - [`/order-online/:slug/account`](../current/pages/order-online/[slug]/account/page.md): profile, addresses with a map pin, order history, reorder, reviews, loyalty, sessions, export, delete, cancel deletion.
  - [`/order/:slug/:tableNumber`](../current/pages/(order)/order/[slug]/[tableNumber]/page.md) and [`…/checkout`](../current/pages/(order)/order/[slug]/[tableNumber]/checkout/page.md): QR menu, cart, place, prepay (Dodo, UPI with self-report).
  - [`/order/track/:trackingToken`](../current/pages/(order)/order/track/[trackingToken]/page.md): status, payment state, Pay Now, self-report, feedback (shared by QR and online orders).
- **Out / non-goals:**
  - Scheduling an order for later; customer-side loyalty redemption at checkout; cancelling an order that is paid or already accepted (cancel of an unpaid order and its auto-expiry are in scope, Q3); anonymous realtime for the tracker (GAPS §5, it polls); translations.
  - **Customer phone-OTP sign-in, phone sign-up, binding a phone to a Google account, and the `requirePhoneVerification` gate** (CUS-06/07/08, BE-23): out of launch scope (FIX-LOG decision 2026-10-06, SMS deferred). Customers sign in with Google or check out as guests. ONL-FR-18, -19 and -21 are deferred.
  - **SMS as a marketing-consent channel and SMS STOP handling** (decision 2026-10-06, SMS deferred; Q8). Consent is offered for email only.
  - **Non-Indian addresses, currencies and locales** (decision 2026-10-06, India-only launch): addresses are Indian with a 6-digit pincode, amounts in INR formatted `en-IN`, default timezone Asia/Kolkata. Hidden at launch; the code stays generic.
  - Pincode-based delivery zones (Q1: the delivery location is a map pin).
  - Card as a self-report method (Q5: cards always go through a gateway).
  - Staff-side approval, self-report confirm/reject, refunds: the orders PRD. Delivery tracker and waitlist tracker: [19-public-site-tracking.md](19-public-site-tracking.md). Staff online-ordering, zones and payment settings: the settings PRD.

## 4. User stories

- `ONL-US-01`: As a shopper, I want to see the real total (tax, service charge, delivery fee) before I pay, so that I'm not surprised.
- `ONL-US-02`: As a shopper, I want to know the store is closed or doesn't deliver to me before I fill in the form.
- `ONL-US-03`: As a shopper whose network dropped while paying, I want the page to recover my order and tell me not to pay again.
- `ONL-US-04`: As a customer, I want to sign in with Google or check out as a guest, and stay in the storefront when my session expires.
- `ONL-US-05`: As a diner, I want to tell the restaurant I've paid by UPI and see that they're confirming it.
- `ONL-US-06`: As a customer, I want to reorder a past order with the same options.
- `ONL-US-07`: As a customer, I want to download my data or delete my account, and change my mind within 30 days.
- `ONL-US-08`: As a customer, I want to see my points at each business and the devices signed in to my account.
- `ONL-US-09`: As a shopper ordering delivery, I want to drop a pin for my address, so that I know up front whether the restaurant delivers to me and the driver finds me.
- `ONL-US-10`: As a customer who changed my mind before paying, I want to cancel my unpaid order, so that the restaurant doesn't prepare it.

## 5. Functional requirements

### 5.1 Storefront, menu and cart

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `ONL-FR-01` | Storefront load states | 404 → "Business not found"; 400 (ordering disabled) → "Online ordering isn't available"; suspended business → "not taking orders"; network/5xx → retry screen. Never a blank menu for an error. | storefront Access; M4; GAPS-13 |
| `ONL-FR-02` | One menu/cart/modifier module shared by storefront and QR, with two persistence adapters | Online: `localStorage` per slug (survives the Google OAuth round trip). QR: `sessionStorage` per slug + table (lost when the tab closes; documented in UI help). One component test suite runs against both adapters. | `ORDER-SLUG-TABLENUMBER-SA-03` |
| `ONL-FR-03` | Cart lines hold only order-item-contract fields | Line = `menuItemId`, current `basePrice`, option objects `{id,name,price}` copied from the menu (size, spiceLevel, addOns), `removals`, `preparation`, `specialInstructions`, qty. No generated option ids. Any `unitPrice` is display-only. Payload snapshot test against [order-item-contract.md](_inputs/order-item-contract.md). | GAPS-25; `ORDER-ONLINE-SLUG-SA-01`; `ORDER-SLUG-TABLENUMBER-MF-02`, `-SA-01`; `ORDER-ONLINE-SLUG-CHECKOUT-SA-04`; `ORDER-SLUG-TABLENUMBER-CHECKOUT-SA-03`; `GLOBAL-CLIENT-STORAGE-SA-01`; BE-03, BE-04 |
| `ONL-FR-04` | Saved and restored carts are re-resolved against the current menu | On load and before each quote/place: a line whose item or option id is gone, repriced or unavailable is flagged per line ("removed", "price changed to X"); the customer must acknowledge before placing. | GAPS-25; order-item-contract "Saved carts" |
| `ONL-FR-05` | Unavailable items can't be added | `isAvailable:false` items are hidden or disabled on both menus. | `ORDER-SLUG-TABLENUMBER-MF-03` |
| `ONL-FR-06` | Order type | The toggle shows only accepted types; a single accepted type renders as a label. Choice persists per slug. | storefront Client state |
| `ONL-FR-07` | Item reviews on the item sheet (P2) | `GET /order-online/:slug/items/:menuItemId/reviews`, paged, shows first name + last initial, rating, comment. | `ORDER-ONLINE-SLUG-SA-02` |
| `ONL-FR-08` | Absolute paths for every navigation | `/order-online/:slug/checkout` resolves the same with and without a trailing slash (e2e). | `ORDER-ONLINE-SLUG-MF-05` |

### 5.2 Store hours, delivery zones and fees

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `ONL-FR-09` | Open / closed / opens-at state computed by the server | The storefront reads `isOpen` and `nextOpenAt` from config (BE-24); the client never evaluates `businessHours`. The header shows Open, Closed or "Opens at 11:00" (`nextOpenAt` in the business timezone, default Asia/Kolkata). When closed, browsing and cart edits work and Checkout is disabled with the next opening time. A server "closed" rejection at quote or place shows the same state and keeps the cart. Test: browser in UTC, config `isOpen:false`, `nextOpenAt` = 11:00 IST → "Opens at 11:00"; no hours-evaluation code in the bundle. | `ORDER-ONLINE-SLUG-MF-01`; `ORDER-ONLINE-SLUG-CHECKOUT-MF-06`; GAPS-31; BE-24; CUS-14; Q2 |
| `ONL-FR-10` | Delivery location resolves to a zone before payment | For delivery, the customer picks a saved address that has `lat`/`lng`, or enters one and drops a pin (ONL-FR-65). The quote sends the pin's `lat`/`lng`; the server checks it against the business's polygon zones (after the CUS-15 axes fix) and returns the zone. Outside every zone → "We don't deliver to this location", Place disabled, takeaway offered if accepted. Zone `minOrderAmount` is shown and enforced via the quote. No pincode-based zone matching. Test: pin inside zone A → quote carries zone A's fee; pin dragged outside every zone → Place disabled with the message. | `ORDER-ONLINE-SLUG-MF-03`; `ORDER-ONLINE-SLUG-CHECKOUT-MF-03`; GAPS-31; BE-24; CUS-14, CUS-15; Q1; FIX-LOG 2026-10-06 (map pin) |
| `ONL-FR-11` | The delivery fee is a quote line and is charged | The fee appears as its own line in the quote and in the order total; the copy "fee confirmed after placement" doesn't exist. Test: zone fee 40 → order `pricing.total` includes 40. | `ORDER-ONLINE-SLUG-CHECKOUT-MF-03`; GAPS-31; BE-02, BE-24 |
| `ONL-FR-65` | Map-pin location picker on delivery addresses | The address form (checkout and account) has Indian address fields (line 1, line 2 optional, landmark optional, city, state, 6-digit pincode) and a `LocationMap` (tiles from `PUBLIC_MAP_TILE_URL`, attribution shown) where the customer drops or drags a pin. "Use my location" (browser geolocation, requested only on tap) places the pin. `lat`/`lng` are saved on the address (BE-24) and sent with the quote and checkout. Delivery checkout can't continue without a pin. If tiles fail, "Use my location" still works; with neither, delivery is blocked with "We need your location to deliver" and takeaway is offered. Test: drop a pin → the saved address returns the same `lat`/`lng` (6 dp); pincode `56003` (5 digits) is rejected. | Q1; FIX-LOG 2026-10-06 (map pin; India-only launch); BE-24; CUS-15 |
| `ONL-FR-66` | Saved addresses without coordinates are re-pinned before delivery | An address with no `lat`/`lng` (every address saved before BE-24) shows "Add a pin to deliver here". Selecting it for delivery opens the pin picker pre-filled with the text address; the pin is saved back to the address before any quote runs. Such addresses remain usable for display. Test: legacy address selected for delivery → no quote request until a pin is saved; the save is a `PATCH …/me/addresses/:id` with `lat`/`lng`. | Q1; BE-24 |

### 5.3 Quote

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `ONL-FR-12` | Every displayed total comes from the public quote | Storefront cart, online checkout, QR cart and QR checkout call the public quote (BE-02) with items, order type, coupon, delivery location/zone, table. Shows subtotal, discount, service charge, tax, delivery fee, total. Debounced (≥300 ms) and cancels stale requests; a response older than the latest inputs is discarded. No client tax maths exists in the bundle (lint bans `TaxCalculator`/`calculateOrderTotal`). | `ORDER-ONLINE-SLUG-MF-02`; `ORDER-ONLINE-SLUG-CHECKOUT-MF-02`, `-SA-02`; `ORDER-SLUG-TABLENUMBER-MF-01`, `-SA-02`; `ORDER-SLUG-TABLENUMBER-CHECKOUT-SA-01`; GAPS-24; BE-02; 00-foundations §8 |
| `ONL-FR-13` | No placing on a missing quote | While the quote is loading, failed or stale: total reads "Total unavailable" and Place/Pay is disabled. Never falls back to the subtotal. 429 from the quote throttle → retry after the server's delay (00-foundations §7). | order-item-contract "Money"; GAPS-24 |
| `ONL-FR-14` | Minimum order hint uses the server's basis | "Add X more to order" uses the quote subtotal against `minOrderAmount` and the zone minimum; the server's min-order 400 shows the same message. | storefront Validation |
| `ONL-FR-15` | Line-level rejections | Readable 400s from quote/place (`Unknown size modifier…`, `Price mismatch…`, unavailable item) are attached to the matching cart line, and the cart is re-resolved (ONL-FR-04). | `ORDER-ONLINE-SLUG-CHECKOUT-MF-08` |

### 5.4 Customer auth

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `ONL-FR-16` | Customer 401s stay in the storefront | All `/order-online/*`, `/customer-auth/*` and customer review calls use the customer API client (00-foundations §5). A 401 reopens customer sign-in in place, keeps the cart and the checkout attempt, and retries the pending request with the same attempt key after sign-in. Test: expire the customer session at checkout → URL stays `/order-online/:slug/checkout`; no request to the staff session. | GAPS-01; `ORDER-ONLINE-SLUG-CHECKOUT-MF-04`; `ORDER-ONLINE-SLUG-ACCOUNT-MF-01`; `GLOBAL-AUTH-AND-SESSION-MF-01`; `GLOBAL-APP-SHELL-MF-02` |
| `ONL-FR-17` | Sign-in methods at launch: Google, or guest checkout | Customer sign-in offers Google only; phone OTP is hidden even if config reports phone auth available (decision 2026-10-06, SMS deferred). When sign-in is required (`authEnabled=true`) and Google isn't configured, the storefront shows "Online ordering is unavailable, contact the restaurant" instead of a dead sign-in. Test: no storefront, checkout or account page makes a request to `/api/customer-auth/phone-number/*`. | `ORDER-ONLINE-SLUG-MF-04`; GAPS-08; FIX-LOG 2026-10-06 (SMS deferred) |
| `ONL-FR-18` | **Deferred (decision 2026-10-06: SMS deferred).** Phone OTP flow: E.164 normalisation, send → code → verify, resend countdown, new-phone sign-up, codes `OTP_RATE_LIMITED` / `OTP_EXPIRED` / `TOO_MANY_ATTEMPTS` / `INVALID_ORIGIN`. Revisit with a DLT-compliant SMS provider after launch. | At launch: no phone/OTP sign-in control is rendered and no request to `/api/customer-auth/phone-number/send-otp` or `/verify` is made. | `ORDER-ONLINE-SLUG-CHECKOUT-MF-05`; `GLOBAL-ERRORS-SA-02`; CUS-06, CUS-07, CUS-08; BE-23; FIX-LOG 2026-10-06 |
| `ONL-FR-19` | **Deferred (decision 2026-10-06: SMS deferred).** Phone binding for Google accounts (`updatePhoneNumber:true` from the checkout gate and the account page). | At launch: no "Add/verify phone" control on checkout or account, and no request to `/api/customer-auth/phone-number/verify` is made. | `ORDER-ONLINE-SLUG-CHECKOUT-MF-05`; `ORDER-ONLINE-SLUG-ACCOUNT-SA-04`; CUS-08; FIX-LOG 2026-10-06 |
| `ONL-FR-20` | Sign-in-first gate (`authEnabled`) | Opens only after the session has resolved (no flash). Not dismissible except "Back to menu". Cart survives the OAuth round trip. | checkout Access |
| `ONL-FR-21` | **Deferred (decision 2026-10-06: SMS deferred).** Phone-verification gate (`requirePhoneVerification`). At launch a 403 `PHONE_VERIFICATION_REQUIRED` (a business still flagged) is handled without an OTP form. | At launch: no phone-verification step is rendered. Given a business with `requirePhoneVerification=true`, when checkout returns 403 `PHONE_VERIFICATION_REQUIRED`, then "Online ordering is unavailable, contact the restaurant" is shown, the cart is kept and no OTP request is made. | `GLOBAL-ERRORS-MF-02`; GAPS-08; FIX-LOG 2026-10-06 |
| `ONL-FR-22` | Guest checkout | With `authEnabled=false` no sign-in is required: name, phone (+91, E.164) and, for delivery, a pinned address. After a guest order the UI shows no account, history or loyalty data; it offers optional Google sign-in only. | CUS-33; FIX-LOG 2026-10-06 (SMS deferred) |
| `ONL-FR-23` | OAuth return path | Google `callbackURL` is the current storefront path passed through `safeReturnTo` (00-foundations §5). `//evil.com` resolves to the storefront root. | GAPS-02 |
| `ONL-FR-24` | Account gate | Signed out on `/account` → `/order-online/:slug` with sign-in open (not `/checkout`). The gate is evaluated where the customer cookie is visible (00-foundations §5). | `ORDER-ONLINE-SLUG-ACCOUNT-MF-04` |

### 5.5 Checkout and idempotency

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `ONL-FR-25` | Checkout validation from `packages/validation` | Name required; phone E.164, default region IN (a 10-digit Indian mobile is normalised to `+91…`); email optional and valid; for delivery an Indian address (6-digit pincode) with a pin; a payment method selected. Same schema as the server DTO (round-trip test). | checkout Validation; GAPS-41; FIX-LOG 2026-10-06 (India-only launch) |
| `ONL-FR-26` | One idempotency key per checkout attempt | A key is minted when Place is pressed for a given payload and stored with the attempt (00-foundations §8, non-PII storage per §11). Every retry of that payload (timeout, network, 5xx, 401 then sign-in, reload) reuses it on `POST /order-online/:slug/checkout` and `POST /public/order/:slug/place`. A definitive 4xx ends the attempt; a changed payload is a new attempt. Test: drop the response of a successful place, retry → one order. | `ORDER-ONLINE-SLUG-CHECKOUT-MF-01`, `-SA-01`; `ORDER-SLUG-TABLENUMBER-CHECKOUT-MF-03`, `-SA-02`; GAPS-23; BE-01; `GLOBAL-API-CLIENT-SA-01` |
| `ONL-FR-27` | Checkout is bound to the order once it exists | After the order is created, payment retries and gateway switches use the same `orderId`; `POST /checkout` is never called again for that attempt. Editing the cart requires "Start a new order": while order #N is unpaid it offers to cancel it (ONL-FR-67) before starting over; if the customer keeps it, it warns that order #N still stands until it auto-expires. Test: dismiss Razorpay, pay with Stripe → one order; "Start a new order" with cancel → order #N `cancelled`, new attempt key. | `ORDER-ONLINE-SLUG-CHECKOUT-MF-01`; CUS-13; Q3 |
| `ONL-FR-28` | Pending-order recovery by server id in any tab | The pending attempt (order id, tracking token, attempt key, gateway reference) is stored per slug without PII. On load in any tab, the page reads the order state uncached via the tracking endpoint: paid → success; payment pending → payment step on the same order; awaiting gateway → confirming state. | `ORDER-ONLINE-SLUG-CHECKOUT-MF-09`; `GLOBAL-CLIENT-STORAGE-MF-04`; GAPS-51 |
| `ONL-FR-29` | Place rejections are specific | Ordering disabled, order type or payment method not accepted, plan order limit reached, per-phone spam limit (429), minimum order: each shows its own message, keeps the cart and form, and doesn't mint a new order. | checkout Validation (server) |
| `ONL-FR-30` | Marketing consent capture (email only at launch) | Online and QR checkout and the account show an optional, **unticked** "Email me offers from {business}" consent. Consent is stored per business **and** channel (Q4) in the field BE-20 defines; at launch only the `email` channel is offered (no SMS checkbox, decision 2026-10-06). Never pre-ticked; never required to order. Test: submitting with the box unticked sends no consent; ticked sends `{channel:'email', granted:true}`. | `CUSTOMERS-CAMPAIGNS-SA-01`; GAPS-58; BE-20; Q4; FIX-LOG 2026-10-06 (SMS deferred); [10-customers-loyalty-campaigns.md](10-customers-loyalty-campaigns.md) |

### 5.6 Coupons

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `ONL-FR-31` | Apply and keep a coupon | Apply calls `POST /order-online/:slug/coupon/preview` (with the customer session when signed in); the discount shown comes from the quote. A cart or order-type change re-quotes with the code instead of silently dropping it; if it no longer applies, the reason is shown. | checkout Client state; CUS-18 |
| `ONL-FR-32` | Per-customer and first-order limits | Server messages for `perCustomerLimit` and `firstOrderOnly` are shown verbatim at preview or place. A coupon accepted by preview but rejected at place (guest phone limit) shows the reason and offers "Remove coupon and continue" (a new attempt per ONL-FR-26). | CUS-18 (fixed); FIX-LOG Loyalty/coupons |

### 5.7 Payments

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `ONL-FR-33` | Payment method availability | Stripe needs `enabled` + publishable key; Razorpay `enabled` + `keyId`; Dodo `paymentGateways.dodo.enabled`; cash `acceptedPaymentMethods ∋ cash`. Test mode is labelled. None available → "This restaurant can't take online orders right now", Place disabled. | checkout Client state; GAPS-26 |
| `ONL-FR-34` | Razorpay: persisted response and verify retry | Amount comes from the created order's `balanceDue`. The handler response is persisted (keyed by order id) **before** verify. Verify retries `[0,1,2,4,8,15] s` on network/5xx/408/425/429, then `delayed` with "Check again" and "Track your order". Reload or new tab resumes from the stored response. A definitive 4xx clears it. Uses the client-core gateway state machine (00-foundations §8). | GAPS-26; FIX-LOG C2; README "Gateway payment results" |
| `ONL-FR-35` | "Don't pay again" | In `confirming`, `delayed`, Stripe `processing`/`succeeded`-unsettled and Dodo-return states there is no Pay control on checkout or tracker; copy: "If money left your account, you don't need to pay again." Test: kill the network after Razorpay success → no Pay button on reload. | GAPS-26; `ORDER-TRACK-TRACKINGTOKEN-MF-05` |
| `ONL-FR-36` | `PAYMENT_NOT_APPLIED` / `PAYMENTS_UNAVAILABLE` | Blocked state: "Contact the restaurant", order number and tracker link; Pay replaced; never auto-retried. | checkout error table; README codes |
| `ONL-FR-37` | Stripe settled by webhook | Payment intent created for the server amount; Payment Element; `confirmPayment(redirect:'if_required')`. `succeeded`/`processing` (inline or 3DS return) → "Confirming payment" until an uncached read shows the order `paid`; never trust the client status. Failed card → retry on the same order. Lost context on 3DS return → recover via ONL-FR-28. | `ORDER-ONLINE-SLUG-CHECKOUT-MF-07`; CUS-04, CUS-05 |
| `ONL-FR-38` | Dodo (online and QR) | After the order exists, `POST /public/order/pay/:trackingToken/checkout {returnUrl}` with `returnUrl` = the same-origin tracker URL; redirect. Return lands in the tracker confirming state. If creating the checkout fails, go to the tracker with "Payment didn't start — pay now or at the counter". | `ORDER-SLUG-TABLENUMBER-CHECKOUT-MF-05`; CUS-29 |
| `ONL-FR-39` | Cash | Place → success with "Pay on pickup/delivery". | checkout actions |
| `ONL-FR-40` | Success screen and settlement notes | Order number, "Waiting for the restaurant to accept" (orders start `pending_approval`), prep estimate, payment state, tracker link. `refundRequired` → "₹X couldn't be applied; the restaurant will refund it". `partial` → "Balance due ₹X; the restaurant will collect it". Amounts in the business currency (INR at launch, `en-IN` grouping, e.g. ₹1,23,456.00). | `ORDER-ONLINE-SLUG-CHECKOUT-SA-03`; FIX-LOG Decision 2026-10-05 (refunds); FIX-LOG 2026-10-06 (India-only launch) |

### 5.8 QR table ordering

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `ONL-FR-41` | QR availability | Requires `selfOrderEnabled` and the `qr-ordering` feature; otherwise "Self-ordering isn't available at this table". 404 → "Restaurant not found". | `ORDER-SLUG-TABLENUMBER-MF-04`; CUS-34 |
| `ONL-FR-42` | QR checkout loads its own data | Business info is loaded by slug (currency, prepay, Dodo), not from sessionStorage; a direct open works. Empty cart → redirect to the menu. | `ORDER-SLUG-TABLENUMBER-CHECKOUT-MF-04`, `-MF-06`; `GLOBAL-BUSINESS-CONTEXT-MF-05` |
| `ONL-FR-43` | Place first, then prepay for the server amount | The order is placed (with the attempt key) before any prepay. UPI QR/deep link uses the placed order's `balanceDue`, never the cart total. | `ORDER-SLUG-TABLENUMBER-CHECKOUT-MF-02`; CUS-29 |
| `ONL-FR-44` | "I've paid" self-report calls the route | "I've paid" sends `POST /public/order/track/:trackingToken/payment {amount: balanceDue, method, transactionReference?}` once, where `method` is `upi` or `bank_transfer` only (Q5; cards always go through a gateway); the button disables on success; the tracker shows "Awaiting confirmation". "Pay at the counter" sends nothing and goes to the tracker as unpaid. Test: after "I've paid", staff see one pending self-report; the method picker offers exactly UPI and bank transfer. | `ORDER-SLUG-TABLENUMBER-CHECKOUT-MF-01`; GAPS-27; FIX-LOG C3; Q5 |
| `ONL-FR-45` | Phone normalised | QR phone sent as E.164 (default region IN). | `ORDER-SLUG-TABLENUMBER-CHECKOUT-MF-07`; CUS-09 |

### 5.9 Order tracking

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `ONL-FR-46` | Uncached polling that stops | Poll every 10 s without any shared GET cache (00-foundations data-fetching); manual Refresh is uncached; polling pauses while the tab is hidden and stops at `completed`, `cancelled` or a terminal refund state. Test: status change visible within one interval. | `ORDER-TRACK-TRACKINGTOKEN-MF-02`; GAPS-15 |
| `ONL-FR-47` | Status model | `pending_approval` → "Waiting for the restaurant to accept"; then accepted, preparing, ready, serving ("out for delivery" for delivery), completed; cancelled. "Table N" only for dine-in. Delivery orders link to `/delivery/track/:token` when the response carries it (BE-45). Money in the business currency. | `ORDER-TRACK-TRACKINGTOKEN-MF-03`, `-MF-07`; `DELIVERY-TRACK-TOKEN-SA-01`; BE-45 |
| `ONL-FR-48` | Payment and refund states | Paid; Awaiting confirmation (`paymentAwaitingVerification`); Partial with `balanceDue`; Partially refunded; Refunded; cancelled while paid → "Contact the restaurant about your refund". | `ORDER-TRACK-TRACKINGTOKEN-SA-01`, `-SA-02`; GAPS-29; BE-44 |
| `ONL-FR-49` | Pay Now only when it can work | Shown only when a gateway is available, status unpaid, `balanceDue>0`, not awaiting confirmation and not confirming. Errors shown (`PAYMENTS_UNAVAILABLE` → contact the restaurant). Arriving from the gateway `returnUrl` → "Confirming payment" with faster uncached polling for 2 min, then "Still confirming — don't pay again". | `ORDER-TRACK-TRACKINGTOKEN-MF-04`, `-MF-05` |
| `ONL-FR-50` | Self-report from the tracker | When unpaid, `balanceDue>0` and not awaiting: "I've already paid" opens method (UPI or bank transfer, Q5) + optional reference and calls the self-report route (ONL-FR-44). Hidden while awaiting. | `ORDER-TRACK-TRACKINGTOKEN-MF-01`; GAPS-27; Q5 |
| `ONL-FR-51` | Feedback | Rating 1–5 (integer) and comment ≤1000, allowed in `ready`/`serving`/`completed` once. "Already submitted" and failure are distinct; a failure keeps the input and offers retry. | `ORDER-TRACK-TRACKINGTOKEN-MF-06`; CUS-28 |
| `ONL-FR-67` | Customer cancels an unpaid order | The tracker (and "Start a new order", ONL-FR-27) offers "Cancel order" while the order is `pending_approval` and has no payment, no pending self-report and no gateway attempt in progress; it confirms, then calls the customer-cancel endpoint (BE, CUS-13c) with the tracking token. Afterwards the tracker shows Cancelled. Once the order is accepted or any payment exists, the control is absent and the copy says "Contact the restaurant to change this order". Test: unpaid `pending_approval` → cancel → status `cancelled`, no Pay control; paid order → no cancel control. | Q3; CUS-13 a/c |
| `ONL-FR-68` | Auto-expired unpaid orders | An unpaid online order the server auto-expires after N minutes (BE, Q3) shows on the tracker and checkout recovery as "This order expired because it wasn't paid" with "Order again" (re-adds the lines via ONL-FR-04). Pending-attempt recovery (ONL-FR-28) treats an expired order as terminal and clears the attempt. Test: fixture order expired server-side → tracker shows the expired state, polling stops, no Pay Now. | Q3; CUS-13c |

### 5.10 Customer account

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `ONL-FR-52` | Profile | Name, email, masked phone (last 4) when one is on the account. No "Add/verify phone" at launch (ONL-FR-19 deferred). Every read is uncached; each mutation refreshes its own section. | `ORDER-ONLINE-SLUG-ACCOUNT-MF-02`; FIX-LOG 2026-10-06 (SMS deferred) |
| `ONL-FR-53` | Addresses | Add, edit, delete (confirm), set default. Indian address fields with validation from `packages/validation` (line1, city, state and a 6-digit pincode required) and a map pin (ONL-FR-65) saving `lat`/`lng`. The server cap shows its message. The change is visible immediately after save (test). | account actions; CUS-37; Q1; BE-24 |
| `ONL-FR-54` | Order history | "This restaurant" / "All" tabs, cursor paging, status and refund-aware payment state (`partial`, `partially_refunded`, `refunded`). | `ORDER-ONLINE-SLUG-ACCOUNT-SA-05` |
| `ONL-FR-55` | Reorder keeps modifiers | Reorder lines carry contract-shaped modifiers (BE dependency, §11), are re-resolved against that business's current menu (ONL-FR-04), list unavailable lines, and ask Replace / Add / Cancel when the target cart isn't empty. Then go to that business's storefront. Test: reorder a Large + Cheese burger → cart line has both option ids. | `ORDER-ONLINE-SLUG-ACCOUNT-MF-05`; GAPS-25 |
| `ONL-FR-56` | Reviews from history | Completed orders only; existing ratings preloaded from `GET /order-online/:slug/me/reviews`; one review per item (upsert, so re-submitting edits). | account actions; F7 |
| `ONL-FR-57` | Loyalty | Read-only list of points and tier per linked business (`GET /customer-auth/me/loyalty`), this business first, each linking to its storefront. No redemption. | account Data loaded; F6 |
| `ONL-FR-58` | Sessions | List with device/browser and last active; the current session is the one the server flags `current`; revoke any other; revoking the current one runs sign-out. | `GLOBAL-AUTH-AND-SESSION-SA-01` |
| `ONL-FR-59` | Sign out | `POST /api/customer-auth/sign-out`, then the customer part of storage hygiene (00-foundations §11: customer caches, pending attempt keys, in-memory profile), then the storefront. | GAPS-06; GAPS-55 |
| `ONL-FR-60` | Download my data | `POST /customer-auth/me/export` → JSON file download; 429 shows the retry time. | `ORDER-ONLINE-SLUG-ACCOUNT-SA-01`; CUS-21 |
| `ONL-FR-61` | Delete my account | Confirm dialog states: deleted after 30 days; what is removed; you stay signed in until then; cancel with the Cancel deletion button (signing in again does not cancel). `DELETE /customer-auth/me`. | `ORDER-ONLINE-SLUG-ACCOUNT-SA-02`; GAPS-58 |
| `ONL-FR-62` | Pending-deletion banner | When `deletionRequestedAt` is set: banner on the account and the signed-in storefront header with the deletion date (`deletionRequestedAt + 30 days`, business-independent, shown in the browser's zone) and Cancel deletion (`POST /customer-auth/me/cancel-deletion`); the banner clears on success. | `ORDER-ONLINE-SLUG-ACCOUNT-SA-03`; BE-12; CUS-20 |
| `ONL-FR-69` | Expandable order cards | Each history card (ONL-FR-54) expands to its item lines from `items` in `GET /customer-auth/me/orders`: name, modifiers (size, add-ons, group options), unit price × quantity and line total, plus the order's server `pricing` totals, in INR with `en-IN` grouping; nothing is recomputed. Open orders (not `completed`, `cancelled` or refunded) show "Track order" linking to `/order/track/:trackingToken` once `/me/orders` returns the token (BE-DR-06); until then the link is absent and no other lookup is made. Test: a fixture line Burger (Large, Cheese) × 2 at ₹180 shows "Large, Cheese", "₹180.00 × 2" and "₹360.00"; an open order with a token links to its tracker; a completed order has no Track link. | `ORDER-ONLINE-SLUG-ACCOUNT-SA-06`; design-refs R02; BE-DR-06 |

### 5.11 Platform and PII

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `ONL-FR-63` | No end-customer PII persisted on the device | `/api/customer-auth/**` and `/api/v1/customer-auth/**` are NetworkOnly; name, phone, email and addresses are never written to localStorage, sessionStorage, IndexedDB or Cache Storage (00-foundations §11). Test: after checkout and sign-out, none of those stores contain the phone or email. | GAPS-55, GAPS-57; `ORDER-ONLINE-SLUG-MF-06`; `ORDER-ONLINE-SLUG-ACCOUNT-MF-03`; CUS-25 |
| `ONL-FR-64` | Storefront install | Installing from a storefront uses a manifest whose `start_url` is `/order-online/:slug`, never `/dashboard`. | GAPS-56; `GLOBAL-PWA-AND-PLATFORM-MF-03` |

## 6. Data and contracts

**Endpoints** (paths under `/api/v1` unless noted; types in `packages/contract`):

| Flow | Method + path |
|---|---|
| Storefront | `GET /order-online/:slug/config`, `GET /order-online/:slug/menu`, `GET /order-online/:slug/items/:menuItemId/reviews` |
| Quote | **BE-02** public quote for online and QR (path set by backend) |
| Checkout | `POST /order-online/:slug/coupon/preview`, `POST /order-online/:slug/checkout` (+ idempotency key, BE-01), `POST …/create-payment-intent`, `POST …/create-razorpay-order`, `POST …/verify-razorpay-payment` |
| QR | `GET /public/order/:slug`, `GET /public/order/:slug/menu`, `POST /public/order/:slug/place` (+ key, BE-01), `POST /public/order/:slug/payment-qr` |
| Tracker | `GET /public/order/track/:token`, `POST /public/order/pay/:token/checkout`, `POST /public/order/track/:token/payment` (self-report), `POST /public/order/track/:token/feedback` |
| Tracker cancel | **BE** customer cancel of an unpaid order by tracking token (CUS-13c, Q3; path set by backend) |
| Customer auth (`/api/customer-auth`, outside `/v1`) | `GET /sign-in/social?provider=google`, `GET /get-session`, `POST /sign-out`. Not called at launch (SMS deferred): `POST /phone-number/send-otp`, `POST /phone-number/verify`. |
| Account | `GET /customer-auth/me`, `GET …/me/loyalty`, `GET …/me/orders?slug&cursor&limit`, `POST …/me/orders/:orderId/reorder`, `GET/POST/PATCH/DELETE …/me/addresses[/:id]` (with `lat`/`lng`, BE-24), `POST …/me/addresses/:id/default`, `GET …/me/sessions`, `POST …/me/sessions/:id/revoke`, `POST …/me/export`, `DELETE …/me`, `POST …/me/cancel-deletion`, `GET /order-online/:slug/me/reviews`, `POST /order-online/:slug/reviews` |

- **Contract types:** `OrderItemLine` (shared with POS), `PublicQuoteRequest/Response` (delivery location as `lat`/`lng`), `OnlineConfig` (incl. `isOpen`, `nextOpenAt`, timezone, zones, gateways; the phone-auth availability flag is ignored at launch), `CustomerAddress {line1, line2?, landmark?, city, state, pincode, lat?, lng?}`, `CheckoutAttempt`, `RazorpaySettlement {refundRequired, excessAmount, paymentStatus, balanceDue}`, `TrackingOrder {status, paymentStatus, paymentAwaitingVerification, balanceDue, currency, orderType, deliveryTrackingToken?, expired?}`, `CustomerProfile {…, deletionRequestedAt}`, `ReorderResponse` (contract-shaped lines), marketing consent `{channel: 'email', granted}`.
- **Domain constants (`packages/domain`):** order statuses incl. `pending_approval`; payment statuses incl. `partial`, `partially_refunded`, `refunded`; order types; self-report methods `upi`, `bank_transfer` (Q5); consent channels (only `email` enabled at launch); feature slug `qr-ordering`.
- **Validation (`packages/validation`):** checkout contact, Indian address (6-digit pincode, `lat`/`lng` required for delivery), E.164 phone (default region IN), review (int 1–5, ≤1000), feedback. The OTP code schema (6 digits) is kept but unused at launch.
- **Client state (`packages/client-core`):** shared cart store with storefront/QR adapters; checkout attempt store (key, order id, token, gateway ref) per slug; gateway state machine (00-foundations §8); customer API client with its 401 policy (§5). Storage keys registered with scope `device` + slug and cleanup on customer sign-out (§11). No shared GET cache; all tracker and account reads uncached.
- **Realtime:** none (tracker polls; anonymous order sockets are out of scope).

## 7. States and errors

| Screen | Loading | Empty | Error (retry) | Other |
|---|---|---|---|---|
| Storefront | skeleton menu | "No items yet" | retry screen | not found · ordering off · suspended · closed (ONL-FR-09) |
| Checkout | quote "Total unavailable" | cart empty → storefront | inline + keep form | sign-in gate (Google) · location pin required · blocked payment · confirming · delayed · success |
| QR menu / checkout | skeleton | empty cart → menu | retry | self-order unavailable |
| Tracker | skeleton | — | keeps last data, shows "can't refresh" | awaiting confirmation · confirming payment · cancelled-paid · cancelled by customer · expired unpaid |
| Account | per-section skeleton | per section | per section | pending deletion banner |

Offline: the storefront and QR flows don't queue orders offline (00-foundations §10); offline shows "You're offline" and disables Place/Pay; a pending gateway attempt resumes on reconnect.

| Code / status | Required behaviour |
|---|---|
| `PHONE_VERIFICATION_REQUIRED` (403) | "Online ordering is unavailable, contact the restaurant"; cart kept; no OTP form (ONL-FR-21, phone step deferred) |
| `OTP_*` codes | Not reachable at launch (phone OTP deferred, ONL-FR-18) |
| `PAYMENT_NOT_APPLIED` (409), `PAYMENTS_UNAVAILABLE` (503) | Blocked "contact the restaurant" (ONL-FR-36) |
| `RATE_LIMITED` / 429 on quote, place, verify | Quote: retry after delay; place: same key after delay; verify: part of the backoff |
| 400 line errors | Attach to cart lines (ONL-FR-15) |
| 400 ordering disabled / type or method not accepted / min order | ONL-FR-29 |
| closed / out-of-zone / location required (codes per BE-24) | ONL-FR-09, ONL-FR-10, ONL-FR-65 |
| customer 401 | ONL-FR-16 |
| 503 `{maintenance:true}` | Maintenance page with return path ([19](19-public-site-tracking.md) PUB-FR-27..30) |

## 8. Non-functional requirements

- **Performance:** storefront LCP ≤2.5 s on mid-range mobile over 4G; menu and config SSR'd; quote round trip shown within 1 s p75; quote debounce 300 ms keeps under the 20/s · 150/10s throttle.
- **Accessibility:** full keyboard path from menu to Place; modifier drawer and sign-in modal trap and restore focus; the map pin has a keyboard alternative ("Use my location" and arrow-key nudging of the pin); status changes on tracker announced via a polite live region; touch targets ≥44 px.
- **Security and tenancy:** tracking tokens treated as secrets (no third-party analytics on token URLs, `Referrer-Policy: no-referrer`, `noindex`); `returnUrl` and `callbackURL` always same-origin; no staff session lookup on any route here (00-foundations §5).
- **PII:** ONL-FR-63. Phones masked in the account; never logged client-side.
- **Currency/time:** business currency for every amount, read from config (never a hard-coded fallback). At launch every business is Indian (decision 2026-10-06, India-only launch): INR, `en-IN` number formatting (lakh grouping), default timezone Asia/Kolkata. Other currencies and locales are hidden, not removed.
- **Location:** geolocation is requested only when the customer taps "Use my location"; the pin is stored on the address, never in client storage.
- **Audit:** none client-side; the backend audit-logs self-report confirmation.

## 9. Edge cases

1. Store closes while the customer is on the payment step: the place call is rejected as closed → closed state, no order, cart kept.
2. Razorpay succeeds, the tab is closed before verify: reopening the storefront in a new tab resumes verify from the stored response; if storage was lost, the webhook settles and the tracker shows Paid.
3. Verify returns `refundRequired` (order already paid by another channel): success with the refund note, no second charge.
4. The customer switches from Razorpay to Stripe after dismissing Razorpay: same order, one order row.
5. A cart saved yesterday has an add-on that was deleted: the line is flagged; placing is blocked until acknowledged.
6. Coupon valid at preview, then the guest's phone has already used it: place 400 → reason + "Remove coupon and continue".
7. Session expires between details and Place: sign-in reopens in place; the retry uses the same key; one order.
8. Delivery pin on a zone boundary or no pin given: quote returns out-of-zone or "location required" → blocked with a message (ONL-FR-10, -65).
9. Dodo checkout returns but the webhook is late: tracker in confirming state, no Pay Now.
10. Diner taps "I've paid" twice: one report (button disabled after success; tracker hides the action while awaiting).
11. Self-reported order later paid in full by staff: tracker shows Paid (the open report is superseded server-side).
12. A paid order is rejected by the restaurant: tracker shows cancelled + "Contact the restaurant about your refund".
13. Reorder from another business's account tab: cart written to that business's slug; the current storefront cart is untouched.
14. Deletion pending and the customer signs in on another device: the banner shows there too.
15. QR link with a table number that doesn't exist: the order is placed against the given string (parity); no client validation.
16. Business suspended mid-session: next call refused → "not taking orders"; pending gateway recovery still shows the tracker.
17. A saved address from before BE-24 has no coordinates: it must be re-pinned before delivery (ONL-FR-66).
18. The customer cancels an unpaid order at the same moment the restaurant accepts it: the server decides; the tracker shows whichever state won and hides Cancel once accepted.
19. A business still has `requirePhoneVerification=true` from before launch: checkout shows "Online ordering is unavailable" (ONL-FR-21), never an OTP form.

## 10. Changes vs. today

| Today (cite) | Rebuild | Why |
|---|---|---|
| Client subtotal, "taxes will be added" (`ORDER-ONLINE-SLUG-CHECKOUT-MF-02`) | Server quote, Place blocked without it | GAPS-24 |
| Every Place calls `/checkout` again (`…-CHECKOUT-MF-01`) | Attempt key + order-bound retries | GAPS-23 |
| Hours, zones, fee ignored (`ORDER-ONLINE-SLUG-MF-01`, `-MF-03`) | Closed and out-of-zone states; fee charged | GAPS-31 |
| Customer 401 → staff `/login` (`…-CHECKOUT-MF-04`) | Customer client reopens storefront sign-in | GAPS-01 |
| `googleOnly` everywhere; bind 500s; `body.code` check (`…-CHECKOUT-MF-05`) | Google sign-in or guest checkout; phone OTP and binding deferred; typed codes | GAPS-08; FIX-LOG 2026-10-06 (SMS deferred) |
| Hours evaluated client-side; addresses without coordinates (`ORDER-ONLINE-SLUG-MF-01`, `-MF-03`) | Server `isOpen`/`nextOpenAt`; map pin with `lat`/`lng` on the address | Q1, Q2 |
| No way to cancel an unpaid order (CUS-13) | Customer cancel while unpaid; auto-expiry shown | Q3 |
| "I've paid" sends nothing (`ORDER-SLUG-TABLENUMBER-CHECKOUT-MF-01`) | Self-report route + Awaiting confirmation | GAPS-27 |
| UPI QR for the client cart total (`…-CHECKOUT-MF-02`) | QR for the placed order's balance | CUS-29 |
| Tracker poll through 30 s cache, never stops (`ORDER-TRACK-TRACKINGTOKEN-MF-02`) | Uncached poll, stops at terminal | GAPS-15 |
| Pay Now always shown, fails silently (`…-MF-04`) | Shown only when it can work; confirming state | GAPS-26 |
| Feedback errors shown as success (`…-MF-06`) | Distinct states | CUS-28 |
| Reorder drops modifiers, overwrites cart (`…-ACCOUNT-MF-05`) | Contract lines, re-resolved, confirm | GAPS-25 |
| No export/delete/cancel UI (`…-ACCOUNT-SA-01..03`) | All three, with pending banner | GAPS-58 |
| PWA caches customer PII (`…-ACCOUNT-MF-03`) | NetworkOnly, no PII storage | GAPS-55 |
| Pending payment in sessionStorage (`…-CHECKOUT-MF-09`) | Recovery by server order id in any tab | GAPS-51 |
| Dodo offered only on QR/tracker | Also an online checkout option | product scope |
| Order history without item lines or a tracking link (`ORDER-ONLINE-SLUG-ACCOUNT-SA-06`) | Expandable cards with lines and Track order (ONL-FR-69, BE-DR-06) | Design reference R02 (promoted 2026-10-06) |

## 11. Dependencies and open questions

**Backend dependencies**

| ID | Needed for | Status |
|---|---|---|
| BE-01 | Idempotency key on online checkout and QR place (ONL-FR-26) | queued |
| BE-02 | Public quote incl. coupon, service charge, tax, delivery fee (ONL-FR-11..14) | queued |
| BE-03 | Strict option ids on online/QR (CUS-17) (ONL-FR-03) | queued |
| BE-04 | Stable modifier option ids (ONL-FR-04) | queued |
| BE-12 | `deletionRequestedAt` on the customer profile; CUS-20/21 export completeness (ONL-FR-60..62) | queued |
| BE-20 | Customer marketing-consent field (per business and channel, email only at launch) accepted from checkout/account (ONL-FR-30) | queued, decided in scope (email-only) |
| BE-23 | SMS provider, new-phone sign-up, bind; phone-auth availability flag in config (ONL-FR-18, -19, -21) | **deferred with SMS** (decision 2026-10-06); out of launch scope |
| BE-24 | Hours enforcement with server `isOpen`/`nextOpenAt` in config; `lat`/`lng` on customer addresses; zone resolution from the pin against polygon zones after the CUS-15 axes fix; fee charged; timezone in config (ONL-FR-09..11, -65, -66) | queued |
| BE (Q3) | Customer cancel of an unpaid order by tracking token (CUS-13c); auto-expire unpaid online orders after N minutes, exposed on the tracking response (ONL-FR-67, -68) | decided (default), not queued |
| BE-44 | Refund automation on reject of prepaid orders (ONL-FR-48) | queued |
| BE-45 | Delivery token on the tracking response (ONL-FR-47) | queued |
| not in GAPS §3 | Reorder returns contract-shaped modifiers (ONL-FR-55) | **not queued**: add to FIX-LOG |
| not in GAPS §3 | Tracking response includes `currency`, `orderType`, `balanceDue` (ONL-FR-47..49) | **not queued**: verify, else add |
| not in GAPS §3 | CUS-29: `payment-qr` amount derived from a tracking token; Dodo `returnUrl` allowlist (ONL-FR-38, -43) | **not queued** |
| not in GAPS §3 | CUS-34: `qr-ordering` enforced on public QR routes and exposed to the QR page (ONL-FR-41) | **not queued** |
| not in GAPS §3 | CUS-28: feedback DTO (ONL-FR-51) | **not queued** |
| BE-DR-06 | `GET /me/orders` returns the tracking token for open orders (ONL-FR-69) | queued (FIX-LOG) |

**Open questions:** none; all resolved (see [OPEN-QUESTIONS.md](OPEN-QUESTIONS.md)).

- Resolved: Q1 → map pin; `lat`/`lng` saved on the address (BE-24) and checked against the polygon zones after the CUS-15 axes fix (decision 2026-10-06). ONL-FR-10, -65, -66.
- Resolved: Q2 → server returns `isOpen` / `nextOpenAt` in the business timezone; the client never computes it. ONL-FR-09.
- Resolved: Q3 → customer cancel of unpaid orders plus auto-expiry of unpaid online orders after N minutes (BE). ONL-FR-27, -67, -68.
- Resolved: Q4 → consent per business **and** channel, timestamped with source; only email is offered at launch (SMS deferred). ONL-FR-30.
- Resolved: Q5 → self-report is UPI and bank transfer only; cards always go through a gateway. ONL-FR-44, -50.
- Also applied: decision 2026-10-06 SMS deferred (ONL-FR-18, -19, -21 deferred; ONL-FR-17 Google or guest) and India-only launch (INR, `en-IN`, Asia/Kolkata, Indian addresses).

## 12. Release criteria

- [ ] E2E: guest online checkout with no cookies → one order; response dropped and retried → still one order.
- [ ] E2E: Razorpay success, network killed before verify, reload in a new tab → verified, no Pay button shown at any point.
- [ ] E2E: Stripe 3DS return → "Confirming payment" until the webhook marks paid.
- [ ] E2E: Dodo from QR and online → tracker confirming → Paid.
- [ ] E2E: QR UPI "I've paid" → staff sees one pending self-report → tracker "Awaiting confirmation".
- [ ] E2E: closed store (server `isOpen:false`) and an out-of-zone pin block checkout; a pin inside a zone puts that zone's fee in the charged total; a legacy address without coordinates must be re-pinned.
- [ ] E2E: cancel an unpaid `pending_approval` order from the tracker → Cancelled, no Pay; an auto-expired order shows the expired state.
- [ ] Money: quote total equals the created order's `pricing.total` for 10 fixture carts (coupon, service charge, mixed tax rates, delivery).
- [ ] E2E: expired customer session at checkout stays in the storefront; no staff session call.
- [ ] E2E: Google sign-in and guest checkout complete an order; no request to `/api/customer-auth/phone-number/*` on any route (phone OTP deferred, decision 2026-10-06).
- [ ] E2E: export download; delete → banner with date → cancel.
- [ ] Storage audit: no phone/email in any client store or Cache Storage after checkout + sign-out.
- [ ] Reorder keeps option ids (fixture).
- [ ] a11y: axe clean on all six routes; keyboard-only order from menu to success.
