# PRD 04 — Orders and kitchen display

- **Status:** Draft · **Owner:** product · **Last updated:** 2026-10-07 (design amendments, §13)
- **Scope:** parity with the current app plus every audit fix and launch decision. Planned features that don't exist yet are out of scope (see GAPS.md "Out of scope", including its 2026-10-06 update).
- **Builds on:** [00-foundations.md](00-foundations.md) for personas, roles, tenancy, errors, data-fetching, design system and shared packages. Don't restate those here; reference them by section. Cited sections: §4 capability map, §6 data fetching, §7 errors, §8 money paths and idempotency, §9 realtime, §10 offline, §13 design system.
- **Related PRDs:** [03-pos-checkout.md](03-pos-checkout.md) (shared payment component and gateway guard, order-item contract), [05-tables-reservations-waitlist.md](05-tables-reservations-waitlist.md) (tables for transfer/split), [PRD 06](06-online-ordering-customer-accounts.md) (customer self-report and order tracker).

## 1. Problem and goals

Staff work open orders, approve customer orders, take payments and refunds, and the kitchen works tickets. Today no order list is live except the approval queue (which misses QR orders), refunds drop the chosen method and reason, a pending gateway refund looks like an error, staff can collect a second payment next to a customer's self-report, every list shows failures as "empty", and the KDS tears down the app-wide socket.

| # | Goal (measurable at launch) |
|---|---|
| G1 | Every order list and the KDS reflect a change made on another device within 2 s while connected, and within one poll interval (≤ 15 s) while disconnected. |
| G2 | No refund is issued twice or the wrong way: method and reason are honoured, and a pending gateway refund blocks another refund on that payment, including after reload. |
| G3 | No order can be collected twice while a customer self-report is open, and a stale confirm/reject never applies (pinned by `expectedUpdatedAt`). |
| G4 | The UI offers only server-legal status and item transitions: 0 transition 400s in e2e. |
| G5 | Leaving the KDS never disconnects the shared socket: the plan-change listener still fires afterwards (e2e). |

## 2. Personas and roles

Personas per 00 §1 (roles §2): floor staff and cashier (STAFF), shift manager (MANAGER), owner, kitchen (STAFF on a KDS device), read-only (ACCOUNTANT; VIEWER role removed (decision 2026-10-07)). "STAFF+" = SUPER_ADMIN, FRANCHISE_OWNER, BUSINESS_OWNER, MANAGER, STAFF; "MANAGER+" excludes STAFF. Gates come from the capability map (00 §4).

| Capability | STAFF | MANAGER+ | ACCOUNTANT | Backend source |
|---|---|---|---|---|
| Read lists, stats, detail, payments | yes (no revenue KPIs, Q33) | yes | yes; sees revenue (Q33). VIEWER role removed (decision 2026-10-07), so no name masking (Q46 moot) | no `@BusinessRoles` today; revenue fields MANAGER+/ACCOUNTANT (Q33, PRD 14) |
| Order status change (prepare, ready, serve, complete, cancel) | yes | yes | no | `PATCH …/status` STAFF+ |
| Approve / reject a `pending_approval` order | **no** | yes | no | Decision BE-29: one MANAGER+ policy |
| Item add / qty / remove / cancel / status, bulk status | yes (settled orders: no) | yes | no | STAFF+; settled → `PAID_ORDER_EDIT_REQUIRES_MANAGER` |
| Order discount | ≤ 20 %, or more with a manager PIN approval (ORD-FR-71) | any | no | `POST …/discount` STAFF+ + `DISCOUNT_REQUIRES_MANAGER`; PIN approval BE-POS-03 |
| Transfer, split | yes | yes | no | STAFF+ |
| Merge | no | yes | no | `POST …/merge` MANAGER+ |
| Delete order | no | yes | no | `DELETE …/orders/:id` MANAGER+ (`ORDER_HAS_PAYMENTS`) |
| Record payment / split, gateway charge | yes | yes | no | STAFF+ |
| Clear a pending gateway attempt ("don't charge again" guard) manually | no | yes, audited | no | BE-POS-06 (Q43) |
| Confirm / reject self-report | yes | yes | no | Decision 2026-10-05: STAFF may confirm |
| Refund, refund history | no | yes | no | refund MANAGER+ |
| Void payment | no | yes | no | `DELETE …/payments/:id` MANAGER+ |
| E-invoice / e-way bill generate | no | yes | no | MANAGER+ |
| E-invoice status read | no | yes | ACCOUNTANT yes | MANAGER+ + ACCOUNTANT |
| Reprint KOT, send/print receipt | yes | yes | no | STAFF+ |
| Orders export | no | yes | no | `GET …/orders/export` MANAGER+ |
| KDS (incl. marking items `served`, Q52) | yes | yes | read-only | feature `kds` + plan PRO (`kitchenDisplay`) |

## 3. Scope

- **In:**
  - `/orders` overview — [orders](<../current/pages/(protected)/[business]/[slug]/orders/page.md>)
  - `/orders/pending` — [orders/pending](<../current/pages/(protected)/[business]/[slug]/orders/pending/page.md>)
  - `/orders/pending-approval` — [orders/pending-approval](<../current/pages/(protected)/[business]/[slug]/orders/pending-approval/page.md>)
  - `/orders/history` — [orders/history](<../current/pages/(protected)/[business]/[slug]/orders/history/page.md>)
  - `/orders/completed` — [orders/completed](<../current/pages/(protected)/[business]/[slug]/orders/completed/page.md>)
  - `/orders/[orderId]` — [orders/[orderId]](<../current/pages/(protected)/[business]/[slug]/orders/[orderId]/page.md>)
  - `/kitchen-display/orders` — [kitchen-display/orders](<../current/pages/(protected)/[business]/[slug]/kitchen-display/orders/page.md>)
  - `/kitchen-display/status` — [kitchen-display/status](<../current/pages/(protected)/[business]/[slug]/kitchen-display/status/page.md>)
- **Out / non-goals:**
  - Per-vertical order vocabulary ("Appointments" headings, ORD-FR-16) and orders created by appointment checkout: deferred (decision 2026-10-06: restaurant-only launch; PRD 12 is deferred). Every launch business type uses the orders vocabulary.
  - KDS "completed since T" server filter (`KITCHEN-DISPLAY-STATUS-SA-01`, GAPS §5).
  - Push notifications (GAPS §5); alerts are in-page sound and visual only.
  - Cancelling items from the KDS (cancel goes through cancel-item, which re-prices).
  - The public order display board (`/display/:slug`), owned by [PRD 19](19-public-site-tracking.md); the hall display reuses its data source (ORD-FR-63).
  - `pending_approval` tickets on the KDS: only accepted orders reach the kitchen (Q53).
  - Merging an order that has payments: refused by the server (Q54).
  - SMS order or refund notifications (decision 2026-10-06, SMS deferred).
  - Non-INR currencies and non-GST tax displays: hidden at launch (decision 2026-10-06, India-only launch); formatting code stays currency-generic.

## 4. User stories

| ID | Story |
|---|---|
| ORD-US-01 | As floor staff, I want the open-orders list to update by itself, so that I never work from a stale queue. |
| ORD-US-02 | As a manager, I want to approve or reject customer orders as they arrive, with a sound, so that QR and online orders reach the kitchen quickly. |
| ORD-US-03 | As a manager, I want to refund a payment by the method I choose, with a reason, and see when a gateway refund is still pending, so that I never refund twice. |
| ORD-US-04 | As a cashier, I want to confirm or reject a payment the customer says they made, so that the bill is only marked paid when the money arrived. |
| ORD-US-05 | As floor staff, I want to edit, transfer, split or merge an open order, and be told when a paid order needs a manager, so that bills stay correct. |
| ORD-US-06 | As a cook, I want tickets for my station, in priority order, with sounds, so that I prepare the right thing next. |
| ORD-US-07 | As a cook, I want to start, finish or correct an item with one tap, so that the floor knows what's ready. |
| ORD-US-08 | As a manager, I want history and completed views with server totals and an export, so that I can reconcile the day. |

## 5. Functional requirements

### 5.1 Status model (from `order.service.ts`)

Order transitions (`updateOrderStatus`; write is conditional, so a concurrent change returns 409):

| From | Allowed to |
|---|---|
| `pending_approval` | `active`, `cancelled` (MANAGER+, BE-29) |
| `active` | `preparing`, `completed`, `cancelled` |
| `preparing` | `ready`, `cancelled` |
| `ready` | `serving`, `completed`, `cancelled` |
| `serving` | `completed`, `cancelled` |
| `completed`, `cancelled`, `refunded` | — |

