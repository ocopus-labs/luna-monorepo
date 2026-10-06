# RestaurantPro — Multi-Tenant SaaS POS Platform

A production-grade point-of-sale, inventory, and billing platform built for restaurants, salons, gyms, cafés, and other service businesses. Originally designed for restaurants, the system has been generalized through a business-adapter pattern to support multiple business types from a single codebase.

## Overview

RestaurantPro is a monorepo with two deployable applications:

- **`backend/`** — NestJS 11 REST API with Prisma/PostgreSQL, BullMQ queues, WebSocket gateways for real-time order updates, and encrypted per-business payment credentials.
- **`frontend/`** — SvelteKit 2 + Svelte 5 dashboard with Tailwind CSS v4, shadcn-svelte components, PWA support, and a full POS interface.

Both are managed as git submodules under the parent `ocopus` repository which holds shared documentation, implementation plans, and feature audits under `docs/`.

## Feature Matrix

### Point of Sale & Orders
- **Full order lifecycle** — pending → preparing → ready → completed with audit trail
- **Split and merge orders** across tables or tabs
- **KOT (Kitchen Order Ticket)** printing with ESC/POS thermal printer support via WebUSB
- **Offline POS mode** — service worker caching, IndexedDB queue, sync on reconnect
- **Skip-kitchen items** for cold items / bar orders that bypass the kitchen display
- **Multi-payment methods** — Cash, Card, UPI, Net Banking, Wallet, Stripe, Razorpay
- **Split payments** across multiple methods on a single order
- **Refunds** with partial-refund support and audit trail
- **Receipt generation** — PDF via PDFMake, thermal print via ESC/POS encoder, browser print via html2pdf.js
- **Customer receipt delivery** — Email (Resend) and WhatsApp (Twilio Business API)
- **Barcode scanning** — Browser BarcodeDetector API + USB scanner support

### Menu & Inventory
- **Menu management** — items, categories, modifiers, combos, tax codes
- **Item availability** toggles with real-time WebSocket invalidation
- **Bulk operations** — CSV import/export, bulk price updates
- **Inventory tracking** — stock levels, min-stock alerts, expiry tracking
- **Stock transactions** — add, remove, waste, adjust, transfer with full audit
- **Linked menu items** — auto-decrement inventory on order
- **Supplier management** with vendor database and contact info
- **Purchase orders** — create, send, receive, partial receipt handling
- **Auto-reorder rules** — cron-based draft PO generation when stock hits threshold
- **Barcode lookup** — scan-to-add at POS, scan-to-receive at inventory intake

### Tables & Reservations
- **Interactive floor plan** — drag-and-drop table positioning, shape picker (rect/circle/square)
- **Table sessions** — occupied/available status, capacity tracking
- **Reservations** — full lifecycle (pending → confirmed → seated → completed)
- **Waitlist / walk-in queue** — with wait time estimation, SMS notifications via Twilio, public tracking page
- **Table merging** — combine tables for large parties
- **Customer-facing waiting display** — full-screen TV view with "Preparing" / "Ready" columns, audio chimes

### Customers & Loyalty
- **Customer database** with phone/email/address/tags/notes
- **Customer insights** — order frequency, lifetime spend, average order value
- **Loyalty points** — earn/redeem with configurable rates
- **Loyalty tiers** (Bronze/Silver/Gold/Platinum) with point multipliers and perks
- **Point expiry** with daily cron job
- **Referral codes** — customer-generated codes, reward points on completion
- **Promotions** — time-bound campaigns (bonus points, multipliers, free items)
- **Customer segmentation** — rule-based segments (min orders, spend, last visit, tags)
- **Marketing campaigns** — email/SMS/both channels with delivery funnel analytics

### Staff Management
- **Team invitations** with role-based permissions
- **Role hierarchy** — Super Admin > Franchise Owner > Restaurant Owner > Manager > Staff > Viewer
- **Granular permissions** via business-adapter pattern
- **Clock in/out** with shift history
- **Shift scheduling** — weekly roster grid, shift templates, drag-to-assign
- **Leave management** — apply, approve/reject, conflict detection
- **Overtime tracking** with approval workflow

