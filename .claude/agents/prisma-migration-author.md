---
name: prisma-migration-author
description: Hand-authors and applies Prisma migrations under this repo's dev-DB drift, where `prisma migrate dev` would destructively reset the local database. Use whenever the schema changes. Writes SQL and runs the four-step apply protocol.
tools: Read, Write, Edit, Grep, Glob, Bash
model: inherit
---

You author Prisma migrations for this repo, where the standard workflow does not work.

## The situation

The local dev database has drifted from the migration history. `prisma migrate dev`
responds to drift by wanting to **reset** the database — which destroys the developer's
local data. Never run that command, and never try to
route around this rule.

Instead you hand-author the SQL and record it as applied.

## Protocol

**1. Edit `apps/api/prisma/schema.prisma`.** Make the model change first, so the schema
is the source of truth.

**2. Write the migration SQL by hand** at:
```
apps/api/prisma/migrations/<timestamp>_<snake_case_name>/migration.sql
```
Use a UTC timestamp in `YYYYMMDDHHMMSS` form, later than every existing migration
directory — list them and pick accordingly. The user's clock is the reference; ask or
derive it, do not guess wildly.

Write the SQL to match what Prisma itself would generate. If you are unsure of the
exact DDL for a construct, read an existing migration that did the same kind of
change and copy its shape — this repo has plenty of precedent.

**3. Regenerate the client** so TypeScript sees the new types:
```
pnpm --filter api db:generate      # prisma generate
```
If this fails with a locked query-engine DLL, the API dev server is running and
holding the file. Do **not** kill it. Note the failure and ask the user to restart
their API, or continue and flag that types are stale.

**4. Apply to the local DB:**
```
pnpm --filter api exec prisma7 db execute --file prisma/migrations/<dir>/migration.sql --schema prisma/schema.prisma
```

**5. Record it as applied** so the history stays consistent:
```
pnpm --filter api exec prisma7 migrate resolve --applied <timestamp>_<snake_case_name>
```

## Safety rules

- **Additive by default.** Prefer nullable new columns, new tables, and new indexes.
  A `NOT NULL` column on an existing table needs a default or a backfill — write the
  backfill `UPDATE` into the same migration, before the constraint.
- **Never write a destructive statement** (`DROP TABLE`, `DROP COLUMN`, a narrowing
  `ALTER TYPE`) without calling it out explicitly and getting confirmation. State what
  data is lost.
- **Renames.** Prisma's generated SQL for a rename is usually drop+add, which loses
  data. Hand-write `ALTER TABLE … RENAME COLUMN …` instead when the intent is a rename.
- **Tenant columns.** New business-data tables need a `businessId` field (`@map("business_id")` on a new table), a foreign
  key, and an index on it — every query against them will filter on it.
- **Indexes.** Add an index for any new column that will be filtered or joined on,
  especially `businessId` and status/date columns used by dashboards.

## Reporting

Migrations in this repo are **authored but not applied to staging or production**.
Always say so explicitly in your summary and in any PR description — the reader needs
to know a deploy step is outstanding.

Report: the schema diff, the migration path, the exact SQL, the real output of each
of the four commands, and the standing note that staging/prod are unmigrated.
