// Imported from its file, not the barrel: specs stub 'src/lib/common'.
import { assignDailyNumber } from 'src/lib/common/utils/daily-number.util';
import { touchAccounting } from 'src/lib/accounting';
import {
  lineTranslations,
  loadMenuNameTranslations,
  withLineTranslations,
} from 'src/lib/menu/menu-name-translations';
import {
  generatePaymentNumber,
  generateReceiptNumber,
} from 'src/lib/common/utils/number-generator.util';
import {
  aggregatorDuplicate,
  assertAppOrderEditable,
  resolveAggregatorOrder,
  validateAggregatorRequest,
  type AggregatorOrder,
} from './order-aggregator';
import {
  businessFinanceContext,
  parseFinanceRange,
  type FinanceRange,
} from 'src/lib/common/utils/finance-range.util';
import {
  FINANCE_EXPORT_MAX_ROWS,
  aggregatorOrderLabel,
  canAddItems,
  closeOutcome,
  closesOnSettle,
  deliveryHoldsOrder,
  invoiceIssued,
  OPEN_ORDER_STATUSES,
  type OrderStatus,
  type SettleCloseFacts,
  hasBalanceDue,
  TABLE_HOLDING_ORDER_STATUSES,
  type TableStatus,
  section95ShortLine,
  type OrderTaxRegime,
  deriveOrderStatus as deriveStatusFromLines,
  isKitchenLine,
  DIRECT_ORDER_TRANSITIONS,
  orderFlowOf,
  orderUsesKitchen,
  resolveReadyToServe,
  STAFF_MAX_DISCOUNT_PERCENT,
  OFFLINE_ITEM_STATUS_RANK,
  OFFLINE_ORDER_STATUS_RANK,
  OFFLINE_SYNC_LIMITS,
  offlineDiscountFigures,
  offlineDiscountVerdict,
  actsAsManager,
  billDiscountForApproval,
  firstNameOf,
  salespeopleOf,
  hasLineDiscounts,
  lineDiscountAmount,
  lineDiscountProblem,
  linePromotedAmount,
  netSubtotal,
  sameMoney,
  settingsVersionOf,
  tillTrackingToken,
  OFFLINE_FLAGS,
  assertLineWithinMrp,
  pricedLineMrp,
  carryPriceInclusion,
  inclusiveTaxSummary,
  linePriceInclusion,
  orderActionApproval,
  type OrderApprovalAction,
  counterSaleRule,
  settlesAtCreate,
} from '@ocopus/domain';
import {
  INSTANT_SALE_PAYMENTS,
  type InstantSalePayments,
  type InstantSaleSettle,
  type InstantSaleTenders,
} from 'src/lib/orders/instant-sale';
// From its file, not a barrel: the pure line valuation the returns use too.
import { orderLineValues } from 'src/lib/orders/returns';
import {
  consumeOrderQuota,
  orderQuotaHintOf,
  resolveEntitlement,
  type OrderQuotaHint,
} from 'src/lib/billing';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import { primaryFrontendUrl } from 'src/lib/common/utils/frontend-url.util';
import {
  itemSales,
  menuCategoryNames,
  placedOrdersByHour,
  resolveAnalyticsRange,
  markOrderSalesDays,
  salesByDay,
  salesFigures,
  salesRegister,
  salesRegisterCount,
  type SalesRegisterRow,
} from 'src/lib/reporting';
import {
  recordExportAudit,
  type FinanceExportAudit,
} from 'src/lib/common/utils/export-audit.util';
import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Optional,
  Inject,
  ServiceUnavailableException,
  UnprocessableEntityException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma';
import { Prisma } from '@prisma/client';
import { v4 as uuidv4 } from 'uuid';
import {
  CreateOrderDto,
  UpdateOrderStatusDto,
  AddItemsToOrderDto,
  UpdateItemQuantityDto,
  ApplyDiscountDto,
  CancelItemDto,
  TransferOrderDto,
  MergeOrderDto,
  SplitOrderDto,
  QuoteOrderDto,
  SetLoyaltyRedemptionDto,
  SetOrderCouponDto,
} from './dto';
import type {
  OrderItem,
  OrderPricing,
  OrderTimestamps,
  OrderDiscount,
  OrderAuditEntry,
} from './interfaces';
import { OrderGateway } from './order.gateway';
import {
  AfterCommitEffects,
  type DeliveryFeeOverrideRecord,
  type OrderBeforeCreateContext,
  type OrderDeliveryCharge,
  type OrderRecallContext,
  type OrderSettleContext,
  type OrderSplitContext,
  type OrderTransferContext,
} from 'src/lib/orders/order-lifecycle';
import { OrderLifecycleHooks } from './order-lifecycle-hooks';
import {
  consumeManagerApproval,
  consumeOrderActionApproval,
  discountAmountOn,
  findUsableManagerApproval,
  type ApprovalGrant,
} from 'src/modules/manager-approval';
import { priceSubmittedLines, type PricedLine } from './order-line-pricing';
import { defaultTargetMinutes } from './order-target-time';
import { buildOrderReceipt } from './order-receipt';
import {
  approvalRequiresManager,
  canDecidePendingOrder,
} from './order-approval-access';
import { isSpamReason, recordQrSpamReject } from 'src/lib/qr-abuse';
import { tableHasAcceptedPartyLocked } from 'src/lib/tables/table-release.util';
import { UsageTrackingService } from 'src/modules/subscription';
import {
  LoyaltyService,
  type OrderLoyaltyRedemption,
} from 'src/modules/loyalty';
import {
  CouponService,
  releaseCouponsForOrderTx,
  syncCouponRedemptionAmountTx,
} from 'src/modules/coupon';
import {
  couponDiscount,
  meetsCouponMinimum,
  redemptionCap,
  redemptionValue,
  type OrderCouponTerms,
} from 'src/lib/loyalty';
import {
  TaxService,
  resolvePlaceOfSupply,
  resolveTaxSettings,
} from 'src/modules/tax';
import { einvoicePrintFor, ewayBillPrintFor } from 'src/lib/einvoice';
import {
  businessPricingSettings,
  itemsWithPromotions,
  orderPromotionHints,
  linePromotionAmount,
  lineTaxInfo,
  ON_ACCOUNT_TENDER,
  priceOrder,
  pricingPromotionRules,
  printedPaymentMethod,
  toPricingLines,
  type PromotionHint,
  type PromotionRule,
  type ScheduledPromotionRule,
  withTaxRules,
  type PricingDiscount,
  type TaxContext,
} from '@ocopus/domain';
import {
  isPriceBookRevisionVerified,
  priceLinesForSync,
  taxInputsAtCapture,
  type TaxInputsRow,
} from './order-sync-pricing';
import {
  offlineCapUsed,
  type OfflineContext,
} from 'src/lib/sync/offline-context';
import { readPriceBookRow, type PriceBook } from 'src/lib/sync/price-book';
import {
  loadBusinessPromotions,
  runningPromotions,
  utcOffsetMinutes,
} from 'src/lib/promotions';
import { asHttpOrderItemErrors } from './order-modifier-validation';
import {
  decryptField,
  openContact,
  presentOrderContact,
  presentOrdersContact,
  sealContact,
} from 'src/lib/crypto';
// From its file, not the barrel: specs stub 'src/lib/common', which the
// inventory controllers (re-exported by the barrel's module) decorate with.
import {
  OrderConsumptionService,
  inventoryFlagsOf,
  type ConsumableLine,
  type InventoryFlags,
} from 'src/modules/inventory';
import { optionIdsOf } from 'src/lib/inventory';
import {
  emitCatalogStockState,
  type CatalogStockStateChange,
} from 'src/lib/events/inventory.events';
import { MenuService, type MenuResponse } from 'src/modules/menu';
import {
  assertSameRequest,
  generateOrderNumber,
  idempotencyKeyReused,
  isUniqueViolation,
  PrintService,
  requestFingerprint,
} from 'src/lib/common';
import type { ReceiptData } from 'src/lib/common';
import { withoutVoucherCodes } from 'src/lib/stored-value';
import {
  receiptDocumentTitle,
  receiptDueDate,
  receiptInvoiceDates,
} from '@ocopus/print';
import {
  calculateCommissions,
  type CommissionEarning,
  type CommissionRate,
} from 'src/lib/commission';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import {
  OrderCreatedEvent,
  OrderCompletedEvent,
  OrderStatusChangedEvent,
  ORDER_MONEY_CHANGED_EVENT,
  TABLE_UPDATED_EVENT,
  type OrderMoneyChangedEvent,
  type TableUpdatedEvent,
  emitTableUpdated,
} from 'src/lib/events';
import {
  MONEY_EPSILON,
  RECEIVED_PAYMENT_STATUSES,
  assertNoArmedGatewayAttempt,
  clearGatewayAttempts,
  deriveOrderPaymentState,
  loadOrderPayments,
  lockOrderForPayment,
  INVOICED_PAYMENT_STATUSES,
  MAX_REVENUE_WINDOW_DAYS,
  recomputeOrderPaymentState,
  roundMoney,
  gatewayPaymentInFlight,
  selfReportIdempotencyKey,
} from 'src/lib/payments';
import { getRoleRank, USER_ROLES } from 'src/lib/auth/roles.constants';
import {
  ORDER_TABLE_INCLUDE,
  ORDER_TABLE_SELECT,
} from 'src/lib/tables/table-projection';

/**
 * Provenance and links another *service* stamps on an order it is creating.
 *
 * Deliberately not part of `CreateOrderDto`: nothing here is validated by the
 * request pipe, because nothing here may ever come from a request body. A
 * client that could set `appointmentId` could attach its order to someone
 * else's booking; a client that could set `orderSource` could launder a
 * walk-in into booked revenue. `OrderController` does not pass this argument
 * at all.
 */
/**
 * Columns a list or KDS read leaves out (perf PR 2): the audit trail (it
 * grows with every change, ~1.8 KB an order, and only the order detail shows
 * it) and guest feedback. Neither is in the list contract (`OrderDto`).
 */
export const ORDER_LIST_OMIT = {
  auditTrail: true,
  feedback: true,
} as const satisfies Prisma.OrderOmit;

/** Request facts a staff route passes to `createOrder`. */
export interface CreateOrderContext {
  ipAddress?: string;
  userAgent?: string;
  actorRole?: string;
  /**
   * The plan's order limit from the business's cached access state (perf
   * PR 2); without it `createOrder` resolves the plan before its transaction.
   */
  quota?: OrderQuotaHint | null;
}

/**
 * The restaurant columns `createOrder` reads, once, before pricing: currency,
 * pricing and inventory settings, features, timezone, and the tax
 * registration inputs (address, type).
 */
/** BE-DLV-07: a manager's delivery fee on a till order, as audited. */
export type { DeliveryFeeOverrideRecord } from 'src/lib/orders/order-lifecycle';

export const ORDER_OUTLET_SELECT = {
  currency: true,
  settings: true,
  enabledFeatures: true,
  timezone: true,
  address: true,
  type: true,
} as const satisfies Prisma.BusinessSelect;

/** RX-20: a salesperson named on an order, as `resolveSalespeople` read them. */
interface SalespersonMember {
  /** `business_users.id` (what `staff_commissions` references). */
  memberId: string;
  rate: CommissionRate | null;
}

/**
 * QA POS-8: the roles the till offers as a salesperson. Not the accountant,
 * nor a franchise owner (on every company outlet's team); an owner only
 * outside a chain (`getSalespeople`).
 */
const SELLING_ROLES: ReadonlySet<string> = new Set([
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.STAFF,
]);

/** RX-20: the salespeople on an order (user ids), checked against the team. */
interface SalespeopleOnOrder {
  salesStaffId: string | null;
  /** Per submitted line, its own seller (null = the order's). */
  soldBy: (string | null)[];
  /** By user id. */
  members: Map<string, SalespersonMember>;
  /** Ids a synced offline sale named that aren't active members (dropped). */
  dropped: string[];
}

export interface CreateOrderOptions {
  /** Overrides the `pos` column default. `appointment` is the first non-POS caller inside the till. */
  orderSource?: string;
  /** Free-text analytics dimension alongside `orderType`. */
  orderChannel?: string;
  /**
   * Claim this appointment for the order being created, in the same
   * transaction that creates it.
   *
   * Doing it here rather than in a follow-up write is the whole point:
   * `Appointment.orderId` is unique, so two tills checking the same
   * appointment out at once must produce one order, not two. The claim is a
   * conditional `updateMany` on `orderId: null`; the loser matches no rows,
   * throws, and takes its own half-written order down with it. A post-commit
   * link would instead leave an orphan order with real money attached to it.
   */
  appointmentId?: string;
  /**
   * Who performed each line, as `BusinessUser` ids aligned to `dto.items` by
   * index. Drives commission; a `null` entry earns nothing.
   *
   * Index alignment rather than a field on `OrderItemDto` is on purpose.
   * `items` is the validated request body, and a client that could name the
   * performing staff could route another member's commission to itself. This
   * sits in the options argument, which no controller passes and no request can
   * reach — and the one caller that does pass it builds both arrays in the same
   * loop, so the alignment is local rather than a contract across a boundary.
   */
  performedBy?: (string | null)[];
  /**
   * Bill for work already performed, even if the catalog has since marked the
   * service unavailable.
   *
   * The availability flag means "do not let anyone order this now" — a
   * treatment withdrawn because the stylist who performed it has left. It
   * cannot mean "never invoice the appointment where it was performed
   * yesterday", which is what refusing here would amount to. Prices are still
   * validated; only the availability gate is lifted.
   */
  allowUnavailableItems?: boolean;
  /**
   * OFF-03a: the order replays an offline command (built by the sync
   * endpoint from a verified, signed command; never from a request body).
   * Client-minted order and line ids, price-book pricing, stock-outs and
   * 86'd items sold and flagged, an unseatable table left unseated, offline
   * discount caps instead of a manager token, and the `sync_commands` row
   * written in the order transaction.
   */
  offline?: OfflineContext;
}

/** OFF-03a: a KOT a device printed locally (`order.kot` payload). */
export interface OfflineKotPrint {
  /** Device time of the print, ISO. */
  printedAt?: string;
  /** The order lines the ticket carried. */
  lineIds?: string[];
}

/** One line of a quote, as the server priced it (`POST /orders/quote`). */
export interface QuoteLine {
  lineIndex: number;
  menuItemId: string;
  /** CAT-9: the variant priced. */
  variantId?: string;
  name: string;
  quantity: number;
  basePrice: number;
  modifierUnitPrice: number;
  totalPrice: number;
  taxRate: number;
  /** RX-20: what the line's own discount takes off `totalPrice`. */
  lineDiscountAmount?: number;
  /** RX-21: the scheme that took the most off the line. */
  promotionId?: string;
  /** RX-21: its name, for the till. */
  promotionName?: string;
  /** RX-21: what schemes took off `totalPrice` (before the line discount). */
  promotionAmount?: number;
}

/** Who is acting, for checks that depend on the member's role. */
/** Filters on `GET …/orders` and `GET …/orders/summary`. */
export interface OrderListFilters {
  status?: string;
  paymentStatus?: string;
  orderType?: string;
  fromDate?: Date;
  toDate?: Date;
  completedFrom?: Date;
  completedTo?: Date;
  /** RX-20: sold by this team member (user id): the order's salesperson or a line's. */
  salesStaffId?: string;
}

/** `auditTrail.performedBy` values that are not user ids (BE-ORD-04). */
const NON_USER_ACTORS: Record<string, string> = {
  customer: 'Customer',
  system: 'System',
  staff: 'Staff member',
  razorpay: 'Razorpay',
  stripe: 'Stripe',
  dodo: 'Dodo',
};

export interface OrderActor {
  role?: string | null;
  /** The signed-in user; manager approvals are bound to them. */
  userId?: string | null;
  /** Display name, for a table session an accept starts (BE-OO-25). */
  name?: string | null;
}

type ItemStatus = OrderItem['status'];
const ITEM_STATUSES = [
  'pending',
  'preparing',
  'ready',
  'served',
  'cancelled',
] as const;

/**
 * Allowed item status moves (ORD-08). The kitchen may step between pending /
 * preparing / ready to correct a mistake; `served` and `cancelled` are
 * terminal. Cancelling goes through cancelItem, which re-prices the order, so
 * nothing can be un-cancelled (and served free) through the status endpoint.
 */
const ITEM_STATUS_TRANSITIONS: Record<string, ItemStatus[]> = {
  pending: ['preparing', 'ready', 'served'],
  preparing: ['pending', 'ready', 'served'],
  ready: ['preparing', 'served'],
  served: [],
  cancelled: [],
};

/** Largest discount (percent of subtotal) STAFF may give without a manager (`@ocopus/domain`). */
export { STAFF_MAX_DISCOUNT_PERCENT };

/** BE-ORD-08: a completed order can be recalled for this long. */
export const RECALL_WINDOW_MINUTES = 10;

/** Order payment statuses meaning the bill is settled. */
const SETTLED_ORDER_PAYMENT_STATUSES = [
  'paid',
  'partially_refunded',
  'refunded',
];

/**
 * The customer's GSTIN in plaintext, or null (BE-CUS-09). `Customer.taxId` is
 * AES-GCM ciphertext at rest (`iv:tag:data`), and the place-of-supply state
 * code is the first two digits of the *plaintext*, so it is decrypted first,
 * as `tax/utils/return-data.ts` does. A failed decrypt (wrong key) hands back
 * the `iv:tag:data` value; that is treated as unknown (null, a local buyer)
 * rather than letting base64 that happens to start with two digits pick a
 * random state.
 */
export function plainCustomerGstin(
  stored: string | null | undefined,
): string | null {
  if (!stored) return null;
  const plain = decryptField(stored);
  return plain.includes(':') ? null : plain;
}

@Injectable()
export class OrderService {
  private readonly logger = new Logger(OrderService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly orderGateway: OrderGateway,
    private readonly usageTrackingService: UsageTrackingService,
    // ORD-2: the packs' order hooks (tables, delivery); never a pack import.
    private readonly lifecycle: OrderLifecycleHooks,
    private readonly loyaltyService: LoyaltyService,
    private readonly taxService: TaxService,
    private readonly orderConsumption: OrderConsumptionService,
    private readonly menuService: MenuService,
    private readonly eventEmitter: EventEmitter2,
    private readonly printService: PrintService,
    @Optional() private readonly couponService?: CouponService,
    // ORD-3: records an instant sale's tenders in the order's transaction.
    @Optional()
    @Inject(INSTANT_SALE_PAYMENTS)
    private readonly paymentService?: InstantSalePayments,
  ) {}

  private payments(): InstantSalePayments {
    if (!this.paymentService) {
      throw new ServiceUnavailableException(
        'Payments are not available right now. Nothing was sold.',
      );
    }
    return this.paymentService;
  }

  private coupons(): CouponService {
    if (!this.couponService) {
      throw new ServiceUnavailableException(
        'Coupons are not available right now.',
      );
    }
    return this.couponService;
  }

  /**
   * Price submitted lines from this business's own menu (order-line-pricing):
   * item and option prices and names come from the menu, never the request;
   * unknown or unavailable items and options, combos with a missing
   * component, stale prices and broken modifier-group rules are a 400
   * `ORDER_ITEM_INVALID`. Returns the menu too, so callers don't re-read it.
   *
   * CAT-4: the menu is the pricing menu of these lines (`getPricingMenu`:
   * the named items, their combo components, option groups and categories,
   * one statement), not the whole catalog; it prices exactly as the full
   * menu would (the catalog parity tool checks it). Downstream readers of
   * `menu` (tax, stock, kitchen, commissions, target time) only look up the
   * lines' items, their components and categories.
   */
  private async priceLines(
    businessId: string,
    items: CreateOrderDto['items'],
    allowUnavailable = false,
  ): Promise<{ menu: MenuResponse; lines: PricedLine[] }> {
    const menu = await this.menuService.getPricingMenu(
      businessId,
      lineItemIds(items),
    );
    // See `CreateOrderOptions.allowUnavailableItems`: an appointment
    // checkout invoices work already performed, so availability — which
    // governs whether something may be *ordered* — does not apply to it.
    const lines = priceSubmittedLines(menu, items, { allowUnavailable });
    return { menu, lines };
  }

  /**
   * Price lines captured offline (OFF-03a, offline-write-brief §4.1, §4.2):
   * from the price book revision the command cites when it is verified and
   * the captured unit prices match it, else from today's menu, flagging what
   * the manager should see. Items 86'd since are sold (the kitchen may have
   * cooked them) and flagged; an item in neither menu is a 400
   * `ORDER_ITEM_INVALID`. The returned menu carries R's copy of items priced
   * from R, so their tax code and rate are R's.
   */
  private async priceLinesSync(
    businessId: string,
    items: CreateOrderDto['items'],
    offline: OfflineContext,
  ): Promise<{ menu: MenuResponse; lines: PricedLine[] }> {
    // CAT-4: today's menu for these lines only (see `priceLines`); a cited
    // older revision still prices from its price book below, unchanged.
    const current = await this.menuService.getPricingMenu(
      businessId,
      lineItemIds(items),
    );
    let book: {
      revision: number;
      pricing: PriceBook;
      verified: boolean;
    } | null = null;
    if (offline.menuRevision !== current.revision) {
      const [row, next] = await Promise.all([
        // RX-17b: materialised (a v3 row is a delta against a full book).
        readPriceBookRow(this.prisma, businessId, offline.menuRevision),
        this.prisma.menuRevision.findFirst({
          where: {
            businessId,
            revision: { gt: offline.menuRevision },
          },
          orderBy: { revision: 'asc' },
          select: { publishedAt: true },
        }),
      ]);
      if (row) {
        book = {
          revision: row.revision,
          pricing: row.pricing,
          verified: isPriceBookRevisionVerified({
            book: row,
            next,
            currentRevision: current.revision,
            capturedAt: offline.capturedAt,
            // The device could have held R since its grant was issued (or,
            // captured online, since a moment before the capture).
            windowStart:
              offline.grant?.issuedAt ??
              new Date(
                offline.capturedAt.getTime() -
                  OFFLINE_SYNC_LIMITS.onlineMaxAgeMs,
              ),
            toleranceMs: OFFLINE_SYNC_LIMITS.clockToleranceMs,
          }),
        };
      }
    }
    const priced = asHttpOrderItemErrors(() =>
      priceLinesForSync({
        current: {
          items: current.items as unknown as PricedLine['menuItem'][],
          modifierGroups: current.modifierGroups,
          categories: current.categories,
          revision: current.revision,
        },
        book,
        citedRevision: offline.menuRevision,
        lines: items,
        capturedUnitPrices: offline.fields.capturedUnitPrices,
      }),
    );
    for (const flag of priced.flags) offline.flags.add(flag);
    if (priced.repriced.length > 0) {
      offline.notes.repriced = priced.repriced;
    }
    offline.underCharged = priced.underCharged;
    const menu = await this.fillSyncMenuGaps(businessId, current, {
      items: priced.menu.items as unknown as MenuResponse['items'],
      categories: priced.menu.categories as MenuResponse['categories'],
    });
    return {
      menu: { ...current, items: menu.items, categories: menu.categories },
      lines: priced.lines,
    };
  }

  /**
   * CAT-4: `current` is today's pricing menu of the lines, not the whole
   * catalog. Lines priced from revision R carry R's copy of their item,
   * whose combo components or category may not be in it (a component only R
   * had, an item that moved category since R). The full menu used to cover
   * both, and the stock walk (`oversold`) and ready-to-serve read them, so
   * read what's missing: today's copy of those components (and theirs) and
   * today's categories. Prices are already decided; nothing here re-prices.
   * Only replays priced from an older revision ever take these reads.
   */
  private async fillSyncMenuGaps(
    businessId: string,
    current: MenuResponse,
    menu: Pick<MenuResponse, 'items' | 'categories'>,
  ): Promise<Pick<MenuResponse, 'items' | 'categories'>> {
    const gaps = syncMenuGaps(menu.items, current);
    if (gaps.itemIds.length === 0 && !gaps.categories) return menu;
    const [more, todaysCategories] = await Promise.all([
      gaps.itemIds.length
        ? this.menuService.getPricingMenu(businessId, gaps.itemIds)
        : null,
      gaps.categories ? this.menuService.getCategories(businessId) : null,
    ]);
    const have = new Set(menu.items.map((i) => i.id));
    const items = [
      ...menu.items,
      ...(more?.items ?? []).filter((i) => !have.has(i.id)),
    ];
    // Today's categories win; R's only for one that no longer exists (as
    // `priceLinesForSync` merged them over the full menu).
    const today = [...(todaysCategories ?? []), ...(more?.categories ?? [])];
    const todayIds = new Set(today.map((c) => c.id));
    const categories = [
      ...dedupeById([...current.categories, ...today]),
      ...menu.categories.filter(
        (c) =>
          !todayIds.has(c.id) && !current.categories.some((x) => x.id === c.id),
      ),
    ];
    return { items, categories };
  }

  /**
   * The tax inputs in force when an offline command was captured, when the
   * settings changed after it (offline-write-brief §4.1: a rate is a legal
   * fact of the supply date). Null = the current settings (also when no
   * history row covers the capture: there is no backfill before OFF-02a).
   */
  /**
   * The offline capture time when the server can trust it, else null:
   * captured online, a suspect clock, or a time outside the grant or in the
   * future. A device clock must never pick an older, lower rate.
   */
  static trustedCaptureAt(offline: OfflineContext | undefined): Date | null {
    if (!offline || offline.online || offline.flags.has('clock_suspect')) {
      return null;
    }
    const tolerance = OFFLINE_SYNC_LIMITS.clockToleranceMs;
    if (
      !offline.grant ||
      offline.capturedAt.getTime() <
        offline.grant.issuedAt.getTime() - tolerance ||
      offline.capturedAt.getTime() > Date.now() + tolerance
    ) {
      return null;
    }
    return offline.capturedAt;
  }

  private async taxAtCapture(
    businessId: string,
    offline: OfflineContext | undefined,
  ): Promise<TaxInputsRow | null> {
    // Captured online, or a capture time the server can't trust: the
    // current settings.
    if (!OrderService.trustedCaptureAt(offline)) return null;
    const [inForce, later] = await Promise.all([
      this.prisma.taxSettingsHistory.findFirst({
        where: {
          businessId,
          effectiveAt: { lte: offline.capturedAt },
        },
        orderBy: { effectiveAt: 'desc' },
        select: { settings: true },
      }),
      this.prisma.taxSettingsHistory.findFirst({
        where: {
          businessId,
          effectiveAt: { gt: offline.capturedAt },
        },
        select: { id: true },
      }),
    ]);
    return taxInputsAtCapture({ inForce, changedSince: !!later });
  }

  /**
   * Auto-86 at the till (inventory-brief §5.3, D5, BE-INV-08): a line whose
   * dish or option is out by stock is a 409 `ITEM_OUT_OF_STOCK`
   * (`overridable: true`) until the cashier confirms and resends it with
   * `stockOverride`. Off with the feature or `availability.pos = off`.
   * Returns the line indexes sold over an out state (stamped on the line and
   * carried onto its ledger rows, so it is audited).
   */
  private async checkTillStock(
    businessId: string,
    priced: readonly PricedLine[],
    submitted: ReadonlyArray<{ stockOverride?: boolean }>,
    menuItems: MenuResponse['items'],
    knownFlags?: InventoryFlags,
  ): Promise<Set<number>> {
    const { overridden } = await this.orderConsumption.checkLines(
      businessId,
      'pos',
      priced.map((line, lineIndex) => {
        const opts = [
          line.modifiers?.size,
          line.modifiers?.spiceLevel,
          ...(line.modifiers?.addOns ?? []),
        ].filter((o): o is { id: string; name: string; price: number } => !!o);
        return {
          lineIndex,
          menuItemId: line.menuItem.id,
          name: line.name,
          optionIds: optionIdsOf(line.modifiers, line.variant?.id),
          optionNames: Object.fromEntries(opts.map((o) => [o.id, o.name])),
          stockOverride: submitted[lineIndex]?.stockOverride === true,
        };
      }),
      new Map(menuItems.map((mi) => [mi.id, mi])),
      knownFlags,
    );
    return new Set(overridden);
  }

  /**
   * `reconcileOrderConsumption` (BE-INV-07): inside the order's transaction,
   * after the write. Returns the availability changes to emit after commit.
   */
  private async reconcileStock(
    tx: Prisma.TransactionClient,
    businessId: string,
    orderId: string,
    staffId: string | null,
    removed: readonly OrderItem[] = [],
    knownFlags?: InventoryFlags,
    /** CAT-6: the lines' pricing menu items, already read in this request. */
    knownMenuItems?: MenuResponse['items'],
  ): Promise<CatalogStockStateChange[]> {
    const result = await this.orderConsumption.reconcile(
      tx,
      businessId,
      orderId,
      { userId: staffId, name: null },
      removed as unknown as ConsumableLine[],
      knownFlags,
      knownMenuItems,
    );
    return result.stockStates;
  }

  /**
   * D3: a line's stock becomes waste once the kitchen started it. A line
   * created `ready` (no kitchen: a bottled drink) hasn't been started, so
   * cancelling or removing it returns its stock; `prepStartedAt` is stamped
   * when the kitchen moves a line out of `pending`.
   */
  private static markKitchenStart(item: OrderItem, from: string): void {
    if (
      from === 'pending' &&
      !item.prepStartedAt &&
      item.status !== 'cancelled'
    ) {
      item.prepStartedAt = new Date().toISOString();
    }
  }

  /**
   * Re-point the stock ledger rows of lines that moved to another order
   * (merge, split). Reconcile finds rows by line id either way; this keeps
   * the order link on the movements list, the wastage log and the refund
   * restock right.
   */
  private static async repointStockRows(
    tx: Prisma.TransactionClient,
    businessId: string,
    fromOrderId: string,
    toOrderId: string,
    lineIds: readonly string[],
  ): Promise<void> {
    if (!lineIds.length) return;
    const moved = await tx.stockTransaction.updateMany({
      where: {
        businessId,
        orderId: fromOrderId,
        orderLineId: { in: [...lineIds] },
      },
      data: { orderId: toOrderId, reference: toOrderId },
    });
    // RX-29: each order's COGS comes from its stock rows, so both orders'
    // books are re-projected (the rows moved; their dates didn't).
    if (moved?.count) {
      await touchAccounting(tx, {
        businessId,
        docType: 'sales_invoice',
        docIds: [fromOrderId, toOrderId],
      });
    }
  }

  static kitchenStarted(item: OrderItem): boolean {
    return (
      item.status === 'preparing' ||
      item.status === 'served' ||
      !!item.prepStartedAt
    );
  }

  /**
   * OFF-03a (offline-write-brief §3.2 `order.status`, §4.6): a replayed
   * status change is monotonic. The server already at that status, or past
   * it (`completed`/`cancelled` win over any progress status), is a no-op.
   * A cancel of a completed order is not a no-op: it is refused normally.
   */
  static offlineStatusIsNoop(current: string, requested: string): boolean {
    if (current === requested) return true;
    if (current === 'completed' || current === 'cancelled') {
      return requested !== 'cancelled' && requested !== 'completed';
    }
    const cur = OFFLINE_ORDER_STATUS_RANK[current];
    const req = OFFLINE_ORDER_STATUS_RANK[requested];
    if (cur === undefined || req === undefined) return false;
    return requested !== 'cancelled' && requested !== 'completed' && req < cur;
  }

  /**
   * OFF-03a (offline-write-brief §4.5): the kitchen knows about this line: a
   * KOT listed it (`kotPrintedAt`, stamped since OFF-03a), the kitchen
   * started it, or a KOT was printed before per-line stamps existed (then
   * every kitchen line counts, the safe reading). Ready-to-serve lines never
   * go to the kitchen.
   */
  static lineSentToKitchen(
    order: { auditTrail: unknown },
    item: OrderItem,
  ): boolean {
    if (!isKitchenLine(item)) return false;
    if ((item as { kotPrintedAt?: unknown }).kotPrintedAt) return true;
    if (OrderService.kitchenStarted(item)) return true;
    const trail = (order.auditTrail ?? []) as OrderAuditEntry[];
    return trail.some(
      (e) =>
        (e.action === 'order.kot_printed' ||
          e.action === 'order.kot_reprinted') &&
        !Array.isArray(
          (e.details as { lineIds?: unknown } | undefined)?.lineIds,
        ),
    );
  }

  /**
   * {@link reconcileStock} after a re-priced write, returning the written
   * result with the order re-read when the reconcile pinned new snapshots.
   */
  private async withStock<T extends { order: unknown }>(
    tx: Prisma.TransactionClient,
    businessId: string,
    orderId: string,
    staffId: string | null,
    written: T,
    removed: readonly OrderItem[] = [],
  ): Promise<T & { stockStates: CatalogStockStateChange[] }> {
    const r = await this.orderConsumption.reconcile(
      tx,
      businessId,
      orderId,
      { userId: staffId, name: null },
      removed as unknown as ConsumableLine[],
    );
    const order = r.snapshotted
      ? await tx.order.findFirst({
          where: { id: orderId, businessId },
          include: ORDER_TABLE_INCLUDE,
        })
      : written.order;
    return {
      ...written,
      order: order as T['order'],
      stockStates: r.stockStates,
    };
  }

  /**
   * RX-20: the first names of everyone who sold on the order (`salespeopleOf`:
   * the order's salesperson, then each line's own), read through this
   * business's memberships (a former member still prints). No read when the
   * order names nobody.
   */
  private async salespeopleNames(
    businessId: string,
    order: { salesStaffId?: string | null; items?: unknown },
  ): Promise<string[]> {
    const ids = salespeopleOf({
      salesStaffId: order.salesStaffId,
      items: Array.isArray(order.items)
        ? (order.items as { soldBy?: unknown; status?: unknown }[])
        : [],
    });
    if (ids.length === 0) return [];
    const rows = await this.prisma.businessUser.findMany({
      where: { businessId, userId: { in: ids } },
      select: { userId: true, user: { select: { name: true } } },
    });
    const byId = new Map(
      rows.map((r) => [r.userId, firstNameOf(r.user?.name)]),
    );
    return ids.map((id) => byId.get(id)).filter((n): n is string => !!n);
  }

  /**
   * RX-20: the team as the till's salesperson picker and the orders filter
   * see it: user ids, first names (`firstNameOf`) and whether each is on the
   * team today (the till offers only those), never an email, role or rate.
   * Former members stay listed so past sales keep their seller's name.
   */
  async getSalespeople(businessId: string): Promise<{
    salespeople: {
      userId: string;
      firstName: string;
      name: string;
      sells: boolean;
      active: boolean;
    }[];
  }> {
    const [rows, business] = await Promise.all([
      this.prisma.businessUser.findMany({
        where: { businessId },
        select: {
          userId: true,
          status: true,
          role: true,
          user: { select: { name: true } },
        },
        orderBy: { joinedAt: 'asc' },
        take: 1000,
      }),
      this.prisma.business.findUnique({
        where: { id: businessId },
        select: { franchiseId: true },
      }),
    ]);
    // QA POS-8: at a chain outlet the owner of record is the brand's owner
    // (HQ), not someone at the counter; a single shop's owner does sell.
    const ownerSells = !business?.franchiseId;
    return {
      salespeople: rows.map((r) => ({
        userId: r.userId,
        firstName: firstNameOf(r.user?.name),
        // QA POS-8: the full name tells two Rahuls apart at the till.
        name: r.user?.name?.trim() || firstNameOf(r.user?.name),
        sells:
          SELLING_ROLES.has(r.role) &&
          (ownerSells || r.role !== USER_ROLES.RESTAURANT_OWNER),
        active: r.status === 'active',
      })),
    };
  }

  /**
   * RX-20: refuse a line discount out of range (a percentage above 100, an
   * amount above the gross line, a negative value): 400
   * `LINE_DISCOUNT_INVALID`. Checked against the server's own line price.
   * A sale synced from offline is never refused for it (the domain clamps).
   */
  static assertLineDiscounts(
    priced: ReadonlyArray<Pick<PricedLine, 'totalPrice'>>,
    items: ReadonlyArray<{ discount?: { type: string; value: number } | null }>,
  ): void {
    items.forEach((item, lineIndex) => {
      const reason = lineDiscountProblem(
        priced[lineIndex]?.totalPrice ?? 0,
        item.discount,
      );
      if (!reason) return;
      throw new BadRequestException({
        code: 'LINE_DISCOUNT_INVALID',
        message:
          reason === 'above_line'
            ? 'A line discount can’t be more than the line.'
            : reason === 'above_100'
              ? 'A percentage line discount can’t exceed 100%.'
              : 'A line discount must be zero or more.',
        details: { lineIndex, reason },
      });
    });
  }

  /**
   * RX-20: a round added to an open order carries no line discount or
   * seller (they're given when the sale is rung up): 400
   * `LINE_DISCOUNT_CREATE_ONLY` online; a round synced from offline has them
   * dropped instead (the device's reducer drops them too).
   */
  static roundItemsWithoutSaleFields<T extends object>(
    items: readonly T[],
    lenient: boolean,
  ): T[] {
    const at = items.findIndex((i) => {
      const line = i as { discount?: unknown; soldBy?: unknown };
      return (
        (line.discount !== undefined && line.discount !== null) || !!line.soldBy
      );
    });
    if (at < 0) return [...items];
    if (!lenient) {
      throw new BadRequestException({
        code: 'LINE_DISCOUNT_CREATE_ONLY',
        message:
          'Line discounts and salespeople are given when the sale is rung up, not on a later round.',
        details: { lineIndex: at },
      });
    }
    return items.map((i) => {
      const {
        discount: _d,
        soldBy: _s,
        ...rest
      } = i as {
        discount?: unknown;
        soldBy?: unknown;
      };
      return rest as T;
    });
  }

