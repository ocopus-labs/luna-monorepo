# Audit-log integrity

**Compliance PR-6.** Migration `20261126100000_breach_readiness`. Code lives in `apps/api/src/modules/audit-integrity` and the e2e test is `apps/api/test/audit-chain.e2e-spec.ts`.

**Why.**
- DPDP Rules 2025 Rule 6(1)(c) and (e) require logs that let us detect and investigate unauthorised access, kept for a year. Rule 8(3) applies the same one-year minimum to the logs of processing.
- CERT-In Direction (iv) requires ICT logs kept securely for 180 days.
- Restaurants' DPAs will ask how we know our audit trail hasn't been edited.

## What it does

| Control | How |
|---|---|
| **Tamper evidence** | Each business's `audit_logs` rows form one SHA-256 hash chain (`chain_seq`, `prev_hash`, `hash`). `platform_audit_logs` is one chain of its own. |
| **Append-only** | Trigger `audit_logs_guard` on `audit_logs`:<br>• **INSERT** clears any chain values the writer sent.<br>• **UPDATE** is refused (`AUDIT_APPEND_ONLY`), except the sealer setting the chain columns once.<br>• **DELETE** is refused (`AUDIT_IN_TERM`) unless the row is sealed and older than **one year**.<br>• **TRUNCATE** is refused.<br>`platform_audit_logs` was already append-only. It now lets the sealer set its chain columns, and refuses everything else as before. |
| **No cascade** | `audit_logs.business_id` (`restaurant_id` before FND-1b) is `ON DELETE RESTRICT` (it was `CASCADE`). A business can't be hard-deleted while it has audit rows, and its rows can't be deleted inside the term, so a business can't be hard-deleted for a year after its last audited action. No API path hard-deletes a business today: `business.delete` is a soft delete (status). The retention and offboarding engine (PR-3) purges rows past the term first, then the business. |
| **Erasure doesn't rewrite audit rows** | Compliance PR-1's tombstone: `anonymizeUser` keeps the `users` row anonymised and never touches `audit_logs`. `test/staff-erasure.e2e-spec.ts` passes with the guard on, so it would fail if erasure issued an UPDATE. A hard `DELETE FROM users` of someone with audit rows now fails clearly: the FK's `SET NULL` is an UPDATE the guard refuses. |
| **Franchise audit (RX-34)** | `franchise_audit_logs` holds one row per franchise mutation (brand, outlets, members, area scopes, brand catalog; `details` ids and enums only, filtered by `franchiseAuditDetails`). Same rules: trigger `franchise_audit_logs_guard` (append-only, seal once, delete only sealed rows past one year, `luna.audit_maintenance` for the owner), TRUNCATE refused, one chain per franchise (`franchise:<id>` in `audit_chain_heads`), sealed by `franchise_audit_chain_seal` in the same every-minute `sealPending` tick and walked by `franchise_audit_chain_verify` (`AuditChainService.verifyFranchise`). No FKs: the history outlives the brand row. Its one-year purge sweep is a follow-up. Tests: `test/franchise-hq-core.e2e-spec.ts`. |
| **Intents are appended** | The MCP and assistant `completeIntent` used to UPDATE the intent row's `details.status`. It now appends `<action>.outcome` with `details.intentId`. |

### Sealing (off the hot path)

- Rows are sealed **after** they commit, never in the inserting transaction.
- A chain needs a strict order. Sealing inside the insert would mean a per-business lock held until commit, which would serialise every order and payment transaction of a business behind its audit insert. Perf PR 1 measured that long interactive transactions are what saturate the pool.
- What runs instead:
  - **Every minute**, `AuditChainService.sealPending` (cron, under `CronLock`) calls `audit_chain_seal(business, 1000)` for each business with unsealed rows, using the partial index `audit_logs_unsealed_idx`. It then calls `platform_audit_chain_seal`.
  - Each call takes a transaction-scoped advisory lock on that chain, so two API instances, or the cron and an admin's verify, never interleave.
  - It seals oldest first (`created_at, id`). A row that commits late gets the next sequence number. The chain order is `chain_seq`, not `created_at`.
- **The window:** a row is unsealed for up to about a minute. The guard still refuses any edit to it, because UPDATE is only allowed when nothing but the chain columns changes.

### Hashing

The SQL function `audit_log_row_hash(…)` computes:

```
sha256( 'luna-audit-v1' | f(prev_hash) | f(chain_seq) | f(id) | f(business_id)
        | f(user_id) | f(action) | f(resource) | f(resource_id)
        | f(details::text) | f(ip_address) | f(user_agent)
        | f(created_at as YYYY-MM-DDTHH24:MI:SS.MS) )
```

The hash takes positional values, never column names: FND-1b's physical
rename (`restaurant_id` → `business_id`, migration
`20261212100000_physical_business_rename`) left `audit_log_row_hash` and
`platform_audit_row_hash` untouched, and rows sealed before it verify after
it (rehearsed on pos_test: 2,303 business chains and the platform chain gave
the same `audit_chain_verify` results before and after).

- `f(v)` is `<length>:<value>`, and NULL is `-`. Length-prefixing means no value can shift a field boundary.
- `details::text` is Postgres's canonical jsonb text (keys sorted).
- The genesis `prev_hash` is 64 zeros.
- The platform chain is the same with its own columns and `'luna-platform-audit-v1'`.
- Changing the format means a new version tag.

### Verifying

- **Admin › Businesses › {business} › Audit › Verify integrity** calls `POST /admin/audit-chain/businesses/:id/verify`.
- **Admin › Audit log › Verify integrity** calls `POST /admin/audit-chain/platform/verify`.
- Each check seals what's pending, then runs `audit_chain_verify()`. That walks the chain from its anchor and returns the **first broken row** with a reason:

| Reason | Meaning |
|---|---|
| `hash_mismatch` | This row was changed after sealing |
| `prev_hash_mismatch` | This row doesn't follow the previous one |
| `sequence_gap` | A row before this one was deleted |
| `partial_seal` | Chain columns are half set |
| `head_mismatch` | The newest rows were deleted, or the head was rewritten (reports the last good row) |

- Each run writes an `admin.audit_chain.verify` platform audit row.
- A failure is logged at ERROR. Treat it as a **Sev 2 incident** (runbook §1).

### Anchors (outside the database)

- A chain alone doesn't stop someone with full database access from rewriting every row and recomputing every hash.
- So each hour `AuditChainService.logAnchors` logs one line per chain head that moved: `audit chain anchor business:<id> seq=<n> hash=<h>`. The line holds ids and hashes only.
- Those lines go to the log store (180 days hot, at least a year in total; `cert-in-hygiene.md` §2), where the database can't reach them.
- To audit a business at a past point in time, compare the stored anchor with `audit_logs` at that `chain_seq`.
- **Later option:** HMAC the chain with a key held outside the database. Not done, because it needs a key-management story (PR-2).

### Retention purge (PR-3)

- The purge path is `SELECT audit_chain_purge(<business id>, <cut-off>)`. It deletes the longest prefix of that business's chain that is entirely older than the cut-off, so what remains still starts right after the anchor.
- The guard refuses any row inside the one-year term, which fails the whole call (`AUDIT_IN_TERM`). A row-level trigger moves `audit_chain_heads.anchor_*` to the newest purged row, and verification restarts there.
- A plain `DELETE` of sealed rows past the term is also accepted by the guard, for the owner. With the role split the retention role has no DELETE grant, only `EXECUTE` on the purge. Deleting an old row from the middle of a chain leaves a gap the verifier reports.
- **Never UPDATE audit rows to redact them.** Delete whole rows past the term. The PR-1 leftover "audit IP/UA until PR-3" means deletion, not nulling.

### What stays for the term (erasure exception)

- `audit_logs.ip_address`, `user_agent`, `user_id` (pointing at the anonymised tombstone) and `details` (already redacted of contact keys by the PR-1 extension) can't be changed or deleted for one year.
- The basis is DPDP Rules 2025 Rule 6(1)(e) and Rule 8(3) (logs kept a year) and CERT-In direction (iv). Name this exception in the privacy notice and DSR replies (PR-4/PR-5) **[legal]**.
- Free text that enters an audit row must be scrubbed first. The MCP/assistant outcome `error` goes through `scrubContactDetails` (emails and phone-like runs removed, 200 characters).
- `audit_logs.user_id` keeps its `ON DELETE SET NULL` FK. A hard delete of a user with audit rows therefore fails with `AUDIT_APPEND_ONLY`, which is what we want. No code hard-deletes users: PR-1 erasure and the admin delete both update in place.

## Database roles (staging/production, optional script)

`docs/compliance/sql/audit-roles.sql` splits the database powers.

| Role | Can |
|---|---|
| owner (migrations, e.g. `luna_owner`) | Everything. Owns the tables, triggers and the `SECURITY DEFINER` functions. Used only by `migrate deploy` and break-glass. |
| `luna_app` (the API's `DATABASE_URL`) | Normal DML on business tables. On `audit_logs` and `platform_audit_logs`: **INSERT and SELECT only**. No UPDATE, DELETE or TRUNCATE. It seals and verifies only through `audit_chain_seal` / `audit_chain_verify` (definer functions). |
| `luna_retention` (the PR-3 purge job) | SELECT on `audit_logs` and EXECUTE on `audit_chain_purge`. No direct DELETE. The guard still limits the purge to sealed rows past the term. |

With the split in place:
- the app can't edit or delete audit rows even if SQL injection or a code bug tried;
- `SET luna.audit_maintenance = 'on'` does nothing for it: the guard honours it only when the session's login role owns the table, and the app has no UPDATE or DELETE privilege anyway. Only the sealer, which sets `luna.audit_sealing` inside its own definer function, may write chain columns. The definer functions are `REVOKE`d from `PUBLIC`;
- only the owner can disable the triggers.

**Not applied to the dev database `pos`**, where the app connects as the table owner. There the guard and the chain are the protection, and `luna.audit_maintenance` exists for test cleanup (`apps/api/test/helpers/audit-maintenance.ts`, `pos_test` only).

### Applying it (ops)

1. Create the roles with passwords from the secrets manager (the script takes them as `psql` variables). Nothing is hard-coded.
2. Run the script as the owner: `psql "$OWNER_URL" -v app_password=… -v retention_password=… -f docs/compliance/sql/audit-roles.sql`.
3. Point the API's `DATABASE_URL` at `luna_app`. Keep the owner URL only for `prisma7 migrate deploy`.
4. Smoke test as `luna_app`: an order write still works, and `UPDATE audit_logs …` fails with `permission denied`.
5. Re-run the script after each migration that adds tables (it re-grants DML on new tables to `luna_app`), or set default privileges (the script does both).

## Status by database

| Database | Migration | Backfill (sealed at migration) |
|---|---|---|
| `pos_test` | applied + recorded 2026-10-17 | 30,347 audit rows in 363 business chains (+1 platform chain, 43 rows); all verified |
| `pos` (dev) | applied + recorded 2026-10-17 | 573 audit rows in 9 business chains; 266 platform rows |
| staging / production | **not applied** | Runs in the migration (batched 5,000 rows per call, idempotent). On a large table expect a few seconds per 100k rows. The partial index is a plain `CREATE INDEX`: on a big live table, create it `CONCURRENTLY` by hand first (same name) and the migration's `IF NOT EXISTS` becomes a no-op. |
