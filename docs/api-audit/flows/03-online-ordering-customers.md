# 03 — End-customer & Online Ordering: flows, state machines, findings

Scope: `customer-auth` (separate Better Auth instance, OTP limiter, `/customer-auth/me`, retention cron), `customer-order` (QR self-order `public/order/*` + online storefront `order-online/*`), `delivery` (+public tracking), `review`, `loyalty` (+2 crons), `notification` (`OrderNotificationListener`). Endpoint list taken from `01-ENDPOINT-INVENTORY.md`. Everything below comes from reading the code on `feat/customer-auth` (2026-10-05). Nothing was executed against a running server. **CONFIRMED** means the code path was read end to end. **SUSPECTED** means the outcome depends on runtime or deployment details.

Paths are relative to `backend/` unless prefixed `frontend/`.

---

## 1. Overview

### 1.1 Platform facts as they apply here (re-verified)

| Fact | Reality in code | Consequence for this domain |
|---|---|---|
| Global guard order | `MaintenanceGuard → CodedThrottlerGuard → AuthGuard(@thallesp, staff Better Auth) → RolesGuard → BusinessAccessGuard → FeatureAccessGuard` (`src/app.module.ts:180-230`) | The staff `AuthGuard` runs on **every** route. It returns early only for `PUBLIC` (`@AllowAnonymous`) or `OPTIONAL` (with no session) metadata (`node_modules/@thallesp/nestjs-better-auth/dist/index.mjs:194-214`). Customer-only routes that lack `@AllowAnonymous` are therefore 401 for customers (CUS-01). |
| Throttler limits | Actual defaults are **15/1s, 100/10s, 300/60s** (`src/app.module.ts:75-91`), not 3/20/100. In-memory storage (no Redis storage configured). Tracker is `req.ip`. | Every per-route `@Throttle` below is per instance, per IP, and resets on deploy. |
| Client IP | Express `trust proxy` = `TRUST_PROXY \|\| 'loopback'` (`src/main.ts:104-111`). OTP limiter uses `resolveClientIp`, which trusts `CF-Connecting-IP` unconditionally (`src/lib/common/utils/client-ip.util.ts:56-58`). Better Auth's own limiter reads `X-Forwarded-For` with no `trustedProxies` (`@better-auth/core/dist/utils/ip.mjs:172-217`). | See CUS-26. |
| HttpCacheInterceptor | Opt-in only, via `@HttpCacheTTL` (`src/lib/common/interceptors/http-cache.interceptor.ts:42-50`). **No endpoint in this domain sets it.** | No server-side stale or personalized cache risk. Menu availability is always live, but every public menu hit does a full JSON load plus `groupBy`. The client-side PWA cache is a separate issue (CUS-25). |
| Customer auth mount | `app.use('/api/customer-auth', createCustomerAuthRequestMiddleware(), toNodeHandler(customerAuth))` (`src/main.ts:125-131`). Runs outside Nest: no Nest throttler, guards or filters. | Only Better Auth's own limiter (`rateLimit.enabled ?? isProduction`, memory, `/phone-number*` = 10/60s) plus `CustomerOtpRateLimiter` apply. |
| Identity domains | `EndCustomer` (global, plaintext phone/email, `EndCustomerAddress` plaintext) ↔ per-restaurant `Customer` (AES-256-GCM + `phoneIndex`). Linked by `Customer.endCustomerId` via `CustomerLinkerService`. | Crossings: CUS-09, CUS-19, CUS-27, CUS-32. |

### 1.2 State machine — Order (online / QR orders)

Order status transitions live only in `OrderService.updateOrderStatus` (`src/modules/order/order.service.ts:937-946`). Staff call it via `PATCH /business/:businessId/orders/:orderId/status` (STAFF+).

| From | To | Trigger | Side effects |
|---|---|---|---|
| (none) | `pending_approval` | `POST /order-online/:slug/checkout` (`online-order.service.ts:863`), `POST /public/order/:slug/place` (`customer-order.service.ts:~556`) | Order + coupon redemption + audit row in one tx. `incrementOrderUsage` runs after the tx. WS `order:created`. **No `order.created` EventEmitter event**, so the order-events queue and outbox are bypassed. |
| `pending_approval` | `active` (approve) | staff PATCH status | `timestamps.confirmedAt`. Emits `order.status_changed`, which sends SMS "confirmed". **Payment status is not checked**, so unpaid prepaid-method orders can be approved. |
| `pending_approval` | `cancelled` (reject) | staff PATCH status | SMS "cancelled: <reason>". **No refund, no coupon release** (CUS-13). |
| `active` | `preparing` / `completed` / `cancelled` | staff | — |
| `preparing` | `ready` / `cancelled` | staff | SMS on `ready` |
| `ready` | `serving` / `completed` / `cancelled` | staff | SMS on `serving` ("out for delivery", delivery orders only) |
| `serving` | `completed` / `cancelled` | staff | — |
| any → `completed` | staff | Inventory deduction (in tx). Emits `order.status_changed` + `order.completed`. Inline `awardPointsForOrder` and queued job both fire (CUS-11). |
| `completed` / `cancelled` | (none) | — | Terminal. **`refunded` is declared but no transition reaches it.** |
| `pending_approval` (forever) | (none) | **No timeout or auto-cancel cron exists** | CUS-13 |
| Customer cancel | (none) | **No endpoint** | CUS-13 |

`paymentStatus` (separate field):

| From → To | Who | Verified? |
|---|---|---|
| `pending → paid` | `POST /public/order/track/:token/payment` (anonymous) | **No.** Self-declared (CUS-02). |
| `pending → paid` | `POST /order-online/:slug/verify-razorpay-payment` (anonymous) | Signature only, not bound to the order (CUS-03) |
| `pending → paid` | Dodo webhook `payment.succeeded` with `metadata.payment_type=customer_order` (`dodo-webhook.controller.ts:288-380`) | Yes (signed webhook, server-created checkout amount) |
| `pending → paid` | Stripe | **Never.** The webhook only logs `payment_intent.succeeded` (CUS-05). |
| `partial` | `createCustomerPayment` | Unreachable in practice (it always pays the full total) |

### 1.3 State machine — Delivery (`delivery.service.ts:11-18`)

| From | To | Trigger | Notes |
|---|---|---|---|
| (none) | `assigned` | `POST /business/:id/delivery/assign` (MANAGER+) | Driver set `busy` in the same array-tx. `pending` is never used. Phone, name and fee copied from **non-existent order columns**, so they are empty (CUS-16). |
| `assigned` | `picked_up` / `failed` | `PATCH /business/:id/delivery/:id/status` (STAFF+) | — |
| `picked_up` | `in_transit` / `failed` | same | — |
| `in_transit` | `delivered` / `failed` | same | Driver set `available` |
| `delivered` / `failed` | (none) | — | Terminal. No re-assign path. Order status is **not** updated and no customer notification is sent. |

