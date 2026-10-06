# MVP Audit Report — Issues Before Restaurant Access

**Date:** 2026-03-30
**Scope:** Full-stack security, architecture, database, business logic, and PR analysis

---

## PR & Branch Status

### Backend (github.com/ocopus-labs/backend)

- No open PRs. `main` is clean and up to date.
- Stale `dev` branch (last commit Feb 8) — should be merged or deleted.

### Frontend (github.com/ocopus-labs/frontend)

- **PR #2 ("Dev") has been open for 50 days** — contains customer self-ordering and UPI QR payment flows. Needs review/merge or explicit blocking reason.
- `dev` branch has newer work (debounced order invalidation) not yet on `main`.

---

## CRITICAL — Must Fix Before Any Restaurant Access

### 1. Order Price Manipulation

- **Location:** `apps/api/src/modules/order/order.service.ts:57-75`
- **Problem:** `basePrice` and modifier prices are accepted from the client without server-side validation against the menu database.
- **Impact:** A customer or malicious actor can set any price, including $0.01, causing direct revenue loss.
- **Fix:** Look up menu item and modifier prices from the database at order creation time. Reject orders where submitted prices don't match.

### 2. Payment Double-Charge (Missing Idempotency)

- **Location:** `apps/api/src/modules/payment/payment.service.ts:54-66`
- **Problem:** `idempotencyKey` is an optional parameter. Without it, duplicate payment requests are not detected.
- **Impact:** Network retries or user double-clicks create duplicate charges.
- **Fix:** Make `idempotencyKey` required. Add unique constraint on `(orderId, idempotencyKey)`.

### 3. Refund Race Condition

- **Location:** `apps/api/src/modules/payment/payment.service.ts:418-542`
- **Problem:** Existing refunds are read BEFORE the transaction starts, then updated inside it. Two concurrent refund requests both read the same state and both succeed.
- **Impact:** Double refunds drain restaurant funds. Financial audit trail is corrupted.
- **Fix:** Move the refund read inside the transaction with `FOR UPDATE` (pessimistic locking), or implement optimistic locking with a version field on Payment.

### 4. Inventory Goes Negative Under Concurrency

- **Location:** `apps/api/src/modules/inventory/inventory.service.ts:216-338`
- **Problem:** Two concurrent orders both check `stock=5`, both need 4 units, both pass validation, stock becomes -3.
- **Impact:** Overselling during busy periods. Restaurants can't fulfill orders.
- **Fix:** Use database-level constraint (`CHECK (stock >= 0)`), pessimistic locking, or atomic compare-and-swap.

### 5. Inventory Deduction Outside Order Transaction

- **Location:** `apps/api/src/modules/order/order.service.ts:517-559`
- **Problem:** Order is marked complete inside a `prisma.$transaction()`, but inventory deduction happens AFTER the transaction ends in a separate call.
- **Impact:** If the inventory service crashes, the order appears complete but stock is never deducted. Next order oversells.
- **Fix:** Move inventory deduction into the same `prisma.$transaction()` to make it atomic.

### 6. Trial Period Never Expires

- **Location:** `apps/api/src/modules/subscription/subscription.service.ts:34-45`
- **Problem:** `getActiveSubscription()` returns subscriptions with `status='trialing'` but never checks if `currentPeriodEnd` has passed.
- **Impact:** Free trial extends indefinitely. No way to force upgrade.
- **Fix:** Add `AND currentPeriodEnd > NOW()` check everywhere subscriptions are queried.

### 7. Session Cookie `sameSite: 'none'`

- **Location:** `apps/api/src/lib/auth/auth.config.ts:190-191`
- **Problem:** Setting `sameSite: 'none'` means session cookies are sent on cross-origin requests. Combined with permissive CORS, this enables CSRF and session fixation attacks.
- **Impact:** An attacker can forge requests on behalf of authenticated users.
- **Fix:** Change `sameSite: 'none'` to `sameSite: 'lax'` (minimum) or `'strict'`.

