// CH-8: the parameter and pipeline types of OrderService's item lifecycle
// (order/items/): add a round, change a line's quantity or kitchen status,
// remove or void a line. Declarations only.
import type { EventEmitter2 } from '@nestjs/event-emitter';
import type { OrderId, TableStatus, UserId } from '@ocopus/domain';
import type { OrderMoneyChangedEvent } from 'src/lib/events';
import type { CatalogStockStateChange } from 'src/lib/events/inventory.events';
import type { AfterCommitEffects } from 'src/lib/orders/order-lifecycle';
import type { OfflineContext } from 'src/lib/sync/offline-context';
import type { OrderConsumptionService } from 'src/modules/inventory';
import type { MenuResponse } from 'src/modules/menu';
import type { PrismaService } from 'src/modules/prisma';
import type {
  AddItemsToOrderDto,
  CancelItemDto,
  UpdateItemQuantityDto,
} from '../dto';
import type { OrderGateway } from '../order.gateway';
import type { OrderLifecycleHooks } from '../order-lifecycle-hooks';
import type { PricedLine } from '../order-line-pricing';
import type { TaxInputsRow } from '../order-sync-pricing';
import type {
  OrderAuditEntry,
  OrderItem,
  OrderPricing,
  OrderTimestamps,
} from './order.interface';
import type {
  ItemStatus,
  OrderActor,
  ScopedOrderActor,
} from './order-service.interface';
import type {
  RepricedOrderRef,
  RepricedOrderWrite,
  StockScope,
} from './order-call-options.interface';
import type { CreateOrderDeps } from './order-create.interface';
import type {
  LockedOrder,
  OrderActionApprovalRequest,
  OrderStatusDeps,
  OrderWithTable,
  Tx,
} from './order-status.interface';

export type { LockedOrder, OrderWithTable, Tx };

/**
 * The staff user editing the order's lines (`userId`, who the trail names),
 * and the member whose role the paid-order, discount-share and void rules
 * read (`member`; absent for a system caller, which those rules skip).
 */
export interface ItemActor extends ScopedOrderActor {
  userId: UserId;
  member?: OrderActor;
}

/** The arguments of `addItemsToOrder`, as one object. */
export interface AddItemsInput {
  actor: ItemActor;
  orderId: OrderId;
  dto: AddItemsToOrderDto;
  /** OFF-03a: a round replayed from a device (`CreateOrderOptions.offline`). */
  offline?: OfflineContext;
}

/** The arguments of `updateItemQuantity`, as one object. */
export interface ItemQuantityInput {
  actor: ItemActor;
  orderId: OrderId;
  dto: UpdateItemQuantityDto;
}

/** One line of an order, by id (remove a line, change its status). */
export interface ItemRef {
  actor: ItemActor;
  orderId: OrderId;
  itemId: string;
}

/** The arguments of `updateItemStatus`, as one object. */
export interface ItemStatusInput extends ItemRef {
  status: ItemStatus;
}

/** The arguments of `bulkUpdateItemStatuses`, as one object. */
export interface BulkItemStatusInput {
  actor: ItemActor;
  orderId: OrderId;
  itemIds: string[];
  status: ItemStatus;
  /**
   * OFF-03a: a KDS bump replayed from a device. Item status never regresses
   * (`max(server, command)`, offline-write-brief §4.6): a bump the server is
   * already past, or on an order the server completed or cancelled, is a
   * no-op answered `replayed`, never an error.
   */
  offline?: OfflineContext;
}

/** The arguments of `cancelItem`, as one object. */
export interface CancelItemInput extends ItemRef {
  dto: CancelItemDto;
  /**
   * OFF-03a: a void replayed from a device. Voiding a line that is already
   * cancelled is the same end state (`replayed`); a line served on the
   * server meanwhile is refused; a void after the KOT needs the grant's
   * `voidAfterKot` (MANAGER+) or a valid offline approval (§4.5).
   */
  offline?: OfflineContext;
}

/** QA P1-7: a void's approval request (bound to the line it acts on). */
export interface ItemVoidApproval extends OrderActionApprovalRequest {
  itemId?: string;
  /** CQ-8: the units voided (a partial cancel or a lower quantity); absent = the whole line. */
  quantity?: number;
}

/** A status the order moves to (lines joined it, or the kitchen moved one). */
export interface DerivedOrderStatus {
  status: string;
  timestamps: OrderTimestamps;
}

/** `statusAfterAddingItems`'s order-status re-derivation. */
export type DeriveStatus = (
  items: OrderItem[],
  current: string,
) => string | null;

/** The order fields a status re-derivation reads (`applyDerivedStatus`). */
export interface DerivableOrder {
  status: string;
  timestamps: unknown;
  auditTrail: unknown;
  orderType?: string | null;
}

/** What a re-priced write answers (`writeRepricedOrder`). */
export interface RepricedItemsWrite {
  order: OrderWithTable | null;
  state: { excess: number };
}

/** A re-priced write with the stock it reconciled (`withStock`). */
export type StockedWrite = RepricedItemsWrite & {
  stockStates: CatalogStockStateChange[];
};

