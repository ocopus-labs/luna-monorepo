# 08 — Cross-cutting infrastructure audit (backend)

Scope: `src/main.ts`, `src/app.module.ts`, `src/lib/common/**`, `src/lib/tenant/**`, `src/lib/queues/**`, `src/lib/events/**`, both Socket.IO gateways, `modules/health`, every `@Cron`, the Dockerfile/entrypoint. Audited against the code as of branch `feat/customer-auth` (2026-10-05). Target deploy: several instances behind a proxy (Coolify/Traefik and/or a Cloudflare tunnel).

Legend: **C** = CONFIRMED by reading code (and library source where noted). **S** = SUSPECTED (depends on runtime topology or library behaviour that was not executed).

---

## 1. Request lifecycle

```
                        Express (NestFactory, bodyParser:false, trust proxy = TRUST_PROXY || 'loopback')
                        │
 ① app.enableCors({origin: frontendOrigins(), credentials:true})     main.ts:114
 ② /api/auth/*          ──► Better Auth (staff) toNodeHandler  ── responds. NO Nest guards/throttler/filter   main.ts:123
 ③ /api/customer-auth/* ──► createCustomerAuthRequestMiddleware (Origin check on POST/PUT/PATCH/DELETE,
                            ALS ctx with resolveClientIp) ──► Better Auth (customer) ── responds. NO Nest pipeline  main.ts:130-131
 ④ /webhook/{dodo,razorpay,stripe}* ──► bodyParser.json + verify(req.rawBody = utf8)      main.ts:144-146
 ⑤ /api/mcp           ──► bodyParser.json() (100 kB default)                              main.ts:149
 ⑥ /api               ──► bodyParser.json 5 MB + urlencoded 5 MB  (runs BEFORE auth/throttle)  main.ts:152-153
 ⑦ cookieParser() ; compression({threshold:1024}) (applies to SSE too)                  main.ts:156-163
                        │
                        ▼  Nest router (global prefix api/v1; excluded: webhook/*, health)
 ⑧ Middleware: TenantContextMiddleware forRoutes('*') → ALS {restaurantId} iff URL matches /\/business\/([^/?#]+)/   app.module.ts:245, tenant.middleware.ts:13
 ⑨ Global guards, in registration order (app.module.ts:181-232):
      MaintenanceGuard → CodedThrottlerGuard (in-memory, key=req.ip) → Better Auth AuthGuard (sets req.user)
      → RolesGuard (platform @Roles) → BusinessAccessGuard (membership, biz-access/biz-features cache)
      → FeatureAccessGuard (@RequireBusinessFeature)
    + route-level guards (CustomerAuthGuard, OptionalCustomerAuthGuard, CheckoutAuthGuard, …)
 ⑩ Interceptors: HttpCacheInterceptor (global, only when @HttpCacheTTL) ; SanitizationInterceptor (only via @Sanitize)
 ⑪ Pipes: global ValidationPipe({whitelist:true, transform:true})   — no forbidNonWhitelisted; inline-typed @Body() is NOT validated
 ⑫ Handler → Prisma (tenant extension, shadow mode unless TENANT_ISOLATION_ENFORCE=true)
 ⑬ AllExceptionsFilter (catch-all, HTTP only)  →  JSON {statusCode,message[],error,code?}
    Errors thrown by Express middleware (⑥ 413/400 JSON parse) never reach ⑬ — Express default handler answers.
 Socket.IO namespaces /orders and /waitlist: separate path, no guards, no middleware, no auth at all.
```

Things that bypass Nest entirely: both Better Auth handlers (② ③), body-parser errors (⑥), Socket.IO handshakes.

---

## 2. Background-work map

All `@Cron`s use no `timeZone` option → server TZ. The Dockerfile sets no `TZ`, so the container runs UTC. `@nestjs/schedule` 6 / `cron` 4 default `waitForCompletion=false` → **an async tick that runs longer than its interval overlaps the next one**. No distributed lock exists anywhere in the codebase (no Redlock, no advisory lock, no `SKIP LOCKED`).

