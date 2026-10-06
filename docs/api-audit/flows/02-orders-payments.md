# 02 — Orders & Money: flows and pre-launch audit

Scope: `order` (incl. `display.controller`, `order.gateway`, order events), `payment` (+ `stripe/`, `razorpay/`, `gateways/`), `payment-credentials`, `coupon`, `tax` (+ `einvoice/`), `receipt`, `cash-drawer`, `kitchen-station`, `table`, `qr`, plus `src/lib/events/order.listener.ts`, `src/lib/queues/order-events.processor.ts`, `src/lib/queues/outbox-poller.service.ts`.
The online, QR and Dodo payment paths live in `customer-order/` and `subscription/dodo/`. They are covered here **only where they write order or payment money state**, because the "online payment → confirmation" flow can't be audited without them.

Endpoint list: `docs/api-audit/01-ENDPOINT-INVENTORY.md`. Platform facts (guard order, `BusinessAccessGuard` only checks `:businessId`, URL-only HTTP cache) are taken from the audit brief and not re-derived here.

> **Webhook routes:** the Razorpay webhooks are `POST /webhook/razorpay` and `POST /webhook/razorpay/:businessId` (`payment/razorpay/razorpay.controller.ts:116, :142`, controller `@AllowAnonymous @SkipThrottle`). Stripe's are `POST /webhook/stripe[/:businessId]` (`stripe-webhook.controller.ts:31, :57`). All four sit outside `/api/v1`.
>
> **Raw body / signature check (verified):** `main.ts:138-146` mounts `bodyParser.json({verify})`, which stores `req.rawBody`, on `/webhook/dodo`, `/webhook/razorpay` **and** `/webhook/stripe`. Express path-prefix mounting covers the `/:businessId` variants too. The `/api` JSON parser (`:152`) doesn't touch `/webhook/*`, so the body isn't parsed twice. Signatures are checked over `rawBody`: Razorpay with HMAC-SHA256 plus `timingSafeEqual` (`razorpay.service.ts:~380-388`), Stripe with `webhooks.constructEvent(rawBody, sig, secret)`. That works with these caveats:
> 1. `rawBody` is only populated when `Content-Type` is JSON. Any other type leaves it undefined, so the request gets a 401/400 and is never processed. Both providers send `application/json`.
> 2. `rawBody` is `buf.toString('utf8')`, not the original Buffer. That's fine for both providers' UTF-8 payloads.
> 3. The prefix exclusion uses the legacy `(.*)` wildcard (`main.ts:188, 190`). Nest 11 / path-to-regexp v8 converts it with a deprecation warning. An e2e `POST /webhook/razorpay/<id>` must return non-404 to prove the per-business route isn't being served under `/api/v1` (SUSPECTED, needs a test).
>
> Verification works. The real problem is that nothing happens after it passes (ORD-04, ORD-39).

---

## 1. Overview

### 1.1 Models

| Model | Money-relevant fields | Notes |
|---|---|---|
| `Order` | `items` (JSON), `pricing` (JSON: subtotal/taxAmount/discountAmount/serviceCharge/total/taxBreakdown), `discountsApplied` (Json[]), `balanceDue` Decimal(10,2), `paymentStatus`, `status`, `invoiceNumber` @unique, `currency`, `irn`/`einvoiceStatus`, `deletedAt` | **Source of truth for lines and prices is JSON.** Updates are read-modify-write with no version column. |
| `OrderItem` (`order_items_rel`) | `quantity` Int, `unitPrice`/`totalPrice` Decimal(10,2) | "Dual-write". Written **only** by POS `createOrder` (`order.service.ts:631`). Never updated afterwards, and never written for online or QR orders. |
| `Payment` | `amount` Decimal, `method`, `status` (completed/partially_refunded/refunded/pending), `refunds` Json[], `idempotencyKey` (`@@unique([restaurantId, idempotencyKey])`), `deletedAt` | |
| `Refund` | mirror of `Payment.refunds[]` entries | |
| `Coupon` / `CouponRedemption` | `redemptionCount`, `totalRedemptionLimit`, `perCustomerLimit` | Used only by online checkout. POS discounts don't touch it. |
| `Table` | `status`, `currentSession` JSON `{orderId, …}` | |
| `CashDrawerSession` | `openingAmount`, `cashIn`/`cashOut` Json[], `expectedAmount`, `difference` | Nothing in the DB stops two sessions being open at once. |
| `InvoiceCounter` | `(restaurantId, financialYear) → lastNumber` | |
| `OutboxEvent` | `type`, `payload`, `processed` | Only `order.created` is written to it. |
| `WebhookEvent` | `eventId` @unique, `status` | Dedupe log for Stripe and Razorpay. |
| `LoyaltyTransaction` | `orderId` (indexed, **not unique**) | |

### 1.2 Order status (`Order.status`)

```mermaid
stateDiagram-v2
  [*] --> pending_approval: online checkout / QR place (customer-order)
  [*] --> active: POST /orders (POS)
  pending_approval --> active: POST /orders/:id/accept (MGR+)
  pending_approval --> cancelled: POST /orders/:id/reject (MGR+)
  active --> preparing: PATCH status | auto (item status)
  active --> completed: PATCH status (no payment check)
  preparing --> ready: PATCH status | auto
  ready --> serving: PATCH status | auto (all items served)
  ready --> completed: PATCH status
  serving --> completed: PATCH status
  active --> cancelled: PATCH status | cancelItem(all) | merge (source)
  preparing --> cancelled
  ready --> cancelled
  serving --> cancelled
  note right of completed: refunded is in the DTO enum,\nbut no transition reaches it\nand the refund path never sets it
```

Transition table: `order.service.ts:937-946`. Automatic advancement (`deriveOrderStatus`, `:372-396`) only moves `active→preparing`, `*→ready` and `*→serving`. It runs after `updateItemStatus`, `bulkUpdateItemStatuses` and `cancelItem`, and its write does **not** go through the transition table.

Side effects of `completed`, inside the tx: free the table and deduct inventory. After the tx: emit `order.status_changed` and `order.completed`, plus an inline loyalty award. Side effects of `cancelled`: free the table, nothing else. No refund, no coupon release, no loyalty reversal.

### 1.3 Payment status (`Order.paymentStatus`) and `Payment.status`

