import { Prisma } from '@prisma/client';
import { ERASED_CUSTOMER_NAME } from './customer-pii';

type Tx = Prisma.TransactionClient;

/** What `orders.customer_info` / `payments.customer_info` become on erase. */
export const ERASED_CUSTOMER_INFO = { name: ERASED_CUSTOMER_NAME } as const;

/**
 * Redact the order/payment/delivery/receipt copies of the given customers'
 * contact details. `restaurantIds` mode serves owner-account erasure (every
 * customer of those businesses). Totals, GST fields and ids are untouched.
 */
export async function redactCustomerCopies(
  tx: Tx,
  scope:
    | { restaurantId: string; customerIds: string[] }
    | { restaurantIds: string[] }
    | { endCustomerId: string },
): Promise<{ orders: number; payments: number; deliveries: number; receipts: number }> {
  let orderWhere: Prisma.OrderWhereInput;
  if ('customerIds' in scope) {
    if (scope.customerIds.length === 0) return { orders: 0, payments: 0, deliveries: 0, receipts: 0 };
    orderWhere = { restaurantId: scope.restaurantId, customerId: { in: scope.customerIds } };
  } else if ('restaurantIds' in scope) {
    if (scope.restaurantIds.length === 0) return { orders: 0, payments: 0, deliveries: 0, receipts: 0 };
    orderWhere = { restaurantId: { in: scope.restaurantIds }, customerId: { not: null } };
  } else {
    orderWhere = { customer: { endCustomerId: scope.endCustomerId } };
  }
  const orderRows = await tx.order.findMany({ where: orderWhere, select: { id: true, restaurantId: true } });
  if (orderRows.length === 0) return { orders: 0, payments: 0, deliveries: 0, receipts: 0 };
  const orderIds = orderRows.map((o) => o.id);
  const restaurantIds = [...new Set(orderRows.map((o) => o.restaurantId))];

  const orders = await tx.order.updateMany({
    where: { id: { in: orderIds }, restaurantId: { in: restaurantIds } },
    data: { customerInfo: ERASED_CUSTOMER_INFO as object, deliveryAddress: null },
  });
  const payments = await tx.payment.updateMany({
    where: { orderId: { in: orderIds }, restaurantId: { in: restaurantIds } },
    data: { customerInfo: ERASED_CUSTOMER_INFO as object },
  });
  const deliveries = await tx.delivery.updateMany({
    where: { orderId: { in: orderIds }, restaurantId: { in: restaurantIds } },
    data: { customerName: ERASED_CUSTOMER_NAME, customerPhone: 'REDACTED', customerAddress: 'REDACTED' },
  });
  const receipts = await tx.receiptDelivery.updateMany({
    where: { orderId: { in: orderIds }, restaurantId: { in: restaurantIds } },
    data: { recipient: 'REDACTED' },
  });
  return {
    orders: orders.count,
    payments: payments.count,
    deliveries: deliveries.count,
    receipts: receipts.count,
  };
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
  scope: { restaurantIds: string[] } | { endCustomerId: string } | { restaurantId: string; customerIds: string[] },
): Promise<void> {
  let ids: Prisma.Sql;
  if ('customerIds' in scope) {
    if (scope.customerIds.length === 0) return;
    ids = Prisma.sql`SELECT "id" FROM "customers" WHERE "restaurant_id" = ${scope.restaurantId} AND "id" IN (${Prisma.join(scope.customerIds)})`;
  } else if ('restaurantIds' in scope) {
    if (scope.restaurantIds.length === 0) return;
    ids = Prisma.sql`SELECT "id" FROM "customers" WHERE "restaurant_id" IN (${Prisma.join(scope.restaurantIds)})`;
  } else {
    ids = Prisma.sql`SELECT "id" FROM "customers" WHERE "end_customer_id" = ${scope.endCustomerId}`;
  }
  await tx.$executeRaw`
    INSERT INTO "customer_consent_events"
      ("id", "restaurant_id", "customer_id", "channel", "purpose", "from_state",
       "to_state", "source", "notice_version", "created_at")
    SELECT gen_random_uuid()::text, c."restaurant_id", c."customer_id", c."channel",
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
