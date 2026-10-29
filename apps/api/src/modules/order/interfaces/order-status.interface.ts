// CH-5b: the parameter and pipeline types of OrderService.updateOrderStatus
// and recallOrder (order/status/). Declarations only.
import type { Prisma } from '@prisma/client';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import type {
  BusinessId,
  OrderId,
  SettleCloseFacts,
  TableStatus,
  UserId,
} from '@ocopus/domain';
import type { OfflineContext } from 'src/lib/sync/offline-context';
import type { CatalogStockStateChange } from 'src/lib/events/inventory.events';
import type { ORDER_TABLE_INCLUDE } from 'src/lib/tables/table-projection';
import type { OrderLifecycleHooks } from '../order-lifecycle-hooks';
import type { UpdateOrderStatusDto } from '../dto';
import type { OrderItem, OrderTimestamps } from './order.interface';
import type { OrderActor } from './order-service.interface';
import type { StockReconcileRequest } from './order-call-options.interface';

export type Tx = Prisma.TransactionClient;

/** The order row as read under its lock (`withLockedOrder`). */
export type LockedOrder = Prisma.OrderGetPayload<object>;

/** The order as status routes answer it (with its table). */
export type OrderWithTable = Prisma.OrderGetPayload<{
  include: typeof ORDER_TABLE_INCLUDE;
}>;

/** QA-5: what the order's delivery did. */
export type DeliveryMove = 'picked_up' | 'delivered';

/** BE-OO-06: the unpaid-order sweep's cutoff. */
export interface ExpireUnpaidCutoff {
  notTouchedSince: Date;
}

/** The options of `OrderService.updateOrderStatus`. */
export interface UpdateOrderStatusOptions {
  decision?: 'accept' | 'reject';
  customerCancel?: boolean;
  /** BE-OO-06: the unpaid-order sweep; the row must be untouched since. */
  expireUnpaid?: ExpireUnpaidCutoff;
  /**
   * OFF-03a: a status change replayed from a device. Monotonic: a status
   * the server is already at or past is a no-op (`replayed`); a cancel of
   * an order the kitchen got (or with a payment) needs MANAGER+ offline.
   */
  offline?: OfflineContext;
  /**
   * QA P0-1: a payment just settled the order. Closes it only if it is
   * kitchen done (`serving`) and nothing is left to pay, else a no-op;
   * never throws for a state that moved on. Audited as `system`.
   */
  settledClose?: boolean;
  /**
   * QA P2-12: "ready in N minutes" given on accept; sets the order's
   * `estimatedCompletionTime`, which the guest tracker shows.
   */
  estimatedMinutes?: number;
  /**
   * QA P2-10: the system accepts a later QR round for a table whose
   * party staff already accepted (`ordering.qrSkipApprovalAfterAccept`).
   * Audited as `system`; only a waiting table-QR order.
   */
  autoAccept?: boolean;
  /**
   * QA-5: the order's delivery moved it. `picked_up`: kitchen done (the
   * food left with the rider; every live line served, off the KDS).
   * `delivered`: closed when settled, else kitchen done (it then closes
   * on its payment). A no-op when the order is already there, past it,
   * or not accepted; never throws for a state that moved on. Audited
   * as `system` when no staff user moved the delivery (the rider link).
   */
  deliveryMove?: DeliveryMove;
}

/** The arguments of `updateOrderStatus`, as one object. */
export interface UpdateOrderStatusInput {
  businessId: BusinessId;
  orderId: OrderId;
  staffId: UserId;
  dto: UpdateOrderStatusDto;
  actor?: OrderActor;
  opts?: UpdateOrderStatusOptions;
}

/** A status request with what it implies worked out once. */
export interface StatusRequest extends UpdateOrderStatusInput {
  opts: UpdateOrderStatusOptions;
  offline?: OfflineContext;
  settledClose: boolean;
  deliveryMove: DeliveryMove | null;
  autoAccept: boolean;
  customerCancel: boolean;
  expireUnpaid: ExpireUnpaidCutoff | null;
  /** A cancel nobody on staff made: the customer, or the unpaid sweep. */
  publicCancel: boolean;
  /** Who the audit row names (null: no staff user). */
  auditUserId: string | null;
  /** Who the order's own trail names. */
  performer: string;
  /** BE-OO-29: a staff reject with reason "spam". */
  spamReject: boolean;
}

