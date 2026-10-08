# Finance: design brief

- **Status:** proposal, 2026-10-08. This is the build spec for the PRD 13 web UI and the API work it needs on `feat/finance-api`.
  - Behaviour comes from [PRD 13](../prd/13-finance.md) (`FIN-FR-*`); where they disagree, the PRD wins unless a decision in §9 says otherwise.
  - Places that need a PRD or API change are marked **[PRD]** or **[API]** and listed in §7 and §9.
- **Builds on:** [00-foundations.md](../prd/00-foundations.md) §4 (capability map), §6.1 (`Section` states), §7 (codes), §8 (money paths and idempotency), §12 (money, time), §13 (design system), §15 (exports and URLs); [settings-brief.md](settings-brief.md) (D6 moved the tax export, accounting exports and the GST summary here); [orders-kds.md](orders-kds.md) (the order page, its refund dialog and payment rows are already built).
- **Evidence:**
  - An audit of `apps/api/src/modules/{payment,cash-drawer,expense,tax,accounting}`, the guards, `packages/domain/src/{roles,nav,feature-registry}.ts`, the Prisma models and the generated contract on `dev` @ `7813f32`. Findings with `file:line` are in §7.
  - What already exists in `apps/web`: the order page's `RefundDialog.svelte` and `PaymentRow.svelte` (`lib/orders/detail/`) with a per-attempt idempotency key and the pending-refund block, the refund headroom in `packages/client-core/src/orders/model.ts:362-386`, and Settings → Tax and charges (`settings/tax/+page.svelte`). There are no finance routes yet; `packages/domain/src/nav.ts:236-260` already declares Payments, Cash drawer and Expenses in the Finance group.
  - Design references R01 (page header, KPI deltas, transactions table) and R16 (big balance figures, hatched bars for pending data, one saturated accent) in [`design-refs/`](../design-refs/README.md), plus the Refero screens in §1.
- **Rules that don't bend:**
  - per-business accent (`primary`) and semantic tokens only; money states use `success` / `warning` / `destructive` with the word beside the colour;
  - Solar icons via `<Icon>`, never Lucide;
  - cards only for discrete objects. In this domain that means **nothing on the list pages**: summaries are inline figure strips, lists are tables and ledgers with hairlines, detail is a sheet with divided sections. The only boxed things are dialogs, sheets and the denomination counter rows;
  - every figure is a server aggregate; no `reduce` over money in `apps/web` (FIN-FR-01, §8 of the PRD);
  - money through `formatMoney` (client-core, `Intl`, `en-IN`, the business currency; a payment or refund carrying its own `currency` formats in it);
  - every date, "today", day and month boundary is a business-timezone date key (`Restaurant.timezone`, default Asia/Kolkata);
  - tabular numerals for every amount; amounts right-aligned; negatives as `−₹30.00` (true minus), never red alone;
  - charts with evilcharts-sv (the Svelte port), wrapped in `packages/ui`; no pies or donuts;
  - light and dark on every screen; WCAG 2.2 AA; targets ≥ 44 px (≥ 48 px on the drawer screen, which is used on a tablet at the counter).

Finance is where a manager balances the till and an accountant files the month. It should read like a well-kept ledger: one figure that matters at the top of each page, the rows that make it up underneath, and nothing that the server didn't compute.

---

## 1. Research

Refero screens opened and studied (images, not just listings), 2026-10-08.

| Source | Took | Left |
|---|---|---|
| Square sales summary (`a2a79355-1a6c-4b6b-bd64-442e2584edb6`, `4bd79ea4-41de-4fdd-a904-28047f8b21cb`) | A date-range stepper (‹ range ›) as the page's first control; the range restated as the page title; "Data as of 2 hours ago" beside it; Gross sales / refunds / net as plain divided rows under the chart; Export top right | Three charts on one page; the location filter (one outlet per business) |
| Stripe payments (`5389d617-d2f9-43f1-a699-1b3898ff422e`) | Status as tabs above the table (All · Succeeded · Refunded · Failed); filters as removable pills (Date · Status · Method) with "Clear filters"; amount first with a small status badge; Export beside the primary action; Previous / Next with the server count | The top-bar product nav; test-data banner |
| Teachable refund (`379a9bcb-3fa1-448a-bfca-94369c21d98e`, `d2d6cca4-c5dc-462e-b24c-800d6ca1de27`) | "Original amount · Already refunded" stated above the amount field; reason with a character count; Cancel first, Refund last | A refund that is "processed instantly" (ours can be pending at the gateway) |
| GlossGenius issue refund (`ff312f88-a507-4104-8c52-9681938de80d`) | "Max refundable amount: ₹168" directly under the field; "Refund to: Cash" as its own field (our `refundMethod`); the sale detail kept visible beside the dialog | The fee-debit legal paragraph |
| Acctual bills (`6b45e1fa-7da7-4b8f-81b7-d48763e93611`) | Approval state as tabs **with counts** (Draft 0 · Approve 0 · Ready for payment 3 · Paid 0); a right sheet for the selected row while the table stays visible | Checkbox bulk selection on money rows |
| Mercury expense detail (`ee763e2a-d6f1-406f-92f2-1edcf22099c6`) | The status timeline in the detail sheet ("Submitted · Mar 26 by Jane", "Declined · Mar 28 by Landon"); metadata as label/value rows | The receipt viewer (no upload endpoint) |
| Revolut statement (`b754ac62-03de-47a0-832b-64bc44c2ffd2`, `11d2e27a-f499-4cd7-be4e-a6230ceaf98f`) | Export as format + two dates + one Generate, then a ready banner with Download | A full page per export |
| Square tax setup (`fef9facd-7abe-4135-a89e-e8741567443b`) | Rate stated with its source; a two-column breakdown table | (Settings already used it) |
| R01 (design-refs) | Page header: title + one-line lead, period, Export, one primary action; KPI deltas vs the previous period | KPI cards (ours are an inline strip), the bubble chart |
| R16 (design-refs) | Big tabular balance figures; hatched bars for pending/secondary data (pending self-reports, pending expenses); one saturated accent | The card grid, gauges, avatars row |

Petpooja's and Zoho Books' published GST views (Indian norms) confirm the order an accountant reads a return in: outward supplies → credit notes → net liability, with CGST and SGST side by side and IGST only when present. That order is the GST page.

### 1.1 What we draw from it
1. **One figure, then its parts.** Each page leads with the number the user came for (net takings, expected in drawer, spend today, net GST payable) at 40 px tabular, with the 3–4 figures that explain it in an inline strip under it, separated by hairlines. No KPI cards.
2. **Period first.** A `‹ period ›` stepper is the first control on every finance page and the period is restated in words ("Today, 8 Oct", "October 2026", "FY 2026–27 · Q2"). The URL holds it.
3. **Status as tabs with server counts** where the API returns counts; otherwise as filter pills. Never a count we computed.
4. **The row opens a sheet, the table stays.** Payments, drawer sessions and expenses open a 480 px right sheet (`?payment=`, `?session=`, `?expense=`), shallow-routed so Back closes it.
5. **Pending is hatched.** Pending self-reports, pending gateway refunds and pending expenses draw as hatched segments (R16) and say "pending" in words.
6. **Money actions state their limits before you type.** "Paid ₹1,200 · ₹300 already refunded · up to ₹900" above the field; "Expected ₹4,820" above the count (or hidden for a blind count, D7).

### 1.2 What we're avoiding
- Dashboard tiles, donut charts, sparkline confetti, gradient money.
- Toasts as the only record of a money action: every refund, close and approval leaves a row the user can see.
- "₹" literals, `toFixed(2)`, browser-local "today", client totals over a page.

---

## 2. Scope

### 2.1 Information architecture
One **Finance** group in the sidebar (the group already exists in `packages/domain/src/nav.ts:60`). Each entry is shown only when the caller's capability allows its route (computed on the server from the manifest). Analytics and Reports stay in the group but belong to PRD 14.

| Nav entry | Route | Tabs / sub-routes | Depends on (capability route) | Replaces (old app) |
|---|---|---|---|---|
| Payments | `/payments` | `?status&method&from&to&page`, sheet `?payment=:id` | `GET …/payments/summary` | `/pos/transactions` (308) |
| Cash drawer | `/cash-drawer` | History section (MGR+), sheet `?session=:id` | `GET …/cash-drawer/current` | same |
| Expenses | `/expenses` (Day) | `/expenses/month`, `/expenses/range`, `/expenses/approvals` (MGR+), sheet `?expense=:id`, categories dialog | `GET …/expenses` + feature `expenses` | `/expenses/daily` → `/expenses`, `/expenses/monthly` → `/expenses/month`, `/expenses/reports` → `/expenses/range` |
| GST | `/gst` | `?month=YYYY-MM` | `GET …/tax/gst-summary`, shown only for `gst_india` | `/dashboard/reports/gst` |
| Exports | `/exports` | Tax return · Payments · Expenses · Accounting software, with history | `GET …/accounting/exports` or `GET …/tax/export` | `/settings/tax/export`, `/settings/accounting` |

