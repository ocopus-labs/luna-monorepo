import { Prisma } from '@prisma/client';
import { revokeStatementLinks } from 'src/lib/receivables/dues-privacy';
import { eraseEstimateDetails } from 'src/lib/estimates/estimate-privacy';
import {
  eraseCustomerPii,
  redactCustomerCopies,
  redactGuestBookings,
  withdrawAndZeroForErase,
} from 'src/lib/crypto';
import { invoiceTermCutoff, utcTimestamp } from './statutory-invoice';

type Tx = Prisma.TransactionClient;

export type RetentionEraseScope =
  { businessId: string; customerIds: string[] } | { businessIds: string[] };

export interface RetentionEraseSummary {
  customers: number;
  orders: number;
  payments: number;
  deliveries: number;
  receipts: number;
  reservations: number;
  waitlist: number;
  /** Buyers whose GSTIN stays for invoices inside their term. */
  gstinsKept: number;
}

function scopeSql(scope: RetentionEraseScope): Prisma.Sql {
  return 'customerIds' in scope
    ? Prisma.sql`c."business_id" = ${scope.businessId} AND c."id" IN (${Prisma.join(scope.customerIds)})`
    : Prisma.sql`c."business_id" IN (${Prisma.join(scope.businessIds)})`;
}

export interface StatutoryTaxId {
  id: string;
  business_id: string;
  tax_id: string;
}

/**
 * The buyers in scope whose GSTIN must survive their erasure: a
 * GST-registered buyer with an issued, uncancelled invoice still inside its
 * term keeps `tax_id` (sealed), a field of that invoice (CGST Rule 46(e))
 * that the GST return reads from the customer. Read before
 * `eraseCustomerPii` nulls it; {@link restoreStatutoryTaxIds} writes it back.
 * Shared by retention, offboarding and the per-customer DSR erase
 * (compliance PR-3, PR-4).
 */
export async function readStatutoryTaxIds(
  tx: Pick<Tx, '$queryRaw'>,
  scope: RetentionEraseScope,
  invoiceCutoff: Date,
): Promise<StatutoryTaxId[]> {
  if ('customerIds' in scope && scope.customerIds.length === 0) return [];
  if ('businessIds' in scope && scope.businessIds.length === 0) return [];
  return tx.$queryRaw<StatutoryTaxId[]>`
    SELECT c."id", c."business_id", c."tax_id" FROM "customers" c
    WHERE ${scopeSql(scope)} AND c."tax_id" IS NOT NULL
      AND EXISTS (SELECT 1 FROM "orders" o
                  WHERE o."business_id" = c."business_id" AND o."customer_id" = c."id"
                    AND o."invoice_number" IS NOT NULL AND o."status" <> 'cancelled'
                    AND o."created_at" >= ${utcTimestamp(invoiceCutoff)})`;
}

/** Write back the GSTINs {@link readStatutoryTaxIds} kept, after the erase. */
export async function restoreStatutoryTaxIds(
  tx: Pick<Tx, '$executeRaw'>,
  rows: readonly StatutoryTaxId[],
): Promise<void> {
  for (const k of rows) {
    await tx.$executeRaw`UPDATE "customers" SET "tax_id" = ${k.tax_id}
      WHERE "id" = ${k.id} AND "business_id" = ${k.business_id}`;
  }
}

/**
 * Crypto-erase guests because their retention ran out (inactive guests) or
 * their restaurant left (offboarding), compliance PR-3. The same steps as the
 * per-customer DSR erase (`CustomerDsrService.erase`), shared through the
 * `lib/crypto` helpers so they can't drift, with one difference: the order
 * and payment copies of a statutory invoice (₹50,000+ B2C, or a buyer
 * GSTIN, inside the invoice term) keep the recipient's name and address
 * (CGST Rule 46), losing only the phone and email.
 *
 * Runs inside the caller's transaction. Every statement is bounded to the
 * scope's business(es).
 */
