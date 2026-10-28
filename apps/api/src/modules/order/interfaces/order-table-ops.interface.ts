// CH-7: the parameter and pipeline types of OrderService.transferOrder,
// mergeOrders and splitOrder (order/table-ops/). Declarations only.
import type { EventEmitter2 } from '@nestjs/event-emitter';
import type {
  AfterCommitEffects,
  OrderSplitContext,
  OrderTransferContext,
} from 'src/lib/orders/order-lifecycle';
import type { OfflineContext } from 'src/lib/sync/offline-context';
import type { PrismaService } from 'src/modules/prisma';
import type { MergeOrderDto, SplitOrderDto, TransferOrderDto } from '../dto';
import type { OrderGateway } from '../order.gateway';
import type { OrderLifecycleHooks } from '../order-lifecycle-hooks';
import type {
  OrderAuditEntry,
  OrderItem,
  OrderPricing,
  OrderTimestamps,
} from './order.interface';
import type { ScopedOrderActor } from './order-service.interface';
import type {
  RepricedOrderRef,
  RepricedOrderWrite,
} from './order-call-options.interface';
import type {
  LockedOrder,
  OrderStatusDeps,
  OrderWithTable,
  Tx,
} from './order-status.interface';

export type { LockedOrder, OrderWithTable, Tx };

/** A {@link ScopedOrderActor} with the staff user who moves the bill. */
export interface TableOpsActor extends ScopedOrderActor {
  userId: string;
}

/** A split names its staff member on the new order (`staffName`). */
export interface SplitActor extends TableOpsActor {
  name: string;
}

/** `repointStockRows`: the moved lines' stock ledger rows, to re-point. */
export interface StockRowsMove {
  businessId: string;
  fromOrderId: string;
  toOrderId: string;
  lineIds: readonly string[];
}

/** The arguments of `transferOrder`, as one object. */
export interface TransferOrderInput {
  actor: TableOpsActor;
  orderId: string;
  dto: TransferOrderDto;
  /** LAN-02: a transfer a till captured while the outlet hub was authority. */
  offline?: OfflineContext;
}

/** The arguments of `mergeOrders`, as one object. */
export interface MergeOrdersInput {
  actor: TableOpsActor;
  targetOrderId: string;
  dto: MergeOrderDto;
  /** LAN-02: a merge a till captured while the outlet hub was authority. */
  offline?: OfflineContext;
}

/** The arguments of `splitOrder`, as one object. */
export interface SplitOrderInput {
  actor: SplitActor;
  orderId: string;
  dto: SplitOrderDto;
}

/** A transfer's answer (`deps.transferOrder`; a split that moves every line). */
export interface TransferOrderResult {
  message: string;
  order: OrderWithTable | null;
}

export interface SplitOffResult {
  message: string;
  sourceOrder: OrderWithTable | null;
  newOrder: OrderWithTable;
}

export type SplitOrderResult = TransferOrderResult | SplitOffResult;

/** What a re-priced write answers (`writeRepricedOrder`). */
export interface RepricedWriteResult {
  order: OrderWithTable | null;
}

/** The order row `assertInvoiceNotIssued` reads. */
export interface InvoiceCheckRow {
  invoiceNumber?: string | null;
  invoicedAt?: Date | null;
  pricing?: unknown;
  paymentStatus?: string | null;
}

/** A status the order moves to when lines join it (add-items, a merge). */
export interface AddedItemsStatus {
  status: string;
  timestamps: OrderTimestamps;
}

/** `statusAfterAddingItems`'s order-status re-derivation. */
export type DeriveStatus = (
  items: OrderItem[],
  current: string,
) => string | null;

/** What the table operations need from `OrderService`, bound per call. */
export interface OrderTableOpsDeps {
  prisma: Pick<PrismaService, '$transaction' | 'order'>;
  withLockedOrder: OrderStatusDeps['withLockedOrder'];
  releaseOrderPromotionsTx: OrderStatusDeps['releaseOrderPromotionsTx'];
  repriceFrom(existing: OrderPricing, items: OrderItem[]): OrderPricing;
  writeRepricedOrder(
    tx: Tx,
    order: RepricedOrderRef,
    staffId: string,
    write: RepricedOrderWrite,
  ): Promise<RepricedWriteResult>;
  deriveOrderStatus(
    items: OrderItem[],
    current: string,
    orderType?: string | null,
  ): string | null;
  statusAfterAddingItems(
    order: { status: string; timestamps: unknown },
    newItems: readonly OrderItem[],
    allItems: OrderItem[],
    derive: DeriveStatus,
  ): AddedItemsStatus | null;
  assertInvoiceNotIssued(order: InvoiceCheckRow): void;
  /** A split that moves every line is a transfer (the facade's own). */
  transferOrder(
    businessId: string,
    orderId: string,
    staffId: string,
    dto: TransferOrderDto,
  ): Promise<TransferOrderResult>;
  lifecycle: Pick<
    OrderLifecycleHooks,
    'beforeTransfer' | 'onTransfer' | 'onMerge' | 'beforeSplit'
  >;
  gateway: Pick<OrderGateway, 'emitOrderUpdated' | 'emitOrderCreated'>;
  events: EventEmitter2;
}

/** A transfer inside the order's lock. */
export interface TransferStep {
  input: TransferOrderInput;
  order: LockedOrder;
  effects: AfterCommitEffects;
}

/** A transfer whose target the table pack accepted. */
export interface CheckedTransfer extends TransferStep {
  transfer: OrderTransferContext;
  target: { tableNumber: string };
}

/** What a transfer's transaction hands to the after-commit step. */
export interface TransferTxResult {
  updated: OrderWithTable;
  order: LockedOrder;
}

/** Both orders of a merge, read fresh under their locks. */
export interface MergePair {
  target: LockedOrder;
  source: LockedOrder;
}

/** The merged bill, before anything is written. */
export interface MergedBill {
  sourceItems: OrderItem[];
  mergedItems: OrderItem[];
  pricing: OrderPricing;
  targetAudit: OrderAuditEntry[];
  sourceAudit: OrderAuditEntry[];
  /** A `ready` target taking kitchen lines goes back to the kitchen. */
  moved: AddedItemsStatus | null;
  now: string;
}

/** One merge in its transaction. */
export interface MergeStep {
  input: MergeOrdersInput;
  pair: MergePair;
  effects: AfterCommitEffects;
}

/** What a merge's transaction hands to the after-commit step. */
export interface MergeTxResult {
  updated: OrderWithTable | null;
  sourceOrder: LockedOrder;
  targetMoved: { from: string; to: string } | null;
}

/** The lines of a split: what moves, what stays. */
export interface SplitLines {
  itemsToMove: OrderItem[];
  itemsToKeep: OrderItem[];
}

/** One split in the source order's lock. */
export interface SplitStep {
  input: SplitOrderInput;
  source: LockedOrder;
  target: { tableNumber: string };
  lines: SplitLines;
  now: string;
}

/** What a split's transaction hands to the after-commit step. */
export interface SplitTxResult {
  updatedSource: OrderWithTable | null;
  newOrder: OrderWithTable;
}

/** The split context with the table the pack accepted. */
export interface CheckedSplit {
  split: OrderSplitContext;
  target: { tableNumber: string };
  effects: AfterCommitEffects;
}
