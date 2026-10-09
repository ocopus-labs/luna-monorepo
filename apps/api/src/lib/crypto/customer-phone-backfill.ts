import { Prisma } from '@prisma/client';
import {
  decryptField,
  isCiphertextEnvelope,
  isEncryptionEnabled,
} from './field-encryption';
import { buildEncryptedCustomerPii, phoneLast4 } from './customer-pii';
import { normalizePhone } from '../common/utils/phone.util';

/** Counts only: the report never carries a phone, id list or ciphertext. */
export interface PhoneBackfillReport {
  scanned: number;
  updated: number;
  alreadyClean: number;
  needsReview: number;
  /** Rows whose E.164 phone another live row of the business already holds. */
  duplicates: number;
  decryptFailed: number;
}

type Db = Pick<Prisma.TransactionClient, 'customer'>;

/**
 * Re-normalise every live customer phone to E.164, re-encrypt it, and set
 * `phone_index` and `phone_last4` (customers-brief §6.9 A.4-5, BE-CUS-14).
 * Idempotent and resumable: it pages by id, and a clean row is left alone.
 * A phone that won't parse is flagged `phone_needs_review` and kept as-is; a
 * phone that collides with another row of the same business is counted as a
 * duplicate for the merge queue and left unindexed.
 */
export async function backfillCustomerPhoneIndex(
  db: Db,
  opts: { dryRun?: boolean; batchSize?: number; afterId?: string } = {},
): Promise<PhoneBackfillReport & { lastId: string | null }> {
  const report: PhoneBackfillReport = {
    scanned: 0,
    updated: 0,
    alreadyClean: 0,
    needsReview: 0,
    duplicates: 0,
    decryptFailed: 0,
  };
  const batch = opts.batchSize ?? 500;
  let cursor = opts.afterId ?? null;
  for (;;) {
    const rows = await db.customer.findMany({
      where: {
        status: { in: ['active', 'inactive'] },
        ...(cursor ? { id: { gt: cursor } } : {}),
      },
      orderBy: { id: 'asc' },
      take: batch,
      select: {
        id: true,
        restaurantId: true,
        phone: true,
        phoneIndex: true,
        phoneLast4: true,
        phoneNeedsReview: true,
      },
    });
    if (rows.length === 0) break;
    for (const row of rows) {
      report.scanned++;
      cursor = row.id;
      const plain = decryptField(row.phone);
      if (!plain || isCiphertextEnvelope(plain)) {
        report.decryptFailed++;
        continue;
      }
      const e164 = normalizePhone(plain);
      if (!e164) {
        report.needsReview++;
        if (!opts.dryRun && (!row.phoneNeedsReview || !row.phoneLast4)) {
          await db.customer.update({
            where: { id: row.id },
            data: { phoneNeedsReview: true, phoneLast4: phoneLast4(plain) },
          });
        }
        continue;
      }
      const next = buildEncryptedCustomerPii({ phone: e164 });
      const clean =
        plain === e164 &&
        // A legacy plaintext phone with a matching index still needs encrypting.
        (!isEncryptionEnabled() || isCiphertextEnvelope(row.phone)) &&
        row.phoneIndex === next.phoneIndex &&
        row.phoneLast4 === next.phoneLast4 &&
        !row.phoneNeedsReview;
      if (clean) {
        report.alreadyClean++;
        continue;
      }
      if (next.phoneIndex) {
        const holder = await db.customer.findFirst({
          where: {
            restaurantId: row.restaurantId,
            phoneIndex: next.phoneIndex as string,
            id: { not: row.id },
          },
          select: { id: true },
        });
        if (holder) {
          // Left unindexed (the index is unique) but given its last 4 and a
          // review flag, so the duplicates queue can pair it for a merge.
          report.duplicates++;
          if (!opts.dryRun) {
            await db.customer.update({
              where: { id: row.id },
              data: { phoneLast4: next.phoneLast4 as string, phoneNeedsReview: true },
            });
          }
          continue;
        }
      }
      report.updated++;
      if (!opts.dryRun) {
        await db.customer.update({
          where: { id: row.id },
          data: { ...next, phoneNeedsReview: false } as Prisma.CustomerUncheckedUpdateInput,
        });
      }
    }
  }
  return { ...report, lastId: cursor };
}
