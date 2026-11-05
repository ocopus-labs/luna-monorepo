// CH-9: the parameter and pipeline types of OrderService's pricing and
// discount routes (order/pricing/): quoteOrder, applyDiscount,
// setOrderCoupon, setLoyaltyRedemption, applyOfflinePriceAdjustmentTx and the
// re-price write. Declarations only.
import type { Logger } from '@nestjs/common';
import type {
  BusinessId,
  OrderId,
  OrderTaxRegime,
  PromotionHint,
  PromotionRule,
  UserId,
} from '@ocopus/domain';
import type { OfflineContext } from 'src/lib/sync/offline-context';
import type { OrderDeliveryCharge } from 'src/lib/orders/order-lifecycle';
import type { recomputeOrderPaymentState } from 'src/lib/payments';
import type { CouponService } from 'src/modules/coupon';
import type {
  LoyaltyService,
  OrderLoyaltyRedemption,
} from 'src/modules/loyalty';
import type { ApprovalGrant } from 'src/modules/manager-approval';
import type { PrismaService } from 'src/modules/prisma';
import type {
  ApplyDiscountDto,
  QuoteOrderDto,
  SetLoyaltyRedemptionDto,
  SetOrderCouponDto,
} from '../dto';
import type { OrderGateway } from '../order.gateway';
import type { AggregatorOrder } from '../order-aggregator';
import type { PricedLine } from '../order-line-pricing';
import type {
  OrderAuditEntry,
  OrderDiscount,
  OrderItem,
  OrderPricing,
} from './order.interface';
import type {
  OrderActor,
  QuoteLine,
  ScopedOrderActor,
} from './order-service.interface';
import type {
  ManagerApprovalCheck,
  RepricedOrderData,
  RepricedOrderRef,
  RepricedOrderWrite,
} from './order-call-options.interface';
import type {
  CreateOrderDeps,
  CreateOutlet,
  CreatePromos,
  CreateRates,
} from './order-create.interface';
import type {
  LockedOrder,
  OrderStatusDeps,
  OrderWithTable,
  Tx,
} from './order-status.interface';

export type { LockedOrder, OrderWithTable, Tx };

/** A discount as the till sends it. */
export interface DiscountTerms {
  type: 'percentage' | 'fixed';
  value: number;
}

/** A {@link ScopedOrderActor} with the staff user who changes the bill. */
export interface PricingActor extends ScopedOrderActor {
  userId: UserId;
}

/** What a re-priced write answers (`writeRepricedOrder`). */
export interface RepricedWriteResult {
  order: OrderWithTable | null;
  state: Awaited<ReturnType<typeof recomputeOrderPaymentState>>;
}

/** `writeRepricedOrder`'s arguments, as one object. */
export interface RepricedWriteRequest {
  tx: Tx;
  order: RepricedOrderRef;
  staffId: UserId;
  write: RepricedOrderWrite;
}

/** `settleRepricedPromotionsTx`'s arguments, as one object. */
export interface RepricedPromotionsSettle {
  tx: Tx;
  order: { id: string; businessId: BusinessId };
  staffId: UserId;
  data: Pick<RepricedOrderData, 'pricing' | 'auditTrail' | 'discountsApplied'>;
}

/** The arguments of `applyDiscount`, as one object. */
export interface ApplyDiscountInput {
  actor: PricingActor;
  orderId: OrderId;
  dto: ApplyDiscountDto;
  /** The caller's role, for the STAFF cap and a settled-bill edit. */
  caller?: OrderActor;
  /** OFF-03a: a discount replayed from a device. */
  offline?: OfflineContext;
}

/** The arguments of `setOrderCoupon`, as one object. */
export interface SetOrderCouponInput {
  actor: PricingActor;
  orderId: OrderId;
  dto: SetOrderCouponDto;
}

/** The arguments of `setLoyaltyRedemption`, as one object. */
export interface SetLoyaltyRedemptionInput {
  actor: PricingActor;
  orderId: OrderId;
  dto: SetLoyaltyRedemptionDto;
}

/** The arguments of `quoteOrder`, as one object. */
export interface QuoteOrderInput {
  businessId: BusinessId;
  dto: QuoteOrderDto;
  actor?: OrderActor;
  /**
   * RX-70: lines that are not on the catalog (an estimate's hand-typed
   * lines), priced with the cart by the shared engine at their own rate.
   * Built by `EstimateService` from validated values; never from a request
   * body (`OrderController` never passes it). Schemes never match them.
   */
  extraLines?: QuoteExtraLine[];
}

/** RX-70: a line not on the catalog, as the shared engine prices it. */
export interface QuoteExtraLine {
  id: string;
  name: string;
  quantity: number;
  /** quantity × unit price, rounded to the paisa. */
  totalPrice: number;
  lineDiscount?: PricedLine['lineDiscount'];
  /** Percent; under a flat rate the business's own rate replaces it. */
  taxRate: number;
  taxCode?: string;
}

/** The arguments of `applyOfflinePriceAdjustmentTx`, as one object. */
export interface OfflineAdjustmentInput {
  tx: Tx;
  actor: PricingActor;
  orderId: OrderId;
  /** Tax-inclusive: what the payment would leave due. */
  wanted: number;
  offline: OfflineContext;
}

/** `applyOfflineDiscountPolicy`'s arguments, as one object. */
export interface OfflineDiscountRequest {
  businessId: BusinessId;
  offline: OfflineContext;
  discount: DiscountTerms;
  subtotal: number;
}

/** The till's delivery zone on a quote. */
export interface QuoteDeliveryZone {
  zoneId: string;
  zoneName: string;
  estimatedMinutes: number | null;
  minOrderAmount: number | null;
}