| # | Job (file:line) | Trigger (UTC) | Touches | Idempotent? | Multi-instance safe? | Tenant scope? | Failure / retry | TZ |
|---|---|---|---|---|---|---|---|---|
| 1 | `OutboxPollerService.pollOutbox` lib/queues/outbox-poller.service.ts:24 | every 5 s | `outbox_events` (oldest 50 `processed=false`) → `order-events` queue | Partly: jobId `order.created:<orderId>` dedupes only while the job is still kept in Redis (`removeOnComplete:200`) | **No**: plain `findMany`, no claim/`FOR UPDATE SKIP LOCKED`; every instance (and overlapping ticks) enqueues the same rows | No (unscoped) | Per-row try/catch, logs, row stays unprocessed → retried every 5 s forever; no attempt counter, no dead letter; 50 poison rows block the head | n/a |
| 2 | `PredictionService.handleDailyForecastGeneration` analytics/predictions/prediction.service.ts:422 | 03:00 daily | all active restaurants, sequential forecast + `salesForecast.upsert` | Yes (upsert) | Duplicate work ×N instances | No | per-business try/catch, no retry | server (UTC = 08:30 IST) |
| 3 | `AuthService.cleanupExpiredSessions` auth/auth.service.ts:422 | 03:00 | `session.deleteMany(expired)` | Yes | Yes (idempotent) | No | logged | server |
| 4 | `DataRetentionService.executeRetentionPolicies` auth/data-retention.service.ts:18 | 03:00 | verification, webhook_events >90d, `anonymizeUser` for >30d deletions | Mostly | Concurrent anonymize of the same user on N instances | No | no top-level catch; per-user catch | server |
| 5 | `EndCustomerRetentionService.executeRetentionPolicies` customer-auth/end-customer-retention.service.ts:25 | 03:00 | end-customer sessions/verifications, anonymize | Mostly | Same as #4 | No | per-user catch | server |
| 6 | `ExpenseSchedulerService.processRecurringExpenses` expense/expense-scheduler.service.ts:11 | 01:00 | all recurring expenses (unbounded `findMany` + include) → clones | Check-then-create (`findFirst` then `create`), no unique key | **No**: two instances can both clone → duplicate expenses | No | per-expense catch | server; due-date math uses business TZ |
| 7 | `LoyaltyService.expirePoints` loyalty/loyalty.service.ts:671 | 02:00 | all expired earn txs (unbounded, include account) → mark expired, decrement balance, insert `expire` tx | **No**: `update where {id}` is unconditional (not `expired:false`), deduction uses the stale `tx.account.points` | **No**: N instances → N× deduction | No | per-tx `$transaction` + catch | server |
| 8 | `LoyaltyService.evaluateAllTiers` loyalty/loyalty.service.ts:737 | 00:00 on day 1 | every account of every business with tiers | Yes (never downgrades) | Duplicate work | No | per-account catch | server (05:30 IST) |
| 9 | `PurchaseOrderService.checkAutoReorder` purchase-order/purchase-order.service.ts:403 | every 6 h | enabled auto-reorder rules → `purchaseOrder.create` | Check-then-create | **No**: duplicate auto POs | No | per-business catch | server |
| 10 | `DodoWebhookRetryService.retryFailedWebhooks` subscription/dodo/dodo-webhook-retry.service.ts:19 | every minute | oldest 10 `failed` webhook_events → `status='pending_retry'`, retryCount++ | n/a | Double increment ×N | No | **Nothing ever consumes `pending_retry`** (see INF-17) | n/a |
| 11 | `SubscriptionService.handleExpiredGracePeriods` subscription/subscription.service.ts:497 | 04:00 | restaurants past grace → core features | Yes | Yes | No | no catch; does not bust `biz-features`/`biz-ctx` caches | server |
| 12 | `SubscriptionService.handleExpiredSubscriptions` subscription/subscription.service.ts:527 | 05:00 | cancel-at-period-end subs → free plan + grace | Yes (status filter) | Mostly (race sets grace twice) | No | no catch | server |
| 13 | `McpService` cleanup `setInterval` mcp/mcp.service.ts:30 | every 5 min, `unref` | in-memory MCP sessions | Yes | Per instance (sessions are local → needs sticky routing) | n/a | n/a | n/a |
| P1 | `OrderEventsProcessor` lib/queues/order-events.processor.ts:31 | `order-events` jobs (attempts 3, exp 3 s) | usage increment, loyalty award, `generateDailyAnalytics(new Date())` | Usage increment: **no**; loyalty: check-then-insert | BullMQ distributes; duplicates come from producers | No | **All errors swallowed** → attempts never used | `new Date()` = UTC "today" |
| P2 | `NotificationsProcessor` notifications.processor.ts | `notifications` (no producer found) | Resend email | No | — | No | rethrows → 3 attempts | — |
| P3 | `EmailProcessor` email.processor.ts | `email` (attempts 3, exp 5 s) | Resend | No (resend on retry) | ok | No | rethrows; logs recipient (PII) | — |
| P4 | `SmsProcessor` sms.processor.ts:26 | `sms` | Twilio + `notificationLog.update` | No | ok | No | `success:false` not thrown → no retry; log-update failure after a successful send → retry → **duplicate SMS**; logs phone (PII) | — |
| P5 | `PushProcessor` push.processor.ts | `push` | FCM + log | No | ok | No | same pattern as SMS | — |
| P6 | `WebhookRetryProcessor` webhook-retry.processor.ts | `webhook-retry` (attempts 5) | sets `pending_retry` | — | — | — | **No producer anywhere → dead code** | — |
| P7 | `CampaignProcessor` customer/campaigns/campaign.processor.ts | `campaign-sends` | marks recipients `sent` **without sending anything** (stub) | — | — | No | — | — |
| L1 | `OrderEventListener` lib/events/order.listener.ts | `order.created/completed/status_changed`, `subscription.plan_changed` | socket emit + enqueue `order-events` (created: jobId; completed/status_changed: **no jobId**) | No | Socket emit is local-instance only | inherits request ALS | try/catch, logs | — |
| L2 | `OrderNotificationListener` notification/order-notification.listener.ts:23 | `order.status_changed` | enqueue SMS for online orders | No | ok | — | catch-all | — |
| L3 | `OrderGateway.handleMenuPublished` order.gateway.ts:87 | `menu.published` | socket emit | — | local only | — | — | — |
| S1 | `OrderGateway` `/orders`, `WaitlistGateway` `/waitlist` | client `join:business <id>` | full order objects / full waitlist rows | — | No Redis adapter → cross-instance emits lost | — | — | — |

