# Fewer queries per request (perf PR 2) — 2026-10-18

**Scope:** perf-plan §4 "PR 2" (`tmp-inv/perf-plan.md`). **Branch:** `perf/fewer-queries` on `origin/dev` @ `f6c13bda`.
**Baseline:** the same commit built before any change (`dist-base`), run back to back with the new build (`dist`) on the same machine, database and fixtures.

## Answer

| | Target | Before | After |
|---|---|---:|---:|
| Throughput mix: queries per request (in the request) | ≤ 4.5 | 7.27 | **3.80** |
| Throughput mix: all queries per request (incl. post-response listeners and queue workers) | | 7.46 | **3.92** |
| `POST orders` queries (typical request) | ≤ 14 | 27 | **12** |
| `GET home` on a miss | ≤ 6 | 19 | **3–5** (0 on a hit) |
| 1 process: highest rate at p95 < 100 ms | ≥ 380 req/s | < 300 (p95 212 ms at 300) | **~380** (p95 88 / 108 ms in two runs at 380; 55 ms at 350) |
| 1 process: API CPU per request (250 req/s, unsaturated) | | 3.95 ms | **3.31 ms** (−16 %) |
| 1 process: Postgres CPU per request (same run) | | 3.51 ms | **1.87 ms** (−47 %) |
| 6 processes × pool 13: ceiling | ≥ 900 req/s | ~660–680 req/s | **~790–800 req/s** (host at 100 % CPU) |

- **900 req/s on six processes is not reachable on this box.** From ~780 req/s up the whole machine is at 100 % CPU: six API processes, Postgres 18, Redis (Docker), k6 and the live preview share one 6-core/12-thread Windows host. Per request both the API and especially Postgres now need much less (table above); the ceiling moved from ~670 to ~800 req/s, and what's left is the box. The 2026-10-10 sizing still holds: put Postgres on its own host before reading a multi-process ceiling (and PR 3's PgBouncer + prepared statements target Postgres CPU next).
- The single-process target sits on the edge: 380 req/s gave p95 88 ms in one run and 108 ms in the next. 350 req/s is comfortably inside (p95 55 ms). Single runs vary by ±20 % on this shared box (2026-10-10 doc).

## How it was measured

- **Database:** `pos_test` only (never the dev DB `pos`), 100 bench businesses seeded with `test/load/seed.mjs` (it now accepts `pos_test`). Open orders closed and the outbox marked processed before every run (bench hygiene, 2026-10-10 §4).
- **API:** `node --env-file=.env.bench dist/main`, `NODE_ENV=production`, `BILLING_ALLOW_FAKE=1` with the fake gateway (PR 1), `MAIL_DELIVERY=off`, `LOG_LEVELS=fatal,error,warn,log`, no source maps, Redis DB 12, ports 3100–3106 (the live preview on 3000/5173 untouched).
- **Mix:** `test/load/throughput.js` (open model; KDS 30 %, menu 15 %, POST orders 15 %, quote 10 %, list 10 %, home 5 %, stats 5 %, public menu 10 %). 8 s warm-up at a third of the rate, then 30 s measured.
- **Query counts:** the new `test/load/qcount.cjs` preload counts pg queries per request route (AsyncLocalStorage around each request), 50 req/s for 30 s after a warm-up. Queries issued after the response (post-commit listeners, the order-events queue worker) are reported separately as background. Not loaded in the throughput runs.
- **CPU:** `test/load/sample.ps1` (API process CPU, Postgres CPU from performance counters) at a fixed 250 req/s, one process.

## Query counts per route

Average and most common count per request, 1,500 requests each:

