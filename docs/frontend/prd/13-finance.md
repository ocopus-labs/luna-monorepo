# PRD 13 — Finance

- **Status:** Draft · **Owner:** product · **Last updated:** 2026-10-06
- **Scope:** parity with the current app plus every audit fix and launch decision. Planned features that don't exist yet are out of scope (see GAPS.md "Out of scope", including its 2026-10-06 update).
- **Builds on:** [00-foundations.md](00-foundations.md) for personas, roles, tenancy, errors, data-fetching, design system and shared packages. Don't restate those here; reference them by section: §4 capability map, §6 data fetching, §7 errors, §8 money paths & idempotency, §15 exports & URLs.

Taking payments, the payment dialog, self-report confirm/reject and order edits live in the orders/POS PRDs. This PRD owns the **finance views** of that money (payment list, refund state, drawer, GST, exports), the refund dialog on the order page, and the back-office money flows (expenses, tax settings, accounting).

## 1. Problem and goals

Finance screens today sum money on the client over capped pages, hard-code INR, drop refund state, hide credit notes from the GST filing view, and every export 404s (FE-02/03/04). Launch needs figures an owner or accountant can file from.

| # | Goal (measurable) |
|---|---|
| G1 | No finance figure is computed on the client from list rows. Every total, average and bucket comes from a server aggregate (GAPS-17, GAPS-29). |
| G2 | A refund never reopens a balance and is never issued twice. A `pending` / outcome-unknown gateway refund blocks another refund on that payment until it resolves (FIX-LOG Decision 2026-10-05; `ORDERS-ORDERID-MF-05`). |
| G3 | The GST view and export show invoice tax, credit notes and `netTaxLiability` with its label, matching `GET /tax/gst-summary` to the paisa (`DASHBOARD-REPORTS-GST-MF-01`, `SETTINGS-TAX-EXPORT-MF-02`). |
| G4 | Every export downloads in production: URL from the API base, errors parsed (GAPS-52; FE-02, FE-03, FE-04). |
| G5 | Every amount renders in the business currency with `Intl` (`en-IN`, INR at launch); the formatter stays generic (JPY and EUR still unit-tested) and nothing hard-codes USD or `₹` (GAPS-45; FIX-LOG 2026-10-06 India-only launch). |
| G6 | GST is the only tax regime at launch: CGST/SGST/IGST split by place of supply, credit notes for refunds, e-invoice and e-way bill. Other regimes are hidden at launch, not removed (FIX-LOG 2026-10-06 India-only launch). |

## 2. Personas and roles

> **VIEWER role removed (decision 2026-10-07).** The business `viewer` role no longer exists (existing members were migrated to `staff`). VIEWER columns, rows and criteria below are void; where a read-only rule also names ACCOUNTANT it still applies to ACCOUNTANT.

Roles per backend `@BusinessRoles` and feature gates, as cited in the current docs. "SA" = SUPER_ADMIN, "FO" = FRANCHISE_OWNER, "OWN" = business owner (`restaurant_owner`). Franchise managers/viewers have no location access since business VIEWER was removed (2026-10-07; FRN PRD). The capability map (00 §4) must encode exactly this table.

| Capability | Endpoint(s) | SA | FO | OWN | MGR | STAFF | ACCT | VIEWER | Feature |
|---|---|---|---|---|---|---|---|---|---|
| Payment list, payment summary (transactions page) | `GET …/payments`, `…/payments/summary` | ✓ | ✓ | ✓ | ✓ | — | ✓ | — (Q30, Q33; BE-new-FIN-03 role check) | — |
| Own-shift payments (POS "My shift", PRD 03 POS-FR-74) | `GET …/payments?scope=own_shift` (BE-new-FIN-03 STAFF scope) | — | — | — | — | ✓ (own payments this shift, customer masked; no summary) | — | — | — |
| Payment export | `GET …/payments/export` | ✓ | ✓ | ✓ | ✓ | — | — | — | — |
| Refund a payment | `POST …/payments/:id/refund` | ✓ | ✓ | ✓ | ✓ | — | — | — | — |
| Refund history per payment | `GET …/payments/:id/refunds` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| Cash drawer: view current | `GET …/cash-drawer/current` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| Cash drawer: open / close | `POST …/cash-drawer/{open,close}` | ✓ | ✓ | ✓ | ✓ | ✓ | — | — | — |
| Cash drawer: history, session detail | `GET …/cash-drawer/history`, `…/:sessionId` | ✓ | ✓ | ✓ | ✓ | — | — | — | — |
| Expenses: list, summary, categories | `GET …/expenses`, `…/summary`, `…/categories` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | `expenses` |
| Expense create | `POST …/expenses` | ✓ | ✓ | ✓ | ✓ | ✓ | — | — | `expenses` |
| Expense edit, approve, reject; category create/edit; pending queue; export | `PATCH …/:id`, `POST …/:id/{approve,reject}`, `…/categories`, `GET …/pending`, `…/export` | ✓ | ✓ | ✓ | ✓ | — | — | — | `expenses` |
| Expense delete, category delete, mark paid | `DELETE …/:id`, `DELETE …/categories/:id`, `POST …/:id/mark-paid` | ✓ | ✓ | ✓ | — | — | — | — | `expenses` |
| Tax settings read/write, regimes, validate | `GET/PUT …/tax/settings`, `GET …/tax/regimes`, `POST …/tax/validate` | ✓ | ✓ | ✓ | ✓ | — | — | — | — |
| GST summary | `GET …/tax/gst-summary` | ✓ | ✓ | ✓ | ✓ | — | ✓ | — | — |
| Tax export (CSV/JSON) | `GET …/tax/export` | ✓ | ✓ | ✓ | ✓ | — | ✓ (Q67, BE-30) | — | — |
| E-invoice / e-way bill generate | `POST …/tax/einvoice/{generate,eway-bill}/:orderId` | ✓ | ✓ | ✓ | ✓ | — | — | — | — |
| E-invoice status | `GET …/tax/einvoice/status/:orderId` | ✓ | ✓ | ✓ | ✓ | — | ✓ | — | — |
| Accounting exports (list, create, download) | `…/accounting/export(s)` | — | ✓ | ✓ | ✓ | — | ✓ | — | — |