/** A kitchen-status change, as the transaction hands it to after-commit. */
export interface ItemStatusTxResult {
  order: OrderWithTable | null;
  derived: DerivedOrderStatus | null;
  previousStatus: string;
}

/** A KDS bump's transaction result (which lines moved, which were refused). */
export interface BulkStatusTxResult extends ItemStatusTxResult {
  updatedItemIds: string[];
  skippedItemIds: string[];
}

/** One status move applied to the lines (`moveLines`). */
export interface LineMoves {
  found: number;
  updatedItemIds: string[];
  skippedItemIds: string[];
}

/** A void's transaction result (the order cancelled with its last line). */
export interface CancelTxResult extends StockedWrite {
  /** CQ-8: the same cancel sent again (its cancelled part exists): nothing changed. */
  replayed?: boolean;
  /** The line now cancelled (the new part of a partial void, else the line). */
  cancelledItemId?: string;
  orderCancelled: boolean;
  derived: DerivedOrderStatus | null;
  previousStatus: string;
  freedStatus: TableStatus | null;
}

/** One void, judged and applied to the line inside the transaction. */
export interface CancelStep {
  input: CancelItemInput;
  existing: LockedOrder;
  items: OrderItem[];
  item: OrderItem;
  afterPayment: boolean;
  /** QA P1-7: the manager whose approval allowed a void after the KOT. */
  voidApprovedBy: string | null;
  now: string;
  auditTrail: OrderAuditEntry[];
  /** The order's lines still live after the void. */
  activeItems: OrderItem[];
  pricing: OrderPricing;
  /** CQ-8: a partial void: the units cancelled and the line kept at the rest. */
  partial?: { quantity: number; keptItemId: string; keptQuantity: number };
}

/** A round as priced before the order's lock is taken. */
export interface PricedRound {
  input: AddItemsInput;
  idempotencyKey?: string;
  fingerprint: string | null;
  lenient: boolean;
  menu: MenuResponse;
  priced: PricedLine[];
  overridden: Set<number>;
  atCapture: TaxInputsRow | null;
}

/** A round being written inside the order's transaction. */
export interface RoundStep {
  round: PricedRound;
  existing: LockedOrder;
  afterPayment: boolean;
  newItems: OrderItem[];
  allItems: OrderItem[];
  auditTrail: OrderAuditEntry[];
  now: string;
}

/** A round's transaction result. */
export interface RoundTxResult extends StockedWrite {
  moved: DerivedOrderStatus | null;
  previousStatus: string;
}

/** The voided line's after-commit effects (the freed table's floor event). */
export interface CancelCommit {
  input: CancelItemInput;
  result: CancelTxResult;
  effects: AfterCommitEffects;
}

/** What the item lifecycle needs from `OrderService`, bound per call. */
export interface OrderItemsDeps
  extends
    Pick<
      CreateOrderDeps,
      | 'priceLines'
      | 'priceLinesSync'
      | 'checkTillStock'
      | 'taxAtCapture'
      | 'resolveTax'
      | 'offlineIdConflict'
      | 'readyToServeOf'
      | 'underChargedStamp'
      | 'pricingSettings'
      | 'deriveOrderStatus'
    >,
    Pick<
      OrderStatusDeps,
      'withLockedOrder' | 'lineSentToKitchen' | 'kitchenStarted'
    > {
  prisma: Pick<PrismaService, 'order' | 'orderRound'>;
  events: EventEmitter2;
  gateway: Pick<OrderGateway, 'emitOrderUpdated' | 'emitItemStatusChanged'>;
  lifecycle: Pick<OrderLifecycleHooks, 'onSettle'>;
  consumption: Pick<OrderConsumptionService, 'checkLines'>;
  requireOrderActionApproval(
    tx: Tx,
    p: ItemVoidApproval,
  ): Promise<string | null>;
  withStock<T extends { order: unknown }>(
    tx: Tx,
    written: T,
    scope: StockScope,
    removed?: readonly OrderItem[],
  ): Promise<T & { stockStates: CatalogStockStateChange[] }>;
  writeRepricedOrder(
    tx: Tx,
    order: RepricedOrderRef,
    staffId: UserId,
    write: RepricedOrderWrite,
  ): Promise<RepricedItemsWrite>;
  repriceFrom(existing: OrderPricing, items: OrderItem[]): OrderPricing;
  closeWhenSettled(event: OrderMoneyChangedEvent): Promise<void>;
  roundItemsWithoutSaleFields<T extends object>(
    items: readonly T[],
    lenient: boolean,
  ): T[];
  assertInvoiceNotIssued(order: {
    invoiceNumber?: string | null;
    invoicedAt?: Date | null;
    pricing?: unknown;
    paymentStatus?: string | null;
  }): void;
  assertCanEditSettledOrder(
    order: { paymentStatus: string },
    actor?: OrderActor,
  ): boolean;
  assertLineDiscountShareKept(
    before: readonly OrderItem[],
    after: readonly OrderItem[],
    pricing: OrderPricing | null | undefined,
    actor: OrderActor | undefined,
  ): void;
  statusAfterAddingItems(
    order: { status: string; timestamps: unknown },
    newItems: readonly OrderItem[],
    allItems: OrderItem[],
    derive: DeriveStatus,
  ): DerivedOrderStatus | null;
}
