# PRD 14 — Analytics and reports

- **Status:** Draft · **Owner:** product · **Last updated:** 2026-10-06
- **Scope:** parity with the current app plus every audit fix and launch decision. Planned features that don't exist yet are out of scope (see GAPS.md "Out of scope", including its 2026-10-06 update).
- **Builds on:** [00-foundations.md](00-foundations.md) for personas, roles, tenancy, errors, data-fetching, design system and shared packages. Referenced sections: §4 capability map, §6 data fetching, §7 errors, §15 exports & URLs. Finance views (payments summary, GST report, tax and expense exports) are in [13-finance.md](13-finance.md); this PRD links to them rather than restating them.

## 1. Problem and goals

The business dashboard, analytics, reports and report builder mix four time bases (server-local, outlet timezone, browser UTC, browser local), show gross revenue next to net, blank the whole page when one call fails, export stale numbers under a new period name, and are open by URL to roles the backend rejects. The `analytics` feature is enforced nowhere.

| # | Goal (measurable) |
|---|---|
| G1 | Every revenue figure in this area is **net of completed refunds** and labelled; gross is shown only where labelled "gross" (GAPS-29, BE-26). |
| G2 | Every widget on a screen uses the same range, bucketed by day in the **business timezone**; a seeded order at 23:30 local time lands on that local day in every widget (GAPS-46). |
| G3 | One failing widget never blanks another; 403, feature-disabled and error are distinct states (GAPS-13). |
| G4 | No range larger than **366 days** is ever requested (server rejects it). |
| G5 | Roles and plan gates match the backend exactly; no screen 403s into an empty or zero state (GAPS-35, GAPS-36). Revenue figures reach only MANAGER+ and ACCOUNTANT (Q33). |

## 2. Personas and roles

> **VIEWER role removed (decision 2026-10-07).** The business `viewer` role no longer exists (existing members were migrated to `staff`). VIEWER columns, rows and criteria below are void; where a read-only rule also names ACCOUNTANT it still applies to ACCOUNTANT.

| Capability | Endpoint(s) | SA | FO | OWN | MGR | STAFF | ACCT | VIEWER | Feature |
|---|---|---|---|---|---|---|---|---|---|
| Business dashboard: operational KPIs (order count, recent orders by status, open tables, queue) | `orders/stats` (count fields), `orders?limit=10` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| Business dashboard: revenue KPIs (revenue, AOV, payments collected, trends, payment mix, hourly revenue, top items by revenue) | `orders/stats` (revenue fields), `payments/summary`, `analytics/{dashboard,payments,hourly}`, `orders/analytics/{revenue-trends,top-items,peak-hours}` | ✓ | ✓ | ✓ | ✓ | — | ✓ | — | — (Q33 decided; BE-new-ANL-06) |
| Dashboard table occupancy | `tables/stats` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | `tables` |
| Dashboard on-duty count | `team/shifts/history` (today) | ✓ | ✓ | ✓ | ✓ | — | — | — | `team` |
| Analytics page | as dashboard + `analytics/staff` | ✓ | ✓ | ✓ | ✓ | — | — | — | `analytics` (BE-new-ANL-01) |
| Sales forecast, demand prediction | `analytics/predictions/{forecast,demand}` | — | ✓ | ✓ | ✓ | — | — | — | `analytics` |
| Reports page, full report | `analytics/report`, `analytics/{sales,top-items,payments}` | ✓ | ✓ | ✓ | ✓ | — | — | — | `analytics` |
| Daily analytics snapshot | `analytics/daily/:date`, `POST analytics/daily/generate` | ✓ | ✓ | ✓ | ✓ | — | — | — | `analytics` |
| Report builder (dimensions, metrics, query, saved CRUD) | `analytics/reports/*` | — | ✓ | ✓ | ✓ | — | — | — | `analytics` |
| Quick exports | `{orders,inventory,team,tax,expenses,customers}/export` | ✓ | ✓ | ✓ | ✓ | — | — | — | per export (§5.5) |
| GST report, accounting exports | see 13-finance §2 | ✓ | ✓ | ✓ | ✓ | — | ✓ | — | — |

The analytics and reports pages are gated MANAGER+ (not per widget) because the core report call is MANAGER+ (`DASHBOARD-REPORTS-MF-04`, `DASHBOARD-ANALYTICS-MF-05`). On the business dashboard, revenue widgets are MANAGER+ and ACCOUNTANT only; STAFF see operational KPIs (Q33, decided 2026-10-06). `analytics` is a core feature, always on; plan tier limits report depth (Q35). ACCOUNTANT's reporting entry is the GST report and accounting exports (FIN PRD), reached from the reports hub (ANL-FR-37).

