# QR ordering, simplified: design brief

- **Status:** **built** 2026-10-11 on `feat/qr-simple` (API + web + docs; see §9 Build notes). Proposal merged as #142.
- **Why:** the user asked "don't you think we made the flow too much complicated". It is. A table-QR order can meet up to eight gates, and two of them deadlock.
- **Decisions fixed by the user (2026-10-11):**
  1. A QR order goes to staff, who tap **Accept**, and then it goes to the kitchen. No other gate in the default flow.
  2. Guests pay **at the end**, like any dine-in table: at the counter, UPI on the bill, or card. Paying never gates placing or accepting an order.
  3. Keep: the spam caps and blocklist, the optional table PIN (off), the optional seated check (off), and risk hints on the staff card (hints only).
- **Supersedes:** `online-ordering-brief.md` BE-OO-30, the QR half of D9, and the "Prepay required" row of §7.1. BE-OO-25..29 stay, with the changes below.

---

## 1. The current flow

### 1.1 Guest path

```
Scan → /order/:slug/:table?t=…  (GET public/order/:slug?table=&t=)
  └ table check: valid? paused? seated (only if qrRequireSeated)? pinRequired?
Menu → cart (live quote) → /checkout: name + phone (+ PIN)
  └ Place: POST public/order/:slug/place
       blocklist / paused (403/409) → seated gate (409 TABLE_NOT_SEATED, gate on only)
       → table PIN (400/429) → per-table 2-pending cap (409) → device/phone 6/h (429)
       → price, stock → order created `pending_approval`, `prepayRequired` = total > qrPrepayAbove
Checkout "Order sent" state (same page):
  mustPrepay ? "Pay now and the restaurant will start on it." : "Pay now, or at the counter"
  Pay now by UPI → UPI QR → "I've paid ₹X" (self-report, staff must confirm) | Pay by card (Dodo) | Pay at the counter
Tracker /order/track/:token
  "Waiting for the restaurant to accept your order" → stepper Placed · Cooking · Served · Done
  Payment row: "₹X to pay" + Pay now (Dodo only) + "I've already paid" (self-report) + 30-min expiry for prepay
```

### 1.2 Staff path

```
Orders › Waiting for approval (ApprovalRow): risk badges, total, payment label
  Accept / Reject (MANAGER+ only; STAFF see "Waiting for a manager")
  Accept → 409 PREPAYMENT_PENDING if prepayRequired && unpaid
Order detail: payment panel hidden while pending_approval; SelfReport confirm/reject
Expiry sweep: prepay QR orders unpaid 30 min → cancelled
```

### 1.3 Where each gate lives

| Gate | Setting / default | API | Web |
|---|---|---|---|
| Self-order on | `ordering.selfOrderEnabled`, off | `assertSelfOrderAvailable`, `customer-order.service.ts` `placeCustomerOrder` | Settings › Payments toggle |
| Rotated QR token | always | `assertTableQrToken` | `tableBlock` in `checkout/+page.svelte` |
| Blocklist / paused table (BE-OO-29) | always | `assertNotBlockedOrPaused`, `qr-order-guard.ts` | checkout `handleError` |
| Seated table (BE-OO-25) | `qrRequireSeated`, **off** since #135 | `isTableSeated` + `tableNotSeated()`, `qr-order-guard.ts` | `tableBlock`, `recheck()` |
| Table PIN (BE-OO-26) | `qrTablePin`, off | `assertTablePin` | `askPin` field |
| Caps (BE-OO-27) | always: 2 pending/table, 6/h device, 6/h phone | `assertQrLimits`, `countQrOrder` | checkout `handleError` |
| Risk flags (BE-OO-28) | always, hints | `computeQrRiskFlags` | `riskFlagLabels`, `lib/orders/format.ts` (shows 3 of 5) |
| Prepay threshold (BE-OO-30) | `qrPrepayAbove`, null | `qrPrepayRequired` (`qr-order-guard.ts`), set on place; accept guard `order.service.ts` ~L2970 (`PREPAYMENT_PENDING`); expiry `online-order-expiry.service.ts` | `mustPrepay` in checkout; Settings "Prepay orders above" |
| Prepay always | `requirePrepayment`, false | **not enforced on QR place**; only read by settings save (`assertQrPaymentPath`) and echoed on the info route | `mustPrepay`; Settings "Pay before the kitchen starts" |
| "I've paid" self-report | always offered | `createCustomerPayment` (`POST public/order/track/:token/payment`); `canSelfReport` on the tracker | checkout `iPaid`, tracker "I've already paid", staff `SelfReport.svelte` |
| Manager accept | always | `ORDER_APPROVAL_REQUIRES_MANAGER`, `order.service.ts` | `canDecide = access.approve` |

### 1.4 What is broken (verified)

