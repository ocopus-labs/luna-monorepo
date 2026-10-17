/**
 * Compliance PR-2: seal the guest contact copies written before encryption
 * (orders.customer_info / delivery_address, payments.customer_info /
 * billing_address, deliveries, waitlist_entries + phone_index, reservations +
 * phone_index, receipt_deliveries.recipient, device_tokens + token_hash).
 *
 * Idempotent and resumable: sealed values are skipped (`isCiphertextEnvelope`),
 * rows go in id order in batches, and each row is one UPDATE conditional on
 * the row still holding what was read, so it is safe while the API serves and
 * an interrupted run is simply started again. Prints counts only, never a
 * value. Requires FIELD_ENCRYPTION_KEY and BLIND_INDEX_KEY (the same keys the
 * API that reads these rows uses — otherwise it can't decrypt them).
 *
 *   pnpm --filter api pii:backfill-guest-copies [--dry-run] [--batch 200] [--table orders] [--allow-no-index]
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import {
  BACKFILL_TABLES,
  backfillGuestCopies,
} from 'src/lib/crypto/pii-maintenance';
import { assertPiiKeysConsistent } from 'src/lib/crypto/pii-keys';
import { currentKeyId } from 'src/lib/crypto/field-encryption';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  assertPiiKeysConsistent();
  if (
    !process.env.BLIND_INDEX_KEY &&
    !process.argv.includes('--allow-no-index')
  ) {
    // Sealed order/payment copies get their `phoneIndex` only here, so a run
    // without the key leaves them unfindable by phone for a guest DSR.
    throw new Error(
      'BLIND_INDEX_KEY is not set; phone indexes would be empty (pass --allow-no-index to seal anyway).',
    );
  }
  const dryRun = process.argv.includes('--dry-run');
  const batch = Math.max(1, Number(arg('batch') ?? 200));
  const table = arg('table');
  if (table && !BACKFILL_TABLES.includes(table)) {
    throw new Error(`--table must be one of ${BACKFILL_TABLES.join(', ')}`);
  }
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  try {
    console.log(
      `backfill-guest-copies: key ${currentKeyId()}${dryRun ? ' (dry run)' : ''}`,
    );
    const reports = await backfillGuestCopies(prisma, {
      batch,
      dryRun,
      tables: table ? [table] : undefined,
    });
    for (const r of reports) {
      console.log(
        `${r.table}: scanned ${r.scanned}, ${dryRun ? 'would seal' : 'sealed'} ${r.updated}, raced ${r.raced}, failed ${r.failed}`,
      );
    }
    if (reports.some((r) => r.failed > 0 || r.raced > 0)) {
      console.log('Some rows were skipped; run it again.');
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : 'backfill failed');
  process.exit(1);
});
