# Online-Ordering Customer Authentication — Design

**Date:** 2026-04-19
**Branch:** feat/pending-features
**Status:** Design approved, ready for implementation plan

## Problem

Online-ordering currently allows anonymous guest checkout. There is no way for an
end-customer to sign in, which blocks loyalty attribution, order history, and
repeat-customer UX. Additionally, the online-order approval workflow exists on
the backend (`status: 'pending_approval'`) but has no staff-facing UI.

## Goals

1. Add an end-customer identity layer distinct from staff `User`.
2. Gate online-order checkout behind customer auth (Google primary, phone OTP secondary).
3. Auto-link per-restaurant `Customer` CRM rows to a global customer identity so loyalty and order history work across the platform.
4. Ship a staff UI for approving/rejecting pending online orders.

## Non-Goals (v1)

- Email/password login; Apple/Facebook providers.
- Full cross-account merge when a phone collision is detected.
- Customer-initiated deletion / GDPR export (staff-driven via existing `data-retention.service.ts`).
- Marketing/transactional email or SMS campaigns.

## Key Decisions

| # | Decision | Rationale |
|---|----------|-----------|
| 1 | **One global login, many per-restaurant `Customer` profiles** | Matches existing `@@unique([restaurantId, phone])`; loyalty is a per-business liability and stays per-restaurant |
| 2 | **Separate `EndCustomer` auth stack, second Better Auth instance at `/api/customer-auth`** | Hard isolation from staff guards; eliminates risk of customer session resolving against `BusinessAccessGuard` |
| 3 | **Google primary, phone OTP secondary** | SMS has per-message cost; Google is free and one-tap |
| 4 | **Phone verified once per customer, not per session; long sessions (30-day sliding)** | Minimizes SMS cost to roughly one message per customer lifetime |
| 5 | **Login required at checkout, not for browsing; no guest checkout** | Eliminates guest-order merge complexity; loyalty works from order #1 |
| 6 | **Auto-provision `Customer` row on first order per restaurant, linked by phone** | Attaches prior staff-created walk-in records automatically; zero extra UX |

## Architecture

Two isolated auth stacks on one backend:

- **Staff (existing, unchanged):** Better Auth at `/api/auth`, `User` + `Session` + `Account` tables, guards: `AuthGuard` → `RolesGuard` → `BusinessAccessGuard`.
- **Customer (new):** Better Auth at `/api/customer-auth`, `EndCustomer` + `EndCustomerSession` + `EndCustomerAccount` tables, new `CustomerAuthGuard`, cookie name `customer_session`.

Providers: Google OAuth + Phone OTP (Better Auth `phoneNumber` plugin). OTP sending abstracted behind an `SmsSender` port; v1 ships `ConsoleSmsSender` (dev) — real provider env-selectable later.

## Schema

Three new tables plus one new column on existing `Customer`.

