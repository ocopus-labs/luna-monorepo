/**
 * Re-drive stuck `outbox_events` (load-benchmark bug #2). Support-only.
 *
 * Until `20261025100000_outbox_retry_dead_letter`, every `order.created` row
 * failed to enqueue (BullMQ 6 rejects a job id containing `:`), stayed
 * `processed = false`, and order-usage metering never ran.
 *
 * Deploying the fix alone drains that backlog: the poller claims 50 rows per
 * 5 s tick, oldest first, and each job carries the row's `created_at`, so
 * `incrementOrderUsage` counts the order in the calendar month it was placed,
 * never the current one (a months-old backlog must not eat into this month's
 * plan limit). This script exists to inspect the backlog, to drain it without
 * Redis or a running API, and to put dead-lettered rows back.
 *
 *   pnpm --filter api exec ts-node -r tsconfig-paths/register \
 *     scripts/redrive-outbox.ts [mode]
 *
 * Modes (default: report only, writes nothing):
 *
 *   --apply-usage [--older-than-minutes 60] [--batch 200]
 *       For pending `order.created` rows older than the cutoff: claim a batch
 *       with FOR UPDATE SKIP LOCKED, increment usage in each order's own month
 *       and mark the rows processed, all in one transaction per batch. Rows
 *       are claimed exactly like the poller claims them, so the two can run
 *       at the same time without double counting, and a second run finds
 *       nothing left (idempotent). The cutoff keeps it away from fresh rows
 *       whose job the listener may already have enqueued.
 *
 *   --requeue-dead [--type order.created]
 *       Clear `dead_lettered_at` and `attempts` on dead-lettered rows, so the
 *       poller retries them on its next tick (after fixing what killed them).
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import type { PrismaService } from 'src/modules/prisma/prisma.service';
import { UsageTrackingService } from 'src/modules/subscription/usage-tracking.service';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function positiveInt(name: string, fallback: number): number {
  const raw = arg(name);
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) {
    throw new Error(`--${name} must be a non-negative integer`);
  }
  return n;
}

interface PendingRow {
  id: string;
  payload: unknown;
  created_at: Date;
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

async function applyUsage(prisma: PrismaClient) {
  const olderThanMin = positiveInt('older-than-minutes', 60);
  const batch = Math.max(1, positiveInt('batch', 200));
  const cutoff = new Date(Date.now() - olderThanMin * 60_000);
  let total = 0;
  for (;;) {
    const n = await prisma.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<PendingRow[]>`
          SELECT "id", "payload", "created_at"
          FROM "outbox_events"
          WHERE "processed" = false
            AND "dead_lettered_at" IS NULL
            AND "type" = 'order.created'
            AND "created_at" < ${cutoff}
          ORDER BY "created_at" ASC
          LIMIT ${batch}
          FOR UPDATE SKIP LOCKED`;
        if (rows.length === 0) return 0;
        // The service only touches restaurant/subscription/usageRecord, so
        // binding it to the transaction makes each increment commit (or roll
        // back) together with its row's `processed = true`.
        const usage = new UsageTrackingService(tx as unknown as PrismaService);
        for (const row of rows) {
          const businessId = (row.payload as { businessId?: unknown } | null)
            ?.businessId;
          if (typeof businessId === 'string' && businessId) {
            await usage.incrementOrderUsage(businessId, row.created_at);
          }
        }
        await tx.outboxEvent.updateMany({
          where: { id: { in: rows.map((r) => r.id) } },
          data: { processed: true },
        });
        return rows.length;
      },
      { maxWait: 10_000, timeout: 120_000 },
    );
    if (n === 0) break;
    total += n;
    console.log(`… ${total} order.created event(s) re-driven`);
  }
  console.log(
    `Done: ${total} order.created event(s) older than ${cutoff.toISOString()} re-driven.`,
  );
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
    if (process.argv.includes('--apply-usage')) await applyUsage(prisma);
    else if (process.argv.includes('--requeue-dead')) await requeueDead(prisma);
    await report(prisma);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
