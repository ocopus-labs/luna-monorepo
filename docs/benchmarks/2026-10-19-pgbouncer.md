# PgBouncer and prepared statements (perf PR 3) — 2026-10-19

**Scope:** perf-plan §4 "PR 3" (`tmp-inv/perf-plan.md`, §1.4.5 and §1.5). **Branch:** `perf/pgbouncer` on `origin/dev`.
**Baseline:** the same build with the PgBouncer env unset (direct connections, unnamed statements), run interleaved with the new modes on the same machine, database and fixtures. PR 2's numbers (`2026-10-18-fewer-queries.md`) for reference.

## Answer

| Acceptance (perf-plan PR 3) | Result on this box |
|---|---|
| Postgres CPU per request falls ≥ 20 % against PR 2 | **Met, by the prepared statements.** At a fixed 250 req/s, 1 process: direct 1.73–1.81 ms (PR 2: 1.87) → **1.07–1.12 ms** with named statements (−38 %). Through PgBouncer: 2.74 ms unnamed → **1.62–1.71 ms** named (−37 %); the Docker network hop itself inflates Postgres CPU on this box (a plain TCP relay on the same path: 2.56 ms). |
| Cron locks, outbox and change feed verified under transaction pooling | **Met.** Integration suite against PgBouncer 1.26 in transaction mode on `pos_test` (9 tests) plus the 3 existing DB suites run through PgBouncer (21 tests); static scan in CI. Details below. |
| 5,000-user capacity model: no pool stall | **Met on the direct path** (both modes): 0 % errors, 0 pool timeouts, max 35–58 pool waiters for a moment, p95 368 ms (prepared) / 494 ms (unnamed). PR 1 measured a full stall at this level (p95 5–10 s, 485–869 waiters). **Through PgBouncer on this box it does not pass** (p95 9.9 s, 485 waiters, still 0 errors / 0 timeouts): the Docker Desktop hop caps any Docker-routed Postgres path at ~350–400 req/s, below the model's ~400 req/s. Not a PgBouncer limit; see "Why PgBouncer can't be measured here". |
| 6 processes ≥ 1,000 req/s at p95 < 150 ms with Postgres on its own 4–6 cores | **Not measurable on this box** (Postgres shares the 6 cores with 6 API processes, k6, Redis and the live preview, and is now I/O-bound on a 1.2 GB `pos_test` with 128 MB `shared_buffers`). Direct 6 × 13 tops out at ~650 req/s unnamed and ~700–760 named today. Needs the Linux run with Postgres on its own host (already on the "after the five" list). |