Sources: [pos/transactions](../current/pages/(protected)/[business]/[slug]/pos/transactions/page.md#access), [orders/[orderId]](../current/pages/(protected)/[business]/[slug]/orders/[orderId]/page.md), [cash-drawer](../current/pages/(protected)/[business]/[slug]/cash-drawer/page.md#access), [expenses/daily](../current/pages/(protected)/[business]/[slug]/expenses/daily/page.md#access), [settings/tax](../current/pages/(protected)/[business]/[slug]/settings/tax/page.md#access), [reports/gst](../current/pages/(protected)/[business]/[slug]/dashboard/reports/gst/page.md#access), [settings/accounting](../current/pages/(protected)/[business]/[slug]/settings/accounting/page.md#access).

## 3. Scope

- **In:**
  - Payments list and summary: `/[business]/[slug]/pos/transactions` ([doc](../current/pages/(protected)/[business]/[slug]/pos/transactions/page.md)).
  - Refund dialog and refund state on the order page ([orders/[orderId]](../current/pages/(protected)/[business]/[slug]/orders/[orderId]/page.md)); refund-state badges wherever a payment is listed.
  - Invoices on the order page: invoice number, receipt, e-invoice and e-way bill card.
  - Cash drawer: `/cash-drawer` ([doc](../current/pages/(protected)/[business]/[slug]/cash-drawer/page.md)).
  - Expenses: `/expenses/daily`, `/expenses/monthly`, `/expenses/reports` ([daily](../current/pages/(protected)/[business]/[slug]/expenses/daily/page.md), [monthly](../current/pages/(protected)/[business]/[slug]/expenses/monthly/page.md), [reports](../current/pages/(protected)/[business]/[slug]/expenses/reports/page.md)), including the recurring-expense UI.
  - Tax: `/settings/tax`, `/settings/tax/export`, `/dashboard/reports/gst` ([tax](../current/pages/(protected)/[business]/[slug]/settings/tax/page.md), [export](../current/pages/(protected)/[business]/[slug]/settings/tax/export/page.md), [gst](../current/pages/(protected)/[business]/[slug]/dashboard/reports/gst/page.md)).
  - Accounting exports: `/settings/accounting` ([doc](../current/pages/(protected)/[business]/[slug]/settings/accounting/page.md)).
  - The business currency formatter contract used by every money display (`packages/client-core`).
- **Out / non-goals:**
  - Taking payments, split, gateway flows, self-report confirm/reject, order edits and cancel (orders/POS PRDs; 00 §8).
  - Service-charge setting and the "rate in effect" on General settings (settings PRD; GAPS-32). This PRD only links to it from tax settings.
  - Currency selection (settings/payment-methods, settings PRD).
  - Manual drawer pay-in/payout until BE-48 lands (FIN-FR-24 is conditional).
  - Expense receipt file upload (no upload endpoint; `receiptUrl` is a URL field only).
  - Editing a recurring template's schedule after creation beyond the DTO fields (no extra backend).
  - Dashboard and analytics revenue (ANL PRD).
  - **Non-GST tax regimes** (`vat_eu`, `vat_uk`, `sales_tax_us`, `custom`), US sales-tax nexus states, and currencies other than INR: hidden at launch; the code stays generic (FIX-LOG decision 2026-10-06, India-only launch; Q71).
  - The full payments list and summary for STAFF (Q30, Q46): VIEWER gets the forbidden state; STAFF get only the own-shift view owned by PRD 03 (POS-FR-74; decision 2026-10-06), with masked customer data and no totals; aggregate KPIs follow PRD 14 (Q33).

## 4. User stories

| ID | Story |
|---|---|
| FIN-US-01 | As a manager, I want today's takings by method (including "other") from the server, so that I can reconcile the till and the card terminal. |
| FIN-US-02 | As a manager, I want to refund part of a payment and see whether the gateway refund is pending, failed or done, so that I never refund the same money twice. |
| FIN-US-03 | As staff, I want to open and close the drawer against a server-computed expected amount, so that my count is judged against what the system actually took, split-bill cash included. |
| FIN-US-04 | As staff, I want to record an expense for the day I'm looking at, so that it lands on the right date. |
| FIN-US-05 | As a manager, I want a pending-approval queue and to approve or reject with a reason, so that only approved spend counts. |
| FIN-US-06 | As an owner, I want to set up rent as a monthly recurring expense with an end date and stop it later, so that I don't re-enter it every month. |
| FIN-US-07 | As an accountant, I want the GST summary with credit notes and net liability for a calendar month in the business timezone, so that I can file. |
| FIN-US-08 | As a manager, I want the server CSV tax export and accounting-software exports to download, and to re-download a past export. |
| FIN-US-09 | As an owner in India, I want GST (CGST/SGST/IGST by place of supply) to be the only regime I'm offered, with amounts in INR, so that my filing is correct. (Non-GST regimes are hidden at launch: FIX-LOG 2026-10-06.) |

## 5. Functional requirements

### 5.1 Payments list and summary (`pos/transactions`)

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| FIN-FR-01 | Every summary figure comes from `GET …/payments/summary` with an explicit, labelled period (`date` or `period`), never from list rows. | Given 60 completed payments across 3 pages, the "Total" card equals `summary.totalAmount` and doesn't change when paging or searching. The period label is visible on every card. | `POS-TRANSACTIONS-MF-01`, GAPS-17, GAPS-29 |
| FIN-FR-02 | Show net, refunded and pending separately: `totalAmount` (net of refunds), `refundedAmount`, `pendingAmount`, `totalPayments`. No client recomputation of revenue. | A payment of 100 refunded 30 shows Total 70, Refunded 30. `partially_refunded` payments count in Total at amount − refunds. | `POS-TRANSACTIONS-MF-02`, FIX-LOG Decision 2026-10-05 |
| FIN-FR-03 | Method breakdown renders every key of `summary.byMethod` (`cash, card, upi, net_banking, wallet, razorpay, stripe, other`) with labels from `packages/domain`. `other` is always rendered and labelled "Other (incl. unrecognised methods)". Buckets with count 0 are collapsed, not dropped from the contract type. | Contract test: the type has all 8 keys. A payment stored with method `dodo` appears under Other. | `payment.service.ts` `byMethod`; GLOBAL-DOMAIN-CONSTANTS (PaymentMethod) |
| FIN-FR-04 | Status filter offers every backend payment status, including `partially_refunded`; method filter offers all 8 methods. | Filter options are generated from `packages/domain`; CI diff against `PAYMENT_METHODS` and the payment status enum passes. | `POS-TRANSACTIONS-MF-04` |
| FIN-FR-05 | Date-range filter on the list (`fromDate`/`toDate`) in the business timezone, `[start, nextDayStart)`. | Picking 5 Oct in Asia/Kolkata sends the IST day bounds; a payment at 23:30 IST on 5 Oct is included. | `POS-TRANSACTIONS-SA-01`, GAPS-46 |
| FIN-FR-06 | Search is server-side once BE-47 lands; until then the search box is not shown (no page-only search). | No client filter over loaded rows exists in the code (lint/grep test). | `POS-TRANSACTIONS-MF-05`, `-SA-05`, BE-47 |
| FIN-FR-07 | Export calls `GET …/payments/export?status&method&startDate&endDate` with the active filters, via the 00 §15 URL builder, MANAGER+ only (hidden otherwise). | E2E in a prod-like origin split: the CSV downloads; staff see no Export control; a 401 during export triggers the normal 401 policy. | `POS-TRANSACTIONS-MF-05`, `-SA-02`, FE-02, GAPS-52, GAPS-53 |
| FIN-FR-08 | Each row shows payment status including refund state (`completed`, `partially_refunded`, `refunded`, `pending`, `failed`) and a "Self-report: awaiting confirmation" flag for pending self-reports, linking to the order page. | A pending self-report row shows the flag and links to `/orders/:orderId`; no confirm action on this list. | `POS-TRANSACTIONS-SA-03`, GAPS-27, FIX-LOG C3 |
| FIN-FR-09 | Row action "Receipt" opens the receipt for that payment (`GET …/payments/:id/receipt`). | Receipt opens for a completed payment; disabled with reason for `failed`. | `POS-TRANSACTIONS-SA-04` |
| FIN-FR-10 | List and summary load independently (00 §6); one failing doesn't blank the other. | Force summary 500: the list still renders and the summary card shows error + retry. | `POS-TRANSACTIONS-MF-03`, GAPS-13 |
| FIN-FR-61 | The full transactions page (payments list, summary, export) is MANAGER+ and ACCOUNTANT only. VIEWER gets no nav entry and the forbidden state on a direct URL. STAFF at that URL get the own-shift view specified in PRD 03 `POS-FR-74` (their own payments since clock-in or since the start of the business day, customer data masked by the server, no summary, export or refund), never the full list or summary, so unmasked customer names never reach STAFF or VIEWER. The backend adds the role check on `GET …/payments` and `…/payments/summary`, with a STAFF-only `scope=own_shift` that forces the window and recorder server-side and masks customer fields (BE-new-FIN-03); the client enforces the same split regardless. | Given a VIEWER session, when `/pos/transactions` is opened directly, then the forbidden state renders and the network log shows no `GET …/payments` or `…/payments/summary` request. Given a STAFF session, the own-shift view renders, the only payments request carries `scope=own_shift`, and no `…/payments/summary` request is made. Given an ACCOUNTANT, the full list renders without Export. With BE-new-FIN-03 deployed, a VIEWER call to `GET …/payments` returns 403, a STAFF call without `scope=own_shift` returns 403, and a STAFF call with it returns only their own rows with masked names. | Q30, Q33, Q46, `POS-TRANSACTIONS-MF-06`, FIX-LOG 2026-10-06 |

### 5.2 Refunds (order page refund dialog and refund state)

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| FIN-FR-11 | Refund is offered on any payment with remaining refundable > 0 (`completed` or `partially_refunded`), MANAGER+ only. Max = `amount − completed refunds − pending gateway refunds`, shown in the dialog. | A 100 payment with a completed 30 refund offers max 70; with a pending 20 gateway refund offers max 50. Staff see no Refund action. | `ORDERS-ORDERID-MF-10`, `-MF-08` |
| FIN-FR-12 | The request sends the chosen `amount`, `refundMethod` and `reason` (contract-typed builder, round-trip test). | Choosing "cash" on a card payment sends `refundMethod: 'cash'`; the reason typed is the reason stored. | `ORDERS-ORDERID-MF-02`, GAPS-28 |
| FIN-FR-13 | Refund state per refund row: `completed`, `pending` (gateway in flight), `failed` (with `failureReason`). Refund history per payment from `GET …/payments/:id/refunds`. | A refund row with `status:'pending'` renders "Refund pending at gateway"; `failed` renders the reason. | `ORDERS-ORDERID-SA-05`, `Refund` model |
| FIN-FR-14 | `GATEWAY_REFUND_PENDING` (503, outcome unknown): show "The gateway hasn't confirmed this refund. Don't refund another way." Block every refund action on that payment until a re-read shows the row `completed` or `failed`. Re-read with backoff (uncached, 00 §6). Never auto-resend the refund. | Simulate 503 code: the dialog closes into the pending state, Refund is disabled on that payment, the page re-reads the payment and unblocks when the row becomes `completed`. Network log shows one refund POST. | `ORDERS-ORDERID-MF-05`, FIX-LOG Payments batch |
| FIN-FR-15 | `GATEWAY_REFUND_FAILED` (422): "Nothing was refunded" plus the server message; Refund stays available. `REFUND_IN_PROGRESS` → same as pending. "exceeds refundable amount" 400 → reload the payment and show the new max. | Each code has a handler in the 00 §7 map; unit test per code. | `ORDERS-ORDERID-MF-06`, GLOBAL-ERRORS-SA-02 |
| FIN-FR-16 | A refund never reopens a balance. After a refund the order shows `paymentStatus` `partially_refunded` / `refunded` and `balanceDue` unchanged; no "Take payment" prompt appears because of a refund. | Refund 30 of a fully paid 100 order: `balanceDue` stays 0, status `partially_refunded`, no payment CTA. | FIX-LOG Decision 2026-10-05, GAPS-29 |
| FIN-FR-17 | **P0.** Refund submission is one attempt with a client idempotency key: the dialog mints one key per refund attempt (00 §8), sends it on `POST …/payments/:id/refund`, and reuses it on every network retry of that attempt; a new attempt after a definitive failure mints a new key. The submit button locks on click and the client never submits a second attempt while one is unresolved. Backend dependency: `ProcessRefundDto.idempotencyKey` (BE-new-FIN-06, Q51). | Double-click sends one request. A timed-out request is retried with an identical body and the same key, and yields one refund row (cash and gateway). After `GATEWAY_REFUND_FAILED`, the next attempt carries a different key. | GAPS-23, `Refund.idempotencyKey`, Q51 |
| FIN-FR-18 | `settlementInfo.refundRequired` (excess flagged on settlement or edit) shows "Refund {excess} due" in the payment's own currency with a Refund shortcut prefilled to the excess. | Order with excess 15 shows the badge and the dialog opens at 15. | `orders/[orderId]` payment history |

### 5.3 Invoices (order page)

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| FIN-FR-19 | Show `order.invoiceNumber` when assigned (assigned by the server when the order becomes fully paid). Never derive an invoice number on the client. | Unpaid order shows "Invoice issued on full payment"; paid order shows the number from the API. | `orders/[orderId]` self-report confirm; ORD-24 |
| FIN-FR-20 | E-invoice card shown only when `gst_india` and `gstConfig.eInvoiceEnabled`. Status labels for `simulated` ("Simulated — not valid for filing"), `generated`, `registered`, `pending`, `failed`, none. Generate (no IRN, invoice number set) and E-way bill (no e-way bill, `orderType === 'delivery'`) MANAGER+ only. ACCOUNTANT sees status read-only. STAFF see no card and make no status call. | Staff session: no `einvoice/status` request in the network log. Accountant: card read-only. Non-GST business: no card. | `ORDERS-ORDERID-MF-08`, `SETTINGS-TAX-SA-03` |

### 5.4 Cash drawer

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| FIN-FR-21 | Expected amount shown for the open session comes from the server (`expectedAmount`, `cashInTotal`, `cashOutTotal` on `GET …/cash-drawer/current`). No client summing of `cashIn`/`cashOut`. Until BE-new-FIN-01 lands, the rebuild does not ship the drawer page. | Contract type requires the three fields; no reduce over transactions in the page code. | `CASH-DRAWER-MF-05`, BE-new-FIN-01 |
| FIN-FR-22 | Split-bill cash portions appear as drawer transactions ("Cash (split) payment for order N") and in the expected amount; cash refunds appear as cash-out. | E2E: split 60 cash / 40 card on a 100 order; drawer cash-in increases by 60; refund 10 cash, cash-out increases by 10. | ORD-18 (fixed), ORD-21 |
| FIN-FR-23 | Transactions list refreshes while the page is open: on order/payment realtime events for the business, else an uncached poll every 30 s while visible (00 §6). | A cash payment taken on another device appears within 30 s without reload. | `CASH-DRAWER-MF-08` |
| FIN-FR-24 | Manual pay-in / payout / adjustment with a required reason, STAFF+ — **only if** BE-48's REST route ships before launch; otherwise not shown (capability map marks it unavailable). | Capability flag off → no control rendered. | `CASH-DRAWER-SA-01`, BE-48, GAPS-40 |
| FIN-FR-25 | Close dialog: two explicit modes, "Count by denomination" and "Enter total". Switching modes never overwrites a typed value silently; denomination sets come from `packages/domain` per currency (INR at launch; the table stays per-currency and a currency without a set falls back to "Enter total" only). Confirm before close showing expected, counted and difference. Notes ≤ 500. Empty amount is invalid. | Type 500, switch to denominations, switch back: 500 is still there. A currency with no denomination set (unit test with JPY) shows "Enter total" only. Empty field disables Close. | `CASH-DRAWER-MF-03`, `-MF-04`, `-MF-07` |
| FIN-FR-26 | 409 on open ("already open") reloads the current session and shows it; 404 on close ("no open session") reloads and says someone else closed it. A failed `current` load shows error + retry, never "No session open". | Force `current` 500: error state, Open hidden. Simulate 409: page shows the existing session. | `CASH-DRAWER-MF-02`, GAPS-13 |
| FIN-FR-27 | Open/Close hidden for ACCOUNTANT and VIEWER. History (paginated, `limit/offset`, `total`) and session drill-down (`GET …/cash-drawer/:sessionId`: transactions, denominations, closer, notes, difference) shown only to MANAGER+; STAFF see no history section and make no history call. | STAFF session: no history request. Manager: page 2 of history loads. | `CASH-DRAWER-MF-06`, `-SA-02`, `-SA-03` |
| FIN-FR-28 | After open/close, session and history are re-read from load data (no `$state(data.x)` copies). | Close a session: it appears at the top of history without reload. | `CASH-DRAWER-MF-01`, GAPS-16 |

### 5.5 Expenses (daily, monthly, reports, approval, recurring)

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| FIN-FR-29 | Daily view: the date comes from the URL (`?date=YYYY-MM-DD`, default today in the business timezone); list, pagination and the "Add" form all use that date. Pagination keeps `date`. | Navigate to 3 Oct, add an expense: it is saved with `expenseDate` 3 Oct and appears in the list. Page 2 URL contains `date=2026-10-03`. | `EXPENSES-DAILY-MF-01`, `-MF-02`, `-MF-04`, GAPS-16 |
| FIN-FR-30 | Day total and category totals come from `GET …/expenses/summary?startDate=D&endDate=D`, not from the loaded page. | 25 expenses on a day: total equals the summary, not the 20 visible rows. | `EXPENSES-DAILY-MF-03` |
| FIN-FR-31 | Approval workflow: statuses `pending → approved → paid`, or `pending → rejected` (reason required, ≤ 500). Approve/Reject MANAGER+ on `pending` only; Mark paid OWNER/FO on `approved` only. Approve is hidden on the caller's own expense, and the backend blocks self-approval (Q31, separation of duties; BE-new-FIN-04); its 403 renders "You can't approve your own expense". | Manager viewing own pending expense sees no Approve. Staff sees no Approve/Reject. Mark paid is shown to owner on approved rows only. A forced self-approve call returns 403 and shows the message above. | `EXPENSES-DAILY-MF-05`, `-MF-08`, `-SA-03`, CAT-37, Q31 |
| FIN-FR-32 | Pending-approval queue (`GET …/expenses/pending`) for MANAGER+, with a count in the expenses section nav. | Manager sees "Pending (3)"; approving one decrements the count after the action (invalidation, 00 §6). | `EXPENSES-DAILY-SA-02` |
| FIN-FR-33 | Create/edit form uses the `packages/validation` schema mirroring the DTO: title ≤ 100 required, amount ≥ 0.01 (decimal-safe), category required, payment method enum (`cash, card, upi, bank_transfer, cheque, other`), vendor ≤ 100, receipt number ≤ 50, receipt URL valid URL, description ≤ 500, notes. Edit can change category, date and receipt fields; clearing a field sends `null`. | Round-trip test for every editable field. | `EXPENSES-DAILY-SA-04`, GAPS-41, GAPS-42 |
| FIN-FR-34 | **Recurring expenses**: create/edit exposes `isRecurring`, `recurringFrequency` (`DAILY`/`WEEKLY`/`MONTHLY`/`YEARLY`) and optional `recurringEndDate` (≥ expense date, business timezone). Copy explains the server generates each occurrence at 1 AM business time as a new `pending` expense. | Create a monthly recurring expense: the request carries the three fields; reload shows the row badged "Recurring · Monthly · until <date>". | `EXPENSES-DAILY-SA-01`, CAT-06 |
| FIN-FR-35 | Recurring rows show a "Recurring template" badge; generated rows show "Auto-generated". "Stop recurring" (MANAGER+) sends `PATCH {isRecurring: false}` (or sets `recurringEndDate` to today) after a confirm explaining past occurrences are kept. | Stop: next day no new occurrence (cron test on staging); existing generated rows unchanged. | `EXPENSES-DAILY-SA-01`, CAT-23 |
| FIN-FR-36 | A "Recurring" filter listing templates ships only when BE-48 adds the `isRecurring` query; until then templates are discoverable only via their badge in date views. | Capability flag off → no filter control. | BE-48, `EXPENSES-MONTHLY-SA-01` |
| FIN-FR-37 | Monthly view: month from the URL, business-timezone month bounds; category breakdown from `summary.categoryBreakdown` (keyed by **name**); top 5 from a server-sorted `limit=5` query; month-over-month from a second summary for the previous month. Charts render only with data. | Month with 30 expenses: breakdown sums to the summary total; MoM shows a non-zero % when the prior month has spend. | `EXPENSES-MONTHLY-MF-02`, `-MF-03`, `-MF-04` |
| FIN-FR-38 | Headline totals use the server's `ExpenseSummary.totalAmount`, which excludes rejected expenses (Q31, BE-new-FIN-04); the UI labels it ("Pending + approved + paid"). The rejected tile shows the server's `rejectedAmount`. No client arithmetic over summary fields. | Month with one rejected 500: `totalAmount` excludes 500 and the headline equals it; the rejected tile shows `rejectedAmount` 500. | `EXPENSES-MONTHLY-MF-05`, `EXPENSES-REPORTS-MF-05`, CAT-37, Q31 |
| FIN-FR-39 | Expense export: `GET …/expenses/export?startDate&endDate&status` via 00 §15, MANAGER+ only, status filter defaulting to approved + paid, label stating what's included. | Prod-origin E2E download succeeds; staff see no Export. | `EXPENSES-MONTHLY-MF-01`, `-MF-06`, `EXPENSES-REPORTS-SA-01`, FE-02, CAT-09 |
| FIN-FR-40 | Reports view: range from the URL (presets 7d/30d/90d/1y and custom), business timezone, capped at 366 days client-side (inclusive end). Category rows joined by name. Client PDF/DOM-capture export removed; CSV is the server export (FIN-FR-39). | Custom range of 400 days is rejected inline. Every category row shows its real name and colour. | `EXPENSES-REPORTS-MF-01`..`-MF-06`, CAT-17 |
| FIN-FR-41 | Deleting an expense or a category confirms, names the item, and is OWNER/FO only. | Manager sees no Delete. Owner sees a confirm naming the expense title. | `EXPENSES-DAILY-MF-07`, GAPS-22 |
| FIN-FR-62 | Daily view status filter (`pending`/`approved`/`rejected`/`paid`, from `packages/domain`) and category filter, sent as `GET …/expenses?status&categoryId` and kept in the URL next to `date`. Changing a filter resets to page 1. Sortable columns (amount, title, created time) ship only with BE-DR-12 (sort params on `GET /expenses`); until then the column headers are not sort controls and the list keeps the server order (`expenseDate desc`). No client sort over the loaded page. | Given 3 Oct with 25 expenses, when Status = Pending is picked, then the request carries `status=pending`, the URL contains `date=2026-10-03&status=pending`, and a reload restores both. Without BE-DR-12 no header renders a sort affordance; with it, sorting by amount sends the sort param and page 2 continues the server order. | `EXPENSES-DAILY-SA-06`, BE-DR-12, design-refs R01 |
| FIN-FR-63 | Day KPI cards (total, pending, approved/paid; FIN-FR-30) show a delta vs the previous calendar day in the business timezone, from a second `GET …/expenses/summary` for D−1. The delta is computed from the two server summaries only, labelled "vs <D−1 date>", and shows direction in text as well as colour. If the D−1 summary fails, the cards render without deltas (no error on the cards). | Given 3 Oct total 1,200 and 2 Oct total 1,000, then the total card reads "+₹200 vs 2 Oct" (`en-IN`). Network log shows exactly two summary requests, for `2026-10-03` and `2026-10-02`. Force the D−1 call to 500: totals render, no delta. | `EXPENSES-DAILY-SA-07`, design-refs R01 |

### 5.6 Tax settings, GST report and tax export

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| FIN-FR-42 | Tax settings page gated to MANAGER+; others get a forbidden state distinct from a load failure. A failed load disables Save (00 §6). | Accountant: forbidden state. Force GET 500: Save disabled. | `SETTINGS-TAX-MF-03`, GAPS-14 |
| FIN-FR-43 | GST at launch: the regime picker offers only `gst_india`; the other ids from `GET …/tax/regimes` (`vat_eu`, `vat_uk`, `sales_tax_us`, `custom`) are hidden at launch by a `packages/domain` launch-regime list (the code stays generic). An unknown or hidden stored regime renders an error ("Unrecognised regime: X — choose GST") and is never treated as `vat_eu`. | A new business opens with `gst_india` selected and no other option. A stored `foo` or `vat_uk` regime shows the error and Save requires `gst_india`. Unit test: adding a regime to the launch list renders it with no other code change. | `SETTINGS-TAX-MF-04`, `BUSINESS-SETUP-MF-02`, GAPS-44, BE-40, Q71, FIX-LOG 2026-10-06 |
| FIN-FR-44 | GST block: GSTIN validate (`POST …/tax/validate`), state (`regionCode`, Indian states with GST state codes), **place of supply** (defaults to `regionCode`), composition scheme, e-invoice and e-way bill toggles. The `vat_eu`/`vat_uk` (reverse charge, OSS) and `sales_tax_us` blocks are hidden at launch with their regimes; `salesTaxConfig.nexusStates` is out of launch scope (FIX-LOG 2026-10-06). | A GST business saves GSTIN `27AAPFU0939F1ZV` and state Maharashtra; reload shows both and place of supply defaults to Maharashtra. `valid:false` with no `error` shows "Invalid registration number". No nexus-state control is rendered. | `SETTINGS-TAX-MF-01`, `-MF-05`, FIX-LOG 2026-10-06 |
| FIN-FR-45 | Show "Rate in effect": the regime's rate when tax is enabled, else the flat `settings.taxRate`, with the note that POS, online and QR all use this one source. Link to service charge on General settings with "Service charge is taxed for every business, after discount". | With regime disabled and taxRate 5, the page reads "5% (flat rate from General settings) applies to POS, online and QR". | `SETTINGS-TAX-MF-02`, `-SA-01`, GAPS-32, FIX-LOG Decisions 2026-10-05/06 |
| FIN-FR-46 | Note under the regime: "Orders created before <deploy date> keep the old tax formula when edited." Invoice-number example uses years from today in the business timezone. | Copy present; example year matches the current FY. | `SETTINGS-TAX-SA-04`, `-MF-05`, FIX-LOG Decision 2026-10-06 (legacy pricing) |
| FIN-FR-47 | GST report (`/dashboard/reports/gst`) loads only `GET …/tax/gst-summary` (no `tax/settings` call), so ACCOUNTANT can use it. Regime check uses business context; a business with tax disabled, or a legacy non-`gst_india` regime (other regimes are hidden at launch), sees "GST report is for GST-registered businesses" with a link to tax settings. | Accountant session: page renders data; no `tax/settings` request. Business with tax disabled: info state, no figures. | `DASHBOARD-REPORTS-GST-MF-02`, `-MF-04` |
| FIN-FR-48 | GST report shows: order count, taxable value, CGST, SGST, IGST (columns shown when `igstCollected > 0`), total tax, rate slabs, HSN summary, **credit notes** (count, value, taxable value, per-component tax, rows with invoice numbers) and **`netTaxLiability`** with `netTaxLiabilityLabel` ("payable" / "adjustment carried forward", with an explanation when negative). | Seeded month: invoice tax 1800, credit-note tax 180 → net 1620 "payable". Net −50 renders "Adjustment carried forward: 50" with the help text. Values match the API exactly. | `DASHBOARD-REPORTS-GST-MF-01`, `SETTINGS-TAX-SA-02`, `SETTINGS-TAX-EXPORT-SA-01`, FIX-LOG Decision 2026-10-05 (GST) |
| FIN-FR-49 | Help text on the GST report: invoices include every settled order at invoice value; refunds appear as credit notes; tax is on the post-discount value; service charge is taxable; per-line rates preserved; service businesses, which include every launch business type (restaurant, cafe, bar, food truck), are always intra-state (CGST+SGST); the goods rule (inter-state IGST when the buyer's GSTIN is out of state) stays in the server for goods businesses, which are hidden at launch (restaurant-only launch). A refund's credit note is dated by `refundedAt`, so it reduces the refund's period, not the original sale's (Q34). | Copy reviewed against `place-of-supply.ts` and FIX-LOG. Seeded test: a September sale refunded in October appears as an October credit note. | FIX-LOG Decision 2026-10-05; `tax/utils/place-of-supply.ts`; Q34 |
| FIN-FR-50 | Month navigation uses calendar months as `YYYY-MM-DD` strings in the business timezone. | In Asia/Kolkata, "October 2026" sends `startDate=2026-10-01&endDate=2026-10-31` and the label never shows September. | `DASHBOARD-REPORTS-GST-MF-03`, GAPS-46 |
| FIN-FR-51 | Exports on the GST report and the tax export page use the **server** `GET …/tax/export?from&to&format=csv` via the 00 §15 URL builder (with credentials, error body parsed). Client-built rate/HSN CSVs are removed. ACCOUNTANT can export (Q67); the control is gated in the capability map on BE-30, a launch dependency. | Prod-origin E2E: CSV downloads and contains credit notes and net liability rows. Given an ACCOUNTANT session with BE-30 deployed, Export is visible and the download succeeds; without BE-30 the control is hidden (no 403 surfaced). | `DASHBOARD-REPORTS-GST-MF-05`, `-SA-01`, `-SA-02`, `SETTINGS-TAX-EXPORT-MF-01`, `-MF-05`, FE-03, BE-30, Q67 |
| FIN-FR-52 | Tax export preview (`format=json`) shows the same credit-note and net-liability blocks as FIN-FR-48, plus the regime and effective rate the report was built with. Presets (last month, current/last quarter, FY from `financialYearStart`) in the business timezone; `from ≤ to` and ≤ 366 days validated. | Preview of last quarter shows credit notes; `to < from` disables Preview. | `SETTINGS-TAX-EXPORT-MF-02`, `-MF-03`, `-SA-02` |
| FIN-FR-53 | Tax export page separates states: load error (retry), forbidden, tax not enabled. | Force settings 500: error, not "Tax not enabled". | `SETTINGS-TAX-EXPORT-MF-04` |
| FIN-FR-54 | GST report nav entry for OWNER, FO, MANAGER, ACCOUNTANT (gst_india only). | Accountant nav shows "GST report"; staff nav doesn't. | `DASHBOARD-REPORTS-GST-MF-06` |

### 5.7 Accounting exports

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| FIN-FR-55 | Providers from `packages/domain` (`quickbooks` IIF, `tally` XML, `xero` CSV, `zoho` CSV, `generic` CSV); date range in the business timezone; `start ≤ end`, so a single-day export (`start == end`) is allowed (Q32, BE-new-FIN-05). | Provider list matches the backend enum via CI diff. Exporting 5 Oct to 5 Oct succeeds and covers that business day. | `SETTINGS-ACCOUNTING-MF-04`, Q32 |
| FIN-FR-56 | History paginated with `total`; statuses `generating` (re-read uncached until it leaves `generating`), `ready`, `downloaded`, `failed` (reason). | Generating row flips to Ready without reload. Page 2 loads. | `SETTINGS-ACCOUNTING-MF-04` |
| FIN-FR-57 | Download via the 00 §15 URL builder with credentials; server error message shown. **Re-download** offered for `downloaded` once BE-41 ships; until then Download is offered only on `ready` and `downloaded` rows say "Already downloaded — generate again". | Prod-origin E2E download works; with BE-41, a second download of the same export succeeds. | `SETTINGS-ACCOUNTING-MF-01`, `-MF-02`, FE-04, BE-41 |
| FIN-FR-58 | Load errors and 403 render distinct states. Accountants reach this page from their nav (they have no other settings access). | Viewer: forbidden state. Accountant nav shows "Accounting exports". | `SETTINGS-ACCOUNTING-MF-03`, `-SA-01` |

### 5.8 Currency formatting

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| FIN-FR-59 | One `formatMoney(amount, currency)` in client-core using `Intl.NumberFormat` with the ISO code from business context (`settings.currency`, INR at launch) and the `en-<country>` locale (`en-IN` at launch, lakh grouping; Q73). No USD or INR fallback: a missing currency is a context error. A payment or refund carrying its own `currency` formats in that currency. | Unit tests: JPY 1234 → no decimals; INR 1234.5 → `₹1,234.50`; INR 1234567 → `₹12,34,567.00`; EUR; an unknown-but-valid ISO code formats with its code. Lint bans `₹`, `$` literals and `toFixed(2)` next to money. | `CASH-DRAWER-MF-03`, `DASHBOARD-REPORTS-GST-MF-04`, GAPS-45, GLOBAL-FORMATTING-MF-01 |
| FIN-FR-60 | Amounts are major units as the API returns them; no float accumulation on the client (no client sums at all, FIN-FR-01). Inputs parse with a decimal-safe parser respecting the currency's minor digits. | Entering `0.1 + 0.2` style amounts never yields `0.30000000000000004` in a request. | ORD-19, GAPS-41 |

## 6. Data and contracts

**Endpoints** (all under `/api/v1/business/:businessId`; types from `packages/contract`):

| Flow | Method + path | Contract types |
|---|---|---|
| Payments | `GET /payments?limit&offset&status&method&fromDate&toDate`; `GET /payments/summary?date|period`; `GET /payments/export?status&method&startDate&endDate`; `GET /payments/:id/receipt`; `GET /payments/:id/refunds` | `Payment`, `PaymentStatus`, `PaymentMethod` (8), `PaymentSummary {totalPayments,totalAmount,byMethod: Record<PaymentMethod,{count,amount}>,pendingAmount,refundedAmount}`, `RefundRecord {status: pending|completed|failed, gateway, failureReason, amount, method, reason, refundedAt}` |
| Refund | `POST /payments/:id/refund {amount, refundMethod, reason}` | `CreateRefundRequest`; error codes `GATEWAY_REFUND_PENDING`, `GATEWAY_REFUND_FAILED`, `REFUND_IN_PROGRESS` |
| Order invoice | `GET /orders/:id` (`invoiceNumber`, `paymentStatus`, `balanceDue`, `settlementInfo`); `GET/POST /tax/einvoice/{status,generate,eway-bill}/:orderId` | `EinvoiceStatus` |
| Cash drawer | `GET /cash-drawer/current`; `POST /cash-drawer/open {openingAmount}`; `POST /cash-drawer/close {actualAmount, denominations?, notes?}`; `GET /cash-drawer/history?limit&offset`; `GET /cash-drawer/:sessionId` | `DrawerSession` incl. `expectedAmount` (BE-new-FIN-01), `CashTransaction {type, amount, orderId, paymentId, description}` |
| Expenses | `GET /expenses?startDate&endDate&limit&offset[&isRecurring]`; `GET /expenses/summary`; `GET /expenses/pending`; `GET /expenses/export`; `POST/PATCH/DELETE /expenses[/:id]`; `POST /expenses/:id/{approve,reject,mark-paid}`; `GET/POST/PATCH/DELETE /expenses/categories[/:id]` | `Expense` incl. `isRecurring`, `recurringFrequency`, `recurringEndDate`; `ExpenseSummary {totalAmount,pendingAmount,approvedAmount,paidAmount,categoryBreakdown: Record<categoryName,number>,monthlyTrend}` |
| Tax | `GET/PUT /tax/settings`; `GET /tax/regimes`; `POST /tax/validate`; `GET /tax/gst-summary?startDate&endDate`; `GET /tax/export?from&to&format=csv|json` | `TaxSettings`, `RegimeInfo`, `GstSummary` incl. `creditNotes`, `netTaxLiability`, `netTaxLiabilityLabel` |
| Accounting | `GET /accounting/exports?limit&offset`; `POST /accounting/export {provider,startDate,endDate}`; `GET /accounting/exports/:id/download` | `AccountingExport {status: generating|ready|downloaded|failed}` |

**Domain constants (`packages/domain`):** payment methods and labels, payment statuses, refund statuses, expense statuses, expense payment methods, recurring frequencies, tax regime ids, country list (with UK normalisation), US states, Indian states (GST state codes), drawer denomination sets per currency, accounting providers and file extensions, goods-type business set (for help copy only; the server decides supply type).

**Validation (`packages/validation`):** expense create/update (FIN-FR-33/34), drawer open/close (≥ 0, notes ≤ 500, empty invalid), refund (0 < amount ≤ remaining refundable, reason ≤ 500), tax settings (regime enum limited to the launch list `gst_india`, GSTIN format, FY month 1–12; the nexus-state rule stays in the package but is unused at launch), date ranges (`from ≤ to`, ≤ 366 days).

**Client state (`packages/client-core`):** per-query keys `payments:list`, `payments:summary`, `payment:<id>:refunds`, `drawer:current`, `drawer:history`, `expenses:day:<date>`, `expenses:summary:<range>`, `expenses:pending`, `tax:settings`, `tax:gst:<range>`, `accounting:exports`. Refund invalidates `order:<id>`, `payment:<id>:refunds`, `payments:*`, `drawer:current`. Expense mutations invalidate the day, summary and pending keys. No persistence; nothing stored in client storage.

**Realtime:** business room order/payment events trigger `drawer:current` and `payments:summary` refetch (uncached). No finance-specific events exist.

## 7. States and errors

| Screen | Loading | Empty | Error (retry) | Forbidden | Feature disabled | Grace read-only | Offline |
|---|---|---|---|---|---|---|---|
| Transactions | skeleton per section | "No payments in this period" | per section | VIEWER (FIN-FR-61); STAFF get the own-shift view (PRD 03 POS-FR-74) | n/a | n/a | banner; no export |
| Refund dialog | submit locked | — | inline by code | action hidden | n/a | n/a | submit disabled |
| Cash drawer | skeleton | "No drawer open" (only after a successful load) | yes | mutations hidden; history hidden < MANAGER | n/a | n/a | open/close disabled |
| Expenses ×3 | skeleton | per view | yes | per action (§2) | `FEATURE_DISABLED` state + link to Features | writes disabled + billing link | writes disabled |
| Tax settings / export | skeleton | "Tax not enabled" (only after load) | yes, Save disabled | yes | n/a | n/a | Save disabled |
| GST report | skeleton | "No invoices in this month" | yes | yes | n/a | n/a | banner |
| Accounting | skeleton | "No exports yet" | yes | yes | n/a | n/a | generate disabled |

**Codes this area branches on** (handlers in the 00 §7 map):

| Code | Behaviour |
|---|---|
| `GATEWAY_REFUND_PENDING` (503) | FIN-FR-14 pending state; block further refunds; poll payment. |
| `GATEWAY_REFUND_FAILED` (422) | "Nothing was refunded" + server message; allow retry. |
| `REFUND_IN_PROGRESS` | As pending. |
| `FEATURE_DISABLED` / `FEATURE_GRACE_READONLY` | Expenses: feature-disabled state / read-only with billing link. |
| `RATE_LIMITED` / 429 | Refund (3 per 10 s): show retry time, keep submit disabled until then. |
| Codeless 403 | "Your role can't do this" (GAPS-20). |
| 409 on drawer open, 404 on drawer close | FIN-FR-26. |
| 400 "exceeds refundable amount", "Cannot refund a payment with status …" | Reload payment, show new max / status. |
| 400 "Export is not ready for download (status: downloaded)" | FIN-FR-57 fallback copy. |

## 8. Non-functional requirements

- **Correctness:** every displayed money figure is a server value; a CI grep bans `reduce(` over money fields in finance routes.
- **Performance:** transactions first content ≤ 1.5 s on 4G with 50 rows; GST month load ≤ 2 s for 5k invoices (server-bound; show skeleton, never block navigation).
- **Freshness:** drawer and refund-state reads are uncached (00 §6); summary carries an "as of" time when served from a server TTL.
- **Accessibility:** refund and close-drawer dialogs trap focus, return focus to the trigger, and have the safe action (Cancel) first-focused; amount fields have labels and error text tied by `aria-describedby`; touch targets ≥ 44 px on the drawer screen (tablet use).
- **Security and tenancy:** all calls are business-scoped; export URLs never embed tokens; exports are not cached by the SW (00 §15, GAPS-55).
- **PII:** the transactions list (MANAGER+ and ACCOUNTANT only, FIN-FR-61) shows customer names only as returned; the STAFF own-shift view (PRD 03 POS-FR-74) shows them only masked by the server; nothing persisted client-side; exports contain no PII beyond what the server includes (payments export is MANAGER+).
- **Audit:** drawer open/close, refunds, expense approve/reject/mark-paid are audit-logged server-side; the UI shows "by <name> at <time>" where the API returns it.
- **Timezone:** every date, range and "today" in the business timezone (GAPS-46).

## 9. Edge cases

1. Gateway refund times out client-side but succeeds at the gateway → row resolves to `completed` on re-read; no second POST.
2. Payment `partially_refunded` with a `failed` gateway refund → remaining refundable excludes only completed and pending rows; failed amount is refundable again.
3. Cash refund on a card payment → allowed (method choice sent); drawer cash-out increases.
4. Refund on an order paid before the deploy (legacy pricing) → refund amounts from the payment only; no repricing shown.
5. Drawer opened on device A, closed on device B → A's next action gets 404 and reloads (FIN-FR-26).
6. Split payment with two cash rows → both appear in the drawer.
7. Expense added at 00:30 business time on the 1st of the month → lands in the new month in monthly view.
8. Recurring monthly expense on the 31st → server period maths (CAT-06) decides; UI shows server-generated dates verbatim.
9. Recurring end date before the expense date → validation error.
10. GST month with only refunds of last month's invoices → zero invoice tax, credit notes present, net negative with "adjustment carried forward".
11. Business switches regime mid-month → report shows what the server returns; help text notes the regime at report time (from export payload).
12. `igstCollected` = 0 → IGST columns hidden; a goods business with one inter-state sale → IGST columns appear.
13. Currency changes after historical payments → each payment/refund formats in its own `currency` when present.
14. Accounting export stuck in `generating` > 10 min → show "Taking longer than usual" and keep polling with backoff (max 1/min).
15. Accountant opens the tax export URL directly → the page renders and exports (Q67, BE-30); before BE-30 deploys the export control is hidden.

## 10. Changes vs. today

| Today (cite current doc / MF ID) | Rebuild | Why |
|---|---|---|
| Totals over current page; pending = today unlabelled (`POS-TRANSACTIONS-MF-01`) | Server summary with labelled period | Correct figures |
| No `partially_refunded` filter (`POS-TRANSACTIONS-MF-04`) | All statuses | Refund visibility |
| Client CSV of one page (`POS-TRANSACTIONS-MF-05`) | Server export, MANAGER+ | FE-02 |
| Refund method/reason dropped; only `completed` refundable; 503 shown generic (`ORDERS-ORDERID-MF-02/05/10`) | Sent; remaining refundable; pending state blocks re-refund | No double refunds |
| Client-computed expected drawer amount; INR denominations; counter overwrites input (`CASH-DRAWER-MF-03/04/05`) | Server expected; per-currency sets; explicit modes | Correct reconciliation |
| Split cash missing from drawer (ORD-18) | Included (backend fixed) | Drawer balances |
| Expense list stuck on first day; pagination `[object Object]` (`EXPENSES-DAILY-MF-01/02`) | URL-driven date | Entries on the right day |
| No recurring UI (`EXPENSES-DAILY-SA-01`) | Create/edit/stop recurring | CAT-06 backend exists |
| Category breakdown looked up by id → "Other" (`EXPENSES-REPORTS-MF-01`) | Keyed by name | Correct labels |
| GST page omits credit notes/net liability; accountant always errors (`DASHBOARD-REPORTS-GST-MF-01/02`) | Shown and exported; settings call removed | Filing figure |
| Tax/expense/accounting exports 404 (FE-02/03/04) | API-base URL builder | Works in prod |
| UK VAT maps to EU; no nexus input (`BUSINESS-SETUP-MF-02`, `SETTINGS-TAX-MF-01`) | GST only at launch; other regimes hidden by a domain list | India-only launch |
| `₹` hard-coded, USD fallback (GAPS-45) | `Intl` per business (`en-IN`, INR at launch) | Correct and still generic |
| Payments list visible to every member (`POS-TRANSACTIONS-MF-06`) | Full list MANAGER+ and ACCOUNTANT; STAFF own-shift view with masked customers (FIN-FR-61, POS-FR-74) | Q30; decision 2026-10-06 |
| Expense day view has no status/category filter and no day-over-day comparison (`EXPENSES-DAILY-SA-06`, `-SA-07`) | Design-reference additions: URL-kept status/category filters, server sort once BE-DR-12 ships (FIN-FR-62), day KPI deltas from two server summaries (FIN-FR-63) | design-refs R01 |

## 11. Dependencies and open questions

**Backend dependencies**

| ID | Need | Status |
|---|---|---|
| BE-new-FIN-01 | `GET /cash-drawer/current` returns `expectedAmount`, `cashInTotal`, `cashOutTotal` (`CASH-DRAWER-MF-05`) | **not queued** — add to FIX-LOG; blocks FIN-FR-21 |
| BE-new-FIN-02 | `GET /payments/summary` day/period bounds in the business timezone (today `setHours` in server time, ORD-26) | **not queued** (ORD-26 is Phase 3) — blocks FIN-FR-01 accuracy |
| BE-30 | `GET /tax/export` (and `/tax/settings` read) allow ACCOUNTANT | decided (Q67); not queued |
| BE-new-FIN-03 | Role check MANAGER+ and ACCOUNTANT on `GET /payments` and `/payments/summary`, plus a STAFF-only `scope=own_shift` on `GET /payments` (window = the caller's open shift, else the business day; rows the caller recorded; customer fields masked) | decided (Q30; STAFF scope 2026-10-06); not queued — FIN-FR-61 server enforcement, PRD 03 POS-FR-74 |
| BE-new-FIN-04 | `ExpenseSummary.totalAmount` excludes rejected and adds `rejectedAmount`; block expense self-approval (CAT-37) | decided (Q31); not queued — FIN-FR-31, -38 |
| BE-new-FIN-05 | Accounting export accepts `start == end` | decided (Q32); not queued — FIN-FR-55 |
| BE-new-FIN-06 | Client `idempotencyKey` on `ProcessRefundDto` (P0) | decided (Q51); not queued — FIN-FR-17 (**release blocker**) |
| BE-40 | Validate regime and currency ids | queued |
| BE-41 | Serve `downloaded` accounting exports | not queued |
| BE-47 | Payment text search param | not queued |
| BE-48 | `isRecurring` filter on `GET /expenses`; drawer pay-in/payout REST route | not queued |
| BE-DR-12 | Sort params on `GET /expenses` (`EXPENSES-DAILY-SA-06`) | queued (FIX-LOG) — FIN-FR-62 sortable columns |
| BE-52 | Gateway refunds, refund states, balance rules | done (`f8599ec`) |
| BE-28 | STAFF-readable masked reads (gateway availability on order page) | decided: widen with masking; not queued |
| ORD-18 | Split cash recorded in drawer | fixed (payments batch) |

**Open questions:** none; all resolved (see [OPEN-QUESTIONS.md](OPEN-QUESTIONS.md)).
- Resolved: Q30 → the payments list is MANAGER+ and ACCOUNTANT; the backend adds the role check; viewers see aggregate KPIs only (FIN-FR-61). Refined 2026-10-06: STAFF keep an own-shift view with masked customer data (PRD 03 POS-FR-74).
- Resolved: Q31 → rejected expenses are excluded from `totalAmount` and reported as `rejectedAmount` (FIN-FR-38).
- Resolved: Q31 → the backend blocks self-approval of expenses (FIN-FR-31).
- Resolved: Q32 → single-day accounting exports are allowed (FIN-FR-55).
- Also applied: Q34 (a refund reduces the refund's period, FIN-FR-49), Q51 (refund idempotency key, FIN-FR-17), Q67 (accountant GST export, FIN-FR-51), Q71/Q73 (India-only, `en-IN`; FIN-FR-43, -44, -59).

## 12. Release criteria

- [ ] E2E: partial refund → `partially_refunded`, `balanceDue` unchanged; second partial → `refunded`.
- [ ] E2E: simulated `GATEWAY_REFUND_PENDING` blocks further refunds and resolves on re-read; exactly one refund POST.
- [ ] E2E: split payment with cash portion increases drawer expected amount (server value); close with denomination count shows server difference.
- [ ] E2E: add expense on a past date via URL; recurring monthly expense created, badged, stopped.
- [ ] E2E: approve/reject/mark-paid per role matrix (§2) with seeded users for each role; no action visible to a role the backend rejects.
- [ ] E2E (prod-like split origins): payments, expenses, tax CSV and accounting downloads succeed.
- [ ] GST report values equal `GET /tax/gst-summary` for a seeded month with credit notes; accountant can open it.
- [ ] Unit: `formatMoney` with INR (`en-IN` lakh grouping) plus JPY, EUR and GBP to keep it generic; no USD fallback.
- [ ] E2E: only `gst_india` is offered in tax settings; the GST report shows CGST/SGST for an intra-state sale and IGST for an inter-state goods sale.
- [ ] E2E: VIEWER gets the forbidden state on transactions with no payments request; STAFF get only the own-shift view (masked names, `scope=own_shift`, no summary request); a retried refund reuses its idempotency key.
- [ ] Unit: refund request builder round-trip (amount, refundMethod, reason).
- [ ] Contract CI diff: payment methods, statuses, regimes, providers match backend.
- [ ] a11y: axe clean on all 9 screens; refund and close-drawer dialogs keyboard-only.
- [ ] Money-path review (money-path-reviewer) sign-off on refund and drawer flows.
