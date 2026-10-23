/**
 * Pricing v3 P3: grandfather grants, the design-partner comp and the guest
 * channel toggles (`src/lib/billing/grandfather-v3.ts`). Dry run unless
 * `--apply`. Idempotent: a second `--apply` inserts nothing. Prints ids,
 * slugs and counts only (no names, emails or phones).
 *
 * Order per environment: `plans:v3-sync` → this with `--apply` → deploy P4.
 *
 *   pnpm --filter api pricing:v3-grandfather                       # dry run
 *   pnpm --filter api pricing:v3-grandfather --apply \
 *     --comp-business-ids=<id>,<id>   (or --comp-file=<path>, one id a line)
 *
 * Other flags: `--no-enable-channels` (grants only), `--only=<id>,<id>`
 * (limit to these businesses), `--json` (the full report as JSON).
 * Uses DATABASE_URL; REDIS_URL (optional) to drop each changed business's
 * cached access state at once (otherwise it refreshes within 5 minutes).
 */
import { readFileSync } from 'node:fs';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import KeyvRedis from '@keyv/redis';
import { createCache } from 'cache-manager';
import { Keyv } from 'keyv';
import { CACHE_NAMESPACE } from 'src/lib/cache/cache-options';
import { invalidateBusinessBilling } from 'src/lib/common/utils/access-cache.util';
import {
  runGrandfather,
  type GrandfatherReport,
} from 'src/lib/billing/grandfather-v3';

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
    .filter((s) => s && !s.startsWith('#'));
  const bad = list.filter((s) => !ID.test(s));
  if (bad.length)
    throw new ArgError(`Not a business id: ${bad.length} value(s)`);
  return [...new Set(list)];
}

function print(r: GrandfatherReport) {
  const mode = r.dryRun ? 'DRY RUN (nothing written; pass --apply)' : 'APPLIED';
  console.log(`pricing-v3-grandfather: ${mode} at ${r.now.toISOString()}`);
  console.log(`businesses checked: ${r.businesses}`);
  const verb = r.dryRun ? 'would insert' : 'inserted';
  console.log(`grants ${verb} (slug|source):`);
  const counts = Object.entries(r.grantCounts).sort();
  if (!counts.length) console.log('  none');
  for (const [k, n] of counts) console.log(`  ${k}: ${n}`);
  console.log(
    `channel toggles ${r.dryRun ? 'would switch on' : 'switched on'}:`,
  );
  const en = Object.entries(r.enableCounts).sort();
  if (!en.length) console.log('  none');
  for (const [k, n] of en) console.log(`  ${k}: ${n}`);
  if (r.unknownCompIds.length) {
    console.log(
      `comp ids matching no business: ${r.unknownCompIds.join(', ')}`,
    );
  }
  // Report-only (decision 2026-10-24): no grant; devices keep working,
  // new pairing is refused (DEVICE_LIMIT) until the owner upgrades.
  console.log(
    `over the v3 device limit (report only): ${r.devicesOverLimit.length}`,
  );
  for (const d of r.devicesOverLimit)
    console.log(`  ${d.businessId}: ${d.used} paired, limit ${d.limit}`);
  console.log('per business:');
  for (const b of r.perBusiness) {
    console.log(`  ${b.businessId} (${b.slug}) base=${b.baseTier}`);
    for (const g of b.grants) {
      console.log(
        `    + ${g.slug} [${g.source}] until ${g.expiresAt} (${g.because})`,
      );
    }
    for (const s of b.skipped) console.log(`    - ${s.slug}: ${s.reason}`);
    if (b.enable.length) console.log(`    enable: ${b.enable.join(', ')}`);
    if (b.enableSkipped.length)
      console.log(`    not enabled: ${b.enableSkipped.join(', ')}`);
  }
  if (!r.dryRun)
    console.log(`totals: inserted=${r.inserted} enabled=${r.enabled}`);
  if (r.failed.length) {
    console.log(`FAILED (${r.failed.length}), re-run to retry:`);
    for (const f of r.failed) console.log(`  ${f.businessId}: ${f.error}`);
  }
}

async function main() {
  const apply = process.argv.includes('--apply');
  const compFile = flag('comp-file');
  const compIds = ids(
    [flag('comp-business-ids'), compFile ? readFileSync(compFile, 'utf8') : '']
      .filter(Boolean)
      .join(','),
  );
  const onlyIds = ids(flag('only'));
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
    const report = await runGrandfather(prisma, {
      apply,
      compIds,
      onlyIds: onlyIds.length ? onlyIds : undefined,
      enableChannels: !process.argv.includes('--no-enable-channels'),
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
    // Our own argument errors say what's wrong; anything else only its
    // name (a driver or DNS message can carry hosts or paths).
    `pricing-v3-grandfather failed: ${err instanceof ArgError ? err.message : err instanceof Error ? err.name : 'error'}`,
  );
  process.exit(1);
});
