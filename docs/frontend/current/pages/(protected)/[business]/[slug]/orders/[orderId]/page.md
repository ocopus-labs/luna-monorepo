# Order detail

- **Route:** `/[business]/[slug]/orders/[orderId]` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/orders/[orderId]/+page.svelte` (+ `+page.ts`)
- **Area:** Tenant app / Orders

## Purpose
One order's full record: details, payment state, pricing, line items, e-invoice, payment history and activity log. Staff take payments, refund, confirm or reject customer-reported payments, print receipts, reprint the KOT and mark the order complete.

**Not on this page:** status changes other than "complete" (no prepare/ready/serve/cancel), item edits, discounts, transfer, merge and split. Those live in POS/KDS. See "Rebuild notes" for the server rules any future edit UI here must handle.

## Access
- **Who:** any business member can view. `GET …/orders/:orderId` and `GET …/payments/order/:orderId` have no role decorator. The UI does **no** role or feature checks on any action. The backend enforces:

| Action | Backend roles (`@BusinessRoles`) | Throttle |
|---|---|---|
| Mark complete (`PATCH …/orders/:orderId/status`) | SUPER_ADMIN, FRANCHISE_OWNER, RESTAURANT_OWNER, MANAGER, STAFF | global |
| Reprint KOT | same, up to STAFF | global |
| Record payment / split payment | same, up to STAFF | 1 per 2 s, 5 per 10 s |
| Confirm / reject self-report | same, up to STAFF | 1 per 2 s, 5 per 10 s |
| Refund | SUPER_ADMIN, FRANCHISE_OWNER, RESTAURANT_OWNER, MANAGER | 1 per 2 s, 3 per 10 s |
| Generate e-invoice / e-way bill | up to MANAGER | global |
| E-invoice status (read) | up to MANAGER, plus ACCOUNTANT (not STAFF) | — |
| Payment credentials (read, in payment dialog) | up to MANAGER | — |
| Stripe create-intent / confirm | SUPER_ADMIN, FRANCHISE_OWNER, RESTAURANT_OWNER, MANAGER, STAFF (`stripe.controller.ts:43,97`) | — |
| Razorpay create-order / verify-payment | up to STAFF (`razorpay.controller.ts:52,115`) | — |
| Send receipt / receipt deliveries / thermal receipt | up to STAFF | — |

- No `@RequireBusinessFeature` on any of these, and `/orders` isn't feature-gated in the layout ([permissions-and-features.md](../../../../../../global/permissions-and-features.md)).
- **Redirects and guards:** `[slug]` layout only. Read-only roles (viewer/accountant) get the read-only banner but every button stays visible; actions fail with a 403 toast.
- **Section nav:** `orders/+layout.svelte` **hides** the orders tab bar on this route (see [../page.md](../page.md)).

## Inputs
- **Route params:** `business`, `slug`, `orderId` (order UUID).
- **Query params:** `print=true` auto-opens the receipt dialog once payments are loaded, then strips the param with `history.replaceState`. Set by the Pending and Completed lists.
- **Parent layout data used:** `businessId`, `business.id`, `business.settings.currency` (drives `region` via `currencyToRegion` and all money formatting, see [formatting.md](../../../../../../global/formatting.md)).

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (universal), `depends('app:order')` | `GET /business/:businessId/orders/:orderId` (`lib/api/order.ts#getOrderById`) | `order`, including `pricing`, `balanceDue`, `paymentStatus`, `items`, `auditTrail`, `invoiceNumber` | `Promise.all` with the payments call: if either fails, the page shows the error state (`order: null`, `error: <message>`). Uses SvelteKit `fetch`, so it isn't client-cached. |
| load | `GET /business/:businessId/payments/order/:orderId` (`lib/api/payment.ts#getPaymentsByOrder`) | `payments[]` (newest first, server `orderBy createdAt desc`), `totalPaid` | `totalPaid` is server-computed **net settled** (excludes pending self-reports, subtracts refunds). |
| load | `GET /business/:businessId/tax/einvoice/status/:orderId` (`lib/api/tax.ts#getEinvoiceStatus`) | `{einvoiceStatus, irn, irnGeneratedAt, ewayBillNumber}` | Any failure → `einvoice: null` silently (STAFF always gets a 403 here). |
| Payment dialog open | `GET /business/:businessId/payment-credentials` (`payment-credentials.ts#getPaymentCredentials`) | Discover enabled Stripe (publishable key) / Razorpay (keyId) | Browser client, so it goes through the 30 s client GET cache ([api-client.md](../../../../../../global/api-client.md)). 403 for STAFF, which shows the toast "Failed to load payment gateway credentials" and drops the gateway methods. |
| Payment dialog, UPI selected | `POST /business/:businessId/qr/payment` `{amount, transactionNote:'Order #n'}` (`qr.ts#generatePaymentQr`) | UPI QR image | Debounced 500 ms on amount change. Failure → no QR, no message. |
| Receipt dialog open | `GET /business/:businessId/payments/:paymentId/receipt` (`payment.ts#generateReceipt`), then `GET …/payments/:paymentId` (`#getPaymentById`), then `GET …/orders/:orderId/receipt-deliveries` (`receipt.ts#getReceiptDeliveries`) | Receipt body; customer email/phone pre-fill; delivery history | All three go through the 30 s client cache. The deliveries failure is silent. |

