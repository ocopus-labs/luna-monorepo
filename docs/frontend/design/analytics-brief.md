# Analytics, reports and the business home: design brief

- **Status:** proposal, 2026-10-10. This is the build spec for the PRD 14 web UI (the business home at `/[business]/[slug]/dashboard`, analytics, reports and the report builder) and the API work it needs on `feat/analytics-api`. Nothing here is built yet.
  - Behaviour comes from [PRD 14](../prd/14-analytics-reports.md) (`ANL-FR-*`). Where they disagree, the PRD wins unless a decision in §12 says otherwise.
  - **This brief widens PRD 14 in two places** (user request, 2026-10-10): the business home becomes a real operating screen (live orders, kitchen backlog, drawer, approvals, stock, reservations), and the chart kit in `@ocopus/ui/charts` grows by four components shared by the home and analytics (§5.2). Places that need a PRD or API change are marked **[PRD]** or **[API]** and listed in §8 and §12.
- **Builds on:** [00-foundations.md](../prd/00-foundations.md) §4 (capability map), §6.1 (`Section` states), §7 (codes), §9 (realtime), §12 (money, time), §13 (design system), §15 (exports and URLs); [finance-brief.md](finance-brief.md) (`FigureStrip`, `PeriodStepper`, `client-core/finance/period.ts`, `parseFinanceRange`, the cash-basis payments summary D2, the GST return `buildGstReturn`, D10 invoice date); [inventory-brief.md](inventory-brief.md) (§2.4 "optional at every level", stock ledger `value`, `canSeeStockCost`, variance `netSales`); the customers brief on `feat/customers-api` (erased and merged customers, BE-CUS-37 "net spend from the Finance net-sales source").
- **Evidence:**
  - An audit of `apps/api/src/modules/{analytics,order,payment,tax,expense,inventory,account,customer,mcp}`, `src/lib/{payments,common}`, the Prisma models, `packages/domain/src/{roles,nav,feature-registry,orders,finance}.ts` and `apps/web` on `dev` @ `e8ec1e5`. Findings with `file:line` are in §8.
  - What exists in `apps/web` today: `/[business]/[slug]` 307s to `/dashboard` (`routes/(protected)/[business]/[slug]/+page.ts:5-7`); `/dashboard` is a holding page with the setup panel, a menu count and three hatched "No orders yet" placeholders (`dashboard/+page.svelte:91-167`); `/dashboard/reports/gst` 308s to `/gst`. No analytics, reports or builder routes. `@ocopus/ui/charts` has `BarChart`, `BarList`, `StackedBar` on the vendored EvilCharts SV bar chart.
  - The archived old app's home, analytics and reports pages ([doc](../current/pages/(protected)/[business]/[slug]/dashboard/page.md)): one `Promise.all` of nine calls, a `?period=` that some widgets ignore, deltas that are always today-vs-yesterday, server-local windows, gross revenue as "Revenue", `USD` as the default currency.
  - Design references R07–R12, R14, R16, R17 and the Refero screens in §1.
- **Rules that don't bend:**
  - per-business accent (`primary`) and semantic tokens only; chart series in `chart-1..8`; status in `success` / `warning` / `destructive` with the word beside the colour;
  - Solar icons via `<Icon>`, never Lucide;
  - **minimal cards.** Figures are inline strips with hairlines (`FigureStrip`), lists are divided rows, tables are tables. The home is one page surface in two columns, not a bento of boxes. Boxed: dialogs, sheets, the setup panel (the one accent panel, as built) and nothing else;
  - every figure is a **server** aggregate; no `reduce` over money or counts in `apps/web`, no client subtraction of one summary from another (FIN-FR-38);
  - every money figure has one definition from §3, is labelled with it ("Net sales", "Gross sales", "Money taken") and agrees to the paisa with the Finance page that shows the same thing;
  - every "today", day bucket, hour bucket and weekday is in `Restaurant.timezone` (default Asia/Kolkata); ranges are `[start, nextDayStart)`;
  - one currency per figure, the business currency; rows in another currency are excluded and counted, never added;
  - charts with evilcharts-sv only, wrapped in `@ocopus/ui/charts`, lazy-loaded; **no pies, donuts or gauges**; every chart has a table or text equivalent;
  - **Svelte Query:** one query per `Section`; never `$derived(a.isPending || b.isPending)` (the second query is never subscribed; inventory-brief rule);
  - light and dark on every screen; WCAG 2.2 AA; targets ≥ 44 px.

The home is where an owner looks first thing and a manager looks every twenty minutes. It should answer three questions without a click: how is today going, what needs me right now, and is anything about to go wrong. Analytics and reports answer the slower question: why.

---

## 1. Research

Refero screens opened and studied (images, not listings), 2026-10-10, plus the repo's design references.

