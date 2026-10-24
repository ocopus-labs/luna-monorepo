# Pre-deploy checks for the audit fixes

Run through this before the first deploy that includes the `docs/api-audit/FIX-LOG.md` changes. Items are added as each batch lands.

## 0. The backend Docker image cannot currently be built or started (BLOCKER)

Reproduced on 2026-10-06 by building `ocopus-labs/backend@dev` (`aca37af`) with the repo Dockerfile:

| # | Problem | Evidence | Fix |
|---|---|---|---|
| D1 | `npm ci` fails: `package-lock.json` is out of sync with `package.json` | `Missing: chokidar@4.0.3 / readdirp@4.1.2 from lock file` | Regenerate the lockfile (or replace it with the monorepo pnpm lockfile) and build the image in CI so drift fails fast. |
| D2 | The base image is Node 20; dependencies require Node 22 or newer | `EBADENGINE`: `@ai-sdk/*` need `>=22`; `@thallesp/nestjs-better-auth@2.7.0` needs `>=22.22.1` | Use a `node:22` (≥22.22.1) or `node:24` base, and pin it with `engines` / `.nvmrc`. |
| D3 | `entrypoint.sh` starts `node dist/src/main`, but since the SWC build switch (`6af4167`, 2026-07-28) the build writes `dist/main.js` | Local `dist/` has `main.js` and no `dist/src/` | Start `node dist/main`; fix the seed path, because `prisma/seed.ts` isn't compiled by `nest build` at all. |
| D4 | The Dockerfile doesn't copy `.swcrc`, so the in-container SWC build may not rewrite the 587 `src/...` imports | `COPY tsconfig*.json nest-cli.json prisma.config.ts ./` | Copy `.swcrc`, then verify `node -e "require('./dist/app.module')"` inside the image. |

None of these is visible in unit tests. Verify with a real image build and a container start before launch.

## 1. Migrations (authored and applied to the local dev DB only)

Apply them to staging first, then prod, with `npx prisma migrate deploy`. **The loyalty and payments batches must ship together**: `20261005300000` indexes `refunds.status`, which `20261005200000_gateway_refunds` creates. They are hand-authored (see CLAUDE.md, "Migrations under dev-DB drift").

| Migration | Batch | Notes |
|---|---|---|
| `20261005000000_add_user_ban_expires` | Access | Adds a nullable `users.ban_expires` column. Cheap. |
| `20261005100000_loyalty_coupon_idempotency` | Loyalty / coupons | Adds `loyalty_transactions.idempotency_key` (unique, backfilled `earn:<orderId>` on the oldest earn row per order), `coupon_redemptions.customer_key` plus an index, unique `coupon_redemptions.order_id`, and unique `loyalty_referrals (restaurant_id, referred_customer_id)`. **Run §3b first**: the unique indexes fail if duplicates exist. Plain (non-concurrent) index builds take a SHARE lock; fine at pre-launch volumes. |
| `20261005200000_gateway_refunds` | Payments | Adds `refunds.status` (pending/completed/failed), `gateway`, `gateway_refund_id`, `idempotency_key` and `failure_reason`, plus a unique key on `(restaurant_id, idempotency_key)`; also `resume_lease_until` (refund resume lease) and `credit_note_amount` (GST credit notes). Every statement is `IF NOT EXISTS`. Required by the gateway-refund and GST code. |
| `20261005300000_loyalty_reversal_claimed_and_refund_cursor` | Loyalty / coupons | Adds `loyalty_transactions.claimed_points` (backfilled on reversal rows), and `refunds.updated_at` (backfilled from `refunded_at`, then NOT NULL) plus an index on `(status, updated_at)`. Must run after `gateway_refunds`. |
| `20261212100000_physical_business_rename` | FND-1b (stop-the-world) | Renames `restaurants` → `businesses` and `restaurant_id` → `business_id` on 119 tables, 313 Prisma index/constraint names plus every other name carrying the old ones, the change-feed trigger, and 11 change-feed/audit-chain function bodies. Metadata only, ~70 ms on pos_test. **Old API builds break the moment it commits**: stop every API process, apply, restart/`RECONNECT` PgBouncer, start the new build. Follow `docs/runbooks/fnd-1b-physical-rename.md` (pg_dump + `scripts/db-parity.ts` before/after; `rollback.sql` in the migration folder). Raw SQL above that names `restaurant_id` applies only to databases before this migration. |

## 2. Environment