### 8. Frontend Grants 'owner' Role on API Failure

- **Location:** `frontend/src/routes/(protected)/[business]/[slug]/+layout.server.ts:38-50`
- **Problem:** If the API call to fetch business data fails, the layout falls back to mock data with `userRole: 'owner'`.
- **Impact:** Full owner access granted when the backend is down or unreachable. Any user can access any business during outages.
- **Fix:** Remove the mock data fallback. Redirect to an error page or dashboard instead.

---

## HIGH — Fix Within First Week

### 9. Missing Order Preparation States

- **Location:** `apps/api/src/modules/order/order.service.ts:421-432`
- **Problem:** Order transitions only support: active -> completed | cancelled. No preparing/ready/serving states.
- **Impact:** Kitchen display system is broken. No order progress tracking for staff.
- **Fix:** Add order states: `active -> preparing -> ready -> serving -> completed`.

### 10. Menu Item Availability Not Checked at Order Time

- **Location:** `apps/api/src/modules/order/order.service.ts:118-288`
- **Problem:** Orders are created without validating that menu items exist, are enabled, or are currently available.
- **Impact:** Orders placed for unavailable items. Inventory deduction fails silently.
- **Fix:** Validate all menu items and modifiers against current menu state during order creation.

### 11. Table Occupation Race Condition

- **Location:** `apps/api/src/modules/table/table.service.ts:245-308`
- **Problem:** No locking on table occupation. Two staff members can simultaneously claim the same table.
- **Impact:** Two sessions assigned to one table. Orders split across wrong tables.
- **Fix:** Add database unique constraint on active sessions per table, or use pessimistic locking.

### 12. Table Session Stuck After Failed Order Completion

- **Location:** `apps/api/src/modules/order/order.service.ts:483-502`
- **Problem:** `endSession()` is called outside the order completion transaction. If it fails, the table is stuck in OCCUPIED status.
- **Impact:** Restaurant can't reuse the table until manually freed.
- **Fix:** Move `endSession()` into the order completion transaction.

### 13. Last Business Owner Can Be Removed

- **Location:** `apps/api/src/modules/team/team.service.ts:506-565`
- **Problem:** No check for "is this the last owner?" before allowing role changes.
- **Impact:** Business becomes permanently unmanageable — no one can change subscription, add members, or modify settings.
- **Fix:** Query `COUNT(*) WHERE role=RESTAURANT_OWNER` before allowing owner role changes.

### 14. Subscription Cancellation Not Auto-Enforced

- **Location:** `apps/api/src/modules/subscription/subscription.service.ts:254-262`
- **Problem:** When `cancelAtPeriodEnd=true`, no scheduled job transitions the subscription to a free plan. Feature limits are not enforced during the final period.
- **Impact:** Users access paid features indefinitely after "cancelling." Revenue leak.
- **Fix:** Add scheduled job to downgrade to free plan on period end.

### 15. Feature Limits Not Gated on Paid Endpoints

- **Location:** Multiple modules (analytics, inventory, expenses)
- **Problem:** Feature enforcement is missing. Analytics, inventory tracking, and recurring expenses are accessible on the free plan.
- **Impact:** Free plan users access premium features without paying.
- **Fix:** Add `@RequireFeature()` decorators to all paid endpoints.

### 16. BusinessAccessGuard Silently Passes Without businessId

- **Location:** `apps/api/src/lib/common/guards/business-access.guard.ts:26-31`
- **Problem:** If no `businessId` is in route params, the guard returns `true` (pass through). A developer adding a route without `:businessId` won't realize the guard is inactive.
- **Impact:** Developer error leading to unprotected endpoints.
- **Fix:** Add a `@RequireBusinessContext()` decorator; log warnings when the guard bypasses.

### 17. No Pagination Size Limits