export async function eraseGuestsForRetention(
  tx: Tx,
  scope: RetentionEraseScope,
  now: Date,
): Promise<RetentionEraseSummary> {
  const empty: RetentionEraseSummary = {
    customers: 0,
    orders: 0,
    payments: 0,
    deliveries: 0,
    receipts: 0,
    reservations: 0,
    waitlist: 0,
    gstinsKept: 0,
  };
  if ('customerIds' in scope && scope.customerIds.length === 0) return empty;
  if ('businessIds' in scope && scope.businessIds.length === 0) return empty;

  const invoiceCutoff = invoiceTermCutoff(now);
  const inScope = scopeSql(scope);
  const keepTaxId = await readStatutoryTaxIds(tx, scope, invoiceCutoff);

  const copies = await redactCustomerCopies(tx, scope, {
    keepStatutory: { invoiceCutoff },
  });
  // Feedback a guest wrote on their orders is theirs too.
  await tx.$executeRaw`
    UPDATE "orders" o SET "feedback" = NULL
    FROM "customers" c
    WHERE o."customer_id" = c."id" AND o."business_id" = c."business_id"
      AND ${inScope} AND o."feedback" IS NOT NULL`;
  // CX8: the same orders' reviews, as in the DSR erase: the guest's words and
  // shown name go (stars stay, unlinked), dish comments go, and the private
  // delivery ratings are deleted.
  await tx.$executeRaw`
    UPDATE "business_reviews" r SET "text" = NULL, "display_name" = NULL,
      "end_customer_id" = NULL
    FROM "orders" o JOIN "customers" c
      ON o."customer_id" = c."id" AND o."business_id" = c."business_id"
    WHERE r."order_id" = o."id" AND r."business_id" = o."business_id"
      AND ${inScope}
      AND (r."text" IS NOT NULL OR r."display_name" IS NOT NULL
           OR r."end_customer_id" IS NOT NULL)`;
  await tx.$executeRaw`
    UPDATE "menu_item_reviews" r SET "comment" = NULL
    FROM "orders" o JOIN "customers" c
      ON o."customer_id" = c."id" AND o."business_id" = c."business_id"
    WHERE r."order_id" = o."id" AND r."business_id" = o."business_id"
      AND ${inScope} AND r."comment" IS NOT NULL`;
  await tx.$executeRaw`
    DELETE FROM "delivery_feedback" f
    USING "orders" o JOIN "customers" c
      ON o."customer_id" = c."id" AND o."business_id" = c."business_id"
    WHERE f."order_id" = o."id" AND f."business_id" = o."business_id"
      AND ${inScope}`;
  // Bookings carry no customer id: matched by the phone index, before
  // eraseCustomerPii nulls it.
  const bookings = await redactGuestBookings(tx, scope);
  await withdrawAndZeroForErase(tx, scope);

  const customerWhere =
    'customerIds' in scope
      ? {
          businessId: scope.businessId,
          customerId: { in: scope.customerIds },
        }
      : { businessId: { in: scope.businessIds } };
  // The keyed phone hash on coupon uses would still link the person; the
  // provider message id points into the mail provider's logs; a manual
  // adjust reason may name them (same as the DSR erase).
  await tx.couponRedemption.updateMany({
    where: customerWhere,
    data: { customerKey: null },
  });
  await tx.campaignRecipient.updateMany({
    where: customerWhere,
    data: { providerMessageId: null },
  });
  await tx.loyaltyTransaction.updateMany({
    where:
      'customerIds' in scope
        ? {
            businessId: scope.businessId,
            type: 'adjust',
            account: { customerId: { in: scope.customerIds } },
          }
        : { businessId: { in: scope.businessIds }, type: 'adjust' },
    data: { description: 'Adjusted' },
  });
  // RX-31/31b: a receipt's note and a void's reason are free text that may
  // name them (same as the DSR erase); the receipt itself is an accounting
  // record and stays. The reason is required while voided, so it is
  // replaced, never emptied.
  await tx.customerReceipt.updateMany({
    where: customerWhere,
    data: { note: null },
  });
  await tx.customerReceipt.updateMany({
    where: { ...customerWhere, voidedAt: { not: null } },
    data: { voidReason: 'Removed on erasure' },
  });
  // RX-69: their statement links stop answering.
  await revokeStatementLinks(tx, customerWhere, 'erased');
  // RX-70: estimate notes and links (and, offboarding, walk-in names).
  await eraseEstimateDetails(tx, customerWhere);

  const customers = await eraseCustomerPii(tx, scope, null);
  await restoreStatutoryTaxIds(tx, keepTaxId);
  // The end-customer account is the person's own: the link goes.
  await tx.customer.updateMany({
    where:
      'customerIds' in scope
        ? { businessId: scope.businessId, id: { in: scope.customerIds } }
        : { businessId: { in: scope.businessIds } },
    data: { endCustomerId: null },
  });
  return { customers, ...copies, ...bookings, gstinsKept: keepTaxId.length };
}
