# Design references

These are visual references for the rebuild, collected on 2026-10-06. They are **inspiration for layout and interaction patterns**, not specs:
- **The PRDs decide behaviour.** If a reference shows data or an action that no PRD FR or page doc covers, it is only a candidate. Each page doc records it as a `Should add` row, and the row states whether the backend supports it.
- **Visual design** (brand colour, type, density) is decided fresh in `packages/ui`. The brand is still unnamed, so no reference's colour or logo is the target.

Agents can open any image with the Read tool, using the repo path below. The original download paths are kept for traceability only; they live outside the repo and may disappear.

## Rules when adapting a reference

| Reference shows | We do instead | Why |
|---|---|---|
| `$`, US number grouping | `₹` and `en-IN` grouping (`₹1,24,500.00`), via `client-core` formatting | Launch is India-only, INR (FIX-LOG Decisions) |
| "Tax (8%)" as one line | Per-line GST shown as CGST + SGST (or IGST), service charge **taxed** | `priceOrder` order: discount → service charge → per-line GST; "tax the service charge, no exemptions" |
| Totals computed in the browser | Totals come from `POST /orders/quote` | Never trust client amounts (00 money paths) |
| Sign in with Facebook | Google only | PRD 01 non-goals |
| World or country maps | Omit; use zones, outlets or order type instead | India-only launch |
| Hard-coded colours per status | Semantic tokens (`success` / `warning` / `destructive` / `info`) from the status maps in `@ocopus/domain` | Status lists are shared constants |
| Decorative AI widgets (voice mic, mood rating) | Only the assistant entry points PRD 15 defines | No FR for voice or sentiment |
| Badge counts for unread items | Only counts the API returns (e.g. pending approvals, unread notifications) | No client-side counting of paged data (GAPS data freshness) |

## Index

