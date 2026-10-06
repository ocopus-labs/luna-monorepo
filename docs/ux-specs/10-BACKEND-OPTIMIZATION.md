# Backend Optimization Plan

Analysis of current architecture and recommendations for queues, caching, event-driven patterns, and query optimization.

---

## Current State

### What's Already Installed & Working

| Library | Version | Status |
|---------|---------|--------|
| `@nestjs/cache-manager` | 3.1.0 | Configured globally, **in-memory only**, max 500 items |
| `@nestjs/schedule` | 6.1.1 | Working (3 cron jobs: expenses, sessions, webhook retry) |
| `@nestjs/throttler` | 6.5.0 | Working (3-tier: 3/1s, 20/10s, 100/60s) |
| `socket.io` | 4.8.3 | Working (OrderGateway for real-time order updates) |
| `@prisma/extension-accelerate` | 2.0.2 | **Installed but NOT configured** |
| `cache-manager` | 7.2.8 | In-memory store only |

### What's NOT Installed

| Library | Purpose | Priority |
|---------|---------|----------|
| `ioredis` | Redis client | HIGH |
| `@nestjs/bullmq` + `bullmq` | Job queues | HIGH |
| `@nestjs/event-emitter` | Async event dispatch | HIGH |
| `@nestjs/terminus` | Health checks | MEDIUM |
| `cache-manager-ioredis-yet` | Redis cache store | HIGH |

---

## Problem 1: No Redis — Everything In-Memory

### Current

```
CacheModule.register({
  isGlobal: true,
  ttl: 60_000,  // 60s
  max: 500,     // Only 500 items!
})
```

500 items across the entire platform. With 156 businesses, each with menu, orders, sessions — this thrashes instantly.

### Fix

Install `ioredis` + `cache-manager-ioredis-yet` and switch to Redis store.

```
npm install ioredis cache-manager-ioredis-yet
```

```typescript
// app.module.ts
import { redisStore } from 'cache-manager-ioredis-yet';

CacheModule.registerAsync({
  isGlobal: true,
  useFactory: async () => ({
    store: await redisStore({
      host: process.env.REDIS_HOST || 'localhost',
      port: parseInt(process.env.REDIS_PORT || '6379'),
      ttl: 60, // 60s default
    }),
  }),
})
```

### What to Cache (with TTLs)

| Data | TTL | Invalidation |
|------|-----|-------------|
| Menu (per business) | 5 min | On menu update |
| Subscription plans | 10 min | On plan CRUD |
| Business user access | 5 min | On team change |
| Platform settings | 30 min | On settings update |
| Dashboard stats | 2 min | Time-based only |
| Tax config (per business) | 10 min | On tax update |

### Cache Key Convention

```
cache:{resource}:{businessId}:{identifier}
cache:menu:biz_123:full
cache:plans:all
cache:access:biz_123:user_456
cache:settings:platform
```

---

## Problem 2: No Job Queue — Sync Blocking on Hot Path

### Current

Order creation does everything synchronously:

```
createOrder():
  → validate prices (DB query)        // necessary, keep
  → create order (DB write)           // necessary, keep
  → emit WebSocket event              // can be async
  → increment usage tracking (DB)     // can be async
  → send notification                 // can be async
```

Completion is even worse:

```
completeOrder():
  → update order status (DB)          // necessary
  → create audit log (DB)             // can be async
  → end table session (DB)            // necessary
  → deduct inventory (multiple DBs)   // can be async*
  → award loyalty points (DB)         // can be async
```

*Inventory deduction was moved into the transaction for atomicity — but the calculation and lookup can be optimized.

### Fix

Install `@nestjs/bullmq` + `bullmq` for background job processing.

```
npm install @nestjs/bullmq bullmq
```

### Queue Architecture

