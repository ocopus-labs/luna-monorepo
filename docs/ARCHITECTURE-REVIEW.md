# Architecture Review: RestaurantPro

**Date:** 2026-04-07
**Overall Rating:** 8.2 / 10 — Production-grade, well-architected SaaS platform

---

## Table of Contents

- [Backend Rating](#backend-rating)
- [Frontend Rating](#frontend-rating)
- [Strengths](#strengths)
- [Weaknesses & Concerns](#weaknesses--concerns)
- [Recommendations](#recommendations)
- [Data Compliance Audit](#data-compliance-audit)
- [Summary](#summary)

---

## Backend Rating

**Overall: 8.5/10**

| Area | Rating | Notes |
|------|--------|-------|
| Module organization | 9/10 | 27 feature modules, clean separation, barrel exports |
| Multi-tenancy | 9/10 | Triple-guard enforcement (Auth → Roles → BusinessAccess), `restaurantId` scoping throughout |
| Auth & RBAC | 9/10 | 90+ granular permissions, 7-role hierarchy, business-adapter pattern for multi-vertical support |
| Security | 8.5/10 | 3-tier rate limiting, HTML sanitization interceptor, audit logging, webhook idempotency, no stack traces in responses |
| Async processing | 8/10 | Bull MQ queues for email/webhooks/notifications, event-driven architecture with listeners |
| Real-time | 7.5/10 | Socket.io gateway for kitchen displays and order updates |
| Deployment | 8/10 | Multi-stage Docker, health checks, migration-on-boot entrypoint, non-root user |

### Backend Architecture Overview

```
apps/api/src/
├── main.ts                 # Bootstrap (custom body parser, guards, CORS)
├── app.module.ts           # Root module (27 feature imports)
├── modules/                # Feature modules
│   ├── admin/              # Super admin operations
│   ├── analytics/          # Business analytics & reporting
│   ├── auth/               # Better Auth integration
│   ├── business/           # Business/restaurant CRUD & settings
│   ├── cash-drawer/        # Cash drawer sessions & reconciliation
│   ├── customer/           # Customer management
│   ├── customer-order/     # Customer self-ordering
│   ├── expense/            # Expense tracking & recurring expenses
│   ├── franchise/          # Multi-location franchise support
│   ├── health/             # Health check endpoints
│   ├── inventory/          # Stock management & transactions
│   ├── kitchen-station/    # Kitchen display systems
│   ├── loyalty/            # Loyalty program management
│   ├── mail/               # Transactional emails (Resend)
│   ├── mcp/                # Model Context Protocol (Claude)
│   ├── menu/               # Menu items, categories, modifiers
│   ├── order/              # Order lifecycle & WebSocket gateway
│   ├── payment/            # Payment processing & refunds
│   ├── prisma/             # Database connection pool
│   ├── qr/                 # QR code generation
│   ├── reservation/        # Table reservations
│   ├── search/             # Global search
│   ├── subscription/       # SaaS billing (Dodo Payments)
│   ├── table/              # Table management & sessions
│   ├── tax/                # Tax calculations
│   └── team/               # Team members & roles
└── lib/                    # Shared utilities
    ├── auth/               # Auth config, roles, business-adapter
    ├── common/             # Guards, interceptors, decorators, services
    ├── events/             # Event emitters for async workflows
    └── queues/             # Bull MQ job queues
```

### Key Backend Decisions

- **Body parser disabled globally** — Better Auth needs raw request access. Selective parsing applied per route.
- **Triple-guard chain** — `AuthGuard` → `RolesGuard` → `BusinessAccessGuard` on every protected route.
- **Business-adapter pattern** — Maps business-specific terms (e.g., "order" for restaurants, "appointment" for salons) to generic permission resources. Enables multi-vertical expansion without duplicating RBAC rules.
- **Event-driven async** — Bull MQ queues for email, webhook retries, order events, and notifications. Event listeners bridge sync (WebSocket) and async (queue) processing.
- **Rate limiting** — 3-tier throttling: 15/1s, 100/10s, 300/60s.

---

## Frontend Rating

**Overall: 8.0/10**

| Area | Rating | Notes |
|------|--------|-------|
| Route architecture | 9/10 | Clean route groups `(auth)`, `(public)`, `(protected)`, `(order)` |
| Component library | 8.5/10 | 58 shadcn-svelte base + rich domain components (POS, KDS, floor plan) |
| API layer | 8/10 | 28 typed API modules, SSR-aware, built-in caching, 401/503 handling |
| Offline/PWA | 8.5/10 | IndexedDB fallback, order queueing, Workbox strategies, installable |
| Styling | 8/10 | Tailwind v4 with OKLch tokens, dark mode, semantic design tokens |
| Code splitting | 8/10 | Manual chunks for D3, Socket.io, TanStack, auth |

### Frontend Architecture Overview

```
frontend/src/
├── app.css               # Tailwind v4 + custom design tokens
├── app.html              # HTML shell with dark mode FOUC prevention
├── hooks.server.ts       # Auth validation, maintenance detection
├── routes/
│   ├── (auth)/           # Login, register, forgot-password, verify-email
│   ├── (public)/         # Landing, pricing, about, blog, legal
│   ├── (order)/          # Customer QR self-ordering flow
│   └── (protected)/
│       ├── dashboard/    # User dashboard, billing, security, settings
│       ├── [business]/[slug]/
│       │   ├── dashboard/        # Business analytics & KPIs
│       │   ├── pos/              # Point of Sale system
│       │   ├── orders/           # Order management
│       │   ├── menu/             # Menu management
│       │   ├── tables/           # Floor plan & reservations
│       │   ├── inventory/        # Stock management
│       │   ├── kitchen-display/  # Kitchen Order Screen
│       │   ├── team/             # Staff management
│       │   └── settings/         # Business configuration
│       ├── admin/        # Platform admin panel
│       └── franchise/    # Multi-location management
└── lib/
    ├── api/              # 28 typed API client modules
    ├── auth.ts           # Better Auth client
    ├── auth.server.ts    # Server-side session validation
    ├── socket.ts         # Socket.io real-time client
    ├── components/
    │   ├── ui/           # 58 shadcn-svelte base components
    │   ├── pos/          # POS-specific (14 components)
    │   ├── global/       # Shared layout (22 components)
    │   ├── chart/        # D3/LayerChart wrappers
    │   └── ...           # Domain-specific components
    ├── stores/           # POS cache with IndexedDB fallback
    ├── utils/            # i18n, formatting, keyboard shortcuts, offline sync
    ├── constants/        # Roles, statuses, sidebar config
    └── types/            # TypeScript interfaces
```

### Key Frontend Decisions

- **SSR-aware API client** — Passes SvelteKit `fetch` for server-side rendering, uses global client on the browser.
- **Offline-first POS** — In-memory cache (5-min TTL) → IndexedDB fallback → offline order queue with sync-on-reconnect.
- **PWA** — Workbox with CacheFirst (fonts, 1yr), NetworkFirst (API, 30min), NetworkOnly (auth).
- **Code splitting** — Manual Vite chunks for D3/charts, Socket.io, TanStack/table, auth, and UI vendors.
- **Design tokens** — OKLch colorspace for perceptual uniformity, semantic CSS custom properties, dark mode via `class="dark"`.

---

## Strengths

### 1. Multi-Vertical RBAC (9/10)

The business-adapter pattern is the standout design decision. Instead of hardcoding restaurant-specific permissions, the system maps business-type terms to generic resource categories:

```
restaurant.table  → scheduling:*
restaurant.order  → operations:*
salon.appointment → scheduling:*
salon.service     → catalog:*
gym.membership    → billing:*
```

This means adding a new business vertical requires only a new adapter mapping — no changes to guards, decorators, or permission checks.

### 2. Defense-in-Depth Security

Multiple independent security layers, each catching what the others miss:

- **Auth**: Better Auth with 2FA, email OTP, OAuth, session management
- **Authorization**: Role hierarchy + granular permissions + business-scoped access
- **Input**: Global sanitization interceptor + DTO validation + Prisma parameterized queries
- **Rate limiting**: 3-tier throttling prevents abuse at different timescales
- **Audit**: Every mutation logged with IP, user agent, timestamp
- **Webhooks**: Idempotency keys prevent duplicate processing

### 3. Offline POS Architecture

The offline strategy is well-layered:

1. In-memory cache (5-min TTL) — fast reads during normal operation
2. IndexedDB persistence — survives page refreshes, browser restarts
3. Offline order queue — orders created offline are synced when connectivity returns
4. PWA Workbox — network-first with fallback for API, cache-first for static assets

### 4. Clean Module Boundaries

Each of the 27 backend modules follows a consistent pattern:

```
module/
├── module.ts        # DI wiring
├── controller.ts    # HTTP routes
├── service.ts       # Business logic
├── dto/             # Validation schemas
├── interfaces/      # TypeScript types
└── index.ts         # Barrel export
```

Cross-module imports go through barrel files only, enforcing encapsulation.

> **Correction (2026-10-24, BND-1):** the line above is no longer true. The API now has 69
> modules, and a dependency-cruiser run found 515 deep `src/modules/x/<file>` imports in
> production code (459 from other modules, 56 from `src/lib` and other shared code) plus
> core-to-vertical imports such as order → table, order → delivery and analytics → table.
> Boundaries are now checked by `pnpm --filter api boundaries` against a baseline of that
> debt (`apps/api/.dependency-cruiser-known-violations.json`), which fails on any new
> violation; see `docs/CODEBASE-GUIDE.md` "Module layers and boundary lint".

### 5. Event-Driven Architecture

Order lifecycle events flow through a clean pipeline:

```
OrderService.create()
  → EventEmitter('order.created')
    → OrderEventListener (sync: WebSocket push)
    → OrderEventListener (async: Bull queue → analytics, usage tracking)
```

This separates real-time concerns (kitchen display needs instant notification) from eventual-consistency concerns (analytics can be seconds behind).

---

## Weaknesses & Concerns

### 1. JSON Columns as a Crutch — Rating: 6/10

**Affected models:** `Order.items`, `Order.pricing`, `Order.auditTrail`, `InventoryItem.transactions`, `Table.position`

**Problem:** Storing order items as a JSON array loses:
- Relational integrity (can't enforce `menuItemId` references)
- Query efficiency (can't index into JSON for "top-selling items" queries)
- Prisma type safety (JSON fields are `any` at the ORM level)
- Reporting capability (aggregating across JSON arrays requires Postgres JSON operators)

**Impact:** Analytics queries will be slow and fragile. Inventory deduction from order items requires parsing JSON rather than joining tables. Menu item deletion can't cascade to historical orders.

### 2. No Database-Level Tenant Isolation — Rating: 7/10

**Problem:** Multi-tenancy relies entirely on application-level guards. Every Prisma query must manually include `WHERE restaurantId = ?`. A single missed filter = cross-tenant data leak.

**Current mitigation:** `BusinessAccessGuard` sets `req.businessUser`, but services are responsible for using it in queries.

**Risk:** As the codebase grows to 27+ modules with hundreds of queries, the probability of a missed filter approaches certainty.

### 3. No API Versioning — Rating: 6.5/10

**Problem:** All routes live under `/api/` with no version prefix. The MCP module exposes API keys for external consumption.

**Impact:** Any breaking change to a public endpoint will break all consumers simultaneously with no migration path.

### 4. Order Module Coupling — Rating: 7/10

**Problem:** The Order module imports 8 other modules: Prisma, Business, Subscription, Table, Loyalty, Tax, Inventory, Menu, and Bull.

**Impact:** Changes to any of these modules can break order processing. Testing the Order module requires mocking 8 dependencies. Future extraction into a separate service would require untangling all these imports.

### 5. No Transactional Outbox — Rating: 6.5/10

**Problem:** Order creation writes to the database and then separately enqueues a Bull job. If the process crashes between these two steps, the event is lost.

**Impact:** For non-critical events (analytics), this is acceptable. For payment-critical flows (inventory deduction, loyalty points), lost events cause data inconsistency.

### 6. Frontend Error Boundaries — Rating: 7/10

**Problem:** No evidence of `+error.svelte` boundaries at route group level. API errors are caught per-call but unhandled exceptions crash the page.

### 7. POS Cache Coherency — Rating: 7/10

**Problem:** The 5-minute menu cache means a cashier could see stale prices for up to 5 minutes after a menu publish. No WebSocket event triggers cache invalidation for menu changes.

### 8. Test Coverage Gap — Rating: 6/10

**Problem:** Test infrastructure exists (Jest for backend, Playwright for frontend) but no evidence of substantial test scenarios. For a payment-processing platform, this is a significant risk.

---

## Recommendations

### P0 — Critical (Do Before Scaling)

#### Extract OrderItem into a Relational Table

Replace the JSON `items` column on `Order` with a proper `OrderItem` model:

```prisma
model OrderItem {
  id            String   @id @default(cuid())
  orderId       String
  order         Order    @relation(fields: [orderId], references: [id])
  menuItemId    String?
  name          String
  quantity      Int
  unitPrice     Decimal  @db.Decimal(10, 2)
  totalPrice    Decimal  @db.Decimal(10, 2)
  modifiers     Json?
  notes         String?
  status        String   @default("pending")
  restaurantId  String

  @@index([orderId])
  @@index([restaurantId, menuItemId])
}
```

This unblocks: accurate analytics, inventory deduction joins, menu item usage tracking, and per-item status (for kitchen display).

#### Add Prisma Tenant Isolation Middleware

Create a Prisma client extension that auto-injects `restaurantId` filters:

```typescript
const prisma = new PrismaClient().$extends({
  query: {
    $allModels: {
      async findMany({ args, query }) {
        args.where = { ...args.where, restaurantId: context.restaurantId };
        return query(args);
      },
      // ... same for findFirst, update, delete, count, aggregate
    },
  },
});
```

This provides defense-in-depth — even if a service forgets the filter, the middleware catches it.

### P1 — Important (Do Before Public API Launch)

#### Add API Versioning

Prefix all routes with `/api/v1/`. The global prefix in `main.ts` makes this a one-line change:

```typescript
app.setGlobalPrefix('api/v1', { exclude: ['webhook/(.*)','health'] });
```

Update the frontend API client base URL accordingly. This gives a migration path for breaking changes when the MCP/API-key feature is public.

#### Implement Transactional Outbox

For critical events (order creation, payment processing), write the event to an `OutboxEvent` table within the same database transaction:

```prisma
model OutboxEvent {
  id          String   @id @default(cuid())
  type        String   // "order.created", "payment.received"
  payload     Json
  processed   Boolean  @default(false)
  createdAt   DateTime @default(now())

  @@index([processed, createdAt])
}
```

A background poller picks up unprocessed events and enqueues them to Bull. This guarantees at-least-once delivery even if the process crashes.

### P2 — Recommended (Quality of Life)

#### Add Frontend Error Boundaries

Create `+error.svelte` at each route group level:

- `(protected)/+error.svelte` — "Something went wrong" with retry button
- `(auth)/+error.svelte` — Redirect to login on auth errors
- `(order)/+error.svelte` — Customer-friendly error with restaurant branding

#### Write Integration Tests for the Critical Path

Minimum test scenarios:

- Order creation → payment → inventory deduction
- Menu publish → POS cache invalidation
- Webhook receipt → idempotency check → event processing
- Cross-tenant query isolation (verify restaurantId enforcement)

#### Add Menu Cache Invalidation via WebSocket

Emit a `menu:published` event through the Order gateway when a menu is published. The POS cache listener should invalidate and refetch on receipt.

### P3 — Nice to Have

| Recommendation | Rationale |
|---------------|-----------|
| Analytics views/materialized queries | Avoid hitting transactional tables for dashboards |
| Document Socket.io room/namespace contract | Currently implicit — will cause bugs when new devs join |
| Add request tracing (correlation IDs) | Cross-service debugging as the system grows |
| Consider read replicas for analytics | Isolate reporting load from transactional writes |

---

## Data Compliance Audit

**Compliance Rating: 4.5 / 10** — Legal pages exist, but enforcement infrastructure is largely absent.

The platform handles sensitive PII (names, phones, emails, tax IDs, addresses), processes payments, and operates as a multi-tenant SaaS — all of which trigger GDPR, PCI-DSS, and data protection obligations.

### What Exists (The Good)

| Area | Status | Details |
|------|--------|---------|
| Privacy Policy | Present | Comprehensive page at `/privacy` — covers collection, sharing, security, rights, retention, cookies |
| Terms of Service | Present | At `/terms` — covers data ownership, 30-day export on termination |
| Payment Tokenization | Good | Razorpay and Dodo handle card data server-side; only gateway transaction IDs stored, no raw PAN/CVV |
| Signature Verification | Good | HMAC-SHA256 verification on Razorpay and Dodo webhooks |
| Audit Logging | Partial | `AuditLog` model captures action, resource, userId, IP, user agent, timestamp |
| Session Security | Good | 7-day expiry, daily refresh, secure cookies in production, SameSite=lax |
| API Key Hashing | Good | SHA256 hashing for stored API keys (non-reversible) |
| Input Sanitization | Good | Global `SanitizationInterceptor` strips HTML from all request bodies |
| TLS in Production | Good | `useSecureCookies` flag enforces HTTPS; cookie domain restriction supported |

### Critical Gaps

#### 1. GDPR: Right to Erasure — NOT IMPLEMENTED

**Severity: HIGH**

The privacy policy promises users can request deletion "at any time," but no implementation exists.

**What's needed:**
- `DELETE /api/v1/users/me` — soft-delete user, anonymize PII, cascade to sessions/tokens
- `DELETE /api/v1/business/:id/customers/:customerId` — anonymize customer record (currently blocked if orders exist)
- Background job to hard-delete anonymized records after retention period
- Anonymization function: replace PII with hashed/generic values while preserving relational integrity for analytics

```typescript
// Example anonymization
async anonymizeCustomer(customerId: string) {
  await this.prisma.customer.update({
    where: { id: customerId },
    data: {
      name: 'REDACTED',
      phone: hash(phone),  // preserve uniqueness constraint
      email: null,
      taxId: null,
      address: null,
      tags: [],
      notes: null,
    },
  });
}
```

#### 2. GDPR: Data Portability — MINIMAL

**Severity: HIGH**

Only admin-level customer CSV export exists. No user-initiated data export.

**What's needed:**
- `GET /api/v1/users/me/export` — triggers background job, emails download link
- Export must include: profile, orders, payments, loyalty points, preferences
- Standard format: JSON (machine-readable) + CSV (human-readable)
- Terms promise "export in a portable format within 30 days" — no implementation

#### 3. PII Stored in Plaintext — NO FIELD-LEVEL ENCRYPTION

**Severity: HIGH**

Sensitive fields stored without encryption:

| Model | Field | Sensitivity |
|-------|-------|-------------|
| Customer | `phone` | High — unique identifier, PII |
| Customer | `email` | High — PII |
| Customer | `taxId` | Critical — government ID |
| Customer | `address` (JSON) | High — PII |
| Reservation | `customerPhone`, `customerEmail` | High — PII |
| Order | `customerInfo` (JSON) | High — contains name, contact |
| Payment | `customerInfo`, `billingAddress` (JSON) | High — PII + financial |
| User | `email` | High — PII |

**What's needed:**
- Application-layer encryption for `taxId`, `address`, `customerInfo`, `billingAddress`
- Consider: `@prisma-field-encryption/core` or custom AES-256-GCM wrapper
- Searchable encryption (blind index) for fields that need querying (phone, email)
- Key management via environment variables or a secrets manager (AWS KMS, Vault)

#### 4. No Data Retention / TTL Policy — ACCUMULATES FOREVER

**Severity: HIGH**

No cleanup mechanism for any data type:

| Data | Current Retention | Recommended |
|------|-------------------|-------------|
| Audit logs | Forever (cascades on business delete) | 2 years, then archive to cold storage |
| Sessions | 7 days (Better Auth) | Already handled |
| Verification tokens | Has `expiresAt` but no cleanup job | Add cron to purge expired tokens |
| Orders | Forever | Active: 2 years, then archive |
| Payments | Forever | 7 years (tax/legal), then archive |
| Customer records | Forever | Until erasure request, then anonymize |
| Webhook events | Forever | 90 days, then purge |

**What's needed:**
```typescript
// Example: scheduled cleanup job (Bull cron)
@Cron('0 3 * * *') // Daily at 3 AM
async cleanupExpiredData() {
  // Purge expired verification tokens
  await this.prisma.verification.deleteMany({
    where: { expiresAt: { lt: new Date() } },
  });

  // Archive audit logs older than 2 years
  const cutoff = subYears(new Date(), 2);
  await this.archiveAndDelete('auditLog', { createdAt: { lt: cutoff } });

  // Purge webhook events older than 90 days
  await this.prisma.webhookEvent.deleteMany({
    where: { createdAt: { lt: subDays(new Date(), 90) } },
  });
}
```

#### 5. No Consent Management

**Severity: MEDIUM**

No cookie consent banner, no tracking of user consent for data processing.

**What's needed:**
- Cookie consent banner on first visit (store preference in localStorage + backend)
- `ConsentRecord` model: `userId`, `consentType`, `granted`, `timestamp`, `ipAddress`
- Consent types: `essential_cookies`, `analytics`, `marketing`, `data_processing`
- Consent must be revocable and auditable

#### 6. PII Leaks Into Audit Logs

**Severity: MEDIUM**

Audit log `details` field stores raw PII:

```typescript
// Current: PII in plaintext
await this.auditLogService.create(restaurantId, userId, 'CREATE_CUSTOMER', 'customer', customer.id, {
  name: dto.name,      // ← PII in logs
  phone: dto.phone,    // ← PII in logs
}, req);
```

**What's needed:**
- Redact PII before writing to audit logs
- Log only resource IDs, field names changed (not values), and action metadata
- If values are needed for forensics, encrypt the `details` field

```typescript
// Fixed: no PII in logs
await this.auditLogService.create(restaurantId, userId, 'CREATE_CUSTOMER', 'customer', customer.id, {
  fieldsSet: ['name', 'phone', 'email'],
}, req);
```

#### 7. Audit Log Integrity — NOT TAMPER-PROOF

**Severity: MEDIUM**

- Logs cascade-delete when a business is deleted (should be archived, not destroyed)
- No hash chain or immutability enforcement — rows can be modified directly in the database
- No export mechanism for compliance audits

**What's needed:**
- Remove cascade delete on audit logs — archive to separate storage on business deletion
- Add hash chain: each log entry includes `previousHash` field (SHA-256 of prior entry)
- Consider append-only table with no UPDATE/DELETE grants for the application DB user
- Add audit log export endpoint for compliance officers

#### 8. PCI-DSS Documentation Gap

**Severity: MEDIUM**

Payment data handling appears compliant (tokenization via Razorpay/Dodo, no raw card storage), but:

- No PCI-DSS Self-Assessment Questionnaire (SAQ) documented
- No subprocessor list (Razorpay, Dodo, Resend, Cloudinary all handle data)
- `Payment.gatewayResponse` stores full gateway JSON — may contain sensitive metadata
- No evidence of regular security scanning or penetration testing

**What's needed:**
- Complete PCI-DSS SAQ-A (since card processing is fully outsourced)
- Sanitize `gatewayResponse` to strip any card metadata before storage
- Document all third-party subprocessors with their compliance certifications
- Schedule annual penetration test

#### 9. No Encryption Key Management

**Severity: MEDIUM**

- Better Auth secret is a single env var with no rotation strategy
- API keys hashed with SHA256 (good) but no salt visible
- No key versioning — rotating a secret invalidates all existing data
- No separation between encryption keys and signing keys

### Compliance Scorecard

| Regulation | Readiness | Grade |
|------------|-----------|-------|
| **GDPR** (EU) | Privacy policy exists, but no erasure, portability, or consent infrastructure | **3/10** |
| **PCI-DSS** | Tokenization via gateways is correct, but no SAQ, no gateway response sanitization | **6/10** |
| **CCPA** (California) | Similar gaps to GDPR — no "Do Not Sell" mechanism | **3/10** |
| **DPDPA** (India) | Relevant since Razorpay targets Indian market — no data localization or consent | **2/10** |
| **SOC 2** | Audit logging exists but not tamper-proof, no formal access controls documented | **4/10** |
| **HIPAA** | N/A unless serving clinics — but clinic is listed as a supported business type | **1/10** |

### Compliance Recommendations (Priority Order)

| Priority | Action | Effort | Impact |
|----------|--------|--------|--------|
| **P0** | Implement user data deletion (anonymization) endpoint | 2-3 days | GDPR Article 17 compliance |
| **P0** | Add field-level encryption for `taxId`, `address`, `customerInfo` | 3-5 days | Data breach liability reduction |
| **P0** | Implement data retention jobs (cleanup expired tokens, archive old logs) | 2-3 days | Storage + compliance |
| **P1** | Build user-initiated data export (`/users/me/export`) | 2-3 days | GDPR Article 20 compliance |
| **P1** | Add consent management (cookie banner + consent records) | 2-3 days | ePrivacy/GDPR compliance |
| **P1** | Sanitize PII from audit log details field | 1 day | Reduce breach surface |
| **P1** | Sanitize `gatewayResponse` JSON before storage | 1 day | PCI-DSS hygiene |
| **P2** | Make audit logs tamper-proof (hash chain + no cascade delete) | 2-3 days | SOC 2 readiness |
| **P2** | Document subprocessor list (Razorpay, Dodo, Resend, Cloudinary) | 1 day | GDPR Article 28 |
| **P2** | Complete PCI-DSS SAQ-A self-assessment | 1-2 days | Payment compliance |
| **P2** | Add encryption key rotation strategy | 2-3 days | Security hygiene |
| **P3** | Add DPDPA consent flows for Indian users | 3-5 days | India market compliance |
| **P3** | Evaluate HIPAA requirements if clinics are a target vertical | Research | Regulatory risk |

---

## Summary

RestaurantPro is a seriously impressive codebase for a multi-tenant SaaS POS platform. The RBAC system with the business-adapter abstraction is the standout design — it genuinely supports multi-vertical expansion (restaurant, salon, gym, cafe, hotel, clinic, spa) without permission duplication. The triple-guard auth chain, audit logging, webhook idempotency, and offline-first POS architecture show production maturity.

The two critical architectural debts are **relational modeling** (JSON columns for order items blocks analytics and reporting) and **tenant isolation depth** (application-level only, no database-level enforcement). Addressing these two issues would elevate the architecture to a 9/10.

The frontend is equally well-structured — clean route groups, 28 typed API modules, IndexedDB offline support, and thoughtful code splitting. The main gaps are error boundaries and cache coherency for the POS system.

**Data compliance is the biggest gap.** The platform scores 4.5/10 on compliance — privacy policy and payment tokenization exist, but there's no implementation of GDPR erasure/portability rights, no field-level encryption for PII, no data retention jobs, and no consent management. For a SaaS handling customer PII and payments across multiple jurisdictions (especially with Razorpay targeting India and DPDPA requirements), this needs immediate attention before scaling.

**Bottom line:** This is a platform that's ready for production use and can scale to support multiple business verticals. The architecture is strong, but compliance infrastructure must catch up before handling real customer data at scale.
