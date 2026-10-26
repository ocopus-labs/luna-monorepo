# Retail pilot load test: 20k variants, 8 stores, 16 tills (RX-41) — 2026-10-27

**Scope:** retail-erp-plan §6 RX-41 "Load test: 20k variants, 8 outlets, 2 tills each". **Branch:** `feat/rx-41` on `origin/dev` @ `55c14184`. Harness: `apps/api/test/load/retail-prep.mjs` + `retail.js` (opt-in, never in CI).

## Answer

**16 tills on a 20k-variant catalog are far inside what one API process handles.** At a realistic busy-store pace there were no errors, no 429s, every till endpoint under 120 ms at p95, at most 5 Postgres connections active and none waiting on a lock. At about 6× that pace (a "rush" with almost no think time) the till endpoints stayed under 70 ms at p95; the only refusals were the per-cashier payments limiter (4 settles per 2 s per user), which a person at a till can't reach.

Two things broke before the run could start, and are fixed or flagged here:

1. **Fixed in this PR:** at a retail outlet with 20k stock-linked variants, *Recompute availability* (`POST …/inventory/recompute-availability`) and changing the low-stock threshold in *Settings › Inventory* failed with Prisma `P2029` (too many bind parameters): the business-wide recipe read loaded 20k+ recipes with one `IN (…)`. It now pages by id (5,000 a page; `recipe-book.ts`, unit tests in `recipe-book.spec.ts`). Measured after the fix: 1.3–1.4 s at a 20k-variant store.
2. **Flagged:** the retail demo seed has fixed ids, so two agents seeding it on the shared pos_test at once wipe each other's chain mid-run (it happened during this work). The seed now takes `RETAIL_DEMO_NS=<ns>` for an independent copy; the load test uses `RETAIL_DEMO_NS=rx41`.

| Run | Pace | Requests | req/s | Bills | Errors | 429 | Bill p95 (scan → paid, incl. think time) |
|---|---|---:|---:|---:|---:|---:|---:|
| Busy store | `PACE=1`, 3 min | 1,085 | 5.6 | 214 | 0 % | 0 | 14.8 s |
| Rush | `PACE=0.15`, 2 min | 4,566 | 35.0 | 668 | 4.5 % | 206 | 2.4 s |
| Rush, repeat | `PACE=0.15`, 100 s | 3,905 | 35.7 | 502 | 4.8 % | 188 | 2.4 s |

## Per endpoint (ms)

Busy store (`PACE=1`):

| Endpoint | Requests | Errors | p50 | p95 | p99 | max |
|---|---:|---:|---:|---:|---:|---:|
| `GET catalog/lookup` (tag scan) | 370 | 0.0 % | 18 | 77 | 238 | 313 |
| `POST orders/quote` | 214 | 0.0 % | 21 | 62 | 76 | 90 |
| `POST orders` with `settle` (instant sale) | 414 | 0.0 % | 41 | 111 | 150 | 197 |
| `GET menu/changes` (delta catalog) | 16 | 0.0 % | 30 | 39 | 42 | 42 |
| `GET hq/today` | 9 | 0.0 % | 42 | 277 | 378 | 403 |
| `GET hq/compare` | 9 | 0.0 % | 36 | 117 | 136 | 140 |
| `GET hq/sales` | 9 | 0.0 % | 29 | 77 | 84 | 86 |
| `GET hq/stock?by=sku` | 9 | 0.0 % | 75 | 199 | 201 | 201 |
| `POST goods-receipts` (direct GRN, 6 lines + freight) | 9 | 0.0 % | 64 | 349 | 463 | 491 |
| `POST inventory/transfers` (5 lines) | 9 | 0.0 % | 47 | 95 | 103 | 105 |
| `POST inventory/transfers/:id/dispatch` | 9 | 0.0 % | 29 | 51 | 52 | 52 |
| `PATCH …/variants/:id` (price edit) | 8 | 0.0 % | 52 | 58 | 58 | 59 |

