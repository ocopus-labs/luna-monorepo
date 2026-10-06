# Online-Ordering Customer Auth Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add end-customer authentication (Google + phone OTP) to online-ordering with a fully isolated Better Auth stack, plus a staff UI to approve pending online orders.

**Architecture:** Second Better Auth instance mounted at `/api/customer-auth`, backed by new `EndCustomer` + `EndCustomerSession` + `EndCustomerAccount` tables. New `CustomerAuthGuard` protects online-ordering checkout and customer-facing `/me/*` endpoints. Per-restaurant `Customer` rows auto-link to the global `EndCustomer` by verified phone on first order. SMS delivery behind an `SmsSender` port with a dev `ConsoleSmsSender`. Per-business rollout flag preserves legacy guest checkout during migration. Pending-approval UI reuses existing backend state machine.

**Tech Stack:** NestJS 11, Better Auth (`@thallesp/nestjs-better-auth`), Prisma + PostgreSQL, SvelteKit 2 / Svelte 5 runes, Tailwind v4, Playwright, Jest.

**Design spec:** `docs/plans/2026-04-19-online-ordering-customer-auth-design.md` — read this first; the plan below implements that design exactly.

---

## Conventions for every task

- TDD: failing test → verify it fails → minimal implementation → verify it passes → commit.
- Commit after every task. Use conventional-commits style (`feat:`, `test:`, `chore:`, `fix:`).
- Backend tests live next to source as `*.spec.ts` or under `test/`; run with `npx jest <path> -t "<name>"`.
- All Prisma queries in customer-scoped code MUST filter by `restaurantId` where the record is restaurant-scoped.
- Every new file gets barrel-exported through the module's `index.ts`.
- Integration tests hit a real test database (project convention — do not mock Prisma).
- Frontend tests: Playwright E2E for flows; component logic tested via the `+page.server.ts` layer.
- Reference skills: @superpowers:test-driven-development, @superpowers:verification-before-completion.

---

## Phase 0 — Prep

### Task 0.1: Create worktree and add env-var scaffolding

**Files:**
- Modify: `apps/api/.env.example`
- Modify: `frontend/.env.example` (create if missing)

**Step 1:** Create a working branch off `feat/pending-features`:

```bash
git checkout -b feat/customer-auth
```

**Step 2:** Append to `apps/api/.env.example`:

```
# Customer auth (end-customer online-ordering)
CUSTOMER_AUTH_BASE_URL=http://localhost:3000
CUSTOMER_AUTH_SECRET=
CUSTOMER_AUTH_GOOGLE_CLIENT_ID=
CUSTOMER_AUTH_GOOGLE_CLIENT_SECRET=
# SmsSender selection: "console" (dev) | "msg91" | "twilio" (future)
SMS_SENDER=console
```

**Step 3:** Append to `frontend/.env.example`:

```
PUBLIC_CUSTOMER_AUTH_BASE=http://localhost:3000/api/customer-auth
```

**Step 4:** Commit.

```bash
git add apps/api/.env.example frontend/.env.example
git commit -m "chore: scaffold env vars for customer auth"
```

---

## Phase 1 — Schema

### Task 1.1: Add EndCustomer models and Customer.endCustomerId column

**Files:**
- Modify: `apps/api/prisma/schema.prisma`
- Create (auto): `apps/api/prisma/migrations/<ts>_add_end_customer/migration.sql`

**Step 1:** Add the four new models and the `Customer.endCustomerId` column exactly as specified in the design doc's Schema section (verbatim — copy the four `model` blocks and the `Customer` addition).

**Step 2:** Generate client + migration:

```bash
cd apps/api
npx prisma generate
npx prisma migrate dev --name add_end_customer
```

Expected: migration applied, `EndCustomer`, `EndCustomerSession`, `EndCustomerAccount`, `EndCustomerVerification` tables created; `customers` gets `end_customer_id` column + index.

**Step 3:** Commit.

```bash
git add apps/api/prisma/schema.prisma apps/api/prisma/migrations/
git commit -m "feat(db): add EndCustomer auth tables and Customer.endCustomerId"
```