Item transitions (`ITEM_STATUS_TRANSITIONS`; only while the order is `active`, `preparing` or `ready`; cancelling only through cancel-item):

| From | Allowed to |
|---|---|
| `pending` | `preparing`, `ready`, `served` |
| `preparing` | `pending`, `ready`, `served` |
| `ready` | `preparing`, `served` |
| `served`, `cancelled` | — (terminal) |

Order status derived from items (`deriveOrderStatus`, cancelled items ignored): all `served` → `serving`; all `ready`/`served` → `ready`; any started and order `active` → `preparing`.

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `ORD-FR-01` | Both tables above live in `packages/domain` (generated from the backend, CI diff). Every status and item action is offered only if the table allows it from the current status. | Unit: for each status the action set equals the table. E2E: no "Complete" on a `preparing` order; no item actions on `pending_approval`. | `ORDERS-PENDING-MF-03`, `ORDERS-ORDERID-MF-09`, `KITCHEN-DISPLAY-ORDERS-MF-09`, GAPS-48 |
| `ORD-FR-02` | Completing an order with `balanceDue > 0` asks for confirmation showing the amount due. | Complete an unpaid order: a warning with the due amount appears; confirming completes it. | `ORDERS-ORDERID-MF-09` |
| `ORD-FR-03` | A 409 on any status or item write refetches the order and shows "Changed by someone else — updated". | Two devices complete the same order: the second sees the message and the completed state. | server rule, `ORDERS-ORDERID-MF-06` |
| `ORD-FR-04` | Status and payment-status badges cover every value from `packages/domain` (`ready`, `serving`, `pending_approval`, `partially_refunded`…), with business-type labels for copy. | No raw snake_case value renders anywhere in the area. | `ORDERS-PENDING-MF-07`, `ORDERS-COMPLETED-MF-05`, GAPS-48 |

### 5.2 Lists (overview, pending, history, completed)

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `ORD-FR-05` | Overview: KPIs from `GET /orders/stats`, revenue labelled "Net revenue, completed orders" and shown to MANAGER+ and ACCOUNTANT only; STAFF see operational KPIs (orders, in the kitchen, queue) only (Q33). Each tile shows unknown on its own failure; the live queue and approval prompt come from `GET /orders/active`. | Fail `orders/active` only: "In the kitchen" shows "—", not 0; the KPIs still render. As STAFF or VIEWER, no revenue tile renders and no revenue figure is in the DOM. | `ORDERS-MF-02`, `ORDERS-MF-04`, Q33 |
| `ORD-FR-06` | Stats refetch uncached after `order:completed` / `order:updated` (debounced 2 s). Needs BE-46 so the 15 s server cache doesn't serve the old value. | Complete an order: Completed and Revenue update within 3 s. | `ORDERS-MF-03`, GAPS-15, BE-46 |
| `ORD-FR-07` | Pending (open orders `active/preparing/ready/serving`): search and filters run over the full unpaginated `orders/active` result; the same actions (open, print, legal next status) exist in table and card layouts; the layout choice is a device preference. Dine-in orders can be grouped by table (`GET /orders/by-table/:tableId` for a single table). | On a phone width, Complete and Print are available on cards. | `ORDERS-PENDING-MF-05`, `ORDERS-PENDING-SA-01` (grouping P2) |
| `ORD-FR-08` | Every Refresh and every mutation refetches the affected queries (00 §6); no invalidation key without a registered consumer. | Complete from Pending: the row leaves the list without reload. Refresh issues a network request. | `ORDERS-PENDING-MF-01`, `ORDERS-HISTORY-MF-08`, `ORDERS-COMPLETED-MF-04`, GAPS-16 |
| `ORD-FR-09` | History: every filter (status from the shared enum incl. `pending_approval`, order type, from/to, page) lives in the URL and runs on the server; dates are business-timezone with an exclusive next-day end; the inputs show the URL values after reload. | `?status=cancelled&from=2026-10-01&to=2026-10-01` shows the dropdown "Cancelled", the dates filled, and that day's cancelled orders including 23:59 local. | `ORDERS-HISTORY-MF-03`, `ORDERS-HISTORY-MF-04`, `ORDERS-HISTORY-MF-07`, `ORDERS-MF-05`, GAPS-46 |
| `ORD-FR-10` | History totals: count from the server `total`; revenue shown only from a server aggregate for the same filter (BE-ORD-01), never a page sum. Until BE-ORD-01 the revenue tile is absent. | No client summing of `pricing.total` exists (lint/test). | `ORDERS-HISTORY-MF-05`, GAPS-29 |
| `ORD-FR-11` | Payment-status filter (`partially_refunded`, `refunded`) once BE-47 adds `paymentStatus`; refunds are never an order-status option. | Filter `refunded` returns orders whose payment status is refunded. | `ORDERS-HISTORY-SA-01`, `ORDERS-HISTORY-MF-07`, BE-47 |
| `ORD-FR-12` | Export: MANAGER+ only (hidden otherwise), `GET /orders/export` with the URL filters, URL from the API base, blob through the client. | As MANAGER the CSV matches the filtered list; the request URL starts with `PUBLIC_API_BASE`. | `ORDERS-HISTORY-MF-01`, `ORDERS-HISTORY-MF-02`, GAPS-52 |
| `ORD-FR-13` | Completed: presets today / yesterday / all in the business timezone on **completion** time (BE-ORD-02), paginated with `total`; totals from the server aggregate (BE-ORD-01); a "Payment" column shows a labelled status plus method. | An order created 23:50 and completed 00:10 local appears under "today". | `ORDERS-COMPLETED-MF-01`, `ORDERS-COMPLETED-MF-02`, `ORDERS-COMPLETED-MF-05`, `ORDERS-COMPLETED-SA-01` |
| `ORD-FR-14` | Every list renders exactly one of loading, error (retry), forbidden, empty, data (00 §6). | Force 500 on each list: an error with Retry, not the empty copy. | `ORDERS-PENDING-MF-04`, `ORDERS-HISTORY-MF-06`, `ORDERS-COMPLETED-MF-03`, `ORDERS-PENDING-APPROVAL-MF-06`, GAPS-13 |
| `ORD-FR-15` | Jump to an order by number (`GET /orders/by-number/:n`). | Entering an existing number opens its detail. | `ORDERS-SA-01` (P2) |
| `ORD-FR-16` | **Deferred (decision 2026-10-06: restaurant-only launch).** Business-type copy for every heading ("orders" vs "appointments" via the business-adapter vocabulary). | At launch: every heading uses the orders vocabulary for all launch business types ("Orders", "Pending orders"); no "Appointments" copy renders. Post-launch: A salon sees no "restaurant" copy. | `ORDERS-PENDING-MF-07`, GAPS-48; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `ORD-FR-73` | Overview count and revenue cards show the change against yesterday, from a second `GET /orders/stats?date=<yesterday>` read (yesterday in the business timezone) loaded independently of today's. Revenue and its delta follow ORD-FR-05 (MANAGER+ and ACCOUNTANT only); STAFF see the count delta only. The delta is signed with a text label ("+4 vs yesterday") and a status token, not colour alone. If yesterday's read fails, the cards render without a delta, never a delta against 0. | Today 42 orders and yesterday 38: the count card shows "+4 vs yesterday". At 00:30 IST the yesterday request uses the previous IST date. Fail only the yesterday read: today's cards render with no delta. As STAFF, no revenue figure or revenue delta is in the DOM. | `ORDERS-SA-03`, design-refs R01 |

### 5.3 Realtime for every list

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `ORD-FR-17` | Overview, Pending, Approval, Completed (today), order detail and both KDS screens acquire room `business:<id>` on `/orders` through the shared socket manager (00 §9) and handle `order:created`, `order:updated`, `order:completed`, `item:status` by an uncached, debounced (400 ms) refetch or a patch of the affected query. History doesn't subscribe (it is a query over the past). | Create an order on device A: it appears on device B's Pending and KDS within 2 s. | `ORDERS-MF-01`, `ORDERS-PENDING-MF-02`, `ORDERS-ORDERID-MF-11`, GAPS-33, GAPS-34 |
| `ORD-FR-18` | The live indicator is the manager's state (connected **and** join acknowledged). While disconnected or the join is refused, each subscribed screen polls uncached every 15 s (KDS 10 s); on reconnect it refetches once. | Block the socket: the badge shows "Reconnecting", and a new order appears within 15 s. | `KITCHEN-DISPLAY-ORDERS-MF-04`, `KITCHEN-DISPLAY-STATUS-MF-03`, GAPS-34, GLOBAL-REALTIME-MF-05 |
| `ORD-FR-19` | Payment writes don't emit order events today. Until BE-ORD-03, the order detail also polls uncached every 20 s while visible, and lists refetch on focus. | A customer self-report appears on an open detail page within 20 s. | `ORDERS-ORDERID-MF-11`, BE-ORD-03 |