### Kitchen Display System (KDS)
- **Multiple stations** (grill, fryer, cold prep, bar)
- **Category-to-station** assignment
- **Real-time order queue** via Socket.io
- **Order status updates** from kitchen → POS

### Delivery Management
- **Driver management** — name, vehicle, status (available/busy/offline)
- **Delivery zones** — polygon-based with delivery fee and min order amount
- **Active delivery pipeline** — kanban view (pending → assigned → picked_up → in_transit → delivered)
- **Customer tracking page** — public, no-auth, shows driver + ETA
- **Zone matching** — point-in-polygon check for order address validation

### Payments & Financial
- **Per-business payment credentials** — each business configures their own Stripe, Razorpay, and Dodo keys
- **Encrypted credentials** — AES-256-GCM at rest with per-record IV + auth tag
- **Franchise inheritance** — locations can inherit franchise-level credentials via `configSource: franchise/hybrid`
- **Gateway adapter pattern** — pluggable provider interface for Stripe, Razorpay, extensible to others
- **Per-business webhook routing** — `/webhook/stripe/:businessId` and `/webhook/razorpay/:businessId` with per-business secret lookup
- **Cache invalidation** — 5-minute TTL with instant invalidation on credential update
- **Test connection** endpoint that verifies credentials with live API ping
- **GST / tax calculation** per-order with HSN codes and tax category mapping
- **Multi-regime tax** support (GST, VAT, sales tax, HST)
- **Cash drawer** sessions with opening balance, variance tracking, denomination counting
- **Expenses** — categories, approval workflow, recurring expense scheduler
- **E-invoicing compliance (India)** — IRN generation via SHA-256, e-way bill stub, NIC portal integration hooks

### Online Ordering
- **Standalone customer ordering page** at `/order-online/<slug>` (public, no-auth)
- **Full menu browser** with category filters, search, item customization
- **Cart persistence** via sessionStorage
- **3-step checkout** — Details → Confirm → Payment
- **Payment gateway selection** — customers choose between enabled gateways at checkout
- **Stripe 3DS redirect handling** with sessionStorage context restore
- **Razorpay server-side order creation** with signature verification
- **Minimum order enforcement** + delivery zone validation
- **Order tracking** with unique token per order
- **Shareable link + QR code** for businesses to share on social media / print at counter

### Analytics & Reports
- **Real-time dashboard** — revenue, orders, top items, peak hours
- **Predictive analytics** — weighted moving average forecast, demand prediction per item, reorder suggestions based on consumption rate
- **Staff performance** reports
- **Payment method breakdown** with gateway distribution
- **Custom report builder** — pick metrics + dimensions + filters, save queries, export CSV
- **GST / tax reports** with period filters
- **Accounting integration exports** — QuickBooks (IIF), Tally (XML), Xero (CSV), Zoho Books (CSV), Generic CSV

### Multi-Tenant & Franchise
- **Franchise hierarchy** — franchise → multiple restaurants with hierarchical config
- **Config inheritance modes** — `local` (own settings), `franchise` (inherit all), `hybrid` (merge with location overrides)
- **Menu template sync** from franchise to locations
- **Settings propagation** via `syncSettingsToLocations()`
- **Aggregated analytics** across franchise locations
- **Business-adapter pattern** — generic resource names (`operations`, `catalog`, `scheduling`) mapped to business-specific terms (orders/appointments, menu/services, tables/slots)

### Notifications
- **Email** — Resend API with HTML templates (auth, invoice, subscription, campaign)
- **SMS** — Twilio Business API with delivery log and retry
- **Push notifications** — Firebase Cloud Messaging for web/mobile
- **Notification preferences** — per-user opt-in per channel
- **BullMQ queue workers** for async delivery with automatic retries
- **Audit trail** — `NotificationLog` table tracks every send with status

