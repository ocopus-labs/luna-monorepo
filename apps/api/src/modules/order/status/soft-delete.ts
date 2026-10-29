// CH-10: delete an order from the lists (OrderService.softDelete,
// unchanged): never an active one, never one with money or an invoice.
import type { BusinessId, OrderId, UserId } from '@ocopus/domain';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { RECEIVED_PAYMENT_STATUSES, loadOrderPayments } from 'src/lib/payments';
import { markOrderSalesDays } from 'src/lib/reporting';
import type { PrismaService } from 'src/modules/prisma';
import type {
  LockedOrder,
  OrderStatusDeps,
  Tx,
} from '../interfaces/order-status.interface';

/** What the delete needs from OrderService. */
export interface SoftDeleteDeps {
  prisma: PrismaService;
  withLockedOrder: OrderStatusDeps['withLockedOrder'];
}

/** The request facts the audit row records. */
export interface SoftDeleteContext {
  ipAddress?: string;
  userAgent?: string;
}

/** Which order, who deletes it, and the request facts. */
export interface SoftDeleteRequest {
  businessId: BusinessId;
  orderId: OrderId;
  staffId: UserId;
  orderNumber: string;
  context?: SoftDeleteContext;
}

/**
 * Money received, an invoice, or (AG-02) a 9(5) app order, which is a supply
 * reported in Table 14(b) even without a tax invoice of ours: it stays in the
 * sales and tax records.
 */
async function staysInRecords(tx: Tx, locked: LockedOrder): Promise<boolean> {
  const payments = await loadOrderPayments(tx, locked);
  const hasMoney = payments.some((p) =>
    (RECEIVED_PAYMENT_STATUSES as readonly string[]).includes(p.status),
  );
  if (hasMoney || locked.invoiceNumber) return true;
  return locked.taxRegime === 'ecom_9_5';
}

async function deleteLocked(
  tx: Tx,
  locked: LockedOrder,
  req: SoftDeleteRequest,
) {
  const { businessId, orderId, context } = req;
  if (await staysInRecords(tx, locked)) {
    throw new BadRequestException({
      code: 'ORDER_HAS_PAYMENTS',
      message:
        'This order has payments or an invoice, so it must stay in your sales and tax records. It cannot be deleted.',
    });
  }
  await tx.order.updateMany({
    where: { id: orderId, businessId },
    data: { deletedAt: new Date() },
  });
  await markOrderSalesDays(tx, businessId, [orderId]);
  await tx.auditLog.create({
    data: {
      businessId,
      userId: req.staffId,
      action: 'order.delete',
      resource: 'order',
      resourceId: orderId,
      details: { orderNumber: req.orderNumber } as object,
      ipAddress: context?.ipAddress,
      userAgent: context?.userAgent,
    },
  });
  return tx.order.findFirst({
    where: { id: orderId, businessId },
  });
}

/** Soft-delete the order (audited), or 404 / 400 as before. */
export async function softDeleteOrder(
  req: Omit<SoftDeleteRequest, 'orderNumber'>,
  deps: SoftDeleteDeps,
) {
  const { businessId, orderId } = req;
  const existing = await deps.prisma.order.findFirst({
    where: { id: orderId, businessId, deletedAt: null },
  });
  if (!existing) {
    throw new NotFoundException('Order not found');
  }
  if (existing.status === 'active') {
    throw new BadRequestException(
      'Cannot delete an active order. Cancel it first.',
    );
  }
  const full = { ...req, orderNumber: existing.orderNumber };
  const order = await deps.withLockedOrder(businessId, orderId, (tx, locked) =>
    deleteLocked(tx, locked, full),
  );
  return { message: 'Order deleted successfully', order };
}