  /**
   * RX-20: the sale's salesperson and each line's seller (team members' user
   * ids), checked against this business's active team in one tenant-scoped
   * read, which also loads each one's commission rate. Null (no read) when
   * nobody is named, which is every order a restaurant places. Online an id
   * that isn't an active member here is a 400 `SALESPERSON_INVALID`; a sale
   * synced from offline keeps going without that salesperson (no
   * commission), recorded on the audit trail.
   */
  private async resolveSalespeople(
    businessId: string,
    dto: {
      salesStaffId?: string | null;
      items: ReadonlyArray<{ soldBy?: string | null }>;
    },
    lenient: boolean,
    db: Pick<Prisma.TransactionClient, 'businessUser'> = this.prisma,
  ): Promise<SalespeopleOnOrder | null> {
    const named = [dto.salesStaffId, ...dto.items.map((i) => i.soldBy)].filter(
      (id): id is string => typeof id === 'string' && id !== '',
    );
    if (named.length === 0) return null;
    const ids = [...new Set(named)];
    const rows = await db.businessUser.findMany({
      where: { businessId, userId: { in: ids }, status: 'active' },
      select: {
        id: true,
        userId: true,
        commissionType: true,
        commissionValue: true,
      },
    });
    const members = new Map<string, SalespersonMember>(
      rows.map((r) => [
        r.userId,
        {
          memberId: r.id,
          rate:
            r.commissionType && r.commissionValue != null
              ? {
                  type: r.commissionType as CommissionRate['type'],
                  value: Number(r.commissionValue),
                }
              : null,
        },
      ]),
    );
    const dropped = ids.filter((id) => !members.has(id));
    if (dropped.length && !lenient) {
      throw new BadRequestException({
        code: 'SALESPERSON_INVALID',
        message: 'That salesperson isn’t an active member of this team.',
        details: { userId: dropped[0] },
      });
    }
    const keep = (id: string | null | undefined) =>
      id && members.has(id) ? id : null;
    return {
      salesStaffId: keep(dto.salesStaffId),
      soldBy: dto.items.map((i) => keep(i.soldBy)),
      members,
      dropped,
    };
  }

  /**
   * RX-20 retail rules (retail-erp-plan §8 Q10): what each salesperson earns
   * on a sale. A line's seller is its `soldBy`, else the order's
   * salesperson. The rate is the catalog item's own, else the category's
   * (`commission_category_rates`, this outlet), else the member's; a
   * percentage is of the line's **net taxable value** (after its line
   * discount and its share of the order discount, before tax: the value the
   * return path refunds, `orderLineValues`), a flat rate per unit. The
   * category read happens only when someone sold something.
   */
  private async resolveSalesCommissions(
    businessId: string,
    orderItems: OrderItem[],
    pricing: OrderPricing,
    catalogItems: {
      id: string;
      commissionType?: string;
      commissionValue?: number;
    }[],
    sales: SalespeopleOnOrder | null,
    db: Pick<Prisma.TransactionClient, 'commissionCategoryRate'> = this.prisma,
  ): Promise<CommissionEarning[]> {
    if (!sales) return [];
    const sellerOf = (i: number) => sales.soldBy[i] ?? sales.salesStaffId;
    if (!orderItems.some((_, i) => sellerOf(i))) return [];
    const categoryIds = [
      ...new Set(
        orderItems
          .map((i) => i.categoryId)
          .filter((c): c is string => typeof c === 'string' && c !== ''),
      ),
    ];
    const categoryRows = categoryIds.length
      ? await db.commissionCategoryRate.findMany({
          where: { businessId, categoryId: { in: categoryIds } },
          select: { categoryId: true, rateType: true, rateValue: true },
        })
      : [];
    const categoryRate = new Map<string, CommissionRate>(
      categoryRows.map((r) => [
        r.categoryId,
        {
          type: r.rateType as CommissionRate['type'],
          value: Number(r.rateValue),
        },
      ]),
    );
    const staffRates: Record<string, CommissionRate | null> = {};
    for (const m of sales.members.values()) staffRates[m.memberId] = m.rate;
    const values = orderLineValues(orderItems, pricing);
    const catalogById = new Map(catalogItems.map((item) => [item.id, item]));
    return calculateCommissions({
      staffRates,
      lines: orderItems.map((item, index) => {
        const seller = sellerOf(index);
        const catalog = catalogById.get(item.menuItemId);
        return {
          menuItemId: item.menuItemId ?? null,
          orderLineId: item.id,
          name: item.name,
          amount: values.get(item.id)?.taxable ?? 0,
          quantity: item.quantity,
          staffId: seller
            ? (sales.members.get(seller)?.memberId ?? null)
            : null,
          serviceRate:
            catalog?.commissionType && catalog.commissionValue != null
              ? {
                  type: catalog.commissionType as CommissionRate['type'],
                  value: catalog.commissionValue,
                }
              : null,
          categoryRate: item.categoryId
            ? (categoryRate.get(item.categoryId) ?? null)
            : null,
        };
      }),
    });
  }

  /**
   * RX-20: a STAFF edit that takes lines off a bill with line discounts
   * (a void, a removal) may not push what comes off the bill past the STAFF
   * cap, unless it was already past it (a manager approved it): the share
   * is `billDiscountForApproval` over the lines before and after. Without
   * line discounts nothing is checked (as before). 403
   * `DISCOUNT_REQUIRES_MANAGER`; MANAGER+ and system calls pass.
   */
  static assertLineDiscountShareKept(
    before: readonly OrderItem[],
    after: readonly OrderItem[],
    pricing: OrderPricing | null | undefined,
    actor: OrderActor | undefined,
  ): void {
    if (!actor || actsAsManager(actor.role)) return;
    // RX-21: each side judged with its own scheme shares (a void can break a
    // set or drop a tier), as the re-price will stamp them.
    const rules = pricingPromotionRules(pricing);
    const live = (l: readonly OrderItem[]) =>
      itemsWithPromotions(
        l.filter((i) => i.status !== 'cancelled'),
        rules,
      );
    const b = live(before);
    const a = live(after);
    if (!hasLineDiscounts(a)) return;
    const own =
      pricing?.discountType && pricing.discountValue
        ? { type: pricing.discountType, value: pricing.discountValue }
        : null;
    const share = (lines: readonly OrderItem[]) => {
      const bill = billDiscountForApproval(lines, own);
      return bill
        ? offlineDiscountFigures(bill.discount, bill.subtotal).percent
        : 0;
    };
    const next = share(a);
    if (next > STAFF_MAX_DISCOUNT_PERCENT + 0.001 && next > share(b) + 0.001) {
      throw new ForbiddenException({
        code: 'DISCOUNT_REQUIRES_MANAGER',
        message: `Taking this off would leave more than ${STAFF_MAX_DISCOUNT_PERCENT}% of the bill discounted. Ask a manager.`,
      });
    }
  }

  /** RX-20: whether an order names a salesperson (the sale's, or any line's). */
  private static namesSalesperson(order: {
    salesStaffId?: string | null;
    items?: unknown;
  }): boolean {
    return (
      !!order.salesStaffId ||
      (Array.isArray(order.items) &&
        (order.items as { soldBy?: unknown }[]).some(
          (i) => typeof i.soldBy === 'string' && i.soldBy !== '',
        ))
    );
  }

  /**
   * RX-20: keep a sale's commission in step with the order after a re-price
   * (a line cancelled, a quantity changed, a discount applied, a round
   * added, a merge or a split), in the same transaction. The salesperson
   * rows (`order_line_id` set, not a return's reversal) are replaced by what
   * the current lines earn now; a cancelled order (`cancelled`) earns
   * nothing. Only an order that names a salesperson pays for the reads, and
   * an order a return has already reversed is left alone (returns happen
   * only once the order is completed, when nothing re-prices it).
   */
  private async syncSalesCommissionsTx(
    tx: Prisma.TransactionClient,
    order: {
      id: string;
      businessId: string;
      salesStaffId?: string | null;
      items?: unknown;
      currency?: string;
      createdAt?: Date;
    },
    next: { items?: OrderItem[]; pricing: OrderPricing; status?: string },
  ): Promise<void> {
    const items = (next.items ?? order.items ?? []) as OrderItem[];
    if (
      !OrderService.namesSalesperson(order) &&
      !OrderService.namesSalesperson({ items })
    ) {
      return;
    }
    const scope = {
      businessId: order.businessId,
      orderId: order.id,
      orderLineId: { not: null },
    };
    const reversed = await tx.staffCommission.count({
      where: { ...scope, salesReturnId: { not: null } },
    });
    if (reversed > 0) return;
    await tx.staffCommission.deleteMany({
      where: { ...scope, salesReturnId: null },
    });
    if (next.status === 'cancelled') return;
    const live = items.filter((i) => i.status !== 'cancelled');
    const sales = await this.resolveSalespeople(
      order.businessId,
      { salesStaffId: order.salesStaffId ?? null, items: live },
      true,
      tx,
    );
    const earnings = await this.resolveSalesCommissions(
      order.businessId,
      live,
      next.pricing,
      [],
      sales,
      tx,
    );
    if (earnings.length === 0) return;
    await tx.staffCommission.createMany({
      data: earnings.map((earning) => ({
        businessId: order.businessId,
        businessUserId: earning.businessUserId,
        orderId: order.id,
        menuItemId: earning.menuItemId,
        ...(earning.orderLineId && { orderLineId: earning.orderLineId }),
        itemName: earning.itemName,
        basisAmount: earning.basisAmount,
        rateType: earning.rateType,
        rateValue: earning.rateValue,
        amount: earning.amount,
        currency: order.currency ?? 'INR',
        source: earning.source,
        earnedAt: order.createdAt ?? new Date(),
      })),
    });
  }

  /**
   * Load the rates each line's commission depends on, and hand them to the
   * pure calculator.
   *
   * Returns nothing at all when no line names a staff member, which is every
   * order a restaurant will ever place — so the extra query is paid for only by
   * the businesses that use the feature.
   */
  private async resolveCommissions(
    businessId: string,
    orderItems: OrderItem[],
    catalogItems: {
      id: string;
      commissionType?: string;
      commissionValue?: number;
    }[],
    performedBy: (string | null)[] | undefined,
  ): Promise<CommissionEarning[]> {
    if (!performedBy?.some(Boolean)) return [];

    // Tenant-scoped, and it doubles as the check that these ids belong here:
    // an id from outside the business simply has no rate and earns nothing.
    const members = await this.prisma.businessUser.findMany({
      where: {
        businessId,
        id: { in: performedBy.filter((id): id is string => Boolean(id)) },
        // A removed member (kept for history, BE-TEAM-11) earns nothing new.
        status: { not: 'removed' },
      },
      select: { id: true, commissionType: true, commissionValue: true },
    });

    const staffRates: Record<string, CommissionRate | null> = {};
    for (const member of members) {
      staffRates[member.id] =
        member.commissionType && member.commissionValue != null
          ? {
              type: member.commissionType as CommissionRate['type'],
              value: Number(member.commissionValue),
            }
          : null;
    }

    // The query above is the tenant check, and this is where it bites. An id
    // from another business must be dropped rather than merely left rateless:
    // a per-service rate would otherwise still fire and attribute the earning
    // to it, and `staff_commissions.business_user_id` references
    // `business_users(id)` with no tenant component -- so Postgres would take
    // the row. Same hole `appointments.staff_id` has, closed the same way.
    const inTenant = new Set(members.map((member) => member.id));
    const catalogById = new Map(catalogItems.map((item) => [item.id, item]));

    return calculateCommissions({
      staffRates,
      lines: orderItems.map((item, index) => {
        const catalog = catalogById.get(item.menuItemId);
        const staffId = performedBy[index] ?? null;
        return {
          menuItemId: item.menuItemId ?? null,
          name: item.name,
          amount: item.totalPrice,
          quantity: item.quantity,
          staffId: staffId && inTenant.has(staffId) ? staffId : null,
          serviceRate:
            catalog?.commissionType && catalog.commissionValue != null
              ? {
                  type: catalog.commissionType as CommissionRate['type'],
                  value: catalog.commissionValue,
                }
              : null,
        };
      }),
    });
  }

  /**
   * Re-price `items` (non-cancelled) with the discount, service charge and tax
   * context already on the order, through the shared engine
   * (tax/utils/order-pricing.ts): discount → service charge on the discounted
   * subtotal → tax per line, at each line's own rate, on its share of
   * (discounted subtotal + service charge). Discounts clamp so a total never
   * goes below zero (a fixed discount after items are removed, ORD-07).
   *
   * Orders priced before per-line tax have no `taxContext` and no line rates:
   * they re-price at their stored blended `taxRate`, for them only.
   */
  private repriceFrom(
    existing: OrderPricing,
    items: OrderItem[],
  ): OrderPricing {
    // RX-21: the schemes the order was rung up under, applied again to the
    // lines as they are now (a void can break a set, a round complete one),
    // exactly as `priceOrder` will; written onto the lines in place.
    // Without rules, stale shares (a line merged in from an order that had a
    // scheme) are cleared, so nothing subtracts what the bill doesn't.
    const rules = pricingPromotionRules(existing);
    if (rules.length > 0 || items.some((i) => i.promotions)) {
      itemsWithPromotions(items, rules).forEach((stamped, i) => {
        const item = items[i];
        delete item.promotionId;
        delete item.promotions;
        if (stamped.promotions) {
          item.promotionId = stamped.promotionId;
          item.promotions = stamped.promotions;
        }
      });
    }
    // RX-20: a line's stored discount amount follows its line (a quantity
    // change), as `priceOrder` works it out again from type and value
    // (RX-21: on what the schemes left of the line).
    for (const item of items) {
      if (item.lineDiscount) {
        item.lineDiscount = {
          ...item.lineDiscount,
          amount: lineDiscountAmount(
            linePromotedAmount(item),
            item.lineDiscount,
          ),
        };
      }
    }
    // RX-20: the coupon, its minimum and the points cap are on the subtotal
    // after line discounts (Σ lines when there are none, as before), as at
    // creation (`resolveTillPromotions(netSubtotal)`).
    const subtotal = netSubtotal(items);
    // A coupon is re-priced from its stored terms (BE-CUS-28): a percentage
    // stays a percentage, and below its minimum it drops off (the caller
    // releases the use in the same transaction).
    let coupon: OrderCouponTerms | undefined = existing.coupon;
    let discount: PricingDiscount | undefined;
    if (coupon) {
      if (!meetsCouponMinimum(coupon, subtotal)) {
        coupon = undefined;
      } else {
        const amount = couponDiscount(coupon, subtotal).discountAmount;
        if (amount > 0) discount = { type: 'fixed', value: amount };
      }
    } else if (existing.discountType && existing.discountValue) {
      discount = { type: existing.discountType, value: existing.discountValue };
    } else if (Number(existing.discountAmount) > 0) {
      // Older online coupon orders store only the amount.
      discount = { type: 'fixed', value: Number(existing.discountAmount) };
    }
    if (!existing.taxContext) {
      return OrderService.repriceLegacy(existing, items, discount);
    }
    // Points stay only while they fit the cap on the re-priced bill (D6);
    // otherwise they drop off and the caller gives them back.
    let loyaltyRedemption: OrderLoyaltyRedemption | undefined =
      existing.loyaltyRedemption;
    if (loyaltyRedemption) {
      const discountAmount = discount
        ? discount.type === 'percentage'
          ? roundMoney((subtotal * Math.min(100, discount.value)) / 100)
          : Math.min(subtotal, discount.value)
        : 0;
      const cap = redemptionCap({
        balance: loyaltyRedemption.points,
        discountedSubtotal: roundMoney(subtotal - discountAmount),
        rate: loyaltyRedemption.rate,
        maxPctOfBill: loyaltyRedemption.maxPctOfBill,
      });
      if (loyaltyRedemption.points > cap.maxPoints)
        loyaltyRedemption = undefined;
    }
    const priced = priceOrder({
      lines: toPricingLines(items, 0),
      discount,
      ...(loyaltyRedemption && {
        pointsValue: redemptionValue(
          loyaltyRedemption.points,
          loyaltyRedemption.rate,
        ),
      }),
      ...(existing.serviceChargeRate != null
        ? { serviceChargeRate: existing.serviceChargeRate }
        : { flatServiceCharge: Number(existing.serviceCharge) || 0 }),
      ...(Number(existing.deliveryFee) > 0 && {
        deliveryFee: Number(existing.deliveryFee),
      }),
      // CX5: a taxed delivery fee stays taxed on every re-price.
      ...(existing.deliveryFeeTaxed === true && { deliveryFeeTaxed: true }),
      ...(rules.length > 0 && { promotions: rules }),
      tax: existing.taxContext,
    });
    return {
      ...priced,
      ...(coupon && { coupon }),
      ...(loyaltyRedemption && {
        loyaltyRedemption: {
          ...loyaltyRedemption,
          value: priced.pointsDiscount ?? 0,
        },
      }),
    };
  }

  /**
   * Orders priced before the GST pricing change keep the formula they were
   * created with, so an open pre-deploy order never changes total silently:
   * tax = blended rate × subtotal (before discount), service charge untaxed,
   * total = subtotal + tax − discount + service charge. A stored GST split is
   * kept, scaled to the new tax amount.
   */
  private static repriceLegacy(
    existing: OrderPricing,
    items: OrderItem[],
    discount: PricingDiscount | undefined,
  ): OrderPricing {
    const subtotal = roundMoney(items.reduce((s, i) => s + i.totalPrice, 0));
    const rate = Number(existing.taxRate) || 0;
    const taxAmount = roundMoney((subtotal * rate) / 100);
    let discountAmount = 0;
    if (discount) {
      const value = Math.max(0, Number(discount.value) || 0);
      discountAmount =
        discount.type === 'percentage'
          ? (subtotal * Math.min(100, value)) / 100
          : value;
      discountAmount = roundMoney(Math.min(discountAmount, subtotal));
    }
    const serviceCharge =
      existing.serviceChargeRate != null
        ? roundMoney((subtotal * existing.serviceChargeRate) / 100)
        : roundMoney(Math.max(0, Number(existing.serviceCharge) || 0));
    const total = roundMoney(
      Math.max(0, subtotal + taxAmount - discountAmount + serviceCharge),
    );

    let taxBreakdown = existing.taxBreakdown;
    if (taxBreakdown) {
      const oldTax = Number(existing.taxAmount) || 0;
      const factor = oldTax > 0 ? taxAmount / oldTax : 0;
      taxBreakdown = {
        ...taxBreakdown,
        componentTotals: Object.fromEntries(
          Object.entries(taxBreakdown.componentTotals ?? {}).map(([k, v]) => [
            k,
            roundMoney(Number(v) * factor),
          ]),
        ),
        totalTax: taxAmount,
      };
    }

    return {
      subtotal,
      taxRate: rate,
      taxAmount,
      ...(discount && {
        discountType: discount.type,
        discountValue: discount.value,
      }),
      discountAmount,
      serviceCharge,
      ...(existing.serviceChargeRate != null && {
        serviceChargeRate: existing.serviceChargeRate,
      }),
      total,
      ...(taxBreakdown && { taxBreakdown }),
    };
  }

  /**
   * The tax context for a business right now, and how to rate a line under
   * it: the item's own rate under a tax regime (customTaxRate, else the
   * regime default), or the business's flat `settings.taxRate`.
   *
   * `menuItems` is the menu the lines were priced from. The tax codes and
   * own rates are read from it; the old raw read treated the menu blob as an
   * array of categories, threw, and silently dropped every regime business
   * to the flat rate.
   */
  private async resolveTax(
    businessId: string,
    customerId: string | null | undefined,
    flatRate: number,
    menuItems: ReadonlyArray<{
      id: string;
      taxCode?: string;
      customTaxRate?: number;
    }>,
    /** AG-02: the order's server-derived treatment; `ecom_9_5` = no output GST. */
    orderTaxRegime: OrderTaxRegime = 'regular',
    /**
     * OFF-03a (offline-write-brief §4.1): the tax inputs in force when an
     * offline line was captured, when they changed since. Null = current.
     */
    atCapture: TaxInputsRow | null = null,
    /**
     * The restaurant row when the caller already read it (perf PR 2): its
     * tax settings and type come from it instead of two more reads.
     */
    outlet?: {
      settings?: unknown;
      currency?: string | null;
      address?: unknown;
      type?: string | null;
    } | null,
  ): Promise<{
    context: TaxContext;
    /** The regime's default rate (0 under a flat rate). */
    regimeDefaultRate: number;
    rateFor: (menuItemId: string) => {
      taxRate: number;
      taxCode?: string;
      taxInclusive?: boolean;
    };
    /** TAX-2: the business's per-item tax-inclusive exceptions. */
    priceInclusion: Record<string, boolean> | null;
  }> {
    let context: TaxContext = { mode: 'flat' };
    let regimeDefaultRate = 0;
    let priceInclusion: Record<string, boolean> | null = null;
    let menuTax = new Map<
      string,
      { id?: string; taxCode?: string; customTaxRate?: number }
    >();
    try {
      const taxSettings = atCapture
        ? resolveTaxSettings({
            settings: {
              tax: atCapture.tax,
              currency: atCapture.settingsCurrency,
            },
            currency:
              typeof atCapture.currency === 'string'
                ? atCapture.currency
                : null,
            address: { country: atCapture.country },
          })
        : outlet
          ? resolveTaxSettings(outlet)
          : await this.taxService.getSettings(businessId);
      if (taxSettings.enabled) {
        menuTax = new Map(menuItems.map((mi) => [mi.id, mi]));

        // Resolve place of supply. For service businesses this is always the
        // business's own state; for goods businesses (retail/wholesale) an
        // out-of-state registered buyer makes the supply inter-state (IGST).
        const [restaurant, customer] = await Promise.all([
          atCapture && typeof atCapture.type === 'string'
            ? { type: atCapture.type }
            : outlet && typeof outlet.type === 'string'
              ? { type: outlet.type }
              : this.prisma.business.findUnique({
                  where: { id: businessId },
                  select: { type: true },
                }),
          customerId
            ? this.prisma.customer.findFirst({
                where: { id: customerId, businessId },
                select: { taxId: true },
              })
            : null,
        ]);
        context = {
          mode: 'regime',
          regime: taxSettings.regime,
          regionCode: taxSettings.regionCode,
          placeOfSupply: resolvePlaceOfSupply({
            businessRegionCode: taxSettings.regionCode,
            businessType: restaurant?.type,
            customerGstin: plainCustomerGstin(customer?.taxId),
          }),
        };
        regimeDefaultRate = taxSettings.defaultTaxRate;
        // TAX-2: tax-inclusive prices, stamped on the order's context.
        if (taxSettings.pricesIncludeTax === true) {
          context.pricesIncludeTax = true;
        }
        priceInclusion = taxSettings.itemPriceInclusion ?? null;
      }
    } catch (err) {
      this.logger.warn(`Tax calculation skipped: ${err}`);
    }
    // s.9(5): the operator pays the GST, whatever the business's own regime
    // or flat rate is; every line is rated 0 and every re-price keeps it.
    if (orderTaxRegime === 'ecom_9_5') {
      context = { ...context, orderTaxRegime: 'ecom_9_5' };
    }
    return {
      context,
      regimeDefaultRate,
      rateFor: (menuItemId: string) =>
        lineTaxInfo(context, menuTax.get(menuItemId), {
          regimeDefaultRate,
          flatRate,
          priceInclusion,
        }),
      priceInclusion,
    };
  }