### 1.4 State machine — OTP / customer session (Better Auth `phone-number` plugin v1.6.23)

| Step | Endpoint | Behaviour (code) |
|---|---|---|
| Request OTP | `POST /api/customer-auth/phone-number/send-otp` | Origin check (middleware). `phoneNumberValidator` (libphonenumber, region `DEFAULT_PHONE_REGION`=IN). Then **`createVerificationValue({value: code+':0', identifier: rawPhone, expiresAt: +300s})` runs BEFORE `sendOTP`** (`node_modules/better-auth/dist/plugins/phone-number/routes.mjs:146-160`). `sendOTP` then runs `CustomerOtpRateLimiter.assertCanSend` (3/h, 10/day per E.164 phone, 5/h per IP) and the console sender. |
| Verify | `POST /api/customer-auth/phone-number/verify` | Latest verification row by identifier (raw string). Expired → delete + `OTP_EXPIRED`. Attempt counter ≥5 → `TOO_MANY_ATTEMPTS`. Wrong code → re-insert with attempts+1. Right code → find `EndCustomer` by **raw** phone. If none: no `signUpOnVerification` configured, so **500 `FAILED_TO_UPDATE_USER`** (CUS-08). If found: `phoneNumberVerified=true`, create session (30d, rolling daily refresh), cookie `customer.session_token`. |
| Google | `/api/customer-auth/sign-in/social` → `/callback/google` | Creates an `EndCustomer` with no phone. |
| Bind phone | (intended) verify + `updatePhoneNumber:true` | The frontend `PhoneVerifyGate` does **not** send `updatePhoneNumber` (`frontend/src/lib/components/customer-auth/PhoneOtpForm.svelte:69`), so it falls into the path above. |
| `/update-user {phoneNumber}` | — | Blocked by the plugin's before-hook (`PHONE_NUMBER_CANNOT_BE_UPDATED`). Good. |
| Sessions list/revoke | `GET /customer-auth/me/sessions`, `POST …/:id/revoke` | Deletes the DB row scoped by `endCustomerId`. |
| Logout | `POST /api/customer-auth/sign-out` | Better Auth default |
| Expiry purge | `EndCustomerRetentionService` cron 03:00 server time | Deletes expired sessions and verification rows |
| Erasure | `DELETE /customer-auth/me` → `deletionRequestedAt=now` → cron after 30d → `anonymizeEndCustomer` | `deletionRequestedAt` is never cleared, so it re-runs daily (CUS-20) |

### 1.5 Loyalty ledger and tiers

| Event | Code | Ledger row | Balance write |
|---|---|---|---|
| Earn on `completed` | `awardPointsForOrder` (`loyalty.service.ts:137-221`) called inline (`order.service.ts:1121`) **and** by queue (`order-events.processor.ts:66-80`) | `type=earn, orderId, expiresAt=NULL` | Absolute `points: newBalance` (read-modify-write) |
| Redeem (staff) | `POST /business/:id/loyalty/customers/:cid/redeem` → `redeemPoints` (`:223-262`) | `type=redeem`, **no orderId** | Absolute set |
| Adjust (MANAGER+) | `adjustPoints` (`:267-326`) | `type=adjust` | Absolute set |
| Referral | `POST …/referrals/:code/complete` (any member) | 2× `earn` (no orderId) | `increment` (atomic) |
| Expire | `@Cron EVERY_DAY_AT_2AM expirePoints` (`:671-735`) | `type=expire` | `decrement`. **Never matches anything**, because `expiresAt` is never set (CUS-22). |
| Tier (settings model) | `calculateTier` on every earn/adjust (`:770-792`) | — | Upgrade only: bronze→silver→gold→platinum by `lifetimePoints` |
| Tier (table model) | `@Cron '0 0 1 * *' evaluateAllTiers` → `evaluateTier` (`:416-463`) | — | Writes `tierId` + `tier = customName.toLowerCase()`. Conflicts with the settings model (CUS-30). |
| Reverse on cancel/refund | — | **None** | CUS-12 |

---

## 2. Flows

Auth legend: **ANON** = `@AllowAnonymous`. **CUST** = `CustomerAuthGuard` (requires customer session). **CHK** = `CheckoutAuthGuard` (customer session only if `settings.ordering.onlineOrdering.authEnabled`). **OPT-CUST** = `OptionalCustomerAuthGuard`. **STAFF(r)** = staff session + `@BusinessRoles`. ⚠ marks a route that is currently unreachable for customers because of CUS-01.

### F1. Browse storefront (anonymous)

| # | Call | Auth / throttle | Reads | Notes |
|---|---|---|---|---|
| 1 | `GET /api/v1/order-online/:slug/config` | ANON, 5/2s, 30/min | `restaurant.settings`, active `deliveryZone`s, Stripe/Razorpay **publishable** creds, `settings.businessHours` | 400 if `onlineOrdering.enabled=false`. Business hours are returned but never enforced. |
| 2 | `GET /api/v1/order-online/:slug/menu` | ANON, 5/2s, 30/min | `menuItem.categories` JSON, `menuItemReview.groupBy` | Filters `isAvailable!==false` and `cat.isActive!==false`, then projects safe fields |
| 3 | `GET /api/v1/order-online/:slug/items/:menuItemId/reviews` | ANON, 10/2s, 60/min | reviews with a comment, first name + last initial | — |
| 4 | `GET /api/v1/delivery/fee?businessId&lat&lng` | ANON, 5/2s, 30/min | zones by raw `businessId` | Point-in-polygon is broken (CUS-15). Nothing in checkout uses it. |
| QR | `GET /api/v1/public/order/:slug`, `GET …/:slug/menu` | ANON | gated by `selfOrderEnabled` | `/menu` returns **raw item JSON** (CUS-31) |

### F2. OTP sign-in / sign-up / Google / session

| # | Call | Notes |
|---|---|---|
| 1 | `POST /api/customer-auth/phone-number/send-otp {phoneNumber}` | Origin must be trusted (mutating plus Origin present). A code row is written even when the limiter then 429s (CUS-06). The SMS goes to the console logger only (CUS-07). |
| 2 | `POST /api/customer-auth/phone-number/verify {phoneNumber, code}` | Existing phone: session cookie. New phone: **500** (CUS-08). |
| 2′ | `GET /api/customer-auth/sign-in/social?provider=google` → callback | Creates an `EndCustomer` with no phone |
| 3 | `GET /api/customer-auth/get-session` | Rolling 30-day session. **Cached by the PWA for 30 min** (CUS-25). |
| 4 | `GET /api/v1/customer-auth/me`, `…/sessions`, `POST …/sessions/:id/revoke` | ⚠ CUST |
| 5 | `POST /api/customer-auth/sign-out` | — |