1. **Deadlock is web-only.** The payments API accepts a staff payment on a `pending_approval` order, but the order page hides the payment panel for that status (`orders/[orderId]/+page.svelte` L154, `payable` excludes `pending_approval`). A prepay order can't be accepted until paid, and staff can't take the payment in the UI. Only a guest self-report that staff confirm, or a Dodo payment, gets it out.
2. **`requirePrepayment` is ignored server-side for QR.** `placeCustomerOrder` only evaluates `qrPrepayAbove`. The web still shows "This order is paid before the kitchen starts it." and hides "Pay at the counter", so the guest is told something the restaurant won't enforce.
3. **The "order sent" state contradicts itself.** `mustPrepay` derives from `cart.quote.pricing.total`, and `cart.clear()` runs on success, so after placing `total` is 0. A ₹450 order over a ₹200 threshold is shown "Pay now, or at the counter", while the server has stamped `prepayRequired: true`.
4. **The tracker ignores `prepayRequired`.** `TrackedOrder` doesn't parse it; the tracker shows "They usually confirm within a few minutes" on an order that staff can't accept, and its only pay paths are Dodo and self-report (no UPI QR on the tracker).
5. **Staff can't see why Accept fails.** `ApprovalRow` doesn't read `prepayRequired`, and `classifyWrite` (`lib/orders/errors.ts`) maps every unknown 409 to "Changed by someone else — updated." So `PREPAYMENT_PENDING` reads as a race.
6. **QR ignores `onlineOrdering.acceptedPaymentMethods`.** QR offers UPI if a VPA is set, Dodo if the platform checkout is configured, and counter always. That's fine for dine-in, but it isn't written down anywhere.
7. **Reject refunds only gateway money (BE-44).** A confirmed UPI self-report on a pending order answers `REFUND_REQUIRED`, and staff must refund by hand before rejecting.
8. **`farFromStore` never fires.** The web never sends `location` on QR place (`lib/store/customer.svelte.ts` only sends `x-device-id`; `LocationPicker` is delivery-only). The flag exists in the API and the card label exists, but no input reaches it.
9. **Only managers can accept.** A waiter (STAFF) sees "Waiting for a manager". On a busy floor, "one tap" means one tap by the one manager on shift.

---

## 2. Research

Sources: vendor help centres and product pages (WebSearch/WebFetch, 2026-10-11), and Refero for real screens. "Not documented" means nothing public turned up; it isn't a guess.

### 2.1 Comparison

| Product | Market | Order to kitchen | When guests pay | Anti-prank | Guest after ordering | Staff |
|---|---|---|---|---|---|---|
| **Petpooja Scan & Order** | IN | **Staff gate.** The guest screen shows a validation code; staff match it on the POS / Captain app, then the KOT fires. Accept / Reject / Hold since Captain v13.4. | **At the end**, rounds on one running bill; "Pay at counter" or "Pay online". | Per-table QR + staff validation ("No validation, no KOT"); QR ordering can be switched off at peak. No location. | "Order confirmed" + code. No tracker, no in-app call waiter (sells a hardware bell). | POS notification inline with other orders. |
| **DotPe** | IN | **Staff accept/reject** in the DotPe Waiter app. | Points to pay at end ("bill approval", payment notifications). | Staff accept (only thing documented). | Not documented. | Waiter app: accept/reject, bill approval, table switch. |
| **Swiggy Dineout / Zomato District** | IN | Their dine-in QR orders arrive in Petpooja and **need accept** there. | **At the end**: District "Pay Bill"; Dineout dynamic payment QR from the POS. Cinema seat ordering (Aug 2026) is pay-first. | Staff accept. | District: bill, split, pay. | In the partner POS. |
| **Thrive** | IN | Not documented. | **Table Ordering mode: one settlement at the end** (QSR mode pays first). Razorpay. | Per-table QR. | Not documented. | Not documented. |
| **uEngage Edge** | IN | Staff "view, accept and process". | UPI / card; mockup shows "Table 12 · Pay at counter". | Not documented. | Not documented. | One dashboard. |
| **Sunday** | EU/US | Order & Pay: straight to POS, no approval. | Order & Pay **prepaid**. Pay at Table (separate product): bill from the POS, split, tip, pay at the end. | Prepay. | Pay at Table: bill, split, tip, review. | POS + sunday dashboard. |
| **me&u / Mr Yum** | AU/UK/US | **Straight to kitchen/bar.** | Venue's choice: per order, or a group tab (card pre-auth to a limit, auto-captured). US tabs need SMS OTP. | Table in the QR + card/pre-auth; phone OTP. | Order status, tab. | Manage › Group tabs (open / near limit / closed). |
| **Toast Mobile Order & Pay** | US | **Straight to kitchen** (auto-firing device); manual approve only for takeout. | Pay as you go, open tab (no card), or pre-auth tab. Split by item. | Per-table QR, group limited to the table, pre-auth. | Menu → cart → fire → "ready" SMS → "Pay my tab". | KDS; server-started checks joinable by QR. |
| **Square Online QR** | US | **Straight to POS / KDS** "as if a server entered it". | Prepay (pay-later tab reported removed). Separate pay-at-table QR on server checks. | Prepay. | Not documented. | Ticket prints. |
| **Lightspeed K-Series Order Anywhere** | EU/AU | **Straight to POS**, ticket auto-prints. Only control: turn it off. | Guest picks **"Card" or "Pay before leaving"**; "Scan and Pay" later to split and tip. | Per-table QR. | Not documented. | POS ticket. |
| **OrderMate (HungryHungry)** | AU | Placed and paid, then to POS. | **Prepay.** | Prepay. | Not documented. | One docket per table ("bistro mode"). |
| **Wix Restaurants** | Global | Not documented. | Online or **at the counter**. | One link per dine-in page; the guest types the table. | Not documented. | With online orders, labelled dine-in. |
| **Uber Eats dine-in** | US/UK | Order Manager tablet (normal accept). | **Prepay** in the app. | Prepay. | Pickup-like. | Order Manager. |