**So:** ship PgBouncer support as an option (off by default, exactly today's behaviour when unset), and the prepared statements with it. The prepared statements are the measured win here, and they work without PgBouncer too (`DATABASE_PREPARED_STATEMENTS=1`); that is left off by default because the brief requires today's behaviour unchanged with the env unset. Turning it on directly is a one-line env change worth considering on its own (see "Recommendation").

## What changed

- `src/lib/db/database-urls.ts`: `DATABASE_URL` is the runtime URL (PgBouncer when in front), `DIRECT_DATABASE_URL` the session-capable one (falls back to `DATABASE_URL`). `DATABASE_PGBOUNCER=1` (or `?pgbouncer=true`, stripped before pg sees it) switches two defaults: `DATABASE_POOL_MAX` 20 → 12, prepared statements off → on. `DATABASE_PREPARED_STATEMENTS=0|1` overrides.
- `src/lib/db/statement-names.ts`: `statementNameGenerator` for `PrismaPg` (adapter-pg 7.10.1 supports it): `luna_<sha1(sql) base64url>` (32 chars, under the 63-byte identifier limit). Only data statements (`SELECT/INSERT/UPDATE/DELETE/WITH/VALUES`) are named; `BEGIN`/`COMMIT`/savepoints/`SET TRANSACTION` stay unnamed. Texts over 16 KB stay unnamed, and at most 1,000 distinct texts per process are named (`DATABASE_PREPARED_STATEMENTS_MAX`), so node-postgres's per-connection cache (never evicted until the connection closes) stays bounded if something generates one-off SQL.
- `PrismaService` wires both and logs the mode at boot: `… direct; prepared statements off` / `… via PgBouncer (transaction pooling); prepared statements on`.
- `prisma7.config.ts`: the CLI (`migrate deploy`, `db execute`, `migrate resolve`, drift check) uses `DIRECT_DATABASE_URL` when set. Migrations take a session advisory lock and must not go through transaction pooling.
- `infra/pgbouncer/pgbouncer.ini` + `userlist.txt.example` (real `userlist.txt` gitignored); optional compose service (`docker compose --profile pgbouncer up`, `edoburu/pgbouncer:v1.26.0-p0`).
- Runbook: `docs/api-audit/PRE-DEPLOY-CHECKS.md` §2a. Env: `apps/api/.env.example`.

With the PgBouncer env unset the pool config object is byte-for-byte the old one (unit test), the adapter gets `{ disposeExternalPool: true }` only (unit test), and the CLI uses `DATABASE_URL`. The live preview (`tmp-inv/serve/start-api.sh`) sets none of the new variables.

## Transaction pooling: what was checked and how

| Concern | Finding | Proof |
|---|---|---|
| Cron locks (`@CronLock`) | Redis `SET NX PX` leases (`src/lib/locks/distributed-lock.ts`), never Postgres. | Static test: the file imports `ioredis` and nothing from `pg`/Prisma. Integration: two `DistributedLock`s on real Redis race one tick whose job runs a query through PgBouncer: exactly one runs. |
| Advisory locks | All 12 call sites (12 files) are `pg_advisory_xact_lock` inside `$transaction` (rollup, stock state, campaigns, remote approval, API keys, schedule, billing and subscription ×5, team invitations). No session `pg_advisory_lock`. | Integration: two transactions on the same key through PgBouncer serialise (`A locked, A commits, B locked`), and Postgres shows no advisory lock afterwards. Static scan fails CI on a session advisory lock. |
| Outbox poller lease | The claim is one statement (`UPDATE … WHERE id IN (… FOR UPDATE SKIP LOCKED) RETURNING`); enqueue and mark run outside any transaction. | Integration: 250 rows, two `PrismaService`s (two pools through PgBouncer), four concurrent drainers with no CronLock: every row claimed exactly once. A full `pollOutbox()` tick through PgBouncer delivers and marks all of them. |
| Change feed | No `LISTEN`/`NOTIFY` anywhere (Socket.IO fans out over the Redis adapter). `readChanges` is one statement whose rows and `pg_snapshot_xmin` come from the same snapshot; the xmin is cluster-wide, so which server connection answers doesn't matter. Nothing needed routing to `DIRECT_DATABASE_URL`. | Integration: T1 writes a change and stays open on its own server connection; T2 writes and commits; a read through PgBouncer serves neither; after T1 commits it serves `first, second` in order. The existing `CHANGE_FEED_DB_TEST` suites (change log + triggers) pass through PgBouncer. |
| Session GUCs / `SET` | Only `set_config(…, true)` (transaction-local: the audit-chain sealing triggers from compliance PR-6 and the maintenance helper) and `SET TRANSACTION ISOLATION LEVEL` (the adapter, inside its transaction). `application_name` is a startup parameter, which PgBouncer tracks per client. No `search_path`/role/timeout `SET`, no temp tables, no `WITH HOLD` cursors, no SQL `PREPARE` in runtime code. | Integration: 30 concurrent interactive transactions each `set_config(…, true)` a different value, sleep, and read it back on the same backend pid; afterwards 30 reads on pooled connections all see it unset. Static scan with self-checks fails CI on session `SET`, `set_config(…, false)`, `LISTEN`, temp tables, `WITH HOLD`, SQL `PREPARE`. |
| Interactive transactions | The adapter checks out one pg client for `BEGIN…COMMIT`; PgBouncer pins one server connection for the transaction. | Integration: the backend pid is the same at the start and end of each of 30 concurrent transactions, while statements outside transactions spread over several server connections. |
| Prepared statements (`$queryRaw` too) | Every statement goes through the adapter's `performIO`, so raw queries are named like ORM ones. PgBouncer ≥ 1.21 tracks each client's names and prepares them on whichever server runs the query. | Integration: 400 runs of one hot query, 24 at a time, through PgBouncer: no errors; `pg_prepared_statements` on the server shows `PGBOUNCER_*` statements; `SHOW SERVERS` shows them per server. `PlatformInvoice` number allocation suite (counter rows `FOR UPDATE`) passes through PgBouncer. |
| Migrations | `prisma migrate deploy` takes a session advisory lock. | `prisma7.config.ts` → `DIRECT_DATABASE_URL` (unit test `src/lib/db/prisma-config.spec.ts`; runbook makes it required with PgBouncer). |

Statement counts behind PgBouncer: the throughput mix needs 60–97 prepared statements per server connection, the capacity mix 136–148, under `max_prepared_statements = 200`. Clients sent a Parse for 1–2 % of executions (6,527 parses / 405,657 binds over a 6-process run), and PgBouncer prepared on the servers only a third of those (2,187).

## How it was measured

- **Database:** `pos_test` only. 100 bench businesses (`test/load/seed.mjs`) for the throughput mix, 625 more for the 5,000-user model (`fixtures-cap.json`, gitignored). Open bench orders closed and the outbox marked processed before every run. The dev DB `pos` was never touched.
- **PgBouncer:** 1.26.0 in Docker (`edoburu/pgbouncer:v1.26.0-p0`), host port 6433, the repo's `pgbouncer.ini` with `[databases]` listing `pos_test` only (so it couldn't reach `pos`), SCRAM verifier in a temporary userlist outside the repo. Postgres 18.3 runs as a Windows service on the host; PgBouncer reached it via the Docker host gateway.
- **API:** `node --env-file=.env.bench dist/main`, `NODE_ENV=production`, `MAIL_DELIVERY=off`, `BILLING_ALLOW_FAKE=1`, `LOG_LEVELS=fatal,error,warn,log`, Redis DB 12, ports 3100–3106. Live preview (3000/5173) untouched.
- **Throughput:** `test/load/throughput.js`, 8 s warm-up at a third of the rate, then 30 s measured. CPU via `test/load/sample.ps1` at a fixed 250 req/s (1 process).
- **Capacity:** `test/load/capacity.js`, 5,000 users over 625 businesses, 45 s ramp + 90 s hold, 6 processes; pool waiters from the pool probe's `pool degraded` lines.
- **Control for the Docker hop:** `alpine/socat` relaying 6434 → Postgres on the same path PgBouncer uses (`h` rows): same network, no pooling.
- Single runs vary ±20 % on this shared box (10-10 doc); the 1-process baseline and prepared runs were repeated (rounds a and b).

