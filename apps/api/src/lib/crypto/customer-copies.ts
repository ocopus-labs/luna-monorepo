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