### 2.2 What this says

1. **The market splits in two, and India is on our side.** Global POS-native products fire straight to the kitchen and make pranks expensive with **money up front** (prepay, card pre-auth). Indian products put **a person in front of the KOT** (Petpooja validation, DotPe/uEngage accept, Swiggy/Zomato QR orders accepted in the POS) and **pay at the end** on a running table bill. Staff Accept plus pay at the end is the Indian norm; the user's call matches it.
2. **Nobody does both gates.** No product found makes a guest prepay *and* wait for staff to accept, which is exactly the combination that deadlocked here. Prepay and a staff gate are alternative answers to the same threat. We pick the staff gate because Indian dine-in pays at the end.
3. **Anti-prank is always a table-specific QR plus either money up front or a human gate.** Extras: phone OTP (me&u US), an off switch (Petpooja, Lightspeed), dine-in hours. **No vendor documents a geofence, GPS radius or Wi-Fi check**, or a rotating table QR for ordering.
4. **Guest status is thin everywhere**: "order confirmed", then an SMS or nothing until it's ready. A clear four-step tracker is already more than most offer; don't add more.
5. **Pay-at-table is its own product** where it exists (Sunday Pay at Table, me&u Pay, Lightspeed Scan & Pay, District Pay Bill): it reads the bill and pays it, separately from ordering. That supports payment as a section on the tracker, not a step in checkout.
6. **Petpooja admits staff skip validation in a rush.** One tap matters: Accept must be on the screen floor staff already watch, by the people on the floor, not a manager-only queue (§8 item 1).

Sources: petpooja.com/poss/scan-and-order; blog.petpooja.com (what-is-scan-and-order-qr-ordering-indian-restaurants, choose-qr-ordering-system-restaurant, set-up-qr-code-ordering-restaurant-guide); Petpooja Captain app release notes (App Store id6470435905); play.google.com/store/apps/details?id=com.dotwaiter; about.thrivenow.in/dine-in; help.thrivenow.in/416; uengage.io/edge; sundayapp.com/pay-at-table-archive-2023 and /order-and-pay-at-the-same-time; help.meandu.com group-tabs and dine-in articles; meandu.helpjuice.com open-tab overview; support.toasttab.com (Guest Experience for Toast Mobile Order & Pay, Staff Training Guide, Setting Up Tabs Pre-Authorization); squareup.com/help/us/en/article/7142 and community thread 800984; k-series-support.lightspeedhq.com (Placing orders using Order Anywhere, Managing Payment settings, Fulfilling orders); ordermate.com.au/table-ordering; support.wix.com (setting up dine-in orders); merchants.ubereats.com storefront; sagararora80.medium.com (QR payments for QSRs at Swiggy Dineout); Swiggy press release, Order-in-Cinemas.

### 2.3 Real screens (Refero)

