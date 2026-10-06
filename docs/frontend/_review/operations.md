# Review notes: operations pages (dashboard, reports, orders, POS, KDS, tables, delivery, cash drawer, coupons, reviews)

Scope: the 25 page docs under `current/pages/(protected)/[business]/[slug]/` for `dashboard/**`, `orders/**`, `pos/**`, `kitchen-display/**`, `tables/**`, `delivery/**`, `cash-drawer`, `coupons` and `reviews`. Checked against frontend commit `b6504fd` (committed code; the uncommitted POS edits in the working tree are ignored), `apps/api/src` on `fix/pre-launch-audit`, `docs/api-audit/routes.json` and `FIX-LOG.md` on 2026-10-06.

Rows added: **MF 199** (P0 16, P1 127, P2 56) · **SA 57** (P0 1, P1 14, P2 42).

## Corrections made to the docs

| Doc | Was | Now |
|---|---|---|
| `pos/new-order` | Described the uncommitted working tree: real option ids via `lib/pos/order-payload.ts`, "total unavailable" blocking (`awaitingQuote`), `reconcileRestoredCart` on restore. Line refs were from the working tree. | Describes `b6504fd`: `buildItemsPayload` mints `crypto.randomUUID()` option ids (`+page.svelte:679`), options looked up by name (`:487`), `totalPayment = quote?.total ?? subtotal` (`:400`) with no ordering block, session cart restored unchanged (`:176`). Line refs moved to the committed file. MF rows kept; `POS-NEW-ORDER-MF-22` (re-resolve restored carts) added. |
| `pos/new-order` | Favorite toggle and loyalty redeem named only by path. | Name `menu.ts#addFavorite` / `#removeFavorite` (`:258-273`) and `loyalty.ts#redeemLoyaltyPoints` (`:639`). |
| `orders/[orderId]` | Stripe create-intent/confirm = STAFF, MANAGER, RESTAURANT_OWNER only; Razorpay create-order/verify = no roles. | Both are SUPER_ADMIN through STAFF (`stripe.controller.ts:43,97`, `razorpay.controller.ts:52,115`). Payment dialog rows now name `stripe.ts#createStripeIntent`, `#confirmStripePayment`, `razorpay.ts#createRazorpayOrder`, `#verifyRazorpayPayment`. |
| `orders` (overview) | Revenue drops partially refunded orders until the payments rework lands. | `orders/stats` revenue is already net: completed orders that are `paid`/`partially_refunded`/`refunded`, minus completed refunds (`sumNetRevenue`, `order.service.ts:2808`). The "before refunds" label is what's wrong. `/analytics/sales`, `/analytics/report` and the report builder still sum gross `pricing.total` (`analytics.service.ts:186`). |

## Cross-cutting problems (3+ pages)

