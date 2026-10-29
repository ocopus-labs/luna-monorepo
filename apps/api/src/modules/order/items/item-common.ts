// CH-8: the checks and answers the item routes share: the order still takes
// edits, the line exists, the order re-read, and the re-priced answer.
import type { BusinessId, OrderId } from '@ocopus/domain';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { emitCatalogStockState } from 'src/lib/events/inventory.events';
import { ORDER_TABLE_INCLUDE } from 'src/lib/tables/table-projection';
import { assertAppOrderEditable } from '../order-aggregator';
import type { OrderItem } from '../interfaces';
import type {
  ItemActor,
  LockedOrder,
  OrderItemsDeps,
  OrderWithTable,
  StockedWrite,
  Tx,
} from '../interfaces/order-items.interface';
import type { StockScope } from '../interfaces/order-call-options.interface';

/** Not an aggregator order, and its tax invoice isn't issued (QA-1). */
export function assertEditableOrder(
  existing: LockedOrder,
  deps: Pick<OrderItemsDeps, 'assertInvoiceNotIssued'>,
): void {
  assertAppOrderEditable(existing);
  deps.assertInvoiceNotIssued(existing);
}

/** Quantity and removal edits only touch an `active` order. */
export function assertActiveOrder(existing: LockedOrder): void {
  if (existing.status !== 'active') {
    throw new BadRequestException('Cannot modify a non-active order');
  }
}

export function findLine(items: OrderItem[], itemId: string): OrderItem {
  const item = items.find((i) => i.id === itemId);
  if (!item) throw new NotFoundException('Item not found in order');
  return item;
}

/** The lines the bill is priced on (a cancelled line costs nothing). */
export const liveLines = (items: OrderItem[]): OrderItem[] =>
  items.filter((i) => i.status !== 'cancelled');

/** The order as the routes answer it, read in the order's transaction. */
export function reReadOrder(
  tx: Tx,
  businessId: BusinessId,
  orderId: OrderId,
): Promise<OrderWithTable | null> {
  return tx.order.findFirst({
    where: { id: orderId, businessId },
    include: ORDER_TABLE_INCLUDE,
  });
}

/** Whose stock a re-priced write reconciles (`withStock`). */
export const stockScopeOf = (
  actor: ItemActor,
  existing: LockedOrder,
): StockScope => ({
  businessId: actor.businessId,
  orderId: existing.id,
  staffId: actor.userId,
});

/** After commit: the stock state, the order's socket event, the answer. */
export function repricedAnswer(
  deps: Pick<OrderItemsDeps, 'events' | 'gateway'>,
  businessId: BusinessId,
  message: string,
  result: StockedWrite,
) {
  emitCatalogStockState(deps.events, businessId, result.stockStates);
  deps.gateway.emitOrderUpdated(businessId, result.order);
  return withRefundDue(message, result);
}

/** The answer, with what must be refunded when the bill fell below the paid. */
export function withRefundDue(
  message: string,
  result: Pick<StockedWrite, 'order' | 'state'>,
) {
  return {
    message,
    order: result.order,
    ...(result.state.excess > 0 && { refundDue: result.state.excess }),
  };
}