Refero has no Sunday, Toast guest, Swiggy, Zomato or Resy screens, no table "scan to start" landing, no call-waiter screen and no staff accept/reject queue. District (Zomato's dining app) is the closest Indian dine-in reference.

| Step | Screen ID | App | What to take |
|---|---|---|---|
| Menu | `d04b95fd-8023-4819-8e10-7edf4a5286f7` | District (iOS) | In-venue (cinema seat) ordering: VEG toggle, icon chips, Add → stepper, bottom bar "₹522.50 · 1 item · Proceed". Closest match to our menu. |
| Menu | `1003b7e7-2b91-471c-88b7-980ea32a6c9f` | Uber Eats (iOS) | "+" turns into an inline stepper; fixed View cart bar. |
| Item | `717270d8-a448-4d7b-824b-4ffef18be28e` | Uber Eats (iOS) | Hero photo, modifiers, one fixed Add button. |
| Cart | `da13abf9-f352-4326-80f6-132566417684` | Drinkit (iOS) | Cart as a sheet with inline steppers; also a disabled CTA with "We open at 7:00 AM" (closed state). |
| Review | `165736ae-ef30-434d-9d76-a65155dcc5a3` | REKKI (iOS) | Calm review, one Continue. |
| Details | `de40f7a2-b7dc-4310-a919-a7b132f45433` | Visitors (web) | One field + Continue: the minimum. |
| Sent | `50490d38-da2b-4ed4-b4cd-d6df4ac885ff` | REKKI (iOS) | "Order sent", big check, "updates will appear here". |
| Waiting | `61fc13fd-98af-4c45-a454-54fe6cc46059` | MSCHF Bar & Grill (iOS) | "Your order is being confirmed": the only direct waiting-for-staff screen found. |
| Status | `54c45fb3-0b45-459b-b18e-55f1bea15c00` | Drinkit (iOS) | Order chip "7 · Mark", one status word "Preparing". Calm. |
| Status | `9d0b1317-b6b1-4974-ac99-d8650daa790e` | PayPal (iOS) | 4-step progress card, reusable as Sent · Accepted · Preparing · Served. |
| Bill | `fd96dde0-1657-4031-b4e7-9b20290386e7` | District (iOS) | Restaurant bill, savings, "Split this bill" toggle, bottom pay CTA. |
| Split | `e2e312f9-db4f-4a44-93b1-351d77c3033b` | District (iOS) | Equal / Custom split sheet (later, not this pass). |
| Pay | `b746f11b-8a1c-4e1f-a304-f080454ec514` | Fresha (iOS) | Clean review-and-pay with one Pay now. |
| Staff | `9dc5eda0-4310-4a93-a66e-23adf00a17de` | Instagram (iOS) | Seller order detail with "Mark as paid": one advance control. |
| Staff | `37d87de4-55ad-4cf9-a7ec-06198eca054c` | Square (web) | "Payment recorded" with next actions. |

Flows: District bill split `12866`, `12867`; District in-venue add-to-cart `12834`; Drinkit "Preparing" `11013`; Blackbird tap-in → tell the server → check out `9021`.

---

## 3. The new flow

One rule: **the guest orders, a person at the restaurant accepts, the kitchen cooks, the table pays at the end.** Payment is a side panel the guest can open, never a step.

### 3.1 Guest screens

Same routes; fewer states. The look stays U01 (dark header, accent cart pill), see `online-ordering-brief.md` §3.0.

| # | Screen | Shows | Removed |
|---|---|---|---|
| G1 | **Menu** `/order/:slug/:table` | Header "Table 4 · Dine in". Categories, items, cart pill. Blocking notes only for: stale QR, paused table, ordering off, and (only when the owner turned it on) "Ask staff to seat you". | — |
| G2 | **Cart** (sheet) | Lines with steppers, notes, live total from the quote. One button: "Continue". | "This order is paid before the kitchen starts it." |
| G3 | **Details** `/checkout` | Name, mobile (+91). Table PIN field only when `pinRequired`. Bill rows. Button: "Send order to the restaurant". Small print under it: "You'll pay at the end." | Prepay copy |
| G4 | **Order sent** | Redirect straight to the tracker with `?placed=1`. No payment section on the checkout page at all. | The whole "Pay ₹X" block on checkout (UPI QR, I've paid, card, counter) |
| G5 | **Status** `/order/track/:token` | H1 one sentence, stepper **Sent · Accepted · Preparing · Served** (4 steps, dine-in). | `expiresAt` countdown, "Payment reported · waiting…" |
| G6 | **Pay** (section on the tracker, below the order) | "Bill ₹X". Buttons: **Pay by UPI** (when VPA set; opens the UPI QR / UPI intent for the current balance), **Pay online** (when a gateway is configured; auto-settles), and a line "Or pay at the counter when you leave." After a gateway payment: "Paid". After a UPI intent: nothing changes until staff close the bill ("The restaurant will mark it paid"). | "I've already paid" self-report, prepay copy |

Status sentences (dine-in QR):

| Status | H1 | Line |
|---|---|---|
| `pending_approval` | "Sent to the restaurant" | "Waiting for staff to accept it. This usually takes a minute." |
| `active` | "Accepted" | "The kitchen has it." |
| `preparing` | "Preparing your order" | "Ready by 8:40 pm" when there's an estimate |
| `ready` / `serving` | "On its way to Table 4" | — |
| `completed` | "Enjoy your meal" | Payment line |
| `cancelled` (staff) | "The restaurant couldn't take this order" | "Nothing was charged. Please ask the staff." (or the refund line if a gateway payment was refunded) |
| `cancelled` (guest) | "You cancelled this order" | "Nothing was charged." |

"Order more" stays visible from Accepted onward (back to the menu, same table, same name/phone prefilled). "Cancel order" stays a quiet link while `pending_approval` and unpaid.

When the pay section shows: **from `active` onward** (default, see §8). Before acceptance there is nothing to pay for yet, and money on a rejected order means a refund. A prankster won't pay, so the case is rare either way; this is a "confirm" item, not a principle.

No "call waiter" button in this pass. Refero has no example of one (§2.3), the competitors that have it (Sunday, me&u) build it as a separate service-request channel, and it needs a staff-side surface we don't have. Park as a follow-up.

### 3.2 Staff screens

| # | Screen | Shows |
|---|---|---|
| S1 | **New QR order** (ApprovalRow in Orders › Waiting, plus the existing alert/toast and socket push) | "Table 4 · QR", name, items summary, total, age ("2 min waiting"). Risk hints as warning badges: "Table wasn't seated yet", "Rejected here before", "Ordered from far away" (only if a location ever arrives). Buttons: **Reject** (outline) and **Accept** (primary). No payment label on this card; it's always "unpaid" and that's normal. |
| S2 | **Reject** (dialog) | Reason (optional) + checkbox "This is spam: block this phone and device for 30 days". Copy if a gateway payment exists: "₹X was paid online; rejecting refunds it." |
| S3 | **After Accept** | Toast "Accepted #41 · sent to the kitchen". KOT prints, KDS shows it, the table becomes occupied (existing #135 behaviour). |
| S4 | **Payment** | Nothing new. The order joins the table's bill; staff take payment on the order/table like any dine-in (cash, UPI, card, split). Payment is taken after Accept, as with every table; with prepay gone there is no reason to take money on a `pending_approval` order, so the order page keeps hiding the payment panel for that status (the paused `fix/qr-prepay-dead-end` change that unhid it is reverted). |

Who can accept: **STAFF and up for `customer_qr` dine-in orders** (proposed; today MANAGER+). Online delivery/pickup orders keep MANAGER+. See §8.

---

## 4. Remove / keep

### 4.1 API (`apps/api`)

| Item | Action | Notes |
|---|---|---|
| `qrPrepayRequired()` in `qr-order-guard.ts`, its call in `placeCustomerOrder` | **Remove** | New QR orders are placed with `prepayRequired: false`. |
| `PREPAYMENT_PENDING` accept guard, `order.service.ts` ~L2970 | **Remove** | Also unblocks existing open orders that carry `prepayRequired: true`. |
| Expiry sweep branch `{ orderSource: 'customer_qr', prepayRequired: true }`, `online-order-expiry.service.ts` + `isExpirableOnlineOrder` | **Remove** | QR orders never expire (as before BE-OO-30). Gateway-prepaid *online* orders still expire. |
| `orders.prepay_required` column | **Keep for now**, stop writing true; drop in a later migration | Avoids a migration in this pass; readers default false. |
| `prepayRequired` on place response, tracker, `OrderResponseDto` | **Remove from responses** (contract regen) | Web stops reading it in the same PR. |
| `OrderingSettings.qrPrepayAbove`, `requirePrepayment`; DTO fields; `ordering-settings-response.dto.ts`; `business.ordering` on the info route | **Remove** from the interface, defaults, DTO and responses. The settings DTO **ignores** both keys if a stale client sends them (strip, don't 400) for one release. | `requirePrepayment` has no other reader (checked: online ordering doesn't use it). |
| `assertQrPaymentPath` / `PAYMENT_PATH_REQUIRED` on the QR settings save | **Remove**, and the code from `ERROR_CODES` | It only existed to make prepay payable; `assertQrPaymentPath` is its only emitter. |
| `createCustomerPayment` (self-report) | **Keep the endpoint for online orders; refuse for `orderSource: 'customer_qr'`** with 409 `SELF_REPORT_NOT_AVAILABLE` (new `ERROR_CODES` entry). `canSelfReport: false` on QR tracker views. | Existing open QR self-reports stay confirmable/rejectable by staff (no data change). |
| `canPayOnline` on the tracker | **Keep**; for dine-in QR also require `status !== 'pending_approval'` (matches §3.1) | |
| UPI QR by tracking token (`POST public/order/:slug/payment-qr`) | **Keep**; the tracker now uses it | Amount = current `balanceDue`, server-side. |
| Customer cancel rule | **Simplify**: `pending_approval` and nothing paid; drop the "no pending self-report" clause for QR (there are none) | |
| `ORDER_APPROVAL_REQUIRES_MANAGER` | **Relax for `customer_qr` dine-in** to STAFF+ (incl. reject and reject-as-spam) | Pending §8 confirm. |
| BE-OO-25 seated gate, BE-OO-26 PIN, BE-OO-27 caps, BE-OO-29 blocklist/pause | **Keep as is** | |
| BE-OO-28 risk flags | **Keep**; `farFromStore` stays dormant (no location sent, §6) | |
| Accept seats the table (#135) | **Keep** | |

### 4.2 Web (`apps/web`, `packages/client-core`)

| Item | Action |
|---|---|
| `checkout/+page.svelte`: `mustPrepay`, the placed "Pay ₹X" section, `showUpi`, `iPaid`, `payCard`, `counter`, `reported`, `upi` state | **Remove**. On success: `goto(trackerPath(token) + '?placed=1')`. Add "You'll pay at the end." under the button. |
| `storefront/model.ts`: `requirePrepayment`, `prepayAbove` on the store info | **Remove** |
| Tracker: "I've already paid" button + dialog, `confirming` self-report path, `expiresIn` | **Remove for `customer_qr`** (online keeps its own until that flow is reviewed) |
| Tracker: pay section | **Add** "Pay by UPI" (UPI QR + intent link via the existing payment-qr call), "Pay online" when `canPayOnline`, and the counter line. Shown from `active`. |
| `statusHeadline` / `statusDetail` / stepper for dine-in QR | **Update** to the §3.1 table; 4 steps Sent · Accepted · Preparing · Served. |
| `paymentLine` for dine-in unpaid | "Pay at the end" (muted), not "₹X to pay" (warning) |
| `ApprovalRow.svelte` | Drop the payment label for QR; keep risk badges; spam checkbox in the reject dialog (if not already); allow STAFF when the API does. |
| `orders/[orderId]/+page.svelte` L154 `payable` | **Unchanged** (still hidden while `pending_approval`). The deadlock goes away because nothing waits on payment any more, not by unhiding the panel. Revert that edit on `fix/qr-prepay-dead-end`. |
| `lib/orders/errors.ts` `classifyWrite` | See §5. |
| Settings › Payments › QR block | **Remove** "Pay before the kitchen starts" and "Prepay orders above". Keep: Take orders from table QRs; Only seated tables can order (off); Ask for the table PIN (off). Rename the block "Table QR ordering". |
| `tests/e2e/store-fixtures.ts`, `orders-fixtures.ts`, `client-core/test/settings.test.ts` | Update fixtures. |

### 4.3 Settings and data migration

Settings live in `restaurants.settings.ordering` JSON; there is no column to migrate.

1. **Code first.** After the API stops reading `qrPrepayAbove` / `requirePrepayment`, a stored value is inert. That alone is safe and needs no data change.
2. **Clean the JSON** with a one-off script (like `tmp-inv/qr-backfill.cjs` for #135): for every restaurant whose `settings.ordering` has either key, `jsonb - 'qrPrepayAbove' - 'requirePrepayment'`, bump `versions.qrOrdering`, and write one `auditLog` row per business (`action: 'ordering.settings_migrated'`, `details: { removed: { qrPrepayAbove: 200 } }`). Dry-run prints `slug, qrPrepayAbove, requirePrepayment` first. Dev now; production at deploy. Example: apla-adda (`qrPrepayAbove: 200`) loses the key, and its next ₹450 QR order goes straight to staff Accept.
3. **Open orders.** Any `pending_approval` QR order with `prepayRequired: true` becomes acceptable as soon as the accept guard is removed; no update needed. Optionally null the flag (`UPDATE orders SET prepay_required = false WHERE order_source = 'customer_qr' AND prepay_required`) so old readers agree.
4. **Tell the owner once.** For businesses that had either key set, show a dismissible note on Settings › Payments: "We've removed 'pay before the kitchen starts' for table QR. Guests now pay at the end, like any table." Store the dismissal in the existing settings `versions`/notes pattern, or skip if there's no notes pattern (a one-line release note is acceptable).
5. **Column drop** (`orders.prepay_required`) in a later migration, hand-authored per the drifted-DB protocol, after one release.

If a business genuinely needs pay-first (a kiosk-style café), that is a **counter/takeaway** QR, not a table QR, and belongs to the online-ordering pickup flow, which already supports gateway prepay. Don't rebuild prepay into table QR.

### 4.4 Docs

- `online-ordering-brief.md`: mark BE-OO-30 "**removed 2026-10-11**, see qr-ordering-simple-brief.md"; update §2 flow line 85–86, §7.1 item 6 and the "Prepay required" row, D9.
- `settings-brief.md` / PRD 16 SET-FR-15: drop the prepay fields.
- Memory note `qr-anti-abuse.md`: BE-OO-30 removed.

---

## 5. Error messages: `classifyWrite`

Today every 409 without a known code is "Changed by someone else — updated." That's only true for a version conflict. Map by code, and keep the generic line only for the real race.

| Code | Kind | Staff copy |
|---|---|---|
| `ORDER_CHANGED` (the order service's optimistic-lock 409) or a 409 with no code | `changed` | "Someone else just changed this order. It's updated now." |
| `ORDER_ALREADY_DECIDED` | `decided` | unchanged |
| `REFUND_REQUIRED`, `GATEWAY_REFUND_*` | unchanged | unchanged |
| `ORDER_NOT_CANCELLABLE`, `ORDER_RECALL_NOT_ALLOWED`, any other coded 409 | `other` | **the server's `message`** (`toPresentedError`) |
| `PREPAYMENT_PENDING` | removed with BE-OO-30 (also drop it from `ERROR_CODES`); until then `other` with the server message | "This order must be paid before it can be accepted…" |

Rule for the implementer: `kind: 'changed'` only for `ORDER_CHANGED` (emitted at `order.service.ts` ~L1055 and ~L2045) or a 409 with no code. Every coded 409 shows its own message. Add a unit test per row.

Guest-side `handleError` in checkout already maps codes one by one; only its `default` branch needs the same "show the server message" rule.

---

## 6. Geofence

The user asked whether to add a geofence ("just a thought, correct me, don't blindly apply"). On 2026-10-07 we decided location is a hint only. Re-examined with evidence:

### 6.1 Evidence

| Question | Finding |
|---|---|
| Will guests allow it? | Chrome telemetry (CHI 2024): an unprompted geolocation prompt is **allowed 9%** of the time (6% deny, 31% dismiss, 54% ignore); after a user action, **27%**. A rationale before the prompt helps (up to +18% grants). Even in the best case, roughly 3 in 4 honest guests don't grant on first ask. |
| What happens on deny? | `PERMISSION_DENIED`, and the page can't ask again. Chrome blocks the origin for a week after 3 dismissals. A hard check turns every one of those guests into "ask the staff", the same dead end #135 just removed. |
| iOS and in-app browsers | iOS Safari grants are **one-time by default**, so a reload asks again, and `permissions.query` can say "prompt" after a deny. Instagram-style webviews double-prompt, or fail if the host app lacks location; Android webviews only work if the host app wired it up. Indian guests often scan with Paytm / PhonePe / Lens (how those open links is undocumented). |
| Indoor accuracy | Wi-Fi with 2+ known access points ≈ 20 m; cell-only fixes are **hundreds of metres**. Indian venues often lack surveyed Wi-Fi, so cell fixes are common. GPS often gets **no fix indoors**; a cold fix takes 35–60 s outdoors. Indian attendance vendors recommend a ≥ 50 m radius to avoid rejecting honest users, and 50 m covers half a food court. Floors aren't resolved. |
| Approximate location | iOS with Precise off snaps to a region of **~5 km** (1–20 km); Android 12+ coarse ≈ 3 km² (≥ ~2 km), and Chrome inherits it. Such a guest **can't pass** a 50–200 m fence, while a 5 km fence lets the whole neighbourhood in. |
| Spoofing | Android "Fake GPS" via developer options, no root; desktop DevTools › Sensors; or simply POST made-up `lat/lng` to our API. **The web Geolocation API exposes no mock flag**, and the server only ever sees numbers the client chose. It stops only the laziest prankster. |
| Battery and time | High-accuracy indoors often times out; a usable fix adds seconds to Place, on a flow we're trying to shorten. |
| Competitors | **None of the 13 products documents a geofence** for table QR. Petpooja uses a staff-checked code, me&u a phone OTP, the rest prepay or staff accept. Geofences in Indian attendance apps are described as routinely beaten by fake GPS. |
| Privacy (DPDP) | Coordinates tied to a phone and an order are personal data. DPDP Act 2023 + Rules (notified Nov 2025, duties from ~May 2027): a standalone purpose notice, consent, erasure once the purpose is served (§8(7)), and logs kept ≥ 1 year (so log pass/fail only). GDPR/ePrivacy: only when strictly necessary, and a check that doesn't work is hard to call necessary. |

### 6.2 Alternatives, by what they actually stop

| Control | Stops | Cost to honest guests | Status |
|---|---|---|---|
| **Staff Accept** | Everything, before the kitchen | None (one tap for staff) | The real gate (user decision 1) |
| Spam reject → 30-day block, auto-pause after 3 | Repeat pranksters | None | Have (BE-OO-29) |
| Caps: 2 waiting per table, 6/h per device and phone | Floods | None | Have (BE-OO-27) |
| Per-session table PIN | A photographed or shared QR used remotely | Staff say 4 digits | Have, off (BE-OO-26) |
| Seated-table check | Orders to empty tables | Staff seat the table first | Have, off (BE-OO-25) |
| Rotating table-tent QR | Old photos of the QR | E-ink hardware, or a per-session QR printed on the seat slip; no off-the-shelf product found | Not needed: the PIN gives the same protection with no printer step |
| Wi-Fi / IP hint | Little: ~95% of Indian broadband is mobile, Jio/Airtel CGNAT share IPs, guests are on 4G/5G | Needs a per-business IP setting | Skip (as already decided for `offStoreNetwork`) |
| Phone OTP | Fake phone numbers | SMS cost + a step | Deferred (the delivery/COD lever) |
| Geofence | The laziest remote prank only | Most honest guests prompted, many blocked; DPDP notice | **No** |

### 6.3 Recommendation

**None.** No hard geofence, and no soft hint in this pass either. Don't ask for location on table QR at all.

- **Not hard:** it blocks far more honest guests (deny, approximate location, webviews, indoor drift) than pranksters, whom one fake-GPS app or a crafted POST lets through. And staff Accept already sees every order before the kitchen does.
- **Not even soft, for now:** a hint needs a prompt, and the prompt is the friction (9–27% grant). The `farFromStore` flag already exists and has never fired, because the web never sends a location (§1.4 item 8). A badge that almost never appears trains staff to ignore badges. Keep the API code dormant; don't build a prompt.
- **I'd change this if:**
  1. a business reports **sustained remote pranks that staff can't spot at Accept**, even with the PIN on. Then try phone OTP for that business first; geofence comes last;
  2. we ship a **native app**, where mock-location detection exists and permission is granted once; or
  3. we add **unattended auto-accept** (no human gate). That changes the threat model completely, and the answer there is the PIN or prepay, not GPS.
- If a soft hint is ever wanted: ask only after the guest taps "Send order", with one line of why; send the coordinates once; store only the flag; never block.

Sources: dl.acm.org/doi/fullHtml/10.1145/3613904.3642252 (CHI 2024, Chrome permission telemetry); dl.acm.org/doi/full/10.1145/3706598.3713547; developer.chrome.com/blog/rethinking-web-permissions; groups.google.com/a/chromium.org/g/blink-dev/c/fHl9GNxPPpA (prompt embargo); lists.w3.org/Archives/Public/public-webapps-github/2023Oct/0459.html; developer.apple.com/forums/thread/751189 and /85303; developers.google.com/maps/documentation/geolocation/requests-geolocation; mappedin.com/resources/blog/wifi-indoor-positioning; doi.org/10.3390/s19194351; radar.com/blog/understanding-approximate-location-in-ios-14; developer.android.com/develop/sensors-and-location/location/permissions; github.com/explainers-by-googlers/approximate-geolocation; saachihrms.com/blog/geofencing-attendance-prevent-proxy; pib.gov.in/PressReleasePage.aspx?PRID=2190014 (DPDP Rules); dpdpactindia.in/dpdp-act/section-8; investindia.gov.in (TRAI broadband share); ip2geo.dev/blog/nat-and-cgnat-explained.

---

## 7. Build items

Sized for one build agent, one PR (API + web + packages + docs together), in this order.

| ID | Item | Size |
|---|---|---|
| BE-QR-01 | Remove BE-OO-30: `qrPrepayRequired`, its place call, the `PREPAYMENT_PENDING` accept guard, the expiry-sweep QR branch. New QR orders `prepayRequired: false`. Tests: a ₹10,000 QR order is acceptable unpaid; the sweep never expires a QR order. | S |
| BE-QR-02 | Remove `qrPrepayAbove` and `requirePrepayment` from `OrderingSettings`, defaults, DTOs (strip unknown legacy keys silently for one release), the settings response, `business.ordering` on the info route, and `assertQrPaymentPath` on the QR save. Regenerate the contract. | S |
| BE-QR-03 | Self-report: 409 `SELF_REPORT_NOT_AVAILABLE` for `customer_qr`; `canSelfReport: false` on QR tracker views; `canPayOnline` for dine-in QR only from `active`. Add the code to `ERROR_CODES`. Existing open reports still confirmable. | S |
| BE-QR-04 | Accept/reject (incl. spam) for `customer_qr` dine-in orders by STAFF+ (behind the §8 confirm). Keep MANAGER+ for online orders. Tests per role. | S |
| BE-QR-05 | Customer-cancel rule: drop the self-report clause for QR. Tracker view: drop `prepayRequired`, `expiresAt` for QR. | XS |
| BE-QR-06 | Migration script (dev now, prod at deploy): strip both keys from `settings.ordering`, bump `versions.qrOrdering`, audit row per business, dry-run listing; optional `prepay_required = false` on open QR orders. No schema change. | S |
| WEB-QR-01 | Checkout: remove the placed/pay state; on success go to the tracker `?placed=1`; "You'll pay at the end." Drop `requirePrepayment`/`prepayAbove` from `storefront/model.ts`. Default `handleError` branch shows the server message. | S |
| WEB-QR-02 | Tracker (dine-in QR): new headlines/details, 4-step stepper, pay section (UPI QR via payment-qr, Pay online, counter line) from `active`; remove "I've already paid" and the expiry line for QR. `paymentLine` "Pay at the end". Unit tests in `client-core` for every status. | M |
| WEB-QR-03 | Staff: `ApprovalRow` drops the payment label for QR; reject dialog has the spam checkbox; `canDecide` follows the API. | S |
| WEB-QR-04 | `classifyWrite`: explicit conflict-code set; coded 409s show their message; unit tests per row of §5. | XS |
| WEB-QR-05 | Settings › Payments: remove the two prepay controls and the `PAYMENT_PATH_REQUIRED` field mapping; title "Table QR ordering"; optional one-time note for businesses that had prepay set. | XS |
| WEB-QR-06 | E2E fixtures + one Playwright path: scan → order → staff Accept → KDS → staff takes UPI at the end → completed. | S |
| DOC-QR-01 | Update `online-ordering-brief.md` (BE-OO-30 removed, D9, §7.1), settings brief, memory note. | XS |

Out of scope: geofence (§6), call-waiter, split bill on the guest phone, dropping `orders.prepay_required`.

---

## 8. Defaults to confirm

1. **Who can Accept a QR dine-in order:** STAFF and up (proposed), instead of MANAGER+ today. Without this, "one tap" waits for a manager.
2. **When the pay section appears on the tracker:** from **Accepted** (proposed), not while waiting for staff. Avoids refunds on rejected orders.
3. **Self-report:** removed for QR; kept for online pickup/delivery until that flow is reviewed.
4. **`requirePrepayment` / `qrPrepayAbove`:** removed outright, stored values stripped by script, no "advanced" toggle kept. Pay-first belongs to the pickup flow.
5. **Geofence:** none as a gate; location not requested on QR at all; `farFromStore` left dormant (§6).
6. **Seated gate and table PIN:** stay available, both off by default (unchanged).
7. **Caps:** unchanged (2 waiting per table, 6/hour per device and per phone).
8. **Call waiter:** not in this pass.

---

## 9. Build notes (2026-10-11)

All of §7 is built (BE-QR-01..06, WEB-QR-01..06, DOC-QR-01). The §8 defaults were confirmed by the user as written: STAFF and up accept/reject table-QR dine-in orders (ACCOUNTANT never; online stays MANAGER+), the tracker's pay section shows from Accepted, no geofence or location prompt, seated check and PIN stay optional and off, caps and blocklist unchanged, no call-waiter.

Where the build goes beyond or differs from the brief:

- **Server-side "pay from Accepted".** The brief only hid the pay buttons. The money-path review asked for the rule on the server too: every public route that starts a payment (UPI QR by tracking token, Dodo, Razorpay, Stripe) answers 409 `QR_ORDER_NOT_ACCEPTED` on a table-QR order still `pending_approval`.
- **`canPayUpi`** on the tracker view (new): table QR, accepted, unpaid, business UPI enabled with an id. The web uses it for "Pay by UPI"; the QR is drawn for the server-side balance.
- **Customer cancel** keeps the "no open self-report" clause. New QR orders can't self-report, but reports made before this change may still be open, and cancelling under one would leave a claimed payment on a cancelled order.
- **Who decides:** one rule in `@ocopus/domain` `canDecidePendingOrder(role, order)`, used by the API (accept, reject incl. spam, `PATCH …/status` out of `pending_approval`) and the web (per-order `canDecide`). The 403 keeps its code `ORDER_APPROVAL_REQUIRES_MANAGER`. STAFF rejecting a QR order with a gateway payment on it (legacy only) triggers the BE-44 automatic refund.
- **Removed codes:** `PREPAYMENT_PENDING` and `PAYMENT_PATH_REQUIRED` are retired from `ERROR_CODES` (comment left in place); `SELF_REPORT_NOT_AVAILABLE` and `QR_ORDER_NOT_ACCEPTED` are new.
- **Staff order payloads** still carry `prepayRequired: false` at runtime (raw rows) until the column drop; the contract no longer lists it.
- **One-time owner note** (§4.3 item 4): skipped; there is no settings notes pattern, and the cleanup strips the keys, so a release note covers it.
- **"Order more"** on the tracker links back to the table's menu (the checkout remembers it for that tracking token); name and phone are not prefilled.
- **Cleanup script** `apps/api/scripts/strip-qr-prepay.ts` (dry run by default, `--apply` to write, idempotent): on the dev DB the dry run listed 152 businesses with a legacy key (two with a live value: `apla-adda` `qrPrepayAbove: 200`, one with `requirePrepayment: true`) and 0 open QR orders flagged `prepay_required`; `--apply` cleaned 152 and cleared 0; a re-run finds none. Production: run after the new API build is live.