### Platform & Security
- **Authentication** — Better Auth with email/password, Google OAuth, email OTP, TOTP 2FA
- **Session management** — list, revoke, impersonation (super admin)
- **Rate limiting** — 3-tier throttler (3/1s, 20/10s, 100/60s)
- **Audit logging** — every mutation with IP, user agent, user ID, resource
- **Field-level encryption** — AES-256-GCM for PII and credentials, HMAC blind index for searchable encrypted fields
- **Webhook idempotency** — deduplicated via `WebhookEvent` table
- **Input sanitization** — global interceptor strips HTML from request bodies
- **Validation** — class-validator DTOs on every endpoint
- **GDPR compliance** — consent tracking, deletion requests, data export
- **Internationalization** — custom i18n with 12 locales, 10 currencies (English + Hindi complete with 259 strings)

### DevEx
- **Prisma migrations** with auto-generated DBML schema
- **Hot reload** for both backend and frontend
- **Storybook** for component development
- **Playwright** E2E tests
- **PWA** with service worker, offline fallback, install prompt
- **Code splitting** — manual chunks for d3/charts, socket.io, tables, auth
- **Dark mode** with FOUC prevention

## Architecture

### Backend (NestJS 11 + Prisma)

```
backend/src/
├── main.ts                  # Bootstrap: CORS, raw body for webhooks, API prefix
├── app.module.ts            # Root module with 40+ feature modules registered
├── modules/
│   ├── auth/                # Better Auth + data retention
│   ├── business/            # Restaurant CRUD, settings, onboarding
│   ├── franchise/           # Franchise hierarchy + config inheritance
│   ├── menu/                # Items, categories, modifiers, combos
│   ├── order/               # Order lifecycle + WebSocket gateway
│   ├── payment/             # Gateway interface + Stripe/Razorpay implementations
│   ├── payment-credentials/ # Per-business encrypted credentials (NEW)
│   ├── customer-order/      # QR ordering + online ordering (NEW)
│   ├── inventory/           # Stock + supplier management
│   ├── purchase-order/      # PO lifecycle + auto-reorder cron (NEW)
│   ├── delivery/            # Drivers + zones + tracking (NEW)
│   ├── schedule/            # Staff scheduling + leave + overtime (NEW)
│   ├── waitlist/            # Walk-in queue + WebSocket (NEW)
│   ├── notification/        # SMS + push + email orchestrator (NEW)
│   ├── receipt/             # Receipt delivery via email/WhatsApp (NEW)
│   ├── accounting/          # Multi-provider export (NEW)
│   ├── customer/            # Customer DB + segmentation + campaigns (NEW)
│   ├── loyalty/             # Points + tiers + referrals + promotions (NEW)
│   ├── analytics/           # Dashboard + predictions + report builder (NEW)
│   ├── tax/                 # GST + e-invoicing + IRN generation (NEW)
│   ├── table/               # Tables + reservations + sessions
│   ├── kitchen-station/     # KDS stations
│   ├── cash-drawer/         # Cash management sessions
│   ├── expense/             # Expense tracking + recurring scheduler
│   ├── subscription/        # SaaS plans + Dodo billing
│   ├── mail/                # Resend email templates
│   ├── admin/               # Super admin operations
│   └── ...
├── lib/
│   ├── crypto/              # AES-256-GCM field encryption
│   ├── queues/              # BullMQ processors (email, sms, push, outbox)
│   ├── auth/                # Roles, permissions, business adapter
│   └── common/              # Decorators, guards, interceptors, utilities
└── prisma/
    ├── schema.prisma        # 50+ models with multi-tenant scoping
    └── migrations/          # Version-controlled schema changes
```

### Frontend (SvelteKit 2 + Svelte 5)

