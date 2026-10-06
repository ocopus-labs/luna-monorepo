## Operations

| Page | Doc | Summary |
|---|---|---|
| `/dashboard` | [dashboard](dashboard/page.md) | Business overview: period KPIs, live floor status (tables, active orders, staff on duty), recent activity and revenue breakdowns. Every `?feature_disabled=` redirect lands here. |
| `/dashboard/analytics` | [dashboard/analytics](dashboard/analytics/page.md) | Trailing-range analytics: KPIs, cancellation rate, revenue trend, 7-day forecast, peak hours, heatmap, top items, payment mix. Revenue is gross (refunds not netted). |
| `/dashboard/reports` | [dashboard/reports](dashboard/reports/page.md) | Period sales report (summary, tax/discount, daily ledger, reconciliation, top items, staff) with client CSV/PDF. The quick-export CSVs 404 (FE-02, FE-03). |
| `/dashboard/reports/builder` | [dashboard/reports/builder](dashboard/reports/builder/page.md) | 4-step custom report builder (metrics, dimensions, filters, run) with CSV export and saved/shared reports. No nav link. |
| `/dashboard/reports/gst` | [dashboard/reports/gst](dashboard/reports/gst/page.md) | Monthly GST summary by rate slab and HSN with client CSV. Credit notes and net liability are not shown. No nav link. |
| `/orders` | [orders](orders/page.md) | Orders overview: today's KPIs, a short live queue and an approval prompt. Also covers the shared orders tab layout. |
| `/orders/[orderId]` | [orders/[orderId]](orders/%5BorderId%5D/page.md) | Order detail: status, payments (manual, split, Stripe, Razorpay), refunds, the self-report confirm/reject card, receipts, KOT reprint, e-invoice/e-way bill and the activity log. |
| `/orders/completed` | [orders/completed](orders/completed/page.md) | Completed orders (today, yesterday, all) with client-side count and revenue. Capped at 50. |
| `/orders/history` | [orders/history](orders/history/page.md) | Paginated order history with a date range, page-level filters and CSV export (broken, FE-02). |
| `/orders/pending` | [orders/pending](orders/pending/page.md) | Open orders with search, filters, table/card view (localStorage), mark complete and print. |
| `/orders/pending-approval` | [orders/pending-approval](orders/pending-approval/page.md) | Accept/reject queue for online and QR orders. Socket updates with a 30 s poll fallback. QR orders don't arrive live. |
| `/pos/new-order` | [pos/new-order](pos/new-order/page.md) | POS order entry: menu, cart (`pos-cart` in sessionStorage), customer/loyalty, server-quoted totals, offline queue, payment (cash, card, UPI, split, Stripe, Razorpay), receipt/KOT and shortcuts. |
| `/pos/menu` | [pos/menu](pos/menu/page.md) | Legacy URL that 302s to `/menu/items`. |
| `/pos/transactions` | [pos/transactions](pos/transactions/page.md) | Paginated payments list with status/method filters, page search, CSV of the current page and links to orders. |
| `/kitchen-display/orders` | [kitchen-display/orders](kitchen-display/orders/page.md) | KDS ticket queue: start, finish and bulk-start items, complete orders, station filter, sound/toast alerts over the `/orders` socket. |
| `/kitchen-display/status` | [kitchen-display/status](kitchen-display/status/page.md) | Read-only hall board of preparing/ready orders plus orders completed in the last 30 minutes, updated live. |
| `/tables/layout` | [tables/layout](tables/layout/page.md) | Table list: status, seated time and running bill; start or open an order, seat, free, table CRUD, QR codes. The floor-plan editor is parked in code. |
| `/tables/reservations` | [tables/reservations](tables/reservations/page.md) | Booking CRUD: confirm, cancel, delete, optional table, paginated through the URL. |
| `/tables/waitlist` | [tables/waitlist](tables/waitlist/page.md) | Walk-in queue: add, notify by SMS, seat, cancel, no-show. Live over the `/waitlist` socket; the 30 s poll is cache-stale (FE §4). |
| `/delivery/active` | [delivery/active](delivery/active/page.md) | Board of open deliveries: assign a driver, then advance each one to delivered. Unreachable in-app (no nav link). |
| `/delivery/drivers` | [delivery/drivers](delivery/drivers/page.md) | Driver roster: add, edit, activate/deactivate, filter by availability. |
| `/delivery/zones` | [delivery/zones](delivery/zones/page.md) | Delivery zones: polygon as raw JSON, fee, minimum order, ETA. |
| `/cash-drawer` | [cash-drawer](cash-drawer/page.md) | Open a shift with a float, record cash in/out, close with a counted amount (optionally by denomination), and view session history (MANAGER+). |
| `/coupons` | [coupons](coupons/page.md) | Create, edit and delete online-checkout promo codes with eligibility and usage limits. |
| `/reviews` | [reviews](reviews/page.md) | List and delete customer item reviews, with the average rating. |