Sources: [biz dashboard](../current/pages/(protected)/[business]/[slug]/dashboard/page.md#access), [analytics](../current/pages/(protected)/[business]/[slug]/dashboard/analytics/page.md#access), [reports](../current/pages/(protected)/[business]/[slug]/dashboard/reports/page.md#access), [builder](../current/pages/(protected)/[business]/[slug]/dashboard/reports/builder/page.md#access).

## 3. Scope

- **In:**
  - `/[business]/[slug]/dashboard` ([doc](../current/pages/(protected)/[business]/[slug]/dashboard/page.md)), including the `?feature_disabled=<slug>` landing behaviour.
  - `/dashboard/analytics` ([doc](../current/pages/(protected)/[business]/[slug]/dashboard/analytics/page.md)) with forecast and peak-hours/heatmap.
  - `/dashboard/reports` ([doc](../current/pages/(protected)/[business]/[slug]/dashboard/reports/page.md)) with quick exports.
  - `/dashboard/reports/builder` ([doc](../current/pages/(protected)/[business]/[slug]/dashboard/reports/builder/page.md)).
  - A reports hub entry for ACCOUNTANT linking to the GST report and accounting exports.
- **Out / non-goals:**
  - Service-vertical reporting (decision 2026-10-06: restaurant-only launch): per-vertical labels ("Appointments", "Top services"; part of ANL-FR-10), commission reports (PRD 11 TEAM-FR-45..51, deferred) and appointment metrics. The backend keeps them; the launch types all use the orders and items vocabulary.
  - The GST report page and its exports (13-finance §5.6).
  - Account-level `/dashboard` (cross-business rollup) — account PRD.
  - Franchise analytics (17-franchise), platform analytics (18-platform-admin).
  - Reorder suggestions (`analytics/predictions/reorder-suggestions`) — inventory PRD.
  - Editing a saved report (no update route; GAPS §5 P2), report scheduling/email.
  - Client-generated PDFs (removed; see ANL-FR-27).
  - Revenue KPIs for STAFF (Q33, decided 2026-10-06; FIX-LOG): they see orders, tables and queue only.
  - Turning `analytics` off per business: it is a core feature, always on (Q35).

## 4. User stories

| ID | Story |
|---|---|
| ANL-US-01 | As an owner, I want today's revenue net of refunds with a comparison to the previous equivalent period, so that I know how the day is going. |
| ANL-US-02 | As a manager, I want every chart on the analytics page to follow the range I pick, so that the numbers agree with each other. |
| ANL-US-03 | As a manager, I want a sales report for last month with gross, refunds and net, so that it reconciles with the bank. |
| ANL-US-04 | As a manager, I want to build a report by item and payment method and save it for my team. |
| ANL-US-05 | As staff, I want the dashboard to show the orders, tables and queue I work with (no revenue), without error toasts. |
| ANL-US-06 | As an accountant, I want a reports entry that takes me straight to GST and accounting exports. |
| ANL-US-07 | As an owner on a plan without a report, I want a clear upgrade state naming the plan, instead of an empty page. |

## 5. Functional requirements

### 5.1 Shared rules (all screens in this area)

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| ANL-FR-01 | **Net revenue everywhere.** Revenue = gross settled − completed refunds, from the server. Where an endpoint returns gross, the UI shows it only labelled "Gross sales" and never as "Revenue". Until BE-26 lands, `/analytics/sales`, `/analytics/report` and the builder `revenue` metric are shown as "Gross order value (refunds not deducted)". | Seed 1 order of 100 with a completed refund of 30: dashboard, analytics, reports and builder all show revenue 70 (after BE-26). A pending gateway refund doesn't reduce revenue. | GAPS-29, BE-26, `DASHBOARD-REPORTS-MF-03`, `DASHBOARD-REPORTS-BUILDER-MF-02`, FIX-LOG Decision 2026-10-05 |
| ANL-FR-02 | Reports and analytics show **gross, refunds, net** side by side where the API provides them; "Net" never means "revenue − tax". Tax and discount totals are labelled as such. | `netRevenue` mislabel ("after tax & discounts") absent; three labelled figures present. | `DASHBOARD-REPORTS-MF-03` |
| ANL-FR-03 | **One range per screen** in the URL (`?range=today|yesterday|7d|30d|month|custom&from&to`). Every widget's request derives from it. Labels say what the window is ("Last 7 days" for rolling, "October 2026" for calendar). | Changing range updates every widget; URL reload restores it; no widget is hard-wired to "today". | `BIZ-DASHBOARD-MF-05`, `DASHBOARD-ANALYTICS-MF-02`, `DASHBOARD-REPORTS-MF-07` |
| ANL-FR-04 | **Business-timezone day bucketing.** Range bounds are computed in `business.timezone` as `[start, nextDayStart)` and sent as dates the server interprets in that zone; day labels and heatmap weekdays are formatted in that zone. Widgets whose endpoint still buckets in server-local time (BE-new-ANL-02) are not shipped mixed: the screen waits for the BE fix. | Business in Asia/Kolkata, server in UTC: an order at 00:30 IST on 6 Oct is on 6 Oct in KPIs, trend, hourly (hour 0) and heatmap. | GAPS-46, ORD-26, `DASHBOARD-ANALYTICS-MF-03` |
| ANL-FR-05 | **366-day cap.** Custom ranges are validated `from ≤ to` and ≤ 366 days inclusive; presets never exceed it. A server 400 for range is shown inline, not as a toast. | Picking 1 Jan 2025 – 5 Oct 2026 disables Apply with "Maximum range is 366 days". | `orders.controller.ts` days 1..366; reports "Server: window ≤ 366" |
| ANL-FR-06 | **Independent widget loads** (00 §6): each widget renders loading, data, empty, error (retry), forbidden or feature-disabled on its own. | Force `analytics/payments` 500: every other widget renders; the payment-mix card shows retry. | `BIZ-DASHBOARD-MF-03`, `DASHBOARD-ANALYTICS-MF-01`, `DASHBOARD-REPORTS-MF-04`, GAPS-13 |
| ANL-FR-07 | **Gating from the capability map** (00 §4): widgets the role or feature can't access are not rendered and their calls are not made. | STAFF session: no `team/shifts/history` request; `tables` off: no `tables/stats` request. | `BIZ-DASHBOARD-MF-04`, GAPS-35, GAPS-36 |
| ANL-FR-08 | **Analytics is a core feature (Q35).** `analytics` is always on for every business type and has no toggle on the Features page; plan tier limits report depth (`PLAN_FEATURE_REQUIRED` → upgrade state naming the plan, 00 §7). The routes keep the `analytics` guard defensively (BE-new-ANL-01 marks it core): a `FEATURE_DISABLED` from any call still renders the feature-disabled state rather than a toast. | The Features page lists no `analytics` toggle for any business type. A new business of every type reaches `/dashboard/analytics` (as MANAGER+). A report the plan excludes returns `PLAN_FEATURE_REQUIRED` and renders the upgrade state. A forced `FEATURE_DISABLED` renders the feature-disabled state. | `DASHBOARD-ANALYTICS-MF-04`, `DASHBOARD-REPORTS-MF-06`, `feature-registry.ts`, Q35 |
| ANL-FR-09 | **Freshness.** Range toggles fetch fresh data; when the server serves a cached response the widget shows "as of <time>". No shared client GET cache (00 §6). | Toggle 7d → 30d → 7d: three requests; "as of" visible where `@HttpCacheTTL` applies. | `DASHBOARD-ANALYTICS-MF-07`, `BIZ-DASHBOARD-MF-06`, GAPS-15 |
| ANL-FR-10 | Money formatted with the business currency formatter (13-finance FIN-FR-59: INR and `en-IN` grouping at launch). Labels use the orders vocabulary for every launch business type: "Orders", "Items", "Staff". The per-vertical labels from `business-adapter` ("Appointments", "Services") are deferred (decision 2026-10-06: restaurant-only launch); the label lookup stays type-keyed in code. | A cafe business shows "Top items" and "Orders"; no launch render contains "Appointments" or "Top services". INR amounts use `en-IN` grouping. | GAPS-48, `DASHBOARD-REPORTS-BUILDER-MF-07` |
| ANL-FR-11 | Rate limits (`RATE_LIMITED` / 429) show when to retry and disable the trigger until then. | Simulated 429 on export: button disabled with countdown. | `DASHBOARD-REPORTS-SA-02`, GAPS-21 |

### 5.2 Business dashboard (`BIZ-DASHBOARD-*`)

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| ANL-FR-12 | KPI cards for MANAGER+ and ACCOUNTANT: revenue (net), orders, average order value, payments collected. "Payments collected" is net of refunds or labelled "gross payments". STAFF get the operational set (ANL-FR-38). | Seeded refund reduces both revenue and payments collected (or the label reads "gross"). A STAFF session renders no revenue, AOV or payments card. | `BIZ-DASHBOARD-MF-07`, Q33 |
| ANL-FR-13 | KPI deltas compare to the **previous equivalent period** of the selected range; until the API supports it, deltas are labelled "vs yesterday" and shown only for the Today range. | Range 7d: either a real 7d-vs-prior-7d delta, or no delta. Never "vs last period" over a today-vs-yesterday number. | `BIZ-DASHBOARD-MF-02` |
| ANL-FR-14 | AOV and Payments cards link to `…/dashboard/analytics` (MANAGER+ and `analytics` on) or are not links. | No link renders to `/{type}/{slug}/analytics`. Staff: cards aren't links. | `BIZ-DASHBOARD-MF-01` |
| ANL-FR-15 | Live sections (recent orders, table occupancy, on-duty) refresh on business-room order/table events, else an uncached poll every 30 s while visible. | New order on another device appears in "Recent activity" within 30 s. | `BIZ-DASHBOARD-MF-06` |
| ANL-FR-16 | On-duty count shown MANAGER+ with `team` on. Uses a dedicated current-shift count once BE-new-ANL-03 lands; until then `shifts/history` filtered to the business day, with a "100+" cap label. | Manager with 120 shifts sees a correct count after BE; before BE, "100+" when the page is full. | `BIZ-DASHBOARD-MF-08`, `-SA-02` |
| ANL-FR-17 | Peak-hours widget for the selected range from `orders/analytics/peak-hours`. | Range 30d: peak-hours reflects 30 days. | `BIZ-DASHBOARD-SA-01` |
| ANL-FR-38 | **Revenue KPIs are MANAGER+ and ACCOUNTANT only (Q33, decided).** For STAFF the dashboard shows operational widgets only: today's order count by status, recent orders (number, status, type, time; no amounts), open/occupied tables (`tables` on) and the live queue (KDS/waitlist counts where the feature is on). The capability map hides revenue widgets and their requests are never made; the backend restricts revenue fields (BE-new-ANL-06: role on `orders/stats` revenue fields or a separate operational endpoint, plus roles on `payments/summary` and `analytics/*`). | Given a STAFF or VIEWER session, when the dashboard loads, then no request to `payments/summary`, `analytics/*` or `orders/analytics/*` appears in the network log, no money value is rendered anywhere on the page, and order count, recent orders and tables render. Given an ACCOUNTANT, revenue KPIs render. With BE-new-ANL-06 deployed, a STAFF call to `payments/summary` returns 403. | Q33, IDT-34, FIX-LOG 2026-10-06, BE-new-ANL-06 |
| ANL-FR-18 | `?feature_disabled=<slug>` landing: show a dismissible notice naming the feature by label (from `packages/domain`), then strip the param with `replaceState`. | `/dashboard?feature_disabled=expenses` shows "Expenses is turned off for this business"; URL becomes `/dashboard`. | `biz dashboard` Access |
| ANL-FR-39 | **Low-stock card** (any member, `inventory` on): the first 5 items from `GET …/inventory/low-stock` (server order, lowest stock first) with current quantity, minimum and unit, and "View all" → `inventory/stock` filtered to low stock. The endpoint returns every low item, so a "N items low" count may use its length; nothing is counted from a paged list. No cost or value figures. | Given 8 items below minimum, the card lists 5 in server order and reads "8 items low"; "View all" opens the low-stock view. Given `inventory` off, no card renders and no `inventory/low-stock` request is made. Given none low, the card shows "All stock above minimum". | `BIZ-DASHBOARD-SA-03`, design-refs R08 |
| ANL-FR-40 | **Sales by order source** (MANAGER+ and ACCOUNTANT, Q33): revenue (net) and order count per source (POS, online, QR, delivery; labels from the `packages/domain` order-source list) for the screen range, as a bar or donut chart per 00 `FND-FR-115` with a table alternative. Shares come from the server aggregate only. Needs BE-DR-02; until it ships the card is not rendered (no placeholder, no client grouping of order lists). | With BE-DR-02, given 3 POS orders (₹600) and 1 online order (₹400) in range, the card shows POS ₹600 / 3, Online ₹400 / 1, `en-IN` formatted, and the sources sum to the KPI revenue. A STAFF session makes no source request. Without BE-DR-02 the card is absent. | `BIZ-DASHBOARD-SA-04`, BE-DR-02, design-refs R09 |
| ANL-FR-41 | **Expenses and net-profit KPIs** (OWN/FO/MGR, `expenses` on). <br>• **Expenses card:** the server's expense figure for the screen range from `GET …/expenses/summary?startDate&endDate` (business-timezone dates), shown as the server returns it. Approved and paid only (pending and rejected excluded; Q31, BE-new-FIN-04). <br>• **Net profit card:** shown only once the server returns net profit (BE-DR-15); it is not hidden behind client arithmetic. Under FIN-FR-38 the client never subtracts one summary from another, so until BE-DR-15 ships the card is absent. <br>• **Roles:** the expenses summary has no role guard, so the capability map hides both cards for STAFF and ACCOUNTANT, and makes no request. | <ul><li>Given approved ₹1,500, paid ₹500, pending ₹700 and rejected ₹300, the Expenses card shows the server's ₹2,000.</li><li>Before BE-DR-15, no Net profit card renders, and no client-side subtraction exists (unit test on the view model).</li><li>After BE-DR-15, the card shows the server's `netProfit`.</li><li>Given a STAFF session or `expenses` off, no `expenses/summary` request appears.</li></ul> | `BIZ-DASHBOARD-SA-05`, BE-new-FIN-04, BE-DR-15, Q31, FIN-FR-38, design-refs R08 |
| ANL-FR-42 | **P1. First-run launch checklist** (OWN/FO/MGR) above the KPIs while any applicable step is open. Each step is derived from data, never from the client-written `GET …/onboarding` flags: menu items exist (`GET …/menu/items?limit=1` → `total > 0`); tax/GSTIN set (`GET …/tax/settings`); payments ready (`GET …/payment-credentials`, the 00 `FND-FR-52` readiness summary); hours set (business context `settings`); tables added (`GET …/tables/stats` → `total > 0`, only when `tables` is on); team invited (`GET …/team`, only when `team` is on). Each step links to its settings or catalog route, using the same step names and targets as the onboarding review's "Recommended next" list (PRD 02 `ONB-FR-27`). The card shows "n of m done" from those reads and disappears when every applicable step is done. Until the first order exists (the recent-orders `total` is 0) the KPI area is a single empty state with one next action and no KPI requests. Quick actions: New order, Add menu item, Share online-ordering link (online ordering on in settings), Add reservation (`reservations` on), each gated by role. A step whose read fails shows "Couldn't check" with retry and is not counted done. | Given a new restaurant with 2 menu items, no GSTIN, no payment credentials, hours set, `tables` off and `team` on with no invites, the card reads "2 of 5 done" (no Tables step) and links Tax to tax settings. Given `onboarding` flags all `completed: true` but no menu items, the menu step is still open. Given every step done, no card renders. A STAFF session renders no checklist and makes none of the six reads. Force `tax/settings` 500: that step shows retry and the count excludes it. | `BIZ-DASHBOARD-SA-06`, 02 `ONB-FR-27`, 00 `FND-FR-52`, design-refs R14 |
| ANL-FR-43 | **Assistant prompt** on the dashboard (`AGENT_ROLES`, `ai-assistant` on): a one-line "Ask about your business" input. Submitting hands the trimmed text to the client-core assistant store (not a URL param) and opens the assistant page, which starts a new session with it as the first message (PRD 15 hand-off FR). Empty input disables submit. Hidden, with no assistant request, for other roles or when `ai-assistant` is off. | Given a MANAGER with `ai-assistant` on, typing "Which item sold most this week?" and pressing Enter opens the assistant with a new session whose first user message is that text, and the URL carries no question text. Given `ai-assistant` off, no input renders. | `BIZ-DASHBOARD-SA-07`, `ASSISTANT-SA-03`, design-refs R11 |
| ANL-FR-44 | **Next-reservation card** (roles that can read reservations, `reservations` on): the first reservation today still ahead of now in the business timezone, showing time, party size and table (no guest name or phone), linking to `tables/reservations`. Until BE-DR-13 adds a "from time" filter, it reads `GET …/reservations?date=<business today>&limit=20` and takes the first row at or after now; if none is ahead in that page, the card says "No more reservations in the next few" with the link, never "none today". | At 18:00 IST with reservations at 13:00, 19:30 and 20:00, the card shows 19:30. With BE-DR-13 the request carries the from-time and `limit=1`. Given `reservations` off, no card and no request. | `BIZ-DASHBOARD-SA-08`, BE-DR-13, design-refs R12 |
| ANL-FR-45 | **Recent activity feed** (MANAGER+): the latest 10 business audit entries (actor name, action, entity, relative time in the business timezone), e.g. menu, settings and refund changes, with no customer personal data. Needs BE-DR-09 (business-scoped audit-log read, MANAGER+); until it ships the card is not rendered. | With BE-DR-09, a manager who edited a menu price sees "<name> updated price of Masala Dosa · 5 min ago". A STAFF session renders no feed and makes no audit request. Without BE-DR-09 the card is absent. | `BIZ-DASHBOARD-SA-09`, BE-DR-09, design-refs R09 |

### 5.3 Analytics page and predictions

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| ANL-FR-19 | Page MANAGER+ (route guard and nav agree). Others get a forbidden state, not partial widgets. | Staff by URL: forbidden state; no analytics calls made. | `DASHBOARD-ANALYTICS-MF-05` |
| ANL-FR-20 | KPIs, top items (10), revenue trend, payment mix, cancellation rate and peak hours all use the screen range. | Range 30d: cancellation rate request carries the 30d window. | `DASHBOARD-ANALYTICS-MF-02` |
| ANL-FR-21 | Heatmap (day × hour revenue) from one range endpoint (BE-new-ANL-04); no 7-request fan-out. Until the endpoint ships, the heatmap is limited to the last 7 days, requested with business-timezone dates, and labelled "Last 7 days". | Network log: one heatmap request (after BE) or 7 requests with local dates labelled "Last 7 days" (before). | `DASHBOARD-ANALYTICS-MF-06`, `-SA-01` |
| ANL-FR-22 | Sales forecast (`predictions/forecast?days=7`, OWN/FO/MGR) shows date, predicted revenue and confidence; "Not enough history" only when the API returns an empty set successfully, never on error or 403. | Force 500: forecast card error with retry, not "not enough data". | `DASHBOARD-ANALYTICS-MF-05` |
| ANL-FR-23 | Staff performance panel (`analytics/staff`, MANAGER+) for the range: revenue (net), orders, AOV per staff member. | Panel renders for manager; absent for staff. | `DASHBOARD-ANALYTICS-SA-02` |
| ANL-FR-46 | **Sales by order source** on the analytics page: the ANL-FR-40 widget (revenue and orders per source, server aggregate, chart per 00 `FND-FR-115` with a table alternative) for the screen range. Needs BE-DR-02; until it ships the widget is not rendered. | With BE-DR-02, changing the range to 30d re-requests the source aggregate with the 30d window and the per-source revenue sums to the KPI revenue. Without BE-DR-02 no source widget and no client grouping. | `DASHBOARD-ANALYTICS-SA-03`, BE-DR-02, design-refs R09 |
| ANL-FR-47 | **KPI drill-ins and Export link.** Each KPI card has "View details" carrying the screen range: Revenue → `dashboard/reports`; Orders → `orders/history` for the range; Cancellation rate → `orders/history` for the range filtered to cancelled. AOV has no link. The page header has "Export report" → `dashboard/reports` with the same range (server exports, ANL-FR-27/28); no export runs on this page. | Given range "Last 30 days", Orders "View details" opens `orders/history` with the same 30-day window, and Cancellation rate opens it with the cancelled filter too. "Export report" lands on reports showing the same period. AOV renders no link. | `DASHBOARD-ANALYTICS-SA-04`, design-refs R10 |

### 5.4 Reports page

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| ANL-FR-24 | Page MANAGER+ with `analytics` on. Values derive from load data: changing the period updates numbers and exports. | Switch Month → Week: every figure changes; CSV export header names the week and contains week figures. | `DASHBOARD-REPORTS-MF-01`, `-MF-04`, GAPS-16 |
| ANL-FR-25 | Sections: sales summary (gross, refunds, net, tax, discount, orders, AOV), daily trend, top items, payment methods (all 8 method buckets incl. `other`), staff performance — each an independent widget. | One section failing leaves others. Payment methods lists "Other" when present. | `DASHBOARD-REPORTS-MF-03`, 13-finance FIN-FR-03 |
| ANL-FR-26 | Daily snapshot: view `analytics/daily/:date` and "Generate" (`POST analytics/daily/generate`) for MANAGER+. | Generate for yesterday then view shows the stored snapshot. | `DASHBOARD-REPORTS-SA-01` |
| ANL-FR-27 | Report CSV is generated from the **loaded server data of the shown period** (Section/Metric/Value) and labelled with the period and timezone. Client PDF (html2pdf/DOM capture) is removed until a server PDF exists. | No html2pdf dependency in the bundle. CSV first line names the period and timezone. | `DASHBOARD-REPORTS-MF-01`, `-MF-08` |
| ANL-FR-48 | **Saved reports list** on the hub (OWN/FO/MGR, the builder roles): name, creator, shared flag and created on, from `GET …/analytics/reports/saved`. Run opens `reports/builder` showing the result of `GET …/saved/:reportId/run` (uncached, ANL-FR-33); Delete follows ANL-FR-35 (creator only, confirm). A count is shown only if the API returns a total. Empty state links to "Custom report". | A manager with 2 own and 1 shared report sees 3 rows; the shared row shows its creator and no Delete. Run opens the builder with fresh rows. | `DASHBOARD-REPORTS-SA-03`, design-refs R07 |
| ANL-FR-49 | **Generated-exports history** on the hub (R07 table): accounting exports from `GET …/accounting/exports` (paginated with the server `total`) with provider, range, format, generated on and status (`generating`/`ready`/`failed`/`downloaded`); status refresh, download and re-download follow 13-finance FIN-FR-56/57. The hub stays MANAGER+; for ACCOUNTANT the same list is the "Accounting exports" entry (ANL-FR-37). Sales, GST, expense and inventory exports are streamed and not stored, so they join this list only when BE-DR-14 persists export runs; until then the list is titled "Accounting exports" and makes no claim about quick exports. | Given a `generating` export, the row flips to Ready without reload. Page 2 uses `offset` and the server `total`. Before BE-DR-14, running a sales quick export adds no row; with BE-DR-14, it adds a row that can be re-downloaded. | `DASHBOARD-REPORTS-SA-04`, BE-DR-14, BE-41, design-refs R07 |
| ANL-FR-50 | **"Ask the assistant"** header action (`AGENT_ROLES` with `ai-assistant` on; hidden otherwise): opens a one-line prompt; a typed question is handed off as in ANL-FR-43 and becomes the first message of a new session; with no text it opens a new session with an empty composer. | Given a MANAGER with `ai-assistant` on, asking "Why did revenue drop last week?" opens a new assistant session with that first message. Given `ai-assistant` off, no action renders and no `agent/*` request is made. | `DASHBOARD-REPORTS-SA-05`, `ASSISTANT-SA-03`, design-refs R07, R11 |

### 5.5 Quick exports

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| ANL-FR-28 | Every export is a **server** export downloaded through the 00 §15 URL builder (API base + `/api/v1`, credentials, error body parsed, 401/503 policy applied). | Prod-like split-origin E2E: each export downloads. Lint: no string starting `/api/`. | `DASHBOARD-REPORTS-MF-02`, FE-02, FE-03, GAPS-52 |
| ANL-FR-29 | Export catalogue and gates (capability map): Sales (`orders/export`, MANAGER+, range), GST summary (`tax/export`, MANAGER+ and ACCOUNTANT, range; the ACCOUNTANT entry ships with BE-30, Q67), Expenses (`expenses/export`, MANAGER+, feature `expenses`, range), Inventory (`inventory/export`, MANAGER+, feature `inventory`, snapshot — labelled "Current stock, not period-based"), Team roster (`team/export`, MANAGER+, feature `team`, labelled "Team roster" — never "Staff performance"), Customers (`customers/export`, `CUSTOMER_PII_ROLES` only, labelled "Customer list (contains personal data)" with a confirm). An export whose role or feature is missing is not shown. | Feature `inventory` off: no inventory export. Manager not in `CUSTOMER_PII_ROLES`: no customer export. Customer export asks for confirmation naming PII. | `DASHBOARD-REPORTS-MF-05`, GAPS-53, GAPS-57, pii-and-compliance |
| ANL-FR-30 | Range-based exports send business-timezone dates of the screen range (no `toISOString()` of local midnight). | Asia/Kolkata "October" export sends `2026-10-01`..`2026-10-31`. | `reports` quick-export notes, GAPS-46 |

### 5.6 Report builder

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| ANL-FR-31 | Builder OWN/FO/MGR with `analytics` on; nav entry from Reports. Dimensions and metrics load from the API; load error has retry. | Staff: forbidden; no builder calls. Manager: wizard populated. | `DASHBOARD-REPORTS-BUILDER-MF-04` |
| ANL-FR-32 | Filters use pickers: staff (team list), category (menu categories), payment method (`packages/domain`), order status, sort. Date range business-timezone, inclusive end (sent as `nextDayStart` or per BE-27), ≤ 366 days. | Picking 1–31 Oct includes orders on 31 Oct. `paymentMethod: card` returns card-only rows (after BE-27). | `DASHBOARD-REPORTS-BUILDER-MF-03`, `-MF-05`, `-SA-01`, BE-27 |
| ANL-FR-33 | Run and run-saved are uncached (`POST …/query`, `GET …/saved/:id/run` with no shared cache). | Re-run within 30 s returns the new result after a new order. | `DASHBOARD-REPORTS-BUILDER-MF-01` |
| ANL-FR-34 | Metric labels follow BE semantics: `revenue` = net (after BE-26) else "Gross order value"; `avgOrderValue`/`discountTotal` shown only after the `SUM(DISTINCT)` fix (BE-26 scope), else omitted. `format` (number/currency/percentage) drives formatting. | Before BE fix: AOV and discount metrics not offered. | `DASHBOARD-REPORTS-BUILDER-MF-02` |
| ANL-FR-35 | Saved reports: save `{name, config, isShared}`; delete confirms and is offered only when `createdBy === me`; shared reports show the creator. | Shared report by another user: no Delete. | `DASHBOARD-REPORTS-BUILDER-MF-06` |
| ANL-FR-36 | Result CSV export from the shown result (header, rows, TOTAL row of additive metrics only; no TOTAL for AOV/percentages). | CSV TOTAL row omits AOV. | builder Export CSV |

### 5.7 Accountant entry

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| ANL-FR-37 | ACCOUNTANT nav shows a "Reports" group with GST report (gst_india businesses) and Accounting exports only; analytics, reports and builder are hidden. The GST summary works for ACCOUNTANT (no `tax/settings` call; 13-finance FIN-FR-47). GST CSV export for ACCOUNTANT ships with BE-30 (Q67, decided). | Accountant session: GST report renders with data and exports (with BE-30); analytics nav absent; dashboard revenue KPIs render (Q33). | `DASHBOARD-REPORTS-GST-MF-02`, `-MF-06`, `SETTINGS-ACCOUNTING-SA-01`, BE-30 |

## 6. Data and contracts

| Widget / flow | Endpoint | Contract types |
|---|---|---|
| KPIs | `GET /orders/stats?period|from&to`, `GET /payments/summary?period|date` | `OrderStats` (net revenue via `sumNetRevenue`), `PaymentSummary` |
| Deltas | `GET /analytics/dashboard` (today vs yesterday today) | `AnalyticsDashboard.comparison` |
| Trend | `GET /orders/analytics/revenue-trends?days=1..366` | `RevenueTrendPoint {date, revenue, orders}` |
| Top items | `GET /orders/analytics/top-items?limit&days` or `GET /analytics/top-items` | `TopItem` |
| Payment mix | `GET /analytics/payments?period|from&to` | `{method: PaymentMethod, count, amount, percentage}[]` |
| Hourly / peak | `GET /analytics/hourly?date`, `GET /orders/analytics/peak-hours` | `HourlyBucket` |
| Heatmap | BE-new-ANL-04 | `HeatmapCell {weekday, hour, revenue}` |
| Staff | `GET /analytics/staff` | `StaffPerformance` |
| Forecast / demand | `GET /analytics/predictions/forecast?days`, `GET /analytics/predictions/demand?date` | `ForecastPoint {date, predictedRevenue, confidence}` |
| Report | `GET /analytics/report?period&startDate&endDate`, `GET /analytics/sales` | `FullReport`, `SalesSummary {gross, refunds, net, tax, discount, orders, aov}` (shape after BE-26) |
| Snapshot | `GET /analytics/daily/:date`, `POST /analytics/daily/generate` | `DailyAnalytics` |
| Builder | `GET /analytics/reports/{dimensions,metrics,saved}`, `POST /analytics/reports/query`, `POST/DELETE /analytics/reports/saved[/:id]`, `GET …/saved/:id/run` | `ReportQueryConfig`, `ReportResult`, `SavedReport {createdBy, isShared}` |
| Exports | `GET /{orders,inventory,team,tax,expenses,customers}/export` | file download (00 §15) |
| Tables / team | `GET /tables/stats`, `GET /team/shifts/history` | `TableStats`, `Shift` |

All under `/api/v1/business/:businessId`.

- **Domain constants:** range presets, payment methods, order statuses, report dimensions/metrics keys (diffed against the backend static lists), feature slugs and labels, `CUSTOMER_PII_ROLES`, business-type vocabulary (orders/items for every launch type).
- **Validation:** range schema (`from ≤ to`, ≤ 366 days, business-timezone dates); saved report name non-blank ≤ 100.
- **Client state:** query keys `anl:<widget>:<range>`; range lives in the URL only; no persistence. New orders/refunds (realtime) invalidate `anl:kpis`, `anl:recent`.
- **Realtime:** business room order events (create, status, payment) → refetch live widgets (ANL-FR-15); table events → occupancy.

## 7. States and errors

| Screen | Loading | Empty | Error | Forbidden | Feature disabled | Grace read-only | Offline |
|---|---|---|---|---|---|---|---|
| Biz dashboard | per-widget skeleton | per widget ("No orders yet in this period") | per widget | widget hidden (revenue widgets for STAFF/VIEWER, ANL-FR-38) | widget hidden (tables, team) | n/a (read-only area) | banner; last data with "as of" |
| Analytics | per widget | per widget | per widget | page state | page state | n/a | banner |
| Reports | per section | per section | per section | page state | page state; individual exports hidden | exports still allowed (GET) | exports disabled |
| Builder | wizard skeleton | "No rows for this query" | inline with retry | page state | page state | save/delete disabled (writes) | run disabled |

| Code | Behaviour |
|---|---|
| `FEATURE_DISABLED` | Page or widget feature-disabled state (ANL-FR-08; defensive for `analytics`, which is core). |
| `FEATURE_GRACE_READONLY` | Builder save/delete disabled with billing link; reads continue. |
| `PLAN_FEATURE_REQUIRED` | Upgrade state with plan name (00 §7). |
| `RATE_LIMITED` / 429 | ANL-FR-11. |
| Codeless 403 | Forbidden state (GAPS-20). |
| 400 range | Inline range error (ANL-FR-05). |

## 8. Non-functional requirements

- **Performance:** dashboard above-the-fold KPIs ≤ 1.5 s on 4G; widgets stream in independently; ≤ 10 requests for the above-the-fold cards, with every below-the-fold card (ANL-FR-39..45) requesting its data only when scrolled into view and only if the capability map shows it; charts lazy-loaded as a separate chunk.
- **Charts:** built with EvilCharts for Svelte from `packages/ui` (00 `FND-FR-115`); follow the dataviz skill rules (colour-blind-safe categorical palette, tokens only, light/dark); every chart has a tabular/text alternative (`aria-describedby` summary or data table toggle).
- **Accessibility:** range picker keyboard-operable; chart tooltips reachable by keyboard; KPI deltas announce direction in text, not colour only.
- **Timezone/currency:** all formatting through client-core business-timezone and currency utilities.
- **PII and commercial data:** customer export only for `CUSTOMER_PII_ROLES`; analytics never shows customer identities; revenue never reaches STAFF or VIEWER (ANL-FR-38); no export cached by the SW.
- **Security:** exports use the shared URL builder; no tokens in URLs.

## 9. Edge cases

1. The launch timezone (Asia/Kolkata) has no DST; the range builder stays generic, so a unit test with a DST zone (Europe/London) still checks that the 25-hour day buckets correctly and hourly has two 01:00 rows labelled by offset or merged per server.
2. Range "Today" just after local midnight with no orders → zeros labelled, not an error.
3. Order refunded in a later period than its sale → net revenue reduces the **refund's** period (Q34, matching GST credit-note dating by `refundedAt`); UI shows server values verbatim and the help text says "Refunds reduce the period they were made in".
4. Pending or failed gateway refund → not deducted.
5. `days` boundary: exactly 366 days → allowed; 367 → blocked client-side.
6. A plan downgrade while the page is open → next call returns `PLAN_FEATURE_REQUIRED` → upgrade state (analytics itself can't be turned off, Q35).
7. Saved shared report referencing a deleted staff member → result renders; filter chip shows "Removed staff".
8. Business with multiple currencies in history (currency changed) → amounts render per row currency where provided; totals are what the server returns in the business currency.
9. Franchise manager/viewer (no location access since VIEWER was removed, 2026-10-07) opens a location's analytics → no access.
10. Builder query exceeding the server row limit → show the server's truncation notice if returned; never claim totals cover more than returned rows.

## 10. Changes vs. today

| Today (cite current doc / MF ID) | Rebuild | Why |
|---|---|---|
| One `Promise.all` blanks dashboard/analytics/reports (`BIZ-DASHBOARD-MF-03`, `DASHBOARD-ANALYTICS-MF-01`, `DASHBOARD-REPORTS-MF-04`) | Independent widgets | Resilience |
| Deltas today-vs-yesterday under any range (`BIZ-DASHBOARD-MF-02`) | Real prior period or honest label | Correctness |
| KPI links 404 (`BIZ-DASHBOARD-MF-01`) | Link to analytics or none | Navigation |
| Mixed time bases (`BIZ-DASHBOARD-MF-05`, `DASHBOARD-ANALYTICS-MF-03`) | Business timezone everywhere | Correct days |
| Gross revenue mislabelled net (`DASHBOARD-REPORTS-MF-03`) | Gross/refunds/net, BE-26 | GAPS-29 |
| Stale numbers exported under new period (`DASHBOARD-REPORTS-MF-01`) | Derived from load data | Correct exports |
| Quick exports 404, roster as "performance", PII export to all (`DASHBOARD-REPORTS-MF-02/05`) | Server exports, gated, honest labels | FE-02/03, PII |
| Client PDFs via html2pdf (`DASHBOARD-REPORTS-MF-08`) | Removed until server PDF | Wrong output |
| `analytics` feature enforced nowhere (`DASHBOARD-ANALYTICS-MF-04`) | Core feature, always on; plan limits depth (Q35) | No toggle that does nothing |
| Every member sees revenue on the dashboard | Revenue MANAGER+ and ACCOUNTANT (ANL-FR-38) | Q33 |
| Builder cached runs, ignored `paymentMethod`, exclusive end date (`DASHBOARD-REPORTS-BUILDER-MF-01/03`) | Uncached; BE-27; inclusive | Correct results |
| Accountant errors on GST page, no nav (`DASHBOARD-REPORTS-GST-MF-02/06`) | Accountant reports entry | Accountant persona works |
| Dashboard, analytics and reports hub have no stock, source, expense, activity, reservation or first-run cards; no drill-ins; no saved/generated lists; no assistant entry (`BIZ-DASHBOARD-SA-03`..`-09`, `DASHBOARD-ANALYTICS-SA-03/04`, `DASHBOARD-REPORTS-SA-03/04/05`) | Design-reference additions: low stock, sales by source (BE-DR-02), expenses and net profit, P1 launch checklist from real data, assistant prompt, next reservation, activity feed (BE-DR-09) on the dashboard (ANL-FR-39..45); source split and KPI drill-ins on analytics (ANL-FR-46/47); saved reports, export history and "Ask the assistant" on the hub (ANL-FR-48..50) | design-refs R07–R12, R14 |

## 11. Dependencies and open questions

**Backend dependencies**

| ID | Need | Status |
|---|---|---|
| BE-26 | `/analytics/sales`, `/analytics/report`, report builder use `sumNetRevenue`; fix `SUM(DISTINCT)` for AOV/discount | queued |
| BE-27 | Builder applies `paymentMethod`; inclusive `endDate` | not queued |
| BE-30 | `GET /tax/export` allows ACCOUNTANT | decided (Q67); not queued |
| BE-46 | Bust `@HttpCacheTTL` on writes | not queued |
| BE-new-ANL-01 | `analytics` marked core (always on) in `feature-registry.ts`; keep `@RequireBusinessFeature('analytics')` on analytics, predictions and report-builder controllers | decided (Q35); **not queued** — add to FIX-LOG |
| BE-new-ANL-06 | Revenue fields MANAGER+ and ACCOUNTANT: role on `orders/stats` revenue fields (or a separate operational-stats endpoint), `payments/summary`, `analytics/*`, `orders/analytics/*` | decided (Q33); **not queued** — ANL-FR-38 server enforcement |
| BE-new-ANL-02 | `orders/stats`, `payments/summary`, revenue-trends bucket in the business timezone (ORD-26) | **not queued** (ORD-26 Phase 3) |
| BE-DR-15 | Server-computed net profit (net revenue − approved and paid expenses) for a range, on `analytics/dashboard` or `expenses/summary`, MANAGER+ (`BIZ-DASHBOARD-SA-05`, ANL-FR-41) | queued (FIX-LOG) |
| BE-new-ANL-03 | Current on-duty count endpoint (`BIZ-DASHBOARD-SA-02`) | satisfied by BE-DR-03 (list of active `StaffShift`s per business; its length is the on-duty count), queued (FIX-LOG); workaround in ANL-FR-16 until it ships |
| BE-new-ANL-04 | Range heatmap endpoint (`DASHBOARD-ANALYTICS-SA-01`) | not queued; workaround in ANL-FR-21 |
| BE-new-ANL-05 | Prior-period comparison on `analytics/dashboard` for any range | not queued; workaround in ANL-FR-13 |
| BE-DR-02 | Revenue and order aggregates by order source (POS, online, QR, delivery) (`BIZ-DASHBOARD-SA-04`, `DASHBOARD-ANALYTICS-SA-03`) | queued (FIX-LOG) — ANL-FR-40, ANL-FR-46 |
| BE-DR-09 | Business-scoped audit-log read, MANAGER+ (`BIZ-DASHBOARD-SA-09`) | queued (FIX-LOG) — ANL-FR-45 |
| BE-DR-13 | Reservations "from time" filter for the next upcoming booking (`BIZ-DASHBOARD-SA-08`) | queued (FIX-LOG) — ANL-FR-44 (workaround until then) |
| BE-DR-14 | Persisted history for sales/GST/expense/inventory exports, like accounting exports (`DASHBOARD-REPORTS-SA-04`) | queued (FIX-LOG) — ANL-FR-49 |

**Open questions:** none; all resolved (see [OPEN-QUESTIONS.md](OPEN-QUESTIONS.md)).
- Resolved: Q33 → revenue KPIs are MANAGER+ and ACCOUNTANT only (decided); STAFF see orders, tables and queue (ANL-FR-38).
- Resolved: Q34 → a refund reduces the refund's period, matching GST credit-note dating by `refundedAt`; help text says so (edge case 3).
- Resolved: Q35 → `analytics` is core and always on; plan tier limits report depth (ANL-FR-08).

## 12. Release criteria

- [ ] E2E: seeded refund → dashboard, analytics, reports and builder revenue all net (post BE-26).
- [ ] E2E: business in Asia/Kolkata with server in UTC → 00:30 IST order on the right day in every widget.
- [ ] E2E: role matrix (staff, accountant, viewer, manager, owner) each see exactly the §2 capabilities; no 403 in the network log on any page load.
- [ ] E2E: the Features page has no `analytics` toggle; a plan-excluded report renders the upgrade state.
- [ ] E2E: STAFF dashboards render no money value and make no revenue request; ACCOUNTANT sees revenue KPIs.
- [ ] E2E (split origin): every quick export downloads; customer export only for PII roles.
- [ ] Unit: range builder (presets, 366 cap, inclusive end, DST day).
- [ ] Contract CI diff: dimensions, metrics, payment methods match backend.
- [ ] a11y: axe clean; charts have text alternatives; range picker keyboard-only.
- [ ] Perf: dashboard LCP ≤ 2.5 s on throttled 4G with seeded data.
