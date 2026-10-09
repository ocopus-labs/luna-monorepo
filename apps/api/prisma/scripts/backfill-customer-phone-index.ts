/**
 * One-off, per environment: re-normalise customer phones to E.164 and fill
 * `phone_index` + `phone_last4` (customers-brief §6.9 A.4, BE-CUS-14).
 * Needs FIELD_ENCRYPTION_KEY and BLIND_INDEX_KEY. Idempotent and resumable.
 *
 *   npx tsx prisma/scripts/backfill-customer-phone-index.ts --dry-run
 *   npx tsx prisma/scripts/backfill-customer-phone-index.ts [--after <id>]
 *
 * Prints counts only. Run it until `updated` is 0 and review `needsReview`
 * and `duplicates` (merge them) before the NOT NULL migration.
 */
import dotenv from 'dotenv';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { backfillCustomerPhoneIndex } from '../../src/lib/crypto/customer-phone-backfill';
import { assertPiiKeysConsistent } from '../../src/lib/crypto/pii-keys';

dotenv.config();

async function main() {
  assertPiiKeysConsistent(process.env);
  if (!process.env.BLIND_INDEX_KEY) {
    throw new Error('BLIND_INDEX_KEY is required for the phone-index backfill');
  }
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const afterIdx = args.indexOf('--after');
  const afterId = afterIdx >= 0 ? args[afterIdx + 1] : undefined;
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  try {
    const report = await backfillCustomerPhoneIndex(prisma, { dryRun, afterId });
    // Counts only; `lastId` lets an interrupted run resume.
    console.log(JSON.stringify({ dryRun, ...report }, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
