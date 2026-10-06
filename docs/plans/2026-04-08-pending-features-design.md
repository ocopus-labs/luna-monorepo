# Pending Features Design — POS & Billing Platform

**Date:** 2026-04-08
**Approach:** Priority tiers (P0 → P1 → P2 → P3), adapter pattern for external integrations, standard NestJS modules for domain features.

## Corrected Scope

The 2026-04-07 feature audit overstated several gaps. Corrections:

| Audit Claim | Reality |
|---|---|
| No PDF or print | Backend has PDFMake + ESC/POS thermal printing. Frontend has html2pdf.js, Receipt.svelte, ReceiptDialog.svelte, KotPrintView.svelte |
| Only Razorpay | Razorpay + DodoPayments both integrated |
| Only email infra, no templates | 5 email template sets (auth, invoice, subscription, base) via Resend API + BullMQ queue |
| No i18n | Custom i18n utility with 10 currencies, 12 locales |
| No supplier management | Frontend has /inventory/suppliers route |

---

## P0 — Critical for Launch

### P0.1: SMS + Push Notifications

**Backend — `src/modules/notification/`**

```
notification/
  notification.module.ts
  notification.service.ts             # Orchestrator — routes to correct provider
  notification.controller.ts          # Preferences, history endpoints
  config/
    notification.config.ts            # Env-based provider config
  providers/
    notification-provider.interface.ts # sendSms(), sendPush()
    twilio-sms.provider.ts
    firebase-push.provider.ts
  index.ts
```

**Prisma models:**
- `DeviceToken` — stores FCM tokens per user/device, linked to User
- `NotificationLog` — delivery audit trail (type, recipient, status, provider, error)
- Extend existing User preference fields for SMS/push opt-in

**Queue:** Add `sms` and `push` job types to existing BullMQ processor infra in `src/lib/queues/`. Reuse pattern from `email.processor.ts`.

**Frontend:**
- Firebase SDK client for push registration (service worker already exists for PWA)
- Notification preferences toggle in /settings page
- No new routes needed

### P0.2: Stripe + Apple Pay / Google Pay

**Backend — extend `src/modules/payment/`**

```
payment/
  gateways/
    payment-gateway.interface.ts       # createIntent(), confirm(), refund(), handleWebhook()
    razorpay.gateway.ts                # Wrap existing RazorpayService
    stripe.gateway.ts                  # New
  stripe/
    stripe.service.ts
    stripe.controller.ts               # /api/payments/stripe/*
    stripe-webhook.controller.ts       # /webhook/stripe (raw body, signature verify)
  payment.service.ts                   # Updated — gateway selection based on business config
```

**Prisma:** Add `gatewayType` enum (RAZORPAY, STRIPE, DODO) to Payment model. Add `stripeCustomerId` to Customer model.

**Apple Pay / Google Pay:** Handled via Stripe's Payment Request API — no separate integration. Frontend uses Stripe Elements PaymentRequestButton.

**Frontend:**
- `@stripe/stripe-js` dependency
- Payment settings page: Stripe API key config per business
- Update PaymentDialog.svelte to support Stripe payment flow alongside existing Razorpay
- Payment Request Button for Apple Pay/Google Pay on supported devices

### P0.3: Customer Receipt Delivery

**Backend — extend existing payment/order flow**

```
receipt/
  receipt-delivery.service.ts         # Orchestrates email/WhatsApp delivery
  receipt-delivery.controller.ts      # POST /api/orders/:id/send-receipt
  whatsapp/
    whatsapp.provider.ts              # Twilio WhatsApp Business API
```

**Flow:** Order paid → Staff clicks "Send Receipt" → picks channel (email/WhatsApp) → queued via BullMQ → PDF generated (PDFMake exists) → delivered via Resend (email) or Twilio (WhatsApp).

**Prisma:** `ReceiptDelivery` — orderId, channel, recipient, status, sentAt, error.

**Frontend:**
- "Send Receipt" button in ReceiptDialog.svelte — dropdown for email/WhatsApp
- Input for customer phone/email (pre-filled if customer linked to order)
- Delivery status toast

### P0.4: Print Flow Polish

