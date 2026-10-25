import { Prisma } from '@prisma/client';
import {
  CONTACT_ONLY_KEYS_SQL,
  statutoryInvoiceSql,
} from 'src/lib/retention/statutory-invoice';
import { ERASED_CUSTOMER_NAME, phoneIndexCandidates } from './customer-pii';
import { decryptField, isCiphertextEnvelope } from './field-encryption';

type Tx = Prisma.TransactionClient;

/**
 * Every phone blind index the given customers' guest copies may carry, per
 * business: the index stored on the customer plus, from the decrypted phone,
 * the current and previous index versions (a copy written before or during a
 * blind-index rotation). Read before `eraseCustomerPii` nulls them.
 */
async function phoneIndexesByBusiness(
  tx: Pick<Tx, 'customer'>,
  where: Prisma.CustomerWhereInput,
): Promise<Map<string, string[]>> {
  const rows = await tx.customer.findMany({
    where,
    select: { businessId: true, phone: true, phoneIndex: true },
  });
  const out = new Map<string, Set<string>>();
  for (const r of rows) {
    const set = out.get(r.businessId) ?? new Set<string>();
    if (r.phoneIndex) set.add(r.phoneIndex);
    const plain = r.phone ? decryptField(r.phone) : '';
    if (
      plain &&
      !isCiphertextEnvelope(plain) &&
      !plain.startsWith('REDACTED')
    ) {
      for (const idx of phoneIndexCandidates(plain)) set.add(idx);
    }
    if (set.size) out.set(r.businessId, set);
  }
  return new Map([...out].map(([k, v]) => [k, [...v]]));
}

/**
 * Every phone blind index one guest's copies may carry in their business
 * (compliance PR-4: the guest DSR export finds walk-in orders, reservations
 * and waitlist entries by it, exactly as the erase does).
 */
export async function guestPhoneIndexes(
  tx: Pick<Tx, 'customer'>,
  businessId: string,
  customerId: string,
): Promise<string[]> {
  const byBusiness = await phoneIndexesByBusiness(tx, {
    businessId,
    id: customerId,
  });
  return byBusiness.get(businessId) ?? [];
}

/** The order filter for a guest's walk-in copies (same business, by phone index). */
export function guestWalkInOrders(
  businessId: string,
  indexes: string[],
): Prisma.OrderWhereInput | null {
  return indexes.length ? ordersByPhoneIndex(businessId, indexes) : null;
}

/** Orders of one business whose sealed contact carries one of these indexes. */
function ordersByPhoneIndex(
  businessId: string,
  indexes: string[],
): Prisma.OrderWhereInput {
  return {
    businessId,
    OR: indexes.map((idx) => ({
      customerInfo: { path: ['phoneIndex'], equals: idx },
    })),
  };
}

/** What `orders.customer_info` / `payments.customer_info` become on erase. */
export const ERASED_CUSTOMER_INFO = { name: ERASED_CUSTOMER_NAME } as const;

/**
 * Redact the order/payment/delivery/receipt copies of the given customers'
 * contact details: their linked orders, plus walk-in orders whose sealed copy
 * carries their phone index (same business). `businessIds` mode serves
 * owner-account erasure (every guest copy of those deleted businesses).
 * Totals, GST fields and ids are untouched. Call it before the customers'
 * own phone and index are erased.
 *
 * `keepStatutory` (retention and tenant offboarding, compliance PR-3): an
 * order whose invoice legally needs the recipient (`statutoryInvoiceSql`:
 * ₹50,000+ B2C or a buyer GSTIN, inside the invoice term) keeps the name,
 * the sealed address, the delivery address and the payment's billing
 * address, and loses only the phone, email and their indexes.
 */