No event-emitter cycles found: listeners only enqueue or emit to sockets; nothing re-emits on the bus. `EventEmitterModule.forRoot({wildcard:true})` has no `@OnEvent('**')` consumers.

---

## 3. Caching map

**Store reality (C, verified in `node_modules/@nestjs/cache-manager/dist/cache.providers.js`).** `@nestjs/cache-manager@3.1.3` + `cache-manager@7.2.9` read `options.stores` (Keyv). `app.module.ts:99-106` returns `{ store: await redisStore(...) }`, which is ignored, so **every instance gets its own in-process Keyv `Map` even with `REDIS_URL` set.** `max: 5000` (line 109) is ignored as well, so the Map is unbounded and expired keys are only evicted when someone reads them. The `redisStore()` call opens an ioredis connection that nothing uses.

| Key / cache | Where | TTL | Store | Invalidation | Risk |
|---|---|---|---|---|---|
| `http:<originalUrl>` | http-cache.interceptor.ts:53 | per `@HttpCacheTTL` (10–600 s) on 39 GET handlers (all `business/:businessId/*` plus public `/subscription/plans`) | per-instance memory | **none** | Guards run before the interceptor, so a non-member gets 403 before a cache hit: **no cross-tenant leak through the server cache.** Risks are stale-after-write (tables 10 s, reservations 10 s, inventory 30 s, PO list 30 s, team 60 s, menu 60 s, order analytics 300 s), keys multiplied by query string (unbounded memory), and the headers below |
| `Cache-Control: public, max-age=<ttl>, stale-while-revalidate=<ttl/2>` + `X-Cache` | http-cache.interceptor.ts:58-61, 68-74 | — | browsers, shared proxies/CDN, PWA | — | Authenticated tenant data marked `public`, with no `Vary: Cookie`/`private`. The browser keeps serving it for up to 1.5×TTL after a mutation, so the POS shows a stale table/reservation state right after the user changes it. On a shared terminal it survives logout. The frontend Workbox `api-cache` (NetworkFirst, **30 min**, vite.config.ts:113-121) stores it too |
| `tap(async …cacheManager.set…)` | http-cache.interceptor.ts:68 | — | — | — | Fire-and-forget promise. Harmless with the memory store, but it becomes an unhandled rejection the moment a real Redis store is wired in and Redis errors |
| `biz-access:v2:<userId>:<businessId>` | business-access.guard.ts:111,179 | 5 min | memory | **none anywhere** | A removed, deactivated or demoted member keeps their old role for up to 5 min (INF-13) |
| `biz-features:<businessId>` | business-access.guard.ts:201,216 | 5 min | memory | `BusinessService.invalidateFeatureCache` (business.service.ts:834), **local instance only**; the grace cron does not call it | Feature toggles take effect on one instance only; others stay stale ≤5 min |
| `biz-ctx:<userId>:<slug>:v<n>` + version key | business.service.ts:636-700, 779-820 | `CONTEXT_CACHE_TTL_MS` | memory | version bump, local only | same multi-instance staleness |
| `user-businesses:<userId>` | business.service.ts:278-321 | 5 min | memory | del on create/join, local only | stale business switcher |
| `plans:public`, `plans:all` | subscription/plan.service.ts:20-47 | `PLANS_CACHE_TTL` | memory | none found | stale pricing after an admin edit |
| MaintenanceGuard `cachedValue` | maintenance.guard.ts | 30 s | instance field | none | fine; DB error ⇒ fail-open |
| `AccountService.summaryCache` Map | account/account.service.ts:93 | custom | instance Map | — | per-instance, unbounded |
| `CustomerOtpRateLimiter` 3 Maps | lib/auth/customer-otp-rate-limiter.ts:16-18 (TODO line 4) | 1 h / 24 h windows | instance Map | — | per-instance, so N instances = N× OTP/SMS spend allowance; unbounded |
| `phoneOrderTimestamps` | customer-order.service.ts:324, online-order.service.ts:521 | 10 min | instance Map | — | per-instance; never pruned |
| MCP `FixedWindowRateLimiter`, `McpSessionRegistry` | mcp/rate-limiter.ts:49, session-registry.ts:24 | — | instance Map | interval sweep | sessions need sticky routing |
| Stripe/Razorpay `businessClients` | stripe.gateway.ts:31, razorpay.service.ts:37 | — | instance Map | — | rotated credentials stay cached until restart (verify with payments agent) |
| `FORMATTER_CACHE` | lib/common/utils/date.util.ts:50 | ∞ | Map | — | bounded by the number of TZs, fine |
| Throttler counters | `ThrottlerModule.forRoot([...])` app.module.ts:75 | 1 s/10 s/60 s | **memory, no `storage`** | — | INF-04 |
| Better Auth rate limiter | better-auth default (`create-context.mjs:171`) | 10 s | **memory** (no `secondaryStorage`) | — | INF-06 |

