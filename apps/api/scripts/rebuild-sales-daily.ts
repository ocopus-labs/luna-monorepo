/**
 * Rebuild the `sales_daily` rollup (analytics-brief §9, BE-ANA-10) for a
 * range of business days. Support-only: owners never trigger it.
 *
 * Every day is recomputed whole from the live tables (delete + insert in
 * one transaction, the same `recomputeSalesDay` the processor uses), so it
 * is safe to run while the API is serving and safe to run twice. It is
 * **resumable**: with `--skip-computed` a day already in `sales_daily_days`
 * is skipped, so an interrupted run picks up where it stopped. Days are
 * processed oldest first, one business at a time.
 *
 * Run once per environment after `20261022100000_analytics_rollup` is
 * applied (until then, and for any day not computed, reports read live, so
 * figures are right either way; the backfill only makes long ranges fast):
 *
 *   pnpm --filter api exec ts-node -r tsconfig-paths/register \
 *     scripts/rebuild-sales-daily.ts [--business <id>] [--from YYYY-MM-DD] \
 *     [--to YYYY-MM-DD] [--skip-computed]
 *
 * Defaults: every business; from its first order's business day; to
 * yesterday on its clock (today is always read live).
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import {
  formatDateOnlyInTz,
  isValidTimeZone,
} from 'src/lib/common/utils/date.util';
import { dayKeys } from 'src/lib/reporting/sales';
import { recomputeSalesDay, type RollupClient } from 'src/lib/reporting/rollup';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const KEY = /^\d{4}-\d{2}-\d{2}$/;

async function main() {
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  const only = arg('business');
  const from = arg('from');
  const to = arg('to');
  const skipComputed = process.argv.includes('--skip-computed');
  if ((from && !KEY.test(from)) || (to && !KEY.test(to))) {
    throw new Error('--from/--to must be YYYY-MM-DD');
  }
  try {
    const businesses = await prisma.restaurant.findMany({
      where: { ...(only && { id: only }), status: { not: 'deleted' } },
      select: { id: true, name: true, timezone: true },
      orderBy: { createdAt: 'asc' },
    });
    for (const b of businesses) {
      const tz = isValidTimeZone(b.timezone) ? b.timezone : 'UTC';
      const first = await prisma.order.findFirst({
        where: { restaurantId: b.id },
        orderBy: { createdAt: 'asc' },
        select: { createdAt: true },
      });
      if (!first && !from) continue;
      const yesterday = formatDateOnlyInTz(
        new Date(Date.now() - 86_400_000),
        tz,
      );
      const start =
        from ??
        formatDateOnlyInTz((first ?? { createdAt: new Date() }).createdAt, tz);
      const end = to ?? yesterday;
      if (start > end) continue;
      const done = skipComputed
        ? new Set(
            (
              await prisma.$queryRaw<Array<{ day: string }>>`
                SELECT to_char(business_day, 'YYYY-MM-DD') AS day
                FROM sales_daily_days
                WHERE restaurant_id = ${b.id}
                  AND business_day BETWEEN ${start}::date AND ${end}::date`
            ).map((r) => r.day),
          )
        : new Set<string>();
      let n = 0;
      for (const day of dayKeys(start, end)) {
        if (done.has(day)) continue;
        await prisma.$transaction(
          (tx) =>
            recomputeSalesDay(tx as unknown as RollupClient, b.id, day, tz),
          { timeout: 120_000 },
        );
        n += 1;
      }
      console.log(`${b.id}: ${n} day(s) recomputed (${start} → ${end})`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