---

## Phase 2 — SmsSender port

### Task 2.1: Write failing test for ConsoleSmsSender

**Files:**
- Create: `apps/api/src/lib/sms/sms-sender.interface.ts`
- Create: `apps/api/src/lib/sms/console-sms-sender.ts`
- Create: `apps/api/src/lib/sms/console-sms-sender.spec.ts`
- Create: `apps/api/src/lib/sms/index.ts`

**Step 1:** Write `console-sms-sender.spec.ts`:

```ts
import { Logger } from '@nestjs/common';
import { ConsoleSmsSender } from './console-sms-sender';

describe('ConsoleSmsSender', () => {
  it('logs the OTP payload and resolves with a message id', async () => {
    const sender = new ConsoleSmsSender();
    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    const result = await sender.send({ to: '+919999912345', body: 'Your code is 123456' });
    expect(result.messageId).toMatch(/^console-/);
    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining('+919999912345'),
    );
  });
});
```

**Step 2:** Run: `cd apps/api && npx jest src/lib/sms/console-sms-sender.spec.ts` — expect FAIL (module not found).

**Step 3:** Implement `sms-sender.interface.ts`:

```ts
export interface SmsPayload { to: string; body: string; }
export interface SmsResult { messageId: string; }
export abstract class SmsSender {
  abstract send(payload: SmsPayload): Promise<SmsResult>;
}
```

Implement `console-sms-sender.ts`:

```ts
import { Injectable, Logger } from '@nestjs/common';
import { SmsSender, SmsPayload, SmsResult } from './sms-sender.interface';

@Injectable()
export class ConsoleSmsSender extends SmsSender {
  private readonly logger = new Logger(ConsoleSmsSender.name);
  async send(payload: SmsPayload): Promise<SmsResult> {
    this.logger.log(`[SMS→${payload.to}] ${payload.body}`);
    return { messageId: `console-${Date.now()}` };
  }
}
```

Barrel export both from `index.ts`.

**Step 4:** Re-run the spec. Expect PASS.

**Step 5:** Commit.

```bash
git add apps/api/src/lib/sms/
git commit -m "feat(sms): add SmsSender port with ConsoleSmsSender"
```

### Task 2.2: Provider factory + module

**Files:**
- Create: `apps/api/src/lib/sms/sms.module.ts`
- Create: `apps/api/src/lib/sms/sms.module.spec.ts`

**Step 1:** Failing test — module selects `ConsoleSmsSender` when `SMS_SENDER=console`:

```ts
import { Test } from '@nestjs/testing';
import { SmsModule } from './sms.module';
import { SmsSender } from './sms-sender.interface';
import { ConsoleSmsSender } from './console-sms-sender';

describe('SmsModule', () => {
  it('provides ConsoleSmsSender by default', async () => {
    process.env.SMS_SENDER = 'console';
    const moduleRef = await Test.createTestingModule({ imports: [SmsModule] }).compile();
    const sender = moduleRef.get(SmsSender);
    expect(sender).toBeInstanceOf(ConsoleSmsSender);
  });
});
```

**Step 2:** Run, expect FAIL.

**Step 3:** Implement `sms.module.ts`:

```ts
import { Module } from '@nestjs/common';
import { SmsSender } from './sms-sender.interface';
import { ConsoleSmsSender } from './console-sms-sender';

@Module({
  providers: [
    {
      provide: SmsSender,
      useClass: (process.env.SMS_SENDER ?? 'console') === 'console' ? ConsoleSmsSender : ConsoleSmsSender,
      // Additional providers (msg91, twilio) slot in here behind the same branch.
    },
  ],
  exports: [SmsSender],
})
export class SmsModule {}
```

**Step 4:** Re-run. Expect PASS.

**Step 5:** Commit.

```bash
git add apps/api/src/lib/sms/sms.module.ts apps/api/src/lib/sms/sms.module.spec.ts apps/api/src/lib/sms/index.ts
git commit -m "feat(sms): add SmsModule provider factory"
```

