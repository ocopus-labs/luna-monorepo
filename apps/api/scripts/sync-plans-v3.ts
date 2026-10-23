/**
 * Pricing v3 P2: apply the v3 plan limits (devices, campaign emails, the
 * Growth assistant taster) to the plan rows that already exist. Idempotent;
 * each change writes a platform audit row; prints slugs and field names only.
 * Run once per environment (preview, staging, prod) after the
 * `20261211100000_plans_v3_limits` migration:
 *
 *   pnpm --filter api plans:v3-sync [--dry-run]
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { syncPlansV3 } from 'src/lib/billing/plans-v3';

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  try {
    const r = await syncPlansV3(prisma, { dryRun });
    console.log(
      `plans-v3-sync${r.dryRun ? ' (dry run)' : ''}: checked=${r.checked} changed=${r.changed.length}`,
    );
    for (const c of r.changed) console.log(`  ${c.slug}: ${c.fields.join(', ')}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error(`plans-v3-sync failed: ${(err as Error).name}`);
  process.exit(1);
});