### 5.4 Order detail

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `ORD-FR-20` | Order, payments and e-invoice load independently; a failed part shows its own error. STAFF never call the e-invoice status read. | Payments 500: the order body still renders with a payments error. | `ORDERS-ORDERID-MF-13` |
| `ORD-FR-21` | Every action is gated through the capability map per §2; read-only roles see no action buttons. Access codes (`FEATURE_DISABLED`, `FEATURE_GRACE_READONLY`, `BUSINESS_SUSPENDED`, `RATE_LIMITED`) render page or action states, not toasts (00 §7). | As ACCOUNTANT: no Complete or Reprint (VIEWER and its name masking removed 2026-10-07). As STAFF: no Refund, no E-invoice. | `ORDERS-ORDERID-MF-08`, `ORDERS-ORDERID-SA-07`, GAPS-35, Q46 |
| `ORD-FR-22` | Add payment uses the shared payment component from PRD 03 (POS-FR-35..46): key per attempt, card reference / UTR / tip sent, split with one key, gateway state machine and persisted "don't charge again" guard, masked STAFF gateway read. | The POS payment e2e suite also passes from the order page. | `ORDERS-ORDERID-MF-01`, `ORDERS-ORDERID-MF-03`, `ORDERS-ORDERID-MF-08`, GAPS-23, GAPS-26, GAPS-28 |
| `ORD-FR-23` | A pending gateway attempt for this order, read from the server per order (BE-POS-06, Q43; the device copy is the fallback until it lands), replaces Add payment with the guard state and "Check again" on every device. | Start a Stripe charge on the POS, close the tab, open the order on another device: the guard shows. | `POS-NEW-ORDER-MF-07`, Q43, BE-POS-06 |
| `ORD-FR-24` | Activity log shows actor names resolved server-side (BE-ORD-04); until then "Staff member" rather than a raw id. | No UUID is rendered in the activity log. | `ORDERS-ORDERID-MF-17` |
| `ORD-FR-25` | Every dialog's open state is two-way and resets after a failure; Escape cancels. | Fail Mark complete: the dialog can be reopened immediately. | `ORDERS-ORDERID-MF-15`, `ORDERS-PENDING-MF-06`, GAPS-22 |

### 5.5 Self-reported payment ("Payment reported by customer")

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `ORD-FR-26` | An open self-report (`status = pending` and `idempotencyKey = self-report:<orderId>`, recognised by a helper in `packages/domain`) shows a card: amount, method, reference ("none given" if absent), reported-at (creation time), and "Check your bank or UPI app before confirming". The payment row shows "Awaiting confirmation". | Fixture with an open report renders the card with `createdAt`, not `updatedAt`. | `ORDERS-ORDERID-MF-14`, GAPS-27 |
| `ORD-FR-27` | Confirm (STAFF+) has a confirm step, then `POST /payments/self-reports/:paymentId/confirm {expectedUpdatedAt}` using the **loaded row's** `updatedAt`. Reject opens a dialog with an optional reason (≤ 500) and sends `{expectedUpdatedAt, reason?}`. Both buttons for that row are disabled while either request is in flight. | Request bodies carry the loaded timestamp; a double tap sends one request. | FIX-LOG C3, GAPS-27 |
| `ORD-FR-28` | Outcomes: success → refetch, toast with amount; 409 → "This payment changed or was already processed. It has been refreshed — check it again." and refetch; 400 (not pending, order paid/cancelled, amount > balance) → server message and refetch; 429 → retry time. | Customer edits the report after staff loaded it: confirm shows the 409 copy and the refreshed card. | FIX-LOG C3 |
| `ORD-FR-29` | While a report is open, Add payment is hidden and replaced by "Confirm or reject the customer's report first", with an explicit override "Collect a different payment" that needs a second confirmation stating the customer may be charged twice. | With an open report there is no direct Add payment; using the override requires the extra confirm. | `ORDERS-ORDERID-MF-04` |
| `ORD-FR-30` | A report superseded by full settlement disappears on the next refetch; no client action is needed. | Pay the full balance by cash: the card disappears. | FIX-LOG C3 |

### 5.6 Refunds

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `ORD-FR-31` | Refund (MANAGER+) is offered on any payment with remaining refundable > 0 (`completed` or `partially_refunded`). Remaining = amount − completed refunds − pending refunds, from `GET /payments/:id/refunds`. The amount defaults to and is capped at the remaining. | A payment of 100 with a 30 refund offers up to 70. A fully refunded payment offers no refund. | `ORDERS-ORDERID-MF-10`, `ORDERS-ORDERID-SA-05` |
| `ORD-FR-32` | The dialog sends the chosen `refundMethod` (original gateway, cash, card, UPI, other) and `reason` (≤ 1000) as entered; a confirm step names the method ("Refund 70.00 in cash"). Cash/other refunds are local; a gateway method on a gateway payment goes back through the gateway. | Choose cash on a Razorpay payment: body has `refundMethod: "cash"` and the reason; no gateway call. | `ORDERS-ORDERID-MF-02`, GAPS-28 |
| `ORD-FR-33` | Gateway refund states, derived from the refunds list so they survive reload: `GATEWAY_REFUND_PENDING` (503) or a refund row `pending` → the payment shows "Refund pending at the gateway — don't refund this another way", and every refund action on that payment is disabled until the row resolves; `REFUND_IN_PROGRESS` (409) → the same state with "Check again in a few minutes"; `GATEWAY_REFUND_FAILED` (422) → "Nothing was refunded" with the server reason, refund available again. | Stub 503: the pending badge shows; reload: it is still shown and Refund is disabled; once the reconciler completes it, the badge clears on refetch. | `ORDERS-ORDERID-MF-05`, GLOBAL-ERRORS-SA-02 |
| `ORD-FR-34` | Refunds never reopen the balance: after a refund the order shows payment status `partially_refunded`/`refunded` and net paid; the UI never shows a new balance due because of a refund. | Refund 30 on a paid 100 order: balance due stays 0, status `partially_refunded`. | FIX-LOG Decision 2026-10-05 |
| `ORD-FR-35` | A `refundRequired` excess (from settlement or an item edit) shows a "Refund X due" badge on the payment and the order, in the payment's own currency, linking to the refund dialog prefilled with X. | Remove an item from a paid order: the badge and prefilled refund appear. | `ORDERS-ORDERID-SA-01` |
| `ORD-FR-36` | **P0.** Each refund attempt mints one client idempotency key (00 §8), sent as `idempotencyKey` on `POST /payments/:id/refund` (BE-ORD-06, Q51) and reused on every retry until a definitive response; after an unknown outcome (timeout, network error, 5xx) the dialog stays locked on "Checking refund…" until the keyed retry resolves. Submits are single-flight and respect the refund throttle (1/2 s, 3/10 s). A new key is minted only after a definitive response. | Drop the response of a cash refund at the proxy and retry: exactly one refund row exists and the UI shows it. Double click sends one request. Two refunds of 10 entered deliberately one after another (two dialogs) create two rows. | GAPS-23, Q51, BE-ORD-06 |

