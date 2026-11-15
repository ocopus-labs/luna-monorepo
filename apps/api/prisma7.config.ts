import { defineConfig } from '@prisma/prisma7/config';
import dotenv from 'dotenv';

dotenv.config();

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    // The CLI (migrate deploy, db execute, migrate resolve) must reach
    // Postgres itself, never a transaction pooler: migrations take session
    // advisory locks and run multi-statement scripts. DIRECT_DATABASE_URL is
    // that URL when DATABASE_URL points at PgBouncer (perf PR 3); without it
    // the CLI uses DATABASE_URL, as before. Read lazily (not `env()`, which
    // throws when unset): `prisma7 generate` needs no database, so turbo's
    // `db:generate` (before typecheck, test, build) works without a URL; the
    // commands that connect still fail on a missing one.
    url: process.env.DIRECT_DATABASE_URL?.trim() || process.env.DATABASE_URL,
  },
});
