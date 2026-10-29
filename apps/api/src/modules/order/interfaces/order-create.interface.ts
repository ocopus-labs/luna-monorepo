// CH-6: the parameter and pipeline types of OrderService.createOrder and
// its transaction (order/create/). Declarations only.
import type { Payment, Prisma } from '@prisma/client';
import type {
  PerformedCommissionRequest,
  SalesCommissionRequest,
} from './order-commission.interface';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import type {
  BusinessId,
  OrderId,
  OrderTaxRegime,
  PricingDiscount,
  PromotionRule,
  TaxContext,
  UserId,
} from '@ocopus/domain';
import type { OfflineContext } from 'src/lib/sync/offline-context';
import type { CatalogStockStateChange } from 'src/lib/events/inventory.events';
import type { ORDER_TABLE_INCLUDE } from 'src/lib/tables/table-projection';
import type {
  AfterCommitEffects,
  DeliveryFeeOverrideRecord,
  OrderBeforeCreateContext,
  OrderDeliveryCharge,
  OrderTableRow,
} from 'src/lib/orders/order-lifecycle';
import type {
  InstantSalePayments,
  InstantSaleSettle,
  InstantSaleTenders,
} from 'src/lib/orders/instant-sale';
import type { OrderQuotaHint } from 'src/lib/billing';
import type { CommissionEarning } from 'src/lib/commission';
import type { OrderCouponTerms } from 'src/lib/loyalty';
import type { InventoryFlags } from 'src/modules/inventory';
import type { MenuResponse } from 'src/modules/menu';
import type { ApprovalGrant } from 'src/modules/manager-approval';
import type {
  LoyaltyService,
  OrderLoyaltyRedemption,
} from 'src/modules/loyalty';
import type { CouponService } from 'src/modules/coupon';
import type { PrismaService } from 'src/modules/prisma';
import type { TaxInputsRow } from '../order-sync-pricing';
import type { PricedLine } from '../order-line-pricing';
import type { AggregatorOrder } from '../order-aggregator';
import type { OrderLifecycleHooks } from '../order-lifecycle-hooks';
import type { ORDER_OUTLET_SELECT } from '../config/order.config';
import type { CreateOrderDto } from '../dto';
import type {
  OrderAuditEntry,
  OrderDiscount,
  OrderItem,
  OrderPricing,
  OrderTimestamps,
} from './order.interface';
import type {
  CreateOrderContext,
  CreateOrderOptions,
  OrderActor,
  SalespeopleOnOrder,
} from './order-service.interface';
import type {
  ManagerApprovalCheck,
  StockReconcileRequest,
} from './order-call-options.interface';

export type Tx = Prisma.TransactionClient;

/** The outlet row `createOrder` reads once (perf PR 2). */
export type CreateOutlet = Prisma.BusinessGetPayload<{
  select: typeof ORDER_OUTLET_SELECT;
}> | null;

/** The order as the create transaction returns it (with its table). */
export type CreatedOrder = Prisma.OrderGetPayload<object> & {
  table: OrderTableRow | null;
};

/** An order an earlier request with the same key created. */
export type ReplayedOrder = Prisma.OrderGetPayload<{
  include: typeof ORDER_TABLE_INCLUDE;
}>;

/** The arguments of `OrderService.createOrder`. */
export interface CreateOrderInput {
  businessId: BusinessId;
  staffId: UserId | null;
  staffName: string | null;
  dto: CreateOrderDto;
  context?: CreateOrderContext;
  options?: CreateOrderOptions;
}

/** What a create request implies, worked out before any read. */
export interface CreateRequest extends CreateOrderInput {
  idempotencyKey: string | undefined;
  /** The request fingerprint (with a key only). */
  fingerprint: string | null;
  /** ORD-3: an instant sale. */
  settle: InstantSaleSettle | undefined;
  offline: OfflineContext | undefined;
  /** Captured offline (not online through the outbox): commit and flag. */
  lenient: boolean;
  /**
   * CH-6b: the one clock reading of this create: the placed time, the call
   * number's day and, unless a trusted offline capture says otherwise, the
   * date the tax rules and schemes are taken at (`saleTimeOf`).
   */
  now: Date;
}

/** The `sale` block of an instant sale's answer. */
export interface CreateSaleBlock {
  payments: Payment[];
  change?: number;
  drawerRecorded?: boolean;
  drawerWarning?: { code: 'CASH_NOT_IN_DRAWER'; message: string };
  lateCash?: { sessionId: string };
}

