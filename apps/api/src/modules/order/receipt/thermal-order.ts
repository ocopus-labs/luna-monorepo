// CH-10: the one read behind the thermal receipt (OrderService.
// getThermalReceiptData, unchanged): the order with its table, staff, live
// payments and the business fields the receipt prints.
import type { BusinessId, OrderId } from '@ocopus/domain';
import { NotFoundException } from '@nestjs/common';
import type { PrismaService } from 'src/modules/prisma';
import { ORDER_TABLE_SELECT } from 'src/lib/tables/table-projection';

function findThermalOrder(
  prisma: PrismaService,
  businessId: BusinessId,
  orderId: OrderId,
) {
  return prisma.order.findFirst({
    where: { id: orderId, businessId, deletedAt: null },
    include: {
      table: { select: ORDER_TABLE_SELECT },
      staff: { select: { id: true, name: true } },
      payments: {
        where: { deletedAt: null, businessId },
        orderBy: { createdAt: 'asc' },
      },
      business: {
        select: {
          name: true,
          type: true,
          address: true,
          contact: true,
          businessInfo: true,
          timezone: true,
          // QA-F1 (RCP-1): the GST registration lives in `settings.tax`.
          settings: true,
        },
      },
    },
  });
}

/** The order as the thermal receipt reads it. */
export type ThermalOrder = NonNullable<
  Awaited<ReturnType<typeof findThermalOrder>>
>;

/** The order (tenant-scoped, not deleted), or 404. */
export async function readThermalOrder(
  prisma: PrismaService,
  businessId: BusinessId,
  orderId: OrderId,
): Promise<ThermalOrder> {
  const order = await findThermalOrder(prisma, businessId, orderId);
  if (!order) {
    throw new NotFoundException('Order not found');
  }
  return order;
}