| Source | Took | Left |
|---|---|---|
| Square home (`4cc615a1-bf98-45d0-80c8-be667af05a23`) | A day picker with "vs Prev Monday" as a sibling control: today compared with the **same weekday last week**, not yesterday; Net sales as the lead figure with Gross sales, Transactions, Average net sale and Returns as small divided figures; the setup progress line above the figures | Quick money actions (Go to balance, Send invoice) |
| Square sales trends (`0ae18060-f9dd-400b-b11e-fd98373e42f1`, `c93ed1c2-1118-40dc-8044-4ff783774e31`) | Hour-of-day bars for today with the comparison day as a pale ghost bar beside each; the comparison stated in the tooltip ("9 PM ₹5,998 · Nov 7 ₹474") and as a % chip | Dual axes; "Metrics 2 selected" multi-series |
| Square sales summary (`a2a79355-1a6c-4b6b-bd64-442e2584edb6`, `4bd79ea4-41de-4fdd-a904-28047f8b21cb`) | Gross sales → Returns → Discounts → Net sales → Tax → Total collected as plain divided rows (the reports summary order); Export top right | Three charts per page |
| Gumroad analytics (`23cbaf08-0e72-4037-accf-38812221927e`) | Range + granularity (Daily) as the only filters; three inline figures over one full-width bar chart; tooltip that restates the date in words | Views/conversion (no traffic data) |
| Lemon Squeezy home (`16d1663f-…`, `3ab9bb48-…`) | An honest zero state: the chart frame drawn flat with the activation task beside it, not sample data | Card grid of metrics |
| R08 POS dashboard | The set of things a counter manager wants on one screen: sales figures, orders over the day, top sellers, payment mix, low-stock list, staff on duty | KPI cards, hatched bar confetti, "Total products 128" |
| R09 sales dashboard / R10 analytics | Channel split; "View details" drill-in under a figure; one highlighted bar in a series | Cards, world map |
| R11 bento + ask | A one-line "Ask about your business" prompt (PRD 15 hand-off) | The bento |
| R12 team status | "On duty now" as a short list of names with since-times | The clock-in timer (that's the Team domain) |
| R14 quick start | Checklist "n of m" above an empty dashboard | Locking the dashboard behind it |
| R16 hatched bars | Hatched = pending/secondary (pending refunds, the comparison period's ghost) | Gauges, the card row |
| R17 dense table | Inline row expansion for the report tables (item → its options) | — |

Indian POS norms (Petpooja, Posist, Zoho Books dashboards, published help pages): owners read "Net sales" as **bill value including GST and service charge, after returns**; accountants read "taxable value". Both appear, labelled, and the report puts them in the GST order (gross → returns → net → of which tax).

### 1.1 What we draw from it
1. **Today, then what needs me, then the shape of the day.** Home column 1: the figure strip and the hour chart. Column 2: a live "Now" list (open orders, kitchen backlog, tables, drawer, approvals, stock, next booking). Below: top items, recent orders.
2. **Compare with the same weekday.** "Today vs last Friday" for the day view (Square); "vs previous 7 days" for ranges. Never "vs last period" over a today-vs-yesterday number (ANL-FR-13).
3. **The ghost is the comparison.** Comparison series draw hatched or at 35 % opacity in the same tone, never a second colour.
4. **One figure, then its parts** (finance-brief §1.1), reusing `FigureStrip`.
5. **Drill-ins carry the range.** Every figure that has a page behind it links there with the same `from/to`.
6. **Empty is honest.** No zero tiles before the first order (the current holding page already does this); the frame draws flat with one next action.

### 1.2 What we're avoiding
- KPI-card grids, donuts, gauges, sparkline confetti on every figure, "Total products".
- A second revenue number that disagrees with Payments or GST.
- Widgets that look live but are a 5-minute server cache.
- Showing a STAFF member the day's takings.

---

## 2. Scope

### 2.1 Information architecture
| Nav entry | Route | Sub-routes / state | Depends on (capability route) | Who |
|---|---|---|---|---|
| Home | `/dashboard` (the tenant root 307s here, as built) | `?range=today` (default) `|yesterday|7d|30d|month|custom&from&to`; the live column ignores the range | **[API]** `GET …/home` (new, member-readable; BE-ANA-07) | every member |
| Analytics | `/dashboard/analytics` | same `?range`; `?compare=prev|week` | `GET …/analytics/sales` (MGR+ after BE-ANA-02) | OWN, FO, MGR, SA |
| Reports | `/dashboard/reports` | `?range`; sections; quick exports; saved reports; accounting export history | `GET …/analytics/report` | OWN, FO, MGR, SA; ACCOUNTANT gets the reports hub variant (ANL-FR-37) |
| Report builder | `/dashboard/reports/builder` | `?saved=:id` | `GET …/analytics/reports/dimensions` | OWN, FO, MGR, SA |

- Paths stay as `feature-registry.ts:183` (`/dashboard/analytics`, `/dashboard/reports`) and `nav.ts:282-297` declare them, so nothing in the registry or old links moves (**D1**). The Home nav entry is re-pointed from `analytics/dashboard` (`nav.ts:88`) to the new `home` route (BE-ANA-07).
- The ACCOUNTANT "Reports" entry (bottom nav already lists `reports`, `nav.ts:334`) opens a hub that shows Sales summary (read), GST (→ `/gst`) and Exports (→ `/exports`) only; it hides analytics, builder and quick exports they can't run.

### 2.2 In
- **Home (phase A):** range-aware figure strip (net sales, orders, average bill, money taken), hour-of-day chart with the comparison ghost, the live "Now" column, top items, recent orders, first-day state with the setup checklist (ANL-FR-42), the assistant prompt (ANL-FR-43), `?feature_disabled` notice (ANL-FR-18), per-role and per-feature variants, live refresh, mobile layout.
- **Analytics (phase B):** sales strip with previous-period deltas, daily trend with the comparison ghost, sales by source, payment mix (Finance's summary), top items and categories, weekday × hour heatmap, cancellation and void rates, staff performance, expenses and profit (when `expenses` is on), food cost (when `inventory` is on and costing exists), KPI drill-ins.
- **Reports (phase C):** sales summary (gross → refunds → net, tax, discounts, service charge), daily table, items, categories, payment methods (8 buckets), staff, quick exports (server CSV), saved reports list, accounting-export history, accountant hub.
- **Report builder (phase C):** dimensions and metrics from the API, filters, run, save, delete, CSV of the shown result.
- The shared reporting definitions and endpoints in the API (§3, §7), the role fixes, the rollup table (§9).

### 2.3 Out, and why
| Out | Why |
|---|---|
| Service-vertical metrics (appointments, utilisation, commissions) | Restaurant-only launch (PRD 14 §3); labels stay type-keyed (§2.5). |
| Forecast and demand prediction | Built on gross, server-local, sparse snapshots (BE-ANA-12). Hidden until the rollup has 8 weeks of history for the business (**D11**). |
| Account-level cross-business rollup page | Account PRD; but its API leaks revenue (BE-ANA-02) and is fixed here. |
| Franchise analytics, platform analytics | PRD 17, PRD 18. |
| Scheduled / emailed reports, server PDF | PRD 14 non-goals. |
| Editing a saved report | No update route (GAPS §5); delete and save again. |
| Customer-level analytics (top customers, RFM) | Customers domain (BE-CUS-37/40); analytics shows counts only (new vs returning), never identities. |
| Delivery metrics (delivery time, rider) | Delivery is deferred. `orderSource = delivery` still appears as a source when present. |
| Multi-currency totals / FX | No rate provider; per-currency only (currency-and-time skill). |

### 2.4 Optional at every level (matches inventory-brief §2.4)
Analytics itself is core and always on (Q35, BE-ANA-18). Everything it **shows** follows the features the business has on. A feature that is off renders **no widget, no placeholder, no request** (ANL-FR-07); its data is never deleted and reappears when the feature is turned back on.

| Widget / figure | Shown when | When off |
|---|---|---|
| Net sales, orders, average bill, top items, hour chart, recent orders, open orders | always (`pos`/`orders` are core for every launch type) | — |
| Money taken, payment mix | always for revenue roles | — |
| Kitchen backlog ("In the kitchen 7 · oldest 18 min") | `kds` on | Open orders line shows the count without kitchen state |
| Tables occupied / total, next reservation, waitlist count | `tables` / `reservations` on | line absent |
| Drawer status | a drawer session has ever been opened (`cash-drawer/current` returns a session or a last close) | line absent (shops that never use the drawer) |
| Pending expense approvals, Expenses and Profit figures | `expenses` on | absent; Profit becomes absent, never "profit = sales" |
| Low stock, food cost %, COGS, wastage | `inventory` on (food cost also needs costed recipes; "Deduct stock from sales" on) | absent; no cost figure, no "₹0 COGS" |
| On duty now | `team` on, MGR+ | absent |
| Sales by source | the business had ≥ 2 sources in the range (POS only → nothing to split) | absent, with no "100 % POS" bar |
| Loyalty points issued/redeemed | `loyalty` on (Customers B) | absent |
| Assistant prompt | `ai-assistant` on and `AGENT_ROLES` | absent |
| Heatmap | ≥ 14 days of orders | the hour chart only, with "Needs two weeks of orders" |

Turning a feature on mid-range: figures for that feature start from its first data, and the widget says "since 3 Oct" when the range starts earlier.

### 2.5 Business types
The launch types (restaurant, cafe, bar, food truck) all use the orders vocabulary: "Orders", "Items", "Bills", "Kitchen". Labels come from `getResourceLabel()` (`packages/domain/src/resource-labels.ts:38-67`), so a later salon build swaps "Orders" → "Appointments", "Top items" → "Top services", "In the kitchen" → "In service", "Tables" → "Chairs", without touching the figures (they are vertical-neutral). The home's "Now" lines are registered per feature, so a gym's "Check-ins today" is one more registry entry, not a fork. Out of scope at launch: utilisation, no-show rate, rebooking.

---

## 3. Metric dictionary

**Common rules for every money figure.** Business currency only (`Restaurant.currency`); rows with another `currency` are excluded and reported as `excluded: {count, currencies}` so the UI can say "3 orders in USD are not included". Ranges come from `parseFinanceRange(from, to, Restaurant.timezone)` (`src/lib/common/utils/finance-range.util.ts:56-79`): `YYYY-MM-DD` keys, inclusive, ≤ 366 days, `[start, nextDayStart)`. Day = midnight to midnight in the business timezone (**D5**). Deleted orders (`deleted_at`) and deleted payments never count. Decimal maths in SQL, rounded to the paisa once at the end. Every figure carries `asOf`.

**The invoice and the credit note are the units.** An *invoice* is an order whose `invoicedAt` (D10, set when the order became fully paid) falls in the range, or, for an unstamped legacy row, a settled order (`INVOICED_PAYMENT_STATUSES`) created in the range: exactly `invoiceWindowWhere` (`tax/utils/return-data.ts:39-58`). A *credit note* is a **completed** refund whose `refundedAt` falls in the range, valued at `COALESCE(credit_note_amount, amount)` (`lib/payments/revenue.util.ts:32-40`). Refunds reduce the period they were made in (Q34). Pending and failed refunds never reduce sales.

| # | Metric (label) | Definition | Timestamp | Refunds | Who sees it | Must equal |
|---|---|---|---|---|---|---|
| M1 | **Net sales** (headline "Sales") | Σ invoice value (`pricing.total`: items − discount + service charge + tax) of invoices − Σ credit-note value | `invoicedAt`; refunds `refundedAt` | deducted in their own period; can make a day negative | revenue roles | GST page `invoices.invoiceValue − creditNotes.value` for the same month (parity spec) |
| M2 | Gross sales | Σ invoice value of invoices | `invoicedAt` | none | revenue roles | GST `invoices.invoiceValue` |
| M3 | Refunds | Σ credit-note value | `refundedAt` | — | revenue roles | GST `creditNotes.value` |
| M4 | Net sales excl. tax ("Taxable value") | Σ taxable value of invoices − Σ taxable value of credit notes (`orderTaxableValue`, BE-FIN-06) | as M1 | as M1 | revenue roles | GST `net.taxableValue` |
| M5 | Tax | Σ tax on invoices − Σ tax on credit notes | as M1 | as M1 | revenue roles | GST `netTaxLiability` |
| M6 | Discounts | Σ `pricing.discountAmount` on invoices (not reversed by refunds; labelled "on bills in this period") | `invoicedAt` | not reversed | revenue roles | — |
| M7 | Service charge | Σ `pricing.serviceCharge` on invoices | `invoicedAt` | not reversed | revenue roles | — |
| M8 | Bills | count of invoices | `invoicedAt` | a refunded bill still counts | revenue roles | GST `invoices.invoiceCount` |
| M9 | **Average bill** | M2 ÷ M8 (gross ÷ bills, so a refund of last week's bill doesn't shrink today's average) (**D3**) | — | none | revenue roles | — |
| M10 | **Orders** (operational) | orders created in range, not cancelled, not deleted; split by status (open / completed) | `createdAt` | — | every member | `orders/stats.totalOrders − cancelledOrders` |
| M11 | Cancelled orders, cancellation rate | cancelled orders created in range; rate = cancelled ÷ (all created in range) | `createdAt` | — | MGR+ | `orders/history?status=cancelled` total |
| M12 | Voided items | count and gross value of lines with `status = cancelled` on orders created in range | `createdAt` | — | MGR+ (count), revenue roles (value) | — |
| M13 | **Money taken** | Finance payments summary `netAmount`: settled payments taken in range − completed refunds made in range (cash basis, Finance D2) | payment `createdAt`; refund `refundedAt` | deducted on refund day | revenue roles | `/payments` strip, same range (it *is* that endpoint) |
| M14 | Payment mix | Finance summary `byMethod {count, gross, refunds, net}`, all 8 method buckets, `other` always listed | as M13 | per method | revenue roles | `/payments` method mix |
| M15 | Pending | pending self-reports (amount, count) and pending gateway refunds (a state: all still pending now) | — | not deducted | revenue roles | `/payments` |
| M16 | **Item sales** (top items) | per `menuItemId` (name = the latest line name): quantity = Σ line `quantity`, value = Σ line `totalPrice` (before order-level discount, excl. tax), over **non-cancelled** lines of invoices in range | `invoicedAt` | not attributed to items (refunds are order-level); labelled "before discounts and refunds" | quantity: every member; value: revenue roles | Σ item sales + order-level adjustments = M4 + discounts (reconciliation line in Reports) |
| M17 | Category sales | M16 grouped by the line's `categoryId` (stamped), name from the current category; removed category → "Removed category" | as M16 | as M16 | as M16 | Σ categories = Σ items |
| M18 | **Sales by source** | M1 split by `orderSource` (pos, qr, online, delivery; labels from `packages/domain`); a credit note follows its order's source | as M1 | as M1 | revenue roles | Σ sources = M1 exactly |
| M19 | Hour-of-day, weekday × hour | **orders placed** (count, and gross value of those orders) bucketed by `createdAt` hour/weekday in the business timezone; cancelled and deleted excluded. A "when are we busy" view: labelled "by time ordered", not reconciled to M1 (**D6**) | `createdAt` | none | count: every member; value: revenue roles | Σ hours count = M10 |
| M20 | Staff performance | per `Order.staffId` (the order taker): bills (M8), gross (M2), net (credit notes follow the order's staff), average bill; name from the current user record; a removed member is "Removed staff" | as M1 | as M1 | MGR+ | Σ staff + "No staff" row = M1 |
| M21 | Expenses | Finance expenses summary, **approved + paid** (Q31; ANL-FR-41), by `expenseDate` (a calendar date key, Finance D9) | `expenseDate` | — | OWN, FO, MGR | `/expenses/range` approved + paid |
| M22 | Profit | M4 − M21 − M23 (when inventory costing is on), labelled "Profit before stock cost" without M23 (**D7**) | — | as M1 | OWN, FO, MGR | — (server-computed only, BE-DR-15) |
| M23 | Cost of sales (COGS) | Σ stock-ledger `value` of `sale` − `sale_reversal` movements (weighted average cost, inventory-brief D10) | `performedAt` | restock on refund is a `return_restock` movement, not reversed here | `canSeeStockCost` roles | inventory movements value for the same range |
| M24 | Food cost % | M23 ÷ M4 × 100, one decimal | — | — | `canSeeStockCost` roles | inventory variance uses the same M4 (BE-ANA-01 moves `variance.service.ts:348` onto it) |
| M25 | Wastage | Σ `value` of `waste` movements | `performedAt` | — | `canSeeStockCost` roles | `/inventory/wastage` |
| M26 | Customers (new / returning) | distinct `customerId` on invoices in range; "new" = first invoice ever for that id in range; merged duplicates count as the survivor; **erased customers count, never named**; walk-ins (no id) counted as "Walk-in bills" | `invoicedAt` | — | MGR+ (counts only; no names) | — |
| M27 | Live: open orders, in the kitchen, oldest ticket | orders with `status = active`, not deleted; kitchen = lines `pending`/`preparing`; oldest = min line `createdAt` among those | now | — | every member | `/orders` active count, KDS |
| M28 | Live: tables | `tables/stats` occupied / total, occupied seats | now | — | every member (`tables`) | floor plan |
| M29 | Live: drawer | `cash-drawer/current`: open since, by, expected amount (amount for revenue roles only) | now | — | every member (status), revenue roles (amount) | `/cash-drawer` |
| M30 | Live: approvals, low stock, next reservation, on duty | server totals: `expenses/pending` `total`; `inventory/low-stock` length (and first 5); first holding reservation at or after now today; `team/shifts/active` length | now | — | per the widget's role (§4) | the owning page's count |

**Comparisons.** Today: vs **the same weekday last week, up to the same time of day** ("vs last Fri by 14:05"), so a half-done day isn't compared with a whole one (**D4**). Any other range: vs the previous range of the same length immediately before it ("vs previous 7 days"). Deltas are computed on the server (`previous`, `change`, `changePct`; `changePct = null` when the base is 0, shown as "new"), stated in words with an arrow, never colour alone.

**What "revenue" never means.** "Revenue − tax" (the old `netRevenue`, `analytics.service.ts:200`), pending payments, unpaid open orders, or the payment summary's cash figure under a sales label.

---

## 4. Role × capability (VIEWER removed)

✓ allowed · — not shown, no request · **bold** = differs from the code today (fix in the cited BE-ANA row). "Revenue roles" = `canSeeRevenue` (`packages/domain/src/roles.ts:443-449`): MANAGER and above, and ACCOUNTANT.

| Capability | Endpoint | SA | FO | OWN | MGR | STAFF | ACCT | Feature |
|---|---|---|---|---|---|---|---|---|
| Home: operational (orders, open orders, kitchen, tables, drawer status, next booking, recent orders without amounts, top items by quantity) | **`GET …/home`** (new) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | per line, §2.4 |
| Home: money (net sales, average bill, money taken, hour values, recent order amounts, top item values, drawer expected) | `GET …/analytics/overview` (new; replaces `analytics/dashboard`) | ✓ | ✓ | ✓ | ✓ | **— (today ✓, BE-ANA-02)** | ✓ | — |
| Home: approvals line | `GET …/expenses/pending` (`total`) | ✓ | ✓ | ✓ | ✓ | — | — | `expenses` |
| Home: low stock (names, qty; no cost) | `GET …/inventory/low-stock` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | `inventory` |
| Home: on duty now | `GET …/team/shifts/active` (`team.controller.ts:358-365`) | ✓ | ✓ | ✓ | ✓ | — | — | `team` |
| Home: expenses / profit figures | `analytics/overview` (server profit) | ✓ | ✓ | ✓ | ✓ | — | **—** | `expenses` |
| Analytics page (all widgets) | `GET …/analytics/{sales,trend,breakdown,heatmap}` | ✓ | ✓ | ✓ | ✓ | **— (today `sales` has no roles, so STAFF see the nav entry)** | — | `analytics` (core) |
| Food cost, COGS, wastage | `analytics/sales` cost block | ✓ | ✓ | ✓ | ✓ | — | — | `inventory` |
| Reports page, sales summary | `GET …/analytics/report` | ✓ | ✓ | ✓ | ✓ | — | **✓ summary only (D9)** | `analytics` |
| Report builder, saved reports | `…/analytics/reports/*` | **✓ (today —)** | ✓ | ✓ | ✓ | — | — | `analytics` |
| Sales export (orders CSV) | `GET …/orders/export` | ✓ | ✓ | ✓ | ✓ | — | **✓ (D9)** | — |
| GST, payments, expenses, accounting exports | Finance (`/exports`) | as finance-brief §3 | | | | | ✓ | — |
| Customer list export | `customers/export` (`CUSTOMER_PII_ROLES`) | per Customers brief | | | | — | — | `customers` |
| Daily snapshot view/generate | `analytics/daily/*` | retired (BE-ANA-10) | | | | | | |

Notes:
- STAFF never receive a money value from any endpoint this domain calls. The `orders/stats`, `orders/analytics/top-items` and `peak-hours` strip revenue for STAFF today (`order.controller.ts:235-240, 262-263, 279-280`); the `analytics/*` routes don't (BE-ANA-02).
- ACCOUNTANT is read-only: money figures yes, operational actions (open drawer, new order) no, analytics page and builder no (PRD 14 §2). They see the home's money strip and the reports hub.
- FRANCHISE_OWNER sees exactly what OWN sees for an outlet they are a member of; the cross-outlet view is §6.5.

---

## 5. Workspace frame and chart kit

### 5.1 Frame
- **1280 × 800:** app rail + page plane (`max-w-7xl` on the home, `max-w-6xl` elsewhere). Page header (R01): title + one lead line left ("Fri, 10 Oct · Bandra outlet"); right: `PeriodStepper` (reuse, Finance D14 presets plus "Last 7 days" and "Last 30 days" rolling, labelled as such), Export (reports), one primary action (home: "New order" for roles that can; analytics: none).
- **Home grid at ≥ 1024:** two columns, `minmax(0,1fr) 22rem`, no boxes. Left: figure strip → hour chart → top items | categories (two lists side by side ≥ 1280) → recent orders. Right ("Now", sticky under the header): divided rows, each `icon · label · value · link`. A hairline separates the columns; nothing is a card.
- **768:** one column; "Now" moves above the hour chart as a two-column definition list.
- **375 × 812:** title + range on one line; figure strip as the lead figure + 2 × 2 small figures (`FigureStrip` already does this); "Now" as a stacked list (not a scrolling chip row), the four most urgent lines first (kitchen, drawer, approvals, low stock), "Show all" for the rest; hour chart full width with 6 tick labels; lists show 5 rows + "View all"; the "New order" action in the bottom nav's centre slot (built), not a floating button.
- **"As of":** every money section shows "as of 14:05" from the server `asOf`; live rows show "Updated 14:05" and a `ConnectionIndicator` (built) when the socket is down.

### 5.2 Chart kit (user request: shared by home and analytics)
Today `@ocopus/ui/charts` exports `BarChart`, `BarList`, `StackedBar` (`packages/ui/src/charts/index.ts:7-10`), all on the vendored EvilCharts SV **bar** chart; `evilcharts/ui/layerchart-chart/curves.ts` already pulls `d3-shape` curves, and LayerChart (`layerchart ^2.6.0`) is a dependency. Add four, each with a story, unit test, axe test and a visually hidden table (the `BarChart` pattern), all fed preformatted server values:

| Component | What | Built on | Used by |
|---|---|---|---|
| `TrendChart` | Daily (or hourly) series as an area/line with an optional **comparison ghost** (same tone, hatched fill or 35 % stroke), crosshair tooltip stating both values and the delta in words, `pending` tail (today, still open) drawn dashed | Vendor EvilCharts SV's LayerChart area/line chart from the same upstream as the bar chart (keep `UPSTREAM-NOTICE.md`); if the pinned upstream lacks it, compose LayerChart `Area`/`Spline` with `curves.ts` in the same file layout | home hour chart (line mode), analytics trend, reports daily |
| `ComparisonBars` | Category bars with a ghost bar beside each (today vs last Fri per hour; this week vs last per weekday); highlight one bar (R10) | extend `BarChart` with `series[].ghost` (grouped, not stacked) | home hour chart (bar mode, default ≤ 24 buckets), analytics weekday bars |
| `Heatmap` | Weekday × hour grid, sequential single tone (`chart-1` at 8 opacity steps, plus an explicit "no orders" muted cell), labelled axes, keyboard-navigable cells (arrow keys) with the value read out; legend as a 5-step scale with numbers | plain SVG/CSS grid in `packages/ui` (no LayerChart needed), same tones and hidden table | analytics |
| `Sparkline` | 7-to-30-point micro bar series under a figure, no axes, last bar highlighted, `aria-hidden` (the figure beside it carries the meaning) | `BarChart` internals at 32 px height | the figure strip's lead figure only (one sparkline per strip, not per figure) |

Plus two non-chart primitives: `DeltaText` ("▲ 12 % vs last Fri", word + arrow + `success`/`destructive`/`muted`; "new" when the base is 0) and `LiveList` (the "Now" rows: icon, label, value, optional status word, link; skeleton per row; uses `ActivityList` spacing). `FigureStrip` gains an optional `delta` and `spark` slot rather than a new strip.

Chart rules (dataviz): one series colour per chart plus its ghost; categorical charts use `chart-1..n` in server order; ≤ 8 categories, the rest "Other"; y-axis ticks through `formatMoney` compact (`₹1.2L`); no 3D, no dual axes; reduced-motion → no grow-in; colour-blind-safe (the palette in `styles.css` is already checked); every chart has "Show as table" (a `SegmentedControl` Chart · Table) on analytics and reports.

---

## 6. Screens

States key (00 §6.1, per `Section`): **L** skeleton mirroring the layout · **E** error + Retry, that section only · **F** forbidden · **X** feature disabled · **0** empty (after a successful load) · **D** data · **S** stale ("as of", offline banner).

### 6.1 Home (`/dashboard`) — phase A

**an01 · Owner/manager, a trading day (1280).**
- Header (no greeting): title is the business name, lead "Fri, 10 Oct · open since 09:02" (first order time; hours from settings when set). Right: range stepper (default Today), **New order** (POS route, roles that can).
- Figure strip from `GET …/analytics/overview?from&to`: **Net sales ₹48,250.00** (lead, 40 px, sparkline of the last 14 days, "▲ 12 % vs last Fri by 14:05") · Orders 132 ("18 open") · Average bill ₹365.53 · Money taken ₹46,900.00 (link → `/payments` with the range; hint "₹600 awaiting confirmation" when M15 > 0, hatched marker). Tooltip on Net sales: "Bills settled today minus refunds made today, incl. GST and service charge."
- Hour chart (`ComparisonBars`, M19): orders by hour, ghost = same weekday last week; toggle Orders · Sales (value, revenue roles); the current hour drawn as pending (dashed outline); 0–23 compressed to the business's trading hours (first to last hour with orders in the last 28 days, padded by 1).
- "Now" column (`GET …/home`, live): In the kitchen 7 · oldest 18 min (warning word at ≥ 20 min, the KDS SLA from settings) → `/kitchen-display`; Open orders 11 → `/orders`; Tables 9 of 14 occupied → `/tables`; Drawer open since 09:02 · expected ₹7,820 → `/cash-drawer` ("Drawer closed" in words when closed, with "Open drawer" link for roles that can); Approvals 3 waiting → `/expenses/approvals`; Low stock 8 items → `/inventory?status=low` (first 3 names inline: "Paneer 0.4 kg, Milk 2 L, Cups 40"); Next booking 19:30 · 4 guests · T6 → `/tables/reservations`; On duty 6 → `/team`. Each row hides per §2.4/§4.
- Top items (M16, by quantity; value column for revenue roles) and Categories (M17) as two `BarList`s, 5 rows, "View all" → analytics with the range.
- Recent orders: last 10 (number, type, source, status word, time; amount for revenue roles), live; row → `/orders/:id`.
- Assistant prompt (ANL-FR-43) as one quiet line under the header when on.

**an02 · STAFF.** Same frame; strip shows **Orders 132 · Open 11 · In the kitchen 7** (no money anywhere, including drawer expected and recent-order amounts); hour chart in Orders mode only, no toggle; top items by quantity; "Now" without approvals, on-duty and drawer amount. One request to `home`, none to `analytics/*` or `payments/*` (ANL-FR-38).

**an03 · ACCOUNTANT.** Money strip as an01; no New order; "Now" shows drawer status and amount, approvals count (read), no kitchen/tables; a "Reports" line linking to GST and Exports.

**an04 · First day.** Until the first order exists (`home.firstOrderAt = null`): the setup panel (built, `dashboard/+page.svelte:93-133`) driven by data per ANL-FR-42 (menu items, tax, payments, hours, tables when on, team when on; each "Couldn't check" + retry on its own failure), then one empty frame: "Your first order will show up here" + **Take an order** / **Share your QR menu** (when `qr-ordering` on). No figure strip, no charts, no money requests. After the first order the checklist stays above the strip until done, then disappears.

**an05 · Minimal business** (pos + orders only, no tables/kds/inventory/expenses/team): strip + hour chart + top items + recent orders; "Now" collapses to Open orders and Drawer; nothing says "turn on X".

**an06 · Mobile 375.** §5.1; screenshot with the "Now" list first-four, strip 2 × 2, hour chart 6 ticks, top items 5.

**an07 · States.** Strip L/E independent of "Now"; an overview 500 keeps "Now" and recent orders; socket down → "Updated 14:05 · reconnecting" and 30 s polling; range Yesterday → "Now" column hidden (live data only belongs to today) and the strip says "Yesterday, 9 Oct"; `?feature_disabled=expenses` notice (ANL-FR-18).

**an08 · Multi-outlet strip (phase C, FO or an owner with ≥ 2 outlets).** Under the header: "Your other outlets today" — one divided row per outlet the caller is a **revenue-role** member of: name, net sales (its currency), orders, status (open/closed), link to switch. Per-outlet timezone and currency; no grand total unless `soleCurrency()` (currency-and-time skill). Source: the fixed account rollup (BE-ANA-02 part b), not N business calls.

### 6.2 Analytics (`/dashboard/analytics`) — phase B
**an09 · Overview.** Header: range stepper, compare control ("vs previous period" · "vs same period last week" for ≤ 7 days), Export report → reports with the same range. Strip: Net sales · Bills · Average bill · Refunds · Cancellation rate, each with `DeltaText` and "View details" (ANL-FR-47: Net sales → reports; Bills → `/orders/history?from&to&status=completed`; Cancellation → same with `status=cancelled`; Average bill no link).
**an10 · Trend and sources.** `TrendChart` daily net sales with ghost; below it Sales by source (`BarList`, M18; sums to the strip) and Payment mix (`StackedBar` + list, from Finance's summary, M14).
**an11 · Items and time.** Top items (10) and categories with a quantity · value toggle; `Heatmap` weekday × hour (orders placed; value toggle for revenue roles); voided items count and value.
**an12 · People and costs.** Staff performance table (M20; sortable by server, removed staff labelled); Expenses (M21), Profit (M22) and, with inventory costing, COGS, Food cost %, Wastage (M23–M25) as a second figure strip with links to `/expenses/range` and `/inventory/variance`. Hidden per §2.4.
States: each widget its own Section; X for a disabled feature means the widget is **absent** (not an X state), except a forced `FEATURE_DISABLED` on the page (defensive, analytics is core) → page X state.

### 6.3 Reports (`/dashboard/reports`) — phase C
**an13 · Hub.** Header: range stepper, "Ask the assistant" (ANL-FR-50). Sections: **Sales summary** as divided rows in the GST order — Gross sales · Refunds · Net sales · of which tax · Taxable value · Discounts · Service charge · Bills · Average bill — plus "3 orders in USD not included" when `excluded` > 0, and a reconciliation line "Item sales ₹51,400 − discounts ₹2,150 + service charge ₹1,200 + tax ₹2,310 − refunds ₹1,200 = net sales ₹51,560" (all server values); **Daily** table (date, bills, gross, refunds, net; `TrendChart` above, table toggle); **Items** and **Categories** tables (R17 inline expand for options when present); **Payment methods** (8 buckets); **Staff**.
**an14 · Quick exports.** Divided rows, each with its range and format: Sales (orders CSV), GST return (→ `/exports`), Payments, Expenses (`expenses` on), Inventory snapshot ("Current stock, not period-based"), Team roster ("Team roster", never "performance"), Customers (PII roles, confirm naming PII). Hidden per role/feature (ANL-FR-29).
**an15 · Saved reports and export history.** Saved reports table (name, creator, shared, created; Run, Delete for the creator only, ANL-FR-48); "Accounting exports" table (from Finance, ANL-FR-49).
**an16 · Accountant hub.** Sales summary (an13 first section only) + GST + Exports links; nothing else.

### 6.4 Report builder (`/dashboard/reports/builder`) — phase C
**an17 · Builder.** Left: dimensions (≤ 2), metrics (from the API with labels per §3: "Net sales", "Gross sales", "Bills", "Average bill", "Item quantity", "Item sales", "Discounts", "Tax"), filters (range, staff picker, category picker, payment method, order source, status). Right: result table with `format`-driven cells, TOTAL row of additive metrics only, truncation notice from the server ("Showing 1,000 of 4,210 rows; totals cover all rows"), Export CSV of the shown result, Save (name ≤ 100, shared switch).
**an18 · Builder states.** Load error of dimensions → retry; empty result "No rows for this query"; 400 range inline; G read-only → Save/Delete disabled.

### 6.5 Shared
**an19 · Range picker.** Presets + custom (two dates, `from ≤ to`, ≤ 366 days inclusive: "Maximum range is 366 days"), keyboard-operable, business-timezone today.
**an20 · Forbidden / feature-disabled / plan states** for analytics, reports, builder (00 §7).

---

## 7. API proposal

### 7.1 One reporting library
`src/lib/reporting/` (shared utility, no `@Injectable`):
- `salesFigures(prisma, restaurantId, range, currency)` → M1–M9, M18 split optional, as one SQL statement: an `invoices` CTE (the `invoiceWindowWhere` predicate in SQL, `deleted_at IS NULL`, `currency = $c`) and a `credit_notes` CTE (completed refunds by `refunded_at`, joined to their payment and order for source/staff, same currency), aggregated with `numeric` and rounded once. A **parity spec** asserts it equals `buildGstReturn` (`tax/utils/gst-return.ts:201`) for a seeded month (invoice value, taxable value, tax, credit notes), and equals `getPaymentSummary` nowhere (different basis, by design; documented in the spec).
- `salesByDay(…)`, `salesByHour(…)`, `itemSales(…)`, `staffSales(…)`, `placedOrdersByHour(…)` with buckets as `to_char(ts AT TIME ZONE 'UTC' AT TIME ZONE $tz, …)` (the pattern already right in `account.service.ts:347` and `analytics.service.ts:316`).
- `compareRange(range, mode)` → the previous window (same length, or same weekday last week up to the same wall-clock time).
- Every existing caller moves onto it: `orders/stats` revenue fields, `revenue-trends`, `inventory/variance` `netSales` (`variance.service.ts:348`), the account rollup, and (Customers A, BE-CUS-37) customer net spend. `sumNetRevenue`/`netRevenueByDay` (`lib/payments/revenue.util.ts:79-152`) are deleted once no caller remains.

### 7.2 Endpoints
All under `/api/v1/business/:businessId`, `from`/`to` through `parseFinanceRange`, typed `@ApiOkResponse` DTOs, `asOf` on every response, `excluded` where money is summed.

| Route | Roles | Returns | Replaces |
|---|---|---|---|
| `GET home` | every member | operational block (M10 for today, M27–M30 per enabled feature, `firstOrderAt`, recent orders without amounts, top items by quantity) | `analytics/dashboard` for the nav and STAFF |
| `GET analytics/overview?from&to` | revenue roles | strip (M1, M8, M9, M13, M15 with `compare`), hour series (M19 with ghost), top items/categories with values, recent order amounts, drawer expected, expenses/profit (OWN/FO/MGR, `expenses` on) | `analytics/dashboard`, the home's use of `orders/stats` + `payments/summary` |
| `GET analytics/sales?from&to&compare` | MGR+ | M1–M12, M18, M20, M22–M26 blocks, each nullable when its feature is off | `analytics/sales`, `analytics/staff` |
| `GET analytics/trend?from&to&compare&grain=day|week` | MGR+ | daily (or weekly > 92 days) M1/M2/M3/M8 + ghost | `orders/analytics/revenue-trends`, `analytics/report.dailyTrend` |
| `GET analytics/breakdown?by=item|category|source|staff|method&from&to&limit` | MGR+ | ranked rows + `total` + `other` | `analytics/top-items`, `analytics/payments`, `orders/analytics/top-items` (kept for STAFF quantity only) |
| `GET analytics/heatmap?from&to` | MGR+ (value), every member never | 7 × 24 cells (M19) | BE-new-ANL-04 |
| `GET analytics/report?from&to` | MGR+, ACCT (summary block only) | an13's sections in one call | `analytics/report` |
| `POST analytics/reports/query`, saved CRUD | SA, FO, OWN, MGR | as today, parameterised (BE-ANA-08) | — |
| `GET orders/export?from&to` | MGR+, ACCT | streamed CSV (BE-ANA-17) | — |

Retired: `analytics/hourly`, `analytics/daily/:date`, `POST analytics/daily/generate`, `analytics/payments`, `analytics/predictions/*` (hidden, D11). They 410 `ENDPOINT_RETIRED` for one release so an old client fails loudly. `orders/analytics/peak-hours` stays for the POS until it moves to `breakdown`.

### 7.3 Data model (migrations `20261018100000_analytics_indexes` in A and `…_analytics_rollup` in C; hand-authored, never `migrate dev`/`reset`)
- `sales_daily` (new): `restaurant_id`, `business_day date`, `currency`, `order_source`, `invoice_count int`, `invoice_value`, `taxable_value`, `tax`, `discount`, `service_charge`, `credit_note_count`, `credit_note_value`, `credit_note_taxable`, `credit_note_tax` (all `numeric(14,2)`), `orders_placed int`, `orders_cancelled int`, `computed_at`. PK `(restaurant_id, business_day, currency, order_source)`.
- `sales_daily_items` (new): `(restaurant_id, business_day, menu_item_id, category_id)` → `quantity numeric(12,3)`, `item_value`, `last_name`.
- Indexes on live tables: `refunds (restaurant_id, status, refunded_at)` (today only `(refunded_at)` and `(restaurant_id)` separately, `schema.prisma:1158-1164`); `orders (restaurant_id, invoiced_at)` exists (`:977`); `orders (restaurant_id, deleted_at, created_at)` exists (`:974`); `payments (restaurant_id, deleted_at, created_at)` partial on `deleted_at IS NULL` if the payment summary plan shows a filter step.
- `analytics_daily` (JSON snapshot, `schema.prisma:1598-1617`) and `sales_forecasts` stay but stop being written (BE-ANA-10); dropped in a later migration after one release.
- `feature-registry.ts`: `analytics` moves into every type's `coreFeatures` (BE-ANA-17) — code, plus a data step adding `analytics` to the enabled features of every business that lacks it, because `can()` and the feature guard still check the enabled list for core slugs (`packages/domain/src/can.ts:132-140`).
- Must sort after `20261017100100_customers_permissions` (Customers A, PR #85). Phase A ships **`20261018100000_analytics_indexes`**: the refunds index and the `analytics` enabled-feature data step; phase B needs none; the rollup in C takes the next free stamp after whatever has merged (suggest `20261019100000_analytics_rollup`).

---

## 8. Backend findings (BE-ANA-NN)

Compared PRD 14 (minus VIEWER and the deferred parts), the Finance, Inventory and Customers definitions, and `apps/api` on `dev` @ `e8ec1e5`. Priority: **P0** a wrong money figure, a figure that disagrees with Finance/GST, or money reaching a role that must not see it; **P1** needed for a launch requirement; **P2** polish or hardening. PRD IDs (BE-26, BE-27, BE-46, BE-new-ANL-0n, BE-DR-02/15) are mapped in the Fix column. Every fix ships with the named spec and a `money-path-reviewer` + `tenant-isolation-auditor` pass.

### 8.1 P0

| ID | Gap (evidence) | Fix | Test that proves it | Phase |
|---|---|---|---|---|
| BE-ANA-01 | **Seven revenue definitions, none equal to GST.** (a) `analytics/{dashboard,sales,top-items,hourly,staff,report}` sum `pricing.total` of every non-cancelled order by `created_at`, unpaid and open orders included, refunds ignored (`analytics.service.ts:70-92, 184-193, 272-285, 312-325, 356-368, 404-417`); `netRevenue` is "revenue − tax" (`:200`). (b) `sumNetRevenue` (`orders/stats`, `revenue-trends`, inventory variance) dates by `created_at`, needs `status = 'completed'`, deducts every completed refund from its **sale's** day whenever it happened, and drops fully refunded orders (`lib/payments/revenue.util.ts:79-105`), against Q34. (c) `orders/summary` uses invoiced statuses incl. refunded (`order.service.ts:1663-1700`). (d) payments summary is cash basis (Finance D2, correct for its label). (e) GST is invoice-dated with credit notes by `refundedAt` (`tax/utils/return-data.ts:39-58`). (f) the account rollup sums gross non-cancelled orders (`account.service.ts:349, 369, 390, 951, 995`). (g) customer insights sum gross (BE-CUS-37). A seeded refund today of last week's ₹100 sale shows ₹0 today and ₹0 last week on the stats tile (the fully refunded order drops out), ₹100 last week in analytics, −₹100 today in GST. | §7.1 `salesFigures` with the §3 definitions; every caller in (a), (b), (f) moved onto it; (c) documented as an order-list filter aggregate, unchanged; (d) unchanged and labelled "Money taken"; (g) through Customers A. Delete `sumNetRevenue` after the move. (BE-26) | `reporting/sales.spec.ts` (Postgres-backed harness): the §3 worked set — sale ₹1,000 on 4 Oct, refund ₹300 on 5 Oct, unpaid open order ₹500, cancelled order ₹200, a USD order — gives 4 Oct net 1,000 / 5 Oct net −300, unpaid/cancelled/USD excluded, `excluded.count = 1`; parity with `buildGstReturn` for October to the paisa. | A |
| BE-ANA-02 | **Revenue reaches STAFF.** (a) `analytics/dashboard`, `sales`, `payments`, `top-items`, `hourly`, `daily/:date` have no `@BusinessRoles` (`analytics.controller.ts:26-34, 36-58, 60-82, 84-108, 110-124, 184-206`), and the Analytics nav entry depends on `analytics/sales` (`nav.ts:288`), so STAFF get the nav item, the page and the day's takings; PRD Q33. (b) `GET /account/dashboard` sums revenue for **every** outlet the caller is an active member of (`account.service.ts:117-140`), whatever their role there, so a STAFF member gets each outlet's sales and sparkline. | (a) `@BusinessRoles(SA, FO, OWN, MGR)` on the analytics routes (+ ACCT where §4 says), `home` for the operational block; capability manifest regenerated so the nav follows. (b) Money only for outlets where `canSeeRevenue(role)`; others list name and status only. (BE-new-ANL-06) | Controller specs: STAFF → 403 on every `analytics/*` money route; STAFF `home` contains no money key (schema test walks the DTO); account rollup for a STAFF-in-A/OWN-in-B user has revenue for B only. | A |
| BE-ANA-03 | **Day and hour boundaries in server or UTC time.** `orders/stats` windows from `setHours` in server time and `new Date(query.date)` (`order.service.ts:3811-3840`; `order.controller.ts:231`); top items, peak hours and trends start from server midnight (`order.service.ts:3906-3907, 3948-3949, 3991-3992`); peak hours bucket `EXTRACT(HOUR FROM created_at)` in the DB session zone (`:3959, 3967`); `netRevenueByDay` and the report's daily trend group by `DATE(created_at)` (UTC) (`revenue.util.ts:140, 144`; `analytics.service.ts:408, 415`); the builder's `date`/`hour`/`dayOfWeek` likewise (`report-builder.service.ts:297-337`); `hourly?date` and `daily/:date` parse `new Date(str)` (UTC midnight) (`analytics.controller.ts:117, 191`); predictions use `setHours`/`getDay` (`prediction.service.ts:56-58, 73-74, 87, 111, 194-205`). On a UTC host an IST order at 00:30 lands on the previous day in every one of these. (BE-new-ANL-02, GAPS-46) | All windows through `parseFinanceRange`/`financeDayRange`; all buckets through `AT TIME ZONE 'UTC' AT TIME ZONE $tz`; `date` params as `YYYY-MM-DD` keys only. | Spec per endpoint with Asia/Kolkata and a UTC process TZ: 00:30 IST on 6 Oct is in 6 Oct, hour 0, weekday Monday; America/New_York and Europe/London (DST day: 23/25 hours) for the generic path. | A (home/overview/stats), B (trend, heatmap), C (builder) |
| BE-ANA-04 | **Sums across currencies.** Every `analytics/*` aggregate, the builder, `sumNetRevenue` and `analytics/payments` (no `currency` predicate: `analytics.service.ts:94-104, 221-230`; `revenue.util.ts:98-103`); the account rollup's `windowedTotals` and sparklines filter no currency although `aggregateTotals` does (`account.service.ts:951-962, 995-1000` vs `:369-375`). An order taken before a currency change is added to today's rupees. | `currency = Restaurant.currency` in every money query; `excluded {count, currencies}` in the response; the account rollup per outlet currency with `soleCurrency()` for any total. | Spec: one INR and one USD invoice in range → figure is the INR one, `excluded = {count: 1, currencies: ['USD']}`. | A |
| BE-ANA-05 | **Cancelled lines and deleted orders are counted.** Top items and every item-joined builder metric sum lines with `status = 'cancelled'` (`analytics.service.ts:272-285`; `order.service.ts:3918-3933`; `report-builder.service.ts:149-151, 355`); the inventory variance query already excludes them (`inventory/variance.service.ts:342`). No `analytics/*` or builder query filters `deleted_at` (`analytics.service.ts:76-79, 189-192, 279-281, 361-365`; `report-builder.service.ts:418-421`). | Line predicate `COALESCE(li->>'status','') <> 'cancelled'` and `deleted_at IS NULL` everywhere, via §7.1. Voided lines reported separately (M12). | Spec: an order with 2 × Dosa, one cancelled → quantity 1; a soft-deleted order contributes nothing. | A |
| BE-ANA-06 | **AOV mixes denominators.** `orders/stats` divides paid-only net revenue by all completed orders, paid or not (`order.service.ts:3876-3895`); analytics divides gross by every non-cancelled order (`analytics.service.ts:129-131, 199`); the builder's item-joined AOV uses `SUM(DISTINCT total)`, collapsing two bills of the same value (`report-builder.service.ts:373`). | M9 (gross ÷ bills) from `salesFigures` only. (BE-26 `SUM(DISTINCT)` part) | Spec: two ₹250 bills + one unpaid completed order → average bill 250, not 166.67. | A |
| BE-ANA-07 | **The home's capability route is a money route.** The Home nav entry depends on `analytics/dashboard` (`nav.ts:83-88`), which BE-ANA-02 must close to STAFF; without a new route STAFF lose Home from the nav and get a 403 on landing. The current endpoint also mixes operational and money fields in one response (`analytics.service.ts:146-162`) and counts low stock from the legacy `status` column (`:115-121`) where the inventory list now uses `stockBase ≤ parBase` (`inventory.service.ts:276-279`), so the two counts disagree. | `GET …/home` (member-readable, operational only, per-feature lines) + `analytics/overview` (money). Nav `dashboard.route = biz('home')`. Low stock from the inventory service's definition. | Manifest test: STAFF `can({route: biz('home')})` true, `analytics/overview` false; low-stock count equals `inventory/low-stock` length in a seeded business. | A |

### 8.2 Verified, no work
| ID | Area | Finding |
|---|---|---|
| V-01 | Tenant scope | Every `analytics/*`, builder, prediction and order-analytics query filters `restaurant_id` from the route param; the builder escapes it (`report-builder.service.ts:419`) and saved reports are read with `restaurantId` (`:217-223, 230-232, 252-254`). Business membership is enforced by `BusinessAccessGuard`. No cross-tenant read found. |
| V-02 | Revenue stripping on order analytics | `orders/stats`, `top-items`, `peak-hours` and `orders/summary` strip money for non-revenue roles, and the HTTP cache key includes the role (`order.controller.ts:235-240, 262-263, 279-280, 198-200`; `http-cache.interceptor.ts:113-131`). |
| V-03 | Payments summary | Cash basis, business timezone, currency-filtered, refunds by `refundedAt`, all method buckets (`payment.service.ts:2499-2595`). Reused as M13/M14 unchanged. |
| V-04 | GST return | `buildGstReturn` is the single fold for summary and export (Finance BE-FIN-21). M1–M5 are defined to equal it. |
| V-05 | Range helper | `parseFinanceRange` validates keys, order and the 366-day cap with `FINANCE_RANGE_INVALID` (`finance-range.util.ts:56-79`); reused rather than a second helper. |

### 8.3 P1

| ID | Gap (evidence) | Fix | Test | Phase |
|---|---|---|---|---|
| BE-ANA-08 | **Report builder runs string-built SQL.** `$queryRawUnsafe` over interpolated, hand-escaped filter values (`report-builder.service.ts:153-167, 419-447, 542-544`); `orderStatus`, `staffId`, `category` are free strings (`dto/report-builder.dto.ts:22-36`). The escaping looks sufficient today, but one new filter written the same way is an injection. Also: `paymentMethod` is accepted and ignored (`:414-452`, BE-27); `endDate` compares `<=` an ISO instant (`:429-432`), so a `YYYY-MM-DD` end drops that day; the payment-method dimension picks an arbitrary payment of a split bill (`LIMIT 1`, `:319-324`); totals are summed over the truncated `LIMIT 1000` rows with no truncation flag (`:160, 514-540`), and `orderCount` totals double-count orders that span two item rows; no 366-day cap. | Rebuild on `Prisma.sql` fragments (whitelisted identifiers, bound values); validate `orderStatus` (`ORDER_STATUSES`), `staffId` (UUID), `paymentMethod` (`ORDER_PAYMENT_METHODS`), `orderSource`; range via `parseFinanceRange`; metrics from §3 (net sales, bills, item sales) on the invoice basis; payment-method dimension splits by payment amount; totals from a separate un-limited aggregate; `meta.truncated`, `meta.totalRows`. (BE-26, BE-27) | Spec: a filter value `x' OR '1'='1` returns 0 rows and no error; `paymentMethod=card` returns card-only; `endDate=2026-10-31` includes 31 Oct 23:50 IST; 1,001 groups → `truncated: true`, totals cover all. | C |
| BE-ANA-09 | **No range cap or validation on analytics.** `resolveDateRange` passes raw strings to `rangeForDateStrings` with no cap, order or format check; one bound without the other silently means "today" (`analytics.service.ts:591-614`). | `parseFinanceRange` (400 `FINANCE_RANGE_INVALID`) on every analytics route; `period` mapped to keys for one release. | Spec: 367 days → 400; `from > to` → 400; `from` only → 400. | A |
| BE-ANA-10 | **The daily snapshot is rebuilt on every completed order and never corrected.** `order.completed` reruns the whole `generateDailyAnalytics` (six aggregates + a findMany) for "today" by the completion clock (`lib/queues/order-events.processor.ts:82-92`); refunds and cancellations of past days never regenerate theirs; find-then-create races on concurrent completions (`analytics.service.ts:452-456, 541-553`, P2002 → swallowed warning); `GET daily/:date` writes (`analytics.controller.ts:197-203`) for any member; table performance uses `lte` an exclusive end (`:476`); `customerInsights` and `averageTurnoverTime` are hard-coded zeros (`:511, 522-527`). | Stop writing `analytics_daily`; retire the routes (§7.2). Phase C rollup recomputes a **day** idempotently (delete + insert in one transaction) from outbox events: order invoiced, refund completed/failed, order cancelled, order soft-deleted, each enqueuing `(restaurantId, businessDay)` with a 30 s debounce. | Processor spec: 50 completions in a minute → ≤ 2 recomputes; a refund on 5 Oct of a 4 Oct sale recomputes 5 Oct; the rollup equals `salesFigures` live for a seeded month. | A (stop), C (rollup) |
| BE-ANA-11 | **Cached figures go stale and say nothing.** `@HttpCacheTTL` 30–600 s on dashboard, sales, payments, top items, hourly, staff, report, daily, forecast (`analytics.controller.ts:27, 37, 61, 85, 111, 127, 156, 185`; `order.controller.ts:249, 268, 285`) with no invalidation on writes (`http-cache.interceptor.ts:90-105`; BE-46), so a refund doesn't move the dashboard for 5 minutes and the UI can't say "as of". | No TTL on `home`/`overview` (live, cheap: indexed today window); 60 s TTL on range endpoints with a per-business **cache version** in the key, bumped by the same outbox events as BE-ANA-10; every response carries `asOf`. (BE-46 for this domain) | Spec: GET overview, post a refund, GET again within 1 s → new figure; range endpoint returns `asOf` equal to the cached computation time. | A (home/overview), B (range) |
| BE-ANA-12 | **Forecast is built on sand.** It reads `analytics_daily.salesSummary.totalRevenue` (gross, BE-ANA-01), only for days on which some order completed (BE-ANA-10), with server-local weekdays (`prediction.service.ts:56-111`); the stored-forecast window uses server midnights (`prediction.controller.ts:38-44`); the 03:00 cron runs every business serially in server time (`prediction.service.ts:445-478`). | Hide (D11); rebuild on `sales_daily` after phase C with ≥ 8 weeks of history; cron per business-timezone hour bucket. | — (hidden); later spec on the rollup. | Later |
| BE-ANA-13 | **Payment mix disagrees with Payments.** `analytics/payments` groups completed payments by `createdAt`, no refunds, no currency, no `deleted_at`, and returns only methods present (`analytics.service.ts:216-251`), while `/payments` shows the cash-basis summary with all 8 buckets. | Retire; M14 is `payments/summary.byMethod`. | Contract: the route 410s; the home's mix equals `/payments` for the range. | A |
| BE-ANA-14 | **No source, heatmap, comparison or profit endpoints.** Sales by source (BE-DR-02), range heatmap (BE-new-ANL-04), prior-period comparison (BE-new-ANL-05, today's comparison is fixed today-vs-yesterday, `analytics.service.ts:57-59, 135-144`, and returns 0 % when yesterday was 0), server net profit (BE-DR-15). | §7.2 `overview`, `sales`, `trend`, `breakdown?by=source`, `heatmap`; `compare` per §3; `changePct = null` on a 0 base. | Spec: 3 POS ₹600 + 1 online ₹400 → sources sum to net sales; 7d compare uses the 7 days before; today compare stops at the same wall-clock time last week. | A (overview compare), B (rest) |
| BE-ANA-15 | **Staff performance splits and omits.** Grouped by `(staff_id, staff_name)`, so a renamed member appears twice (`analytics.service.ts:366`); gross, unpaid included; SUPER_ADMIN and ACCOUNTANT missing on `staff` and `report` while the builder lacks SUPER_ADMIN (`analytics.controller.ts:128-132, 157-161`; `report-builder.controller.ts:20-24`). | Group by `staff_id`, name from `users`; M20; roles per §4. | Spec: rename between two orders → one row; the "No staff" row closes the sum. | B |
| BE-ANA-16 | **Sales export is the old kind.** `orders/export` parses `new Date(startDate)` (UTC) and the list filter compares `lte` (`order.controller.ts:317-318`; `order.service.ts:1577-1580, 1606-1607`), so the end day is dropped; it silently caps at 10,000 rows (`order.controller.ts:319`); dates and filename in UTC (`:338, 353`); gross totals only, no refunds, net, currency, source or invoice number; customer names from the order snapshot (after Customers A's erase, the redacted placeholder must print as "Erased customer"). | Finance export pattern: `parseFinanceRange`, cursor-streamed CSV or 413 `EXPORT_TOO_LARGE` above `FINANCE_EXPORT_MAX_ROWS` (50,000, `packages/domain/src/finance.ts:91`), business-zone dates, columns Invoice no · Invoice date · Order no · Source · Type · Status · Gross · Discount · Service charge · Tax · Refunded · Net · Currency · Customer (name only, "Erased customer"/"Walk-in"), audit row. ACCOUNTANT allowed (D9). | Spec: 31 Oct 23:50 IST in an October export; 50,001 rows → 413; erased customer prints the label; no phone column exists. | C |
| BE-ANA-17 | **`analytics` is neither core nor enforced.** It is an "available" feature that uses a free extra slot in every type (`packages/domain/src/feature-registry.ts:295, 321, 343, …`) but no controller has `@RequireBusinessFeature('analytics')`, so turning it off does nothing (Q35, BE-new-ANL-01). | Move `analytics` to `coreFeatures` for every type (registry + parity test); keep the guard defensively on analytics controllers; data step enabling it where it was off (in `20261018100000_analytics_indexes`). | Parity test; a business of each type reaches analytics as MGR. | A |
| BE-ANA-18 | **Analytics responses are untyped in the contract** (`content?: never` for `analytics/sales` and siblings, `packages/contract/src/schema.d.ts:16058`). | `@ApiOkResponse` DTOs for every new route; regenerate contract, validation and capabilities. | Contract CI: client-core compiles without casts. | A–C |

### 8.4 P2

| ID | Gap (evidence) | Fix | Phase |
|---|---|---|---|
| BE-ANA-19 | Item quantity cast `::int` fails on fractional quantities and items are grouped by `menuItemId, id, name, category`, so a renamed item splits (`analytics.service.ts:276, 282`; `order.service.ts:3922, 3929`). | `numeric` quantity; group by `menuItemId` (fallback name), latest name. | B |
| BE-ANA-20 | `topPaymentMethod` defaults to `'cash'` when there are no payments (`analytics.service.ts:133`), and the payment `groupBy` has no upper bound (`:98`). | Null when none; removed with the endpoint. | A |
| BE-ANA-21 | Running a saved report by id doesn't check it is shared or the caller's (`report-builder.service.ts:230-232`); a manager can run a colleague's private report by guessing its id (same tenant). Saved name has no length cap (`dto/report-builder.dto.ts:63-64`). | `OR: [{createdBy: me}, {isShared: true}]` on run; name ≤ 100. | C |
| BE-ANA-22 | Peak hours returns only the 6 busiest hours (`order.service.ts:3968-3970`), so the POS "busy hours" chart has holes. | All 24 buckets, as `hourly` does. | B |
| BE-ANA-23 | Analytics/report-builder reads aren't audited, while MCP analytics tools are (`mcp/tools/analytics.tools.ts:18, 36`). Exports are audited after BE-ANA-16; reads stay unaudited by design (volume). | Document; audit exports only. | C |
| BE-ANA-24 | MCP analytics tools call the old gross `getSalesSummary` with `new Date(startDate)` (`mcp/tools/analytics.tools.ts:24-52`), so the assistant quotes a different revenue than the dashboard. | Point the tools at §7.1 with `parseFinanceRange`; label "Net sales". | B |

Counts: **P0 7** (BE-ANA-01..07) · **P1 11** (BE-ANA-08..18) · **P2 6** (BE-ANA-19..24).

---

## 9. Performance plan

**Targets** (PRD 14 §8): home above-the-fold ≤ 1.5 s on 4G; ≤ 10 requests above the fold; p95 server time ≤ 150 ms for `home` and `overview`, ≤ 400 ms for a 30-day `sales`, ≤ 1.5 s for a 366-day report.

**Live first, rollup where it pays (D8).**
| Query | Phase A/B | Phase C |
|---|---|---|
| Today (home, overview) | live SQL over the indexed `(restaurant_id, invoiced_at)` and `(restaurant_id, deleted_at, created_at)` ranges plus refunds by `(restaurant_id, status, refunded_at)` — one business-day's rows, typically < 2,000 | live (the rollup lags by its debounce; today must not) |
| Ranges ≤ 31 days | live SQL, 60 s cache with version key | rollup for closed days + live for today, unioned in `salesFigures` |
| Ranges > 31 days, reports, builder by date | live SQL (acceptable at launch volumes; measured) | rollup only (+ today live) |
| Item/category breakdown | live `jsonb_array_elements` over invoices in range | `sales_daily_items` |
| Heatmap | live, ≤ 366 days of `created_at` | rollup by hour is **not** stored; heatmap stays live (≤ 366 days, one GROUP BY) |
| Builder arbitrary dimensions | live, `LIMIT 1000` rows + separate totals | live (dimensions like staff × hour aren't pre-aggregated) |

- **No N+1 and no unbounded loads:** every figure is one SQL aggregate; the only row loads are top-N lists with `LIMIT`. `generateDailyAnalytics`'s `findMany` of a day's orders (`analytics.service.ts:473-486`) and `loadReturnInvoices`' row load (capped at 50,001) are not used for dashboards; `salesFigures` reproduces the GST fold in SQL and is held equal to it by the parity spec.
- **`home` fan-in:** one endpoint composes the operational lines in parallel (`Promise.allSettled`), each line `null` with an `errors[]` entry on its own failure, so one failing line never fails the call (the web renders that row's Retry).
- **Rollup correctness:** recompute-a-day, never increment; the outbox event carries `(restaurantId, businessDay)` computed in the business timezone at write time; a nightly reconcile at 04:00 business time recomputes yesterday and the day before; an owner-visible "Recalculate" is not offered (support-only script `scripts/rebuild-sales-daily.ts --business --from --to`).
- **Explain plans** for `salesFigures` on a seeded 200k-order business are attached to the phase A API PR.

---

## 10. Realtime

- The home subscribes to the business room on the `/orders` namespace (built, `client-core/src/realtime/orders-socket.ts`): order created/updated/status, payment recorded, refund completed, table status, drawer opened/closed. Each event invalidates only the keys it affects: `home:live` (open orders, kitchen, tables, drawer), `home:recent`, and for money events `anl:overview` (refetched, throttled to once per 5 s so a rush hour doesn't hammer the API).
- No socket or socket down: an **uncached** poll of `home` every 30 s while the tab is visible (ANL-FR-15); `overview` every 60 s. Hidden tab: no polling; refetch on focus.
- Range ≠ today: no subscription, no polling; the strip says "as of".
- Approvals, low stock and next booking aren't evented today; they ride the 30 s `home` poll (one request for all).

---

## 11. Export

- Every export is a server file through the 00 §15 URL builder (ANL-FR-28), with the range's business-timezone keys (ANL-FR-30) and the server's filename (`sales-2026-10-01-to-2026-10-31.csv`).
- Report CSV (ANL-FR-27) is generated **on the server** from the same `analytics/report` payload (`GET analytics/report.csv?from&to`): first line names the period and timezone, sections as `Section,Metric,Value`, money as plain numbers with a `Currency` column, negatives numeric (BE-FIN-26 rule). The client never builds a report CSV from DOM or state.
- Limits: 366 days, `FINANCE_EXPORT_MAX_ROWS` (50,000) rows for row-level exports → 413 `EXPORT_TOO_LARGE` with "Narrow the range"; summary exports have no row limit. `Cache-Control: no-store`; never in the service worker cache.
- Builder CSV is the shown result (ANL-FR-36) plus the server totals row; a truncated result says so in its first line.
- Every export writes an audit row (actor, type, range, row count; no content).

---

## 12. Decisions (defaults used unless the user overrides)

| # | Decision | Recommended default |
|---|---|---|
| D1 | Routes | Keep `/dashboard` (home), `/dashboard/analytics`, `/dashboard/reports`, `/dashboard/reports/builder`, as the registry and nav already declare. **default — confirm** |
| D2 | What "Sales" means | **Net sales on the invoice basis** (M1): bills settled in the period, including GST and service charge, minus refunds made in the period; equals the GST page. "Money taken" (cash basis) is a second, separately labelled figure linking to Payments. Alternative: one cash-basis number everywhere. **default — confirm** |
| D3 | Average bill | Gross sales ÷ bills (refunds don't shrink the average of the day they're made). Alternative: net ÷ bills (Square). **default — confirm** |
| D4 | Today's comparison | Same weekday last week, up to the same time of day ("vs last Fri by 14:05"). Ranges: previous period of the same length. Alternative: vs yesterday. **default — confirm** |
| D5 | Business day | Midnight to midnight in `Restaurant.timezone`. A late-closing bar's 00:30 sale belongs to the next day. Alternative: a configurable day cut-off (e.g. 04:00), later. **default — confirm** |
| D6 | Hour and weekday charts | By **time ordered** (`createdAt`), orders and their gross value, labelled "by time ordered"; not reconciled to Sales. Alternative: by invoice time. **default — confirm** |
| D7 | Profit | Server-computed: taxable net sales − approved + paid expenses − cost of sales (when inventory costing is on); without costing it's "Profit before stock cost". Never computed in the browser. OWN/FO/MGR only. **default — confirm** |
| D8 | Pre-aggregation | Live SQL in phases A–B; a recompute-a-day `sales_daily` rollup in phase C for closed days; today always live. **default — confirm** |
| D9 | Accountant | Read-only: home money strip, reports hub (sales summary, GST, exports), sales export; no analytics page, no builder, no operational actions. **default — confirm** |
| D10 | STAFF home | Orders, open orders, kitchen, tables, next booking, top items by quantity, recent orders without amounts. No money anywhere, including drawer expected. (Q33, decided.) |
| D11 | Forecast | Hidden at launch; rebuilt on the rollup once a business has 8 weeks of history. **default — confirm** |
| D12 | Chart kit | Add `TrendChart`, `ComparisonBars`, `Heatmap`, `Sparkline` (+ `DeltaText`, `LiveList`) to `@ocopus/ui/charts`, all evilcharts-sv / LayerChart, no pies, donuts or gauges; one sparkline per strip. **default — confirm** |
| D13 | Multi-outlet | Phase C: an "other outlets today" strip on the home for FO and multi-outlet owners, per-outlet currency, no cross-currency total; the account page stays the account PRD's. **default — confirm** |
| D14 | Retired endpoints | `analytics/{dashboard,hourly,payments,daily/*}` and predictions return 410 `ENDPOINT_RETIRED` for one release, then are removed. **default — confirm** |
| D15 | Phasing | A home + the money definitions, B analytics, C reports + builder + rollup, each API PR then a stacked web PR. **default — confirm** |

### 12.1 Amendments to write into PRD 14
1. **§2:** drop the VIEWER column; the role matrix in §4; ACCOUNTANT per D9.
2. **ANL-FR-01/02:** Net sales per D2/M1 (invoice basis, refunds in their own period), with Gross, Refunds, Taxable value and Tax per §3; "Money taken" as the cash-basis figure.
3. **ANL-FR-13:** comparisons per D4.
4. **ANL-FR-15/38:** the home's operational block from `GET …/home`; the live column per §6.1; STAFF per D10.
5. **ANL-FR-21:** the heatmap per D6 from one endpoint.
6. **ANL-FR-22:** forecast hidden (D11).
7. **ANL-FR-26:** daily snapshot removed (BE-ANA-10).
8. **§6:** the endpoint table in §7.2; `BE-ANA-NN` replace BE-26, BE-27, BE-new-ANL-01..06, BE-DR-02, BE-DR-15 (mapping in §8).

---

## 13. Build phases, tests and screenshots

Each phase is one API PR on `feat/analytics-api` (or a follow-up branch from it), then a **stacked** web PR. A web PR never lands before its API PR.

| Phase | API PR | Web PR (stacked) | Done when |
|---|---|---|---|
| **A. Home and one definition of sales** | BE-ANA-01 (`src/lib/reporting`, move `orders/stats`, `revenue-trends`, variance, account rollup), -02, -03 (home/overview/stats), -04, -05, -06, -07 (`home`, `overview`), -09, -10 (stop writes), -11 (home/overview), -13, -14 (today's compare), -17, -18 (A routes), -20; migration `20261018100000_analytics_indexes` (refunds index + `analytics` enabled data step); nav re-point; capability manifest | `/dashboard` home: figure strip with delta and sparkline, hour chart (`ComparisonBars`), "Now" column (`LiveList`) with per-feature lines, top items/categories, recent orders, first-day checklist (data-derived), assistant prompt, `?feature_disabled` notice, STAFF/ACCT variants, live refresh, mobile; `DeltaText`, `LiveList`, `Sparkline`, `ComparisonBars` in `@ocopus/ui/charts` | A seeded day reads the same Net sales on Home, `/gst` (for its month) and the parity spec; a refund made today moves today's figure within 1 s; STAFF's network log has no money route and no money value; turning off `tables`, `kds`, `expenses`, `inventory`, `team` removes exactly their lines and requests |
| **B. Analytics** | BE-ANA-03 (trend, heatmap), -11 (range endpoints), -14 (`sales`, `trend`, `breakdown`, `heatmap`), -15, -18 (B routes), -19, -22, -24 | `/dashboard/analytics` (an09–an12): strip with drill-ins, `TrendChart` with ghost, sources, payment mix, items/categories, `Heatmap`, voids, staff, expenses/profit/food cost; chart · table toggles | Every widget follows the range; sources sum to net sales; a 00:30 IST order sits on the right day, hour and weekday in every widget; a disabled feature leaves no trace |
| **C. Reports, builder, rollup** | BE-ANA-03 (builder), -08, -10 (rollup + processor + reconcile), -16, -18 (C routes), -21, -23; migration for `sales_daily` + `sales_daily_items` (next free stamp, suggest `20261019100000_analytics_rollup`); `scripts/rebuild-sales-daily.ts` | `/dashboard/reports` (an13–an16), quick exports, saved reports, accountant hub, `/dashboard/reports/builder` (an17–an18), multi-outlet strip (an08) | A 366-day report returns in ≤ 1.5 s from the rollup and equals the live figure; the builder rejects injected filter values and honours `paymentMethod`; every export downloads in a prod-like split origin |

### 13.1 Unit and component
- **API:** `reporting/sales.spec.ts` (the §3 worked set, GST parity, currency exclusion, DST day), per-endpoint role specs (STAFF/ACCT/MGR), `home` DTO "no money key" walker, processor debounce spec, builder injection spec, export specs. Postgres-backed where SQL semantics matter (the Customers harness).
- **client-core:** range presets incl. "vs last Fri by 14:05" labels under Asia/Kolkata and America/Los_Angeles; `formatMoney` compact ticks; view models contain no `reduce(` over money (lint/grep test, as Finance).
- **ui:** stories + unit + axe for `TrendChart`, `ComparisonBars`, `Heatmap` (arrow-key navigation reads "Fri 20:00 · 34 orders"), `Sparkline`, `DeltaText` (0 base → "new"), `LiveList`; hidden-table equivalents asserted.
- **domain:** `analytics` in every type's `coreFeatures` (parity test); nav `dashboard.route` is `home`.

### 13.2 E2E (Playwright, seeded users per role)
- **Home:** owner sees Net sales equal to the seeded server value and to `/gst` for October; refund via the order page → home figure changes without reload; STAFF: no money in DOM or network (`analytics/*`, `payments/*` absent); ACCT: money strip, no New order; feature toggles remove lines and requests; first-day business → checklist + one empty frame, no money requests; socket killed → "reconnecting" and a 30 s poll.
- **Analytics:** range 30d → every request carries the 30-day keys; 00:30 IST order on 6 Oct in every widget; sources sum; drill-ins carry the range.
- **Reports/builder:** summary rows equal `analytics/report`; CSV first line names period and timezone; builder `paymentMethod=card`; injected filter → 400/0 rows; 366/367-day boundary.
- **a11y:** axe clean everywhere; heatmap and charts keyboard-reachable; deltas announced in words.

### 13.3 Screenshots: 375 × 812, 768 × 1024, 1024 × 768, 1280 × 800; light and dark each
Saved to `docs/frontend/design/screens/analytics/` by `apps/web/tests/screens/analytics.shots.ts` (same harness as Finance).

| Shot | 375 | 768 | 1024 | 1280 |
|---|---|---|---|---|
| an01 Home, owner, trading day | ✓ | ✓ | ✓ | ✓ |
| an02 Home, STAFF | ✓ | | ✓ | ✓ |
| an03 Home, ACCOUNTANT | ✓ | | | ✓ |
| an04 Home, first day with checklist | ✓ | ✓ | | ✓ |
| an05 Home, minimal business (features off) | ✓ | | | ✓ |
| an06 Home, mobile "Now" first | ✓ | | | |
| an07 Home states: overview error, socket down, Yesterday range, feature-disabled notice | ✓ | | | ✓ |
| an08 Multi-outlet strip (C) | ✓ | | | ✓ |
| an09 Analytics overview with deltas | ✓ | ✓ | ✓ | ✓ |
| an10 Trend + sources + payment mix | ✓ | ✓ | | ✓ |
| an11 Items, categories, heatmap, voids | ✓ | ✓ | | ✓ |
| an12 Staff, expenses, profit, food cost | ✓ | | ✓ | ✓ |
| an13 Reports hub, sales summary with reconciliation line | ✓ | ✓ | ✓ | ✓ |
| an14 Quick exports (manager; inventory off) | ✓ | | | ✓ |
| an15 Saved reports + accounting exports | ✓ | | | ✓ |
| an16 Accountant hub | ✓ | | | ✓ |
| an17 Builder with result, truncation notice | | ✓ | ✓ | ✓ |
| an18 Builder states | ✓ | | | ✓ |
| an19 Range picker, 366-day error | ✓ | | | ✓ |
| an20 Forbidden / plan / feature-disabled | ✓ | | | ✓ |

---

## 14. Sequencing with in-flight work

**Customers phase A (PR #85, `feat/customers-api`, open)** touches files this domain changes:
- `order/order.service.ts` (`plainCustomerGstin`, place of supply, `:63-260` and `:671`): BE-ANA-01/03/05/06 rewrite `getOrderStats`, `getTopSellingItems`, `getPeakHours`, `getRevenueTrends` (`:3805-3997`) — different regions, but rebase after #85 merges.
- `order/order.gateway.ts` (STAFF masking of events): the home's realtime (§10) consumes those events; build against #85's payloads.
- `customer/customer.service.ts` insights (BE-CUS-37 wants "net spend from the Finance net-sales source"): that source is §7.1. **Ship `src/lib/reporting` in analytics A first, or let Customers A use `netRevenueByOrder` now and move later** — default: Customers A keeps its own net-of-refunds per customer (per-order, not period, so it doesn't need the invoice/credit-note period rule), and analytics A moves it onto §7.1 in a follow-up.
- `packages/domain/src/{roles,feature-registry,nav,errors}.ts`, the generated `contract`, `validation` and `capabilities.json`: both PRs regenerate them. Land #85 first, then rebase and run `pnpm contract:generate`.
- Migrations: #85 adds `20261017100000_customers_core` and `20261017100100_customers_permissions`. Analytics A's index migration is **`20261018100000_analytics_indexes`**; phase C's rollup takes the next free stamp after whatever has merged by then (Customers B's `loyalty_coupons` and C's `campaigns_dispatch` will want stamps too; coordinate in the PR, suggest `20261019100000_analytics_rollup`).
- Erased customers: M26 and the sales export (BE-ANA-16) depend on #85's erase (orders keep `customerId`, snapshot redacted). Until it merges the export prints whatever the snapshot holds; the label rule ships with BE-ANA-16 in C, after #85.

**Customers B (loyalty, coupons)** next: changes `payment.service.ts` refund settlement and coupon/loyalty listeners on order completion. The rollup's outbox events (BE-ANA-10, phase C) hook the same completion and refund points; add the events in C after B merges, or in a separate small PR both rebase on. Loyalty figures on the home (§2.4) wait for B's endpoints.

**Customers C (campaigns, segments)**: BE-CUS-40 wants spend net of refunds for segments; it should call §7.1 `salesFigures`-family helpers (per customer), so phase A's library must export a per-customer variant or C writes its own on the same CTEs.

**Inventory (merged)**: `variance.service.ts:348` switches from `sumNetRevenue` (sale-dated) to M4 (invoice basis, taxable): the variance "% of sales" changes for ranges with refunds or open orders. Call it out in the PR and in the inventory variance help text; the parity of M23 with the inventory movements value is a spec in B.

**Finance (merged)**: nothing changes in Finance; this domain reads its payments summary (M13–M15) and GST fold (parity) and reuses `FigureStrip`, `PeriodStepper`, `parseFinanceRange`.

### 14.1 Blockers
- **BE-ANA-01, -02, -07** block phase A's web PR: the home can't show a sales figure that disagrees with GST, can't ship money to STAFF, and needs the `home` route for its nav entry.
- **BE-ANA-03** blocks every chart that buckets by day or hour (A's hour chart, B's trend and heatmap).
- **BE-ANA-08** blocks shipping the builder (C).
- Customers PR #85 must merge before analytics A's API PR rebases (shared `order.service.ts`, domain and generated contract).