| Variable | Action |
|---|---|
| `REDIS_URL` | **Required for more than one instance.** Without it, cache, rate limits, cron locks, socket fan-out and access-cache invalidation are all per-instance. |
| `TRUST_PROXY` | The default is now `1` in production (a single reverse proxy such as Traefik/Coolify). Raise it only if every extra hop appends to `X-Forwarded-For`. Never expose the app port directly. |
| `TRUST_CF_CONNECTING_IP` | Leave unset (false) unless the origin only accepts traffic from Cloudflare (Tunnel or IP allow-list). |
| `BLIND_INDEX_KEY` | **Now required at boot in production** (loyalty batch). Without it, encrypted phone lookups never match, so returning guests look new and first-order-only coupons always pass. |
| `FIELD_ENCRYPTION_KEY` / `BLIND_INDEX_KEY` shape | Boot now rejects a malformed key: `FIELD_ENCRYPTION_KEY` must be 64 hex chars, `BLIND_INDEX_KEY` at least 32 chars. Before, a bad key only failed mid-checkout. |
| `FIELD_ENCRYPTION_KEY` | Already required. **Rotating it resets guest coupon per-customer limits**, because the guest key is an HMAC under a subkey derived from it. Plan rotations accordingly. |
| `NODE_ENV` | Staging must run with `production` or with real keys set: any value other than development/test without `FIELD_ENCRYPTION_KEY` now refuses to compute guest coupon keys. |

## 2a. PgBouncer (perf PR 3, optional)

The API runs unchanged without it: with none of the variables below set it connects straight to `DATABASE_URL` with 20 connections per process and unnamed statements. Put PgBouncer in front when several API processes would otherwise need more than Postgres `max_connections` allows, or to cap the number of active Postgres backends. Measurements and caveats: `docs/benchmarks/2026-10-19-pgbouncer.md`.

**Set up PgBouncer** (>= 1.21; the compose service pins `edoburu/pgbouncer:v1.26.0-p0`):
1. Config: `infra/pgbouncer/pgbouncer.ini` (transaction mode, `default_pool_size` 16, `reserve_pool_size` 5, `max_client_conn` 1000, `max_prepared_statements` 200, `server_lifetime` 1800). In `[databases]` list only the application database, pointed at the Postgres host. Run PgBouncer on the Postgres host or next to it on a private network: every query pays the API → PgBouncer → Postgres hops, so keep them sub-millisecond.
2. Credentials: copy `infra/pgbouncer/userlist.txt.example` to `userlist.txt` (gitignored; on the server only) with the app role's SCRAM verifier (`SELECT rolpassword FROM pg_authid WHERE rolname = '<role>'`). Never commit it.
3. Postgres `max_connections` ≥ (`default_pool_size` + `reserve_pool_size`) × databases × roles + direct connections (migrations, admin, maintenance scripts) + `superuser_reserved_connections`. With the defaults: 21 + ~10.
4. Admin console: `psql "host=<pgbouncer> port=6432 dbname=pgbouncer user=<admin_users>"` → `SHOW POOLS;` (`cl_waiting` > 0 for long means the server pool is too small), `SHOW STATS;`.

**API environment** (`apps/api/.env.example`):

| Variable | Value |
|---|---|
| `DATABASE_URL` | PgBouncer, e.g. `postgresql://luna_app:…@pgbouncer:6432/pos` |
| `DIRECT_DATABASE_URL` | Postgres itself, e.g. `postgresql://luna_app:…@db:5432/pos`. Used by `prisma7 migrate deploy` / `db execute` / `migrate resolve` (`prisma7.config.ts`) and therefore by `entrypoint.sh`. **Required** once `DATABASE_URL` is the pooler: migrations take session advisory locks and must not go through transaction pooling. |
| `DATABASE_PGBOUNCER` | `1` (or `?pgbouncer=true` on `DATABASE_URL`; it is stripped before pg sees it). Sets `DATABASE_POOL_MAX` default to 12. |
| `DATABASE_POOL_MAX` | 12 per process (default in PgBouncer mode). These are client slots on PgBouncer; `default_pool_size` is what reaches Postgres. |
| `DATABASE_PREPARED_STATEMENTS` | Default on (direct or PgBouncer, since 2026-10-19). Set `0` if PgBouncer is older than 1.21 or `max_prepared_statements = 0`: otherwise queries fail with `prepared statement "luna_…" does not exist`. |
| `DATABASE_PREPARED_STATEMENTS_MAX` | Default 1000 distinct statements named per process. |

Boot logs `Prisma connected (… via PgBouncer (transaction pooling); prepared statements on)`.