```
┌─────────────────────────────────────────────┐
│ REQUEST (synchronous, fast)                 │
│                                             │
│ createOrder()                               │
│   → validate prices                         │
│   → create order in DB                      │
│   → emit event: 'order.created'             │
│   → return response to client               │
└──────────────┬──────────────────────────────┘
               │ (async, via queue)
               v
┌─────────────────────────────────────────────┐
│ BACKGROUND JOBS                             │
│                                             │
│ OrderCreatedProcessor:                      │
│   → emit WebSocket notification             │
│   → increment usage tracking                │
│   → send push notification to kitchen       │
│                                             │
│ OrderCompletedProcessor:                    │
│   → award loyalty points                    │
│   → send receipt email (if configured)      │
│   → update daily stats cache                │
│                                             │
│ WebhookRetryProcessor:                      │
│   → retry failed webhooks (replace cron)    │
│                                             │
│ EmailProcessor:                             │
│   → send transactional emails               │
│   → team invitations                        │
│   → password resets                         │
└─────────────────────────────────────────────┘
```

### Queue Definitions

| Queue Name | Purpose | Concurrency | Retry |
|------------|---------|-------------|-------|
| `order-events` | Post-order async work | 5 | 3 attempts |
| `notifications` | WebSocket, push, in-app | 10 | 2 attempts |
| `email` | Transactional emails | 3 | 3 attempts, exponential backoff |
| `webhooks` | Retry failed webhooks | 2 | 5 attempts, exponential backoff |
| `analytics` | Usage tracking, stats | 5 | 2 attempts |

---

## Problem 3: No Event-Driven Architecture

### Current

Services call each other directly:

```typescript
// order.service.ts
await this.inventoryService.deductForOrder(...);
await this.loyaltyService.awardPointsForOrder(...);
await this.tableService.endSession(...);
// WebSocket emit inline
this.orderGateway.emitOrderUpdate(...);
```

Tight coupling. If loyalty service is slow, order completion is slow.

### Fix

Install `@nestjs/event-emitter`.

```
npm install @nestjs/event-emitter
```

### Event Architecture

```typescript
// Events emitted by OrderService
'order.created'     → { businessId, orderId, items, staffId }
'order.updated'     → { businessId, orderId, status, previousStatus }
'order.completed'   → { businessId, orderId, customerId, total }
'order.cancelled'   → { businessId, orderId, reason, staffId }

// Events emitted by PaymentService
'payment.received'  → { businessId, paymentId, orderId, amount, method }
'payment.refunded'  → { businessId, paymentId, amount }

// Events emitted by TeamService
'team.member.added'   → { businessId, userId, role }
'team.member.removed' → { businessId, userId }

// Events emitted by SubscriptionService
'subscription.activated'  → { userId, planId }
'subscription.cancelled'  → { userId, planId }
```

### Listener Examples

```typescript
// notification.listener.ts
@OnEvent('order.created')
async handleOrderCreated(event: OrderCreatedEvent) {
  // Emit WebSocket to business room
  this.orderGateway.emitToBusinessRoom(event.businessId, 'new-order', event);

  // Queue push notification to kitchen display
  await this.notificationQueue.add('kitchen-alert', {
    businessId: event.businessId,
    type: 'new-kot',
  });
}

// analytics.listener.ts
@OnEvent('order.completed')
async handleOrderCompleted(event: OrderCompletedEvent) {
  // Async usage tracking — doesn't block order response
  await this.analyticsQueue.add('track-usage', {
    businessId: event.businessId,
    orderId: event.orderId,
  });
}

// loyalty.listener.ts
@OnEvent('order.completed')
async handleLoyaltyAward(event: OrderCompletedEvent) {
  if (event.customerId) {
    await this.loyaltyService.awardPointsForOrder(
      event.businessId, event.customerId, event.orderId,
    );
  }
}
```

---

## Problem 4: Query Optimization

### 4.1 Menu Service N+1

**Current (bad):**
```typescript
// menu.service.ts — loops over each ingredient, one DB call each
for (const ingredient of menuItem.ingredients) {
  const inv = await this.inventoryService.findByIdOrFail(
    restaurantId, ingredient.inventoryItemId
  );
}
```

