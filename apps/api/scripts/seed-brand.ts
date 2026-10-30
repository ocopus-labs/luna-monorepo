/**
 * brand-seed: a complete fictional Indian clothing brand (`BRAND` in
 * scripts/retail-demo/brand-data.ts) owned by an EXISTING account. See
 * docs/runbooks/brand-seed.md.
 *
 *   . /d/ocopus/tmp-inv/testdb/use-test-db.sh
 *   pnpm --filter api seed:brand --owner-email=<pos_test user>   # seed
 *   pnpm --filter api seed:brand --owner-email=… --dry-run       # counts only
 *   pnpm --filter api seed:brand --owner-email=… --verify        # books + GST
 *   pnpm --filter api seed:brand --owner-email=… --purge         # remove it
 *
 * Target: `pos_test` by default. The dev database `pos` only with BOTH
 * `--target=pos` and `--i-have-a-backup`, and DATABASE_URL naming `pos`.
 * The owner (default technicalrohit06@gmail.com) is looked up by email and
 * never created; the seed fails if it doesn't exist. Purely additive: it
 * writes only rows under its own fixed ids and never updates or deletes
 * anything else. Idempotent: a complete seed of this version is left alone.
 * Staff get one random password per seed, written to
 * `<tmp-inv>/brand-seed/logins.txt` (never to the log). The database URL
 * and secrets are never printed.
 */
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import dotenv from 'dotenv';
import { Logger } from '@nestjs/common';

const presetUrl = process.env.DATABASE_URL;
dotenv.config({
  path: process.env.RETAIL_DEMO_ENV || join(__dirname, '..', '.env'),
  quiet: true,
});
// Only DATABASE_URL as the caller set it is ever used (never the file's).
if (presetUrl === undefined) delete process.env.DATABASE_URL;
else process.env.DATABASE_URL = presetUrl;
delete process.env.DIRECT_DATABASE_URL;
// The blind index key the API that reads this database uses. The local
// preview keeps it out of apps/api/.env, in ~/.ocopus-dev-blind-index-key
// (tmp-inv/serve/start-api.sh): without the same key the seeded customers'
// phone search would not find them. Never printed.
if (!process.env.BLIND_INDEX_KEY) {
  const file =
    process.env.BRAND_SEED_BLIND_INDEX_FILE ||
    join(homedir(), '.ocopus-dev-blind-index-key');
  if (existsSync(file)) {
    process.env.BLIND_INDEX_KEY = readFileSync(file, 'utf8').trim();
  }
}

export const DEFAULT_OWNER_EMAIL = 'technicalrohit06@gmail.com';

const arg = (name: string) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : undefined;
};

/** `<ancestor>/tmp-inv/brand-seed` (or BRAND_SEED_OUT), for the logins file. */
function outDir(): string {
  if (process.env.BRAND_SEED_OUT) return process.env.BRAND_SEED_OUT;
  for (let d = __dirname; dirname(d) !== d; d = dirname(d)) {
    if (existsSync(join(d, 'tmp-inv'))) return join(d, 'tmp-inv', 'brand-seed');
  }
  return join(process.cwd(), 'brand-seed-out');
}

type Brand = typeof import('./retail-demo/brand-plan');
type Prisma = import('src/modules/prisma/prisma.service').PrismaService;
type Run = Awaited<ReturnType<Brand['brandRun']>>;

/** The target, or null after saying why it's refused / what's missing. */
async function checkedTarget(): Promise<string | null> {
  const { brandTargetFromProcess } = await import('./retail-demo/guard');
  try {
    const target = brandTargetFromProcess();
    if (process.env.FIELD_ENCRYPTION_KEY) return target;
    console.error(
      'FIELD_ENCRYPTION_KEY is needed (apps/api/.env, or RETAIL_DEMO_ENV) to write customers.',
    );
  } catch (e) {
    console.error((e as Error).message);
    console.error('  pos_test: . /d/ocopus/tmp-inv/testdb/use-test-db.sh');
  }
  return null;
}

function writeLogins(text: string): void {
  const dir = outDir();
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'logins.txt');
  writeFileSync(file, text, { mode: 0o600 });
  try {
    chmodSync(file, 0o600);
  } catch {
    // Windows: ACLs, not modes.
  }
  console.log(`  staff logins written to ${file}`);
}

async function seed(
  prisma: Prisma,
  brand: Brand,
  job: { run: Run; target: string },
): Promise<number> {
  const conc = Number(arg('concurrency') ?? 4);
  const password = `Nv-${randomBytes(12).toString('base64url')}`;
  const out = await brand.seedBrand(prisma, job.run, password, {
    concurrency: Math.min(8, Math.max(1, Number.isFinite(conc) ? conc : 4)),
    log: (l) => console.log(`  ${l}`),
  });
  if (out.seeded) writeLogins(brand.loginsText(job.run, password, job.target));
  const verb = out.seeded ? 'Seeded' : 'Already seeded';
  console.log(
    `${verb} in ${out.seconds.toFixed(1)} s: ${JSON.stringify(out.counts)}`,
  );
  return 0;
}

const MODES: Record<
  string,
  (prisma: Prisma, brand: Brand, run: Run) => Promise<number>
> = {
  '--dry-run': async (prisma, brand, run) => {
    console.log(JSON.stringify(await brand.dryRun(prisma, run), null, 2));
    return 0;
  },
  '--verify': async (prisma, brand, run) => {
    const out = await brand.verifyBrand(prisma, run);
    console.log(JSON.stringify(out, null, 2));
    return out.ok ? 0 : 1;
  },
  '--purge': async (prisma, brand, run) => {
    console.log(
      `Removed: ${JSON.stringify(await brand.purgeBrand(prisma, run))}`,
    );
    const left = await brand.leftovers(prisma, run);
    console.log(`Left behind: ${JSON.stringify(left)}`);
    return left.clean ? 0 : 1;
  },
};

async function main(): Promise<number> {
  const target = await checkedTarget();
  if (target === null) return 2;
  const email = (arg('owner-email') ?? DEFAULT_OWNER_EMAIL)
    .trim()
    .toLowerCase();
  const { brandTargetFromProcess } = await import('./retail-demo/guard');
  const { PrismaService } = await import('src/modules/prisma/prisma.service');
  const brand = await import('./retail-demo/brand-plan');
  Logger.overrideLogger(['error']);
  const prisma = new PrismaService();
  await prisma.$connect();
  try {
    const run = await brand.brandRun(prisma, email, brandTargetFromProcess);
    const key = process.env.BLIND_INDEX_KEY ? 'set' : 'NOT set';
    console.log(
      `${brand.BRAND.name} on ${target}, owner found; customer search index key ${key}.`,
    );
    const mode = Object.keys(MODES).find((m) => process.argv.includes(m));
    return mode
      ? await MODES[mode](prisma, brand, run)
      : await seed(prisma, brand, { run, target });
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
      `seed-brand failed: ${err.name ?? 'Error'} ${err.code ?? ''} ${(err.message ?? '').split('\n').slice(-3).join(' ')}`,
    );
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
