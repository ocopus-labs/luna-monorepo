# Layout Waterfall Fix — Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Eliminate the 700-1500ms sequential API waterfall in SvelteKit layouts by consolidating API calls and adding Redis caching, bringing page loads to ~200-300ms.

**Architecture:** Create a unified `GET /api/business/slug/:slug/context` backend endpoint that returns business data + user role + owner subscription in a single query. Cache the result in Redis (5min TTL) with user-scoped cache keys. On the frontend, flatten the layout chain so `[business]/+layout.server.ts` and `[business]/[slug]/+layout.server.ts` share data instead of making independent calls. Move non-blocking subscription data to client-side fetching where it doesn't gate rendering.

**Tech Stack:** NestJS (existing), Prisma, Redis (via existing `cache-manager-ioredis-yet` setup), SvelteKit layouts

---

## Current Problem

Navigation to `/(protected)/[business]/[slug]/...` triggers this sequential waterfall:

```
(protected)/+layout.server.ts           →  auth check (fast, uses locals)
  └─ [business]/+layout.server.ts       →  getUserBusinesses() + getMySubscription()     ~200-400ms
      └─ [business]/[slug]/+layout.server.ts →  getBusinessBySlug() + getBusinessSubscription()  ~300-600ms
                                                 (subscription WAITS for business.id)
          └─ +page.server.ts             →  page-specific data                            ~200-500ms
```

Total: **700-1500ms** of sequential server-side fetches before first paint.

Key issues:
1. `[slug]/+layout.server.ts` makes 2 sequential calls (business, then subscription with business ID)
2. `[business]/+layout.server.ts` fetches businesses + user subscription — both re-fetched on every navigation
3. `HttpCacheInterceptor` caches by URL only, not per-user — the `getBusinessBySlug` response includes user-specific role data, so it can't use the URL-based cache
4. Client-side `ApiClient` cache is bypassed during SSR (`useCache = browser && !options.fetch`)

## Solution

```
(protected)/+layout.server.ts           →  auth check (fast, uses locals)
  └─ [business]/+layout.server.ts       →  getUserBusinesses() (parallel, non-blocking for child)
      └─ [business]/[slug]/+layout.server.ts →  ONE call: /api/business/slug/:slug/context  ~100-200ms
                                                 (returns business + role + subscription)
                                                 Redis-cached per user+slug for 5 min
          └─ +page.server.ts             →  page-specific data                            ~100-300ms
```

---

## Task 1: Add unified business context endpoint (backend)

**Files:**
- Modify: `apps/api/src/modules/business/business.controller.ts` (add new route)
- Modify: `apps/api/src/modules/business/business.service.ts` (add new method)
- Modify: `apps/api/src/modules/business/business.module.ts` (ensure SubscriptionService is available)
- Test: `apps/api/src/modules/business/business.controller.spec.ts` (or existing test file)

**Step 1: Write the failing test**

Create a test for the new endpoint behavior. If no test file exists for the controller, create one. The test should verify that `GET /api/business/slug/:slug/context` returns `{ business, userRole, subscription }`.

```typescript
// business.controller.spec.ts or business.service.spec.ts
describe('getBusinessContext', () => {
  it('should return business, role, and subscription in one call', async () => {
    const result = await service.getBusinessContext('test-user-id', 'my-restaurant');
    expect(result).toHaveProperty('business');
    expect(result).toHaveProperty('role');
    expect(result).toHaveProperty('subscription');
  });
});
```

**Step 2: Run test to verify it fails**

Run: `cd apps/api && npx jest --testPathPattern business --no-coverage -t "getBusinessContext" 2>&1 | head -20`
Expected: FAIL — method does not exist

**Step 3: Add `getBusinessContext` method to `BusinessService`**

This method combines `findBySlugWithAccess` + `getBusinessSubscription` into one flow, hitting the DB once for business+role and once for subscription (in parallel where possible).

Add to `apps/api/src/modules/business/business.service.ts`:

```typescript
/**
 * Get full business context for a user in a single call.
 * Combines business data + user role + owner subscription.
 */
async getBusinessContext(
  userId: string,
  slug: string,
): Promise<{
  business: Business;
  role: string;
  subscription: any | null;
} | null> {
  // Single query: business + user's role + owner's userId (for subscription lookup)
  const business = await this.prisma.restaurant.findUnique({
    where: { slug },
    include: {
      businessUsers: {
        where: { userId, status: 'active' },
        select: { role: true },
        take: 1,
      },
    },
  });

  if (!business) return null;

  let role: string | null = null;

  if (business.businessUsers.length > 0) {
    role = business.businessUsers[0].role;
  } else if (business.franchiseId) {
    // Franchise fallback
    const franchiseUser = await this.prisma.franchiseUser.findFirst({
      where: { userId, franchiseId: business.franchiseId, status: 'active' },
      select: { role: true },
    });
    if (franchiseUser) {
      role = franchiseUser.role;
    }
  }

  if (!role) return null;

  // Fetch owner subscription — find owner, then their subscription
  // This is a separate query but runs after we already have the business
  const owner = await this.prisma.businessUser.findFirst({
    where: { restaurantId: business.id, role: 'restaurant_owner' },
    select: { userId: true },
  });

  let subscription = null;
  if (owner) {
    subscription = await this.prisma.subscription.findFirst({
      where: {
        userId: owner.userId,
        status: { in: ['active', 'trialing', 'past_due'] },
        currentPeriodEnd: { gt: new Date() },
      },
      include: { plan: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  const { businessUsers, ...bizData } = business;
  return { business: bizData, role, subscription };
}
```

**Step 4: Add controller route**

Add to `apps/api/src/modules/business/business.controller.ts`:

```typescript
/**
 * Get full business context: business data + user role + subscription
 * Single endpoint to replace 3 separate layout calls
 */
@Get('slug/:slug/context')
async getContext(
  @Param('slug') slug: string,
  @Session() session: UserSession,
) {
  const result = await this.businessService.getBusinessContext(
    session.user.id,
    slug,
  );
  if (!result) {
    throw new ForbiddenException('Business not found or you do not have access');
  }

  return {
    business: result.business,
    userRole: result.role,
    subscription: result.subscription,
  };
}
```

**IMPORTANT:** This route MUST be placed BEFORE the existing `@Get('slug/:slug')` route in the controller, otherwise NestJS will match `:slug` = "slug" and the `:slug` param = "context" instead of matching the `/context` suffix. Alternatively, place it after but ensure the route pattern is unambiguous.

Actually, the safer approach: place the new `@Get('slug/:slug/context')` route BEFORE `@Get('slug/:slug')` in the controller file. NestJS matches routes top-to-bottom, and `slug/:slug/context` is more specific.

**Step 5: Ensure SubscriptionService or PrismaService is available**

Check `business.module.ts` — the service already has `PrismaService` injected, and we're using Prisma directly (not SubscriptionService), so no module changes needed.

**Step 6: Run test to verify it passes**

Run: `cd apps/api && npx jest --testPathPattern business --no-coverage -t "getBusinessContext" 2>&1 | head -20`
Expected: PASS

**Step 7: Manually verify the endpoint**

Run: `cd apps/api && npm run start:dev` and test with:
```bash
curl -b cookies.txt http://localhost:3000/api/business/slug/<your-slug>/context
```
Expected: JSON with `{ business, userRole, subscription }`

**Step 8: Commit**

```bash
cd apps/api
git add src/modules/business/business.controller.ts src/modules/business/business.service.ts
git commit -m "feat(business): add unified /slug/:slug/context endpoint

Combines business data + user role + subscription into one call.
Eliminates 3-call waterfall in frontend layouts."
```

---

## Task 2: Add Redis caching to the context endpoint (backend)

**Files:**
- Modify: `apps/api/src/modules/business/business.service.ts` (add cache layer)

**Step 1: Inject CACHE_MANAGER into BusinessService**

Add to constructor in `business.service.ts`:

```typescript
import { Inject } from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';

// In constructor:
@Inject(CACHE_MANAGER) private cacheManager: Cache,
```

**Step 2: Wrap `getBusinessContext` with cache**

```typescript
async getBusinessContext(
  userId: string,
  slug: string,
): Promise<{ business: Business; role: string; subscription: any | null } | null> {
  const cacheKey = `biz-ctx:${userId}:${slug}`;

  // Check cache first
  const cached = await this.cacheManager.get<{
    business: Business;
    role: string;
    subscription: any | null;
  }>(cacheKey);
  if (cached) return cached;

  // ... existing DB logic from Task 1 ...

  const result = { business: bizData, role, subscription };

  // Cache for 5 minutes (300,000ms)
  await this.cacheManager.set(cacheKey, result, 300_000);

  return result;
}
```

**Step 3: Add cache invalidation on business update**

In the existing `update()` and `updateSettings()` methods in `business.service.ts`, add cache invalidation after the DB write:

```typescript
// After successful business update:
// Invalidate all context caches for this business slug
// We don't know which users have cached data, so clear by pattern
// With Redis, we can use key pattern deletion
const business = await this.prisma.restaurant.findUnique({
  where: { id },
  select: { slug: true },
});
if (business) {
  // Clear all user context caches for this slug
  // The BusinessAccessGuard already caches by user+businessId,
  // so we only need to clear our context cache entries
  // Simple approach: rely on TTL expiry (5 min is acceptable staleness for settings)
}
```

Note: For V1, the 5-minute TTL expiry is acceptable. Business name/settings changes are rare. If needed later, add event-based invalidation via the existing EventEmitter.

**Step 4: Run lint and tests**

Run: `cd apps/api && npm run lint && npm run test -- --no-coverage 2>&1 | tail -20`
Expected: All pass

**Step 5: Commit**

```bash
cd apps/api
git add src/modules/business/business.service.ts
git commit -m "feat(business): add Redis caching to context endpoint

5min TTL per user+slug. Falls back to in-memory if no REDIS_URL."
```

---

## Task 3: Add frontend API client for context endpoint

**Files:**
- Modify: `frontend/src/lib/api/business.ts` (add new function)

**Step 1: Add `getBusinessContext` function**

Add to `frontend/src/lib/api/business.ts`:

```typescript
export interface BusinessContext {
  business: Business;
  userRole: string;
  subscription: import('./subscription').Subscription | null;
}

export async function getBusinessContext(
  slug: string,
  options?: { fetch?: typeof fetch }
): Promise<BusinessContext> {
  const api = options?.fetch ? createApiClient({ fetch: options.fetch }) : getApiClient();
  return api.get(`/business/slug/${slug}/context`);
}
```

**Step 2: Export from barrel**

Add `getBusinessContext` and `BusinessContext` to the exports in `frontend/src/lib/api/index.ts` (in the business section or alongside `getBusinessBySlug`).

**Step 3: Commit**

```bash
cd frontend
git add src/lib/api/business.ts src/lib/api/index.ts
git commit -m "feat(api): add getBusinessContext client function"
```

---

## Task 4: Flatten the layout waterfall (frontend)

**Files:**
- Modify: `frontend/src/routes/(protected)/[business]/[slug]/+layout.server.ts` (use unified endpoint)
- Modify: `frontend/src/routes/(protected)/[business]/+layout.server.ts` (remove subscription fetch)

**Step 1: Update `[business]/[slug]/+layout.server.ts` to use context endpoint**

Replace the contents of `frontend/src/routes/(protected)/[business]/[slug]/+layout.server.ts`:

```typescript
import { getBusinessContext } from '$lib/api';
import { VALID_BUSINESS_TYPES, BUSINESS_TYPE_CONFIG } from '$lib/types/business';
import { redirect } from '@sveltejs/kit';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async ({ params, fetch, depends }) => {
  depends('app:business-data');
  const { business, slug } = params;

  // Validate business type
  if (!VALID_BUSINESS_TYPES.includes(business as any)) {
    redirect(307, '/');
  }

  // Get business configuration for UI
  const businessConfig = BUSINESS_TYPE_CONFIG[business as keyof typeof BUSINESS_TYPE_CONFIG];

  try {
    // Single API call replaces getBusinessBySlug + getBusinessSubscription
    const { business: businessData, userRole, subscription } = await getBusinessContext(slug, { fetch });

    return {
      business: {
        ...businessData,
        config: businessConfig
      },
      businessId: businessData.id,
      businessType: business,
      config: businessConfig,
      userRole,
      subscription,
    };
  } catch (err) {
    console.error('Failed to fetch business context:', err);
    redirect(307, '/dashboard?error=business-unavailable');
  }
};
```

**Step 2: Simplify `[business]/+layout.server.ts`**

The subscription fetch here is for the user's own subscription (for the business list/dashboard selector), not the business context. Keep `getUserBusinesses` but remove `getMySubscription` — the business-level subscription is now handled by the context endpoint.

```typescript
import { getUserBusinesses } from '$lib/api';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async ({ fetch, depends }) => {
  depends('app:business-layout');
  try {
    const { businesses } = await getUserBusinesses({ fetch });
    return { businesses };
  } catch (err) {
    console.warn('Failed to fetch user businesses:', err);
    return { businesses: [] };
  }
};
```

**IMPORTANT:** Check if any child component or page accesses `data.subscription` from THIS layout (the `[business]` layout, not the `[slug]` one). If so, they'll need to read it from the `[slug]` layout data instead. Search for uses:

```bash
cd frontend && grep -r "data\.subscription\|parent.*subscription" src/routes/ --include="*.svelte" --include="*.ts" | head -20
```