### F3. Guest vs logged-in checkout (`POST /api/v1/order-online/:slug/checkout`) ⚠

Guard: CHK. Throttle 1/5s, 5/min, 20/h per IP. Body: `OnlineOrderCheckoutDto`.

| Step | Guest (`authEnabled=false`) | Logged-in (`authEnabled=true`) |
|---|---|---|
| Guard | CHK returns true. **But the global staff `AuthGuard` already 401'd the request** (CUS-01). | Same 401. If it got through: `CustomerAuthGuard` sets `req.endCustomer`, then the `requirePhoneVerification` check. |
| Settings gate | `enabled`, `acceptsDelivery/Takeaway`, `acceptedPaymentMethods` | same |
| Spam | in-memory per-(business, E.164 phone) 3/10min (`online-order.service.ts:521-544`) | same |
| Plan limit | `usageTrackingService.checkOrderLimit` | same |
| Reprice | base price must equal menu ±0.01. Modifier prices checked **only when the submitted id/name matches a known modifier** (CUS-17). `isAvailable` checked. **Category active, stock and hours not checked.** | same |
| Min order | `subtotal >= minOrderAmount` | same |
| Customer | Find by `phoneIndex` (E.164), else create an encrypted `Customer` (`createdBy=online_order`). Any typed phone attaches to that person's record (CUS-33). | `CustomerLinkerService.findOrLinkCustomer`: verified phone or typed `contactPhone`. Creates (encrypted), reuses, auto-links a walk-in only when the phone is verified, else 409 if the record is linked to another account. |
| Coupon | `validateAndCompute` with `endCustomerId=undefined`, so **perCustomerLimit is skipped** and `isFirstOrder` is decided by typed phone (CUS-18) | with `endCustomerId` |
| Tax | `calculateTaxForOrder` (errors swallowed, so a failure means zero tax) | same |
| Delivery fee | **Not computed or charged.** Zones and radius not checked (CUS-14). | same |
| Write (1 tx) | `order.create(status=pending_approval, paymentStatus=pending, customerInfo{name,phone,email,trackingToken,paymentMethod} plaintext)`, `couponRedemption.create` + `coupon.redemptionCount++`, `auditLog.create` | same |
| After tx | `incrementOrderUsage` (outside tx), WS `order:created` | same |
| Response | order summary + `trackingToken` (uuid v4) | same |

### F4. Online payment → approval → fulfilment → tracking

| # | Call | Auth | Effect / gaps |
|---|---|---|---|
| 1a | `POST /api/v1/order-online/:slug/create-razorpay-order {orderId, amount, currency}` ⚠ | CHK | Order must be in the business and `paymentStatus=pending`. Amount must equal `pricing.total` ±0.01. **Currency is client-supplied.** Nothing is persisted (Razorpay order id is not stored on the order). |
| 1b | Razorpay checkout (client) → `POST /api/v1/order-online/:slug/verify-razorpay-payment {orderId, razorpay_order_id, razorpay_payment_id, razorpay_signature}` | ANON | HMAC verified with business creds, then `order.update(paymentStatus=paid, balanceDue=0)`. **No binding of `razorpay_order_id` to `orderId`, no amount re-check, no Payment row, no idempotency** (CUS-03). |
| 2a | `POST /api/v1/order-online/:slug/create-payment-intent {orderId, amount, currency, customerEmail}` ⚠ | CHK | Inline TS type, so **no ValidationPipe validation**. **Amount comes from the client** (CUS-04). |
| 2b | Stripe → `POST /webhook/stripe/:businessId` | signature | `payment_intent.succeeded` is **logged only**. The order is never marked paid (CUS-05). |
| 3 | Dodo: `POST /api/v1/public/order/pay/:trackingToken/checkout {returnUrl}` → Dodo → `POST /webhook/dodo` | ANON / signed | Server total. Webhook writes Payment + `paid` in a tx. `returnUrl` is not validated (CUS-29). |
| 3′ | `POST /api/v1/public/order/track/:trackingToken/payment {amount, method, transactionReference?}` | ANON | **Marks the order paid with no gateway proof** (CUS-02) |
| 4 | Staff `PATCH /api/v1/business/:id/orders/:orderId/status {status:'active'\|'cancelled', reason}` | STAFF+ | See §1.2. SMS from `OrderNotificationListener` (`order-notification.listener.ts:23-49`). Reject: no refund. |
| 5 | Staff `POST /api/v1/business/:id/delivery/assign {orderId, driverId}` | MANAGER+, feature `delivery` | Delivery row with **empty phone/name, fee 0** (CUS-16). The tracking token is logged and never sent to the customer. |
| 6 | Staff `PATCH /api/v1/business/:id/delivery/:id/status` | STAFF+ | Delivery state only. The order is not advanced. |
| 7 | Customer `GET /api/v1/public/order/track/:trackingToken` | ANON, 3/2s, 60/min | Unindexed JSON-path scan across **all tenants'** orders (CUS-24). Returns status, items, pricing. No PII. |
| 7′ | `GET /api/v1/delivery/track/:token` | ANON | Returns customer address and name, plus **driver name and phone**. Token never expires. |

### F5. Customer cancels

**There is no customer cancellation endpoint** in any controller. Only staff can cancel (CUS-13).

### F6. Loyalty earn → redeem → expiry cron → monthly cron

| # | Trigger | Code | Notes |
|---|---|---|---|
| 1 | Order → `completed` | inline `awardPointsForOrder` + queued `order.completed` job | Non-atomic idempotency (CUS-11). Points use the **pre-discount** `pricing.subtotal`. Requires `settings.loyalty.enabled`, not the `loyalty` feature flag. |
| 2 | Customer views balance | `GET /api/v1/customer-auth/me/loyalty` ⚠ | Lists every linked `Customer` with a `loyaltyAccount` |
| 3 | Staff redeems | `POST /api/v1/business/:id/loyalty/customers/:cid/redeem {points}` (STAFF+) | Returns `discountAmount`, which is **not attached to any order**. Read-check-set outside tx, so double spend (CUS-10). There is no customer-side redemption at online checkout. |
| 4 | 02:00 daily | `expirePoints` | No-op today (`expiresAt` never set). If ever enabled: stale balance leads to negative balances, plus duplicate runs per instance (CUS-22). |
| 5 | 00:00 1st of month | `evaluateAllTiers` | Idempotent, upgrade-only, no compounding. Loads all accounts per business with no batching. Conflicts with the settings tiers (CUS-30). |