All routes above were verified in `docs/api-audit/routes.json`, **except** `POST …/payments/self-reports/:paymentId/{confirm,reject}`: they're missing from that snapshot but exist in `backend/src/modules/payment/payment.controller.ts` (lines 247, 280). No call on this page lacks a backend route.

## Client state
- `order`, `payments` (derived from load). `balanceDue = Number(order.balanceDue)` comes from the **server**. The page never computes totals, tax or balance.
- Payment: `showPaymentDialog`, `isProcessingPayment`.
- Receipt: `showReceiptDialog`, `selectedPaymentId`.
- Refund: `showRefundDialog`, `refundPayment: Payment | null`, `isProcessingRefund`.
- Self-report: `selfReports = payments.filter(isOpenSelfReport)`. Open means `status === 'pending'` and `idempotencyKey === 'self-report:<orderId>'`. Also `selfReportBusyId: string | null` and `rejectingReport: Payment | null`.
- Complete: `showCompleteDialog`, `isCompletingOrder`.
- E-invoice: `einvoice` (seeded from load; an `$effect` overwrites it only when the loader value is truthy), `isGeneratingEinvoice`, `isGeneratingEwayBill`.
- KOT: `reprintLoading`, `kotPrintContainer` (hidden off-screen render of `KotPrintView` with `isReprint`, for cloning into a print window).
- No persistence.

## User actions
### Header
| Action | Shown when | Call | On success | On failure |
|---|---|---|---|---|
| Back | always | — | `history.back()` if `history.length > 1`, else `goto …/orders/pending`. The mobile header back link always goes to `…/orders/pending`. | — |
| Print | always (even in the error state) | — | Opens the receipt dialog for `payments[payments.length-1]` | No payments: toast "No payments to print. Complete a payment first." |
| Reprint KOT | status not cancelled/refunded | `POST /business/:businessId/orders/:orderId/reprint-kot` (`order.ts#reprintKot`), which logs the reprint in the audit trail | Opens a 320×600 popup, clones the hidden KOT DOM into it, prints after 200 ms, closes it, then toasts "KOT sent to printer" | Popup blocked: warning toast "allow popups", **and** the success toast still fires. API error: toast `err.message`. |
| Mark Complete | status not completed/cancelled/refunded | Confirm dialog → `PATCH /business/:businessId/orders/:orderId/status` `{status:'completed'}` (`#updateOrderStatus`) | Toast, close, `invalidate('app:order')` and `invalidate(url ⊃ '/orders/')` | Toast `userFriendlyError(…, 'Failed to complete order.')` |
| Add Payment | `balanceDue > 0` and status ≠ cancelled | Opens the payment dialog (below) | | |

### Payment dialog (`lib/components/pos/PaymentDialog.svelte`)
Each time the dialog opens it resets to: single mode, amount = `balanceDue`, method cash, cash received = `balanceDue`, and two split rows (cash ⌊bal/2⌋ and card for the remainder). Methods offered: cash, card, upi, **stripe** (if an enabled credential has a publishable key), **razorpay** (if an enabled credential has a keyId), other.