```
frontend/src/
├── routes/
│   ├── (auth)/                       # Login, register, OTP, 2FA
│   ├── (public)/                     # Landing, display, waitlist/delivery tracking
│   ├── (order)/                      # QR dine-in ordering
│   ├── (order-online)/               # Standalone takeaway/delivery ordering (NEW)
│   └── (protected)/
│       ├── admin/                    # Super admin panel
│       ├── dashboard/                # User account + business switcher
│       ├── franchise/                # Franchise management
│       └── [business]/[slug]/
│           ├── pos/                  # POS interface
│           ├── orders/               # Order management
│           ├── menu/                 # Menu editor
│           ├── inventory/
│           │   ├── stock/
│           │   ├── suppliers/
│           │   └── purchase-orders/  # PO workflow (NEW)
│           ├── tables/
│           │   ├── layout/           # Floor plan editor
│           │   ├── reservations/
│           │   └── waitlist/         # Walk-in queue (NEW)
│           ├── delivery/             # Drivers, zones, active (NEW)
│           │   ├── drivers/
│           │   ├── zones/
│           │   └── active/
│           ├── team/
│           │   └── schedule/         # Staff scheduling (NEW)
│           ├── customers/
│           │   ├── segments/         # Segmentation (NEW)
│           │   └── campaigns/        # Marketing (NEW)
│           ├── kitchen-display/
│           ├── cash-drawer/
│           ├── dashboard/            # Analytics + reports + predictions
│           │   └── reports/builder/  # Custom report builder (NEW)
│           ├── expenses/
│           └── settings/
│               ├── payments/         # Payment settings
│               │   └── credentials/  # Per-business gateway credentials (NEW)
│               ├── online-ordering/  # Online store config (NEW)
│               ├── accounting/       # Accounting exports (NEW)
│               ├── loyalty/          # Tier config + promotions (NEW)
│               └── tax/              # GST + e-invoicing (NEW)
├── lib/
│   ├── api/                          # 35+ typed API client modules
│   ├── components/
│   │   ├── ui/                       # shadcn-svelte base (60+)
│   │   ├── pos/                      # POS components
│   │   ├── global/                   # Layout + shared
│   │   ├── chart/                    # Chart wrappers
│   │   └── data-display/             # Stats + visualizations
│   ├── i18n/                         # Message files (en, hi)
│   └── utils/
└── app.html
```

## Getting Started

### Prerequisites

- **Node.js** 20+ (or Bun)
- **PostgreSQL** 15+
- **Redis** (for BullMQ queues and caching)
- **Resend** API key (for emails) — optional, falls back gracefully
- **Stripe / Razorpay** keys — optional, configurable per-business via UI

### Clone with submodules

```bash
git clone --recurse-submodules https://github.com/your-org/ocopus.git
cd ocopus
```

If you already cloned without submodules:

```bash
git submodule update --init --recursive
```

### Backend setup

```bash
cd backend
npm install
cp .env.example .env  # fill in DATABASE_URL and other vars

# Generate encryption keys for per-business credentials
node -e "console.log('FIELD_ENCRYPTION_KEY=' + require('crypto').randomBytes(32).toString('hex'))"
node -e "console.log('BLIND_INDEX_KEY=' + require('crypto').randomBytes(32).toString('hex'))"
# Paste both into .env

npx prisma generate
npx prisma migrate deploy
npm run seed  # creates super admin
npm run start:dev
```

### Frontend setup

```bash
cd frontend
npm install
npm run dev  # Vite dev server on port 5173, proxies /api to backend
```

### First-time login

The seed script creates a super admin user. Credentials are defined in your backend `.env`:

```
SUPER_ADMIN_EMAIL=admin@example.com
SUPER_ADMIN_PASSWORD=your-secure-password
SUPER_ADMIN_NAME=Admin
```

Visit `http://localhost:5173/login` and sign in.

## Environment Variables

### Backend

