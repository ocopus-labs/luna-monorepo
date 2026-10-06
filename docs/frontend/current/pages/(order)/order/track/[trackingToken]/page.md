# Order tracking

- **Route:** `/order/track/:trackingToken` · **File:** `frontend/src/routes/(order)/order/track/[trackingToken]/+page.svelte` + `+page.ts`
- **Area:** (order) / customer order tracking (QR **and** online orders)

## Purpose
The customer follows the order's progress, sees what they owe, pays online if unpaid, and leaves feedback once the order is ready or served.

## Access
- **Who:** anonymous, holding the tracking token (uuid v4). The backend `GET /public/order/track/:trackingToken` is `@AllowAnonymous`, 3/2s and 60/min.
- **Redirects and guards:** load errors are 404 "Order not found" or 500 "Failed to load order".

## Inputs
- **Route params:** `trackingToken`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| universal load | `GET /public/order/track/:trackingToken` (`lib/api/customer-order.ts#getOrderTracking`) | `order`: `id, orderNumber, status, paymentStatus, paymentAwaitingVerification?, items[] (per-item status), pricing{subtotal, taxAmount, discountAmount, total…}, tableNumber, createdAt, updatedAt, estimatedCompletionTime?`, plus `feedback` | Load `fetch`, so not cached. The response has no PII. |
| Every 10s | same, through the shared client | Poll | **The 30s client GET cache applies**, so it effectively refreshes every 30s (FE §4). Errors are ignored. The poll never stops, even when the order is completed or cancelled. |
| Refresh click | same | Manual refresh | **Also cached**, so a click within 30s returns the same data |

## Client state
- `order`.
- Derived `currentStepIndex`, worked out from the item statuses rather than the order status:
  - 3 "Served": `order.status==='completed'`, or every item is `served`.
  - 2 "Ready": every item is `ready` or `served`.
  - 1 "Preparing": any item is `preparing`.
  - 0 "Order Placed": anything else. This includes `pending_approval` for online orders.
- Item status badges: pending → Queued, preparing, ready, served, cancelled.
- The payment badge, in priority order:
  1. `paid` → "Paid".
  2. `paymentAwaitingVerification` → **"Awaiting confirmation"**.
  3. `partial` → "Partial".
  4. Anything else → "Unpaid".
- Feedback state: `feedbackRating` (0–5), `feedbackComment`, `feedbackSubmitted` (initially `!!order.feedback`), `isSubmittingFeedback`.
  - `showFeedback` is true when the status is `completed`, `serving` or `ready` and no feedback has been sent.
- Money is always formatted as **INR**, whatever the business currency.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Pay Now | `paymentStatus==='pending'` and not awaiting verification | `POST /public/order/pay/:trackingToken/checkout` `{returnUrl: current URL}` (`#createDodoPaymentCheckout`), throttled 2/5s and 10/min | `window.location = checkoutUrl`. The Dodo webhook settles the payment. | **Silently does nothing.** The button is shown even when Dodo isn't configured. |
| Refresh | — | `GET /public/order/track/:token` | Order replaced | Ignored |
| Rate (1–5 stars) + optional comment, then submit | `showFeedback`, rating ≥ 1 | `POST /public/order/track/:trackingToken/feedback` `{rating, comment?}` (`#submitOrderFeedback`), throttled 1/5s and 3/min | Shows "Thank you" | **Also shows "Thank you"**: every error is treated as "already submitted" |

## UI states
- **Cancelled:** a badge, and an alternate block instead of the step timeline.
- **Otherwise:** a 4-step timeline plus the item list with per-item status and modifiers.
- **Payment summary:**
  - Subtotal, then tax (if above 0), then discount (if above 0), then total.
  - With `paymentAwaitingVerification` and not paid: "Payment submitted. Awaiting confirmation from staff." (FIX-LOG C3).
  - When `pending`: Pay Now, plus "Or pay at the counter".
- **Feedback:** the stars, a comment box after a rating is chosen, or the thank-you state.
- The header shows "Table {tableNumber} · date at time", even for online takeaway or delivery orders.

## Realtime
The 10s poll only. There is no socket.