```prisma
model EndCustomer {
  id                  String    @id @default(uuid())
  email               String?   @unique
  emailVerified       Boolean   @default(false) @map("email_verified")
  name                String?
  image               String?
  phone               String?   @unique
  phoneVerified       Boolean   @default(false) @map("phone_verified")
  phoneVerifiedAt     DateTime? @map("phone_verified_at")
  marketingOptIn      Boolean   @default(false) @map("marketing_opt_in")
  createdAt           DateTime  @default(now()) @map("created_at")
  updatedAt           DateTime  @updatedAt @map("updated_at")
  deletionRequestedAt DateTime? @map("deletion_requested_at")

  sessions            EndCustomerSession[]
  accounts            EndCustomerAccount[]
  customerProfiles    Customer[]

  @@index([phone])
  @@index([email])
  @@map("end_customers")
}

model EndCustomerSession {
  id            String      @id @default(uuid())
  endCustomerId String      @map("end_customer_id")
  token         String      @unique
  expiresAt     DateTime    @map("expires_at")
  ipAddress     String?     @map("ip_address")
  userAgent     String?     @map("user_agent")
  createdAt     DateTime    @default(now()) @map("created_at")
  updatedAt     DateTime    @updatedAt      @map("updated_at")

  endCustomer   EndCustomer @relation(fields: [endCustomerId], references: [id], onDelete: Cascade)

  @@index([endCustomerId])
  @@map("end_customer_sessions")
}

model EndCustomerAccount {
  id                     String      @id @default(uuid())
  endCustomerId          String      @map("end_customer_id")
  providerId             String      @map("provider_id")   // "google" | "phone"
  accountId              String      @map("account_id")    // google sub or E.164 phone
  accessToken            String?     @map("access_token")
  refreshToken           String?     @map("refresh_token")
  accessTokenExpiresAt   DateTime?   @map("access_token_expires_at")
  refreshTokenExpiresAt  DateTime?   @map("refresh_token_expires_at")
  scope                  String?
  idToken                String?     @map("id_token")
  password               String?
  createdAt              DateTime    @default(now()) @map("created_at")
  updatedAt              DateTime    @updatedAt      @map("updated_at")

  endCustomer            EndCustomer @relation(fields: [endCustomerId], references: [id], onDelete: Cascade)

  @@unique([providerId, accountId])
  @@index([endCustomerId])
  @@map("end_customer_accounts")
}

model EndCustomerVerification {
  id         String   @id @default(uuid())
  identifier String
  value      String
  expiresAt  DateTime @map("expires_at")
  createdAt  DateTime @default(now()) @map("created_at")
  updatedAt  DateTime @updatedAt      @map("updated_at")

  @@index([identifier])
  @@map("end_customer_verifications")
}

// Addition to existing Customer model:
model Customer {
  // ... existing fields unchanged ...
  endCustomerId String?      @map("end_customer_id")
  endCustomer   EndCustomer? @relation(fields: [endCustomerId], references: [id], onDelete: SetNull)

  @@index([endCustomerId])
}
```

`onDelete: SetNull` on `Customer.endCustomerId` means deleting an `EndCustomer`
does not cascade into restaurant order history — the `Customer` row survives
(with separate PII redaction handled by existing retention flows), preserving
the restaurant's books.

## Auth Flows

### Flow 1 — Google sign-in at checkout

1. Customer browses `/order-online/:slug` anonymously, builds cart (persisted to `localStorage`).
2. Clicks Checkout → no `customer_session` cookie → auth modal.
3. Google OAuth → `/api/customer-auth/callback/google`.
4. Callback:
   - Match `EndCustomerAccount(google, sub)` → sign in.
   - Else match `EndCustomer.email` → link new account row, sign in.
   - Else create `EndCustomer` + account row, sign in.
5. If `phoneVerified=false` → trigger Flow 3 before order placement.

### Flow 2 — Phone OTP sign-in

1. `POST /api/customer-auth/phone/send-otp { phone }` — hash + store in `end_customer_verifications`, call `SmsSender.send`.
2. Rate limit: 3/hr per phone, 10/day per phone, 5/hr per IP. 429 on breach.
3. `POST /api/customer-auth/phone/verify-otp { phone, code }` — verify, sign in or create `EndCustomer(phone, phoneVerified=true)`.
4. Returning phone-OTP users skip re-verification.

### Flow 3 — One-time phone verification for Google users

1. After Google sign-in with `phoneVerified=false`, modal requests phone → reuses Flow 2 endpoints.
2. On success: set `phone`, `phoneVerified=true`, `phoneVerifiedAt`; insert `EndCustomerAccount(phone, phone)`.
3. If phone already belongs to a different `EndCustomer`: reject with "Phone already linked — please sign in with it instead." (Full merge deferred to v2.)

### Flow 4 — Checkout place-order

1. `POST /api/order-online/:slug/checkout` now requires `CustomerAuthGuard`.
2. Service: find-or-create `Customer` at this restaurant by `(restaurantId, endCustomer.phone)`:
   - Existing row with `endCustomerId=null` (staff-created walk-in) → stamp `endCustomerId`, inheriting prior order + loyalty history.
   - Missing row → create with `endCustomerId` set.
3. `Order` created with `status='pending_approval'` (unchanged backend behavior).

### Flow 5 — Session management

- Sessions: 30-day sliding expiry; touched on each authed request; daily cleanup job.
- Sign-out revokes session row and clears cookie.
- Customer account page lists active sessions, allows individual revoke.

## Staff Pending-Approval UI (addendum)