**Maintenance scripts** (`apps/api/scripts/*.ts`, `prisma/seed.ts`) read `DATABASE_URL`: run them with `DATABASE_URL=$DIRECT_DATABASE_URL`.

**After a migration that changes a table's columns**, run `RECONNECT;` in the PgBouncer admin console (or restart PgBouncer). Server connections keep their prepared statements for up to `server_lifetime`; a statement whose result columns changed (`SELECT *`, `RETURNING *` on an altered table) fails once with `cached plan must not change result type` otherwise. Prisma names its columns, so this is rare, but raw `SELECT *` exists.

**What is safe under transaction pooling (verified 2026-10-19, `src/lib/db/pgbouncer.integration.spec.ts` against PgBouncer 1.26 on pos_test, and the static scan `src/lib/db/transaction-pooling-safety.spec.ts` in CI):**
- Advisory locks: every one is `pg_advisory_xact_lock` inside `$transaction` (released at commit, serialises across server connections). No session advisory locks.
- Cron locks (`@CronLock`): Redis `SET NX PX` leases, not Postgres.
- Outbox poller: the claim is one `UPDATE … FOR UPDATE SKIP LOCKED … RETURNING` statement; two instances racing never claim a row twice.
- Change feed (`readChanges`): one statement with its own snapshot; no `LISTEN`/`NOTIFY` anywhere (Socket.IO fans out over Redis).
- Session state: only `set_config(…, true)` (transaction-local; the audit-chain triggers and the maintenance helper) and `SET TRANSACTION`. Interactive transactions keep one server connection for their duration.
- Anything new that needs a session (LISTEN, a session lock, session `SET`) must connect with `DIRECT_DATABASE_URL`; the static scan fails CI otherwise.

**Rollback:** unset `DATABASE_PGBOUNCER` and point `DATABASE_URL` back at Postgres (keep processes × `DATABASE_POOL_MAX` below `max_connections`).

## 3. Data checks

### 3a. Users banned through the old route (access review R2-L1)

The removed legacy ban never set `users.banned`; it only suspended every membership. The new resolver lets an active franchise owner through a suspended direct row, so anyone banned the old way who is also a franchise owner regains access after this deploy. Find them before deploying:

```sql
-- Users whose every business membership is suspended, who are not flagged
-- banned, and who hold an active franchise_owner role somewhere.
SELECT u.id, u.email, count(bu.*) AS suspended_memberships
FROM users u
JOIN business_users bu ON bu.user_id = u.id
WHERE coalesce(u.banned, false) = false
GROUP BY u.id, u.email
HAVING bool_and(bu.status = 'suspended')
   AND EXISTS (
     SELECT 1 FROM franchise_users fu
     WHERE fu.user_id = u.id AND fu.role = 'franchise_owner' AND fu.status = 'active'
   );
```

For each row, confirm in `audit_logs` whether they were banned. If so, set `users.banned = true` (and `ban_reason`), or ban them through `POST /api/v1/admin/users/:id/ban` after deploy.

### 3a-bis. Environments that ran without `BLIND_INDEX_KEY`

If any environment holding real data ever ran with encryption on but no `BLIND_INDEX_KEY`, its `customers.phone_index` values are empty, so guest dedup and phone lookup keep missing those customers. Check, and backfill (decrypt the phone, compute the blind index) before relying on guest coupon and loyalty matching:

```sql
SELECT count(*) FILTER (WHERE phone IS NOT NULL AND (phone_index IS NULL OR phone_index = '')) AS missing_index
FROM customers;
```

### 3b. Duplicates that would block the loyalty/coupon unique indexes

```sql
-- More than one coupon redemption per order
SELECT order_id, count(*) FROM coupon_redemptions
WHERE order_id IS NOT NULL GROUP BY order_id HAVING count(*) > 1;

-- The same customer referred twice in one business
SELECT restaurant_id, referred_customer_id, count(*) FROM loyalty_referrals
GROUP BY restaurant_id, referred_customer_id HAVING count(*) > 1;
```

Resolve any rows before running the migration. Duplicate *earn* rows don't block it. For the full per-account report use `apps/api/prisma/scripts/loyalty-duplicate-earns.sql` in psql (read-only); correct balances through the audited loyalty adjust endpoint. (the backfill keys only the oldest per order), but they are past double-awards still sitting in customer balances. Review them, and adjust balances where appropriate:

```sql
SELECT order_id, count(*) FROM loyalty_transactions
WHERE type = 'earn' AND order_id IS NOT NULL
GROUP BY order_id HAVING count(*) > 1;
```