---

## 4. Findings

| ID | Sev | C/S | Location | Failure scenario | One-line fix | Suggested test |
|---|---|---|---|---|---|---|
| INF-01 | CRITICAL | C | order/order.gateway.ts:15-47, waitlist/waitlist.gateway.ts:14-48 | The sockets have no handshake auth and `join:business` takes any id with no membership check. Anyone who connects to `/orders` and emits `join:business <id>` gets every `order:created/updated` payload: the full `Order`, including `customerInfo` (phone, **trackingToken**), `deliveryAddress` and pricing. `/waitlist` broadcasts full `WaitlistEntry` rows (name, phone, `trackingToken`). CORS does not stop non-browser clients, and business ids leak in URLs | Authenticate in `handleConnection`/`io.use` (Better Auth `getSession` from the cookie header), check `BusinessUser` membership in `join:business`, and emit DTOs without `customerInfo`/`trackingToken` | e2e: socket.io-client with no cookie → join → expect disconnect/no events; member of A joining B → rejected |
| INF-02 | CRITICAL | C | modules/mail/mail.controller.ts:14,24,39,54,69 (mounted via MailModule) | `POST /api/v1/mail/send|welcome|verify|reset-password|notify` need only *any* session (no role, no business). Any self-signed-up verified user can send arbitrary HTML from the platform's Resend domain to any address, including "password reset" mail pointing at an attacker URL. That is an open phishing relay and will burn domain reputation/DKIM | Delete the controller (the services call MailService directly), or put it behind `@Roles(SUPER_ADMIN)` | e2e: plain user POST /mail/send → 403/404 |
| INF-03 | HIGH | C | app.module.ts:92-111 | The Redis cache store is silently dropped (`store` vs the v3 `stores` API), so every instance caches alone. Invalidations (`biz-features`, `biz-ctx` version, `user-businesses`) hit only the instance that served the mutation; the other instances serve stale feature/role state for ≤5 min. The memory Map is unbounded | `stores: [new KeyvRedis(redisUrl)]` (`@keyv/redis`), keeping memory only as fallback; log which store is active at boot | unit: factory with REDIS_URL returns a Keyv whose `store` is Redis; integration: set on app A, get on app B |
| INF-04 | HIGH | C | app.module.ts:75-91 | No `storage` on ThrottlerModule, so limits are per instance (N instances = N× the limit). `main.ts:71-76` claims setting REDIS_URL fixes this, which is false | `ThrottlerModule.forRootAsync({ storage: new ThrottlerStorageRedisService(redis) })` | integration: 2 app instances, same IP, assert the combined count trips at the limit |
| INF-05 | HIGH | S (topology) | main.ts:104-111; throttler tracker = `req.ip` | With the default `TRUST_PROXY=loopback`, a proxy that is not on loopback (the Coolify/Traefik container, a load balancer, cloudflared in its own container) makes `req.ip` the proxy's IP for every request. Every user then shares one bucket of 15 req/s, 100/10 s, 300/min, and a busy lunch hour produces platform-wide 429s. `resolveClientIp` also returns the proxy IP (not loopback), so OTP per-IP limits and audit IPs are wrong | Set `TRUST_PROXY` to the real hop count/CIDR per environment, and override `CodedThrottlerGuard.getTracker` to use `resolveClientIp` (CF-Connecting-IP) | e2e behind a docker proxy: 2 different X-Forwarded-For clients do not share a bucket |
| INF-06 | HIGH | S | lib/auth/auth.config.ts:44-226 (no `advanced.ipAddress`, no `rateLimit`, no `secondaryStorage`) | Better Auth's own limiter is the only throttle on `/api/auth/*` (the Nest throttler never sees those routes). It reads `x-forwarded-for`. Without `trustedProxies`, a multi-hop XFF (Cloudflare → Traefik) resolves to null, and Better Auth falls back to **one shared per-path bucket for all users** (`rate-limiter/index.mjs:281-287`), so mass sign-in 429s. A single-hop XFF the client controls is spoofable, which allows brute force. Storage is memory, so limits are per instance | `advanced.ipAddress.ipAddressHeaders: ['cf-connecting-ip']` (or `trustedProxies`) and `secondaryStorage` on Redis, for both auth configs | e2e: 2 clients with different CF-Connecting-IP do not share a sign-in limit; check the warning log is absent |
| INF-07 | HIGH | C | loyalty.service.ts:671-735 (update at :700); expense-scheduler.service.ts:50-90; purchase-order.service.ts:403-470 | Every cron runs on every instance with no lock. `expirePoints` runs N times and deducts expired points N times (unconditional `update where {id}` and stale `tx.account.points`), so customers lose points. Expense clones and auto-reorder POs are duplicated (check-then-create race) | Wrap each cron in a Postgres advisory lock (`pg_try_advisory_lock(hash)`) or a Redis lock, or run crons on one designated instance (`CRON_ENABLED`). Make `expirePoints` use `updateMany({where:{id, expired:false}})` and act only if count=1 | unit: call `expirePoints` twice concurrently on the same tx → one deduction |
| INF-08 | HIGH | C | order.service.ts:1097-1126; order.listener.ts:59,89; order-events.processor.ts:66-102; loyalty.service.ts:137-156 | Completing an order awards loyalty through **three** paths: an inline call (1123), the `order.completed` job, and the `order.status_changed` job (`newStatus==='completed'` → `handleOrderCompleted`). The idempotency check is `findFirst` then create, and there is no unique `(orderId,type)` on `loyalty_transactions`, so concurrent runs double/triple-award. `generateDailyAnalytics` also runs twice per completion | Keep one path (the outbox job), add `@@unique([orderId, type])`, catch P2002 | unit: run awardPointsForOrder ×3 in parallel → one earn row |
| INF-09 | HIGH | C | main.ts (no `app.enableShutdownHooks()`) | On SIGTERM (every rolling deploy) Node exits immediately. `onModuleDestroy` never runs (Prisma, MCP, BullMQ workers not closed), in-flight HTTP requests are cut, and active BullMQ jobs go stalled and re-run on another worker, so SMS/email go out twice | `app.enableShutdownHooks()`, plus a stop grace period of at least 30 s in Coolify | e2e: send SIGTERM during a long job; the worker closes gracefully and the job does not run twice |
| INF-10 | HIGH | C | Dockerfile:42-43 | `HEALTHCHECK wget http://localhost:3000/api`, but there is no route at `/api` (AppController is at `/api/v1`, health at `/health`). It returns 404, wget exits non-zero, and the container goes **unhealthy**, so a Coolify rolling deploy may never mark it healthy or may roll it back | Change to `http://localhost:3000/health` (or `/api/v1/ping`) | CI: `docker run` and wait for `healthy` |
| INF-11 | HIGH | C | both gateways; no `IoAdapter`/redis-adapter | With more than one instance, an order created on instance A is emitted only to sockets connected to A, so KDS/POS on B never update. The polling transport also needs sticky sessions or the handshake fails | `@socket.io/redis-adapter` via a custom IoAdapter, plus sticky sessions or `transports:['websocket']` | integration: 2 instances, socket on B gets an event triggered on A |
| INF-12 | HIGH | C | http-cache.interceptor.ts:53-74 | (Known.) Authenticated tenant JSON goes out as `Cache-Control: public` with no `Vary`, so any shared cache, browser or PWA can store it. There is no invalidation, so stale reads follow writes. The key ignores user/role, which is safe today only because none of the 39 decorated handlers vary by caller; a future role-filtered GET would leak across roles | Emit `private, no-store` (or `private, max-age`) on authenticated routes; key on `businessId+role`; invalidate on writes or drop caching for operational lists (tables, reservations, inventory) | unit: cached response has `private`; e2e: PATCH a table, then GET returns fresh data |
| INF-13 | HIGH | C | business-access.guard.ts:111-179 | `biz-access:v2:*` is never deleted (grep shows no consumer outside the guard). A fired staff member keeps POS/refund/permission access for 5 min after removal; a demoted manager keeps manager rights | Delete `biz-access:v2:<userId>:<businessId>` on remove/role/status change (team.service), or shorten the TTL to 30 s, once a shared store exists | e2e: remove member → next request 403 |
| INF-14 | MEDIUM | C | outbox-poller.service.ts:24-56 | There is no claim step: overlapping 5 s ticks (a slow Redis/DB makes a tick longer than 5 s, and `waitForCompletion` is false) and N instances read the same 50 rows. Dedupe relies on the BullMQ jobId while the job is still retained (last 200 completed); after that a re-add creates a new job, so `incrementOrderUsage` double-counts toward plan limits. No attempts/dead letter; non-`order.*` types are marked processed without being handled | `UPDATE … SET processing_at=now() WHERE id IN (SELECT id … FOR UPDATE SKIP LOCKED LIMIT 50) RETURNING *`, add `attempts`/`lastError`, set `waitForCompletion:true`, use `jobId=event.id` | unit: two concurrent polls → each row enqueued once |
| INF-15 | MEDIUM | C | order-events.processor.ts:56-92 | Every handler catches and only logs, so BullMQ's `attempts:3` never fires. A transient DB error loses usage/loyalty/analytics permanently and silently | Rethrow after logging; make the handlers idempotent first (INF-08) | unit: loyalty throws → `process()` rejects |
| INF-16 | MEDIUM | C | dodo-webhook-retry.service.ts:19-74; webhook-retry.processor.ts; admin.service.ts:1509 | The "retry" only flips status to `pending_retry`/`pending`; **no code reprocesses those rows**, and the `webhook-retry` queue has no producer. The admin "Retry" button is a no-op. `take:10` oldest with the in-loop backoff skip lets 10 not-yet-due rows block newer ones. Concurrent duplicate Dodo deliveries both pass the `status!=='processed'` check and process twice | Have the cron reprocess `payload` through `processWebhookEvent`; claim the row with `updateMany({where:{eventId,status:{in:['failed','pending_retry']}}})`; treat `pending` younger than N minutes as in-flight | unit: failed event → cron → subscription state applied |
| INF-17 | MEDIUM | C | maintenance.guard.ts:29-41 | The exemption checks `path.startsWith('/api/admin')`, but admin routes live at `/api/v1/admin/*`. With maintenance on, the super-admin cannot turn it off through the UI (it needs a DB edit). The "super_admin exempt" in the doc comment is not implemented (the guard runs before AuthGuard). `/api/v1/ping` is not exempt either | Match `/api/v1/admin` (or exempt by role after a session lookup) | unit: maintenance=true, GET /api/v1/admin/settings → allowed |
| INF-18 | MEDIUM | C | main.ts:159-163 + agent/agent-chat.service.ts:293 | `compression` treats `text/event-stream` as compressible (regex `^text\/`), and nothing calls `res.flush()`, so the assistant's streamed reply is buffered in zlib and arrives in bursts or at the end | `compression({ filter: (req,res)=> res.getHeader('Content-Type')?.toString().startsWith('text/event-stream') ? false : compression.filter(req,res) })` | e2e: first SSE chunk arrives in under 1 s |
| INF-19 | MEDIUM | C | tenant-extension.ts:10-28,226; prisma.service.ts:57-61 | The tenant layer defaults to **shadow** mode (logs only). It covers 17 of 53 models that have `restaurantId` (Appointment, WaitlistEntry, PurchaseOrder, Delivery, Coupon, StaffCommission, Shift, NotificationLog, BusinessUser… are missing). `findUnique/update/delete/upsert` pass through. Raw SQL (38 call sites, 5 `$queryRawUnsafe`) and all crons/processors/listeners run unscoped. `LoyaltyTransaction` is in `TENANT_MODELS` but **has no `restaurantId` column**, so `TENANT_ISOLATION_ENFORCE=true` would make every scoped loyalty-tx query throw | Remove LoyaltyTransaction, add the missing models, review the SHADOW logs before enforcing; rely on service filters for now | unit: decideScope for each TENANT_MODEL against the DMMF has a `restaurantId` field |
| INF-20 | MEDIUM | C | main.ts (no helmet) | No HSTS, X-Content-Type-Options, frame-ancestors or Referrer-Policy; `X-Powered-By: Express` is exposed | `app.use(helmet())` and `app.disable('x-powered-by')` | e2e: header assertions |
| INF-21 | MEDIUM | C | main.ts:152-153 | The 5 MB JSON/urlencoded parse runs on every `/api/**` before the auth guard and throttler, so unauthenticated clients can push 5 MB bodies in parallel (memory/CPU DoS). Parse errors and 413s come from the Express default handler (HTML, not the JSON envelope; stack traces when NODE_ENV≠production) | Default 100 kB limit; 5 MB only on the upload routes; an Express error middleware that returns the JSON envelope | e2e: 6 MB body → 413 JSON |
| INF-22 | MEDIUM | C | 17 handlers with inline-typed `@Body()` (e.g. menu.controller.ts:620, online-order.controller.ts:109, admin.controller.ts:822, franchise.controller.ts:260,274, customer-order.controller.ts:138); main.ts:173-178 | ValidationPipe skips non-class metatypes, so these bodies are unvalidated (types, sizes, extra keys). `forbidNonWhitelisted` is off, so silently stripped fields hide client bugs | Replace with class DTOs; consider `forbidNonWhitelisted:true` in staging | unit per DTO |
| INF-23 | MEDIUM | C | prisma.service.ts:21-23,36-39 | `connection_limit=20` is hard-coded per instance (and appended even when the URL already sets one). 5 instances = 100 connections, which is Postgres' default max, before migrations, admin tools and a pooler are counted. The cron loops are sequential (OK); the request-path `Promise.all` fan-outs (45 sites) multiply per request | Make it env-driven (`DB_POOL_SIZE`), put PgBouncer in front, size `instances × pool < max_connections` | load test p95 with N instances |
| INF-24 | MEDIUM | C | all `@Cron`s (no `timeZone`) | Server TZ = UTC. Four jobs start together at 03:00 UTC (= **08:30 IST**, opening time for the INR-default customer base), and the forecast run walks every business sequentially. The monthly tier evaluation runs at 05:30 IST. `generateDailyAnalytics(new Date())` buckets "today" in UTC. If TZ is ever set to a DST zone, the 02:00 loyalty job is skipped or doubled on transition days | Pin `TZ=UTC` in the Dockerfile explicitly, stagger the jobs (03:00/03:15/03:30/03:45), move heavy jobs to ~21:30 UTC (03:00 IST) or run them per business in local time | unit: cron metadata expressions differ |
| INF-25 | MEDIUM | C | modules/health/health.controller.ts:22-35 | `/health` checks only DB, heap (<300 MB, likely to flap under load) and disk. It does not check Redis/BullMQ, so a Redis outage shows "healthy" while queues hang. There is no liveness/readiness split. (S) While Redis is down, BullMQ `Queue.add` waits on the offline queue, so `EmailQueueService.send` calls block their requests and outbox ticks pile up | Add a Redis ping indicator and a `/health/live` vs `/health/ready` split; give BullMQ connections `enableOfflineQueue:false` on producers | e2e: stop Redis → /health/ready 503 |
| INF-26 | MEDIUM | C | all-exceptions.filter.ts:45-58; email.processor.ts:23; sms.processor.ts:28; waitlist.service.ts:46; auth.config.ts:77,96,132 | No request-id or correlation id, no metrics (Prometheus/OTel), and production 500 logs drop the stack (debugging blind). PII in logs: email recipients, phone numbers, waitlist customer names | Add an `x-request-id` middleware with pino/nestjs-pino carrying the id; log stacks to the aggregator; mask emails/phones | unit: response carries x-request-id |
| INF-27 | LOW | C | customer-otp-rate-limiter.ts:4-18; customer-order.service.ts:324; online-order.service.ts:521; mcp/session-registry.ts:24 | In-memory limiters and sessions per instance: OTP/SMS spend caps ×N, phone cooldown bypassed across instances, MCP sessions break without sticky routing | Move to Redis (the TODO already says so) | — |
| INF-28 | LOW | C | order.gateway.ts:19, waitlist.gateway.ts:18 | The WebSocket CORS list hard-codes `http://localhost:4173` in production | Read it from env only | — |
| INF-29 | LOW | C | auth.config.ts:105 | The `openAPI()` plugin publishes the full auth API reference at `/api/auth/reference` in production | Enable only when NODE_ENV≠production | — |
| INF-30 | LOW | S | auth.config.ts:201-207; main.ts:153 | Session cookie is `SameSite=Lax`. Nest routes have no Origin/CSRF check and accept `application/x-www-form-urlencoded`, so any same-site origin (sibling subdomains when `COOKIE_DOMAIN` enables cross-subdomain cookies) can POST state changes | Reject state-changing requests whose `Origin` is not in `frontendOrigins()`; drop the urlencoded parser on `/api` | e2e: POST with a foreign Origin → 403 |
| INF-31 | LOW | C | tenant.middleware.ts:13 | The regex runs over the full `originalUrl` including the query string, so `/api/v1/account/x?next=/business/<otherId>` seeds a tenant scope on an unscoped route. It only logs in shadow mode; in enforce mode it would inject a foreign `restaurantId` filter | Match against `req.path` only | unit: query-string path → undefined |
| INF-32 | LOW | C | sms.processor.ts:30-45, push.processor.ts | Provider `success:false` is recorded as failed with no retry; a DB error after a successful send triggers a BullMQ retry, so the SMS is re-sent | Throw on `!success`; wrap the log update in its own catch | unit |
| INF-33 | LOW | C | customer/campaigns/campaign.processor.ts:54-72 | The campaign "send" marks recipients `sent` without dispatching anything (stub), so marketing is told the messages went out | Wire it to NotificationService, or block the endpoint at launch | — |
| INF-34 | LOW | C | expense-scheduler.service.ts:15; loyalty.service.ts:679,746; purchase-order.service.ts:407 | Crons do unbounded `findMany` with includes, so memory spikes as data grows | Cursor pagination in batches of 500 | — |
| INF-35 | LOW | C | subscription.service.ts:497-520 | The grace-expiry cron rewrites `enabledFeatures` without busting `biz-features`/`biz-ctx`, so up to 5 min of stale access | Call `invalidateBusinessCaches` | — |
| INF-36 | LOW | S | all-exceptions.filter.ts:211-213 | The filter always calls `switchToHttp().getResponse().status()`. An exception escaping a WS handler would throw inside the filter | Branch on `host.getType()` | — |
| INF-37 | INFO | C | CLAUDE.md vs app.module.ts:75-91 / vite.config.ts:118 | The docs say throttling is 3/1 s, 20/10 s, 100/60 s; the code has **15/100/300**. The docs say the PWA API cache is 5 min; it is **30 min** | Update the docs | — |