### F7. Review after order

| # | Call | Auth | Checks |
|---|---|---|---|
| 1 | `POST /api/v1/order-online/:slug/reviews {orderId, menuItemId, rating(int 1-5), comment≤1000}` ⚠ | CUST, 3/2s, 15/min | Order in restaurant with `status='completed'`, `order.customer.endCustomerId === me`, item in order. **Upsert** on (restaurant, item, endCustomer), so one review per item and re-submits edit it. Good. |
| 2 | `GET /api/v1/order-online/:slug/me/reviews` ⚠ | CUST | — |
| 3 | `POST /api/v1/public/order/track/:trackingToken/feedback {rating, comment}` | ANON, 1/5s, 3/min | Order status in `completed\|serving\|ready`, no prior feedback. **Body has no DTO** (CUS-28). |
| 4 | Staff `GET/DELETE /api/v1/business/:id/reviews[/:id]` | MANAGER+ | Tenant-scoped |

### F8. Account deletion / data export ⚠

| # | Call | Effect |
|---|---|---|
| 1 | `POST /api/v1/customer-auth/me/export` (3/min) | JSON: profile, session metadata, per-business loyalty, ≤10k orders (items, pricing). **Omits saved addresses, the per-restaurant Customer PII, delivery addresses, reviews and coupon redemptions** (CUS-21). |
| 2 | `DELETE /api/v1/customer-auth/me` (3/min) | Sets `deletionRequestedAt`. Sessions stay live. The message says "sign in again to cancel", but sign-in does not cancel. |
| 3 | `POST /api/v1/customer-auth/me/cancel-deletion` | Clears the flag |
| 4 | Cron 03:00 (`end-customer-retention.service.ts:25-67`) | After 30d `anonymizeEndCustomer` (cross-tenant tx): redacts EndCustomer and linked Customers, deletes sessions and accounts. **Leaves EndCustomerAddress, Order.customerInfo/deliveryAddress, Delivery rows, notification_log and reviews.** Re-runs daily (CUS-19, CUS-20). |

### F9. Addresses / reorder ⚠

`GET/POST/PATCH/DELETE /api/v1/customer-auth/me/addresses[/:id]`, `POST …/:id/default`, `POST /api/v1/customer-auth/me/orders/:orderId/reorder`. All are scoped by `endCustomerId` (`assertOwnedAddress`, reorder checks `customer.endCustomerId`), so there is no IDOR. No cap on address count.

---

## 3. Findings

Severity: **Critical** = exploitable money loss or total launch blocker. **High** = security or PII exposure, or a core flow broken. **Medium** = correctness or abuse with bounded impact. **Low/Info** = hygiene.

### Critical

| ID | Sev | Status | Location | Failure scenario | One-line fix | Suggested test |
|---|---|---|---|---|---|---|
| CUS-01 | Critical | CONFIRMED | `customer-auth/customer-me.controller.ts:23-24` (all 14 routes); `customer-order/online-order.controller.ts:229-230, 259-260, 278-279`; `review/review.controller.ts:35-36, 50-51` | These routes have `@UseGuards(Customer/CheckoutAuthGuard)` but no `@AllowAnonymous()`. The global staff `AuthGuard` runs first and 401s any request without a **staff** session. Online checkout (guest and logged-in), payment-intent, razorpay-order, every `/me` route and review submission are unreachable for real customers. They only work by accident when a staff user is logged in on the same cookie domain. | Add `@AllowAnonymous()` at class level on `CustomerMeController` and on the 5 handler-level routes (the customer guards still enforce identity). | e2e: boot `AppModule`, call `POST /order-online/:slug/checkout` with no cookies (expect 201) and `GET /customer-auth/me` with only `customer.session_token` (expect 200). |
| CUS-02 | Critical | CONFIRMED | `customer-order/customer-order.service.ts:645-722` (`createCustomerPayment`), route `customer-order.controller.ts:75-86` | Anyone holding the tracking token (the customer themselves) POSTs `{amount: <total>, method:'upi'}`. Code sets `paymentStatus='paid'`, `balanceDue=0` unconditionally (`:705-716`), with `status='completed'` when any `transactionReference` string is given. Self-declared payment: the kitchen sees PAID for unpaid orders, on both QR and online orders. | Delete the endpoint, or make it create a `pending` claim that does not change `order.paymentStatus` until staff or a gateway confirms. | unit: call with an arbitrary reference and assert the order is still `pending`. |
| CUS-03 | Critical | CONFIRMED | `customer-order/online-order.service.ts:468-515` | 1) Create order A (cheap) and order B (expensive). 2) Pay A's Razorpay order genuinely. 3) Call `verify-razorpay-payment` with `orderId=B` and A's `razorpay_order_id/payment_id/signature`. The signature is valid for the business, so B is marked paid. The same triple can mark unlimited orders paid. No Payment row or audit is written, and nothing is idempotent. | Persist `razorpayOrderId` on the order in `createOnlineRazorpayOrder`, require `dto.razorpay_order_id === order.razorpayOrderId`, fetch the payment amount from Razorpay (or rely on the webhook), write the Payment row and order update in one tx, and enforce a unique `gatewayTransactionId`. | unit: verify with a mismatched order id → 400. Replaying the same payment id → 409. |

### High

