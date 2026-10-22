/**
 * CX8: copy the tracker ratings stored in `orders.feedback` into
 * `business_reviews` (private, `source = 'backfill'`). Idempotent and
 * resumable; prints counts only. Run once per environment after the
 * `20261206100000_reviews_core` migration:
 *
 *   pnpm --filter api reviews:backfill [--dry-run] [--batch 500]
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { backfillBusinessReviews } from 'src/lib/reviews/review-backfill';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const batchSize = Math.max(1, Number(arg('batch') ?? 500));
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  try {
    const r = await backfillBusinessReviews(prisma, { batchSize, dryRun });
    console.log(
      `backfill-business-reviews${r.dryRun ? ' (dry run)' : ''}: due=${r.due} inserted=${r.inserted} batches=${r.batches}`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error(`backfill-business-reviews failed: ${(err as Error).name}`);
  process.exit(1);
});
