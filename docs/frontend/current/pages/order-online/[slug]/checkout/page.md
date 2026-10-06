# Online checkout

- **Route:** `/order-online/:slug/checkout` · **File:** `frontend/src/routes/order-online/[slug]/checkout/+page.svelte` + `+page.server.ts` + `+page.ts` (pass-through)
- **Area:** order-online / checkout and payment

## Purpose
A customer turns the storefront cart into an order. The page handles optional sign-in, contact and delivery details, a coupon, and the payment method (card via Stripe, UPI/card/wallet via Razorpay, or cash). It then shows a success screen with a tracking link. It must never ask a customer to pay twice.

## Access
- **Who:** anonymous, or a customer session when the business sets `onlineOrdering.authEnabled`.
- **Backend guards:**
  - `CheckoutAuthGuard` on checkout, create-payment-intent and create-razorpay-order. It needs a customer session only when `authEnabled`, and a verified phone when `requirePhoneVerification` (403 `PHONE_VERIFICATION_REQUIRED`).
  - `@AllowAnonymous` lets these past the staff guard (CUS-01, fixed in C4).
- **Redirects and guards:**
  - **Sign-in first.** When `authEnabled` and the session has resolved and is signed out (`needsSignIn`), `AuthModal googleOnly` opens. It can't be dismissed while sign-in is required, and its escape hatch "Back to menu" goes to `/order-online/:slug`.
  - **Phone gate.** `PhoneVerifyGate` is active when `authEnabled && requirePhoneVerification`. If `session.user.phoneNumberVerified === false`, it shows a phone OTP dialog over the page.
  - **Empty cart** → `goto('/order-online/:slug', {replaceState})`. This is skipped on a Stripe 3DS return (`payment_intent`, `payment_intent_client_secret` and `redirect_status` in the query) and when `online-pending-razorpay:${slug}` exists.

## Inputs
- **Route params:** `slug`.
- **Query params:** `payment_intent`, `payment_intent_client_secret`, `redirect_status` (the Stripe 3DS return). They are stripped from the URL as soon as they are read.
- **Storage read:** see the [order-online README](../../README.md) key table.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| server load | `GET /order-online/:slug/config` (raw `fetch` on `PUBLIC_API_BASE`) | Authoritative `config`. `authEnabled` and `requirePhoneVerification` come from it. | Non-OK → `error(res.status, 'Restaurant not found')`. The sessionStorage `online-config:` copy is only a fallback when this is missing. |
| client | `useCustomerSession()` → `GET /api/customer-auth/get-session` | Signed-in state. The user's `name`, `email` and `phoneNumber` prefill blank fields. | `isPending` is treated as "unknown" so the modal doesn't flash |
| once signed in | `GET /customer-auth/me/addresses` (`lib/api/customer-me.ts#listAddresses`) | Saved addresses. The default (or the first) prefills the delivery address if it is empty. | Errors ignored |

## Client state
- **Cart and order type:** `cart` and `orderType`, restored from `online-cart:` and `online-order-type:`. `cartTotal` is client-side.
- **Form:** `customerName`, `customerPhone`, `customerEmail`, `deliveryAddress` (free text, or a formatted saved address with `selectedAddressId`), `deliveryNotes`.
- **Coupon:** `couponInput`, `appliedCoupon: CouponPreview | null`, `couponError`, `couponBusy`.
  - `summaryTotal = max(cartTotal − discountAmount, 0)`.
  - **Any change to `cartTotal` or `orderType` drops the applied coupon.**
- **Payment selection:**
  - `selectedPaymentMethod: 'stripe' | 'razorpay' | 'cash'`. It auto-selects the first available, in the order Stripe, Razorpay, cash.
    - `stripeEnabled` needs `enabled` and a publishable key.
    - `razorpayEnabled` needs `enabled` and a `keyId`.
    - `cashEnabled` means `acceptedPaymentMethods` includes `cash`.
  - The legacy `paymentMethod` is sent in the payload: `cash`, or for gateways `online`, else `card`, else the first accepted method.
