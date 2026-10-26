/**
 * RX-15: seed the "Trendz Fashion" retail demo on **pos_test** (and nothing
 * else). See docs/runbooks/retail-demo-seed.md for what it builds and the
 * demo logins.
 *
 *   . /d/ocopus/tmp-inv/testdb/use-test-db.sh
 *   pnpm --filter api seed:retail-demo            # seed (no-op if seeded)
 *   pnpm --filter api seed:retail-demo --reset    # delete the demo, seed again
 *   pnpm --filter api seed:retail-demo --purge    # delete the demo only
 *
 * Options: `--concurrency=<1..8>` (outlets sold in parallel, default 4);
 * `--variants=<n>` (RX-41 load test: top every outlet's catalog up to n
 * variants with filler styles that are never sold in the history).
 * The database comes from DATABASE_URL only and must be named `pos_test`
 * (`pos` is refused by name); the URL is never printed. The API's
 * FIELD_ENCRYPTION_KEY / BLIND_INDEX_KEY / BETTER_AUTH_SECRET are read from
 * apps/api/.env (or `RETAIL_DEMO_ENV`) when not set, so the running API can read the customers it
 * writes; no secret is printed. Re-running is idempotent (a complete seed
 * of the same version is left alone); `--reset` deletes only the demo's own
 * outlets, franchise and audit rows (fixed ids, `trendz-` slugs).
 */
import { join } from 'node:path';
import dotenv from 'dotenv';
import { Logger } from '@nestjs/common';

// Keys from apps/api/.env, never the database: DATABASE_URL must already be set.
// RETAIL_DEMO_ENV names another env file (e.g. the main checkout's from a
// worktree). Only DATABASE_URL as set by the caller is ever used.
const presetUrl = process.env.DATABASE_URL;
const presetDirect = process.env.DIRECT_DATABASE_URL;
dotenv.config({
  path: process.env.RETAIL_DEMO_ENV || join(__dirname, '..', '.env'),
  quiet: true,
});
if (presetUrl === undefined) delete process.env.DATABASE_URL;
else process.env.DATABASE_URL = presetUrl;
if (presetDirect === undefined) delete process.env.DIRECT_DATABASE_URL;
process.env.MAIL_DELIVERY = 'off';
process.env.RETENTION_ENABLE = '0';

async function main(): Promise<number> {
  // Loaded after the env above is settled.
  const { PrismaService } = await import('src/modules/prisma/prisma.service');
  const { assertDemoDatabase, purgeRetailDemo, seedRetailDemo } =
    await import('./retail-demo/seed');
  try {
    assertDemoDatabase();
  } catch (e) {
    console.error((e as Error).message);
    console.error('  locally: . /d/ocopus/tmp-inv/testdb/use-test-db.sh');
    return 2;
  }
  if (!process.env.FIELD_ENCRYPTION_KEY) {
    console.error(
      'FIELD_ENCRYPTION_KEY is needed (apps/api/.env, or RETAIL_DEMO_ENV) to write customers.',
    );
    return 2;
  }
  const conc = /^--concurrency=(\d)$/.exec(
    process.argv.find((a) => a.startsWith('--concurrency=')) ?? '',
  );
  const variants = /^--variants=(\d+)$/.exec(
    process.argv.find((a) => a.startsWith('--variants=')) ?? '',
  );
  if (variants && Number(variants[1]) > 50_000) {
    console.error('--variants: at most 50000 per outlet.');
    return 2;
  }
  Logger.overrideLogger(['error']);
  const prisma = new PrismaService();
  await prisma.$connect();
  try {
    if (process.argv.includes('--purge')) {
      await purgeRetailDemo(prisma, { users: true });
      console.log('Trendz demo removed.');
      return 0;
    }
    const out = await seedRetailDemo(prisma, {
      reset: process.argv.includes('--reset'),
      concurrency: conc ? Math.min(8, Math.max(1, Number(conc[1]))) : 4,
      variants: variants ? Number(variants[1]) : undefined,
      log: (l) => console.log(`  ${l}`),
    });
    console.log(
      `${out.seeded ? 'Seeded' : 'Already seeded'} in ${out.seconds.toFixed(1)} s: ${JSON.stringify(out.counts)}`,
    );
    return 0;
  } finally {
    await prisma.$disconnect();
  }
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    // Error name + message only: never a query with parameters.
    const err = e as {
      name?: string;
      message?: string;
      code?: string;
      stack?: string;
    };
    console.error(
      `seed-retail-demo failed: ${err.name ?? 'Error'} ${err.code ?? ''} ${(err.message ?? '').split('\n').slice(-3).join(' ')}`,
    );
    // RETAIL_DEMO_DEBUG: where it failed (code frames only, never values).
    if (process.env.RETAIL_DEMO_DEBUG)
      console.error(
        (err.stack ?? '')
          .split('\n')
          .filter((l) => /^\s+at /.test(l) && !l.includes('node_modules'))
          .slice(0, 12)
          .join('\n'),
      );
    process.exit(1);
  },
);
