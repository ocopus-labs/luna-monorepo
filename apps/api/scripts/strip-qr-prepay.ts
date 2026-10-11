/**
 * BE-QR-06 (qr-ordering-simple-brief §4.3): table QR is paid at the end, so
 * `settings.ordering.qrPrepayAbove` and `settings.ordering.requirePrepayment`
 * are gone (BE-QR-02). Once the API stops reading them a stored value is
 * inert; this one-off removes them so the JSON matches the code.
 *
 *   1. settings  for every business whose `settings.ordering` has either key:
 *                drop both keys, bump `versions.qrOrdering` (an open Settings
 *                form then gets SETTINGS_CONFLICT instead of writing them
 *                back), and write one `ordering.settings_migrated` audit row
 *                with what was removed. Under the business row lock, like a
 *                normal settings save.
 *   2. orders    clear `prepay_required` on open table-QR orders, so an older
 *                build still running (its accept guard reads the flag) agrees
 *                with the new one. The column itself is dropped later.
 *
 * **Dry run by default**: prints `slug, qrPrepayAbove, requirePrepayment`
 * for each business it would change and the order count, and changes
 * nothing. Pass `--apply` to write. **Idempotent**: a cleaned business no
 * longer has either key, and a cleared order no longer has the flag.
 * Prints slugs and counts only; never ids, names, contact details or secrets.
 *
 *   TS_NODE_COMPILER_OPTIONS='{"rootDir":"."}' pnpm --filter api exec \
 *     ts-node -r tsconfig-paths/register --transpile-only \
 *     scripts/strip-qr-prepay.ts [--apply]
 *
 * Dev now; production at deploy, after the new API build is live.
 */
import 'reflect-metadata';
import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '@prisma/client';
import {
  bumpSettingsVersions,
  readSettingsForUpdate,
} from 'src/lib/common/utils/business-settings.util';
import {
  LEGACY_ORDERING_KEYS,
  legacyOrderingKeysOf,
  withoutLegacyOrderingKeys,
} from 'src/modules/customer-order/interfaces';

/** Statuses of an order that is still open (not completed/cancelled/refunded). */
const OPEN_STATUSES = [
  'pending_approval',
  'active',
  'preparing',
  'ready',
  'serving',
];

async function main() {
  const apply = process.argv.includes('--apply');
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });

  try {
    // Either key present, whatever its value (a stored null or false is
    // removed too: the key no longer exists).
    const rows = await prisma.$queryRaw<{ id: string; slug: string }[]>`
      SELECT id, slug FROM restaurants
      WHERE settings::jsonb -> 'ordering' ?| ${[...LEGACY_ORDERING_KEYS]}::text[]
      ORDER BY slug`;

    console.log(
      `${apply ? 'APPLY' : 'DRY RUN'}: ${rows.length} business(es) with a legacy QR prepay key`,
    );
    console.log('slug, qrPrepayAbove, requirePrepayment');

    let cleaned = 0;
    for (const row of rows) {
      const done = await prisma.$transaction(async (tx) => {
        const settings = await readSettingsForUpdate(tx, row.id);
        const ordering = (settings.ordering ?? {}) as Record<string, unknown>;
        const removed = legacyOrderingKeysOf(ordering);
        const show = (k: string) =>
          k in removed
            ? JSON.stringify(removed[k as keyof typeof removed])
            : '-';
        console.log(
          `${row.slug}, ${show('qrPrepayAbove')}, ${show('requirePrepayment')}`,
        );
        // Re-checked under the lock: another run may have cleaned it.
        if (!apply || Object.keys(removed).length === 0) return false;

        const next = bumpSettingsVersions(
          { ...settings, ordering: withoutLegacyOrderingKeys(ordering) },
          ['qrOrdering'],
        );
        await tx.restaurant.update({
          where: { id: row.id },
          data: { settings: next },
        });
        await tx.auditLog.create({
          data: {
            restaurantId: row.id,
            userId: null,
            action: 'ordering.settings_migrated',
            resource: 'ordering',
            details: {
              removed,
              reason:
                'qr-ordering-simple-brief BE-QR-06: table QR is paid at the end',
            } as Prisma.InputJsonValue,
          },
        });
        return true;
      });
      if (done) cleaned += 1;
    }

    const [{ n: flagged }] = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM orders
      WHERE order_source = 'customer_qr' AND prepay_required = true
        AND status = ANY(${OPEN_STATUSES}::text[]) AND deleted_at IS NULL`;
    console.log(`open table-QR orders with prepay_required: ${flagged}`);

    if (apply) {
      const cleared = await prisma.$executeRaw`
        UPDATE orders SET prepay_required = false
        WHERE order_source = 'customer_qr' AND prepay_required = true
          AND status = ANY(${OPEN_STATUSES}::text[]) AND deleted_at IS NULL`;
      console.log(`businesses cleaned: ${cleaned}`);
      console.log(`orders cleared: ${cleared}`);
    } else {
      console.log('Nothing written. Run again with --apply to change these.');
    }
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