- **Tax settings stay in Settings** (`/settings/tax`, built). Finance links to it from the GST page ("Tax settings" for MGR+), never duplicates it.
- **The refund dialog stays on the order page** (built in the orders domain). Finance reuses `RefundDialog` from the payment sheet; nothing about it is redesigned here.
- Legacy routes 308 to their new home so links in docs, emails and the onboarding review keep working (**D1**).
- `packages/domain/src/feature-registry.ts:142-152` (`expenses.routes`) and `nav.ts` gain the new paths; GST and Exports get nav entries, with icons added to the Solar registry (`packages/ui/src/icons/registry.ts`) if missing.

### 2.2 In
- `/payments`: server summary for a labelled period, method mix, refund-aware list, filters, export, payment sheet with refund history, receipt and Refund (reusing the dialog). The STAFF own-shift view at the same URL (PRD 03 POS-FR-74; **D12**).
- `/cash-drawer`: open, current session with the server's expected amount and movement ledger, close with two count modes and a confirm, history and session detail for MGR+, live refresh.
- `/expenses`: day, month and range views, the approval queue, create/edit with recurring, stop recurring, categories, export.
- `/gst`: monthly GST summary with credit notes and net liability, rate slabs, HSN, credit-note rows, CSV export.
- `/exports`: server CSV for the tax return, payments and expenses; accounting-software exports with history and download.
- The currency formatter contract (client-core already has `formatMoney`; this domain adds the lint ban and the JPY/EUR unit tests, FIN-FR-59).

### 2.3 Out, and why
| Out | Why |
|---|---|
| Taking payments, split, self-report confirm, order edits | Orders/POS domains (built). |
| Drawer pay-in / payout / adjustment (FIN-FR-24) | No REST route (BE-48). Later. |
| E-invoice IRN and e-way bill generation (FIN-FR-20) | The e-invoice service only produces `simulated` values and fails closed in production (`tax/einvoice/einvoice.service.ts:17-22, 234-257`); the e-way bill is a goods-transport document tied to delivery, which is deferred. Hidden at launch; the status is shown read-only if a stored value exists (**D11**). |
| GST on the delivery fee, delivery-order tax views | Delivery is deferred. |
| Non-GST regimes, nexus states, currencies other than INR | India-only launch (FIX-LOG 2026-10-06). The code stays generic. |
| Expense receipt upload | No upload endpoint; `receiptUrl` stays a URL field. |
| Payment text search (FIN-FR-06) | Needs BE-47; the box isn't rendered. |
| The "Recurring" filter (FIN-FR-36) | Needs the `isRecurring` query (BE-48); templates are found by their badge. |
| Sortable expense columns (FIN-FR-62) | Needs BE-DR-12; headers aren't sort controls until then. |
| Dashboard revenue, analytics | PRD 14. |
| Multiple drawers per terminal | One drawer per business as built (**D5**). Later. |

---

## 3. Role × capability (as the code enforces it, VIEWER removed)

Checked against `@BusinessRoles` and `@RequireBusinessFeature` on `dev`. ✓ allowed, — refused (403 `ROLE_REQUIRED`). **Bold** cells are where the code and PRD 13 disagree; the fix is the cited BE-FIN row.

| Capability | Endpoint (code) | SA | FO | OWN | MGR | STAFF | ACCT | Feature |
|---|---|---|---|---|---|---|---|---|
| Payment list | `GET …/payments` (`payment.controller.ts:102`, no roles) | ✓ | ✓ | ✓ | ✓ | **✓ → own-shift only** | ✓ | — |
| Payment summary | `GET …/payments/summary` (`:175`, no roles) | ✓ | ✓ | ✓ | ✓ | **✓ → —** | ✓ | — |
| Payment by id, receipt, refunds list | `:198`, `:207`, `:324` (no roles) | ✓ | ✓ | ✓ | ✓ | ✓ (order page needs it) | ✓ | — |
| Payment export | `GET …/payments/export` (`:124-130`) | ✓ | ✓ | ✓ | ✓ | — | **— → ✓ (D3)** | — |
| Refund | `POST …/payments/:id/refund` (`:216-224`) | ✓ | ✓ | ✓ | ✓ | — | — | — |
| Delete payment | `DELETE …/payments/:id` (`:339-346`) | ✓ | ✓ | ✓ | ✓ | — | — | — (not offered in Finance) |
| Drawer: current | `GET …/cash-drawer/current` (`cash-drawer.controller.ts:44`, no roles) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| Drawer: open, close | `:28-35`, `:52-59` | ✓ | ✓ | ✓ | ✓ | ✓ | — | — |
| Drawer: history, session | `:68-74`, `:84-90` | ✓ | ✓ | ✓ | ✓ | — | — | — |
| Expenses: list, one, summary, categories | `expense.controller.ts:181, 292, 259, 77, 91` (no roles) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | `expenses` (`:44`) |
| Expense create | `:152-158` | **—** | ✓ | ✓ | ✓ | ✓ | — | `expenses` |
| Expense edit, approve, reject, pending queue | `:302-307`, `:329-334`, `:356-361`, `:275-280` | **—** | ✓ | ✓ | ✓ | — | — | `expenses` |
| Category create / edit | `:52-57`, `:104-109` | **—** | ✓ | ✓ | ✓ | — | — | `expenses` |
| Expense export | `:205-211` | ✓ | ✓ | ✓ | ✓ | — | **— → ✓ (D3)** | `expenses` |
| Mark paid, delete expense, delete category | `:383-384`, `:406-408`, `:131-133` | **—** | ✓ | ✓ | — | — | — | `expenses` |
| Tax settings, regimes, validate | `tax.controller.ts:35-41, 48-54, 69-76, 85-92` | ✓ | ✓ | ✓ | ✓ | — | — | — |
| GST summary, tax export | `:98-105`, `:120-127` | ✓ | ✓ | ✓ | ✓ | — | ✓ | — |
| E-invoice generate / e-way bill | `einvoice.controller.ts:22-27, 41-46` | ✓ | ✓ | ✓ | ✓ | — | — | — (hidden, D11) |
| E-invoice status | `:62-68` | ✓ | ✓ | ✓ | ✓ | — | ✓ | — |
| Accounting exports: create, list, download | `accounting.controller.ts:33-39, 68-74, 90-96` | **—** | ✓ | ✓ | ✓ | — | ✓ | — |

Notes:
- **Accountant is read-only** (user rule). The API already refuses every accountant write in this domain except generating an accounting export (an export, so allowed). But the domain defaults grant ACCOUNTANT `billing:refund`, `billing:process_payment` and `expense:create/approve/reject` (`packages/domain/src/roles.ts:323-336`), so the Team permission editor offers switches the API ignores. BE-FIN-17 trims them.
- SUPER_ADMIN is missing from most expense and all accounting routes (BE-FIN-29). Platform admins aren't a launch persona, so this is consistency only.
- What each role sees in the nav: OWN/FO/MGR: Payments, Cash drawer, Expenses, GST, Exports. STAFF: Cash drawer, Expenses (add and view), and Payments only as their own-shift view (D12). ACCT: Payments, Cash drawer (read), Expenses (read), GST, Exports.

---

## 4. Workspace frame

- **1280 × 800:** app rail + the page plane (`max-w-6xl`). Page header: title (28 px) and one lead line on the left; the period stepper, Export and the one primary action on the right (R01). Under it the **figure strip**: the lead figure at 40 px tabular, then up to three secondary figures, each `label / value / delta`, divided by vertical hairlines. Then the content: a table, or a ledger + table. Sheets open at 480 px on the right over the table.
- **1024 / 768:** the same, the strip wraps to two rows; tables drop low-value columns (listed per screen).
- **375 × 812:** title + period stepper on one line, Export and primary action into the header's `⋯` and a bottom action bar; the strip becomes the lead figure plus a 2 × 2 grid of small figures; tables become two-line rows (primary text left, amount right; secondary line muted); sheets are full-height.
- **Period stepper:** `‹ Today, 8 Oct ›` with a popover of presets (Today, Yesterday, This week, This month, Last month, Custom). Weeks start Monday; months are calendar months (**D14**). Custom is two date fields, `from ≤ to`, ≤ 366 days inclusive.
- **"As of":** every server figure that can be cached shows "as of 14:05" in the strip when the server returns it.

