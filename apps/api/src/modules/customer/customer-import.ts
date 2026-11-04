import { InternalServerErrorException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  buildEncryptedCustomerPii,
  phoneIndexCandidates,
} from 'src/lib/crypto';
import type { PrismaService } from 'src/modules/prisma';

/**
 * RX-16: customers from a spreadsheet, on the encrypted path. Called only
 * through `CustomerService.findIdsByPhone` / `importBatch`.
 *
 * - A phone is matched through the blind index (every candidate during a
 *   key rotation), or the plaintext E.164 column when no key is set (dev),
 *   exactly as a single create checks for a duplicate. Erased and merged
 *   rows have no index, so they never match.
 * - New rows are written with `buildEncryptedCustomerPii` (AES-256-GCM
 *   ciphertext + blind index + last 4), in one `createMany` that skips a
 *   phone another writer created meanwhile (`(business_id, phone_index)` is
 *   unique), then re-read by index.
 * - One audit row per batch, with counts only. Nothing is logged.
 */

export interface CustomerImportInput {
  name: string;
  /** E.164 (resolved by the caller with `resolveCustomerPhone`). */
  phoneE164: string;
  email?: string;
  taxId?: string;
  city?: string;
  pincode?: string;
}

const LISTED = ['active', 'inactive'];

type Db = Pick<PrismaService, 'customer'> | Prisma.TransactionClient;

/** Every blind index a stored row may hold → the phone it stands for. */
function indexToPhone(phones: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const p of phones) {
    for (const idx of phoneIndexCandidates(p)) out.set(idx, p);
  }
  return out;
}

interface PhoneRow {
  id: string;
  phone: string | null;
  phoneIndex: string | null;
}

/**
 * How a row's phone is read back: through its blind index when keyed, the
 * plaintext E.164 column with no key (dev). Never by comparing ciphertext.
 */
function phoneReader(byIndex: ReadonlyMap<string, string>) {
  if (!byIndex.size) return (r: PhoneRow) => r.phone ?? undefined;
  return (r: PhoneRow) =>
    r.phoneIndex ? byIndex.get(r.phoneIndex) : undefined;
}

/** E.164 → live customer id, for those of `phones` that exist in the business. */
export async function customerIdsByPhone(
  db: Db,
  businessId: string,
  phones: readonly string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!phones.length) return out;
  const byIndex = indexToPhone(phones);
  const where: Prisma.CustomerWhereInput = byIndex.size
    ? { phoneIndex: { in: [...byIndex.keys()] } }
    : { phone: { in: [...phones] } };
  const rows = await db.customer.findMany({
    where: { businessId, status: { in: LISTED }, ...where },
    select: { id: true, phone: true, phoneIndex: true },
  });
  const phoneOf = phoneReader(byIndex);
  for (const r of rows) {
    const phone = phoneOf(r);
    if (phone && !out.has(phone)) out.set(phone, r.id);
  }
  return out;
}

/**
 * Create the customers whose phone isn't in the business yet; returns
 * E.164 → id for every input row (created or already there).
 */
export async function importCustomers(
  prisma: PrismaService,
  businessId: string,
  rows: readonly CustomerImportInput[],
  actor: { userId: string; ipAddress?: string; userAgent?: string },
): Promise<{ ids: Map<string, string>; created: number }> {
  try {
    return await writeImport(prisma, businessId, rows, actor);
  } catch (e) {
    // A Prisma error's message quotes the call's arguments (names, last 4
    // digits): never let it reach a log.
    if (e instanceof Prisma.PrismaClientKnownRequestError) {
      throw new InternalServerErrorException('Customer import failed');
    }
    if (e instanceof Prisma.PrismaClientValidationError) {
      throw new InternalServerErrorException('Customer import failed');
    }
    throw e;
  }
}

function writeImport(
  prisma: PrismaService,
  businessId: string,
  rows: readonly CustomerImportInput[],
  actor: { userId: string; ipAddress?: string; userAgent?: string },
): Promise<{ ids: Map<string, string>; created: number }> {
  return prisma.$transaction(async (tx) => {
    const phones = [...new Set(rows.map((r) => r.phoneE164))];
    const before = await customerIdsByPhone(tx, businessId, phones);
    const fresh = rows.filter(
      (r, i) =>
        !before.has(r.phoneE164) &&
        rows.findIndex((o) => o.phoneE164 === r.phoneE164) === i,
    );
    let created = 0;
    if (fresh.length) {
      const made = await tx.customer.createMany({
        data: fresh.map(
          (r) =>
            ({
              businessId,
              name: r.name,
              tags: [],
              createdBy: actor.userId,
              ...buildEncryptedCustomerPii({
                phone: r.phoneE164,
                ...(r.email && { email: r.email }),
                ...(r.taxId && { taxId: r.taxId }),
                ...((r.city || r.pincode) && {
                  // CustomerAddressDto's keys (the customer sheet reads them).
                  address: {
                    ...(r.city && { city: r.city }),
                    ...(r.pincode && { postalCode: r.pincode }),
                  },
                }),
              }),
            }) as Prisma.CustomerCreateManyInput,
        ),
        skipDuplicates: true,
      });
      created = made.count;
    }
    // Re-read whenever rows were tried: a phone another writer took between
    // the read above and the insert was skipped and belongs to them now.
    const ids = fresh.length
      ? await customerIdsByPhone(tx, businessId, phones)
      : before;
    if (created || rows.length) {
      await tx.auditLog.create({
        data: {
          businessId,
          userId: actor.userId,
          action: 'customer.import',
          resource: 'customer',
          resourceId: businessId,
          details: {
            rows: rows.length,
            created,
            existing: rows.length - created,
          } as object,
          ipAddress: actor.ipAddress,
          userAgent: actor.userAgent,
        },
      });
    }
    return { ids, created };
  });
}