/** What the request really writes (QA P0-1: kitchen done is not closed). */
export interface StatusPlan {
  target: string;
  /** Closed unpaid on purpose by a manager: the balance left. */
  closeUnpaidDue: number | null;
  /** "The kitchen is done": every live line goes out. */
  kitchenDone: boolean;
}

/** One status change being applied inside the order's transaction. */
export interface StatusStep {
  req: StatusRequest;
  existing: LockedOrder;
  plan: StatusPlan;
  /** QA P1-7: the manager whose till-PIN approval allowed a cancel. */
  cancelApprovedBy: string | null;
  now: string;
}

/** A status step after its write: the status actually stored. */
export interface WrittenStatusStep extends StatusStep {
  writtenStatus: string;
}

/** What the transaction hands to the after-commit step. */
export interface StatusTxResult {
  order: OrderWithTable | null;
  previousStatus: string;
  newStatus: string;
  existing: LockedOrder;
  tableFreed: boolean;
  freedStatus: TableStatus | null;
  qrPaused: boolean;
  stockStates: CatalogStockStateChange[];
  /** Nothing moved (a settle-close or delivery move that didn't apply). */
  settleNoop: boolean;
}

export interface UpdateOrderStatusResult {
  message: string;
  order: OrderWithTable | null;
  tableQrPaused?: boolean;
}

/** Timestamps a cancel may add beside the usual ones. */
export type CancelMarks = OrderTimestamps & {
  rejectedAt?: string;
  rejectedAsSpam?: boolean;
  cancelledBy?: string;
  expiredAt?: string;
};

/** QA P1-7: `OrderService.requireOrderActionApproval`'s request. */
export interface OrderActionApprovalRequest {
  businessId: BusinessId;
  orderId: OrderId;
  staffId: UserId;
  actor?: OrderActor;
  action: 'void' | 'cancel';
  sentToKitchen: boolean;
  paid?: boolean;
  token?: string;
}

/** The loyalty earn a completion runs (BE-CUS-19/20). */
export interface CompletionEarn {
  id: string;
  customerId: string;
  status: 'completed';
  pricing: unknown;
  orderNumber: string;
}

/** What the status pipeline needs from `OrderService`, bound per call. */
export interface OrderStatusDeps {
  withLockedOrder<T>(
    businessId: BusinessId,
    orderId: OrderId,
    fn: (tx: Tx, order: LockedOrder) => Promise<T>,
    offline?: OfflineContext,
  ): Promise<T>;
  requireOrderActionApproval(
    tx: Tx,
    p: OrderActionApprovalRequest,
  ): Promise<string | null>;
  releaseOrderPromotionsTx(
    tx: Tx,
    businessId: BusinessId,
    orderId: OrderId,
    staffId: UserId | null,
    reason: 'order_cancelled',
  ): Promise<void>;
  reconcileStock(
    tx: Tx,
    req: StockReconcileRequest,
  ): Promise<CatalogStockStateChange[]>;
  settleCloseFacts(
    db: Tx,
    businessId: BusinessId,
    order: LockedOrder,
  ): Promise<SettleCloseFacts>;
  deliveryUnderWay(
    db: Tx,
    businessId: BusinessId,
    orderId: OrderId,
  ): Promise<boolean>;
  lineSentToKitchen(order: { auditTrail: unknown }, item: OrderItem): boolean;
  kitchenStarted(item: OrderItem): boolean;
  offlineStatusIsNoop(current: string, requested: string): boolean;
  lifecycle: Pick<OrderLifecycleHooks, 'onAccept' | 'onSettle' | 'onRecall'>;
  loyalty: {
    earnOnCompletionTx(
      tx: Tx,
      businessId: BusinessId,
      order: CompletionEarn,
    ): Promise<void>;
  };
  events: EventEmitter2;
}

/** The options of `OrderService.recallOrder`. */
export interface RecallOrderOptions {
  source?: 'kds' | 'orders';
  reason?: string;
}

/** The arguments of `recallOrder`, as one object (`now` resolved). */
export interface RecallOrderInput {
  businessId: BusinessId;
  orderId: OrderId;
  staffId: UserId;
  opts: RecallOrderOptions;
  actor?: OrderActor;
  now: Date;
}

/** What the recall needs from `OrderService`. */
export interface OrderRecallDeps {
  prisma: Pick<Tx, 'business'>;
  withLockedOrder: OrderStatusDeps['withLockedOrder'];
  lifecycle: Pick<OrderLifecycleHooks, 'onRecall'>;
  events: EventEmitter2;
}