| Path | Client inputs and rules | Call | Result handling (page) |
|---|---|---|---|
| Cash / card / UPI / other (manual) | `0 < amount ≤ balanceDue`. Cash: `cashReceived ≥ amount`; change = received − amount; "Exact" and quick amounts (next 100 above the amount, plus +100, +200, +500). Card: transaction reference is required (error "Transaction reference is required for card payments"). UPI: optional UTR and a QR. Optional tip. | `POST /business/:businessId/payments` `{orderId, amount, method, cashReceived (cash: amount+change), idempotencyKey: crypto.randomUUID()}` (`payment.ts#createPayment`) | Toast with change (10 s, closable) or "Payment processed successfully!". If `remainingBalance ≤ 0`: close and toast "Order fully paid!". Otherwise toast the remaining balance and keep the dialog open. Then invalidate as above. Failure: generic toast "Failed to process payment. Please try again." (the server message is discarded). |
| Split | ≥ 2 rows (remove is disabled at 2); each `amount > 0`; methods cash/card/upi/other; cash rows need `cashReceived ≥ amount`; Σ amounts = `balanceDue` (±0.01); "Split Evenly", "Add" (the new row defaults to the remainder) | `POST /business/:businessId/payments/split` `{orderId, payments:[{amount, method, cashReceived}]}` (`#createSplitPayment`) | Toast; close if fully paid; invalidate. Failure: `userFriendlyError`. |
| Stripe | Card Element mounted (Stripe.js loaded lazily) | `POST …/payments/stripe/create-intent` `{amount, orderId}` (`stripe.ts#createStripeIntent`; server caps it to the balance), then `stripe.confirmCardPayment`. On `succeeded`: `POST …/payments/stripe/confirm` `{intentId, orderId}` (`stripe.ts#confirmStripePayment`) | See the gateway confirm state below |
| Razorpay | Credential keyId present | Loads `checkout.razorpay.com/v1/checkout.js`, then `POST …/razorpay/create-order` `{orderId, amount}` (`razorpay.ts#createRazorpayOrder`), opens the widget, then in the handler `POST …/razorpay/verify-payment` (`razorpay.ts#verifyRazorpayPayment`) `{orderId, razorpay_order_id, razorpay_payment_id, razorpay_signature}` | Closing the widget isn't an error; `payment.failed` → toast with the description |

**Gateway confirm state** (after money was taken):
- The confirm/verify call retries with backoff `0, 1, 2, 4, 8 s`. A 4xx other than 408/425/429 is treated as definitive.
- While this runs, the dialog shows only "Confirming…", then either:
  - **delayed**: "Don't charge the customer again… recorded automatically once the gateway confirms", with **Check again** and Close; or
  - **failed**: the server message (e.g. `PAYMENT_NOT_APPLIED` 409) with the same don't-charge-again warning.
- Pay is never offered again in this state.
- On success: success toast, a warning if `refundRequired` (excess flagged), then the page callback with `alreadyRecorded: true`. The page **does not** record a manual payment; it only toasts and invalidates.

### Customer-reported payment card ("Payment reported by customer")
Shown when `selfReports.length > 0`. The source is the loaded `payments` list; no separate call. The backend creates the report when a customer taps "I paid" on the public tracking page: **one pending Payment for the full balance due at that time, non-cash methods only, never touching the order** (FIX-LOG C3). Each row shows the amount, method, "Reference: {gatewayTransactionId || 'none given'}" and "Reported {updatedAt}". The copy tells staff to check their bank/UPI app before confirming.