| Route | Before (avg / mode) | After (avg / mode) | What changed |
|---|---:|---:|---|
| `POST orders` | 27.3 / 27 | **12.3 / 12** | one outlet read; no read-back of the order and its table; quota in one `UPDATE … RETURNING`; no rollup savepoint pair; reconcile skipped when the business doesn't consume stock |
| `GET home` | 19.4 / 19 | **4.7 / 5** | one folded statement + cached trading hours; 10 s write-invalidated response cache |
| `GET orders/active` | 3.3 / 3 | **1.9 / 2** | projection (no `auditTrail`/`feedback`); relation reads only when a row has one |
| `GET orders` | 4.3 / 4 | **3.1 / 3** | same, and no `count` when the first page isn't full |
| `POST orders/quote` | 3.3 / 3 | **2.3 / 2** | one outlet read (tax settings and type ride on it) |
| `GET menu` | 1.3 / 1 | 1.4 / 1 | unchanged (the extra is the 15 s session cache refilling) |
| `GET orders/stats` | 4.2 / 4 | 4.1 / 4 | unchanged |
| `GET public/order/:slug/menu` | 2.0 / 2 | 2.0 / 2 | unchanged |
| **Mix** | **7.27** | **3.80** | |
| Background per request | 0.19 | 0.12 | |

`POST orders` now runs, in order: idempotency lookup, outlet, menu, `BEGIN`, day counter, order insert, rollup mark, order items, audit log, outbox, usage counter, `COMMIT` (12). The transaction body went from 20 statements to 9.

`POST payments` (measured separately with a script, 30 orders paid in full by card and cash): **18 → 16** (card) and **21 → 19** (cash): the rollup savepoint pair is gone from the staff payment path.

## Throughput, one process

Interleaved, same fixtures, errors 0 % unless noted:

| Rate | Before: achieved / p50 / p95 / p99 | After: achieved / p50 / p95 / p99 |
|---:|---|---|
| 300 | 299 / 34 / 212 / 341 ms | 300 / 7 / 24 / 37 ms |
| 350 | 330 / 732 / 2,654 / 3,002 ms, 121 dropped | 350 / 13 / 55 / 104 ms |
| 380 | — | 380 / 24 / 88 / 140 ms; again: 380 / 26 / 108 / 173 ms |
| 390 | — | 390 / 38 / 127 / 210 ms |
| 400 | 369 / 235 / 3,765 / 4,838 ms, **57 % errors**, 942 dropped | 400 / 35 / 121 / 182 ms |
| 450 | 335 / 2,275 / 8,531 / 10,154 ms, 1,496 dropped | 447 / 107 / 295 / 398 ms |

At a fixed 250 req/s: API CPU 99 % → 83 % of a core (3.95 → 3.31 ms per request), Postgres 88 % → 47 % (3.51 → 1.87 ms per request), p95 59 → 25 ms.

## Throughput, six processes × pool 13

| Rate | Before: achieved / p50 / p95 | After: achieved / p50 / p95 |
|---:|---|---|
| 700 | 684 / 364 / 1,263 ms | 698 / 25 / 121 ms |
| 800 | 679 / 964 / 3,448 ms, 2,233 dropped | 796 / 94 / 307 ms |
| 900 | 654 / 1,719 / 5,947 ms, 4,996 dropped | 789 / 998 / 3,374 ms, 1,921 dropped |
| 1,000 | 664 / 2,017 / 7,052 ms, 7,086 dropped | 792 / 1,379 / 4,762 ms, 4,115 dropped |

Errors 0 % in every row. A repeat at 800 with the CPU sampler running reached 749–774 req/s with host CPU at 100 % for the whole run.

## What changed (and what didn't)