---

## 5. Screens

States column key (00 §6.1, each per `Section`): **L** loading skeleton mirroring the layout · **E** error + Retry, nothing else on that section · **F** forbidden ("Your role can't see this") · **X** feature disabled (`FEATURE_DISABLED`, link to Settings → Features for owners) · **G** grace read-only (writes disabled with the billing link) · **0** empty (only after a successful load) · **D** data.

### 5.1 Payments (`/payments`)
**Who:** OWN, FO, MGR, SA, ACCT (full); STAFF get the own-shift view (D12).

**Layout (1280).**
- Header: "Payments" · lead "Money taken and returned, by method." · period stepper · Export (MGR+, and ACCT with D3).
- Figure strip from `GET …/payments/summary` (FIN-FR-01, -02): **Net takings ₹48,250.00** (lead) · Refunded −₹1,200.00 · Pending self-reports ₹600.00 (hatched marker, "awaiting confirmation") · Payments 132. Each labelled with the period ("Today, 8 Oct").
- Method mix (FIN-FR-03): one full-width stacked bar (evilcharts-sv, height 10, radius 5, segments in `chart-1..n` with the method label below each ≥ 8 % segment), then a divided list: method · count · amount, with **Other (incl. unrecognised methods)** always listed. Zero-count methods collapse into "No card, wallet or net banking payments" on one muted line.
- Table: Time · Payment # · Order # (link) · Method · Status · Amount. Status is a badge in words: Completed, Partially refunded, Refunded, Pending, Failed, plus "Self-report · awaiting confirmation" (FIN-FR-08). Amount shows the payment amount; a partially refunded row adds a second muted line "−₹300.00 refunded". Status tabs above the table (All · Completed · Partially refunded · Refunded · Pending · Failed), method as a filter pill; both in the URL, both reset to page 1 (FIN-FR-04). Previous / Next with "41–60 of 132" from `total`.
- 1024/768 drop Payment #; 375 shows "Order 1042 · UPI · 13:05" over the status, amount right.

**Payment sheet (`?payment=:id`).** Amount (32 px) + status; label/value rows: Order (link to `/orders/:id`), Method, Taken by, Time, Gateway and reference when present; **Refunds** section from `GET …/payments/:id/refunds` (FIN-FR-13): each row "−₹300.00 · Cash · 14:20 by Asha · Completed" / "Pending at gateway" (warning, with "Don't refund this another way") / "Failed: <reason>"; actions: Receipt (FIN-FR-09; disabled with "Failed payments have no receipt"), **Refund** (MGR+, only when the client-core `refundState` says refundable; opens the existing `RefundDialog`). After a refund the sheet, the list, the summary and `drawer:current` are invalidated.

**States.** Summary and list are separate Sections (FIN-FR-10): a summary 500 keeps the list. 0: "No payments in this period". F for STAFF without D12 / for any role outside the matrix. Export: the 00 §15 URL builder with credentials; a 401 follows the normal policy; the download name is the server's.

**Copy.** Tooltip on Net takings: "Completed payments minus refunds made in this period." (D2). Pending: "Customer says they paid. Confirm on the order before it counts."

**STAFF own-shift view (D12).** Title "Your shift"; lead "Payments you took since 09:02." No figure strip, no export, no refund; customer names masked by the server; rows link to the order. One request: `GET …/payments?scope=own_shift`.

### 5.2 Cash drawer (`/cash-drawer`)
**Who:** everyone sees the current session; open/close OWN, FO, MGR, STAFF, SA; history MGR+.

**Closed (after a successful load).** Lead figure "Drawer closed" in words, last close under it ("Closed yesterday 23:10 by Ravi · balanced"). Primary action **Open drawer** → dialog: opening float (`MoneyInput`, required, ≥ 0), "Count the float before you open." A 409 `DRAWER_ALREADY_OPEN` closes the dialog and shows the session someone else opened (FIN-FR-26).

**Open.** Header line "Open since 09:02 · by Priya". The **reconciliation ledger** from `GET …/cash-drawer/current` (FIN-FR-21, BE-FIN-01), right-aligned tabular, hairline between rows, the total row ruled above:

```
Opening float                         ₹2,000.00
Cash sales            38             +₹6,420.00
Cash refunds           2               −₹600.00
──────────────────────────────────────────────
Expected in drawer                    ₹7,820.00
```
(Pay-in / payout rows appear only when BE-48 ships.) Under it, **Movements**: Time · Type (Sale, Split sale, Refund) · Order (link) · By · Amount (±). Live: refetch on the business room's order/payment events, else an uncached poll every 30 s while visible (FIN-FR-23), with "Updated 14:05".

**Close drawer** (primary, sheet 480 right; full-height at 375):
1. Mode, a segmented control: **Count notes and coins** · **Enter total** (FIN-FR-25). Switching never clears a typed value; each mode keeps its own value and the confirm uses the active one.
2. Count mode: one row per denomination from `packages/domain` (INR: ₹500, 200, 100, 50, 20, 10, coins ₹10, 5, 2, 1), each `label · − [qty] + · line total`, 48 px targets. A currency without a set shows Enter total only.
3. Live result line: "Counted ₹7,780.00 · **Short ₹40.00**" (destructive word + icon) / "Over ₹20.00" (warning) / "Balanced" (success). With a blind count (D7) STAFF see "Counted ₹7,780.00" only; the difference appears on the confirm step after Close.
4. Notes (≤ 500), **required when the difference is ≥ ₹100** (D6), with "Say what happened (e.g. change given from tips)".
5. Confirm step: Expected · Counted · Difference, Cancel first-focused, "Close drawer".
- 404/409 `DRAWER_NOT_OPEN` → "Someone else closed this drawer" + reload (FIN-FR-26).

**History (MGR+).** Table: Date · Opened by · Closed by · Opening · Expected · Counted · Difference (signed, word + colour) · Notes indicator; `limit/offset` with `total`. Row → sheet: the session's ledger, movements, denomination counts, notes, who and when. STAFF make no history call (FIN-FR-27).

**States.** L ledger skeleton; E on `current` shows the error and **hides Open** (never "Drawer closed" after a failure, FIN-FR-26); ACCT sees the ledger read-only with no actions; offline disables Open/Close.

### 5.3 Expenses (`/expenses`, `/expenses/month`, `/expenses/range`, `/expenses/approvals`)
**Who:** feature `expenses`; read every member; add OWN/FO/MGR/STAFF; approve, edit MGR+; mark paid, delete OWN/FO. X state when the feature is off; G disables writes.

Route tabs under one "Expenses" header: **Day · Month · Range · Approvals (MGR+, with the server count "Approvals 3")**. One tab left → no tab bar.

**Day (`/expenses?date=2026-10-03&status=&category=&page=`)** (FIN-FR-29, -30, -62, -63).
- Day stepper `‹ Fri, 3 Oct ›` + Today.
- Figure strip from `GET …/expenses/summary?startDate=D&endDate=D` and a second call for D−1: **Spent ₹12,400.00** (lead, "Pending + approved + paid") · Pending ₹3,000.00 (hatched) · Approved ₹6,400.00 · Paid ₹3,000.00; each with "+₹2,000 vs 2 Oct" in words and arrow (no delta if the D−1 call fails).
- Filters: status tabs (All · Pending · Approved · Paid · Rejected), category select; in the URL.
- Table: Title (vendor muted under it) · Category (colour dot + name) · Method · Added by · Status · Amount. Badges: "Recurring · Monthly · until 31 Mar" on templates, "Auto-generated" on generated rows (BE-FIN-15 adds the link). Row → sheet.
- Primary **Add expense** → sheet: Title, Amount (`MoneyInput`), Category, Date (defaults to the viewed day), Payment method (`EXPENSE_PAYMENT_METHODS`), Vendor, Receipt no., Receipt URL, Description, Notes; a collapsed **Repeats** section: frequency (Daily · Weekly · Monthly · Yearly) and optional end date ≥ the expense date, with "A new pending expense is added at 1 AM on each due date." (FIN-FR-33, -34).

**Expense sheet (`?expense=:id`).** Amount + status; the status timeline (Mercury): "Added · 3 Oct 10:12 by Asha", "Approved · 3 Oct 18:40 by Ravi" / "Rejected: <reason>", "Marked paid"; label/value rows. Actions by status and role: Edit (pending, MGR+), Approve / Reject (pending, MGR+ for a staff expense and owners only for a manager's, **hidden on your own expense** with "Someone else needs to approve your expenses", FIN-FR-31; an owner's own expense is never pending, D8), Mark paid (approved, OWN/FO), Stop repeating (templates, MGR+, confirm "Past expenses stay. No new ones will be added.", FIN-FR-35), Delete (OWN/FO, pending or rejected only, D8; confirm names the title).

