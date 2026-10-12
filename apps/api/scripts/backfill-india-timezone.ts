/**
 * One-off, per environment: move Indian businesses still on the default `UTC`
 * time zone to `Asia/Kolkata`, so their financial year (and with it the
 * invoice and credit-note series) turns over at midnight IST on 1 April, not
 * at 05:30 IST.
 *
 * A business is changed only when BOTH hold:
 *   - its `timezone` column is empty or a UTC alias (`isUnsetTimeZone`), and
 *   - it is clearly Indian (`isIndianBusiness`): `address.country` is India,
 *     or, with no country, its currency is INR or its tax regime is GST.
 * Each change runs under the business row lock (like a settings save), sets
 * the column and `settings.timezone`, bumps `versions.defaults` (an open
 * Settings form then gets SETTINGS_CONFLICT instead of writing UTC back), and
 * writes one `business.timezone_backfilled` audit row.
 *
 * **Dry run unless `APPLY=1`.** Idempotent: a changed business is no longer
 * on UTC. Prints counts only, never ids, names or contact details.
 *
 *   TS_NODE_COMPILER_OPTIONS='{"rootDir":"."}' pnpm --filter api exec \
 *     ts-node -r tsconfig-paths/register --transpile-only \
 *     scripts/backfill-india-timezone.ts            # dry run
 *   APPLY=1 … scripts/backfill-india-timezone.ts    # write
 *
 * Numbers already issued are not touched. Dev now; production at deploy.
 */
import 'reflect-metadata';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import {
  INDIA_TIME_ZONE,
  isIndianBusiness,
  isUnsetTimeZone,
} from '@ocopus/domain';
import {
  bumpSettingsVersions,
  readSettingsForUpdate,
} from 'src/lib/common/utils/business-settings.util';

interface Row {
  id: string;
  timezone: string | null;
  currency: string | null;
  country: string | null;
  regime: string | null;
}

async function main() {
  const apply = process.env.APPLY === '1';
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });

  try {
    const rows = await prisma.$queryRaw<Row[]>`
      SELECT id, timezone, currency,
             address::jsonb ->> 'country' AS country,
             settings::jsonb -> 'tax' ->> 'regime' AS regime
      FROM restaurants`;

    const unset = rows.filter((r) => isUnsetTimeZone(r.timezone));
    const candidates = unset.filter((r) =>
      isIndianBusiness({
        country: r.country,
        currency: r.currency,
        taxRegime: r.regime,
      }),
    );

    let changed = 0;
    if (apply) {
      for (const row of candidates) {
        const done = await prisma.$transaction(async (tx) => {
          const settings = await readSettingsForUpdate(tx, row.id);
          // Re-checked under the lock: someone may have picked a zone since.
          const current = await tx.restaurant.findUnique({
            where: { id: row.id },
            select: { timezone: true },
          });
          if (!current || !isUnsetTimeZone(current.timezone)) return false;
          const next = bumpSettingsVersions(
            { ...settings, timezone: INDIA_TIME_ZONE },
            ['defaults'],
          );
          await tx.restaurant.update({
            where: { id: row.id },
            data: {
              timezone: INDIA_TIME_ZONE,
              settings: next,
            },
          });
          await tx.auditLog.create({
            data: {
              restaurantId: row.id,
              userId: null,
              action: 'business.timezone_backfilled',
              resource: 'business',
              resourceId: row.id,
              details: {
                from: current.timezone || null,
                to: INDIA_TIME_ZONE,
                reason:
                  'Indian business on the UTC default: FY boundary must be midnight IST',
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
          onUtcOrEmpty: unset.length,
          indianOnUtcOrEmpty: candidates.length,
          skippedNotClearlyIndian: unset.length - candidates.length,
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