/** What `createOrder` answers. */
export interface CreateOrderResult {
  message: string;
  order: CreatedOrder | ReplayedOrder;
  idempotentReplay?: boolean;
  sale?: CreateSaleBlock;
}

/** The outlet facts the create steps share. */
export interface CreateContext {
  trackingToken: string | undefined;
  outlet: CreateOutlet;
  inventory: InventoryFlags;
}

/** The lines, priced from the menu, with stock and salespeople. */
export interface CreateLines {
  menu: MenuResponse;
  priced: PricedLine[];
  /** Line indexes sold over an out-of-stock state. */
  overridden: Set<number>;
  sales: SalespeopleOnOrder | null;
}

/** Where the order sits: its table (packs' `beforeCreate`) and the dto after it. */
export interface CreatePlace {
  /** The request body, without a table the packs dropped. */
  dto: CreateOrderDto;
  lifecycle: OrderBeforeCreateContext;
  table: OrderTableRow | null;
}

/** The order's number, placed time and lines. */
export interface CreateStart {
  orderNumber: string;
  now: string;
  items: OrderItem[];
}

/** Everything the steps after the lines read. */
export interface CreateBasis {
  req: CreateRequest;
  ctx: CreateContext;
  lines: CreateLines;
  place: CreatePlace;
  start: CreateStart;
  app: AggregatorOrder | null;
}

export interface CreateRates {
  taxRate: number;
  serviceChargeRate?: number;
}

/** The discount approval: a manager's grant, or an offline device PIN. */
export interface CreateApproval {
  bill: {
    discount: { type: 'percentage' | 'fixed'; value: number };
    subtotal: number;
  } | null;
  approval: ApprovalGrant | null;
  offlineApprovedBy: string | null;
}

export interface CreatePromos {
  discount?: PricingDiscount;
  coupon?: { terms: OrderCouponTerms; discountAmount: number };
}

/** The bill: rates, schemes, approval, delivery, coupon and points. */
export interface CreatePricing {
  rates: CreateRates;
  taxContext: TaxContext;
  schemes: PromotionRule[];
  approval: CreateApproval;
  delivery: OrderDeliveryCharge | null;
  promos: CreatePromos;
  pricing: OrderPricing;
  redemption: OrderLoyaltyRedemption | null;
  discountedSubtotal: number;
}

/** The rows the order is written with. */
export interface CreateRecords {
  timestamps: OrderTimestamps;
  discountsApplied: OrderDiscount[];
  auditTrail: OrderAuditEntry[];
  estimatedCompletionTime: Date | null;
  earnings: CommissionEarning[];
  initialStatus: 'active' | 'ready';
  quotaHint: OrderQuotaHint | null;
}

/** Everything worked out before the transaction. */
export interface CreateDraft extends CreateBasis {
  priced: CreatePricing;
  records: CreateRecords;
}

/** ORD-3: what the instant sale recorded, filled in the transaction. */
export interface CreateSaleOutcome {
  tenders?: InstantSaleTenders;
  completed?: boolean;
}

/** The order committed, with what the transaction queued for after it. */
export interface CommittedOrder {
  order: CreatedOrder;
  sale: CreateSaleOutcome;
  effects: AfterCommitEffects;
  stock: { states: CatalogStockStateChange[] };
}

/** BE-24 / BE-DLV-07: the zone the delivery fee came from. */
export interface CreateDeliveryZone {
  zoneId: string | null;
  bandId?: string | null;
  estimatedMinutes?: number | null;
  /** BE-DLV-07: a manager's fee, audited in the transaction. */
  override?: DeliveryFeeOverrideRecord;
}