**Approvals (`/expenses/approvals`).** The pending queue (`GET …/expenses/pending`), oldest first: Date · Title · Category · Added by · Amount · Approve / Reject inline. Reject opens a dialog with a required reason (≤ 500). Own rows show "Yours" instead of actions. 0: "Nothing waiting for approval".

**Month (`/expenses/month?month=2026-10`).** Strip: **Spent in October ₹1,84,000.00** · vs September (+/−, in words) · Rejected ₹4,500.00 (from `rejectedAmount`, BE-FIN-08). **By category**: a horizontal bar list (evilcharts-sv bars, one row per category from `summary.categoryBreakdown`, keyed by name, the category's stored colour, value and % at the right), sorted by amount. **Largest 5**: from a server `limit=5` query (needs the amount sort, BE-DR-12; until then this block is hidden). Export (MGR+/ACCT) for the month, approved + paid by default (FIN-FR-39).

**Range (`/expenses/range?from&to`).** Presets 7 d / 30 d / 90 d / 1 y / custom (≤ 366 days, FIN-FR-40); the same category bars; a monthly trend bar chart from `summary.monthlyTrend` (evilcharts-sv, pending hatched if the API splits it; otherwise one series). No client PDF.

**Categories.** "Categories" in the header `⋯` (MGR+) → dialog: rows with colour dot, name, active; add/edit inline; delete (OWN/FO) says "Used by 14 expenses — it will be hidden, not deleted" when the server soft-deletes.

### 5.4 GST (`/gst?month=2026-10`)
**Who:** OWN, FO, MGR, SA, ACCT; shown only for a `gst_india` business with tax on. Loads **only** `GET …/tax/gst-summary` (FIN-FR-47), so accountants never need `tax/settings`. Regime comes from business context.

- Header: "GST" · lead "Outward supplies, credit notes and what you owe for the month." · month stepper `‹ October 2026 ›` (sends `startDate=2026-10-01&endDate=2026-10-31`, FIN-FR-50) with "FY 2026–27" under it · **Export CSV** (server `GET …/tax/export?format=csv`).
- Lead figure: **Net GST payable ₹16,200.00**, or "Adjustment carried forward ₹50.00" with "More tax was credited back than invoiced this month; it reduces next month's liability." (FIN-FR-48).
- **The return ledger** (one divided table, tabular, the order an accountant files in):

| | Count | Taxable value | CGST | SGST | IGST* | Total tax |
|---|---|---|---|---|---|---|
| Invoices | 412 | ₹3,60,000.00 | ₹9,000.00 | ₹9,000.00 | | ₹18,000.00 |
| Credit notes (refunds) | 9 | −₹36,000.00 | −₹900.00 | −₹900.00 | | −₹1,800.00 |
| **Net** | | ₹3,24,000.00 | ₹8,100.00 | ₹8,100.00 | | **₹16,200.00** |

  *IGST column only when `igstCollected > 0` (FIN-FR-48).
- **Rate slabs**, **HSN / SAC summary** and **Credit notes** (Date · Refund · Against invoice · Value · Tax) as three further tables under section titles, each collapsible past 10 rows ("Show all 37").
- **How this is calculated** (a disclosure, FIN-FR-49): invoices are every settled order at invoice value; refunds are credit notes dated when refunded, so a September sale refunded in October reduces October; tax is on the value after discount, service charge included; restaurants are intra-state (CGST + SGST).
- States: business not on GST / tax off → "GST is for GST-registered businesses" + "Set up GST" (MGR+ link to `/settings/tax`); 0 → "No invoices in October"; E and F as usual.

### 5.5 Exports (`/exports`)
**Who:** OWN, FO, MGR, SA; ACCT per D3. One page of divided sections (settings-style label column + controls), each its own Section:

1. **GST return** — range presets (Last month, This quarter, Last quarter, This FY from `financialYearStart`), custom `from ≤ to` ≤ 366 days; **Preview** (`format=json`, opens the §5.4 ledger for the range in a sheet, FIN-FR-52) and **Download CSV**.
2. **Payments** — range + status + method; Download CSV ("Up to 10,000 rows; narrow the range for more" until BE-FIN-16).
3. **Expenses** — range + status (Approved + paid by default; "Includes: approved and paid"); Download CSV.
4. **Accounting software** — provider (Tally XML first for India, then Zoho Books, Generic CSV, QuickBooks IIF, Xero CSV, from `packages/domain`), range (single day allowed after BE-FIN-18), **Generate**. History table: Created · Provider · Range · Records · By · Status (Generating with re-read, Ready, Downloaded, Failed: reason) · Download (Ready; and Downloaded after BE-FIN-19, else "Generate again"). "Taking longer than usual" after 10 min, polling at most once a minute.

Downloads go through client-core's blob download (API base, credentials, error body parsed); the service worker never caches them (00 §15).

### 5.6 Shared
- **Refund dialog**: as built (`RefundDialog.svelte`). Finance changes nothing except opening it from the payment sheet; the server now also refuses a local refund while a gateway refund is pending (BE-FIN-09).
- **Codes branched on**: `GATEWAY_REFUND_PENDING`, `GATEWAY_REFUND_FAILED`, `REFUND_IN_PROGRESS`, `IDEMPOTENCY_KEY_REUSED`, `DRAWER_ALREADY_OPEN`, `DRAWER_NOT_OPEN`, `DRAWER_COUNT_MISMATCH`, `EXPENSE_SELF_APPROVAL`, `EXPENSE_STATUS_CHANGED`, `EXPENSE_NOT_DELETABLE`, `FINANCE_RANGE_INVALID`, `FEATURE_DISABLED`, `FEATURE_GRACE_READONLY`, `ROLE_REQUIRED`, `RATE_LIMITED`. New codes go into `ERROR_CODES` with their handlers in the 00 §7 map. Uncoded 4xx show the server message.

---

## 6. Components and modules

- **Reuse (`packages/ui`):** `Button`, `IconButton`, `Field`, `MoneyInput`, `NumberInput`, `Input`, `Textarea`, `Select`/`NativeSelect`, `Tabs`/`PageTabs`, `Badge`, `Dialog`, `AlertDialog`/`ConfirmDialog`, `Sheet`, `Skeleton`, `ErrorState`, `Pagination`, `Icon`.
- **Add to `packages/ui`** (story, unit test, axe test each): `FigureStrip` (lead + secondary figures with delta), `PeriodStepper` (presets popover, custom range), `LedgerTable` (label/count/amount rows with a ruled total), `DenominationCounter`, `SegmentedControl` (if missing), `StatusTimeline`, and chart wrappers over evilcharts-sv: `StackedBar` (with hatched pending segments), `BarList`, `BarChart`. evilcharts-sv is added as a `packages/ui` dependency (not `apps/web`), colours from `chart-1..8` and the status tokens only.
- **`packages/client-core`:** `finance/api.ts` (typed calls), `finance/keys.ts` (`payments:list|summary`, `payment:<id>:refunds`, `drawer:current|history|session`, `expenses:day|summary|pending`, `tax:gst:<range>`, `exports:accounting`), `finance/period.ts` (preset → `from/to` date keys in the business zone; delta labels), `finance/download.ts` (blob download through the API client). Invalidation as PRD 13 §6.
- **`packages/domain`:** denomination sets per currency, expense statuses and payment methods (exist), recurring frequencies (exist), accounting providers + extensions, launch tax regimes, the variance-note threshold (D6), nav entries and feature routes.
- **`packages/validation`:** expense create/update (incl. recurring end ≥ date), drawer open/close (count sum = total), refund (exists), date range (`from ≤ to`, ≤ 366 days).
- **Routes:** `apps/web/src/routes/(protected)/[business]/[slug]/{payments,cash-drawer,expenses,expenses/month,expenses/range,expenses/approvals,gst,exports}` and 308s for the legacy paths. Access flags computed on the server (`$lib/server/finance-access.ts`) from the capability map.

---

## 7. Backend gaps (BE-FIN-NN)

Compared PRD 13 (minus VIEWER and the deferred parts) with `apps/api` on `dev` @ `7813f32`. Priority: **P0** gives a wrong money figure, double-counts or leaks money data, or blocks a launch screen; **P1** is needed for a launch requirement; **P2** is polish or hardening; **Later** is deliberately deferred. PRD IDs `BE-new-FIN-0n` are mapped in the Fix column. Every fix ships with the named spec (money-path rule) and a `money-path-reviewer` pass.

### 7.1 P0

| ID | Gap (evidence) | Fix | Test that proves it | Phase |
|---|---|---|---|---|
| BE-FIN-01 | **The open drawer has no expected amount.** `getCurrentSession` returns the raw row (`cash-drawer.service.ts:61-70`); the expected amount is only computed inside close (`:79-86`), so the page would have to sum `cashIn`/`cashOut` itself (CASH-DRAWER-MF-05). | One `drawerTotals(session)` used by `current`, close and session detail: `{openingAmount, cashInTotal, cashOutTotal, cashInCount, cashOutCount, expectedAmount}`, in minor units then rounded to the paisa. Response DTO. (BE-new-FIN-01) | `cash-drawer.service.spec.ts`: open 2000, two cash sales 100.10 + 200.20, one refund 50 → `current.expectedAmount === 2250.30`; close returns the same expected. | A |
| BE-FIN-02 | **Two drawers can be open at once.** `openDrawer` does `findFirst` then `create` (`cash-drawer.service.ts:23-33`) and `cash_drawer_sessions` has only a non-unique `(restaurant_id, status)` index (`schema.prisma:1011`; `migrations/20260401161521_add_cash_drawer_session/migration.sql:41`). Two taps on two tablets create two open sessions; `current` and `recordTransaction` then pick an arbitrary one. | Partial unique index `ON cash_drawer_sessions(restaurant_id) WHERE status = 'open'` (hand-authored migration); map P2002 to 409 `DRAWER_ALREADY_OPEN` with the existing session id. | Spec: two concurrent `openDrawer` calls → one row, the other 409 `DRAWER_ALREADY_OPEN`. Migration applied with the four-step protocol. | A |
| BE-FIN-03 | **Close races lose or double money.** Close reads the session, computes expected from that snapshot and updates by id with no status guard (`cash-drawer.service.ts:73-107`). Two closes both succeed (the second overwrites the first's count and closer); a cash payment whose `recordTransaction` (`:180-200`) commits between the read and the update lands in `cashIn` but not in `expectedAmount`, so the drawer is recorded short by exactly that sale. | Close in one transaction: `SELECT … FOR UPDATE` on the open session, compute totals from the locked row, `updateMany({where: {id, status: 'open'}})`, 0 rows → 409 `DRAWER_NOT_OPEN`. `recordTransaction` takes the same row lock inside the payment's transaction. Audit row in the same transaction (`:109`). | Spec: (a) concurrent closes → one closed row, the other 409; (b) a cash payment interleaved with close is either in `cashIn` **and** in `expectedAmount`, or rejected from the closed session and logged — never one without the other. | A |
| BE-FIN-04 | **Every member reads every payment and the revenue summary.** `GET …/payments` (`payment.controller.ts:102-122`) and `GET …/payments/summary` (`:175-187`) have no `@BusinessRoles`, so STAFF get all customer names, amounts and the day's takings, against Q30/Q33 (`canSeeRevenue`, `packages/domain/src/roles.ts:409-420`). | `@BusinessRoles(SA, FO, OWN, MGR, ACCT)` on list, summary and export; a STAFF-only `scope=own_shift` on the list that forces the window (caller's open clock shift, else the business day) and `processedBy = caller`, and masks `customerInfo` server-side. Without `scope`, STAFF → 403 `ROLE_REQUIRED`. `order/:orderId` and `:paymentId` stay member-readable for the order page. (BE-new-FIN-03) | Controller + service spec: STAFF list without scope → 403; with scope → only own rows, `customerInfo.name` masked; STAFF summary → 403; ACCT list → 200. Capability manifest regenerated. | A |
| BE-FIN-05 | **No finance range is in the business timezone, and end days are dropped.** Payment summary uses server-local `setHours` (`payment.service.ts:1967-1999`); list and export parse `new Date('2026-10-05')` (UTC midnight) and compare `lte` (`payment.controller.ts:117-118, 142-143`; `payment.service.ts:1931-1938`), so the end day is excluded; expenses do the same (`expense.controller.ts:196-197, 223-224, 268-269`; `expense.service.ts:240-246, 489-494`) and bucket `monthlyTrend` by UTC month (`:536`); GST and tax export use `setHours(23,59,59)` in server time (`tax.service.ts:275-277`; `tax-export.service.ts:180-182`) and print UTC invoice dates (`tax-export.service.ts:341, 353, 446`); accounting passes raw dates and `lte` (`accounting.controller.ts:48-49`; `accounting.service.ts:212, 222, 234, 247`). (BE-new-FIN-02, GAPS-46) | One `parseFinanceRange(from, to, tz)` in `src/lib/common/utils` on top of `rangeForDateStrings` (`date.util.ts:523-531`): `YYYY-MM-DD` only, `from ≤ to`, ≤ 366 days, `[start, nextDayStart)`, zone from `Restaurant.timezone`; 400 `FINANCE_RANGE_INVALID`. Summary accepts `from/to` (and keeps `date`/`period` mapped through `rangeForPeriod`). Expense dates are calendar dates: compare on the stored date key (D9). Every finance date printed in CSV via `formatDateOnlyInTz`. | Spec per endpoint with Asia/Kolkata: a payment at 23:30 IST on 5 Oct is in `from=to=2026-10-05`; one at 00:15 IST on 6 Oct is not. Same with America/New_York for the generic path. Month Oct 2026 GST includes 31 Oct 23:59 IST. | A (helper, payments) / B (expenses) / C (GST, exports) |
| BE-FIN-06 | **GST taxable value is the pre-discount subtotal.** The summary adds `pricing.subtotal` as taxable value (`tax.service.ts:337-341, 356`) and the export does the same for B2B/B2C rows and state summaries (`tax-export.service.ts:342, 356, 362, 448, 462, 468, 571`), but tax is charged on subtotal − discount + service charge (`tax/utils/order-pricing.ts:10-14`). Any discount overstates, and any service charge understates, the taxable value filed. | Taxable value = Σ `pricing.taxBreakdown.items[].taxableValue` (what the tax was computed on); fall back to `subtotal − discountAmount + serviceCharge` for legacy rows without a breakdown. One function used by summary, export and credit notes. | Spec: order subtotal 1000, discount 100, service charge 10 % (90), GST 5 % → taxable 990, tax 49.50, in both `getGstSummary` and `exportTaxReport` (JSON and CSV). | C |
| BE-FIN-07 | **Accounting exports carry no tax and no discount, and count unpaid orders and unapproved spend.** `fetchFinancialData` reads `pricing.tax` and `pricing.discount` (`accounting.service.ts:263-264`); the stored keys are `taxAmount` and `discountAmount` (`order-pricing.ts:65, 70`), so every Tally/Zoho/QuickBooks/Xero file says tax 0. Orders are taken with no `paymentStatus` filter (`:208-215`), so cancelled and unpaid orders are exported as sales; expenses include pending and rejected (`:231-238`). | Map `taxAmount`, `discountAmount`, `serviceCharge`, and the CGST/SGST/IGST components; export invoiced orders only (`INVOICED_PAYMENT_STATUSES`) dated by invoice date (BE-FIN-20); expenses approved + paid only; refunds stay `completed` only (already). Provider specs updated. | `accounting.service.spec.ts`: an order with tax 49.50 and discount 100 appears with those values in each provider's output; a cancelled order and a rejected expense don't appear. | C |
| BE-FIN-08 | **Expense totals include rejected spend.** `getSummary` adds every row to `totalAmount` and to `categoryBreakdown` (`expense.service.ts:512-534`), so a rejected ₹500 still counts in the headline, the month and the category bars; there is no `rejectedAmount`. (BE-new-FIN-04, Q31) | `totalAmount` = pending + approved + paid; `rejectedAmount` added; `categoryBreakdown` and `monthlyTrend` exclude rejected; aggregate in SQL (`groupBy`) instead of loading every row (`:496-499`). | Spec: month with 1,000 approved + 500 rejected → `totalAmount 1000`, `rejectedAmount 500`, breakdown sums to 1000. | B |

### 7.2 Verified, no work

| ID | Area | Finding |
|---|---|---|
| V-01 | Refund idempotency (FIN-FR-17, BE-new-FIN-06, Q51) | **Done** by BE-ORD-06: `ProcessRefundDto.idempotencyKey` is required (`payment.dto.ts:162-174`); a retry replays the recorded refund, a reused key with another body is 409 `IDEMPOTENCY_KEY_REUSED` (`payment.service.ts:939-955, 1086-1143`), and the unique `(restaurant_id, client_key)` (`schema.prisma:879`) catches concurrent sends (`:1040-1058`, `:1286-1304`). The web dialog already mints one key per attempt. Keep the existing specs green. |
| V-02 | Gateway refund safety | A pending gateway refund holds a lease and is finished with its own deterministic key before any new gateway refund (`payment.service.ts:1196-1238`); the reconciler resumes expired leases every 10 min (`:1326-1330`). |

### 7.3 P1

| ID | Gap (evidence) | Fix | Test | Phase |
|---|---|---|---|---|
| BE-FIN-09 | A **local** (cash / other) refund is still accepted while a gateway refund on the same payment is pending: the local path only subtracts the pending amount (`payment.service.ts:980-984`), while the gateway path refuses (`:1238`). Arithmetic is safe, but PRD G2 / FIN-FR-14 say a pending refund blocks every refund on that payment ("Don't refund another way"). | In the local path, refuse with 409 `REFUND_IN_PROGRESS` when any `pending` refund exists on the payment (D4). | Spec: payment with a pending Razorpay refund → cash refund 409 `REFUND_IN_PROGRESS`; after the row completes, the cash refund succeeds within the remaining amount. | A |
| BE-FIN-10 | **Payment summary attributes refunds to the sale's day and loads every row.** Refunds are read from the payment's JSON and counted in the window of the payment's `createdAt` (`payment.service.ts:2001-2048`), so a refund today of yesterday's sale changes yesterday's figures and never appears today; `pendingAmount` mixes pending self-reports with any `pending` row; `totalPayments` counts failed rows; sums are unrounded floats; `findMany` is unbounded. | Cash-basis summary (D2): `grossAmount` (settled payments taken in the window), `refundedAmount` (completed `Refund` rows by `refundedAt` in the window), `netAmount = gross − refunds`, `byMethod {count, gross, refunds, net}` keeping all 8 keys, `pendingSelfReportAmount`, `settledCount`, `currency`, `asOf`. SQL aggregates in minor units. Keep `totalAmount` as an alias of `netAmount` for one release. | Spec: sale 100 on 4 Oct, refund 30 on 5 Oct → 4 Oct net 100, 5 Oct refunded 30 / net −30; a `dodo` payment lands in `other`; 60 rows across pages give one summary. | A |
| BE-FIN-11 | Expense self-approval is allowed: `approve` never compares the approver with `createdBy` (`expense.service.ts:326-350`). (BE-new-FIN-04, Q31) | Refuse with 403 `EXPENSE_SELF_APPROVAL` when the approver added or edited the expense; owners' own expenses are saved approved, a manager's need an owner (403 `EXPENSE_APPROVER_REQUIRED`), per D8 as amended. | Spec: manager approving own → 403; another manager → 200. | B |
| BE-FIN-12 | Expense transitions are read-then-write: update, approve, reject, mark paid, delete (`expense.service.ts:292-309, 333-350, 374-391, 416-433, 456-464`). Approve and edit can interleave so an edited amount is approved unseen; two approvers both "win". | Conditional `updateMany({where: {id, restaurantId, status: <expected>}})`; 0 rows → 409 `EXPENSE_STATUS_CHANGED`. Return the fresh row. | Spec per transition with a status changed between read and write → 409, row unchanged. | B |
| BE-FIN-13 | "Stop repeating" is impossible on an approved template: `update` refuses anything not pending (`expense.service.ts:294-296`); there's no check that `recurringEndDate ≥ expenseDate`; the raw DTO is spread into the update (`:303-305`). | Allow `isRecurring: false` and `recurringEndDate` on any non-rejected template (its own small route or a whitelisted PATCH); validate end ≥ date; explicit field whitelist for edits. | Spec: approved monthly template → `PATCH {isRecurring:false}` 200; next scheduler run creates nothing; end before date → 400. | B |
| BE-FIN-14 | Approved spend can be hard-deleted: `delete` only blocks `paid` (`expense.service.ts:458-464`), so an approved expense in a closed month vanishes from every report; the audit row keeps only the title (`:466-476`). | Delete only `pending` / `rejected` (else 409 `EXPENSE_NOT_DELETABLE`); audit the full before-values (D8). | Spec: delete approved → 409; delete rejected → 200 with an audit row containing amount, date, category. | B |
| BE-FIN-15 | Recurring generator: zone from the legacy `settings.timezone` (`expense-scheduler.service.ts:38-39`) not `Restaurant.timezone` (`schema.prisma:33`); rejected templates keep generating (no status filter, `:17-25`); occurrences are de-duplicated by title + category (`:58-69`), so a manual expense with the same title suppresses one and renaming the template generates twice; generated rows aren't linked to their template (only `notes` text, `:94`). | Read `restaurant.timezone`; skip `rejected` templates; add `recurringSourceId` (FK, nullable) with a unique `(recurring_source_id, expense_date)`; dedupe on it; the list returns `recurringSourceId` so the UI badges "Auto-generated". Migration. | Scheduler spec: Asia/Kolkata at 00:30 IST on the due date generates; a same-title manual row doesn't block; a second run is a no-op (unique); a rejected template generates nothing. | B |
| BE-FIN-16 | Exports truncate silently and filter poorly: payments and expenses cap at 10,000 rows with no signal (`payment.controller.ts:139-146`; `expense.controller.ts:220-227`); expense status is one value (`:215`), so "approved + paid" can't be asked for; amounts aren't net of refunds and there's no currency column (`payment.controller.ts:157-165`). | Stream CSV in pages (cursor) with no cap, or refuse > 50k with 413 `EXPORT_TOO_LARGE`; `status` accepts a comma list; payments CSV adds Refunded, Net, Currency, Order type; dates in the business zone (BE-FIN-05). | Spec: 10,001 rows → all exported (or 413 with the code); `status=approved,paid` filters both. | B (expenses) / A (payments) |
| BE-FIN-17 | Accountant defaults grant writes the API refuses: `BILLING.PROCESS_PAYMENT`, `BILLING.REFUND`, `EXPENSE.CREATE/APPROVE/REJECT` (`packages/domain/src/roles.ts:323-336`). The Team permission editor shows them as switches. | Trim ACCOUNTANT to read + export permissions (D3); parity test that no `@BusinessRoles` write route in payment/expense/drawer lists ACCOUNTANT. If D3 is accepted, add ACCOUNTANT to payments and expenses export. | `packages/domain` parity test; controller spec: ACCT payments export 200 (with D3), ACCT refund 403. | A |
| BE-FIN-18 | Single-day accounting exports are refused: `startDate >= endDate` (`accounting.service.ts:58-60`). (BE-new-FIN-05, Q32) | `from ≤ to` through BE-FIN-05's range helper (inclusive end). | Spec: `5 Oct → 5 Oct` succeeds and covers that business day. | C |
| BE-FIN-19 | An accounting export can be downloaded once: the first download flips it to `downloaded` and later ones 400 (`accounting.service.ts:166-180`). (BE-41) | Serve `ready` and `downloaded`; record `downloadedAt`/`downloadCount` instead of gating on status. | Spec: two downloads of one export both return the file. | C |
| BE-FIN-20 | Invoices are dated by when the order was **created**, not invoiced: GST and the export filter on `order.createdAt` (`tax.service.ts:297`; `tax-export.service.ts:194`), while the invoice number is assigned at full payment and credit notes are dated `refundedAt` (`tax/utils/credit-notes.ts:115`). An order opened 31 Oct 23:50 and paid 1 Nov 00:10 is filed in October. The financial year for the number is computed in server time (`tax/utils/invoice-number.ts:13-14`), so invoices between 00:00 and 05:30 IST on 1 April get the old FY. | Add `Order.invoicedAt`, set in the same transaction as `invoiceNumber`; bucket invoices by it (backfill: `invoicedAt = updatedAt` of the settling payment, else `createdAt`); FY from the business zone (D10). Migration. | Spec: the 31 Oct / 1 Nov order is in November; an invoice at 00:10 IST on 1 Apr 2027 is `INV/2027-28/0001`. | C |
| BE-FIN-21 | GST summary and tax export are two separate aggregations (`tax.service.ts:266-430`; `tax-export.service.ts:168-298` + per-regime builders), so G3 ("matches to the paisa") holds only by luck. | One `buildGstReturn(range)` used by both; the export serialises it. | Parity spec: for a seeded month the JSON export's totals, credit notes and `netTaxLiability` equal `getGstSummary` exactly. | C |
| BE-FIN-22 | Finance responses are untyped in the contract (`content?: never` for `CashDrawerController_getCurrentSession`, `PaymentController_getPayments`, `…_getPaymentSummary`, `ExpenseController_getSummary`, `TaxController_getGstSummary`, `AccountingController_getExports` in `packages/contract/src/schema.d.ts`). | `@ApiOkResponse` DTOs for every finance read (incl. the new totals and summary fields) and optional query params; regenerate contract, validation and capabilities. | Contract CI: the generated types have the fields; client-core compiles without casts. | A–C |
| BE-FIN-23 | The close count isn't checked: `denominations` is any object (`cash-drawer/dto/close-drawer.dto.ts:16-17`); negative or fractional counts and a sum that disagrees with `actualAmount` are stored. | Validate keys against the currency's denomination set, integer counts ≥ 0, `Σ value × count = actualAmount` (±0.005) else 400 `DRAWER_COUNT_MISMATCH`; `actualAmount` and `openingAmount` ≤ 2 dp. | DTO + service spec for each rule. | A |

### 7.4 P2

| ID | Gap (evidence) | Fix | Test | Phase |
|---|---|---|---|---|
| BE-FIN-24 | Cash taken while no drawer is open is silently skipped (`cash-drawer.service.ts:183-188`), so it never reaches any reconciliation. | Return `drawerRecorded: false` on the payment response (POS shows "No drawer open — this cash isn't in a drawer"); count such cash on the next session's open screen. | Spec: cash payment with no session → flag false. | A |
| BE-FIN-25 | Per-row refund state for lists: the client derives remaining refundable from the refund rows (`packages/client-core/src/orders/model.ts:372-385`). | Add `refundedAmount`, `pendingRefundAmount`, `refundableAmount` to payment list/by-order rows. | Spec on the mapping. | A |
| BE-FIN-26 | CSV escaping prefixes `-` (`src/lib/common/utils/csv.util.ts:9`), so negative amounts export as text (`'-30`). | Skip the prefix for cells that are finite numbers. | Unit test: `-30` stays numeric; `-cmd` is still prefixed. | B |
| BE-FIN-27 | HSN quantity counts lines, not item quantity (`tax.service.ts:392`); rate slabs key on the order-level rate (`:353`), so mixed-rate orders land in one slab. | Quantity from the line; slab per breakdown item. | Spec with a 5 % + 18 % order. | C |
| BE-FIN-28 | Credit notes have no number of their own; they reuse the invoice number (`tax/utils/credit-notes.ts:74`). B2C restaurants report them in aggregate, but B2B credit notes need a serial. | `creditNoteNumber` from a per-FY counter on completion. | Spec: two refunds → `CN/2026-27/0001`, `0002`. | Later |
| BE-FIN-29 | SUPER_ADMIN missing on expense writes and categories (`expense.controller.ts:53-57, 105-109, 133, 153-158, 276-280, 303-307, 330-334, 357-361, 384, 408`) and all accounting routes (`accounting.controller.ts:34-39, 69-74, 91-96`). | Add it, matching the other finance controllers. | Manifest diff. | B |
| BE-FIN-30 | Exports aren't audit-logged (payments, expenses, tax, accounting). | Audit row per export (actor, type, range, row count; no content). | Spec per export. | C |
| BE-FIN-31 | Tax export echoes raw `from`/`to` into `Content-Disposition` and accepts any string (`tax.controller.ts:128-147`). | Validate through BE-FIN-05; build the filename from the parsed keys. | Spec: bad range → 400. | C |
| BE-FIN-32 | Expense currency defaults to the literal `'INR'` (`expense.service.ts:184`) rather than the business currency. | Default to `Restaurant.currency`. | Spec. | B |
| BE-FIN-33 | `GET …/expenses/pending` is unpaginated (`expense.controller.ts:281-290`) and the nav count needs only the total. | `limit/offset` + `total`; the nav reads `total`. | Spec. | B |
| BE-FIN-34 | Refund `reason` is optional and ≤ 1000 (`payment.dto.ts:154-157`); PRD validation says ≤ 500. | Cap at 500 (keep optional). | DTO spec. | A |

### 7.5 Later
- Drawer pay-in / payout / adjustment REST route (BE-48; FIN-FR-24).
- `isRecurring` filter on `GET /expenses` (BE-48; FIN-FR-36) and sort params (BE-DR-12; FIN-FR-62) — P2 if the Month view's "Largest 5" is wanted at launch.
- Payment text search (BE-47).
- Real e-invoice (IRP) and e-way bill integration (D11); GST on the delivery fee (delivery deferred).
- Accounting export generation on a queue with object storage instead of a base64 data URL in the row (`accounting.service.ts:77-103`).
- Several drawers per business (per terminal).

Counts: **P0 8** (BE-FIN-01..08) · **P1 15** (BE-FIN-09..23) · **P2 10** (BE-FIN-24..27, 29..34) · **Later 7** (BE-FIN-28 plus the six items in §7.5).

---

## 8. Build phases, tests and screenshots

Each phase is one API PR on `feat/finance-api` (or a follow-up branch from it), then a **stacked** web PR. A phase's web PR never lands before its API PR. Delivery and other deferred features are untouched.

| Phase | API PR | Web PR (stacked) | Done when |
|---|---|---|---|
| **A. Payments and the drawer** | BE-FIN-01, -02, -03, -04, -05 (helper + payments), -09, -10, -16 (payments), -17, -22 (payments, drawer), -23, -24, -25, -34; migration for the drawer partial unique index | `/payments` (strip, method mix, table, filters, export, payment sheet + RefundDialog reuse, STAFF own-shift view), `/cash-drawer` (open, ledger, movements, close sheet with both modes, history, session sheet), `/pos/transactions` 308, `FigureStrip`, `PeriodStepper`, `LedgerTable`, `DenominationCounter`, `StackedBar` | A manager reconciles a day: summary equals the seeded server totals; a split cash sale moves the drawer's expected amount; concurrent opens/closes are safe |
| **B. Expenses** | BE-FIN-05 (expenses), -08, -11, -12, -13, -14, -15, -16 (expenses), -22 (expenses), -26, -29, -32, -33; migration for `recurringSourceId` | `/expenses` Day, `/expenses/month`, `/expenses/range`, `/expenses/approvals`, add/edit sheet with Repeats, expense sheet with timeline, categories dialog, legacy 308s, `BarList`, `BarChart`, `StatusTimeline` | Rejected spend never counts; nobody approves their own; a monthly template generates once per period and can be stopped |
| **C. GST and exports** | BE-FIN-05 (tax, accounting), -06, -07, -18, -19, -20, -21, -22 (tax, accounting), -27, -30, -31; migration for `Order.invoicedAt` | `/gst`, `/exports` (GST return preview/download, payments and expenses CSV, accounting software with history), `/dashboard/reports/gst`, `/settings/tax/export`, `/settings/accounting` 308s | The GST page equals `gst-summary` to the paisa for a seeded month with discounts, service charge and credit notes; every export downloads in a prod-like split origin |

### 8.1 Unit and component
- **client-core:** `formatMoney` INR (`₹12,34,567.00`), JPY (no decimals), EUR, GBP, unknown ISO code; no USD fallback (FIN-FR-59). `period.ts` presets under Asia/Kolkata and America/Los_Angeles (a browser in LA still gets the IST day). Blob download parses error bodies. A lint/grep test that finance routes contain no `reduce(` over money, no `₹`/`$` literals, no `toFixed(`.
- **ui:** stories + unit + axe for every new component; `DenominationCounter` keyboard (arrows, typing a count); `StackedBar` hatched pending segment has a text equivalent.
- **domain:** denomination sets; provider list equals the API's `SUPPORTED_PROVIDERS`; payment methods and statuses equal the API enums (CI diff, FIN-FR-04, -55).

### 8.2 API
Each BE-FIN row's spec (§7). Plus `tenant-isolation-auditor`, `money-path-reviewer` and `pii-boundary-auditor` (STAFF masking, the tax export's decrypted customer names) on each API diff. Baseline suites stay green.