## Catalog, people & AI

| Page | Doc | Summary |
|---|---|---|
| `/menu/items` | [menu/items](menu/items/page.md) | The catalog landing page. `/menu` and `/services` (service verticals) both 307 here, and labels come from `catalogVocabulary`. Item CRUD, availability, recipes, combos, and booking duration for service verticals. Bulk price is broken (FE-09). |
| `/menu/categories` | [menu/categories](menu/categories/page.md) | Category CRUD, enable/disable, seed defaults, and the "needs kitchen" flag. Reordering is not wired up. |
| `/menu/groups` | [menu/groups](menu/groups/page.md) | Custom item groups shown as POS tabs. |
| `/menu/modifiers` | [menu/modifiers](menu/modifiers/page.md) | Modifier groups and their priced options. Server 60 s cache plus client 30 s cache, so new groups vanish briefly. |
| `/inventory/stock` | [inventory/stock](inventory/stock/page.md) | Stock items, adjustments, movement history, reorder suggestions and predictions. CSV export is broken (FE-02). |
| `/inventory/purchase-orders` | [inventory/purchase-orders](inventory/purchase-orders/page.md) | PO list and lifecycle: draft → sent → received, or cancel. No nav link. |
| `/inventory/purchase-orders/new` | [inventory/purchase-orders/new](inventory/purchase-orders/new/page.md) | Build a PO. **Blocked** because suppliers have no backend (FE-06). |
| `/inventory/suppliers` | [inventory/suppliers](inventory/suppliers/page.md) | Supplier management. **No backend**: every call 404s (FE-06). |
| `/customers` | [customers](customers/page.md) | Customer list with search (substring on name; exact match on phone and email via the blind index), CRUD, stats, insights, and CSV export (FE-02). |
| `/customers/[customerId]` | [customers/[customerId]](customers/%5BcustomerId%5D/page.md) | Profile, orders, and loyalty: points, tier, adjustments, referral. |
| `/customers/segments` | [customers/segments](customers/segments/page.md) | Rule-based segments. The list is shadowed by `customers/:customerId` (FE-10). |
| `/customers/campaigns` | [customers/campaigns](customers/campaigns/page.md) | Email and SMS campaigns. The send is a backend stub, the segment picker is empty (FE-10), and there is no consent filter. |
| `/expenses/daily` | [expenses/daily](expenses/daily/page.md) | Record, approve and reject a day's expenses, and manage categories. `/expenses` 307s here. |
| `/expenses/monthly` | [expenses/monthly](expenses/monthly/page.md) | Read-only month summary. CSV export is broken (FE-02). |
| `/expenses/reports` | [expenses/reports](expenses/reports/page.md) | Date-range analysis with client-side CSV and PDF export. |
| `/team` | [team](team/page.md) | Members: invite, role, suspend, remove, permission editor (can't revoke role defaults), export (FE-02), and clock in/out. |
| `/team/commissions` | [team/commissions](team/commissions/page.md) | Monthly commission report and rates. Gated on `appointments`. |
| `/team/schedule` | [team/schedule](team/schedule/page.md) | Weekly roster, shift templates and leave. The roster feeds appointment availability. |
| `/appointments` | [appointments](appointments/page.md) | Day (by stylist or room) and week diary: availability-driven booking, drag-to-move, status changes, checkout to an order. |
| `/appointments/resources` | [appointments/resources](appointments/resources/page.md) | Chairs, rooms and equipment. Removal is refused once a resource has been used. |
| `/assistant` | [assistant](assistant/page.md) | JAY landing page: new conversation, suggested prompts, and the session sidebar (search, pin, archive, rename, export, delete). |
| `/assistant/[sessionId]` | [assistant/[sessionId]](assistant/%5BsessionId%5D/page.md) | One conversation: streaming chat (`@ai-sdk/svelte`), approval cards for destructive tools, regenerate, edit, branch, rate, and errors mapped by code. |

## Settings

The section tab bar lives in `settings/+layout.svelte` (documented in [settings](settings/page.md)). It shows every section to everyone, with no role, feature or plan filtering.

| Page | Doc | Summary |
|---|---|---|
| `/settings` | [settings](settings/page.md) | General: name, description, logo (saved immediately on its own endpoint), contact, address, flat tax rate, timezone. Save is owner-only on the backend; managers get 403. |
| `/settings/hours` | [settings/hours](settings/hours/page.md) | Weekly open/close per day into `settings.businessHours`. Used by appointment availability (fail-closed) and "open now" (fail-open). Overnight hours can't be entered. |
| `/settings/notifications` | [settings/notifications](settings/notifications/page.md) | Email, SMS and push toggles stored only in localStorage. Nothing reads them, and no device token is registered. |
| `/settings/payment-methods` | [settings/payment-methods](settings/payment-methods/page.md) | Currency and till tenders (`cash`/`card`/`digital`). `settings.paymentMethods` has no consumer, and onboarding writes `upi` instead of `digital`. |
| `/settings/payments` | [settings/payments](settings/payments/page.md) | UPI VPA and merchant name with a QR preview, plus table-QR self-ordering (prepay/postpay). |
| `/settings/payments/credentials` | [settings/payments/credentials](settings/payments/credentials/page.md) | Per-business Stripe, Razorpay and Dodo keys, verify, and webhook URLs `/webhook/{stripe,razorpay}/:businessId` built from `PUBLIC_BACKEND_URL`. No platform-collect fallback. Save and delete are owner-only. |
| `/settings/tax` | [settings/tax](settings/tax/page.md) | Tax regime, registration (validate), region, default rate, invoice numbering, GST/VAT/US options. `settings.serviceCharge` (now taxable) has no UI. |
| `/settings/tax/export` | [settings/tax/export](settings/tax/export/page.md) | Regime-shaped tax report preview and download. CSV is broken (FE-03). Credit notes and net liability aren't shown. |
| `/settings/accounting` | [settings/accounting](settings/accounting/page.md) | Accounting exports for QuickBooks, Tally, Xero, Zoho or generic, plus history. Download is broken in prod (FE-04), and re-download fails once an export is `downloaded`. |
| `/settings/online-ordering` | [settings/online-ordering](settings/online-ordering/page.md) | Storefront on/off, takeaway/delivery, `authEnabled`/`requirePhoneVerification`, minimum order, prep time, payment methods, link and QR. |
| `/settings/kitchen-stations` | [settings/kitchen-stations](settings/kitchen-stations/page.md) | KDS stations with colours and category assignment (one station per category). Gated on `kds` and plan `kitchenDisplay`, which the UI doesn't handle. |
| `/settings/loyalty` | [settings/loyalty](settings/loyalty/page.md) | Points programme, thresholds and multipliers (4-dp bounds), custom tiers and promotions. `pointsExpiryDays` has no field. |
| `/settings/features` | [settings/features](settings/features/page.md) | Enable or disable extras within tier and slot limits, swap flow, grace-period banner. Toggling is owner/super-admin only. Preview-type-change has no UI. |
| `/settings/api-keys` | [settings/api-keys](settings/api-keys/page.md) | MCP API keys: create, rotate, revoke, and a setup guide. Backend: owners and managers only, Enterprise `api` plan, capped scopes, `destructive` owners-only. The page is ungated today. |
| `/settings/assistant-usage` | [settings/assistant-usage](settings/assistant-usage/page.md) | AI assistant messages and tokens per day, "me" vs. "whole business" (owners), daily allowance. No cost figure. |