## Validation rules
- Rating 1–5 on the client. Comment unbounded.
- Server: feedback is only accepted in `completed|serving|ready` and only once. It has no DTO, so the rating isn't type-checked (CUS-28, open).

## Navigation
- **Reached from:**
  - QR checkout (after placing, or as the Dodo `returnUrl`).
  - Online checkout: the success screen, the "Track your order" link while a Razorpay payment is delayed, and the payment-blocked state.
- **Links / goes to:** the Dodo hosted checkout.

## Known issues and rebuild notes
- **Polling is broken by the 30s client cache** (FE §4): use an uncached client, or clear the key before each poll. Stop polling at `completed` or `cancelled`. Consider a per-order socket room.
- **The status model ignores `pending_approval`, `rejected`, `refunded`, `serving` and delivery stages.**
  - Online orders sit in `pending_approval` until staff approve them. Show "Waiting for the restaurant to accept".
  - A cancelled prepaid order gets no refund messaging (CUS-13, queued). Show "contact the restaurant" whenever a paid order is cancelled.
- The "Awaiting confirmation" state only appears if something calls `POST /public/order/track/:trackingToken/payment`. **No current UI calls it**: `lib/api/customer-order.ts#createCustomerPayment` (`:140`), the client for this route, has no caller anywhere (dead code). The rebuild should wire it from the QR UPI "I've paid" step, as noted in the [QR checkout](../../[slug]/[tableNumber]/checkout/page.md).
- Only show Pay Now when the business has a gateway (Dodo today). Surface failures, and handle `PAYMENTS_UNAVAILABLE`.
- After returning from Dodo, the order can still read "Unpaid" until the webhook lands. Show a "confirming payment" state when arriving from the gateway `returnUrl`.
- Use the business currency, not hardcoded INR.
- Show the delivery link or status for delivery orders, and only show "Table N" for dine-in.
- Feedback errors must not be reported as success.
- Backend: the token lookup is an unindexed cross-tenant JSON scan (CUS-24). Order cancellation by the customer is not available (CUS-13).

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `ORDER-TRACK-TRACKINGTOKEN-MF-01` | P0 | No UI ever calls the self-report route, so "Awaiting confirmation" can never appear | Self-report "I've paid" (non-cash, balance due) via `POST /public/order/track/:trackingToken/payment` | FIX-LOG C3; `customer-order.ts#createCustomerPayment` |
| `ORDER-TRACK-TRACKINGTOKEN-MF-02` | P1 | 10 s poll and Refresh go through the 30 s GET cache; poll never stops | Uncached poll that stops at `completed`/`cancelled` | FE §4 |
| `ORDER-TRACK-TRACKINGTOKEN-MF-03` | P1 | Status model ignores `pending_approval`, `refunded` and delivery stages | Show "waiting for the restaurant to accept", refund and delivery states | CUS-13 |
| `ORDER-TRACK-TRACKINGTOKEN-MF-04` | P1 | Pay Now shown without a gateway and fails silently; `PAYMENTS_UNAVAILABLE` unhandled | Show only with a gateway; surface errors and codes | this page |
| `ORDER-TRACK-TRACKINGTOKEN-MF-05` | P1 | After returning from Dodo the order reads "Unpaid" until the webhook lands, inviting a second payment | "Confirming payment" state on gateway return; never re-offer Pay while confirming | README gateway rule |
| `ORDER-TRACK-TRACKINGTOKEN-MF-06` | P1 | Feedback errors reported as "Thank you" | Distinguish already-submitted from failure | CUS-28 |
| `ORDER-TRACK-TRACKINGTOKEN-MF-07` | P1 | Money always formatted as INR; header always says "Table N" | Business currency; table only for dine-in | this page |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `ORDER-TRACK-TRACKINGTOKEN-SA-01` | P1 | Refund and balance states: `partially_refunded`, `refunded`, `partial` with `balanceDue`, excess flagged for refund | existing (`paymentStatus`, `balanceDue` on tracking response) | FIX-LOG decision 2026-10-05 |
| `ORDER-TRACK-TRACKINGTOKEN-SA-02` | P1 | Cancelled-prepaid messaging ("contact the restaurant") | existing state; refund automation needs backend work (CUS-13) | CUS-13 |
