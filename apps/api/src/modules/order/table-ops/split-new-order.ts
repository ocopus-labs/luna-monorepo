// CH-7: the split-off order: a new ticket on the target table carrying the
// moved lines, then its stock rows, its sales day and the audit row.
// Imported from its file, not the barrel: specs stub 'src/lib/common'.
import { assignDailyNumber } from 'src/lib/common/utils/daily-number.util';
import { generateOrderNumber } from 'src/lib/common';
import { sealContact } from 'src/lib/crypto';
import { markOrderSalesDays } from 'src/lib/reporting';
import { ORDER_TABLE_INCLUDE } from 'src/lib/tables/table-projection';
import type { OrderPricing } from '../interfaces';
import type {
  OrderWithTable,
  SplitStep,
  Tx,
} from '../interfaces/order-table-ops.interface';
import { repointStockRows } from './repoint-stock';

/** A bill with nothing to pay is settled (and invoiced) as it is made. */
function splitPaymentFields(pricing: OrderPricing) {
  return {
    paymentStatus: pricing.total > 0 ? 'pending' : 'paid',
    ...(pricing.total > 0 ? {} : { invoicedAt: new Date() }),
    balanceDue: pricing.total,
  };
}

/** The new order's number and bill. */
interface SplitOffBill {
  orderNumber: string;
  pricing: OrderPricing;
}

async function insertSplitOrder(
  tx: Tx,
  step: SplitStep,
  bill: SplitOffBill,
): Promise<OrderWithTable> {
  const { input, source, now } = step;
  const { businessId, userId: staffId, name: staffName } = input.actor;
  const { orderNumber, pricing } = bill;
  // The split-off order is a new ticket: it gets its own call number.
  const daily = await assignDailyNumber(tx, businessId);
  return tx.order.create({
    data: {
      orderNumber,
      dailyNumber: daily.dailyNumber,
      businessDay: daily.businessDay,
      businessId,
      // Inherit from the order being split, not the outlet's current
      // setting -- a split must never reinterpret the money it carries.
      currency: source.currency,
      customerId: source.customerId,
      tableId: input.dto.targetTableId,
      tableNumber: step.target.tableNumber,
      staffId,
      staffName,
      orderType: source.orderType,
      // Sealed copy (idempotent: a sealed source stays as it is).
      customerInfo: sealContact(source.customerInfo) as object,
      items: step.lines.itemsToMove as unknown as object[],
      pricing: pricing as unknown as object,
      discountsApplied: [],
      ...splitPaymentFields(pricing),
      status: source.status,
      priority: source.priority,
      timestamps: { placedAt: now } as object,
      auditTrail: [
        {
          action: 'order.split_in',
          performedBy: staffId,
          performedAt: now,
          details: {
            sourceOrderId: source.id,
            sourceOrderNumber: source.orderNumber,
          },
        },
      ] as object[],
    },
    include: ORDER_TABLE_INCLUDE,
  });
}

export async function createSplitOrder(
  tx: Tx,
  step: SplitStep,
  pricing: OrderPricing,
): Promise<OrderWithTable> {
  const { input, source } = step;
  const { businessId, userId } = input.actor;
  const { itemsToMove } = step.lines;
  const orderNumber = generateOrderNumber();
  const newOrder = await insertSplitOrder(tx, step, { orderNumber, pricing });
  await repointStockRows(tx, {
    businessId,
    fromOrderId: source.id,
    toOrderId: newOrder.id,
    lineIds: itemsToMove.map((i) => i.id),
  });
  await markOrderSalesDays(tx, businessId, [newOrder.id]);
  await tx.auditLog.create({
    data: {
      businessId,
      userId,
      action: 'order.split',
      resource: 'order',
      resourceId: input.orderId,
      details: {
        sourceOrderNumber: source.orderNumber,
        newOrderNumber: orderNumber,
        itemCount: itemsToMove.length,
        targetTableNumber: step.target.tableNumber,
      } as object,
    },
  });
  return newOrder;
}