If any `[business]`-level pages (not under `[slug]`) use `subscription` from this layout, keep the subscription fetch for those routes. But `[slug]` children should use the context endpoint's subscription.

**Step 3: Verify the `+layout.ts` passthrough still works**

Check `frontend/src/routes/(protected)/[business]/[slug]/+layout.ts` — it just spreads `data`. No changes needed.

**Step 4: Run type check and dev server**

Run: `cd frontend && npm run check`
Expected: No type errors

Run: `cd frontend && npm run dev` and navigate to a business page.
Expected: Page loads noticeably faster. Check network tab — should see 1 `/context` call instead of 2 separate calls.

**Step 5: Commit**

```bash
cd frontend
git add src/routes/\(protected\)/\[business\]/+layout.server.ts src/routes/\(protected\)/\[business\]/\[slug\]/+layout.server.ts
git commit -m "feat(layouts): flatten waterfall with unified context endpoint

Reduces business page loads from 4 sequential API calls to 2.
[business] layout: businesses only.
[slug] layout: single /context call for business + role + subscription."
```

---

## Task 5: Add Redis service to Coolify

**This is a deployment/infrastructure task, not code.**

**Step 1: Add Redis service in Coolify dashboard**

- Go to Coolify dashboard → Project → Add Resource → Database → Redis
- Use the default Redis image (`redis:7-alpine`)
- Note the internal hostname (usually something like `redis` or the service name)

**Step 2: Set REDIS_URL environment variable**

In both the backend and any worker services, add:

```
REDIS_URL=redis://redis:6379
```

(Adjust hostname/port to match what Coolify assigns. If Redis has a password, use `redis://:password@hostname:6379`)

**Step 3: Verify Redis connection**

After deploying, check backend logs for Redis connection success. The `CacheModule` in `app.module.ts` (line 66-81) already handles this — if `REDIS_URL` is set, it uses Redis; otherwise falls back to in-memory.

**Step 4: Verify BullMQ connects**

The `BullModule` config (line 83-95) also uses `REDIS_URL`. Check that background job queues initialize without errors.

---

## Task 6: Add `getUserBusinesses` caching on backend

**Files:**
- Modify: `apps/api/src/modules/business/business.service.ts`

The `getUserBusinesses` call in `[business]/+layout.server.ts` runs on every navigation. Business list rarely changes — cache it.

**Step 1: Add caching to `getUserBusinesses`**

```typescript
async getUserBusinesses(userId: string): Promise<Business[]> {
  const cacheKey = `user-businesses:${userId}`;
  const cached = await this.cacheManager.get<Business[]>(cacheKey);
  if (cached) return cached;

  const businesses = await this.prisma.restaurant.findMany({
    // ... existing query ...
  });

  await this.cacheManager.set(cacheKey, businesses, 300_000); // 5 min
  return businesses;
}
```

**Step 2: Invalidate on business create/update/delete**

In `create()`, `update()`, `delete()` methods, add:

```typescript
await this.cacheManager.del(`user-businesses:${userId}`);
```

**Step 3: Run tests and lint**

Run: `cd apps/api && npm run lint && npm run test -- --no-coverage 2>&1 | tail -10`
Expected: PASS

**Step 4: Commit**

```bash
cd apps/api
git add src/modules/business/business.service.ts
git commit -m "feat(business): cache getUserBusinesses in Redis (5min TTL)"
```

---

## Verification

After all tasks are complete:

1. **Measure before/after**: Open browser DevTools → Network → navigate to a business page. Compare total time for layout data fetches (before: 3-4 calls, 700-1500ms; after: 1-2 calls, 200-400ms).
2. **Redis hit rate**: Check backend logs or Redis CLI (`redis-cli MONITOR`) to confirm cache hits on repeat navigation.
3. **Cache invalidation**: Update business settings → verify next page load fetches fresh data.
4. **Fallback**: Stop Redis → verify app still works with in-memory cache (existing fallback in `app.module.ts`).

## What This Does NOT Cover (future work)

- **Menu image optimization**: Add Cloudinary URL transformations (`c_thumb,w_200`) for POS grid thumbnails. Separate task.
- **PWA auto-update**: The `registerType: 'prompt'` in `vite.config.ts` already prompts users on new versions. If you want silent auto-update, change to `registerType: 'autoUpdate'`. Separate decision.
- **Dashboard/page-level data caching**: Each page's `+page.server.ts` still makes its own calls. Add `HttpCacheTTL` decorators to more backend endpoints as needed.
- **Real-time menu sync**: Use existing WebSocket (OrderGateway) to push menu updates to connected tablets. Separate feature.