| Action | Call | Body | On success | On failure |
|---|---|---|---|---|
| Confirm received (one click, no dialog) | `POST /business/:businessId/payments/self-reports/:paymentId/confirm` (`payment.ts#confirmSelfReportedPayment`) | `{expectedUpdatedAt: payment.updatedAt}` (ISO string from the loaded row) | Toast "Payment of X confirmed", `invalidate('app:order')`. Server: under the order lock it re-reads the report; requires `amount ≤ balanceDue`; flips pending→completed only where `updatedAt = expectedUpdatedAt`; sets order `balanceDue` and `paymentStatus` (`paid`/`partial`); assigns the invoice number when it becomes paid; writes the order audit trail (`order.payment_received`, `confirmedSelfReport: true`) and the AuditLog `payment.self_report_confirm`. | Toast `userFriendlyError(…, 'Could not confirm… Refresh and try again.')`, **then always `invalidate('app:order')`**, so the card reloads with the fresh `updatedAt` / state |
| Reject → dialog "Reject payment report?" (optional reason input, max 500 on the server) | `POST …/payments/self-reports/:paymentId/reject` (`#rejectSelfReportedPayment`) | `{expectedUpdatedAt, reason?}` (trimmed; omitted if empty) | Toast "Payment report rejected", invalidate. Server: row → `cancelled`, idempotency key closed so the customer can report again, `settlementInfo.closedReason='rejected'`, AuditLog `payment.self_report_reject`. Order untouched. | Same as Confirm |

**Conflict and edge cases (server):**

| Case | Response |
|---|---|
| The customer edited the report (new amount/reference) after staff loaded it, or another staff member acted first | **409** "This payment changed or was already processed. Refresh and check it again." |
| The report is no longer pending | 400 "Only pending self-reported payments…" |
| Not a self-report | 404 |
| Bad timestamp | 400 |
| Order already fully paid or cancelled, or report amount > balance due (for example, a partial payment was taken meanwhile) | 400 from `assertPayable` |
| Throttle exceeded | 429 |

If any other payment **fully settles** the order, the open report is superseded server-side and disappears on the next load.

While a request is in flight, both buttons for that row are disabled (`selfReportBusyId`).

### Payment history table
Per row:
- Payment #, method, date, amount.
- Status badge: "awaiting confirmation" for open self-reports, otherwise the raw status.
- A "Refund {excess}" badge when `settlementInfo.refundRequired`, formatted in the payment's own `currency`.

| Action | Shown when | Call | On success | On failure |
|---|---|---|---|---|
| Print receipt | every row (including pending / cancelled rows) | Opens the receipt dialog for that payment | | |
| Process refund | `payment.status === 'completed'` | Refund dialog (below) | | |

### Refund dialog (`RefundDialog.svelte`)
1. Inputs: amount (default = full payment amount; `0 < x ≤ payment.amount`; "Full Amount" button), method picker (cash/card/upi/other, default = the original method), optional reason.
2. "Process" opens an inner confirm ("This action cannot be undone.").
3. The page then calls `POST /business/:businessId/payments/:paymentId/refund` `{amount, reason: '', refundMethod: payment.method}` (`payment.ts#processRefund`).
   - On success: toast "Refund of X processed successfully!", close, invalidate.
   - On failure: toast `userFriendlyError`.
4. Server behaviour:
   - Refunds go back through Stripe/Razorpay when the payment carries a gateway id and the method isn't cash/other.
   - The refundable amount is `amount − prior refunds − pending gateway refunds`.
   - The payment status becomes `partially_refunded`/`refunded` and the order payment state is recomputed. **Refunds never reopen a balance.**
   - Codes: `GATEWAY_REFUND_FAILED` (422, nothing refunded) and `GATEWAY_REFUND_PENDING` (503, outcome unknown; the row is kept pending and a retry or the reconciler resumes it — staff must not refund another way meanwhile).

### Receipt dialog (`ReceiptDialog.svelte`)
| Action | Call | Notes |
|---|---|---|
| Print | `window.print()` | |
| Download PDF | client-side `html2pdf` render, 80 mm width | |
| Thermal print | `fetch(${PUBLIC_API_BASE}/business/:businessId/orders/:orderId/thermal-receipt)` (raw fetch, credentials included) | Sent to a USB printer via WebUSB (printer class 7). If WebUSB is missing or the user cancels the picker, a `.bin` file is downloaded instead. |
| Send by email / WhatsApp | `POST /business/:businessId/orders/:orderId/send-receipt` `{channel, recipient}` (`receipt.ts#sendReceipt`) | Recipient pre-filled from `payment.customerInfo`. Send is disabled while the recipient is empty. On success the delivery history reloads. |
| Delivery history | — | Toggle |