- **Steps:** `step: 'details' | 'confirm' | 'payment'`. The `payment` step is only used to mount the Stripe Payment Element.
- **Pending order:** `pendingOrderId`, `pendingTrackingToken`, `pendingOrderNumber`, `pendingEstimatedPrepTime`.
- **Razorpay:** `razorpayConfirm: 'idle' | 'confirming' | 'delayed'`, and `lastSettlement{refundRequired, excessAmount, paymentStatus, balanceDue}` from verify.
- **Blocked payment:** `paymentBlockedMessage`, set on error code `PAYMENTS_UNAVAILABLE` or `PAYMENT_NOT_APPLIED` (read from `ApiError.data.code`).
- **Success:** `orderSuccess` and `successData{orderNumber, trackingToken, estimatedPrepTime, paymentNote}`, where `paymentNote` is `{kind:'refundRequired'|'balanceDue', amount} | null`.
- **Storage written:**
  - The `online-pending-*:${slug}` context, before a Stripe confirm and after a Razorpay payment.
  - `online-pending-razorpay:${slug}`: `{orderId, razorpay_order_id, razorpay_payment_id, razorpay_signature}`.
  - On success, the cart, order type and all pending keys are cleared.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Sign in (modal) | `authEnabled` | `customerSignIn.social({provider:'google', callbackURL: current URL})` | Returns to this page. The cart survives in localStorage. | — |