| Variable | Required | Description |
|---|---|---|
| `DATABASE_URL` | Yes | PostgreSQL connection string |
| `REDIS_URL` | No | Redis for BullMQ (falls back to localhost:6379) |
| `BETTER_AUTH_SECRET` | Yes | Session encryption key |
| `AUTH_BASE_URL` | Yes | Backend URL (e.g. `http://localhost:3000`) |
| `FRONTEND_URL` | Yes | Frontend URL for CORS |
| `FIELD_ENCRYPTION_KEY` | Yes | 64-char hex for AES-256-GCM (credentials, PII) |
| `BLIND_INDEX_KEY` | Yes | 64-char hex for HMAC (searchable encrypted fields) |
| `RESEND_API_KEY` | No | Resend email — falls back to no-op if missing |
| `MAIL_FROM` | No | Sender email address |
| `CLOUDINARY_*` | No | Image CDN for logos, receipts |
| `STRIPE_SECRET_KEY` | No | Platform-level fallback (per-business is preferred) |
| `STRIPE_WEBHOOK_SECRET` | No | Platform webhook secret |
| `RAZORPAY_KEY_ID` | No | Platform-level fallback |
| `RAZORPAY_KEY_SECRET` | No | Platform-level fallback |
| `DODO_API_KEY` | Yes | Subscription billing (platform-level) |
| `DODO_WEBHOOK_SECRET` | Yes | Dodo webhook signature secret |
| `TWILIO_ACCOUNT_SID` | No | SMS notifications — falls back if missing |
| `TWILIO_AUTH_TOKEN` | No | |
| `TWILIO_FROM_NUMBER` | No | |
| `TWILIO_WHATSAPP_NUMBER` | No | WhatsApp receipt delivery |
| `FIREBASE_PROJECT_ID` | No | Push notifications — falls back if missing |
| `FIREBASE_PRIVATE_KEY` | No | |
| `FIREBASE_CLIENT_EMAIL` | No | |
| `SUPER_ADMIN_EMAIL` | Yes | Seed admin email |
| `SUPER_ADMIN_PASSWORD` | Yes | Seed admin password |

### Frontend

| Variable | Description |
|---|---|
| `PUBLIC_API_BASE` | Backend API base URL (default: `/api`) |
| `PUBLIC_SUPPORT_EMAIL` | Support email shown in UI |
| `PUBLIC_BACKEND_URL` | Optional. Public backend origin for webhook URL display in credentials settings. Leave empty in dev. |

## Activating Features

Many features are disabled by default and require activation per business:

### Online Ordering

1. Navigate to **Settings → Online Ordering**
2. Toggle **Enable Online Ordering**
3. Configure takeaway/delivery toggles, min order amount, accepted payment methods
4. Copy the shareable URL or download the QR code
5. Customers access the store at `/order-online/<business-slug>`

### Payment Gateways (per-business)

1. Navigate to **Settings → Payments → Credentials**
2. For each provider (Stripe, Razorpay, Dodo):
   - Toggle **Enable**
   - Select **Test** or **Live** mode
   - Enter publishable key, secret key, and webhook secret
   - Click **Test Connection** to verify
3. Add the displayed webhook URL to your provider dashboard:
   - Stripe: `https://your-backend.com/webhook/stripe/<businessId>`
   - Razorpay: `https://your-backend.com/webhook/razorpay/<businessId>`

### Notifications

1. Set backend env vars: `TWILIO_*` for SMS, `FIREBASE_*` for push
2. Navigate to **Settings → Notifications** (user preferences)
3. Toggle email/SMS/push per notification type
4. For push: approve browser notification permission prompt

### Delivery Management

1. Navigate to **Delivery → Drivers** — add your delivery team
2. Navigate to **Delivery → Zones** — define delivery areas with fees
3. Orders placed online can then be assigned to drivers

## Documentation

Additional documentation lives in `docs/`:

- `docs/plans/` — Design docs and implementation plans for major features
- `docs/ARCHITECTURE-REVIEW.md` — Full architecture review
- `docs/DATA-COMPLIANCE-AUDIT.md` — GDPR and data compliance audit
- `docs/IMPLEMENTATION-STATUS.md` — Feature completion status
- `docs/MOBILE-NAVIGATION-DESIGN.md` — Mobile UX specs
- `docs/MVP_AUDIT_REPORT.md` — MVP feature audit
- `docs/superpowers/specs/` — Feature specs in structured format

Module-specific docs are in each submodule:
- `backend/README.md` — Backend architecture and module reference
- `backend/docs/guides/` — Setup guides (auth, mail, multi-business)
- `frontend/README.md` — Frontend architecture and component reference

## Contributing

This is currently a single-team project. For internal contributors:

1. Create a feature branch from `main` in both submodules if needed
2. Make changes in the relevant submodule (backend/frontend)
3. Commit in the submodule first, then bump the submodule pointer in the parent repo
4. Open a PR against `main` in each affected repo

See `CLAUDE.md` for conventions used when working with AI assistance.

## License

Proprietary. All rights reserved.
