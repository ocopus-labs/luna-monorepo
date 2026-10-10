# API load benchmark — 2026-10-10

**Question:** how many users can the platform handle?
**Code under test:** `origin/dev` @ `2234a2e` (production build, `NODE_ENV=production`).
**How to rerun:** `apps/api/test/load/README.md`.
**Follow-up:** throughput tuning toward 1,000 req/s (profile, fixes, before/after, Bun A/B, sizing): `docs/benchmarks/2026-10-10-throughput-tuning.md`.

## Answer

| Deployment | Comfortable (p95 < 100 ms, errors < 0.5 %) | Still usable (p95 < 500 ms) | Breaks at |
|---|---|---|---|
| **1 API instance (≈1 core)** | **~1,500 concurrent users** (≈190 restaurants in their peak hour) | ~2,000 users | ~2,500 users: p95 0.9 s; 3,000: p95 2.8 s, throughput flat |
| **4 API instances on 4 cores** | **~2,500–3,000 concurrent users** (≈350 restaurants at peak) | ~3,500 users | ~4,000 users: p95 0.6 s; 5,000: p95 2.2 s |

- **Raw throughput ceiling:** ~250 req/s clean and ~277 req/s max for one instance; ~490 req/s for four. That is about 1.8× one instance, not 4×, because the database connection pool becomes the limit (see §4).
- **What a "user" is:** one person-device doing real work in a lunch rush, with real think times. Each restaurant has 8: 2 POS tills, 1 kitchen display, 1 manager dashboard and 4 guests ordering by QR. One user averages ~0.087 req/s, so 1,000 users ≈ 87 req/s.
- **Restaurants versus peak:** restaurants don't all peak at the same moment, so the number of restaurants you can host is a multiple of the "at peak" figures. The concurrent-peak number is the one to size against.
- **Realtime:** fan-out latency is excellent. A new order reaches every kitchen/POS screen of its business in **~5 ms p95**, and 1,000 open sockets cost nothing noticeable. **However, bug #1 caps the whole platform at ~15 screen subscriptions per second.** Until that is fixed, it is the real realtime ceiling.

## 1. Setup

- **Machine:** Ryzen 5 5600 (6 cores / 12 threads), 32 GB RAM, Windows 11.
  - Postgres 18 is native on the same box and was **not** core-limited. Redis 7 runs in Docker. The k6 load generator also runs on the same box.
  - A dedicated Linux server with a separate database will do somewhat better than these numbers, so treat them as conservative.
- **Isolation:** a throwaway `pos_bench` database and Redis DB index 5. Mail went to a blackhole; Dodo, Cloudinary and AI keys were blanked. Your dev database and servers were untouched.
- **Data:** 650 synthetic restaurants, each with an owner, a 12-item menu, 20 tables and QR ordering on. ~100k orders were created during the runs.
  - The database is young: order tables are small compared with a production database after months of trading. Expect list and stats endpoints to get slower as tables grow; re-run against a production-sized copy before launch.
- **Per-IP throttles behave as in the field:** all staff of one restaurant share one client IP (one NAT), and each guest has their own. k6 sends `X-Forwarded-For` with `TRUST_PROXY=1`.
- **Scenarios:**
  - `capacity.js`: ramp 1 min, hold 2 min per level.
  - `throughput.js`: fixed request rate, 45–60 s per level.
  - `sockets.js`: up to 1,000 screens while 10 orders/s are placed.

## 2. Results — one instance (port 3100)

| Users | req/s | Errors¹ | p50 | p95 | p99 | Staff p95 | Guest p95 | API CPU avg/peak (% of 1 core) | PG CPU avg/peak |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 80 | 6.7 | 0 % | 7 ms | 17 ms | 25 ms | 17 | 19 | 4 / 18 | – |
| 160 | 13.9 | 0.25 % | 8 | 17 | 22 | 16 | 18 | 9 / 23 | 10 / 103 |
| 320 | 27.2 | 0.11 % | 8 | 17 | 22 | 17 | 18 | 15 / 30 | 14 / 124 |
| 640 | 53.8 | 0.17 % | 9 | 18 | 24 | 18 | 18 | 28 / 48 | 20 / 121 |
| 1,000 | 86.1 | 0.13 % | 9 | 20 | 29 | 21 | 19 | 44 / 68 | 30 / 73 |
| 1,500 | 129.4 | 0.14 % | 11 | 36 | 66 | 38 | 24 | 63 / 97 | 41 / 119 |
| 2,000 | 173.9 | 0.12 % | 16 | 109 | 177 | 120 | 43 | 85 / 113 | 55 / 223 |
| 2,500 | 212.5 | 0.30 % | 73 | **873** | 1,335 | 890 | 603 | 99 / 120 | 66 / 164 |
| 3,000 | 230.3 | 0.38 % | 785 | **2,828** | 5,296 | 2,796 | 3,627 | 102 / 136 | 68 / 141 |