Rush (`PACE=0.15`):

| Endpoint | Requests | Errors | p50 | p95 | p99 | max |
|---|---:|---:|---:|---:|---:|---:|
| `GET catalog/lookup` (tag scan) | 1,502 | 0.1 % | 17 | 27 | 44 | 112 |
| `POST orders/quote` | 851 | 3.6 % | 19 | 30 | 39 | 76 |
| `POST orders` with `settle` | 1,900 | 9.1 % | 26 | 69 | 92 | 212 |
| `GET menu/changes` | 48 | 0.0 % | 11 | 20 | 20 | 21 |
| `GET hq/today` | 36 | 0.0 % | 55 | 67 | 135 | 168 |
| `GET hq/compare` | 36 | 0.0 % | 50 | 68 | 118 | 145 |
| `GET hq/sales` | 36 | 0.0 % | 44 | 57 | 58 | 58 |
| `GET hq/stock?by=sku` | 36 | 0.0 % | 112 | 138 | 165 | 175 |
| `POST goods-receipts` | 39 | 0.0 % | 57 | 92 | 128 | 148 |
| `POST inventory/transfers` | 38 | 0.0 % | 32 | 41 | 45 | 45 |
| `POST inventory/transfers/:id/dispatch` | 38 | 0.0 % | 30 | 45 | 50 | 53 |
| `PATCH …/variants/:id` | 6 | 0.0 % | 50 | 60 | 63 | 63 |

The busy-store tails (scan p99 238 ms, GRN p95 349 ms, HQ today p95 277 ms) line up with CPU spikes from other agents on the same box (total CPU touched 100 % during that run); the rush run, at six times the load, had lower tails.

