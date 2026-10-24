# Catalog reads on rows (CAT-4) — 2026-10-24

**Scope:** foundations plan §3.8 "CAT-4" (`tmp-inv/foundations-plan.md`): `GET …/menu`, items, barcode/SKU and order pricing read the relational catalog rows instead of the JSON blob. **Branch:** `feat/cat-4-read-path-rows` on `origin/dev` @ `84f50ae7`.
**Gate:** with 300-item menus, `GET menu` and `POST orders` p95 within +10 % of perf PR 2 (`2026-10-18-fewer-queries.md`); `POST orders` ≤ 12 statements, `GET menu` ≤ 2.

## Answer

| | Gate | JSON path (= PR 2's reads) | Rows (CAT-4) |
|---|---|---:|---:|
| `GET menu` p95, 300 items, 100 req/s mix | ≤ +10 % | 7.6 / 7.6 ms | **7.2 / 7.2 ms** (−5 %) |
| `GET menu` p95, 140 req/s | ≤ +10 % | 8.8 / 8.6 ms | **7.7 / 7.6 ms** (−12 %) |
| `POST orders` p95, 100 req/s | ≤ +10 % | 15.1 / 15.3 ms | **15.4 / 15.6 ms** (+2 %) |
| `POST orders` p95, 140 req/s | ≤ +10 % | 16.8 / 16.3 ms | **16.9 / 17.3 ms** (+1 % / +6 %) |
| `POST orders` statements (FND-0a budget test) | ≤ 12 | 12 | **12** |
| `GET menu` statements | ≤ 2 | 1 | **2** on a cache miss, **1** on a hit |
| `GET home` (cold / warm), public menu | unchanged | 5 / 3, 2 | 5 / 3, 2 |

PR 2 did not record per-route p95s on 300-item menus (its fixtures had 12 items), so the comparison is the PR 2 read path itself: the same build run with `CATALOG_READS=json` (the compat-copy reads, unchanged since PR 2) against the rows, interleaved, on the same database and fixtures.

## How it was measured

- **Database:** `pos_test` only. 20 businesses seeded through the API with `test/load/seed.mjs --businesses 20 --items 300` (new `--items`: the 12 base items plus 288 imported with one `POST …/menu/import`, ten categories; a 92 KB menu response). Open orders closed before every run (bench hygiene, as in PR 2). Fixtures purged afterwards.
- **API:** one process, `node --env-file=.env.bench dist/main` on port 3105, `NODE_ENV=production`, `MAIL_DELIVERY=off`, own Redis DB and `BULLMQ_PREFIX`, prepared statements on (the default). JSON runs add `CATALOG_READS=json`; the process is restarted between runs.
- **Load:** new `test/load/catalog.js`: open model, half `GET …/menu`, half `POST …/orders` (takeaway, 1–4 random lines, idempotency key), 15 s warm-up at a third of the rate, then 60 s measured. Errors 0 % and 0 dropped iterations in every row below.
- **Statements:** `test/golden-restaurant.e2e-spec.ts` (FND-0a budgets, now on a back-filled business so the rows path is what's counted) and `test/catalog-reads.e2e-spec.ts` (every core read).

## Runs

p50 / p95 / p99 in ms.

| Run | `GET menu` | `POST orders` |
|---|---|---|
| json 100 (b) | 5.3 / 7.6 / 11.6 | 11.8 / 15.1 / 19.0 |
| rows 100 (b) | 5.3 / 7.2 / 12.3 | 12.4 / 15.4 / 20.6 |
| json 100 (c) | 5.3 / 7.6 / 11.4 | 11.9 / 15.3 / 19.0 |
| rows 100 (c) | 5.2 / 7.2 / 15.6 | 12.4 / 15.6 / 27.5 |
| json 140 (a) | 5.5 / 8.8 / 20.7 | 11.3 / 16.8 / 46.3 |
| rows 140 (a) | 5.1 / 7.7 / 23.3 | 12.6 / 16.9 / 50.4 |
| rows 140 (b) | 4.9 / 7.6 / 16.1 | 12.4 / 17.3 / 35.5 |
| json 140 (b) | 5.3 / 8.6 / 14.6 | 11.3 / 16.3 / 32.7 |
| rows 170 (a) | 5.7 / 9.5 / 23.7 | 14.2 / 23.1 / 59.0 |
| json 170 (a) | 6.2 / 10.9 / 23.8 | 13.9 / 22.5 / 58.6 |
| rows 170 (b) | 5.7 / 19.3 / 89.7 | 14.5 / 48.1 / 255.4 |
| json 170 (b) | 6.2 / 12.7 / 32.6 | 14.2 / 28.8 / 80.8 |
| rows 170 (c) | 5.7 / 12.4 / 63.7 | 14.4 / 29.4 / 175.1 |
| json 170 (c) | 6.3 / 14.3 / 32.3 | 14.5 / 33.8 / 82.6 |

- 170 req/s is the knee of one process on this shared 6-core box (k6, Postgres, Redis and the live preview on the same host): single runs swing by tens of percent there (rows (b) vs rows (c)), as the 2026-10-10 doc warns. 250 req/s saturated both paths (p95 1.4 s JSON, 1.7 s rows for `GET menu`; not a meaningful comparison).
- `POST orders` costs about +1 ms at the median (12.4 vs 11.3 ms at 140 req/s): the pricing statement plans and aggregates more than the old JSON row read. p95 stays within the gate.

## The full-menu cache, and what it costs without it

The rows statement for a 300-item menu takes ~3.5 ms in Postgres with a prepared statement (2.4 ms execution, ~1 ms transfer/parse; unprepared it also plans for 2 ms) plus ~1.4 ms of assembly, against ~1.2 ms for the JSON row. Without a cache that was **+62 %** on `GET menu` p95 (100 req/s: 7.2 → 11.7 ms; `CATALOG_MENU_CACHE_SIZE=0`: 11.7 ms again).

So `CatalogReader` caches assembled full menus per process, **validated against the head row on every read** (stamp: head id, revision, rows revision, catalog, menu version, publish and update time; one index read). Every catalog write moves the revision, so a write on any instance is visible on the next read everywhere (e2e: `a catalog write is visible on the very next GET menu`). Entries are deep-frozen, LRU-bounded (`CATALOG_MENU_CACHE_SIZE`, default 200) and expire after `CATALOG_MENU_CACHE_TTL_MS` (60 s). Pricing never reads the cache. The runs above are steady state (menus not edited during the run), i.e. mostly hits; a menu edit costs the next read one miss.

## Not done, on purpose

- **Building the whole `MenuResponse` in SQL** (`json_build_object` down to `modifiers.sizes` and the flattened service fields). The statement aggregates the rows per table and `assembleMenu` (the same function that writes the compat copy) shapes them, so the read equals the copy by construction; moving the shaping into SQL would duplicate it in a second language for no measured gain (assembly is ~1.4 ms of a cache miss).
- **New indexes.** The paged list filters within one catalog (PK prefix), barcode/SKU probe the existing partial UNIQUE indexes, the pricing selection uses the PKs. No migration.