- **Location:** `apps/api/src/modules/order/order.controller.ts:85-86` and other controllers
- **Problem:** No max validation on `limit` query parameter. A client can send `limit=999999999` causing database memory exhaustion.
- **Impact:** Denial of service via expensive queries.
- **Fix:** Add `ParseIntPipe({ max: 100 })` to all pagination endpoints.

### 18. Admin Impersonation Cookie Too Long-Lived

- **Location:** `apps/api/src/modules/admin/admin.controller.ts:618-675`
- **Problem:** Admin session token stored in cookie for 1 hour with no re-authentication required to exit impersonation.
- **Impact:** If impersonation endpoint is compromised, attacker gets a 1-hour admin cookie.
- **Fix:** Reduce TTL to 5 minutes. Require re-authentication to exit impersonation. Send email notification on impersonation start/stop.

### 19. No File Upload Validation Before Cloudinary

- **Location:** `apps/api/src/lib/common/upload/cloudinary.service.ts:37-69`
- **Problem:** No validation that `imageData` is actually an image before uploading. No per-file size check.
- **Impact:** Cloudinary storage cost abuse. Potential for malicious file injection.
- **Fix:** Validate base64 MIME type prefix. Add max size validation before upload.

### 20. Frontend Missing Protected Route Group Guard

- **Location:** `frontend/src/routes/(protected)/`
- **Problem:** No `+layout.server.ts` at the `(protected)/` route group level. Individual routes check auth independently. New routes added without auth checks will be exposed.
- **Impact:** Unprotected routes if a developer forgets auth checks.
- **Fix:** Create `src/routes/(protected)/+layout.server.ts` with mandatory session validation.

### 21. API Client Has No 401 Recovery

- **Location:** `frontend/src/lib/api/client.ts:96-131`
- **Problem:** On 401/403, the client throws an error but doesn't attempt token refresh or session recovery. In a long-lived POS session, sessions expire and users are logged out abruptly.
- **Impact:** Active POS sessions lose all cart data without warning.
- **Fix:** Implement session refresh flow. Redirect to login with `returnTo` parameter only after refresh fails.

### 22. Service Worker Serves Stale Data After Logout

- **Location:** `frontend/vite.config.ts:81-106`
- **Problem:** API endpoints cached with 5-minute TTL (`NetworkFirst`). Cache is not cleared on logout.
- **Impact:** After logout, cached API responses (orders, business info) are served for up to 5 minutes.
- **Fix:** Clear `api-cache` via `caches.delete('api-cache')` on logout.

---

## MEDIUM — Fix Within First Sprint

### 23. Order Status Transitions Not Validated

- **Location:** `apps/api/src/modules/order/order.service.ts`
- **Problem:** No state machine validation. Orders can transition from `completed` back to `active`.
- **Fix:** Implement a state machine with valid transition map.

### 24. Balance Due Calculation Breaks With Partial Payments + Item Additions

- **Location:** `apps/api/src/modules/order/order.service.ts:637-639`
- **Problem:** Formula `balanceDue = pricing.total - (old_total - old_balance)` breaks with split payments or refunds.
- **Fix:** Track cumulative paid amount separately from balance.

### 25. Recurring Expense Scheduler Has No Timezone Handling

- **Location:** `apps/api/src/modules/expense/expense-scheduler.service.ts:99-128`
- **Problem:** Scheduler runs at 1 AM UTC but date calculations use local JavaScript `Date` without timezone awareness.
- **Impact:** Recurring expenses created on wrong dates for restaurants in non-UTC timezones.
- **Fix:** Store restaurant timezone. Use timezone-aware date library.

### 26. Date Query Params Not Validated

- **Location:** `apps/api/src/modules/order/order.controller.ts:74-88`
- **Problem:** `fromDate` and `toDate` are raw strings passed to `new Date()`. Invalid strings create `Invalid Date` objects.
- **Fix:** Use `@IsISO8601()` validator or a custom date pipe.

### 27. CSV Export Vulnerable to Formula Injection

