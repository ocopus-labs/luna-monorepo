// CH-10: `GET …/orders` (OrderService.getOrders, unchanged): one page of
// orders under the shared filter spec, contact masked, relations attached.
import type { BusinessId } from '@ocopus/domain';
import type { Prisma } from '@prisma/client';
import { presentOrdersContact } from 'src/lib/crypto';
import type { PrismaService } from 'src/modules/prisma';
import { ORDER_LIST_OMIT } from '../config/order.config';
import type { OrderListFilters } from '../interfaces/order-service.interface';
import { orderFiltersWhere } from './order-filters';
import { withListRelations } from './list-relations';

/** The list filters plus the page. */
export type OrderListQuery = OrderListFilters & {
  limit?: number;
  offset?: number;
};

/** A completion-time window lists newest-completed first. */
function listOrderBy(
  options: OrderListQuery | undefined,
):
  | Prisma.OrderOrderByWithRelationInput[]
  | Prisma.OrderOrderByWithRelationInput {
  const byCompletion = !!(options?.completedFrom || options?.completedTo);
  return byCompletion
    ? [{ actualCompletionTime: 'desc' }, { createdAt: 'desc' }]
    : { createdAt: 'desc' };
}

/** One page of the business's orders and the filtered total. */
export async function listOrders(
  prisma: PrismaService,
  businessId: BusinessId,
  options?: OrderListQuery,
) {
  const where = orderFiltersWhere(businessId, options);
  const take = options?.limit || 50;
  const skip = options?.offset || 0;
  const rows = await prisma.order.findMany({
    where,
    orderBy: listOrderBy(options),
    take,
    skip,
    omit: ORDER_LIST_OMIT,
  });
  // A first page that isn't full is the whole result: no count needed.
  const total =
    skip === 0 && rows.length < take
      ? rows.length
      : await prisma.order.count({ where });
  const orders = await withListRelations(prisma, businessId, rows);
  return { orders: presentOrdersContact(orders), total };
}