Verified OK: raw body capture covers `/webhook/dodo|razorpay|stripe` and their `/:businessId` variants (prefix mounts, and all three controllers read `req.rawBody`). The webhook controllers carry `@SkipThrottle`. Guard order is correct (AuthGuard before BusinessAccessGuard). `BusinessAccessGuard` fails closed on a missing user unless the route is public. The production error filter hides 5xx details and Prisma messages. `clampPagination` caps at 100. Cookie `Secure` derives from the https base URL. Customer-auth enforces Origin on mutating requests. The CORS allowlist is explicit (no reflection).

### Severity counts
CRITICAL 2 · HIGH 11 · MEDIUM 13 · LOW 10 · INFO 1 (37 total)

---

## 5. Pre-launch infra checklist

**Blockers (fix before going live)**
- [ ] INF-01 authenticate sockets and check membership on `join:business`; strip `customerInfo`/`trackingToken` from broadcasts.
- [ ] INF-02 remove or lock down `/api/v1/mail/*`.
- [ ] INF-10 Dockerfile HEALTHCHECK → `/health`.
- [ ] INF-09 `app.enableShutdownHooks()` and a ≥30 s stop grace period in Coolify.
- [ ] If running more than 1 instance: INF-03 (Redis cache `stores`), INF-04 (Redis throttler storage), INF-11 (Socket.IO redis adapter + sticky sessions), INF-07 (cron leader/lock). **Otherwise launch with exactly one app instance** and say so in the runbook.