| ID | Sev | Status | Location | Failure scenario | One-line fix | Suggested test |
|---|---|---|---|---|---|---|
| CUS-04 | High | CONFIRMED | `online-order.service.ts:379-418`, controller `:265-276` (inline type, no DTO) | `create-payment-intent` uses `dto.amount`/`dto.currency` straight from the client. The customer creates a ₹1 intent for a ₹2,000 order. The frontend shows success. Unlike Razorpay (`:441-444`), there is no anti-tamper check. | Ignore the client amount and use `order.pricing.total` + `order.currency`. Add a class-validator DTO. | unit: a client amount differing from the total yields an intent at the server total. |
| CUS-05 | High | CONFIRMED | `payment/stripe/stripe-webhook.controller.ts:114-116` | `payment_intent.succeeded` only logs. Stripe-paid online orders stay `paymentStatus=pending` forever, so staff reject or chase paid customers. `charge.refunded` is also a no-op. | Handle `succeeded` by matching `metadata.orderId` + business, checking `amount_received === total`, and writing Payment + `paid` in a tx, idempotent on `eventId`. | unit with a signed fixture event. |
| CUS-06 | High | CONFIRMED | `node_modules/better-auth/dist/plugins/phone-number/routes.mjs:146-160` + `src/lib/auth/customer-auth.config.ts:123-136` | The verification row (`code:0`) is written **before** `sendOTP` runs the limiter. A rate-limited send still rotates the code and resets the 5-attempt counter. The per-phone 3/h and 10/day caps therefore do not bound guesses. The only bound is Better Auth's 10/min per IP (production only, in memory). A botnet can grind a 6-digit code (each send gives ≈5 guesses), which is account takeover of any phone-registered customer. Separately, spamming send-otp invalidates the victim's real code (lockout). | Enforce `CustomerOtpRateLimiter` in `createCustomerAuthRequestMiddleware` for `POST /phone-number/send-otp` **before** the handler (parse `phoneNumber`). Add a per-phone verify-attempt cap (for example 10/h) in the middleware for `/phone-number/verify`. | Integration: 4th send-otp in an hour returns 429 and the `end_customer_verification` row is unchanged. 6th wrong verify within an hour returns 429. |
| CUS-07 | High | CONFIRMED | `src/lib/sms/sms.module.ts:5-14`, `console-sms-sender.ts:9` | The only `SmsSender` is console, also selected for unknown values. In production every OTP is logged as `[SMS→+91…] Your verification code is 123456` (full phone and code) and never delivered. Anyone with log access can sign in as any customer. Phone login does not work for real users. | Throw at boot when `NODE_ENV=production && SMS_SENDER` resolves to console. Ship a real provider, or hide the phone tab while `authEnabled`/phone is unavailable. | unit: sms.module with `NODE_ENV=production` throws. |
| CUS-08 | High | CONFIRMED | `customer-auth.config.ts:105-153` (no `signUpOnVerification`); Better Auth `routes.mjs:303-334`; `frontend/src/lib/components/customer-auth/PhoneOtpForm.svelte:69`, `PhoneVerifyGate.svelte:35-39` | (a) A new phone number cannot sign up: correct OTP leads to `user` not found and a **500 `FAILED_TO_UPDATE_USER`**. (b) The Google→phone bind omits `updatePhoneNumber:true` and hits the same 500. With `requirePhoneVerification` on, nobody can check out. (c) Better Auth stores and looks up the **raw** phone string, so `9876543210` and `+919876543210` are separate identities and OTP identifiers. | Add `signUpOnVerification: { getTempEmail: p => \`${p}@phone.invalid\` }`. Normalize `phoneNumber` to E.164 in the request middleware before Better Auth sees it. Pass `updatePhoneNumber: true` in the bind flow. | e2e: new phone send+verify returns 200 with a session. Bind on a Google session sets the phone on the same user. `0987…` and `+91987…` resolve to one user. |
| CUS-09 | High | CONFIRMED | `customer-order/customer-order.service.ts:446-465`, cooldown key `:329` | The QR self-order path writes **plaintext `phone`** into the encrypted `Customer` model with no `phoneIndex`, not normalized, looked up via `restaurantId_phone` on the raw string. This breaks the AES/blind-index contract (CLAUDE.md), creates duplicates of encrypted POS customers (split loyalty and history), and leaves the record invisible to `phoneIndex` searches. The cooldown is keyed on the raw string and bypassed by reformatting. | Reuse the online-checkout lookup/create (`customerPhoneIndex` + `buildEncryptedCustomerPii`) and `phoneKey()` for the cooldown. | unit: place order then assert `prisma.customer.create` receives encrypted phone + `phoneIndex`. Second order with `+91` prefix reuses the same row. |
| CUS-10 | High | CONFIRMED | `loyalty/loyalty.service.ts:223-262` (redeem), `:190-199` (earn), `:290-299` (adjust) | Balance check and new balance are computed **outside** the tx, then written as an absolute value. Two concurrent redeems of 100 against a balance of 100 both pass and both write 0: 200 points of discount issued. A concurrent earn plus redeem loses one update. | `tx.loyaltyAccount.updateMany({where:{id, points:{gte:n}}, data:{points:{decrement:n}}})`. If count is 0, throw. Use `increment` for earn and adjust. | unit: two parallel `redeemPoints` with a shared mock; only one succeeds. |
| CUS-11 | High | CONFIRMED (race) | `order/order.service.ts:1121-1126` (inline), `lib/queues/order-events.processor.ts:66-80` (job), idempotency `loyalty.service.ts:149-156` | Every completion triggers two `awardPointsForOrder` calls. The `findFirst(orderId, earn)` check is not atomic and there is no unique constraint, so both can insert and the customer gets double points. `order.status_changed(completed)` also re-runs analytics a second time. | Partial unique index `loyalty_transactions(order_id) WHERE type='earn'`. Catch P2002. Drop the inline call. | unit: run the award twice concurrently against a DB, expect one earn row. |
| CUS-13 | High | CONFIRMED | `order.service.ts:937-946`; no cron/endpoint (grep `@Cron`, `pending_approval`) | Incomplete flows: (a) **no auto-cancel/timeout** for `pending_approval`, so unattended stores leave customers waiting forever. (b) **Reject or cancel of a prepaid order issues no refund** (Razorpay/Dodo) and nobody is prompted to refund. (c) **No customer cancel endpoint.** (d) Approve doesn't check `paymentStatus`, so an abandoned-payment order (`paymentMethod=razorpay`, still `pending`) can be cooked. (e) The `refunded` state is unreachable. | Add a cron that auto-cancels `pending_approval` older than N minutes with an SMS. On cancel of a `paid` order, create a refund (or a "refund required" task). Add `POST /public/order/track/:token/cancel` allowed only while `pending_approval`. Block approve when `acceptedPaymentMethods` requires prepay and the order is unpaid. | e2e for each path. |
| CUS-19 | High | CONFIRMED | `customer-auth/end-customer-anonymization.service.ts:59-121` | GDPR erasure leaves plaintext PII: `EndCustomerAddress` rows (name, phone, full address, lat/lng) are **not deleted**. `Order.customerInfo` (name/phone/email), `Order.deliveryAddress`, `Delivery.customerAddress/Name`, `notification_log.recipient/body` and review `endCustomerId` linkage remain. Sessions are not revoked at request time. | In the same tx: `endCustomerAddress.deleteMany`, redact `customerInfo`/`deliveryAddress` on orders of the linked customers, redact deliveries and notification logs. Revoke sessions on request. | unit: after anonymize, assert `endCustomerAddress.deleteMany` and order redaction were called. |

### Medium

