/**
 * Rebuild the `sales_daily` rollup (analytics-brief §9, BE-ANA-10; RX-33
 * retail dimensions) for a range of business days. Support-only: owners
 * never trigger it.
 *
 * **Dry run by default** (RX-33): every day is recomputed inside a
 * transaction, compared with what is stored and rolled back; it prints per
 * business how many days would change and how many are stale (missing, or
 * computed before RX-33's variant/salesperson dimensions or on another
 * zone). `--apply` commits them. Each day is recomputed whole from the live
 * tables (delete + insert in one transaction, the same `recomputeSalesDay`
 * the processor and the nightly repair use), so it is safe to run while the
 * API is serving and safe to run twice: a second `--apply` changes nothing.
 * With `--skip-computed` a day already computed with the current dimensions
 * and zone is skipped, so an interrupted run picks up where it stopped. Days
 * are processed oldest first, one business at a time.
 *
 * `--verify` (after `--apply`, or alone) checks parity against the orders:
 * for every day stored with the dimensions, Σ units, gross value and line
 * discounts per (day, currency, salesperson, variant) equal the live order
 * lines; exits 1 on any mismatch. Prints counts and ids only, never names
 * or document data.
 *
 *   pnpm --filter api exec ts-node -r tsconfig-paths/register \
 *     scripts/rebuild-sales-daily.ts [--business <id>] [--from YYYY-MM-DD] \
 *     [--to YYYY-MM-DD] [--skip-computed] [--apply] [--verify]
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
import {
  ROLLUP_DIMENSIONS_VERSION,
  type RollupClient,
} from 'src/lib/reporting/rollup';
import {
  rebuildSalesDay,
  rollupParity,
  type RunInTransaction,
} from 'src/lib/reporting/rollup-rebuild';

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
  const apply = process.argv.includes('--apply');
  const verify = process.argv.includes('--verify');
  if ((from && !KEY.test(from)) || (to && !KEY.test(to))) {
    throw new Error('--from/--to must be YYYY-MM-DD');
  }
  const runTx: RunInTransaction = (fn) =>
    prisma.$transaction((tx) => fn(tx as unknown as RollupClient), {
      timeout: 120_000,
    });
  let mismatched = 0;
  try {
    const businesses = await prisma.business.findMany({
      where: { ...(only && { id: only }), status: { not: 'deleted' } },
      select: { id: true, timezone: true },
      orderBy: { createdAt: 'asc' },
    });
    console.log(
      `rebuild-sales-daily${apply ? '' : ' (dry run: nothing written, pass --apply)'}: ${businesses.length} business(es)`,
    );
    for (const b of businesses) {
      const tz = isValidTimeZone(b.timezone) ? b.timezone : 'UTC';
      const first = await prisma.order.findFirst({
        where: { businessId: b.id },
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
                WHERE business_id = ${b.id}
                  AND business_day BETWEEN ${start}::date AND ${end}::date
                  AND time_zone = ${tz}
                  AND dimensions_version >= ${ROLLUP_DIMENSIONS_VERSION}`
            ).map((r) => r.day),
          )
        : new Set<string>();
      let n = 0;
      let changed = 0;
      let stale = 0;
      for (const day of dayKeys(start, end)) {
        if (done.has(day)) continue;
        const r = await rebuildSalesDay(runTx, b.id, day, tz, { apply });
        n += 1;
        if (r.changed) changed += 1;
        if (r.stale) stale += 1;
      }
      console.log(
        `${b.id}: ${n} day(s) ${apply ? 'recomputed' : 'checked'} (${start} → ${end}), changed=${changed} stale=${stale}`,
      );
      if (verify) {
        const p = await rollupParity(prisma, b.id, tz, start, end);
        mismatched += p.mismatches.length;
        console.log(
          `${b.id}: parity ${p.mismatches.length ? 'FAILED' : 'ok'} over ${p.days} day(s) with dimensions, mismatches=${p.mismatches.length}`,
        );
        for (const m of p.mismatches.slice(0, 20)) {
          console.log(
            `  ${m.day} ${m.currency} staff=${m.salesStaffId || '-'} variant=${m.variantId || '-'} rollup=${m.rollup.quantity}/${m.rollup.value}/${m.rollup.lineDiscount} live=${m.live.quantity}/${m.live.value}/${m.live.lineDiscount}`,
          );
        }
      }
    }
  } finally {
    await prisma.$disconnect();
  }
  if (mismatched > 0) {
    console.error(`parity FAILED: ${mismatched} mismatch(es)`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