**Env vars**
- [ ] `TRUST_PROXY` set to the real topology (hop count or proxy CIDR; `loopback` only if cloudflared runs in the same netns). Verify by logging `req.ip` against `CF-Connecting-IP` on one request.
- [ ] Better Auth `advanced.ipAddress.ipAddressHeaders=['cf-connecting-ip']` (code change, INF-06).
- [ ] `REDIS_URL` (BullMQ otherwise falls back to `localhost:6379`), `FIELD_ENCRYPTION_KEY`, `BLIND_INDEX_KEY`, `DODO_WEBHOOK_SECRET`, `RESEND_API_KEY`, Stripe/Razorpay secrets.
- [ ] `FRONTEND_URL` with the public origin **first** (used for links), no localhost in prod; `AUTH_BASE_URL`/`CUSTOMER_AUTH_BASE_URL` https (drives `Secure` cookies); `COOKIE_DOMAIN` only if cross-subdomain cookies are needed.
- [ ] `NODE_ENV=production` (enables Better Auth rate limiting and quiet logs).
- [ ] `TZ=UTC` pinned explicitly; `TENANT_ISOLATION_ENFORCE` left `false` until INF-19 is fixed (enforce breaks loyalty).
- [ ] `DATABASE_URL` without its own `connection_limit` (or make the pool env-driven); confirm `instances × 20 + headroom < max_connections`, or use PgBouncer.

