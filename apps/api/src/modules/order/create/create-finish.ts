// CH-6: after the commit: stock patches, the packs' effects, the events and
// the instant sale's answer.
import { emitCatalogStockState } from 'src/lib/events/inventory.events';
import { OrderCompletedEvent, OrderCreatedEvent } from 'src/lib/events';
import type { InstantSaleTenders } from 'src/lib/orders/instant-sale';
import type {
  CommittedOrder,
  CreateDraft,
  CreateOrderDeps,
  CreateOrderResult,
  CreateSaleBlock,
} from '../interfaces/order-create.interface';

function saleBlockOf(
  tenders: InstantSaleTenders | undefined,
  drawerWarning: CreateSaleBlock['drawerWarning'],
): CreateSaleBlock {
  return {
    payments: (tenders?.outcomes ?? []).map((o) => o.payment),
    ...(tenders && tenders.change > 0 && { change: tenders.change }),
    ...(tenders?.drawerRecorded !== undefined && {
      drawerRecorded: tenders.drawerRecorded,
    }),
    ...(drawerWarning && { drawerWarning }),
    ...(tenders?.lateCashSessionId && {
      lateCash: { sessionId: tenders.lateCashSessionId },
    }),
  };
}

/**
 * ORD-3: the instant sale's after-commit side: open screens hear the money
 * change, the close is announced as any completion is (the loyalty job is
 * idempotent on `earn:<orderId>`), and the cashier is told when cash
 * reached no drawer.
 */
async function finishInstantSale(
  d: CreateDraft,
  done: CommittedOrder,
  deps: CreateOrderDeps,
): Promise<CreateOrderResult> {
  const { order, sale } = done;
  const businessId = d.req.businessId;
  if (sale.completed) {
    deps.events.emit(
      'order.completed',
      new OrderCompletedEvent(
        businessId,
        order.id,
        order.orderNumber,
        order.customerId ?? null,
        d.priced.pricing.total,
      ),
    );
  }
  const tenders = sale.tenders;
  const drawerWarning = await deps
    .payments()
    .afterInstantSale(businessId, order.id, tenders?.drawerRecorded);
  return {
    message: 'Order created successfully',
    order,
    sale: saleBlockOf(tenders, drawerWarning),
  };
}

export async function finishCreate(
  d: CreateDraft,
  done: CommittedOrder,
  deps: CreateOrderDeps,
): Promise<CreateOrderResult> {
  const { order } = done;
  const businessId = d.req.businessId;
  // Dishes the sale took out of stock: POS and menus patch in place.
  emitCatalogStockState(deps.events, businessId, done.stock.states);
  // ORD-2: what the packs queued in the transaction, now that it
  // committed: the delivery board's pending ticket (BE-DLV-02), the floor's
  // table event (BE-TBL-03) and a seated booking's link (best effort, as
  // the manual session start does).
  await done.effects.run();
  // Listeners handle WebSocket, usage tracking, notifications asynchronously.
  deps.events.emit(
    'order.created',
    new OrderCreatedEvent(
      businessId,
      order.id,
      order.orderNumber,
      d.place.dto.orderType,
      d.start.items.length,
      d.priced.pricing.total,
      d.req.staffId,
      order,
    ),
  );
  if (!d.req.settle) return { message: 'Order created successfully', order };
  return finishInstantSale(d, done, deps);
}
