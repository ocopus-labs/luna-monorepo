/**
 * RX-36: franchise coverage grants before the HQ Enterprise gate goes live
 * (`src/lib/billing/franchise-coverage-grants.ts`, franchise-plan §3.6).
 * Dry run unless `--apply`. Idempotent: a second `--apply` inserts nothing.
 * Prints ids, slugs and counts only (no names, emails or phones).
 *
 *   pnpm --filter api franchise:coverage-grants                   # dry run
 *   pnpm --filter api franchise:coverage-grants --apply \
 *     --pilot-franchise-ids=<franchise id>   (tier:ENTERPRISE comp, 6 months)
 *
 * Every other uncovered franchise outlet gets a 90-day `franchise`
 * grandfather grant, or a `franchise` comp ending with its design-partner
 * Pro comp. Other flags: `--pilot-months=<1..24>`, `--only=<franchise
 * id>,<id>` (limit the run), `--json` (the full report). Uses DATABASE_URL;
 * REDIS_URL (optional) drops each changed business's cached access state at
 * once (otherwise it refreshes within 5 minutes).
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import KeyvRedis from '@keyv/redis';
import { createCache } from 'cache-manager';
import { Keyv } from 'keyv';
import { CACHE_NAMESPACE } from 'src/lib/cache/cache-options';
import { invalidateBusinessBilling } from 'src/lib/common/utils/access-cache.util';
import {
  runCoverageGrants,
  type CoverageGrantsReport,
} from 'src/lib/billing/franchise-coverage-grants';

const ID = /^[0-9a-zA-Z_-]{8,64}$/;

/** A bad flag or id: the only error whose message is printed. */
class ArgError extends Error {
  override name = 'ArgError';
}

function flag(name: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit?.slice(name.length + 3);
}

function ids(raw: string | undefined): string[] {
  if (!raw) return [];
  const list = raw
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (list.some((s) => !ID.test(s))) throw new ArgError('Not a franchise id');
  return [...new Set(list)];
}

function print(r: CoverageGrantsReport) {
  const mode = r.dryRun ? 'DRY RUN (nothing written; pass --apply)' : 'APPLIED';
  console.log(`franchise-coverage-grants: ${mode} at ${r.now.toISOString()}`);
  console.log(
    `franchises: ${r.franchises}  outlets: ${r.outlets}  already covered: ${r.covered}`,
  );
  console.log(
    `grants ${r.dryRun ? 'would insert' : 'inserted'} (slug|source):`,
  );
  const counts = Object.entries(r.grantCounts).sort();
  if (!counts.length) console.log('  none');
  for (const [k, n] of counts) console.log(`  ${k}: ${n}`);
  if (r.unknownPilotIds.length)
    console.log(
      `pilot ids matching no franchise: ${r.unknownPilotIds.join(', ')}`,
    );
  console.log('per outlet:');
  for (const o of r.perOutlet) {
    const what = o.grant
      ? `+ ${o.grant.slug} [${o.grant.source}] until ${o.grant.expiresAt} (${o.grant.because})`
      : `- ${o.skipped}`;
    console.log(`  ${o.businessId} (franchise ${o.franchiseId}) ${what}`);
  }
  if (!r.dryRun) console.log(`totals: inserted=${r.inserted}`);
  if (r.failed.length) {
    console.log(`FAILED (${r.failed.length}), re-run to retry:`);
    for (const f of r.failed) console.log(`  ${f.businessId}: ${f.error}`);
  }
}

async function main() {
  const apply = process.argv.includes('--apply');
  const pilot = ids(flag('pilot-franchise-ids'));
  const only = ids(flag('only'));
  const monthsRaw = flag('pilot-months');
  const pilotMonths = monthsRaw === undefined ? undefined : Number(monthsRaw);
  if (
    pilotMonths !== undefined &&
    (!Number.isInteger(pilotMonths) || pilotMonths < 1 || pilotMonths > 24)
  ) {
    throw new ArgError('--pilot-months must be 1..24');
  }
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  const cache = process.env.REDIS_URL
    ? createCache({
        stores: [
          new Keyv({
            store: new KeyvRedis(process.env.REDIS_URL),
            namespace: CACHE_NAMESPACE,
          }),
        ],
      })
    : undefined;
  try {
    const report = await runCoverageGrants(prisma, {
      apply,
      pilotFranchiseIds: pilot,
      pilotMonths,
      onlyFranchiseIds: only.length ? only : undefined,
      afterCommit: (id) => invalidateBusinessBilling(cache, prisma, id),
    });
    if (process.argv.includes('--json'))
      console.log(JSON.stringify(report, null, 2));
    else print(report);
    if (report.failed.length) process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
    await cache?.disconnect().catch(() => undefined);
  }
}

main().catch((err: unknown) => {
  console.error(
    `franchise-coverage-grants failed: ${err instanceof ArgError ? err.message : err instanceof Error ? err.name : 'error'}`,
  );
  process.exit(1);
});