**Done (perf-plan §4 PR 2):**
- **1.2.1 native requests:** device records cached in process for 30 s (`AUTH_DEVICE_CACHE_TTL_MS`), dropped on every device write on every instance (Prisma extension + the session cache's Redis channel); parsed SPKI keys memoised; a verified device's bearer request uses the staff session cache under `bearer:<deviceId>:<sha256(token)>`. A native GET drops from ~4 auth queries to 0 on a hit. (Not in the throughput mix, which is cookie-authenticated.)
- **1.2.4 capabilities:** evaluated sets memoised by context hash; the business type rides in the cached access state; the ETag/304 already existed. `GET capabilities` and `sync-state` lose the restaurant read.
- **1.3 home / owner-home:** one folded statement (counts, live orders, both hour series, recent orders, today's trading hours, tables, drawer, next booking, pending) with the old per-line reads as the fallback; the 28 days before today and the first order cached per business day; a 10 s per-instance response cache (`HOME_CACHE_TTL_MS`) behind the analytics version **and** a synchronous per-instance generation, so a write is visible on the next read on the same instance and as soon as the version bump lands elsewhere. Keyed by business and manager-or-not; never past the range's end; never kept with a failed line.
- **1.3 analytics bump coalescing:** a burst of order events costs at most two version writes, and every event is followed by a write that started after it (read-after-write kept; the plan's "skip if < 10 s ago" would have broken it). Table and stock events bump it too (the home shows them).
- **1.3 orders / orders/active:** `auditTrail` and `feedback` left out (not in the list contract; the detail page keeps them); tables (tenant-scoped) and staff read only when a row has one. Prisma 7.10 still needs the `relationJoins` preview flag for `relationLoadStrategy: 'join'`, and turning it on makes `join` the default for every relation query in the app; not enabled here.
- **1.3 `GET orders/counts`:** pending approvals, open kitchen orders and (MANAGER+, `pos` feature) the offline review count in one statement; in the contract, zod and client-core (`fetchOrderCounts`, `ordersKeys.counts`). The web switches its badges over in PR 4.
- **1.3 POST orders:** one restaurant read; quota in one statement (plan limit from the cached access state, valid until the entitlement's next boundary; anything else falls through to the live plan); rollup mark without the savepoint pair (POS create and staff payments only: settlements, refunds and webhooks keep the savepoint so a marker failure can never stop captured money reaching its order).
- **1.3 payment:** savepoint drop on the staff payment path.
- **1.4.1 indexes:** `orders_order_number_idx` (duplicate of the unique index) and `orders_deleted_at_idx` dropped after `idx_scan = 0` on both dev and `pos_test`.
- **1.7:** gzip level 1 (`COMPRESSION_LEVEL`).

**Not done, on purpose:**
- **Day counter late.** Moving it to the end of the transaction needs either an extra `UPDATE` of the freshly inserted order (not HOT: `daily_number` is in a unique index, so all 24 indexes get a second entry) or a hand-written `INSERT` of the order. The counter lock window shrank anyway, from a 20-statement transaction body to 9.
- **Payment `UPDATE … RETURNING` / merged supersede + clear.** The staff payment no longer re-reads the order in the request (the re-read is in the socket listener, which needs the table), and the supersede/clear pair only runs on a full payment; neither would remove a statement on the common path.
- **Indexes the plan listed but that are in use:** `orders_status_idx` and `orders_created_at_idx` (scanned by cross-tenant crons on dev), `orders_payment_status_idx` (scanned on `pos_test`), `orders_restaurant_id_created_at_idx` (the planner's choice for the order list). Kept.

## Accepted trade-offs

- **Quota hint staleness.** A plan *downgrade* not yet seen by the cached access state lets the fast path count past the new limit until `invalidateBusinessBilling` runs (every plan change calls it) or the hint's `validUntil` passes; worst case the access-state TTL (5 min), the same window the cached `tier` gate already has. An upgrade not yet seen falls through to the live plan. Pinned by a test.
- **Home lines no event announces** (drawer opened, expense filed, clock-in) can lag up to 10 s; order, table and stock changes are immediate.

## Migrations

`20261202100000_drop_unused_order_indexes` (two `DROP INDEX IF EXISTS`). Applied to dev `pos` and `pos_test` with the hand-authored protocol (`db execute` + `migrate resolve --applied`). **Not applied to staging/prod**; on a large table drop them `CONCURRENTLY` by hand first.
