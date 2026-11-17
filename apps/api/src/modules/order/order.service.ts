// Imported from its file, not the barrel: specs stub 'src/lib/common'.
import { type FinanceRange } from 'src/lib/common/utils/finance-range.util';
import {
  closesOnSettle,
  hasBalanceDue,
  deriveOrderStatus as deriveStatusFromLines,
  STAFF_MAX_DISCOUNT_PERCENT,
  OFFLINE_SYNC_LIMITS,
  settingsVersionOf,
  orderActionApproval,
} from '@ocopus/domain';
import {
  INSTANT_SALE_PAYMENTS,
  type InstantSalePayments,
} from 'src/lib/orders/instant-sale';
// From its file, not a barrel: the pure line valuation the returns use too.
import {
  orderQuotaHintOf,
  resolveEntitlement,
  type OrderQuotaHint,
} from 'src/lib/billing';
import { primaryFrontendUrl } from 'src/lib/common/utils/frontend-url.util';
import { type SalesRegisterRow } from 'src/lib/reporting';
import {
  recordExportAudit,
  type FinanceExportAudit,
} from 'src/lib/common/utils/export-audit.util';
import {
  Injectable,
  Logger,
  NotFoundException,
  ConflictException,
  Optional,
  Inject,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma';
import { Prisma } from '@prisma/client';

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
import type { OrderItem, OrderPricing, OrderTimestamps } from './interfaces';
import { OrderGateway } from './order.gateway';
import { attachOrderCustomer } from './customer/attach-customer';
import { type OrderDeliveryCharge } from 'src/lib/orders/order-lifecycle';
import { OrderLifecycleHooks } from './order-lifecycle-hooks';
import {
  consumeOrderActionApproval,
  discountAmountOn,
  findUsableManagerApproval,
  type ApprovalGrant,
} from 'src/modules/manager-approval';
import { priceSubmittedLines, type PricedLine } from './order-line-pricing';
import { UsageTrackingService } from 'src/modules/subscription';
import {
  LoyaltyService,
  type OrderLoyaltyRedemption,
} from 'src/modules/loyalty';
import { CouponService, releaseCouponsForOrderTx } from 'src/modules/coupon';
import { redemptionValue } from 'src/lib/loyalty';
import { TaxService } from 'src/modules/tax';
import {
  type PromotionRule,
  type ScheduledPromotionRule,
  type TaxContext,
} from '@ocopus/domain';
import type { BusinessId, OrderId, UserId } from '@ocopus/domain';
import {
  isPriceBookRevisionVerified,
  priceLinesForSync,
  taxInputsAtCapture,
  type TaxInputsRow,
} from './order-sync-pricing';
import { type OfflineContext } from 'src/lib/sync/offline-context';
import { readPriceBookRow, type PriceBook } from 'src/lib/sync/price-book';
import {
  loadBusinessPromotions,
  runningPromotions,
  utcOffsetMinutes,
} from 'src/lib/promotions';
import { asHttpOrderItemErrors } from './order-modifier-validation';
// From its file, not the barrel: specs stub 'src/lib/common', which the
// inventory controllers (re-exported by the barrel's module) decorate with.
import {
  OrderConsumptionService,
  type ConsumableLine,
  type InventoryFlags,
} from 'src/modules/inventory';
import { optionIdsOf } from 'src/lib/inventory';
import { type CatalogStockStateChange } from 'src/lib/events/inventory.events';
import { MenuService, type MenuResponse } from 'src/modules/menu';
import { loadItemAliases } from 'src/modules/catalog';
import { assertSameRequest, PrintService } from 'src/lib/common';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import {
  ORDER_MONEY_CHANGED_EVENT,
  TABLE_UPDATED_EVENT,
  type OrderMoneyChangedEvent,
  type TableUpdatedEvent,
} from 'src/lib/events';
import { lockOrderForPayment, roundMoney } from 'src/lib/payments';
import { ORDER_TABLE_INCLUDE } from 'src/lib/tables/table-projection';

import type {
  CreateOrderContext,
  CreateOrderOptions,
  ItemStatus,
  OfflineKotPrint,
  OrderActor,
  OrderListFilters,
} from './interfaces/order-service.interface';
import type {
  OrderStatusDeps,
  RecallOrderOptions,
  UpdateOrderStatusOptions,
  UpdateOrderStatusResult,
} from './interfaces/order-status.interface';
import { OrderStatusTransition } from './status/order-status-transition';
import type {
  CreateOrderDeps,
  CreateOrderResult,
  CreatePromos,
  CreateTaxResolution,
  InstantSaleSettleTx,
} from './interfaces/order-create.interface';
import type {
  LockedOrderStep,
  SchemesOutlet,
  TillPromotionsRequest,
} from './interfaces/order-facade.interface';
import type { ItemVoidApproval } from './interfaces/order-items.interface';
import type { OrderCountsOptions } from './queries/order-aggregates';
import { OrderCreation } from './create/order-create';
import { OrderRecall } from './status/order-recall';
import * as tableOps from './table-ops';
import * as pricingOps from './pricing';
import { offlineStatusIsNoop as offlineStatusNoop } from './status/offline-noop';
import type {
  QuoteExtraLine,
  QuoteOrderResult,
  RepricedWriteResult,
} from './interfaces/order-pricing.interface';
import * as orderItems from './items';
import { dedupeById, lineItemIds, syncMenuGaps } from './order-sync-menu';
import {
  assertCanEditSettledOrder,
  assertInvoiceNotIssued,
  assertLineDiscounts,
  managerApprovalRequired,
  offlineIdConflict,
  roundItemsWithoutSaleFields,
} from './order-guards';
import {
  kitchenStarted,
  lineSentToKitchen,
  readyToServeOf,
  underChargedStamp,
} from './order-lines';
import {
  appOrderRates,
  pricingSettings,
  recordAppPaymentTx,
} from './create/app-payment';
import * as queries from './queries';
import * as kotOps from './kot';
import * as receiptOps from './receipt';
import {
  namesSalesperson,
  resolveCommissions,
  resolveSalesCommissions,
  resolveSalespeople,
  syncSalesCommissionsTx,
} from './commissions';
import { trustedCaptureAt } from './create/capture-time';
import { assertInstantSaleAllowed } from './create/instant-sale-guard';
import { settleInstantSale } from './create/instant-settle';
import {
  resolveTaxContext,
  type ResolveTaxArgs,
} from './create/tax-resolution';
import { assertLineDiscountShareKept } from './items/line-discount-share';
import {
  deliveryUnderWay,
  settleCloseFacts,
  kitchenDisplayInUse,
} from './status/settle-close-facts';
import { softDeleteOrder, type SoftDeleteContext } from './status/soft-delete';
import type {
  KotPrintRequest,
  ManagerApprovalCheck,
  RepricedOrderRef,
  RepricedOrderWrite,
  StockReconcileRequest,
  StockScope,
} from './interfaces/order-call-options.interface';

// CH-5: the declarations live in config/ and interfaces/; these re-exports
// keep everything this file always exported importable from it.
export {
  ORDER_LIST_OMIT,
  ORDER_OUTLET_SELECT,
  RECALL_WINDOW_MINUTES,
} from './config/order.config';
export type {
  CreateOrderContext,
  CreateOrderOptions,
  OfflineKotPrint,
  OrderActor,
  OrderListFilters,
  QuoteLine,
} from './interfaces/order-service.interface';
/** BE-DLV-07: a manager's delivery fee on a till order, as audited. */
export type { DeliveryFeeOverrideRecord } from 'src/lib/orders/order-lifecycle';
/** Largest discount (percent of subtotal) STAFF may give without a manager (`@ocopus/domain`). */
export { STAFF_MAX_DISCOUNT_PERCENT };
export { plainCustomerGstin } from './order-customer-gstin';
export { lineItemIds, syncMenuGaps } from './order-sync-menu';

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
    businessId: BusinessId,
    items: CreateOrderDto['items'],
    allowUnavailable?: boolean,
  ): Promise<{ menu: MenuResponse; lines: PricedLine[] }> {
    const menu = await this.menuService.getPricingMenu(
      businessId,
      lineItemIds(items),
    );
    // See `CreateOrderOptions.allowUnavailableItems`: an appointment
    // checkout invoices work already performed, so availability — which
    // governs whether something may be *ordered* — does not apply to it.
    const lines = priceSubmittedLines(menu, items, {
      allowUnavailable: allowUnavailable ?? false,
    });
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
    businessId: BusinessId,
    items: CreateOrderDto['items'],
    offline: OfflineContext,
  ): Promise<{ menu: MenuResponse; lines: PricedLine[] }> {
    // CAT-4: today's menu for these lines only (see `priceLines`); a cited
    // older revision still prices from its price book below, unchanged.
    // ML-5: an item shared with all locations since the capture is priced
    // as its brand item (its alias), never refused for a paid sale.
    let current = await this.menuService.getPricingMenu(
      businessId,
      lineItemIds(items),
    );
    const onMenu = new Set(current.items.map((i) => i.id));
    const missing = lineItemIds(items).filter((id) => !onMenu.has(id));
    const aliases = missing.length
      ? await loadItemAliases(this.prisma, businessId, missing)
      : new Map<
          string,
          { itemId: string; optionMap: Record<string, string> }
        >();
    if (aliases.size) {
      current = await this.menuService.getPricingMenu(businessId, [
        ...lineItemIds(items),
        ...[...aliases.values()].map((a) => a.itemId),
      ]);
    }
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
        aliases,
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
    businessId: BusinessId,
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
   * The offline capture time when the server can trust it, else null:
   * captured online, a suspect clock, or a time outside the grant or in the
   * future. A device clock must never pick an older, lower rate. CH-10: in
   * `create/capture-time.ts`.
   */
  static readonly trustedCaptureAt = trustedCaptureAt;

  /**
   * The tax inputs in force when an offline command was captured, when the
   * settings changed after it (offline-write-brief §4.1: a rate is a legal
   * fact of the supply date). Null = the current settings (also when no
   * history row covers the capture: there is no backfill before OFF-02a).
   */
  private async taxAtCapture(
    businessId: BusinessId,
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
    businessId: BusinessId,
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
    req: StockReconcileRequest,
  ): Promise<CatalogStockStateChange[]> {
    const { businessId, orderId, staffId, removed = [] } = req;
    const result = await this.orderConsumption.reconcile(
      tx,
      businessId,
      orderId,
      { userId: staffId, name: null },
      removed as unknown as ConsumableLine[],
      req.knownFlags,
      req.knownMenuItems,
    );
    return result.stockStates;
  }

  static readonly kitchenStarted = kitchenStarted;

  /**
   * OFF-03a (offline-write-brief §3.2 `order.status`, §4.6): a replayed
   * status change is monotonic. The server already at that status, or past
   * it (`completed`/`cancelled` win over any progress status), is a no-op.
   * A cancel of a completed order is not a no-op: it is refused normally.
   */
  // CH-9: in `status/offline-noop.ts`.
  static readonly offlineStatusIsNoop = offlineStatusNoop;

  /**
   * OFF-03a (offline-write-brief §4.5): the kitchen knows about this line: a
   * KOT listed it (`kotPrintedAt`, stamped since OFF-03a), the kitchen
   * started it, or a KOT was printed before per-line stamps existed (then
   * every kitchen line counts, the safe reading). Ready-to-serve lines never
   * go to the kitchen.
   */
  static readonly lineSentToKitchen = lineSentToKitchen;

  /**
   * {@link reconcileStock} after a re-priced write, returning the written
   * result with the order re-read when the reconcile pinned new snapshots.
   */
  private async withStock<T extends { order: unknown }>(
    tx: Prisma.TransactionClient,
    written: T,
    scope: StockScope,
    removed?: readonly OrderItem[],
  ): Promise<T & { stockStates: CatalogStockStateChange[] }> {
    const { businessId, orderId, staffId } = scope;
    const r = await this.orderConsumption.reconcile(
      tx,
      businessId,
      orderId,
      { userId: staffId, name: null },
      (removed ?? []) as unknown as ConsumableLine[],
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
   * RX-20: the team as the till's salesperson picker and the orders filter
   * see it: user ids, first names (`firstNameOf`) and whether each is on the
   * team today (the till offers only those), never an email, role or rate.
   * Former members stay listed so past sales keep their seller's name.
   * CH-10: in `queries/salespeople.ts`.
   */
  async getSalespeople(businessId: BusinessId): Promise<{
    salespeople: {
      userId: UserId;
      firstName: string;
      name: string;
      sells: boolean;
      active: boolean;
    }[];
  }> {
    return queries.teamSalespeople(this.prisma, businessId);
  }

  /**
   * RX-20: refuse a line discount out of range (a percentage above 100, an
   * amount above the gross line, a negative value): 400
   * `LINE_DISCOUNT_INVALID`. Checked against the server's own line price.
   * A sale synced from offline is never refused for it (the domain clamps).
   */
  static readonly assertLineDiscounts = assertLineDiscounts;

  /**
   * RX-20: a round added to an open order carries no line discount or
   * seller (they're given when the sale is rung up): 400
   * `LINE_DISCOUNT_CREATE_ONLY` online; a round synced from offline has them
   * dropped instead (the device's reducer drops them too).
   */
  static readonly roundItemsWithoutSaleFields = roundItemsWithoutSaleFields;

  /**
   * RX-20: a STAFF edit that takes lines off a bill with line discounts may
   * not push what comes off the bill past the STAFF cap, unless it already
   * was (403 `DISCOUNT_REQUIRES_MANAGER`). CH-10: in
   * `items/line-discount-share.ts`.
   */
  static readonly assertLineDiscountShareKept = assertLineDiscountShareKept;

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
    // CH-9: the steps live in `order/pricing/reprice.ts`.
    return pricingOps.repriceOrder(existing, items);
  }

  /**
   * The tax context for a business right now, and how to rate a line under
   * it (CH-10: the steps live in `create/tax-resolution.ts`). Specs spy on it.
   */
  private resolveTax(...args: ResolveTaxArgs): Promise<CreateTaxResolution> {
    const deps = {
      prisma: this.prisma,
      taxService: this.taxService,
      logger: this.logger,
    };
    return resolveTaxContext(deps, args);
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
  async offlinePricingKit(businessId: BusinessId): Promise<{
    tax: TaxContext;
    regimeDefaultRate: number;
    flatRate: number;
    serviceChargeRate: number | null;
    taxVersion: number;
    trackingBase: string | null;
    kitchenDisplay: boolean;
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
      // CQ-23 (PD-14): with no kitchen screen a paid takeaway closes as it is
      // paid; the device closes it the same way.
      kitchenDisplay:
        !!outlet?.enabledFeatures?.includes('kds') &&
        (await kitchenDisplayInUse(this.prisma, businessId)),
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
  private static readonly pricingSettings = pricingSettings;

  /**
   * AG-02: an app order takes no service charge (the app sold it, not the
   * floor) and no flat tax; its tax is decided by the 9(5) context.
   */
  private static readonly appOrderRates = appOrderRates;

  /**
   * Check a manager approval token for a discount without using it (quote,
   * and the create pre-check). 403 MANAGER_APPROVAL_EXPIRED when it isn't
   * usable by this cashier for this exact discount.
   */
  private checkManagerApproval(
    check: ManagerApprovalCheck,
  ): Promise<ApprovalGrant> {
    const { businessId, token, discount, subtotal, actor, orderId } = check;
    return findUsableManagerApproval(this.prisma, {
      businessId,
      token,
      requestedByUserId: actor?.userId ?? null,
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
    p: ItemVoidApproval,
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
      ...(p.quantity !== undefined && { quantity: p.quantity }),
    });
    return grant.approverUserId;
  }

  static readonly managerApprovalRequired = managerApprovalRequired;

  /**
   * OFF-06 (§4.1 fallback): a line the server charges more for than the
   * device captured offline keeps the captured unit price, which bounds a
   * later write-off. Only for a command captured offline.
   */
  static readonly underChargedStamp = underChargedStamp;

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
    businessId: BusinessId,
    orderId: OrderId,
    staffId: UserId,
    wanted: number,
    offline: OfflineContext,
  ): Promise<number> {
    // CH-9: the steps live in `order/pricing/offline-adjustment.ts`.
    const actor = { businessId, userId: staffId };
    return pricingOps.applyOfflinePriceAdjustment(
      { tx, actor, orderId, wanted, offline },
      this.pricingDeps(),
    );
  }

  /** OFF-03a: a client-minted id already taken (deliberately generic). */
  static readonly offlineIdConflict = offlineIdConflict;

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
  private applyOfflineDiscountPolicy(
    businessId: BusinessId,
    offline: OfflineContext,
    discount: { type: 'percentage' | 'fixed'; value: number },
    subtotal: number,
  ): Promise<string | null> {
    // CH-9: in `order/pricing/offline-discount.ts`.
    return pricingOps.applyOfflineDiscountPolicy(this.prisma, {
      businessId,
      offline,
      discount,
      subtotal,
    });
  }

  /**
   * Derive the order-level status from item statuses, or null for no change.
   * The rules are `@ocopus/domain`'s `deriveOrderStatus`, shared with the web
   * app: ready-to-serve lines are `ready` from the start and never hold the
   * order, so an order of only those is `ready` at once and a mixed one moves
   * to `preparing` only when the kitchen starts one of its own lines.
   * ORD-1: a `direct`-flow `orderType` (counter, service) never derives a
   * kitchen state.
   */
  private deriveOrderStatus(
    items: OrderItem[],
    currentOrderStatus: string,
    orderType?: string | null,
  ): string | null {
    return deriveStatusFromLines(items, currentOrderStatus, orderType);
  }

  /**
   * The menu's "ready to serve" resolution for a line (item override, else
   * its category, else needs prep), stamped on the line once so a later menu
   * edit never changes an open order. ORD-1: `orderType` with no kitchen
   * (`counter`, `service`) makes every line ready to serve: never on a KOT,
   * the KDS or a station. Absent = by the menu setting, as before.
   */
  static readonly readyToServeOf = readyToServeOf;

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
    return orderItems.statusAfterAddingItems(order, newItems, allItems, derive);
  }

  /**
   * RX-21: the business's schemes running at `at` (its own zone), or none
   * when Promotions is off (no read at all, so a plain sale's statement
   * count is unchanged).
   */
  private async runningSchemes(
    businessId: BusinessId,
    outlet: SchemesOutlet | null,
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
    businessId: BusinessId,
    dto: TillPromotionsRequest,
    subtotal: number,
  ): Promise<CreatePromos> {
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
    businessId: BusinessId,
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

  /**
   * Set (or remove, `points: 0`) the points paid on an unpaid order
   * (BE-CUS-01/02). Under the order lock: the old redemption is given back
   * and the new one spent in one transaction (key `redeem:<orderId>[:<n>]`),
   * the bill is re-priced (points after the coupon/manual discount, before
   * service charge and tax), and the same points again is a no-op.
   */
  async setLoyaltyRedemption(
    businessId: BusinessId,
    orderId: OrderId,
    staffId: UserId,
    dto: SetLoyaltyRedemptionDto,
  ) {
    // CH-9: the steps live in `order/pricing/loyalty-redemption.ts`.
    return pricingOps.setLoyaltyRedemption(
      { actor: { businessId, userId: staffId }, orderId, dto },
      this.pricingDeps(),
    );
  }

  /**
   * CQ-26: put a customer of this business on an unpaid, open bill (see
   * `customer/attach-customer.ts`), under the order's lock, audited.
   */
  async attachCustomer(
    businessId: BusinessId,
    orderId: OrderId,
    staffId: UserId,
    customerId: string,
  ) {
    return attachOrderCustomer(
      { actor: { businessId, userId: staffId }, orderId, customerId },
      {
        withLockedOrder: this.withLockedOrder.bind(this),
        gateway: this.orderGateway,
      },
    );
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
    businessId: BusinessId,
    orderId: OrderId,
    staffId: UserId,
    dto: SetOrderCouponDto,
  ) {
    // CH-9: the steps live in `order/pricing/order-coupon.ts`.
    const deps = this.pricingDeps();
    const actor = { businessId, userId: staffId };
    return pricingOps.setOrderCoupon({ actor, orderId, dto }, deps);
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
    businessId: BusinessId,
    dto: QuoteOrderDto,
    actor?: OrderActor,
    extraLines?: QuoteExtraLine[],
  ): Promise<QuoteOrderResult> {
    // CH-9: the steps live in `order/pricing/quote.ts`. RX-70: an
    // estimate's hand-typed lines ride along (`extraLines`, never a body).
    return pricingOps.quoteOrder(
      { businessId, dto, actor, ...(extraLines && { extraLines }) },
      this.pricingDeps(),
    );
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
    businessId: BusinessId,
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

  /**
   * Create a till (or service-to-service) order: priced from the menu,
   * every side effect in one transaction, events after the commit.
   *
   * CH-6: the steps live in `order/create/` (`OrderCreation`): the request,
   * an idempotent replay, the outlet and offline ids, the lines, the table
   * and customer, tax, schemes, the discount approval, delivery, the bill,
   * the instant sale's payments, the rows, the transaction
   * (`create/create-tx.ts`) and the after-commit events.
   */
  async createOrder(
    businessId: BusinessId,
    staffId: UserId | null,
    staffName: string | null,
    dto: CreateOrderDto,
    context?: CreateOrderContext,
    options?: CreateOrderOptions,
  ): Promise<CreateOrderResult> {
    return new OrderCreation(this.createDeps()).run({
      businessId,
      staffId,
      staffName,
      dto,
      context,
      options,
    });
  }

  /** What the create pipeline needs from this service, bound now (spies included). */
  private createDeps(): CreateOrderDeps {
    return {
      prisma: this.prisma,
      lifecycle: this.lifecycle,
      loyalty: this.loyaltyService,
      events: this.eventEmitter,
      payments: this.payments.bind(this),
      coupons: this.coupons.bind(this),
      findOrderByIdempotencyKey: this.findOrderByIdempotencyKey.bind(this),
      replayedSale: this.replayedSale.bind(this),
      priceLines: this.priceLines.bind(this),
      priceLinesSync: this.priceLinesSync.bind(this),
      checkTillStock: this.checkTillStock.bind(this),
      resolveSalespeople: resolveSalespeople.bind(null, this.prisma),
      taxAtCapture: this.taxAtCapture.bind(this),
      resolveTax: this.resolveTax.bind(this),
      runningSchemes: this.runningSchemes.bind(this),
      applyOfflineDiscountPolicy: this.applyOfflineDiscountPolicy.bind(this),
      checkManagerApproval: this.checkManagerApproval.bind(this),
      deliveryChargeFor: this.deliveryChargeFor.bind(this),
      resolveTillPromotions: this.resolveTillPromotions.bind(this),
      previewRedemption: this.previewRedemption.bind(this),
      resolveCommissions: resolveCommissions.bind(null, this.prisma),
      resolveSalesCommissions: resolveSalesCommissions.bind(null, this.prisma),
      deriveOrderStatus: this.deriveOrderStatus.bind(this),
      orderQuotaHint: this.orderQuotaHint.bind(this),
      reconcileStock: this.reconcileStock.bind(this),
      settleInstantSaleTx: this.settleInstantSaleTx.bind(this),
      recordAppPaymentTx: OrderService.recordAppPaymentTx,
      assertInstantSaleAllowed,
      offlineIdConflict: OrderService.offlineIdConflict,
      assertLineDiscounts: OrderService.assertLineDiscounts,
      readyToServeOf: OrderService.readyToServeOf,
      underChargedStamp: OrderService.underChargedStamp,
      pricingSettings: OrderService.pricingSettings,
      appOrderRates: OrderService.appOrderRates,
      trustedCaptureAt,
      assertDiscountAllowed: pricingOps.assertDiscountAllowed,
    };
  }

  /**
   * ORD-3: the `sale` block of a replayed instant sale, rebuilt from the
   * payments the first request recorded (keyed `sale:<orderId>:<n>`), so a
   * retry after a lost response still tells the cashier the change due.
   */
  private async replayedSale(businessId: BusinessId, orderId: OrderId) {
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

  /** ORD-3: only a till's counter sale settles as it is rung up (CH-10: `create/instant-sale-guard.ts`). */
  static readonly assertInstantSaleAllowed = assertInstantSaleAllowed;

  /**
   * The order an earlier request created with this idempotency key, or null.
   * A key reused with a different body is a 409 (`IDEMPOTENCY_KEY_REUSED`).
   */
  private async findOrderByIdempotencyKey(
    businessId: BusinessId,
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
    businessId: BusinessId,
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

  /**
   * ORD-3: settle a new order in its create transaction (offline write-off,
   * tenders, and the close of an order now paid in full). CH-10: the steps
   * live in `create/instant-settle.ts`.
   */
  private settleInstantSaleTx<T extends InstantSaleSettleTx['order']>(
    tx: Prisma.TransactionClient,
    p: InstantSaleSettleTx & { order: T },
  ) {
    return settleInstantSale(tx, p, {
      payments: this.payments.bind(this),
      lifecycle: this.lifecycle,
      applyOfflinePriceAdjustmentTx:
        this.applyOfflinePriceAdjustmentTx.bind(this),
    });
  }

  /**
   * AG-02: the payment row of an app order, in its create transaction: the
   * whole total, method `aggregator`, completed. A rolled-back order leaves
   * no payment behind, and the payment can't exist without its order. No
   * drawer entry (it is not cash), no invoice number (s.9(5)), and the
   * idempotency key is the order's, so the row can only ever be written once.
   */
  static readonly recordAppPaymentTx = recordAppPaymentTx;

  /** `GET …/orders` (CH-10: `queries/order-list.ts`, filters in `order-filters.ts`). */
  async getOrders(
    businessId: BusinessId,
    options?: OrderListFilters & { limit?: number; offset?: number },
  ) {
    return queries.listOrders(this.prisma, businessId, options);
  }

  /** The Orders badges in one statement (CH-10: `queries/order-aggregates.ts`). */
  async getOrderCounts(
    businessId: BusinessId,
    opts: OrderCountsOptions,
  ): Promise<{
    pendingApproval: number;
    open: number;
    offlineReview: number | null;
  }> {
    return queries.orderCounts(this.prisma, businessId, opts);
  }

  /**
   * BE-ORD-01: count, gross, refunds and net over every order matching the
   * `GET …/orders` filters, in one SQL aggregate (CH-10:
   * `queries/order-aggregates.ts`).
   */
  async getOrdersSummary(businessId: BusinessId, filters?: OrderListFilters) {
    return queries.ordersSummary(this.prisma, businessId, filters);
  }

  /**
   * UI-4d: orders placed per business day and per hour over `from`..`to`
   * (counts only; `queries/order-activity.ts`).
   */
  async getOrderActivity(businessId: BusinessId, from: string, to: string) {
    return queries.orderActivity(this.prisma, businessId, from, to);
  }

  /** One order, its audit actors named (CH-10: `queries/order-detail.ts`). */
  async getOrderById(businessId: BusinessId, orderId: OrderId) {
    return queries.orderDetail(this.prisma, businessId, { id: orderId });
  }

  async getOrderByNumber(businessId: BusinessId, orderNumber: string) {
    return queries.orderDetail(this.prisma, businessId, { orderNumber });
  }

  /**
   * Open orders, newest first; kitchen screens leave out `pending_approval`
   * (BE-ORD-05). CH-10: `queries/active-orders.ts`.
   */
  async getActiveOrders(
    businessId: BusinessId,
    stationId?: string,
    opts?: { excludePendingApproval?: boolean },
  ) {
    return queries.activeOrders(this.prisma, businessId, stationId, opts);
  }

  // ---------------------------------------------------------------------
  // Locked order mutations
  // ---------------------------------------------------------------------

  /**
   * Run `fn` on a fresh copy of the order read under its row lock
   * (`SELECT … FOR UPDATE`, the same lock every payment writer takes). All
   * JSON read-modify-write of items/pricing happens inside, so a concurrent
   * payment, KDS status change or second edit can't interleave with it.
   * OFF-03a: `offline` is an offline command; its `sync_commands` row is
   * written in this same transaction, after the edit, so it commits or
   * rolls back with it.
   */
  private async withLockedOrder<T>(
    businessId: BusinessId,
    orderId: OrderId,
    fn: LockedOrderStep<T>,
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
   * GST (QA-1 follow-up): an order whose tax invoice is issued (numbered
   * when it was paid in full) never changes: no new lines (a recalled order
   * included), no quantity change, void, removal, discount, coupon, points
   * or merge, since each would rewrite an invoice already given to the
   * guest. More food goes on a new order (its own invoice); money back goes
   * through a refund, which issues a credit note. 409 `ORDER_INVOICE_ISSUED`.
   */
  static readonly assertInvoiceNotIssued = assertInvoiceNotIssued;

  /**
   * Edits to an order that is already fully settled (paid, or paid and part-
   * refunded) need a manager: they change what a closed bill says. The edit is
   * then re-derived through recomputeOrderPaymentState — adding items re-opens
   * it as `partial`, removing items flags the excess for refund — and audited.
   */
  private static readonly assertCanEditSettledOrder = assertCanEditSettledOrder;

  /**
   * Everything a cancelled order gives back, in the cancelling transaction
   * (BE-CUS-20): its coupon use and the points it redeemed. (A cancellable
   * order was never completed, so it has no earn to reverse; a recalled one
   * can't be cancelled.)
   */
  private async releaseOrderPromotionsTx(
    tx: Prisma.TransactionClient,
    businessId: BusinessId,
    orderId: OrderId,
    staffId: UserId | null,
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
    if (row && namesSalesperson(row)) {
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
    if (pricing?.coupon || (row && pricingOps.hasCouponLine(row))) {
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

  /**
   * Write an order's new items/pricing (plus whatever else `data` carries)
   * together with the balance and payment status re-derived from its payments
   * — one write, under the lock the caller holds. When the new total is below
   * what is held, the excess is flagged (audit trail + audit log + response
   * `refundDue`) rather than clamped away.
   */
  private writeRepricedOrder(
    tx: Prisma.TransactionClient,
    order: RepricedOrderRef,
    staffId: UserId,
    write: RepricedOrderWrite,
  ): Promise<RepricedWriteResult> {
    // CH-9: the steps live in `order/pricing/reprice-write.ts`.
    return pricingOps.writeRepricedOrder(
      { tx, order, staffId, write },
      this.pricingDeps(),
    );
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
   *
   * CH-5b: the steps live in `order/status/` (`OrderStatusTransition`), run
   * inside the one transaction `withLockedOrder` opens.
   */
  async updateOrderStatus(
    businessId: BusinessId,
    orderId: OrderId,
    staffId: UserId,
    dto: UpdateOrderStatusDto,
    actor?: OrderActor,
    opts?: UpdateOrderStatusOptions,
  ): Promise<UpdateOrderStatusResult> {
    return new OrderStatusTransition(this.statusDeps()).run({
      businessId,
      orderId,
      staffId,
      dto,
      actor,
      opts,
    });
  }

  /** What the status pipeline needs from this service, bound now (spies included). */
  private statusDeps(): OrderStatusDeps {
    return {
      withLockedOrder: this.withLockedOrder.bind(this),
      requireOrderActionApproval: this.requireOrderActionApproval.bind(this),
      releaseOrderPromotionsTx: this.releaseOrderPromotionsTx.bind(this),
      reconcileStock: this.reconcileStock.bind(this),
      settleCloseFacts,
      deliveryUnderWay,
      lineSentToKitchen: OrderService.lineSentToKitchen,
      kitchenStarted: OrderService.kitchenStarted,
      offlineStatusIsNoop: OrderService.offlineStatusIsNoop,
      lifecycle: this.lifecycle,
      loyalty: this.loyaltyService,
      events: this.eventEmitter,
    };
  }

  /** QA-5: the order's delivery holds it open (CH-10: `status/settle-close-facts.ts`). */
  static readonly deliveryUnderWay = deliveryUnderWay;

  /**
   * What `closesOnSettle` needs beyond status and balance (QA-1 follow-up).
   * CH-10: in `status/settle-close-facts.ts`.
   */
  static readonly settleCloseFacts = settleCloseFacts;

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
          items: true,
        },
      });
      if (
        !order ||
        hasBalanceDue(Number(order.balanceDue)) ||
        !closesOnSettle({
          status: order.status,
          balanceDue: Number(order.balanceDue),
          ...(await settleCloseFacts(this.prisma, event.businessId, order)),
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

  /**
   * Add a round of lines to an open order. `offline` (OFF-03a) is a round
   * replayed from a device (see `CreateOrderOptions.offline`).
   *
   * CH-8: the steps live in `order/items/` (`item-add.ts`): the idempotent
   * replay, the round priced, the transaction (`add-write.ts`) and the
   * after-commit events.
   */
  async addItemsToOrder(
    businessId: BusinessId,
    orderId: OrderId,
    staffId: UserId,
    dto: AddItemsToOrderDto,
    actor?: OrderActor,
    offline?: OfflineContext,
  ) {
    const staff = OrderService.itemActor(businessId, staffId, actor);
    return orderItems.addItemsToOrder(
      { actor: staff, orderId, dto, offline },
      this.itemsDeps(),
    );
  }

  /** CH-8: `order/items/item-quantity.ts` (fewer is a void after the KOT). */
  async updateItemQuantity(
    businessId: BusinessId,
    orderId: OrderId,
    staffId: UserId,
    dto: UpdateItemQuantityDto,
    actor?: OrderActor,
  ) {
    const deps = this.itemsDeps();
    const staff = OrderService.itemActor(businessId, staffId, actor);
    return orderItems.updateItemQuantity({ actor: staff, orderId, dto }, deps);
  }

  /**
   * Item status changes from the KDS / floor. Enforced against
   * ITEM_STATUS_TRANSITIONS: `served` and `cancelled` are terminal, so a
   * cancelled (and already re-priced) item can never be brought back for
   * free (ORD-08). Cancelling goes through cancelItem, which re-prices.
   *
   * CH-8: the steps live in `order/items/item-status.ts`.
   */
  async updateItemStatus(
    businessId: BusinessId,
    orderId: OrderId,
    staffId: UserId,
    itemId: string,
    status: ItemStatus,
  ) {
    return orderItems.updateItemStatus(
      { actor: { businessId, userId: staffId }, orderId, itemId, status },
      this.itemsDeps(),
    );
  }

  /**
   * A KDS bump of several lines. `offline` (OFF-03a) is a bump replayed from
   * a device: item status never regresses (`max(server, command)`,
   * offline-write-brief §4.6), so a bump the server is already past, or on
   * an order the server completed or cancelled, is a no-op answered
   * `replayed`, never an error.
   *
   * CH-8: the steps live in `order/items/item-status-bulk.ts`.
   */
  async bulkUpdateItemStatuses(
    businessId: BusinessId,
    orderId: OrderId,
    staffId: UserId,
    itemIds: string[],
    status: ItemStatus,
    offline?: OfflineContext,
  ) {
    const bump = { orderId, itemIds, status, offline };
    return orderItems.bulkUpdateItemStatuses(
      { ...bump, actor: { businessId, userId: staffId } },
      this.itemsDeps(),
    );
  }

  /** CH-8: `order/items/item-remove.ts` (never the last live line). */
  async removeItemFromOrder(
    businessId: BusinessId,
    orderId: OrderId,
    staffId: UserId,
    itemId: string,
    actor?: OrderActor,
  ) {
    return orderItems.removeItemFromOrder(
      {
        actor: OrderService.itemActor(businessId, staffId, actor),
        orderId,
        itemId,
      },
      this.itemsDeps(),
    );
  }

  /**
   * Void a line. `offline` (OFF-03a) is a void replayed from a device:
   * voiding a line that is already cancelled is the same end state
   * (`replayed`); a line served on the server meanwhile is refused; a void
   * after the KOT needs the grant's `voidAfterKot` (MANAGER+) or a valid
   * offline approval (§4.5).
   *
   * CH-8: the steps live in `order/items/item-cancel.ts`: the offline
   * replay's rules, the online rules and approval, the line cancelled and
   * re-priced, the last line cancelling the order, the after-commit events.
   */
  async cancelItem(
    businessId: BusinessId,
    orderId: OrderId,
    staffId: UserId,
    itemId: string,
    dto: CancelItemDto,
    actor?: OrderActor,
    offline?: OfflineContext,
  ) {
    const input = { orderId, itemId, dto, offline };
    const staff = OrderService.itemActor(businessId, staffId, actor);
    return orderItems.cancelItem({ ...input, actor: staff }, this.itemsDeps());
  }

  /** The staff user editing lines, and the member whose role the rules read. */
  private static itemActor(
    businessId: BusinessId,
    userId: UserId,
    member: OrderActor | undefined,
  ): orderItems.ItemActor {
    return { businessId, userId, member };
  }

  /** What the item lifecycle needs from this service, bound now (spies included). */
  private itemsDeps(): orderItems.OrderItemsDeps {
    return {
      prisma: this.prisma,
      events: this.eventEmitter,
      gateway: this.orderGateway,
      lifecycle: this.lifecycle,
      consumption: this.orderConsumption,
      withLockedOrder: this.withLockedOrder.bind(this),
      withStock: this.withStock.bind(this),
      writeRepricedOrder: this.writeRepricedOrder.bind(this),
      repriceFrom: this.repriceFrom.bind(this),
      deriveOrderStatus: this.deriveOrderStatus.bind(this),
      requireOrderActionApproval: this.requireOrderActionApproval.bind(this),
      priceLines: this.priceLines.bind(this),
      priceLinesSync: this.priceLinesSync.bind(this),
      checkTillStock: this.checkTillStock.bind(this),
      taxAtCapture: this.taxAtCapture.bind(this),
      resolveTax: this.resolveTax.bind(this),
      closeWhenSettled: this.closeWhenSettled.bind(this),
      roundItemsWithoutSaleFields: OrderService.roundItemsWithoutSaleFields,
      assertInvoiceNotIssued: OrderService.assertInvoiceNotIssued,
      assertCanEditSettledOrder: OrderService.assertCanEditSettledOrder,
      assertLineDiscountShareKept,
      statusAfterAddingItems: OrderService.statusAfterAddingItems,
      lineSentToKitchen: OrderService.lineSentToKitchen,
      kitchenStarted: OrderService.kitchenStarted,
      offlineIdConflict: OrderService.offlineIdConflict,
      readyToServeOf: OrderService.readyToServeOf,
      underChargedStamp: OrderService.underChargedStamp,
      pricingSettings: OrderService.pricingSettings,
    };
  }

  /**
   * Move an open order to another table. LAN-02: `offline` is a transfer a
   * till captured while the outlet hub was authority (offline-write-brief
   * §10.4), applied under the order's lock with its `sync_commands` row in
   * the same transaction; a replay of a transfer already in effect is a
   * no-op.
   *
   * CH-7: the steps live in `order/table-ops/order-transfer.ts`.
   */
  async transferOrder(
    businessId: BusinessId,
    orderId: OrderId,
    staffId: UserId,
    dto: TransferOrderDto,
    offline?: OfflineContext,
  ) {
    return tableOps.transferOrder(
      { actor: { businessId, userId: staffId }, orderId, dto, offline },
      this.tableOpsDeps(),
    );
  }

  /**
   * Merge the source order into the target and cancel the source. LAN-02:
   * `offline` is a merge a till captured while the outlet hub was authority
   * (offline-write-brief §10.4): the same checks as online (both open, the
   * source unpaid), its `sync_commands` row commits with the merge, and a
   * replay of a merge already in effect is a no-op.
   *
   * CH-7: the steps live in `order/table-ops/order-merge.ts`.
   */
  async mergeOrders(
    businessId: BusinessId,
    targetOrderId: OrderId,
    staffId: UserId,
    dto: MergeOrderDto,
    offline?: OfflineContext,
  ) {
    const deps = this.tableOpsDeps();
    const actor = { businessId, userId: staffId };
    return tableOps.mergeOrders({ actor, targetOrderId, dto, offline }, deps);
  }

  /**
   * Split some lines off onto a new order at another table (every line
   * moving is a transfer). CH-7: the steps live in
   * `order/table-ops/order-split.ts`.
   */
  async splitOrder(
    businessId: BusinessId,
    orderId: OrderId,
    staffId: UserId,
    staffName: string,
    dto: SplitOrderDto,
  ) {
    return tableOps.splitOrder(
      { actor: { businessId, userId: staffId, name: staffName }, orderId, dto },
      this.tableOpsDeps(),
    );
  }

  /** What the table operations need from this service, bound now (spies included). */
  private tableOpsDeps(): tableOps.OrderTableOpsDeps {
    return {
      prisma: this.prisma,
      withLockedOrder: this.withLockedOrder.bind(this),
      releaseOrderPromotionsTx: this.releaseOrderPromotionsTx.bind(this),
      repriceFrom: this.repriceFrom.bind(this),
      writeRepricedOrder: this.writeRepricedOrder.bind(this),
      deriveOrderStatus: this.deriveOrderStatus.bind(this),
      statusAfterAddingItems: OrderService.statusAfterAddingItems,
      assertInvoiceNotIssued: OrderService.assertInvoiceNotIssued,
      lifecycle: this.lifecycle,
      gateway: this.orderGateway,
      events: this.eventEmitter,
    };
  }

  /**
   * Apply (replace) the order discount on an open bill. OFF-03a: `offline`
   * is a discount replayed from a device; offline, the grant's caps and a
   * manager's device-PIN approval replace the approval token (§9).
   *
   * CH-9: the steps live in `order/pricing/apply-discount.ts`.
   */
  async applyDiscount(
    businessId: BusinessId,
    orderId: OrderId,
    staffId: UserId,
    dto: ApplyDiscountDto,
    actor?: OrderActor,
    offline?: OfflineContext,
  ) {
    return pricingOps.applyDiscount(
      {
        actor: { businessId, userId: staffId },
        orderId,
        dto,
        caller: actor,
        offline,
      },
      this.pricingDeps(),
    );
  }

  /** What the pricing routes need from this service, bound now (spies included). */
  private pricingDeps(): pricingOps.OrderPricingDeps {
    return {
      prisma: this.prisma,
      loyalty: this.loyaltyService,
      gateway: this.orderGateway,
      logger: this.logger,
      coupons: this.coupons.bind(this),
      withLockedOrder: this.withLockedOrder.bind(this),
      repriceFrom: this.repriceFrom.bind(this),
      writeRepricedOrder: this.writeRepricedOrder.bind(this),
      releaseOrderPromotionsTx: this.releaseOrderPromotionsTx.bind(this),
      syncSalesCommissionsTx,
      checkManagerApproval: this.checkManagerApproval.bind(this),
      applyOfflineDiscountPolicy: this.applyOfflineDiscountPolicy.bind(this),
      priceLines: this.priceLines.bind(this),
      resolveTax: this.resolveTax.bind(this),
      runningSchemes: this.runningSchemes.bind(this),
      deliveryChargeFor: this.deliveryChargeFor.bind(this),
      resolveTillPromotions: this.resolveTillPromotions.bind(this),
      previewRedemption: this.previewRedemption.bind(this),
      assertLineDiscounts: OrderService.assertLineDiscounts,
      pricingSettings: OrderService.pricingSettings,
      appOrderRates: OrderService.appOrderRates,
      assertInvoiceNotIssued: OrderService.assertInvoiceNotIssued,
      assertCanEditSettledOrder: OrderService.assertCanEditSettledOrder,
    };
  }

  /** The table's open bills (QA P3-6). CH-10: `queries/table-orders.ts`. */
  async getOrdersByTable(businessId: BusinessId, tableId: string) {
    return queries.tableOrders(this.prisma, businessId, tableId);
  }

  /** Reporting windows are bounded (CH-10: `queries/stats-window.ts`). */
  static readonly assertWindow = queries.assertWindow;

  /**
   * The sales register for `orders/export` (BE-ANA-16), 413
   * `EXPORT_TOO_LARGE` above the cap. CH-10: `queries/order-stats.ts`.
   */
  async exportSales(
    businessId: BusinessId,
    from: string | undefined,
    to: string | undefined,
  ): Promise<{
    rows: SalesRegisterRow[];
    timeZone: string;
    range: FinanceRange;
  }> {
    return queries.exportSalesRegister(this.prisma, businessId, { from, to });
  }

  /** One audit row per sales export: who, which range, how many rows. */
  recordSalesExport(e: FinanceExportAudit): Promise<void> {
    return recordExportAudit(this.prisma, e);
  }

  /** Order counts and net sales for a day or period (CH-10: `queries/order-stats.ts`). */
  async getOrderStats(businessId: BusinessId, date?: string, period?: string) {
    return queries.orderStats(this.prisma, businessId, { date, period });
  }

  /** Top items over the last `days` business days (default 5 items, 7 days). */
  async getTopSellingItems(
    businessId: BusinessId,
    limit?: number,
    days?: number,
  ) {
    return queries.topSellingItems(this.prisma, businessId, {
      limit: limit === undefined ? 5 : limit,
      days: days === undefined ? 7 : days,
    });
  }

  /** Orders by hour over the last `days` business days (default 7). */
  async getPeakHours(businessId: BusinessId, days?: number) {
    const window = days === undefined ? 7 : days;
    return queries.peakHours(this.prisma, businessId, window);
  }

  /** Net sales per business day over the last `days` days (default 30). */
  async getRevenueTrends(businessId: BusinessId, days?: number) {
    const window = days === undefined ? 30 : days;
    return queries.revenueTrends(this.prisma, businessId, window);
  }

  /** Soft-delete an order with no money or invoice (CH-10: `status/soft-delete.ts`). */
  async softDelete(
    businessId: BusinessId,
    orderId: OrderId,
    staffId: UserId,
    context?: SoftDeleteContext,
  ) {
    return softDeleteOrder(
      { businessId, orderId, staffId, context },
      { prisma: this.prisma, withLockedOrder: this.withLockedOrder.bind(this) },
    );
  }

  /**
   * A KOT print (BE-POS-04): the kitchen lines not on a ticket yet, as the
   * order's next round (CQ-2), audited as `order.kot_printed`. With nothing
   * new (another device printed them, a retry) it is recorded and answered
   * as a reprint of every line, so two tills can't both claim one print.
   */
  async printKot(
    businessId: BusinessId,
    orderId: OrderId,
    staffId: UserId,
    offline?: OfflineContext,
    kot?: OfflineKotPrint,
  ) {
    const req = { businessId, orderId, staffId, offline, kot };
    return this.recordKotPrint({ ...req, reprint: false });
  }

  /** A KOT reprint, audited as `order.kot_reprinted`. */
  async reprintKot(
    businessId: BusinessId,
    orderId: OrderId,
    staffId: UserId,
    offline?: OfflineContext,
    kot?: OfflineKotPrint,
  ) {
    const req = { businessId, orderId, staffId, offline, kot };
    return this.recordKotPrint({ ...req, reprint: true });
  }

  /** CH-10: the locked stamp and the KOT payload live in `order/kot/`. */
  private recordKotPrint(req: KotPrintRequest) {
    return kotOps.recordKotPrint(req, {
      prisma: this.prisma,
      lifecycle: this.lifecycle,
      withLockedOrder: this.withLockedOrder.bind(this),
      gateway: this.orderGateway,
    });
  }

  /**
   * The per-order receipt (BE-POS-07): the whole bill and every payment on
   * it, from stored server figures. No customer data. CH-10:
   * `receipt/order-receipt-data.ts`.
   */
  async getOrderReceipt(businessId: BusinessId, orderId: OrderId) {
    return receiptOps.orderReceiptData(this.prisma, businessId, orderId);
  }

  /**
   * BE-ORD-08 Recall: reopen an order completed within the last
   * {@link RECALL_WINDOW_MINUTES} minutes back to `ready` (food sent back,
   * wrong bag, bumped by mistake). MANAGER+ anywhere; a STAFF member only
   * from the kitchen display (`source: 'kds'`) of a business that has it on.
   * The write is conditional on the order still being the completion we
   * read, so a second recall (or anything else) is a 409. Audited on the
   * order and in the audit log. Inventory isn't deducted again when it is
   * completed a second time; money is untouched. `now` defaults to the
   * clock. CH-5b: the steps live in `order/status/order-recall.ts`.
   */
  async recallOrder(
    businessId: BusinessId,
    orderId: OrderId,
    staffId: UserId,
    opts: RecallOrderOptions,
    actor?: OrderActor,
    now?: Date,
  ) {
    return new OrderRecall({
      prisma: this.prisma,
      withLockedOrder: this.withLockedOrder.bind(this),
      lifecycle: this.lifecycle,
      events: this.eventEmitter,
    }).run({
      businessId,
      orderId,
      staffId,
      opts,
      actor,
      now: now ?? new Date(),
    });
  }

  /** Accept a `pending_approval` order (QR or online). MANAGER+ (BE-29). */
  async acceptQrOrder(
    businessId: BusinessId,
    orderId: OrderId,
    staffId: UserId,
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
  async autoAcceptQrRound(businessId: BusinessId, orderId: OrderId) {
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
    businessId: BusinessId,
    orderId: OrderId,
    staffId: UserId,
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
  async cancelByCustomer(businessId: BusinessId, orderId: OrderId) {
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
    businessId: BusinessId,
    orderId: OrderId,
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

  /** The ESC/POS receipt. CH-10: the sections live in `order/receipt/`. */
  async getThermalReceiptData(
    businessId: BusinessId,
    orderId: OrderId,
  ): Promise<Buffer> {
    return receiptOps.thermalReceipt(
      { businessId, orderId },
      { prisma: this.prisma, printService: this.printService },
    );
  }
}