| From → To | Trigger | Code |
|---|---|---|
| pending → partial / paid | `POST /payments`, `POST /payments/split` | `payment.service.ts:137-138, 349-350` |
| pending → paid | `POST /order-online/:slug/verify-razorpay-payment` (public) | `customer-order/online-order.service.ts:504-510` |
| pending → paid | `POST /public/order/track/:token/payment` (public, self-attested) | `customer-order/customer-order.service.ts:706-716` |
| pending → paid | Dodo webhook `payment.succeeded` | `subscription/dodo/dodo-webhook.controller.ts:349-375` |
| paid/partial → partial / refunded | `POST /payments/:id/refund` (also *increments* `balanceDue`) | `payment.service.ts:558-587` |
| (any) | `addItems`, `updateItemQuantity`, `removeItem`, `cancelItem`, `applyDiscount`, `merge` and `split` rewrite `balanceDue` but **never** `paymentStatus` | `order.service.ts:1207-1216` etc. |
| Payment: completed → partially_refunded → refunded | refund | `payment.service.ts:535-544` |

Nothing reaches `failed` or `disputed`. Gateway webhooks don't change any state (ORD-04).

### 1.4 Table status

| From → To | Trigger |
|---|---|
| available/reserved → occupied | `POST /tables/:id/session/start` (STAFF+). Also called from `transfer` and `split`. |
| occupied → available/reserved | `POST /tables/:id/session/end`; order `completed`/`cancelled` (`order.service.ts:1032-1052`, a direct `tx.table.update` by id only); `cancelItem` when the last item is cancelled; `merge` (source table); `transfer` (source table) |
| any → maintenance | `POST /tables/:id/maintenance` |
| any → any | `PATCH /tables/:id/status` (STAFF+). occupied→available also clears the session. |

`POST /orders` with a `tableId` does **not** seat the table, validate it, or check whether it's occupied.

### 1.5 Cash drawer session

| State | Enter | Exit |
|---|---|---|
| open | `POST /cash-drawer/open` (STAFF+). The single-open check is check-then-insert with no unique index. | `POST /cash-drawer/close` (STAFF+) |
| closed | close computes `expected = opening + Σ cashIn − Σ cashOut` | terminal (no reopen, no pay-in/pay-out endpoint) |

`cashIn` entries come from single cash payments. `cashOut` entries come from refunds of payments whose *original* method was cash. Split cash payments are **not** recorded (ORD-18).

---

## 2. Flows

### F1. Dine-in POS order → KOT → bill → (split) payment → close table

