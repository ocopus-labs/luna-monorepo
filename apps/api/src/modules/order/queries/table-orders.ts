// CH-10: a table's open bills (OrderService.getOrdersByTable, unchanged).
import type { BusinessId } from '@ocopus/domain';
import { TABLE_HOLDING_ORDER_STATUSES } from '@ocopus/domain';
import { presentOrdersContact } from 'src/lib/crypto';
import type { PrismaService } from 'src/modules/prisma';

const CLOSED_UNPAID_WINDOW_MS = 24 * 60 * 60_000;

/**
 * The table's open bills (QA P3-6): every order still holding it (not
 * closed, whatever the kitchen says: preparing, ready, served, a QR order
 * waiting for staff), plus one closed in the last day with money still due
 * (a manager closed it unpaid), newest first.
 */
export async function tableOrders(
  prisma: PrismaService,
  businessId: BusinessId,
  tableId: string,
) {
  const orders = await prisma.order.findMany({
    where: {
      businessId,
      tableId,
      deletedAt: null,
      OR: [
        { status: { in: [...TABLE_HOLDING_ORDER_STATUSES] } },
        {
          status: 'completed',
          balanceDue: { gt: 0 },
          createdAt: { gte: new Date(Date.now() - CLOSED_UNPAID_WINDOW_MS) },
        },
      ],
    },
    orderBy: { createdAt: 'desc' },
    include: {
      staff: {
        select: { id: true, name: true, email: true },
      },
    },
  });
  return { orders: presentOrdersContact(orders) };
}