  /**
   * OFF-04 (offline-write-brief §3.8): what a shared till needs to estimate a
   * walk-in bill while offline, as `createOrder` prices it with no customer:
   * the tax context (regime and region, or flat), the regime's default rate,
   * the flat rate and the service-charge rate. The device folds it into the
   * reducer's context with its cached menu (whose items carry their own tax
   * codes and rates). An estimate input only: the server re-prices every
   * synced command (§4.1). No customer data, no money.
   */
  async offlinePricingKit(businessId: string): Promise<{
    tax: TaxContext;
    regimeDefaultRate: number;
    flatRate: number;
    serviceChargeRate: number | null;
    taxVersion: number;
    trackingBase: string | null;
    priceInclusion?: Record<string, boolean>;
    promotions?: ScheduledPromotionRule[];
    utcOffsetMinutes?: number;
  }> {
    const outlet = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: {
        settings: true,
        enabledFeatures: true,
        timezone: true,
        currency: true,
      },
    });
    // RX-21: the schemes with their windows (a device works out which run at
    // each capture) and the zone's offset now. None when Promotions is off.
    const schemes = outlet?.enabledFeatures?.includes('promotions')
      ? await loadBusinessPromotions(this.prisma, businessId, outlet?.currency)
      : [];
    const rates = OrderService.pricingSettings(outlet?.settings);
    // Read the tax settings up front and let a failure fail the request:
    // `resolveTax` falls back to the flat rate on an error, which is right
    // for an order priced now but would leave a till pricing short for days
    // (the client keeps its last good kit on a 5xx).
    await this.taxService.getSettings(businessId);
    const tax = await this.resolveTax(businessId, null, rates.taxRate, []);
    return {
      tax: tax.context,
      regimeDefaultRate: tax.regimeDefaultRate,
      flatRate: rates.taxRate,
      serviceChargeRate: rates.serviceChargeRate ?? null,
      taxVersion: settingsVersionOf(outlet?.settings, 'tax'),
      // OFF-05a: the provisional bill prints `<trackingBase><token>`, where
      // the guest finds the tax invoice once the sale syncs. Null without a
      // configured public origin (never a localhost link on paper).
      trackingBase: process.env.FRONTEND_URL
        ? `${primaryFrontendUrl()}/order/track/`
        : null,
      // TAX-2: per-item tax-inclusive exceptions (the business-wide setting
      // rides on `tax.pricesIncludeTax`).
      ...(tax.priceInclusion &&
        Object.keys(tax.priceInclusion).length > 0 && {
          priceInclusion: tax.priceInclusion,
        }),
      ...(schemes.length > 0 && {
        promotions: schemes,
        utcOffsetMinutes: utcOffsetMinutes(outlet?.timezone),
      }),
    };
  }

  /**
   * Flat tax rate and service-charge rate from the business's own settings —
   * never from the request body (ORD-07). `settings.taxRate` is the percent
   * the POS displays; `settings.serviceCharge` is a percent of the subtotal
   * (a number, or `{ type: 'percentage', value }`). Both clamp to 0..100.
   */
  private static pricingSettings(settings: unknown): {
    taxRate: number;
    serviceChargeRate?: number;
  } {
    return businessPricingSettings(settings);
  }

  /**
   * AG-02: an app order takes no service charge (the app sold it, not the
   * floor) and no flat tax; its tax is decided by the 9(5) context.
   */
  private static appOrderRates(
    rates: { taxRate: number; serviceChargeRate?: number },
    app: AggregatorOrder | null,
  ): { taxRate: number; serviceChargeRate?: number } {
    return app ? { taxRate: 0 } : rates;
  }

  /**
   * Refuse a discount that is out of range, and one above the staff cap
   * unless the actor is a manager or above (ORD-07). There is no dedicated
   * discount permission in roles.constants.ts, so the cap keys on role rank.
   */
  private static assertDiscountAllowed(
    discount: { type: 'percentage' | 'fixed'; value: number },
    subtotal: number,
    actor?: OrderActor,
    hasManagerApproval = false,
  ): boolean {
    const value = Number(discount.value);
    if (!Number.isFinite(value) || value < 0) {
      throw new BadRequestException('Discount must be zero or more');
    }
    if (discount.type === 'percentage' && value > 100) {
      throw new BadRequestException('A percentage discount cannot exceed 100%');
    }
    if (discount.type === 'fixed' && value > subtotal + 0.001) {
      throw new BadRequestException(
        `A fixed discount (${value}) cannot exceed the subtotal (${subtotal})`,
      );
    }
    const percent =
      discount.type === 'percentage'
        ? value
        : subtotal > 0
          ? (value / subtotal) * 100
          : 0;
    if (
      percent > STAFF_MAX_DISCOUNT_PERCENT + 0.001 &&
      getRoleRank(actor?.role ?? '') < getRoleRank(USER_ROLES.MANAGER)
    ) {
      // Above the cap a STAFF member needs a manager's PIN approval
      // (BE-POS-03); the caller checks or consumes the token.
      if (hasManagerApproval) return true;
      throw new ForbiddenException({
        code: 'DISCOUNT_REQUIRES_MANAGER',
        message: `Discounts above ${STAFF_MAX_DISCOUNT_PERCENT}% need a manager.`,
      });
    }
    return false;
  }

  /**
   * Check a manager approval token for a discount without using it (quote,
   * and the create pre-check). 403 MANAGER_APPROVAL_EXPIRED when it isn't
   * usable by this cashier for this exact discount.
   */
  private checkManagerApproval(
    businessId: string,
    token: string,
    discount: { type: 'percentage' | 'fixed'; value: number },
    subtotal: number,
    actor?: OrderActor,
    orderId?: string,
  ): Promise<ApprovalGrant> {
    return findUsableManagerApproval(this.prisma, {
      businessId,
      token,
      requestedByUserId: actor?.userId ?? '',
      discount,
      // A remote approval's cap is checked against the server's price.
      discountAmount: discountAmountOn(discount, subtotal),
      ...(orderId && { orderId }),
    });
  }

  /**
   * QA P1-7: an online void after the KOT, or a cancel of an order the
   * kitchen has or that has a payment, needs MANAGER+ (the rule offline
   * already had, OFF-07; `orderActionApproval` in `@ocopus/domain`). Below
   * MANAGER the caller sends a manager's approval token for this action on
   * this order, used once here inside the write's transaction; without one
   * it is a 403 `MANAGER_APPROVAL_REQUIRED` naming the action. Calls with
   * no actor (system paths: the customer's own cancel, sweeps, merges) and
   * offline replays (their own rules) never get here.
   *
   * Returns the approving manager's user id, or null when none was needed.
   */
  private async requireOrderActionApproval(
    tx: Prisma.TransactionClient,
    p: {
      businessId: string;
      orderId: string;
      staffId: string;
      actor?: OrderActor;
      action: 'void' | 'cancel';
      sentToKitchen: boolean;
      paid?: boolean;
      token?: string;
      /** The line a void acts on: a void token is bound to it. */
      itemId?: string;
    },
  ): Promise<string | null> {
    if (!p.actor) return null;
    const needed = orderActionApproval({
      action: p.action,
      role: p.actor.role,
      sentToKitchen: p.sentToKitchen,
      paid: p.paid,
    });
    if (!needed) return null;
    if (!p.token) throw OrderService.managerApprovalRequired(needed);
    const grant = await consumeOrderActionApproval(tx, {
      businessId: p.businessId,
      token: p.token,
      requestedByUserId: p.actor.userId ?? p.staffId,
      action: needed,
      orderId: p.orderId,
      ...(p.itemId !== undefined && { itemId: p.itemId }),
    });
    return grant.approverUserId;
  }

  static managerApprovalRequired(
    action: OrderApprovalAction,
  ): ForbiddenException {
    return new ForbiddenException({
      code: 'MANAGER_APPROVAL_REQUIRED',
      message:
        action === 'void_after_kot'
          ? 'This line went to the kitchen. Voiding it needs a manager’s approval.'
          : 'This order went to the kitchen or has a payment. Cancelling it needs a manager’s approval.',
      details: { action },
    });
  }

  /**
   * OFF-06 (§4.1 fallback): a line the server charges more for than the
   * device captured offline keeps the captured unit price, which bounds a
   * later write-off. Only for a command captured offline.
   */
  static underChargedStamp(
    offline: OfflineContext | undefined,
    lineIndex: number,
    line: { basePrice: number; modifierUnitPrice?: number },
  ): { offlineCapturedUnitPrice?: number } {
    if (!offline || offline.online) return {};
    // Only a price the server's own price book holds for the cited revision
    // (priceLinesForSync.underCharged): never the device's figure alone.
    const known = offline.underCharged?.get(lineIndex);
    if (known === undefined) return {};
    const charged = roundMoney(line.basePrice + (line.modifierUnitPrice ?? 0));
    return known < charged - 0.005
      ? { offlineCapturedUnitPrice: roundMoney(known) }
      : {};
  }

  /**
   * OFF-06, the §4.1 fallback (`offline_price_adjustment`): a bill the
   * server re-priced up after the guest paid it in full at the device's
   * figure is never charged to the guest. Runs **inside the payment's
   * transaction** (the order already locked by it), so the write-off and the
   * payment commit or roll back together, and a retried payment finds the
   * stamps cleared and never writes off twice. Writes off at most `wanted`
   * (tax-inclusive, what the payment would leave due), and never more than
   * the re-price itself: Σ (charged − captured unit price) × quantity over
   * the lines still on the bill, plus their tax. Applied as a fixed discount
   * added to the order's own, re-priced through the shared engine (tax
   * stays right), audited, flagged on the payment's command. Returns the
   * tax-inclusive amount written off.
   */
  async applyOfflinePriceAdjustmentTx(
    tx: Prisma.TransactionClient,
    businessId: string,
    orderId: string,
    staffId: string,
    wanted: number,
    offline: OfflineContext,
  ): Promise<number> {
    if (!(wanted > 0.005) || offline.online) return 0;
    const existing = await tx.order.findFirst({
      where: { id: orderId, businessId, deletedAt: null },
    });
    if (!existing) return 0;
    const pricing = existing.pricing as unknown as OrderPricing;
    // Never rewrite an issued invoice, a coupon, points or a percentage
    // discount (it must keep scaling with the bill): the flag stays for the
    // manager instead.
    if (
      existing.status === 'cancelled' ||
      existing.invoiceNumber ||
      pricing.coupon ||
      pricing.loyaltyRedemption ||
      (pricing.discountType === 'percentage' &&
        Number(pricing.discountValue) > 0)
    ) {
      return 0;
    }
    const items = existing.items as unknown as OrderItem[];
    const active = items.filter((i) => i.status !== 'cancelled');
    let gap = 0;
    for (const i of active) {
      if (i.offlineCapturedUnitPrice === undefined) continue;
      const unit = i.quantity > 0 ? Number(i.totalPrice) / i.quantity : 0;
      gap += Math.max(0, unit - i.offlineCapturedUnitPrice) * i.quantity;
    }
    gap = roundMoney(gap);
    if (gap <= 0.005) return 0;
    const balance = Math.max(0, Number(existing.balanceDue) || 0);
    const due = Math.min(wanted, balance);
    if (due <= 0.005) return 0;
    // The pre-tax discount, in paise, found by bisection against the shared
    // engine itself (service charge on the discounted subtotal, per-line tax
    // rounding): the largest that lowers the total by no more than `due`,
    // never above the re-price gap.
    const before = Number(pricing.total) || 0;
    const baseDiscount = Number(pricing.discountAmount ?? 0);
    const priced = (paise: number) =>
      this.repriceFrom(
        {
          ...pricing,
          discountType: 'fixed',
          discountValue: roundMoney(baseDiscount + paise / 100),
        },
        active,
      );
    const dropOf = (paise: number) =>
      roundMoney(before - (Number(priced(paise).total) || 0));
    let lo = 0;
    let hi = Math.round(gap * 100);
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (dropOf(mid) <= due + 0.0001) lo = mid;
      else hi = mid - 1;
    }
    if (lo <= 0) return 0;
    const discount = lo / 100;
    const next = priced(lo);
    const amount = roundMoney(before - (Number(next.total) || 0));
    if (amount <= 0.005) return 0;
    const discountsApplied =
      (existing.discountsApplied as unknown as OrderDiscount[]) || [];
    discountsApplied.push({
      id: uuidv4(),
      type: 'fixed',
      value: discount,
      amount: discount,
      reason: 'offline_price_adjustment',
    });
    const auditTrail = existing.auditTrail as unknown as OrderAuditEntry[];
    auditTrail.push({
      action: 'order.offline_price_adjustment',
      performedBy: staffId,
      performedAt: new Date().toISOString(),
      details: {
        writtenOff: amount,
        preTax: discount,
        repriceGap: gap,
        capturedAt: offline.capturedAt.toISOString(),
        deviceId: offline.deviceId,
      },
    });
    await this.writeRepricedOrder(tx, existing, staffId, {
      pricing: next,
      discountsApplied,
      auditTrail,
      items: items.map((i) => {
        if (i.offlineCapturedUnitPrice === undefined) return i;
        const { offlineCapturedUnitPrice: _cleared, ...rest } = i;
        return rest as OrderItem;
      }),
    });
    if (amount > 0) {
      offline.flags.add('offline_price_adjustment');
      offline.notes.priceAdjustment = amount;
    }
    return amount;
  }

  /** OFF-03a: a client-minted id already taken (deliberately generic). */
  static offlineIdConflict(): ConflictException {
    return new ConflictException({
      code: 'OFFLINE_ID_CONFLICT',
      message: 'This id is already in use. Create the action again.',
    });
  }

  /**
   * An offline discount (offline-write-brief §9, §6.7 as built). Ranges are
   * checked as online. Up to the STAFF 20 % nothing else applies. Above it,
   * the approver's caps (a valid device-PIN approval) or else the actor's own
   * grant caps bound the percentage and the amount, and the device's
   * approvals this offline period are counted against `approvePerPeriod`.
   * Outside them (only a tampered device gets there) the discount is still
   * applied, because the bill was paid, and flagged
   * `discount_over_offline_cap` for the owner. Returns the approver's id.
   */
  private async applyOfflineDiscountPolicy(
    businessId: string,
    offline: OfflineContext,
    discount: { type: 'percentage' | 'fixed'; value: number },
    subtotal: number,
  ): Promise<string | null> {
    // Range only: the role cap is replaced by the grant's caps below.
    OrderService.assertDiscountAllowed(discount, subtotal, {
      role: USER_ROLES.RESTAURANT_OWNER,
    });
    const figures = offlineDiscountFigures(discount, subtotal);
    if (figures.percent <= STAFF_MAX_DISCOUNT_PERCENT + 0.001) return null;

    const approver = offline.approver ?? null;
    const used = await offlineCapUsed(
      this.prisma,
      businessId,
      offline,
      'discount_above_staff',
    );
    // OFF-07: the same verdict the device reached before capture (shared in
    // `@ocopus/domain`): the actor's own caps, or else a valid approver's,
    // and the device's period total.
    const verdict = offlineDiscountVerdict({
      discount,
      subtotal,
      actorCaps: offline.grantStaff?.caps,
      approverCaps: approver?.caps ?? null,
      limits: offline.grant?.claims.limits,
      usedThisPeriod: used,
    });
    const amount = roundMoney(verdict.amount);
    if (!verdict.within) {
      offline.flags.add('discount_over_offline_cap');
      offline.notes.discountOverCap = {
        percent: Math.round(verdict.percent * 100) / 100,
        amount,
        usedThisPeriod: used,
        ...(approver && { approvedBy: approver.userId }),
      };
    }
    offline.cap = { bucket: 'discount_above_staff', amount };
    // Credited only when the approval was needed (the actor's own caps
    // didn't cover it).
    return approver && !verdict.ownOk ? approver.userId : null;
  }

  private static assertItemStatusValue(status: unknown): void {
    if (
      typeof status !== 'string' ||
      !(ITEM_STATUSES as readonly string[]).includes(status)
    ) {
      throw new BadRequestException(
        `status must be one of: ${ITEM_STATUSES.join(', ')}`,
      );
    }
    if (status === 'cancelled') {
      throw new BadRequestException(
        'Use the cancel-item endpoint to cancel an item (it re-prices the order).',
      );
    }
  }

  private static canMoveItem(from: string, to: string): boolean {
    return (ITEM_STATUS_TRANSITIONS[from] ?? []).includes(to as ItemStatus);
  }

  /**
   * Derive the order-level status from item statuses, or null for no change.
   * The rules are `@ocopus/domain`'s `deriveOrderStatus`, shared with the web
   * app: ready-to-serve lines are `ready` from the start and never hold the
   * order, so an order of only those is `ready` at once and a mixed one moves
   * to `preparing` only when the kitchen starts one of its own lines.
   */
  private deriveOrderStatus(
    items: OrderItem[],
    currentOrderStatus: string,
    /** ORD-1: a `direct`-flow type (counter, service) never derives a kitchen state. */
    orderType?: string | null,
  ): string | null {
    return deriveStatusFromLines(items, currentOrderStatus, orderType);
  }

  /**
   * The menu's "ready to serve" resolution for a line (item override, else
   * its category, else needs prep), stamped on the line once so a later menu
   * edit never changes an open order.
   */
  static readyToServeOf(
    menu: Pick<MenuResponse, 'categories'>,
    menuItem: { categoryId?: string; requiresKitchen?: boolean | null },
    /**
     * ORD-1: the order's type. A type with no kitchen (`counter`, `service`)
     * makes every line ready to serve: never on a KOT, the KDS or a station.
     * Absent = by the menu setting, as before.
     */
    orderType?: string | null,
  ): boolean {
    if (orderType !== undefined && !orderUsesKitchen(orderType)) return true;
    const category = menuItem.categoryId
      ? menu.categories.find((c) => c.id === menuItem.categoryId)
      : undefined;
    return resolveReadyToServe(menuItem, category);
  }

  /**
   * The order status after lines join it (add-items, a merge), or null for
   * no change. Only a `ready`/`serving` order moves: that one had only
   * ready-to-serve lines left for the waiter. New kitchen lines send it back
   * to the kitchen (`active`, or `preparing` when the kitchen already started
   * one of its lines) and clear the stale `readyAt`/`servingAt`; ready-to-
   * serve lines alone re-derive (served water + a new cola → `ready`). An
   * `active` or `preparing` order keeps its status, as before.
   */
  static statusAfterAddingItems(
    order: { status: string; timestamps: unknown },
    newItems: readonly OrderItem[],
    allItems: OrderItem[],
    derive: (items: OrderItem[], current: string) => string | null,
  ): { status: string; timestamps: OrderTimestamps } | null {
    if (order.status !== 'ready' && order.status !== 'serving') return null;
    const timestamps = {
      ...((order.timestamps ?? {}) as OrderTimestamps),
    };
    const now = new Date().toISOString();
    if (newItems.some(isKitchenLine)) {
      delete timestamps.readyAt;
      delete timestamps.servingAt;
      const started = allItems.some(
        (i) => isKitchenLine(i) && i.status !== 'pending',
      );
      return { status: started ? 'preparing' : 'active', timestamps };
    }
    const derived = derive(allItems, order.status);
    if (!derived) return null;
    if (derived === 'ready') timestamps.readyAt = now;
    else if (derived === 'serving') timestamps.servingAt = now;
    return { status: derived, timestamps };
  }

  /**
   * RX-21: the business's schemes running at `at` (its own zone), or none
   * when Promotions is off (no read at all, so a plain sale's statement
   * count is unchanged).
   */
  private async runningSchemes(
    businessId: string,
    outlet: {
      enabledFeatures?: string[] | null;
      timezone?: string | null;
      currency?: string | null;
    } | null,
    at: Date,
  ): Promise<PromotionRule[]> {
    if (!outlet?.enabledFeatures?.includes('promotions')) return [];
    return runningPromotions(
      this.prisma,
      businessId,
      outlet.timezone,
      at,
      outlet.currency,
    );
  }

  /**
   * The till's coupon and manual discount for a cart (BE-CUS-22/27): a
   * coupon is validated and priced by the server (staff see the specific
   * reason it can't be used); a coupon and a manual discount can't stack.
   */
  private async resolveTillPromotions(
    businessId: string,
    dto: {
      couponCode?: string;
      discount?: { type: 'percentage' | 'fixed'; value: number };
      customerId?: string;
      orderType?: string;
    },
    subtotal: number,
  ): Promise<{
    discount?: PricingDiscount;
    coupon?: { terms: OrderCouponTerms; discountAmount: number };
  }> {
    if (dto.couponCode && dto.discount) {
      throw new ConflictException({
        code: 'COUPON_DISCOUNT_LOCKED',
        message:
          'A coupon and a manual discount can’t be combined. Remove one.',
      });
    }
    if (dto.couponCode) {
      const isFirstOrder = dto.customerId
        ? (await this.prisma.order.count({
            where: {
              businessId,
              customerId: dto.customerId,
              deletedAt: null,
              status: { notIn: ['cancelled'] },
            },
          })) === 0
        : undefined;
      const result = await this.coupons().validateAndCompute(
        businessId,
        dto.couponCode,
        {
          subtotal,
          orderType: dto.orderType ?? 'dine_in',
          channel: 'pos',
          audience: 'staff',
          customerId: dto.customerId ?? null,
          isFirstOrder,
        },
      );
      return {
        ...(result.discountAmount > 0 && {
          discount: { type: 'fixed' as const, value: result.discountAmount },
        }),
        coupon: { terms: result.terms, discountAmount: result.discountAmount },
      };
    }
    if (dto.discount) {
      return {
        discount: { type: dto.discount.type, value: dto.discount.value },
      };
    }
    return {};
  }

  /**
   * Price `points` for a customer's bill without spending them: the
   * programme must be on, a customer attached, and the points within the
   * balance, the minimum and the cap.
   */
  private async previewRedemption(
    businessId: string,
    customerId: string | undefined,
    points: number,
    discountedSubtotal: number,
  ): Promise<OrderLoyaltyRedemption> {
    if (!customerId) {
      throw new UnprocessableEntityException({
        code: 'LOYALTY_CUSTOMER_REQUIRED',
        message: 'Attach the customer to redeem points.',
      });
    }
    const program = await this.loyaltyService.getProgram(businessId);
    const account = await this.prisma.loyaltyAccount.findFirst({
      where: { businessId, customerId },
      select: { points: true },
    });
    this.loyaltyService.assertRedemptionAllowed(
      program,
      points,
      account?.points ?? 0,
      discountedSubtotal,
    );
    await this.loyaltyService.assertNotRedeemedToday(businessId, customerId);
    const rate = program.settings.redemptionRate;
    return {
      customerId,
      points,
      value: redemptionValue(points, rate),
      rate,
      maxPctOfBill: program.settings.redemption.maxPctOfBill,
      seq: 1,
    };
  }

  /** Coupon and points can change only while nothing has been paid. */
  private static assertPromotionsEditable(
    order: {
      status: string;
      paymentStatus: string;
      updatedAt: Date;
      pricing: unknown;
    },
    expectedUpdatedAt: string | undefined,
    code: 'LOYALTY_REDEMPTION_LOCKED' | 'COUPON_NOT_APPLICABLE',
  ) {
    const locked = () =>
      code === 'LOYALTY_REDEMPTION_LOCKED'
        ? new ConflictException({
            code: 'LOYALTY_REDEMPTION_LOCKED',
            message:
              'This order is paid or closed, so its points can’t change.',
          })
        : new ConflictException({
            code: 'COUPON_NOT_APPLICABLE',
            message:
              'This order is paid or closed, so its coupon can’t change.',
          });
    if (
      expectedUpdatedAt &&
      new Date(expectedUpdatedAt).getTime() !== order.updatedAt.getTime()
    ) {
      throw new ConflictException({
        code: 'ORDER_CHANGED',
        message: 'This order changed on another screen. Refresh and try again.',
      });
    }
    const open = ['active', 'preparing', 'ready', 'serving'].includes(
      order.status,
    );
    if (!open || order.paymentStatus !== 'pending') throw locked();
    // Priced before per-line tax: no coupon or points re-pricing for it.
    if (!(order.pricing as OrderPricing | null)?.taxContext) throw locked();
  }

  /**
   * Set (or remove, `points: 0`) the points paid on an unpaid order
   * (BE-CUS-01/02). Under the order lock: the old redemption is given back
   * and the new one spent in one transaction (key `redeem:<orderId>[:<n>]`),
   * the bill is re-priced (points after the coupon/manual discount, before
   * service charge and tax), and the same points again is a no-op.
   */
  async setLoyaltyRedemption(
    businessId: string,
    orderId: string,
    staffId: string,
    dto: SetLoyaltyRedemptionDto,
  ) {
    const result = await this.withLockedOrder(
      businessId,
      orderId,
      async (tx, existing) => {
        assertAppOrderEditable(existing);
        OrderService.assertInvoiceNotIssued(existing);
        OrderService.assertPromotionsEditable(
          existing,
          dto.expectedUpdatedAt,
          'LOYALTY_REDEMPTION_LOCKED',
        );
        const pricing = existing.pricing as unknown as OrderPricing;
        const prev = pricing.loyaltyRedemption;
        if ((prev?.points ?? 0) === dto.points) {
          return { order: existing, changed: false };
        }
        if (dto.points > 0 && !existing.customerId) {
          throw new UnprocessableEntityException({
            code: 'LOYALTY_CUSTOMER_REQUIRED',
            message: 'Attach the customer to redeem points.',
          });
        }
        if (prev) {
          await this.loyaltyService.releaseRedemptionTx(tx, {
            businessId,
            orderId,
            redemption: prev,
            reason:
              dto.points > 0 ? 'redemption changed' : 'redemption removed',
            userId: staffId,
          });
        }
        const items = (existing.items as unknown as OrderItem[]).filter(
          (i) => i.status !== 'cancelled',
        );
        let next = this.repriceFrom(
          { ...pricing, loyaltyRedemption: undefined },
          items,
        );
        if (dto.points > 0) {
          const priorRedeems = await tx.loyaltyTransaction.count({
            where: { businessId, orderId, type: 'redeem' },
          });
          const lr = await this.loyaltyService.redeemForOrderTx(tx, {
            businessId,
            orderId,
            orderNumber: existing.orderNumber,
            customerId: existing.customerId!,
            points: dto.points,
            discountedSubtotal: roundMoney(next.subtotal - next.discountAmount),
            seq: priorRedeems + 1,
            userId: staffId,
          });
          next = this.repriceFrom({ ...next, loyaltyRedemption: lr }, items);
        }
        const auditTrail = existing.auditTrail as unknown as OrderAuditEntry[];
        auditTrail.push({
          action:
            dto.points > 0 ? 'order.points_redeemed' : 'order.points_removed',
          performedBy: staffId,
          performedAt: new Date().toISOString(),
          details: {
            points: dto.points,
            value: next.loyaltyRedemption?.value ?? 0,
            ...(prev && { previousPoints: prev.points }),
          },
        });
        const written = await this.writeRepricedOrder(
          tx,
          existing,
          staffId,
          { pricing: next, auditTrail },
          { promotionsSettled: true },
        );
        return { order: written.order, changed: true };
      },
    );
    if (result.changed && result.order) {
      this.orderGateway.emitOrderUpdated(businessId, result.order);
    }
    return { order: result.order };
  }

  /**
   * Apply a coupon to an unpaid order, or remove it (`code: null`)
   * (BE-CUS-27). Under the order lock: the old use is released, the new
   * coupon priced from its terms and redeemed through `recordRedemption`
   * (locked, capped, one per order). Refused over a manual discount
   * (`COUPON_DISCOUNT_LOCKED`). Points on the bill are re-checked against the
   * new total.
   */
  async setOrderCoupon(
    businessId: string,
    orderId: string,
    staffId: string,
    dto: SetOrderCouponDto,
  ) {
    const result = await this.withLockedOrder(
      businessId,
      orderId,
      async (tx, existing) => {
        assertAppOrderEditable(existing);
        OrderService.assertInvoiceNotIssued(existing);
        OrderService.assertPromotionsEditable(
          existing,
          dto.expectedUpdatedAt,
          'COUPON_NOT_APPLICABLE',
        );
        const pricing = existing.pricing as unknown as OrderPricing;
        const code = dto.code?.trim().toUpperCase() || null;
        if (code && pricing.coupon?.code === code) {
          return { order: existing, changed: false };
        }
        if (!code && !pricing.coupon && !OrderService.hasCouponLine(existing)) {
          return { order: existing, changed: false };
        }
        if (
          code &&
          !pricing.coupon &&
          pricing.discountType &&
          Number(pricing.discountAmount) > 0
        ) {
          throw new ConflictException({
            code: 'COUPON_DISCOUNT_LOCKED',
            message:
              'A manual discount is applied. Remove it before adding a coupon.',
          });
        }
        const items = (existing.items as unknown as OrderItem[]).filter(
          (i) => i.status !== 'cancelled',
        );
        await releaseCouponsForOrderTx(tx, businessId, orderId, 'removed');
        const base: OrderPricing = {
          ...pricing,
          coupon: undefined,
          discountType: undefined,
          discountValue: undefined,
          discountAmount: 0,
        };
        let next = this.repriceFrom(base, items);
        let discountsApplied = (
          (existing.discountsApplied as unknown as OrderDiscount[]) ?? []
        ).filter((d) => !d.couponId);
        if (code) {
          const res = await this.coupons().validateAndCompute(
            businessId,
            code,
            {
              subtotal: next.subtotal,
              orderType: existing.orderType,
              channel: 'pos',
              audience: 'staff',
              customerId: existing.customerId,
            },
          );
          next = this.repriceFrom({ ...base, coupon: res.terms }, items);
          // recordRedemption re-checks against the order's stored subtotal,
          // which a coupon doesn't change.
          await this.coupons().recordRedemption(tx, {
            couponId: res.terms.couponId,
            businessId,
            customerId: existing.customerId,
            orderId,
            discountAmount: next.discountAmount,
            channel: 'pos',
            audience: 'staff',
          });
          discountsApplied = [
            ...discountsApplied,
            {
              id: uuidv4(),
              code: res.terms.code,
              couponId: res.terms.couponId,
              type: 'fixed',
              value: next.discountAmount,
              amount: next.discountAmount,
              reason: 'coupon',
            },
          ];
        }
        const auditTrail = existing.auditTrail as unknown as OrderAuditEntry[];
        auditTrail.push({
          action: code ? 'order.coupon_applied' : 'order.coupon_removed',
          performedBy: staffId,
          performedAt: new Date().toISOString(),
          details: {
            ...(code && { code, amount: next.discountAmount }),
            ...(pricing.coupon && { previousCode: pricing.coupon.code }),
          },
        });
        // Points that no longer fit the cap on the new total come back.
        if (pricing.loyaltyRedemption && !next.loyaltyRedemption) {
          await this.loyaltyService.releaseRedemptionTx(tx, {
            businessId,
            orderId,
            redemption: pricing.loyaltyRedemption,
            reason: 'bill changed, points over the cap',
            userId: staffId,
          });
        }
        const written = await this.writeRepricedOrder(
          tx,
          existing,
          staffId,
          { pricing: next, auditTrail, discountsApplied },
          { promotionsSettled: true },
        );
        return { order: written.order, changed: true };
      },
    );
    if (result.changed && result.order) {
      this.orderGateway.emitOrderUpdated(businessId, result.order);
    }
    return { order: result.order };
  }

  /**
   * Price a cart exactly as createOrder would — server menu prices, the
   * business's tax and service charge, the shared pricing engine — without
   * writing anything. Every menu item id is checked against this business's
   * own menu (priceLines), so a quote can't read another tenant's items or
   * prices. `lines` echoes each line as the server priced it, in request
   * order, so the till can show per-line amounts without doing maths.
   */
  async quoteOrder(
    businessId: string,
    dto: QuoteOrderDto,
    actor?: OrderActor,
  ): Promise<{
    pricing: OrderPricing;
    currency: string;
    lines: QuoteLine[];
    taxRegime: OrderTaxRegime;
    taxNote: string | null;
    promotionHints?: PromotionHint[];
    deliveryZone?: {
      zoneId: string;
      zoneName: string;
      estimatedMinutes: number | null;
      minOrderAmount: number | null;
    } | null;
    deliveryBand?: {
      bandId: string;
      maxKm: number;
      distanceKm: number | null;
      estimatedMinutes: number | null;
      minOrderAmount: number | null;
    } | null;
    deliveryFeeOverride?: { amount: number; matchedFee: number | null };
  }> {
    const { menu, lines: priced } = await this.priceLines(
      businessId,
      dto.items,
    );

    // Tax settings and type ride on the same read (perf PR 2).
    const outlet = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: {
        currency: true,
        settings: true,
        address: true,
        type: true,
        // RX-21: whether schemes are on, and the zone their windows are in.
        enabledFeatures: true,
        timezone: true,
      },
    });
    // AG-02: an app order prices with no output GST (s.9(5)), no service
    // charge and no zone delivery fee (the app delivers).
    const app = resolveAggregatorOrder(dto, outlet?.settings, {
      forQuote: true,
    });
    const rates = OrderService.appOrderRates(
      OrderService.pricingSettings(outlet?.settings),
      app,
    );
    const tax = await this.resolveTax(
      businessId,
      dto.customerId,
      rates.taxRate,
      menu.items,
      app?.taxRegime,
      null,
      outlet,
    );

    const lines = priced.map((line, i) => {
      const info = tax.rateFor(line.menuItem.id);
      // TAX-2: a line sold at the tag never above its MRP.
      asHttpOrderItemErrors(() =>
        assertLineWithinMrp(
          {
            menuItemId: line.menuItem.id,
            name: line.name,
            unitPrice: line.basePrice + line.modifierUnitPrice,
            lineIndex: i,
          },
          pricedLineMrp(line),
          info.taxInclusive,
        ),
      );
      return {
        id: `line-${i}`,
        name: line.name,
        // RX-21: what a scheme matches the line by.
        menuItemId: line.menuItem.id,
        ...(line.menuItem.categoryId && {
          categoryId: line.menuItem.categoryId,
        }),
        ...(line.variant && { variantId: line.variant.id }),
        quantity: line.quantity,
        totalPrice: line.totalPrice,
        // RX-20: priced off before the order discount and the tax.
        ...(line.lineDiscount && { lineDiscount: line.lineDiscount }),
        taxRate: info.taxRate,
        ...(info.taxCode && { taxCode: info.taxCode }),
        ...(info.taxInclusive !== undefined && {
          taxInclusive: info.taxInclusive,
        }),
      };
    });
    const quoteLines: QuoteLine[] = priced.map((line, i) => ({
      lineIndex: i,
      menuItemId: line.menuItem.id,
      ...(line.variant && { variantId: line.variant.id }),
      name: line.name,
      quantity: line.quantity,
      basePrice: line.basePrice,
      modifierUnitPrice: line.modifierUnitPrice,
      totalPrice: line.totalPrice,
      taxRate: lines[i].taxRate,
      ...(line.lineDiscount?.amount && {
        lineDiscountAmount: line.lineDiscount.amount,
      }),
    }));

    // RX-21: the schemes running now, on the lines before anything else
    // (price rules, never part of what the STAFF cap judges). Never on an
    // app (Swiggy/Zomato) order: the app priced it.
    const schemes = app
      ? []
      : await this.runningSchemes(businessId, outlet, new Date());
    if (schemes.length > 0) {
      const stamped = itemsWithPromotions(lines, schemes).map((l) =>
        l.lineDiscount
          ? {
              ...l,
              lineDiscount: {
                ...l.lineDiscount,
                amount: lineDiscountAmount(
                  linePromotedAmount(l),
                  l.lineDiscount,
                ),
              },
            }
          : l,
      );
      lines.splice(0, lines.length, ...stamped);
    }
    // RX-20: line discounts in range; the cap and approval over the bill's
    // line + order discounts (the order discount alone without them).
    OrderService.assertLineDiscounts(priced, dto.items);
    const bill = billDiscountForApproval(lines, dto.discount);
    if (bill) {
      if (dto.discount && hasLineDiscounts(lines)) {
        OrderService.assertDiscountAllowed(dto.discount, netSubtotal(lines), {
          role: USER_ROLES.RESTAURANT_OWNER,
        });
      }
      const needsApproval = OrderService.assertDiscountAllowed(
        bill.discount,
        bill.subtotal,
        actor,
        !!dto.managerApprovalToken,
      );
      if (needsApproval) {
        await this.checkManagerApproval(
          businessId,
          dto.managerApprovalToken!,
          bill.discount,
          bill.subtotal,
          actor,
        );
      }
    }

    const delivery =
      dto.orderType === 'delivery' && !app
        ? await this.deliveryChargeFor(
            businessId,
            dto,
            lines.reduce((sum, l) => sum + l.totalPrice, 0),
            outlet?.address,
            actor?.role,
          )
        : null;

    // RX-20: net of line discounts (Σ lines without them, as before).
    const subtotal = netSubtotal(lines);
    const promos = await this.resolveTillPromotions(businessId, dto, subtotal);
    const priceWith = (pointsValue?: number) =>
      priceOrder({
        lines: toPricingLines(lines),
        ...(promos.discount && { discount: promos.discount }),
        ...(pointsValue && { pointsValue }),
        ...(rates.serviceChargeRate != null && {
          serviceChargeRate: rates.serviceChargeRate,
        }),
        // QA P0-4: dine-in only (one rule in `priceOrder`).
        orderType: dto.orderType ?? 'dine_in',
        ...(delivery && { deliveryFee: delivery.fee }),
        // CX5 (plan §4.13): the fee is taxed at the principal supply's rate.
        ...(delivery && { deliveryFeeTaxed: true }),
        ...(schemes.length > 0 && { promotions: schemes }),
        // TAX-1: the rate rules in force now, as `createOrder` stamps them.
        tax: withTaxRules(tax.context, new Date()),
      });
    let pricing: OrderPricing = priceWith();
    const discounted = roundMoney(pricing.subtotal - pricing.discountAmount);
    // What the till may offer in points on this bill (advisory, no writes).
    const loyalty = dto.customerId
      ? await this.loyaltyService.quoteRedemption(
          businessId,
          dto.customerId,
          discounted,
        )
      : null;
    if (dto.loyaltyRedemption) {
      const lr = await this.previewRedemption(
        businessId,
        dto.customerId,
        dto.loyaltyRedemption.points,
        discounted,
      );
      pricing = priceWith(lr.value);
      pricing.loyaltyRedemption = { ...lr, value: pricing.pointsDiscount ?? 0 };
    }
    if (promos.coupon) pricing.coupon = promos.coupon.terms;
    const hints = schemes.length > 0 ? orderPromotionHints(lines, schemes) : [];
    // TAX-1: a line a rate rule re-rated (the apparel slab) shows the rate
    // it is charged at, not the item's configured one.
    const chargedRate = new Map(
      (pricing.taxBreakdown?.items ?? []).map((i) => [i.itemId, i.taxRate]),
    );
    for (const q of quoteLines) {
      q.taxRate = chargedRate.get(`line-${q.lineIndex}`) ?? q.taxRate;
      // RX-21: the scheme on the line, for the till; the line discount is
      // on what the schemes left.
      const promo = pricing.promotionLines?.[`line-${q.lineIndex}`];
      if (promo) {
        q.promotionId = promo.promotionId;
        q.promotionName =
          promo.shares.find((s) => s.id === promo.promotionId)?.name ?? '';
        q.promotionAmount = promo.amount;
        const ld = lines[q.lineIndex]?.lineDiscount;
        if (ld?.amount) q.lineDiscountAmount = ld.amount;
      }
    }
    return {
      pricing,
      currency: outlet?.currency ?? 'INR',
      lines: quoteLines,
      taxRegime: app?.taxRegime ?? 'regular',
      taxNote:
        app?.taxRegime === 'ecom_9_5' ? section95ShortLine(app.channel) : null,
      // RX-22: what the cart is one step short of, on the same lines and
      // running schemes (the offline till runs the same domain rule).
      ...(hints.length > 0 && { promotionHints: hints }),
      ...(loyalty && { loyalty }),
      ...(delivery && {
        deliveryZone: delivery.zoneId
          ? {
              zoneId: delivery.zoneId,
              zoneName: delivery.zoneName!,
              estimatedMinutes: delivery.estimatedMinutes,
              minOrderAmount: delivery.minOrderAmount,
            }
          : null,
        // CX5: the distance band that matched (no zone), else null.
        deliveryBand: delivery.bandId
          ? {
              bandId: delivery.bandId,
              maxKm: delivery.bandMaxKm!,
              distanceKm: delivery.distanceKm,
              estimatedMinutes: delivery.estimatedMinutes,
              minOrderAmount: delivery.minOrderAmount,
            }
          : null,
        // BE-DLV-07: the manager's fee and the matched fee it replaces.
        ...(delivery.override && {
          deliveryFeeOverride: {
            amount: delivery.override.amount,
            matchedFee: delivery.override.matchedFee,
          },
        }),
      }),
    };
  }

  /**
   * The delivery fee for a till order's pin (BE-24): the matched zone's or
   * distance band's (CX5), see resolveDeliveryCharge.
   *
   * BE-DLV-07: a manager's `deliveryFeeOverride` replaces that fee and lets
   * an out-of-area, unpinned or below-minimum delivery through; STAFF get 403
   * `DELIVERY_FEE_OVERRIDE_FORBIDDEN`. The matched fee (null when nothing
   * matched) rides along for the audit row.
   */
  private deliveryChargeFor(
    businessId: string,
    dto: {
      deliveryLocation?: { lat: number; lng: number };
      deliveryFeeOverride?: { amount: number; reason: string };
    },
    subtotal: number,
    outletAddress: unknown,
    actorRole: string | null | undefined,
  ): Promise<OrderDeliveryCharge> {
    // ORD-2: priced by the delivery pack (`DeliveryOrderLifecycle`).
    return this.lifecycle.deliveryCharge({
      businessId,
      deliveryLocation: dto.deliveryLocation,
      deliveryFeeOverride: dto.deliveryFeeOverride,
      subtotal,
      outletAddress,
      actorRole,
    });
  }

  async createOrder(
    businessId: string,
    staffId: string | null,
    staffName: string | null,
    dto: CreateOrderDto,
    context?: CreateOrderContext,
    options?: CreateOrderOptions,
  ) {
    // ORD-1: a `service` order is an appointment's checkout, stamped by the
    // appointment service only. A body naming it (a till, a sync replay)
    // would file a kitchen-less order outside any appointment.
    if (dto.orderType === 'service' && options?.orderSource !== 'appointment') {
      throw new BadRequestException(
        'Service orders are created by checking out an appointment.',
      );
    }
    // Idempotent retry (BE-01): answered before anything else (order limit,
    // menu prices), so a retry of an order that already went through returns
    // it even if the menu or the limit changed since.
    const idempotencyKey = dto.idempotencyKey;
    // RX-48: a voucher code is fingerprinted as its salted hash only.
    const fingerprint = idempotencyKey
      ? requestFingerprint(withoutVoucherCodes(businessId, dto))
      : null;
    // ORD-3: an instant sale moves money, so a retry must be recognisable.
    const settle: InstantSaleSettle | undefined = dto.settle;
    if (settle && !idempotencyKey) {
      throw new BadRequestException({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        message:
          'A sale paid as it is rung up needs an idempotencyKey, resent unchanged on every retry.',
      });
    }
    if (idempotencyKey) {
      const replay = await this.findOrderByIdempotencyKey(
        businessId,
        idempotencyKey,
        fingerprint!,
      );
      if (replay) {
        return {
          message: 'Order created successfully',
          order: replay,
          idempotentReplay: true,
          ...(settle && {
            sale: await this.replayedSale(businessId, replay.id),
          }),
        };
      }
    }

    // ORD-3: an instant sale is a `direct`-flow till order only.
    if (settle) OrderService.assertInstantSaleAllowed(dto, options);

    // AG-02: an app order's own rules first (no table, customer, coupon or
    // points; a channel and app id), before any id in the body is read.
    validateAggregatorRequest(dto);

    const offline = options?.offline;
    // Captured offline (not online through the same outbox): the commit-and-
    // flag rules apply. A command captured online gets the online rules.
    const lenient = !!offline && !offline.online;
    // OFF-03a: a client-minted order id (UUIDv7) is used as the primary key
    // on the sync path only. Taken already, here or by another business:
    // one generic answer, no hint whose (offline-write-brief §3.4).
    if (offline?.fields.orderId) {
      const taken = await this.prisma.order.findUnique({
        where: { id: offline.fields.orderId },
        select: { id: true },
      });
      if (taken) throw OrderService.offlineIdConflict();
    }
    // OFF-05a: the guest tracking token printed on the provisional bill,
    // bound to this business (`tillTrackingToken`): another business's device
    // copying a printed token derives a different value, so it can neither
    // take nor block this one. Taken already = a replay or a real collision.
    const trackingToken = offline?.fields.trackingToken
      ? await tillTrackingToken(businessId, offline.fields.trackingToken)
      : undefined;
    if (trackingToken) {
      const taken = await this.prisma.order.findUnique({
        where: { trackingToken },
        select: { id: true },
      });
      if (taken) throw OrderService.offlineIdConflict();
    }

    // The outlet, read once for the whole create (perf PR 2): its currency,
    // stamped onto the order below, and its pricing settings (tax rate and
    // service charge come from the business, never from the request body,
    // ORD-07), the inventory switches, the tax registration and type, and
    // the timezone for the call number and the plan month.
    const outlet = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: ORDER_OUTLET_SELECT,
    });
    const inventory = inventoryFlagsOf(outlet);
    // ORD-3 gating: in a food business a counter sale skips the kitchen, so
    // it is only ever an instant sale (paid as it is rung up), never an open
    // order that could sit outside the KOT and its void approvals.
    if (
      dto.orderType === 'counter' &&
      !settle &&
      counterSaleRule(outlet?.type) === 'instant'
    ) {
      throw new BadRequestException({
        code: 'COUNTER_SALE_NEEDS_PAYMENT',
        message:
          'Counter sales are paid as they are rung up here. Add the payment, or choose takeaway.',
      });
    }

    // Price every line from the menu (prices, names, options, combos,
    // modifier-group rules); nothing priced comes from the request. Offline:
    // from the verified price book revision the device cites, else today's
    // menu, flagged (offline-write-brief §4.1).
    const { menu: menuForCategories, lines: priced } = lenient
      ? await this.priceLinesSync(businessId, dto.items, offline)
      : await this.priceLines(
          businessId,
          dto.items,
          options?.allowUnavailableItems,
        );
    // An appointment checkout bills work already done: stock never gates it.
    // Offline, the sale happened: an out-of-stock line is sold over the out
    // state (the ledger records the oversell) and flagged (§4.2).
    const overridden = options?.allowUnavailableItems
      ? new Set<number>()
      : await this.checkTillStock(
          businessId,
          priced,
          lenient
            ? dto.items.map((i) => ({ ...i, stockOverride: true }))
            : dto.items,
          menuForCategories.items,
          inventory,
        );
    if (lenient && overridden.size > 0) offline.flags.add('oversold');
    // RX-20: line discounts in range (against the server's line price) and
    // the salespeople on the team. Offline the sale was made: the domain
    // clamps a discount and an unknown salesperson is dropped.
    if (!lenient) OrderService.assertLineDiscounts(priced, dto.items);
    const sales = await this.resolveSalespeople(businessId, dto, lenient);

    // ORD-2: the order's table is the table pack's (`beforeCreate`): it
    // checks the id belongs to this business (ORD-11, ORD-41), asks staff
    // about a due booking (QA P1-6), drops a table taken out of service
    // offline (§4.3) and reads the order's `table` for the response
    // (display fields only), so the insert needs no read-back. A table no
    // hook claimed is refused here, so a foreign id never reaches the FK.
    const lifecycleCreate: OrderBeforeCreateContext = {
      businessId,
      orderType: dto.orderType,
      tableId: dto.tableId,
      tableChoice: dto.tableChoice,
      outlet: {
        enabledFeatures: outlet?.enabledFeatures ?? [],
        timezone: outlet?.timezone ?? null,
      },
      offline,
      lenient,
    };
    await this.lifecycle.beforeCreate(lifecycleCreate);
    if (dto.tableId && !lifecycleCreate.table) {
      throw new NotFoundException('Table not found');
    }
    let orderTable = lifecycleCreate.table?.row ?? null;
    if (lifecycleCreate.table?.drop) {
      dto = { ...dto, tableId: undefined };
      orderTable = null;
    }
    if (dto.customerId) {
      const customer = await this.prisma.customer.findFirst({
        where: { id: dto.customerId, businessId },
        select: { id: true },
      });
      if (!customer) throw new NotFoundException('Customer not found');
    }

    const orderNumber = generateOrderNumber();
    const now = new Date().toISOString();

    // Order lines carry the server's prices, names and options.
    const orderItems: OrderItem[] = priced.map((line, lineIndex) => {
      const menuItem = line.menuItem;
      const categoryId = menuItem.categoryId;
      // Ready to serve (bottled water): handed over as sold, never queued.
      const readyToServe = OrderService.readyToServeOf(
        menuForCategories,
        menuItem,
        dto.orderType,
      );

      return {
        // Offline: the device's line id, so a later void or KDS bump it
        // captured can name the line (W2).
        id: offline?.fields.lineIds?.[lineIndex] ?? uuidv4(),
        menuItemId: menuItem.id,
        name: line.name,
        // i18n PR 4: the menu's Hindi / Marathi names, for the KDS and KOT
        // in the kitchen's language. Display only, never priced.
        ...lineTranslations(menuItem),
        quantity: line.quantity,
        basePrice: line.basePrice,
        totalPrice: line.totalPrice,
        ...(line.variant && {
          variantId: line.variant.id,
          variant: line.variant,
        }),
        ...(line.modifiers && { modifiers: line.modifiers }),
        status: readyToServe ? 'ready' : 'pending',
        ...(readyToServe && { readyToServe: true }),
        categoryId,
        ...(overridden.has(lineIndex) && { stockOverride: true }),
        ...OrderService.underChargedStamp(offline, lineIndex, line),
        // RX-20: the line's discount (worked out against `totalPrice`, the
        // gross line) and its own seller, when on the team.
        ...(line.lineDiscount && { lineDiscount: line.lineDiscount }),
        ...(sales?.soldBy[lineIndex] && { soldBy: sales.soldBy[lineIndex] }),
      };
    });

    const currency = outlet?.currency ?? 'INR';
    // AG-02: an app (Swiggy/Zomato) order: the channel must be on, the app
    // id is one order per business and channel, and the tax treatment is
    // derived here (s.9(5): no output GST), never taken from the body.
    const app = resolveAggregatorOrder(dto, outlet?.settings);
    if (app?.externalOrderId) {
      const existing = await this.prisma.order.findFirst({
        where: {
          businessId,
          channel: app.channel,
          externalOrderId: app.externalOrderId,
        },
        select: { id: true, orderNumber: true },
      });
      if (existing) {
        throw aggregatorDuplicate(app.channel, app.externalOrderId, existing);
      }
    }
    // Offline: the tax inputs in force at capture when they changed since
    // (offline-write-brief §4.1); else the current settings.
    const atCapture = await this.taxAtCapture(businessId, offline);
    const rates = OrderService.appOrderRates(
      OrderService.pricingSettings(
        atCapture
          ? {
              taxRate: atCapture.taxRate,
              serviceCharge: atCapture.serviceCharge,
            }
          : outlet?.settings,
      ),
      app,
    );

    // Each line keeps its own tax rate / code, so later re-prices rebuild
    // the per-line breakdown (and the CGST/SGST/IGST split).
    const tax = await this.resolveTax(
      businessId,
      dto.customerId,
      rates.taxRate,
      menuForCategories.items,
      app?.taxRegime,
      atCapture,
      outlet,
    );
    for (const [lineIndex, item] of orderItems.entries()) {
      const info = tax.rateFor(item.menuItemId);
      item.taxRate = info.taxRate;
      if (info.taxCode) item.taxCode = info.taxCode;
      if (info.taxInclusive !== undefined)
        item.taxInclusive = info.taxInclusive;
      // TAX-2: a line sold at the tag never above its MRP. A sale already
      // taken offline is not refused at sync (the money was taken).
      if (!offline) {
        asHttpOrderItemErrors(() =>
          assertLineWithinMrp(
            {
              menuItemId: item.menuItemId,
              name: item.name,
              unitPrice:
                item.quantity > 0 ? item.totalPrice / item.quantity : 0,
              lineIndex,
            },
            // CAT-9: the variant's own MRP, else the item's.
            pricedLineMrp(priced[lineIndex]),
            info.taxInclusive,
          ),
        );
      }
    }
    // TAX-1: the rate rules in force when the sale happened: a trusted
    // offline capture, else now. Stamped on the context so every re-price
    // of this order reads the same rule set and date.
    const taxContext = withTaxRules(
      tax.context,
      OrderService.trustedCaptureAt(offline) ?? new Date(),
    );

    // Above the STAFF cap the discount needs a manager's PIN approval; it is
    // checked here and used (single-use) inside the order transaction.
    let approval: ApprovalGrant | null = null;
    let offlineApprovedBy: string | null = null;
    // RX-21: the schemes running when the sale happened (a trusted offline
    // capture, else now), applied to the lines first: price rules, so the
    // STAFF cap below judges discounts on the bill after them.
    // Never on an app order (the app priced it) or an appointment's
    // checkout (work billed at the booked price).
    const schemes =
      app || options?.orderSource === 'appointment'
        ? []
        : await this.runningSchemes(
            businessId,
            outlet,
            OrderService.trustedCaptureAt(offline) ?? new Date(),
          );
    if (schemes.length > 0) {
      orderItems.splice(
        0,
        orderItems.length,
        ...itemsWithPromotions(orderItems, schemes),
      );
      // A line's own discount is on what the schemes left of it.
      for (const item of orderItems) {
        if (item.lineDiscount) {
          item.lineDiscount = {
            ...item.lineDiscount,
            amount: lineDiscountAmount(
              linePromotedAmount(item),
              item.lineDiscount,
            ),
          };
        }
      }
    }
    // RX-20: with line discounts, the cap and the approval judge everything
    // taken off the bill as one fixed discount on the gross subtotal
    // (`billDiscountForApproval`); without them, the order discount alone,
    // exactly as before.
    const bill = billDiscountForApproval(orderItems, dto.discount);
    if (bill && offline && !offline.online) {
      // Offline: the grant's caps and the manager's device-PIN approval
      // stand in for a server-held approval token (offline-write-brief §9).
      offlineApprovedBy = await this.applyOfflineDiscountPolicy(
        businessId,
        offline,
        bill.discount,
        bill.subtotal,
      );
    } else if (bill) {
      const actor = { role: context?.actorRole, userId: staffId };
      // The order discount's own range is on the net subtotal.
      if (dto.discount && hasLineDiscounts(orderItems)) {
        OrderService.assertDiscountAllowed(
          dto.discount,
          netSubtotal(orderItems),
          { role: USER_ROLES.RESTAURANT_OWNER },
        );
      }
      const needsApproval = OrderService.assertDiscountAllowed(
        bill.discount,
        bill.subtotal,
        actor,
        !!dto.managerApprovalToken,
      );
      if (needsApproval) {
        approval = await this.checkManagerApproval(
          businessId,
          dto.managerApprovalToken!,
          bill.discount,
          bill.subtotal,
          actor,
        );
      }
    }

    // Delivery orders: the zone fee for the pin, server-side (BE-24). The
    // app delivers its own orders: no zone fee, no dispatch row.
    const delivery =
      dto.orderType === 'delivery' && !app
        ? await this.deliveryChargeFor(
            businessId,
            dto,
            orderItems.reduce((sum, i) => sum + i.totalPrice, 0),
            outlet?.address,
            context?.actorRole,
          )
        : null;

    // Coupon or manual discount (never both), then points, then service
    // charge on the discounted subtotal, tax per line, delivery fee.
    // RX-20: a coupon's minimum and value are on the net subtotal (after
    // line discounts); without line discounts it is Σ lines, as before.
    const promos = await this.resolveTillPromotions(
      businessId,
      dto,
      netSubtotal(orderItems),
    );
    const priceWith = (pointsValue?: number) =>
      priceOrder({
        lines: toPricingLines(orderItems),
        ...(promos.discount && { discount: promos.discount }),
        ...(pointsValue && { pointsValue }),
        ...(rates.serviceChargeRate != null && {
          serviceChargeRate: rates.serviceChargeRate,
        }),
        // QA P0-4: dine-in only (one rule in `priceOrder`).
        orderType: dto.orderType ?? 'dine_in',
        ...(delivery && { deliveryFee: delivery.fee }),
        // CX5 (plan §4.13): the fee is taxed at the principal supply's rate.
        ...(delivery && { deliveryFeeTaxed: true }),
        ...(schemes.length > 0 && { promotions: schemes }),
        tax: taxContext,
      });
    let pricing: OrderPricing = priceWith();
    const discountedSubtotal = roundMoney(
      pricing.subtotal - pricing.discountAmount,
    );
    let redemption: OrderLoyaltyRedemption | null = null;
    if (dto.loyaltyRedemption) {
      // Checked here against the balance now; spent (and re-checked under
      // the account lock) inside the order transaction.
      redemption = await this.previewRedemption(
        businessId,
        dto.customerId,
        dto.loyaltyRedemption.points,
        discountedSubtotal,
      );
      pricing = priceWith(redemption.value);
      redemption = { ...redemption, value: pricing.pointsDiscount ?? 0 };
      pricing.loyaltyRedemption = redemption;
    }
    if (promos.coupon) pricing.coupon = promos.coupon.terms;
    // Offline till promotions aren't in the price book: the server's result
    // under today's rules stands, and a total that differs from the one the
    // device showed goes to the manager (OFF-03a as-built, brief §4.1).
    if (
      offline?.fields.capturedTotal !== undefined &&
      !sameMoney(offline.fields.capturedTotal, pricing.total)
    ) {
      offline.flags.add('repriced');
      offline.notes.capturedTotal = offline.fields.capturedTotal;
      offline.notes.serverTotal = pricing.total;
    }
    // ORD-3: the payments must cover the server's bill exactly (never the
    // client's figure). Offline the money was taken: a gap is settled by
    // the OFF-06 rules in the transaction (write-off of a re-price, excess
    // cash owed back), never refused.
    if (settle) {
      const tendered = roundMoney(
        settle.payments.reduce((sum, t) => sum + t.amount, 0),
      );
      // A sale with something to pay carries a payment, offline too: a
      // counter order may never sit open and unpaid in a food business.
      const nothingTendered =
        settle.payments.length === 0 && pricing.total > 0.005;
      if (
        nothingTendered ||
        (!lenient && !sameMoney(tendered, pricing.total))
      ) {
        throw new ConflictException({
          code: 'INSTANT_SALE_TOTAL_MISMATCH',
          message: `The bill is ${pricing.total}; the payments add up to ${tendered}. Take the bill's total.`,
          details: { expected: pricing.total, tendered },
        });
      }
      await this.payments().prepareInstantSale(
        businessId,
        settle,
        {
          ipAddress: context?.ipAddress,
          userAgent: context?.userAgent,
          actorRole: context?.actorRole,
        },
        offline,
      );
    }

    // Build timestamps
    const timestamps: OrderTimestamps = {
      placedAt: now,
    };

    // Build discounts array
    const discountsApplied: OrderDiscount[] = [];
    if (promos.coupon) {
      discountsApplied.push({
        id: uuidv4(),
        code: promos.coupon.terms.code,
        couponId: promos.coupon.terms.couponId,
        type: 'fixed',
        value: pricing.discountAmount,
        amount: pricing.discountAmount,
        reason: 'coupon',
      });
    } else if (dto.discount) {
      discountsApplied.push({
        id: uuidv4(),
        code: dto.discount.code,
        type: dto.discount.type,
        value: dto.discount.value,
        amount: pricing.discountAmount,
        reason: dto.discount.reason,
        ...(approval && { approvedBy: approval.approverUserId }),
        ...(offlineApprovedBy && { approvedBy: offlineApprovedBy }),
      });
    }

    // Initial audit trail
    const auditTrail: OrderAuditEntry[] = [
      {
        action: 'order.create',
        performedBy: staffId || 'customer',
        performedAt: now,
        details: {
          orderType: dto.orderType,
          itemCount: orderItems.length,
          // RX-20: the salesperson (an id), line discounts taken off, and
          // any salesperson a synced offline sale named who isn't on the team.
          ...(sales?.salesStaffId && { salesStaffId: sales.salesStaffId }),
          ...(pricing.lineDiscountAmount && {
            lineDiscountAmount: pricing.lineDiscountAmount,
          }),
          // RX-21: the schemes the sale got and what they took off.
          ...(pricing.promotionAmount && {
            promotionAmount: pricing.promotionAmount,
            promotionIds: (pricing.promotions ?? []).map((p) => p.id),
          }),
          ...(sales?.dropped.length && { salespeopleDropped: sales.dropped }),
          ...(approval && { discountApprovedBy: approval.approverUserId }),
          ...(offlineApprovedBy && {
            discountApprovedBy: offlineApprovedBy,
            approval: 'offline_device_pin',
          }),
          ...(offline && {
            source: offline.online ? 'online' : 'offline',
            capturedAt: offline.capturedAt.toISOString(),
            deviceId: offline.deviceId,
            commandId: offline.commandId,
          }),
          ...(app && {
            orderSource: app.orderSource,
            channel: app.channel,
            externalOrderId: app.externalOrderId,
            taxRegime: app.taxRegime,
          }),
        },
      },
    ];

    // Kitchen target time (BE-DR-05): the caller's estimate, else the longest
    // line prep time, else a default. Appointment checkouts bill work already
    // done, so they get none.
    const targetMinutes =
      options?.orderSource === 'appointment'
        ? null
        : defaultTargetMinutes(
            dto.estimatedMinutes,
            orderItems.map((i) => i.menuItemId),
            menuForCategories.items,
          );
    const estimatedCompletionTime =
      targetMinutes != null
        ? new Date(Date.now() + targetMinutes * 60000)
        : null;

    // Rates are resolved before the transaction opens. The arithmetic is pure
    // and lives in `commission.calculator`; all this does is feed it.
    // RX-20: an appointment checkout earns by who performed each line (the
    // salon rule); a till sale by its salespeople (retail rules, net taxable).
    const earnings = options?.performedBy?.some(Boolean)
      ? await this.resolveCommissions(
          businessId,
          orderItems,
          menuForCategories.items,
          options.performedBy,
        )
      : await this.resolveSalesCommissions(
          businessId,
          orderItems,
          pricing,
          menuForCategories.items,
          sales,
        );

    // An order of only ready-to-serve lines (a water bottle, a cola) has
    // nothing for the kitchen: it is `ready` as it is placed.
    const initialStatus =
      this.deriveOrderStatus(orderItems, 'active', dto.orderType) === 'ready'
        ? 'ready'
        : 'active';
    if (initialStatus === 'ready') {
      timestamps.readyAt = now;
      auditTrail.push({
        action: 'order.auto_status_ready',
        performedBy: 'system',
        performedAt: now,
        details: { trigger: 'ready_to_serve', previousStatus: 'active' },
      });
    }

    // The plan limit, resolved before the transaction (the cached access
    // state carries it on staff routes), so the counter is one statement.
    const quotaHint = context?.quota ?? (await this.orderQuotaHint(businessId));

    let order: Awaited<ReturnType<typeof this.createOrderTx>>;
    // ORD-3: what the instant sale recorded, filled in the transaction.
    const sale: { tenders?: InstantSaleTenders; completed?: boolean } = {};
    // Effects the packs' hooks queue in the transaction (floor and board
    // events, the booking link), run once it committed (ORD-2).
    const effects = new AfterCommitEffects();
    const stock: { states: CatalogStockStateChange[] } = { states: [] };
    try {
      order = await this.createOrderTx({
        initialStatus,
        stock,
        ...(!lenient && { stockMenuItems: menuForCategories.items }),
        lifecycle: lifecycleCreate,
        effects,
        ...(settle && { settle, sale }),
        ...(offline && { offline }),
        ...(trackingToken && { trackingToken }),
        businessId,
        staffId,
        staffName,
        dto,
        context,
        options,
        orderNumber,
        currency,
        // Read with the outlet above, so the call number and the plan month
        // need no extra round-trip inside the transaction.
        timezone: outlet?.timezone ?? null,
        inventory,
        quotaHint,
        table: orderTable,
        orderItems,
        pricing,
        discountsApplied,
        estimatedCompletionTime,
        timestamps,
        auditTrail,
        earnings,
        idempotencyKey: idempotencyKey ?? null,
        idempotencyHash: fingerprint,
        ...(promos.coupon && { coupon: promos.coupon }),
        ...(redemption && {
          redemption: { points: redemption.points, discountedSubtotal },
        }),
        ...(approval && {
          managerApprovalToken: dto.managerApprovalToken,
          // RX-20: the discount the approval was checked for (the bill's,
          // with line discounts) and, then, the amount it takes off.
          approvalDiscount: bill!.discount,
          ...(hasLineDiscounts(orderItems) && {
            approvalAmount: bill!.discount.value,
          }),
        }),
        ...(sales?.salesStaffId && { salesStaffId: sales.salesStaffId }),
        ...(app && { app }),
        ...(delivery && {
          deliveryZone: {
            zoneId: delivery.zoneId,
            bandId: delivery.bandId,
            estimatedMinutes: delivery.estimatedMinutes,
            ...(delivery.override && { override: delivery.override }),
          },
        }),
      });
    } catch (error) {
      // Lost a race with a concurrent send of the same key: everything above
      // rolled back; return the winner's order.
      if (idempotencyKey && isUniqueViolation(error)) {
        const replay = await this.findOrderByIdempotencyKey(
          businessId,
          idempotencyKey,
          fingerprint!,
        );
        if (replay) {
          return {
            message: 'Order created successfully',
            order: replay,
            idempotentReplay: true,
            ...(settle && {
              sale: await this.replayedSale(businessId, replay.id),
            }),
          };
        }
      }
      // Two tills keyed in the same app order at once: the unique index
      // (business, channel, app id) let one through; this is the other.
      if (app?.externalOrderId && isUniqueViolation(error)) {
        const winner = await this.prisma.order.findFirst({
          where: {
            businessId,
            channel: app.channel,
            externalOrderId: app.externalOrderId,
          },
          select: { id: true, orderNumber: true },
        });
        if (winner) {
          throw aggregatorDuplicate(app.channel, app.externalOrderId, winner);
        }
      }
      // OFF-03a: a client-minted id another row took meanwhile.
      if (offline && isUniqueViolation(error)) {
        throw OrderService.offlineIdConflict();
      }
      throw error;
    }

    // Dishes the sale took out of stock: POS and menus patch in place.
    emitCatalogStockState(this.eventEmitter, businessId, stock.states);

    // ORD-2: what the packs queued in the transaction, now that it
    // committed: the delivery board's pending ticket (BE-DLV-02), the
    // floor's table event (BE-TBL-03) and a seated booking's link (best
    // effort, as the manual session start does).
    await effects.run();

    // Emit event — listeners handle WebSocket, usage tracking, notifications asynchronously
    this.eventEmitter.emit(
      'order.created',
      new OrderCreatedEvent(
        businessId,
        order.id,
        order.orderNumber,
        dto.orderType,
        orderItems.length,
        pricing.total,
        staffId,
        order,
      ),
    );

    if (!settle) return { message: 'Order created successfully', order };

    // ORD-3: the instant sale's after-commit side: open screens hear the
    // money change, the close is announced as any completion is (the
    // loyalty job is idempotent on `earn:<orderId>`), and the cashier is told
    // when cash reached no drawer.
    if (sale.completed) {
      this.eventEmitter.emit(
        'order.completed',
        new OrderCompletedEvent(
          businessId,
          order.id,
          order.orderNumber,
          order.customerId ?? null,
          pricing.total,
        ),
      );
    }
    const tenders = sale.tenders;
    const drawerWarning = await this.payments().afterInstantSale(
      businessId,
      order.id,
      tenders?.drawerRecorded,
    );
    return {
      message: 'Order created successfully',
      order,
      sale: {
        payments: (tenders?.outcomes ?? []).map((o) => o.payment),
        ...(tenders && tenders.change > 0 && { change: tenders.change }),
        ...(tenders?.drawerRecorded !== undefined && {
          drawerRecorded: tenders.drawerRecorded,
        }),
        ...(drawerWarning && { drawerWarning }),
        ...(tenders?.lateCashSessionId && {
          lateCash: { sessionId: tenders.lateCashSessionId },
        }),
      },
    };
  }

  /**
   * ORD-3: the `sale` block of a replayed instant sale, rebuilt from the
   * payments the first request recorded (keyed `sale:<orderId>:<n>`), so a
   * retry after a lost response still tells the cashier the change due.
   */
  private async replayedSale(businessId: string, orderId: string) {
    const payments = await this.prisma.payment.findMany({
      where: {
        businessId,
        orderId,
        idempotencyKey: { startsWith: `sale:${orderId}:` },
      },
      orderBy: { idempotencyKey: 'asc' },
    });
    const change = roundMoney(
      payments.reduce(
        (sum, p) =>
          sum +
          (Number((p.receipt as { change?: unknown } | null)?.change) || 0),
        0,
      ),
    );
    return { payments, ...(change > 0 && { change }) };
  }

  /**
   * ORD-3: an instant sale (`settle`) is a till order of a `direct`-flow type
   * (counter): a kitchen order is paid through its own payment, an app order
   * is paid to the app, and an appointment's checkout bills its own way.
   */
  static assertInstantSaleAllowed(
    dto: CreateOrderDto,
    options?: CreateOrderOptions,
  ): void {
    const refusal = (message: string) =>
      new BadRequestException({ code: 'INSTANT_SALE_NOT_AVAILABLE', message });
    if (!settlesAtCreate(dto.orderType)) {
      throw refusal(
        'Only counter sales are paid as they are rung up. Send the order, then take the payment.',
      );
    }
    if (
      (dto.orderSource && dto.orderSource !== 'pos') ||
      options?.orderSource ||
      options?.appointmentId
    ) {
      throw refusal('Only a till sale is paid as it is rung up.');
    }
  }

  /**
   * The order an earlier request created with this idempotency key, or null.
   * A key reused with a different body is a 409 (`IDEMPOTENCY_KEY_REUSED`).
   */
  private async findOrderByIdempotencyKey(
    businessId: string,
    idempotencyKey: string,
    fingerprint: string,
  ) {
    const existing = await this.prisma.order.findUnique({
      where: {
        businessId_idempotencyKey: {
          businessId,
          idempotencyKey,
        },
      },
      include: ORDER_TABLE_INCLUDE,
    });
    if (!existing) return null;
    assertSameRequest(existing.idempotencyHash, fingerprint);
    return existing;
  }

  /**
   * The plan's order limit for the counter, resolved outside the order
   * transaction (callers without a cached access state: QR accept, sync,
   * appointments). A failure leaves the counter to resolve it itself.
   */
  private async orderQuotaHint(
    businessId: string,
  ): Promise<OrderQuotaHint | null> {
    try {
      const now = new Date();
      return orderQuotaHintOf(
        await resolveEntitlement(this.prisma, businessId, now),
        now,
      );
    } catch {
      return null;
    }
  }

  /** The order-creation transaction: the order and every side-effect row. */
  private createOrderTx(p: {
    businessId: string;
    staffId: string | null;
    staffName: string | null;
    dto: CreateOrderDto;
    context?: CreateOrderContext;
    options?: CreateOrderOptions;
    orderNumber: string;
    currency: string;
    /** The business timezone, for the daily call number and the plan month. */
    timezone?: string | null;
    /** The business's inventory switches, read with the outlet. */
    inventory?: InventoryFlags;
    /** The plan limit read before the transaction. */
    quotaHint?: OrderQuotaHint | null;
    /** The order's table (display fields), read before the transaction. */
    table?: Prisma.TableGetPayload<{
      select: typeof ORDER_TABLE_SELECT;
    }> | null;
    orderItems: OrderItem[];
    pricing: OrderPricing;
    discountsApplied: OrderDiscount[];
    estimatedCompletionTime: Date | null;
    timestamps: OrderTimestamps;
    auditTrail: OrderAuditEntry[];
    earnings: Awaited<ReturnType<OrderService['resolveCommissions']>>;
    idempotencyKey: string | null;
    idempotencyHash: string | null;
    deliveryZone?: {
      zoneId: string | null;
      bandId?: string | null;
      estimatedMinutes?: number | null;
      /** BE-DLV-07: a manager's fee, audited in the transaction. */
      override?: DeliveryFeeOverrideRecord;
    };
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
    sale?: { tenders?: InstantSaleTenders; completed?: boolean };
  }) {
    const {
      businessId,
      staffId,
      staffName,
      dto,
      context,
      options,
      orderNumber,
      currency,
      orderItems,
      pricing,
      discountsApplied,
      estimatedCompletionTime,
      timestamps,
      auditTrail,
      earnings,
    } = p;
    return this.prisma.$transaction(async (tx) => {
      // BE-ORD-11: the call number, inside the create transaction.
      const daily = await assignDailyNumber(
        tx,
        businessId,
        new Date(),
        p.timezone,
      );
      const inserted = await tx.order.create({
        data: {
          // OFF-03a: the device's ids and capture facts (sync path only).
          ...(p.offline && {
            ...(p.offline.fields.orderId && { id: p.offline.fields.orderId }),
            clientCapturedAt: p.offline.capturedAt,
            offlineDeviceId: p.offline.deviceId,
            ...(p.offline.fields.localRef && {
              offlineRef: p.offline.fields.localRef,
            }),
            ...(p.offline.fields.callLabel && {
              callLabel: p.offline.fields.callLabel,
            }),
            // OFF-05a: where the guest finds the tax invoice after sync.
            ...(p.trackingToken && { trackingToken: p.trackingToken }),
          }),
          orderNumber,
          dailyNumber: daily.dailyNumber,
          businessDay: daily.businessDay,
          businessId,
          currency,
          idempotencyKey: p.idempotencyKey,
          idempotencyHash: p.idempotencyHash,
          customerId: dto.customerId || null,
          tableId: dto.tableId || null,
          tableNumber: dto.tableNumber || null,
          staffId,
          staffName,
          ...(p.salesStaffId && { salesStaffId: p.salesStaffId }),
          orderType: dto.orderType,
          // Column defaults are `pos` / NULL, which is what every till order
          // keeps. Only a service-to-service caller sets these.
          ...(options?.orderSource && { orderSource: options.orderSource }),
          ...(options?.orderChannel && { orderChannel: options.orderChannel }),
          // AG-02: an app order. Paid to the app as it is placed, so it is
          // settled (and its supply dated, D10) now; it never gets a tax
          // invoice number (the operator invoices the customer under 9(5)).
          ...(p.app && {
            orderSource: p.app.orderSource,
            channel: p.app.channel,
            externalOrderId: p.app.externalOrderId,
            taxRegime: p.app.taxRegime,
          }),
          customerInfo: sealContact(dto.customerInfo, {
            untrusted: true,
          }) as object,
          items: orderItems as unknown as object[],
          pricing: pricing as unknown as object,
          discountsApplied: discountsApplied as unknown as object[],
          // A zero-total order (100% discount) has nothing to collect.
          paymentStatus: pricing.total > 0 && !p.app ? 'pending' : 'paid',
          // D10: a zero-total order is settled, so invoiced, as it is placed.
          ...(pricing.total > 0 && !p.app ? {} : { invoicedAt: new Date() }),
          balanceDue: p.app ? 0 : pricing.total,
          status: p.initialStatus ?? 'active',
          priority: dto.priority || 'normal',
          estimatedCompletionTime,
          timestamps: timestamps as unknown as object,
          auditTrail: auditTrail as unknown as object[],
        },
      });
      // The table as read before the transaction (an include would cost a
      // read-back of the order and a table read inside it); like the old
      // include, it is the table as it was before this order seated it.
      const created = {
        ...inserted,
        table: inserted.tableId ? (p.table ?? null) : null,
      };
      // AG-02: "Paid to Swiggy". The app collected from its customer and
      // settles with the restaurant in its payout, so this is a receivable,
      // never cash: no drawer entry, and staff can't record this method.
      if (p.app && pricing.total > 0) {
        await OrderService.recordAppPaymentTx(tx, {
          businessId,
          order: created,
          app: p.app,
          amount: pricing.total,
          pricing,
          staffId,
        });
      }

      // The rollup (BE-ANA-10): a new order moves its day's count, and a
      // zero-total one is invoiced as it is placed. One statement (perf PR
      // 2): a failure fails this create, which the till retries.
      await markOrderSalesDays(tx, businessId, [created.id], new Date(), {
        savepoint: false,
      });

      // Dual-write: also create relational OrderItem rows
      if (orderItems.length > 0) {
        await tx.orderItem.createMany({
          data: orderItems.map((item: any) => ({
            orderId: created.id,
            businessId,
            menuItemId: item.menuItemId || null,
            name: item.name,
            quantity: item.quantity || 1,
            unitPrice: item.basePrice || item.price || 0,
            totalPrice:
              item.totalPrice ||
              (item.basePrice || item.price || 0) * (item.quantity || 1),
            categoryId: item.categoryId || null,
            modifiers: item.modifiers || null,
            notes: item.notes || null,
            status: item.status || 'pending',
          })),
        });
      }

      // ORD-2: the packs' part of the order, in this transaction, so it
      // commits or rolls back with the order: a dine-in order takes its
      // table (BE-POS-02), a delivery order gets its one pending delivery row
      // with the fee charged (BE-DLV-01, BE-14). Events wait for the commit.
      await this.lifecycle.afterCreateInTx(tx, {
        businessId,
        order: {
          id: created.id,
          orderNumber,
          orderType: dto.orderType,
          tableId: created.tableId,
        },
        staffId,
        staffName,
        create: p.lifecycle,
        app: !!p.app,
        customerInfo: dto.customerInfo,
        deliveryLocation: dto.deliveryLocation,
        pricing: {
          deliveryFee: pricing.deliveryFee,
          deliveryFeeTax: pricing.deliveryFeeTax,
        },
        delivery: p.deliveryZone,
        estimatedCompletionTime: p.estimatedCompletionTime,
        request: context,
        afterCommit: p.effects.add,
      });

      // The manager approval is used here, once: a rolled-back order leaves
      // it unused, and a second order can't reuse it (BE-POS-03).
      if (p.managerApprovalToken && p.approvalDiscount) {
        await consumeManagerApproval(tx, {
          businessId,
          token: p.managerApprovalToken,
          requestedByUserId: staffId ?? '',
          discount: p.approvalDiscount,
          // The order's own priced discount (BE-NAT-01 cap); RX-20: the
          // bill's line + order discounts when it has line discounts.
          discountAmount: p.approvalAmount ?? Number(pricing.discountAmount),
          orderId: created.id,
        });
      }

      // Coupon use and points, in this transaction (BE-CUS-01/27): a refused
      // coupon or a balance that moved rolls the whole order back.
      if (p.coupon) {
        await this.coupons().recordRedemption(tx, {
          couponId: p.coupon.terms.couponId,
          businessId,
          customerId: dto.customerId ?? null,
          orderId: created.id,
          discountAmount: pricing.discountAmount,
          channel: 'pos',
          audience: 'staff',
        });
      }
      if (p.redemption && dto.customerId) {
        const spent = await this.loyaltyService.redeemForOrderTx(tx, {
          businessId,
          orderId: created.id,
          orderNumber,
          customerId: dto.customerId,
          points: p.redemption.points,
          discountedSubtotal: p.redemption.discountedSubtotal,
          seq: 1,
          userId: staffId,
        });
        if (
          Math.abs(
            spent.value - Number(pricing.loyaltyRedemption?.value ?? 0),
          ) > 0.005
        ) {
          throw new ConflictException({
            code: 'ORDER_CHANGED',
            message: 'The points value changed. Check the bill and try again.',
          });
        }
      }

      // Create audit log
      await tx.auditLog.create({
        data: {
          businessId,
          userId: staffId || null,
          action: 'order.create',
          resource: 'order',
          resourceId: created.id,
          details: {
            orderNumber,
            orderType: dto.orderType,
            itemCount: orderItems.length,
            total: pricing.total,
            ...(p.app && {
              orderSource: p.app.orderSource,
              channel: p.app.channel,
              externalOrderId: p.app.externalOrderId,
              taxRegime: p.app.taxRegime,
            }),
          } as object,
          ipAddress: context?.ipAddress,
          userAgent: context?.userAgent,
        },
      });

      // Write to outbox for guaranteed event delivery
      await tx.outboxEvent.create({
        data: {
          type: 'order.created',
          payload: {
            businessId,
            orderId: created.id,
            orderNumber,
            total: pricing.total,
            customerId: dto.customerId || null,
          },
        },
      });

      // Commission, inside the transaction with the order it was earned on.
      // A rolled-back order must not leave a payout line behind, and the
      // reverse — an order that commits without its commission — would be
      // discovered on payday rather than here.
      if (earnings.length > 0) {
        await tx.staffCommission.createMany({
          data: earnings.map((earning) => ({
            businessId,
            businessUserId: earning.businessUserId,
            orderId: created.id,
            appointmentId: options?.appointmentId ?? null,
            menuItemId: earning.menuItemId,
            ...(earning.orderLineId && { orderLineId: earning.orderLineId }),
            itemName: earning.itemName,
            basisAmount: earning.basisAmount,
            rateType: earning.rateType,
            rateValue: earning.rateValue,
            amount: earning.amount,
            currency,
            source: earning.source,
            // The order's own placed time, so a pay period buckets on when the
            // work happened rather than on when a row got written.
            earnedAt: created.createdAt,
          })),
        });
      }

      // Stock (BE-INV-07): the committed lines take their recipes, in this
      // transaction, so a rolled-back order never moved stock.
      // A business that doesn't take sales from stock has nothing to do for
      // a new order (its fresh lines carry no snapshot to reverse).
      if (p.stock && p.inventory?.consumes !== false) {
        p.stock.states = await this.reconcileStock(
          tx,
          businessId,
          created.id,
          staffId,
          [],
          p.inventory,
          p.stockMenuItems,
        );
      }

      // ORD-3: the instant sale, in this transaction: its tenders (cash into
      // the drawer, the invoice number with the one that settles the bill),
      // then the close. Any failure rolls the order back with them.
      let result = created;
      if (p.settle) {
        const settled = await this.settleInstantSaleTx(tx, {
          businessId,
          staffId,
          order: created,
          settle: p.settle,
          total: pricing.total,
          context,
          offline: p.offline,
          afterCommit: p.effects.add,
        });
        result = settled.order;
        if (p.sale) {
          p.sale.tenders = settled.tenders;
          p.sale.completed = settled.completed;
        }
      }

      // Claim the appointment, last, inside the same transaction. `orderId:
      // null` in the WHERE is the lock: a second checkout of the same
      // appointment blocks on this row until the first commits, then matches
      // nothing and unwinds everything above it. `businessId` is in there
      // too because an id from another service is still an id from outside
      // this tenant until a query says otherwise.
      if (options?.appointmentId) {
        const claimed = await tx.appointment.updateMany({
          where: {
            id: options.appointmentId,
            businessId,
            orderId: null,
          },
          data: { orderId: created.id },
        });
        if (claimed.count !== 1) {
          throw new ConflictException(
            'This appointment has already been checked out.',
          );
        }
      }

      // Count it against the plan, last in the transaction (BE-PA-08/20): the
      // limit is checked and the usage row incremented atomically, and a
      // rolled-back order un-counts itself.
      const quota = await consumeOrderQuota(tx, businessId, {
        ...(p.offline && !p.offline.online && { allowOver: true }),
        hint: p.quotaHint ?? null,
        ...(p.timezone !== undefined && { timezone: p.timezone }),
      });
      // OFF-03a: a sale a till made offline past the plan's monthly bills
      // happened: it is counted and flagged, never refused.
      if (quota?.over && p.offline) p.offline.flags.add('plan_limit_exceeded');

      // OFF-03a: the command is recorded with its effect, or not at all.
      if (p.offline) await p.offline.commit(tx, { orderId: created.id });

      return result;
    });
  }

  /**
   * ORD-3: settle a new order in its create transaction. Offline (money
   * already taken), a bill re-priced up since capture is first written off
   * up to the re-price (OFF-06 4.1), never charged to the guest. Then each
   * tender goes through the payment body (`PaymentService.recordInstantSaleTx`),
   * and an order now paid in full closes (`closesOnSettle`, direct flow): its
   * ready lines served, `completedAt` and `actualCompletionTime`, the audit
   * row and the packs' `onSettle`. An offline sale left short (a re-price
   * that could not be written off) stays open and part paid for review.
   */
  private async settleInstantSaleTx<T extends { id: string; table: unknown }>(
    tx: Prisma.TransactionClient,
    p: {
      businessId: string;
      staffId: string | null;
      order: T;
      settle: InstantSaleSettle;
      total: number;
      context?: CreateOrderContext;
      offline?: OfflineContext;
      afterCommit: AfterCommitEffects['add'];
    },
  ) {
    const { businessId, staffId, settle, offline } = p;
    const orderId = p.order.id;
    const tendered = roundMoney(
      settle.payments.reduce((sum, t) => sum + t.amount, 0),
    );
    if (
      offline &&
      !offline.online &&
      offline.flags.has('repriced') &&
      p.total - tendered > 0.005
    ) {
      await this.applyOfflinePriceAdjustmentTx(
        tx,
        businessId,
        orderId,
        staffId ?? '',
        roundMoney(p.total - tendered),
        offline,
      );
    }
    const tenders: InstantSaleTenders =
      settle.payments.length > 0
        ? await this.payments().recordInstantSaleTx(tx, {
            businessId,
            staffId: staffId ?? '',
            orderId,
            settle,
            context: {
              ipAddress: p.context?.ipAddress,
              userAgent: p.context?.userAgent,
              actorRole: p.context?.actorRole,
            },
            offline,
          })
        : { outcomes: [], change: 0 };

    const current = await tx.order.findFirst({
      where: { id: orderId, businessId },
    });
    if (!current) throw new NotFoundException('Order not found');
    const table = p.order.table;
    if (
      !closesOnSettle({
        status: current.status,
        balanceDue: Number(current.balanceDue),
        orderType: current.orderType,
      })
    ) {
      return {
        order: { ...p.order, ...current, table } as T,
        tenders,
        completed: false,
      };
    }
    const now = new Date();
    const at = now.toISOString();
    const items = (current.items as unknown as OrderItem[]).map((item) =>
      item.status === 'ready' ? { ...item, status: 'served' as const } : item,
    );
    const timestamps = {
      ...((current.timestamps ?? {}) as unknown as OrderTimestamps),
      completedAt: at,
    };
    const auditTrail: OrderAuditEntry[] = [
      ...((current.auditTrail ?? []) as unknown as OrderAuditEntry[]),
      {
        action: 'order.status_completed',
        performedBy: staffId || 'system',
        performedAt: at,
        details: { previousStatus: current.status, trigger: 'instant_sale' },
      },
    ];
    const written = await tx.order.updateMany({
      where: { id: orderId, businessId, status: current.status },
      data: {
        status: 'completed',
        items: items as unknown as object[],
        timestamps: timestamps as unknown as object,
        auditTrail: auditTrail as unknown as object[],
        actualCompletionTime: now,
      },
    });
    if (written.count !== 1) {
      throw new ConflictException(
        'This order was changed by someone else. Refresh and try again.',
      );
    }
    await tx.auditLog.create({
      data: {
        businessId,
        userId: staffId || null,
        action: 'order.completed',
        resource: 'order',
        resourceId: orderId,
        details: {
          orderNumber: current.orderNumber,
          trigger: 'instant_sale',
        } as object,
        ipAddress: p.context?.ipAddress,
        userAgent: p.context?.userAgent,
      },
    });
    // The packs' close (a table the order somehow held frees); a counter
    // sale with no table: nothing.
    await this.lifecycle.onSettle(tx, {
      businessId,
      order: {
        id: orderId,
        orderSource: current.orderSource,
        tableId: current.tableId,
      },
      status: 'completed',
      trigger: 'status',
      recalledBefore: false,
      afterCommit: p.afterCommit,
    });
    return {
      order: {
        ...p.order,
        ...current,
        status: 'completed',
        items: items as unknown as typeof current.items,
        timestamps: timestamps as unknown as typeof current.timestamps,
        auditTrail: auditTrail as unknown as typeof current.auditTrail,
        actualCompletionTime: now,
        table,
      } as T,
      tenders,
      completed: true,
    };
  }

  /**
   * AG-02: the payment row of an app order, in its create transaction: the
   * whole total, method `aggregator`, completed. A rolled-back order leaves
   * no payment behind, and the payment can't exist without its order. No
   * drawer entry (it is not cash), no invoice number (s.9(5)), and the
   * idempotency key is the order's, so the row can only ever be written once.
   */
  static async recordAppPaymentTx(
    tx: Prisma.TransactionClient,
    p: {
      businessId: string;
      order: { id: string; orderNumber: string; currency: string };
      app: AggregatorOrder;
      amount: number;
      pricing: OrderPricing;
      staffId: string | null;
    },
  ) {
    const now = new Date();
    return tx.payment.create({
      data: {
        paymentNumber: generatePaymentNumber(),
        businessId: p.businessId,
        orderId: p.order.id,
        orderNumber: p.order.orderNumber,
        currency: p.order.currency,
        amount: p.amount,
        method: 'aggregator',
        status: 'completed',
        customerInfo: {},
        taxDetails: {
          subtotal: p.pricing.subtotal,
          taxRate: 0,
          taxAmount: 0,
          total: p.pricing.total,
          taxRegime: p.app.taxRegime,
        },
        idempotencyKey: `aggregator:${p.order.id}`,
        processedBy: p.staffId,
        processedAt: now,
        receipt: {
          receiptNumber: generateReceiptNumber(),
          generatedAt: now.toISOString(),
          paymentMethod: 'aggregator',
          amountPaid: p.amount,
          transactionReference: `${p.app.channel}:${p.app.externalOrderId}`,
        },
      },
    });
  }

  /**
   * Prisma `where` for the `GET …/orders` filters. Always tenant-scoped and
   * excluding soft-deleted orders. Completion bounds (BE-ORD-02) read
   * `actualCompletionTime`: `completedFrom` inclusive, `completedTo` exclusive.
   */
  private static orderFiltersWhere(
    businessId: string,
    f?: OrderListFilters,
  ): Prisma.OrderWhereInput {
    const where: Prisma.OrderWhereInput = {
      businessId,
      deletedAt: null,
    };
    if (f?.status) where.status = f.status;
    if (f?.paymentStatus) where.paymentStatus = f.paymentStatus;
    if (f?.orderType) where.orderType = f.orderType;
    if (f?.fromDate || f?.toDate) {
      where.createdAt = {
        ...(f.fromDate && { gte: f.fromDate }),
        ...(f.toDate && { lte: f.toDate }),
      };
    }
    if (f?.completedFrom || f?.completedTo) {
      where.actualCompletionTime = {
        ...(f.completedFrom && { gte: f.completedFrom }),
        ...(f.completedTo && { lt: f.completedTo }),
      };
    }
    // RX-20: the order's salesperson, or a line they sold.
    if (f?.salesStaffId) {
      where.OR = [
        { salesStaffId: f.salesStaffId },
        { items: { array_contains: [{ soldBy: f.salesStaffId }] } },
      ];
    }
    return where;
  }

  /** The same filters as {@link orderFiltersWhere}, as SQL over `orders o`. */
  private static orderFiltersSql(
    businessId: string,
    f?: OrderListFilters,
  ): Prisma.Sql {
    const conds: Prisma.Sql[] = [
      Prisma.sql`o.business_id = ${businessId}`,
      Prisma.sql`o.deleted_at IS NULL`,
    ];
    if (f?.status) conds.push(Prisma.sql`o.status = ${f.status}`);
    if (f?.paymentStatus) {
      conds.push(Prisma.sql`o.payment_status = ${f.paymentStatus}`);
    }
    if (f?.orderType) conds.push(Prisma.sql`o.order_type = ${f.orderType}`);
    if (f?.fromDate) conds.push(Prisma.sql`o.created_at >= ${f.fromDate}`);
    if (f?.toDate) conds.push(Prisma.sql`o.created_at <= ${f.toDate}`);
    if (f?.completedFrom) {
      conds.push(Prisma.sql`o.actual_completion_time >= ${f.completedFrom}`);
    }
    if (f?.completedTo) {
      conds.push(Prisma.sql`o.actual_completion_time < ${f.completedTo}`);
    }
    if (f?.salesStaffId) {
      conds.push(
        Prisma.sql`(o.sales_staff_id = ${f.salesStaffId} OR o.items @> ${JSON.stringify([{ soldBy: f.salesStaffId }])}::jsonb)`,
      );
    }
    return Prisma.join(conds, ' AND ');
  }

  async getOrders(
    businessId: string,
    options?: OrderListFilters & { limit?: number; offset?: number },
  ) {
    const where = OrderService.orderFiltersWhere(businessId, options);
    // A completion-time window lists newest-completed first.
    const byCompletion = !!(options?.completedFrom || options?.completedTo);

    const take = options?.limit || 50;
    const skip = options?.offset || 0;
    const rows = await this.prisma.order.findMany({
      where,
      orderBy: byCompletion
        ? [{ actualCompletionTime: 'desc' }, { createdAt: 'desc' }]
        : { createdAt: 'desc' },
      take,
      skip,
      omit: ORDER_LIST_OMIT,
    });
    // A first page that isn't full is the whole result: no count needed.
    const total =
      skip === 0 && rows.length < take
        ? rows.length
        : await this.prisma.order.count({ where });
    const orders = await this.withListRelations(businessId, rows);
    return { orders: presentOrdersContact(orders), total };
  }

  /**
   * The `table` (display fields) and `staff` of listed orders, as the old
   * `include` returned them, but read only when some row has one (perf PR 2:
   * Prisma issued both relation queries even for an all-takeaway page) and
   * the tables tenant-scoped.
   */
  private async withListRelations<
    T extends { tableId: string | null; staffId: string | null },
  >(
    businessId: string,
    rows: T[],
  ): Promise<
    Array<
      T & {
        table: Prisma.TableGetPayload<{
          select: typeof ORDER_TABLE_SELECT;
        }> | null;
        staff: { id: string; name: string; email: string } | null;
      }
    >
  > {
    const ids = (key: 'tableId' | 'staffId') => [
      ...new Set(rows.map((r) => r[key]).filter((v): v is string => !!v)),
    ];
    const tableIds = ids('tableId');
    const staffIds = ids('staffId');
    const [tables, staff] = await Promise.all([
      tableIds.length
        ? this.prisma.table.findMany({
            where: { id: { in: tableIds }, businessId },
            select: ORDER_TABLE_SELECT,
          })
        : Promise.resolve(
            [] as Prisma.TableGetPayload<{
              select: typeof ORDER_TABLE_SELECT;
            }>[],
          ),
      staffIds.length
        ? this.prisma.user.findMany({
            where: { id: { in: staffIds } },
            select: { id: true, name: true, email: true },
          })
        : Promise.resolve([] as { id: string; name: string; email: string }[]),
    ]);
    const tableById = new Map(tables.map((t) => [t.id, t]));
    const staffById = new Map(staff.map((u) => [u.id, u]));
    return rows.map((r) => ({
      ...r,
      table: (r.tableId && tableById.get(r.tableId)) || null,
      staff: (r.staffId && staffById.get(r.staffId)) || null,
    }));
  }

  /**
   * Perf PR 2: the Orders badges in one statement, instead of a full
   * `GET …/orders?status=pending_approval&limit=1` (four queries) per badge.
   * `open` is what the kitchen works on (active → serving). `offlineReview`
   * (MANAGER+ only; null for anyone else) counts orders under
   * Orders › Offline review with something still open, by the review list's
   * rule: a known offline flag never acknowledged, or raised again after the
   * acknowledgement (a later `sync.command_applied` carrying it), over the
   * same last 30 days. Counts only, no money.
   */
  async getOrderCounts(
    businessId: string,
    opts: { offlineReview: boolean },
  ): Promise<{
    pendingApproval: number;
    open: number;
    offlineReview: number | null;
  }> {
    const offline = opts.offlineReview
      ? Prisma.sql`,
        (
          SELECT COUNT(*)::int FROM orders r
          WHERE r.business_id = ${businessId}
            AND r.deleted_at IS NULL
            AND r.created_at >= now() - interval '30 days'
            AND cardinality(r.offline_flags) > 0
            AND EXISTS (
              SELECT 1 FROM unnest(r.offline_flags) AS f(flag)
              WHERE f.flag = ANY(${[...OFFLINE_FLAGS]}::text[])
                AND (
                  NOT (f.flag = ANY(r.offline_reviewed_flags))
                  OR (
                    r.offline_reviewed_at IS NOT NULL
                    AND EXISTS (
                      SELECT 1 FROM audit_logs a
                      WHERE a.business_id = ${businessId}
                        AND a.resource = 'order'
                        AND a.resource_id = r.id
                        AND a.action = 'sync.command_applied'
                        AND a.created_at > r.offline_reviewed_at
                        AND (a.details -> 'flags') ? f.flag
                    )
                  )
                )
            )
        ) AS offline_review`
      : Prisma.empty;
    const [row] = await this.prisma.$queryRaw<
      Array<{
        pending_approval: number;
        open: number;
        offline_review?: number;
      }>
    >(Prisma.sql`
      SELECT
        COUNT(*) FILTER (WHERE o.status = 'pending_approval')::int AS pending_approval,
        COUNT(*) FILTER (WHERE o.status IN ('active', 'preparing', 'ready', 'serving'))::int AS open
        ${offline}
      FROM orders o
      WHERE o.business_id = ${businessId}
        AND o.deleted_at IS NULL
        AND o.status IN ('pending_approval', 'active', 'preparing', 'ready', 'serving')`);
    return {
      pendingApproval: Number(row?.pending_approval ?? 0),
      open: Number(row?.open ?? 0),
      offlineReview: opts.offlineReview
        ? Number(row?.offline_review ?? 0)
        : null,
    };
  }

  /**
   * BE-ORD-01: count, gross, refunds and net over every order matching the
   * `GET …/orders` filters, in one SQL aggregate (never a page sum).
   *
   * Money counts only for invoiced orders (`completed`, payment status
   * `paid` / `partially_refunded` / `refunded`). Refunds are the credit-note
   * value (`coalesce(credit_note_amount, amount)`) of COMPLETED refunds on
   * the order's live payments, capped per order at its total. This is an
   * order-list filter aggregate (orders dated by creation, refunds netted on
   * their own order), deliberately not period net sales (analytics-brief
   * BE-ANA-01 (c)): that is `salesFigures` in `src/lib/reporting`.
   */
  async getOrdersSummary(businessId: string, filters?: OrderListFilters) {
    const rows = await this.prisma.$queryRaw<
      Array<{
        count: bigint | number;
        revenue_orders: bigint | number;
        gross: Prisma.Decimal | number | string | null;
        refunds: Prisma.Decimal | number | string | null;
      }>
    >(Prisma.sql`
      SELECT
        COUNT(*) AS count,
        COUNT(*) FILTER (WHERE t.invoiced) AS revenue_orders,
        COALESCE(SUM(t.total) FILTER (WHERE t.invoiced), 0) AS gross,
        COALESCE(SUM(LEAST(t.total, t.credited)) FILTER (WHERE t.invoiced), 0) AS refunds
      FROM (
        SELECT
          GREATEST(0, COALESCE((o.pricing->>'total')::numeric, 0)) AS total,
          (o.status = 'completed'
            AND o.payment_status IN (${Prisma.join([...INVOICED_PAYMENT_STATUSES])})) AS invoiced,
          COALESCE(r.credited, 0) AS credited
        FROM orders o
        LEFT JOIN LATERAL (
          SELECT SUM(COALESCE(rf.credit_note_amount, rf.amount)) AS credited
          FROM refunds rf
          JOIN payments p ON p.id = rf.payment_id
          WHERE p.order_id = o.id
            AND p.business_id = o.business_id
            AND p.deleted_at IS NULL
            AND rf.business_id = o.business_id
            AND rf.status = 'completed'
        ) r ON TRUE
        WHERE ${OrderService.orderFiltersSql(businessId, filters)}
      ) t
    `);
    const row = rows[0];
    const gross = roundMoney(Number(row?.gross ?? 0));
    const refunds = roundMoney(Number(row?.refunds ?? 0));
    return {
      summary: {
        count: Number(row?.count ?? 0),
        revenueOrders: Number(row?.revenue_orders ?? 0),
        gross,
        refunds,
        net: roundMoney(gross - refunds),
      },
    };
  }

  /**
   * BE-ORD-04: give every `auditTrail` entry a display name for its actor, so
   * no client renders a raw user id. Users are looked up by the ids found in
   * this (already tenant-scoped) order only.
   */
  private async withAuditActorNames<
    T extends { auditTrail: Prisma.JsonValue[] },
  >(order: T): Promise<T> {
    const entries = (order.auditTrail ?? []) as unknown as Array<
      Record<string, unknown>
    >;
    // The approver of a discount or void (online PIN, remote approval or an
    // offline device PIN) is named too (OFF-07), never shown as a raw id.
    const approverOf = (e: Record<string, unknown> | undefined) => {
      const d = e?.details as Record<string, unknown> | undefined;
      const v = d?.approvedBy ?? d?.discountApprovedBy;
      return typeof v === 'string' ? v : undefined;
    };
    const ids = [
      ...new Set(
        entries
          .flatMap((e) => [e?.performedBy, approverOf(e)])
          .filter(
            (v): v is string =>
              typeof v === 'string' && !(v.toLowerCase() in NON_USER_ACTORS),
          ),
      ),
    ];
    const users = ids.length
      ? await this.prisma.user.findMany({
          where: { id: { in: ids } },
          select: { id: true, name: true },
        })
      : [];
    const names = new Map(users.map((u) => [u.id, u.name]));
    const auditTrail = entries.map((e) => {
      const by = typeof e?.performedBy === 'string' ? e.performedBy : '';
      const fixed = NON_USER_ACTORS[by.toLowerCase()];
      const approver = approverOf(e);
      return {
        ...e,
        ...(approver && {
          details: {
            ...(e.details as Record<string, unknown>),
            approvedByName: names.get(approver) || null,
          },
        }),
        performedByName: fixed ?? (names.get(by) || null),
      };
    });
    return { ...order, auditTrail: auditTrail as unknown as T['auditTrail'] };
  }

  async getOrderById(businessId: string, orderId: string) {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, businessId, deletedAt: null },
      include: {
        table: { select: ORDER_TABLE_SELECT },
        staff: {
          select: { id: true, name: true, email: true },
        },
        payments: true,
      },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    return {
      order: presentOrderContact(await this.withAuditActorNames(order)),
    };
  }

  async getOrderByNumber(businessId: string, orderNumber: string) {
    const order = await this.prisma.order.findFirst({
      where: { orderNumber, businessId, deletedAt: null },
      include: {
        table: { select: ORDER_TABLE_SELECT },
        staff: {
          select: { id: true, name: true, email: true },
        },
        payments: true,
      },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    return {
      order: presentOrderContact(await this.withAuditActorNames(order)),
    };
  }

  /**
   * Open orders, newest first. `pending_approval` orders are included for the
   * POS and the approval prompt, and left out for kitchen screens (BE-ORD-05):
   * when `excludePendingApproval` is set or a `stationId` is given.
   */
  async getActiveOrders(
    businessId: string,
    stationId?: string,
    opts?: { excludePendingApproval?: boolean },
  ) {
    const kitchenView = !!stationId || opts?.excludePendingApproval === true;
    const found = await this.prisma.order.findMany({
      where: {
        businessId,
        status: {
          in: kitchenView
            ? ['active', 'preparing', 'ready', 'serving']
            : ['active', 'preparing', 'ready', 'serving', 'pending_approval'],
        },
        deletedAt: null,
      },
      orderBy: { createdAt: 'desc' },
      omit: ORDER_LIST_OMIT,
    });
    const rows = await this.withListRelations(businessId, found);
    // Contact masked before any branch (compliance PR-2).
    const orders = presentOrdersContact(rows);

    if (stationId) {
      const station = await this.prisma.kitchenStation.findFirst({
        where: { id: stationId, businessId, isActive: true },
      });

      if (!station) {
        return { orders: [] };
      }

      const filteredOrders = orders
        .map((order) => {
          const items = order.items as unknown as OrderItem[];
          // Ready to serve wins over routing: those lines reach no station.
          const stationItems = items.filter(
            (item) =>
              isKitchenLine(item) &&
              item.categoryId &&
              station.categoryIds.includes(item.categoryId) &&
              item.status !== 'ready',
          );
          if (stationItems.length === 0) return null;

          const otherPendingItems = items.filter(
            (item) =>
              isKitchenLine(item) &&
              item.status !== 'served' &&
              (!item.categoryId ||
                !station.categoryIds.includes(item.categoryId)),
          ).length;

          return {
            ...order,
            items: stationItems as unknown as typeof order.items,
            _stationMeta: {
              stationName: station.name,
              stationColor: station.displayColor,
              stationItemCount: stationItems.length,
              otherPendingItems,
            },
          };
        })
        .filter(Boolean);

      return { orders: filteredOrders };
    }

    // The kitchen screen without a station: kitchen lines only, and an order
    // with none (only ready-to-serve lines) isn't the kitchen's at all.
    if (kitchenView) {
      return {
        orders: orders.flatMap((order) => {
          const items = order.items as unknown as OrderItem[];
          if (!items.some((item) => item.readyToServe)) return [order];
          const kitchenItems = items.filter((item) => !item.readyToServe);
          if (!kitchenItems.some(isKitchenLine)) return [];
          return [
            { ...order, items: kitchenItems as unknown as typeof order.items },
          ];
        }),
      };
    }

    return { orders };
  }

  // ---------------------------------------------------------------------
  // Locked order mutations
  // ---------------------------------------------------------------------

  /**
   * Run `fn` on a fresh copy of the order read under its row lock
   * (`SELECT … FOR UPDATE`, the same lock every payment writer takes). All
   * JSON read-modify-write of items/pricing happens inside, so a concurrent
   * payment, KDS status change or second edit can't interleave with it.
   */
  private async withLockedOrder<T>(
    businessId: string,
    orderId: string,
    fn: (
      tx: Prisma.TransactionClient,
      order: Prisma.OrderGetPayload<object>,
    ) => Promise<T>,
    /**
     * OFF-03a: an offline command; its `sync_commands` row is written in this
     * same transaction, after the edit, so it commits or rolls back with it.
     */
    offline?: OfflineContext,
  ): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      const locked = await lockOrderForPayment(tx, orderId, businessId);
      const order = locked
        ? await tx.order.findFirst({
            where: { id: orderId, businessId, deletedAt: null },
          })
        : null;
      if (!order) throw new NotFoundException('Order not found');
      const result = await fn(tx, order);
      if (offline) await offline.commit(tx, { orderId });
      return result;
    });
  }

  /**
   * Edits to an order that is already fully settled (paid, or paid and part-
   * refunded) need a manager: they change what a closed bill says. The edit is
   * then re-derived through recomputeOrderPaymentState — adding items re-opens
   * it as `partial`, removing items flags the excess for refund — and audited.
   */
  /**
   * GST (QA-1 follow-up): an order whose tax invoice is issued (numbered
   * when it was paid in full) never changes: no new lines (a recalled order
   * included), no quantity change, void, removal, discount, coupon, points
   * or merge, since each would rewrite an invoice already given to the
   * guest. More food goes on a new order (its own invoice); money back goes
   * through a refund, which issues a credit note. 409 `ORDER_INVOICE_ISSUED`.
   */
  static assertInvoiceNotIssued(order: {
    invoiceNumber?: string | null;
    invoicedAt?: Date | null;
    pricing?: unknown;
    paymentStatus?: string | null;
  }): void {
    if (
      !invoiceIssued({
        invoiceNumber: order.invoiceNumber,
        invoicedAt: order.invoicedAt,
        total: (order.pricing as { total?: unknown } | null)?.total as number,
        paymentStatus: order.paymentStatus,
      })
    ) {
      return;
    }
    throw new ConflictException({
      code: 'ORDER_INVOICE_ISSUED',
      message:
        'This order’s tax invoice is already issued, so it can’t change. Start a new order for more items; give money back with a refund.',
      details: { invoiceNumber: order.invoiceNumber ?? null },
    });
  }

  private static assertCanEditSettledOrder(
    order: { paymentStatus: string },
    actor?: OrderActor,
  ): boolean {
    const settled = SETTLED_ORDER_PAYMENT_STATUSES.includes(
      order.paymentStatus,
    );
    if (!settled) return false;
    if (getRoleRank(actor?.role ?? '') < getRoleRank(USER_ROLES.MANAGER)) {
      throw new ForbiddenException({
        code: 'PAID_ORDER_EDIT_REQUIRES_MANAGER',
        message:
          'This order is already paid. A manager must make changes to it.',
      });
    }
    return true;
  }

  /**
   * After a re-price (items added/removed, discount, split, merge): a coupon
   * that fell below its minimum, or points that no longer fit the cap, came
   * off the pricing; give their use back now, in the order's transaction
   * (BE-CUS-28, D6). A coupon that stayed has its recorded amount updated.
   */
  private async settleRepricedPromotionsTx(
    tx: Prisma.TransactionClient,
    order: { id: string; businessId: string },
    staffId: string,
    data: {
      pricing: OrderPricing;
      auditTrail: OrderAuditEntry[];
      discountsApplied?: OrderDiscount[];
    },
  ): Promise<void> {
    const before = await tx.order.findFirst({
      where: { id: order.id, businessId: order.businessId },
      select: { pricing: true, discountsApplied: true },
    });
    const prev = (before?.pricing ?? {}) as unknown as OrderPricing;
    const now = new Date().toISOString();
    // The receipt prints `discountsApplied`: its coupon line follows the
    // coupon (dropped with it, or re-amounted on a re-price).
    const lines = (data.discountsApplied ??
      (before?.discountsApplied as unknown as OrderDiscount[] | undefined) ??
      []) as OrderDiscount[];
    if (prev.coupon && !data.pricing.coupon) {
      data.discountsApplied = lines.filter((d) => !d.couponId);
      await releaseCouponsForOrderTx(tx, order.businessId, order.id, 'removed');
      data.auditTrail.push({
        action: 'order.coupon_dropped',
        performedBy: 'system',
        performedAt: now,
        details: {
          code: prev.coupon.code,
          reason: 'COUPON_MIN_ORDER_NOT_MET',
          minOrderValue: prev.coupon.minOrderValue,
          triggeredBy: staffId,
        },
      });
    } else if (
      data.pricing.coupon &&
      Number(prev.discountAmount) !== Number(data.pricing.discountAmount)
    ) {
      await syncCouponRedemptionAmountTx(
        tx,
        order.businessId,
        order.id,
        data.pricing.discountAmount,
      );
      data.discountsApplied = lines.map((d) =>
        d.couponId
          ? {
              ...d,
              value: data.pricing.discountAmount,
              amount: data.pricing.discountAmount,
            }
          : d,
      );
    }
    if (prev.loyaltyRedemption && !data.pricing.loyaltyRedemption) {
      await this.loyaltyService.releaseRedemptionTx(tx, {
        businessId: order.businessId,
        orderId: order.id,
        redemption: prev.loyaltyRedemption,
        reason: 'bill changed, points over the cap',
        userId: staffId === 'system' ? null : staffId,
      });
      data.auditTrail.push({
        action: 'order.points_dropped',
        performedBy: 'system',
        performedAt: now,
        details: {
          points: prev.loyaltyRedemption.points,
          reason: 'LOYALTY_REDEMPTION_CAP',
          triggeredBy: staffId,
        },
      });
    }
  }

  /**
   * Everything a cancelled order gives back, in the cancelling transaction
   * (BE-CUS-20): its coupon use and the points it redeemed. (A cancellable
   * order was never completed, so it has no earn to reverse; a recalled one
   * can't be cancelled.)
   */
  private async releaseOrderPromotionsTx(
    tx: Prisma.TransactionClient,
    businessId: string,
    orderId: string,
    staffId: string | null,
    reason: 'order_cancelled',
  ): Promise<void> {
    const row = await tx.order.findFirst({
      where: { id: orderId, businessId },
      select: {
        pricing: true,
        discountsApplied: true,
        salesStaffId: true,
        items: true,
      },
    });
    // RX-20: a cancelled sale pays its salespeople nothing (their rows go;
    // an open order was never returned, so there are no reversals).
    if (row && OrderService.namesSalesperson(row)) {
      await tx.staffCommission.deleteMany({
        where: {
          businessId,
          orderId,
          orderLineId: { not: null },
          salesReturnId: null,
        },
      });
    }
    const pricing = row?.pricing as unknown as OrderPricing | null;
    if (pricing?.coupon || (row && OrderService.hasCouponLine(row))) {
      await releaseCouponsForOrderTx(tx, businessId, orderId, reason);
    }
    const lr = pricing?.loyaltyRedemption;
    if (lr) {
      await this.loyaltyService.releaseRedemptionTx(tx, {
        businessId,
        orderId,
        redemption: lr,
        reason: 'order cancelled',
        userId:
          staffId && staffId !== 'system' && staffId !== 'customer'
            ? staffId
            : null,
      });
    }
  }

  /** The order carries a coupon line (online orders store no terms). */
  private static hasCouponLine(order: { discountsApplied?: unknown }): boolean {
    const lines = (order.discountsApplied ?? []) as OrderDiscount[];
    return Array.isArray(lines) && lines.some((d) => Boolean(d?.couponId));
  }

  /**
   * Write an order's new items/pricing (plus whatever else `data` carries)
   * together with the balance and payment status re-derived from its payments
   * — one write, under the lock the caller holds. When the new total is below
   * what is held, the excess is flagged (audit trail + audit log + response
   * `refundDue`) rather than clamped away.
   */
  private async writeRepricedOrder(
    tx: Prisma.TransactionClient,
    order: {
      id: string;
      businessId: string;
      orderNumber: string;
      // RX-20: present on the order rows every caller passes.
      salesStaffId?: string | null;
      items?: unknown;
      currency?: string;
      createdAt?: Date;
    },
    staffId: string,
    data: {
      pricing: OrderPricing;
      auditTrail: OrderAuditEntry[];
      items?: OrderItem[];
      discountsApplied?: OrderDiscount[];
      status?: string;
      timestamps?: OrderTimestamps;
    },
    opts: { promotionsSettled?: boolean } = {},
  ) {
    // Coupon and points follow the re-price, in this transaction: what
    // dropped off is given back; a cancelled order gives everything back.
    if (data.status === 'cancelled') {
      await this.releaseOrderPromotionsTx(
        tx,
        order.businessId,
        order.id,
        staffId,
        'order_cancelled',
      );
    } else if (!opts.promotionsSettled) {
      await this.settleRepricedPromotionsTx(tx, order, staffId, data);
    }
    const state = await recomputeOrderPaymentState(
      tx,
      { id: order.id, businessId: order.businessId, pricing: data.pricing },
      (st) => {
        if (st.excess > 0) {
          data.auditTrail.push({
            action: 'order.refund_required',
            performedBy: 'system',
            performedAt: new Date().toISOString(),
            details: {
              refundDue: st.excess,
              total: st.total,
              netPaid: st.netPaid,
              triggeredBy: staffId,
            },
          });
        }
        return {
          pricing: data.pricing as unknown as object,
          auditTrail: data.auditTrail as unknown as object[],
          ...(data.items && { items: data.items as unknown as object[] }),
          ...(data.discountsApplied && {
            discountsApplied: data.discountsApplied as unknown as object[],
          }),
          ...(data.status && { status: data.status }),
          ...(data.timestamps && {
            timestamps: data.timestamps as unknown as object,
          }),
        };
      },
    );

    // RX-20: the salesperson's commission follows the re-priced lines.
    await this.syncSalesCommissionsTx(tx, order, data);

    if (state.excess > 0) {
      this.logger.warn(
        `REFUND DUE: order ${order.orderNumber} total ${state.total} is below the ${state.netPaid} held; ${state.excess} must be refunded`,
      );
      await tx.auditLog.create({
        data: {
          businessId: order.businessId,
          userId: staffId,
          action: 'order.refund_required',
          resource: 'order',
          resourceId: order.id,
          details: {
            orderNumber: order.orderNumber,
            refundDue: state.excess,
            total: state.total,
            netPaid: state.netPaid,
          },
        },
      });
    }

    const updated = await tx.order.findFirst({
      where: { id: order.id, businessId: order.businessId },
      include: ORDER_TABLE_INCLUDE,
    });
    return { order: updated, state };
  }

  /** Move order status forward when item statuses say so (inside the tx). */
  private applyDerivedStatus(
    items: OrderItem[],
    order: {
      status: string;
      timestamps: unknown;
      auditTrail: unknown;
      orderType?: string | null;
    },
    auditTrail: OrderAuditEntry[],
  ): { status: string; timestamps: OrderTimestamps } | null {
    const derivedStatus = this.deriveOrderStatus(
      items,
      order.status,
      order.orderType,
    );
    if (!derivedStatus) return null;
    const timestamps = (order.timestamps ?? {}) as unknown as OrderTimestamps;
    const statusNow = new Date().toISOString();
    if (derivedStatus === 'preparing') timestamps.preparingAt = statusNow;
    else if (derivedStatus === 'ready') timestamps.readyAt = statusNow;
    else if (derivedStatus === 'serving') timestamps.servingAt = statusNow;
    auditTrail.push({
      action: `order.auto_status_${derivedStatus}`,
      performedBy: 'system',
      performedAt: statusNow,
      details: { trigger: 'item_status_change', previousStatus: order.status },
    });
    return { status: derivedStatus, timestamps };
  }

  /**
   * `actor` is the caller's business role. Deciding a `pending_approval`
   * order (→ active / cancelled) needs STAFF or above for a table-QR dine-in
   * order and MANAGER or above for an online one (BE-29, BE-QR-04,
   * `canDecidePendingOrder`): anyone below, ACCOUNTANT, and callers with no
   * role (MCP / assistant tools) get 403 `ORDER_APPROVAL_REQUIRES_MANAGER`.
   * `opts.decision` is set by
   * accept/reject: the order must still be `pending_approval` when its lock
   * is taken, else 409 `ORDER_ALREADY_DECIDED` (a second manager lost).
   */
  async updateOrderStatus(
    businessId: string,
    orderId: string,
    staffId: string,
    dto: UpdateOrderStatusDto,
    actor?: OrderActor,
    opts?: {
      decision?: 'accept' | 'reject';
      customerCancel?: boolean;
      /** BE-OO-06: the unpaid-order sweep; the row must be untouched since. */
      expireUnpaid?: { notTouchedSince: Date };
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
      deliveryMove?: 'picked_up' | 'delivered';
    },
  ) {
    const offline = opts?.offline;
    const settledClose = opts?.settledClose === true;
    const deliveryMove = opts?.deliveryMove ?? null;
    const autoAccept = opts?.autoAccept === true;
    const customerCancel = opts?.customerCancel === true;
    const expireUnpaid = opts?.expireUnpaid ?? null;
    // A cancel nobody on staff made: the customer from the tracker, or the
    // sweep expiring an unpaid gateway order.
    const publicCancel = customerCancel || expireUnpaid !== null;
    // Who the audit row names: neither has a staff user (nor a settle-close).
    const auditUserId =
      publicCancel || settledClose || autoAccept
        ? null
        : deliveryMove
          ? staffId || null
          : staffId;
    const performer = customerCancel
      ? 'customer'
      : expireUnpaid || settledClose || autoAccept || (deliveryMove && !staffId)
        ? 'system'
        : staffId;
    // Validate status transitions with full state machine
    const validTransitions: Record<string, string[]> = {
      pending_approval: ['active', 'cancelled'],
      // `serving` from a kitchen state is "kitchen done" (the KDS Complete,
      // QA P0-1): every live line is served, the bill stays open.
      active: ['preparing', 'serving', 'completed', 'cancelled'],
      // Without a kitchen display nothing marks items ready, so a started
      // order must still be closable once it is paid.
      preparing: ['ready', 'serving', 'completed', 'cancelled'],
      ready: ['serving', 'completed', 'cancelled'],
      serving: ['completed', 'cancelled'],
      completed: [],
      cancelled: [],
      refunded: [],
    };

    // Everything — the transition check included — runs on the row read
    // under its lock, and the write is conditional on the status we checked.
    // Two terminals completing at once: the second waits, sees `completed`
    // and is refused, so inventory is deducted once (ORD-14).
    // BE-OO-29: a staff reject with reason "spam".
    const spamReject = opts?.decision === 'reject' && isSpamReason(dto.reason);
    // ORD-2: the table pack's floor events and booking link, after commit.
    const effects = new AfterCommitEffects();
    const {
      order,
      previousStatus,
      newStatus,
      existing,
      tableFreed,
      freedStatus,
      qrPaused,
      stockStates,
      settleNoop,
    } = await this.withLockedOrder(
      businessId,
      orderId,
      async (tx, existing) => {
        // QA-5: a delivery move acts only on an accepted order still open
        // (picked up: only before kitchen done).
        if (
          deliveryMove &&
          (!(OPEN_ORDER_STATUSES as readonly string[]).includes(
            existing.status,
          ) ||
            (deliveryMove === 'picked_up' && existing.status === 'serving'))
        ) {
          return {
            order: null,
            previousStatus: existing.status,
            newStatus: existing.status,
            existing,
            tableFreed: false,
            freedStatus: null as TableStatus | null,
            qrPaused: false,
            stockStates: [] as CatalogStockStateChange[],
            settleNoop: true,
          };
        }
        // QA P0-1: the settle-close (a payment just paid the order in full)
        // acts only on a kitchen-done order with nothing left to pay.
        if (settledClose) {
          const settleState = deriveOrderPaymentState(
            Number((existing.pricing as { total?: unknown })?.total ?? 0),
            await loadOrderPayments(tx, existing),
          );
          if (
            !closesOnSettle({
              status: existing.status,
              balanceDue: settleState.balanceDue,
              ...(await OrderService.settleCloseFacts(
                tx,
                businessId,
                existing,
              )),
            })
          ) {
            return {
              order: null,
              previousStatus: existing.status,
              newStatus: existing.status,
              existing,
              tableFreed: false,
              freedStatus: null as TableStatus | null,
              qrPaused: false,
              stockStates: [] as CatalogStockStateChange[],
              settleNoop: true,
            };
          }
        }
        if (offline) {
          // ORD-1: a kitchen state on a `direct` order (counter, service) is
          // a no-op, as the device's reducer treats it.
          const noop =
            OrderService.offlineStatusIsNoop(existing.status, dto.status) ||
            (orderFlowOf(existing.orderType) === 'direct' &&
              ['preparing', 'ready', 'serving'].includes(dto.status));
          if (noop) {
            offline.noop = true;
            return {
              order: await tx.order.findFirst({
                where: { id: orderId, businessId },
                include: ORDER_TABLE_INCLUDE,
              }),
              previousStatus: existing.status,
              newStatus: existing.status,
              existing,
              tableFreed: false,
              freedStatus: null as TableStatus | null,
              qrPaused: false,
              stockStates: [] as CatalogStockStateChange[],
              settleNoop: false,
            };
          }
          if (
            dto.status === 'cancelled' &&
            !offline.online &&
            getRoleRank(offline.actor.role) < getRoleRank(USER_ROLES.MANAGER) &&
            !offline.approver &&
            (existing.paymentStatus !== 'pending' ||
              (existing.items as unknown as OrderItem[]).some((i) =>
                OrderService.lineSentToKitchen(existing, i),
              ))
          ) {
            // OFF-07 (§9): the approver was in the grant but no longer a
            // manager at capture (an honest device that had not heard;
            // flagged `offline_approval_refused`). The till already cancelled
            // it and told the kitchen, so the cancel stands; the usual rules
            // below (a refund first when money is held) still apply. Any
            // other refused approval stays refused.
            if (offline.approval && offline.approvalStale) {
              offline.notes.cancelApprovalRefused = true;
            } else {
              throw new ForbiddenException({
                code: 'OFFLINE_ACTION_NOT_ALLOWED',
                message:
                  'This order went to the kitchen or has a payment. Cancelling it offline needs a manager.',
              });
            }
          } else if (
            dto.status === 'cancelled' &&
            !offline.online &&
            offline.approver
          ) {
            offline.notes.cancelApprovedBy = offline.approver.userId;
          }
        }
        if (opts?.decision && existing.status !== 'pending_approval') {
          throw new ConflictException({
            code: 'ORDER_ALREADY_DECIDED',
            message:
              existing.status === 'cancelled'
                ? 'This order was already rejected.'
                : 'This order was already accepted.',
            details: { status: existing.status },
          });
        }
        // The customer cancels their own order (Q3, CUS-13c): only while the
        // restaurant hasn't decided it and nothing is paid or reported. The
        // tracker's check is advisory; this one, under the lock, is the rule,
        // so a restaurant accepting at the same moment wins or loses cleanly.
        if (publicCancel) {
          const reported = await tx.payment.findFirst({
            where: {
              businessId,
              orderId,
              idempotencyKey: selfReportIdempotencyKey(orderId),
              status: 'pending',
              deletedAt: null,
            },
            select: { id: true },
          });
          if (
            dto.status !== 'cancelled' ||
            existing.status !== 'pending_approval' ||
            existing.paymentStatus !== 'pending' ||
            reported ||
            (existing.timestamps as { rejectingAt?: unknown } | null)
              ?.rejectingAt ||
            // A Stripe or Dodo payment the customer started may still
            // capture; cancelling under it would charge a cancelled order.
            gatewayPaymentInFlight(existing.timestamps) ||
            // The sweep: anything that touched the order since the cutoff
            // (a payment starting, a staff edit) or any gateway attempt
            // still open keeps it alive.
            (expireUnpaid &&
              (existing.updatedAt.getTime() >=
                expireUnpaid.notTouchedSince.getTime() ||
                (await tx.pendingGatewayAttempt.findFirst({
                  where: { businessId, orderId },
                  select: { id: true },
                }))))
          ) {
            throw new ConflictException({
              code: 'ORDER_NOT_CANCELLABLE',
              message:
                existing.status === 'cancelled'
                  ? 'This order is already cancelled.'
                  : 'This order can no longer be cancelled. Contact the restaurant to change it.',
              details: {
                status: existing.status,
                paymentStatus: existing.paymentStatus,
              },
            });
          }
        }
        if (existing.status === dto.status) {
          throw new ConflictException(`Order is already ${dto.status}`);
        }
        // BE-44: a manager is rejecting this order and its money is on the
        // way back through the gateway; it can't be accepted meanwhile.
        if (
          existing.status === 'pending_approval' &&
          dto.status === 'active' &&
          (existing.timestamps as { rejectingAt?: unknown } | null)?.rejectingAt
        ) {
          throw new ConflictException({
            code: 'ORDER_ALREADY_DECIDED',
            message:
              'This order is being rejected and its payment refunded. It can no longer be accepted.',
            details: { status: existing.status, rejecting: true },
          });
        }
        // BE-29 / BE-QR-04: a table-QR dine-in order is decided by STAFF and
        // above, an online order by MANAGER and above; never ACCOUNTANT.
        // Payment never gates an accept (qr-ordering-simple-brief, BE-QR-01).
        if (
          autoAccept &&
          (existing.status !== 'pending_approval' ||
            existing.orderSource !== 'customer_qr' ||
            dto.status !== 'active')
        ) {
          throw new ConflictException({
            code: 'ORDER_ALREADY_DECIDED',
            message: 'This order was already decided.',
            details: { status: existing.status },
          });
        }
        // QA-3 follow-up: the "staff already accepted this party" check the
        // QR place ran before the order existed is repeated here, under the
        // order lock and a lock on the table, so a bill closing in between
        // can't let a new party's first order skip the queue. When it no
        // longer holds the order waits for staff (the caller catches this).
        if (
          autoAccept &&
          (!existing.tableId ||
            !(await tableHasAcceptedPartyLocked(
              tx,
              businessId,
              existing.tableId,
            )))
        ) {
          throw new ConflictException({
            code: 'ORDER_ALREADY_DECIDED',
            message:
              'The table’s party changed before this order could be accepted; it waits for staff.',
            details: { status: existing.status, autoAccept: false },
          });
        }
        if (
          existing.status === 'pending_approval' &&
          !publicCancel &&
          !autoAccept &&
          !canDecidePendingOrder(actor?.role, existing)
        ) {
          throw approvalRequiresManager();
        }
        // ORD-1: a `direct`-flow type (counter, service) has its own table
        // (active → completed); every other type keeps `validTransitions`.
        const allowed: readonly string[] | undefined =
          orderFlowOf(existing.orderType) === 'direct'
            ? DIRECT_ORDER_TRANSITIONS[existing.status as OrderStatus]
            : validTransitions[existing.status];
        if (allowed && !allowed.includes(dto.status)) {
          throw new BadRequestException(
            `Cannot transition order from '${existing.status}' to '${dto.status}'`,
          );
        }

        // A settled order can't be cancelled with the money still held: the
        // refund has to be processed first (it goes back through the gateway
        // for online payments), then the order can be cancelled (ORD-16).
        // A recalled order was already completed (stock used, loyalty earned):
        // it goes back out by completing it again, never by a cancel.
        if (
          dto.status === 'cancelled' &&
          (existing.timestamps as { recalledAt?: unknown } | null)?.recalledAt
        ) {
          throw new ConflictException({
            code: 'ORDER_RECALL_NOT_ALLOWED',
            message:
              'This order was recalled after it was completed. Complete it again instead of cancelling it.',
            details: { status: existing.status },
          });
        }

        // QA P1-7: cancelling an order the kitchen has or that has a payment
        // needs MANAGER+ or their approval, online as offline (OFF-07). Not
        // a decision on a waiting order (accept/reject has its own rule), a
        // customer's own cancel, a sweep, or an offline replay.
        let cancelApprovedBy: string | null = null;
        if (
          dto.status === 'cancelled' &&
          (!offline || offline.online) &&
          !publicCancel &&
          !opts?.decision &&
          existing.status !== 'pending_approval'
        ) {
          // Captured online and sent through sync: the online rule, with a
          // manager's device-PIN approval standing in for the token.
          cancelApprovedBy = offline?.approver
            ? offline.approver.userId
            : await this.requireOrderActionApproval(tx, {
                businessId,
                orderId,
                staffId,
                actor,
                action: 'cancel',
                sentToKitchen: (existing.items as unknown as OrderItem[]).some(
                  (i) =>
                    i.status !== 'cancelled' &&
                    OrderService.lineSentToKitchen(existing, i),
                ),
                paid: existing.paymentStatus !== 'pending',
                token: offline ? undefined : dto.managerApprovalToken,
              });
        }
        if (dto.status === 'cancelled') {
          const state = deriveOrderPaymentState(
            Number((existing.pricing as { total?: unknown })?.total ?? 0),
            await loadOrderPayments(tx, existing),
          );
          if (state.netPaid > MONEY_EPSILON) {
            throw new BadRequestException({
              code: 'REFUND_REQUIRED',
              message: `This order has ${state.netPaid} paid on it. Refund the payment(s) before cancelling it.`,
            });
          }
          // A card/online charge that may have taken money: a manager checks
          // and clears it (audited) first (BE-POS-06).
          await assertNoArmedGatewayAttempt(tx, businessId, orderId);
        }

        // QA P0-1: kitchen done is not closed. `target` is the status this
        // request really writes: a close with money due and no manager
        // closing it unpaid means "the food is out" (`serving`, the bill
        // stays open and payable, the table held); kitchen done on a settled
        // order closes it.
        let target: string = dto.status;
        let closeUnpaidDue: number | null = null;
        // The request was "the kitchen is done": every live line goes out.
        let kitchenDone = dto.status === 'serving';
        if (dto.status === 'completed' || dto.status === 'serving') {
          const payState = deriveOrderPaymentState(
            Number((existing.pricing as { total?: unknown })?.total ?? 0),
            await loadOrderPayments(tx, existing),
          );
          if (dto.status === 'serving') {
            // Kitchen done on a settled order closes it, except a prepaid
            // dine-in order at a table: the party has just been served and
            // keeps its table until staff close it or end the session.
            if (
              closesOnSettle({
                status: 'serving',
                balanceDue: payState.balanceDue,
                orderType: existing.orderType,
                tableId: existing.tableId,
                paidAfterKitchenDone: false,
                // QA-5: a prepaid delivery stays open until it is delivered.
                ...(existing.orderType === 'delivery' && {
                  deliveryUnderWay: await OrderService.deliveryUnderWay(
                    tx,
                    businessId,
                    orderId,
                  ),
                }),
              })
            ) {
              target = 'completed';
            }
          } else {
            const outcome = closeOutcome({
              status: existing.status,
              balanceDue: payState.balanceDue,
              closeUnpaid: dto.closeUnpaid === true && !settledClose,
              orderType: existing.orderType,
            });
            if (outcome === 'close' && hasBalanceDue(payState.balanceDue)) {
              // Closing unpaid on purpose: MANAGER+. Offline, only the
              // manager's own capture (a device-PIN approval carries caps
              // sized for discounts and voids, not for writing off a bill).
              const manager = offline
                ? getRoleRank(offline.actor.role) >=
                  getRoleRank(USER_ROLES.MANAGER)
                : getRoleRank(actor?.role ?? '') >=
                  getRoleRank(USER_ROLES.MANAGER);
              if (!manager) {
                throw new ForbiddenException({
                  code: 'ORDER_CLOSE_UNPAID_REQUIRES_MANAGER',
                  message:
                    'This order still has money to pay. Take the payment, or ask a manager to close it unpaid.',
                });
              }
              closeUnpaidDue = payState.balanceDue;
            } else if (outcome === 'kitchen_done') {
              target = 'serving';
              kitchenDone = true;
            } else if (outcome === 'unpaid') {
              // QA-5: delivered on a kitchen-done order with money due: it
              // stays open on the till and closes on its payment.
              if (deliveryMove) {
                return {
                  order: null,
                  previousStatus: existing.status,
                  newStatus: existing.status,
                  existing,
                  tableFreed: false,
                  freedStatus: null as TableStatus | null,
                  qrPaused: false,
                  stockStates: [] as CatalogStockStateChange[],
                  settleNoop: true,
                };
              }
              if (offline) {
                // A device's close of a bill the server still has money on
                // (re-priced since): the order stays open, nothing to undo.
                offline.noop = true;
                return {
                  order: await tx.order.findFirst({
                    where: { id: orderId, businessId },
                    include: ORDER_TABLE_INCLUDE,
                  }),
                  previousStatus: existing.status,
                  newStatus: existing.status,
                  existing,
                  tableFreed: false,
                  freedStatus: null as TableStatus | null,
                  qrPaused: false,
                  stockStates: [] as CatalogStockStateChange[],
                  settleNoop: false,
                };
              }
              throw new ConflictException({
                code: 'ORDER_UNPAID',
                message:
                  'This order still has money to pay. Take the payment first; a manager can close it unpaid.',
              });
            }
          }
        }

        const now = new Date().toISOString();
        const timestamps = existing.timestamps as unknown as OrderTimestamps;
        const auditTrail = existing.auditTrail as unknown as OrderAuditEntry[];

        if (dto.status === 'active' && existing.status === 'pending_approval') {
          timestamps.confirmedAt = now;
        } else if (dto.status === 'preparing') {
          timestamps.preparingAt = now;
        } else if (dto.status === 'ready') {
          timestamps.readyAt = now;
        } else if (target === 'serving' || target === 'completed') {
          // Kitchen done is stamped on its own, closed or not.
          if (kitchenDone) timestamps.servingAt = now;
          if (target === 'completed') timestamps.completedAt = now;
        } else if (dto.status === 'cancelled') {
          timestamps.cancelledAt = now;
          // A staff reject (BE-OO-28 `repeatRejectedDevice`, BE-OO-29 spam).
          if (opts?.decision === 'reject') {
            const marks = timestamps as OrderTimestamps & {
              rejectedAt?: string;
              rejectedAsSpam?: boolean;
            };
            marks.rejectedAt = now;
            if (spamReject) marks.rejectedAsSpam = true;
          }
          if (publicCancel) {
            const marks = timestamps as OrderTimestamps & {
              cancelledBy?: string;
              expiredAt?: string;
            };
            marks.cancelledBy = customerCancel ? 'customer' : 'system';
            if (expireUnpaid) marks.expiredAt = now;
          }
        }

        auditTrail.push({
          action: `order.status_${target}`,
          performedBy: performer,
          performedAt: now,
          details: {
            reason: dto.reason,
            previousStatus: existing.status,
            // QA P0-1: why this status, when it isn't what was asked for.
            ...(target !== dto.status && { requested: dto.status }),
            ...(closeUnpaidDue !== null && {
              closedUnpaid: true,
              balanceDue: closeUnpaidDue,
            }),
            ...(settledClose && { trigger: 'settled' }),
            ...(deliveryMove && { trigger: `delivery_${deliveryMove}` }),
            // OFF-07: a manager's device-PIN approval the server accepted.
            ...(dto.status === 'cancelled' &&
              offline?.notes.cancelApprovedBy !== undefined && {
                approvedBy: offline.notes.cancelApprovedBy,
                approval: 'offline_device_pin',
              }),
            // QA P1-7: a manager's till-PIN approval, used above.
            ...(cancelApprovedBy && {
              approvedBy: cancelApprovedBy,
              approval: 'manager_pin',
            }),
          },
        });

        // Lines follow the move. Kitchen done serves every live line (the
        // kitchen says it is all out); a close serves only what was ready,
        // never a line the kitchen didn't make (QA P2-4).
        const items = existing.items as unknown as OrderItem[];
        if (kitchenDone) {
          for (const item of items) {
            if (item.status !== 'cancelled') item.status = 'served';
          }
        } else if (target === 'completed') {
          for (const item of items) {
            if (item.status === 'ready') item.status = 'served';
          }
        } else if (dto.status === 'cancelled') {
          for (const item of items) {
            if (item.status !== 'cancelled' && item.status !== 'served') {
              // The kitchen had started it: what it used is waste (D3).
              if (OrderService.kitchenStarted(item)) {
                item.cancelledAfterPrep = true;
              }
              item.status = 'cancelled';
            }
          }
        }

        // Accepting a QR / online order releases its ready-to-serve lines:
        // they waited with the order and are `ready` now (never before staff
        // approve). An order of only those is `ready` straight away.
        let writtenStatus: string = target;
        if (dto.status === 'active' && existing.status === 'pending_approval') {
          for (const item of items) {
            if (item.readyToServe && item.status === 'pending') {
              item.status = 'ready';
            }
          }
          if (
            this.deriveOrderStatus(items, 'active', existing.orderType) ===
            'ready'
          ) {
            writtenStatus = 'ready';
            timestamps.readyAt = now;
            auditTrail.push({
              action: 'order.auto_status_ready',
              performedBy: 'system',
              performedAt: now,
              details: {
                trigger: 'ready_to_serve',
                previousStatus: 'active',
              },
            });
          }
        }

        const written = await tx.order.updateMany({
          where: {
            id: orderId,
            businessId,
            status: existing.status,
          },
          data: {
            status: writtenStatus,
            items: items as unknown as object[],
            timestamps: timestamps as unknown as object,
            auditTrail: auditTrail as unknown as object[],
            ...(target === 'completed' && {
              actualCompletionTime: new Date(),
            }),
            // PUSH-05: the acceptor gets "Order ready" (E3) for a QR order.
            // Keyed on the transition, so accept, PATCH …/status and the MCP
            // tool all record it; a public cancel has no staff actor.
            ...(existing.status === 'pending_approval' &&
              dto.status === 'active' &&
              auditUserId && { acceptedById: auditUserId }),
            // QA P2-12: the ETA staff gave on accept, for the tracker.
            ...(existing.status === 'pending_approval' &&
              dto.status === 'active' &&
              opts?.estimatedMinutes && {
                estimatedCompletionTime: new Date(
                  Date.now() + opts.estimatedMinutes * 60_000,
                ),
              }),
          },
        });
        if (written.count !== 1) {
          throw new ConflictException(
            'This order was changed by someone else. Refresh and try again.',
          );
        }
        // Accepting a dine-in QR order seats its table, in this transaction
        // (BE-OO-25): the table pack's `onAccept` (ORD-2).
        if (existing.status === 'pending_approval' && dto.status === 'active') {
          await this.lifecycle.onAccept(tx, {
            businessId,
            order: {
              id: orderId,
              orderNumber: existing.orderNumber,
              orderType: existing.orderType,
              tableId: existing.tableId,
            },
            staffId: auditUserId,
            staffName: actor?.name ?? null,
            afterCommit: effects.add,
          });
        }
        // The rollup (BE-ANA-10): a cancel moves the day's order counts (and
        // an invoiced order's item lines). Savepointed: never blocks.
        if (dto.status === 'cancelled') {
          await markOrderSalesDays(tx, businessId, [orderId]);
        }

        // Loyalty and coupons, in this transaction (BE-CUS-19/20): a cancel
        // gives back the coupon use and redeemed points; a completion earns
        // (in a savepoint, so a failed earn never blocks completing).
        if (dto.status === 'cancelled') {
          await this.releaseOrderPromotionsTx(
            tx,
            businessId,
            orderId,
            auditUserId,
            'order_cancelled',
          );
        } else if (target === 'completed' && existing.customerId) {
          await this.loyaltyService.earnOnCompletionTx(tx, businessId, {
            id: orderId,
            customerId: existing.customerId,
            status: 'completed',
            pricing: existing.pricing,
            orderNumber: existing.orderNumber,
          });
        }

        await tx.auditLog.create({
          data: {
            businessId,
            userId: auditUserId,
            action: `order.${target}`,
            resource: 'order',
            resourceId: orderId,
            details: {
              orderNumber: existing.orderNumber,
              reason: dto.reason,
              ...(target !== dto.status && { requested: dto.status }),
              ...(closeUnpaidDue !== null && {
                closedUnpaid: true,
                balanceDue: closeUnpaidDue,
              }),
              ...(settledClose && { trigger: 'settled' }),
            } as object,
          },
        });

        // A recalled order (BE-ORD-08) deducted its stock on its first
        // completion. Its recall re-seated the table when it was free (QA
        // P1-5, `recallTable: 'reseated'`), so closing it again frees it
        // again; a recall that found the table taken (or one from before
        // that rule) leaves the table to whoever is there.
        const recallMarks = existing.timestamps as {
          recalledAt?: unknown;
          recallTable?: unknown;
        } | null;
        const recalledBefore =
          Boolean(recallMarks?.recalledAt) &&
          recallMarks?.recallTable !== 'reseated';

        // Free the table — only within this tenant (ORD-11). Not again for a
        // recalled order: another party may be seated there by now. Not
        // while another order on the table is still open either (a second
        // round): the table is that order's too. A cancelled QR order
        // doesn't free a table the host seated (a reject, a spam reject, an
        // expiry, the customer's own cancel): the party is still there
        // (BE-OO-25). One whose accept seated the table (its session is
        // marked `qrSeated` and names it) frees it like any other order.
        // ORD-2: the table pack's `onSettle` frees it (one release rule for
        // every path, QA P1-1; kitchen done, `serving`, never frees it).
        let tableFreed = false;
        let freedStatus: TableStatus | null = null;
        if (target === 'completed' || target === 'cancelled') {
          const settle: OrderSettleContext = {
            businessId,
            order: {
              id: orderId,
              orderSource: existing.orderSource,
              tableId: existing.tableId,
            },
            status: target,
            trigger: 'status',
            recalledBefore,
            afterCommit: effects.add,
          };
          await this.lifecycle.onSettle(tx, settle);
          if (settle.table?.released) {
            tableFreed = true;
            freedStatus = settle.table.status;
          }
        }

        // A cancelled order has nothing left to charge: its gateway guard
        // goes (BE-POS-06). Money a gateway still settles later is flagged
        // for refund by the settlement (order_cancelled).
        if (dto.status === 'cancelled') {
          await clearGatewayAttempts(tx, businessId, orderId);
        }

        // BE-OO-29: reject as spam blocks the device and phone (hashed) and
        // may pause QR ordering on the table, in this transaction.
        let qrPaused = false;
        if (spamReject && existing.orderSource === 'customer_qr') {
          // Sealed at rest (compliance PR-2): the spam block hashes it.
          const info = openContact(existing.customerInfo) as {
            phone?: unknown;
          };
          const qrTableId = existing.tableId;
          qrPaused = (
            await recordQrSpamReject(tx, {
              businessId,
              orderId,
              tableId: qrTableId,
              deviceHash: existing.qrDeviceHash ?? null,
              phone: typeof info.phone === 'string' ? info.phone : null,
              staffId: auditUserId,
            })
          ).paused;
          if (qrPaused) {
            await tx.auditLog.create({
              data: {
                businessId,
                userId: auditUserId,
                action: 'table.qr_paused',
                resource: 'table',
                resourceId: qrTableId,
                details: {
                  reason: 'spam_rejects',
                  orderNumber: existing.orderNumber,
                } as object,
              },
            });
          }
        }

        // Stock follows the lines, not completion (BE-INV-07, D2): an accept
        // takes the recipes, a cancel returns (or wastes) them, completing
        // or recalling changes nothing. Idempotent under this lock.
        const stockStates = await this.reconcileStock(
          tx,
          businessId,
          orderId,
          auditUserId,
        );

        const updated = await tx.order.findFirst({
          where: { id: orderId, businessId },
          include: ORDER_TABLE_INCLUDE,
        });
        return {
          order: updated,
          previousStatus: existing.status,
          newStatus: writtenStatus,
          existing,
          tableFreed,
          freedStatus,
          qrPaused,
          stockStates,
          settleNoop: false,
        };
      },
      offline,
    );

    // OFF-03a: a replayed status the server was already at: nothing moved.
    if (offline?.noop) {
      return { message: `Order ${newStatus}`, order };
    }
    // QA P0-1: a settle-close on an order that isn't kitchen done (or not
    // settled after all): nothing moved.
    if (settleNoop) {
      return { message: `Order ${newStatus}`, order };
    }

    emitCatalogStockState(this.eventEmitter, businessId, stockStates);

    // Emit events — listeners handle WebSocket, loyalty, coupons and
    // notifications asynchronously. Loyalty is awarded by the order.completed
    // job alone (idempotent on earn:<orderId>); there is no inline award.
    this.eventEmitter.emit(
      'order.status_changed',
      new OrderStatusChangedEvent(
        businessId,
        orderId,
        previousStatus,
        newStatus,
        order,
      ),
    );

    if (newStatus === 'completed') {
      this.eventEmitter.emit(
        'order.completed',
        new OrderCompletedEvent(
          businessId,
          orderId,
          existing.orderNumber,
          existing.customerId,
          Number((existing.pricing as any)?.total || 0),
        ),
      );
    }

    // ORD-2: the floor events the table pack queued (a freed table, a table
    // an accept seated) and a seated booking's link, best effort.
    await effects.run();
    if (qrPaused && existing.tableId) {
      emitTableUpdated(
        this.eventEmitter,
        businessId,
        existing.tableId,
        order?.table?.status ?? (tableFreed ? 'available' : 'occupied'),
        'qr',
      );
    }

    return {
      message: `Order ${dto.status}`,
      order,
      ...(qrPaused && { tableQrPaused: true }),
    };
  }

  /** QA-5: the order's delivery holds it open (`deliveryHoldsOrder`). */
  static async deliveryUnderWay(
    db: Pick<Prisma.TransactionClient, 'delivery'>,
    businessId: string,
    orderId: string,
  ): Promise<boolean> {
    const delivery = await db.delivery.findFirst({
      where: { orderId, businessId },
      select: { status: true, resolution: true },
    });
    return deliveryHoldsOrder(delivery?.status, delivery?.resolution);
  }

  /**
   * What `closesOnSettle` needs beyond status and balance (QA-1 follow-up):
   * the order's type and table, when the kitchen was done and when it became
   * fully paid (the time of supply when earlier, else the invoice date), and
   * whether its party has left the table (the session ended, or a new party
   * started one). Only a dine-in order at a table reads the table.
   */
  static async settleCloseFacts(
    db: Pick<Prisma.TransactionClient, 'table' | 'delivery'>,
    businessId: string,
    order: {
      id: string;
      orderType: string | null;
      tableId: string | null;
      timestamps: unknown;
      invoicedAt: Date | null;
      suppliedAt: Date | null;
      createdAt: Date;
    },
  ): Promise<SettleCloseFacts> {
    const facts: SettleCloseFacts = {
      orderType: order.orderType,
      tableId: order.tableId,
      kitchenDoneAt:
        ((order.timestamps ?? {}) as OrderTimestamps).servingAt ?? null,
      settledAt: order.suppliedAt ?? order.invoicedAt ?? null,
    };
    // QA-5: a delivery the rider has (or a failure staff haven't decided)
    // keeps a settled order open; delivered closes it.
    if (order.orderType === 'delivery') {
      return {
        ...facts,
        deliveryUnderWay: await OrderService.deliveryUnderWay(
          db,
          businessId,
          order.id,
        ),
      };
    }
    if (order.orderType !== 'dine_in' || !order.tableId) return facts;
    const table = await db.table.findFirst({
      where: { id: order.tableId, businessId },
      select: { currentSession: true },
    });
    const session = (table?.currentSession ?? null) as {
      startedAt?: unknown;
      orderId?: unknown;
    } | null;
    if (!session) return { ...facts, partyLeft: true };
    const started =
      typeof session.startedAt === 'string'
        ? new Date(session.startedAt).getTime()
        : NaN;
    // A session we can't date: assume the party is still there.
    if (!Number.isFinite(started)) return facts;
    const created =
      order.createdAt instanceof Date ? order.createdAt.getTime() : NaN;
    const ours =
      session.orderId === order.id ||
      !Number.isFinite(created) ||
      created >= started;
    return ours ? facts : { ...facts, partyLeft: true };
  }

  /**
   * Staff ended a table's session (the party left): its settled kitchen-done
   * orders that stayed open because they were prepaid close now, through the
   * same locked, idempotent settle-close. Best effort; the settled-order
   * sweep catches anything this misses.
   */
  @OnEvent(TABLE_UPDATED_EVENT, { async: true })
  async closeSettledAfterSessionEnd(event: TableUpdatedEvent): Promise<void> {
    if (event.reason !== 'session_ended') return;
    try {
      const rows = await this.prisma.order.findMany({
        where: {
          businessId: event.businessId,
          tableId: event.tableId,
          status: 'serving',
          balanceDue: { lte: 0 },
          deletedAt: null,
        },
        select: { id: true },
        take: 50,
      });
      for (const row of rows) {
        await this.closeWhenSettled({
          businessId: event.businessId,
          orderId: row.id,
          cause: 'settlement',
        });
      }
    } catch (err) {
      this.logger.warn(
        `Orders on table ${event.tableId} not closed after its session ended: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * QA P0-1: a payment, settlement or confirmed self-report committed. A
   * kitchen-done order (`serving`) that is now paid in full closes, and its
   * table frees when no other open order holds it. Every money writer emits
   * this after its commit (BE-ORD-03), so one listener covers the till, the
   * gateways, the guest's UPI report a cashier confirms and offline sync.
   * The close runs under the order's lock and re-checks both conditions, so
   * a round added meanwhile (back to the kitchen) or a refund wins. Best
   * effort: a failure leaves a paid kitchen-done order open, which staff
   * can still close by hand; it never fails the payment.
   */
  @OnEvent(ORDER_MONEY_CHANGED_EVENT, { async: true })
  async closeWhenSettled(event: OrderMoneyChangedEvent): Promise<void> {
    try {
      let orderId = event.orderId;
      if (!orderId && event.paymentId) {
        const payment = await this.prisma.payment.findFirst({
          where: { id: event.paymentId, businessId: event.businessId },
          select: { orderId: true },
        });
        orderId = payment?.orderId ?? null;
      }
      if (!orderId) return;
      // A cheap look first: most money changes are on orders still cooking.
      const order = await this.prisma.order.findFirst({
        where: {
          id: orderId,
          businessId: event.businessId,
          deletedAt: null,
        },
        select: {
          id: true,
          status: true,
          balanceDue: true,
          orderType: true,
          tableId: true,
          timestamps: true,
          invoicedAt: true,
          suppliedAt: true,
          createdAt: true,
        },
      });
      if (
        !order ||
        !closesOnSettle({
          status: order.status,
          balanceDue: Number(order.balanceDue),
          ...(await OrderService.settleCloseFacts(
            this.prisma,
            event.businessId,
            order,
          )),
        })
      ) {
        return;
      }
      await this.updateOrderStatus(
        event.businessId,
        orderId,
        '',
        { status: 'completed' },
        undefined,
        { settledClose: true },
      );
    } catch (err) {
      this.logger.warn(
        `Settled order ${event.orderId ?? event.paymentId} not closed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async addItemsToOrder(
    businessId: string,
    orderId: string,
    staffId: string,
    dto: AddItemsToOrderDto,
    actor?: OrderActor,
    /** OFF-03a: a round replayed from a device (see `CreateOrderOptions.offline`). */
    offline?: OfflineContext,
  ) {
    // Idempotent retry: answered before anything else (menu prices, stock,
    // whether the order still takes items), so a round that already went in
    // is replayed even if the order moved on since. A device's round is
    // deduplicated by its command id instead (`sync_commands`).
    const idempotencyKey = offline ? undefined : dto.idempotencyKey;
    const fingerprint = idempotencyKey
      ? requestFingerprint({ orderId, items: dto.items })
      : null;
    if (idempotencyKey) {
      const replay = await this.replayRound(
        businessId,
        orderId,
        idempotencyKey,
        fingerprint!,
      );
      if (replay) return replay;
    }

    // Price the new lines from the menu, exactly as createOrder does
    // (offline: the verified price book revision, else today's menu).
    const lenient = !!offline && !offline.online;
    // RX-20: no line discount or seller on a round (400 online, dropped
    // from a synced one).
    dto = {
      ...dto,
      items: OrderService.roundItemsWithoutSaleFields(dto.items, lenient),
    };
    const { menu, lines: priced } = lenient
      ? await this.priceLinesSync(businessId, dto.items, offline)
      : await this.priceLines(businessId, dto.items);
    const overridden = await this.checkTillStock(
      businessId,
      priced,
      lenient
        ? dto.items.map((i) => ({ ...i, stockOverride: true }))
        : dto.items,
      menu.items,
    );
    if (lenient && overridden.size > 0) offline.flags.add('oversold');
    const atCapture = await this.taxAtCapture(businessId, offline);

    const result = await this.withLockedOrder(
      businessId,
      orderId,
      async (tx, existing) => {
        assertAppOrderEditable(existing);
        OrderService.assertInvoiceNotIssued(existing);
        // Open while `active`, and on an order the kitchen has nothing on
        // (only ready-to-serve lines: the water went first, food follows).
        if (
          !canAddItems({
            status: existing.status,
            items: existing.items as unknown as OrderItem[],
          })
        ) {
          throw new BadRequestException('Cannot modify a non-active order');
        }
        const afterPayment = OrderService.assertCanEditSettledOrder(
          existing,
          actor,
        );

        const now = new Date().toISOString();
        const existingItems = existing.items as unknown as OrderItem[];
        const auditTrail = existing.auditTrail as unknown as OrderAuditEntry[];

        // OFF-03a: the device's line ids; one already on the order is a
        // conflict (never two lines with one id).
        if (
          offline?.fields.lineIds?.some((id) =>
            existingItems.some((i) => i.id === id),
          )
        ) {
          throw OrderService.offlineIdConflict();
        }
        const newItems: OrderItem[] = priced.map((line, lineIndex) => {
          const readyToServe = OrderService.readyToServeOf(
            menu,
            line.menuItem,
            existing.orderType,
          );
          return {
            id: offline?.fields.lineIds?.[lineIndex] ?? uuidv4(),
            menuItemId: line.menuItem.id,
            name: line.name,
            ...lineTranslations(line.menuItem),
            quantity: line.quantity,
            basePrice: line.basePrice,
            totalPrice: line.totalPrice,
            ...(line.variant && {
              variantId: line.variant.id,
              variant: line.variant,
            }),
            ...(line.modifiers && { modifiers: line.modifiers }),
            status: readyToServe ? ('ready' as const) : ('pending' as const),
            ...(readyToServe && { readyToServe: true }),
            categoryId: line.menuItem.categoryId,
            ...(overridden.has(lineIndex) && { stockOverride: true }),
            ...OrderService.underChargedStamp(offline, lineIndex, line),
          };
        });
        // New lines are rated under the order's own tax context (legacy
        // orders re-price at their blended rate regardless).
        const existingPricing = existing.pricing as unknown as OrderPricing;
        if (existingPricing.taxContext) {
          const tax = await this.resolveTax(
            businessId,
            existing.customerId,
            OrderService.pricingSettings(
              atCapture
                ? {
                    taxRate: atCapture.taxRate,
                    serviceCharge: atCapture.serviceCharge,
                  }
                : (
                    await tx.business.findUnique({
                      where: { id: businessId },
                      select: { settings: true },
                    })
                  )?.settings,
            ).taxRate,
            menu.items,
            existingPricing.taxContext.orderTaxRegime === 'ecom_9_5'
              ? 'ecom_9_5'
              : 'regular',
            atCapture,
          );
          for (const item of newItems) {
            const info =
              existingPricing.taxContext.mode === tax.context.mode
                ? tax.rateFor(item.menuItemId)
                : { taxRate: Number(existingPricing.taxRate) || 0 };
            item.taxRate = info.taxRate;
            if ('taxCode' in info && info.taxCode) item.taxCode = info.taxCode;
            // TAX-2: under the order's own (stamped) context, never today's
            // setting: an item costs the same on the whole bill.
            const inclusive = linePriceInclusion(
              existingPricing.taxContext,
              item.menuItemId,
              tax.priceInclusion,
            );
            if (inclusive !== undefined) item.taxInclusive = inclusive;
          }
          // TAX-2: a line sold at the tag never above its MRP (online only).
          if (!offline) {
            newItems.forEach((item, lineIndex) =>
              asHttpOrderItemErrors(() =>
                assertLineWithinMrp(
                  {
                    menuItemId: item.menuItemId,
                    name: item.name,
                    unitPrice:
                      item.quantity > 0 ? item.totalPrice / item.quantity : 0,
                    lineIndex,
                  },
                  // CAT-9: the variant's own MRP, else the item's.
                  pricedLineMrp(priced[lineIndex]),
                  item.taxInclusive ??
                    existingPricing.taxContext?.pricesIncludeTax === true,
                ),
              ),
            );
          }
        }
        const allItems = [...existingItems, ...newItems];
        const pricing = this.repriceFrom(
          existing.pricing as unknown as OrderPricing,
          allItems.filter((i) => i.status !== 'cancelled'),
        );

        auditTrail.push({
          action: 'order.items_added',
          performedBy: staffId,
          performedAt: now,
          details: {
            itemsAdded: newItems.length,
            newItemNames: newItems.map((i) => i.name),
            ...(afterPayment && { afterPayment: true }),
            ...(overridden.size > 0 && {
              soldOverStock: newItems
                .filter((i) => i.stockOverride)
                .map((i) => i.name),
            }),
          },
        });

        // A kitchen line on an order that was `ready`/`serving` (only
        // ready-to-serve lines so far) sends it back to the kitchen; ready-
        // to-serve lines alone just re-derive (served water + a new cola →
        // `ready`).
        const moved = OrderService.statusAfterAddingItems(
          existing,
          newItems,
          allItems,
          (items, current) =>
            this.deriveOrderStatus(items, current, existing.orderType),
        );
        if (moved) {
          auditTrail.push({
            action: `order.auto_status_${moved.status}`,
            performedBy: 'system',
            performedAt: now,
            details: {
              trigger: 'items_added',
              previousStatus: existing.status,
            },
          });
        }

        // The key, in the order's own transaction: a concurrent copy of
        // this round waited on the order lock and fails here on the unique
        // key (P2002), so the round is added once.
        if (idempotencyKey) {
          await tx.orderRound.create({
            data: {
              businessId,
              orderId: existing.id,
              idempotencyKey,
              idempotencyHash: fingerprint!,
              itemIds: newItems.map((i) => i.id),
              createdBy: staffId,
            },
          });
        }

        const written = await this.withStock(
          tx,
          businessId,
          existing.id,
          staffId,
          await this.writeRepricedOrder(tx, existing, staffId, {
            items: allItems,
            pricing,
            auditTrail,
            ...(moved && {
              status: moved.status,
              timestamps: moved.timestamps,
            }),
          }),
        );
        return { ...written, moved, previousStatus: existing.status };
      },
      offline,
    ).catch(async (error: unknown) => {
      // Lost the race to a concurrent copy of this round: replay the winner.
      if (idempotencyKey && isUniqueViolation(error)) {
        const replay = await this.replayRound(
          businessId,
          orderId,
          idempotencyKey,
          fingerprint!,
        );
        if (replay) return replay;
      }
      throw error;
    });
    if ('idempotentReplay' in result) return result;

    emitCatalogStockState(this.eventEmitter, businessId, result.stockStates);
    if (result.moved) {
      this.eventEmitter.emit(
        'order.status_changed',
        new OrderStatusChangedEvent(
          businessId,
          orderId,
          result.previousStatus,
          result.moved.status,
          result.order,
        ),
      );
    }
    this.orderGateway.emitOrderUpdated(businessId, result.order);
    return {
      message: 'Items added to order',
      order: result.order,
      ...(result.state.excess > 0 && { refundDue: result.state.excess }),
    };
  }

  /**
   * The answer to a round already added under this key: the order as it is
   * now, flagged `idempotentReplay`. Null when the key is new. The key
   * reused with other lines or on another order is a 409
   * (`IDEMPOTENCY_KEY_REUSED`).
   */
  private async replayRound(
    businessId: string,
    orderId: string,
    idempotencyKey: string,
    fingerprint: string,
  ) {
    const round = await this.prisma.orderRound.findUnique({
      where: { businessId_idempotencyKey: { businessId, idempotencyKey } },
      select: { orderId: true, idempotencyHash: true },
    });
    if (!round) return null;
    if (round.orderId !== orderId) throw idempotencyKeyReused();
    assertSameRequest(round.idempotencyHash, fingerprint);
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, businessId, deletedAt: null },
      include: ORDER_TABLE_INCLUDE,
    });
    if (!order) throw new NotFoundException('Order not found');
    return {
      message: 'Items added to order',
      order,
      idempotentReplay: true as const,
    };
  }

  async updateItemQuantity(
    businessId: string,
    orderId: string,
    staffId: string,
    dto: UpdateItemQuantityDto,
    actor?: OrderActor,
  ) {
    const result = await this.withLockedOrder(
      businessId,
      orderId,
      async (tx, existing) => {
        assertAppOrderEditable(existing);
        OrderService.assertInvoiceNotIssued(existing);
        if (existing.status !== 'active') {
          throw new BadRequestException('Cannot modify a non-active order');
        }
        const items = existing.items as unknown as OrderItem[];
        const item = items.find((i) => i.id === dto.itemId);
        if (!item) throw new NotFoundException('Item not found in order');
        if (item.status === 'cancelled') {
          throw new BadRequestException('Cannot change a cancelled item');
        }
        const afterPayment = OrderService.assertCanEditSettledOrder(
          existing,
          actor,
        );

        // QA P1-7: fewer of a line the kitchen already has is a void of
        // part of it: MANAGER+ or their approval, as a whole-line void.
        const lessApprovedBy =
          dto.quantity < item.quantity
            ? await this.requireOrderActionApproval(tx, {
                businessId,
                orderId,
                staffId,
                actor,
                action: 'void',
                sentToKitchen: OrderService.lineSentToKitchen(existing, item),
                token: dto.managerApprovalToken,
                itemId: item.id,
              })
            : null;

        // More of an out dish is the same till decision as a new line (D5).
        if (dto.quantity > item.quantity) {
          const { overridden } = await this.orderConsumption.checkLines(
            businessId,
            'pos',
            [
              {
                lineIndex: 0,
                menuItemId: item.menuItemId,
                name: item.name,
                optionIds: optionIdsOf(item.modifiers, item.variantId),
                stockOverride: dto.stockOverride === true,
              },
            ],
            new Map(),
          );
          if (overridden.length) item.stockOverride = true;
        }

        const oldQuantity = item.quantity;
        item.quantity = dto.quantity;
        // RX-20: a fixed line discount scales with the line, so a quantity
        // change never turns it into a bigger share of the line (5 × ₹200
        // with ₹200 off cut to 1 is ₹40 off, not free).
        if (item.lineDiscount?.type === 'fixed') {
          item.lineDiscount = {
            ...item.lineDiscount,
            value: roundMoney(
              (item.lineDiscount.value * dto.quantity) / oldQuantity,
            ),
          };
        }
        item.totalPrice = roundMoney(
          (item.totalPrice / oldQuantity) * dto.quantity,
        );

        const pricing = this.repriceFrom(
          existing.pricing as unknown as OrderPricing,
          items.filter((i) => i.status !== 'cancelled'),
        );
        const auditTrail = existing.auditTrail as unknown as OrderAuditEntry[];
        auditTrail.push({
          action: 'order.item_quantity_updated',
          performedBy: staffId,
          performedAt: new Date().toISOString(),
          details: {
            itemId: dto.itemId,
            oldQuantity,
            newQuantity: dto.quantity,
            ...(afterPayment && { afterPayment: true }),
            ...(lessApprovedBy && {
              approvedBy: lessApprovedBy,
              approval: 'manager_pin',
            }),
          },
        });

        return this.withStock(
          tx,
          businessId,
          existing.id,
          staffId,
          await this.writeRepricedOrder(tx, existing, staffId, {
            items,
            pricing,
            auditTrail,
          }),
        );
      },
    );

    emitCatalogStockState(this.eventEmitter, businessId, result.stockStates);
    this.orderGateway.emitOrderUpdated(businessId, result.order);
    return {
      message: 'Item quantity updated',
      order: result.order,
      ...(result.state.excess > 0 && { refundDue: result.state.excess }),
    };
  }

  /**
   * Item status changes from the KDS / floor. Enforced against
   * ITEM_STATUS_TRANSITIONS: `served` and `cancelled` are terminal, so a
   * cancelled (and already re-priced) item can never be brought back for
   * free (ORD-08). Cancelling goes through cancelItem, which re-prices.
   */
  async updateItemStatus(
    businessId: string,
    orderId: string,
    staffId: string,
    itemId: string,
    status: ItemStatus,
  ) {
    OrderService.assertItemStatusValue(status);
    const result = await this.withLockedOrder(
      businessId,
      orderId,
      async (tx, existing) => {
        const modifiableStatuses = ['active', 'preparing', 'ready'];
        if (!modifiableStatuses.includes(existing.status)) {
          throw new BadRequestException(
            `Cannot modify items on an order with status '${existing.status}'`,
          );
        }
        const items = existing.items as unknown as OrderItem[];
        const item = items.find((i) => i.id === itemId);
        if (!item) throw new NotFoundException('Item not found in order');

        const oldStatus = item.status;
        if (oldStatus === status) {
          // Idempotent re-send from a KDS: nothing to change.
          const order = await tx.order.findFirst({
            where: { id: orderId, businessId },
            include: ORDER_TABLE_INCLUDE,
          });
          return { order, derived: null, previousStatus: existing.status };
        }
        if (!OrderService.canMoveItem(oldStatus, status)) {
          throw new BadRequestException(
            `Cannot move an item from '${oldStatus}' to '${status}'`,
          );
        }
        // Ready to serve skips the kitchen: the waiter only serves it.
        if (item.readyToServe && status !== 'served') {
          throw new BadRequestException(
            'This item is ready to serve and skips the kitchen. It can only be marked served.',
          );
        }
        item.status = status;
        OrderService.markKitchenStart(item, oldStatus);

        const auditTrail = existing.auditTrail as unknown as OrderAuditEntry[];
        auditTrail.push({
          action: 'order.item_status_updated',
          performedBy: staffId,
          performedAt: new Date().toISOString(),
          details: { itemId, oldStatus, newStatus: status },
        });
        const derived = this.applyDerivedStatus(items, existing, auditTrail);

        await tx.order.updateMany({
          where: { id: orderId, businessId },
          data: {
            items: items as unknown as object[],
            auditTrail: auditTrail as unknown as object[],
            ...(derived && {
              status: derived.status,
              timestamps: derived.timestamps as unknown as object,
            }),
          },
        });
        const order = await tx.order.findFirst({
          where: { id: orderId, businessId },
          include: ORDER_TABLE_INCLUDE,
        });
        return { order, derived, previousStatus: existing.status };
      },
    );

    this.orderGateway.emitItemStatusChanged(businessId, {
      orderId,
      itemId,
      status,
      order: result.order,
    });
    if (result.derived) {
      this.eventEmitter.emit(
        'order.status_changed',
        new OrderStatusChangedEvent(
          businessId,
          orderId,
          result.previousStatus,
          result.derived.status,
          result.order,
        ),
      );
      this.orderGateway.emitOrderUpdated(businessId, result.order);
      // The last line served on a paid order: kitchen done and settled, so
      // it closes (QA P0-1), as the KDS Complete would.
      if (result.derived.status === 'serving') {
        await this.closeWhenSettled({
          businessId,
          orderId,
          cause: 'settlement',
        });
      }
    }

    return { message: 'Item status updated', order: result.order };
  }

  async bulkUpdateItemStatuses(
    businessId: string,
    orderId: string,
    staffId: string,
    itemIds: string[],
    status: ItemStatus,
    /**
     * OFF-03a: a KDS bump replayed from a device. Item status never regresses
     * (`max(server, command)`, offline-write-brief §4.6): a bump the server
     * is already past, or on an order the server completed or cancelled, is a
     * no-op answered `replayed`, never an error.
     */
    offline?: OfflineContext,
  ) {
    OrderService.assertItemStatusValue(status);
    if (!Array.isArray(itemIds) || itemIds.length === 0) {
      throw new BadRequestException('itemIds must be a non-empty array');
    }
    const result = await this.withLockedOrder(
      businessId,
      orderId,
      async (tx, existing) => {
        const modifiableStatuses = ['active', 'preparing', 'ready'];
        if (!modifiableStatuses.includes(existing.status)) {
          if (
            offline &&
            ['serving', 'completed', 'cancelled'].includes(existing.status)
          ) {
            offline.noop = true;
            return {
              order: await tx.order.findFirst({
                where: { id: orderId, businessId },
                include: ORDER_TABLE_INCLUDE,
              }),
              derived: null,
              previousStatus: existing.status,
              updatedItemIds: [] as string[],
              skippedItemIds: [] as string[],
            };
          }
          throw new BadRequestException(
            `Cannot modify items on an order with status '${existing.status}'`,
          );
        }

        const items = existing.items as unknown as OrderItem[];
        const auditTrail = existing.auditTrail as unknown as OrderAuditEntry[];
        const now = new Date().toISOString();
        const updatedItemIds: string[] = [];
        const skippedItemIds: string[] = [];

        let found = 0;
        for (const id of itemIds) {
          const item = items.find((i) => i.id === id);
          if (!item) continue;
          found += 1;
          if (item.status === status) continue; // already there: no-op
          // Offline: never move a line backwards (the server's later state wins).
          if (
            offline &&
            (OFFLINE_ITEM_STATUS_RANK[item.status] ?? 99) >=
              (OFFLINE_ITEM_STATUS_RANK[status] ?? -1)
          ) {
            continue;
          }
          // Not allowed (e.g. a cancelled or served item): skip it rather
          // than fail the whole KDS bump.
          if (
            !OrderService.canMoveItem(item.status, status) ||
            (item.readyToServe && status !== 'served')
          ) {
            skippedItemIds.push(id);
            continue;
          }
          const oldStatus = item.status;
          item.status = status;
          OrderService.markKitchenStart(item, oldStatus);
          updatedItemIds.push(id);
          auditTrail.push({
            action: 'order.item_status_updated',
            performedBy: staffId,
            performedAt: now,
            details: { itemId: id, oldStatus, newStatus: status },
          });
        }

        if (found === 0) {
          throw new NotFoundException('No matching items found in order');
        }
        if (offline && updatedItemIds.length === 0) {
          offline.noop = true;
          return {
            order: await tx.order.findFirst({
              where: { id: orderId, businessId },
              include: ORDER_TABLE_INCLUDE,
            }),
            derived: null,
            previousStatus: existing.status,
            updatedItemIds,
            skippedItemIds,
          };
        }
        if (updatedItemIds.length === 0 && skippedItemIds.length > 0) {
          throw new BadRequestException(
            `None of these items can be moved to '${status}'`,
          );
        }

        const derived = this.applyDerivedStatus(items, existing, auditTrail);
        await tx.order.updateMany({
          where: { id: orderId, businessId },
          data: {
            items: items as unknown as object[],
            auditTrail: auditTrail as unknown as object[],
            ...(derived && {
              status: derived.status,
              timestamps: derived.timestamps as unknown as object,
            }),
          },
        });
        const order = await tx.order.findFirst({
          where: { id: orderId, businessId },
          include: ORDER_TABLE_INCLUDE,
        });
        return {
          order,
          derived,
          previousStatus: existing.status,
          updatedItemIds,
          skippedItemIds,
        };
      },
      offline,
    );

    if (result.updatedItemIds.length > 0 || !offline) {
      this.orderGateway.emitItemStatusChanged(businessId, {
        orderId,
        itemId: result.updatedItemIds.join(','),
        status,
        order: result.order,
      });
    }
    if (result.derived) {
      this.eventEmitter.emit(
        'order.status_changed',
        new OrderStatusChangedEvent(
          businessId,
          orderId,
          result.previousStatus,
          result.derived.status,
          result.order,
        ),
      );
      this.orderGateway.emitOrderUpdated(businessId, result.order);
      if (result.derived.status === 'serving' && !offline) {
        await this.closeWhenSettled({
          businessId,
          orderId,
          cause: 'settlement',
        });
      }
    }

    return {
      message: `${result.updatedItemIds.length} item(s) status updated`,
      order: result.order,
      ...(result.skippedItemIds.length > 0 && {
        skippedItemIds: result.skippedItemIds,
      }),
    };
  }

  async removeItemFromOrder(
    businessId: string,
    orderId: string,
    staffId: string,
    itemId: string,
    actor?: OrderActor,
  ) {
    const result = await this.withLockedOrder(
      businessId,
      orderId,
      async (tx, existing) => {
        assertAppOrderEditable(existing);
        OrderService.assertInvoiceNotIssued(existing);
        if (existing.status !== 'active') {
          throw new BadRequestException('Cannot modify a non-active order');
        }
        const items = existing.items as unknown as OrderItem[];
        const itemToRemove = items.find((i) => i.id === itemId);
        if (!itemToRemove) {
          throw new NotFoundException('Item not found in order');
        }
        const filteredItems = items.filter((i) => i.id !== itemId);
        if (
          filteredItems.filter((i) => i.status !== 'cancelled').length === 0
        ) {
          throw new BadRequestException(
            'Cannot remove the last item. Cancel the order instead.',
          );
        }
        const afterPayment = OrderService.assertCanEditSettledOrder(
          existing,
          actor,
        );
        // QA P1-7: removing a line the kitchen already has is a void after
        // the KOT. Below MANAGER it goes through Void (cancel the line) with
        // a manager's approval; this route carries no token, so it refuses.
        await this.requireOrderActionApproval(tx, {
          businessId,
          orderId,
          staffId,
          actor,
          action: 'void',
          sentToKitchen: OrderService.lineSentToKitchen(existing, itemToRemove),
          itemId: itemToRemove.id,
        });

        // RX-20: a STAFF removal can't leave the bill's discounts above the cap.
        OrderService.assertLineDiscountShareKept(
          items,
          filteredItems,
          existing.pricing as unknown as OrderPricing,
          actor,
        );
        const pricing = this.repriceFrom(
          existing.pricing as unknown as OrderPricing,
          filteredItems.filter((i) => i.status !== 'cancelled'),
        );
        const auditTrail = existing.auditTrail as unknown as OrderAuditEntry[];
        auditTrail.push({
          action: 'order.item_removed',
          performedBy: staffId,
          performedAt: new Date().toISOString(),
          details: {
            itemId,
            itemName: itemToRemove.name,
            ...(afterPayment && { afterPayment: true }),
          },
        });

        // The removed line's stock comes back, or is waste if the kitchen
        // had started it (D3).
        return this.withStock(
          tx,
          businessId,
          existing.id,
          staffId,
          await this.writeRepricedOrder(tx, existing, staffId, {
            items: filteredItems,
            pricing,
            auditTrail,
          }),
          [
            {
              ...itemToRemove,
              cancelledAfterPrep: OrderService.kitchenStarted(itemToRemove),
            },
          ],
        );
      },
    );

    emitCatalogStockState(this.eventEmitter, businessId, result.stockStates);
    this.orderGateway.emitOrderUpdated(businessId, result.order);
    return {
      message: 'Item removed from order',
      order: result.order,
      ...(result.state.excess > 0 && { refundDue: result.state.excess }),
    };
  }

  async cancelItem(
    businessId: string,
    orderId: string,
    staffId: string,
    itemId: string,
    dto: CancelItemDto,
    actor?: OrderActor,
    /**
     * OFF-03a: a void replayed from a device. Voiding a line that is already
     * cancelled is the same end state (`replayed`); a line served on the
     * server meanwhile is refused; a void after the KOT needs the grant's
     * `voidAfterKot` (MANAGER+) or a valid offline approval (§4.5).
     */
    offline?: OfflineContext,
  ) {
    const effects = new AfterCommitEffects();
    const result = await this.withLockedOrder(
      businessId,
      orderId,
      async (tx, existing) => {
        let freedStatus: TableStatus | null = null;
        if (offline) {
          const line = (existing.items as unknown as OrderItem[]).find(
            (i) => i.id === itemId,
          );
          if (line?.status === 'cancelled') {
            offline.noop = true;
            return {
              order: await tx.order.findFirst({
                where: { id: orderId, businessId },
                include: ORDER_TABLE_INCLUDE,
              }),
              state: { excess: 0 },
              stockStates: [] as CatalogStockStateChange[],
              orderCancelled: false,
              derived: null,
              previousStatus: existing.status,
              freedStatus,
            };
          }
          if (
            line &&
            !offline.online &&
            OrderService.lineSentToKitchen(existing, line) &&
            !offline.grantStaff?.caps.voidAfterKot &&
            !offline.approver?.caps.approveOffline
          ) {
            // OFF-07 (§9): the approver was in the grant but no longer a
            // manager at capture (an honest device that had not heard). The
            // VOID slip went to the kitchen and the till's bill already left
            // the line out, so the void stands, flagged for the owner
            // (`offline_approval_refused`). An approver who isn't an approver
            // in the grant (only a tampered device sends that) stays refused.
            if (offline.approval && offline.approvalStale) {
              offline.notes.voidAfterKotApprovalRefused = true;
            } else {
              throw new ForbiddenException({
                code: 'OFFLINE_ACTION_NOT_ALLOWED',
                message:
                  'This line went to the kitchen. Voiding it offline needs a manager or a manager’s approval on the device.',
              });
            }
          }
          // A valid approval of a void after the KOT is recorded with it.
          if (
            line &&
            !offline.online &&
            offline.approver &&
            OrderService.lineSentToKitchen(existing, line)
          ) {
            offline.notes.voidApprovedBy = offline.approver.userId;
          }
        }
        const modifiableStatuses = ['active', 'preparing', 'ready'];
        if (!modifiableStatuses.includes(existing.status)) {
          throw new BadRequestException(
            `Cannot cancel items on an order with status '${existing.status}'`,
          );
        }
        OrderService.assertInvoiceNotIssued(existing);
        if (
          (existing.timestamps as { recalledAt?: unknown } | null)?.recalledAt
        ) {
          throw new ConflictException({
            code: 'ORDER_RECALL_NOT_ALLOWED',
            message:
              'This order was recalled after it was completed, so its items stay. Complete it again.',
            details: { status: existing.status },
          });
        }
        const items = existing.items as unknown as OrderItem[];
        const item = items.find((i) => i.id === itemId);
        if (!item) throw new NotFoundException('Item not found in order');
        if (item.status === 'cancelled') {
          throw new BadRequestException('Item is already cancelled');
        }
        if (item.status === 'served') {
          throw new BadRequestException('Cannot cancel a served item');
        }
        const afterPayment = OrderService.assertCanEditSettledOrder(
          existing,
          actor,
        );
        // QA P1-7: a void after the KOT needs MANAGER+ or their approval,
        // online as offline (offline replays were judged above).
        // A command captured online and sent through sync follows the
        // online rule: a manager's device-PIN approval stands in for the
        // token (nothing else can carry one there).
        const voidApprovedBy =
          offline && !offline.online
            ? null
            : offline?.approver
              ? offline.approver.userId
              : await this.requireOrderActionApproval(tx, {
                  businessId,
                  orderId,
                  staffId,
                  actor,
                  action: 'void',
                  sentToKitchen: OrderService.lineSentToKitchen(existing, item),
                  token: offline ? undefined : dto.managerApprovalToken,
                  itemId: item.id,
                });

        const now = new Date().toISOString();
        const auditTrail = existing.auditTrail as unknown as OrderAuditEntry[];

        // The kitchen had started it: what it used is waste (D3).
        if (OrderService.kitchenStarted(item)) item.cancelledAfterPrep = true;
        item.status = 'cancelled';
        item.cancellationReason = dto.reason;
        item.cancellationNote = dto.note;
        item.cancelledBy = staffId;
        item.cancelledAt = now;

        const activeItems = items.filter((i) => i.status !== 'cancelled');
        const existingPricing = existing.pricing as unknown as OrderPricing;
        // RX-20: a STAFF void can't leave the bill's discounts above the cap
        // (online; an offline replay was taken already).
        if (!offline || offline.online) {
          OrderService.assertLineDiscountShareKept(
            [
              ...items.filter((i) => i.id !== item.id),
              { ...item, status: 'pending' },
            ],
            items,
            existingPricing,
            actor,
          );
        }
        // Nothing left: a zero bill (no flat service charge on an empty order).
        const pricing =
          activeItems.length === 0
            ? priceOrder({
                lines: [],
                // RX-21: the order keeps the schemes it was rung up under.
                promotions: pricingPromotionRules(existingPricing),
                tax: existingPricing.taxContext ?? { mode: 'flat' },
              })
            : this.repriceFrom(existingPricing, activeItems);

        auditTrail.push({
          action: 'order.item_cancelled',
          performedBy: staffId,
          performedAt: now,
          details: {
            itemId,
            itemName: item.name,
            reason: dto.reason,
            note: dto.note,
            ...(afterPayment && { afterPayment: true }),
            // OFF-07: a manager's device-PIN approval the server accepted.
            ...(offline?.notes.voidApprovedBy !== undefined && {
              approvedBy: offline.notes.voidApprovedBy,
              approval: 'offline_device_pin',
            }),
            // QA P1-7: a manager's till-PIN approval, used here.
            ...(voidApprovedBy && {
              approvedBy: voidApprovedBy,
              approval: 'manager_pin',
            }),
          },
        });

        // Last item: the order itself is cancelled — same rule as a direct
        // cancel, so money still held must be refunded first (ORD-16).
        if (activeItems.length === 0) {
          const held = deriveOrderPaymentState(
            0,
            await loadOrderPayments(tx, existing),
          );
          if (held.netPaid > MONEY_EPSILON) {
            throw new BadRequestException({
              code: 'REFUND_REQUIRED',
              message: `This is the last item and the order has ${held.netPaid} paid on it. Refund the payment(s) before cancelling it.`,
            });
          }
          await assertNoArmedGatewayAttempt(tx, businessId, orderId);
          const timestamps = existing.timestamps as unknown as OrderTimestamps;
          timestamps.cancelledAt = now;
          auditTrail.push({
            action: 'order.status_cancelled',
            performedBy: staffId,
            performedAt: now,
            details: {
              reason: 'all items cancelled',
              previousStatus: existing.status,
            },
          });
          const written = await this.withStock(
            tx,
            businessId,
            existing.id,
            staffId,
            await this.writeRepricedOrder(tx, existing, staffId, {
              items,
              pricing,
              auditTrail,
              status: 'cancelled',
              timestamps,
            }),
          );
          // The shared release rule (QA P1-1): the table pack's `onSettle`
          // (ORD-2; a cancelled QR order leaves the host's session).
          const settle: OrderSettleContext = {
            businessId,
            order: {
              id: orderId,
              orderSource: existing.orderSource,
              tableId: existing.tableId,
            },
            status: 'cancelled',
            trigger: 'lines_cancelled',
            recalledBefore: false,
            afterCommit: effects.add,
          };
          await this.lifecycle.onSettle(tx, settle);
          if (settle.table?.released) freedStatus = settle.table.status;
          await clearGatewayAttempts(tx, businessId, orderId);
          return {
            ...written,
            orderCancelled: true,
            derived: null,
            previousStatus: existing.status,
            freedStatus,
          };
        }

        const derived = this.applyDerivedStatus(items, existing, auditTrail);
        const written = await this.withStock(
          tx,
          businessId,
          existing.id,
          staffId,
          await this.writeRepricedOrder(tx, existing, staffId, {
            items,
            pricing,
            auditTrail,
            ...(derived && {
              status: derived.status,
              timestamps: derived.timestamps,
            }),
          }),
        );
        return {
          ...written,
          orderCancelled: false,
          derived,
          previousStatus: existing.status,
          freedStatus: null,
        };
      },
      offline,
    );

    emitCatalogStockState(this.eventEmitter, businessId, result.stockStates);
    if (!offline?.noop) {
      this.orderGateway.emitItemStatusChanged(businessId, {
        orderId,
        itemId,
        status: 'cancelled',
        order: result.order,
      });
    }

    if (result.orderCancelled || result.derived) {
      // Same event the normal status path emits (notifications, delivery).
      // The coupon use and points were given back in the transaction.
      this.eventEmitter.emit(
        'order.status_changed',
        new OrderStatusChangedEvent(
          businessId,
          orderId,
          result.previousStatus,
          result.orderCancelled ? 'cancelled' : result.derived!.status,
          result.order,
        ),
      );
      this.orderGateway.emitOrderUpdated(businessId, result.order);
    }
    // The freed table's floor event (ORD-2: queued by the table pack).
    await effects.run();

    return {
      message: 'Item cancelled',
      order: result.order,
      ...(result.state.excess > 0 && { refundDue: result.state.excess }),
    };
  }

  async transferOrder(
    businessId: string,
    orderId: string,
    staffId: string,
    dto: TransferOrderDto,
    /**
     * LAN-02: a transfer a till captured while the outlet hub was authority
     * (offline-write-brief §10.4). Applied under the order's lock, with its
     * `sync_commands` row in the same transaction; a replay of a transfer
     * already in effect (the order is on that table) is a no-op.
     */
    offline?: OfflineContext,
  ) {
    const effects = new AfterCommitEffects();
    const moved = await this.withLockedOrder(
      businessId,
      orderId,
      async (tx, order) => {
        if (order.status === 'completed' || order.status === 'cancelled') {
          throw new BadRequestException(
            `Cannot transfer a ${order.status} order`,
          );
        }
        assertAppOrderEditable(order);

        if (!order.tableId) {
          throw new BadRequestException('Order is not assigned to a table');
        }

        if (order.tableId === dto.targetTableId) {
          if (offline) {
            offline.noop = true;
            return null;
          }
          throw new BadRequestException('Order is already on this table');
        }

        const sourceTableId = order.tableId;
        // ORD-2: the table pack checks the target (available or reserved,
        // `beforeTransfer`), then, once the order row moved, frees the source
        // and seats the target in this transaction (`onTransfer`).
        const transfer: OrderTransferContext = {
          businessId,
          order: {
            id: order.id,
            orderNumber: order.orderNumber,
            staffName: order.staffName ?? null,
            customerInfo: order.customerInfo,
          },
          sourceTableId,
          targetTableId: dto.targetTableId,
          staffId,
          afterCommit: effects.add,
        };
        await this.lifecycle.beforeTransfer(tx, transfer);
        if (!transfer.target) {
          throw new NotFoundException(
            `Table with ID ${dto.targetTableId} not found`,
          );
        }
        const targetTable = transfer.target;
        const now = new Date().toISOString();
        const auditTrail = order.auditTrail as unknown as OrderAuditEntry[];

        auditTrail.push({
          action: 'order.transferred',
          performedBy: staffId,
          performedAt: now,
          details: {
            fromTableId: sourceTableId,
            fromTableNumber: order.tableNumber,
            toTableId: dto.targetTableId,
            toTableNumber: targetTable.tableNumber,
            ...(offline && {
              source: offline.online ? 'online' : 'offline',
              capturedAt: offline.capturedAt.toISOString(),
            }),
          },
        });

        const updated = await tx.order.update({
          where: { id: orderId },
          data: {
            tableId: dto.targetTableId,
            tableNumber: targetTable.tableNumber,
            auditTrail: auditTrail as unknown as object[],
          },
          include: ORDER_TABLE_INCLUDE,
        });
        // Both tables move with the order, in this transaction (QA P1-2).
        await this.lifecycle.onTransfer(tx, transfer);
        await tx.auditLog.create({
          data: {
            businessId,
            userId: staffId,
            action: 'order.transfer',
            resource: 'order',
            resourceId: orderId,
            details: {
              orderNumber: order.orderNumber,
              fromTableId: sourceTableId,
              toTableId: dto.targetTableId,
              ...transfer.audit,
            } as object,
          },
        });
        return { updated, order };
      },
      offline,
    );

    if (!moved) {
      const order = await this.prisma.order.findFirst({
        where: { id: orderId, businessId, deletedAt: null },
        include: ORDER_TABLE_INCLUDE,
      });
      return { message: 'Order transferred', order };
    }
    const { updated } = moved;

    // The floor events for both tables (ORD-2: queued by the table pack).
    await effects.run();

    this.orderGateway.emitOrderUpdated(businessId, updated);

    return { message: 'Order transferred', order: updated };
  }

  async mergeOrders(
    businessId: string,
    targetOrderId: string,
    staffId: string,
    dto: MergeOrderDto,
    /**
     * LAN-02: a merge a till captured while the outlet hub was authority
     * (offline-write-brief §10.4). Same checks as online (both open, the
     * source unpaid); its `sync_commands` row commits with the merge. A
     * replay of a merge already in effect (the source was cancelled into this
     * target) is a no-op.
     */
    offline?: OfflineContext,
  ) {
    if (targetOrderId === dto.sourceOrderId) {
      throw new BadRequestException('Cannot merge an order with itself');
    }

    const effects = new AfterCommitEffects();
    const result = await this.prisma.$transaction(async (tx) => {
      // Lock both orders, in a stable order so two opposite merges can't
      // deadlock, then read them fresh.
      for (const id of [targetOrderId, dto.sourceOrderId].sort()) {
        await lockOrderForPayment(tx, id, businessId);
      }
      const [targetOrder, sourceOrder] = await Promise.all([
        tx.order.findFirst({
          where: {
            id: targetOrderId,
            businessId,
            deletedAt: null,
          },
        }),
        tx.order.findFirst({
          where: {
            id: dto.sourceOrderId,
            businessId,
            deletedAt: null,
          },
        }),
      ]);
      if (!targetOrder) throw new NotFoundException('Target order not found');
      if (!sourceOrder) throw new NotFoundException('Source order not found');

      if (
        offline &&
        sourceOrder.status === 'cancelled' &&
        sourceOrder.mergedIntoOrderId
      ) {
        // Already merged into this target (online, by another copy, or into
        // an order since merged into this one): the same end state.
        let into: string | null = sourceOrder.mergedIntoOrderId;
        for (let hop = 0; hop < 5 && into && into !== targetOrderId; hop++) {
          const next: {
            status: string;
            mergedIntoOrderId: string | null;
          } | null = await tx.order.findFirst({
            where: { id: into, businessId },
            select: { status: true, mergedIntoOrderId: true },
          });
          into = next?.status === 'cancelled' ? next.mergedIntoOrderId : null;
        }
        if (into === targetOrderId) {
          offline.noop = true;
          await offline.commit(tx, { orderId: targetOrderId });
          return null;
        }
      }

      // ORD-1: a kitchen order's lines can't join a `direct` one (counter,
      // service) or the other way round: the flows have different states.
      if (
        orderFlowOf(targetOrder.orderType) !==
        orderFlowOf(sourceOrder.orderType)
      ) {
        throw new BadRequestException(
          `Order ${sourceOrder.orderNumber} and order ${targetOrder.orderNumber} can't be merged: one goes through the kitchen and the other doesn't.`,
        );
      }
      for (const o of [targetOrder, sourceOrder]) {
        assertAppOrderEditable(o);
        OrderService.assertInvoiceNotIssued(o);
        if (['completed', 'cancelled', 'pending_approval'].includes(o.status)) {
          throw new BadRequestException(
            `Order ${o.orderNumber} is ${o.status} and cannot be merged`,
          );
        }
      }

      // Payments can't move between orders; merging a paid source would leave
      // its money on a cancelled order (ORD-10).
      const sourceState = deriveOrderPaymentState(
        Number((sourceOrder.pricing as { total?: unknown })?.total ?? 0),
        await loadOrderPayments(tx, sourceOrder),
      );
      if (sourceState.grossPaid > MONEY_EPSILON) {
        throw new BadRequestException(
          `Order ${sourceOrder.orderNumber} already has payments. Merge the other way round, or refund it first.`,
        );
      }
      // Nor a card/online charge that may have taken money (BE-POS-06); an
      // unarmed one goes with the cancelled source.
      await assertNoArmedGatewayAttempt(tx, businessId, sourceOrder.id);
      await clearGatewayAttempts(tx, businessId, sourceOrder.id);

      const now = new Date().toISOString();
      // TAX-2: a moved line keeps what its price meant (inclusive or not).
      const sourceItems = carryPriceInclusion(
        sourceOrder.items as unknown as OrderItem[],
        (sourceOrder.pricing as unknown as OrderPricing | null)?.taxContext,
        (targetOrder.pricing as unknown as OrderPricing | null)?.taxContext,
      );
      const targetItems = targetOrder.items as unknown as OrderItem[];
      const mergedItems = [...targetItems, ...sourceItems];
      // RX-21: the merged bill is priced under both orders' schemes (each
      // was running when its lines were rung up), the target's first.
      const targetPricing = targetOrder.pricing as unknown as OrderPricing;
      const mergedRules = [
        ...pricingPromotionRules(targetPricing),
        ...pricingPromotionRules(
          sourceOrder.pricing as unknown as OrderPricing,
        ),
      ].filter((r, i, all) => all.findIndex((x) => x.id === r.id) === i);
      const newPricing = this.repriceFrom(
        mergedRules.length > 0
          ? { ...targetPricing, promotionRules: mergedRules }
          : targetPricing,
        mergedItems.filter((i) => i.status !== 'cancelled'),
      );

      const targetAudit =
        targetOrder.auditTrail as unknown as OrderAuditEntry[];
      const sourceAudit =
        sourceOrder.auditTrail as unknown as OrderAuditEntry[];
      targetAudit.push({
        action: 'order.merged_in',
        performedBy: staffId,
        performedAt: now,
        details: {
          sourceOrderId: sourceOrder.id,
          sourceOrderNumber: sourceOrder.orderNumber,
          itemsMerged: sourceItems.length,
        },
      });
      sourceAudit.push({
        action: 'order.merged_out',
        performedBy: staffId,
        performedAt: now,
        details: {
          targetOrderId: targetOrder.id,
          targetOrderNumber: targetOrder.orderNumber,
        },
      });

      // A `ready` target (only ready-to-serve lines) taking kitchen lines
      // goes back to the kitchen, as add-items does.
      const moved = OrderService.statusAfterAddingItems(
        targetOrder,
        sourceItems.filter((i) => i.status !== 'cancelled'),
        mergedItems,
        (items, current) =>
          this.deriveOrderStatus(items, current, targetOrder.orderType),
      );
      if (moved) {
        targetAudit.push({
          action: `order.auto_status_${moved.status}`,
          performedBy: 'system',
          performedAt: now,
          details: { trigger: 'merge', previousStatus: targetOrder.status },
        });
      }

      const written = await this.writeRepricedOrder(tx, targetOrder, staffId, {
        items: mergedItems,
        pricing: newPricing,
        auditTrail: targetAudit,
        ...(moved && { status: moved.status, timestamps: moved.timestamps }),
      });
      // The moved lines' stock rows follow them (phase A follow-up): the
      // ledger, wastage log and refund restock read them by order.
      await OrderService.repointStockRows(
        tx,
        businessId,
        sourceOrder.id,
        targetOrder.id,
        sourceItems.map((i) => i.id),
      );

      // The source is cancelled by the merge: its coupon use and points come
      // back now, in this transaction (BE-CUS-20).
      await this.releaseOrderPromotionsTx(
        tx,
        businessId,
        sourceOrder.id,
        staffId,
        'order_cancelled',
      );

      const sourceTimestamps =
        sourceOrder.timestamps as unknown as OrderTimestamps;
      sourceTimestamps.cancelledAt = now;
      await tx.order.updateMany({
        where: { id: dto.sourceOrderId, businessId },
        data: {
          status: 'cancelled',
          balanceDue: 0,
          // OFF-03a (offline-write-brief §4.4): a round, KOT or payment a
          // device captured offline for the source is redirected here.
          mergedIntoOrderId: targetOrderId,
          timestamps: sourceTimestamps as unknown as object,
          auditTrail: sourceAudit as unknown as object[],
        },
      });
      await markOrderSalesDays(tx, businessId, [dto.sourceOrderId]);

      // The source's table, in this transaction (QA P1-2): the table pack's
      // `onMerge` frees it only when no open order is left on it (ORD-2).
      await this.lifecycle.onMerge(tx, {
        businessId,
        source: { id: sourceOrder.id, tableId: sourceOrder.tableId },
        target: { id: targetOrder.id, tableId: targetOrder.tableId },
        staffId,
        afterCommit: effects.add,
      });

      await tx.auditLog.create({
        data: {
          businessId,
          userId: staffId,
          action: 'order.merge',
          resource: 'order',
          resourceId: targetOrderId,
          details: {
            sourceOrderId: sourceOrder.id,
            sourceOrderNumber: sourceOrder.orderNumber,
            targetOrderNumber: targetOrder.orderNumber,
            ...(offline && {
              source: offline.online ? 'online' : 'offline',
              capturedAt: offline.capturedAt.toISOString(),
            }),
          } as object,
        },
      });
      if (offline) await offline.commit(tx, { orderId: targetOrderId });

      return {
        updated: written.order,
        sourceOrder,
        targetMoved: moved
          ? { from: targetOrder.status, to: moved.status }
          : null,
      };
    });

    if (!result) {
      const order = await this.prisma.order.findFirst({
        where: { id: targetOrderId, businessId, deletedAt: null },
      });
      return { message: 'Orders merged', order };
    }

    // The source's freed table (ORD-2: queued by the table pack).
    await effects.run();

    // The source order was cancelled by the merge: same event as the normal
    // status path, so its coupon is released and loyalty reversed.
    this.eventEmitter.emit(
      'order.status_changed',
      new OrderStatusChangedEvent(
        businessId,
        result.sourceOrder.id,
        result.sourceOrder.status,
        'cancelled',
        { ...result.sourceOrder, status: 'cancelled' },
      ),
    );
    if (result.targetMoved && result.updated) {
      this.eventEmitter.emit(
        'order.status_changed',
        new OrderStatusChangedEvent(
          businessId,
          result.updated.id,
          result.targetMoved.from,
          result.targetMoved.to,
          result.updated,
        ),
      );
    }
    this.orderGateway.emitOrderUpdated(businessId, result.updated);

    return { message: 'Orders merged', order: result.updated };
  }

  async splitOrder(
    businessId: string,
    orderId: string,
    staffId: string,
    staffName: string,
    dto: SplitOrderDto,
  ) {
    const preview = await this.prisma.order.findFirst({
      where: { id: orderId, businessId, deletedAt: null },
      select: { items: true },
    });
    if (!preview) throw new NotFoundException('Order not found');
    const previewItems = preview.items as unknown as OrderItem[];
    if (!previewItems.some((i) => !dto.itemIds.includes(i.id))) {
      // All items move: that's a transfer.
      return this.transferOrder(businessId, orderId, staffId, {
        targetTableId: dto.targetTableId,
      });
    }

    // ORD-2: the table pack's `beforeSplit` checks the target (available or
    // reserved) and starts its session for the new order after commit.
    const effects = new AfterCommitEffects();
    const split: OrderSplitContext = {
      businessId,
      targetTableId: dto.targetTableId,
      staffId,
      staffName,
      afterCommit: effects.add,
    };
    await this.lifecycle.beforeSplit(split);
    if (!split.target) {
      throw new NotFoundException(
        `Table with ID ${dto.targetTableId} not found`,
      );
    }
    const targetTable = split.target;

    const result = await this.withLockedOrder(
      businessId,
      orderId,
      async (tx, sourceOrder) => {
        assertAppOrderEditable(sourceOrder);
        OrderService.assertInvoiceNotIssued(sourceOrder);
        const modifiableStatuses = ['active', 'preparing', 'ready'];
        if (!modifiableStatuses.includes(sourceOrder.status)) {
          throw new BadRequestException(
            `Cannot split a ${sourceOrder.status} order`,
          );
        }
        // Its stock was deducted on the first completion; a split-off order
        // would deduct the moved items again (BE-ORD-08).
        if (
          (sourceOrder.timestamps as { recalledAt?: unknown } | null)
            ?.recalledAt
        ) {
          throw new ConflictException({
            code: 'ORDER_RECALL_NOT_ALLOWED',
            message:
              'This order was recalled after it was completed, so it can’t be split. Complete it again.',
            details: { status: sourceOrder.status },
          });
        }

        const allItems = sourceOrder.items as unknown as OrderItem[];
        const itemsToMove = allItems.filter((i) => dto.itemIds.includes(i.id));
        const itemsToKeep = allItems.filter((i) => !dto.itemIds.includes(i.id));
        if (itemsToMove.length === 0) {
          throw new BadRequestException('No matching items found to split');
        }
        if (itemsToKeep.length === 0) {
          throw new ConflictException(
            'The order changed while splitting. Refresh and try again.',
          );
        }

        const now = new Date().toISOString();
        const existingPricing = sourceOrder.pricing as unknown as OrderPricing;
        const sourcePricing = this.repriceFrom(
          existingPricing,
          itemsToKeep.filter((i) => i.status !== 'cancelled'),
        );

        // What was already paid stays on the source order (payments can't be
        // split). It must still be covered by the items that remain, or the
        // customer would be charged twice for the moved ones (ORD-10).
        const paid = deriveOrderPaymentState(
          sourcePricing.total,
          await loadOrderPayments(tx, sourceOrder),
        );
        if (paid.grossPaid > sourcePricing.total + MONEY_EPSILON) {
          throw new BadRequestException(
            `${paid.grossPaid} has already been paid on this order, more than the ${sourcePricing.total} the remaining items would cost. Move fewer items.`,
          );
        }

        // The new order keeps a manual percentage discount and the
        // business's service-charge rate. A fixed discount, a coupon and
        // redeemed points stay on the source only (BE-CUS-04): the leftover
        // `discountAmount` must not be re-read as a fixed discount here, or
        // both halves would get it.
        const keepPct =
          existingPricing.discountType === 'percentage' &&
          !existingPricing.coupon;
        const newPricing = this.repriceFrom(
          {
            ...existingPricing,
            coupon: undefined,
            loyaltyRedemption: undefined,
            ...(!keepPct && {
              discountType: undefined,
              discountValue: undefined,
              discountAmount: 0,
            }),
            // A legacy flat service charge stays on the source order.
            ...(existingPricing.serviceChargeRate == null && {
              serviceCharge: 0,
            }),
            // So does the delivery fee: one delivery, on the source order.
            deliveryFee: undefined,
          },
          itemsToMove.filter((i) => i.status !== 'cancelled'),
        );

        const sourceAudit =
          sourceOrder.auditTrail as unknown as OrderAuditEntry[];
        sourceAudit.push({
          action: 'order.split_out',
          performedBy: staffId,
          performedAt: now,
          details: {
            itemIds: dto.itemIds,
            targetTableId: dto.targetTableId,
            targetTableNumber: targetTable.tableNumber,
            paidOnSource: paid.grossPaid,
          },
        });

        const written = await this.writeRepricedOrder(
          tx,
          sourceOrder,
          staffId,
          {
            items: itemsToKeep,
            pricing: sourcePricing,
            auditTrail: sourceAudit,
          },
        );

        const newOrderNumber = generateOrderNumber();
        // The split-off order is a new ticket: it gets its own call number.
        const daily = await assignDailyNumber(tx, businessId);
        const newOrder = await tx.order.create({
          data: {
            orderNumber: newOrderNumber,
            dailyNumber: daily.dailyNumber,
            businessDay: daily.businessDay,
            businessId,
            // Inherit from the order being split, not the outlet's current
            // setting -- a split must never reinterpret the money it carries.
            currency: sourceOrder.currency,
            customerId: sourceOrder.customerId,
            tableId: dto.targetTableId,
            tableNumber: targetTable.tableNumber,
            staffId,
            staffName,
            orderType: sourceOrder.orderType,
            // Sealed copy (idempotent: a sealed source stays as it is).
            customerInfo: sealContact(sourceOrder.customerInfo) as object,
            items: itemsToMove as unknown as object[],
            pricing: newPricing as unknown as object,
            discountsApplied: [],
            paymentStatus: newPricing.total > 0 ? 'pending' : 'paid',
            ...(newPricing.total > 0 ? {} : { invoicedAt: new Date() }),
            balanceDue: newPricing.total,
            status: sourceOrder.status,
            priority: sourceOrder.priority,
            timestamps: { placedAt: now } as object,
            auditTrail: [
              {
                action: 'order.split_in',
                performedBy: staffId,
                performedAt: now,
                details: {
                  sourceOrderId: sourceOrder.id,
                  sourceOrderNumber: sourceOrder.orderNumber,
                },
              },
            ] as object[],
          },
          include: ORDER_TABLE_INCLUDE,
        });
        await OrderService.repointStockRows(
          tx,
          businessId,
          sourceOrder.id,
          newOrder.id,
          itemsToMove.map((i) => i.id),
        );
        await markOrderSalesDays(tx, businessId, [newOrder.id]);

        await tx.auditLog.create({
          data: {
            businessId,
            userId: staffId,
            action: 'order.split',
            resource: 'order',
            resourceId: orderId,
            details: {
              sourceOrderNumber: sourceOrder.orderNumber,
              newOrderNumber,
              itemCount: itemsToMove.length,
              targetTableNumber: targetTable.tableNumber,
            } as object,
          },
        });

        return { updatedSource: written.order, newOrder };
      },
    );

    // Start session on target table (ORD-2: queued by the table pack).
    split.newOrder = {
      id: result.newOrder.id,
      orderNumber: result.newOrder.orderNumber,
    };
    await effects.run();

    this.orderGateway.emitOrderUpdated(businessId, result.updatedSource);
    this.orderGateway.emitOrderCreated(businessId, result.newOrder);

    return {
      message: 'Order split',
      sourceOrder: result.updatedSource,
      newOrder: result.newOrder,
    };
  }

  async applyDiscount(
    businessId: string,
    orderId: string,
    staffId: string,
    dto: ApplyDiscountDto,
    actor?: OrderActor,
    /**
     * OFF-03a: a discount replayed from a device. Offline, the grant's caps
     * and a manager's device-PIN approval replace the approval token (§9).
     */
    offline?: OfflineContext,
  ) {
    const result = await this.withLockedOrder(
      businessId,
      orderId,
      async (tx, existing) => {
        assertAppOrderEditable(existing);
        OrderService.assertInvoiceNotIssued(existing);
        // Any open bill takes a discount, as a coupon or points do (the bill
        // is often discounted at the end, once the food is out): not only an
        // `active` one. A ready-to-serve order starts `ready`.
        if (!OPEN_ORDER_STATUSES.includes(existing.status as OrderStatus)) {
          throw new BadRequestException('Cannot modify a closed order');
        }
        const afterPayment = OrderService.assertCanEditSettledOrder(
          existing,
          actor,
        );

        // No stacking with a coupon (BE-CUS-22): remove the coupon first.
        // Checked before the manager cap, so the cashier hears the real reason.
        if (
          (existing.pricing as unknown as OrderPricing | null)?.coupon ||
          OrderService.hasCouponLine(existing)
        ) {
          throw new ConflictException({
            code: 'COUPON_DISCOUNT_LOCKED',
            message: 'A coupon is applied. Remove the coupon first.',
          });
        }
        const items = existing.items as unknown as OrderItem[];
        const activeItems = items.filter((i) => i.status !== 'cancelled');
        // RX-20: with line discounts on the bill, the cap and the approval
        // judge them together with this discount (one fixed figure on the
        // gross lines, `billDiscountForApproval`), the order discount's own
        // range on the net subtotal; without them, exactly as before.
        const own = { type: dto.type, value: dto.value };
        const lined = hasLineDiscounts(activeItems);
        if (lined) {
          OrderService.assertDiscountAllowed(own, netSubtotal(activeItems), {
            role: USER_ROLES.RESTAURANT_OWNER,
          });
        }
        const bill = billDiscountForApproval(activeItems, own) ?? {
          discount: own,
          subtotal: netSubtotal(activeItems),
        };
        const subtotal = bill.subtotal;
        const offlineApprovedBy =
          offline && !offline.online
            ? await this.applyOfflineDiscountPolicy(
                businessId,
                offline,
                bill.discount,
                subtotal,
              )
            : null;
        const needsApproval =
          offline && !offline.online
            ? false
            : OrderService.assertDiscountAllowed(
                bill.discount,
                subtotal,
                actor,
                !!dto.managerApprovalToken,
              );
        // Used once, inside this order's transaction (BE-POS-03), against
        // the discount priced on the order's current items (BE-NAT-01 cap).
        const approval = needsApproval
          ? await consumeManagerApproval(tx, {
              businessId,
              token: dto.managerApprovalToken!,
              requestedByUserId: actor?.userId ?? '',
              discount: bill.discount,
              discountAmount: lined
                ? bill.discount.value
                : discountAmountOn(bill.discount, subtotal),
              orderId,
            })
          : null;

        const existingPricing = existing.pricing as unknown as OrderPricing;
        // The new discount replaces the previous one (it is not stacked).
        const pricing = this.repriceFrom(
          {
            ...existingPricing,
            discountType: dto.type,
            discountValue: dto.value,
          },
          activeItems,
        );

        const discountsApplied =
          (existing.discountsApplied as unknown as OrderDiscount[]) || [];
        discountsApplied.push({
          id: uuidv4(),
          code: dto.code,
          type: dto.type,
          value: dto.value,
          amount: pricing.discountAmount,
          reason: dto.reason,
          ...(approval && { approvedBy: approval.approverUserId }),
          ...(offlineApprovedBy && { approvedBy: offlineApprovedBy }),
        });

        const auditTrail = existing.auditTrail as unknown as OrderAuditEntry[];
        auditTrail.push({
          action: 'order.discount_applied',
          performedBy: staffId,
          performedAt: new Date().toISOString(),
          details: {
            type: dto.type,
            value: dto.value,
            amount: pricing.discountAmount,
            ...(approval && { approvedBy: approval.approverUserId }),
            ...(offlineApprovedBy && {
              approvedBy: offlineApprovedBy,
              approval: 'offline_device_pin',
            }),
            ...(offline && {
              source: offline.online ? 'online' : 'offline',
              capturedAt: offline.capturedAt.toISOString(),
            }),
            ...(afterPayment && { afterPayment: true }),
          },
        });

        return this.writeRepricedOrder(tx, existing, staffId, {
          pricing,
          discountsApplied,
          auditTrail,
        });
      },
      offline,
    );

    this.orderGateway.emitOrderUpdated(businessId, result.order);
    return {
      message: 'Discount applied',
      order: result.order,
      ...(result.state.excess > 0 && { refundDue: result.state.excess }),
    };
  }

  /**
   * The table's open bills (QA P3-6): every order still holding it (not
   * closed, whatever the kitchen says: preparing, ready, served, a QR order
   * waiting for staff), plus one closed in the last day with money still due
   * (a manager closed it unpaid), newest first.
   */
  async getOrdersByTable(businessId: string, tableId: string) {
    const orders = await this.prisma.order.findMany({
      where: {
        businessId,
        tableId,
        deletedAt: null,
        OR: [
          { status: { in: [...TABLE_HOLDING_ORDER_STATUSES] } },
          {
            status: 'completed',
            balanceDue: { gt: 0 },
            createdAt: { gte: new Date(Date.now() - 24 * 60 * 60_000) },
          },
        ],
      },
      orderBy: { createdAt: 'desc' },
      include: {
        staff: {
          select: { id: true, name: true, email: true },
        },
      },
    });

    return { orders: presentOrdersContact(orders) };
  }

  /** Reporting windows are bounded so a query can't scan unbounded history. */
  static assertWindow(days: number): void {
    if (!Number.isFinite(days) || days < 1 || days > MAX_REVENUE_WINDOW_DAYS) {
      throw new BadRequestException(
        `days must be between 1 and ${MAX_REVENUE_WINDOW_DAYS}`,
      );
    }
  }

  /**
   * The business's reporting context and a window of whole business days
   * (BE-ANA-03): `date` is a `YYYY-MM-DD` day in the business timezone; a
   * `period` is that many days ending today (`yesterday` the day before).
   */
  private async statsRange(
    businessId: string,
    date?: string,
    period?: string,
    now: Date = new Date(),
  ) {
    const { timeZone, currency } = await businessFinanceContext(
      this.prisma,
      businessId,
    );
    if (date !== undefined && date !== '') {
      const key = date.trim().slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) {
        throw new BadRequestException('Invalid date');
      }
      return {
        timeZone,
        currency,
        range: parseFinanceRange(key, key, timeZone),
      };
    }
    return {
      timeZone,
      currency,
      range: resolveAnalyticsRange(
        { period: period || 'today' },
        timeZone,
        now,
      ),
    };
  }

  /** Whole business days ending today: `days` of them (top items, trends). */
  private async daysWindow(businessId: string, days: number) {
    OrderService.assertWindow(days);
    const { timeZone, currency } = await businessFinanceContext(
      this.prisma,
      businessId,
    );
    const today = formatDateOnlyInTz(new Date(), timeZone);
    const from = new Date(
      Date.parse(`${today}T00:00:00Z`) - (days - 1) * 86_400_000,
    )
      .toISOString()
      .slice(0, 10);
    return {
      timeZone,
      currency,
      range: parseFinanceRange(from, today, timeZone),
    };
  }

  /**
   * Order counts by creation (M10/M11) and sales on the one definition
   * (analytics-brief §3, BE-ANA-01/-06): `totalRevenue` is **net sales**
   * (bills settled in the window minus refunds made in it, business
   * currency) and `averageOrderValue` is gross ÷ bills, so the tile equals
   * the home and the GST page. Business-timezone days (BE-ANA-03).
   */
  /**
   * The sales register for `orders/export` (BE-ANA-16): counted first, 413
   * `EXPORT_TOO_LARGE` above `FINANCE_EXPORT_MAX_ROWS` (never a silent cap),
   * then every invoice and credit note of the range in time order.
   */
  async exportSales(
    businessId: string,
    from: string | undefined,
    to: string | undefined,
  ): Promise<{
    rows: SalesRegisterRow[];
    timeZone: string;
    range: FinanceRange;
  }> {
    const { timeZone } = await businessFinanceContext(this.prisma, businessId);
    const keyOf = (v: string | undefined) => v?.slice(0, 10);
    const range = parseFinanceRange(keyOf(from), keyOf(to), timeZone);
    const count = await salesRegisterCount(this.prisma, businessId, range);
    if (count > FINANCE_EXPORT_MAX_ROWS) {
      throw new PayloadTooLargeException({
        code: 'EXPORT_TOO_LARGE',
        message: `This export has ${count} rows, more than the ${FINANCE_EXPORT_MAX_ROWS} one file can hold. Narrow the range.`,
        details: { limit: FINANCE_EXPORT_MAX_ROWS, rows: count },
      });
    }
    const rows = await salesRegister(
      this.prisma,
      businessId,
      range,
      FINANCE_EXPORT_MAX_ROWS,
    );
    return { rows, timeZone, range };
  }

  /** One audit row per sales export: who, which range, how many rows. */
  recordSalesExport(e: FinanceExportAudit): Promise<void> {
    return recordExportAudit(this.prisma, e);
  }

  async getOrderStats(businessId: string, date?: string, period?: string) {
    const { currency, range } = await this.statsRange(businessId, date, period);
    const [counts, sales] = await Promise.all([
      this.prisma.$queryRaw<
        [
          {
            total: bigint;
            completed: bigint;
            cancelled: bigint;
            active: bigint;
          },
        ]
      >`
        SELECT
          COUNT(*) as total,
          COUNT(*) FILTER (WHERE status = 'completed') as completed,
          COUNT(*) FILTER (WHERE status = 'cancelled') as cancelled,
          COUNT(*) FILTER (WHERE status = 'active') as active
        FROM orders
        WHERE business_id = ${businessId}
          AND deleted_at IS NULL
          AND created_at >= ${range.start} AND created_at < ${range.end}
      `,
      salesFigures(this.prisma, {
        scope: businessId,
        currency,
        window: range,
      }),
    ]);

    const row = counts[0];
    return {
      stats: {
        totalOrders: Number(row?.total ?? 0),
        activeOrders: Number(row?.active ?? 0),
        completedOrders: Number(row?.completed ?? 0),
        cancelledOrders: Number(row?.cancelled ?? 0),
        totalRevenue: sales.netSales,
        averageOrderValue: sales.averageBill ?? 0,
      },
    };
  }

  /**
   * Top items over the last `days` business days: item sales on the
   * window's invoices, cancelled lines excluded (BE-ANA-05), grouped by
   * menu item with its latest name (M16).
   */
  async getTopSellingItems(
    businessId: string,
    limit: number = 5,
    days: number = 7,
  ) {
    const { currency, range } = await this.daysWindow(businessId, days);
    const [r, names] = await Promise.all([
      itemSales(this.prisma, {
        businessId,
        currency,
        window: range,
        limit: Math.max(1, Math.min(limit, 100)),
      }),
      menuCategoryNames(this.prisma, businessId),
    ]);
    return {
      items: r.items.map((i) => ({
        id: i.menuItemId ?? i.key,
        name: i.name,
        // The category's current name, as before (the line stamps its id).
        category: i.categoryId
          ? (names.get(i.categoryId) ?? 'Removed category')
          : 'Menu Item',
        quantitySold: i.quantity,
        revenue: i.value,
      })),
    };
  }

  /**
   * Orders by hour over the last `days` business days, on the business
   * clock (BE-ANA-03): orders placed (cancelled and deleted excluded) and
   * their gross value. All 24 hours, in hour order (BE-ANA-22: the old top
   * six left holes in the POS "busy hours" chart); `busiest` ranks them.
   */
  async getPeakHours(businessId: string, days: number = 7) {
    const { timeZone, currency, range } = await this.daysWindow(
      businessId,
      days,
    );
    const buckets = await placedOrdersByHour(this.prisma, {
      businessId,
      currency,
      timeZone,
      window: range,
    });

    const formatHour = (hour: number): string => {
      const suffix = hour >= 12 ? 'PM' : 'AM';
      const displayHour = hour % 12 || 12;
      return `${displayHour}:00 ${suffix}`;
    };

    return {
      hours: buckets.map((b) => ({
        hour: formatHour(b.hour),
        hourValue: b.hour,
        orderCount: b.orders,
        revenue: b.value,
      })),
      /** Hours with orders, busiest first (ties: earlier hour first). */
      busiest: buckets
        .filter((b) => b.orders > 0)
        .sort((a, b) => b.orders - a.orders || a.hour - b.hour)
        .map((b) => b.hour),
    };
  }

  /**
   * Net sales per business day over the last `days` days (M1 per day, every
   * day present); `orders` is that day's bills.
   */
  async getRevenueTrends(businessId: string, days: number = 30) {
    const { timeZone, currency, range } = await this.daysWindow(
      businessId,
      days,
    );
    const rows = await salesByDay(this.prisma, {
      scope: businessId,
      currency,
      window: range,
      timeZone,
      from: range.from,
      to: range.to,
    });
    return {
      trends: rows.map((d) => ({
        date: d.date,
        revenue: d.netSales,
        orders: d.bills,
      })),
    };
  }

  async softDelete(
    businessId: string,
    orderId: string,
    staffId: string,
    context?: { ipAddress?: string; userAgent?: string },
  ) {
    const existing = await this.prisma.order.findFirst({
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

    const order = await this.withLockedOrder(
      businessId,
      orderId,
      async (tx, locked) => {
        const payments = await loadOrderPayments(tx, locked);
        const hasMoney = payments.some((p) =>
          (RECEIVED_PAYMENT_STATUSES as readonly string[]).includes(p.status),
        );
        // AG-02: a 9(5) app order is a supply reported in Table 14(b) even
        // without a tax invoice of ours: it stays in the records too.
        if (
          hasMoney ||
          locked.invoiceNumber ||
          locked.taxRegime === 'ecom_9_5'
        ) {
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
            userId: staffId,
            action: 'order.delete',
            resource: 'order',
            resourceId: orderId,
            details: { orderNumber: existing.orderNumber } as object,
            ipAddress: context?.ipAddress,
            userAgent: context?.userAgent,
          },
        });

        return tx.order.findFirst({
          where: { id: orderId, businessId },
        });
      },
    );

    return { message: 'Order deleted successfully', order };
  }

  /**
   * The first KOT print for an order (BE-POS-04). Audited as
   * `order.kot_printed`. If a KOT was already printed (another device, a
   * retry) this is recorded and answered as a reprint, so two tills can't
   * both claim the first print.
   */
  async printKot(
    businessId: string,
    orderId: string,
    staffId: string,
    offline?: OfflineContext,
    kot?: OfflineKotPrint,
  ) {
    return this.recordKotPrint(
      businessId,
      orderId,
      staffId,
      false,
      offline,
      kot,
    );
  }

  /** A KOT reprint, audited as `order.kot_reprinted`. */
  async reprintKot(
    businessId: string,
    orderId: string,
    staffId: string,
    offline?: OfflineContext,
    kot?: OfflineKotPrint,
  ) {
    return this.recordKotPrint(
      businessId,
      orderId,
      staffId,
      true,
      offline,
      kot,
    );
  }

  /**
   * Audit a KOT print under the order row lock (the audit trail is JSON
   * read-modify-write) and return the server's KOT payload: the order's own
   * non-cancelled lines, never the client cart. The kitchen lines the ticket
   * carried are stamped `kotPrintedAt` (OFF-03a), so a later void knows it
   * went to the kitchen. Offline (a KOT the till printed locally, §3.2
   * `order.kot`): the print time and the lines are the device's, and only
   * those lines are stamped.
   */
  private async recordKotPrint(
    businessId: string,
    orderId: string,
    staffId: string,
    reprintRequested: boolean,
    offline?: OfflineContext,
    kot?: OfflineKotPrint,
  ) {
    const now = new Date().toISOString();
    const printedAt =
      offline && kot?.printedAt
        ? kot.printedAt
        : (offline?.capturedAt.toISOString() ?? now);
    const { order, isReprint } = await this.withLockedOrder(
      businessId,
      orderId,
      async (tx, existing) => {
        const items = existing.items as unknown as OrderItem[];
        // Only ready-to-serve lines (a water bottle), or a type with no
        // kitchen (ORD-1: counter, service): there is no ticket to print, so
        // nothing is logged either.
        if (
          !orderUsesKitchen(existing.orderType) ||
          !items.some(isKitchenLine)
        ) {
          throw new BadRequestException(
            'Nothing on this order goes to the kitchen.',
          );
        }
        const auditTrail = (existing.auditTrail ??
          []) as unknown as OrderAuditEntry[];
        const printedBefore = auditTrail.some(
          (e) =>
            e.action === 'order.kot_printed' ||
            e.action === 'order.kot_reprinted',
        );
        const reprint = reprintRequested || printedBefore;
        const wanted = offline && kot?.lineIds ? new Set(kot.lineIds) : null;
        const printedLines = items.filter(
          (i) =>
            isKitchenLine(i) &&
            i.status !== 'cancelled' &&
            (!wanted || wanted.has(i.id)),
        );
        let stamped = false;
        for (const line of printedLines) {
          const l = line as OrderItem & { kotPrintedAt?: string };
          if (!l.kotPrintedAt) {
            l.kotPrintedAt = printedAt;
            stamped = true;
          }
        }
        auditTrail.push({
          action: reprint ? 'order.kot_reprinted' : 'order.kot_printed',
          performedBy: staffId,
          performedAt: offline ? printedAt : now,
          details: {
            lineIds: printedLines.map((i) => i.id),
            ...(offline && {
              source: offline.online ? 'online' : 'offline',
              printedAt,
            }),
          },
        });
        await tx.order.updateMany({
          where: { id: orderId, businessId },
          data: {
            ...(stamped && { items: items as unknown as object[] }),
            auditTrail: auditTrail as unknown as Prisma.InputJsonValue[],
          },
        });
        return { order: existing, isReprint: reprint };
      },
      offline,
    );

    // BE-OO-26: with table PINs on, the KOT carries the session PIN so the
    // server can hand it to the diners at the table (staff route only; the
    // table pack's `kotExtras`, ORD-2). A KOT replayed from a device was
    // printed already: no PIN to hand out.
    const kotExtras = offline
      ? {}
      : await this.lifecycle.kotExtras({ businessId, order });
    const kitchenLines = (order.items as unknown as OrderItem[]).filter(
      isKitchenLine,
    );
    const kitchenNames = await loadMenuNameTranslations(
      this.prisma,
      businessId,
      kitchenLines.filter((l) => !l.translations).map((l) => l.menuItemId),
    );

    return {
      message: isReprint ? 'KOT reprint logged' : 'KOT print logged',
      kot: {
        orderNumber: order.orderNumber,
        dailyNumber: order.dailyNumber ?? null,
        tableNumber: order.tableNumber,
        ...kotExtras,
        staffName: order.staffName,
        orderType: order.orderType,
        // AG-03: "SWIGGY #4521" on the ticket header (null on other orders).
        orderSource: order.orderSource,
        channel: order.channel ?? null,
        externalOrderId: order.externalOrderId ?? null,
        // Kitchen lines only: ready-to-serve lines are handed over at the
        // till and never reach the kitchen, on the first print or a reprint.
        // Each carries the menu's Hindi / Marathi name (i18n PR 4) so a
        // printer in that language prints it.
        items: withLineTranslations(kitchenLines, kitchenNames),
        createdAt: order.createdAt,
        printedAt: now,
        ...(isReprint && { reprintedAt: now }),
        isReprint,
      },
    };
  }

  /**
   * The per-order receipt (BE-POS-07): the whole bill and every payment on
   * it, from stored server figures. No customer data.
   */
  async getOrderReceipt(businessId: string, orderId: string) {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, businessId, deletedAt: null },
      include: {
        table: { select: { displayName: true, tableNumber: true } },
        staff: { select: { name: true } },
        business: {
          select: {
            name: true,
            type: true,
            logo: true,
            address: true,
            contact: true,
            businessInfo: true,
            // QA-F1 (RCP-1): the GST registration lives in `settings.tax`.
            settings: true,
          },
        },
      },
    });
    if (!order) throw new NotFoundException('Order not found');
    const payments = await this.prisma.payment.findMany({
      where: { orderId, businessId, deletedAt: null },
      orderBy: { createdAt: 'asc' },
    });
    // The bill's local-language line (i18n PR 3 decision D1) reads each
    // line's Hindi / Marathi name (i18n PR 4): guest lines keep theirs,
    // staff lines take the menu's. Names only; amounts are untouched.
    const lines = (order.items ?? []) as unknown as OrderItem[];
    const names = await loadMenuNameTranslations(
      this.prisma,
      businessId,
      lines.filter((l) => !l.translations).map((l) => l.menuItemId),
    );
    // RX-24: the IRP's IRN and signed QR, once issued (tenant-scoped).
    const einvoice = await einvoicePrintFor(this.prisma, businessId, order);
    // RX-25: the e-way bill number the portal issued (tenant-scoped).
    const ewayBill = await ewayBillPrintFor(this.prisma, businessId, order);
    const salespeople = await this.salespeopleNames(businessId, order);
    return {
      receipt: {
        ...buildOrderReceipt(
          {
            ...order,
            items: withLineTranslations(
              lines,
              names,
            ) as unknown as typeof order.items,
          },
          payments,
          order.business,
          salespeople,
        ),
        einvoice,
        ewayBill,
      },
    };
  }

  /**
   * BE-ORD-08 Recall: reopen an order completed within the last
   * {@link RECALL_WINDOW_MINUTES} minutes back to `ready` (food sent back,
   * wrong bag, bumped by mistake). MANAGER+ anywhere; a STAFF member only
   * from the kitchen display (`source: 'kds'`) of a business that has it on.
   * The write is conditional on the order still being the completion we
   * read, so a second recall (or anything else) is a 409. Audited on the
   * order and in the audit log. Inventory isn't deducted again when it is
   * completed a second time; money is untouched.
   */
  async recallOrder(
    businessId: string,
    orderId: string,
    staffId: string,
    opts: { source?: 'kds' | 'orders'; reason?: string },
    actor?: OrderActor,
    now: Date = new Date(),
  ) {
    const manager =
      getRoleRank(actor?.role ?? '') >= getRoleRank(USER_ROLES.MANAGER);
    if (!manager) {
      const onKds =
        opts.source === 'kds' &&
        getRoleRank(actor?.role ?? '') >= getRoleRank(USER_ROLES.STAFF) &&
        (
          await this.prisma.business.findUnique({
            where: { id: businessId },
            select: { enabledFeatures: true },
          })
        )?.enabledFeatures?.includes('kds') === true;
      if (!onKds) {
        throw new ForbiddenException({
          code: 'ORDER_RECALL_REQUIRES_MANAGER',
          message:
            'Only a manager, or the kitchen display, can bring back a completed order.',
        });
      }
    }

    // ORD-2: the table pack's floor event for a re-seated table.
    const effects = new AfterCommitEffects();
    const { order, previousStatus } = await this.withLockedOrder(
      businessId,
      orderId,
      async (tx, existing) => {
        // QA P0-1: the KDS Complete is "kitchen done" (`serving`) now, so the
        // kitchen recalls a served order too (food sent back), timed from
        // when it went out. A closed order recalls as before.
        const fromServing = existing.status === 'serving';
        const servedAt = fromServing
          ? (() => {
              const v = (existing.timestamps as { servingAt?: unknown } | null)
                ?.servingAt;
              const d = typeof v === 'string' ? new Date(v) : null;
              return d && Number.isFinite(d.getTime()) ? d : null;
            })()
          : null;
        const doneAt = fromServing ? servedAt : existing.actualCompletionTime;
        if ((existing.status !== 'completed' && !fromServing) || !doneAt) {
          throw new ConflictException({
            code: 'ORDER_RECALL_NOT_ALLOWED',
            message:
              existing.status === 'completed' || fromServing
                ? 'This order has no completion time, so it can’t be recalled.'
                : `This order is ${existing.status}, not completed.`,
            details: { status: existing.status },
          });
        }
        if (now.getTime() - doneAt.getTime() > RECALL_WINDOW_MINUTES * 60_000) {
          throw new ConflictException({
            code: 'ORDER_RECALL_WINDOW_PASSED',
            message: `Orders can only be recalled within ${RECALL_WINDOW_MINUTES} minutes of completion.`,
            details: {
              completedAt: doneAt.toISOString(),
              minutes: RECALL_WINDOW_MINUTES,
            },
          });
        }
        // ORD-4: a bill that took a return stays closed: reopened, it could
        // be re-priced under the values its returns were priced from.
        // Only a bill that took money can have one (no extra statement else).
        if (
          !fromServing &&
          ['paid', 'partially_refunded', 'refunded'].includes(
            existing.paymentStatus,
          ) &&
          (await tx.salesReturn.count({ where: { businessId, orderId } })) > 0
        ) {
          throw new ConflictException({
            code: 'ORDER_RECALL_NOT_ALLOWED',
            message:
              'This bill already has a return, so it can’t be reopened. Start a new order instead.',
            details: { status: existing.status, hasReturns: true },
          });
        }

        const at = now.toISOString();
        const timestamps = (existing.timestamps ?? {}) as Record<
          string,
          unknown
        >;
        timestamps.readyAt = at;
        delete timestamps.servingAt;
        // Only a closed order is marked recalled (its first close already
        // used stock and earned points; it goes back out by closing again).
        let reseated: string | null = null;
        if (!fromServing) {
          timestamps.recalledAt = at;
          delete timestamps.completedAt;
          // QA P1-5: the party is back at its table. The table pack's
          // `onRecall` (ORD-2) seats a free (or reserved) table again for
          // this order, so closing it frees it again; one someone else took
          // meanwhile is left to them.
          timestamps.recallTable = null;
          const recall: OrderRecallContext = {
            businessId,
            order: {
              id: orderId,
              orderNumber: existing.orderNumber,
              orderType: existing.orderType,
              tableId: existing.tableId,
            },
            staffId,
            staffName: actor?.name ?? null,
            afterCommit: effects.add,
          };
          await this.lifecycle.onRecall(tx, recall);
          if (recall.table) {
            reseated = recall.table.outcome;
            timestamps.recallTable = recall.table.recallTable;
          }
        }
        const items = (existing.items as unknown as OrderItem[]).map((i) =>
          i.status === 'cancelled' ? i : { ...i, status: 'ready' as const },
        );
        const auditTrail = [
          ...((existing.auditTrail as unknown as OrderAuditEntry[]) ?? []),
          {
            action: 'order.recalled',
            performedBy: staffId,
            performedAt: at,
            details: {
              previousStatus: existing.status,
              completedAt: doneAt.toISOString(),
              source: opts.source ?? 'orders',
              ...(opts.reason && { reason: opts.reason }),
              ...(reseated && { table: reseated }),
            },
          },
        ];

        const written = await tx.order.updateMany({
          where: {
            id: orderId,
            businessId,
            status: existing.status,
            ...(fromServing ? {} : { actualCompletionTime: doneAt }),
          },
          data: {
            status: 'ready',
            actualCompletionTime: null,
            items: items as unknown as object[],
            timestamps: timestamps as unknown as object,
            auditTrail: auditTrail as unknown as object[],
          },
        });
        if (written.count !== 1) {
          throw new ConflictException(
            'This order was changed by someone else. Refresh and try again.',
          );
        }
        await tx.auditLog.create({
          data: {
            businessId,
            userId: staffId,
            action: 'order.recalled',
            resource: 'order',
            resourceId: orderId,
            details: {
              orderNumber: existing.orderNumber,
              source: opts.source ?? 'orders',
              ...(opts.reason && { reason: opts.reason }),
            } as object,
          },
        });
        return {
          order: await tx.order.findFirst({
            where: { id: orderId, businessId },
            include: ORDER_TABLE_INCLUDE,
          }),
          previousStatus: existing.status,
          reseated,
          tableId: existing.tableId,
        };
      },
    );

    this.eventEmitter.emit(
      'order.status_changed',
      new OrderStatusChangedEvent(
        businessId,
        orderId,
        previousStatus,
        'ready',
        order,
      ),
    );
    // The re-seated table's floor event (ORD-2: queued by the table pack).
    await effects.run();
    return { message: 'Order recalled', order };
  }

  /** Accept a `pending_approval` order (QR or online). MANAGER+ (BE-29). */
  async acceptQrOrder(
    businessId: string,
    orderId: string,
    staffId: string,
    actor?: OrderActor,
    /** QA P2-12: "ready in N minutes" (1–240), shown on the guest tracker. */
    estimatedMinutes?: number,
  ) {
    return this.updateOrderStatus(
      businessId,
      orderId,
      staffId,
      { status: 'active', reason: 'Order accepted' },
      actor,
      {
        decision: 'accept',
        ...(estimatedMinutes && { estimatedMinutes }),
      },
    );
  }

  /**
   * QA P2-10: accept a later QR round on its own, because staff already
   * accepted this table's party. Same transition and side effects as a
   * staff accept (seat, stock, events, push), audited as `system`.
   */
  async autoAcceptQrRound(businessId: string, orderId: string) {
    return this.updateOrderStatus(
      businessId,
      orderId,
      'system',
      { status: 'active', reason: 'Later round from an accepted table' },
      undefined,
      { decision: 'accept', autoAccept: true },
    );
  }

  /**
   * Reject a `pending_approval` order: STAFF+ for a table-QR dine-in order,
   * MANAGER+ for an online one (BE-29, BE-QR-04). Money held outside a
   * gateway still answers `REFUND_REQUIRED` (OrderRejectionService refunds
   * gateway payments first, BE-44).
   */
  async rejectQrOrder(
    businessId: string,
    orderId: string,
    staffId: string,
    reason?: string,
    actor?: OrderActor,
  ) {
    return this.updateOrderStatus(
      businessId,
      orderId,
      staffId,
      { status: 'cancelled', reason: reason || 'Order rejected' },
      actor,
      { decision: 'reject' },
    );
  }

  /**
   * The customer cancels their unpaid, not-yet-accepted order from the
   * tracker (Q3, CUS-13c). Same transition and side effects as a staff cancel
   * (coupon release, delivery row, table, gateway guard), audited as the
   * customer. The caller has already resolved the tracking token to this
   * business's order.
   */
  async cancelByCustomer(businessId: string, orderId: string) {
    return this.updateOrderStatus(
      businessId,
      orderId,
      'customer',
      { status: 'cancelled', reason: 'Cancelled by the customer' },
      undefined,
      { customerCancel: true },
    );
  }

  /**
   * BE-OO-06: the sweep cancels an unpaid, gateway-prepaid online order that
   * nobody has touched since `notTouchedSince` (30 minutes ago). Same cancel
   * and side effects as a staff cancel (coupon release, delivery row, gateway
   * guard), audited as `system`, with `timestamps.expiredAt` for the tracker.
   * Re-checked under the order lock, so a payment that just started, a
   * pending gateway attempt or a restaurant accept wins.
   */
  async expireUnpaidOrder(
    businessId: string,
    orderId: string,
    notTouchedSince: Date,
  ) {
    return this.updateOrderStatus(
      businessId,
      orderId,
      'system',
      {
        status: 'cancelled',
        reason: 'Expired: not paid in time',
      },
      undefined,
      { expireUnpaid: { notTouchedSince } },
    );
  }

  async getThermalReceiptData(
    businessId: string,
    orderId: string,
  ): Promise<Buffer> {
    const order = await this.prisma.order.findFirst({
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

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    const items = order.items as unknown as OrderItem[];
    const pricing = order.pricing as unknown as OrderPricing;
    const address = order.business.address as {
      street?: string;
      city?: string;
      state?: string;
      zip?: string;
    } | null;
    const contact = order.business.contact as { phone?: string } | null;

    // Every payment on the order (a split prints "cash + card" and the sum),
    // from the same builder as the per-order receipt (BE-POS-07).
    const salespeople = await this.salespeopleNames(businessId, order);
    const summary = buildOrderReceipt(
      order,
      order.payments,
      order.business,
      salespeople,
    );
    const methods = [...new Set(summary.payments.map((p) => p.method))];
    const paymentMethod = methods.length ? methods.join(' + ') : 'cash';
    const amountPaid = summary.payments.length
      ? summary.totals.netPaid
      : pricing.total;
    const change = summary.payments.reduce((s, p) => s + (p.change ?? 0), 0);
    // RX-24: the IRP's signed QR and IRN on a B2B tax invoice.
    const einvoice = await einvoicePrintFor(this.prisma, businessId, order);
    // RX-25: the e-way bill number, date and validity.
    const ewayBill = await ewayBillPrintFor(this.prisma, businessId, order);

    const receiptData: ReceiptData = {
      businessName: order.business.name,
      businessAddress: address
        ? [address.street, address.city, address.state, address.zip]
            .filter(Boolean)
            .join(', ')
        : undefined,
      businessPhone: contact?.phone,
      // QA-F1 (RCP-1): Settings › Tax's registration, the title, and below
      // each line's HSN and rate and the GST by rate (CGST Rule 46).
      gstin: summary.business.gstin,
      ...(() => {
        const documentTitle = receiptDocumentTitle(summary.order.documentKind);
        return documentTitle ? { documentTitle } : {};
      })(),
      ...(summary.pricing.gstSummary.length && {
        gstSummary: summary.pricing.gstSummary.map((g) => ({
          rate: g.rate,
          taxableValue: g.taxableValue,
          components: g.components,
        })),
      }),
      // QA-F1 (RCP-2/3): each tender by its printed word; an on-account bill
      // says so, with its due date, instead of "Paid".
      ...(summary.payments.length && {
        tenders: summary.payments.map((p) => ({
          label: printedPaymentMethod(p.method),
          amount: p.amount,
          ...(p.method === ON_ACCOUNT_TENDER && { onAccount: true }),
        })),
      }),
      ...(summary.order.dueDate && {
        dueDate: receiptDueDate(summary.order.dueDate),
      }),
      receiptNumber: order.invoiceNumber || order.orderNumber,
      // OFF-05a: invoice date, and the date of supply of a sale a device took
      // offline when the invoice was dated on another day (at sync).
      ...(() => {
        const invoiceDates = receiptInvoiceDates(
          {
            invoiceNumber: order.invoiceNumber,
            invoicedAt: order.invoicedAt,
            suppliedAt: order.suppliedAt,
          },
          order.business.timezone || 'Asia/Kolkata',
        );
        return invoiceDates ? { invoiceDates } : {};
      })(),
      callNumber: order.dailyNumber ?? undefined,
      ...(summary.order.channel && {
        appOrder: aggregatorOrderLabel(
          summary.order.channel,
          summary.order.externalOrderId,
        ).toUpperCase(),
      }),
      ...(summary.pricing.taxNote && { taxNote: summary.pricing.taxNote }),
      tableName: order.tableNumber || order.table?.displayName,
      captainName: order.staffName || order.staff?.name,
      ...(salespeople.length && { salesperson: salespeople.join(', ') }),
      items: items
        .filter((item) => item.status !== 'cancelled')
        .map((item, i) => ({
          name: item.name,
          quantity: item.quantity,
          price: item.basePrice,
          // QA-F1 (RCP-1): HSN/SAC and rate (tax invoices only; the summary's
          // lines are these lines, in this order).
          ...(summary.lines[i]?.hsn && { hsn: summary.lines[i].hsn }),
          ...(summary.lines[i]?.taxRate !== undefined && {
            taxRate: summary.lines[i].taxRate,
          }),
          // RX-20: printed under the line; the subtotal is net of it.
          ...(item.lineDiscount?.amount && {
            lineTotal: item.totalPrice,
            lineDiscount: item.lineDiscount.amount,
          }),
          // RX-21: the scheme on the line, printed under it (the subtotal is
          // net of it), so the lines reconcile to the bill (CGST Rule 46).
          ...(item.promotions?.length && {
            lineTotal: item.totalPrice,
            promotion: {
              name:
                item.promotions.find((p) => p.id === item.promotionId)?.name ??
                item.promotions[0].name,
              amount: linePromotionAmount(item),
            },
          }),
          modifiers: item.modifiers
            ? [
                item.modifiers.size?.name,
                item.modifiers.spiceLevel?.name,
                ...(item.modifiers.addOns?.map((a) => a.name) || []),
              ]
                .filter(Boolean)
                .join(', ') || undefined
            : undefined,
        })),
      subtotal: pricing.subtotal,
      taxBreakdown: pricing.taxBreakdown?.componentTotals
        ? Object.entries(pricing.taxBreakdown.componentTotals).map(
            ([name, amount]: [string, number]) => ({ name, amount }),
          )
        : undefined,
      discount:
        pricing.discountAmount > 0
          ? { label: 'Discount', amount: pricing.discountAmount }
          : undefined,
      // TAX-2: GST inside the prices prints under the total.
      ...(() => {
        const incl = inclusiveTaxSummary(pricing);
        return incl
          ? {
              taxInclusive: {
                taxableValue: incl.taxableValue,
                taxAdded: incl.taxAdded,
              },
            }
          : {};
      })(),
      total: pricing.total,
      paymentMethod,
      amountPaid,
      ...(change > 0 && { change: roundMoney(change) }),
      ...(einvoice && { einvoice }),
      ...(ewayBill && { ewayBill }),
      timestamp: order.createdAt,
      // RX-19: a retail invoice prints its number as a barcode (return lookup).
      ...(summary.order.invoiceBarcode && {
        invoiceBarcode: summary.order.invoiceBarcode,
      }),
    };

    const encoded = this.printService.generateReceipt(receiptData);
    return Buffer.from(encoded);
  }
}

/** The menu item ids order lines name (for the CAT-4 pricing menu). */
export function lineItemIds(
  items: ReadonlyArray<{ menuItemId?: unknown }> | null | undefined,
): string[] {
  return [
    ...new Set(
      (items ?? []).flatMap((i) =>
        typeof i?.menuItemId === 'string' ? [i.menuItemId] : [],
      ),
    ),
  ];
}

/**
 * What a sync menu (today's pricing menu with R's copies merged in) lacks
 * against the full menu (CAT-4), looking only at R's copies (today's items
 * came with their components and categories): combo components they name
 * that it doesn't hold, and whether one names a category today's pricing
 * menu doesn't hold (then today's categories are read, so a category that
 * still exists keeps today's kitchen setting).
 */
type SyncMenuItem = {
  id: string;
  categoryId?: string;
  comboComponents?: ReadonlyArray<{ menuItemId: string }> | null;
};

export function syncMenuGaps(
  items: ReadonlyArray<SyncMenuItem>,
  current: {
    items: ReadonlyArray<object>;
    categories: ReadonlyArray<{ id: string }>;
  },
): { itemIds: string[]; categories: boolean } {
  const todays = new Set<object>(current.items);
  const fromBook = items.filter((i) => !todays.has(i));
  const have = new Set(items.map((i) => i.id));
  const missing = new Set<string>();
  for (const i of fromBook) {
    for (const c of i.comboComponents ?? []) {
      if (!have.has(c.menuItemId)) missing.add(c.menuItemId);
    }
  }
  const cats = new Set(current.categories.map((c) => c.id));
  return {
    itemIds: [...missing],
    categories: fromBook.some((i) => !!i.categoryId && !cats.has(i.categoryId)),
  };
}

function dedupeById<T extends { id: string }>(list: readonly T[]): T[] {
  const seen = new Set<string>();
  return list.filter((x) => (seen.has(x.id) ? false : (seen.add(x.id), true)));
}
