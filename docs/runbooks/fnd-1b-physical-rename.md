# Runbook: FND-1b physical rename (`restaurants` → `businesses`, `restaurant_id` → `business_id`)

Migration: `apps/api/prisma/migrations/20261212100000_physical_business_rename/`
(`migration.sql` forward, `rollback.sql` reverse). Plan: `tmp-inv/foundations-plan.md`
§10 "Amendment to Phase 1" → New FND-1b.

**Status: rehearsed on `pos_test` only. Not applied to the dev DB `pos`, staging or
prod.** Running it on `pos` needs the user's explicit OK; staging/prod need an announced
maintenance window.

## What it does

One transaction, metadata only (no row is rewritten or copied, ~70 ms on pos_test with
1.9 M rows):

- `ALTER TABLE restaurants RENAME TO businesses`;
- `restaurant_id` → `business_id` on 119 tables (118 Prisma models + the SQL-only
  `_inventory_backfill_report`);
- 313 index/constraint names renamed to the names Prisma generates for the new schema
  (6 of them re-truncate at 63 characters), then every other index/constraint still
  carrying the old names (SQL-only FKs and partial indexes, CHECKs, PG 18 named
  NOT NULL constraints, names that drifted on long-lived databases) by the same
  segment rule;
- trigger `change_log_restaurants_settings` → `change_log_businesses_settings`;
- `CREATE OR REPLACE` of the 11 functions whose bodies name the column:
  `change_log_row_by_id`, `change_log_floor_area`, `change_log_stock_state`,
  `change_log_member`, `change_log_settings`, `audit_chain_seal`, `audit_chain_verify`,
  `audit_chain_purge`, `audit_logs_guard`, `platform_audit_chain_seal`,
  `platform_audit_chain_verify`. Signatures, owners, `SECURITY DEFINER`, `search_path`
  and grants are unchanged.
- The audit hash functions `audit_log_row_hash` / `platform_audit_row_hash` are **not**
  touched: they hash positional values, never column names, so rows sealed before the
  migration verify after it.
- It refuses to run twice (guard on the table names) and fails the transaction if any
  `restaurant_id` column, `restaurant*` index/constraint/trigger or function body is left.

Stored JSON keys are unchanged on purpose: audit `details`, queue payloads, offline
payloads, and the Dodo/Razorpay billing metadata key `restaurant_id` (live subscriptions
echo it back). Wire aliases (`restaurantId` in DTOs) stay until FND-3.

## Why it is stop-the-world

API code from before this PR queries `restaurant_id` / `restaurants`; it breaks the moment
the migration commits. Code from this PR breaks on a database that hasn't been migrated.
Prepared statements are on by default (perf PR 3), so even the new build must start on
fresh connections: a cached plan from before the rename fails once with
`cached plan must not change result type` (or "column does not exist").

## Before the window

1. The PR is merged to `dev` (or the build to run is checked out) and built:
   `pnpm turbo run build --filter=api --filter=web`.