/** The order-creation transaction's inputs (was `createOrderTx`'s inline type). */
export interface CreateOrderTxParams {
  businessId: BusinessId;
  staffId: UserId | null;
  staffName: string | null;
  dto: CreateOrderDto;
  context?: CreateOrderContext;
  options?: CreateOrderOptions;
  orderNumber: string;
  /** CH-6b: the create's one clock reading (`CreateRequest.now`). */
  now: Date;
  currency: string;
  /** The business timezone, for the daily call number and the plan month. */
  timezone?: string | null;
  /** The business's inventory switches, read with the outlet. */
  inventory?: InventoryFlags;
  /** The plan limit read before the transaction. */
  quotaHint?: OrderQuotaHint | null;
  /** The order's table (display fields), read before the transaction. */
  table?: OrderTableRow | null;
  orderItems: OrderItem[];
  pricing: OrderPricing;
  discountsApplied: OrderDiscount[];
  estimatedCompletionTime: Date | null;
  timestamps: OrderTimestamps;
  auditTrail: OrderAuditEntry[];
  earnings: CommissionEarning[];
  idempotencyKey: string | null;
  idempotencyHash: string | null;
  deliveryZone?: CreateDeliveryZone;
  managerApprovalToken?: string;
  /** The discount the approval token was checked for. */
  approvalDiscount?: { type: 'percentage' | 'fixed'; value: number };
  /** RX-20: the amount that discount takes off (with line discounts). */
  approvalAmount?: number;
  /** RX-20: the sale's salesperson (validated user id). */
  salesStaffId?: string;
  /** A POS coupon, redeemed in the transaction (BE-CUS-27). */
  coupon?: { terms: OrderCouponTerms; discountAmount: number };
  /** Points to spend on the bill, in the transaction (BE-CUS-01). */
  redemption?: { points: number; discountedSubtotal: number };
  /** ORD-2: what the packs' `beforeCreate` decided (the order's table). */
  lifecycle: OrderBeforeCreateContext;
  /** ORD-2: the hooks' after-commit effects, run by the caller. */
  effects: AfterCommitEffects;
  /** Filled in with the availability changes the sale caused (BE-INV-08). */
  stock?: { states: CatalogStockStateChange[] };
  /**
   * CAT-6: the catalog items the lines were priced from (today's pricing
   * menu), so stock consumption pins recipes without a catalog read inside
   * the transaction. Absent for an offline replay priced from an older
   * price book: consumption then reads today's items, as before.
   */
  stockMenuItems?: MenuResponse['items'];
  /** `ready` when every line is ready to serve; else `active`. */
  initialStatus?: 'active' | 'ready';
  /** AG-02: an app order, paid to the app in this transaction. */
  app?: AggregatorOrder;
  /** OFF-03a: an offline command, recorded in this transaction. */
  offline?: OfflineContext;
  /** OFF-05a: the till order's tracking token (`tillTrackingToken`). */
  trackingToken?: string;
  /** ORD-3: settle the order in this transaction (an instant sale). */
  settle?: InstantSaleSettle;
  /** ORD-3: filled in with what the instant sale recorded. */
  sale?: CreateSaleOutcome;
}

/** `settleInstantSaleTx`'s request. */
export interface InstantSaleSettleTx {
  businessId: BusinessId;
  staffId: UserId | null;
  order: CreatedOrder;
  settle: InstantSaleSettle;
  total: number;
  context?: CreateOrderContext;
  offline?: OfflineContext;
  afterCommit: AfterCommitEffects['add'];
}

/** `OrderService.recordAppPaymentTx`'s request. */
export interface AppPaymentTx {
  businessId: BusinessId;
  order: { id: string; orderNumber: string; currency: string };
  app: AggregatorOrder;
  amount: number;
  pricing: OrderPricing;
  staffId: UserId | null;
}

/** `resolveTax`'s answer. */
export interface CreateTaxResolution {
  context: TaxContext;
  regimeDefaultRate: number;
  rateFor: (menuItemId: string) => {
    taxRate: number;
    taxCode?: string;
    taxInclusive?: boolean;
  };
  priceInclusion: Record<string, boolean> | null;
}

type Discount = { type: 'percentage' | 'fixed'; value: number };
type CatalogItems = MenuResponse['items'];

/**
 * What the create pipeline needs from OrderService, bound per call
 * (`createDeps()`), so specs that spy on or replace a helper still reach it.
 */