export async function redactCustomerCopies(
  tx: Tx,
  scope:
    | { businessId: string; customerIds: string[] }
    | { businessIds: string[] }
    | { endCustomerId: string },
  opts: { keepStatutory?: { invoiceCutoff: Date } } = {},
): Promise<{
  orders: number;
  payments: number;
  deliveries: number;
  receipts: number;
  /** Orders whose statutory invoice kept the recipient (`keepStatutory`). */
  statutoryKept?: number;
}> {
  let orderWhere: Prisma.OrderWhereInput;
  if ('customerIds' in scope) {
    if (scope.customerIds.length === 0)
      return { orders: 0, payments: 0, deliveries: 0, receipts: 0 };
    orderWhere = {
      businessId: scope.businessId,
      customerId: { in: scope.customerIds },
    };
  } else if ('businessIds' in scope) {
    if (scope.businessIds.length === 0)
      return { orders: 0, payments: 0, deliveries: 0, receipts: 0 };
    // Every guest copy of those (deleted) businesses, linked or walk-in.
    orderWhere = { businessId: { in: scope.businessIds } };
  } else {
    // Their profiles' orders, and every order the account placed itself
    // (QA-6 P1-3), whatever profile a typed phone sent it to.
    orderWhere = {
      OR: [
        { customer: { endCustomerId: scope.endCustomerId } },
        { endCustomerId: scope.endCustomerId },
      ],
    };
  }
  if (!('businessIds' in scope)) {
    // Walk-in orders: the till typed the phone without linking the customer.
    // Found by the sealed copy's blind index, in the same business only
    // (compliance PR-2).
    const byBusiness = await phoneIndexesByBusiness(
      tx,
      'customerIds' in scope
        ? { businessId: scope.businessId, id: { in: scope.customerIds } }
        : { endCustomerId: scope.endCustomerId },
    );
    const walkIns = [...byBusiness].map(([businessId, indexes]) =>
      ordersByPhoneIndex(businessId, indexes),
    );
    if (walkIns.length) orderWhere = { OR: [orderWhere, ...walkIns] };
  }
  const orderRows = await tx.order.findMany({
    where: orderWhere,
    select: { id: true, businessId: true },
  });
  if (orderRows.length === 0)
    return { orders: 0, payments: 0, deliveries: 0, receipts: 0 };
  let orderIds = orderRows.map((o) => o.id);
  const businessIds = [...new Set(orderRows.map((o) => o.businessId))];
  const allOrderIds = orderIds;

  // QA-6: a business-side erasure also drops the order's link to the guest's
  // global account, the JSON copy included (an order kept for its statutory
  // invoice keeps its `customer_info` otherwise).
  const unlinkJsonSql =
    'endCustomerId' in scope ? Prisma.empty : Prisma.sql` - 'endCustomerId'`;
  let kept = { orders: 0, payments: 0 };
  if (opts.keepStatutory) {
    const statutory = await tx.$queryRaw<{ id: string }[]>`
      SELECT o."id" FROM "orders" o
      WHERE o."id" IN (${Prisma.join(orderIds)})
        AND o."business_id" IN (${Prisma.join(businessIds)})
        AND ${statutoryInvoiceSql(opts.keepStatutory.invoiceCutoff)}`;
    if (statutory.length) {
      const keepIds = statutory.map((r) => r.id);
      const keepSet = new Set(keepIds);
      orderIds = orderIds.filter((id) => !keepSet.has(id));
      const o = await tx.$executeRaw`
        UPDATE "orders" SET
          "customer_info" = CASE WHEN jsonb_typeof("customer_info") = 'object'
            THEN "customer_info" - ${CONTACT_ONLY_KEYS_SQL}${unlinkJsonSql} ELSE '{}'::jsonb END,
          "delivery_notes" = NULL
        WHERE "id" IN (${Prisma.join(keepIds)})
          AND "business_id" IN (${Prisma.join(businessIds)})`;
      const p = await tx.$executeRaw`
        UPDATE "payments" SET
          "customer_info" = CASE WHEN jsonb_typeof("customer_info") = 'object'
            THEN "customer_info" - ${CONTACT_ONLY_KEYS_SQL} ELSE '{}'::jsonb END
        WHERE "order_id" IN (${Prisma.join(keepIds)})
          AND "business_id" IN (${Prisma.join(businessIds)})`;
      kept = { orders: o, payments: p };
    }
  }

  const orders = orderIds.length
    ? await tx.order.updateMany({
        where: { id: { in: orderIds }, businessId: { in: businessIds } },
        data: {
          customerInfo: ERASED_CUSTOMER_INFO as object,
          deliveryAddress: null,
          ...(opts.keepStatutory && { deliveryNotes: null }),
        },
      })
    : { count: 0 };
  // RX-24: the e-invoice copies of those invoices (the bulk payload, the
  // IRP's signed invoice and QR: buyer name, address, GSTIN). The IRN, ack,
  // number, date and total stay (the IRP's record of a report made).
  if (orderIds.length) {
    await tx.einvoiceDocument.updateMany({
      where: { orderId: { in: orderIds }, businessId: { in: businessIds } },
      data: {
        payload: null,
        signedInvoice: null,
        signedQrCode: null,
        lastError: null,
      },
    });
    // RX-25: the e-way bill bulk entry (buyer name, address, GSTIN). The
    // number, date, validity and transport stay (the portal's record).
    await tx.ewayBillDocument.updateMany({
      where: { orderId: { in: orderIds }, businessId: { in: businessIds } },
      data: { payload: null, lastError: null },
    });
  }
  // A business erasing its guest (or a deleted business) also drops the link
  // to the guest's global account, as for bookings; erasing the account
  // itself keeps the link to its own, anonymised orders (QA-6 P1-3).
  if (!('endCustomerId' in scope)) {
    await tx.order.updateMany({
      where: {
        id: { in: allOrderIds },
        businessId: { in: businessIds },
        endCustomerId: { not: null },
      },
      data: { endCustomerId: null },
    });
  }
  const payments = orderIds.length
    ? await tx.payment.updateMany({
        where: {
          orderId: { in: orderIds },
          businessId: { in: businessIds },
        },
        // The billing address is a sealed copy too (compliance PR-2).
        data: {
          customerInfo: ERASED_CUSTOMER_INFO as object,
          billingAddress: Prisma.DbNull,
        },
      })
    : { count: 0 };
  // Deliveries and receipts are not invoice fields: always redacted.
  orderIds = allOrderIds;
  const deliveries = await tx.delivery.updateMany({
    where: { orderId: { in: orderIds }, businessId: { in: businessIds } },
    data: {
      customerName: ERASED_CUSTOMER_NAME,
      customerPhone: 'REDACTED',
      customerAddress: 'REDACTED',
      // CX5: the exact pin, the guest's notes and staff's failed reason go
      // too (they were left for the 90-day sweep before).
      latitude: null,
      longitude: null,
      notes: null,
      failedReason: null,
    },
  });
  const receipts = await tx.receiptDelivery.updateMany({
    where: { orderId: { in: orderIds }, businessId: { in: businessIds } },
    data: { recipient: 'REDACTED' },
  });
  return {
    orders: orders.count + kept.orders,
    payments: payments.count + kept.payments,
    deliveries: deliveries.count,
    receipts: receipts.count,
    ...(opts.keepStatutory && { statutoryKept: kept.orders }),
  };
}