| ID | Sev | Status | Location | Failure scenario | One-line fix | Suggested test |
|---|---|---|---|---|---|---|
| CUS-12 | Medium | CONFIRMED | `loyalty.service.ts` (no reverse type), `order.service.ts` cancel path, `coupon.service.ts:230-250` | Points earned on a completed order that is later refunded (`POST /payments/:id/refund`) are never clawed back. Coupon redemptions on cancelled or rejected orders are never released, which burns `totalRedemptionLimit` and `perCustomerLimit`. Points are computed on the pre-coupon subtotal. | On refund or cancel, write a `reverse` ledger row and delete or flag the coupon redemption. Base earn on `subtotal - discountAmount`. | unit for refund → reverse. |
| CUS-14 | Medium | CONFIRMED | `online-order.service.ts:546-905` (no zone/fee/hours), `:791-795` | Delivery orders never include a delivery fee in `pricing.total`, so the payment amount omits it ("settled out of band"). There is no check that the address lies inside a zone or radius, no zone `minOrderAmount`, and **no business-hours or closed check**, so a store gets orders at 3 AM. Delivery is accepted from anywhere. | Require `deliveryLat/Lng` (or a saved address id), resolve the zone server-side, add the fee to pricing, reject outside a zone or outside `businessHours` (in the business timezone). | unit: outside-zone → 400. After hours → 400. Fee included in total. |
| CUS-15 | Medium | CONFIRMED | `delivery/delivery-zone.service.ts:119-140` | Polygons are documented and entered as `[lat,lng]` (`frontend/…/delivery/zones/+page.svelte:110`). The ray cast destructures `[yi,xi]` = `[lat,lng]` and then compares `yi > lng` and `lat < …xi`, so the axes are swapped. For realistic coordinates every point tests outside: `/delivery/fee` and MCP `findZoneForPoint` always say "not available". | Use `(yi > lat) !== (yj > lat) && lng < (xj-xi)*(lat-yi)/(yj-yi)+xi` with `[yi,xi]=[lat,lng]`. | unit: square lat 10..11, lng 76..77, point (10.5, 76.5) is inside. |
| CUS-16 | Medium | CONFIRMED | `delivery/delivery.service.ts:79-137` | `assignDelivery` reads `order.customerPhone/customerName/deliveryFee`, which are not Order columns (data lives in `customerInfo` JSON), so the delivery has `customerPhone=''`, `customerName=null`, `deliveryFee=0`. There is no check of `orderType==='delivery'`, order status, or an existing active delivery (duplicates possible). The driver `busy` check races. The tracking token is logged (`:133`). Delivery status never advances the order or notifies the customer. The customer never receives the delivery tracking token. `failed` is terminal with no reassign. | Read from `customerInfo`. Validate type and status. Add a unique active delivery per order. Emit an event that updates the order (`serving`/`completed`) and SMSes the tracking link. Remove the token from logs. | unit: assign copies phone and name from `customerInfo`. A second assign → 409. |
| CUS-17 | Medium | CONFIRMED | `online-order.service.ts:76-125, 644-650`; same in `customer-order.service.ts:40-92, 436-442` | Modifier repricing only rejects a **mismatched price for a known modifier**. An add-on, size or spice with an unknown id **and** name (for example `"Large "`), or any modifier on an item whose menu entry has no `modifiers`, is accepted at the client price (≥0, so free). The kitchen sees the label anyway. Inactive categories, `@IsNumber` fractional quantities (1.5) and stock are not checked. | Reject any submitted modifier not found in the menu definition and always use the server price. Use `@IsInt` for quantity. Check `category.isActive`. | unit: unknown add-on → 400. Item without modifiers plus a submitted size → 400. |
| CUS-18 | Medium | CONFIRMED | `coupon/coupon.service.ts:198-219`, `online-order.service.ts:742-755` | Guest checkout passes `endCustomerId=undefined`, so `perCustomerLimit` is **skipped**. `firstOrderOnly` is evaluated against the typed phone, so a new phone number each time gives unlimited "first order" coupons. `totalRedemptionLimit` is check-then-increment with no conditional update, so concurrent checkouts oversell. | For guests, count redemptions by the `customerId` (phone) as well. Make the increment conditional (`updateMany where redemptionCount < limit`, inside the order tx). Consider requiring auth for `firstOrderOnly` coupons. | unit: guest second use of a perCustomerLimit=1 coupon with the same phone → 400. |
| CUS-22 | Medium | CONFIRMED | `loyalty.service.ts:671-735`; `awardPointsForOrder:200-208` | (a) `expiresAt` is never set on any earn row, so the expiry cron is dead code and points never expire despite the feature existing. (b) If it is ever enabled, `deduction = min(tx.points, tx.account.points)` uses the balance loaded once for all rows. Two expiring 80-pt rows on a 100 balance deduct 160, leaving **-60**. It also ignores points already redeemed (no FIFO). (c) `@Cron` has no distributed lock. With more than one instance, both expire the same rows (`update` has no `expired:false` predicate), doubling the deduction. The same applies to `evaluateAllTiers` and the retention cron. | Set `expiresAt` from a settings `pointsExpiryDays`. Re-read the balance per row in the tx with `updateMany where expired=false`. Clamp at ≥0. Add a Redis/advisory lock to the crons. | unit: two expiring rows never produce a negative balance. Second concurrent run is a no-op. |
| CUS-23 | Medium | CONFIRMED | `loyalty/loyalty.controller.ts:200-224`, `loyalty.service.ts:523-626` | The referral generate/complete routes have **no `@BusinessRoles`**, so any member (VIEWER, ACCOUNTANT) can mint points for any customer. `processReferral` checks `status:'pending'` outside the tx and updates by id, so concurrent completes double-award. The same customer can be "referred" via many codes. Bonus is `pointsPerUnit*100` with no cap. | Add MANAGER+ roles. `updateMany({where:{id, status:'pending'}})` and check count. Make `referredCustomerId` unique per business. | unit: VIEWER → 403. Double complete → one award. |
| CUS-24 | Medium | CONFIRMED | `customer-order.service.ts:608-620, 645-660, 742-760, 809-827` | Every tracking, payment, checkout and feedback lookup does `order.findMany({where:{customerInfo:{path:['trackingToken'], equals}}})` with **no tenant filter and no index**: a sequential JSONB scan of every order on the platform per public request (60/min/IP, unthrottled across IPs). This is a DB-load DoS that gets worse as orders grow. Tokens are uuid v4, so not guessable (no IDOR). | Add an `Order.trackingToken` column with a unique index, written at create time. Backfill from JSON. | `EXPLAIN` shows an index scan. |
| CUS-25 | Medium | SUSPECTED | `frontend/vite.config.ts:103-127` | The `NetworkOnly` rule only matches `/api/auth/`. `/api/customer-auth/get-session` and `/api/v1/customer-auth/me/*` (profile, phone, addresses, orders) fall into `api-cache` (NetworkFirst, 30 min, credentials included, 10 s timeout). On a shared or kiosk device after sign-out, or on a slow network, the next user is served the previous customer's PII and session view. | Add `NetworkOnly` for `/api/customer-auth/` and `/api/v1/customer-auth/`, and send `Cache-Control: no-store` on `/me` responses. | Playwright: sign in, sign out, go offline, `/me` shows nothing. |
| CUS-26 | Medium | SUSPECTED | `lib/common/utils/client-ip.util.ts:56-58`; `docker-compose.yml:45-46`; Better Auth `ip.mjs:188` | (a) `CF-Connecting-IP` is trusted unconditionally. If the origin port (compose publishes `3000:3000`) is reachable without Cloudflare, an attacker rotates the header and bypasses the OTP per-IP 5/h. (b) Better Auth's limiter takes `X-Forwarded-For` with no `trustedProxies`. A multi-entry XFF (attacker-supplied plus CF-appended) resolves to `null`, which is a **single shared bucket** (10/min platform-wide for `/phone-number/*`). An attacker can exhaust it and block OTP for every user whose XFF also has more than one hop. | Bind the origin to 127.0.0.1 / tunnel only. Set `advanced.ipAddress.ipAddressHeaders:['cf-connecting-ip']` on the customer instance. Trust `CF-Connecting-IP` only when the socket is loopback. | Integration: send-otp with a spoofed CF header from a non-loopback socket is ignored. |
| CUS-27 | Medium | CONFIRMED | `online-order.service.ts:810-866, 875-886`; `notification.service.ts:43`; `twilio-sms.provider.ts:39,44`; `customer-order.service.ts:551` | Plaintext PII copied out of the encrypted-Customer domain: `order.customerInfo{name,phone,email}`, `auditTrail.details{customerName, deliveryAddress}`, `audit_log.details.customerName`, `notification_log.recipient`, and full phones in app logs (`SMS queued … → +91…`). CLAUDE.md: "anything that copies Customer data elsewhere must encrypt it too". | Encrypt `customerInfo.phone/email` (or store `customerId` only). Mask phones in logs to the last 4 digits. Drop the address from the audit trail. | unit: logger spy shows no full E.164 number. |