export interface CreateOrderDeps {
  prisma: PrismaService;
  lifecycle: OrderLifecycleHooks;
  loyalty: Pick<LoyaltyService, 'redeemForOrderTx'>;
  events: EventEmitter2;
  payments(): InstantSalePayments;
  coupons(): Pick<CouponService, 'recordRedemption'>;
  findOrderByIdempotencyKey(
    businessId: BusinessId,
    idempotencyKey: string,
    fingerprint: string,
  ): Promise<ReplayedOrder | null>;
  replayedSale(
    businessId: BusinessId,
    orderId: OrderId,
  ): Promise<CreateSaleBlock>;
  priceLines(
    businessId: BusinessId,
    items: CreateOrderDto['items'],
    allowUnavailable?: boolean,
  ): Promise<{ menu: MenuResponse; lines: PricedLine[] }>;
  priceLinesSync(
    businessId: BusinessId,
    items: CreateOrderDto['items'],
    offline: OfflineContext,
  ): Promise<{ menu: MenuResponse; lines: PricedLine[] }>;
  checkTillStock(
    businessId: BusinessId,
    priced: readonly PricedLine[],
    submitted: ReadonlyArray<{ stockOverride?: boolean }>,
    menuItems: CatalogItems,
    knownFlags?: InventoryFlags,
  ): Promise<Set<number>>;
  resolveSalespeople(
    businessId: BusinessId,
    dto: CreateOrderDto,
    lenient: boolean,
  ): Promise<SalespeopleOnOrder | null>;
  taxAtCapture(
    businessId: BusinessId,
    offline: OfflineContext | undefined,
  ): Promise<TaxInputsRow | null>;
  resolveTax(
    businessId: BusinessId,
    customerId: string | null | undefined,
    flatRate: number,
    menuItems: CatalogItems,
    orderTaxRegime?: OrderTaxRegime,
    atCapture?: TaxInputsRow | null,
    outlet?: CreateOutlet,
  ): Promise<CreateTaxResolution>;
  runningSchemes(
    businessId: BusinessId,
    outlet: CreateOutlet,
    at: Date,
  ): Promise<PromotionRule[]>;
  applyOfflineDiscountPolicy(
    businessId: BusinessId,
    offline: OfflineContext,
    discount: Discount,
    subtotal: number,
  ): Promise<string | null>;
  checkManagerApproval(check: ManagerApprovalCheck): Promise<ApprovalGrant>;
  deliveryChargeFor(
    businessId: BusinessId,
    dto: CreateOrderDto,
    subtotal: number,
    outletAddress: unknown,
    actorRole: string | null | undefined,
  ): Promise<OrderDeliveryCharge>;
  resolveTillPromotions(
    businessId: BusinessId,
    dto: CreateOrderDto,
    subtotal: number,
  ): Promise<CreatePromos>;
  previewRedemption(
    businessId: BusinessId,
    customerId: string | undefined,
    points: number,
    discountedSubtotal: number,
  ): Promise<OrderLoyaltyRedemption>;
  resolveCommissions(
    req: PerformedCommissionRequest,
  ): Promise<CommissionEarning[]>;
  resolveSalesCommissions(
    req: SalesCommissionRequest,
  ): Promise<CommissionEarning[]>;
  deriveOrderStatus(
    items: OrderItem[],
    currentOrderStatus: string,
    orderType?: string | null,
  ): string | null;
  orderQuotaHint(businessId: BusinessId): Promise<OrderQuotaHint | null>;
  reconcileStock(
    tx: Tx,
    req: StockReconcileRequest,
  ): Promise<CatalogStockStateChange[]>;
  settleInstantSaleTx(
    tx: Tx,
    p: InstantSaleSettleTx,
  ): Promise<{
    order: CreatedOrder;
    tenders: InstantSaleTenders;
    completed: boolean;
  }>;
  recordAppPaymentTx(tx: Tx, p: AppPaymentTx): Promise<unknown>;
  assertInstantSaleAllowed(
    dto: CreateOrderDto,
    options?: CreateOrderOptions,
  ): void;
  offlineIdConflict(): Error;
  assertLineDiscounts(
    priced: readonly PricedLine[],
    items: CreateOrderDto['items'],
  ): void;
  readyToServeOf(
    menu: Pick<MenuResponse, 'categories'>,
    menuItem: { categoryId?: string; requiresKitchen?: boolean | null },
    orderType?: string | null,
  ): boolean;
  underChargedStamp(
    offline: OfflineContext | undefined,
    lineIndex: number,
    line: { basePrice: number; modifierUnitPrice?: number },
  ): { offlineCapturedUnitPrice?: number };
  pricingSettings(settings: unknown): CreateRates;
  appOrderRates(rates: CreateRates, app: AggregatorOrder | null): CreateRates;
  trustedCaptureAt(offline: OfflineContext | undefined): Date | null;
  assertDiscountAllowed(
    discount: Discount,
    subtotal: number,
    actor?: OrderActor,
    hasManagerApproval?: boolean,
  ): boolean;
}