**Redis**
- [ ] Managed Redis with `maxmemory-policy noeviction` (BullMQ requirement), persistence on, and an alert on connection loss.
- [ ] Decide fail-open vs fail-closed: today cache and throttler are memory (unaffected), but BullMQ producers block while Redis is down (INF-25).

**Proxy / edge**
- [ ] Cloudflare: no Cache Rules that cache `/api/*` (responses say `public`, INF-12); WebSockets enabled; body limit in line with 5 MB.
- [ ] Traefik/Coolify: sticky sessions for `/socket.io` (and MCP) if more than 1 instance; idle timeout above SSE/agent stream length; compression off for SSE, or fix INF-18.

**Crons**
- [ ] One cron runner (env flag or lock) before scaling; check that the 03:00 UTC cluster (= 08:30 IST) is acceptable or stagger it.
- [ ] Before launch, decide what happens to `webhook_events` in `failed`/`pending_retry` (today nothing reprocesses them, INF-16), and alert on `exhaustedCount > 0`.

**Monitoring**
- [ ] Uptime monitor on `/health`, plus a Redis check (INF-25).
- [ ] Log aggregation with request ids (INF-26); alert on `SHADOW cross-tenant` and `BLOCKED cross-tenant` log lines, `Failed to process outbox event`, `exhausted all 5 retries`, `Rate limiting could not determine a client IP` (Better Auth) and `Client IP resolved to loopback` (ClientIp).
- [ ] Bull Board (admin-only) or queue-depth metrics for `order-events`, `email`, `sms`, `push`, `campaign-sends`; alert on failed > 0 or waiting > 1000.
- [ ] Postgres: connection count and slow-query alerts around 01:00–05:00 UTC cron windows.
