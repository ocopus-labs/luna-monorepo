import { Prisma } from '@prisma/client';
import {
  eraseCustomerPii,
  redactCustomerCopies,
  redactGuestBookings,
  withdrawAndZeroForErase,
} from 'src/lib/crypto';
import { invoiceTermCutoff, utcTimestamp } from './statutory-invoice';

type Tx = Prisma.TransactionClient;

export type RetentionEraseScope =
  { restaurantId: string; customerIds: string[] } | { restaurantIds: string[] };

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
  if ('restaurantIds' in scope && scope.restaurantIds.length === 0)
    return empty;

  const invoiceCutoff = invoiceTermCutoff(now);
  const inScope =
    'customerIds' in scope
      ? Prisma.sql`c."restaurant_id" = ${scope.restaurantId} AND c."id" IN (${Prisma.join(scope.customerIds)})`
      : Prisma.sql`c."restaurant_id" IN (${Prisma.join(scope.restaurantIds)})`;
  // A GST-registered buyer with an invoice still inside its term keeps its
  // GSTIN (`tax_id`, sealed): it is a field of that invoice (CGST Rule
  // 46(e)) and the GST return reads it from the customer. Read before the
  // erase nulls it, written back after.
  const keepTaxId = await tx.$queryRaw<
    { id: string; restaurant_id: string; tax_id: string }[]
  >`
    SELECT c."id", c."restaurant_id", c."tax_id" FROM "customers" c
    WHERE ${inScope} AND c."tax_id" IS NOT NULL
      AND EXISTS (SELECT 1 FROM "orders" o
                  WHERE o."restaurant_id" = c."restaurant_id" AND o."customer_id" = c."id"
                    AND o."invoice_number" IS NOT NULL AND o."status" <> 'cancelled'
                    AND o."created_at" >= ${utcTimestamp(invoiceCutoff)})`;

  const copies = await redactCustomerCopies(tx, scope, {
    keepStatutory: { invoiceCutoff },
  });
  // Feedback a guest wrote on their orders is theirs too.
  await tx.$executeRaw`
    UPDATE "orders" o SET "feedback" = NULL
    FROM "customers" c
    WHERE o."customer_id" = c."id" AND o."restaurant_id" = c."restaurant_id"
      AND ${inScope} AND o."feedback" IS NOT NULL`;
  // Bookings carry no customer id: matched by the phone index, before
  // eraseCustomerPii nulls it.
  const bookings = await redactGuestBookings(tx, scope);
  await withdrawAndZeroForErase(tx, scope);

  const customerWhere =
    'customerIds' in scope
      ? {
          restaurantId: scope.restaurantId,
          customerId: { in: scope.customerIds },
        }
      : { restaurantId: { in: scope.restaurantIds } };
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
            restaurantId: scope.restaurantId,
            type: 'adjust',
            account: { customerId: { in: scope.customerIds } },
          }
        : { restaurantId: { in: scope.restaurantIds }, type: 'adjust' },
    data: { description: 'Adjusted' },
  });

  const customers = await eraseCustomerPii(tx, scope, null);
  for (const k of keepTaxId) {
    await tx.$executeRaw`UPDATE "customers" SET "tax_id" = ${k.tax_id}
      WHERE "id" = ${k.id} AND "restaurant_id" = ${k.restaurant_id}`;
  }
  // The end-customer account is the person's own: the link goes.
  await tx.customer.updateMany({
    where:
      'customerIds' in scope
        ? { restaurantId: scope.restaurantId, id: { in: scope.customerIds } }
        : { restaurantId: { in: scope.restaurantIds } },
    data: { endCustomerId: null },
  });
  return { customers, ...copies, ...bookings, gstinsKept: keepTaxId.length };
}