| # | Problem | Affected pages | Rebuild requirement |
|---|---|---|---|
| 1 | `userFriendlyError` (`lib/utils/error.ts:25`) or a fixed toast replaces 400/409/503 bodies with status text, so server messages and codes are lost: contract 400s (unknown option, price mismatch), `DISCOUNT_REQUIRES_MANAGER`, `REFUND_REQUIRED`, `GATEWAY_REFUND_PENDING`/`FAILED`, `GATEWAY_METHOD_NOT_MANUAL`, `PAYMENT_NOT_APPLIED`, the self-report 409, duplicate coupon code. | `pos/new-order`, `orders/[orderId]`, `orders/pending-approval`, `coupons`, `reviews`, `kitchen-display/orders` | Show the server message for 400s. Handle each README code by `code`, not by text. |
| 2 | A load failure looks like the empty state. Often a 403 or one failed call inside a `Promise.all` zeroes the whole page, and `error`/`ordersError` is computed but never rendered. | `orders/completed`, `orders/history`, `orders/pending`, `orders/pending-approval`, `orders/[orderId]` (payments failure blanks the order), `dashboard` (`getDashboardStats` has no catch), `dashboard/analytics`, `dashboard/reports` (non-managers get zeros), `dashboard/reports/builder`, `dashboard/reports/gst` (ACCOUNTANT always errors), `pos/transactions`, `kitchen-display/orders`, `kitchen-display/status`, `tables/layout`, `tables/reservations`, `tables/waitlist`, `delivery/active`, `delivery/drivers`, `delivery/zones`, `cash-drawer`, `coupons`, `reviews` | Load independently, show partial data. Separate states for error (retry), forbidden and feature-disabled. |
| 3 | The UI gates on `canModify` (anything but viewer/accountant) or on nothing, while the backend requires MANAGER+ (or owner-only), so buttons 403. | `orders/[orderId]` (refund, e-invoice, credentials), `orders/pending-approval` (no check; `/accept` is MANAGER+), `orders/history` (export), `pos/new-order` (loyalty settings, gateway credentials), `kitchen-display/orders` (VIEWER), `tables/layout` (edit MANAGER+, delete owner-only), `tables/reservations` (delete), `delivery/active` (assign), `delivery/drivers`, `delivery/zones`, `cash-drawer`, `coupons`, `reviews`, `dashboard/analytics` and `reports/*` (nav manager+, route open) | One role map from the backend `@BusinessRoles`. Hide what the role can't do. STAFF-safe reads for gateway availability and loyalty settings need backend work. |
| 4 | Feature gates disagree or aren't enforced. `/delivery` isn't in `ROUTE_FEATURE_MAP`, so a disabled feature 403s `FEATURE_DISABLED` into an empty page. The registry's `analytics` feature is enforced nowhere. Coupons and reviews are nav-gated on `orders`, which no backend route checks. POS `supportsTable` follows the business type, not `enabledFeatures`. | `delivery/active`, `delivery/drivers`, `delivery/zones`, `dashboard/analytics`, `dashboard/reports`, `coupons`, `reviews`, `pos/new-order` | One feature slug per page, enforced on the backend and in the route guard. Handle `FEATURE_DISABLED`, `FEATURE_GRACE_READONLY`, `PLAN_FEATURE_REQUIRED` as states. |
| 5 | `invalidate('app:…')` keys that no load registers, or local `$state` copies that ignore refreshed `data`, make Refresh and post-mutation reloads no-ops. | `orders/completed`, `orders/history`, `orders/pending` (`app:orders`), `delivery/active` (`app:deliveries`), `dashboard/reports` (`$state(data.x)` snapshots: stale numbers exported under a new period, P0), `cash-drawer` | Every mutation names what it refetches. Derive view state from load data. |
| 6 | The 30 s client GET cache (`lib/api/client.ts:74,140`), never cleared by mutations, serves pollers, realtime refetches and post-mutation reads. Server `@HttpCacheTTL` (10-300 s, never invalidated) adds more lag. | `tables/waitlist` (poller ~60 s stale), `pos/new-order` (menu after `menu:published`, favorites, tables through 3 caches), `orders/[orderId]` (receipt deliveries, credentials), `dashboard/reports/builder` (saved-report run), `orders` (stats TTL 15), `dashboard`, `dashboard/analytics`, `tables/layout`, `tables/reservations` | No shared GET cache for pollers or reads after writes (FE §4). Backend cache busting on writes. |
| 7 | Missing or per-call idempotency keys on money writes. `createPayment` mints a fresh key per call, so a retry records twice. Split payment sends none, and the DTO requires one, so every split 400s. Order create has no key, and offline replay re-sends without one. | `pos/new-order` (create, payment, split, offline replay), `orders/[orderId]` (payment, split) | One key per attempt, reused on retry. Backend: add a key to `CreateOrderDto`. |
| 8 | No realtime, or realtime that breaks. The shared socket is torn down on unmount, handlers leak, join acks (`UNAUTHENTICATED`/`FORBIDDEN` since FIX-LOG C1) are ignored, there's no polling fallback on disconnect, and "Live" indicators are hard-coded. | `kitchen-display/orders`, `kitchen-display/status`, `tables/waitlist`, `orders` ("Live queue"), `orders/pending`, `orders/pending-approval` (QR orders filtered out), `orders/[orderId]`, `dashboard`, `tables/layout`, `delivery/active` | One managed connection per business, with ack handling, reconnect refetch and an uncached poll fallback. |
| 9 | Money and revenue are aggregated client-side or from gross queries: page-capped sums (backend default limit 50), `pricing.total` ignoring refunds, a subtotal fallback for tax, and mixed time bases (server-local, outlet timezone, browser UTC). | `orders/completed`, `orders/history`, `pos/transactions`, `cash-drawer`, `pos/new-order` (subtotal as total), `dashboard`, `dashboard/analytics`, `dashboard/reports`, `dashboard/reports/builder`, `dashboard/reports/gst` (month range off by a day in IST; credit notes not shown, P0) | Server aggregates, refund-aware (gross, refunds, net), in the outlet timezone. Backend must align `/analytics/sales`, `/analytics/report` and the report builder with `sumNetRevenue`. |
| 10 | Exports use relative `/api/business/...` URLs (FE-02/03) and aren't role- or feature-gated. | `orders/history`, `dashboard/reports` (all quick exports, including raw customer PII), `dashboard/reports/gst` (client CSV only) | Build URLs from the API base. Gate by role and feature. Use server reports. |
| 11 | Hardcoded INR / `en-IN` / `$` formatting, or no currency formatting. | `cash-drawer`, `coupons`, `reviews`, `delivery/zones`, `dashboard/reports/gst` | Business currency and locale everywhere. |
| 12 | Confirm dialogs with one-way `open` stay stuck after a failed action, and destructive actions have no confirmation. | `orders/pending`, `orders/[orderId]`, `tables/waitlist`, `dashboard/reports/builder` | Two-way dialog state; confirm destructive actions. |
| 13 | Customer PII (phone, address, email) is rendered or entered with no rule against caching or persisting it. | `delivery/active`, `delivery/drivers`, `tables/reservations`, `tables/waitlist`, `dashboard/reports` (customer export) | Never persist PII client-side. PII exports go through `CUSTOMER_PII_ROLES`. |