### E-invoice card
Shown when `einvoice.einvoiceStatus` or `order.invoiceNumber` exists. The status badge maps `simulated` → "Simulated — Not Valid", plus `generated`, `registered`, `pending`, `failed`, else "Not Generated". It also shows the IRN, the generated time and the e-way bill number.

| Action | Shown when | Call | On success / failure |
|---|---|---|---|
| Generate E-Invoice | no IRN and `invoiceNumber` set | `POST /business/:businessId/tax/einvoice/generate/:orderId` (`tax.ts#generateEinvoice`) | Replaces `einvoice`, toast, invalidate / friendly toast |
| Generate E-Way Bill | no e-way bill and `orderType === 'delivery'` | `POST /business/:businessId/tax/einvoice/eway-bill/:orderId` (`#generateEwayBill`) | Same |

## UI states
- **Load error** (order or payments failed, e.g. 404 "Order not found" or a 403 from a non-member): the header still renders "Order #Unknown" with Print. The body shows the error message and "Go Back".
- **Loading:** no skeleton; navigation waits for the load.
- **Paid:** "Add Payment" is hidden, as is the Balance Due row.
- **Cancelled:** no Add Payment, no Reprint KOT, no Mark Complete.
- **Order status badge** maps completed, preparing, active, pending and cancelled. `ready`, `serving` and `pending_approval` show the raw value.
- **Payment status badge** maps paid, partial, pending and refunded. `partially_refunded` shows raw.
- **Self-report present:** the card is shown, and the row shows "awaiting confirmation" in history. **Add Payment is still offered**, so staff can collect again.
- **Activity log:** `auditTrail` entries show the action (dots and underscores become spaces), `performedBy` (a raw user id), relative time, and the `details` key: value pairs.
- **Forbidden actions** (viewer/accountant; STAFF on refund/e-invoice): the button is visible and the call returns 403, shown as "You don't have permission…" ([errors.md](../../../../../../global/errors.md)).
- **Offline:** not handled. Mutations fail with a network toast ([offline.md](../../../../../../global/offline.md)).

## Realtime
None. The page subscribes to no socket events and doesn't poll ([realtime.md](../../../../../../global/realtime.md)). A customer self-report, a KDS status change, a webhook-settled gateway payment (the "delayed" case) or another terminal's payment only appears after a mutation on this page or a reload. After every mutation the page runs `invalidate('app:order')`, which re-runs all three loader calls through SvelteKit `fetch`, so they aren't client-cached. A second `invalidate(url => url.pathname.includes('/orders/'))` is redundant. Dialog-internal GETs (credentials, receipt, payment, deliveries) **are** client-cached for 30 s.

## Validation rules
- Client: payment and refund amount bounds, cash ≥ amount, card reference required, split sum = balance, ≥ 2 split rows (all listed above). The ConfirmDialog's reject reason is optional (the server allows max 500).
- Server rules the UI must surface (most are currently flattened to generic text by `userFriendlyError`, which prefers a per-status message over the server body):

