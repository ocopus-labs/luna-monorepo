# API throughput tuning — 2026-10-10

**Goal:** 1,000 req/s. **Starting point:** `docs/benchmarks/2026-10-10-api-load-benchmark.md` (one process saturates at ~277 req/s, four processes at ~490 req/s).
**Branch:** `perf/api-throughput` (on `origin/dev` @ `5e780e3`). **How to rerun:** `apps/api/test/load/README.md`.

## Answer

| | Before | After |
|---|---:|---:|
| 1 process: highest rate with p95 < 100 ms | ~225 req/s (p95 78 ms) | **~275 req/s** (p95 34 ms) |
| 1 process: highest rate it keeps up with | ~240 req/s (then collapses: 300 → 256 achieved, p95 6.5 s) | **300 req/s** (p95 144 ms, nothing dropped) |
| API CPU per request (1 process, 200 req/s, unsaturated) | 4.5 ms | **3.3 ms** (−27 %) |
| Postgres queries per request (throughput mix) | 10.0 | **6.9** |
| 4 processes: ceiling | ~500 req/s (p95 0.28 s at 500) | ~600 req/s (p95 67 ms at 500) |
| 6 processes (pool 13 each): ceiling | n/a (6 × 20 connections > `max_connections`) | **~800 req/s**, 0 errors (p95 85 ms at 600, 186 ms at 700, 0.8 s at 800) |