| ID | File | Source (original download) | Pattern | Main PRDs |
|---|---|---|---|---|
| R01 | [R01-shell-sidebar-transactions-table.png](R01-shell-sidebar-transactions-table.png) | `C:\Users\Rohit\Downloads\266834ac10983d8ebf11ca15036a2733.png` | App shell with grouped sidebar; page header with period, export and primary action; KPI cards with deltas; data table; right rail | 00, 03, 13 |
| R02 | [R02-customer-account-order-history.png](R02-customer-account-order-history.png) | `C:\Users\Rohit\Downloads\original-a4104a627d8670333b0da1839d643c42.png` | Customer account with side nav; expandable order cards | 06 |
| R03 | [R03-pos-product-grid-order-panel.png](R03-pos-product-grid-order-panel.png) | `C:\Users\Rohit\Downloads\9c355e5f3b4fbef2eb8365a750260275.png` | POS: category chips, item grid with availability badges, order panel | 03, 08 |
| R04 | [R04-floor-plan-table-details.png](R04-floor-plan-table-details.png) | `C:\Users\Rohit\Downloads\1d32684e670a28f94ed40ac4ec376577.png` | Floor plan with floor tabs and a table details panel | 05, 04, 03 |
| R05 | [R05-mobile-bottom-nav-pill.png](R05-mobile-bottom-nav-pill.png) | `C:\Users\Rohit\Downloads\original-f07af3d639df66da313a3117bfd57043.png` | Mobile bottom navigation (4 slots, "More") | 00 |
| R06 | [R06-mobile-menu-sheet.png](R06-mobile-menu-sheet.png) | `C:\Users\Rohit\Downloads\895f499160e039504d47f671778752d5.png` | Mobile full menu sheet with sections and counts | 00 |
| R07 | [R07-reports-generate-and-list.png](R07-reports-generate-and-list.png) | `C:\Users\Rohit\Downloads\ea448bb527ad57df83cc47959fcf06d7.png` | Reports: quick-generate cards, stats, generated-report list | 14 |
| R08 | [R08-pos-dashboard-kpis-low-stock.jpg](R08-pos-dashboard-kpis-low-stock.jpg) | `C:\Users\Rohit\Downloads\7c9584be8b9f26169d0386fcf43c22d4.jpg` | POS business dashboard: KPIs, orders chart, top sellers, payment mix, low stock, staff on duty | 14, 09, 11 |
| R09 | [R09-sales-dashboard-activity-feed.png](R09-sales-dashboard-activity-feed.png) | `C:\Users\Rohit\Downloads\original-da60000a9c1bec6e2f119b5b44ad9fb0.png` | Analytics dashboard: KPI cards, channel split, top products table, activity feed | 14 |
| R10 | [R10-analytics-top-nav-kpis.png](R10-analytics-top-nav-kpis.png) | `C:\Users\Rohit\Downloads\fe05450007bc3aea49a6c7b0e10de58a.png` | KPI cards with "View details" drill-down; highlighted chart bar; top products | 14 |
| R11 | [R11-bento-dashboard-ask-ai.png](R11-bento-dashboard-ask-ai.png) | `C:\Users\Rohit\Downloads\original-0606ea2e576dcf08407fdfc8fd3fefbb.png` | Bento dashboard with a prominent "ask the assistant" prompt | 15, 14 |
| R12 | [R12-dashboard-team-time-tracker.png](R12-dashboard-team-time-tracker.png) | `C:\Users\Rohit\Downloads\original-1ca571d72aed46b341defcb0bf9a18e1.png` | Dashboard with a hero KPI card, team status list and a clock-in timer | 14, 11 |
| R13 | [R13-settings-section-form-completion.png](R13-settings-section-form-completion.png) | `C:\Users\Rohit\Downloads\original-7e65c536f7d9a59ad97f8ceaf8b10ed2.png` | Settings/wizard: icon rail, section nav with completion %, form with radio cards, Back / Save and continue | 16, 02 |
| R14 | [R14-quick-start-locked-dashboard.png](R14-quick-start-locked-dashboard.png) | `C:\Users\Rohit\Downloads\1829388619cc66644fd9a405e78d7511.png` | Quick-start checklist (1/3) above an empty dashboard; business switcher in the sidebar footer | 02, 14, 00 |
| R15 | [R15-sign-in-split.png](R15-sign-in-split.png) | `C:\Users\Rohit\Downloads\1ddaa42758de4ac8362ebbf19b848d3e.png` | Split sign-in: form on the left, product panel on the right | 01 |
| R16 | [R16-fintech-dashboard-hatched-bars.png](R16-fintech-dashboard-hatched-bars.png) | `C:\Users\Rohit\Downloads\1d60937832a1a7f4028b1737834740f2.png` | Inset app frame on a tinted canvas; big balance figures; hatched bars for pending/secondary data; one saturated accent (lime) | 00, 13, 14 |
| R17 | [R17-dense-analytics-inline-expand.png](R17-dense-analytics-inline-expand.png) | `C:\Users\Rohit\Downloads\2bccc85c17fdfdfba8854098351c20bc.png` | Dense data table with inline row expansion, status pills, KPI strip; inset frame; one accent (orange-red) | 04, 14, 10 |

## Reference notes

### R01: shell, page header, KPI cards, transactions table
- **Shows:**
  - Left sidebar with grouped sections ("Main menu", "Tools"), an assistant entry at the top, a "New" badge, a plan card at the bottom ("Pro plan ends in 10 days, Renew"), and logout.
  - Top bar: global search with a keyboard hint, a context selector ("Main wallet"), notifications, and a user menu.
  - Page header: title and subtitle on the left; period picker ("This month"), Export and the primary action on the right.
  - Three KPI cards, each with a delta against the previous period.
  - A table with category icons, sortable Date/Time columns, signed and coloured amounts, method, a row menu, page size ("Show 20 of 100") and numbered pagination.
  - A right rail with a breakdown chart and a short list.
- **Adopt:**
  - Grouped sidebar driven by the capability map, so groups with no permitted entry disappear.
  - The page-header pattern (title, subtitle, period, Export, one primary action) as the standard list-page header.
  - KPI card with a delta.
  - Table with sort, page size, pagination and a row action menu.
  - Plan card → subscription trial or grace state (PRD 18 billing; 00 grace read-only).
  - Context selector → business/outlet switcher.
- **Adapt:** "Incomes/Expenses" maps to payments vs expenses (PRD 13). Signed amounts become refunds shown negative. Pagination uses server totals.
- **Applies to:**
  - App shell (00): sidebar, top bar, search, notifications, plan card.
  - `pos/transactions`, `expenses/daily`, `expenses/monthly`, `orders/history`, and `dashboard/billing/invoices` (table + header).

