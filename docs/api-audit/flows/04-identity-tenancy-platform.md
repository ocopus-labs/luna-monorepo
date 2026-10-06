# 04 — Identity, Tenancy & Platform (staff side)

> Scope: `auth` (Better Auth staff instance + `/users/*` controller + 3 AM crons), `account`, `business` (incl. features + business types), `onboarding`, `team`, `franchise`, `subscription` (plans, checkout, Dodo webhook, retry cron, 4 AM / 5 AM crons), `admin`, `announcement`, `health`, `mail`, `search`, `notification.controller`.
> Source of route list: `docs/api-audit/01-ENDPOINT-INVENTORY.md` (regenerated). Paths below are relative to `/api/v1` unless they start with `/api/auth`, `/webhook` or `/health`.
> All file refs are relative to `apps/api/src/`. Read from code on branch `feat/customer-auth`, 2026-10-05.
> **CONFIRMED** = traced end to end in code. **SUSPECTED** = depends on runtime/provider behaviour I could not run (needs a test to settle).

---

## 0. Platform facts this file relies on

| Fact | Where | Consequence for this domain |
|---|---|---|
| Global guards, in order: `MaintenanceGuard` → `CodedThrottlerGuard` → Better Auth `AuthGuard` → local `RolesGuard` → `BusinessAccessGuard` → `FeatureAccessGuard`; then `HttpCacheInterceptor` | `app.module.ts:180-236` | Maintenance runs **before** auth, so it can't know who's calling. |
| Two different `@Roles` decorators. `admin`, `announcement`, `auth`, `business` import `Roles` from `@thallesp/nestjs-better-auth` (metadata key `"ROLES"`), and Better Auth's `AuthGuard` enforces it against **`session.user.role`** (the global `User.role` column). The local `RolesGuard` reads `'roles'` (`lib/common/decorators/roles.decorator.ts`) and nobody in this domain uses it. | `node_modules/@thallesp/nestjs-better-auth/dist/index.mjs:227-233` | The global `User.role` is the only source of truth for SUPER_ADMIN. Default is `'user'` (`lib/auth/auth.config.ts:143`), and only `PATCH /admin/users/:id/role` changes it. |
| `BusinessAccessGuard` resolves membership **only when the route param is literally `businessId`** | `lib/common/guards/business-access.guard.ts:30` | `/business/:id*` and `/franchise/:id*` have to check membership in the handler. They do (see Flow 2 and Flow 6). |
| Franchise fallback in the guard: if there's no `BusinessUser`, it uses `FranchiseUser.role` **verbatim** as the business role (`franchise_owner` / `manager` / `viewer`) | `business-access.guard.ts:140-170` | See IDT-13. |
| `HttpCacheInterceptor` key = `http:` + `originalUrl`. It ignores the user, caches GET only, is never invalidated, and responds with `Cache-Control: public` | `lib/common/interceptors/http-cache.interceptor.ts:52-75` | See IDT-27. |
| `AuditLogService.create(null, …)` returns silently, because `AuditLog.restaurantId` is NOT NULL | `lib/common/services/audit-log.service.ts:23`, `prisma/schema.prisma:1138` | Platform-level admin actions leave no audit trail (IDT-22). |
| Global `ValidationPipe({ whitelist: true })`. A body typed as a TS **interface** or inline type has metatype `Object`, so nothing is validated or stripped. | `main.ts:173-178` | `/mail/*` bodies pass through untouched (IDT-01). |
| There's no distributed lock anywhere (no advisory lock, redlock, or BullMQ-only scheduling) | grep | Every `@Cron` runs on every instance (IDT-40). |

### Inventory corrections (verified)

| Inventory row (old) | Real route | Access |
|---|---|---|
| `GET /admin/announcements/active` | `GET /announcements/active` (`announcement/announcement.controller.ts:103`) | Any signed-in user. No `@Roles`. |
| `POST /admin/announcements/:id/dismiss` | `POST /announcements/:id/dismiss` (`:115`) | Any signed-in user. |
| `GET /business/:businessId/onboarding/incomplete` | `GET /onboarding/incomplete` (`onboarding/onboarding.controller.ts:65`) | Any signed-in user. No guard membership check, but the service scopes to `ownerId = session.user.id AND status <> 'deleted'` (`onboarding.service.ts:~104`), so only the caller's own owned businesses come back. **OK.** |
| `GET /health` | `/health` at the root. It's excluded from the `api/v1` prefix (`main.ts:189`). | PUBLIC |

---

## 1. Overview and state machines

### 1.1 User (staff identity, `User` table, Better Auth)

| From | To | Trigger | Code |
|---|---|---|---|
| — | `unverified` (emailVerified=false) | `POST /api/auth/sign-up/email`. Google / email-OTP sign-in creates a user directly. Welcome email from the `user.create.after` hook. | `lib/auth/auth.config.ts:59-101` |
| unverified | `verified` | Better Auth verify (OTP; `overrideDefaultEmailVerification`). Also force-verify via `POST /users/verify-email` (global role SUPER_ADMIN/FRANCHISE_OWNER) or `POST /admin/users/:id/verify-email`. | `auth.config.ts:105-139`; `auth/auth.service.ts:351`; `admin/admin.service.ts:2236` |
| verified | `deletion_pending` (`deletionRequestedAt` set) | `DELETE /users/me` | `auth/anonymization.service.ts:82` |
| deletion_pending | verified | `POST /users/me/cancel-deletion` (the success message says "contact support", but the endpoint exists) | `anonymization.service.ts:115` |
| deletion_pending (>30 d) | `anonymized` | 3 AM cron `DataRetentionService.executeRetentionPolicies` → `anonymizeUser`. **Fails for anyone with audit-log rows (IDT-05), so in practice the user never leaves deletion_pending.** | `auth/data-retention.service.ts:18-63` |
| any | `banned` (`User.banned=true`) | `POST /admin/users/bulk-action` (BAN). Sessions are **not** revoked (IDT-23). | `admin.service.ts:1540` |
| any | memberships `suspended` (User.banned untouched) | `POST /users/users/:userId/ban`, which only suspends every `BusinessUser` row | `auth.service.ts:295-330` |
| any | `deleted` (hard) | `DELETE /admin/users/:id`. Blocked if the user owns any business or is super_admin. | `admin.service.ts:2340` |
| any | global role X | `PATCH /admin/users/:id/role`. Any `USER_ROLES` value, including `super_admin`. | `admin.service.ts:889`, `admin/dto/update-user-role.dto.ts` |

Sessions last 7 days and refresh daily (`auth.config.ts:212`). A 3 AM cron purges expired sessions (`auth.service.ts:422`). Impersonation sessions last 1 h (`admin.service.ts:1895`).

### 1.2 Business (`Restaurant.status`)

| From | To | Trigger | Enforced anywhere? |
|---|---|---|---|
| — | `active` | `POST /business`, `POST /franchise/:id/businesses/create` | — |
| active | `inactive` / `suspended` / `active` | **Owner** via `PATCH /business/:id` with `status` (`business/dto/update-business.dto.ts:5-15`, `business.service.ts:349`). Admin via `PATCH /admin/businesses/:id/status` and bulk-action. | **No.** Nothing reads `status` except list filters (IDT-03). |
| any | `deleted` (soft) | `DELETE /business/:id` (owner / franchise_owner), `DELETE /admin/businesses/:id`, admin status `deleted` | Only list endpoints hide it (`getUserBusinesses`, `account`, `franchise.getBusinesses`, `onboarding/incomplete`). The guard and the `/business/:id` routes don't (IDT-03). |
| deleted | active | Admin only: `PATCH /admin/businesses/:id/status {status:'active'}`. The owner has no restore. | — |