¹ Every failure in every run is a cash payment that was still rate-limited after one retry (bug #4), apart from a handful of `POST orders` errors under overload.

- **What saturates first: the API's single Node.js thread.** Node runs one JavaScript thread per process, so one instance can never use more than about one core, however many cores the server has. At 2,000 users that thread is ~90 % busy, and past it requests queue. Postgres stays light (host CPU 21–24 %).
- **Throughput ceiling, one instance:** 150 req/s gives p95 17 ms; 250 req/s gives p95 35 ms; at 350 req/s it achieves only 277 req/s, with p95 9.1 s and 1,962 dropped requests.
- **Authenticated routes degrade first.** At 2,000 users the public QR routes are still at p95 15–30 ms, while every staff route is at 115–160 ms. Each staff request pays for a Better Auth session lookup in Postgres plus the guard chain (§4).
- **Memory:** ~0.8–1.0 GB RSS per instance, rising to ~1.3 GB under load. Size containers at 1.5 GB or more.

Per-endpoint p95 at 1,000 users, then at 2,000 users:

| Endpoint | 1,000 users | 2,000 users |
|---|---:|---:|
| POST public/order/place | 36 ms | 106 ms |
| POST orders | 30 | 150 |
| POST payments (cash) | 24 | 117 |
| PATCH orders/:id/status | 20 | 116 |
| GET home (dashboard) | 17 | 160 |
| GET business context | 12 | 153 |
| GET orders list | 15 | 117 |
| GET orders/stats | 15 | 131 |
| GET orders/active (KDS) | 13 | 77 |
| GET menu (POS) | 10 | 15 |
| GET public/order/menu | 6 | 15 |

## 3. Results — 4 cores (4 instances on ports 3101–3104, pinned to logical CPUs 0/2/4/6, one per physical core)

| Users | req/s | Errors | p50 | p95 | p99 | Staff p95 | Guest p95 | API CPU avg/peak (sum, max 400) | PG CPU avg/peak |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 2,000 | 191 | 0.16 % | 12 ms | 30 ms | 52 ms | 29 | 34 | 135 / 204 | 148 / 455 |
| 3,000 | 287 | 0.40 % | 19 | 196 | 362 | 217 | 61 | 157 / 298 | 166 / 607 |
| 4,000 | 365 | 0.79 % | 54 | **607** | 988 | 632 | 324 | 204 / 372 | 183 / 745 |
| 5,000 | 412 | 0.95 % | 420 | **2,182** | 4,064 | 2,178 | 2,276 | 191 / 374 | 155 / 349 |

Throughput ceiling with 4 cores:

| Target | Achieved | p95 | Dropped requests |
|---:|---:|---:|---:|
| 500 req/s | 494 req/s | 1.6 s | 240 |
| 800 req/s | 489 req/s | 14.4 s | 11,226 |
| 1,100 req/s | 481 req/s | 20.3 s | 23,868 |

- **Four cores buys ~1.8× capacity, not 4×.** Mid-run, Postgres showed all ~80 pooled connections checked out, with ~19 `idle in transaction` waiting on the client. So:
  - Requests wait for a database connection, not for CPU. API CPU *drops* while latency climbs.
  - Order creation holds its transaction open across several round-trips. When the event loop is busy, each connection is held longer, which starves the 20-connection pool of every instance.
- **Postgres becomes significant at this scale.** It used up to 6–7 cores at peak. Budget a database with about as many cores as the API tier.
- **Hard connection limit:** 4 instances × 20 pool connections = 80, and Postgres's default `max_connections` is 100. A fifth instance (or a deploy that briefly runs old and new side by side) will exhaust connections unless you add PgBouncer or raise the limit.

## 4. Scaling recommendations (in order of payoff)

1. **Fix bug #1 (WebSocket throttle) before anything else.** Realtime is part of the product, and it currently cannot onboard more than ~15 screens/s across all customers.
2. **Cache the auth session.**
   - Enable Better Auth `session.cookieCache` (e.g. `maxAge: 300`), or add Redis `secondaryStorage`.
   - This takes a Postgres round-trip off every staff request. Staff routes are the ones that degrade first (§2).
3. **Run several processes per box.** Use node `cluster`, or several replicas behind Traefik/Coolify; the app already supports it with Redis throttles, the Socket.IO Redis adapter and cron locks. One process per core, about 1.5 GB RAM each.
4. **Add PgBouncer (transaction mode) and size the pools on purpose.**
   - Keep `instances × max` below `max_connections`.
   - Shorten the order-creation transaction: compute pricing and enrich data before `BEGIN`, and emit events after `COMMIT`.
5. **Re-benchmark on production-like infrastructure:** Linux VM, separate managed Postgres, a production-sized `orders` table, k6 on a different machine.

## 5. Bugs found

Severity reflects production impact. Each has evidence from this run.

### #1 — CRITICAL: every WebSocket message on the platform shares one rate-limit bucket

- **Where:**
  - The global `APP_GUARD` `CodedThrottlerGuard` (`apps/api/src/lib/common/guards/coded-throttler.guard.ts`) also runs on Socket.IO messages.
  - In a ws context, `getRequestResponse()` hands it the socket instead of an HTTP request. `getTracker()` finds no IP, so the key falls back to the literal `'unknown'`.
  - Result: **every socket message from every business shares one bucket** of 15/s, 100/10 s and 300/60 s.
- **Symptom:**
  - Over the limit, `join:business` throws an `HttpException`. Nest's WS filter reports it to the client as `exception: Internal server error`.
  - Because `HttpException` is an `IntrinsicException`, it is **not logged at all**. There is no server-side trace.
- **Evidence:**
  - Joining 200 screens over 10 s: 90 joined and 192 got the exception.
  - Joining 200 screens over 80 s: 100 % joined.
  - Joining 1,000 screens over 30 s: only 31 joined.
  - Instrumenting `handleJoinBusiness` showed the handler was never entered; the guard rejected the message first.
- **Impact:**
  - After any deploy, restart or network blip, all KDS and POS screens reconnect together. Only ~15/s (300/min) platform-wide get their live order feed back.
  - The rest silently show no new orders until they reconnect.
  - It also scales with customer count. With 500 restaurants × 3 screens, a full reconnect takes over 5 minutes at best, and clients retrying make it worse.
- **Fix:**
  - In `CodedThrottlerGuard`, return `true` when `context.getType() !== 'http'`; or give sockets their own tracker keyed on `client.handshake.address` / resolved IP, with a WS-appropriate limit.
  - Throw `WsException` from WS paths so clients get a real code.

### #2 — HIGH: no order-events job is ever queued; order-usage tracking has been dead since July

- **Where:**
  - `apps/api/src/lib/events/order.listener.ts:77` uses `jobId: \`order.created:${orderId}\``.
  - `apps/api/src/lib/queues/outbox-poller.service.ts:59` uses `jobId: \`${event.type}:${orderId}\``.
  - BullMQ 6 (`bullmq@6.3.11`) rejects custom ids containing `:` with `Error: Custom Id cannot contain :`.
- **Impact:**
  - The `order-events` processor never runs, so **`incrementOrderUsage` never happens**. Plan order-usage metering and any limit or billing built on it are silently wrong.
  - The outbox poller never marks a failed event as processed. It re-selects the **same oldest 50** every 5 s, forever.
  - Any non-order outbox event queued behind them is **head-of-line blocked**.
  - The table grows without bound, and the poller burns a `FOR UPDATE` transaction plus 50 failing Redis calls every 5 s.
- **Evidence:**
  - Bench run: 14,593 enqueue failures and 26,320 poller failures.
  - **Your dev database** (`pos`, read-only query): 4,825 `order.created` outbox events unprocessed since **2026-07-14**, with only 5 ever processed.
- **Fix:**
  - Use a `-` or `_` separator (e.g. `order.created-<id>`).
  - Give the poller an attempt counter and dead-letter state so a poison event can't block the queue.
  - Then backfill: replay the stuck events and recompute order usage. **Check production for the same backlog.**

### #3 — HIGH: the migration history cannot build a fresh database

- `prisma migrate deploy` on an empty Postgres fails at `20261006120000_one_delivery_per_order` with `relation "deliveries" does not exist`. No migration ever creates `deliveries`; the table was created outside the history (likely `db push`). `20261006130000_delivery_location` also alters it.
- **Impact:** new environments (staging, a new region, disaster recovery from scratch) cannot be built from migrations. The bench DB had to be built with `prisma db push`. Other tables may have the same gap once this one is fixed.
- **Fix:**
  - Add a migration (ordered before `20261006120000`) that creates `deliveries` exactly as production has it.
  - Add a CI job that runs `prisma migrate deploy` on an empty Postgres and then `prisma migrate diff --from-migrations … --to-schema-datamodel …` to prove they agree.

### #4 — MEDIUM: the cash-payment throttle breaks multi-till restaurants

- **Where:** `POST /business/:id/payments` allows **1 per 2 s and 5 per 10 s per IP**. All tills of one restaurant usually share one public IP (NAT).
- **Evidence:** with only 2 tills per restaurant at normal pace, payments that are still 429 **after one retry**:

  | Load | Failed payments |
  |---|---|
  | 640 users | 2 % |
  | 2,000 users | 1.5 % |
  | 3,000 users, 4 cores | 5 % |
  | 4,000 users, 4 cores | 10 % |

  The rate rises with load because slower responses bunch requests together. A busy QSR with 4 tills would fail far more often.
- **Fix:** key the payment throttle on business + user (or session), not IP alone; or raise it to something like 3/2 s and 30/10 s. Idempotency keys already protect against double charging.

### #5 — MEDIUM: cash payments are silently left out of the cash drawer when no drawer session is open

- `CashDrawerService` logs `No open cash drawer session …, skipping transaction record` (14,039 times in this run) and the payment still succeeds.
- If staff forget to open the drawer, that day's cash is missing from drawer reconciliation, with no signal in the UI.
- **Fix:** if this is intended, surface it (a warning in the payment response or POS UI); if not, require an open session or auto-open one.

### #6 — MEDIUM (performance): a Postgres session lookup on every authenticated request

- There is no `session.cookieCache` and no `secondaryStorage` in the Better Auth config, so the global `AuthGuard` hits Postgres (session + user) on every request, and on Socket.IO handshakes.
- This is why staff routes degrade 3–10× more than public routes near saturation. See recommendation 2.

### #7 — MEDIUM (scaling): the connection pool caps horizontal scaling

- The pool is a hard-coded `max: 20` per instance (`prisma.service.ts`), with no PgBouncer and Postgres `max_connections=100`.
- Long-held transactions (`idle in transaction` under load) starve the pool. See §3 and recommendation 4.
- Make the pool size an env var.

### #8 — MEDIUM (security, deployment): `TRUST_PROXY` defaults to `1` in production

- Express then trusts the rightmost `X-Forwarded-For` hop. That is correct behind exactly one proxy (Traefik/Coolify).
- If the API port is ever reachable directly, any client can forge its IP and bypass **every** per-IP limit: login, OTP, QR anti-abuse and payments. This benchmark relied on exactly that.
- Make sure the container port is not publicly exposed, or prefer `TRUST_CF_CONNECTING_IP` behind Cloudflare.

### #9 — LOW: money fields have inconsistent types across the API contract

- `POST /orders` returns `order.balanceDue` and `order.pricing.total` as **strings** (`"626.85"`, Prisma Decimal).
- `POST /payments` requires `amount` as a **number** and returns 400 (`amount must be a number…`) if a client passes the value through.
- The new web app needs `Number()` at every boundary. Better to serialise money consistently, documented in OpenAPI.

### #10 — LOW: misleading startup warning

`[ClientIp] Client IP resolved to loopback … IP-scoped rate limits will be skipped. Set TRUST_PROXY` is logged at boot even when `TRUST_PROXY=1` is set and the limits do apply. It will send someone chasing a non-problem.

### #11 — LOW: deprecated syntax that will break on the next major upgrade

- Five routes use legacy `path-to-regexp` wildcards that are auto-converted at boot: `webhook/stripe/(.*)`, `webhook/razorpay/(.*)`, `health/(.*)`, `api/auth/(.*)`, `api/customer-auth/(.*)`, and `/api/v1/*`. Rewrite them as `{*path}`.
- `AuthModule` uses `disableBodyParser`, which is deprecated in favour of `bodyParser.json.enabled` / `bodyParser.urlencoded.enabled`.

### #12 — LOW: log volume under realtime load

Every socket connect, disconnect and room join logs at `LOG` level (`Client connected …`, `joined business room …`). With thousands of screens and reconnect storms, that is a lot of log I/O on the hot event loop. Drop it to `debug`.

### #13 — INFO: retired endpoint

`GET /business/:id/analytics/dashboard` now returns **410 `ENDPOINT_REMOVED`**. The benchmark brief (and possibly older clients or docs) still referenced it. Confirm nothing in production still calls it.

### Not bugs (expected in the bench environment)

- `MailService` / `AuthConfig` email send failures: mail was deliberately black-holed.
- Twilio, Firebase, WhatsApp, Stripe, Razorpay, Dodo and Cloudinary "not configured" warnings.
- `SMS_PROVIDER_NOT_CONFIGURED`. This **is** a real production configuration item: customer phone OTP is disabled until an SMS provider is set.