### Low / Info

| ID | Sev | Status | Location | Failure scenario | One-line fix | Suggested test |
|---|---|---|---|---|---|---|
| CUS-20 | Low | CONFIRMED | `end-customer-retention.service.ts:50-64`, `anonymization:71-83` | **Cron loop**: `deletionRequestedAt` is never cleared or marked, so every anonymized account matches `lt cutoff` again and is re-anonymized daily, forever (growing work, misleading logs). | Set `deletionRequestedAt=null, anonymizedAt=now` in the anonymize tx and filter `anonymizedAt: null`. | unit: second sweep processes 0. |
| CUS-21 | Low | CONFIRMED | `end-customer-data-export.service.ts:40-84` | The Art. 20 export omits saved addresses, the per-restaurant `Customer` PII (name/phone/email/address, decrypted), order delivery addresses, reviews and coupon redemptions. | Add those sections (decrypt `Customer`). | snapshot test of export keys. |
| CUS-28 | Low | CONFIRMED | `customer-order.controller.ts:136-141`, `customer-order.service.ts:809-858` | `submitFeedback` body is an inline type, so ValidationPipe does nothing. `rating:"abc"` passes (`NaN<1` is false) and is stored. `comment` is unbounded (up to the 5 MB body limit). The duplicate check races. | Add a DTO (`@IsInt @Min(1) @Max(5)`, `@MaxLength(1000)`). Use `updateMany where feedback IS NULL`. | unit: string rating → 400. |
| CUS-29 | Low | CONFIRMED | `customer-order.service.ts:725-737` (`payment-qr`), `:742-800` (`returnUrl`) | Anonymous callers can generate the merchant's UPI QR for **any amount and note** (phishing artefact "pay ₹5000 to Restaurant X"). Dodo `returnUrl` is not validated, so it is an open redirect after payment. | Derive the amount from a tracking token. Allowlist `returnUrl` to `frontendOrigins()`. | unit. |
| CUS-30 | Low | CONFIRMED | `loyalty.service.ts:416-463` vs `:770-792` | Two tier systems write the same `tier` column. After the monthly cron sets `tier='vip'` (custom name), `calculateTier` sees index -1 and overwrites it with a settings tier on the next earn. `evaluateTier` can downgrade an account whose `tierId` is null but whose `tier` string is gold. The monthly cron itself is idempotent (no compounding). | Pick one tier source of truth. | unit. |
| CUS-31 | Low | CONFIRMED | `customer-order.service.ts:308-316` | `GET /public/order/:slug/menu` returns raw menu item objects, including `ingredients` (inventory ids and recipe quantities), tax codes and internal flags. The online `/menu` projects properly. | Reuse the online projection. | unit: response has no `ingredients`. |
| CUS-32 | Low | CONFIRMED | `customer-auth/customer-linker.service.ts:56, 136-148, 168-181` | `phoneVerified = phoneNumber != null` ignores `phoneNumberVerified` (safe today only because Better Auth blocks `phoneNumber` on `/update-user`). The checkout 409 "already linked to another end-customer" reveals that a typed phone belongs to another account and blocks Google users who typo a phone. `assertPhoneAvailable` is dead code. | Check `phoneNumberVerified===true`. Return a generic message. | unit. |
| CUS-33 | Low | CONFIRMED | `online-order.service.ts:713-744`, `order-notification.listener.ts:26-41` | Guest checkout with someone else's phone attaches the order (and later loyalty earn) to that person's `Customer`, so it appears in their `/me/orders` once they link. Status SMSes go to the **unverified** typed phone, so a victim can be SMS-spammed once staff approve. | For guests, create or attach by phone but mark `unverified`. Send SMS only to verified or opted-in numbers. | unit. |
| CUS-34 | Low | CONFIRMED | `customer-order/*` (no `@RequireBusinessFeature`), `feature-registry.ts:123,156,183` | No feature-registry slug gates online ordering. QR ordering ignores the `qr-ordering` feature (only the `selfOrderEnabled` setting). Disabling the `delivery` feature doesn't stop delivery online orders. Disabling the `loyalty` feature doesn't stop earn (checks `settings.loyalty.enabled` only). | Check `isFeatureEnabled(business, slug)` in the public services. | unit. |
| CUS-35 | Low | CONFIRMED | `order.service.ts:924-1010` | Status update is `findFirst`, then `update` by id with no `status` predicate. Two concurrent staff clicks both pass validation, producing duplicate `order.status_changed` events (duplicate SMS, extra award attempts feeding CUS-11). | `updateMany({where:{id, status: existing.status}})` and check count. | unit. |
| CUS-36 | Low | CONFIRMED | `online-order.service.ts:521`, `customer-order.service.ts:323`, `customer-otp-rate-limiter.ts:3`, Throttler (no storage) | All abuse controls (phone cooldown, OTP limiter, Nest throttler) are in-memory maps: per instance, unbounded growth (no eviction of stale keys), reset on deploy. Fine for one instance, broken when scaled. | Redis-backed storage (`ThrottlerStorageRedisService`, shared limiter). | — |
| CUS-37 | Low | CONFIRMED | `customer-me.service.ts:72-89, 148-168` | `/me/orders` does not filter `deletedAt`, so soft-deleted orders are shown. Address count is unbounded (only 20/min throttle). Cursor is an arbitrary id with no ownership check (harmless, since `where customerId in mine` still applies). | Add `deletedAt:null` and a cap of 20 addresses. | unit. |
| CUS-38 | Info | CONFIRMED | `app.module.ts:75-91`; crons use server TZ | Throttler defaults are 15/1s, 100/10s, 300/60s. Loyalty and retention crons fire at server-local 02:00, 03:00 and the 1st at 00:00, not business TZ. No business-hours enforcement exists (see CUS-14), so business-vs-server TZ only matters for future hours logic and analytics. | Document. Use `timeZone` on `@Cron` if business-local semantics are required. | — |

