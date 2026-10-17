# Luna — API

REST API server for Luna, the multi-tenant POS & billing platform made by Ocopus Labs. Built with NestJS 11, Prisma, PostgreSQL, BullMQ, and encrypted per-business credentials.

## Tech Stack

- **Framework**: NestJS 11 + TypeScript
- **Database**: PostgreSQL 15+ with Prisma ORM (v6)
- **Queues**: BullMQ + Redis for async jobs (email, SMS, push, campaigns, outbox)
- **Cache**: Redis via `cache-manager` with in-memory fallback
- **Auth**: Better Auth (sessions, OAuth, email OTP, TOTP 2FA, admin impersonation)
- **Payments**:
  - **Stripe** — international cards, Apple Pay, Google Pay (per-business credentials)
  - **Razorpay** — India (UPI, cards, wallets, net banking) (per-business credentials)
  - **Dodo Payments** — platform subscription billing
- **Email**: Resend API with HTML templates
- **SMS / WhatsApp**: Twilio
- **Push**: Firebase Cloud Messaging
- **Real-time**: Socket.io (order updates, waitlist, kitchen display)
- **Scheduling**: `@nestjs/schedule` (cron jobs for expiry, forecasts, auto-reorder)
- **Rate Limiting**: `@nestjs/throttler` (3-tier: short/medium/long)
- **PDF**: PDFMake (invoices, receipts, reports)
- **Thermal Printing**: `@point-of-sale/receipt-printer-encoder` (ESC/POS)
- **Excel**: ExcelJS (exports)
- **Encryption**: AES-256-GCM field encryption for PII and credentials

## Getting Started

### Prerequisites