- **1,000 req/s is not reachable on this machine**, and the API code is no longer what stops it. From 700 req/s up, the whole box is at 99–100 % CPU: six API processes ~410 %, Postgres ~320–370 %, k6 ~90 %, plus whatever else is running (another agent's `tsserver` used a full core throughout). The ceiling is ~800–820 req/s with the machine saturated.
- On real hardware 1,000 req/s needs roughly **6 API cores + 4–6 Postgres cores** (sizing in §6).
- The pool lock-up under the bursty **capacity** model (think times, QR guests, home dashboards) was followed up on 2026-10-17 (§5.1). It is CPU saturation of the shared box amplified by interactive transactions holding connections across event-loop delays, not a leak. 3,000 users passes again on both builds.

All numbers come from a shared 6-core/12-thread Windows box, with Postgres 18, Redis (Docker) and k6 on the same machine and other agents building and testing. Compare rows that ran back to back. Single runs vary by ±20 %.

## 1. Where the 3.6 ms went (baseline profile)

How it was measured: a V8 CPU profile (inspector session, 200 µs sampling) of one process at 250 req/s on the `throughput.js` mix (7,676 requests). A preload also counted pg queries per route (by patching `pg.Client.prototype.query`) and Redis commands (by patching `ioredis` `sendCommand`).
- Native and Node-core frames are attributed to the nearest library frame on the stack.
- The profiler and counters add ~25 % overhead, so read the table as shares, scaled to the 3.6 ms measured without them.
- The scripts are not committed (they were scratch). Run the same thing with `node --cpu-prof` or an `inspector.Session`.

| Bucket | Share of main-thread CPU | ≈ ms of the 3.6 ms |
|---|---:|---:|
| Prisma client + query compiler (wasm) + result mapping | 32 % | 1.17 |
| `pg` driver (protocol, parsing, socket writes) | 15 % | 0.55 |
| Better Auth (`getSession` plumbing, cookie parsing, `better-call`) | 9 % | 0.34 |
| Express + middleware (router, body-parser ×2, cors, cookie-parser, res.json) | 9 % | 0.33 |
| GC | 6 % | 0.22 |
| Node core, unattributed (http parser, timers, microtasks) | 6 % | 0.20 |
| Nest core (guards/interceptors/rxjs/reflect-metadata) | 3 % | 0.11 |
| App code (services, tenant context) | 3.5 % | 0.12 |
| ioredis (throttler EVALs) + cache-manager/keyv + node-redis | 5 % | 0.17 |
| class-validator / class-transformer | 2.4 % | 0.09 |
| compression (gzip > 1 KB) | 2.3 % | 0.08 |

- **The database client is half the CPU.** Each Prisma query costs ~0.15–0.2 ms of JS on top of Postgres's own time, so **the number of queries per request is the main lever.**
- **Queries per request: 10.0.** Four of them were the staff session: `session` and `users`, **twice**.
  - The global `AuthGuard` ran twice per request (fix 1). The second copy came from `nestjs-better-auth` itself, because `disableGlobalAuthGuard` was passed in the wrong place.
- **POST orders: 25–27 queries.** In the transaction alone: BEGIN, restaurant timezone, the day-counter upsert, order insert, SAVEPOINT + rollup marker + RELEASE, order items, audit, outbox, the stock reconcile read, COMMIT. At 15 % of the mix, POST orders issues almost half of all queries.
- **Redis:** 3 `EVAL` per request (one per named throttler), plus cache-manager GETs on a second client.
- Smaller items:
  - `isValidTimeZone` built an `Intl.DateTimeFormat` on every call (1 % of CPU, fix 3).
  - `express res.json` cost 0.29 ms/req, because `GET orders/active` returned 73 full order rows (171 KB) per call. The bench never completes orders (§4).
  - Every order also logged a `SalesRollup` warning, because the bench DB lacked the new `sales_daily_events` table (§4).

## 2. Changes and measured gain

Each change is its own commit on `perf/api-throughput`.

| # | Commit | What | Measured |
|---|---|---|---|
| 1 | `fix(api): stop registering Better Auth's AuthGuard twice` | Move `disableGlobalAuthGuard` to the `forRootAsync` options (identical to `fix/ws-throttle` 33c5d53; a spec asserts the module adds no `APP_GUARD`) | −2 queries on every staff request. In an interleaved run: 250 req/s p95 2.9 s → 130 ms; ceiling ~235 → ~285 req/s; CPU per request at 300 req/s 5.8 → 4.0 ms (the baseline was overloaded there, so part of that is queueing) |
| 2 | `perf(api): cache staff session lookups in-process, invalidated on writes` | `auth.api.getSession` wrapped by a 15 s in-process cache keyed on the session cookie. Prisma extension invalidates on any `Session`/`User` write; Redis pub/sub relays to other instances | −2 more queries per staff request on a hit. On top of #1: ceiling ~285 → ~305 req/s; CPU per request at 300 req/s 4.0 → 3.5 ms |
| 3 | `perf(api): memoise isValidTimeZone` | Bounded memo | ~0.05 ms/req |
| 4 | `perf(api): make the pg pool size configurable (DATABASE_POOL_MAX)` | Default stays 20 | Lets 6 processes fit under `max_connections=100` (6 × 13). With 6 × 20 the box gets `sorry, too many clients already` and **8 % errors** (measured) |
| 5 | `perf(api): one fewer round-trip inside the POS order transaction` | The order transaction takes the timezone read with the outlet before `BEGIN` | −1 query and −1 in-transaction round-trip per POS order. Tests cover the IST-midnight boundary |
| 6 | `fix(api): keep idle HTTP connections longer than the proxy does` | `keepAliveTimeout` 5 s → 95 s (`HTTP_KEEP_ALIVE_TIMEOUT_MS`) | Avoids the Traefik/ALB 502 race. Capacity run: 11,059 → ~1,300 sockets in TIME_WAIT. No latency change there, because §5 dominates |

**Total, single process, back to back, same data (final table):**

| Rate | Before: rps / p50 / p95 / p99 | After: rps / p50 / p95 / p99 | API CPU before → after | PG CPU before → after |
|---:|---|---|---|---|
| 150 | 150 / 8 / 26 / 45 ms | 150 / 6 / 26 / 83 ms | 71 % → 63 % | 68 % → 51 % |
| 200 | 200 / 11 / 63 / 134 ms | 200 / 6 / 23 / 39 ms | 90 % → 66 % | 69 % → 50 % |
| 225 / 275 | 225 / 16 / 78 / 144 ms | 275 / 7 / 34 / 68 ms | 96 % / 82 % | 84 % / 88 % |
| 250 | **237** / 1.2 s / 3.2 s / 4.2 s, 322 dropped | 250 / 8 / 49 / 116 ms | 112 % → 84 % | 93 % → 74 % |
| 300 | **256** / 2.7 s / 6.5 s / 8.3 s, 986 dropped | 300 / 12 / 144 / 301 ms | 119 % → 93 % | 81 % → 84 % |

- Errors were 0 % in every row.
- "API CPU" is the process's total CPU, including GC and libuv threads. 100 % = one logical CPU.
- Per-request query counts after the changes, with the session cache warm:

| Route | Queries per request |
|---|---:|
| GET menu | 1 |
| GET orders/active | 3 |
| GET orders | 4 |
| POST orders/quote | 3 |
| GET orders/stats | 4 |
| GET public menu | 2 |
| GET home | 18 |
| POST orders | 22 |

**Multi-process** (`throughput.js`, all processes on this box):

| Setup | Rate | Achieved | p95 | Errors | API / PG / k6 CPU | Machine |
|---|---:|---:|---:|---:|---|---:|
| before, 4 × pool 20 | 500 | 500 | 283 ms | 0 | 369 / 187 / 55 % | 92 % |
| before, 4 × pool 20 | 600 | 502 | 5.7 s | 0, 2,834 dropped | 369 / 247 / 71 % | 96 % |
| after, 4 × pool 20 | 500 | 500 | 67 ms | 0 | 277 / 211 / 51 % | 81 % |
| after, 4 × pool 20 | 600 | 588 | 692 ms | 0 | 300 / 264 / 60 % | 89 % |
| after, 6 × pool **20** | 600 | 589 | 1.3 s | **8.1 %** (too many clients) | 315 / 232 / 69 % | 95 % |
| after, 6 × pool 13 | 600 | 600 | **85 ms** | 0 | 372 / 270 / 62 % | 91 % |
| after, 6 × pool 13 | 700 | 698 | 186 ms | 0 | 409 / 322 / 75 % | 99 % |
| after, 6 × pool 13 | 800 | 792 | 802 ms | 0 | 410 / 366 / 89 % | 100 % |
| after, 6 × pool 13 | 1,000 | 818 | 3.4 s | 0, 7,633 dropped | 409 / 361 / 95 % | 100 % |

Above 700 req/s the machine is out of CPU. Mid-run, the pg pools were healthy below that point (e.g. at 700: 9 active, 3 idle in transaction). Near the cliff, idle-in-transaction rises again (25–36 at 800–900): the event loops are CPU-starved, so transactions hold their connections longer. That is the pool-starvation pattern from the original report, now only at whole-machine saturation.

## 3. Session cache: security semantics

- Writes go through Prisma, including Better Auth's adapter and the app's own `prisma.session.deleteMany` revocations (admin ban/revoke, impersonation, anonymization, password flows).
  - Every such write invalidates the affected user's cached sessions on all instances at once (local, then Redis pub/sub).
  - It invalidates again 2 s later, for writes still inside an uncommitted transaction.
  - A lookup that started before an invalidation is not cached.
- **Staleness window:**
  - 15 s maximum (`AUTH_SESSION_CACHE_TTL_MS`; `0` disables the cache), for writes that bypass Prisma (raw SQL, a manual DB edit) or while Redis pub/sub is down.
  - Session expiry is still checked on every hit.
- Not cached:
  - calls with a query, `returnHeaders` or `asResponse`;
  - requests with an `Authorization` header;
  - requests without a session cookie;
  - `null` sessions.
- Why not Better Auth's built-in options:
  - `secondaryStorage`: the app's plain Prisma revocations would leave the Redis copy alive.
  - `cookieCache`: can't be revoked, and the in-process guard call discards its Set-Cookie.
- A cached hit skips Better Auth's once-a-day session refresh (`updateAge`). The next miss, at most 15 s later, performs it.

## 4. Bench hygiene (affects anyone rerunning)

- **Close open orders before each run.** `throughput.js` creates orders and never completes them.
  - After a day of runs, each restaurant had ~70 "active" orders, so the KDS endpoint returned 171 KB per call and got slower run after run.
  - Every run here first ran `update orders set status='completed' where status in ('active','preparing','ready','serving','pending_approval')` on `pos_bench`.
- **Apply new migrations to `pos_bench`.**
  - The rebase brought in `20261022100000_analytics_rollup`. Without its tables, every order rolled back a savepoint and logged a warning.
  - It was applied to `pos_bench` only, with `prisma db execute`.
- **Pool size:** with N processes, set `DATABASE_POOL_MAX` so that N × pool + headroom ≤ `max_connections` (100 here; 6 × 13 = 78).
- **Postgres CPU per request is high on this Windows box:** ~2.5–3.2 ms. Postgres re-plans every Prisma statement (unnamed statements). Expect less on Linux.

## 5. Pool lock-up under the capacity model

### 5.1 Follow-up, 2026-10-17 (perf PR 1, branch `perf/pool-stall`)

**What it was:** not a leak and not a code-level lock-up. On today's `origin/dev` the pool only saturates when the machine runs out of CPU. When the box is saturated, the event loop's delay rises (p99 0.3–1.2 s). Every interactive transaction (`POST orders`, status changes, payments: 10–14 statements each, every one a separate event-loop turn) then holds its connection `idle in transaction` (ClientRead) across those delays. Four pools of 18 fill with ~50 such transactions, and callers queue behind them (600–870 waiters). The top `idle in transaction` statements in every saturated run were order, audit-log, plan-lookup and payment statements, not home queries. The 10-10 runs hit that point at 3,000 users. On this shared box it now arrives at ~4,000 (knee: host CPU 70–100 %) and becomes a full stall at 5,000 (host CPU 99–100 %, ~50 % of it from other work on the machine). That is why it looked bursty and environment-dependent. The 10-10 signature (idle loop, plain `idle` connections) did not reproduce on either build.

What happened to each suspect (perf-plan §1.1), on `pos_bench` (1,452 restaurants, 402 k orders; 400 seeded with fixtures), 4 processes × pool 18, interleaved before/after runs:

| Suspect | Verdict | Evidence |
|---|---|---|
| a. Home fan-out of 14 queries starves the pool | **Not the cause.** Capped anyway (`DB_FANOUT_LIMIT=4`), since it costs nothing | `GET home` on a warm pool is 16 ms p50, the same uncapped, capped at 4 and capped at 6; 20 concurrent homes take ~105 ms either way. Saturated runs' idle-in-tx statements are transaction bodies. At 5,000 users: capped p95 5.0 s vs uncapped 8.1 s (one run each, noisy). |
| b. pg reaps idle connections after 10 s, so a burst reconnects | **Real, minor.** | Before: Postgres idle age capped at exactly 10 s, 113–185 new connections per run. After (`idleTimeoutMillis` 60 s, `min` 2): 53–90, all of them warm-up. Event-loop p99 is lower after (81–222 ms vs 300–570 ms at 3–4 k users); reconnect auth is a plausible share of that. |
| c. Outbox poller holds a transaction across 50 `queue.add` calls | **Real, and worse than thought:** it couldn't keep up | The poller drained at most 10 rows/s cluster-wide, below the capacity model's order rate. `outbox_events` grew by ~2,000 unprocessed rows per 3-minute run (339,661 left over in `pos_bench` from earlier runs). After: claimed under a lease, `addBulk` outside any transaction, up to 2,000 rows a tick, a backlog of 0–100 after each run, and pruned to 7 days. |
| d. pg-pool count drift | **Not seen** | Probe `total` never exceeded the pool max, and Postgres backends matched 4 × 18. |

Before/after at the PR 1 acceptance level, same machine, each row a separate run, 3 min (1 min ramp + 2 min hold), errors 0 % in every run:

| Users | Build | p95 (ms) per run | Max pool waiters | 30 s connect / tx-start timeouts |
|---:|---|---|---:|---|
| 3,000 | before | 33, 89, 48, 35, 35 | 0–11 | 0 / 0 |
| 3,000 | after | 29, 150, 113, 49, 36 | 0–31 | 0 / 0 |
| 4,000 | before | 325, 1,649, 378, 271 | 93–256 | 0 / 0 |
| 4,000 | after | 202, 581, 839, 269 | 84–156 | 0 / 0 |
| 5,000 | before | 10,750, 7,618 | 800–869 | 0 / 0 |
| 5,000 | after | 10,590, 5,035 | 485–678 | 0 / 0 |

- Run-to-run spread on this shared box (2–5× at the knee) is larger than the difference between builds. On the quiet runs the two builds match (3,000: 35 vs 36 ms; 4,000: 271 vs 269 ms). **3,000 users passes on both: p95 < 500 ms, no pool stall.**
- API CPU per request at a fixed 150 req/s (`throughput.js`, 1 process): 3.55/3.71 ms before vs 3.56/3.73 ms after. No regression from Prisma 7.10.1, Better Auth 1.7.10 or the pool changes.
- **The lever for the knee is fewer statements per transaction (PR 2) and less CPU per request**, not pool settings: each statement taken out of a transaction body gives back a slice of connection time per event-loop turn.

What PR 1 changed: the pool settings and probe (`src/lib/db`, logs `pool degraded {json}`), the fan-out cap on home / owner-home / overview / sync-state, the outbox poller rewrite and prune, a partial index on `outbox_events`, session single-flight, Better Auth 1.7.10, and Prisma 7.10.1 under the `prisma7` CLI.

Bench hygiene added: mark old `outbox_events` processed before a run (a backlog from an earlier Redis db makes the poller re-enqueue history). And use your own Redis db index (12 here).

### 5.2 Original finding, 2026-10-10

`capacity.js` fails at levels the original benchmark passed. On today's DB, 4 processes at 3,000 users give p95 12–22 s, ~190 req/s and 0.4–1 % errors. The original benchmark had p95 0.2 s at this level. The old and new builds behave the same (base: p95 17–19 s; final: 12–22 s), so this is not from this branch. Throughput runs at 4× the request rate do not show it.

Telemetry (pg-pool counters and event-loop delay sampled every second in each process; `pg_stat_activity` every 3 s):
- At the same second, in **all four** processes, the pool goes to 20/20 checked out. Waiters climb to ~600 and stay there for ~90 s.
- Meanwhile:
  - **Event-loop delay stays at ~20 ms p99.**
  - API CPU is ~30 % per process.
  - Postgres CPU is ~20 %.
- **Postgres shows those connections `idle` (ClientRead) for up to 10 s, not `idle in transaction`, and no lock waits.** Their last statements are mostly the home dashboard's queries.
  - `home` fans out ~14 queries in parallel per request.
- The pool recovers when load stops. Errors are pg `timeout exceeded when trying to connect` (30 s) and Prisma `Unable to start a transaction in the given time` (5 s).

So connections are checked out on the Node side and not used. Prisma's handling of a late transaction start was checked and is correct: it rolls back and releases. The keep-alive fix removed the TIME_WAIT pile-up but not this.

Next steps for whoever picks this up:
- reproduce with only the staff or only the guest half of `capacity.js`;
- cap the `home` fan-out (or cache it for 10–15 s);
- log pool checkout and release stacks;
- try a fresh DB at the original size. The order and table-session data from a day of runs may matter: QR flows read table sessions.

**Resolved in §5.1:** the lock-up is CPU saturation amplified by interactive transactions. Plan capacity with CPU headroom (≤ 65 % host), not on throughput numbers alone.

## 6. Bun A/B (measurement only)

The same `dist/main.js`, one process each, run back to back on the same data.

**Compatibility under Bun 1.3.14: everything worked.**
- It boots with the same warnings as Node.
- Better Auth email sign-in, a new session cookie, `get-session` and an authed route all work.
- Prisma/adapter-pg queries work.
- BullMQ workers connect (`bzpopmin` per queue), and the cron poller runs.
- Socket.IO with the Redis adapter delivers order events (p95 14 ms). Join failures are bug #1, the same as on Node.
- gzip compression works.
- The raw-body webhook routes answer 401 on a bad signature, the same as Node.

**Throughput:**

| Rate | Node: rps / p95 / API CPU / RSS | Bun: rps / p95 / API CPU / RSS |
|---:|---|---|
| 200 | 200 / 44 ms / 79 % / 0.93 GB | 200 / 198 ms / 132 % / 0.61 GB |
| 250 | 250 / 56 ms / 91 % / 1.0 GB | 246 / 1.85 s / 134 % / 0.73 GB |
| 300 | 299 / 135 ms / 95 % / 1.0 GB | 216 (2,449 dropped) / 12.6 s / 138 % / 0.79 GB |
| 350 | 316 / 5.8 s / 111 % / 1.2 GB | 231 / 16.7 s / 132 % / 0.85 GB |

Errors were 0 % on both. **Recommendation: stay on Node.**
- Bun uses ~65 % more CPU per request on this workload, and its ceiling is ~25 % lower (~230 vs ~300 req/s), with much worse tail latency.
- Its only win is ~30 % less memory.

## 7. What 1,000 req/s needs

Per request on the final build, measured unsaturated: **~3.3 ms of API CPU** and **~2.5–3.2 ms of Postgres CPU** (Windows; Linux Postgres should be lower).

- **API:** 1,000 × 3.3 ms = 3.3 busy cores.
  - At ≤ 65 % utilization, for tail latency and bursts: **6 processes on 6 dedicated cores** (physical cores, not SMT siblings), ~1.2 GB RSS each.
  - Run them as **N replicas behind Traefik**, not `node:cluster`. A naive cluster breaks the Socket.IO polling fallback (`transports: ['websocket', 'polling']`) and the in-memory MCP sessions; both need sticky routing.
  - All 19 `@Cron` handlers (in 14 services) carry `@CronLock`, and Socket.IO uses the Redis adapter, so N replicas are safe.
- **Postgres:** ~3 busy cores → **4–6 cores**, on a separate host, with **PgBouncer in transaction mode**.
  - Keep server connections ~30–40, and set `DATABASE_POOL_MAX` per replica so the total fits.
  - Without PgBouncer: 6 × 13 = 78 under `max_connections=100`.
- **Load generator on another machine.** Here k6 alone used up to ~1 core at 1,000 req/s.
- **And fix §5 first.**

## 8. Further work (not done here, in payoff order)

1. **§5, the pool lock-up under bursty load.**
2. **POST orders = ~half of all queries.**
   - It reads the restaurant row ~6 times (features, settings, currency, timezone, owner) across helpers; pass one read through.
   - `checkOrderLimit` costs 3 queries per order (restaurant → subscription → plan). Once `fix/order-events-job-id` revives the usage worker, the worker repeats them per order. Cache the plan lookup per restaurant for ~30 s.
3. **`GET orders/active` (30 % of the mix):** unbounded, and returns full rows including `auditTrail` (~1.8 KB per order). A narrower select or a cap needs an API contract change.
4. **`GET home`:** ~18 queries, 14 of them in parallel per request. Cache it for 10–15 s, or limit its fan-out.
5. **Throttler:** 3 Redis `EVAL` round-trips per request. One script could handle all three windows. That touches `coded-throttler.guard.ts`, which `fix/ws-throttle` owns.
6. **Bug: BullMQ ignores the database index, username and TLS of `REDIS_URL`.**
   - `app.module.ts` builds `{ host, port, password }` from it, so queues always use Redis DB 0, while everything else uses the index in the URL.
   - In this bench, queue jobs shared DB 0 with any other environment on the same Redis.
7. Smaller items: compression level 1 instead of 6, and `class-validator` metadata lookup (~3 % of CPU).