**Fix:**
```typescript
// Batch fetch all inventory items at once
const inventoryIds = menuItem.ingredients.map(i => i.inventoryItemId);
const inventoryItems = await this.prisma.inventoryItem.findMany({
  where: { id: { in: inventoryIds }, restaurantId },
});
const inventoryMap = new Map(inventoryItems.map(i => [i.id, i]));

for (const ingredient of menuItem.ingredients) {
  const inv = inventoryMap.get(ingredient.inventoryItemId);
  // ... use inv
}
```

### 4.2 Order List Over-Fetching

**Current (bad):**
```typescript
// Returns full payment objects, full staff objects for a list view
include: {
  payments: true,
  staff: true,
  table: true,
  customer: true,
}
```

**Fix:**
```typescript
// List view: only what's needed for the table/cards
include: {
  payments: { select: { id: true, amount: true, status: true } },
  staff: { select: { id: true, name: true } },
  table: { select: { id: true, number: true } },
},
select: {
  id: true,
  orderNumber: true,
  status: true,
  paymentStatus: true,
  pricing: true,
  createdAt: true,
  orderType: true,
}
```

### 4.3 Admin Dashboard Queries

**Current:** `getPlatformStats()` makes 8+ separate DB queries.

**Fix:** Use raw SQL aggregation for the stats that can be combined:

```sql
SELECT
  (SELECT COUNT(*) FROM restaurants WHERE status = 'active') as active_businesses,
  (SELECT COUNT(*) FROM users) as total_users,
  (SELECT COUNT(*) FROM orders WHERE created_at > NOW() - INTERVAL '30 days') as orders_30d,
  (SELECT COALESCE(SUM(amount), 0) FROM payments
   WHERE status = 'completed' AND created_at > NOW() - INTERVAL '30 days') as revenue_30d
```

One query instead of four.

### 4.4 Response Caching for Read-Heavy Endpoints

Endpoints that should have server-side caching:

| Endpoint | TTL | Varies By |
|----------|-----|-----------|
| `GET /api/business/:id/menu` | 5 min | businessId |
| `GET /api/admin/stats` | 2 min | none |
| `GET /api/admin/plans` | 10 min | none |
| `GET /api/business/:id/dashboard` | 1 min | businessId, period |
| `GET /api/business/:id/settings` | 10 min | businessId |

Cache invalidation: when the underlying data changes, delete the cache key.

---

## Problem 5: HttpCacheInterceptor is Broken

### Current

The interceptor at `src/lib/common/interceptors/http-cache.interceptor.ts` only sets HTTP `Cache-Control` headers. It does NOT cache response bodies server-side.

### Fix

Replace with NestJS built-in `CacheInterceptor` or implement proper response caching:

```typescript
import { CacheInterceptor, CacheTTL, CacheKey } from '@nestjs/cache-manager';

// On controller or endpoint:
@UseInterceptors(CacheInterceptor)
@CacheTTL(300) // 5 minutes
@Get('menu')
async getMenu(@Param('businessId') businessId: string) {
  return this.menuService.getMenu(businessId);
}
```

For mutation endpoints, invalidate the cache:

```typescript
@Inject(CACHE_MANAGER)
private cacheManager: Cache;

async updateMenu(businessId: string, dto: UpdateMenuDto) {
  const result = await this.menuService.update(businessId, dto);
  await this.cacheManager.del(`cache:menu:${businessId}:full`);
  return result;
}
```

---

## Problem 6: No Health Checks Module

### Fix

Install `@nestjs/terminus`:

```
npm install @nestjs/terminus
```

```typescript
// health.controller.ts
@Controller('health')
export class HealthController {
  constructor(
    private health: HealthCheckService,
    private db: PrismaHealthIndicator,
    private redis: RedisHealthIndicator,
  ) {}

  @Get()
  check() {
    return this.health.check([
      () => this.db.pingCheck('database'),
      () => this.redis.pingCheck('redis'),
    ]);
  }
}
```

---

## Implementation Priority

### Phase 1: Redis + Cache Fix (Week 1)

```
npm install ioredis cache-manager-ioredis-yet
```

1. Configure Redis in `app.module.ts`
2. Increase cache max from 500 to unlimited (Redis handles it)
3. Fix `HttpCacheInterceptor` to actually cache responses
4. Add `@CacheTTL()` to menu, plans, settings endpoints
5. Add cache invalidation on mutations