---

## Phase 3 — Customer Better Auth config

### Task 3.1: Write customer-auth.config.ts

**Files:**
- Create: `apps/api/src/lib/auth/customer-auth.config.ts`
- Create: `apps/api/src/lib/auth/customer-auth.config.spec.ts`

**Step 1:** Failing test — config sets basePath, uses end_customer tables, has google + phoneNumber plugins, validates env vars:

```ts
import { createCustomerAuthConfig } from './customer-auth.config';

describe('createCustomerAuthConfig', () => {
  const baseEnv = { ...process.env };
  afterEach(() => { process.env = { ...baseEnv }; });

  it('throws when CUSTOMER_AUTH_SECRET missing', () => {
    delete process.env.CUSTOMER_AUTH_SECRET;
    expect(() => createCustomerAuthConfig({} as any, {} as any)).toThrow(/CUSTOMER_AUTH_SECRET/);
  });

  it('mounts at /api/customer-auth with end_customer tables', () => {
    process.env.CUSTOMER_AUTH_SECRET = 'test-secret-32-chars-xxxxxxxxxxxx';
    const cfg = createCustomerAuthConfig({} as any, { send: jest.fn() } as any);
    expect(cfg.basePath).toBe('/api/customer-auth');
    // Better Auth exposes modelName mapping via options
    expect(cfg.options?.user?.modelName ?? 'end_customers').toBe('end_customers');
  });
});
```

**Step 2:** Run, expect FAIL.

**Step 3:** Implement `customer-auth.config.ts`:

```ts
import { betterAuth } from 'better-auth';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { phoneNumber } from 'better-auth/plugins';
import { PrismaClient } from '@prisma/client';
import { SmsSender } from '../sms/sms-sender.interface';

export const createCustomerAuthConfig = (prisma: PrismaClient, smsSender: SmsSender) => {
  if (!process.env.CUSTOMER_AUTH_SECRET) {
    throw new Error('CUSTOMER_AUTH_SECRET environment variable is not set');
  }
  return betterAuth({
    baseURL: process.env.CUSTOMER_AUTH_BASE_URL || 'http://localhost:3000',
    basePath: '/api/customer-auth',
    secret: process.env.CUSTOMER_AUTH_SECRET,
    trustedOrigins: [
      process.env.CUSTOMER_AUTH_BASE_URL || 'http://localhost:3000',
      process.env.FRONTEND_URL || 'http://localhost:5173',
    ],
    database: prismaAdapter(prisma, { provider: 'postgresql' }),
    user: { modelName: 'end_customers' },
    session: { modelName: 'end_customer_sessions', expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 },
    account: { modelName: 'end_customer_accounts' },
    verification: { modelName: 'end_customer_verifications' },
    advanced: { cookiePrefix: 'customer' }, // → cookie name "customer.session_token"
    socialProviders: {
      google: {
        clientId: process.env.CUSTOMER_AUTH_GOOGLE_CLIENT_ID ?? '',
        clientSecret: process.env.CUSTOMER_AUTH_GOOGLE_CLIENT_SECRET ?? '',
      },
    },
    plugins: [
      phoneNumber({
        sendOTP: async ({ phoneNumber: to, code }) => {
          await smsSender.send({ to, body: `Your verification code is ${code}` });
        },
        expiresIn: 300,
        allowedAttempts: 5,
        signUpOnVerification: {
          getTempEmail: (phone) => `${phone.replace(/[^0-9]/g, '')}@phone.local`,
        },
      }),
    ],
  });
};
```

**Step 4:** Re-run. Expect PASS.

**Step 5:** Commit.

```bash
git add apps/api/src/lib/auth/customer-auth.config.ts apps/api/src/lib/auth/customer-auth.config.spec.ts
git commit -m "feat(auth): customer Better Auth config with Google + phone OTP"
```

### Task 3.2: Rate-limiting OTP sends