- **Location:** `apps/api/src/modules/order/order.controller.ts:188-201`
- **Problem:** `customerInfo.name` could contain `=cmd|'/c calc'!A1` which Excel executes.
- **Fix:** Escape leading `=`, `+`, `@`, `-` characters with a single quote prefix.

### 28. Webhook Retry Relies Entirely on Dodo

- **Location:** `apps/api/src/modules/subscription/dodo/dodo-webhook.controller.ts:135-162`
- **Problem:** No application-level retry queue. Failed webhooks are marked as failed and abandoned.
- **Fix:** Implement a retry queue with exponential backoff (Bull/Redis recommended).

### 29. Error Responses May Log Full Stack Traces

- **Location:** `apps/api/src/modules/auth/auth.controller.ts:46-50`
- **Problem:** `this.logger.error('Error getting profile:', error)` logs full error objects. If logs are exposed via monitoring, attackers see stack traces.
- **Fix:** Sanitize errors before logging in production. Log error IDs instead of full stacks.

### 30. No Startup Validation of Required Environment Variables

- **Location:** `apps/api/src/lib/auth/auth.config.ts`
- **Problem:** Only `BETTER_AUTH_SECRET` is validated at startup. Other critical variables (`DATABASE_URL`, `CLOUDINARY_API_SECRET`, `DODO_WEBHOOK_SECRET`) fail silently at runtime.
- **Fix:** Create a Zod/Joi schema to validate all required env vars at bootstrap.

---

## Database Schema Issues

### Critical

| # | Issue | Details |
|---|-------|---------|
| 31 | `Refund.refundedBy` has no FK to User | Plain String field. Audit trail broken — can't trace who processed refunds. Add relation to User. |
| 32 | `Order.staffId` nullable + Restrict FK | Contradictory: nullable means optional, Restrict means can't delete user. Pick one. |

### High

| # | Issue | Details |
|---|-------|---------|
| 33 | `Customer.createdBy` has no FK constraint | Plain String. Can't enforce referential integrity. |
| 34 | `Session` model has zero indexes | Auth queries do full table scans. Add index on `userId`. |
| 35 | `Account` model missing `(userId, providerId)` composite unique | Duplicate OAuth accounts per provider per user can be created. |
| 36 | `Announcement.createdBy` missing onDelete constraint | Deleting a user leaves orphaned announcements with no cascade behavior. |

### Medium

| # | Issue | Details |
|---|-------|---------|
| 37 | Order denormalizes `staffName`, `tableNumber`, `customerInfo` as JSON | Goes stale if source records change. Consider relations or accept as snapshot. |
| 38 | Status fields use String instead of Prisma enums | Enums are defined in schema (lines 645-717) but unused. String status fields allow invalid values. |
| 39 | Missing composite indexes for soft-delete queries | Need `(restaurantId, deletedAt, createdAt)` on Orders and other soft-deleted models. |
| 40 | Missing `updatedBy`/`updatedAt` on Refund, Expense, Announcement | Financial records lack modification audit trails. |

---

## Recommended Fix Order

### Week 1 — Safety-Critical (Issues 1-8)

- Server-side price validation on orders (look up menu items from DB)
- Make idempotencyKey required on payments
- Move refund reads inside transaction with `FOR UPDATE`
- Atomic inventory deduction inside order transaction
- Add `currentPeriodEnd > now` check on subscription queries
- Change `sameSite` to `'lax'`
- Remove mock data fallback that grants owner role

### Week 2 — Operational (Issues 9-22)

- Add order state machine (preparing/ready/serving)
- Database-level locking for table sessions and inventory
- Owner removal guard
- Pagination limits, file upload validation
- Frontend route guards and 401 recovery
- Service worker cache clearing on logout

### Week 3 — Polish (Issues 23-40)

- State transition validation, timezone handling, CSV sanitization
- Schema fixes (FK constraints, indexes, enums)
- Environment variable validation
- Webhook retry queue
- Error log sanitization