| # | Call | Who | Side effects / tx |
|---|---|---|---|
| 1 | `POST /business/:businessId/tables/:id/session/start` | STAFF+ (`tables` feature) | `table.update` status=occupied, session JSON; audit. Check-then-set (race). |
| 2 | `POST /business/:businessId/orders` | STAFF+ | Pre-tx: usage-limit check, `validateItemPrices` (base and modifier prices vs cached menu), tax calc (pre-discount), **client-supplied `discount`, `taxRate`, `serviceCharge` accepted**. **Tx**: `order.create`, `orderItem.createMany`, `auditLog`, `outboxEvent(order.created)`, `staffCommission`, appointment claim. Post-tx: emit `order.created` → listener → socket `order:created` + BullMQ `order-events` job (`jobId order.created:{id}`). Outbox poller re-enqueues the same jobId within 5s. |
| 3 | `GET /orders/active?stationId=` (KDS) | any member | Read only. Station filter shows every item not in `ready`, including cancelled and served ones. |
| 4 | `PATCH /orders/:orderId/items/:itemId/status`, `PATCH /orders/:orderId/items/bulk-status` | STAFF+ | JSON rewrite of `items` (no tx, no lock). Then a **second** `order.update` if a derived status applies. Socket `item:status`, `order:updated`; event `order.status_changed` → job. |
| 5 | `POST /orders/:orderId/items`, `PATCH …/items/quantity`, `DELETE …/items/:itemId`, `PATCH …/items/:itemId/cancel` | STAFF+ | JSON read-modify-write, repriced with **flat** `taxRate` (`taxBreakdown` dropped). `balanceDue = max(0, newTotal − (oldTotal − oldBalance))`. `paymentStatus` untouched. `OrderItem` rows untouched. |
| 6 | `POST /orders/:orderId/discount` | STAFF+ | Replaces the pricing discount (unbounded) and appends to `discountsApplied`. |
| 7 | `GET /orders/:orderId/thermal-receipt` | STAFF+ | Read. Prints the latest payment only. |
| 8a | `POST /payments` `{orderId, amount, method, idempotencyKey, cashReceived?}` | STAFF+ (throttle 1/2s) | Pre-tx: idempotency findFirst, order read, `amount ≤ balanceDue` (stale read). **Tx**: `payment.create`, invoice number (separate tx via `taxService` — see ORD-24), `order.update` with balance set to a value computed outside the tx, `auditLog`. Post-tx: `cashDrawer.recordTransaction` (cash only, JSON RMW, skipped silently if no open session). |
| 8b | `POST /payments/split` `{orderId, idempotencyKey, payments[]}` | STAFF+ | Same shape. Idempotency key on the first row only. **No cancelled-order check, no invoice number, no cash-drawer record.** |
| 9 | `PATCH /orders/:orderId/status {completed}` | STAFF+ | **Tx**: order update, auditLog, table→available, `inventory.deductForOrder`. Post-tx: `order.status_changed` and `order.completed` events, plus inline `loyalty.awardPointsForOrder`. The processor then awards loyalty again from both jobs (ORD-13). |
| 10 | `POST /business/:businessId/orders/:orderId/send-receipt` | STAFF+ | Builds the PDF from `orderItems` (relational, stale) and `pricing.taxes`/`pricing.discount` (keys that don't exist). Email/WhatsApp. `receiptDelivery` row. |

Table moves: `POST /orders/:orderId/transfer` (STAFF+), `POST /orders/:orderId/split` (STAFF+) and `POST /orders/:orderId/merge` (MGR+). Merge and split use a tx for the order writes only. The table session start/end happens after the tx, outside it.

### F2. Online card payment (Stripe / Razorpay) → confirmation

```mermaid
sequenceDiagram
  participant C as Customer (browser)
  participant API
  participant GW as Stripe/Razorpay
  C->>API: POST /order-online/:slug/checkout (CheckoutAuthGuard)
  API-->>C: order {status: pending_approval, paymentStatus: pending}
  alt Razorpay
    C->>API: POST /order-online/:slug/create-razorpay-order {orderId, amount}
    Note over API: amount checked vs pricing.total (±0.01)
    API->>GW: orders.create (per-business creds, else PLATFORM creds)
    C->>GW: checkout.js pay
    C->>API: POST /order-online/:slug/verify-razorpay-payment (PUBLIC)
    Note over API: HMAC(order_id|payment_id) checked, but rzp order<->orderId NOT bound,<br/>amount/capture not checked, no Payment row, replayable
    API-->>C: order.paymentStatus = paid, balanceDue = 0
  else Stripe
    C->>API: POST /order-online/:slug/create-payment-intent {orderId, amount}
    Note over API: amount NOT checked vs order total
    API->>GW: paymentIntents.create(amount*100)
    C->>GW: confirm card
    GW->>API: POST /webhook/stripe[/:businessId] payment_intent.succeeded
    Note over API: logged only, nothing marked paid
  end
  GW->>API: POST /webhook/razorpay[/:businessId] (any event)
  Note over API: WebhookEvent row upserted 'processed', nothing else
```

Staff then call `POST /orders/:orderId/accept` (MGR+), which runs the `pending_approval→active` transition through `updateOrderStatus`.

POS-side gateway endpoints (`POST /business/:businessId/payments/stripe/create-intent|confirm`, `POST /business/:businessId/razorpay/create-order|verify-payment`) use **platform** credentials, take the amount from the client, and record nothing. See ORD-12 and ORD-31.

### F3. Refund / void

| # | Call | Who | Side effects |
|---|---|---|---|
| 1 | `POST /business/:businessId/payments/:paymentId/refund {amount, refundMethod, reason?}` | MGR+ (throttle 1/2s) | **Tx** with `SELECT … FOR UPDATE` on the payment: guards amount ≤ refundable; `payment.update` (status, refunds[]), `refund.create`, recompute order `paymentStatus` across all payments, `balanceDue += amount`, auditLog. Post-tx: cashOut if the **original** payment method was cash. **No gateway refund call.** Order `status`, loyalty, coupon redemption and inventory are untouched. |
| 2 | `DELETE /business/:businessId/payments/:paymentId` | MGR+ | Soft delete. Order balance and status untouched, drawer untouched. |
| 3 | `PATCH /orders/:orderId/status {cancelled}` / `POST …/reject` | STAFF+ / MGR+ | Allowed on paid orders. No refund. |
| 4 | `DELETE /business/:businessId/orders/:orderId` | MGR+ | Soft delete of any non-`active` order, including completed and paid ones. The order disappears from stats and the GST summary. |

### F4. Cash drawer shift

`POST /cash-drawer/open {openingAmount}` (STAFF+) → payments and refunds append to `cashIn`/`cashOut` (post-tx, JSON RMW) → `GET /cash-drawer/current` (any member) → `POST /cash-drawer/close {actualAmount, denominations?}` (STAFF+) computes expected/difference → `GET /cash-drawer/history|/:sessionId` (MGR+). There's one drawer per business, no per-terminal or per-user drawer, and no pay-in/pay-out endpoint even though a `payout` type exists in the interface.

### F5. QR table ordering

| # | Call | Who | Side effects |
|---|---|---|---|
| 1 | `POST /business/:businessId/qr/table/:tableId` / `POST /business/:businessId/qr/tables/all` | MGR+ | Writes `table.qrCode` with URL `{FRONTEND}/order/{slug}/{tableNumber}`. The URL is static and guessable, with no per-session token. |
| 2 | `GET /public/order/:slug/menu` → `POST /public/order/:slug/place` | PUBLIC | `customer-order.service`: order `pending_approval`, socket `order:created`, usage increment. **No `OrderItem` rows, no outbox/event.** |
| 3 | `POST /orders/:orderId/accept` / `POST /orders/:orderId/reject` | MGR+ | → F1 from step 3 |
| 4 | `POST /public/order/track/:trackingToken/payment {amount, method, transactionReference?}` | PUBLIC | Creates a Payment for the server total and marks the order **paid** even when `transactionReference` is absent (ORD-02). |
| 5 | `POST /business/:businessId/qr/payment {amount}` | STAFF+ | UPI intent QR (`cu=INR` hardcoded). Never reconciled. Staff record it manually via F1 step 8. |

### F6. Tax, invoice number, e-invoice

| Step | Code |
|---|---|
| Tax per line on the **pre-discount** line total (`calculateTaxForOrder`). The discount is subtracted from the total *after* tax. | `order.service.ts:472-540`, `:327-366` |
| Invoice number from `InvoiceCounter` upsert+increment, only on the single-payment path when it reaches `paid` | `payment.service.ts:175-187`, `tax.service.ts:156-189` |
| `POST /tax/einvoice/generate/:orderId`, `POST /tax/einvoice/eway-bill/:orderId` (MGR+) | Returns **503 in production**. Simulated only, behind `EINVOICE_ALLOW_SIMULATION`. `einvoice.service.ts:236-262` |
| `GET /tax/gst-summary`, `GET /tax/export` | Orders with `paymentStatus='paid'` only (`tax.service.ts:~238-243`) |

### F7. Customer display / KDS realtime

`GET /display/:slug/queue` (PUBLIC) returns every `preparing`/`ready` order with `id`, `orderNumber`, `status` and `orderType`. Socket namespace `/orders`: the client emits `join:business <businessId>`, and the server pushes `order:created|updated|completed` and `item:status` carrying **full order objects**, `customerInfo` included.

---

## 3. Findings

Severity counts: **Critical 3 · High 15 · Medium 13 · Low 10** (41 total).
C = CONFIRMED (code path read end-to-end). S = SUSPECTED (needs a test to prove impact).

### Critical

| ID | Sev | C/S | Where | Failure scenario | Fix | Test |
|---|---|---|---|---|---|---|
| ORD-01 | Critical | C | `customer-order/online-order.service.ts:468-512`; route `POST /order-online/:slug/verify-razorpay-payment` (PUBLIC) | The signature check proves the `(razorpay_order_id, razorpay_payment_id)` pair is genuine, but nothing ties `razorpay_order_id` to `dto.orderId`. An attacker places a ₹10 order A and pays it, then calls verify with `orderId = B`, an expensive order (their own, or any order whose id they get from `GET /display/:slug/queue`, see ORD-35), and A's ids and signature. B is marked `paid`, `balanceDue=0`. The call can be replayed for any number of orders. No `Payment` row is written, the amount and `captured` state aren't checked, and the order status is ignored (a cancelled order works too). | Store `gatewayOrderId` on a pending Payment at create-razorpay-order time. On verify, require `payment.gatewayOrderId === razorpay_order_id && orderId match`, fetch the payment, assert `captured` and `amount == round(total*100)`, create the Payment row in a tx, and reject reuse of `razorpay_payment_id`. | Pay order A, verify with order B's id → expect 400. Replay the same verify → 409. |
| ORD-02 | Critical | C | `customer-order/customer-order.service.ts:645-720`; `POST /public/order/track/:trackingToken/payment` (PUBLIC) | Anyone holding the tracking token (the customer) posts `{amount: total, method: 'upi', transactionReference: 'x'}` and gets a `completed` Payment and an order marked `paid`. With **no** `transactionReference` the Payment is `pending`, yet the order is still set to `paid` (`totalPaid = orderTotal`, `:707-709`). No cancelled-order check either. Kitchen and staff see the order as paid. | Never set order `paid` from customer input. Create a `pending` payment that staff confirm, or verify with the gateway. Compute `paymentStatus` from `completed` payments only. | POST without `transactionReference` → order.paymentStatus must stay `pending`. |
| ORD-03 | Critical | C (leak) / S (whether throttler breaks ws) | `order/order.gateway.ts:39-48`; `lib/common/guards/business-access.guard.ts:29-35` | `handleJoinBusiness` joins any `business:{id}` room on request. The global guards run for ws messages, but `BusinessAccessGuard` reads `request.params.businessId`. A Socket has no `params`, so the guard returns `true` (`:33-34`). Better Auth's `AuthGuard` supports ws (`handshake.headers`), so **any signed-up user** of any tenant can subscribe to another business's live order stream (customer name, phone, address, totals, staff). If `CodedThrottlerGuard` throws on ws context instead, realtime is broken outright, so either way this needs a test before launch. | In `handleJoinBusiness`, resolve the session from `client.handshake` and check `BusinessUser` membership (status active) before `join`. Reject otherwise. Disconnect unauthenticated sockets in `handleConnection`. | Socket.IO client logged in as a user of business X emits `join:business <Y>` → expect error and no `order:created` events. Also prove a member of X does receive events (catches the throttler-on-ws break). |

### High

| ID | Sev | C/S | Where | Failure scenario | Fix | Test |
|---|---|---|---|---|---|---|
| ORD-04 | High | C | `payment/stripe/stripe-webhook.controller.ts:113-127`; `payment/razorpay/razorpay.controller.ts:166-201`; `customer-order/online-order.service.ts:379-418` | Gateway webhooks only log or record the event. `payment_intent.succeeded`, `payment_failed`, `charge.refunded`, Razorpay `payment.captured`/`failed`/`refund.*` and disputes change no state. A Stripe online order **never** becomes `paid` server-side. `createOnlineStripeIntent` also takes `amount` from the client with no check against `pricing.total` (unlike the Razorpay path), so a customer can pay ₹1 for a ₹1000 order and the UI shows success. Failed or charged-back Razorpay payments never revert `paid`. | Implement webhook handlers: locate the Payment by `gatewayOrderId`/intent id + `metadata.businessId`, assert amount and currency, and write Payment and order inside a tx keyed on `WebhookEvent`. Compute the Stripe amount server-side from the order. | Send `payment_intent.succeeded` fixture → order paid. Create intent with tampered amount → 400. |
| ORD-05 | High | C | `payment/payment.service.ts:468-629`; `gateways/stripe.gateway.ts:refundForBusiness`, `razorpay.service.ts:198` (unused) | `processRefund` only writes rows. For `card`/`stripe`/`razorpay`/`upi` payments the money is never returned to the customer, but the books say refunded. There's no gateway refund path for any provider (grep: no caller of `refundForBusiness`/`createRefundForBusiness`). | For gateway-method payments, call the provider refund with an idempotency key and store `gatewayRefundId`. Mark the refund `pending` until the webhook confirms. | Refund a razorpay payment → expect a gateway call (mock) or a 400 "manual refund required". |
| ORD-06 | High | C | `payment.service.ts:61-96, 137, 207-215` (single); `:281-316, 349, 400-406` (split) | The balance is read outside the tx and the absolute `balanceDue` is written inside it. Two tills, or a single payment racing a split, using different idempotency keys both pass `amount ≤ balanceDue`. Result: two payments for one balance (overpayment), and the second write overwrites the balance with a stale value. | Inside the tx use `updateMany({where:{id, balanceDue:{gte: amount}, paymentStatus:{not:'paid'}}, data:{balanceDue:{decrement: amount}}})` and fail when `count===0`, or `SELECT … FOR UPDATE` the order row as `processRefund` does. | Fire 2 concurrent `POST /payments` (different keys) for the full balance → exactly one succeeds. |
| ORD-07 | High | C | `order.dto.ts:127-144, 175, 185, 236-256`; `order.service.ts:327-366, 534-540, 2218-2293` | STAFF can create an order with `discount:{type:'percentage', value:500}` or a fixed value of any size, or `POST /orders/:id/discount`. There's no max, no role cap, no approval, and the `code` is never checked against `Coupon`. The result is `pricing.total < 0` and a negative `balanceDue` stored at creation (`:617`). `taxRate` and `serviceCharge` are also client-supplied with no upper bound, violating "never trust client amounts". | Clamp to 0..100% and `fixed ≤ subtotal`. Require MANAGER (or a configurable per-role cap) above a threshold. Validate `code` via `CouponService`. Derive `taxRate`/`serviceCharge` from settings, not the body. | STAFF applies 150% → 400. MANAGER 100% → total 0, never negative. |
| ORD-08 | High | C | `order.controller.ts:335-383` (`@Body('status')` unvalidated); `order.service.ts:1307-1418, 1420-1537` | Item status endpoints accept any string and any transition. (a) Setting `status:'cancelled'` via the status endpoint doesn't reprice, so the customer is charged for a "cancelled" item that is hidden on the thermal receipt (`:2687`). (b) After `cancelItem` reprices an item out, `PATCH …/status {pending}` un-cancels it **without re-billing**: free food. (c) `"foo"` is persisted. | Validate with a DTO enum. Forbid leaving `cancelled`, and route `cancelled` through `cancelItem`. Enforce a forward-only item state machine. | cancelItem → PATCH status pending → expect 400 and the total unchanged. |
| ORD-09 | High | C | `order.service.ts:1205-1216, 1285-1294, 1597-1607, 1707-1718, 2273-2283`; `payment.service.ts:82` | A paid order stays `status:'active'`, so all line edits are still allowed. Adding items to a **paid** order makes `balanceDue>0`, but `paymentStatus` stays `paid`, so `POST /payments` refuses with "already fully paid" and the extra items can never be collected. Removing items, cancelling items or discounting after payment clamps `balanceDue` to 0 and silently overpays with no refund or credit record. | Recompute `paymentStatus` from `balanceDue` and net paid on every reprice. When `newTotal < netPaid`, record a credit or require a refund. | Pay in full → add item → POST /payments for the delta succeeds. |
| ORD-10 | High | C | `order.service.ts:2127-2133` (split), `:1962-1995` (merge) | **Split** writes `balanceDue: sourcePricing.total` and discards what was already paid on the source, so a partially paid order is charged again. The new order gets no discount and no service charge. **Merge** cancels the source order while its Payments stay attached to the cancelled order (reports and GST by status then disagree), and it doesn't refuse already-paid or `pending_approval` orders. | Split: carry `amountPaid` and allocate it pro-rata or keep it on the source with `balanceDue = max(0, total − paid)`. Merge: move payments to the target, or refuse when the source has payments. | Pay 50% → split half the items → source `balanceDue` equals source total − 50% paid. |
| ORD-11 | High | C | `order.service.ts:603, 624-626, 1032-1043`; `order.dto.ts` `tableId` | `CreateOrderDto.tableId` is never checked against the business. A member of business A creates an order with business B's `tableId`: the FK accepts it and `include:{table:true}` returns B's table (session, staff name, QR). Completing or cancelling that order runs `tx.table.update({where:{id}})`, which sets **B's table to available and wipes its session** (cross-tenant write). | Resolve the table via `findFirst({id, restaurantId})` at create, and use `updateMany({where:{id, restaurantId}})` for the session end. | Create an order with a foreign tableId → 404/400. |
| ORD-12 | High | C | `payment/razorpay/razorpay.controller.ts:38-110` | `POST /business/:businessId/razorpay/create-order` looks up the order **without `restaurantId`** (`:51-53`). Any member of their own business (VIEWER included, since there's no `@BusinessRoles`) can create Razorpay orders on the **platform** account referencing another tenant's order, with an arbitrary `amount` from the body. It returns that order's number in `receipt`. `verify-payment` verifies against platform keys and records nothing. | Scope by `restaurantId`, use per-business credentials, derive the amount from `balanceDue`, add `@BusinessRoles(STAFF+)` and a DTO, and record a pending Payment. Or delete these legacy endpoints if the frontend doesn't use them. | Create-order with a foreign orderId → 404. |
| ORD-13 | High | C | `order.service.ts:1120-1127`; `lib/events/order.listener.ts:54-99`; `lib/queues/order-events.processor.ts:66-109`; `loyalty.service.ts:148-156` | One completion awards loyalty **three times**: inline, then the `order.completed` job, then the `order.status_changed` job (whose handler calls `handleOrderCompleted` again). `awardPointsForOrder` is check-then-insert and `LoyaltyTransaction.orderId` isn't unique, so concurrent runs double or triple points. Analytics are also regenerated twice. Points are computed on `subtotal` (pre-discount) and are never reversed on cancel or refund. | Award in exactly one place, the processor's `order.completed` path (remove the inline call and the status_changed branch). Add a partial unique index `(orderId) WHERE type='earn'` and catch P2002. Reverse points on refund. | Complete an order with a linked customer; drain the queue → exactly one earn transaction. |
| ORD-14 | High | C | `order.service.ts:924-953, 1000-1094` | `updateOrderStatus` reads the status, validates it, then does `update({where:{id}})` with no status predicate. A double-tap or two terminals completing at once both pass the check, so **inventory is deducted twice** and completion events and loyalty fire twice. The same applies to concurrent cancel and complete. | `updateMany({where:{id, restaurantId, status: existing.status}})` inside the tx, and throw a 409 when `count===0`. | 2 concurrent PATCH completed → one 200 and one 409, with one inventory deduction. |
| ORD-15 | High | C | `payment-credentials/payment-credentials.service.ts:125-142, 148-190`; `gateways/stripe.gateway.ts:72-100`; `razorpay.service.ts:72-110` | When a business hasn't configured its own Stripe/Razorpay keys, `getCredential` falls back to **platform env keys**. Online customers of that business then pay into the platform's merchant account, and `/webhook/*/:businessId` verifies with the platform secret. That's a settlement and regulatory problem (payment aggregation) and a reconciliation mess. | For tenant payments, fail closed when `source !== 'business'`. Keep the platform fallback only for platform billing (Dodo). | Business without creds → create-payment-intent returns 400 "payments not configured". |
| ORD-16 | High | C | `order.service.ts:937-946, 982-996, 2612-2622`; `payment.service.ts:558-587` | STAFF can `PATCH status cancelled` on a fully **paid** order, and MGR+ can `reject` a paid online order. `paymentStatus` stays `paid`, no refund is created, the coupon redemption isn't released, and loyalty isn't reversed. Conversely, a refund never moves the order to `refunded`, which is unreachable, so a fully refunded order can stay `completed`. | Block cancel when net paid > 0 unless a refund is processed in the same operation (MGR+). Set `status='refunded'` when net paid reaches 0. | Pay → STAFF cancel → 400 "refund required". |
| ORD-17 | High | C | `payment.service.ts:871-914`; `order.service.ts:2512-2555` | `DELETE /payments/:id` (MGR+) soft-deletes a completed payment. The order stays `paid` with `balanceDue 0`, the drawer `cashIn` remains, and `getPaymentSummary` drops it. That's a skimming vector, since cash collected disappears from the summary while the order looks settled. `DELETE /orders/:id` lets MGR+ hide **completed paid** orders from stats, revenue trends and the GST summary (only `active` is blocked). | Disallow deleting non-pending payments (use refund/void with reversal). Restrict order delete to `cancelled` with no payments, OWNER only. | Delete a completed cash payment → 400. |
| ORD-18 | High | C | `payment.service.ts:272-466` | The split path (a) never calls `cashDrawerService.recordTransaction`, so cash portions of split bills are missing from `expectedAmount` and every shift with split bills shows a false "overage". (b) It has no `status === 'cancelled'` check (single payment has one, at `:86`). (c) It doesn't reject `cashReceived < amount`. (d) It never generates an invoice number. (e) An empty `payments[]` is accepted and leaves `paymentStatus='partial'` with zero rows. | Reuse the single-payment invariants per split row, call `recordTransaction` for cash rows, and add `@ArrayMinSize(1)`. | Split 50 cash + 50 card → drawer cashIn includes 50. Split on a cancelled order → 400. |

### Medium

| ID | Sev | C/S | Where | Failure scenario | Fix | Test |
|---|---|---|---|---|---|---|
| ORD-19 | Medium | C | `payment.service.ts:306-316, 349-350`; `order.service.ts:334-353` | Money is JS floats with no rounding. A split of 110.10 + 220.20 against 330.30 sums to 330.29999999999995, giving `newBalance = 5.7e-14 > 0`. The status becomes `partial` while the stored `balanceDue` rounds to 0.00, so every further payment fails "exceeds balance due" and the order is **stuck `partial` forever**. A split of 1.10 + 2.20 against 3.30 is rejected outright (3.3000000000000003 > 3.3). `pricing.total` is stored unrounded. | Do all money math in integer minor units (or `Prisma.Decimal`) and round to 2dp before comparing. Treat `|balance| < 0.005` as 0. | Split 110.10 + 220.20 on 330.30 → `paid`. |
| ORD-20 | Medium | C | `order.service.ts:1133-1305, 1307-1537, 2218-2293` | Every line, item-status and discount change is read JSON → mutate → write the whole `items`/`pricing`/`auditTrail`, with no tx and no version check. A waiter adding items while KDS marks an item ready causes one write to overwrite the other: **added items vanish (unbilled)** or statuses revert. The auto-status write (`:1391`) is a second, separate update. | Add an `version Int` column and use `updateMany({where:{id, version}})` with retry, or `SELECT … FOR UPDATE` in a tx. | Concurrent addItems + updateItemStatus → both changes present. |
| ORD-21 | Medium | C | `cash-drawer.service.ts:21-37, 170-191`; `payment.service.ts:249-261, 610-622` | `recordTransaction` runs **after** the payment commit and is a JSON RMW: concurrent cash payments lose entries, and a crash between the commit and this call loses it entirely. It's silently skipped if no drawer is open. Two opens can race into two `open` sessions (no unique index). The refund drawer entry keys on the original `payment.method`, not `refundMethod`, so a card payment refunded in cash leaves the drawer short with no record, and vice versa. | Make `CashTransaction` a table written inside the payment/refund tx. Add a partial unique index `(restaurantId) WHERE status='open'`. Key on `refundMethod`. | 10 parallel cash payments → 10 cashIn entries. |
| ORD-22 | Medium | C | `coupon.service.ts:189-250`; `customer-order/online-order.service.ts:741-756, 873` | `totalRedemptionLimit` is checked outside the tx and `redemptionCount` is incremented unconditionally, so N concurrent checkouts can all redeem a "limit 1" coupon. `perCustomerLimit` is skipped when there's no `endCustomerId` (guest checkout = unlimited reuse). `firstOrderOnly` keys on `Customer` (per phone), so a new phone counts as a new first order. `update()` validates `>100%` only when `discountType` is in the same PATCH. `computeDiscount` clamps to the subtotal, so the effect is capped at 100% off. | `updateMany({where:{id, redemptionCount:{lt: limit}}, data:{increment}})` in the tx and fail on 0. Enforce per-customer by phone key for guests. Validate against the merged coupon on update. | 5 parallel checkouts with a limit-1 coupon → exactly 1 succeeds. |
| ORD-23 | Medium | C | `order.service.ts:487-499, 337-353, 1182-1192` (and every reprice) | Tax is computed on the **undiscounted** line value and the discount is subtracted after tax, which over-collects GST/VAT (under GST, a discount shown on the invoice reduces the taxable value). Every reprice after creation calls `calculatePricing` **without** `taxBreakdown`, so CGST/SGST/IGST components vanish and the tax becomes `subtotal × effectiveRate`. Receipts and the GST summary then disagree with the original breakdown. Service charge is never taxed. | Apply the discount pro-rata to lines before tax and recompute the breakdown on every reprice (extract a shared `priceOrder()` used by create and all mutations). | Order with a 10% discount → taxAmount = rate × (subtotal × 0.9). Add an item → `taxBreakdown` still present. |
| ORD-24 | Medium | C | `payment.service.ts:175-187`; `tax.service.ts:156-189` | The invoice counter is incremented in its **own** transaction (`this.prisma`) from inside the payment tx callback. If the payment tx then fails (e.g. idempotency P2002), the number is burnt, leaving gaps in a series that GST requires to be consecutive. Split, online Razorpay, QR self-pay and Dodo paths never assign an invoice number at all. FY is computed in server TZ (UTC), so 00:00–05:30 IST on 1 April lands in the previous FY. | Pass `tx` into `generateInvoiceNumber` and call it from one shared "order became paid" function used by every path. Compute the FY in `Restaurant.timezone`. | Force a payment tx failure → counter unchanged. Split to paid → invoiceNumber set. |
| ORD-25 | Medium | C | `receipt/receipt-delivery.service.ts:89-101`; `order.service.ts:631` | Emailed and WhatsApp invoices list `order.orderItems`, which is written once at POS create and **never updated**. Added, removed and cancelled items are wrong, and online and QR orders have **zero** lines. The service reads `pricing.taxes` and `pricing.discount`, which don't exist (`taxBreakdown`/`discountAmount`), so the tax breakdown and discount are omitted. `amountPaid` is the latest payment only. A customer-facing tax invoice that doesn't match the bill is a compliance problem. | Build from `order.items` JSON (exclude cancelled) and the real pricing keys, or keep `OrderItem` in sync in every mutation. | Add an item after create → the receipt PDF data includes it. |
| ORD-26 | Medium | C | `order.service.ts:2314-2350, 2394-2510`; `payment.service.ts:719-759`; `table.service.ts:158, 399` | "Today", "yesterday" and the day-boundary math use `setHours` in **server** TZ. `Restaurant.timezone` (schema line 34) is ignored. On a UTC host an Indian outlet's "today" runs 05:30–05:30, so late-night sales land on the wrong day in stats, payment summary, revenue trends (`DATE(created_at)`), peak hours (UTC hours) and today's reservations. | Compute bounds in the business TZ (`date-fns-tz`) and use `AT TIME ZONE` in SQL. | Business TZ Asia/Kolkata, order at 01:00 IST → counted in "today". |
| ORD-27 | Medium | C | `order.service.ts:937-946`; `payment.service.ts:581-587` | The state machine has dead and missing exits. `active→completed` needs no payment, so unpaid orders get completed and inventory is deducted while revenue excludes them. `refunded` is unreachable. `pending_approval` online and QR orders have no expiry, so unaccepted orders sit forever (and with ORD-01/02 can be "paid"). A refund increments `balanceDue`, so the POS shows a refunded order as "due" again and `createPayment` allows re-collecting it. | Require `paymentStatus='paid'` (or an explicit "pay later" flag) for `completed`. Add `refunded` and an auto-expire job for `pending_approval`. Don't reopen `balanceDue` on refund (track `netPaid` separately). | Complete an unpaid order → 400 unless the flag is set. |
| ORD-28 | Medium | C | `order.controller.ts:47-68`; `order.service.ts:398-750` | `POST /orders` has no idempotency key and no route throttle (the global 3/1s allows 3). A double-tap or flaky-network retry creates duplicate orders and KOTs. The monthly order-limit check runs before create and the increment is async (queue), so the limit can be overshot under bursts. | Accept an `Idempotency-Key` header and store it on `Order` with `@@unique([restaurantId, idempotencyKey])`. Increment usage inside the tx. | Same key twice → one order, and the second call returns it. |
| ORD-29 | Medium | C | `order.service.ts:1846-1868, 2196-2206, 1032-1043, 2295-2312`; `table.service.ts:313-376` | Transfer and split update the order, then end and start table sessions **outside** any tx. If the target got seated meanwhile, `startSession` throws after the order has already moved and the source session has ended, leaving the order on a table with no session. `createOrder` doesn't check the table, so two orders can share a table, and completing one frees the table while the other is still open. `GET /orders/by-table/:tableId` returns only `status:'active'`, so orders that are preparing, ready or serving vanish from the table view. | Put the table session writes in the same tx with conditional `updateMany({where:{id, status:'available'}})`. Include all open statuses in by-table. Free a table only when no other open order references it. | Transfer to a table seated concurrently → whole op rolls back. |
| ORD-30 | Medium | C | `tax.service.ts:~238-243` (`getGstSummary`), `tax-export.service.ts` | The GST summary includes only `paymentStatus='paid'`. A partial refund flips the order to `partial` and its **entire** taxable value drops out. Cancelled-but-paid orders (ORD-16) are included. Soft-deleted orders are excluded. There are no credit notes. | Report on invoices (invoiceNumber not null) and subtract refunds as credit notes. | Partial refund → the order stays in the summary with a credit-note line. |
| ORD-31 | Medium | C / S (units) | `payment/stripe/stripe.controller.ts:23-59`; `gateways/stripe.gateway.ts:172-197` | POS `create-intent` uses the **platform** Stripe account and passes `dto.amount` straight through (Stripe expects minor units, while the online path multiplies by 100), so either the platform collects tenant money or customers are charged 1/100th. `orderId` isn't tenant-checked. `confirm` retrieves **any** intent id on the platform account (cross-tenant status probe) and records no Payment, so staff then record `method:'stripe'` manually on their own word. | Use `createPaymentIntentForBusiness` with the server-computed amount ×100, scope `orderId`, and record the Payment from the webhook. | Amount 100.50 → Stripe receives 10050 on business creds. |

### Low

| ID | Sev | C/S | Where | Failure scenario | Fix | Test |
|---|---|---|---|---|---|---|
| ORD-32 | Low | C | `lib/queues/outbox-poller.service.ts:24-58`; `queues.module.ts:42-47` | The poller runs every 5s on **every** instance with no lock, and duplicates are absorbed only by `jobId` while the job is retained (`removeOnComplete: 200`). Under load (>200 completions between ticks) `order.created` is processed twice, giving a double usage count. A failing `queue.add` retries every 5s forever with no cap or dead-letter, and up to 50 poison rows block the batch (head-of-line). Processed rows are never purged. No other order events use the outbox, so `order.completed` is lost on crash. | `FOR UPDATE SKIP LOCKED` claim, `attempts` column with a cap, a purge job, and make the consumer idempotent (unique usage key per order). | Kill the process after commit → the job is enqueued exactly once. |
| ORD-33 | Low | C | `table.controller.ts:93-117`; `order.controller.ts:103-157` | `@HttpCacheTTL`: `GET /tables` (10s), `GET /tables/stats` (15s), `GET /orders/stats` (15s), `GET /orders/analytics/*` (300s). None vary by role or user (all are business-wide), so no cross-role leak. Staleness: for up to 10s after seating, other terminals show the table `available`. `startSession` rechecks the DB, but `POST /orders` doesn't (see ORD-29), so a table can be double-booked. Live table totals lag 10s. Query-string variants are unbounded cache keys. | Invalidate `http:/api/v1/business/{id}/tables*` on table and order writes, or drop the TTL on `GET /tables`. | Seat → GET /tables within 10s shows occupied. |
| ORD-34 | Low | C | `order.dto.ts:105-125, 146-194`; `order.controller.ts:346` | `quantity` is a float with no max and no `@IsInt`. `1.5` fails `OrderItem.quantity Int` → 500 at create, but is accepted by `addItems` (no rel write). A huge quantity overflows Decimal(10,2) → 500. `items: []` creates an empty order. A negative `estimatedMinutes` is accepted. `bulk-status` without `itemIds` → TypeError 500. No `ArrayMaxSize`. | `@IsInt @Max(999)`, `@ArrayMinSize(1) @ArrayMaxSize(200)`, `@Min(0)` on minutes, and a DTO for bulk-status. | POST quantity 1.5 → 400, not 500. |
| ORD-35 | Low | C | `order/display.service.ts:22-48` | The public queue returns internal order UUIDs (and `businessId`) for all preparing and ready orders, which supplies targets for ORD-01, whose verify endpoint takes `orderId`. | Return `orderNumber`/display token only. | Response has no `id`. |
| ORD-36 | Low | C | `order.service.ts:880-897` | The KDS station filter excludes only `ready`, so **cancelled** and served items show on station screens, and the kitchen cooks cancelled food. | Filter to `pending`/`preparing`. | Cancel an item → not in the station view. |
| ORD-37 | Low | C | `qr/qr.service.ts:182-200, 33-75` | The UPI string hardcodes `cu=INR` regardless of `Restaurant.currency`. MANAGER can change the UPI VPA (`PUT /qr/settings`), redirecting every customer UPI payment to a personal VPA (audit-logged, but no owner approval). UPI QR payments are never reconciled. | Owner-only VPA change with notification. Use the business currency (or refuse non-INR). | MANAGER PUT vpa → 403. |
| ORD-38 | Low | C | `tax/einvoice/einvoice.service.ts:236-262, 50-118` | E-invoicing is an intentional stub that returns 503 in production. Businesses above the turnover threshold have no e-invoice path (incomplete flow, document it for launch). Outside prod, the IRN FY is computed at generation time, not invoice time, and generation is check-then-set (double IRN on race). | Launch note. Gate the UI. | — |
| ORD-39 | Low | C | `stripe-webhook.controller.ts:93-111`; `razorpay.controller.ts:174-198` | Events are marked `processed` **before** any handling, so once ORD-04 is implemented a handler failure would be acked and never retried. The Razorpay `eventId` falls back to `Date.now()` when the entity id is missing, which means no dedupe. | Insert `pending`, process in a tx, then mark `processed`. Return 5xx on failure. Use the `x-razorpay-event-id` header. | Handler throws → row stays `failed`, provider retries. |
| ORD-40 | Low | C | inventory rows `GET /orders*`, `GET /payments*`, `GET /payments/summary`, `GET /cash-drawer/current` (_auth only_) | VIEWER and STAFF can read revenue stats, every payment (with `customerInfo` name/phone/email), payment summaries, the open drawer, and full order PII. That may be intended for STAFF, but VIEWER access to PII and revenue should be a conscious decision. | `@BusinessRoles` on summary, export and payments list. Strip `customerInfo` for VIEWER. | VIEWER GET /payments → 403 or redacted. |
| ORD-41 | Low | C / S (impact) | `order.service.ts:509-514, 602, 1121-1126` | `CreateOrderDto.customerId` isn't tenant-checked (the tenant filter is only on the optional tax lookup). The FK accepts another tenant's `Customer`, and completion then calls `loyalty.awardPointsForOrder(businessId, foreignCustomerId)`, creating a loyalty account linked to a foreign customer. | `findFirst({id, restaurantId})` at create, 404 otherwise. | Foreign customerId → 404. |

### Loops: summary

| Candidate | Verdict |
|---|---|
| `order.status_changed` → listener → socket/queue → anything that writes order status? | **No cycle.** The processor only does usage, loyalty and analytics. `OrderGateway` has no handler that writes. |
| Webhook → update → emit → webhook | **No cycle**, because webhooks write nothing (ORD-04). Re-check this once handlers exist. |
| Item status ↔ order status ping-pong | Bounded: `deriveOrderStatus` can regress `serving`→`ready` only while edits are allowed (`active`/`preparing`/`ready`). Items can be toggled `pending↔cancelled` endlessly (ORD-08). |
| Outbox re-processing | Re-enqueues forever on failure, with no cap (ORD-32). Jobs never re-enqueue themselves. BullMQ `attempts: 3`. |
| Duplicate side-effect fan-out | `order.completed` triggers loyalty ×3 and analytics ×2 (ORD-13). `order.created` usage is fanned out twice and deduped by jobId (ORD-32). |

### Incomplete flows: summary

| Gap | Ref |
|---|---|
| No webhook-driven payment confirmation, failure or dispute handling (Stripe and Razorpay) | ORD-04 |
| No gateway refunds | ORD-05 |
| `refunded` order status unreachable. `pending_approval` never expires | ORD-27 |
| No cash pay-in/pay-out endpoint (`payout` type unused). No drawer reopen | F4 |
| E-invoice and e-way bill are stubs (503 in prod) | ORD-38 |
| `OrderItem` dual-write only on create | ORD-25 |
| Coupon redemption never released on cancel or refund. Loyalty never reversed | ORD-16, ORD-13 |
| Events with no listener: `PaymentReceivedEvent` is defined (`order.events.ts`) but never emitted or listened to | — |

---

## 4. Test scenarios to run before launch

Money path (unit and e2e, mandatory per CLAUDE.md):

- [ ] Razorpay verify with a mismatched `orderId` and a replayed signature → rejected (ORD-01).
- [ ] Public QR self-pay without and with a fake reference → order not `paid` (ORD-02).
- [ ] Socket.IO: a non-member `join:business` → refused. A member receives `order:created` (ORD-03, and catches a throttler break on ws).
- [ ] Stripe online intent with a tampered amount → 400. `payment_intent.succeeded` fixture → order paid (ORD-04).
- [ ] Refund of a card or Razorpay payment → gateway refund called or explicitly blocked (ORD-05).
- [ ] Two concurrent `POST /payments` for the full balance with different keys → exactly one 201 (ORD-06).
- [ ] Same `idempotencyKey` twice (serial and concurrent) → one payment, one 409.
- [ ] STAFF discount 150% and fixed > subtotal → 400. Total never negative (ORD-07).
- [ ] `cancelItem` then item status `pending` → 400 and the total unchanged (ORD-08).
- [ ] Pay in full → add item → collect delta succeeds. Pay in full → remove item → refund or credit required (ORD-09).
- [ ] Partially pay → split → combined balances equal the original remaining balance (ORD-10).
- [ ] `POST /orders` with another tenant's `tableId` or `customerId` → 4xx (ORD-11, ORD-41).
- [ ] Complete an order with a linked customer, drain the queue → one loyalty earn row (ORD-13).
- [ ] Two concurrent `PATCH status completed` → one inventory deduction (ORD-14).
- [ ] Business without gateway creds → online payment refused, not routed to the platform (ORD-15).
- [ ] Cancel a paid order → requires a refund (ORD-16). Delete a completed payment → 400 (ORD-17).
- [ ] Split 110.10 + 220.20 of 330.30 → `paid`. Split with cash → drawer `cashIn` updated (ORD-18, ORD-19).
- [ ] 10 parallel cash payments → drawer has 10 entries and `expected` is correct (ORD-21).
- [ ] Limit-1 coupon, 5 parallel checkouts → 1 redemption. Guest reuse beyond `perCustomerLimit` → refused (ORD-22).
- [ ] Tax on a discounted order uses the discounted taxable value. Breakdown survives add, remove and cancel (ORD-23).
- [ ] Invoice numbers are consecutive across a forced payment failure. Split, online and QR paid orders get invoice numbers (ORD-24).
- [ ] Emailed receipt equals the thermal receipt after add, cancel and merge, and for online orders (ORD-25).
- [ ] Order at 00:30 local time (Asia/Kolkata) appears in "today" stats and payment summary (ORD-26).
- [ ] Complete an unpaid order → blocked or explicitly flagged (ORD-27).
- [ ] Double-submit `POST /orders` with the same key → one order (ORD-28).
- [ ] Transfer to a table seated concurrently → atomic rollback. `by-table` returns preparing and ready orders (ORD-29).
- [ ] Quantity 1.5, quantity 1e9 and empty items → 400, not 500 (ORD-34).