### 8.3 E2E (Playwright, seeded users per role)
- **Payments:** 60 payments over 3 pages → the strip equals `summary`, unchanged by paging; a refund made today of yesterday's sale appears under today's Refunded (D2); STAFF at `/payments` → own-shift view, the only request carries `scope=own_shift`, no summary request; ACCT → full list, Export per D3; prod-like origin CSV download.
- **Refund (reuse):** partial refund → `partially_refunded`, balance unchanged; simulated `GATEWAY_REFUND_PENDING` → Refund disabled on that payment in the sheet and on the order page, a cash refund attempt is refused, exactly one refund POST, unblocks on re-read.
- **Drawer:** split 60 cash / 40 card raises expected by 60 (server value); cash refund 10 raises cash-out; close by denominations shows the server difference; two browser contexts opening at once → one opens, the other shows that session; close from context B → A's close shows "Someone else closed this drawer"; STAFF makes no history request; failed `current` → error, no Open button.
- **Expenses:** add on a past date via `?date=` lands on that date; page 2 keeps `date`; status filter in the URL survives reload; monthly recurring created, badged, stopped; manager can't approve own (no button; forced call → message); mark paid owner-only; feature off → X state.
- **GST:** accountant opens `/gst` with no `tax/settings` request; seeded month: discount + service charge order taxable value correct, September sale refunded in October appears as an October credit note, net −50 shows "Adjustment carried forward"; CSV contains credit notes and net liability.
- **Exports:** single-day accounting export; re-download; generating row flips to Ready without reload.
- **a11y:** axe clean on every screen, sheet and dialog; refund and close-drawer dialogs keyboard-only with Cancel first-focused.