## Numbers

### Round trip

| Path | `SELECT 1` round trip |
|---|---:|
| Direct (Windows loopback) | 68–79 µs |
| Through PgBouncer in Docker | 859–867 µs |
| Through a TCP relay in Docker (control) | 1,041 µs |

### One process, fixed 250 req/s (CPU) and 350 req/s

| Mode | 250: p95 | API ms/req | **PG ms/req** | 350: achieved / p95 |
|---|---:|---:|---:|---|
| Direct, unnamed (today), round a / b | 20 / 25 ms | 3.37 / 3.48 | **1.73 / 1.81** | 350 / 69 ms; 350 / 151 ms |
| Direct, named, round a / b | 18 / 25 ms | 3.26 / 3.50 | **1.07 / 1.12** | 350 / 42 ms; 349 / 94 ms |
| Docker TCP relay, unnamed (control) | 121 ms | 4.27 | 2.56 | 297 / 4,453 ms |
| PgBouncer, pool 12, named (PR 3 default) | 81 ms | 4.16 | **1.71** | 286 / 5,365 ms |
| PgBouncer, pool 20, named | 96 ms | 4.18 | **1.62** | 302 / 4,084 ms |
| PgBouncer, pool 20, unnamed | 128 ms | 4.20 | 2.74 | 276 / 6,169 ms |