2. Free disk for a full dump (pos_test's was 214 MB for 1.9 M rows).
3. Announce the window (staging/prod). For `pos`: the live preview and the tablet APK
   (backend.rohitk06.in) are down for the duration; ~2 minutes.

## Steps (exact commands for the dev DB `pos`; run only with the user's OK)

All from Git Bash. `PG=/c/Program\ Files/PostgreSQL/18/bin`. The URL is read from
`apps/api/.env` and never printed. For staging/prod use that environment's
`DIRECT_DATABASE_URL` (never PgBouncer) and its process manager instead of `taskkill`.

```bash
set -euo pipefail
PG="/c/Program Files/PostgreSQL/18/bin"
API=/d/ocopus/backend/.claude/worktrees/serve/apps/api   # the checkout of the FND-1b build
MIG=20261212100000_physical_business_rename
export DATABASE_URL="$(grep -E '^DATABASE_URL=' /d/ocopus/backend/apps/api/.env | head -1 | cut -d= -f2- | tr -d '"')"
case "$DATABASE_URL" in */pos|*/pos\?*) ;; *) echo "not pos"; exit 1;; esac
U="${DATABASE_URL%%\?*}"            # psql/pg_dump don't take ?schema=
TS=$(date +%Y%m%d-%H%M)

# 1. Stop EVERY process that talks to the database: the preview API (:3000) and any
#    other API/worker started from another worktree. Nothing may hold a connection.
for pid in $(netstat -ano | awk '$2 ~ /:3000$/ && $4 == "LISTENING" {print $5}' | sort -u); do taskkill //PID "$pid" //F; done
"$PG/psql" "$U" -XAtc "SELECT pid, application_name, state FROM pg_stat_activity
  WHERE datname = current_database() AND pid <> pg_backend_pid()"
#    → must print nothing (terminate leftovers with pg_terminate_backend only if you
#      know what they are).

# 2. Dump, and prove the dump is readable.
mkdir -p /d/ocopus/backups
"$PG/pg_dump" -Fc -d "$U" -f /d/ocopus/backups/pos-$TS-fnd1b.dump
"$PG/pg_restore" --list /d/ocopus/backups/pos-$TS-fnd1b.dump | wc -l

# 3. Parity and audit-chain fingerprints before.
cd "$API"
pnpm exec ts-node scripts/db-parity.ts --db pos --out /d/ocopus/backups/pos-$TS-parity-before.json
"$PG/psql" "$U" -XAt -c "SELECT md5(string_agg(x::text, ',' ORDER BY x::text)), count(*),
  count(*) FILTER (WHERE (x).broken_reason IS NOT NULL)
  FROM (SELECT audit_chain_verify(r.id) AS x FROM restaurants r
        WHERE EXISTS (SELECT 1 FROM audit_logs a WHERE a.restaurant_id = r.id)) s" \
  -c "SELECT platform_audit_chain_verify()" | tee /d/ocopus/backups/pos-$TS-chain-before.txt

# 4. Apply (one transaction) and record it.
pnpm exec prisma7 db execute --file prisma/migrations/$MIG/migration.sql
pnpm exec prisma7 migrate resolve --applied $MIG

# 5. PgBouncer, if one sits in front (staging/prod; not used on the preview):
#    psql -p 6432 pgbouncer -c 'RECONNECT'   (or restart the pgbouncer service)

# 6. Parity and audit chain after: must be identical.
pnpm exec ts-node scripts/db-parity.ts --db pos --out /d/ocopus/backups/pos-$TS-parity-after.json
pnpm exec ts-node scripts/db-parity.ts --compare /d/ocopus/backups/pos-$TS-parity-before.json /d/ocopus/backups/pos-$TS-parity-after.json
"$PG/psql" "$U" -XAt -c "SELECT md5(string_agg(x::text, ',' ORDER BY x::text)), count(*),
  count(*) FILTER (WHERE (x).broken_reason IS NOT NULL)
  FROM (SELECT audit_chain_verify(r.id) AS x FROM businesses r
        WHERE EXISTS (SELECT 1 FROM audit_logs a WHERE a.business_id = r.id)) s" \
  -c "SELECT platform_audit_chain_verify()" | diff /d/ocopus/backups/pos-$TS-chain-before.txt - && echo chain-same
pnpm --filter api db:check-drift   # pos has known pre-existing drift; it must match the
                                   # pre-migration output with the names translated

# 7. Start the new build (the preview: its start script).
cd /d/ocopus/tmp-inv/serve && (nohup bash start-api.sh > api.log 2>&1 &)
#    then the smoke checks: /health 200, sign in, open the POS, place and pay an order,
#    open Analytics home, Admin › Verify integrity.
```

Any difference in step 6 other than the migration row: **stop** and roll back.

## Rollback

With every API process stopped:

```bash
cd "$API"
pnpm exec prisma7 db execute --file prisma/migrations/$MIG/rollback.sql   # also deletes the _prisma_migrations row
# PgBouncer RECONNECT, as in step 5
pnpm exec ts-node scripts/db-parity.ts --db pos --out /d/ocopus/backups/pos-$TS-parity-rolledback.json
pnpm exec ts-node scripts/db-parity.ts --compare /d/ocopus/backups/pos-$TS-parity-before.json /d/ocopus/backups/pos-$TS-parity-rolledback.json
# start the PREVIOUS build (check out the commit before the FND-1b merge, build, start)
```

`rollback.sql` is the exact reverse: previous function bodies, trigger name, the 313
Prisma names, the catch-all names, the columns, the table. On pos_test a schema-only
`pg_dump` after migrate → rollback was identical to the one before the migration.

Last resort: `pg_restore --clean --if-exists -d "$U" /d/ocopus/backups/pos-$TS-fnd1b.dump`
(only after `rollback.sql` failed; it replaces the database's contents).

## Rehearsal on pos_test (2026-10-24)

dump → parity before → migrate → parity after (identical) → rollback → parity (identical,
schema dump identical) → migrate → full unit + e2e suites + offline drill → rollback →
migrate → rollback on the post-test data (parity identical each step) → `pg_restore` of
the starting dump to drop the test rows (parity, chain and schema identical to the start).
Parity digest `0a0fa8a29bb33196cd8792caf01bf506` (151 tables, 1,924,911 rows) before the
tests;
`audit_chain_verify` over 2,303 business chains (334,106 sealed rows) and the platform
chain (225 rows) gave the same result before and after each step. Migrate ~69 ms,
rollback ~68 ms (psql `\timing`, sum of statements). Details in the PR.

## After

- Open branches: rebase, re-run the codemod (`pnpm --filter @ocopus/tool-codemods
  rename-business-id`; on a post-FND-1b schema it also turns a new `@map("restaurant_id")`
  into `@map("business_id")`), then fix raw SQL by hand: `src/lib/db/business-column-names.spec.ts`
  fails on any `restaurant_id` / `restaurants` table left outside migrations.
- New tables use `business_id` (every table does now).
