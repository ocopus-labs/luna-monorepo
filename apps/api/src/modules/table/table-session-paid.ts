// CQ-23 (PD-14): "Paid · Clear table". A table's party has paid when every
// bill it has open is settled, or when the bill the session names closed
// paid (a paid order that closed by itself never frees its table: staff
// clear it). Read on the floor read, never stored.
import { REVENUE_PAYMENT_STATUSES } from '@ocopus/domain';
import type { Prisma } from '@prisma/client';

/** Money left on the open bills of a seated party, as the floor read sums it. */
export interface LiveSessionBill {
  due: number;
  items: number;
}

/** Open bills, every one settled: the party has paid (a ₹0 bill with lines counts). */
export function openBillsPaid(live: LiveSessionBill): boolean {
  return live.items > 0 && live.due <= 0.004;
}

/**
 * The ids, of `orderIds`, of orders that closed paid in this business (the
 * session's named order once it closed by itself). One query.
 */
export async function closedPaidOrderIds(
  db: Pick<Prisma.TransactionClient, 'order'>,
  businessId: string,
  orderIds: readonly string[],
): Promise<Set<string>> {
  if (orderIds.length === 0) return new Set();
  const rows = await db.order.findMany({
    where: {
      businessId,
      id: { in: [...orderIds] },
      deletedAt: null,
      status: 'completed',
      paymentStatus: { in: [...REVENUE_PAYMENT_STATUSES] },
    },
    select: { id: true },
  });
  return new Set(rows.map((r) => r.id));
}