**Rush errors.** 173 of the 206 429s in run 1 were `POST orders` with `settle` hitting the per-user payments bucket (`PAYMENT_WRITE_THROTTLE`: 4 per 2 s, 15 per 10 s), which the synthetic cashiers reach because at `PACE=0.15` a cashier rings a bill every couple of seconds and re-sends after each "Sell it anyway?" confirmation; 31 quotes and 2 scans took the per-IP limit (the store's tills share one address: 15 req/s; quotes have no other limiter). 10 other errors in run 1 weren't captured; the repeat run with request logging had none (all 188 were the settle bucket). Neither limit is reachable by people at two tills. One real case to watch: a store manager who rings discounted bills for several tills under one login shares one bucket.

**Ceiling.** With no think time (`PACE=0`) the per-IP throttler answers almost everything with 429 within a second (≈1,500 req/s of 429s): one store's IP can't exceed 15 req/s, so the till side of this scenario can't saturate the API by design. The single-process ceiling for the order path is in `2026-10-18-fewer-queries.md` (~380 req/s at p95 < 100 ms).

## Resources

Sampled with `test/load/sample.ps1` (API process, Postgres) and the new `test/load/pg-activity.cjs` (this API's backends in `pg_stat_activity`, `API_PIDS`).

| | Busy store | Rush |
|---|---|---|
| API CPU (% of one core) avg / p95 / max | 9 / 23 / 51 | 31 / 44 / 56 |
| API memory (working set) | 869 MB | 1,254–1,265 MB |
| Postgres connections (this API) avg / max | 13 / 20 | 15 / 20 |
| … active avg / max | 0 / 3 | 1 / 5 |
| … idle in transaction max | 2 | 2 |
| … lock waits | 0 | 0 |
| Longest active statement p95 / max | 6 / 27 ms | 12 / 77 ms |

Postgres CPU isn't attributable here: the database is shared with other agents' work (another agent was seeding the default demo during the runs, which is where the 600–2,000 % spikes came from). Pool: 20 connections per process (the default), never more than 5 in use.

**API memory is the number to watch:** ~870 MB after warm-up and ~1.26 GB after the rush, with nine 20k-variant catalogs (4.3 MB of menu JSON each) in play. Not investigated further here (see follow-ups).

Other one-off measurements at a 20k-variant store:

- `GET …/menu` (the till's full catalog): 4.29 MB JSON, 835 KB gzipped; 0.5 s cold, 80–90 ms warm.
- `POST …/inventory/recompute-availability`: 1.3–1.4 s (failed with P2029 before the fix).
- Seeding: `seed:retail-demo --variants=20000` builds 181,350 variants and 181,350 stock items over 9 outlets in ~10 min; purging a 20k-variant copy takes ~4–5 min.

## How it was measured

- **Database:** `pos_test` only. `RETAIL_DEMO_NS=rx41 pnpm --filter api seed:retail-demo --reset --variants=20000`: the Trendz chain (DC + 8 stores, 30 days of history) as a separate copy, each outlet topped up from ~350 to 20,150 variants with filler styles (10 sizes × 20 colours, SKU and EAN-13, stock-linked, never stocked or sold in the history).
- **API:** one process, `node --env-file=<bench env> dist/main` on :3321, `NODE_ENV=production`, fake billing, `MAIL_DELIVERY=off`, own Redis DB and `BULLMQ_PREFIX`, `TRUST_PROXY=1`, prepared statements on (default).
- **Fixtures:** `node test/load/retail-prep.mjs --ns rx41` opens the outlets all day (the seed's 10:30–21:30 hours would refuse a night run), signs in two cashiers and the manager per store and the owner, gives 4 customers per store a credit limit, turns `promotions` on through the API and adds a 10 % Kids scheme, and samples 4,000 variants per store.
- **Load (`k6 run test/load/retail.js`), all scenarios at once:**
  - 16 tills (8 stores × 2, each store on its own client IP): scan 1–4 tags by barcode, quote, then `POST orders` with `settle`. 85 % of tags are stocked styles, 15 % filler (the API answers 409 "Sell it anyway?" and the till re-sends with `stockOverride`); 15 % carry a line discount and 10 % the FESTIVE10 order discount (rung up by the manager), ~30 % name a salesperson, 8 % go on account for a credit customer, the rest UPI / cash with change / card / cash + UPI. Every 20th bill polls `menu/changes`. `PACE=1` thinks 1–3 s between scans, 2–5 s to pay and 3–8 s between customers.
  - Brand HQ (owner): today, compare, sales, stock by SKU, every ~15 s.
  - Back office (owner): a 6-line direct GRN with freight at the DC, then a transfer of 5 of those lines to a store, created and dispatched, alternately, every ~10 s.
  - Catalog: from a third of the way in, a variant price cut at one store every ~15 s.
- **Box:** the shared 6-core/12-thread Windows dev host, with k6, Postgres 18, Redis (Docker), the live preview and other agents' work on it. Expect a dedicated server to do better.

## Follow-ups (suggested PRs)

1. **API memory at retail scale.** Heap-profile one process with nine 20k-variant catalogs (catalog reader / price book caches, menu JSON per outlet) and cap or share what is cached per outlet; ~1.26 GB after a short rush is too much for a small production box. Lane C.
2. **Recompute availability in one transaction.** It now loads at 20k variants, but a first run where every variant changes state writes ~20k upserts in one interactive transaction (the button's transaction has the default timeout). Batch the writes, or move it to a job. Lane S.
3. **Demo seed isolation by default.** Have agents and e2e specs that reset the demo use their own `RETAIL_DEMO_NS`, or add a lock row, so two resets can't interleave on pos_test. Tooling.
4. **Purge speed.** Purging a 20k-variant chain takes 4–5 min (row-by-row passes over 180k variants and stock items). Only matters for test tooling.
5. **Per-IP 15 req/s for a store's tills.** Fine for 2 tills; a store with 6+ tills scanning in a rush could reach it on `catalog/lookup`. Consider `@ActorThrottle` for the scan lookup like payments.