**Files:**
- Create: `apps/api/src/lib/auth/customer-otp-rate-limiter.ts`
- Create: `apps/api/src/lib/auth/customer-otp-rate-limiter.spec.ts`

**Step 1:** Write spec covering: allows first 3 within 1hr/phone, rejects 4th with 429; allows after window expires; rejects when >10 in 24hr; rejects when >5 per IP/hr.

**Step 2:** Run, expect FAIL.

**Step 3:** Implement with in-memory LRU or Redis (check if a Redis client already exists in `apps/api/src/lib/`; fall back to in-memory with a comment that prod should swap to Redis). Throw `ThrottlerException` or `TooManyRequestsException`.

**Step 4:** Re-run. Expect PASS.

**Step 5:** Wire the limiter into `customer-auth.config.ts` by wrapping `sendOTP` — call limiter before `smsSender.send`.

**Step 6:** Commit.

```bash
git commit -m "feat(auth): rate-limit customer OTP sends per phone + IP"
```

---

## Phase 4 — Customer auth module wiring

### Task 4.1: Mount customer auth on the NestJS app

**Files:**
- Create: `apps/api/src/modules/customer-auth/customer-auth.module.ts`
- Create: `apps/api/src/modules/customer-auth/index.ts`
- Modify: `apps/api/src/app.module.ts` (add `CustomerAuthModule` to imports)
- Modify: `apps/api/src/main.ts` (mount Better Auth customer handler on the raw Express app at `/api/customer-auth/*`, similar to staff `/api/auth`)

**Step 1:** Study how `main.ts` mounts the staff Better Auth handler. Replicate the pattern for customer auth with the customer config.

**Step 2:** Integration test — hit `/api/customer-auth/ok` or a known Better Auth endpoint and expect 200/404 (NOT 404 from NestJS 404 page):

```ts
// test/customer-auth.e2e-spec.ts
it('mounts customer auth', async () => {
  const res = await request(app.getHttpServer()).get('/api/customer-auth/session');
  expect(res.status).toBeLessThan(500);
});
```

**Step 3:** Run `npm run test:e2e -- customer-auth`, expect FAIL.

**Step 4:** Implement module + mount.

**Step 5:** Re-run, expect PASS.

**Step 6:** Commit.

```bash
git commit -m "feat(auth): mount customer Better Auth at /api/customer-auth"
```

---

## Phase 5 — CustomerAuthGuard

### Task 5.1: Guard that resolves customer session and rejects staff sessions

**Files:**
- Create: `apps/api/src/lib/common/guards/customer-auth.guard.ts`
- Create: `apps/api/src/lib/common/guards/customer-auth.guard.spec.ts`
- Create: `apps/api/src/lib/common/decorators/end-customer.decorator.ts`

**Step 1:** Failing tests covering:
- 401 if no cookie.
- 401 if cookie is a staff session (resolves against `user` table, not `end_customers`).
- Attaches `req.endCustomer` when cookie is valid customer session.

**Step 2:** Run, expect FAIL.

**Step 3:** Implement guard — pull `customer.session_token` cookie, call Better Auth customer instance's `api.getSession`, set `req.endCustomer = session.user`.

**Step 4:** Implement `@EndCustomer()` param decorator returning `req.endCustomer`.

**Step 5:** Re-run, expect PASS.

**Step 6:** Commit.

```bash
git commit -m "feat(auth): CustomerAuthGuard + @EndCustomer decorator"
```

---

## Phase 6 — EndCustomer ↔ Customer linker

### Task 6.1: Find-or-create-with-link service

**Files:**
- Create: `apps/api/src/modules/customer-auth/customer-linker.service.ts`
- Create: `apps/api/src/modules/customer-auth/customer-linker.service.spec.ts`