### 5.7 Cancel, edit, discount, delete

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `ORD-FR-37` | Cancel order (legal states only) with optional reason. `REFUND_REQUIRED` (400) shows the net paid amount and "Refund the payments first", with links to each refundable payment; after refunds, cancel is offered again. | Cancel a paid order: the code path shows the amount and links. | `ORDERS-ORDERID-SA-03`, `ORDERS-ORDERID-MF-06`, `ORDERS-PENDING-APPROVAL-MF-04` |
| `ORD-FR-38` | Item edits on `active/preparing/ready` orders: add items (picker using the PRD 03 cart builder and order-item contract), change quantity, remove, cancel with a reason from `packages/domain` (`customer_changed_mind`, `out_of_stock`, `wrong_item`, `kitchen_error`, `other`). The edit preview total comes from `POST /orders/quote`; the saved total from the response. | Add a size + group add-on item to an open order: no contract 400; the preview equals the saved total. | `ORDERS-ORDERID-SA-01`, GAPS-24, GAPS-25 |
| `ORD-FR-39` | Settled orders (`paid`, `partially_refunded`, `refunded`): STAFF see edit controls disabled with "A manager must change a paid order"; a `PAID_ORDER_EDIT_REQUIRES_MANAGER` 403 shows the same copy. MANAGER+ edits: adding items reopens the order as `partial` (shown), removing items shows the excess as "Refund X due" (ORD-FR-35). | STAFF on a paid order can't open the editor; MANAGER adds an item and the payment status shows partial. | README codes, `ORDERS-ORDERID-SA-01` |
| `ORD-FR-40` | Apply or change the order discount (`POST /orders/:id/discount`) with the same rules and `DISCOUNT_REQUIRES_MANAGER` handling as POS-FR-21..23, including "Manager approval" (ORD-FR-71). | STAFF 25 % gets the manager choices; MANAGER 25 % succeeds. | `ORDERS-ORDERID-SA-02` |
| `ORD-FR-71` | **Manager PIN approval on the order page** (decision 2026-10-06, Q41). When `POST /orders/:id/discount` returns `DISCOUNT_REQUIRES_MANAGER`, the same shared dialog as POS-FR-69..72 opens; the approval token is bound to this order id and discount, sent once on the retried `POST /orders/:id/discount`, then dropped. The discount and approver appear in the order's activity log from the server audit. Codes `MANAGER_PIN_INVALID`, `MANAGER_PIN_LOCKED`, `MANAGER_APPROVAL_EXPIRED` behave as POS-FR-71. Depends on BE-POS-03. | Given STAFF on an open order applying 30 %, when a manager enters the correct PIN, then the discount is applied and the activity log shows "Discount 30 % approved by <manager>". Reusing the token on another order is refused. No PIN or token remains in client storage. | `ORDERS-ORDERID-SA-02`, Q41, BE-POS-03 |
| `ORD-FR-41` | Delete (MANAGER+) only for non-active orders; `ORDER_HAS_PAYMENTS` shows "This order has payments or an invoice, so it stays in your records" and offers cancel instead. | Delete a paid cancelled order: the code copy shows. | GLOBAL-ERRORS-SA-02 |

### 5.8 Split, merge, transfer

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `ORD-FR-42` | Transfer (STAFF+, `POST …/transfer {targetTableId}`): only for orders on a table, not completed/cancelled; target picker lists `available` or `reserved` tables other than the current one (requires `tables`). | Transfer T1 → T2: the order shows T2; T1 shows available after refetch. | `ORDERS-ORDERID-SA-04` |
| `ORD-FR-43` | Split (STAFF+, `POST …/split {itemIds, targetTableId}`): only on `active/preparing/ready`; select ≥ 1 non-cancelled item and a target table (`available`/`reserved`); selecting every item is presented as a transfer. The new order opens after success. | Split 2 of 3 items to T5: two orders exist with the right items and server totals. | `ORDERS-ORDERID-SA-04` |
| `ORD-FR-44` | Merge (MANAGER+, `POST …/merge {sourceOrderId}`): pick another open order (not `completed/cancelled/pending_approval`, not itself, and with no payments) and confirm that the source is merged into this one (Q54). Orders with payments aren't offered as sources; if the server refuses because the source has payments, its message is shown. The response is the target order: the UI navigates to it, shows its server total as one bill, and shows the source as cancelled with its table freed. | Merge B (unpaid, table T2) into A: the response is A with both item sets and one total; B shows `cancelled`; T2 shows available after refetch. An order with a payment isn't listed as a merge source; forcing it returns the server message. | `ORDERS-ORDERID-SA-04`, Q54 |
| `ORD-FR-45` | All three refetch both orders, the tables query and any open list; server messages are shown on 400. | Transfer to an occupied table shows the server message. | GAPS-19 |