### 8.4 Screenshots: 375 × 812, 768 × 1024, 1024 × 768, 1280 × 800; light and dark each
Saved to `docs/frontend/design/screens/finance/` by `apps/web/tests/screens/finance.shots.ts` (same harness as settings and tables).

| Shot | 375 | 768 | 1024 | 1280 |
|---|---|---|---|---|
| fn01 Payments, today, manager (strip, method mix, table) | ✓ | ✓ | ✓ | ✓ |
| fn02 Payments filtered (Partially refunded, UPI), page 2 | ✓ | | | ✓ |
| fn03 Payment sheet with a completed, a pending-at-gateway and a failed refund | ✓ | ✓ | | ✓ |
| fn04 STAFF own-shift view | ✓ | | ✓ | |
| fn05 Drawer closed + Open dialog; 409 already-open state | ✓ | | ✓ | ✓ |
| fn06 Drawer open: ledger + movements (live) | ✓ | ✓ | ✓ | ✓ |
| fn07 Close sheet: denomination mode short ₹40 with required note; enter-total mode; confirm step; blind-count variant | ✓ | ✓ | ✓ | ✓ |
| fn08 Drawer history + session sheet (MGR) | ✓ | | ✓ | ✓ |
| fn09 Expenses day with deltas, status tabs, recurring and auto-generated badges | ✓ | ✓ | ✓ | ✓ |
| fn10 Add expense sheet with Repeats open; validation errors | ✓ | ✓ | | ✓ |
| fn11 Expense sheet timeline (approved; rejected with reason; own pending "Yours") | ✓ | | | ✓ |
| fn12 Approvals queue + reject dialog | ✓ | ✓ | | ✓ |
| fn13 Expenses month (category bars, rejected figure) and range (monthly trend) | ✓ | ✓ | ✓ | ✓ |
| fn14 GST month: payable; adjustment carried forward; not-registered state | ✓ | ✓ | ✓ | ✓ |
| fn15 Exports: sections, accounting history with Generating / Ready / Downloaded / Failed | ✓ | ✓ | | ✓ |
| fn16 States: loading, error, forbidden (STAFF on GST), expenses feature off, grace read-only | ✓ | | | ✓ |