## lib/api functions in this area

Called but previously unnamed in a doc, now added:

| Function | Caller | Doc |
|---|---|---|
| `table.ts#startTableSession` | `pos/new-order/+page.svelte:795` | `pos/new-order` |
| `razorpay.ts#createRazorpayOrder`, `#verifyRazorpayPayment`, `stripe.ts#createStripeIntent`, `#confirmStripePayment` | `lib/components/pos/PaymentDialog.svelte` (used by `pos/new-order` and `orders/[orderId]`) | both |
| `menu.ts#addFavorite`, `#removeFavorite`, `loyalty.ts#redeemLoyaltyPoints` | `pos/new-order/+page.svelte:264,269,639` | `pos/new-order` |
| `table.ts#bulkCreateTables` | `lib/components/business-setup/tables-setup-step.svelte` only | out of area (`business/setup`); referenced as `TABLES-LAYOUT-SA-04` |
| `reviews.ts#submitReview` | `lib/components/customer-auth/OrderHistoryList.svelte` (customer side) | out of area |

**Dead code** (no caller anywhere in `frontend/src`). Where the backend route exists, the function is referenced as an SA row:

| Function | Backend route | SA row |
|---|---|---|
| `order.ts#addItemsToOrder`, `#updateItemQuantity`, `#removeItemFromOrder`, `#cancelItem` | `POST …/orders/:id/items`, `PATCH …/items/quantity`, `DELETE …/items/:itemId`, `PATCH …/items/:itemId/cancel` | `ORDERS-ORDERID-SA-01` |
| `order.ts#applyDiscount` | `POST …/orders/:id/discount` | `ORDERS-ORDERID-SA-02` |
| `order.ts#transferOrder`, `#mergeOrders`, `#splitOrder` | `POST …/transfer`, `/merge` (MANAGER+), `/split` | `ORDERS-ORDERID-SA-04` |
| `order.ts#deleteOrder` | `DELETE …/orders/:id` (MANAGER+) | none; prefer cancel |
| `order.ts#getOrderByNumber` | `GET …/orders/by-number/:n` | `ORDERS-SA-01` |
| `order.ts#getOrdersByTable` | `GET …/orders/by-table/:tableId` | `ORDERS-PENDING-SA-01` |
| `payment.ts#getRefunds` | `GET …/payments/:paymentId/refunds` | `ORDERS-ORDERID-SA-05` |
| `payment.ts#deletePayment` | `DELETE …/payments/:paymentId` (MANAGER+) | `ORDERS-ORDERID-SA-06` |
| `table.ts#getTableById`, `#getTableByNumber` | `GET …/tables/:id`, `…/tables/number/:n` | `TABLES-LAYOUT-SA-03` |
| `table.ts#addMaintenanceLog` | `POST …/tables/:id/maintenance` (MANAGER+) | `TABLES-LAYOUT-SA-02` |
| `qr.ts#getTableQr` | `GET …/qr/table/:tableId` | `TABLES-LAYOUT-SA-01` |
| `analytics.ts#getStaffPerformance` | `GET …/analytics/staff` (MANAGER+) | `DASHBOARD-ANALYTICS-SA-02` |
| `analytics.ts#getDailyAnalytics`, `#generateDailyAnalytics` | `GET …/analytics/daily/:date`, `POST …/analytics/daily/generate` | `DASHBOARD-REPORTS-SA-01` |
| `dashboard.ts#getPeakHours` | `GET …/orders/analytics/peak-hours` | `DASHBOARD-SA-01` |
| `cash-drawer.ts#getDrawerSession` | `GET …/cash-drawer/:sessionId` (MANAGER+) | `CASH-DRAWER-SA-03` |
| `reviews.ts#getItemReviews` | `GET /order-online/:slug/items/:menuItemId/reviews` (public; storefront use, out of area) | none here |

## Backend items surfaced (for the backend queue)

- `POST /delivery/assign` creates a second `Delivery` row (`delivery.service.ts` assign → `prisma.delivery.create`). Already queued in FIX-LOG; it's the P0 behind `DELIVERY-ACTIVE-MF-01`.
- `/analytics/sales`, `/analytics/report` and report-builder `revenue` sum gross `pricing.total` of every non-cancelled order. They need to match `sumNetRevenue`.
- Report builder: the `paymentMethod` filter is ignored, and `endDate` excludes the end day.
- `CreateOrderDto` has no idempotency key.
- There's no STAFF-readable "enabled gateways + public keys" endpoint or loyalty-settings read.
- Two policies for approving QR orders: `PATCH …/status` is STAFF+, while `POST …/accept` and `/reject` are MANAGER+.
- `GET /tax/export` excludes ACCOUNTANT.
- Delivery zones have no `isActive` in the create DTO and no delete route. Drivers have no delete route.