### R02: customer account, order history
- **Shows:**
  - Account side nav: details, order history, addresses, payment methods, points, coupons, referral, log out.
  - Search and sort above the list.
  - Order cards with order number, date, a status pill ("Waiting for delivery"), a "Track order" link, item thumbnails and the total.
  - The expanded card lists each item with its options, unit price × quantity, and the line total.
- **Adopt:**
  - Expandable order cards that show the status pill and a tracking link.
  - Item lines listing their modifiers, from the order-item contract.
  - Account sections for profile, addresses, orders, loyalty points and coupons, where the PRD 06 FRs exist.
- **Don't copy:** subscriptions, wishlist, saved payment methods and referral links (no FR or backend).
- **Applies to:** `order-online/[slug]/account`; tracking links to `order/track/[trackingToken]`.

### R03: POS item grid and order panel
- **Shows:**
  - Category chips ("Show all" plus categories), search, and item cards with an image, an availability badge ("Sold out", "Last 5 items", "Available"), price and "Add to cart".
  - Order panel:
    - customer name, an order-type select (Dine in) and a table select;
    - "N items selected" with "Clear all";
    - item lines with modifier tags, a quantity stepper and an Edit/Customise action;
    - a promo row ("Discount 15%", "Change promo");
    - subtotal, tax, discount and total;
    - a primary "Process transaction" button.
- **Adopt:**
  - Category chips, and an item card with an availability badge.
  - An order panel that sets order type and table first.
  - Modifier tags on cart lines, a quantity stepper, and editing a line to change its modifiers.
  - A promo row that opens the coupon or manual-discount flow. The manual discount requires a manager PIN (BE-POS-03).
  - A totals block filled from the quote.
- **Adapt:**
  - The availability badge needs a real source: an item's `isAvailable` flag, or tracked stock if the item links to inventory. Only show "Last N" if the backend exposes the count. Otherwise show just Available or Sold out.
  - The totals order follows `priceOrder`: subtotal → discount → service charge → GST split → total.
- **Applies to:** `pos/new-order`, `pos/menu`; QR and online menus (`order/[slug]/[tableNumber]`, `order-online/[slug]`) for chips and cards.

### R04: floor plan and table details
- **Shows:**
  - Top bar with a store selector and an OPEN status pill, floor tabs (1st floor, 2nd floor, Rooftop), and a status legend (Available, Not available, Reserved).
  - Table shapes with seats. An occupied table shows its running bill and the time since it was seated; a reserved table shows its reservation time.
  - Details panel:
    - an "Unpaid" badge, the guest name, order number, order type and table;
    - a warning that the order is "late served";
    - item lines with quantity, modifiers and a per-item status (Served, In preparation);
    - "Add items", a payment summary (subtotal, member discount, tax, total), and print bill, print and "Payment now" actions.
- **Adopt:**
  - Floor/section tabs, a legend, and table tiles showing status, the open order's amount and elapsed time.
  - A side panel for the selected table's open order, with per-item kitchen status, add items, print and take payment.
  - A business open/closed pill in the shell (from business hours).
- **Adapt:**
  - Sections and floors only exist if the table model has an area or section field. Otherwise one canvas.
  - The "late" warning needs a threshold. Only show it if KDS or prep-time data supports it; otherwise it is a Should-add needing backend work.
  - The discount line shows coupon, loyalty or manual discount as priced, never a client-side percentage.
- **Applies to:** `tables/layout`, `tables/reservations`, `orders/[orderId]`, `pos/new-order` (table pick), and the KDS status pages for per-item status.

### R05: mobile bottom nav
- **Shows:** a floating pill bar with 4 slots (Home, Docs, Tax Genius, More); the active slot is filled.
- **Adopt:** a bottom nav on small screens with at most 4 slots, the last being "More". Pick the slots per role from the capability map, e.g. STAFF: POS, Orders, Tables, More; MANAGER: Dashboard, Orders, POS, More.
- **Applies to:** app shell (00), staff area; the customer storefront may use a cart bar instead.

### R06: mobile menu sheet
- **Shows:** a full-height sheet with the user's identity, a close button, sections ("Menu", "Marketplace"), and items with counts.
- **Adopt:** "More" opens this sheet. It holds the full nav from the capability map, grouped as in the desktop sidebar, plus the business switcher and user identity. Counts only where the API provides them (e.g. pending approvals, active deliveries).
- **Applies to:** app shell (00).