/** CX5: the distance band on a quote. */
export interface QuoteDeliveryBand {
  bandId: string;
  maxKm: number;
  distanceKm: number | null;
  estimatedMinutes: number | null;
  minOrderAmount: number | null;
}

/** BE-DLV-07: the manager's fee and the matched fee it replaces. */
export interface QuoteDeliveryFeeOverride {
  amount: number;
  matchedFee: number | null;
}

/** What `quoteOrder` answers. */
export interface QuoteOrderResult {
  pricing: OrderPricing;
  currency: string;
  lines: QuoteLine[];
  taxRegime: OrderTaxRegime;
  taxNote: string | null;
  promotionHints?: PromotionHint[];
  deliveryZone?: QuoteDeliveryZone | null;
  deliveryBand?: QuoteDeliveryBand | null;
  deliveryFeeOverride?: QuoteDeliveryFeeOverride;
}

/** A quote line as the shared engine prices it (`toPricingLines`). */
export interface QuotePricingLine {
  id: string;
  name: string;
  menuItemId: string;
  categoryId?: string;
  variantId?: string;
  quantity: number;
  totalPrice: number;
  lineDiscount?: PricedLine['lineDiscount'];
  taxRate: number;
  taxCode?: string;
  taxInclusive?: boolean;
  /** RX-70: an estimate's hand-typed line (no scheme matches it). */
  noSchemes?: boolean;
}

/** The outlet row a quote reads (tax settings and schemes ride on it). */
export type QuoteOutlet = CreateOutlet;

/** A quote's tax resolution (`resolveTax`). */
export type QuoteTax = Awaited<ReturnType<CreateOrderDeps['resolveTax']>>;

/** What a quote priced before the bill: lines, schemes, promotions. */
export interface QuoteCart {
  input: QuoteOrderInput;
  outlet: QuoteOutlet;
  priced: PricedLine[];
  lines: QuotePricingLine[];
  quoteLines: QuoteLine[];
  rates: CreateRates;
  tax: QuoteTax;
  schemes: PromotionRule[];
  app: AggregatorOrder | null;
}

/** The bill a quote priced, plus the advisory points offer. */
export interface QuoteBill {
  pricing: OrderPricing;
  loyalty: Awaited<ReturnType<LoyaltyService['quoteRedemption']>> | null;
  delivery: OrderDeliveryCharge | null;
  promos: CreatePromos;
}

/** A coupon or points change, decided under the order's lock. */
export interface PromotionChange {
  order: OrderWithTable | LockedOrder | null;
  changed: boolean;
}

/** The order discount being applied, judged for the cap and approval. */
export interface JudgedDiscount {
  discount: DiscountTerms;
  subtotal: number;
  /** RX-20: line discounts are on the bill. */
  lined: boolean;
}

/** The approvals a discount carries onto its row and audit entry. */
export interface DiscountApprovals {
  /** A manager's till-PIN approval, used once in this transaction. */
  approval: ApprovalGrant | null;
  /** OFF-07: the manager whose device PIN approved it offline. */
  offlineApprovedBy: string | null;
}

/** An order's coupon line and audit entry, appended for a write. */
export interface PromotionRecords {
  auditTrail: OrderAuditEntry[];
  discountsApplied?: OrderDiscount[];
}

/** What the pricing routes need from OrderService, bound at call time. */
export interface OrderPricingDeps {
  prisma: PrismaService;
  loyalty: Pick<
    LoyaltyService,
    'releaseRedemptionTx' | 'redeemForOrderTx' | 'quoteRedemption'
  >;
  gateway: Pick<OrderGateway, 'emitOrderUpdated'>;
  logger: Pick<Logger, 'warn'>;
  coupons(): Pick<CouponService, 'validateAndCompute' | 'recordRedemption'>;
  withLockedOrder: OrderStatusDeps['withLockedOrder'];
  repriceFrom(existing: OrderPricing, items: OrderItem[]): OrderPricing;
  writeRepricedOrder(
    tx: Tx,
    order: RepricedOrderRef,
    staffId: UserId,
    write: RepricedOrderWrite,
  ): Promise<RepricedWriteResult>;
  releaseOrderPromotionsTx(
    tx: Tx,
    businessId: BusinessId,
    orderId: OrderId,
    staffId: UserId | null,
    reason: 'order_cancelled',
  ): Promise<void>;
  syncSalesCommissionsTx(
    tx: Tx,
    order: RepricedOrderRef,
    next: { items?: OrderItem[]; pricing: OrderPricing; status?: string },
  ): Promise<void>;
  checkManagerApproval(check: ManagerApprovalCheck): Promise<ApprovalGrant>;
  applyOfflineDiscountPolicy(
    businessId: BusinessId,
    offline: OfflineContext,
    discount: DiscountTerms,
    subtotal: number,
  ): Promise<string | null>;
  priceLines: CreateOrderDeps['priceLines'];
  resolveTax: CreateOrderDeps['resolveTax'];
  runningSchemes: CreateOrderDeps['runningSchemes'];
  deliveryChargeFor(
    businessId: BusinessId,
    dto: QuoteOrderDto,
    subtotal: number,
    outletAddress: unknown,
    actorRole: string | null | undefined,
  ): Promise<OrderDeliveryCharge>;
  resolveTillPromotions(
    businessId: BusinessId,
    dto: QuoteOrderDto,
    subtotal: number,
  ): Promise<CreatePromos>;
  previewRedemption: CreateOrderDeps['previewRedemption'];
  assertLineDiscounts: CreateOrderDeps['assertLineDiscounts'];
  pricingSettings: CreateOrderDeps['pricingSettings'];
  appOrderRates: CreateOrderDeps['appOrderRates'];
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
}

export type { OrderLoyaltyRedemption };