/**
 * Redact the reservation and waitlist rows of the given customers, found by
 * the phone blind index they share with the customer record (compliance
 * PR-2: those rows carry no `customer_id`), always within the customer's own
 * business. Call it before the customers' own `phone_index` is nulled. The
 * rows stay (covers, history) with the name replaced and contact and index
 * nulled. `businessIds` mode (owner-account erasure of deleted businesses)
 * redacts every booking of those businesses.
 *
 * CX11 online bookings: the tracker token, the device hash and the guest's
 * note go too (the token is a credential to the row), and a review written
 * from one of those bookings loses its words and shown name (the stars stay,
 * as for an order review). `endCustomerId` mode also takes the bookings the
 * account made online, whatever phone they carry.
 */
export async function redactGuestBookings(
  tx: Pick<Tx, 'customer' | 'reservation' | 'waitlistEntry'> &
    Partial<Pick<Tx, 'businessReview'>>,
  scope:
    | { businessId: string; customerIds: string[] }
    | { businessIds: string[] }
    | { endCustomerId: string },
): Promise<{ reservations: number; waitlist: number }> {
  const none = { reservations: 0, waitlist: 0 };
  // A business erasing its guest also drops the link to the guest's global
  // account (as for order reviews); erasing the account itself keeps the
  // link to its own, anonymised rows.
  const unlink = !('endCustomerId' in scope);
  const eraseReservations = async (where: Prisma.ReservationWhereInput) => {
    // Reviews first: the reservation filter still matches before its index goes.
    await tx.businessReview?.updateMany({
      where: { reservation: { is: where } },
      data: {
        text: null,
        displayName: null,
        ...(unlink && { endCustomerId: null }),
      },
    });
    return tx.reservation.updateMany({
      where,
      data: {
        customerName: ERASED_CUSTOMER_NAME,
        customerPhone: null,
        customerEmail: null,
        phoneIndex: null,
        specialRequests: null,
        trackingToken: null,
        deviceHash: null,
        ...(unlink && { endCustomerId: null }),
      },
    });
  };
  const erase = async (
    where: Prisma.ReservationWhereInput & Prisma.WaitlistEntryWhereInput,
  ) => {
    const reservations = await eraseReservations(where);
    const waitlist = await tx.waitlistEntry.updateMany({
      where,
      data: {
        customerName: ERASED_CUSTOMER_NAME,
        customerPhone: null,
        phoneIndex: null,
      },
    });
    return { reservations: reservations.count, waitlist: waitlist.count };
  };

  if ('businessIds' in scope) {
    if (scope.businessIds.length === 0) return none;
    return erase({ businessId: { in: scope.businessIds } });
  }

  if ('customerIds' in scope && scope.customerIds.length === 0) return none;
  const byBusiness = await phoneIndexesByBusiness(
    tx,
    'endCustomerId' in scope
      ? { endCustomerId: scope.endCustomerId }
      : { businessId: scope.businessId, id: { in: scope.customerIds } },
  );
  const total = { ...none };
  for (const [businessId, indexes] of byBusiness) {
    const n = await erase({ businessId, phoneIndex: { in: indexes } });
    total.reservations += n.reservations;
    total.waitlist += n.waitlist;
  }
  if ('endCustomerId' in scope) {
    const online = await eraseReservations({
      endCustomerId: scope.endCustomerId,
    });
    total.reservations += online.count;
  }
  return total;
}