### R07: reports
- **Shows:**
  - Header actions: "Generate custom report" and "Ask Finexa" (assistant).
  - Quick-generate cards (income statement, balance sheet, cash flow, budget vs actual).
  - Stat cards: total, downloaded, scheduled, last generated.
  - A generated-reports table with type, date range, format chips (PDF, Excel), generated-on, status (Ready, Scheduled), a row menu, search, export, filter and pagination.
- **Adopt:**
  - Quick-generate cards for the reports we actually have: sales, GST (GSTR-1/3B export), expenses, and tax export.
  - "Custom report" → report builder (`dashboard/reports/builder`).
  - An assistant entry point in the header.
  - A list of generated or saved reports, but only if the backend persists them.
- **Don't copy:** balance sheet, cash flow and budget vs actual (no FR). Don't show scheduled-report stats unless the backend schedules reports.
- **Applies to:** `dashboard/reports`, `dashboard/reports/gst`, `dashboard/reports/builder`, `expenses/reports`, `settings/tax/export`.

### R08: POS business dashboard
- **Shows:**
  - Top bar: outlet selector, date, and the current role ("As a cashier").
  - KPIs: income, expense, net profit and orders, each with a weekly delta.
  - A daily orders chart with an "Auto update" toggle.
  - Top-selling categories, recent transactions with status (Success, Refunds), and active cashiers ("4 staff on duty").
  - Total products, a payment-method mix chart, and a low-stock alert list.
- **Adopt:**
  - The business dashboard composition: KPIs with deltas; orders over time; top sellers; recent transactions with status; payment-method mix; low stock (inventory low-stock endpoint); staff on duty (clock-in data).
  - A visible current role in the shell.
- **Adapt:**
  - Gate each widget by capability. Expense and profit are MANAGER+. Low stock needs the inventory feature. Staff on duty needs the team/clock feature.
  - "Auto update" is the dashboard polling or socket refresh from PRD 14.
- **Applies to:** `[business]/[slug]/dashboard`, `inventory/stock` (low-stock list), `team/schedule` (on-duty).

### R09: analytics dashboard with activity feed
- **Shows:**
  - KPI cards (revenue, orders, growth, conversion) with deltas and a "…" menu.
  - Earnings vs expenditure bars with a period select, and an activity breakdown (packed, shipped, delivered, invoiced).
  - Sales distribution by channel (website, app, social, in-store).
  - Top products table with stock status badges (In stock, Low stock).
  - A recent activity feed (system and users), and an unread count on Messages.
- **Adopt:**
  - Revenue by channel, mapped to our order sources: POS, online, QR, delivery.
  - Order status breakdown.
  - Top items with a stock badge (where inventory is linked).
  - A recent activity feed sourced from audit logs, only if the role may read them.
- **Don't copy:** conversion rate (no tracking), visitors by country.
- **Applies to:** `dashboard/analytics`, `[business]/[slug]/dashboard`, `admin/analytics` (platform), `franchise/[franchiseSlug]/analytics`.

### R10: KPI cards with drill-down
- **Shows:** top pill navigation; a welcome header with "Export report"; KPI cards with an icon, delta and a "View details" link; a profit chart with one highlighted period and a tooltip; top products; customer orders with a sparkline; sales by country.
- **Adopt:**
  - "View details" on each KPI card, linking to the filtered list behind it (e.g. Refunds → payments filtered to refunds).
  - Chart tooltips with exact INR values.
  - An "Export report" action in the header.
- **Don't copy:** the country map.
- **Applies to:** `dashboard/analytics`, `[business]/[slug]/dashboard`, `franchise/[franchiseSlug]/analytics`, `admin/analytics`.

### R11: bento dashboard with "ask me anything"
- **Shows:**
  - A large "Hey, need help? Just ask me anything!" prompt with a mic button.
  - Date and tasks quick actions.
  - Card and income tiles, a system lock tile, an activity manager with filter chips, and a "how is it going" rating.
- **Adopt:** an assistant prompt entry on the dashboard that opens a new assistant session with the typed question. Only show it if the assistant feature is enabled and the role may use it (PRD 15).
- **Don't copy:** voice input, the mood rating, the "system lock" tile.
- **Applies to:** `[business]/[slug]/dashboard`, `[business]/[slug]/assistant`.