**Impact:** 40-60% faster GET responses, no cache thrashing.

### Phase 2: Event Emitter (Week 1)

```
npm install @nestjs/event-emitter
```

1. Register `EventEmitterModule.forRoot()` in app.module
2. Define event types/interfaces
3. Refactor `OrderService` to emit events instead of direct calls
4. Create listeners for notifications, analytics, loyalty
5. Keep inventory deduction in transaction (atomic requirement)

**Impact:** Order creation 200-300ms faster, decoupled services.

### Phase 3: BullMQ Queues (Week 2)

```
npm install @nestjs/bullmq bullmq
```

1. Register `BullModule.forRoot()` with Redis connection
2. Create queue definitions (order-events, email, webhooks, analytics)
3. Move email sending to queue
4. Move webhook retry from cron to queue (with backoff built-in)
5. Move usage tracking to queue

**Impact:** Non-blocking background work, reliable retries, job visibility.

### Phase 4: Query Optimization (Week 2)

1. Fix menu service N+1 (batch inventory fetch)
2. Add `select` to order list queries
3. Combine admin stats into raw SQL
4. Add missing database indexes (already done in schema)
5. Configure Prisma Accelerate for edge caching

**Impact:** 20-30% fewer DB queries, smaller payloads.

### Phase 5: Health Checks (Week 3)

```
npm install @nestjs/terminus
```

1. DB health check
2. Redis health check
3. Queue health check (pending/failed job counts)
4. Expose at `/health` for load balancer / monitoring

---

## Architecture After Optimization

```
┌─────────────────────────────────────────────────────────────┐
│                       CLIENT REQUEST                        │
└────────────────────────────┬────────────────────────────────┘
                             │
                             v
┌─────────────────────────────────────────────────────────────┐
│                    NESTJS APPLICATION                        │
│                                                             │
│  ┌──────────┐  ┌───────────┐  ┌───────────┐               │
│  │ Throttler │→│ Auth Guard│→│ Cache Hit? │── YES → Return │
│  └──────────┘  └───────────┘  └─────┬─────┘               │
│                                      │ NO                   │
│                                      v                      │
│                              ┌──────────────┐              │
│                              │   Service    │              │
│                              │   (Business  │              │
│                              │    Logic)    │              │
│                              └──────┬───────┘              │
│                                     │                       │
│            ┌────────────────────────┼───────────────┐      │
│            │                        │               │      │
│            v                        v               v      │
│     ┌────────────┐          ┌─────────┐     ┌──────────┐  │
│     │  Prisma    │          │  Event  │     │  Cache   │  │
│     │  (DB)      │          │ Emitter │     │  (Redis) │  │
│     └────────────┘          └────┬────┘     └──────────┘  │
│                                  │                         │
│            ┌─────────────────────┼──────────────────┐     │
│            v                     v                   v     │
│     ┌──────────┐         ┌──────────┐        ┌─────────┐ │
│     │ Notif    │         │ Email    │        │ Analyt  │ │
│     │ Listener │         │ Queue   │        │ Queue  │ │
│     │ (WS)     │         │ (BullMQ)│        │(BullMQ)│ │
│     └──────────┘         └──────────┘        └─────────┘ │
└─────────────────────────────────────────────────────────────┘
                             │
                             v
┌─────────────────────────────────────────────────────────────┐
│                         REDIS                                │
│                                                             │
│  Cache Store  │  BullMQ Queues  │  Session Store (future)   │
└─────────────────────────────────────────────────────────────┘
```

---

## Dependencies to Install (Summary)

```bash
# Phase 1: Redis + Cache
npm install ioredis cache-manager-ioredis-yet

# Phase 2: Event Emitter
npm install @nestjs/event-emitter

# Phase 3: Queues
npm install @nestjs/bullmq bullmq

# Phase 4: Health Checks
npm install @nestjs/terminus
```

Total: 6 new packages. All official NestJS ecosystem libraries — well-maintained and battle-tested.
