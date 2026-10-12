/**
 * One-off, per environment: move Indian businesses still numbering invoices on
 * the calendar year to India's April–March financial year, so their next
 * invoice is `INV/2026-27/0001` instead of `INV/2026/00xx`.
 *
 * A business is changed only when BOTH hold:
 *   - `settings.tax.financialYearStart` is unset, not a month, or 1 (January,
 *     the old default every Indian business got), and
 *   - it is clearly Indian (`isIndianBusiness`): `address.country` is India,
 *     or, with no country, its currency is INR or its tax regime is GST.
 * Each change runs under the business row lock (like a settings save), sets
 * `settings.tax.financialYearStart = 4`, bumps `versions.tax` (an open
 * Settings › Tax form then gets SETTINGS_CONFLICT instead of writing January
 * back), and writes one `business.fy_start_backfilled` audit row.
 *
 * Numbers already issued never change: they keep their `2026` label, and the
 * new FY gets its own counter (`2026-27`), so nothing is reused (see
 * `packages/domain/test/invoice-number.test.ts`, "switching the FY start").
 *
 * **Dry run unless `APPLY=1`.** Idempotent: a changed business is on April.
 * Prints counts only, never ids, names or contact details.
 *
 *   TS_NODE_COMPILER_OPTIONS='{"rootDir":"."}' pnpm --filter api exec \
 *     ts-node -r tsconfig-paths/register --transpile-only \
 *     scripts/backfill-india-fy-start.ts            # dry run
 *   APPLY=1 … scripts/backfill-india-fy-start.ts    # write
 *
 * Dev now. Production: before the first invoice of 1 April 2027, ideally just
 * after the last one of 31 March (IST). Run mid-year, the Indian FY 2026-27
 * holds two series (`INV/2026/…` for April to the run, then `INV/2026-27/…`);
 * Rule 46 allows several series but GSTR-1 Table 13 must list both. CA to
 * confirm. Deploying the code alone doesn't move a business that has saved
 * tax settings: the old save path stored January explicitly, and a stored
 * month wins. Only this script moves those.
 */
import 'reflect-metadata';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import {
  DEFAULT_FINANCIAL_YEAR_START,
  INDIA_FINANCIAL_YEAR_START,
  isFinancialYearStartMonth,
  isIndianBusiness,
} from '@ocopus/domain';
import {
  bumpSettingsVersions,
  readSettingsForUpdate,
} from 'src/lib/common/utils/business-settings.util';

interface Row {
  id: string;
  currency: string | null;
  country: string | null;
  regime: string | null;
  fy_start: unknown;
}

/** Unset, junk, or the old January default: what the backfill may change. */
function onCalendarDefault(value: unknown): boolean {
  return (
    !isFinancialYearStartMonth(value) || value === DEFAULT_FINANCIAL_YEAR_START
  );
}

async function main() {
  const apply = process.env.APPLY === '1';
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });

  try {
    const rows = await prisma.$queryRaw<Row[]>`
      SELECT id, currency,
             address::jsonb ->> 'country' AS country,
             settings::jsonb -> 'tax' ->> 'regime' AS regime,
             settings::jsonb -> 'tax' -> 'financialYearStart' AS fy_start
      FROM restaurants`;

    const isIndian = (r: Row) =>
      isIndianBusiness({
        country: r.country,
        currency: r.currency,
        taxRegime: r.regime,
      });
    const indian = rows.filter(isIndian);
    const candidates = indian.filter((r) => onCalendarDefault(r.fy_start));

    let changed = 0;
    if (apply) {
      for (const row of candidates) {
        const done = await prisma.$transaction(async (tx) => {
          const settings = await readSettingsForUpdate(tx, row.id);
          const tax = (settings.tax ?? {}) as Record<string, unknown>;
          // Re-checked under the lock: the owner may have picked a month since.
          if (!onCalendarDefault(tax.financialYearStart)) return false;
          const next = bumpSettingsVersions(
            {
              ...settings,
              tax: { ...tax, financialYearStart: INDIA_FINANCIAL_YEAR_START },
            },
            ['tax'],
          );
          await tx.restaurant.update({
            where: { id: row.id },
            data: { settings: next },
          });
          await tx.auditLog.create({
            data: {
              restaurantId: row.id,
              userId: null,
              action: 'business.fy_start_backfilled',
              resource: 'business',
              resourceId: row.id,
              details: {
                from: isFinancialYearStartMonth(tax.financialYearStart)
                  ? tax.financialYearStart
                  : null,
                to: INDIA_FINANCIAL_YEAR_START,
                reason:
                  'Indian business on the calendar-year default: India FY runs April to March',
              },
            },
          });
          return true;
        });
        if (done) changed += 1;
      }
    }

    console.log(
      JSON.stringify(
        {
          mode: apply ? 'APPLY' : 'DRY RUN',
          businesses: rows.length,
          clearlyIndian: indian.length,
          indianOnCalendarDefault: candidates.length,
          indianAlreadyChosen: indian.length - candidates.length,
          notClearlyIndian: rows.length - indian.length,
          changed,
        },
        null,
        2,
      ),
    );
    if (!apply)
      console.log('Nothing written. Run with APPLY=1 to change these.');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(
    'failed:',
    error instanceof Error ? error.message : 'unknown error',
  );
  process.exit(1);
});