---

## 9. Decisions

| # | Decision | Recommended default |
|---|---|---|
| D1 | IA and routes | One Finance group: **Payments `/payments` · Cash drawer `/cash-drawer` · Expenses `/expenses` (Day · Month · Range · Approvals) · GST `/gst` · Exports `/exports`**. Tax settings stay in Settings. Old paths 308. **default — confirm** |
| D2 | When a refund counts in the payment summary | **On the day it's refunded** (cash basis, like the drawer and the GST credit note, Q34). Gross = sales taken in the period, Refunded = refunds made in the period, Net = gross − refunds, which can be negative on a quiet day. Alternative: reduce the original sale's day (today's behaviour). **default — confirm** |
| D3 | Accountant | **Read-only everywhere**: sees payments, drawer, expenses, GST and exports; downloads every export (payments, expenses, GST, accounting); never refunds, opens/closes the drawer, adds or approves expenses. Domain defaults trimmed to match (BE-FIN-17). Alternative: keep payments/expenses exports MGR+ only, as PRD 13 §2 says. **default — confirm** |
| D4 | A pending gateway refund | Blocks **every** refund on that payment, cash included, server and client (BE-FIN-09). |
| D5 | Drawers | One drawer per business, as built. Per-terminal drawers later. **default — confirm** |
| D6 | Variance note | Notes required when the difference is **≥ ₹100** (a domain constant per currency); smaller differences may close without one. Alternative: required for any non-zero difference. **default — confirm** |
| D7 | Blind close | **STAFF count blind**: they see the expected amount only on the confirm step after entering the count; managers and owners see it while counting. Alternative: everyone sees expected while counting (PRD FIN-FR-21 as written). **default — confirm** |
| D8 | Deleting and approving expenses | Owners delete **pending or rejected** only; approved and paid expenses can't be deleted (they're in the books). **Approval follows the author (amended 2026-10-09, user feedback: “I am the owner, I added an expense, it asks for approval… from who?”):** an expense added by a business owner, franchise owner or super admin is saved **approved** (approved by them, audited as auto-approved) and never enters the queue; a **manager's** expense is pending and waits for an **owner** (approved straight away when the business has no other active direct owner or manager); a **staff** expense is pending and waits for **any manager or owner**. Editing re-applies the rule for the editor: an owner's edit keeps it approved (or approves it), a manager's edit sends an approved expense back to pending for an owner. Nobody approves or rejects an expense they added or edited, and a manager can't decide on a manager's expense (`EXPENSE_APPROVER_REQUIRED`). Pending rows carry `pendingApprover` (`owner` / `manager_or_owner`), shown as “Waiting for an owner” / “Waiting for a manager or owner”. |
| D9 | Expense dates | A calendar date (the day on the receipt), not an instant: sent and compared as `YYYY-MM-DD` keys, so it never shifts with the timezone. |
| D10 | GST invoice date | The moment the order became fully paid (when its invoice number is assigned), not when it was opened (BE-FIN-20). FY from the business timezone. |
| D11 | E-invoice and e-way bill | Hidden at launch: generation is simulated and the e-way bill is a delivery/goods document. A stored status shows read-only on the order page. **default — confirm** |
| D12 | STAFF and payments | No Payments nav entry for STAFF; `/payments` renders their own-shift view (PRD 03 POS-FR-74), also reachable from the POS. |
| D13 | Charts | evilcharts-sv only, three kinds: method-mix stacked bar, category bar list, monthly trend bars. Pending is hatched. No pie, donut or gauge. |
| D14 | Period presets | Calendar periods ("This month" = 1st to today, weeks from Monday), labelled in words. The API's rolling `period` values are not offered. **default — confirm** |
| D15 | Phasing | A (payments + drawer), B (expenses), C (GST + exports), each API then stacked web. **default — confirm** |
| D16 | Exports home | One `/exports` page for the GST return, payments, expenses and accounting software, so accountants have one place and Settings stays owner/manager-only (settings-brief D6). |