### 5.9 Pending approval (QR and online)

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `ORD-FR-46` | The queue lists every `pending_approval` order regardless of source (`GET /orders?status=pending_approval`, paginated with `total`); live via ORD-FR-17 with no channel filter. A source badge says Online or QR. Rows open the order detail. | A QR order appears live with a QR badge; 60 orders show "50 of 60" with paging. | `ORDERS-PENDING-APPROVAL-MF-01`, `ORDERS-PENDING-APPROVAL-MF-05`, `ORDERS-PENDING-APPROVAL-MF-07`, GAPS-34 |
| `ORD-FR-47` | Approve and reject are MANAGER+ only, through `POST /orders/:id/accept` and `/reject {reason?}` (Decision BE-29). Other roles see the queue read-only with "Waiting for a manager". The backend must refuse `pending_approval → active/cancelled` via `PATCH …/status` below MANAGER (BE-29). | As STAFF: no buttons. As MANAGER: approve moves the order to Pending live on other devices. | `ORDERS-PENDING-APPROVAL-MF-02`, `ORDERS-PENDING-APPROVAL-MF-03`, BE-29 |
| `ORD-FR-48` | Optimistic removal with rollback; a 409 means another manager decided — remove the row and say so. Reject of a prepaid order returning `REFUND_REQUIRED` routes to the refund flow (ORD-FR-37). | Two managers approve together: the second sees "Already handled". | `ORDERS-PENDING-APPROVAL-MF-04`, BE-44 |
| `ORD-FR-49` | New approval requests play an alert (sound unlocked on first gesture, ORD-FR-58) and raise a visual badge in the shell nav (the server's `total`). **Amended 2026-10-07:** managers (MANAGER+) get the alert anywhere in the app, not only on the queue: one chime per new order, then a reminder every 60 s while any order waits; both follow the device mute. Off the Approval tab a toast offers View. The waiting age turns `warning` at 2 min and `destructive` at 5 min, in words. | `order:created` with `pending_approval` plays the alert once; with an order still waiting, the reminder plays after 60 s; muted, neither plays and the badge still shows. | `ORDERS-PENDING-APPROVAL-SA-01`, decision 2026-10-07 |

### 5.10 Kitchen display (queue)

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `ORD-FR-50` | Route gated on feature `kds` and plan (PRO, `kitchenDisplay`, resolved from the business owner per BE-15). `PLAN_FEATURE_REQUIRED` → upgrade state; a stations-list 403 shows its reason, not "no stations". | Manager on a PRO business loads stations (after BE-15); a FREE business sees the upgrade state. | `KITCHEN-DISPLAY-ORDERS-MF-07`, GAPS-38, BE-15 |
| `ORD-FR-51` | Item actions follow the item table: Start (`pending → preparing`), Done (`preparing → ready`), Back (`preparing → pending`, `ready → preparing`) for corrections, Served (`ready → served`, available to STAFF+, Q52). Optimistic per item with revert on failure, single-flight per item. The KDS shows only accepted orders: `pending_approval` orders are never rendered as tickets (Q53; excluded by the KDS query, BE-ORD-05, and filtered client-side until it lands); approval stays on the approval queue (ORD-FR-46..49). The order detail page (ORD-FR-20) shows each line's kitchen status from `items[].status` and offers the same legal item actions per line, including Mark served on `ready` items (STAFF+), so floor staff can serve from the order page. | Back on a ready item returns it to preparing; a second tap while in flight is ignored. As STAFF, Served on a ready item succeeds. A QR order in `pending_approval` doesn't appear on the KDS; after a manager accepts it, it appears within 2 s. On the order page as STAFF, a `ready` line shows "Ready" and Mark served; tapping it sends one `PATCH …/orders/:orderId/items/:itemId/status {status: 'served'}` and the line shows Served; a `pending` line offers no Mark served. | `KITCHEN-DISPLAY-ORDERS-MF-09`, `KITCHEN-DISPLAY-ORDERS-SA-02`, `ORDERS-ORDERID-SA-08`, Q52, Q53, BE-ORD-05, design-refs R04 |
| `ORD-FR-52` | Start all and Station ready use one `PATCH …/items/bulk-status` call with only the eligible item ids. | Start all on a 6-item ticket sends one request. | `KITCHEN-DISPLAY-ORDERS-MF-10` |
| `ORD-FR-53` | Readiness ignores cancelled items (as `deriveOrderStatus`). Complete order is offered when every non-cancelled item is `ready`/`served`, no station is selected, and the order status allows `completed`. An order with no non-cancelled items is never "ready". | A ticket with one cancelled and two ready items offers Complete. | `KITCHEN-DISPLAY-ORDERS-MF-01`, `KITCHEN-DISPLAY-STATUS-MF-01` |
| `ORD-FR-54` | Stations: `?stationId` in the URL; the server returns only the station's non-ready items and `_stationMeta`; the ticket shows "Waiting on other stations (N items)" from `otherPendingItems`; Station ready marks the shown items ready and the ticket leaves this station's view. | Two-station order: station A done → ticket leaves A, shows on B; A's ticket showed B's pending count. | `KITCHEN-DISPLAY-ORDERS-MF-05` |
| `ORD-FR-55` | Sort by priority weight (urgent 3, high 2, normal 1, low 0) then oldest; elapsed time ticks each second with warning at 10 min and critical at 15 min; QR source badge; client-side filter tabs all / pending / preparing / ready with counts. A ticket also shows a "Late" flag (text plus the `destructive` token) once the current time passes the order's own target time (`estimatedCompletionTime`); the same flag shows on the table details panel (PRD 05 `TBL-FR-44`) and the order page. Orders without a target time get only the elapsed bands. A default target for orders created without `estimatedMinutes` (as the POS creates them) needs BE-DR-05; until it ships, only orders with a target can show Late. | An urgent ticket created last sorts first. A ticket with `estimatedCompletionTime` 12:20 shows "Late" at 12:21 even at 8 minutes elapsed; a ticket without a target never shows "Late". | parity, `KITCHEN-DISPLAY-ORDERS-SA-03`, design-refs R04, BE-DR-05 |
| `ORD-FR-56` | Read-only roles get a view-only KDS (no actions). | ACCOUNTANT sees tickets and no buttons (VIEWER role removed (decision 2026-10-07)). | `KITCHEN-DISPLAY-ORDERS-MF-08` |
| `ORD-FR-57` | Errors are classified (00 §7): 409 → refetch and "Changed elsewhere"; `FEATURE_GRACE_READONLY` → read-only banner; `RATE_LIMITED` → retry time; other 400s → server message. | Each case has a component test. | `KITCHEN-DISPLAY-ORDERS-MF-06` |
| `ORD-FR-58` | Sounds (Web Audio): new order chime, urgent/high double beep, cancelled item, all ready. Audio unlocks on the first user gesture; until then a "Sound is blocked — tap to enable" control shows. Mute is a device preference. | Fresh load without interaction: the blocked control shows; after a tap the next order chimes. | GAPS-49 |
| `ORD-FR-59` | Socket use per 00 §9: the KDS acquires `business:<id>` through the manager and releases it on unmount without disconnecting; every handler it adds is removed; join ack codes map to states (`UNAUTHENTICATED` → sign in, `FORBIDDEN` → no access, `BUSINESS_SUSPENDED`/`BUSINESS_DELETED` → suspended screen). A server-forced leave stops showing tickets at once. | Visit KDS 3×, leave: one set of handlers; `subscription:plan_changed` still reaches the shell. | `KITCHEN-DISPLAY-ORDERS-MF-03`, `KITCHEN-DISPLAY-ORDERS-MF-11`, GAPS-33, GLOBAL-REALTIME-MF-01, GLOBAL-REALTIME-MF-02, GLOBAL-REALTIME-MF-03 |
| `ORD-FR-60` | Load errors show an error state with retry, never "All caught up". | 500 on `orders/active` shows the error. | `KITCHEN-DISPLAY-ORDERS-MF-02` |
| `ORD-FR-61` | Reprint KOT per ticket from the server response (as ORD-FR-66). | Reprint prints only non-cancelled items. | `KITCHEN-DISPLAY-ORDERS-SA-01` (P2) |
| `ORD-FR-62` | Fullscreen toggle; the station picker uses the shared Select. | Picker is a `packages/ui` Select. | `KITCHEN-DISPLAY-ORDERS-MF-12` |

### 5.11 Hall display (`kitchen-display/status`)

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `ORD-FR-63` | The hall board shows order numbers and status only, from the same minimal source as the public display board (`join:display <slug>` → `display:changed {orderId, status}`); no customer data reaches the hall screen. | Network capture on the hall screen shows no customer name, phone or items. | `KITCHEN-DISPLAY-STATUS-MF-05`, README "Public order display" |
| `ORD-FR-64` | Preparing = the display queue's `preparing` orders; Ready = its `ready` orders. **Amended 2026-10-07:** the "Picked up" column is dropped until the display queue returns `active` orders and recent completions by `actualCompletionTime` (API follow-up BE-ORD-07). Numbers are the order number's last four characters, as on the receipt. | The board shows Preparing and Ready only; no customer name, phone or item reaches it. | `KITCHEN-DISPLAY-STATUS-MF-01`, `KITCHEN-DISPLAY-STATUS-MF-06`, decision 2026-10-07 | **Amended again 2026-10-07 (BE-ORD-07, BE-ORD-11):** Preparing = `active` + `preparing`; Ready = `ready` + `serving`; Picked up = `completed` within 30 min by `actualCompletionTime`; numbers are the day's call number (the last four characters for older orders).
| `ORD-FR-65` | Same socket rules, fallback poll and error state as the queue (ORD-FR-18, -59, -60); auto-scroll pauses 10 s on interaction; controls auto-hide after 5 s. Colours use design tokens only (00 §13). | Block the socket: the board keeps updating by poll. | `KITCHEN-DISPLAY-STATUS-MF-02`, `KITCHEN-DISPLAY-STATUS-MF-03`, `KITCHEN-DISPLAY-STATUS-MF-04`, `KITCHEN-DISPLAY-STATUS-MF-07` |

### 5.12 Receipts, KOT and invoices

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `ORD-FR-66` | Reprint KOT (`POST …/reprint-kot`) prints from the response's `kot` payload in an in-page print view (no pop-up); exactly one outcome message. | With pop-ups blocked, printing still works and only one toast shows. | `ORDERS-ORDERID-MF-16` |
| `ORD-FR-67` | Print opens the receipt for the latest settled payment; `?print=true` is consumed once through the router; with no settled payment it says so. Receipt, payment and delivery-history reads are uncached. | `?print=true` on an order with a cancelled self-report and a cash payment prints the cash payment once. | `ORDERS-ORDERID-MF-07`, `ORDERS-ORDERID-MF-12` |
| `ORD-FR-68` | Receipt outputs (print, PDF, thermal via API-base URL, send by email/WhatsApp) as POS-FR-50..51. | Shared component test suite. | `POS-NEW-ORDER-MF-21` |
| `ORD-FR-69` | E-invoice card: status badge (`simulated` shown as "Simulated — not valid"), IRN, time, e-way bill; Generate e-invoice when an invoice number exists and no IRN; Generate e-way bill for delivery orders without one; MANAGER+ only. | STAFF see no generate buttons and make no e-invoice requests. | `ORDERS-ORDERID-MF-08` |
| `ORD-FR-72` | **Manual clear of a pending gateway attempt** (Q43). On an order whose gateway guard is stuck (no settlement, no definitive failure), MANAGER+ see "Clear payment guard" behind a confirm that names the gateway, amount and start time and asks for a reason (required, ≤ 500); it calls the BE-POS-06 clear endpoint, which audits it. STAFF and below see no control. Automatic clears (settlement, definitive failure) need no action. | As MANAGER, clearing with a reason removes the guard on every device and Add payment returns; the activity log shows the clear with the reason. As STAFF the control is absent. | Q43, BE-POS-06, `POS-NEW-ORDER-MF-07` |
| `ORD-FR-70` | Void a mistaken payment (MANAGER+, `DELETE …/payments/:id`) with a confirm naming the amount; server messages shown. | Voiding refetches payments and balance. | `ORDERS-ORDERID-SA-06` (P2) |

## 6. Data and contracts

**Endpoints** (prefix `/api/v1/business/:businessId`):

| Method + path | Use |
|---|---|
| `GET /orders/stats`, `GET /orders/active[?stationId&excludePendingApproval]`, `GET /orders?status&paymentStatus&orderType&fromDate&toDate&completedFrom&completedTo&limit&offset`, `GET /orders/summary` (same filters), `GET /orders/by-number/:n`, `GET /orders/:id`, `GET /orders/export` | Lists, aggregate, detail, export |
| `PATCH /orders/:id/status {status, reason?}` | Status (not for approval, BE-29) |
| `POST /orders/:id/accept`, `POST /orders/:id/reject {reason?}` | Approval (MANAGER+) |
| `POST /orders/:id/items`, `PATCH /orders/:id/items/quantity`, `DELETE /orders/:id/items/:itemId`, `PATCH /orders/:id/items/:itemId/cancel {reason}`, `PATCH /orders/:id/items/:itemId/status {status}`, `PATCH /orders/:id/items/bulk-status {itemIds, status}` | Items; responses may carry `refundDue` |
| `POST /orders/:id/discount`, `POST /orders/quote` | Discount, previews |
| `POST /orders/:id/transfer {targetTableId}`, `/merge {sourceOrderId}`, `/split {itemIds, targetTableId}` | Table moves |
| `DELETE /orders/:id` | Delete (`ORDER_HAS_PAYMENTS`) |
| `GET /payments/order/:orderId` (`payments`, `totalPaid` net settled) | Payments |
| `POST /payments`, `/payments/split`, Stripe/Razorpay routes | Shared with PRD 03 |
| `POST /payments/self-reports/:paymentId/{confirm,reject}` `{expectedUpdatedAt, reason?}` | Self-report |
| `POST /payments/:id/refund {amount, reason?, refundMethod, idempotencyKey}` (key: **BE-ORD-06**), `GET /payments/:id/refunds` | Refunds |
| Manager approval (**BE-POS-03**), pending gateway attempt read/clear (**BE-POS-06**) | Shared with PRD 03 |
| `DELETE /payments/:id` | Void |
| `GET /payments/:id/receipt`, `GET /payments/:id`, `GET /orders/:id/receipt-deliveries`, `POST /orders/:id/send-receipt`, `GET /orders/:id/thermal-receipt`, `POST /orders/:id/reprint-kot` | Receipts, KOT |
| `GET /tax/einvoice/status/:orderId`, `POST /tax/einvoice/generate/:orderId`, `POST /tax/einvoice/eway-bill/:orderId` | E-invoice |
| `GET /kitchen-stations` | Stations |

**Contract types:** `Order`, `OrderItem`, `OrderStatus`, `ItemStatus`, `PaymentStatus`, `Payment` (incl. `settlementInfo.refundRequired`), `Refund {status: pending|completed|failed, method, reason, gateway?}`, `SelfReportConfirmRequest`, `RefundRequest`, `KotPayload`, `StationMeta`, `ApiError` codes (00 §7).

**Domain constants:** order and item transition tables, `deriveReadiness` (cancelled excluded), cancel-item reasons, priority weights, `isOpenSelfReport`, KDS thresholds (10/15 min), poll intervals (15 s lists, 10 s KDS, 20 s detail).

**Validation:** refund amount (minor units, `0 < x ≤ remaining`), reason ≤ 1000; self-report reject reason ≤ 500; cancel-item reason enum; split `itemIds` ≥ 1.

**Client state:** queries `orders.active`, `orders.list(filters)`, `orders.stats`, `order(id)`, `payments(orderId)`, `refunds(paymentId)`, `kitchenStations`; device prefs `kds.sound`, `hall.sound`, `orders.pending.view`; gateway guard (PRD 03). No PII persisted.

**Realtime:** `/orders` namespace, room `business:<id>`: `order:created`, `order:updated`, `order:completed {orderId}`, `item:status {orderId, itemId, status, order}`; display channel `join:display <slug>` → `display:changed {orderId, status}` (hall board). Ack codes per 00 §9.

## 7. States and errors

| Screen | Loading | Empty | Error | Forbidden | Feature-disabled | Grace read-only | Offline |
|---|---|---|---|---|---|---|---|
| Overview / lists | skeleton | per list copy | per section with retry | — | — | actions disabled | error + last data marked stale |
| Approval | skeleton | "No orders waiting" | retry | read-only for STAFF | — | read-only | as lists |
| Detail | skeleton per part | — | per part | actions hidden | — | actions disabled | read-only, stale marker |
| KDS / hall | skeleton tickets | "All caught up" (only on success) | retry | read-only | `kds` disabled / plan upgrade | read-only | poll fallback, "Reconnecting" |

| Code | Behaviour |
|---|---|
| `REFUND_REQUIRED` (400) | ORD-FR-37 |
| `GATEWAY_REFUND_PENDING` (503), `REFUND_IN_PROGRESS` (409) | Pending refund state, refund disabled (ORD-FR-33) |
| `GATEWAY_REFUND_FAILED` (422) | "Nothing was refunded" + reason |
| `PAID_ORDER_EDIT_REQUIRES_MANAGER` (403) | ORD-FR-39 |
| `DISCOUNT_REQUIRES_MANAGER` (403) | ORD-FR-40, -71 |
| `MANAGER_PIN_INVALID`, `MANAGER_PIN_LOCKED`, `MANAGER_APPROVAL_EXPIRED` | ORD-FR-71 (as POS-FR-71) |
| `ORDER_HAS_PAYMENTS` (400) | ORD-FR-41 |
| `PAYMENT_NOT_APPLIED`, `GATEWAY_METHOD_NOT_MANUAL`, `GATEWAY_NOT_CONFIGURED` | As PRD 03 |
| Self-report 409 / 400 | ORD-FR-28 |
| Status/item 409 | ORD-FR-03 |
| `PLAN_FEATURE_REQUIRED`, `FEATURE_DISABLED`, `FEATURE_GRACE_READONLY`, `RATE_LIMITED`, `BUSINESS_SUSPENDED` | 00 §7 |
| Socket `UNAUTHENTICATED`, `FORBIDDEN`, `BUSINESS_SUSPENDED`, `BUSINESS_DELETED` | ORD-FR-59 |

## 8. Non-functional requirements

| Area | Requirement |
|---|---|
| Latency | Remote change visible ≤ 2 s connected; ≤ poll interval disconnected. KDS tap-to-optimistic ≤ 50 ms. |
| KDS device | Runs 12 h unattended without memory growth (handlers/timers released; heap stable within 10 % over a 2 h soak). Works on a 1080p TV and a 10" tablet; ticket text readable at 2 m. |
| Accessibility | Keyboard: list rows focusable, Enter opens; KDS item actions reachable by Tab with visible focus; sound alerts paired with a visual flash; touch targets ≥ 44 px. |
| Money | Refund and payment amounts in minor units; INR with `en-IN` formatting at launch, code currency-generic (GAPS-45). Refunds and payments are single-flight and keyed per 00 §8. |
| Security / tenancy | Every request scoped by `businessId`; the hall board receives no PII; no customer PII in client storage. (VIEWER role removed (decision 2026-10-07); Q46 name masking is moot.) Manager PINs and approval tokens are never persisted (ORD-FR-71). |
| Timezone | All date ranges and "today" in the business timezone, default Asia/Kolkata (GAPS-46). |
| Audit | Server-side (self-report confirm/reject, refunds, KOT reprint, edits); the UI shows server audit entries only. |

## 9. Edge cases

1. **Self-report confirmed on device A while device B shows it:** B's confirm returns 409, B refetches and shows the payment as completed.
2. **Self-report amount larger than the balance after a partial cash payment:** confirm returns 400 from `assertPayable`; the message says the balance changed; reject remains available.
3. **Gateway refund pending, manager tries a cash refund on the same payment:** blocked in the UI (ORD-FR-33); if forced via another device, the server's `REFUND_IN_PROGRESS` applies.
4. **Refund requested on a payment with a pending refund row from a crash:** the state shows pending until the reconciler resolves it.
5. **Order cancelled by the customer flow while staff edit it:** the edit returns 400 "Cannot modify…"; the editor closes and the order refetches.
6. **Item marked `served` from the floor while the KDS shows it preparing:** the KDS refetch drops the ticket or shows served; a late Done tap returns 400 (terminal), shown as "Already served".
7. **Station deleted while a KDS is filtered to it:** the server returns `[]`; the KDS shows "This station no longer exists" with a switch to all stations.
8. **Approval request arrives while the manager's KDS is muted:** the visual badge still shows.
9. **Merge when the source has payments:** refused (Q54); the UI doesn't offer it and shows the server message if forced. A target with payments may receive an unpaid source; the result shows the target's new balance.
10. **Split leaves a cancelled item behind:** cancelled items can't be selected for split.
11. **Order completed with `balanceDue > 0`:** allowed after the ORD-FR-02 warning; it then appears in Completed with payment status `pending`/`partial`.
12. **Socket join refused with `BUSINESS_SUSPENDED` on the KDS:** the suspended screen replaces the tickets; polling doesn't start (it would 403).
13. **History `to` earlier than `from`:** the date inputs reject it; the URL with such values shows an inline error instead of an empty list.
14. **Refund dialog closed during an unknown outcome:** the attempt key is kept with the payment's refund state until a definitive response, so reopening resumes the same attempt (ORD-FR-36).

## 10. Changes vs. today

| Today (cite) | Rebuild | Why |
|---|---|---|
| No realtime on overview, pending, completed, detail (`ORDERS-MF-01`, `ORDERS-PENDING-MF-02`, `ORDERS-ORDERID-MF-11`) | Shared-socket subscriptions + uncached fallback poll (ORD-FR-17..19) | Stale queues |
| Approval queue drops QR orders live (`ORDERS-PENDING-APPROVAL-MF-01`) | Any `pending_approval` order (ORD-FR-46) | QR is the main approval case |
| Approval via `PATCH /status` STAFF+ | `/accept`, `/reject` MANAGER+ (ORD-FR-47) | Decision BE-29 |
| Refund method and reason discarded (`ORDERS-ORDERID-MF-02`) | Sent as chosen (ORD-FR-32) | Cash refunds went to the gateway |
| `GATEWAY_REFUND_PENDING` as generic text (`ORDERS-ORDERID-MF-05`) | Persistent pending state blocking refunds (ORD-FR-33) | Double refunds |
| Refund only on `completed`, max = full amount (`ORDERS-ORDERID-MF-10`) | Remaining refundable, incl. `partially_refunded` (ORD-FR-31) | Partial refunds impossible |
| Add payment beside an open self-report (`ORDERS-ORDERID-MF-04`) | Blocked with explicit override (ORD-FR-29) | Double collection |
| Self-report confirm one-click, shows `updatedAt` (`ORDERS-ORDERID-MF-14`) | Confirm step, reported-at (ORD-FR-26, -27) | Mistaken confirms |
| Complete offered on `preparing` (`ORDERS-PENDING-MF-03`) | Transition tables in domain (ORD-FR-01) | Always 400 |
| No item edits, discount, cancel, split/merge/transfer UI (`ORDERS-ORDERID-SA-01`, `ORDERS-ORDERID-SA-02`, `ORDERS-ORDERID-SA-03`, `ORDERS-ORDERID-SA-04`) | Built with manager rules (ORD-FR-37..45) | Dead API functions; floor needs them |
| KDS kills the shared socket, leaks handlers (`KITCHEN-DISPLAY-ORDERS-MF-03`) | Ref-counted manager (ORD-FR-59) | Plan-change listener lost |
| Cancelled items block completion (`KITCHEN-DISPLAY-ORDERS-MF-01`) | Ignored like the server (ORD-FR-53) | Orders stuck |
| N parallel item calls for Start all (`KITCHEN-DISPLAY-ORDERS-MF-10`) | One bulk call (ORD-FR-52) | Throttle |
| Hall board receives full orders (`KITCHEN-DISPLAY-STATUS-MF-05`) | Display channel only (ORD-FR-63) | PII on an unattended screen |
| Client page sums for revenue (`ORDERS-HISTORY-MF-05`, `ORDERS-COMPLETED-MF-01`) | Server aggregates only (ORD-FR-10, -13) | Wrong past 50 rows |
| Export to relative `/api/...` (`ORDERS-HISTORY-MF-01`) | API-base URL, MANAGER+ (ORD-FR-12) | 404 in prod |
| Refresh is a no-op on three lists | Real refetch (ORD-FR-08) | Completed orders stay listed |
| No day-over-day change, no serving from the order page, "late" only from fixed elapsed bands (`ORDERS-SA-03`, `ORDERS-ORDERID-SA-08`, `KITCHEN-DISPLAY-ORDERS-SA-03`) | Yesterday deltas (ORD-FR-73), per-line status and Mark served on the order page (ORD-FR-51), target-time Late flag (ORD-FR-55, BE-DR-05) | Design references R01, R04 (promoted 2026-10-06) |

## 11. Dependencies and open questions

**Backend dependencies**

| ID | Status | Needed for |
|---|---|---|
| BE-15 Plan from the business owner + `PLAN_FEATURE_REQUIRED` | **done** (`fix/orders-money-followups`): `SubscriptionGuard` honours class-level `@RequireFeature` and checks the owner's plan | ORD-FR-50 |
| BE-28 STAFF masked gateway read | decided, not queued | ORD-FR-22 |
| BE-29 One MANAGER+ approval policy (restrict `PATCH /status` from `pending_approval`) | **done** (`feat/orders-api`): `ORDER_APPROVAL_REQUIRES_MANAGER` 403, `ORDER_ALREADY_DECIDED` 409 | ORD-FR-47 |
| BE-44 Refund automation on reject of prepaid orders | **done** (`fix/orders-money-followups`): reject refunds each gateway payment, keyed `reject:<orderId>:<paymentId>`; `GATEWAY_REFUND_PENDING` / `GATEWAY_REFUND_FAILED` / `REFUND_REQUIRED` (held outside the gateway) | ORD-FR-48 |
| BE-46 Bust `@HttpCacheTTL` on writes | **done** (`feat/orders-api`): `orders/stats` uncached | ORD-FR-06 |
| BE-47 `paymentStatus` filter on `GET /orders` | **done** (`feat/orders-api`) | ORD-FR-11 |
| BE-52 Settlement, refunds, self-report | done (`f8599ec`) | §5.5, §5.6 |
| BE-53 Authenticated sockets, display channel | done | ORD-FR-17, -59, -63 |
| **BE-ORD-01** (new) Server aggregate (count, gross, refunds, net) for an order filter (status, type, date range) | **done** (`feat/orders-api`): `GET /orders/summary` | ORD-FR-10, -13 |
| **BE-ORD-02** (new) Filter `GET /orders` by completion time (`completedFrom/To`) | **done** (`feat/orders-api`): from inclusive, to exclusive, ISO instants | ORD-FR-13 |
| **BE-ORD-03** (new) Emit `order:updated` on every payment, refund, self-report and settlement write | **done** (`feat/orders-api`) | ORD-FR-19 (polling until then) |
| **BE-ORD-04** (new) Actor names in `auditTrail` responses | **done** (`feat/orders-api`): `performedByName` | ORD-FR-24 |
| C1 follow-up: re-check membership on open sockets | open (FIX-LOG) | ORD-FR-59 forced leave |
| **BE-ORD-05** (new) KDS query excludes `pending_approval` orders | **done** (`feat/orders-api`): `GET /orders/active?excludePendingApproval=true` (implied by `stationId`) | ORD-FR-51 |
| **BE-ORD-06** (new) `idempotencyKey` on `ProcessRefundDto`, one refund per key | **done** (release-blocker batch; re-verified in `feat/orders-api`) | ORD-FR-36 |
| BE-POS-03 Manager PIN approval (PRD 03) | decided (2026-10-06), not queued | ORD-FR-71 |
| BE-POS-06 Pending gateway attempt per order + audited clear (PRD 03) | **done** (`fix/orders-money-followups`): `GET/POST …/orders/:orderId/gateway-attempt{,/arm,/check,/clear}`, 409 `GATEWAY_ATTEMPT_PENDING` | ORD-FR-23, -72 |
| Q33 revenue fields on `orders/stats` restricted to MANAGER+ and ACCOUNTANT (PRD 14) | **done** (BE-ORD-09, `fix/orders-money-followups`) | ORD-FR-05 |
| **BE-DR-05** Default order target time: item `preparationTime` copied onto the order, or a business prep-time setting | **done** (`feat/orders-api`): longest line `preparationTime`, else 15 min | ORD-FR-55 (Late flag for orders created without `estimatedMinutes`) |

**Open questions:** none; all resolved (see [OPEN-QUESTIONS.md](OPEN-QUESTIONS.md)).

- Resolved: Q51 → refunds take a client idempotency key per refund attempt, P0 (ORD-FR-36, BE-ORD-06).
- Resolved: Q43 → pending gateway attempts are stored server-side per order; cleared automatically on settlement or definitive failure; manual clear MANAGER+ and audited (ORD-FR-23, -72, BE-POS-06).
- Resolved: Q52 → STAFF may mark items `served` from the KDS (ORD-FR-51).
- Resolved: Q53 → the KDS doesn't show `pending_approval` tickets; only accepted orders reach the kitchen (ORD-FR-51, BE-ORD-05).
- Resolved: Q54 → merge is refused when the source has payments; it returns the target order; the source is cancelled and its table freed (ORD-FR-44).
- Resolved: Q41 → manager PIN approval also applies to discounts on the order page (decision 2026-10-06; ORD-FR-71, BE-POS-03).
- Resolved: Q33 → revenue KPIs MANAGER+ and ACCOUNTANT only (ORD-FR-05). Q46 (VIEWER name masking) moot: VIEWER role removed (decision 2026-10-07).

## 12. Release criteria

- [ ] E2E realtime: create, status change and completion on device A visible on B's Pending, Overview and KDS ≤ 2 s; with the socket blocked, ≤ 15 s.
- [ ] E2E: leave KDS → plan-change event still received by the shell; three KDS visits leave one handler set.
- [ ] E2E: QR order arrives live in Approval; STAFF see it read-only; MANAGER approves; a second approve shows "Already handled".
- [ ] E2E self-report: confirm happy path; customer edits after load → 409 copy and refresh; Add payment blocked while open.
- [ ] E2E refunds: dropped response + retry with the same key → one refund (BE-ORD-06); cash refund on a gateway payment sends `refundMethod: cash` + reason; stubbed 503 → pending state persists across reload and blocks refunds; 422 → "nothing refunded".
- [ ] E2E: cancel a paid order → `REFUND_REQUIRED` path; STAFF edit on a paid order blocked; MANAGER add item → `partial`.
- [ ] E2E split, merge, transfer with server totals and table refresh; a merge source with payments isn't offered; the merged source shows cancelled and its table free.
- [ ] E2E: order-page discount over 20 % approved by manager PIN (BE-POS-03); KDS hides `pending_approval`; STAFF mark served; MANAGER clears a stuck gateway guard with an audited reason.
- [ ] Unit: transition tables equal the backend (CI diff); readiness ignores cancelled items.
- [ ] Every list: forced 500 shows error, not empty; forced 403 shows forbidden.
- [ ] Hall display network capture: no PII.
- [ ] KDS 2 h soak: stable heap, no duplicate sounds.
- [ ] axe scan: no serious violations on lists, detail and KDS.
- [ ] `money-path-reviewer` sign-off on refund, self-report and edit flows.

## 13. Amendments (2026-10-07, design)

From [orders-kds-research.md](../design/orders-kds-research.md) and [orders-kds-brief.md](../design/orders-kds-brief.md). The decisions below were made by the main session on 2026-10-07 and are **defaults that can be changed**.

**Decisions**

| # | Decision | Effect |
|---|---|---|
| D1 | Recall: no reopening of a completed order at launch. The KDS ships a 3 s Undo before Complete is sent, and a view-only "Recently done" list (30 min). | ORD-FR-74. Real Recall (reopen within 10 min, MANAGER+ or the KDS, audited) is API follow-up **BE-ORD-08**. | **Superseded 2026-10-07 (BE-ORD-08 done, `feat/orders-kds-followups`):** real Recall ships in "Recently done" (within 10 min, MANAGER+ or STAFF on the KDS, audited); the 3 s Undo stays.
| D2 | Approval alert: one chime per new order, then a reminder every 60 s while any order waits. Managers only; the device mute covers both. | ORD-FR-49 (amended). |
| D3 | Hall board: Preparing and Ready only; "Picked up" dropped for now. | ORD-FR-64 (amended); API follow-up **BE-ORD-07**. | **Reversed 2026-10-07 (BE-ORD-07 done):** the board shows Preparing, Ready and Picked up (collected in the last 30 min), and a per-device light theme.
| D4 | Completed stays a separate tab next to History. | ORD-FR-13 unchanged. |
| D5 | The KDS (and the hall board) are dark by default whatever the app theme, with a per-device toggle to light on the KDS. | ORD-FR-75. |

**New and amended requirements**

| ID | Requirement | Acceptance criteria | Traces to |
|---|---|---|---|
| `ORD-FR-74` | KDS Complete commits after 3 s: the button becomes "Completing · Undo (n)" with a draining bar; Undo (tap or `U`) cancels and nothing is sent. Item moves stay immediate; Back is explicit (long press, the item's ⋯, or `B`). "Recently done" lists orders completed in the last 30 min with Reprint KOT and, within 10 min, Recall (BE-ORD-08, done). | Complete then Undo within 3 s: no `PATCH …/status` is sent and the ticket stays. | D1, brief §9.2 |
| `ORD-FR-75` | KDS device preferences: theme (dark default), text size (automatic = Large at ≥ 1600 px, else Medium; or M / L / XL), all-day panel, mute. Stored per device in the storage registry. | A device set to Light keeps it after reload; the app's own theme is restored on leaving the KDS. | D5, brief §9 |
| `ORD-FR-76` | All-day panel on the KDS: quantities of queued and cooking (non-cancelled, not ready) items by name and picks, over the full unpaginated `orders/active` result for the current station. | Two tickets with 2 + 3 Paneer tikka queued show "5 Paneer tikka" under New. | brief §9.3, research §7.4 |
| `ORD-FR-77` | Keyboard and bump bars on the KDS: 1–9 / ← → select a ticket, ↑ ↓ an item, Enter / Space step it (or run the ticket's action), `B` back, `U` undo, `A` all-day, `F` full screen, `M` mute. Selection outlines show only after a key is used. | Keyboard only: start an item, mark it ready and complete the ticket. | brief §13, NFR accessibility |
| `ORD-FR-78` | Open orders: "card layout" means stacked rows with hairlines (minimal cards), not cards; each row offers only the one legal forward verb (Start / Serve / Complete) from `nextOrderVerb`. At ≥ 1280 a row opens in a peek panel beside the list (done, `feat/orders-kds-followups`). | No Complete on a preparing order; at 375 the verb sits at the row's right edge. | ORD-FR-01, -07 |
| `ORD-FR-79` | Approval rows expand inline with every line, its picks and notes, and the server total before Accept; the first row opens by default. Reject takes an optional reason with quick chips (≤ 500). | The first waiting order shows its items without a click. | ORD-FR-46, research §3 |
| `ORD-FR-80` | Refund reasons have quick chips; the confirm step names the method and what happens next ("Hand ₹70.00 in cash to the customer." / back through the gateway, 5–7 working days). | The confirm heading reads "Refund ₹70.00 in cash". | ORD-FR-32 |
| `ORD-FR-81` | Station colours render as `chart-1..8` tokens by station order (the API stores a free colour); storing a token index instead is an API follow-up. | No raw station hex reaches the DOM. | ORD-FR-54, 00 §13 |
| `ORD-FR-82` | The Orders nav item shows the server's count of orders waiting for approval for MANAGER+ (`NavItem.badge = 'pendingApprovals'`). | Accepting the last waiting order clears the badge on other devices. | ORD-FR-49, 00 §14 |
| `ORD-FR-83` | The way to the KDS from Orders: a "Kitchen display" link when it's on; for owners with it off, a quiet "Kitchen display is off · Turn on" (the business features endpoint); for managers, "an owner can turn it on"; on a plan without it, "isn't on your plan · See plans". STAFF see nothing when it's off. The KDS is offered to restaurants (not cafes or bars) on the Pro plan. | An owner on Pro with the KDS off turns it on from Orders and the nav shows Kitchen display. | user feedback 2026-10-07 |

**Out of scope, stated:** itemised refunds, bulk order-status changes, drag table moves on the order page, auto-accept, voice announcements.

**API follow-ups**

| ID | Need |
|---|---|
| BE-ORD-07 | Display queue: include `active` orders as Preparing and recent completions by `actualCompletionTime`, for a "Picked up" column. **Done** (`feat/orders-kds-followups`): `GET /display/:slug/queue` adds `active` and `completed` within 30 min (`completedAt`, `dailyNumber`); the hall board has a Picked up column. |
| BE-ORD-08 | Recall: allow `completed → ready` within 10 min (MANAGER+ or the KDS), audited. **Done**: `POST …/orders/:id/recall {source?, reason?}`, conditional write, 409 `ORDER_RECALL_WINDOW_PASSED` / `ORDER_RECALL_NOT_ALLOWED`, 403 `ORDER_RECALL_REQUIRES_MANAGER`; inventory isn't deducted twice. |
| BE-ORD-09 | Revenue fields on `orders/stats` and `orders/summary` restricted to MANAGER+ and ACCOUNTANT on the server (Q33). **Done** (`fix/orders-money-followups`): STAFF get counts only; the UI renders revenue only when the server sends it. |
| BE-ORD-10 | ~~VIEWER customer names masked by the server (Q46).~~ **Dropped:** VIEWER role removed (decision 2026-10-07); the UI masking was removed too. |
| BE-ORD-11 | A short daily order token (callable number) for the hall board, KOT and receipts. **Done** (with BE-POS-09): `orders.daily_number` + `business_day`, unique per (business, day), assigned in every create transaction; shown on POS success, open orders, the order page, KDS, hall board, receipt and KOT; older orders fall back to the last four characters. |