Wiring existing pieces end-to-end:
- Backend: Endpoint that returns thermal-print-ready ESC/POS binary data for a given order
- Frontend: Receipt.svelte → "Print" button → hit print endpoint → send to thermal printer via WebUSB/BLE, or fallback to browser window.print() for PDF
- Ensure PDF email flow works end-to-end (PDFMake generate → attach to email → send via Resend)

---

## P1 — Important for Operations

### P1.1: Staff Scheduling & Roster Management

**Backend — `src/modules/schedule/`**

```
schedule/
  schedule.module.ts
  schedule.service.ts
  schedule.controller.ts
  index.ts
```

**Prisma models:**
- `Shift` — templateId, businessUserId, restaurantId, date, startTime, endTime, breakMinutes, status (scheduled/confirmed/completed/absent), notes
- `ShiftTemplate` — recurring pattern (e.g. "Morning 9-5"), restaurantId
- `LeaveRequest` — businessUserId, type (sick/casual/earned), startDate, endDate, status (pending/approved/rejected), approvedBy, reason
- `OvertimeLog` — businessUserId, shiftId, extraMinutes, rate, approved

Extends existing StaffShift model (clock-in/out already exists) — adds scheduling on top.

**Key endpoints:**
- `POST /api/schedule/shifts` — create/assign shifts (single or bulk)
- `GET /api/schedule/roster?week=2026-W15` — weekly roster view
- `POST /api/schedule/leave-requests` — apply for leave
- `PATCH /api/schedule/leave-requests/:id` — approve/reject
- `GET /api/schedule/conflicts` — detect double-bookings
- `GET /api/schedule/overtime` — overtime report

**Frontend:**
- New route: `[business]/[slug]/team/schedule`
- Weekly roster grid (staff x days)
- Shift assignment drag-and-drop or modal
- Leave request form + approval queue
- Conflict warnings

### P1.2: Delivery Management

**Backend — `src/modules/delivery/`**

```
delivery/
  delivery.module.ts
  delivery.service.ts
  delivery.controller.ts
  delivery-zone.service.ts
  index.ts
```

**Prisma models:**
- `DeliveryDriver` — name, phone, vehicleType, status (available/busy/offline), restaurantId
- `DeliveryZone` — restaurantId, name, polygon (JSON), minOrderAmount, deliveryFee, estimatedMinutes
- `Delivery` — orderId, driverId, zoneId, status (assigned/picked_up/in_transit/delivered/failed), pickupTime, deliveryTime, customerAddress, customerPhone, trackingToken, notes

**Key endpoints:**
- `POST /api/delivery/drivers` — CRUD drivers
- `POST /api/delivery/zones` — define delivery zones with fee/time
- `POST /api/delivery/assign` — assign order to driver
- `PATCH /api/delivery/:id/status` — driver status updates
- `GET /api/delivery/track/:token` — public tracking (no auth)
- `GET /api/delivery/active` — dashboard of active deliveries

**Frontend:**
- New routes: `[business]/[slug]/delivery/drivers`, `delivery/zones`, `delivery/active`
- Driver management page
- Zone editor (table-based minimum, map-based if feasible)
- Active deliveries dashboard with status pipeline
- Public tracking page (extend existing /order/track/ pattern)

### P1.3: Purchase Orders & Vendor Workflow

**Backend — extend `src/modules/inventory/`**

**Prisma models:**
- `Supplier` — name, email, phone, address, restaurantId, paymentTerms, notes (may exist)
- `PurchaseOrder` — supplierId, restaurantId, status (draft/sent/partially_received/received/cancelled), orderDate, expectedDate, totalAmount, notes
- `PurchaseOrderItem` — purchaseOrderId, inventoryItemId, quantity, unitPrice, receivedQuantity
- `AutoReorderRule` — inventoryItemId, supplierId, reorderPoint, reorderQuantity, enabled

**Key endpoints:**
- `POST /api/purchase-orders` — create PO
- `PATCH /api/purchase-orders/:id/send` — mark sent to supplier
- `POST /api/purchase-orders/:id/receive` — receive stock (updates inventory)
- `GET /api/purchase-orders?status=sent` — filter by status
- `POST /api/inventory/auto-reorder/check` — cron-triggered, creates draft POs when stock hits reorder point