- Node.js 24 (see the repo-root `.nvmrc`) and pnpm 10 (`corepack enable`)
- PostgreSQL 15+
- Redis (optional but recommended — falls back to in-memory)
- A [Resend](https://resend.com) API key (optional — emails fall back gracefully)

### Setup

```bash
# From the repository root: installs every workspace package
pnpm install
cd apps/api

# Copy env and fill in your values
cp .env.example .env

# Generate encryption keys for credential storage
node -e "console.log('FIELD_ENCRYPTION_KEY=' + require('crypto').randomBytes(32).toString('hex'))" >> .env
node -e "console.log('BLIND_INDEX_KEY=' + require('crypto').randomBytes(32).toString('hex'))" >> .env

# Generate Prisma client (no longer a postinstall step)
pnpm db:generate

# Apply all migrations (34+ migrations)
pnpm exec prisma7 migrate deploy

# Seed the database (creates super admin from env vars)
pnpm seed

# Start dev server (port 3000)
pnpm start:dev
```

### Scripts

| Command | Description |
|---------|-------------|
| `pnpm start:dev` | Hot-reload development server |
| `pnpm build` | Compile TypeScript to `dist/` |
| `pnpm start:prod` | Production server (requires prior `build`) |
| `pnpm lint` | ESLint, check only |
| `pnpm lint:fix` | ESLint with auto-fix |
| `pnpm typecheck` | `tsc --noEmit` over src, test and prisma |
| `pnpm db:generate` | Generate the Prisma client |
| `pnpm format` | Prettier formatting |
| `pnpm test` | Jest unit tests |
| `npm run test:e2e` | End-to-end tests |
| `pnpm test:cov` | Test coverage report |
| `pnpm seed` | Seed database with super admin |
| `pnpm exec prisma7 migrate dev --name <name>` | Create a new migration |
| `pnpm exec prisma7 migrate deploy` | Apply pending migrations (production) |
| `pnpm exec prisma7 studio` | Open Prisma Studio GUI |

## Environment Variables

### Core

| Variable | Required | Description |
|---|---|---|
| `DATABASE_URL` | Yes | PostgreSQL connection string |
| `REDIS_URL` | No | Redis URL (defaults to `localhost:6379`) |
| `PORT` | No | Server port (default `3000`) |
| `NODE_ENV` | No | `development` / `production` |
| `FRONTEND_URL` | Yes | Frontend origin for CORS |

### Auth

| Variable | Required | Description |
|---|---|---|
| `BETTER_AUTH_SECRET` | Yes | Session encryption key (32+ chars) |
| `AUTH_BASE_URL` | Yes | Backend origin (e.g. `http://localhost:3000`) |
| `GOOGLE_CLIENT_ID` | No | Google OAuth client ID |
| `GOOGLE_CLIENT_SECRET` | No | Google OAuth client secret |

### Encryption (required for per-business payment credentials)

| Variable | Required | Description |
|---|---|---|
| `FIELD_ENCRYPTION_KEY` | Yes | 64-char hex (32 bytes) for AES-256-GCM |
| `BLIND_INDEX_KEY` | Yes | 64-char hex for HMAC-SHA256 blind indexes |

### Email (Resend)

| Variable | Required | Description |
|---|---|---|
| `RESEND_API_KEY` | No | Falls back to log-only mode if missing |
| `MAIL_FROM` | No | Sender email address |

### Storage (Cloudinary)

| Variable | Required | Description |
|---|---|---|
| `CLOUDINARY_CLOUD_NAME` | No | Image/receipt CDN |
| `CLOUDINARY_API_KEY` | No | |
| `CLOUDINARY_API_SECRET` | No | |

### Payment Gateways — no platform fallback

Restaurants' customer payments use only the business's own Stripe or Razorpay credentials (Settings > Payment gateway credentials). A business without them isn't offered online payment, and the API refuses with `GATEWAY_NOT_CONFIGURED` (BE-RZP-20: collecting tenant money on the platform account has GST s.9(5), TDS 194-O and payment-aggregator implications). `STRIPE_*` env keys are not read; `PAYMENTS_ALLOW_PLATFORM_COLLECT` is gone.

| Variable | Description |
|---|---|
| `RAZORPAY_LEGACY_PLATFORM_REFUNDS` | Default `false`. `true` enables refund-only access, on the platform account, to payments taken there before the fallback was removed. It never creates, verifies or settles a payment |
| `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` | Platform account keys, read only by the legacy refund path |
| `RAZORPAY_WEBHOOK_SECRET` | Verifies `/webhook/razorpay` (legacy path only; events are recorded, never settled) |

### Dodo Payments (Platform Subscription Billing)

| Variable | Required | Description |
|---|---|---|
| `DODO_API_KEY` | Yes | Platform subscription billing |
| `DODO_WEBHOOK_SECRET` | Yes | Webhook signature secret |
| `DODO_TEST_MODE` | No | `true` / `false` |

### Notifications

| Variable | Required | Description |
|---|---|---|
| `TWILIO_ACCOUNT_SID` | No | SMS notifications (optional) |
| `TWILIO_AUTH_TOKEN` | No | |
| `TWILIO_FROM_NUMBER` | No | |
| `WHATSAPP_PHONE_NUMBER_ID` | No | Meta WhatsApp Cloud API sender (owner daily summary). With `WHATSAPP_ACCESS_TOKEN` it turns WhatsApp on; absent = off (email only) |
| `WHATSAPP_ACCESS_TOKEN` | No | System-user token with `whatsapp_business_messaging` |
| `WHATSAPP_APP_SECRET` | No | Verifies `X-Hub-Signature-256` on `POST /webhook/whatsapp` (statuses, STOP) |
| `WHATSAPP_VERIFY_TOKEN` | No | Echoed in Meta's `GET /webhook/whatsapp` subscribe challenge |
| `WHATSAPP_GRAPH_VERSION` | No | Default `v23.0` |
| `WHATSAPP_PROVIDER` | No | `meta` / `fake` (dev, e2e; refused in production) / `off` |
| `WHATSAPP_DASHBOARD_URL` | No | Origin for the "Open dashboard" links (default `FRONTEND_URL`) |
| `FIREBASE_PROJECT_ID` | No | Push notifications (optional) |
| `FIREBASE_PRIVATE_KEY` | No | (escape `\n` as `\\n` in env file) |
| `FIREBASE_CLIENT_EMAIL` | No | |

### Seed

| Variable | Required | Description |
|---|---|---|
| `SUPER_ADMIN_EMAIL` | Yes | Seed admin email |
| `SUPER_ADMIN_PASSWORD` | Yes | Seed admin password (min 12 chars) |
| `SUPER_ADMIN_NAME` | Yes | Seed admin display name |

See `.env.example` for the complete list.

## Architecture

```
src/
├── main.ts                         # Bootstrap: CORS, raw body for webhooks, global prefix
├── app.module.ts                   # Root module with 40+ feature modules
├── modules/                        # Feature modules
│   ├── admin/                      # Super admin operations
│   ├── analytics/                  # Dashboard, reports, predictions, custom report builder
│   │   ├── predictions/            # Sales forecast, demand prediction, reorder suggestions
│   │   └── reports/                # Custom report builder with dimension/metric engine
│   ├── announcement/               # Platform announcements with dismissals
│   ├── auth/                       # Better Auth integration + data retention
│   ├── business/                   # Restaurant CRUD, settings, onboarding
│   ├── customer/                   # Customer database + insights
│   │   ├── segmentation/           # Rule-based segments with Prisma where builder
│   │   └── campaigns/              # Email/SMS campaigns with delivery tracking
│   ├── customer-order/             # QR dine-in + online ordering
│   ├── delivery/                   # Drivers, zones, delivery lifecycle, public tracking
│   ├── expense/                    # Expense tracking + recurring cron
│   ├── franchise/                  # Franchise hierarchy + config inheritance
│   ├── inventory/                  # Stock + suppliers + barcode
│   ├── purchase-order/             # PO lifecycle + auto-reorder cron
│   ├── kitchen-station/            # KDS station management
│   ├── loyalty/                    # Points + tiers + referrals + promotions
│   ├── mail/                       # Resend email templates
│   ├── mcp/                        # Model Context Protocol integration
│   ├── menu/                       # Menu items, categories, modifiers, combos
│   ├── notification/               # SMS, push, email orchestrator
│   │   ├── providers/              # Twilio SMS, Firebase push
│   │   └── config/                 # Per-provider config service
│   ├── order/                      # Order lifecycle + WebSocket gateway + display queue
│   ├── payment/                    # Payment processing
│   │   ├── gateways/               # Gateway interface + Stripe + Razorpay adapters
│   │   ├── stripe/                 # Stripe controller + webhook
│   │   └── razorpay/               # Razorpay controller + webhook
│   ├── payment-credentials/        # Per-business encrypted credentials service
│   ├── prisma/                     # Database connection
│   ├── qr/                         # QR code generation
│   ├── receipt/                    # Receipt delivery (email + WhatsApp)
│   │   └── whatsapp/               # Twilio WhatsApp provider
│   ├── reservation/                # Reservations
│   ├── schedule/                   # Staff shifts, roster, leaves, overtime
│   ├── search/                     # Global search
│   ├── subscription/               # SaaS plans, Dodo billing, usage tracking
│   │   └── dodo/                   # Dodo payment integration
│   ├── table/                      # Tables, sessions, floor plan data
│   ├── tax/                        # Tax calc + GST exports
│   │   └── einvoice/               # India e-invoicing (IRN, e-way bill)
│   ├── team/                       # Team members, invitations
│   ├── waitlist/                   # Walk-in queue + WebSocket gateway
│   ├── accounting/                 # Multi-provider export (QB, Tally, Xero, Zoho)
│   │   └── providers/              # Format-specific export generators
│   ├── cash-drawer/                # Cash drawer sessions
│   └── health/                     # Terminus health checks
├── lib/                            # Shared utilities (not modules)
│   ├── crypto/
│   │   └── field-encryption.ts     # AES-256-GCM encrypt/decrypt + blind index
│   ├── queues/                     # BullMQ processors
│   │   ├── email.processor.ts      # Email queue worker
│   │   ├── sms.processor.ts        # SMS queue worker
│   │   ├── push.processor.ts       # Push notification worker
│   │   ├── outbox-poller.service.ts # Transactional outbox pattern
│   │   └── queues.module.ts        # Queue registration
│   ├── auth/                       # Roles constants, business adapter (multi-business)
│   └── common/                     # Decorators, guards, interceptors, utilities
│       ├── decorators/             # @BusinessRoles, @Sanitize, @Public, @AllowAnonymous
│       ├── guards/                 # Auth, Roles, BusinessAccess, Feature, Maintenance
│       ├── interceptors/           # HTTP cache, sanitization
│       ├── services/               # AuditLog, PDF, Print (ESC/POS), Excel
│       └── utils/                  # Number generators, date helpers
└── prisma/
    ├── schema.prisma               # 50+ models
    └── migrations/                 # 34+ migrations
```

### Key Modules

Each module follows the standard NestJS pattern: `module.ts`, `controller.ts`, `service.ts`, `dto/`, `interfaces/`, and `index.ts` barrel export.

| Module | Endpoints | Purpose |
|--------|-----------|---------|
| **Auth** | `/api/auth/*` | Sign up, login, OAuth (Google), email OTP, 2FA, sessions |
| **Business** | `/api/v1/businesses` | CRUD, settings, setup wizard |
| **Menu** | `/api/v1/business/:id/menu` | Items, categories, modifiers, combos, availability |
| **Order** | `/api/v1/business/:id/orders` | Create, update status, audit trail, thermal receipt |
| **Payment** | `/api/v1/business/:id/payments` | Process, split, refund (atomic transactions) |
| **Payment Credentials** | `/api/v1/business/:id/payment-credentials` | Per-business encrypted gateway keys |
| **Customer Order** | `/api/v1/order-online/:slug/*` | Public online ordering menu, config, checkout, payment intent |
| **Table** | `/api/v1/business/:id/tables` | CRUD, sessions, floor plan |
| **Reservation** | `/api/v1/business/:id/reservations` | Reservation lifecycle |
| **Waitlist** | `/api/v1/business/:id/waitlist` | Walk-in queue + WebSocket `/waitlist` namespace |
| **Delivery** | `/api/v1/business/:id/delivery` | Drivers, zones, active deliveries |
| **Delivery Tracking** | `/api/v1/delivery/track/:token` | Public delivery tracking |
| **Inventory** | `/api/v1/business/:id/inventory` | Stock, suppliers, adjustments, barcode lookup |
| **Purchase Orders** | `/api/v1/business/:id/purchase-orders` | PO lifecycle, receiving, auto-reorder rules |
| **Expense** | `/api/v1/business/:id/expenses` | Daily/monthly tracking, recurring via cron |
| **Schedule** | `/api/v1/business/:id/schedule` | Shifts, roster, templates, leave requests, overtime |
| **Analytics** | `/api/v1/business/:id/analytics` | Dashboard stats, predictions, custom reports |
| **Team** | `/api/v1/business/:id/team` | Members, roles, invitations, clock in/out |
| **Customer** | `/api/v1/business/:id/customers` | CRM, segments, campaigns |
| **Loyalty** | `/api/v1/business/:id/loyalty` | Points, tiers, referrals, promotions |
| **Tax** | `/api/v1/business/:id/tax` | Tax settings, GST export, e-invoicing, IRN |
| **Accounting** | `/api/v1/business/:id/accounting` | Multi-provider export (QB/Tally/Xero/Zoho) |
| **Notification** | `/api/v1/business/:id/notifications` | Device tokens, preferences, history |
| **Receipt Delivery** | `/api/v1/business/:id/orders/:orderId/send-receipt` | Email + WhatsApp delivery |
| **Kitchen Station** | `/api/v1/business/:id/kitchen-stations` | KDS station setup |
| **Cash Drawer** | `/api/v1/business/:id/cash-drawer` | Session management, variance tracking |
| **Franchise** | `/api/v1/franchises/:id` | Franchise hierarchy, config sync |
| **Subscription** | `/api/v1/subscriptions` | Plans, checkout, usage |
| **Admin** | `/api/v1/admin/*` | Users, businesses, stats, audit logs, announcements |

### Webhooks (excluded from `/api/v1` prefix)

| Route | Purpose |
|---|---|
| `POST /webhook/stripe` | Platform-level Stripe webhook |
| `POST /webhook/stripe/:businessId` | Per-business Stripe webhook (uses business's secret) |
| `POST /webhook/razorpay` | Platform-level Razorpay webhook |
| `POST /webhook/razorpay/:businessId` | Per-business Razorpay webhook |
| `POST /webhook/dodo` | Dodo Payments subscription webhook |

### Multi-Tenancy

All business data is scoped by `restaurantId`. Three global guards enforce isolation:

1. **AuthGuard** — requires valid session via Better Auth
2. **RolesGuard** — checks `@BusinessRoles()` decorator against user's role
3. **BusinessAccessGuard** — extracts `businessId` from route params, verifies membership via `BusinessUser` table, attaches `req.businessUser`

Role hierarchy: `SUPER_ADMIN > FRANCHISE_OWNER > RESTAURANT_OWNER > MANAGER > STAFF` (ACCOUNTANT beside STAFF; VIEWER removed 2026-10-07)

### Franchise & Config Inheritance

Restaurants can be linked to a franchise via `Restaurant.franchiseId`. The `configSource` field controls settings inheritance:

- **`local`** — restaurant uses its own settings only
- **`franchise`** — restaurant inherits franchise settings entirely
- **`hybrid`** — shallow merge with location overrides winning

Helper: `FranchiseService.getEffectiveSettings(businessSettings, franchiseSettings, configSource)` returns the resolved settings object.

Franchise owners can push settings to all locations via `syncSettingsToLocations(franchiseId, userId)`.

### Per-Business Payment Credentials

Payment gateway credentials (Stripe, Razorpay) are stored per-business in `Restaurant.settings.paymentCredentials` as encrypted JSON:

```json
{
  "stripe": {
    "enabled": true,
    "mode": "live",
    "publishableKey": "pk_live_...",
    "encryptedSecretKey": "iv:authTag:ciphertext",
    "encryptedWebhookSecret": "iv:authTag:ciphertext",
    "lastFour": "4242",
    "lastVerifiedAt": "2026-04-08T12:34:56Z"
  },
  "razorpay": { ... }
}
```

**Encryption** uses AES-256-GCM via `src/lib/crypto/field-encryption.ts`. The master key is `FIELD_ENCRYPTION_KEY` (required). Falls back to plaintext in dev if the key isn't set.

**Gateway resolution** at request time:
1. `PaymentCredentialsService.getCredential(businessId, 'stripe')` fetches the restaurant
2. Checks franchise inheritance via `configSource` (deep merges `paymentCredentials` for hybrid)
3. Decrypts the secret key with `decryptField()`
4. Returns `{ provider, enabled, mode, publishableKey, secretKey, webhookSecret, source: 'business' }`
5. Returns `null` when the business has no keys of its own: there is no platform fallback for Stripe or Razorpay (only Dodo, platform billing, reads env keys)

**Gateway caching** — `StripeGateway` and `RazorpayService` cache per-business client instances for 5 minutes to avoid re-decryption on every call. Caches are invalidated immediately on credential update/delete via `ModuleRef.get()` (breaks circular dependency).

**Webhook routing** — Stripe and Razorpay webhooks are registered with per-business URLs containing the `businessId` in the path. The webhook controller looks up the per-business secret before verifying the signature.

### Security

- **Rate limiting** — 3-tier throttler:
  - Short: 15 requests per second
  - Medium: 100 requests per 10 seconds
  - Long: 300 requests per 60 seconds
- **Input sanitization** — global interceptor strips HTML from request bodies
- **Validation** — DTOs with `class-validator` decorators
- **Audit logging** — every mutation logged with IP, user agent, user ID, resource ID
- **Atomic transactions** — payment and order operations wrapped in `prisma.$transaction`
- **Webhook idempotency** — all webhooks deduplicated via `WebhookEvent` table
- **Field-level encryption** — AES-256-GCM for PII and credentials; HMAC blind index for searchable encrypted fields
- **GDPR compliance** — `ConsentRecord` model, deletion request tracking, data export helpers
- **Better Auth** — industry-standard session + OAuth + 2FA

### Async Infrastructure (BullMQ)

All external service calls (Twilio, Firebase, Resend, campaigns) go through BullMQ queues with automatic retry and exponential backoff.

| Queue | Processor | Purpose |
|---|---|---|
| `email` | `EmailProcessor` | Resend email delivery |
| `sms` | `SmsProcessor` | Twilio SMS delivery with log updates |
| `push` | `PushProcessor` | Firebase push notification delivery |
| `notifications` | `NotificationsProcessor` | In-app notification fan-out |
| `order-events` | `OrderEventsProcessor` | Order state change side effects |
| `webhook-retry` | `WebhookRetryProcessor` | Retry failed outgoing webhooks |
| `campaign-sends` | `CampaignProcessor` | Batched marketing campaign delivery |
| `outbox-poller` | `OutboxPollerService` | Transactional outbox pattern for event publishing |

### Cron Jobs

| Schedule | Service | Purpose |
|---|---|---|
| `*/5 * * * * *` | Outbox Poller | Every 5 seconds — publish pending outbox events |
| `0 */6 * * *` | Purchase Order | Every 6 hours — check auto-reorder rules |
| `EVERY_DAY_AT_1AM` | Expense | Daily — create recurring expense instances |
| `0 2 * * *` | Loyalty | Daily at 2 AM — expire points past `expiresAt` |
| `EVERY_DAY_AT_3AM` | Auth / Data Retention | Daily — purge expired sessions, deletion requests |
| `0 3 * * *` | Prediction | Daily at 3 AM — generate sales forecasts |
| `EVERY_DAY_AT_4AM` | Subscription | Daily — check subscription renewals |
| `0 5 * * *` | Subscription | Daily at 5 AM — trial expiry notifications |
| `0 0 1 * *` | Loyalty | Monthly — recalculate customer tiers |
| `EVERY_MINUTE` | Dodo Webhook Retry | Retry failed Dodo webhooks |

## Database

Schema defined in `prisma/schema.prisma`. 50+ models:

### Core
- `User` — platform users (email, role, 2FA, preferences, deletion tracking)
- `Restaurant` — business entities (slug, type, settings JSON, enabled features)
- `Franchise` — franchise parent with shared settings and menu template
- `BusinessUser` — user ↔ restaurant junction with role and permissions
- `FranchiseUser` — franchise-level users
- `ConsentRecord` — GDPR consent tracking

### Orders & Payments
- `Order` — orders with items, pricing, audit trail (all JSON)
- `OrderItem` — line items with modifiers
- `Payment` — payments with `gatewayType` (stripe/razorpay/dodo), `gatewayPaymentId`
- `Refund` — refund tracking
- `Customer` — customer database with `stripeCustomerId`
- `ReceiptDelivery` — email/WhatsApp receipt delivery log

### Menu & Inventory
- `MenuItem` — JSON-stored categories and items
- `InventoryItem` — stock with barcode fields
- `StockTransaction` — add/remove/waste/adjust/transfer with audit
- `PurchaseOrder`, `PurchaseOrderItem` — PO lifecycle
- `AutoReorderRule` — cron-driven PO creation

### Tables & Sessions
- `Table` — position, shape, capacity
- `CashDrawerSession` — opening/closing balance, variance
- `KitchenStation` — KDS station setup
- `StaffFavorite` — quick-pick items for POS

### Staff & Scheduling
- `StaffShift` — clock in/out records
- `ShiftTemplate` — reusable shift patterns
- `Shift` — assigned shifts with status
- `LeaveRequest` — leave lifecycle with approval
- `OvertimeLog` — overtime tracking

### Reservations & Waitlist
- `Reservation` — booking lifecycle
- `WaitlistEntry` — walk-in queue with position and tracking token

### Delivery
- `DeliveryDriver` — drivers with status
- `DeliveryZone` — polygon-based zones with fee
- `Delivery` — delivery lifecycle with tracking token

### Loyalty & Marketing
- `LoyaltyAccount` — customer points balance
- `LoyaltyTransaction` — earn/redeem with `expiresAt`
- `LoyaltyTier` — tier config with multiplier and perks
- `LoyaltyReferral` — referral codes and tracking
- `LoyaltyPromotion` — time-bound promotions
- `CustomerSegment` — rule-based segments
- `Campaign` — email/SMS campaigns
- `CampaignRecipient` — per-recipient delivery status

### Notifications & Audit
- `NotificationLog` — SMS/push/email delivery audit
- `DeviceToken` — FCM tokens per user/device
- `AuditLog` — compliance trail
- `WebhookEvent` — inbound webhook deduplication
- `OutboxEvent` — transactional outbox pattern

### Analytics & Reports
- `AnalyticsDaily` — rolled-up daily stats
- `SalesForecast` — predictive analytics
- `SavedReport` — custom report builder configs
- `AccountingExport` — export history

### Finance & Expenses
- `Expense`, `ExpenseCategory` — expense tracking with approval
- `InvoiceCounter` — per-business invoice numbering

### Platform
- `SubscriptionPlan`, `Subscription`, `UsageRecord` — SaaS billing
- `PlatformSetting` — global config
- `Announcement`, `AnnouncementDismissal` — platform announcements
- `ImpersonationSession` — super admin impersonation audit
- `ApiKey` — per-business API key rotation
- `Session`, `Account`, `Verification`, `TwoFactor` — Better Auth tables

### Migrations

```bash
# Create a new migration
pnpm exec prisma7 migrate dev --name <descriptive-name>

# Apply pending migrations (production)
pnpm exec prisma7 migrate deploy

# Regenerate Prisma client after schema change
pnpm exec prisma7 generate

# Open GUI
pnpm exec prisma7 studio
```

**Note on overrides**: the repo-root `pnpm-workspace.yaml` has `overrides` for `@nestjs/core` and `@nestjs/common` to prevent duplicate copies that break the `Reflector` DI injection when multiple `@nestjs/*` packages are installed. Do not remove these overrides.

## Testing

```bash
# Unit tests
pnpm test

# Watch mode
pnpm test:watch

# Single file
pnpm exec jest path/to/file.spec.ts

# E2E tests
pnpm test:e2e

# Coverage
pnpm test:cov
```

## Deployment

### Build

```bash
pnpm build
node dist/main
```

The SWC build writes `dist/main.js`.

### Docker

```bash
# From the repository root
docker compose up --build
# or just the image
docker build -f apps/api/Dockerfile .
```

The image builds from the repository root (`turbo prune api --docker`). See the root `docker-compose.yml` for the local stack (API + PostgreSQL + Redis).

### Production Checklist

- [ ] Generate fresh `FIELD_ENCRYPTION_KEY` and `BLIND_INDEX_KEY` (64-char hex each)
- [ ] Set `NODE_ENV=production`
- [ ] Configure `FRONTEND_URL` for CORS
- [ ] Run `pnpm exec prisma7 migrate deploy`
- [ ] Run `pnpm seed` (first time only)
- [ ] Set up Redis (BullMQ requires it for production)
- [ ] Configure webhook URLs in Stripe/Razorpay/Dodo dashboards
- [ ] Test webhook signature verification with a real event
- [ ] Set `PUBLIC_BACKEND_URL` on the frontend so webhook URLs display correctly

## Documentation

- `docs/guides/auth-setup.md` — Better Auth configuration
- `docs/guides/mail-setup.md` — Resend email setup
- `docs/guides/business-unification.md` — Multi-business support
- `docs/guides/multi-business-architecture.md` — Multi-tenant design

See also the parent repo's `docs/plans/` for design docs and implementation plans for major features.

## License

Proprietary. All rights reserved.