Earlier single runs, same build: direct unnamed 380 req/s → p95 83 ms, 450 → achieved 442, p95 619 ms; direct named 380 → p95 280 ms, 450 → 391 achieved (that pair ran with the host 20 points busier; the interleaved rounds above are the comparison). API CPU per request is the same with and without names (within run-to-run noise: a client-side micro-benchmark of 4,000 queries shows 184–238 µs either way).

### Six processes

| Mode | 700 req/s: achieved / p95 | 800 req/s: achieved / p95 |
|---|---|---|
| Direct × 13, unnamed | 646 / 1,575 ms | 659 / 1,890 ms |
| Direct × 13, named | **694 / 751 ms** | **756 / 1,895 ms** |
| Docker TCP relay × 13 (control) | 395 / 8,922 ms (500: 372) | — |
| PgBouncer, 6 × 12 → 16 server connections | (400: 322; 500: 358) | — |
| PgBouncer, 6 × 12 → 40 server connections | 339 / 12,018 ms (500: 356) | — |

Errors 0 % in every row. Today's direct ceiling (~650–760) is below PR 2's ~800 because `pos_test` has grown to 1.2 GB (172 k orders) against 128 MB `shared_buffers`: at 700 req/s Postgres backends spend most of their active time in `IO:AioIoCompletion`/`DataFileRead` (sampled `pg_stat_activity`), with the host at 100 % CPU. Named statements still move it up by 7–15 %.

### 5,000 users (capacity model), six processes

| Mode | req/s | p50 / p95 / p99 | staff / guest p95 | errors | max pool waiters | pool timeouts |
|---|---:|---|---|---:|---:|---:|
| Direct × 13, unnamed | 399 | 32 / 494 / 959 ms | 524 / 334 ms | 0 % | 58 | 0 |
| Direct × 13, named | 400 | 24 / **368** / 661 ms | 400 / 155 ms | 0 % | 35 | 0 |
| PgBouncer 6 × 12 → 16, named | 292 | 2,484 / 9,877 / 21,658 ms | 8,762 / 21,191 ms | 0 % | 485 | 0 |

## Why PgBouncer can't be measured here

Docker Desktop on Windows routes every container connection through user-space port forwarding in both directions (Windows → VM for the published port, VM → Windows for the host gateway). That adds ~0.8–1 ms to every round trip, and in practice caps any Postgres path through Docker at ~350–400 req/s with the host CPU only 17–30 % busy: the TCP relay control with no pooling at all caps at the same place as PgBouncer with 16 or 40 server connections. Interactive transactions (9 statements for `POST orders`) hold their server connection across every one of those slow round trips, which is what turns the cap into pool waiters in the capacity model. PgBouncer's own queueing stayed short (`SHOW POOLS` `cl_waiting` 0 at every check; average client wait 18–50 ms, i.e. the transactions ahead of it on the slow link).

What carries over to production, where PgBouncer runs next to Postgres on a sub-millisecond network:
- the correctness results (every transaction-pooling check above);
- the Postgres CPU saving of named statements (−37–38 %, with and without PgBouncer);
- that statement counts fit `max_prepared_statements = 200`.

What doesn't: any throughput or latency figure through PgBouncer from this box.

## Recommendation

1. Merge as is: nothing changes until the env is set.
2. For production with more than one API process: PgBouncer next to Postgres with `infra/pgbouncer/pgbouncer.ini`, `DATABASE_PGBOUNCER=1`, `DIRECT_DATABASE_URL` set (runbook §2a). Re-measure throughput on the Linux staging host before sizing.
3. Independently of PgBouncer, consider `DATABASE_PREPARED_STATEMENTS=1` on the direct connection: −38 % Postgres CPU per request and the better 5,000-user and 6-process numbers above. Cost: each Postgres backend keeps up to ~150 plans until the pool recycles it (30 min).
4. Watch after a migration that changes a table's columns: run `RECONNECT` on PgBouncer (runbook) so no server connection keeps a statement whose result columns changed.

## Not done

- The ≥ 1,000 req/s acceptance: needs Postgres on its own cores (Linux re-run).
- PgBouncer behind TLS, `auth_query` instead of a userlist file, and HA (two PgBouncers or one per API host): deployment decisions for the Coolify setup.