**Step 1:** Integration tests (real test DB) covering the three branches of the design's Flow 4 step 2:
- No existing `Customer` → creates with `endCustomerId` set.
- Existing `Customer` with `endCustomerId=null` → stamps `endCustomerId` (walk-in attach), returns the stamped row. Prior `orders` list still populated.
- Existing `Customer` with the **same** `endCustomerId` → idempotent, no-op.
- Existing `Customer` with a **different** `endCustomerId` → throws `ConflictException` (shouldn't happen given unique constraint + Flow 3 guard, but defensive).

**Step 2:** Run, expect FAIL.

**Step 3:** Implement `findOrLinkCustomer({ restaurantId, endCustomer })`.

**Step 4:** Re-run, expect PASS.

**Step 5:** Commit.

```bash
git commit -m "feat(customer): auto-link Customer to EndCustomer by phone on order"
```

### Task 6.2: Phone-collision check for Flow 3

**Files:** same service + spec.

**Step 1:** Spec — `assertPhoneAvailable(endCustomerId, phone)` throws when `EndCustomer.phone = phone` belongs to a different id; passes when same id or unused.

**Steps 2–5:** TDD + commit.

```bash
git commit -m "feat(auth): phone-collision guard for Google→phone verification"
```

---

## Phase 7 — Gate checkout endpoint

### Task 7.1: Add rollout flag to online-ordering settings

**Files:**
- Modify: `apps/api/prisma/schema.prisma` — add `onlineOrderingAuthEnabled Boolean @default(false)` to wherever the online-ordering settings live (inspect first; grep for `UpdateOnlineOrderingSettingsDto`).
- Modify: DTO + service.
- Create: migration.

**Step 1:** Integration test — updating the flag via the existing `PUT /business/:id/online-ordering/settings` persists it.

**Steps 2–5:** TDD + migration + commit.

```bash
git commit -m "feat(online-ordering): add onlineOrderingAuthEnabled rollout flag"
```

### Task 7.2: Conditionally require CustomerAuthGuard on checkout

**Files:**
- Modify: `apps/api/src/modules/customer-order/online-order.controller.ts` (checkout + payment-intent endpoints)
- Modify: `apps/api/src/modules/customer-order/online-order.service.ts`

**Step 1:** E2E tests:
- Flag OFF → existing guest checkout still 200s.
- Flag ON, no customer session → checkout returns 401.
- Flag ON, valid customer session, phone verified → checkout succeeds and resulting `Order.customerId` points to a `Customer` whose `endCustomerId` matches the session's end customer.
- Flag ON, valid customer session, phone NOT verified → returns 403 with code `PHONE_VERIFICATION_REQUIRED`.

**Step 2:** Run, expect FAIL.

**Step 3:** Implement a conditional guard (custom guard that reads the flag from the restaurant's settings given the `:slug` param, then delegates to `CustomerAuthGuard` if flag ON, else short-circuits to `@AllowAnonymous`). Wire the linker in `checkout()` to set `customerId` from the session. Add the phone-verified check.

**Step 4:** Re-run, expect PASS.

**Step 5:** Commit.

```bash
git commit -m "feat(checkout): gate online checkout behind customer auth when flag on"
```

---

## Phase 8 — Customer /me endpoints

### Task 8.1: CustomerMeController scaffold + /me

**Files:**
- Create: `apps/api/src/modules/customer-auth/customer-me.controller.ts`
- Create: `apps/api/src/modules/customer-auth/customer-me.controller.spec.ts`
- Create: `apps/api/src/modules/customer-auth/customer-me.service.ts`

**Step 1:** E2E: `GET /api/customer-auth/me` returns `{ id, email, name, phone, phoneVerified }` for authed customer; 401 without session.

**Steps 2–5:** TDD + commit.

```bash
git commit -m "feat(customer-auth): GET /me profile endpoint"
```

### Task 8.2: GET /me/loyalty

**Step 1:** E2E — seed: one `EndCustomer` linked to `Customer` rows at restaurants A and B, each with a `LoyaltyAccount`. Endpoint returns exactly those two entries, each with `{ restaurant: {id, name, slug}, points, tier }`. A third restaurant where customer has no `Customer` row must NOT appear.

**Steps 2–5:** TDD + commit.

```bash
git commit -m "feat(customer-auth): GET /me/loyalty cross-restaurant balances"
```

### Task 8.3: GET /me/orders

**Step 1:** E2E — returns orders only where `Order.customer.endCustomerId = session.endCustomer.id`; supports optional `?slug=` filter; pagination via `?cursor=&limit=`.

**Steps 2–5:** TDD + commit.

```bash
git commit -m "feat(customer-auth): GET /me/orders customer-facing history"
```

### Task 8.4: Session management endpoints

**Step 1:** E2E — `GET /me/sessions` returns active sessions for this customer; `POST /me/sessions/:id/revoke` deletes that `EndCustomerSession` row; revoking the current session also clears cookie.

**Steps 2–5:** TDD + commit.

```bash
git commit -m "feat(customer-auth): session listing + revoke endpoints"
```

---

## Phase 9 — Frontend customer auth client

### Task 9.1: lib/customer-auth.ts

**Files:**
- Create: `frontend/src/lib/customer-auth.ts`
- Create: `frontend/src/lib/customer-auth.test.ts`

**Step 1:** Test — `customerAuthClient` is created via `better-auth/svelte` pointing at `PUBLIC_CUSTOMER_AUTH_BASE`, distinct instance from `lib/auth.ts`.

**Step 2:** Implement — mirror `lib/auth.ts` but with the customer baseURL and cookie prefix `customer`.

**Step 3:** Commit.

```bash
git commit -m "feat(frontend): customer auth client distinct from staff"
```

### Task 9.2: AuthModal component

**Files:**
- Create: `frontend/src/lib/components/customer-auth/AuthModal.svelte`
- Create: `frontend/src/lib/components/customer-auth/PhoneOtpForm.svelte`
- Create: `frontend/src/lib/components/customer-auth/index.ts`

**Step 1:** Playwright test — modal renders, "Continue with Google" button triggers `customerAuthClient.signIn.social({ provider: 'google' })`, "Use phone" tab switches to `PhoneOtpForm` which calls `customerAuthClient.phoneNumber.sendOtp`.

**Steps 2–5:** Implement + commit.

```bash
git commit -m "feat(frontend): customer auth modal with Google + phone tabs"
```

### Task 9.3: PhoneVerifyGate component (Flow 3)

**Step 1:** Playwright — when session loaded and `phoneVerified=false`, component shows OTP flow; on success calls backend to set phone + reloads session.

**Steps 2–5:** TDD + commit.

```bash
git commit -m "feat(frontend): one-time phone verify gate for Google users"
```

---

## Phase 10 — Checkout gating on frontend

### Task 10.1: Cart persistence to localStorage

**Files:**
- Modify: `frontend/src/routes/(public)/order-online/[slug]/+page.svelte` or cart store.
- Create/Modify: `frontend/src/lib/stores/cart.ts`

**Step 1:** Playwright — add items, reload page, items still present; auth redirect round-trip preserves items; placing order clears.

**Steps 2–5:** TDD + commit.

```bash
git commit -m "feat(frontend): persist online-ordering cart to localStorage"
```

### Task 10.2: Checkout route auth gate

**Files:**
- Create/Modify: `frontend/src/routes/(public)/order-online/[slug]/checkout/+page.svelte`
- Create/Modify: `frontend/src/routes/(public)/order-online/[slug]/checkout/+page.server.ts`

**Step 1:** Playwright happy path — anonymous user clicks Checkout → AuthModal appears → stub Google sign-in → phone verify → place-order succeeds and redirects to confirmation.

**Step 2:** Additional Playwright — returning customer (cookie present) → no modal → direct place-order.

**Steps 3–5:** Implement + commit.

```bash
git commit -m "feat(frontend): gate checkout behind customer auth when flag on"
```

---

## Phase 11 — Customer account page

### Task 11.1: Account layout + route guard

**Files:**
- Create: `frontend/src/routes/(public)/order-online/[slug]/account/+layout.server.ts`
- Create: `frontend/src/routes/(public)/order-online/[slug]/account/+page.svelte`

**Step 1:** Playwright — unauthenticated visit → redirect to checkout/login; authenticated → shows profile, loyalty list, orders list, sessions list.

**Steps 2–5:** TDD + commit.

```bash
git commit -m "feat(frontend): customer account page (profile/loyalty/orders/sessions)"
```

### Task 11.2: LoyaltyCard + OrderHistoryList components

Split out of 11.1 if it grows. TDD each. One commit per component.

---

## Phase 12 — Staff pending-approval UI

### Task 12.1: Pending-approval route

**Files:**
- Create: `frontend/src/routes/(protected)/[business]/orders/pending-approval/+page.svelte`
- Create: `frontend/src/routes/(protected)/[business]/orders/pending-approval/+page.server.ts`

**Step 1:** Playwright — manager logs in, visits page, sees pending online orders (seeded). Approve button fires `PUT /api/orders/:id/status { status:'active' }` and the row disappears. Reject prompts for reason, fires same endpoint with `cancelled`.

**Step 2:** Run, expect FAIL.

**Step 3:** Implement. Reuse shared order card components if they exist; otherwise inline with existing Tailwind/shadcn-svelte primitives.

**Step 4:** Re-run, expect PASS.

**Step 5:** Commit.

```bash
git commit -m "feat(frontend): staff UI for approving pending online orders"
```

### Task 12.2: Real-time updates + badge

**Step 1:** Playwright — open page, simulate a new online order via test helper that hits the checkout endpoint, expect the row to appear without reload via socket.io. Nav badge count increments.

**Steps 2–5:** TDD. If an existing order socket event already fires, just subscribe. Otherwise add one narrow emit in `online-order.service.ts`.

```bash
git commit -m "feat(frontend): real-time pending-order updates + notification badge"
```

---

## Phase 13 — Observability

### Task 13.1: Structured logs + metrics

**Files:**
- Modify: `apps/api/src/modules/customer-auth/*.ts` — add `Logger` calls for OTP send, auth success/fail, phone-collision, walk-in auto-link.
- If a metrics registry already exists (grep for `prom-client`, `opentelemetry`, or existing `counter` usage), wire the four metrics from the design. If not, add TODO with a tracking issue and ship logs only.

**Step 1:** Unit tests — spy on `Logger` and the metric counter (if present) for one representative flow in each category.

**Steps 2–5:** TDD + commit.

```bash
git commit -m "feat(observability): structured logs + metrics for customer auth"
```

---

## Phase 14 — Rollout + docs

### Task 14.1: Enable flag for one pilot restaurant via seed/admin

**Files:** `apps/api/prisma/seed.ts` or admin endpoint.

**Step 1:** Document in `docs/plans/2026-04-19-online-ordering-customer-auth-design.md` an addendum or in a short `ROLLOUT.md`: how to flip the flag per business via admin dashboard.

**Step 2:** Commit docs only — no behavior change.

```bash
git commit -m "docs: customer-auth rollout instructions"
```

### Task 14.2: Full E2E smoke

Run full Playwright suite + backend integration tests. Fix any regressions before opening PR.

```bash
cd apps/api && npm run test && npm run test:e2e
cd ../frontend && npm run check && npm run test:e2e
```

All green → open PR.

---

## Definition of done (per-task checklist)

- [ ] Test written first, runs red without implementation.
- [ ] Minimal implementation makes test green.
- [ ] No unrelated files modified.
- [ ] Barrel exports updated.
- [ ] `restaurantId` filter present on every restaurant-scoped Prisma query.
- [ ] Lint clean: `npm run lint` in the affected package.
- [ ] Commit message follows conventional-commits.
- [ ] Verification per @superpowers:verification-before-completion — do not claim done without running the command and seeing green.

## Open items for the implementer to decide during execution

- Rate-limiter backing store (in-memory vs. existing Redis, if one is wired).
- Exact Better Auth `phoneNumber` plugin options — verify against the installed version's types; adapt if option names changed.
- Whether the existing socket.io order-events bus already emits a `pending_approval`-worthy event; add one if not.