Onboarding sub-state: `onboardingState` (JSON) and `onboardingCompletedAt` (one-way, can't be reset) via `PATCH /business/:businessId/onboarding`.

### 1.3 Feature set (`enabledFeatures[]`, `featureGraceExpiresAt`)

| From | To | Trigger |
|---|---|---|
| — | type defaults | `POST /business` → `getDefaultFeatures(type)` (`business.service.ts:89`) |
| set | set + slug (+deps) | `POST /business/:businessId/features/enable`. Tier and slot check; read-modify-write, so racy (IDT-31). |
| set | set − slug (−dependents) | `POST /business/:businessId/features/disable`. Core features can't be disabled. |
| set | revalidated for new type | `PATCH /business/:id {type}` → `revalidateFeaturesForType`. **`biz-features` isn't busted** (IDT-28). |
| normal | `grace` (extras read-only, writes 403 `FEATURE_GRACE_READONLY`) | `setFeatureGracePeriod(ownerId)` (+7 d) on: immediate cancel, `subscription.cancelled` webhook, 5 AM expiry cron (`subscription.service.ts:570`) |
| grace | core-only | 4 AM cron `handleExpiredGracePeriods` (`subscription.service.ts:498`). **Also hits owners who re-subscribed during grace** (IDT-08). |

### 1.4 Membership (`BusinessUser.status` / `FranchiseUser.status`)

| From | To | Trigger | Who |
|---|---|---|---|
| — | `active` | `POST /team/invite` (if the email already has an account: added immediately, **no consent**), `POST /team/add` (by raw userId, no consent), business create (owner row), admin transfer (upsert) | OWNER / FRANCHISE_OWNER / **MANAGER** |
| — | *nothing persisted* | `POST /team/invite` for an unknown email: only an email and an audit row. **The invite has no record, token, accept step, revoke or resend** (IDT-18). | |
| active | suspended | `POST /team/:id/suspend` (OWNER/FO) **or `PATCH /team/:id {status}` (MANAGER too)** (IDT-02) | |
| suspended/inactive | active | `POST /team/:id/reactivate` (OWNER/FO), or `PATCH /team/:id` | |
| any | deleted (hard) | `DELETE /team/:id` (OWNER/FO; last-owner check) | |
| role X | role Y ∈ {manager, staff, viewer, accountant} | `PATCH /team/:id/role` (OWNER/FO), **`PATCH /team/:id` (MANAGER too)** | |
| owner | manager | Only admin `POST /admin/businesses/:id/transfer-ownership`. **Owners can't transfer ownership themselves** (IDT-19). | |
| Franchise: — → active | `POST /franchise/:id/staff` (franchise_owner; any existing user, any role **including `franchise_owner`**) | |
| Franchise: active ↔ inactive / role change | `PATCH /franchise/:id/staff/:userId` (can't touch *another* owner; **can demote self**) | |
| Franchise: → deleted | `DELETE /franchise/:id/staff/:userId` (**never for a franchise_owner**) | |

None of these transitions invalidates `biz-access:v2:*`, `user-businesses:*` or `biz-ctx:*` (§3c).

### 1.5 Subscription (`Subscription.status`, per **user**, i.e. the business owner)

```
             ensureSubscription (GET /subscription/me, checkout)
   (none) ───────────────────────────────► active[free]  (periodEnd = +1 month, never renewed;
                                                          a NEW free row is created lazily after it lapses)
 active[free] ── checkout → Dodo → webhook subscription.active / .updated ──► active[paid]
 active[paid] ── payment.failed / subscription.past_due ──► past_due ──(no exit except a later .active/.updated or payment.succeeded)
 active[paid] ── POST /subscription/cancel ──► cancelAtPeriodEnd=true locally, BUT Dodo is told status=cancelled NOW
                  └─► Dodo sends subscription.cancelled ──► canceled[free] + grace (IDT-06)
 cancelAtPeriodEnd & periodEnd<=now ── 5 AM cron ──► canceled[free] + grace
 canceled ── any late subscription.updated/.active ──► active[paid] again (IDT-04)
 trialing ── only via webhook 'subscription.trialing' (not a Dodo event name, SUSPECTED); trialStart/trialEnd never written
 admin: PATCH /admin/subscriptions/:id/cancel | change-plan | extend-trial  → DB only, Dodo untouched (IDT-07)
```

| Status | Meaning in `getActiveSubscription` (`subscription.service.ts:37`) | Meaning in `getBusinessTier` (feature tier, `business.service.ts:857`) | Meaning in usage limits (`usage-tracking.service.ts:66-99,209`) |
|---|---|---|---|
| active / trialing | counted if `currentPeriodEnd > now` | counted regardless of period end | counted regardless of period end (no `orderBy`) |
| past_due | counted if periodEnd > now | **not counted** (tier falls to FREE) | not counted |
| canceled | no | no | no |

The three readers disagree, so the same owner can be "PRO" in `/business/slug/:slug/context`, "FREE" for feature slots, and "PRO" for location limits at the same moment.

### 1.6 Webhook event (`WebhookEvent.status`)

```
(new) ─upsert─► pending ─process ok─► processed      (terminal)
                    └─process throws─► failed (retryCount+1)
failed ─cron every min, after backoff─► pending_retry (retryCount+1)   ← NOTHING EVER PROCESSES THIS (IDT-09)
failed ─POST /admin/webhooks/:id/retry─► pending                         ← NOTHING EVER PROCESSES THIS
failed with retryCount>=5 ─► stays 'failed', logged every minute as "exhausted"
any row older than 90 d ─3 AM cron─► deleted
```

### 1.7 Impersonation (`ImpersonationSession`)

`POST /admin/users/:id/impersonate` creates a `Session` row for the target (raw UUID token) plus an `ImpersonationSession` keyed by the admin's session id, and sets cookies. `POST /admin/impersonate/stop` (`@AllowAnonymous`, authenticated by the `admin_session_token` cookie) deletes both. Nothing ever expires the `ImpersonationSession` row (IDT-16).

---

## 2. Flows

### Flow 1: Sign up → verify → create business → onboarding → first menu

| # | Call | Who | Side effects / notes |
|---|---|---|---|
| 1 | `POST /api/auth/sign-up/email` (Better Auth, Express-level, outside Nest) | anon | Creates `User` (role `user`) and `Account`. Sends verification OTP and welcome email. The Dodo plugin creates a Dodo customer when configured (`auth.config.ts:166`). Password min 8 / max 128. |
| 2 | `POST /api/auth/email-otp/verify-email` | anon | Sets `emailVerified`. Sign-in requires it (`requireEmailVerification: true`). |
| 3 | `POST /api/auth/sign-in/email` | anon | Signed session cookie, 7 d. |
| 4 | `GET /business/types` | auth | Static config. |
| 5 | `POST /business` | any user | `checkLocationLimit(ownerId)` counts **all** restaurants with `ownerId`, deleted ones included (IDT-24). Slug from `generateSlug` (check-then-insert race). Cloudinary upload outside the tx. **One `$transaction`:** restaurant + owner `BusinessUser(restaurant_owner)` + `AuditLog business.create` + 10 expense categories. Afterwards it deletes `user-businesses:{owner}`. No subscription row is created here. |
| 6 | `GET /business/slug/:slug/context` | member | Cached 5 min per user (`biz-ctx`). Returns role and the owner's subscription. |
| 7 | `GET/PATCH /business/:businessId/onboarding` | SUPER_ADMIN*/FRANCHISE_OWNER/RESTAURANT_OWNER/MANAGER (membership role) | JSON merge; `complete:true` stamps `onboardingCompletedAt` once. Read-modify-write without a lock. |
| 8 | `GET /onboarding/incomplete` | auth | Scoped to caller-owned, non-deleted businesses. |
| 9 | Menu creation | see the menu flow doc | — |

\* `SUPER_ADMIN` in `@BusinessRoles` would require a `BusinessUser` row with role `super_admin`. Platform admins don't have one, so the guard 403s before the role check. Platform support can only reach business routes through impersonation.

### Flow 2: List / switch business (`/business/:id` priority check)

| Call | Membership enforced by | Role check | Status check | Verdict |
|---|---|---|---|---|
| `GET /business` | service `getUserBusinesses` (active `BusinessUser` + active `FranchiseUser`) | — | hides `deleted` | OK. Cached 5 min (§3c). |
| `GET /business/:id` | `findByIdWithAccess` (`business.service.ts:541`): active membership or active franchise membership, else 403 | none (any member) | **none** | Not an IDOR. Works on deleted/suspended businesses. |
| `GET /business/slug/:slug`, `/slug/:slug/context` | `findBySlugWithAccess` / `getBusinessContext` | none | none | Same. |
| `PATCH /business/:id` | controller `validateBusinessAccess` (`business.controller.ts:302`) | restaurant_owner, franchise_owner, super_admin* | none | Not an IDOR. **The owner can write `status`** (IDT-03). |
| `PATCH /business/:id/settings` | same | restaurant_owner, franchise_owner, manager | — | OK (whitelisted DTO). |
| `PATCH /business/:id/logo` | same | restaurant_owner, franchise_owner | — | OK. |
| `DELETE /business/:id` | same | restaurant_owner, franchise_owner, super_admin* | — | Not an IDOR. A **franchise co-owner / franchise_owner can delete every linked location** (IDT-13). |
| `GET /business/:businessId/features` | guard | any member | — | OK. |
| `POST …/features/enable|disable|preview-type-change` | guard | `@BusinessRoles(restaurant_owner, super_admin*)` | — | OK, but franchise_owner is excluded (inconsistent with PATCH). |

**Answer to the priority question:** every `/business/:id*` handler checks membership and role in the controller or service. There's no cross-tenant IDOR there. The gaps are the missing **status** checks and the franchise role mapping.

### Flow 3: Invite staff → accept → role change → remove

| # | Call | Who (membership role) | Effect |
|---|---|---|---|
| 1 | `POST /business/:businessId/team/invite {email, role∈ASSIGNABLE, customPermissions?, message?}` | owner, franchise_owner, **manager** | Checks `checkTeamMemberLimit` (counts every `BusinessUser` row). **Existing email:** `addExistingUser` → active membership immediately, plus a notification email. **Unknown email:** audit row and a "Create account" email to `/register?email=…`. Nothing is stored (IDT-18). Exact-match email lookup (IDT-36). |
| 1b | `POST …/team/add {userId, role, customPermissions?}` | owner, franchise_owner, manager | Adds **any platform user by id**. No consent, no notification. |
| 2 | "Accept" | — | **There's no endpoint.** A new user who signs up isn't attached to anything. The owner has to invite again once the account exists. |
| 3 | `PATCH …/team/:id/role {role}` | owner, franchise_owner | Resets `permissions` to the role defaults. "Only owner" guard counts owners regardless of status. |
| 3b | `PATCH …/team/:id {role?, status?, permissions?}` | owner, franchise_owner, **manager** | Blocks only a target whose role is `restaurant_owner`. **A manager can edit their own row, other managers, and a franchise_owner row, including arbitrary `permissions[]`** (IDT-02). |
| 4 | `PATCH …/team/:id/permissions` | owner, franchise_owner | Free-form string array. Not used by `BusinessAccessGuard` (role-only `hasPermission`), but **used by the agent tool surface** (`agent/agent-tools.core.ts:100`). |
| 5 | `POST …/team/:id/suspend` / `reactivate` | owner, franchise_owner | Status flip. Reactivate doesn't re-check limits (count unchanged). |
| 6 | `DELETE …/team/:id` | owner, franchise_owner | Hard delete. Can't remove the only owner. **No cache invalidation**: the removed user keeps access for up to 300 s (IDT-10). |
| — | All of the above | — | Whole controller is `@RequireBusinessFeature('team')`. If `team` is disabled or trimmed after a downgrade, the owner **can't remove or suspend anyone** (IDT-26). |

### Flow 4: Toggle feature (enable / disable / grace)

`POST /business/:businessId/features/enable {featureKey}`
1. Guard: membership + role `restaurant_owner`.
2. `isValidFeature`, type availability, already-enabled check.
3. Tier = `getBusinessTier` (owner's active/trialing sub via `ownerId`, franchise plan ignored). Slot check: FREE gets `freeExtraSlots`, anything else 999.
4. `restaurant.update(enabledFeatures = old + new)`. Read-modify-write, no tx or optimistic check (IDT-31).
5. `del biz-features:{id}`, bump `biz-ctx-ver:{slug}`.

Grace: see §1.3. During grace, `FeatureAccessGuard` 403s non-GET calls on extras. The 4 AM cron trims to core features, doesn't bust either cache, and doesn't check whether the owner has re-subscribed.

### Flow 5: Subscribe / upgrade / downgrade / cancel (Dodo)

| # | Call | Effect |
|---|---|---|
| 1 | `GET /subscription/plans` (PUBLIC, cached 300 s by URL) | Active public plans. Admin plan edits stay invisible for up to 5 min. |
| 2 | `POST /subscription/checkout {planSlug, returnUrl?}` | `ensureSubscription` (creates a free row if none is active), then a Dodo checkout with `metadata.user_id` and `plan_slug`. `returnUrl` accepts any URL (`@IsUrl`) (IDT-38). **Nothing stops an already-paying user from opening a second checkout** (IDT-11). |
| 3 | Dodo → `POST /webhook/dodo` | Raw body captured at `main.ts:144-149`, signature checked via `client.webhooks.unwrap` (standard-webhooks: id + timestamp + HMAC). Then idempotency → process → mark (below). |
| 3a | `subscription.active` **or `subscription.updated`** | `activateSubscription(sub_id, customer_id, product_id, metadata, created_at, expires_at)`. Picks the user's latest row by `createdAt` and sets it to `active` with the new plan. **Ignores `data.status`** (IDT-04). `periodEnd` comes from `expires_at`, or now+30 d if absent (SUSPECTED wrong field; Dodo uses `next_billing_date`). |
| 3b | `payment.succeeded` | Order payment (`metadata.payment_type=customer_order`) → creates a `Payment` and marks the order paid (amount = order's own total; IDT-17). Subscription → `updateBillingPeriod` only if the payment payload has both `created_at` and `expires_at`, plus `resetMonthlyUsage`. |
| 3c | `payment.failed`, `subscription.past_due` | → `past_due` |
| 3d | `subscription.cancelled` | → `canceled`, free plan, `dodoSubscriptionId=null`, 7-day grace |
| 3e | `subscription.trialing` | → `trialing` |
| 3f | `payment.refunded`, `payment.dispute.*` | **log only** |
| 3g | anything else (`subscription.on_hold`, `.renewed`, `.expired`, `.failed`, `.plan_changed`, `refund.*`, `dispute.*`) | `Unhandled webhook type` → marked **processed** (IDT-20) |
| 4 | `POST /subscription/change-plan {planSlug}` | If the active sub has a Dodo id **and status==='active'**: Dodo `changePlan` (prorated immediately), and the local row waits for the webhook. Otherwise a **new checkout** (trialing/past_due users end up with a second Dodo subscription) (IDT-11). No check for being over limits on downgrade (IDT-25). |
| 5 | `POST /subscription/cancel` | Dodo `subscriptions.update({status:'cancelled'})` = **immediate cancel at Dodo**. Locally sets `cancelAtPeriodEnd=true` and tells the user "at end of billing period" (IDT-06). |
| 6 | `POST /subscription/portal` | Dodo portal link. |
| 7 | 5 AM cron | `cancelAtPeriodEnd && periodEnd<=now && status∈{active,trialing}` → canceled/free + grace |
| 8 | 4 AM cron | grace expired → core-only |
| 9 | every minute | retry cron (no-op, IDT-09) |

Idempotency (`dodo-webhook.controller.ts:96-121`): `findUnique(eventId)` → skip if `processed` → `upsert(status:'pending')` → process → `update(processed|failed)`. There's no claim step, so two concurrent deliveries with the same id both process (IDT-15). Recoverable errors (Prisma P1001/2/8/17, ECONN*, "timeout") return 500 so Dodo retries. Everything else returns 200 and is left to the dead retry cron.

### Flow 6: Franchise create → link business → franchise roles

| # | Call | Check | Effect |
|---|---|---|---|
| 1 | `POST /franchise` | `checkMultiLocationAccess` (plan `maxLocations` >1 or -1) | Tx: franchise + `FranchiseUser(franchise_owner)` |
| 2 | `GET /franchise/:id`, `/slug/:slug` | `getUserRole` (active member) | — |
| 3 | `POST /franchise/:id/businesses {businessId}` | franchise_owner **and** `business.ownerId === caller` | Sets `franchiseId`. No cache bust. |
| 3b | `POST /franchise/:id/businesses/create` | franchise_owner | `BusinessService.create` with franchise context (atomic). The franchise-plan limit check falls back to the user plan because nothing ever creates a franchise subscription (`Subscription.franchiseId` isn't set by checkout). |
| 4 | `DELETE /franchise/:id/businesses/:businessId` | franchise_owner | `franchiseId=null`. **Franchise staff keep access for ≤300 s** (cache). The business owner can't detach their own business. |
| 5 | `POST /franchise/:id/staff {email, role∈{franchise_owner,manager,viewer}}` | franchise_owner | Existing user only, added `active` immediately (no consent). |
| 6 | `PATCH /franchise/:id/staff/:userId` | franchise_owner; can't modify **another** owner | Can demote self, which leaves the franchise with no owner (IDT-14). |
| 7 | `DELETE /franchise/:id/staff/:userId` | franchise_owner; target can't be an owner | A co-owner can never be removed (IDT-14). |
| 8 | `DELETE /franchise/:id` | franchise_owner | `status='deleted'`. **Nothing checks franchise status**: the guard fallback and `validateFranchiseAccess` keep granting access (IDT-12). |
| — | Business access via franchise | guard fallback | `franchise_owner` → acts as `franchise_owner` (allowed wherever owner is). `manager` → **business MANAGER on every location** (the service comment says "read access only"). `viewer` → viewer. |

### Flow 7: Delete account / delete business / restore

| Call | Effect | Gaps |
|---|---|---|
| `DELETE /users/me` | `deletionRequestedAt=now`, audit rows per owned business | No sole-owner check. Sessions untouched. Businesses, memberships and the Dodo subscription untouched. |
| `POST /users/me/cancel-deletion` | Clears the flag | — |
| 3 AM cron (+30 d) | `anonymizeUser` in one tx: user PII, **all `Customer` rows of owned businesses** wiped, sessions/accounts deleted, `auditLog.userId = 'REDACTED-…'` | That last statement violates the FK `audit_logs_user_id_fkey` (`prisma/migrations/20251112151059_init/migration.sql:538`), the whole tx rolls back, and the same thing happens every night (IDT-05). |
| `POST /users/me/export` | Synchronous JSON export | — |
| `DELETE /business/:id` | `status='deleted'`, audit, `del user-businesses:{caller}` | Subscription not touched. Other members' caches not touched. Business stays reachable (IDT-03). Still counts toward the location limit (IDT-24). |
| Restore business | Admin only, via status PATCH | No owner path. |
| `DELETE /admin/users/:id` | Tx: sessions, 2FA, accounts, memberships, user | Blocked if the user owns a business. `biz-access` not busted. Not audited (IDT-22). |

### Flow 8: Super-admin operations and impersonation

All 50 `/admin/*` routes use `@Roles([super_admin])` at class level (Better Auth guard → `User.role`). The exception is `POST /admin/impersonate/stop` (`@AllowAnonymous`). Admin routes take `:id` (not `businessId`), so the tenant guard and middleware are skipped by design.

| Area | Notes |
|---|---|
| Business status / bulk suspend | Written only, never enforced (IDT-03) |
| Transfer ownership | Tx: `ownerId`, upsert new owner `BusinessUser`, previous owner → manager, audit. Caches not busted. **The previous owner's subscription keeps governing tier** until the new owner subscribes (`getBusinessTier` uses `ownerId`). |
| Subscriptions cancel / change-plan / extend-trial | DB only, Dodo untouched (IDT-07). `extend-trial` only accepts `trialing`, which barely ever happens. |
| Webhook retry | Sets `pending`, and nothing consumes it (IDT-09) |
| Reset password | **Stub.** Returns a random string it never stores (IDT-21). |
| Disable 2FA / verify email / revoke sessions / delete user / role change | Work, but leave **no audit row** (IDT-22) |
| Impersonate | Writes a raw-UUID session token into the session cookie (IDT-16). One active impersonation per admin session, and the row never expires. Impersonated actions are attributed to the target user only. |
| Maintenance mode (`PATCH /admin/settings platform.maintenance_mode=true`) | Locks out `/api/v1/admin/*` too (IDT-29) |

### Flow 9: Announcements

| Call | Who | Notes |
|---|---|---|
| `GET/POST/PATCH/DELETE /admin/announcements[/:id][/publish]` | super_admin | CRUD |
| `GET /announcements/active` | any signed-in user | Filters by `target` against **global** `session.user.role` (`announcement.service.ts:86-100`). That's `'user'` for everyone except admins, so `business_owners` / `staff` / plan-targeted announcements never show (IDT-35). |
| `POST /announcements/:id/dismiss` | any signed-in user | Upsert of a dismissal. Any id that exists works, including unpublished ones (harmless). |

### Flow 10: Misc platform

| Route | Notes |
|---|---|
| `GET /health` | PUBLIC: DB ping, 300 MB heap, disk 90%. Throttled like everything else. Reveals heap/disk state publicly (low). |
| `POST /mail/{send,welcome,verify,reset-password,notify}` | **Any signed-in user, arbitrary recipient and content** (IDT-01) |
| `GET /business/:businessId/search` | Any member (VIEWER/STAFF included) can search orders, customers, **expenses**, inventory (IDT-34) |
| `POST/DELETE /business/:businessId/notifications/device-token`, `GET …/history` | Guarded. Token upsert keyed `(userId, token)`. OK. |
| `GET /account/dashboard`, `/account/businesses/summary` | Active `BusinessUser` memberships only (franchise-only access isn't included). **No role filter**: a STAFF/VIEWER sees revenue for every outlet they belong to (IDT-34). In-process 60 s cache per user. |
| `GET /users/permissions/check?userId=…` | Any signed-in user can query **any** userId. Checks the first membership found, not a specific business (IDT-37). |
| `/users/users*` | Global-role gated, **no tenant check** (IDT-32) |

---

## 3. Findings

Severity: CRITICAL = exploitable now with real harm, ship-blocker. HIGH = data/money/authz defect likely to bite at launch. MEDIUM = real bug with bounded impact. LOW = hygiene / edge.

### 3a. Loops

| ID | Sev | Status | Location | Failure scenario | One-line fix | Suggested test |
|---|---|---|---|---|---|---|
| IDT-05 | HIGH | CONFIRMED | `auth/anonymization.service.ts:69-72`; FK at `prisma/migrations/20251112151059_init/migration.sql:538` | Any user with an audit-log row (every owner has `business.create`, plus the `user.deletion_requested` rows created at request time) → `auditLog.updateMany({userId:'REDACTED-…'})` violates the FK and the tx rolls back. The 3 AM cron retries **every night forever**. GDPR erasure never completes, and nobody is alerted beyond an error log. | Set `userId: null` (the FK is `ON DELETE SET NULL`, the column is nullable) and stash the hash in `details`. | Integration: user with an audit row and `deletionRequestedAt` 31 d ago → run `executeRetentionPolicies` → assert email redacted and audit rows have `userId` null. |
| IDT-09 | HIGH | CONFIRMED | `subscription/dodo/dodo-webhook-retry.service.ts:52-58`; `lib/queues/webhook-retry.processor.ts:25-31`; `admin/admin.service.ts:1509-1530` | The cron moves `failed` → `pending_retry`. Admin retry moves `failed` → `pending`. **No code reprocesses either status.** Every non-recoverable failure (missing plan for a product id, P2002 from IDT-10a, etc.) is lost. The dashboard shows "retrying". Each instance also increments `retryCount`, which double-counts. | Make the cron call the same `processWebhookEvent(payload)` on the stored payload, claimed via `updateMany({where:{id,status:'failed'}})`, and add a terminal `dead` status. | Fail one event (plan missing) → seed the plan → run the cron after the backoff → assert `processed` and the subscription updated. |
| IDT-40 | LOW | CONFIRMED | all `@Cron` in scope: `auth.service.ts:422`, `data-retention.service.ts:18`, `dodo-webhook-retry.service.ts:19`, `subscription.service.ts:497,527` | With more than one instance, each cron runs N times. Today the effects are mostly idempotent (retry double-increments; anonymize runs concurrently and both fail). Once IDT-09 is fixed this becomes **double webhook processing**. | Leader election or `pg_try_advisory_lock` per job, or move to BullMQ repeatable jobs. | Two app instances against one DB → one retry → the event is processed exactly once. |
| — | — | checked | plan_changed / event listener loop | No `@OnEvent` / `emit` exists in the subscription module, so no event feedback loop is possible. Invites have no resend, so no resend loop. | — | — |

### 3b. Edge cases

| ID | Sev | Status | Location | Failure scenario | One-line fix | Suggested test |
|---|---|---|---|---|---|---|
| IDT-04 | HIGH | CONFIRMED (logic) / SUSPECTED (Dodo ordering) | `dodo-webhook.controller.ts:174-178,219-258`; `subscription.service.ts:158-221` | `subscription.updated` is processed as activation and `data.status` is never read. Dodo sends `.updated` on any change, including cancel and on_hold. If `.updated(status=cancelled)` arrives after `.cancelled`, or a delayed `.active` arrives, `activateSubscription` matches the user's latest row via `metadata.user_id` and sets it back to **active / paid** with `dodoSubscriptionId` restored. Result: free paid plan after cancellation. No `timestamp` ordering guard either. | Switch on `data.status` (`active` → activate, `cancelled/expired` → cancel, `on_hold/failed` → past_due), and drop events whose `payload.timestamp` is older than a stored `lastEventAt`. | Replay `.cancelled` then `.updated{status:'cancelled'}` → assert status `canceled`. Replay out-of-order `.active` older than `.cancelled` → no change. |
| IDT-06 | HIGH | CONFIRMED | `subscription/dodo/dodo.service.ts:109-113`; `subscription.service.ts:226-275` | `POST /subscription/cancel` → Dodo `status:'cancelled'` (immediate) while the local row says `cancelAtPeriodEnd` and the user is told "end of billing period". Dodo then sends `.cancelled` → immediate downgrade and grace. The customer loses the paid remainder. Support/refund issue on day one. | Use Dodo's `cancel_at_next_billing_date: true` for the non-immediate path. | Unit: `cancelSubscription(user,false)` calls Dodo with `cancel_at_next_billing_date`, not `status`. |
| IDT-10a | HIGH | CONFIRMED (logic) | `subscription.service.ts:37-48,86-115,183-205` | Renewal lands a few minutes after `currentPeriodEnd`, and in that window the owner opens the app → `GET /subscription/me` → `ensureSubscription` creates a **new free row**. On renewal, `activateSubscription` updates the *latest* row (the free one) with the same `dodoSubscriptionId` → **P2002** (column is `@unique`, `schema.prisma:1484`) → non-recoverable → 200 → dead retry. The paying customer sits on free (IDT-09 means no recovery). `updateBillingPeriod` updates the old row, but `getActiveSubscription` returns the newer free one. | Look up by `dodoSubscriptionId` first in `activateSubscription`. In `ensureSubscription`, don't create a free row while a paid row with a `dodoSubscriptionId` exists in `active/past_due`. | Paid sub with periodEnd=now−1 min → GET /me → deliver `.active` renewal → assert one active paid row. |
| IDT-08 | HIGH | CONFIRMED | `subscription.service.ts:158-221` (no grace reset), `:498-522` | Owner cancels → 7-day grace → re-subscribes on day 3. `activateSubscription` never clears `featureGraceExpiresAt`, so writes to extras stay 403 (`FEATURE_GRACE_READONLY`) for a **paying** customer, and the 4 AM cron on day 7 **strips all extras to core**. | In `activateSubscription`, `updateMany({ownerId:userId}, {featureGraceExpiresAt:null})` and bust `biz-features`. | Cancel → activate → run the grace cron at T+8 d → extras intact. |
| IDT-11 | HIGH | CONFIRMED | `subscription.service.ts:120-150,413-444` | `POST /subscription/checkout` has no "already subscribed" check, and `change-plan` falls back to a new checkout when status is `trialing`/`past_due`. That creates a second Dodo subscription. `activateSubscription` overwrites `dodoSubscriptionId` on the latest row, the old Dodo subscription keeps billing, and its webhooks no longer match any row (`getByDodoSubscriptionId` → null → silently ignored). | Reject checkout when an active paid Dodo subscription exists. Route trialing/past_due through `changePlan` or the portal. | Paid user → POST /checkout → 409. |
| IDT-07 | HIGH | CONFIRMED | `admin/admin.service.ts:1119-1133` (cancel), `:1135-1171` (extend-trial), `:1173+` (change-plan; no Dodo call) | Admin cancel only changes the DB row (status `canceled` **and** `cancelAtPeriodEnd:true`, contradictory), so Dodo keeps charging. Admin change-plan gets reverted by the next Dodo `.updated`. Extend-trial doesn't move Dodo's billing date and doesn't write `trialEnd`. | Call `DodoService.cancelSubscription` / `changePlan` / Dodo's billing-date update, and let the webhook update the DB. | Admin cancel → assert Dodo client called. Simulate `.updated` → state stays consistent. |
| IDT-15 | MEDIUM | CONFIRMED | `dodo-webhook.controller.ts:96-121,339-379` | Two concurrent deliveries of the same `webhook-id` (Dodo retry at the 5 s timeout while the first is still running, or two instances) both pass `findUnique`, both `upsert`, both process. For `customer_order`, the "already paid" check sits **outside** the tx, so you get **two `Payment` rows**. Subscription create path gives two rows. | Claim the event: `create` inside try, catch P2002 → if `pending` and younger than N s return 409/200. Move the paid check into the tx with `updateMany({where:{id, paymentStatus:{not:'paid'}}})`. | Fire the same signed payload twice in parallel → exactly one Payment. |
| IDT-17 | MEDIUM | CONFIRMED | `dodo-webhook.controller.ts:318-379` | Order payment amount is taken from `order.pricing.total` and never compared with the amount Dodo actually captured (`data.total_amount`/currency). The `business_id` in metadata isn't checked against `order.restaurantId`. Money-path rule: "never trust amounts". | Compare captured amount and currency to the order total and mark `partial`/flag on mismatch. Assert `metadata.business_id === order.restaurantId`. | Webhook with total < order total → order not marked paid. |
| IDT-20 | MEDIUM | SUSPECTED (event names vs Dodo docs) | `dodo-webhook.controller.ts:170-217` | Handled names `subscription.past_due`, `subscription.trialing`, `payment.refunded`, `payment.dispute.*` don't look like Dodo's catalogue. Real ones (`subscription.on_hold`, `.renewed`, `.expired`, `.failed`, `.plan_changed`, `refund.succeeded`, `dispute.*`) fall into `default` and get marked **processed**. So: on-hold never goes past_due, `expired` never downgrades, refunds and chargebacks never revoke access. | Map the full Dodo event list. Treat refund/dispute-lost as a cancel/flag. Store unhandled types as `ignored`, not `processed`. | Table-driven test over Dodo's documented event types → each produces the intended state. |
| IDT-25 | MEDIUM | CONFIRMED | `subscription.service.ts:413-444`; `usage-tracking.service.ts:171-290` | Downgrade from PRO (5 locations, N staff) to FREE (1 location, 2 staff) isn't blocked or reconciled. Extra locations and members stay fully active, and limits only stop *new* additions. | Pre-check on change-plan/cancel, or a post-downgrade reconcile (read-only extra locations). | PRO owner with 3 businesses → change-plan free → expect 409 or extras flagged. |
| IDT-24 | MEDIUM | CONFIRMED | `usage-tracking.service.ts:219-221,235-237` | `restaurant.count({ownerId})` includes `status='deleted'`. A free user who deletes their only business can **never create another**. Paid users permanently lose slots. The `findFirst` for the subscription has no `orderBy` or period check. | Add `status: {not:'deleted'}` and `orderBy: {createdAt:'desc'}`. | Free user: create → delete → create → 201. |
| IDT-19 | MEDIUM | CONFIRMED | `team/interfaces/team.interface.ts:52-57`; `team.service.ts:509-530,750-768` | `ASSIGNABLE_ROLES` has no owner role, so an owner can't add a co-owner or transfer ownership (admin only). An owner who wants to leave is stuck. The "last owner" counts also include suspended/inactive owner rows. | Add an owner-only `POST /business/:businessId/transfer-ownership` (tx, like admin's), and count only `status:'active'` owners. | Owner transfers to a manager → new owner can delete, old owner is manager. |
| IDT-30 | MEDIUM | CONFIRMED | `auth/anonymization.service.ts:82-121`, `:21-79` | Deleting the account of a **sole owner** is accepted without a warning. After 30 d (if IDT-05 were fixed), businesses keep running under "Deleted User", staff keep access, the Dodo subscription keeps billing, and **every Customer of those businesses is wiped** while the business is live. | Block the request while the user is the active sole owner of a non-deleted business (409 with transfer/delete instructions), and cancel Dodo on anonymize. | Sole owner DELETE /users/me → 409. |
| IDT-36 | LOW | SUSPECTED | `team.service.ts:342-344`; `franchise/franchise.service.ts:368-370` | Better Auth stores emails lower-cased. Invite lookups are exact (`findUnique({email: dto.email})`), so `Bob@X.com` on an existing user sends a "create account" email, and the franchise invite returns 404. | `dto.email.trim().toLowerCase()` (Transform in DTO). | Invite `MiXeD@case.com` for an existing lower-case user → status `added`. |
| IDT-31 | LOW | CONFIRMED | `business.service.ts:922-1009` (features), `team.service.ts:308-320` (team limit), `:840-855` (slug) | Concurrent enable calls on FREE can exceed slots (lost update, or both pass). Concurrent invites can exceed the team limit. Concurrent creates with the same name → P2002 on `slug` → 500. A name with no ASCII letters gives an empty slug. | Conditional update / tx with re-read. Catch P2002 and retry the slug. Fallback slug `biz-<rand>`. | Parallel enable ×2 on FREE with 1 slot → exactly one succeeds. |
| IDT-33 | LOW | CONFIRMED | `subscription.service.ts:86-115`, `:527-563` | Free rows are created lazily on read (`GET /subscription/me`). Concurrent reads create duplicates, and a fresh row appears every month. `past_due` rows are never transitioned (the 5 AM cron only looks at active/trialing), so there's no dunning exit. | Upsert on a partial unique index, or a single free row with no period. Add a past_due → canceled timeout. | Two parallel GET /me on a new user → one row. |
| IDT-39 | LOW | CONFIRMED | `account/account.service.ts:1134-1150`; no writer of `trialStart/trialEnd` | Trials aren't implemented locally. `trialEnd` is never written, so the "trial ends in N days" UI never shows, and admin extend-trial only accepts a status that never occurs. Trial at the exact boundary isn't reachable. | Write trial fields from the Dodo payload, or remove the trial UI. | — |

### 3c. Caching: keys, TTL and invalidation map

| Key | Set where | TTL | Invalidated by | **Missing invalidations** |
|---|---|---|---|---|
| `biz-access:v2:{userId}:{businessId}` (role + permissions + franchiseAccess) | `lib/common/guards/business-access.guard.ts:111,179` | 300 s | **nothing** (grep: the only occurrence is the guard) | team remove/suspend/role/update/permissions; auth `/users/users/:id/role|ban|permissions`; admin transfer/delete-user/bulk-ban/business status; franchise staff update/remove, unlink business, delete franchise; business delete |
| `biz-features:{businessId}` | guard `attachRestaurantFeatures` (`:197-214`) | 300 s | `enableFeature` / `disableFeature` (`business.service.ts:1001,1060`) | `revalidateFeaturesForType` on PATCH type (IDT-28); 4 AM grace cron; `setFeatureGracePeriod`; admin `PATCH /admin/businesses/:id` |
| `user-businesses:{userId}` (switcher list) | `business.service.ts:278-321` | 300 s | `create` (owner only), `delete` (**the deleting user only**) | team add/invite/remove/suspend for the *target* user; franchise link/unlink/staff changes; admin transfer/status/delete; other members on business delete; name/logo update (stale list) |
| `biz-ctx:{userId}:{slug}:v{n}` + `biz-ctx-ver:{slug}` | `business.service.ts:636-700`, marker `:813-825` | 300 s / marker 24 h | bump on update, settings, logo, features enable/disable | **role changes** (frontend shows the old role ≤5 min); **subscription changes** (payload embeds `subscription`); business delete/suspend; grace cron; admin status/transfer/update |
| `http:/api/v1/business/:id/team?…` | `team.controller.ts:52` | 60 s | never | invite/add/remove/role/suspend. List is stale ≤60 s. Same response for all members (no per-caller data, so no cross-user leak). |
| `http:…/team/stats` | `:112` | 30 s | never | same |
| `http:…/team/roles` | `:127` | 600 s | never | static, fine |
| `http:…/team/permissions` | `:137` | 300 s | never | Caller-independent, role-gated before the interceptor, fine |
| `http:/api/v1/subscription/plans` | `subscription.controller.ts:32` | 300 s | never | admin create/update/archive plan |
| `http:/api/v1/subscription/business/:businessId` | `:81` | 60 s | never | upgrade/cancel/webhook. The UI shows the old plan ≤60 s after checkout returns. |
| `AccountService.summaryCache` (in-process `Map`) | `account/account.service.ts:93,809` | 60 s | never | membership changes; per instance |
| `MaintenanceGuard.cachedValue` (in-process) | `lib/common/guards/maintenance.guard.ts:51-68` | 30 s | never | Toggle takes ≤30 s per instance (acceptable) |

| ID | Sev | Status | Location | Failure scenario | One-line fix | Suggested test |
|---|---|---|---|---|---|---|
| IDT-10 | MEDIUM | CONFIRMED | `business-access.guard.ts:111-179`; no `del` anywhere | A fired or suspended employee keeps full API access for **up to 300 s after the last cached hit**. Each request inside the window is served from cache, so the window doesn't slide past 300 s from the fill, but a fill seconds before removal gives almost the whole 5 min. A demoted manager keeps manager rights for the same window. Without `REDIS_URL` each instance has its own cache, so the window is per instance. Combined with IDT-23 (banned sessions stay valid) this is the only cut-off. | Add `invalidateMembership(userId, businessId)` (del `biz-access:v2`, `user-businesses`, bump `biz-ctx-ver`), call it from every membership mutation, and for franchise changes iterate over the franchise's businesses. | Member GET (fills cache) → owner DELETE member → same member GET → 403 immediately. |
| IDT-28 | LOW | CONFIRMED | `business.service.ts:404-407` (type change) vs `:832-838` | PATCH type changes `enabledFeatures` but only bumps `biz-ctx`. The guard enforces the old feature set ≤5 min. Same for the 4 AM/grace crons (`subscription.service.ts:498-522,570-594`). | Call `invalidateFeatureCache` after `revalidateFeaturesForType` and in both crons. | Change type → call a newly removed feature route → 403 immediately. |
| IDT-27 | MEDIUM | CONFIRMED | `http-cache.interceptor.ts:59-73` | Tenant data (team list with emails, subscription) is returned with `Cache-Control: public, max-age=…`. The app runs behind Cloudflare. If any cache rule covers `/api/*`, a shared cache keyed by URL (without the cookie) would serve one tenant's response to anyone with the URL, bypassing the guards. The browser also keeps a stale team list after the user's own mutation. | Use `private, max-age=…` (or `no-store`) for authenticated routes and keep `public` only for `@AllowAnonymous`. | Assert the header on `GET /team` is `private`. |

### 3d. Incomplete flows

| ID | Sev | Status | Location | Gap | One-line fix | Suggested test |
|---|---|---|---|---|---|---|
| IDT-18 | MEDIUM | CONFIRMED | `team/team.service.ts:308-432` | Invites for new emails aren't persisted: no `Invitation` model, token, expiry, accept, revoke, resend or list. Signup never attaches the user, and the email's CTA leads to an account with no business. Existing users are added **without consent** (both `/invite` and `/add` by raw userId, by a MANAGER). "Expired / reused token" and "accept for a different email" can't be tested because tokens don't exist. | Add a `TeamInvitation` (email lower-cased, role, token hash, expiresAt, status) with accept on sign-in for a matching verified email, plus revoke/resend. | Invite new email → sign up with that email → membership exists. Different email → no membership. |
| IDT-21 | MEDIUM | CONFIRMED | `admin/admin.service.ts:2192-2234` | `POST /admin/users/:id/reset-password` returns a "temporary password" that is never hashed or stored. Support hands it out and it doesn't work. | Use Better Auth `auth.api.forgetPassword`/`requestPasswordReset` (email link) and drop the temp password. | Call the endpoint → a reset email is queued and no password is returned. |
| IDT-16 | MEDIUM | SUSPECTED (runtime) | `admin/admin.controller.ts:682-786`; `admin.service.ts:1895-2010` | (1) The impersonation cookie is a raw UUID, but Better Auth reads a **signed** cookie (`token.signature`), so the impersonated session probably resolves to no session. (2) `admin_session_token` holds the *signed* cookie value, but `stopImpersonation` does `session.findUnique({token})` with it → "Admin session not found". (3) The cookie name is picked by `NODE_ENV` while Better Auth picks it by `AUTH_BASE_URL` (`useSecureCookies`), and `crossSubDomainCookies.domain` isn't applied, so you get duplicate cookies. (4) The `ImpersonationSession` row is never expired: an abandoned impersonation blocks new ones from that admin session. (5) Not audited (logger only). (6) The impersonated user's session has no `impersonatedBy`, so actions are attributed to the victim. | Use Better Auth's admin plugin `impersonateUser`/`stopImpersonating` (set `adminRoles: ['super_admin']`), and write an AuditLog row. | E2E: impersonate → `GET /users/profile` returns the target → stop → returns the admin. |
| IDT-12 | MEDIUM | CONFIRMED | `franchise.service.ts:206-215,779-797`; `business-access.guard.ts:140-170` | `DELETE /franchise/:id` only sets `status='deleted'`. Neither `validateFranchiseAccess` nor the guard fallback checks franchise status, so every franchise member keeps access to every linked location. Locations keep `franchiseId`. | Filter `franchise: {status: 'active'}` in both lookups and unlink/flag the locations on delete. | Delete franchise → franchise manager GET `/business/:locId/orders` → 403. |
| IDT-14 | MEDIUM | CONFIRMED | `franchise/dto/invite-franchise-user.dto.ts:17,29`; `franchise.service.ts:404-470` | A franchise_owner can invite or promote others to `franchise_owner`. Afterwards no one can demote or remove them ("Cannot modify another franchise owner", "Cannot remove a franchise owner"). An owner can also **demote themselves** (`targetUserId === userId` allowed), which leaves the franchise ownerless and unmanageable. | Allow owners to manage co-owners except the last active one, and block self-demotion when you're the last owner. | Owner invites co-owner → owner removes co-owner → 200. Sole owner self-demote → 403. |
| IDT-26 | MEDIUM | CONFIRMED | `team/team.controller.ts:43-47` | The whole team controller, removal and suspension included, sits behind `@RequireBusinessFeature('team')` (an extra, not core). After a downgrade trims extras, or if the owner disables `team`, existing staff keep their roles but **the owner can't suspend or remove them** (403 `FEATURE_DISABLED`). | Move remove/suspend/role/list out of the feature gate, or make `team` core. | Disable `team` → DELETE member → 200. |
| IDT-35 | LOW | CONFIRMED | `announcement/announcement.controller.ts:103-110`; `announcement.service.ts:53-100` | Targeting compares the global `User.role` (`'user'`) to business roles, and `planSlug` is never passed. `business_owners` / `staff` / plan-targeted announcements are invisible to everyone except super admins. | Resolve the caller's highest membership role and plan in the controller. | Owner with an active BusinessUser sees a `business_owners` announcement. |
| — | info | CONFIRMED | — | Missing endpoints: owner transfer-ownership (IDT-19), invite revoke/resend/accept (IDT-18), owner restore of a deleted business, business owner detach from franchise, leave business (self-removal for non-owners), onboarding reset. | — | — |

### 3e. AuthZ

| ID | Sev | Status | Location | Failure scenario | One-line fix | Suggested test |
|---|---|---|---|---|---|---|
| IDT-01 | **CRITICAL** | CONFIRMED | `mail/mail.controller.ts:5-88`, registered in `mail/mail.module.ts:7` | Any signed-in user (sign-up is open) can `POST /api/v1/mail/send {to, subject, html}` to **any address with arbitrary HTML** from the platform's verified sender, or `POST /mail/reset-password {email, resetLink:'https://evil'}` to send a **genuine-looking branded password-reset email** with an attacker link. Bodies are TS interfaces, so the global whitelist doesn't apply. Only the global throttle (100/60 s) limits it. Phishing relay and sender-reputation burn on launch day. | Delete `MailController` (all callers are internal services), or `@Roles([super_admin])` with a DTO. | Non-admin `POST /mail/send` → 403/404. |
| IDT-02 | HIGH | CONFIRMED | `team.controller.ts:210-234` (`PATCH /:id` allows MANAGER); `team.service.ts:434-505`; `agent/agent-tools.core.ts:100-102` | A MANAGER calls `PATCH /business/:b/team/{ownMembershipId} {permissions:["billing:…","staff:…", …]}` and grants themselves **any permission string**. The guard ignores `permissions`, but the AI agent's tool surface uses them, so this is a privilege escalation through agent tools. The same route lets a manager change other managers' roles and set `status:'suspended'`, bypassing the owner-only `/role` and `/suspend` routes. It can also edit a `franchise_owner` membership row. `/invite` and `/add` with `customPermissions` let a manager mint staff with owner-level agent permissions. | Restrict `PATCH /:id` to owner/franchise_owner (or forbid role/status/permissions for managers), forbid editing self or same-or-higher roles, and validate `permissions ⊆ getRolePermissions(callerRole)`. | Manager PATCH self permissions → 403. Manager PATCH another manager status → 403. |
| IDT-03 | HIGH | CONFIRMED | `business-access.guard.ts:125-131` (no status filter); `business.service.ts:349,515-535,541-576`; `admin.service.ts:619-651,1590-1634` | (a) **Soft-deleted businesses stay fully operational**: the guard, `/business/:id`, slug/context and all business-scoped routes ignore `Restaurant.status`. Only list endpoints hide them. (b) **Admin suspension does nothing**: no code reads `'suspended'`. (c) The owner can set `status` to `active` / `inactive` / `suspended` on their own business via `PATCH /business/:id`, which undoes an admin suspension if enforcement is added later. | Guard: load `restaurant.status` with the features (same cache) and 403 `BUSINESS_SUSPENDED` / 404 `deleted` for non-super-admins. Remove `status` from `UpdateBusinessDto`. | Admin suspends → owner GET `/business/:id/orders` → 403. Owner PATCH `{status:'active'}` → 400. |
| IDT-13 | HIGH | CONFIRMED | `business-access.guard.ts:150-162`; `franchise.service.ts:26-35`; `business.controller.ts:156-160,230-234` | Franchise fallback maps franchise `manager` → business **MANAGER** on every location (settings PATCH, team invite/add, onboarding, discounts…), despite the documented "read access only". `franchise_owner` (including any **co-owner invited by email**, IDT-14) → may PATCH and **DELETE every location**. The mapping also bypasses per-business suspension of a member: a suspended `BusinessUser` is ignored and the franchise role is used. | Map franchise `manager`/`viewer` → `viewer` (or a dedicated `franchise_viewer`). When an explicit `BusinessUser` exists with status ≠ active, don't fall back. | Franchise manager PATCH `/business/:loc/settings` → 403. Suspended member who is also a franchise member → 403. |
| IDT-32 | HIGH | CONFIRMED (code) / SUSPECTED (reachability) | `auth/auth.controller.ts:179-340`; `auth.service.ts:195-365` | `/users/users*` is gated on the **global** role ∈ {super_admin, franchise_owner, restaurant_owner} with **no tenant check**. Any account an admin has given global `restaurant_owner`/`franchise_owner` (the admin DTO allows it, `admin/dto/update-user-role.dto.ts`) can: list **every user's email** on the platform; `POST /users/users/:id/role {restaurantId, role:'restaurant_owner'}` on **any business** (including putting themselves into a victim's business — needs an existing membership row — and any string role, unvalidated); ban any user platform-wide; force-verify any email. | Delete these legacy routes (admin has equivalents) or restrict to super_admin and validate role against `USER_ROLES`. | User with global `restaurant_owner` → POST role on a foreign business → 403. |
| IDT-29 | HIGH | CONFIRMED | `lib/common/guards/maintenance.guard.ts:30-45` | The admin exemption checks `/api/admin`, but the real prefix is `/api/v1/admin`. The doc-commented super_admin exemption isn't implemented (the guard runs before auth and has no user). Enabling maintenance **locks out the admin API, including `PATCH /admin/settings`**, so it can only be turned off in SQL. `/api/auth` and `/webhook` exemptions work. | Match `/api/v1/admin` (or check the `platform.*` role after auth) and move the guard after `AuthGuard`. | Maintenance on → super_admin PATCH /admin/settings → 200. Non-admin → 503. |
| IDT-23 | MEDIUM | CONFIRMED | `admin.service.ts:1540-1588`; `auth.service.ts:295-349` | Admin bulk ban sets `User.banned` but **doesn't delete sessions**, so existing sessions stay valid up to 7 d (Better Auth blocks new sign-ins only). `/users/users/:id/ban` doesn't set `banned` at all: it suspends memberships (cache keeps them ≤5 min) and leaves sessions alive, and `expiresIn` is ignored. Super admins can be bulk-banned, self included. | On ban, `session.deleteMany({userId})` plus membership-cache invalidation, and skip `super_admin` targets. | Ban → existing cookie → 401. |
| IDT-22 | MEDIUM | CONFIRMED | `lib/common/services/audit-log.service.ts:23`; callers `admin.service.ts:889-918,2192-2370`; `bulkUserAction` `:1567` | Every platform-level admin action (global role change incl. **granting super_admin**, 2FA disable, force verify, session revoke, user delete, password reset) is silently **not audited**. `bulkUserAction` writes `restaurantId: null` directly into a NOT NULL column inside the tx, so each audit insert throws, is caught, and is counted as `failed`, while the ban itself already applied (SUSPECTED exact Prisma behaviour). | Add a `PlatformAuditLog` table (or make `restaurantId` nullable) and write to it. | Admin role change → a platform audit row exists. |
| IDT-34 | MEDIUM | CONFIRMED | `account/account.service.ts:105-135` (no role); `search/search.controller.ts:13-35` (no `@BusinessRoles`) | STAFF/VIEWER members see cross-outlet revenue, sparklines and alerts via `/account/dashboard` and `/businesses/summary`. Any member, including VIEWER, can search **expenses** and customers via `/business/:b/search`, while dedicated expense/analytics routes are role-gated. | Filter memberships by role ⊇ analytics permission. Gate search result types by role permission. | Staff GET /account/dashboard → revenue omitted. Viewer search `types=expenses` → none. |
| IDT-37 | LOW | CONFIRMED | `auth.controller.ts:344-360`; `auth.service.ts:111-138` | `GET /users/permissions/check?userId=X` lets any user probe any user's permissions. It checks only the first membership (not business-scoped), and `admin`/`franchise_admin` are legacy names. | Use the caller's id only, add a businessId param, or delete the route. | Different userId → 403. |
| IDT-38 | LOW | CONFIRMED | `subscription/dto/*checkout*.dto.ts` (`@IsUrl()` only); `subscription.service.ts:139-141` | `returnUrl` can be any host, so Dodo redirects the payer to an attacker URL after a real payment (open redirect / phishing). | Allow-list `frontendOrigins()`. | returnUrl `https://evil.com` → 400. |
| IDT-41 | LOW | CONFIRMED | `admin.service.ts:889-918` | A super_admin can demote the last super_admin (self included). No two-person rule for granting `super_admin`, and it isn't audited (IDT-22). | Block demoting the last super_admin and audit grants. | Demote the only super_admin → 400. |
| IDT-42 | LOW | CONFIRMED | `business-access.guard.ts:156-162`; `business.controller.ts:257,274,291`, `onboarding.controller.ts:26-41` | The franchise fallback object has no `id` (handlers reading `req.businessUser.id` get undefined for franchise users) and is cached under the same key. `@BusinessRoles(SUPER_ADMIN)` is unreachable for platform admins (no membership row). FRANCHISE_OWNER is allowed to PATCH/DELETE a business but not to toggle its features. | Document or normalise. Add a platform super_admin bypass in the guard if support needs it. | — |
| IDT-43 | LOW | SUSPECTED | `app.module.ts:92-110` | The Redis cache store is built from hostname/port/password only: TLS (`rediss://`), username (ACL) and DB index are dropped. With a managed Redis that needs TLS, the cache fails, which disables every key above or falls back per instance. | Pass the URL straight to `redisStore({ url })` / ioredis. | Boot with a `rediss://` URL → cache set/get works. |

### Checked and OK

| Concern | Verdict |
|---|---|
| `/business/:id` IDOR (guard bypass) | Not exploitable. Controller/service enforce membership and role (`business.controller.ts:82-96,302-320`, `business.service.ts:541-576`). |
| Dodo signature over raw body | OK. Raw `utf8` body is captured before the JSON parser (`main.ts:144-149`) and verified with the SDK (standard-webhooks id+timestamp+HMAC; replay window from the SDK). `rawBody` missing → 401. |
| Role escalation to owner via team DTOs | Blocked. `@IsEnum(ASSIGNABLE_ROLES)` on invite/add/update/role (the permissions array is the gap, IDT-02). |
| Last owner removing or demoting self | Blocked by the owner-count check (`team.service.ts:517-528,757-767`). |
| Invite to existing member / self | 409 `User is already a team member`. |
| SUPER_ADMIN source of truth | `User.role` via the Better Auth guard. `role` isn't user-writable through Better Auth (the admin plugin marks it `input:false`). |
| `GET /onboarding/incomplete` scoping | Caller-owned, non-deleted only. |
| `/announcements/:id/dismiss` | Per-user upsert, no cross-user effect. |
| HTTP-cache cross-user leak inside a business | None. The cached team endpoints return caller-independent payloads and guards run before the interceptor. Staleness only (and IDT-27). |
| Business settings mass assignment | Global whitelist strips undeclared keys from `UpdateBusinessSettingsDto`. |

### Finding count

| Severity | Count | IDs |
|---|---|---|
| CRITICAL | 1 | IDT-01 |
| HIGH | 13 | IDT-02, 03, 04, 05, 06, 07, 08, 09, 10a, 11, 13, 29, 32 |
| MEDIUM | 18 | IDT-10, 12, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 30, 34 |
| LOW | 12 | IDT-28, 31, 33, 35, 36, 37, 38, 39, 40, 41, 42, 43 |


---

## 4. Test scenarios to run before launch

**Authz / tenancy**
- [ ] Non-admin `POST /api/v1/mail/send` and `/mail/reset-password` → must be 403/404 (IDT-01).
- [ ] Manager `PATCH /business/:b/team/{self} {permissions:[…]}` → 403. Manager PATCH another manager `{status:'suspended'}` → 403 (IDT-02).
- [ ] Admin suspends a business → owner and staff get 403 on `/business/:b/orders`. Owner `PATCH /business/:b {status:'active'}` → 400 (IDT-03).
- [ ] Owner `DELETE /business/:b` → any member `GET /business/:b/orders` → 403/404 (IDT-03).
- [ ] User A (non-member) → `GET/PATCH/DELETE /business/{B}` and `/settings`, `/logo` → 403 (regression of the priority check).
- [ ] Franchise `manager` → `PATCH /business/:loc/settings` and `POST /business/:loc/team/invite` → 403 (IDT-13).
- [ ] Franchise deleted → franchise members lose location access (IDT-12).
- [ ] Global-role `restaurant_owner` user → `POST /users/users/:id/role` on a foreign business → 403 (IDT-32).
- [ ] Maintenance on → super_admin can `PATCH /admin/settings` to turn it off; regular user gets 503; `/webhook/dodo` and `/health` still 200 (IDT-29).
- [ ] STAFF `GET /account/dashboard` → no revenue. VIEWER `GET /business/:b/search?q=..&types=expenses` → empty/403 (IDT-34).

**Membership lifecycle and caches**
- [ ] Member makes a request (cache filled) → owner removes them → the member's next request is 403 **immediately** (IDT-10). Repeat for suspend, role demotion, franchise unlink, ban.
- [ ] After invite or remove, `GET /team` reflects the change within 1 request (or document 60 s).
- [ ] Owner changes role → `GET /business/slug/:s/context` shows the new role.
- [ ] Disable `team` feature → owner can still remove a member (IDT-26).
- [ ] Invite a new email → user signs up with that email → membership exists. Signs up with a different email → none (IDT-18).
- [ ] Invite `UPPER@case.com` for an existing lower-case user → added (IDT-36).
- [ ] Sole owner tries to remove/demote self → 403. Owner transfer path exists (IDT-19).
- [ ] Franchise owner invites co-owner, then removes/demotes them. Sole franchise owner self-demotes → 403 (IDT-14).

**Features / grace**
- [ ] Enable/disable feature → gated route reflects it on the next request; change business type → removed features 403 immediately (IDT-28).
- [ ] FREE business, 1 slot left, two parallel enables → exactly one succeeds (IDT-31).
- [ ] Cancel → grace → re-subscribe on day 3 → writes allowed, and the day-8 4 AM cron leaves extras intact (IDT-08).

**Billing (Dodo sandbox, signed payloads)**
- [ ] Bad signature / missing headers / mutated body → 401, no `WebhookEvent` row.
- [ ] Same `webhook-id` delivered twice sequentially → second returns `already_processed`. **In parallel** → one effect (one Payment for `customer_order`) (IDT-15).
- [ ] `.cancelled` then `.updated{status:'cancelled'}` → stays canceled. Out-of-order older `.active` after `.cancelled` → ignored (IDT-04).
- [ ] `POST /subscription/cancel` → Dodo sub still active until period end, local `cancelAtPeriodEnd=true`, the 5 AM cron downgrades after the period (IDT-06).
- [ ] Renewal webhook arriving 5 min after `currentPeriodEnd` with a `GET /subscription/me` in between → one paid active row (IDT-10a).
- [ ] Paid user `POST /subscription/checkout` → 409. Trialing/past_due `change-plan` → no second Dodo subscription (IDT-11).
- [ ] Plan product missing → webhook fails → seed plan → retry cron reprocesses → `processed` (IDT-09). Admin "retry" also reprocesses.
- [ ] Every documented Dodo event type (`subscription.on_hold/renewed/expired/failed/plan_changed`, `refund.succeeded`, `dispute.lost`) → intended state, nothing silently `processed` (IDT-20).
- [ ] Order payment webhook with captured amount < order total → not marked paid (IDT-17).
- [ ] Admin cancel / change-plan / extend-trial → Dodo API called (IDT-07).
- [ ] Downgrade PRO→FREE with 3 locations / 5 staff → blocked or reconciled (IDT-25).
- [ ] Free user: create business → delete → create again → 201 (IDT-24).
- [ ] `returnUrl=https://evil.example` on checkout → 400 (IDT-38).

**Account deletion / admin**
- [ ] Owner with audit rows: `DELETE /users/me`, set `deletionRequestedAt` to −31 d, run the retention sweep → PII redacted, tx commits (IDT-05).
- [ ] Sole owner `DELETE /users/me` → 409 with guidance (IDT-30).
- [ ] Bulk ban → the banned user's existing cookie → 401 (IDT-23).
- [ ] Every admin user-level action writes an audit row (IDT-22).
- [ ] Impersonate → `GET /users/profile` returns the target → stop → returns the admin. Second impersonation after an abandoned one works after 1 h (IDT-16).
- [ ] Admin reset-password results in a usable reset path (IDT-21).
- [ ] `GET /announcements/active` as an owner shows `business_owners` announcements (IDT-35).

**Multi-instance**
- [ ] Two instances, Redis on: crons run once (lock), membership invalidation propagates across instances, throttle is shared (IDT-40, IDT-43).