**Loops checked, none found:** `OrderNotificationListener` only sends SMS and never emits events or changes status. There is no status → notify → status cycle. The monthly tier cron is upgrade-only and idempotent. OTP resend has no server-driven loop (but see CUS-06). The only repeat-processing loop is CUS-20, plus the duplicate-execution risks in CUS-11, CUS-22 and CUS-35.

**IDOR checks, all passed:** `/me/orders`, `/me/addresses/:id`, `/me/sessions/:id/revoke` and `/me/orders/:id/reorder` are scoped by `endCustomerId`. Review submit requires `order.customer.endCustomerId === me`. Tracking tokens are uuid v4 / 128-bit hex and not enumerable. The staff loyalty and delivery routes verify `restaurantId`.

---

## 4. Test scenarios to run before launch

| # | Scenario | Expected | Covers |
|---|---|---|---|
| 1 | Guest `POST /api/v1/order-online/:slug/checkout` with **no cookies** | 201 + trackingToken | CUS-01 |
| 2 | Customer-only cookie: `GET /api/v1/customer-auth/me`, `/me/orders`, `POST /order-online/:slug/reviews` | 200/201, not 401 | CUS-01 |
| 3 | `POST /public/order/track/:token/payment {amount:total, method:'upi', transactionReference:'x'}` | Order **not** marked paid | CUS-02 |
| 4 | Razorpay verify with order B id and order A's signature triple, then replay the same triple | 400 / 409 | CUS-03 |
| 5 | `create-payment-intent` with `amount: 1` for a ₹500 order | Intent amount = 50000 paise | CUS-04 |
| 6 | Stripe test-mode payment for an online order end to end | Order `paid`, Payment row exists | CUS-05 |
| 7 | 4 send-otp calls for one phone in an hour, then inspect `end_customer_verification` | 4th → 429, code unchanged | CUS-06 |
| 8 | 6 wrong verifies, then send-otp (rate-limited), then verify again | Still locked | CUS-06 |
| 9 | Production boot with `SMS_SENDER` unset | Refuses to start, or phone login disabled; no OTP in logs | CUS-07 |
| 10 | New phone: send-otp + verify | 200 + session (not 500) | CUS-08 |
| 11 | Google user binds phone via PhoneVerifyGate | Phone attached to the same EndCustomer | CUS-08 |
| 12 | Sign in as `09876543210`, then later as `+919876543210` | Same EndCustomer | CUS-08 |
| 13 | QR self-order then check the `customers` row | Encrypted phone + `phoneIndex`; no duplicate on second order with a different format | CUS-09 |
| 14 | Two parallel redeems of the full balance | One succeeds, balance ≥ 0 | CUS-10 |
| 15 | Complete an order with a linked customer and count `earn` rows | Exactly 1 | CUS-11 |
| 16 | Leave an order in `pending_approval` past the timeout | Auto-cancelled + SMS | CUS-13 |
| 17 | Pay via Razorpay, staff rejects | Refund initiated or a refund task is visible | CUS-13 |
| 18 | Customer tries to cancel while pending | Allowed (once implemented) | CUS-13 |
| 19 | Online order outside business hours / outside delivery zone | 400 | CUS-14 |
| 20 | `/delivery/fee` with a point inside a configured `[lat,lng]` zone | `available: true` | CUS-15 |
| 21 | Assign delivery, then `GET /delivery/track/:token` | Customer phone/name populated; order advances on `delivered` | CUS-16 |
| 22 | Checkout with an unknown add-on `{id:'x',name:'Extra cheese',price:0}` | 400 | CUS-17 |
| 23 | Toggle item unavailable, then checkout an already-built cart | 400 "currently unavailable" (works today, keep the test) | regression |
| 24 | Disable online ordering mid-checkout | 400 "not enabled" | regression |
| 25 | Guest uses a per-customer-limit=1 coupon twice with the same phone; 20 parallel uses of limit-10 coupon | 2nd → 400; ≤10 redemptions | CUS-18 |
| 26 | Request deletion, fast-forward 30d, run cron twice | Addresses deleted, order PII redacted, second run processes 0 | CUS-19, CUS-20 |
| 27 | Data export contents | Includes addresses and profile PII | CUS-21 |
| 28 | Two instances running crons at 02:00 | No double expiry | CUS-22 |
| 29 | VIEWER calls `POST /loyalty/referrals/:code/complete` | 403 | CUS-23 |
| 30 | `EXPLAIN` the tracking lookup on a production-size DB | Index scan | CUS-24 |
| 31 | PWA: sign in, sign out, go offline, open `/account` | No previous user data | CUS-25 |
| 32 | Hit origin `:3000` directly with a forged `CF-Connecting-IP` | Not reachable, or header ignored | CUS-26 |
| 33 | grep production logs after one OTP + one order SMS | No full phone numbers or codes | CUS-07, CUS-27 |
| 34 | Submit a review for a non-completed order / someone else's order / an item not in the order | 404 / 403 / 400 | regression |
| 35 | Spam `POST /public/order/:slug/place` from one IP (6/min) | 429 after 5 | regression |
| 36 | `submitFeedback {rating:"abc"}` | 400 | CUS-28 |
