/**
 * Re-drive stuck `outbox_events` (load-benchmark bug #2). Support-only.
 *
 * Until `20261025100000_outbox_retry_dead_letter`, every `order.created` row
 * failed to enqueue (BullMQ 6 rejects a job id containing `:`), stayed
 * `processed = false`, and order-usage metering never ran.
 *
 * Deploying the fix alone drains that backlog: the poller claims 50 rows per
 * 5 s tick, oldest first. Order usage is no longer counted from this queue
 * (it is counted inside the order transaction, `consumeOrderQuota`,
 * BE-PA-20), so draining old `order.created` rows has no billing effect. This
 * script exists to inspect the backlog and to put dead-lettered rows back.
 *
 *   pnpm --filter api exec ts-node -r tsconfig-paths/register \
 *     scripts/redrive-outbox.ts [mode]
 *
 * Modes (default: report only, writes nothing):
 *
 *   --requeue-dead [--type order.created]
 *       Clear `dead_lettered_at` and `attempts` on dead-lettered rows, so the
 *       poller retries them on its next tick (after fixing what killed them).
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function report(prisma: PrismaClient) {
  const rows = await prisma.$queryRaw<
    Array<{ type: string; month: string; state: string; n: bigint }>
  >`
    SELECT "type",
           to_char("created_at", 'YYYY-MM') AS month,
           CASE WHEN "dead_lettered_at" IS NOT NULL THEN 'dead'
                WHEN "attempts" > 0 THEN 'retrying'
                ELSE 'pending' END AS state,
           count(*) AS n
    FROM "outbox_events"
    WHERE "processed" = false
    GROUP BY 1, 2, 3
    ORDER BY 1, 2, 3`;
  if (rows.length === 0) {
    console.log('No unprocessed outbox events.');
    return;
  }
  console.table(rows.map((r) => ({ ...r, n: Number(r.n) })));
}

async function requeueDead(prisma: PrismaClient) {
  const type = arg('type');
  const { count } = await prisma.outboxEvent.updateMany({
    where: {
      processed: false,
      deadLetteredAt: { not: null },
      ...(type && { type }),
    },
    data: { deadLetteredAt: null, attempts: 0, nextAttemptAt: new Date() },
  });
  console.log(`${count} dead-lettered event(s) put back for the poller.`);
}

async function main() {
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  try {
    if (process.argv.includes('--requeue-dead')) await requeueDead(prisma);
    await report(prisma);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