**Frontend:**
- New routes: `[business]/[slug]/inventory/purchase-orders`, `inventory/purchase-orders/new`
- PO creation form with item picker from inventory
- PO lifecycle view (draft → sent → received)
- Receiving flow — mark quantities received, auto-update stock
- Auto-reorder rules config in inventory settings

### P1.4: Waiting List / Walk-in Queue

**Backend — `src/modules/waitlist/`**

```
waitlist/
  waitlist.module.ts
  waitlist.service.ts
  waitlist.controller.ts
  waitlist.gateway.ts                  # WebSocket for real-time queue updates
  index.ts
```

**Prisma models:**
- `WaitlistEntry` — restaurantId, customerName, customerPhone, partySize, status (waiting/notified/seated/cancelled/no_show), joinedAt, estimatedWaitMinutes, notifiedAt, seatedAt, notes, trackingToken

**Key endpoints:**
- `POST /api/waitlist` — add to queue
- `PATCH /api/waitlist/:id/notify` — send "your table is ready" (SMS via notification module)
- `PATCH /api/waitlist/:id/seat` — mark seated (links to table session)
- `GET /api/waitlist/active` — current queue with position/wait estimates
- `GET /api/waitlist/track/:token` — public position check (no auth)

**Wait time estimation:** Average of last N seating times for same party size, adjusted by current queue depth.

**Frontend:**
- New route: `[business]/[slug]/tables/waitlist`
- Queue list with drag-to-reorder
- "Notify" and "Seat" action buttons
- Auto-SMS when notified (uses P0 notification module)
- Public tracking page for customers

---

## P2 — Important for Growth

### P2.1: Accounting Integration

**Backend — `src/modules/accounting/`**

```
accounting/
  accounting.module.ts
  accounting.service.ts               # Maps internal data → accounting format
  accounting.controller.ts
  providers/
    accounting-provider.interface.ts   # exportTransactions(), syncAccounts()
    quickbooks.provider.ts
    tally.provider.ts
    xero.provider.ts
    zoho-books.provider.ts
  index.ts
```

**Approach:** Export-first, not real-time sync. Generates standardized files (CSV, JSON, XML) importable into any accounting tool. OAuth-based direct API sync as follow-up.

**Prisma models:**
- `AccountingExport` — restaurantId, provider, dateRange, status (generating/ready/downloaded/failed), fileUrl, format, createdBy

**Key endpoints:**
- `POST /api/accounting/export` — generate export for date range + target system
- `GET /api/accounting/export/:id/download` — download file
- `GET /api/accounting/mappings` — chart of accounts mapping config
- `PUT /api/accounting/mappings` — customize category → account mappings

**What gets exported:** Orders (revenue), payments (receipts), expenses (disbursements), refunds (adjustments), tax collected. Mapped to standard account categories.

**Format per provider:**
- QuickBooks: IIF or CSV
- Tally: XML (Tally Prime format)
- Xero: CSV with Xero column headers
- Zoho Books: CSV with Zoho format
- Generic: Standard CSV for manual import

**Frontend:**
- New route: `[business]/[slug]/settings/accounting`
- Provider selection + account mapping config
- Export wizard: pick date range → pick provider → generate → download
- Export history table

### P2.2: Customer Segmentation & Marketing

**Backend — extend `src/modules/customer/`**

```
customer/
  segmentation/
    segment.service.ts
    segment.controller.ts
  campaigns/
    campaign.service.ts
    campaign.controller.ts
```

**Prisma models:**
- `CustomerSegment` — restaurantId, name, rules (JSON — e.g. {"minOrders": 5, "lastVisitDays": 30, "minSpend": 1000}), autoRefresh, customerCount
- `Campaign` — restaurantId, segmentId, name, channel (email/sms/both), subject, body, status (draft/scheduled/sending/sent/failed), scheduledAt, sentAt, stats (JSON — sent/opened/clicked)
- `CampaignRecipient` — campaignId, customerId, status (pending/sent/delivered/failed/opened), sentAt