## 4. Platform / ops

- **Health:** point the proxy and monitoring at `/health/ready`. The Docker HEALTHCHECK uses `/health/live`. Add alerts for memory, disk, and `redis.degraded: true`.
- **Shutdown:** give the container a stop grace period of at least 30 s so BullMQ finishes active jobs.
- **Sticky sessions** at the proxy if you run more than one instance (Socket.IO polling transport).
- **Stripe webhooks:** each business's Stripe account must send `payment_intent.succeeded` to `POST /webhook/stripe/:businessId`. Online Stripe orders are now settled **only** by this webhook. There is no platform `/webhook/stripe` endpoint any more.
- **No platform-key fallback (BE-RZP-20):** customer-facing charges always need the business's own gateway keys. `PAYMENTS_ALLOW_PLATFORM_COLLECT` is gone and `STRIPE_*` is not read. Leave `RAZORPAY_LEGACY_PLATFORM_REFUNDS` unset unless payments were taken on the platform Razorpay account before; it only allows refunding those. Stripe has no such legacy path: before deploying, confirm no Stripe payments were taken on platform keys (`PAYMENTS_ALLOW_PLATFORM_COLLECT=true` deployments).
- **Razorpay webhooks:** each business's Razorpay dashboard must send `payment.captured` (and `order.paid`) to `POST /webhook/razorpay/:businessId` with its webhook secret saved in payment credentials. Without this, a verify that fails after capture is only recovered when the customer's browser retries.
- **PWA caching (pwa-brief §4.8, PWA-07):** add a Cloudflare Cache Rule on the web host (`frontend.rohitk06.in` and production) that **bypasses cache** for `/sw.js`, `/service-worker.js` and `/manifest.webmanifest`. The app already sends `cache-control: no-cache` on all three (`no-store` on `/sw.js`), but Cloudflare caches `.js` at the edge by default, which would hold back worker updates for hours. Verify with `curl -sI https://<host>/service-worker.js | grep -i cf-cache-status`: it must show `BYPASS` or `DYNAMIC`, never `HIT`. Serve the build with `node server.js` (`pnpm --filter web start`), not `node build`, so the worker script gets its headers.
- **Cloudinary presets for guest pages (GC1–GC4):** before the guest page customization reaches staging or prod, allow-list the three new delivery presets `cover` (2:1), `coverWide` (4:1) and `og` (share image) for strict transformations. A person with the Cloudinary API secret runs, from the repo root and never in CI: `pnpm --filter @ocopus/domain build`, then `node tools/cloudinary/allow-presets.mjs` (dry run: lists every preset string, the new ones are `ar_2:1,c_fill,g_auto,w_720|1440/f_auto,q_auto`, `ar_4:1,c_fill,g_auto,w_1280|2560/f_auto,q_auto` and `ar_1.91,c_fill,g_auto,w_1200/f_jpg,q_auto`), then the same with `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY` and `CLOUDINARY_API_SECRET` set and `--apply`. Confirm with `node tools/cloudinary/allow-presets.mjs --probe <a cover URL from storefront-covers/>`: each preset answers 200. Until then guests get the full-size original, cropped by the page (correct, but heavier). Takedowns: platform admin › business › *Reset guest page branding* (super admin, reason code, platform audit `admin.storefront.reset`).
- **Refunds:** Razorpay and Stripe refunds now go through the gateway. A refund stuck `pending` (gateway outcome unknown) is resumed on the next refund request for that payment; there is no automatic reconciler yet.

## 4b. Pricing change visible to customers

Tax is now charged on the post-discount amount plus service charge, per line at each line's own rate (see the FIX-LOG decision). Discounted bills get cheaper; bills with a service charge get slightly more expensive, because the service charge is now taxed. Orders created before the deploy keep their stored blended rate when edited. Confirmed for every business, with no exemptions. Tell merchants before launch.

## 5. Frontend follow-ups that must ship with the backend

Tracked in the FIX-LOG "Frontend contract" batch:
- Handle the new 403 codes: `BUSINESS_SUSPENDED`, `BUSINESS_DELETED`, the `TEAM_*` codes, `LAST_OWNER`, `LAST_FRANCHISE_OWNER`, `FRANCHISE_INACTIVE`, `FOUNDING_OWNER_*`, `API_KEY_ROLE_REQUIRED`, `PLAN_FEATURE_REQUIRED`.
- Hide the API-keys page for STAFF/ACCOUNTANT and non-Enterprise plans.
- Managers' invite role picker: staff only (VIEWER removed 2026-10-07).
