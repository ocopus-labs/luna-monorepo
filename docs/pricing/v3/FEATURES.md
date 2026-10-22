# Luna feature inventory (pricing v3 input)

- **Date:** 2026-10-23
- **Code base:** `origin/dev` at `2d3ca9ac` (after #259). Worktree `backend/.claude/worktrees/pricing`.
- **Method:** each feature was checked in code, not only in PR titles or memory notes. Sources:
  - the domain registry (`packages/domain/src/feature-registry.ts`);
  - every API controller, checked for `@RequireBusinessFeature`;
  - service-level `featureGranted` / `enabledFeatures.includes` checks;
  - the web routes under `apps/web/src/routes`;
  - the Prisma models;
  - the merged PR list since 2026-09-15.

## How gating works today

There are three mechanisms. Only the first is the plan.

| Mechanism | Where | What it does |
|---|---|---|
| **Plan grant + business toggle**: "a plan grants, a toggle enables" (D7) | `featureGranted()` in `packages/domain/src/feature-registry.ts`; enforced by `FeatureAccessGuard` (`apps/api/src/lib/common/guards/feature-access.guard.ts`) on `@RequireBusinessFeature('<slug>')`; mirrored in the web by `can()` (`packages/domain/src/can.ts`) through `CapabilityContext.planFeatures` | The slug must be in `Restaurant.enabledFeatures` (otherwise `FEATURE_DISABLED`), and the tier must reach the slug's `minimumTier` (otherwise `FEATURE_NOT_IN_PLAN`). Free gets 2 of the `freePick` slugs. A `planOnly` slug has no toggle. After a downgrade there is a read-only grace window. |
| **Plan limits** | `SubscriptionPlan.maxTeamMembers / maxOrdersPerMonth / aiMessagesPerPeriod`, resolved by `resolveEntitlement` (`apps/api/src/lib/billing/entitlement.ts`) | Seats are checked on invite/accept. Bills are counted inside the order transaction (`consumeOrderQuota`). Assistant messages run through the allowance ledger. `maxLocations` is deprecated and read by nothing. There is **no device, online-order or messaging limit**. |
| **Other** | Service code | Toggle-only checks with no tier check: QR self-order (`customer-order.service.ts`), delivery on public paths (`online-order.service.ts`). The tier check for API keys sits in the service (`api-key.service.ts`). Some things sit behind env kill switches (`AI_TENANT_ENABLE`, `BOOKING_SMS_ENABLE`, `RIDER_SMS_ENABLE`, `WHATSAPP_GUEST_ENABLE`, `RETENTION_ENABLE`). |

- `@RequireFeature` / `SubscriptionGuard` are retired.
- The plan's `features` JSON is display-only (D7). Seed: `apps/api/prisma/seed.ts`. Card text: `apps/web/src/lib/billing/plan-features.ts`. That file still **hides delivery** ("D5"), so delivery never appears on a plan card.

### Current tier map (registry `minimumTier`)

| Tier | Slugs |
|---|---|
| FREE | `pos`, `orders`, `customers`, `analytics`, `tables`, `menu`, `team`, `daily-summary-email` (plus `appointments`, `services`, `memberships`, `classes`, which are deferred at launch) |
| STARTER | `qr-ordering`, `scheduling`, `daily-summary` (WhatsApp), and the Free picks `coupons`, `reservations`, `expenses` |
| GROWTH | `kds`, `inventory`, `loyalty`, `delivery`, `full-analytics` |
| PRO | `campaigns`, `ai-assistant` |
| ENTERPRISE | `api`, `white-label` |

Limits: Free has 300 bills a month and 2 users. Paid plans are unlimited. Assistant messages: Pro 1,000 (trial 150), Enterprise 5,000.

### Legend

| Column | Values |
|---|---|
| **Status** | **built** = shipped and reachable. **partial** = API or part of the flow exists, but something user-facing is missing, simulated, or behind an off flag. **planned** = in a plan doc, not built. |
| **Gate today** | `FREE` / `STARTER` / … = the registry tier of the slug that guards it. **none** = every plan, including Free. **flag** = env kill switch. **role** = role checks only. |
| **Variable cost** | Our marginal cost per use (from `pricing-research/cost-inputs.md`, ex-GST). "—" means negligible: hosting only. |

---

## 1. POS & billing (18)

| # | Feature | What it does | Status | Where | Gate today | Variable cost |
|---|---|---|---|---|---|---|
| 1.1 | Counter POS | Register with item grid, modifiers, variants, combos, notes, sticky order type (dine-in / takeaway / delivery / online app) | built | `pos`, `order`, `menu` | none (core) | — |
| 1.2 | GST invoices | Sequential invoice numbers, exact GST with per-head rounding, HSN on lines, FY from April | built (#153, #235) | `order`, `tax` | none | — |
| 1.3 | Discounts | Item- and bill-level discounts, with manager approval above limits | built | `order`, `manager-approval` | none | — |
| 1.4 | Split bill | Split by item or equally (#237) | built | POS | none | — |
| 1.5 | Hold / park and recall | Park an order and recall it later (#237) | built | POS | none | — |
| 1.6 | Split tender | Cash, card, UPI and other in one bill | built | `payment` | none | — |
| 1.7 | Tips | Tips recorded on payment (#235) | built | `payment` | none | — |
| 1.8 | Service charge | Dine-in service charge, including QR dine-in (#235) | built | `order` | none | — |
| 1.9 | Refunds and GST credit notes | Refunds to the original tender; credit notes in their own series (#154, #235) | built | `payment`, `tax` | none | — |
| 1.10 | Void / cancel controls | Reason codes; line-bound manager approval; invoiced orders locked (#236, #238) | built | `manager-approval`, `order` | none | — |
| 1.11 | Manager approvals | Approval requests by manager PIN, plus remote approval on the owner's phone (NAT-08) | built | `manager-approval` | none | push ≈ ₹0 |
| 1.12 | Cash drawer | Open/close float, no-sale, blind count for staff, drawer history, cash without a drawer handled (#235) | built | `cash-drawer` | none | — |
| 1.13 | Email receipts | Receipt sent by email, plus a printable receipt page | built | `receipt` | none | ₹0.04–0.08 per email |
| 1.14 | WhatsApp receipts | Endpoint returns `RECEIPT_CHANNEL_UNAVAILABLE`; needs an approved Meta template | planned | `receipt` | — | ₹0.115+ per message |
| 1.15 | Customer at the till | Phone lookup and attach. PII is encrypted with a blind index. | built | `customer` | none (core) | — |
| 1.16 | Guest card/UPI payments | Business's own Razorpay / Stripe keys and webhooks; pending-attempt reconciliation | built | `payment-credentials`, `payment/*` | none | gateway fee, paid by the business |
| 1.17 | Staff money visibility | STAFF sees no money totals anywhere; server-enforced | built (#123) | role rules | none (security) | — |
| 1.18 | Global search | Search across orders, menu and customers | built | `search` | none | — |

## 2. Kitchen (5)

| # | Feature | What it does | Status | Where | Gate today | Variable cost |
|---|---|---|---|---|---|---|
| 2.1 | KOT printing | 80 mm KOT from the browser, or ESC/POS from the apps | built | POS, `print` | none | — |
| 2.2 | KOT in Hindi/Marathi | Each printer has its own language; Devanagari is printed as raster lines (#221) | built | `print` | none | — |
| 2.3 | Kitchen display (KDS) | Screen tickets, food types, ready-to-serve, bump | built | `kds` | GROWTH | — |
| 2.4 | Kitchen stations | Items routed to stations and printers | built | `kitchen-station` | GROWTH (`kds`) | — |
| 2.5 | Kitchen-done lifecycle | Kitchen done means served; the table stays occupied until paid or closed by a manager (#234) | built | `order`, `table` | none | — |

## 3. Tables, QR & dine-in (12)

| # | Feature | What it does | Status | Where | Gate today | Variable cost |
|---|---|---|---|---|---|---|
| 3.1 | Floor plan | Rooms with background image, seat-accurate shapes, fixtures, full editor | built | `floor-plan` | FREE (`tables`) | storage (Cloudinary) |
| 3.2 | Table service | Status colours, merge, transfer, move, running bill, prepaid tables (#238) | built | `table` | FREE (`tables`) | — |
| 3.3 | Captain mode | Waiter ordering on phones (an app mode, NAT-04) | built | `/captain`, `lib/captain` | FREE (`tables`) | — |
| 3.4 | QR table ordering | Scan, order, staff accept, kitchen; pay at the end | built (#145) | `qr`, `customer-order` | STARTER (`qr-ordering`; the public path checks the toggle only) | OTP SMS ₹0.16–0.25 if phone verification is on |
| 3.5 | QR anti-abuse | Throttles per guest device, caps, blocklist (`QrBlock`), optional table PIN or "seated" check, phone limit returns 429 (#236) | built | `qr` | STARTER | — |
| 3.6 | Call waiter / ask for bill | Guest service requests sent to staff (#161) | built | `service-request` | STARTER (`qr-ordering`) | push ≈ ₹0 |
| 3.7 | QR stands and short links | Printable stand PDFs; `/t/<code>` links (D1, #216) | built | `qr` | STARTER (`qr-ordering`) | — |
| 3.8 | Reservations (staff) | Book, seat, no-show | built | `reservation` | STARTER, Free pick | — |
| 3.9 | Waitlist | Queue with a public tracker; STAFF see the last 4 digits of the phone only (#259) | built | `waitlist` | STARTER (`reservations`) | SMS if enabled |
| 3.10 | Public order board | "Ready" board on a TV, plus public trackers (#112, #114) | built | `display`, `order` | none | — |
| 3.11 | Guest order approvals | Manager approves void/cancel of online/QR orders; later rounds skip approval (#236) | built | `manager-approval` | none | — |
| 3.12 | Dedicated device mode | Lock a device to one surface: board, KDS or counter (NAT-06) | built | `lib/device` | none | — |

## 4. Online ordering & consumer app (15)

| # | Feature | What it does | Status | Where | Gate today | Variable cost |
|---|---|---|---|---|---|---|
| 4.1 | Separate guest domain | Guest host with same-origin `/api` and host routing (D1, #216) | built | `hosts.ts`, `(store)` | none | — |
| 4.2 | Business home page | Hero, about, hours, contact, Book-a-table and Order buttons (CX2) | built | `storefront`, `customer-order` | none | — |
| 4.3 | Menu and dish pages | Browse menu and hero dish page; menu in en/hi/mr (CX2, #227) | built | `(store)/order*` | none | storage |
| 4.4 | **Online pickup ordering** | Cart, checkout, optional guest sign-in and phone verification, zero commission | built (#64, CX4) | `customer-order/online-order.*` | **none** (only `settings.ordering.onlineOrdering`) | OTP SMS ₹0.16–0.25 per verified guest |
| 4.5 | Orders, receipts, reorder | Tracker as order detail, history filters, reorder with a diff, printable receipt, cart page (CX4) | built | `(store)/account`, `order` | none | — |
| 4.6 | Customer hub and account | `/` hub; a global guest account with orders, addresses, bookings, reviews, notifications, rewards; live-order pill (CX3) | built | `customer-auth`, `(store)/hub`, `(store)/account` | none (platform-level) | — |
| 4.7 | Installable guest app | Guest PWA with a manifest per host (CX3) | built | `(store)` | none | — |
| 4.8 | Guest page customization | Themes/palette, banner, logo/cover, social links, menu link, hours/about, announcement, featured row, live preview (GC1–GC4) | built | `storefront`, Settings › Guest pages | **none** (`STOREFRONT_PLAN_POLICY.requiredFeature = null`) | storage |
| 4.9 | Guest languages | Owner picks which languages guests may choose, and the default (#227) | built | `storefront` | none | — |
| 4.10 | "Powered by Luna" footer | Shown on guest pages; it cannot be removed today (`poweredByRemovable: false`; `poweredByRemovalFeature: 'white-label'`) | partial (removal not wired) | `packages/domain/src/storefront.ts`, `StoreFooter.svelte` | — | — |
| 4.11 | Guest email and web push | Order updates in the order's language; `/account/notifications`; review throttle (CX10) | built | `guest-notify` | none | email ₹0.04–0.08; push ≈ ₹0 |
| 4.12 | Guest SMS / WhatsApp notifications | Built behind flags that are off; hi/mr SMS need DLT registration | partial | `guest-notify` | flag | SMS ₹0.13–0.25; WhatsApp utility ₹0.115 |
| 4.13 | Delivery-app orders | Swiggy/Zomato orders entered at the POS; app GSTIN for GSTR-1 Table 14(b); commission % for net revenue (AG-04). Manual entry, **no API integration**. | partial | `aggregator`, `OnlineAppDialog.svelte` | none (decision D-AG-2) | — |
| 4.14 | Custom domain (D2) | `order.mybrand.in` | planned (parked) | `tmp-inv/domains-plan.md` | — | TLS/DNS, small |
| 4.15 | Online order quota message | Online/QR orders stop at the Free bill limit with "can't take online orders right now" | built | `lib/billing/order-quota.ts` | Free limit | — |

## 5. Delivery (7)

| # | Feature | What it does | Status | Where | Gate today | Variable cost |
|---|---|---|---|---|---|---|
| 5.1 | Zones and fee bands | Distance bands, minimum order, free delivery above a threshold, GST on the fee at the principal rate (CX5) | built | `delivery` | GROWTH | — |
| 5.2 | COD rules | Cash on delivery needs a verified phone by default | built | `delivery` | GROWTH | OTP SMS |
| 5.3 | Drivers and dispatch board | Staff board, drivers, assignment (CX6) | built | `delivery`, `/delivery` | GROWTH | — |
| 5.4 | Rider link page | `/r/<token>` with an offline queue and live location; deactivating a driver revokes the link (CX7) | built | `delivery-tracking` | GROWTH; SMS link behind `RIDER_SMS_ENABLE` | SMS if on |
| 5.5 | Guest live tracking | Tracker map with rider point (CX7) | built | `(store)` | GROWTH | map tiles: OSM free in dev; paid host before scale |
| 5.6 | Address capture | Pin-first address sheet; no geocoding API | built | `(store)` | GROWTH | — |
| 5.7 | Delivery feedback | Private delivery ratings (CX8) | built | `review` | GROWTH (rides delivery) | — |

## 6. Reviews (6)

| # | Feature | What it does | Status | Where | Gate today | Variable cost |
|---|---|---|---|---|---|---|
| 6.1 | Visit reviews | Review sheet after the order; stars and text (CX8/9) | built | `review` | **none** | email/push for prompts |
| 6.2 | Dish thumbs | Thumbs up/down per dish; liked % on the menu | built | `review` | none | — |
| 6.3 | Public reviews page | `/<slug>/reviews`, opt-in in Guest pages › Reviews | built | `review`, `storefront` | none | — |
| 6.4 | Moderation | Staff can hide reviews (hide only); platform admin can restore | built | `review`, `admin-reviews` | none | — |
| 6.5 | Google hand-off | Happy reviewers are sent to the business's Google review page | built | `business-review.service.ts` | none | — |
| 6.6 | Booking reviews | Reviews after a booking (CX11) | built | `review` | none | — |

## 7. Bookings & appointments (5)

| # | Feature | What it does | Status | Where | Gate today | Variable cost |
|---|---|---|---|---|---|---|
| 7.1 | Online table bookings | Slots; OTP-gated create; caps, advisory lock and blocklist; `/b/<token>` tracker; cancel; `.ics` (CX11/12) | built | `online-booking` | STARTER (`reservations`, Free pick) | OTP SMS; booking SMS behind `BOOKING_SMS_ENABLE` |
| 7.2 | Online booking queue | Reservations › online queue with reject/spam; booking QR; Book a table on home | built | `reservation`, Settings › Online bookings | STARTER | — |
| 7.3 | Appointments (salon/spa/clinic) | Appointments, resources, commissions API | partial (deferred at launch) | `appointment`, `resource`, `commission` | FREE but hidden (`LAUNCH_CONFIG.deferredFeatures`) | — |
| 7.4 | Memberships | Gym memberships | planned (registry slug only) | — | deferred | — |
| 7.5 | Classes | Class scheduling | planned (registry slug only) | — | deferred | — |

## 8. Loyalty & CRM (6)

| # | Feature | What it does | Status | Where | Gate today | Variable cost |
|---|---|---|---|---|---|---|
| 8.1 | Customer database | Profiles, visit history, merge, consent; AES-256-GCM + blind index | built | `customer` | none (core) | — |
| 8.2 | Loyalty points | Earn and burn; points on settle (#235) | built | `loyalty` | GROWTH | — |
| 8.3 | Tiers, referrals, promotions | `LoyaltyTier`, `LoyaltyReferral`, `LoyaltyPromotion` | built | `loyalty` | GROWTH | — |
| 8.4 | Guest rewards view | `/account/rewards` with detail, points line on guest pages, show-points setting (CX13) | built | `customer-auth` me/loyalty | GROWTH (rides `loyalty`) | — |
| 8.5 | Customer segments | Saved segments | built | `customer/segmentation` | PRO (`campaigns`) | — |
| 8.6 | Guest identity (EndCustomer) | Cross-business guest identity: phone OTP or Google, sessions | built | `customer-auth` | none | OTP SMS |

## 9. Marketing (4)

| # | Feature | What it does | Status | Where | Gate today | Variable cost |
|---|---|---|---|---|---|---|
| 9.1 | Coupons | Discount codes for the till and online checkout | built | `coupon` | STARTER, Free pick | — |
| 9.2 | Email campaigns | Segments, scheduling, dispatch, unsubscribe, send counters | built | `customer/campaigns` | PRO | ₹0.01–0.07 per send |
| 9.3 | SMS / WhatsApp campaigns | Needs a credit ledger and Meta approval | planned (RECOMMENDATION §5) | — | — | WhatsApp marketing ₹0.86; SMS ₹0.10–0.25 |
| 9.4 | Prepaid message credits | Wallet for SMS/WhatsApp/campaigns | planned | — | — | — |

## 10. Inventory (9)

| # | Feature | What it does | Status | Where | Gate today | Variable cost |
|---|---|---|---|---|---|---|
| 10.1 | Stock items and units | Items, unit conversions, stock levels, low-stock alerts | built | `inventory` | GROWTH | — |
| 10.2 | Recipes / BOM | Recipe lines; automatic deduction on sale | built | `inventory/recipe` | GROWTH | — |
| 10.3 | Stock counts and variance | Counts and variance report (#80/81) | built | `inventory/count` | GROWTH | — |
| 10.4 | Wastage | Wastage log | built | `inventory` | GROWTH | — |
| 10.5 | Prep / production | Production batches | built | `inventory/production` | GROWTH | — |
| 10.6 | Suppliers, POs, GRN | Suppliers, purchase orders, receipts (#82/84) | built | `purchase-order` | GROWTH | — |
| 10.7 | Auto-reorder rules | Rules that raise POs (API + MCP tool) | partial (API; web unconfirmed) | `purchase-order` `auto-reorder/rules` | GROWTH | — |
| 10.8 | Forecast and reorder suggestions | `analytics/predictions` forecast, demand, reorder-suggestions | partial (API only, **no feature gate**, no web UI) | `analytics/predictions` | **none** | — |
| 10.9 | Out-of-stock (86) | Item availability across POS and guest pages | built | `menu`, `CatalogStockState` | none | — |

## 11. Staff (7)

| # | Feature | What it does | Status | Where | Gate today | Variable cost |
|---|---|---|---|---|---|---|
| 11.1 | Team and invitations | Invite, roles (owner / manager / staff / accountant), role floors, removal keeps history | built | `team` | FREE; seat limit 2 on Free | email |
| 11.2 | PINs | Manager PIN; device PIN users for shared tills | built | `team`, `device` | none | — |
| 11.3 | Shift scheduling | Rota, shift templates, leave requests | built | `schedule` | STARTER (`scheduling`) | — |
| 11.4 | Attendance | Clock in/out, overtime log | built | `team-clock.service.ts` (team controller `shifts/clock-in`) | FREE (`team`) | — |
| 11.5 | Staff report | Sales by staff member | built | `analytics` `staff` | GROWTH (`full-analytics`) | — |
| 11.6 | Staff language | Staff UI and server text in the language each staff member picks (#232) | built | i18n | none | — |
| 11.7 | Commissions | Service commissions (salon) | partial (deferred with appointments) | `commission` | deferred | — |

## 12. Finance & tax (10)

| # | Feature | What it does | Status | Where | Gate today | Variable cost |
|---|---|---|---|---|---|---|
| 12.1 | Expenses | Day/month/range views, categories, approvals; staff log their own expenses | built (#74/75) | `expense` | STARTER, Free pick | storage (bills) |
| 12.2 | Profit view | Expenses feed profit on home and trends (roles allowed to see profit) | built | `analytics` | rides `expenses` | — |
| 12.3 | GST summary and export | GST summary, GSTR-1-ready export including Table 14(b), HSN summary | built (#76/77) | `tax` | none | — |
| 12.4 | Tax settings | Regime, rates, history | built | `tax` | none | — |
| 12.5 | E-invoice IRN / e-way bill | Computes the IRN hash only; **no IRP/GSP integration**; results are flagged "simulated" | partial | `tax/einvoice` | none | GSP fee per IRN once real |
| 12.6 | Accounting exports | Tally, Zoho Books, QuickBooks, Xero and generic CSV export files | built | `accounting/providers/*` | none | — |
| 12.7 | Payments ledger | Payments, refunds, settlements view | built | `payment` | none | — |
| 12.8 | Exports page | Finance exports, gated by role | built | `/exports` | role | — |
| 12.9 | Offline invoice numbering | Invoice at sync, time of supply, compact numbers (OFF-05a) | built | `sync` | none | — |
| 12.10 | Platform GST invoices | Our invoices to the business for its plan | built | `platform-invoice` | none | — |

## 13. Reports & analytics (8)

| # | Feature | What it does | Status | Where | Gate today | Variable cost |
|---|---|---|---|---|---|---|
| 13.1 | Home dashboard | Today's sales, orders, open tables, alerts | built | `analytics` | none (core) | — |
| 13.2 | Owner home | Owner view on the phone (NAT-08) | built | `owner-home` | none | — |
| 13.3 | Trends and breakdowns | Trend, breakdown, heatmap, top items, peak hours | built (#94/95) | `analytics`, `order` | GROWTH (`full-analytics`) | — |
| 13.4 | Report builder | Saved reports and exports | built (#96/97) | `analytics/reports` | GROWTH | — |
| 13.5 | Daily summary by email | Yesterday's sales, orders and stock | built | `daily-summary` | FREE | email |
| 13.6 | Daily summary on WhatsApp | The same summary on WhatsApp each morning (#164) | built (needs Meta template approval live) | `daily-summary` | STARTER (plan-only) | ₹0.115 per message ≈ ₹3.5 a month |
| 13.7 | Charts | ECharts rendering, deferred mount (#199, #201) | built | web | — | — |
| 13.8 | Forecasts | See 10.8 | partial | `analytics/predictions` | none | — |

## 14. Devices, offline & hardware (13)

| # | Feature | What it does | Status | Where | Gate today | Variable cost |
|---|---|---|---|---|---|---|
| 14.1 | Installable staff web app | PWA (#151) | built | `apps/web` | none | — |
| 14.2 | Android app | Capacitor app with modes: Counter, Captain, KDS, Owner (NAT-01…13); release cold start 3.7 s | built | `apps/mobile` | none | — |
| 14.3 | Windows desktop app | Tauri app with auto-update (#181) | built | `apps/desktop`, `desktop` | none | — |
| 14.4 | Device pairing | Pairing codes, register, revoke; **no device limit** | built | `device` | FREE (`pos`) | — |
| 14.5 | Thermal printing | Shared ESC/POS layout on Android and desktop; browser 80 mm (#180) | built | `print` | none | — |
| 14.6 | Offline reads | Menu and images cached; warm boot; read-only offline boot (#182–185) | built | `lib/local` | none | — |
| 14.7 | Offline selling | Outbox, replay, review queue, ready-for-offline, offline tenders; personal MANAGER+ devices too (OFF-02…06, OFF-04b) | built | `offline`, `sync` | none (needs Settings › Offline + device PIN) | — |
| 14.8 | Offline approvals | Manager device-PIN approvals offline, within limits of 50 % / ₹2,000 / ₹10,000 (OFF-07) | built | `offline`, `manager-approval` | none | — |
| 14.9 | LAN outlet hub | TLS hub on a Windows PC, mDNS, relay, signed receipts, replica (LAN-01) | built | `device` `:deviceId/hub`, desktop | FREE (`pos`) | — |
| 14.10 | Hub failover | 40 s takeover, domain reducer on the hub, drain-then-handback (LAN-02); Android hub client (NAT-13) | built | desktop, mobile | none | — |
| 14.11 | Staff push | Web push and FCM for staff events | built | `push` | none | ≈ ₹0 |
| 14.12 | Customer-facing display | Second screen facing the guest | not built | — | — | — |
| 14.13 | Hardware sales | We sell no hardware | not offered | — | — | — |

## 15. Multi-outlet (4)

| # | Feature | What it does | Status | Where | Gate today | Variable cost |
|---|---|---|---|---|---|---|
| 15.1 | Many outlets, one account | Outlet switcher; each business has its own plan (per-business billing) | built | `account`, `subscription` | none | — |
| 15.2 | Outlets today strip | Each outlet today on its own clock and currency, money only where the role allows | built | `account` `outlets/today` | none | — |
| 15.3 | Franchise / HQ | Franchise entity, add locations, staff, aggregated analytics, location compare, settings sync, menu template push, audit trail | partial (21 API endpoints; **no `apps/web` UI**; plan card says Enterprise but no plan check) | `franchise` | role only | — |
| 15.4 | Consolidated billing | One invoice for many outlets | not built | — | — | — |

## 16. Integrations (5)

| # | Feature | What it does | Status | Where | Gate today | Variable cost |
|---|---|---|---|---|---|---|
| 16.1 | API keys + MCP server | Machine access for external tools and AI clients (#121/122); about 38 tools in 30 groups | built | `mcp` | ENTERPRISE (`api`, checked in `api-key.service.ts`) | — |
| 16.2 | Payment gateways for guests | Razorpay and Stripe, bring your own keys (see 1.16) | built | `payment-credentials` | none | — |
| 16.3 | Accounting | Tally / Zoho / QuickBooks / Xero files (see 12.6) | built | `accounting` | none | — |
| 16.4 | Delivery apps | Manual entry, not an API integration (see 4.13) | partial | `aggregator` | none | — |
| 16.5 | Google sign-in | Staff (incl. 2FA) and guests | built | auth | none | — |

PostHog (#240–#246) is our own product analytics, not a tenant feature. Its cost is per event to us and does not belong on a plan.

## 17. AI (4)

| # | Feature | What it does | Status | Where | Gate today | Variable cost |
|---|---|---|---|---|---|---|
| 17.1 | Assistant | Chat across modules within the operator's role; tool calls with confirmation; history, feedback, consent | built | `agent` | PRO | Haiku-class ≈ ₹0.04 per message (Sonnet-class ₹0.72) |
| 17.2 | Allowance metering | Per-period ledger; trial 150 messages; usage page | built | `agent-allowance`, Settings › Assistant usage | — | — |
| 17.3 | AI safety | Provider/model catalog; tenant kill switch (`AI_TENANT_ENABLE`, off by default); PII masking | built | `ai`, admin | flag | — |
| 17.4 | AI-native (PRD 20) | Post-launch only | planned | `docs/frontend/prd/20-ai-native.md` | — | — |

## 18. Compliance & security (10)

| # | Feature | What it does | Status | Where | Gate today | Variable cost |
|---|---|---|---|---|---|---|
| 18.1 | DSR ledger | Access, export and erasure with tombstone; public privacy request form; staff export ZIP (#215) | built | `privacy-request` | none | storage |
| 18.2 | Data export | Account and business data export; export token kept out of the URL (#238) | built | `auth/data-export` | none | — |
| 18.3 | Retention | Retention sweeps; 30-day business closing (#214) | built (`RETENTION_ENABLE` off) | `retention` | flag | — |
| 18.4 | Notices and consent | Staff and guest notices; consent records; legal pages (draft) (#213) | built | `business-privacy` | none | — |
| 18.5 | PII encryption | Customer and guest copies encrypted (`v1:<kid>`); staff see the last 4 digits of the phone | built (#212) | `customer`, `guest-notify` | none | — |
| 18.6 | Audit trail | Audit log and tamper-evident chain | built | `audit-integrity` | none | — |
| 18.7 | Breach readiness | Security incidents and notices (#211) | built | `security-incident` | platform | — |
| 18.8 | Account security | 2FA, sessions, step-up, legal-hold step-up | built | auth | none | — |
| 18.9 | Support access | Owner-granted support access; impersonation with audit | built | `account` `support-access`, `admin-impersonation` | none | — |
| 18.10 | Rate limiting | Three-tier throttling; throttles per guest device | built | guards | none | — |

## 19. Support & platform (9)

| # | Feature | What it does | Status | Where | Gate today | Variable cost |
|---|---|---|---|---|---|---|
| 19.1 | Onboarding wizard | Setup wizard, menu templates, cafe default type | built | `onboarding` | none | — |
| 19.2 | UI languages | en/hi/mr across staff, guest, print, email, SMS and push (i18n PR 1–5) | built | `@ocopus/i18n` | none | — |
| 19.3 | Help docs | `docs/help` covers guest pages only | partial | `docs/help` | — | — |
| 19.4 | Support channel | Support email (`PUBLIC_SUPPORT_EMAIL`); no in-app chat, ticketing or SLA | partial | env | — | staff time |
| 19.5 | Announcements | In-app platform banners | built | `announcement` | platform | — |
| 19.6 | Maintenance mode | Maintenance page and guard | built | `maintenance` | platform | — |
| 19.7 | Billing | Razorpay subscriptions, 14-day Pro trial, 7-day grace, usage meters, plan change with proration, GST invoices | built | `subscription` | — | 3.5–5 % gateway fee |
| 19.8 | Platform admin | Businesses, users, subscriptions, plan editor, invoices, revenue/MRR, monitoring, reviews, AI, incidents, audit, webhooks | built | `admin`, `/admin` | platform | — |
| 19.9 | Notifications centre | Staff notification log and recipients | built | `notification` | none | — |

---

## Counts by area

| Area | Built | Partial | Planned / not built | Total |
|---|---|---|---|---|
| POS & billing | 17 | 0 | 1 | 18 |
| Kitchen | 5 | 0 | 0 | 5 |
| Tables, QR & dine-in | 12 | 0 | 0 | 12 |
| Online ordering & consumer app | 11 | 3 | 1 | 15 |
| Delivery | 7 | 0 | 0 | 7 |
| Reviews | 6 | 0 | 0 | 6 |
| Bookings & appointments | 2 | 1 | 2 | 5 |
| Loyalty & CRM | 6 | 0 | 0 | 6 |
| Marketing | 2 | 0 | 2 | 4 |
| Inventory | 7 | 2 | 0 | 9 |
| Staff | 6 | 1 | 0 | 7 |
| Finance & tax | 9 | 1 | 0 | 10 |
| Reports & analytics | 7 | 1 | 0 | 8 |
| Devices, offline & hardware | 11 | 0 | 2 | 13 |
| Multi-outlet | 2 | 1 | 1 | 4 |
| Integrations | 4 | 1 | 0 | 5 |
| AI | 3 | 0 | 1 | 4 |
| Compliance & security | 10 | 0 | 0 | 10 |
| Support & platform | 7 | 2 | 0 | 9 |
| **Total** | **134** | **13** | **10** | **157** |

Cross-references are counted once, in their home area: 10.8 = 13.8; 16.2 = 1.16; 16.3 = 12.6; 16.4 = 4.13. Without them the total is **153 distinct features**.

## What this shows for pricing

1. **Most of what shipped since the ladder was set (2026-10-11) is on every plan, Free included.** That covers:
   - online pickup ordering (4.4);
   - guest page customization (4.8);
   - reviews (6.x);
   - guest notifications (4.11);
   - the consumer app (4.5–4.7);
   - offline selling and offline approvals (14.7–14.8);
   - the LAN hub and failover (14.9–14.10);
   - the native apps (14.2–14.3);
   - attendance (11.4);
   - accounting exports (12.6);
   - forecasts (10.8).

   So Free → paid has few walls beyond 300 bills and 2 users, and Growth → Pro has only campaigns and the assistant.
2. **No device limit exists.** Pairing is gated by `pos` only.
3. **Public guest paths check the toggle, not the tier** (QR self-order, delivery, online ordering). They depend on the expiry job switching features off after a downgrade.
4. **Plan cards are generated from the registry, but they hide delivery**, and they promise "franchise" on Enterprise without any enforcement.
5. **Legally required or safety items are already on every plan:** GST invoices, credit notes, GST/HSN exports, 14(b), DSR/export, 2FA, audit. They must stay there.