**Key endpoints:**
- `POST /api/customers/segments` — create segment with rule builder
- `GET /api/customers/segments/:id/preview` — preview matching customers
- `POST /api/campaigns` — create campaign targeting a segment
- `POST /api/campaigns/:id/send` — trigger send (queued via BullMQ)
- `GET /api/campaigns/:id/stats` — delivery/open stats

**Segment rules engine:** Simple JSON filter evaluated against customer data — order count, total spend, last visit date, tags, average order value. Evaluated via Prisma where clause builder.

**Frontend:**
- New routes: `[business]/[slug]/customers/segments`, `customers/campaigns`
- Segment builder: visual rule builder (field + operator + value, add conditions)
- Campaign composer: pick segment → write message → preview → schedule/send
- Campaign analytics: delivery funnel chart

### P2.3: Advanced Loyalty

**Backend — extend `src/modules/loyalty/`**

**Prisma models:**
- `LoyaltyTier` — restaurantId, name (Silver/Gold/Platinum), minPoints, multiplier, perks (JSON), color
- `LoyaltyReferral` — referrerId, referredCustomerId, status (pending/completed), rewardPoints, completedAt
- `LoyaltyPromotion` — restaurantId, name, type (bonus_points/multiplier/free_item), conditions (JSON), startDate, endDate, active

Extend existing `LoyaltyAccount` with: tierId, lifetimePoints, pointsExpireAt.
Extend existing `LoyaltyTransaction` with: expiresAt, expired (boolean).

**Key endpoints:**
- `POST /api/loyalty/tiers` — configure tier thresholds
- `GET /api/loyalty/accounts/:id/tier` — current tier + progress to next
- `POST /api/loyalty/referrals` — generate referral code
- `POST /api/loyalty/promotions` — create time-bound promo
- Cron job: expire points past expiresAt, downgrade tiers monthly

**Frontend:**
- Extend /settings/loyalty with tier configuration
- Customer loyalty card view: tier badge, progress bar, point expiry warning
- Referral code sharing UI
- Promotion management page

### P2.4: Online Ordering Website

**Backend — extend `src/modules/customer-order/`**

Existing QR ordering handles dine-in. Extend for takeaway/delivery:

**Prisma:** Add to existing Order model: `orderChannel` enum (DINE_IN/TAKEAWAY/DELIVERY/ONLINE). Add `deliveryAddress`, `deliveryNotes` fields.

**Key endpoints:**
- `GET /api/order-online/:slug/menu` — public menu for a business (no auth)
- `POST /api/order-online/:slug/checkout` — place takeaway/delivery order
- `GET /api/order-online/:slug/config` — business hours, delivery zones, minimum order
- Reuse existing order tracking infrastructure

**Frontend — new route group `(order-online)/`:**
- `/order-online/[slug]` — standalone ordering page
  - Business branding (logo, colors, description)
  - Full menu browser with categories, search, modifiers
  - Cart with item customization
  - Checkout: takeaway vs delivery toggle
  - Delivery: address input, zone validation, fee display
  - Payment: Razorpay/Stripe inline
  - Order confirmation + tracking link
- Shareable link for social media, Google listing, etc.
- Reuses ~70% of existing QR ordering components

---

## P3 — Nice-to-Have

### P3.1: Barcode Scanning

**Backend — extend `src/modules/inventory/`**

**Prisma:** Extend InventoryItem with `barcode` (string, indexed), `barcodeFormat` (EAN13/UPC/CODE128). Extend MenuItem with `barcode` for POS scan-to-add.

**Key endpoints:**
- `GET /api/inventory/lookup?barcode=xxx` — find item by barcode
- `GET /api/menu/lookup?barcode=xxx` — find menu item by barcode (POS use)
- `POST /api/inventory/scan-receive` — scan barcode → add to stock (batch mode)

**Frontend:**
- Browser BarcodeDetector API (Chrome/Edge) or polyfill
- Camera-based scanning modal reusable across POS, inventory receiving, stock audit
- USB barcode scanner: global listener for rapid numeric input + Enter

### P3.2: Predictive Analytics

**Backend — extend `src/modules/analytics/`**

**Approach:** Statistical models (weighted moving averages), not ML.

