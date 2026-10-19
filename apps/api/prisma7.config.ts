import { defineConfig, env } from '@prisma/prisma7/config';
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
    // the CLI uses DATABASE_URL, as before.
    url: process.env.DIRECT_DATABASE_URL?.trim() || env('DATABASE_URL'),
  },
});
