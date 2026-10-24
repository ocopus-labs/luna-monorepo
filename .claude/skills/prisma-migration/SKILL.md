---
name: prisma-migration
description: Author and apply a Prisma migration in this repo, where the dev DB is drifted and `prisma migrate dev` would destructively reset it. Use whenever apps/api/prisma/schema.prisma changes, or when a migration needs to be written, applied, or recorded.
---

# Prisma migrations under dev-DB drift

## Why the normal command is wrong here

The local dev database has drifted from the migration history. `prisma migrate dev`
responds to drift by offering to **reset** the database, destroying local data. Never
run it (nor `migrate reset` or `db push --force-reset`); no hook blocks it, so the
rule is on you.

Hand-author the SQL instead and record it as applied.

## The four steps

**1. Edit the schema** — `apps/api/prisma/schema.prisma` is the source of truth. Change
it first.

**2. Write the SQL by hand:**
```
apps/api/prisma/migrations/<YYYYMMDDHHMMSS>_<snake_case_name>/migration.sql
```
List the existing migration directories and pick a timestamp later than all of them.
Match the DDL style Prisma itself generates — read a comparable existing migration and
copy its shape rather than inventing syntax.

**3. Regenerate types and apply** (from the repo root; `exec` runs in `apps/api`):
```bash
pnpm --filter api db:generate      # prisma generate
pnpm --filter api exec prisma7 db execute --file prisma/migrations/<dir>/migration.sql --schema prisma/schema.prisma
```

**4. Record it as applied** so the history stays consistent:
```bash
pnpm --filter api exec prisma7 migrate resolve --applied <YYYYMMDDHHMMSS>_<snake_case_name>
```

## Writing the SQL

- **Additive by default** — nullable columns, new tables, new indexes.
- A `NOT NULL` column on an existing table needs a default, or a backfill `UPDATE`
  written into the same migration *before* the constraint is added.
- **Renames**: write `ALTER TABLE … RENAME COLUMN …`. Prisma's own diff would emit
  drop+add and lose the data.
- **Destructive statements** (`DROP TABLE`, `DROP COLUMN`, narrowing `ALTER TYPE`)
  need explicit confirmation. State exactly what data is lost.
- **New business-data tables** need a `businessId` field (`@map("business_id")` on a new
  table; tables from before FND-1b still map to `restaurant_id`), its foreign key to `Business`, and an
  index on it — every query will filter on it. Also index status/date columns that
  dashboards will filter or sort by.

## Known failure

`prisma generate` (`pnpm --filter api db:generate`, also a dependency of turbo's
`build`/`typecheck`/`test`) fails on Windows with a locked query-engine DLL when the API
dev server is running. **Do not kill the server.** Either ask the user to restart it
themselves (`! pnpm --filter api start:dev`), or proceed and flag that the generated types are
stale.

## Always report

Migrations here are **authored but not applied to staging or production**. Say so
explicitly in your summary and in the PR description — otherwise a deploy ships code
against a schema that does not exist yet.