Backend already supports `pending_approval → active | cancelled` transitions
(`order.service.ts:689, 711`). Gap is purely UI.

- New section on business orders screen: **Pending Approval** list, visible to `RESTAURANT_OWNER | MANAGER | STAFF`.
- Filter: `status='pending_approval' AND orderSource='online'` (or `orderChannel='online'`).
- Actions per row: **Approve** → `PUT /api/orders/:id/status { status:'active' }`; **Reject** → same endpoint with `{ status:'cancelled', reason }`.
- Real-time updates via existing socket.io wiring.
- Audible + badge notification on new pending order.
- Mobile-responsive (managers approve from phones).
- No schema change, no new permissions.

## Loyalty Integration

No loyalty schema change. Points stay per-restaurant on `LoyaltyAccount`.
Auto-linking via `Customer.endCustomerId` enables:

- **Customer account view:** aggregate loyalty balances across all linked `Customer` rows — `GET /api/customer-auth/me/loyalty`.
- **Checkout preview:** "You'll earn N points" using existing per-restaurant rules.
- **Redeem at checkout:** existing loyalty redemption, callable from customer UI.

New controller `CustomerMeController` guarded by `CustomerAuthGuard`:

- `GET /api/customer-auth/me` — profile.
- `GET /api/customer-auth/me/loyalty` — per-restaurant balances.
- `GET /api/customer-auth/me/orders?slug=...` — order history.
- `GET /api/customer-auth/me/sessions`, `POST /api/customer-auth/me/sessions/:id/revoke`.

## Frontend Structure (SvelteKit)

```
src/routes/(public)/order-online/[slug]/
  +page.svelte              // menu browse (unchanged)
  checkout/
    +page.svelte            // gated — triggers AuthModal
    +page.server.ts
  account/
    +page.svelte            // orders, loyalty, addresses, sessions
    +layout.server.ts       // requires customer session

src/lib/
  customer-auth.ts          // new Better Auth client, cookie: customer_session
  components/customer-auth/
    AuthModal.svelte
    PhoneOtpForm.svelte
    PhoneVerifyGate.svelte
    CustomerSessionProvider.svelte
  components/online-ordering/
    LoyaltyCard.svelte
    OrderHistoryList.svelte

src/routes/(protected)/[business]/orders/pending-approval/
  +page.svelte              // staff approval screen
  +page.server.ts
```

Two Better Auth clients, distinct cookie names (`staff_session`, `customer_session`).
Cart persisted in `localStorage` keyed by `cart_<slug>`, cleared on successful order.

## Testing

### Backend (Jest, integration tests use real test DB per project convention — no DB mocks)

- `SmsSender` port + `ConsoleSmsSender`.
- OTP rate-limit logic.
- `EndCustomer` find-or-create-with-link resolver, phone-collision rejection.
- Customer auto-provision on checkout including staff-walk-in attach branch.
- Full Google OAuth callback round-trip with stubbed provider.
- `CustomerAuthGuard` rejects missing/expired/staff sessions.
- Multi-tenancy: customer from restaurant A cannot place order against restaurant B.
- `/me/loyalty` never leaks other customers' data.

### Frontend (Playwright)

- Happy path: browse → cart → Google sign-in (stubbed) → phone verify → place order → appears in account.
- Returning customer: cookie present → skips auth modal, no SMS.
- Staff approval: manager logs in → pending list → approve → status transitions → customer sees updated status.
- Cart survives auth redirect.
- OTP rate limit surfaces friendly 429.

## Rollout

- Add `onlineOrderingAuthEnabled` to existing online-ordering settings (per-business flag).
- **Off:** legacy guest-checkout path unchanged.
- **On:** checkout requires customer auth; browsing still public.
- Sequence: (1) ship schema + backend with flag off, (2) ship frontend + enable for pilot restaurant, (3) monitor 1 week, (4) wider rollout.
- Staff pending-approval UI ships independent of flag.

## Observability

- Structured logs: OTP sends (phone hashed), auth success/fail, phone-collision rejections, walk-in auto-link events.
- Metrics: `customer_auth.otp_sent_total{provider}`, `customer_auth.signin_total{provider,result}`, `customer_auth.phone_collision_total`, `customer_auth.walkin_autolink_total`.