### R12: dashboard with team list and time tracker
- **Shows:**
  - Sidebar with badge counts (Tasks 12+); search with ⌘F; "Add project" and "Import data".
  - A highlighted hero KPI card plus three KPI cards with a drill-in arrow.
  - Bar analytics, a reminder card with "Start meeting", a team list with per-person status (Completed, In progress, Pending), a progress gauge, and a time tracker with pause and stop.
- **Adopt:**
  - The hero KPI card (today's sales) and drill-in arrows.
  - A team list with each person's live status (clocked in, on break, off) from clock data.
  - A clock-in/out widget for the signed-in staff member (PRD 11 clock).
  - Next reservation as the "reminder" card (PRD 05).
- **Applies to:** `[business]/[slug]/dashboard`, `team`, `team/schedule`.

### R13: settings section with completion
- **Shows:**
  - An icon rail, a page title with a back link, a secondary section nav with a completion meter (40%), and a form card with a header.
  - In the form: a prefixed URL input, a chip input with a limit (2/5, "max 5 with your current plan"), a text field, a select with an info tip, a radio-card group, and an "Upgrade plan" badge on a gated option.
  - A footer with Back and "Save and continue".
- **Adopt:**
  - The settings shell: section nav plus one form card per section, with a sticky footer for save.
  - Plan-gated options shown with an upgrade badge (00 upgrade prompts).
  - Limits shown with their count.
  - Radio cards for mutually exclusive modes (e.g. tax regime, order acceptance mode).
  - A completion meter for setup readiness (payments readiness, PRD 16).
- **Applies to:** `settings` and every `settings/*` page; the `business/setup` wizard (step nav, Back / Save and continue); `franchise/setup`, `franchise/[franchiseSlug]/settings`.

### R14: quick start and locked empty dashboard
- **Shows:**
  - A "1/3 Quick start" checklist of step cards (create profile ✓, verify business, add a director), each with a status and a "Continue" link, plus a "Continue verification" button.
  - Quick actions (share link, send invoice, add customer, add booking) disabled until setup is done.
  - Empty KPI tiles with "No data here yet — complete your onboarding to unlock your dashboard".
  - A business switcher in the sidebar footer (name + role), a support link and a plan badge ("Basic").
- **Adopt:**
  - A post-setup checklist on the dashboard for incomplete launch essentials, e.g. add menu items, set tax/GSTIN, connect payments, set hours, add tables, invite team. Each step's state comes from real data or the payments-readiness endpoint, never a stored flag the client sets.
  - A purposeful empty dashboard state with a single next action.
  - The business switcher in the sidebar footer showing name and role.
  - A plan badge in the top bar.
- **Adapt:** KYB and director steps don't exist; use our setup steps. Quick actions map to new order, add menu item, share the online-ordering link (when enabled) and add reservation.
- **Applies to:** `[business]/[slug]/dashboard` (first run), `business/setup`, `dashboard` (business list, no business yet), app shell.

### R15: split sign-in
- **Shows:**
  - On the left: logo, heading, email and password, "Remember me", "Forgot password?", a primary "Sign in", "or continue with" Google and Facebook, and a "Don't have an account? Sign up" footer.
  - On the right: a product panel with a headline, a carousel and a product screenshot.
- **Adopt:**
  - A split layout: the form on the left, a product panel on the right that is hidden on mobile.
  - Forgot password goes to the email-OTP reset.
  - Google only.
  - The sign-up link.
  - The 2FA step and the verify-email notice reuse the same frame.
- **Adapt:** "Remember me" only if Better Auth session config supports a short vs long session; otherwise omit it.
- **Applies to:** `(auth)/login`, `(auth)/register`, `(auth)/forget-password`, `(auth)/reset-password`, `(auth)/verify-email`.

### R16: fintech dashboard with hatched bars
- **Shows:**
  - The app sits as an inset, rounded surface on a light grey canvas. The sidebar and the main area are separate planes.
  - Balance figures are large and tabular, with small muted labels.
  - Bars for "other" or pending values are hatched, not solid.
  - A single saturated accent (lime) marks the selected or important value.
  - Quick-action icon buttons, a row of avatars, and a transaction list with status text.
- **Adopt:**
  - **App frame:** a tinted canvas with an inset surface (`bg-canvas`, `AppFrame`), and the sidebar as its own plane.
  - **Hatched fills** for pending or secondary data (`hatch` utility; `Progress hatched`; the evilcharts dither).
  - **Big numerals** against small labels.
- **Adapt:**
  - Our accent is the palette primary, not lime.
  - Money is in ₹ with en-IN grouping.
  - No credit-card art.
- **Applies to:** app shell, dashboards (PRD 14), finance (PRD 13), the setup progress panel.

### R17: dense analytics with inline row expansion
- **Shows:**
  - A strip of compact KPI figures with deltas.
  - A trend chart.
  - A dense table (about 13 px rows) with status pills. One row expands inline to show details and actions (score ring, notes, primary action), without navigating away.
  - Everything sits inside an inset frame.
- **Adopt:**
  - **Dense, crafted rows** with status pills, and inline expansion for detail instead of a modal or a new page.
  - The KPI strip as plain figures, not boxed stats.
- **Adapt:** rows keep the 44 px minimum touch height on touch layouts. Dense 32 px rows are only for pointer-first desktop tables.
- **Applies to:** orders and history tables (PRD 04), reports (PRD 14), customers (PRD 10).

## Page → reference map

| Page (under `current/pages/`) | Refs |
|---|---|
| App shell (`current/global/app-shell.md`, PRD 00) | R01, R05, R06, R08, R12, R14 |
| `(auth)/login`, `register`, `forget-password`, `reset-password`, `verify-email` | R15 |
| `(protected)/business/setup` | R13, R14 |
| `(protected)/dashboard` (business list) | R14 |
| `(protected)/dashboard/billing`, `billing/invoices`, `billing/usage` | R01, R13 |
| `(protected)/dashboard/settings`, `dashboard/security` | R13 |
| `[business]/[slug]/dashboard` | R08, R09, R10, R11, R12, R14 |
| `[business]/[slug]/dashboard/analytics` | R09, R10 |
| `[business]/[slug]/dashboard/reports`, `reports/gst`, `reports/builder` | R07 |
| `[business]/[slug]/pos/new-order`, `pos/menu` | R03, R04 |
| `[business]/[slug]/pos/transactions` | R01 |
| `[business]/[slug]/orders`, `orders/history`, `orders/completed`, `orders/pending`, `orders/pending-approval` | R01 |
| `[business]/[slug]/orders/[orderId]` | R04 |
| `[business]/[slug]/kitchen-display/orders`, `kitchen-display/status` | R04 |
| `[business]/[slug]/tables/layout` | R04, [tables/T01–T06, T12](tables/) |
| `[business]/[slug]/tables/reservations` | R04, R12, [tables/T07, T08](tables/) |
| `[business]/[slug]/tables/waitlist` | [tables/T05, T09–T11](tables/) |
| `[business]/[slug]/inventory/stock` | R08, R09 |
| `[business]/[slug]/expenses/daily`, `expenses/monthly` | R01 |
| `[business]/[slug]/expenses/reports`, `settings/tax/export` | R07 |
| `[business]/[slug]/team`, `team/schedule` | R12, R08 |
| `[business]/[slug]/assistant` | R11 |
| `[business]/[slug]/settings` and `settings/*` | R13 |
| `(order)/order/[slug]/[tableNumber]`, `order-online/[slug]` | R03 |
| `order-online/[slug]/account` | R02 |
| `(protected)/franchise/[franchiseSlug]/analytics`, `admin/analytics` | R09, R10 |
| `(protected)/franchise/setup`, `franchise/[franchiseSlug]/settings` | R13 |

## Charts

Every chart in these references (R01 breakdown, R08 orders line and payment-mix bars, R09 grouped bars and gauge, R10 highlighted bar and sparkline, R12 bars and progress gauge) is built with **EvilCharts for Svelte** from `packages/ui` (PRD 00 `FND-FR-115`):
- Port: [`evilcharts-sv`](https://github.com/mielsense/evilcharts-sv); docs: [charts.miel.my](https://charts.miel.my/docs); original: [evilcharts.com](https://evilcharts.com/docs).
- Mapping:

| Ref chart | EvilCharts type |
|---|---|
| Line or area series | Area or Line |
| Grouped or highlighted bars | Bar |
| Gauges | Radial |
| Breakdowns | Pie/Donut |

The bubble chart in R01 has no EvilCharts type, so use a donut instead.
- Use the hatched "dither" style only for secondary or comparison series.
- Colours always come from `--chart-n` tokens.