| Rule | Server response |
|---|---|
| Status machine (`active→preparing/completed/cancelled`, `preparing→ready/cancelled`, `ready→serving/completed/cancelled`, `serving→completed/cancelled`, `pending_approval→active/cancelled`). Mark Complete on `preparing` or `pending_approval` | 400 |
| Concurrent status change | 409 |
| Cancel with net paid > 0 | 400 `REFUND_REQUIRED` (not reachable from this page today) |
| Payment > balance due, order already paid, or order cancelled | 400 |
| Manual payment with method razorpay/stripe | 400 `GATEWAY_METHOD_NOT_MANUAL` (the dialog routes these through the gateway, so manual can't send them) |
| Throttle | 429 `RATE_LIMITED` |
| Gateway settled, but the order is gone | 409 `PAYMENT_NOT_APPLIED` |
| Refund | 422 `GATEWAY_REFUND_FAILED`, 503 `GATEWAY_REFUND_PENDING`, 400 "exceeds refundable amount", 400 "Cannot refund a payment with status …" |
| Self-report | 409 stale `expectedUpdatedAt` (see above) |

## Navigation
- **Reached from:**
  - row/eye links on Overview, Pending, Completed and History (`?print=true` from the print icons)
  - the dashboard recent orders
  - POS transactions (`pos/transactions`)
  - tables layout (current session order)
  - appointment checkout (`appointment-dialog.svelte`)
- **Links / goes to:** back (history), or `…/orders/pending`.

## Design references
Visual references (inspiration, not spec): [R04](../../../../../../../design-refs/R04-floor-plan-table-details.png).
- **Header (R04 details panel):** order number, payment status badge (R04's "Unpaid" maps to the payment status map in `@ocopus/domain`), customer, order type and table. Actions: print bill, reprint KOT, add payment (R04's "Payment now"), mark complete, each shown per role and legal status.
- **Item lines (R04):** quantity, name, modifiers from the order-item `modifiers`, line total, and the item's kitchen status from `items[].status` (`pending`, `preparing`, `ready`, `served`, `cancelled`). R04's "Served" / "In preparation" badges map directly; marking a ready item served from here is `ORDERS-ORDERID-SA-08`.
- **Add items (R04):** opens the add-items picker (`ORDERS-ORDERID-SA-01`), with the preview from `POST …/orders/quote` and the saved total from the response.
- **Payment summary (R04):** subtotal, discount (coupon, loyalty or manual, as priced; R04's "Member discount (10%)" is never a client percentage), service charge, CGST + SGST (or IGST), total, paid and balance due, all from the order's `pricing` and `balanceDue`, in ₹ (`en-IN`).
- **Late warning (R04):** only when the order has `estimatedCompletionTime` (set when `estimatedMinutes` was sent at create); see `KITCHEN-DISPLAY-ORDERS-SA-03`. No client-invented threshold.

## Known issues and rebuild notes
- **Payment data is silently dropped.** The dialog collects card transaction reference (required), UPI UTR and tip, but `handlePaymentComplete` sends only `{orderId, amount, method, cashReceived}`. The backend accepts `transactionReference` and `tipAmount`. Likewise the refund dialog's **reason and method** are discarded: the page sends `reason: ''` and the original method, so a staff choice of "cash" for a gateway payment still refunds via the gateway.
- **Wrong receipt for "latest".** Payments arrive newest first, but Print and `?print=true` open `payments[length-1]`, which is the **oldest** payment (it can be a cancelled self-report). The `?print` effect strips the param with `history.replaceState`, which SvelteKit's `$page.url` doesn't see, so the effect can fire again when `payments` changes after a mutation. With no payments the param is silently ignored.
- **Lost error detail.** Manual payment failure shows a fixed generic toast. Elsewhere `userFriendlyError` replaces 400/409/503 bodies with status text, so staff never see the self-report 409 "changed — refresh", `REFUND_REQUIRED`, `GATEWAY_REFUND_PENDING`'s "don't refund another way", or transition errors. Handle the error codes explicitly (README "Rebuild requirements"; [errors.md](../../../../../../global/errors.md)).
- **Non-idempotent retry.** `createPayment` mints a new `idempotencyKey` per call. A timed-out request retried by the user can record twice. Keep one key per payment attempt.
- **Actions not role-gated in the UI.** Refund (MANAGER+), e-invoice (MANAGER+), and everything for viewer/accountant. STAFF also gets a credentials-load error toast every time the payment dialog opens (payment-credentials is MANAGER+), and never sees Stripe/Razorpay.
- **Status logic.** Mark Complete is offered on `preparing` and `pending_approval`, where the server returns 400. Offer only the legal next states. Completion has no payment check server-side; consider warning when `balanceDue > 0`.
- **Refund limits.** Refund is offered only for `completed` payments, so a `partially_refunded` payment can't be refunded further, and the max is the full payment amount rather than the remaining refundable amount. Show the remaining refundable amount and the pending-gateway-refund state.
- **Self-report.** Add Payment stays available alongside an open report (risk of double collection; the server supersedes the report only on full settlement). Confirm has no confirmation step. "Reported" shows `updatedAt` (last edit), not the creation time. There's no realtime, so new reports appear only on reload. Subscribe to `order:updated` for this id, or poll uncached (§4 of [09-frontend-contract.md](../../../../../../../../api-audit/09-frontend-contract.md)).
- **Dialog dismissal.** `ConfirmDialog` gets `open` one-way. After a failed Mark Complete, `showCompleteDialog` stays `true`, so the button can't reopen the dialog until Cancel is pressed.
- **KOT.** The KOT print clones the client's copy of `order.items` and ignores the reprint response. A blocked popup shows both a warning and a "sent" success toast.
- **Dialog GETs are client-cached for 30 s.** Delivery history after "send" can show stale data. Use an uncached client for these.
- **Future item edits here** must surface:
  - `PAID_ORDER_EDIT_REQUIRES_MANAGER` (403): editing a fully paid order below MANAGER.
  - Adding items to a paid order reopens it as `partial`.
  - Removing items flags the excess for refund.
  - `DISCOUNT_REQUIRES_MANAGER` (403): effective discount > 20 % below MANAGER.
  - `REFUND_REQUIRED` (400): cancelling with net paid > 0.
  - Totals come from the server (`POST …/orders/quote` for previews; never client-side). Also handle `FEATURE_DISABLED` / `FEATURE_GRACE_READONLY` if gating is added.
- **Activity log** shows raw user ids for `performedBy`. Resolve names server-side.
- **Gateway confirm** already implements the README requirement (retry with backoff plus a "don't charge again" state). Keep it.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `ORDERS-ORDERID-MF-01` | P0 | Card transaction reference, UPI UTR and tip are collected, then dropped from `POST …/payments`. | Send `transactionReference` and `tipAmount`; card reference stays required. | `handlePaymentComplete`; Known issues |
| `ORDERS-ORDERID-MF-02` | P0 | Refund dialog's reason and method are discarded (`reason: ''`, original method), so "refund as cash" still refunds via the gateway. | Send the chosen `refundMethod` and `reason`. | RefundDialog → page; Known issues |
| `ORDERS-ORDERID-MF-03` | P0 | A new `idempotencyKey` is minted per `createPayment` call, so a user retry after a timeout can record twice. Split payment sends no key. | One key per payment attempt, reused on retry; same for split. | `payment.ts#createPayment`; Known issues |
| `ORDERS-ORDERID-MF-04` | P0 | Add Payment stays available next to an open self-report, so staff can collect twice. | While a self-report is pending, warn and require Confirm/Reject (or an explicit override) before taking another payment. | FIX-LOG C3; Known issues |
| `ORDERS-ORDERID-MF-05` | P0 | `GATEWAY_REFUND_PENDING` (503) is shown as generic text, so staff may refund again another way. | Show the pending-refund state and block another refund on that payment until it resolves. | FIX-LOG Payments; errors.md |
| `ORDERS-ORDERID-MF-06` | P1 | Manual payment failure shows a fixed toast; elsewhere `userFriendlyError` hides 400/409/503 bodies (self-report 409, `REFUND_REQUIRED`, `GATEWAY_REFUND_FAILED`, `GATEWAY_METHOD_NOT_MANUAL`, transition errors). | Handle the codes explicitly and show server messages. | README Rebuild requirements; errors.md |
| `ORDERS-ORDERID-MF-07` | P1 | Print and `?print=true` open `payments[length-1]`, the oldest payment (maybe a cancelled self-report); the `?print` effect can re-fire. | Print the latest settled payment; consume `?print` once via the router. | Known issues |
| `ORDERS-ORDERID-MF-08` | P1 | No role gating: refund and e-invoice (MANAGER+) and every action for viewer/accountant are shown and 403. STAFF gets a credentials 403 toast on every dialog open and never sees Stripe/Razorpay. | Gate actions by backend role; expose gateway availability to STAFF without the MANAGER-only credentials read (needs backend work: a STAFF-readable "enabled gateways + public keys" endpoint). | Access table; `payment-credentials` |
| `ORDERS-ORDERID-MF-09` | P1 | Mark Complete offered on `preparing`/`pending_approval` (server 400); no warning when `balanceDue > 0`. | Offer only legal next states; warn on unpaid completion. | Known issues |
| `ORDERS-ORDERID-MF-10` | P1 | Refund offered only for `completed` payments, max = full amount, so `partially_refunded` payments can't be refunded further. | Offer refund on any payment with remaining refundable > 0; max = remaining; show pending gateway refunds. | Known issues |
| `ORDERS-ORDERID-MF-11` | P1 | No realtime: new self-reports and status changes appear only on reload. | Subscribe to `order:updated` for this id, or poll uncached. | 09-frontend-contract §4 |
| `ORDERS-ORDERID-MF-12` | P1 | Dialog GETs (receipt, payment, deliveries, credentials) go through the 30 s client cache; delivery history is stale after send. | Uncached reads, or invalidate on mutation. | api-client.md |
| `ORDERS-ORDERID-MF-13` | P1 | `Promise.all` of order + payments: a payments failure blanks the whole page. | Load independently; show partial data with an error for the failed part. | load |
| `ORDERS-ORDERID-MF-14` | P2 | Self-report Confirm is one click; "Reported" shows `updatedAt` not creation time. | Confirm step; show reported-at. | Known issues |
| `ORDERS-ORDERID-MF-15` | P2 | Failed Mark Complete leaves `ConfirmDialog` open one-way, button can't reopen it. | Two-way dialog state. | Known issues |
| `ORDERS-ORDERID-MF-16` | P2 | KOT reprint prints the client copy, ignores the response; blocked popup shows warning and success. | Print from the server response; one outcome toast. | Known issues |
| `ORDERS-ORDERID-MF-17` | P2 | Activity log shows raw user ids. | Names resolved server-side. | Known issues |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `ORDERS-ORDERID-SA-01` | P1 | Edit items on an open order: add (`POST …/orders/:id/items`), change quantity (`PATCH …/items/quantity`), remove (`DELETE …/items/:itemId`), cancel item with reason (`PATCH …/items/:itemId/cancel`). Previews via `POST …/orders/quote`. Handle `PAID_ORDER_EDIT_REQUIRES_MANAGER`, reopen-to-`partial`, excess-flagged-for-refund. | existing endpoints; `order.ts#addItemsToOrder`, `#updateItemQuantity`, `#removeItemFromOrder`, `#cancelItem` have no caller | order.controller; coverage |
| `ORDERS-ORDERID-SA-02` | P1 | Apply/change order discount, handling `DISCOUNT_REQUIRES_MANAGER` (>20 % below MANAGER). | existing `POST …/orders/:id/discount`; `#applyDiscount` unused | order.service.ts:610 |
| `ORDERS-ORDERID-SA-03` | P1 | Cancel order, handling `REFUND_REQUIRED` (net paid > 0) by routing to refund first. | existing `PATCH …/status`; codes at order.service.ts:1427,2103 | README error codes |
| `ORDERS-ORDERID-SA-04` | P2 | Transfer (table), merge (MANAGER+), split order. | existing `POST …/transfer`, `/merge`, `/split`; `#transferOrder`, `#mergeOrders`, `#splitOrder` unused | order.controller |
| `ORDERS-ORDERID-SA-05` | P2 | Refund history per payment. | existing `GET …/payments/:paymentId/refunds`; `payment.ts#getRefunds` unused | coverage |
| `ORDERS-ORDERID-SA-06` | P2 | Void a mistaken payment (MANAGER+). | existing `DELETE …/payments/:paymentId`; `payment.ts#deletePayment` unused | coverage |
| `ORDERS-ORDERID-SA-07` | P2 | Handle `FEATURE_DISABLED` / `FEATURE_GRACE_READONLY` / `BUSINESS_SUSPENDED` / `RATE_LIMITED` (payment throttle 1/2 s) as states, not toasts. | existing guard codes | README Rebuild requirements |
| `ORDERS-ORDERID-SA-08` | P2 | Per-item kitchen status on each line, with "Mark served" for `ready` items (floor staff serving from the order page). | Existing (`items[].status` in `GET …/orders/:orderId`; `PATCH …/orders/:orderId/items/:itemId/status` and `…/items/bulk-status`, STAFF+) | design-refs R04 |