- **Sales forecast:** Weighted moving average over last 4-8 weeks, same-day-of-week weighting
- **Demand prediction per item:** Item-level sales by day-of-week and hour
- **Inventory auto-reorder suggestion:** Current stock / avg daily consumption = days remaining

**Prisma models:**
- `SalesForecast` — restaurantId, date, predictedRevenue, predictedOrders, confidence, generatedAt

**Key endpoints:**
- `GET /api/analytics/forecast?days=7` — revenue + order count forecast
- `GET /api/analytics/demand?date=2026-04-15` — per-item demand prediction
- `GET /api/analytics/reorder-suggestions` — items running low based on consumption rate

**Frontend:**
- Forecast chart on analytics dashboard (actual vs predicted overlay)
- Demand planning table
- Reorder suggestion cards in inventory dashboard

### P3.3: Full i18n

**Approach:** Build on existing `src/lib/utils/i18n.ts`. Add full UI string translation.

**Frontend:**
- Add `paraglide-sveltekit` (compile-time, tree-shakeable)
- `messages/` directory with JSON per locale: en.json, hi.json, es.json, etc.
- Start with English + Hindi, add more as needed
- Extract hardcoded strings incrementally — new features use i18n from day one

### P3.4: Custom Report Builder

**Backend — extend `src/modules/analytics/`**

**Prisma models:**
- `SavedReport` — restaurantId, name, config (JSON — dimensions, metrics, filters, groupBy, sortBy), createdBy, isShared

**Key endpoints:**
- `POST /api/reports/query` — execute ad-hoc report query
- `POST /api/reports/saved` — save report config
- `GET /api/reports/saved/:id/run` — re-run a saved report
- `GET /api/reports/dimensions` — available dimensions
- `GET /api/reports/metrics` — available metrics

**Execution:** Translates report config into Prisma groupBy + aggregate queries. Constrained to known dimensions/metrics for safety.

**Frontend:**
- New route: `[business]/[slug]/dashboard/reports/builder`
- Step-by-step: pick metrics → dimensions → filters → preview
- Save/export via existing CSV/PDF infra

### P3.5: Customer-Facing Waiting Display

**Backend — extend `src/modules/order/`**

**Key endpoint:**
- `GET /api/display/:restaurantId/queue` — public, no auth. Active orders with token numbers + status.

**Frontend — new route `(public)/display/[slug]`:**
- Full-screen TV/tablet display
- Two columns: "Preparing" (yellow) | "Ready" (green)
- Token numbers in large font
- WebSocket auto-refresh (reuse order gateway)
- Auto-remove ready orders after 5 minutes
- Optional sound chime

### P3.6: E-Invoicing Compliance (India)

**Backend — `src/modules/tax/einvoice/`**

```
tax/
  einvoice/
    einvoice.service.ts
    einvoice.controller.ts
    irn-generator.ts                   # Invoice Reference Number generation
    eway-bill.service.ts               # E-way bill for delivery orders
```

**India e-invoicing requirements:**
- IRN: SHA-256 hash of supplier GSTIN + invoice number + financial year. Register with NIC portal via API.
- E-way bill: Required for goods transport above Rs 50,000.
- QR code on invoice: Mandatory for B2C invoices above Rs 500.

**Prisma:** Extend Order with `irn`, `irnGeneratedAt`, `ewayBillNumber`, `einvoiceStatus`.

**Key endpoints:**
- `POST /api/tax/einvoice/generate/:orderId` — generate IRN + register with NIC
- `POST /api/tax/eway-bill/:orderId` — generate e-way bill
- `GET /api/tax/einvoice/status/:orderId` — check registration status

**Frontend:**
- E-invoice status badge on order detail page
- Auto-generate toggle in tax settings
- E-way bill generation button for qualifying delivery orders

---

## Cross-Cutting Concerns

**All new Prisma models** must include `restaurantId` for tenant isolation.

**All new endpoints** go through existing guard chain: AuthGuard → RolesGuard → BusinessAccessGuard.

**All external service calls** (Twilio, Firebase, Stripe, WhatsApp, NIC) go through BullMQ queues for reliability and retry.

**Adapter pattern** applies to: payment gateways, notification providers, accounting exporters. Each has an interface + provider implementations, selected by business config.