### 9.1 Amendments to write into PRD 13
1. **§2, §3:** drop the VIEWER column; ACCOUNTANT read-only with exports (D3); STAFF payments only as own-shift (D12).
2. **§3 routes:** the IA in D1, with the legacy redirects.
3. **FIN-FR-02:** summary fields `grossAmount`, `refundedAmount`, `netAmount`, `pendingSelfReportAmount`, `settledCount`, per-method `{count, gross, refunds, net}`; refunds counted on their own day (D2).
4. **FIN-FR-14:** the server also refuses local refunds while a gateway refund is pending (D4).
5. **FIN-FR-21, -25:** blind count for STAFF (D7); note required at ≥ ₹100 (D6); `DRAWER_ALREADY_OPEN` / `DRAWER_NOT_OPEN` / `DRAWER_COUNT_MISMATCH` replace the bare 409/404.
6. **FIN-FR-20:** e-invoice / e-way bill generation hidden at launch (D11).
7. **FIN-FR-41:** delete only pending or rejected (D8).
8. **FIN-FR-48, -49:** taxable value is the post-discount value including service charge; invoices dated by `invoicedAt` (D10).
9. **§6:** the `BE-FIN-NN` rows replace `BE-new-FIN-01..06` (mapping in §7).

### 9.2 Blockers
- **BE-FIN-01..05** block phase A's web PR (the drawer page can't ship without a server expected amount, FIN-FR-21; payments can't ship to STAFF without the role gate).
- **BE-FIN-08** blocks the expenses headline figures in phase B.
- **BE-FIN-05 (tax), -06, -07** block phase C: the GST page must not show a taxable value the accountant would file wrongly.