/**
 * The non-PII side of erasure for bulk paths (owner-account and end-customer
 * erasure; BE-CUS-13, -30, brief §10): every `granted` consent goes to
 * `withdrawn` with an `erasure` event (the events stay as proof), and every
 * positive loyalty balance is zeroed with one `erase` ledger row
 * (`erase:<customerId>`, idempotent). The per-customer DSR erase does the
 * same through `CustomerConsentService` and its own ledger write.
 */
export async function withdrawAndZeroForErase(
  tx: Pick<Prisma.TransactionClient, '$executeRaw'>,
  scope:
    | { businessIds: string[] }
    | { endCustomerId: string }
    | { businessId: string; customerIds: string[] },
): Promise<void> {
  let ids: Prisma.Sql;
  if ('customerIds' in scope) {
    if (scope.customerIds.length === 0) return;
    ids = Prisma.sql`SELECT "id" FROM "customers" WHERE "business_id" = ${scope.businessId} AND "id" IN (${Prisma.join(scope.customerIds)})`;
  } else if ('businessIds' in scope) {
    if (scope.businessIds.length === 0) return;
    ids = Prisma.sql`SELECT "id" FROM "customers" WHERE "business_id" IN (${Prisma.join(scope.businessIds)})`;
  } else {
    ids = Prisma.sql`SELECT "id" FROM "customers" WHERE "end_customer_id" = ${scope.endCustomerId}`;
  }
  await tx.$executeRaw`
    INSERT INTO "customer_consent_events"
      ("id", "business_id", "customer_id", "channel", "purpose", "from_state",
       "to_state", "source", "notice_version", "created_at")
    SELECT gen_random_uuid()::text, c."business_id", c."customer_id", c."channel",
           c."purpose", c."state", 'withdrawn', 'erasure', c."notice_version", NOW()
    FROM "customer_consents" c
    WHERE c."state" = 'granted' AND c."customer_id" IN (${ids})`;
  await tx.$executeRaw`
    UPDATE "customer_consents"
    SET "state" = 'withdrawn', "source" = 'erasure', "updated_by" = NULL, "updated_at" = NOW()
    WHERE "state" = 'granted' AND "customer_id" IN (${ids})`;
  await tx.$executeRaw`
    INSERT INTO "loyalty_transactions"
      ("id", "loyalty_account_id", "type", "points", "balance", "idempotency_key",
       "description", "expired", "created_at")
    SELECT gen_random_uuid()::text, a."id", 'erase', -a."points", 0,
           'erase:' || a."customer_id", 'Customer erased', false, NOW()
    FROM "loyalty_accounts" a
    WHERE a."points" > 0 AND a."customer_id" IN (${ids})
    ON CONFLICT ("idempotency_key") DO NOTHING`;
  await tx.$executeRaw`
    UPDATE "loyalty_accounts" SET "points" = 0, "updated_at" = NOW()
    WHERE "points" > 0 AND "customer_id" IN (${ids})`;
}