| Verify phone (gate) | gate active | `POST /api/customer-auth/phone-number/send-otp` `{phoneNumber}`, then `POST /api/customer-auth/phone-number/verify` `{phoneNumber, code}`, then `getSession({cache:'no-store'})` and a full reload | Gate clears | Inline error. 429 → "Too many requests". **The bind currently 500s** (CUS-08b: `updatePhoneNumber:true` isn't sent). |
| Pick a saved address | signed in, delivery | — | Fills the address | — |
| Continue (details → confirm) | sign-in satisfied; validation passes (below) | — | `step='confirm'` | Inline `errorMessage` |
| Apply coupon | code non-empty | `POST /order-online/:slug/coupon/preview` `{code, subtotal: cartTotal, orderType}` (`#previewOnlineCoupon`), with an optional customer session | `appliedCoupon`, plus a toast ("Free delivery applied" or "₹X off") | `couponError = message` |
| Remove coupon | — | — | Cleared | — |
| Place order (cash) | method selected | `POST /order-online/:slug/checkout` (`#onlineCheckout`) with `{orderType, customerName, customerPhone, customerEmail?, paymentMethod, couponCode?, items[{menuItemId, name, quantity, basePrice, modifiers?}], deliveryAddress?, deliveryNotes?}`. Throttled 1/5s, 5/min, 20/h. | Success screen | See the error table below |
| Place order (Stripe) | Stripe enabled | 1. checkout, as above.<br>2. `POST /order-online/:slug/create-payment-intent` `{orderId, amount, currency, customerEmail}` (`lib/api/online-order.ts#createOnlineOrderPaymentIntent`, `checkout/+page.svelte:874`). The server ignores the client amount and charges the balance due (CUS-04, payments batch).<br>3. Load `@stripe/stripe-js` and `stripe.elements({clientSecret})`. | `step='payment'`, which mounts the Payment Element | `errorMessage` |
| Pay (Stripe card) | `payment` step | Persist the `online-pending-*` context, then `stripe.confirmPayment({elements, confirmParams:{return_url: origin+pathname}, redirect:'if_required'})` | `succeeded` → success screen. The **server settles via the Stripe webhook** (`/webhook/stripe/:businessId`), and the client doesn't call the backend. | Clears the pending context. `errorMessage`. |
| Stripe 3DS return | query params present | `stripe.retrievePaymentIntent(clientSecret)` | `succeeded` + stored context → success screen and "Payment successful!" toast | `failed`, `requires_payment_method` and others: toast and clear the context. `processing`: info toast "We will email you". `succeeded` with lost storage: a 10s toast "Payment succeeded, but we lost your session". |
| Place order (Razorpay) | Razorpay enabled | 1. checkout.<br>2. `POST /order-online/:slug/create-razorpay-order` `{orderId, amount: pricing.total, currency}` (`#createOnlineOrderRazorpayOrder`, `:947`), which returns `{orderId, amount, currency}`.<br>3. Load `checkout.razorpay.com/v1/checkout.js` and open it with `order_id`, prefill and the business name. | The handler resolves with `{razorpay_order_id, razorpay_payment_id, razorpay_signature}`. **The page persists it before anything else**, then runs the verify loop below. | Modal dismissed → "Payment cancelled". `PAYMENTS_UNAVAILABLE` (503) → blocked state. |
| Verify loop | a persisted Razorpay response | `POST /order-online/:slug/verify-razorpay-payment` `{orderId, razorpay_order_id, razorpay_payment_id, razorpay_signature}` (`#verifyOnlineOrderRazorpayPayment`, `:774`), retried with delays of `[0, 1s, 2s, 4s, 8s, 15s]`. Server-side it is idempotent on `razorpay:<payment_id>` and bound to the order via `notes.orderId` (C2). | `verified` → store `lastSettlement`, remove the pending key, show the success screen | Network error, 5xx, 408, 425 or 429: retry. After the last attempt, `razorpayConfirm='delayed'`. **A definitive 4xx** clears the pending key and throws: `PAYMENT_NOT_APPLIED` (409) → blocked state; anything else → `errorMessage`. |
| Check again | `delayed` | Re-runs the loop from the stored response | Success screen with a "Payment confirmed!" toast | As above |
| Resume after reload or crash | `online-pending-razorpay:` exists on mount | Restores the pending context, selects Razorpay, re-runs the loop | as above | as above |
| Track your order | pending token known | — | `/order/track/:token` | — |
| Back | — | — | payment → confirm → details → storefront | — |

**Checkout error handling (`handlePlaceOrder`):**

| Server answer | Handling |
|---|---|
| `PAYMENTS_UNAVAILABLE` / `PAYMENT_NOT_APPLIED` | Blocked state: the "contact the restaurant" alert, plus "Track your order" when a token exists. The Pay button is replaced. |
| 401 | Intended to reopen the sign-in modal. **In practice the shared API client has already started a redirect to the staff `/login?returnTo=…&reason=session-expired`** (`lib/api/client.ts` treats every browser 401 as a staff-session expiry). |
| 403 `PHONE_VERIFICATION_REQUIRED` | Intended to show "verify your phone". **It never matches**: the code reads `err.body.code`, but `ApiError` exposes `err.data.code`. The generic server message is shown instead. |
| Anything else | `errorMessage = err.message` |

## UI states
1. **Confirming** (`razorpayConfirm==='confirming'`): "We're confirming your payment… Please don't close this page or pay again."
2. **Delayed:** "Your payment is taking longer to confirm. If money left your account, you don't need to pay again…", with "Check again" and "Track your order". There is **no Pay button in this state.**
3. **Verifying the Stripe 3DS return:** a spinner.
4. **Success:**
   - Order number, prep-time estimate, order type, payment method label, and a "Track order" link (`/order/track/:token`) or "Order more".
   - `paymentNote`:
     - `refundRequired`: "Part of your payment will be refunded — ₹X couldn't be applied… the restaurant will refund it."
     - `balanceDue` (`paymentStatus==='partial'`): "Balance still due — ₹X… the restaurant will collect it."
5. **Form**, in three steps:
   - **Details:**
     - Contact fields and the order type.
     - For delivery: saved-address chips plus a free-text address and notes, and a delivery-zone info list (name, fee or "free", ~minutes) with "Delivery fee will be confirmed after order placement based on your zone".
     - Payment method cards, with a "test mode" note when the gateway `mode==='test'`, or "No payment methods are configured".
   - **Confirm:** a summary, the coupon box, subtotal, discount (or "Free delivery"), total, and "Taxes will be added to the final total".
   - **Payment:** the Stripe Payment Element.
   - An error banner, or the blocked alert, sits above the Place button.

## Realtime
None. Settlement relies on the verify call or the gateway webhooks.

## Validation rules
- Name: required.
- Phone: `^\+?[\d\s-]{7,20}$`.
- Email: optional, and checked against the regex when present.
- Delivery address: required when `orderType==='delivery'`.
- A payment method must be selected. The cart must not be empty.
- Server-side:
  - Settings gates (enabled, accepted order type, accepted payment method).
  - Per-phone spam limit (3 per 10 min).
  - Plan order limit.
  - Reprice.
  - `minOrderAmount`.
  - Coupon re-validation under a lock (CUS-18, fixed).
  - Tax added.
  - **No delivery fee, zone or hours check** (CUS-14, queued).

## Navigation
- **Reached from:** the storefront.
- **Links / goes to:**
  - `/order/track/:trackingToken` ([order tracking](../../../(order)/order/track/[trackingToken]/page.md)).
  - The storefront.
  - Google OAuth.
  - The Stripe 3DS redirect (back here).

## Known issues and rebuild notes
- **Customer 401s go to the staff login.** The rebuild's API client must tell customer routes (`/order-online/*`, `/customer-auth/*`) apart from staff routes, and reopen customer sign-in on a 401. See [global/](../../../../global/).
- **Read error codes from one place.** Fix the `PHONE_VERIFICATION_REQUIRED` check (`data.code`, not `body.code`).
- **Duplicate orders on payment retry.**
  - Every "Place order" calls `POST /checkout` again. A dismissed Razorpay modal, a failed Stripe card, or going back from the payment step and placing again each creates **another** `pending_approval` order.
  - Reuse `pendingOrderId` and only create the payment again, or send an idempotency key.
- **The total shown isn't the total charged.** The client shows the subtotal minus the coupon and says "taxes will be added". The server adds tax and service charge (FIX-LOG GST decision).
  - The rebuild should show a server quote before payment. An online equivalent of `POST /business/:businessId/orders/quote` is needed, because no public quote route exists.
- **Delivery fee and zones:** fees are listed but never charged, and the address isn't checked against zones (CUS-14, CUS-15 polygon bug; both queued). The current UI copy "fee confirmed after placement" papers over this.
- **Stripe:** the success screen trusts the client `succeeded` status, and settlement is webhook-only. The rebuild should show the same "confirming payment" state until the order reads paid, and never re-offer Pay for a `succeeded` or `processing` intent. Stripe and Dodo settlement are part of the payments batch, which is still in rework.
- **Dodo** (`paymentMethods.dodo`) isn't offered online, only on QR and the tracker. Decide whether online checkout should support it.
- **Phone OTP:** CUS-06/07/08 (queued) make phone verification unusable in production today. Until the backend lands, the gate must not be the only path.
- **Guest checkout:** with `authEnabled=false`, any typed phone attaches the order to that person's `Customer` (CUS-33). That is a backend concern, but don't show loyalty or account data from a guest checkout.
- The cart is only revalidated by the server. Show item-level errors when the server rejects an unavailable or repriced item, rather than a single message.
- The 3DS return and the Razorpay resume both depend on sessionStorage, so they are lost in a new tab. The verify retry is safe because the Razorpay webhook settles regardless (C2). Keep that guarantee in the copy.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `ORDER-ONLINE-SLUG-CHECKOUT-MF-01` | P0 | Duplicate orders on retry: every "Place order" calls `POST /checkout` again (dismissed Razorpay modal, failed card, back-and-place) | Reuse `pendingOrderId` and only recreate the payment; send one idempotency key per checkout attempt | FIX-LOG queued "Idempotent order creation" |
| `ORDER-ONLINE-SLUG-CHECKOUT-MF-02` | P0 | Total shown excludes tax and service charge ("taxes will be added") | Show a server quote before payment; block if it fails | needs backend work (no public quote route) |
| `ORDER-ONLINE-SLUG-CHECKOUT-MF-03` | P0 | Delivery fee listed but never charged; address not checked against zones; polygon test has swapped axes | Charge the zone fee in the quote and order; reject out-of-zone addresses | CUS-14, CUS-15 (queued) |
| `ORDER-ONLINE-SLUG-CHECKOUT-MF-04` | P0 | Customer 401 redirects to the staff `/login` before the page can reopen customer sign-in | Customer client reopens the storefront sign-in | `lib/api/client.ts:34-38` |
| `ORDER-ONLINE-SLUG-CHECKOUT-MF-05` | P0 | Phone verification unusable: OTP only logged to console, new phones 500, bind 500s without `updatePhoneNumber:true`; `PHONE_VERIFICATION_REQUIRED` check never matches | Read `err.data.code`; send `updatePhoneNumber:true`; do not make the gate the only path until CUS-07/08 land | CUS-06/07/08 (queued); `checkout/+page.svelte:461` |
| `ORDER-ONLINE-SLUG-CHECKOUT-MF-06` | P1 | Store hours not enforced at checkout | Block when closed | CUS-14 |
| `ORDER-ONLINE-SLUG-CHECKOUT-MF-07` | P1 | Stripe success trusts client `succeeded`; settlement is webhook-only | "Confirming payment" until the order reads paid; never re-offer Pay for `succeeded`/`processing` | CUS-05 (payments batch rework) |
| `ORDER-ONLINE-SLUG-CHECKOUT-MF-08` | P1 | Server rejections shown as one message | Item-level errors for unavailable or repriced items | order-item-contract.md |
| `ORDER-ONLINE-SLUG-CHECKOUT-MF-09` | P1 | Pending-payment recovery lives in sessionStorage, lost in a new tab | Recover by server order id | [client-storage.md](../../../../global/client-storage.md) |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `ORDER-ONLINE-SLUG-CHECKOUT-SA-01` | P0 | Idempotency key on `POST /order-online/:slug/checkout` | needs backend work | FIX-LOG queued |
| `ORDER-ONLINE-SLUG-CHECKOUT-SA-02` | P0 | Public quote endpoint (items, coupon, order type, zone) | needs backend work | README rebuild requirements |
| `ORDER-ONLINE-SLUG-CHECKOUT-SA-03` | P1 | Refund/balance states on success: `refundRequired`, `balanceDue`, later `partially_refunded`/`refunded` | existing (`lastSettlement`, tracking `paymentStatus`) | FIX-LOG decision 2026-10-05 |
| `ORDER-ONLINE-SLUG-CHECKOUT-SA-04` | P1 | Order item contract for the online payload | POS contract exists; online path needs backend work (CUS-17) | `order-item-contract.md` |
