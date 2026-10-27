import { enqueueAccounting } from 'src/lib/accounting';
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import { Cron } from '@nestjs/schedule';
import { CronLock } from 'src/lib/locks';
import {
  assertStaffPlanFeature,
  businessFeatureGranted,
  loadGuestFeatureState,
} from 'src/lib/billing';
import { PrismaService } from 'src/modules/prisma';
import {
  canApprovePurchaseOrder,
  canCloseLineShort,
  canOverrideReceiptCost,
  formatGoodsReceiptNumber,
  canSeeStockCost,
  formatPurchaseOrderNumber,
  isPurchaseGstRate,
  PURCHASE_HSN_PATTERN,
  purchaseOrderNeedsApproval,
  PURCHASE_ORDER_STATUSES,
  RECEIVE_OVER_REASONS,
  RECEIVE_SHORT_REASONS,
  STANDARD_UNITS,
  type BaseUnit,
  type PurchaseOrderSource,
  type PurchaseOrderStatus,
} from '@ocopus/domain';
import {
  dec,
  exceedsReceiptCost,
  landedUnitCostBase,
  receiptCostCeilingOf,
  receiveVariancePct,
  receiveVerdict,
  roundCost,
  roundMoney,
  roundPrice,
  roundQty,
  unitFactor,
  ZERO,
  type Decimal,
} from 'src/lib/inventory';
import {
  isUniqueViolation,
  requestFingerprint,
} from 'src/lib/common/utils/idempotency.util';
import {
  formatDateOnlyInTz,
  isValidTimeZone,
} from 'src/lib/common/utils/date.util';
import { emitCatalogStockState } from 'src/lib/events/inventory.events';
import {
  loadInventoryFlags,
  postMovements,
  StockAvailabilityService,
} from 'src/modules/inventory';
import { readItemsPage, readPricingMenu } from 'src/modules/catalog';
import { SupplierService } from './supplier.service';
import {
  chargesOf,
  goodsReceiptView,
  invoiceDateOf,
  assertReceiptSize,
  landedShares,
  loadCatalogLines,
  nextGoodsReceiptNumber,
  postedUnitCostBase,
  RECEIPT_INCLUDE,
  type LoadedReceipt,
} from './goods-receipt-core';
import {
  catalogLineDescription,
  findStockRecipe,
  hsnOf,
  stockLinkOf,
  type CatalogLineRef,
  type PoCatalogItem,
  type ResolvedCatalogLine,
} from './po-catalog-lines';
import {
  defaultPurchaseGstRate,
  lineGstHeads,
  purchaseHeadsSupply,
  purchaseSupplyType,
  purchaseTaxContextOf,
  purchaseTotals,
  type PurchaseSupplyType,
  type PurchaseTaxContext,
  type PurchaseTotals,
} from './purchase-tax';
import {
  DATE_KEY,
  type AutoReorderRuleDto,
  type CreateAutoReorderRuleDto,
  type CreatePurchaseOrderDto,
  type CreatePurchaseOrderItemDto,
  type PoCatalogGridResponseDto,
  type PoCatalogItemDto,
  type PoGridStockDto,
  type PurchaseOrderDto,
  type PurchaseOrderLineDto,
  type PurchaseReceiptDto,
  type ReceiveItemsDto,
  type UpdatePurchaseOrderDto,
} from './dto';

const PO_STATUSES = PURCHASE_ORDER_STATUSES;
const OPEN_FOR_RECEIVE = [PO_STATUSES.SENT, PO_STATUSES.PARTIALLY_RECEIVED];
/** Statuses a PO can be cancelled from. */
const CANCELLABLE = [
  PO_STATUSES.DRAFT,
  PO_STATUSES.PENDING_APPROVAL,
  PO_STATUSES.SENT,
  PO_STATUSES.PARTIALLY_RECEIVED,
];

export interface PurchaseActor {
  userId: string;
  name: string;
  /** Business role; null/undefined = system or an agent (see `canSeeCost`). */
  role?: string | null;
  /** Overrides the role for cost visibility (agents: `inventory:view_cost`). */
  canSeeCost?: boolean;
  context?: { ipAddress?: string; userAgent?: string };
}

const PO_INCLUDE = {
  supplier: {
    select: {
      id: true,
      name: true,
      status: true,
      email: true,
      phone: true,
      stateCode: true,
      taxId: true,
    },
  },
  items: {
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    include: {
      inventoryItem: {
        select: {
          id: true,
          name: true,
          sku: true,
          displayUnit: true,
          baseUnit: true,
          isActive: true,
          trackStock: true,
        },
      },
    },
  },
} satisfies Prisma.PurchaseOrderInclude;

const RECEIPTS_INCLUDE = {
  receipts: {
    orderBy: { receivedAt: 'desc' },
    include: RECEIPT_INCLUDE,
  },
} satisfies Prisma.PurchaseOrderInclude;

type LoadedPo = Prisma.PurchaseOrderGetPayload<{ include: typeof PO_INCLUDE }>;

/** No role = the system or an owner-scoped agent: sees costs. */
const seesCost = (actor: Pick<PurchaseActor, 'role' | 'canSeeCost'>): boolean =>
  actor.canSeeCost ?? (actor.role == null ? true : canSeeStockCost(actor.role));

/** A resolved line for a nested `items.create` (the tenant comes from the PO). */
const nested = <T extends { businessId: string }>(
  l: T,
): Omit<T, 'businessId'> => {
  const { businessId, ...rest } = l;
  void businessId;
  return rest;
};

/** A line to resolve: a DTO line, or an internal one with a Decimal quantity. */
type PoLineInput = Omit<CreatePurchaseOrderItemDto, 'quantity'> & {
  quantity: number | Decimal;
};

/** The most one PO may total (the `total_amount` column, 14,2). */
const MAX_PO_TOTAL = '999999999999.99';

const dateKey = (d: Date | null): string | null =>
  d ? d.toISOString().slice(0, 10) : null;

const money = (v: unknown, canSeeCost: boolean): string | null =>
  canSeeCost ? dec((v ?? 0) as string).toFixed(2) : null;

/** The PO columns of a set of totals (strings for Prisma). */
const amountsOf = (t: PurchaseTotals) => ({
  totalAmount: t.total.toFixed(2),
  taxableAmount: t.taxable.toFixed(2),
  cgstAmount: t.cgst.toFixed(2),
  sgstAmount: t.sgst.toFixed(2),
  igstAmount: t.igst.toFixed(2),
});

const tooLarge = () =>
  new UnprocessableEntityException({
    code: 'INVENTORY_ITEM_INVALID',
    message: 'This order is too large for one purchase order. Split it.',
    details: { field: 'items' },
  });

const taxInvalid = (index: number, field: string, message: string) =>
  new UnprocessableEntityException({
    code: 'PO_TAX_INVALID',
    message,
    details: { index, field },
  });

/** What a line's tax is worked out against (RX-03). */
interface LinePricing {
  tax: PurchaseTaxContext;
  /** The supply the heads split on (`purchaseHeadsSupply`): none for an unregistered supplier. */
  supply: PurchaseSupplyType | null;
  /** The order date (business-tz calendar date at UTC midnight). */
  orderDate: Date;
}

type CatalogDb = Prisma.TransactionClient;

/**
 * Purchase orders and receiving (inventory-brief §5.7, PRD 09 §5.3,
 * BE-INV-01, -02, -14..18, -31). Every query is scoped by `businessId`;
 * every quantity and ₹ is `Prisma.Decimal`; totals are the server's. A
 * receive is one transaction under the PO row lock: lines judged against
 * the receiving tolerance on their cumulative total, stock through the
 * ledger (weighted average at the actual cost, BE-INV-15), a receipt row
 * per receive keyed by the client's idempotency key.
 */
@Injectable()
export class PurchaseOrderService {
  private readonly logger = new Logger(PurchaseOrderService.name);

  constructor(
    private prisma: PrismaService,
    private readonly availability: StockAvailabilityService,
    private readonly eventEmitter: EventEmitter2,
    private readonly suppliers: SupplierService,
  ) {}

  // ── Views ────────────────────────────────────────────────────────────

  private static lineView(
    l: LoadedPo['items'][number],
    canSeeCost: boolean,
  ): PurchaseOrderLineDto {
    const ordered = dec(l.qtyBase);
    const received = dec(l.receivedBase);
    const remaining = Prisma.Decimal.max(ordered.sub(received), ZERO);
    return {
      id: l.id,
      inventoryItemId: l.inventoryItemId,
      name: l.inventoryItem.name,
      sku: l.inventoryItem.sku,
      baseUnit: l.inventoryItem.baseUnit as BaseUnit,
      displayUnit: l.inventoryItem.displayUnit,
      itemActive: l.inventoryItem.isActive,
      trackStock: l.inventoryItem.trackStock,
      unit: l.unit ?? l.inventoryItem.displayUnit,
      factorBase: dec(l.factorBase ?? 1).toFixed(6),
      quantity: dec(l.quantity).toFixed(3),
      qtyBase: ordered.toFixed(3),
      receivedQuantity: dec(l.receivedQuantity).toFixed(3),
      receivedBase: received.toFixed(3),
      remainingBase: remaining.toFixed(3),
      variancePct: received.gt(0)
        ? receiveVariancePct(ordered, received).toFixed(2)
        : null,
      closed: l.closedAt !== null,
      closedShort: l.closedShort,
      closeReason: l.closeReason,
      closeNote: l.closeNote,
      unitPrice: canSeeCost ? dec(l.unitPrice).toFixed(4) : null,
      lineTotal: canSeeCost
        ? roundMoney(dec(l.quantity).mul(dec(l.unitPrice))).toFixed(2)
        : null,
      catalogItemId: l.catalogItemId ?? null,
      variantId: l.variantId ?? null,
      description: l.description ?? null,
      hsnCode: l.hsnCode ?? null,
      gstRate: dec(l.gstRate ?? 0).toFixed(2),
      taxableValue: money(
        l.taxableValue ?? roundMoney(dec(l.quantity).mul(dec(l.unitPrice))),
        canSeeCost,
      ),
      cgstAmount: money(l.cgstAmount, canSeeCost),
      sgstAmount: money(l.sgstAmount, canSeeCost),
      igstAmount: money(l.igstAmount, canSeeCost),
    };
  }

  private static poView(
    po: LoadedPo,
    canSeeCost: boolean,
    receipts: LoadedReceipt[] = [],
    receivedValue: Decimal | null = null,
  ): PurchaseOrderDto {
    const lines = po.items.map((l) =>
      PurchaseOrderService.lineView(l, canSeeCost),
    );
    return {
      id: po.id,
      number: po.number,
      orderNumber: po.orderNumber,
      status: po.status as PurchaseOrderStatus,
      source: po.source as PurchaseOrderSource,
      supplier: po.supplier
        ? {
            id: po.supplier.id,
            name: po.supplier.name,
            status: po.supplier.status === 'inactive' ? 'inactive' : 'active',
            email: po.supplier.email ?? null,
            phone: po.supplier.phone ?? null,
            stateCode: po.supplier.stateCode ?? null,
            taxId: po.supplier.taxId ?? null,
          }
        : null,
      orderDate: dateKey(po.orderDate)!,
      expectedDate: dateKey(po.expectedDate),
      notes: po.notes,
      totalAmount: canSeeCost ? dec(po.totalAmount).toFixed(2) : null,
      taxableAmount: money(po.taxableAmount ?? po.totalAmount, canSeeCost),
      cgstAmount: money(po.cgstAmount, canSeeCost),
      sgstAmount: money(po.sgstAmount, canSeeCost),
      igstAmount: money(po.igstAmount, canSeeCost),
      supplyType:
        po.supplyType === 'inter' || po.supplyType === 'intra'
          ? po.supplyType
          : null,
      placeOfSupply: po.placeOfSupply ?? null,
      supplierStateCode: po.supplierStateCode ?? null,
      approval: {
        requestedAt: po.approvalRequestedAt?.toISOString() ?? null,
        requestedBy: po.approvalRequestedBy ?? null,
        approvedAt: po.approvedAt?.toISOString() ?? null,
        approvedBy: po.approvedBy ?? null,
        rejectedAt: po.rejectedAt?.toISOString() ?? null,
        rejectedBy: po.rejectedBy ?? null,
        rejectionNote: po.rejectionNote ?? null,
      },
      receivedValue:
        canSeeCost && receivedValue ? receivedValue.toFixed(2) : null,
      lineCount: lines.length,
      closedLineCount: lines.filter((l) => l.closed).length,
      createdBy: po.createdBy,
      createdAt: po.createdAt.toISOString(),
      updatedAt: po.updatedAt.toISOString(),
      sentAt: po.sentAt?.toISOString() ?? null,
      cancelledAt: po.cancelledAt?.toISOString() ?? null,
      lines,
      receipts: receipts.map((r) => goodsReceiptView(r, canSeeCost)),
    };
  }

  // ── Helpers ──────────────────────────────────────────────────────────

  /** The business's time zone and purchase tax context (RX-03), one read. */
  private async contextOf(
    businessId: string,
  ): Promise<{ timeZone: string; tax: PurchaseTaxContext }> {
    const row = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { timezone: true, settings: true },
    });
    return {
      timeZone:
        row?.timezone && isValidTimeZone(row.timezone) ? row.timezone : 'UTC',
      tax: purchaseTaxContextOf(row?.settings),
    };
  }

  /**
   * The supplier's GST state code (RX-02) and GSTIN, scoped to the business;
   * null without a supplier.
   */
  private async supplierTaxOf(
    db: Pick<Prisma.TransactionClient, 'supplier'>,
    businessId: string,
    supplierId: string | null | undefined,
  ): Promise<{ stateCode: string | null; taxId: string | null } | null> {
    if (!supplierId) return null;
    const s = await db.supplier.findFirst({
      where: { id: supplierId, businessId },
      select: { stateCode: true, taxId: true },
    });
    return s
      ? { stateCode: s.stateCode ?? null, taxId: s.taxId ?? null }
      : null;
  }

  /**
   * Catalog lines -> their stock items (RX-03): the items as the outlet's
   * menu serves them (archived and hidden are absent) and their stock-link
   * recipes, both scoped to the business.
   */
  protected async catalogLinesOf(
    db: CatalogDb,
    businessId: string,
    refs: ReadonlyArray<CatalogLineRef & { index: number }>,
  ): Promise<Map<number, ResolvedCatalogLine>> {
    return loadCatalogLines(db, businessId, refs);
  }

  /**
   * A business-tz calendar date from `YYYY-MM-DD` (as is) or an ISO instant
   * (read in the business's zone, BE-INV-31), as the `@db.Date` value.
   */
  private static dateOf(input: string, timeZone: string, field: string): Date {
    const s = input.trim();
    let key: string | null = null;
    if (DATE_KEY.test(s)) key = s;
    else {
      const t = new Date(s);
      if (!Number.isNaN(t.getTime())) key = formatDateOnlyInTz(t, timeZone);
    }
    const d = key ? new Date(`${key}T00:00:00.000Z`) : null;
    if (!d || Number.isNaN(d.getTime()) || dateKey(d) !== key) {
      throw new UnprocessableEntityException({
        code: 'PO_DATES_INVALID',
        message: 'Enter a calendar date.',
        details: { field },
      });
    }
    return d;
  }

  private static assertDates(order: Date, expected: Date | null) {
    if (expected && expected < order) {
      throw new UnprocessableEntityException({
        code: 'PO_DATES_INVALID',
        message: 'The expected date can’t be before the order date.',
        details: { field: 'expectedDate' },
      });
    }
  }

  /**
   * Validate lines against this tenant's active items (BE-INV-02: one query,
   * the first miss is a 422 naming its index), resolve each line's purchase
   * unit and price, and compute the server's totals.
   */
  private async resolveLines(
    db: Pick<Prisma.TransactionClient, 'inventoryItem'> & Partial<CatalogDb>,
    businessId: string,
    items: readonly PoLineInput[],
    pricing: LinePricing,
  ) {
    const refs: Array<CatalogLineRef & { index: number }> = [];
    items.forEach((it, index) => {
      if (!!it.inventoryItemId === !!it.catalogItemId) {
        throw new UnprocessableEntityException({
          code: 'PO_CATALOG_ITEM_INVALID',
          message: 'Each line orders one stock item or one catalog product.',
          details: { index, reason: 'one_of' },
        });
      }
      if (it.variantId && !it.catalogItemId) {
        throw new UnprocessableEntityException({
          code: 'PO_CATALOG_ITEM_INVALID',
          message: 'A variant needs its product. Pick it again.',
          details: { index, reason: 'variant_without_item' },
        });
      }
      if (it.catalogItemId) {
        refs.push({
          index,
          catalogItemId: it.catalogItemId,
          variantId: it.variantId ?? null,
        });
      }
    });
    const catalog = refs.length
      ? await this.catalogLinesOf(db as CatalogDb, businessId, refs)
      : new Map<number, ResolvedCatalogLine>();
    const stockId = (it: PoLineInput, index: number): string =>
      it.inventoryItemId ?? catalog.get(index)!.inventoryItemId;
    const ids = [...new Set(items.map((it, i) => stockId(it, i)))];
    const found = await db.inventoryItem.findMany({
      where: { id: { in: ids }, businessId, isActive: true },
      select: {
        id: true,
        baseUnit: true,
        displayUnit: true,
        avgCostBase: true,
        units: {
          select: { name: true, factorBase: true, isPurchaseDefault: true },
        },
      },
    });
    const byId = new Map(found.map((f) => [f.id, f]));
    const seen = new Set<string>();
    const priced: Array<
      { taxable: Decimal } & ReturnType<typeof lineGstHeads>
    > = [];
    const lines = items.map((it, index) => {
      const cat = catalog.get(index) ?? null;
      const inventoryItemId = stockId(it, index);
      const item = byId.get(inventoryItemId);
      if (!item) {
        throw new UnprocessableEntityException({
          code: 'INVENTORY_ITEM_INVALID',
          message:
            'A line names an item that is not in your inventory. Pick it again.',
          details: { index },
        });
      }
      if (seen.has(inventoryItemId)) {
        throw new UnprocessableEntityException({
          code: 'INVENTORY_ITEM_INVALID',
          message: 'The same item is on this order twice. Combine the lines.',
          details: { index, reason: 'duplicate' },
        });
      }
      seen.add(inventoryItemId);
      const baseUnit = item.baseUnit as BaseUnit;
      const purchaseDefault = item.units.find((u) => u.isPurchaseDefault);
      const unit = (
        it.unit?.trim() ||
        purchaseDefault?.name ||
        item.displayUnit
      ).trim();
      const factor = unitFactor(unit, baseUnit, item.units);
      if (!factor) {
        throw new UnprocessableEntityException({
          code: 'UNIT_INCOMPATIBLE',
          message: `${unit} isn’t a unit of this item. Pick one of its units.`,
          details: { index, field: 'unit' },
        });
      }
      const custom = item.units.find(
        (u) => u.name.trim().toLowerCase() === unit.toLowerCase(),
      );
      const qty = roundQty(dec(it.quantity));
      if (roundQty(qty.mul(factor)).lte(0)) {
        throw new UnprocessableEntityException({
          code: 'UNIT_INCOMPATIBLE',
          message: 'That quantity is too small for this unit.',
          details: { index, field: 'quantity' },
        });
      }
      const price =
        it.unitPrice != null
          ? roundPrice(dec(it.unitPrice))
          : roundPrice(dec(item.avgCostBase).mul(factor));
      const qtyBase = roundQty(qty.mul(factor));
      const taxable = roundMoney(qty.mul(price));

      // HSN: as given (validated), else the catalog item's.
      let hsn: string | null = cat?.hsn ?? null;
      if (it.hsnCode != null && it.hsnCode.trim() !== '') {
        const h = it.hsnCode.replace(/\s/g, '');
        if (!PURCHASE_HSN_PATTERN.test(h)) {
          throw taxInvalid(
            index,
            'hsnCode',
            'An HSN code is 4, 6 or 8 digits.',
          );
        }
        hsn = h;
      }
      // GST rate: as given (a GST rate, on a GST business), else the catalog
      // item's under the rate rules; a stock-item line defaults to none.
      let rate: Decimal = ZERO;
      if (it.gstRate != null) {
        if (!isPurchaseGstRate(Number(it.gstRate))) {
          throw taxInvalid(index, 'gstRate', 'Pick a GST rate (0, 5, 18 … %).');
        }
        if (Number(it.gstRate) > 0 && !pricing.tax.gst) {
          throw taxInvalid(
            index,
            'gstRate',
            'This business isn’t on GST. Leave the GST rate empty.',
          );
        }
        rate = dec(it.gstRate);
      } else if (cat) {
        rate = dec(
          defaultPurchaseGstRate(
            pricing.tax,
            {
              hsn,
              taxCategory: cat.taxCategory,
              customTaxRate: cat.customTaxRate,
              // The slab is per piece: base units for a counted item.
              quantity: baseUnit === 'pc' ? qtyBase : qty,
              taxable,
            },
            pricing.orderDate,
          ),
        );
      }
      // Split on the rate as stored (2 dp), so a re-split at send matches.
      rate = rate.toDecimalPlaces(2);
      const heads = lineGstHeads(taxable, rate, pricing.supply);
      priced.push({ taxable, ...heads });
      return {
        businessId,
        inventoryItemId: item.id,
        catalogItemId: cat?.catalogItemId ?? null,
        variantId: cat?.variantId ?? null,
        description: cat?.description ?? null,
        hsnCode: hsn,
        gstRate: rate.toFixed(2),
        taxableValue: taxable.toFixed(2),
        cgstAmount: heads.cgst.toFixed(2),
        sgstAmount: heads.sgst.toFixed(2),
        igstAmount: heads.igst.toFixed(2),
        quantity: qty.toFixed(3),
        unitPrice: price.toFixed(4),
        receivedQuantity: '0',
        unit: custom
          ? custom.name
          : STANDARD_UNITS[unit.toLowerCase()]
            ? unit.toLowerCase()
            : unit,
        factorBase: factor.toFixed(6),
        qtyBase: qtyBase.toFixed(3),
        sortOrder: index,
      };
    });
    const totals = purchaseTotals(priced);
    if (totals.total.gt(MAX_PO_TOTAL)) throw tooLarge();
    return { lines, totals, amounts: amountsOf(totals) };
  }

  /**
   * Re-split the stored lines' GST for the PO's supplier (RX-03): after the
   * supplier changes, and when it is sent (the supplier's state may have
   * changed since the draft). Taxable values and rates stay as stored; only
   * the heads move. Returns the PO columns to write.
   */
  private async retax(
    tx: Prisma.TransactionClient,
    businessId: string,
    poId: string,
    tax: PurchaseTaxContext,
    supplierId: string | null,
  ) {
    const supplier = await this.supplierTaxOf(tx, businessId, supplierId);
    const supplierStateCode = supplier?.stateCode ?? null;
    const supply = purchaseSupplyType(tax, supplierStateCode);
    const headsSupply = purchaseHeadsSupply(supply, supplier);
    const lines = await tx.purchaseOrderItem.findMany({
      where: { purchaseOrderId: poId, businessId },
      select: {
        id: true,
        taxableValue: true,
        gstRate: true,
        cgstAmount: true,
        sgstAmount: true,
        igstAmount: true,
      },
    });
    const priced = lines.map((l) => {
      const taxable = dec(l.taxableValue);
      const heads = lineGstHeads(taxable, dec(l.gstRate), headsSupply);
      return {
        id: l.id,
        taxable,
        ...heads,
        changed:
          !heads.cgst.eq(dec(l.cgstAmount)) ||
          !heads.sgst.eq(dec(l.sgstAmount)) ||
          !heads.igst.eq(dec(l.igstAmount)),
      };
    });
    for (const l of priced.filter((x) => x.changed)) {
      const moved = await tx.purchaseOrderItem.updateMany({
        where: { id: l.id, purchaseOrderId: poId, businessId },
        data: {
          cgstAmount: l.cgst.toFixed(2),
          sgstAmount: l.sgst.toFixed(2),
          igstAmount: l.igst.toFixed(2),
        },
      });
      if (moved.count !== 1) {
        throw new ConflictException({
          code: 'PO_STATUS_CHANGED',
          message: 'This purchase order changed. Reload it.',
        });
      }
    }
    const totals = purchaseTotals(priced);
    if (totals.total.gt(MAX_PO_TOTAL)) throw tooLarge();
    return {
      total: totals.total,
      data: {
        ...amountsOf(totals),
        supplyType: supply,
        placeOfSupply: tax.placeOfSupply,
        supplierStateCode,
      },
    };
  }

  /**
   * What sending writes (RX-03): `sent`, or `pending_approval` when the total
   * is above the owner-approval threshold and the sender isn't an owner. An
   * owner's send above it records them as the approver.
   */
  private static sendData(
    total: Decimal,
    tax: PurchaseTaxContext,
    actor: PurchaseActor,
    now: Date,
  ) {
    const needs = purchaseOrderNeedsApproval(
      total.toNumber(),
      tax.approvalThreshold,
      actor.role,
    );
    const cleared = { rejectedAt: null, rejectedBy: null, rejectionNote: null };
    if (needs) {
      return {
        status: PO_STATUSES.PENDING_APPROVAL as PurchaseOrderStatus,
        data: {
          ...cleared,
          approvalRequestedAt: now,
          approvalRequestedBy: actor.userId,
        },
      };
    }
    const above =
      tax.approvalThreshold > 0 && total.gt(dec(tax.approvalThreshold));
    return {
      status: PO_STATUSES.SENT as PurchaseOrderStatus,
      data: {
        ...cleared,
        sentAt: now,
        sentBy: actor.userId,
        ...(above && { approvedAt: now, approvedBy: actor.userId }),
      },
    };
  }

  private async load(
    db: Pick<Prisma.TransactionClient, 'purchaseOrder'>,
    businessId: string,
    id: string,
  ): Promise<LoadedPo> {
    const po = await db.purchaseOrder.findFirst({
      where: { id, businessId },
      include: PO_INCLUDE,
    });
    if (!po) throw new NotFoundException('Purchase order not found');
    return po;
  }

  // ── Reads ────────────────────────────────────────────────────────────

  async findAll(
    businessId: string,
    options: {
      status?: string;
      supplierId?: string;
      source?: string;
      q?: string;
      inventoryItemId?: string;
      limit?: number;
      offset?: number;
    } = {},
    canSeeCost = true,
  ): Promise<{ orders: PurchaseOrderDto[]; total: number }> {
    const q = options.q?.trim();
    const where: Prisma.PurchaseOrderWhereInput = {
      businessId,
      ...(options.status === 'open'
        ? {
            status: {
              in: [
                PO_STATUSES.DRAFT,
                PO_STATUSES.PENDING_APPROVAL,
                PO_STATUSES.SENT,
                PO_STATUSES.PARTIALLY_RECEIVED,
              ],
            },
          }
        : options.status
          ? { status: options.status }
          : {}),
      ...(options.supplierId && { supplierId: options.supplierId }),
      ...(options.source && { source: options.source }),
      ...(options.inventoryItemId && {
        items: {
          some: {
            businessId,
            inventoryItemId: options.inventoryItemId,
          },
        },
      }),
      ...(q && {
        OR: [
          { orderNumber: { contains: q, mode: 'insensitive' } },
          {
            supplier: {
              businessId,
              name: { contains: q, mode: 'insensitive' },
            },
          },
        ],
      }),
    };
    const [orders, total] = await this.prisma.$transaction([
      this.prisma.purchaseOrder.findMany({
        where,
        include: PO_INCLUDE,
        orderBy: [{ createdAt: 'desc' }, { number: 'desc' }],
        ...(options.limit !== undefined && { take: options.limit }),
        ...(options.offset !== undefined && { skip: options.offset }),
      }),
      this.prisma.purchaseOrder.count({ where }),
    ]);
    const values = canSeeCost
      ? await this.receivedValues(
          businessId,
          orders.map((o) => o.id),
        )
      : new Map<string, Decimal>();
    return {
      orders: orders.map((o) =>
        PurchaseOrderService.poView(
          o,
          canSeeCost,
          [],
          values.get(o.id) ?? ZERO,
        ),
      ),
      total,
    };
  }

  /** Σ receipt-line values per PO (SQL sum of the rounded rows). */
  private async receivedValues(
    businessId: string,
    poIds: readonly string[],
  ): Promise<Map<string, Decimal>> {
    if (!poIds.length) return new Map();
    const rows = await this.prisma.$queryRaw<
      { po_id: string; value: Prisma.Decimal | null }[]
    >(Prisma.sql`
      SELECT r."purchase_order_id" AS po_id, sum(l."value") AS value
      FROM "purchase_receipt_lines" l
      JOIN "purchase_receipts" r ON r."id" = l."receipt_id" AND r."business_id" = l."business_id"
      WHERE l."business_id" = ${businessId}
        AND r."purchase_order_id" IN (${Prisma.join(poIds)})
      GROUP BY r."purchase_order_id"`);
    return new Map(rows.map((r) => [r.po_id, dec(r.value ?? 0)]));
  }

  async findById(
    businessId: string,
    poId: string,
    canSeeCost = true,
  ): Promise<PurchaseOrderDto> {
    const po = await this.prisma.purchaseOrder.findFirst({
      where: { id: poId, businessId },
      include: { ...PO_INCLUDE, ...RECEIPTS_INCLUDE },
    });
    if (!po) throw new NotFoundException('Purchase order not found');
    const value = po.receipts.reduce(
      (s, r) => r.lines.reduce((t, l) => t.add(dec(l.value)), s),
      ZERO,
    );
    return PurchaseOrderService.poView(po, canSeeCost, po.receipts, value);
  }

  // ── Writes ───────────────────────────────────────────────────────────

  /**
   * Create a PO (INV-FR-22, -23): a draft, or `status: 'sent'` to save and
   * send in one call (Q23). The number is the business's next (`PO-0001`,
   * BE-INV-31); a retry with the same idempotency key returns the first PO
   * and another body under that key is a 409.
   */
  async create(
    businessId: string,
    dto: CreatePurchaseOrderDto,
    actor: PurchaseActor,
    attempt = 0,
  ): Promise<{ purchaseOrder: PurchaseOrderDto; idempotentReplay?: boolean }> {
    const requestHash = requestFingerprint(dto);
    if (dto.idempotencyKey) {
      const prior = await this.replayOf(
        businessId,
        dto.idempotencyKey,
        requestHash,
        seesCost(actor),
      );
      if (prior) return prior;
    }
    const send = dto.status === 'sent';
    if (send && !dto.supplierId) {
      throw new UnprocessableEntityException({
        code: 'PO_SUPPLIER_REQUIRED',
        message: 'Pick a supplier before sending.',
        details: { field: 'supplierId' },
      });
    }
    const { timeZone, tax } = await this.contextOf(businessId);
    const orderDate = dto.orderDate
      ? PurchaseOrderService.dateOf(dto.orderDate, timeZone, 'orderDate')
      : new Date(`${formatDateOnlyInTz(new Date(), timeZone)}T00:00:00.000Z`);
    const expectedDate = dto.expectedDate
      ? PurchaseOrderService.dateOf(dto.expectedDate, timeZone, 'expectedDate')
      : null;
    PurchaseOrderService.assertDates(orderDate, expectedDate);

    let id: string;
    try {
      id = await this.prisma.$transaction(async (tx) => {
        if (dto.supplierId) {
          await this.suppliers.assertUsable(tx, businessId, dto.supplierId);
        }
        const supplier = await this.supplierTaxOf(
          tx,
          businessId,
          dto.supplierId,
        );
        const supplierStateCode = supplier?.stateCode ?? null;
        const supply = purchaseSupplyType(tax, supplierStateCode);
        const headsSupply = purchaseHeadsSupply(supply, supplier);
        const { lines, totals, amounts } = await this.resolveLines(
          tx,
          businessId,
          dto.items,
          { tax, supply: headsSupply, orderDate },
        );
        const totalAmount = amounts.totalAmount;
        const sending = send
          ? PurchaseOrderService.sendData(totals.total, tax, actor, new Date())
          : null;
        const [{ next }] = await tx.$queryRaw<{ next: number }[]>`
          SELECT coalesce(max("number"), 0)::int + 1 AS next
          FROM "purchase_orders" WHERE "business_id" = ${businessId}`;
        const orderNumber = formatPurchaseOrderNumber(next);
        const po = await tx.purchaseOrder.create({
          data: {
            businessId,
            supplierId: dto.supplierId ?? null,
            source: 'manual',
            number: next,
            orderNumber,
            status: sending ? sending.status : PO_STATUSES.DRAFT,
            orderDate,
            expectedDate,
            ...amounts,
            supplyType: supply,
            placeOfSupply: tax.placeOfSupply,
            supplierStateCode,
            notes: dto.notes?.trim() || null,
            createdBy: actor.userId,
            idempotencyKey: dto.idempotencyKey ?? null,
            requestHash: dto.idempotencyKey ? requestHash : null,
            ...(sending?.data ?? {}),
            items: { create: lines.map(nested) },
          },
          select: { id: true },
        });
        await tx.auditLog.create({
          data: {
            businessId,
            userId: actor.userId,
            action: 'CREATE',
            resource: 'purchase_order',
            resourceId: po.id,
            details: {
              orderNumber,
              totalAmount,
              itemCount: lines.length,
              supplierId: dto.supplierId ?? null,
              sent: sending?.status === PO_STATUSES.SENT,
              ...(sending?.status === PO_STATUSES.PENDING_APPROVAL && {
                approvalRequested: true,
              }),
            } as object,
            ipAddress: actor.context?.ipAddress,
            userAgent: actor.context?.userAgent,
          },
        });
        return po.id;
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        // The same key twice at once (replay the winner), or two creates
        // racing for a number (try again).
        if (dto.idempotencyKey) {
          const prior = await this.replayOf(
            businessId,
            dto.idempotencyKey,
            requestHash,
            seesCost(actor),
          );
          if (prior) return prior;
        }
        if (attempt < 3)
          return this.create(businessId, dto, actor, attempt + 1);
        throw new ConflictException({
          code: 'PO_STATUS_CHANGED',
          message:
            'Another purchase order was saved at the same moment. Try again.',
        });
      }
      throw err;
    }
    this.logger.log(`Purchase order ${id} created for business ${businessId}`);
    return {
      purchaseOrder: await this.findById(businessId, id, seesCost(actor)),
    };
  }

  private async replayOf(
    businessId: string,
    key: string,
    requestHash: string,
    canSeeCost: boolean,
  ): Promise<{
    purchaseOrder: PurchaseOrderDto;
    idempotentReplay: true;
  } | null> {
    const prior = await this.prisma.purchaseOrder.findFirst({
      where: { businessId, idempotencyKey: key },
      select: { id: true, requestHash: true },
    });
    if (!prior) return null;
    if (prior.requestHash && prior.requestHash !== requestHash) {
      throw new ConflictException({
        code: 'IDEMPOTENCY_KEY_REUSED',
        message:
          'This key was already used for a different purchase order. Start a new one.',
      });
    }
    return {
      purchaseOrder: await this.findById(businessId, prior.id, canSeeCost),
      idempotentReplay: true,
    };
  }

  /** Edit a draft (supplier, dates, notes; `items` replaces every line). */
  async update(
    businessId: string,
    poId: string,
    dto: UpdatePurchaseOrderDto,
    actor: PurchaseActor,
  ): Promise<PurchaseOrderDto> {
    const { timeZone, tax } = await this.contextOf(businessId);
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "purchase_orders" WHERE "id" = ${poId} AND "business_id" = ${businessId} FOR UPDATE`;
      const po = await tx.purchaseOrder.findFirst({
        where: { id: poId, businessId },
      });
      if (!po) throw new NotFoundException('Purchase order not found');
      if (po.status !== PO_STATUSES.DRAFT) {
        throw new ConflictException({
          code: 'PO_STATUS_CHANGED',
          message: 'Only a draft can be edited. Reload it.',
          details: { status: po.status },
        });
      }
      // An archived supplier already on the draft stays valid (INV-FR-19);
      // only a newly named one must be active. Sending still needs active.
      if (dto.supplierId && dto.supplierId !== po.supplierId) {
        await this.suppliers.assertUsable(tx, businessId, dto.supplierId);
      }
      const orderDate = dto.orderDate
        ? PurchaseOrderService.dateOf(dto.orderDate, timeZone, 'orderDate')
        : po.orderDate;
      const expectedDate =
        dto.expectedDate === null
          ? null
          : dto.expectedDate
            ? PurchaseOrderService.dateOf(
                dto.expectedDate,
                timeZone,
                'expectedDate',
              )
            : po.expectedDate;
      PurchaseOrderService.assertDates(orderDate, expectedDate);
      const supplierId =
        dto.supplierId !== undefined ? dto.supplierId : po.supplierId;
      let totalAmount: string | undefined;
      let taxData: Record<string, unknown> = {};
      if (dto.items) {
        const supplier = await this.supplierTaxOf(tx, businessId, supplierId);
        const supplierStateCode = supplier?.stateCode ?? null;
        const supply = purchaseSupplyType(tax, supplierStateCode);
        const headsSupply = purchaseHeadsSupply(supply, supplier);
        const resolved = await this.resolveLines(tx, businessId, dto.items, {
          tax,
          supply: headsSupply,
          orderDate,
        });
        totalAmount = resolved.amounts.totalAmount;
        taxData = {
          ...resolved.amounts,
          supplyType: supply,
          placeOfSupply: tax.placeOfSupply,
          supplierStateCode,
        };
        await tx.purchaseOrderItem.deleteMany({
          where: { purchaseOrderId: poId, businessId },
        });
        await tx.purchaseOrderItem.createMany({
          data: resolved.lines.map((l) => ({ ...l, purchaseOrderId: poId })),
        });
      } else if (supplierId !== po.supplierId) {
        // Another supplier may be in another state: re-split the GST.
        const retaxed = await this.retax(tx, businessId, poId, tax, supplierId);
        totalAmount = retaxed.data.totalAmount;
        taxData = retaxed.data;
      }
      const moved = await tx.purchaseOrder.updateMany({
        where: {
          id: poId,
          businessId,
          status: PO_STATUSES.DRAFT,
        },
        data: {
          ...(dto.supplierId !== undefined && { supplierId: dto.supplierId }),
          orderDate,
          expectedDate,
          ...(dto.notes !== undefined && { notes: dto.notes?.trim() || null }),
          ...taxData,
        },
      });
      if (moved.count !== 1) {
        throw new ConflictException({
          code: 'PO_STATUS_CHANGED',
          message:
            'This purchase order changed while you were editing it. Reload it.',
        });
      }
      await tx.auditLog.create({
        data: {
          businessId,
          userId: actor.userId,
          action: 'UPDATE',
          resource: 'purchase_order',
          resourceId: poId,
          details: {
            action: 'edit_draft',
            orderNumber: po.orderNumber,
            fields: Object.keys(dto).filter(
              (k) => dto[k as keyof UpdatePurchaseOrderDto] !== undefined,
            ),
            ...(totalAmount !== undefined && { totalAmount }),
          } as object,
          ipAddress: actor.context?.ipAddress,
          userAgent: actor.context?.userAgent,
        },
      });
    });
    return this.findById(businessId, poId, seesCost(actor));
  }

  /**
   * Draft → sent (INV-FR-26). A draft with no supplier (auto-reorder) needs
   * one first: pass `supplierId` here or 422 `PO_SUPPLIER_REQUIRED`. The
   * status write is conditional (BE-INV-16).
   */
  async markSent(
    businessId: string,
    poId: string,
    actor: PurchaseActor,
    supplierId?: string,
  ): Promise<PurchaseOrderDto> {
    const { tax } = await this.contextOf(businessId);
    let status: PurchaseOrderStatus = PO_STATUSES.SENT;
    await this.prisma.$transaction(async (tx) => {
      // RX-03: send now writes the totals and decides approval from the
      // lines, so it holds the row lock a concurrent draft edit takes.
      await tx.$queryRaw`SELECT "id" FROM "purchase_orders" WHERE "id" = ${poId} AND "business_id" = ${businessId} FOR UPDATE`;
      const po = await tx.purchaseOrder.findFirst({
        where: { id: poId, businessId },
        select: { status: true, supplierId: true, orderNumber: true },
      });
      if (!po) throw new NotFoundException('Purchase order not found');
      if (po.status !== PO_STATUSES.DRAFT) {
        throw new ConflictException({
          code: 'PO_STATUS_CHANGED',
          message: 'Only a draft can be sent. Reload it.',
          details: { status: po.status },
        });
      }
      const target = supplierId ?? po.supplierId;
      if (!target) {
        throw new UnprocessableEntityException({
          code: 'PO_SUPPLIER_REQUIRED',
          message: 'Pick a supplier before sending.',
          details: { field: 'supplierId' },
        });
      }
      await this.suppliers.assertUsable(tx, businessId, target);
      // The split is fixed at send, for the supplier it goes to.
      const retaxed = await this.retax(tx, businessId, poId, tax, target);
      const sending = PurchaseOrderService.sendData(
        retaxed.total,
        tax,
        actor,
        new Date(),
      );
      status = sending.status;
      const sent = await tx.purchaseOrder.updateMany({
        where: {
          id: poId,
          businessId,
          status: PO_STATUSES.DRAFT,
        },
        data: {
          status: sending.status,
          supplierId: target,
          ...retaxed.data,
          ...sending.data,
        },
      });
      if (sent.count !== 1) {
        throw new ConflictException({
          code: 'PO_STATUS_CHANGED',
          message:
            'This purchase order changed while you were sending it. Reload it.',
        });
      }
      await tx.auditLog.create({
        data: {
          businessId,
          userId: actor.userId,
          action: 'UPDATE',
          resource: 'purchase_order',
          resourceId: poId,
          details: {
            action:
              status === PO_STATUSES.PENDING_APPROVAL
                ? 'request_approval'
                : 'mark_sent',
            orderNumber: po.orderNumber,
            supplierId: target,
            totalAmount: retaxed.data.totalAmount,
          } as object,
          ipAddress: actor.context?.ipAddress,
          userAgent: actor.context?.userAgent,
        },
      });
    });
    return this.findById(businessId, poId, seesCost(actor));
  }

  /**
   * Receive a delivery (INV-FR-27, BE-INV-01, -14, -15, D14). One transaction
   * under the PO row lock:
   *
   * - the status is re-checked on the locked row (409 `PO_NOT_RECEIVABLE`);
   * - each line is judged on its cumulative total against the receiving
   *   tolerance: within closes it; short stays open unless closed short
   *   (MGR+, reason); over needs a reason; beyond the over limit is refused
   *   (422 `RECEIVE_OVER_TOLERANCE`); a closed line is 409;
   * - stock goes through the ledger at the actual cost per purchase unit
   *   (billed on the actual weight; the weighted average learns it);
   * - one receipt row (unique per tenant and key: a retry returns the first
   *   result, another body under that key is 409) with a line per item;
   * - the status write is conditional (409 `PO_STATUS_CHANGED`).
   *
   * GRN v2 (RX-04), in the same transaction:
   * - the receipt takes the business's next GRN number, the PO's supplier and
   *   the supplier's invoice number and date;
   * - freight and other charges (cost roles) are spread over the stocked
   *   lines by value or quantity, to the paisa, and each line's landed cost
   *   per base unit is what the weighted average learns;
   * - damaged quantities are recorded and valued at the line price, never
   *   stocked and not counted as received;
   * - on an owner-approved PO a price above the approved one plus
   *   `receiptCostTolerancePct` is 422 `GRN_COST_ABOVE_PO` unless an owner
   *   accepts it (`costOverride` + note, recorded on the receipt).
   */
  async receiveItems(
    businessId: string,
    poId: string,
    dto: ReceiveItemsDto,
    actor: PurchaseActor,
  ): Promise<{
    purchaseOrder: PurchaseOrderDto;
    receipt: PurchaseReceiptDto | null;
    idempotentReplay?: boolean;
  }> {
    const canSeeCost = seesCost(actor);
    const seen = new Set<string>();
    for (const r of dto.items) {
      if (seen.has(r.purchaseOrderItemId)) {
        throw new UnprocessableEntityException({
          code: 'RECEIVE_DUPLICATE_LINE',
          message:
            'The same line is in this delivery twice. Enter it once with the total.',
          details: { purchaseOrderItemId: r.purchaseOrderItemId },
        });
      }
      seen.add(r.purchaseOrderItemId);
      if (r.unitCost != null && !canSeeCost) {
        throw new ForbiddenException({
          code: 'STOCK_ACTION_NOT_ALLOWED',
          message: 'Only a manager can enter a cost. Receive at the PO price.',
          details: { field: 'unitCost' },
        });
      }
      if (r.closeShort && actor.role && !canCloseLineShort(actor.role)) {
        throw new ForbiddenException({
          code: 'STOCK_ACTION_NOT_ALLOWED',
          message:
            'Only a manager can close a line short. Leave it open for the rest.',
          details: { field: 'closeShort' },
        });
      }
    }
    if (dto.costOverride && !canOverrideReceiptCost(actor.role)) {
      throw new ForbiddenException({
        code: 'STOCK_ACTION_NOT_ALLOWED',
        message: 'Only an owner can accept a price above the approved order.',
        details: { field: 'costOverride' },
      });
    }
    const overrideNote = dto.costOverrideNote?.trim() || null;
    if (dto.costOverride && !overrideNote) {
      throw new UnprocessableEntityException({
        code: 'GRN_OVERRIDE_NOTE_REQUIRED',
        message: 'Say why the higher price is accepted.',
        details: { field: 'costOverrideNote' },
      });
    }
    const charges = chargesOf(dto, canSeeCost);
    const invoiceNo = dto.supplierInvoiceNo?.trim() || null;
    // The RX-04 fields join the fingerprint only when given, so a retry of
    // a pre-RX-04 body still matches its first receipt.
    const extras = {
      ...(invoiceNo && { supplierInvoiceNo: invoiceNo }),
      ...(dto.supplierInvoiceDate && {
        supplierInvoiceDate: dto.supplierInvoiceDate,
      }),
      ...(charges.freight.gt(0) && { freight: charges.freight.toFixed(2) }),
      ...(charges.other.gt(0) && { other: charges.other.toFixed(2) }),
      ...(charges.total.gt(0) && { basis: charges.basis }),
      ...(dto.costOverride && { costOverride: true, overrideNote }),
    };
    const requestHash = requestFingerprint({
      poId,
      items: dto.items,
      note: dto.note ?? null,
      ...(Object.keys(extras).length > 0 && { grn: extras }),
    });
    const [flags, { timeZone }] = await Promise.all([
      loadInventoryFlags(this.prisma, businessId),
      this.contextOf(businessId),
    ]);
    const invoiceDate = invoiceDateOf(dto.supplierInvoiceDate, timeZone);
    const rules = {
      enforced: flags.settings.receivingToleranceEnforced,
      tolerancePct: flags.settings.receivingTolerancePct,
      overMaxPct: flags.settings.receivingOverMaxPct,
    };
    const costTolerancePct = flags.settings.receiptCostTolerancePct;

    const result = await this.prisma
      .$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "purchase_orders" WHERE "id" = ${poId} AND "business_id" = ${businessId} FOR UPDATE`;
        const po = await tx.purchaseOrder.findFirst({
          where: { id: poId, businessId },
          include: {
            items: {
              include: {
                inventoryItem: {
                  select: {
                    id: true,
                    baseUnit: true,
                    trackStock: true,
                    name: true,
                  },
                },
              },
            },
          },
        });
        if (!po) throw new NotFoundException('Purchase order not found');

        if (dto.idempotencyKey) {
          const prior = await tx.purchaseReceipt.findFirst({
            where: {
              businessId,
              idempotencyKey: dto.idempotencyKey,
            },
            select: { id: true, purchaseOrderId: true, requestHash: true },
          });
          if (prior) {
            if (
              prior.purchaseOrderId !== poId ||
              prior.requestHash !== requestHash
            ) {
              throw new ConflictException({
                code: 'IDEMPOTENCY_KEY_REUSED',
                message:
                  'This receive key was already used for a different delivery. Start a new receive.',
              });
            }
            return {
              replayReceiptId: prior.id,
              receiptId: prior.id,
              stockStates: [] as never[],
            };
          }
        }

        if (!(OPEN_FOR_RECEIVE as string[]).includes(po.status)) {
          throw new ConflictException({
            code: 'PO_NOT_RECEIVABLE',
            message:
              po.status === PO_STATUSES.DRAFT
                ? 'Send this purchase order before receiving it.'
                : po.status === PO_STATUSES.PENDING_APPROVAL
                  ? 'This purchase order is waiting for an owner’s approval.'
                  : `This purchase order is ${po.status.replace('_', ' ')}. Nothing more can be received.`,
            details: { status: po.status },
          });
        }

        // Pass 1: judge and price every line before anything is written.
        let overridden = false as boolean;
        const plans = dto.items.map((r) => {
          const line = po.items.find((i) => i.id === r.purchaseOrderItemId);
          if (!line) {
            throw new UnprocessableEntityException({
              code: 'RECEIVE_LINE_INVALID',
              message:
                'A line isn’t on this purchase order any more. Reload it.',
              details: { purchaseOrderItemId: r.purchaseOrderItemId },
            });
          }
          if (line.closedAt) {
            throw new ConflictException({
              code: 'RECEIVE_LINE_CLOSED',
              message: `${line.inventoryItem.name} is already received in full. Reload the order.`,
              details: {
                purchaseOrderItemId: line.id,
                item: line.inventoryItem.name,
              },
            });
          }
          const qty = roundQty(dec(r.receivedQuantity));
          const damaged = roundQty(dec(r.damagedQuantity ?? 0));
          if (qty.isZero() && !r.closeShort && damaged.isZero()) {
            throw new UnprocessableEntityException({
              code: 'RECEIVE_LINE_INVALID',
              message: `Enter what arrived for ${line.inventoryItem.name}, or close it short.`,
              details: {
                purchaseOrderItemId: line.id,
                field: 'receivedQuantity',
                item: line.inventoryItem.name,
              },
            });
          }
          const factor = dec(line.factorBase ?? 1);
          const qtyBase = roundQty(qty.mul(factor));
          const v = receiveVerdict(
            {
              orderedBase: line.qtyBase,
              receivedBeforeBase: line.receivedBase,
              qtyBase,
              baseUnit: line.inventoryItem.baseUnit,
              closeShort: !!r.closeShort,
            },
            rules,
          );
          if (v.overLimit) {
            throw new UnprocessableEntityException({
              code: 'RECEIVE_OVER_TOLERANCE',
              message: `${line.inventoryItem.name} would be ${v.variancePct.toFixed(1)} % over the order, more than the ${dec(rules.overMaxPct).toFixed()} % allowed. Raise the PO quantity first.`,
              details: {
                purchaseOrderItemId: line.id,
                variancePct: v.variancePct.toFixed(2),
                maxPct: dec(rules.overMaxPct).toFixed(2),
                item: line.inventoryItem.name,
              },
            });
          }
          if (v.needsReason) {
            const allowed: readonly string[] =
              v.verdict === 'over'
                ? RECEIVE_OVER_REASONS
                : RECEIVE_SHORT_REASONS;
            if (!r.reasonCode || !allowed.includes(r.reasonCode)) {
              throw new UnprocessableEntityException({
                code: 'RECEIVE_REASON_REQUIRED',
                message:
                  v.verdict === 'over'
                    ? `Say why more ${line.inventoryItem.name} arrived than was ordered.`
                    : `Say why ${line.inventoryItem.name} is closed short.`,
                details: {
                  purchaseOrderItemId: line.id,
                  verdict: v.verdict,
                  allowed,
                  item: line.inventoryItem.name,
                },
              });
            }
            if (r.reasonCode === 'other' && !r.note?.trim()) {
              throw new UnprocessableEntityException({
                code: 'RECEIVE_REASON_REQUIRED',
                message: 'Add a note saying what happened.',
                details: { purchaseOrderItemId: line.id, field: 'note' },
              });
            }
          }
          const poPrice = roundPrice(dec(line.unitPrice));
          const unitCost = roundPrice(dec(r.unitCost ?? line.unitPrice));
          // RX-04: the approval capped the document; this caps the spend.
          if (
            po.approvedAt &&
            exceedsReceiptCost(unitCost, poPrice, costTolerancePct)
          ) {
            if (!dto.costOverride) {
              throw new UnprocessableEntityException({
                code: 'GRN_COST_ABOVE_PO',
                message: `${line.inventoryItem.name} is billed at ${unitCost.toFixed(2)}, above the approved ${poPrice.toFixed(2)} (+${dec(costTolerancePct).toFixed()} % allowed). Only an owner can accept it.`,
                details: {
                  purchaseOrderItemId: line.id,
                  poPrice: poPrice.toFixed(4),
                  maxPrice: receiptCostCeilingOf(
                    poPrice,
                    costTolerancePct,
                  ).toFixed(4),
                  item: line.inventoryItem.name,
                },
              });
            }
            overridden = true;
          }
          const value = roundMoney(qty.mul(unitCost));
          return {
            r,
            line,
            v,
            qty,
            qtyBase,
            factor,
            unitCost,
            value,
            damaged,
            damagedValue: roundMoney(damaged.mul(unitCost)),
            // The line closes now: what it ended up off by, at the PO price.
            varianceValue: v.closes
              ? roundMoney(
                  v.receivedTotalBase
                    .sub(dec(line.qtyBase))
                    .mul(poPrice)
                    .div(factor),
                )
              : ZERO,
            stocked: line.inventoryItem.trackStock && qtyBase.gt(0),
          };
        });
        const shares = landedShares(plans, charges);
        const goodsValue = plans.reduce((s, p) => s.add(p.value), ZERO);
        assertReceiptSize(goodsValue, charges);
        const damagedValue = plans.reduce(
          (s, p) => s.add(p.damagedValue),
          ZERO,
        );
        const number = await nextGoodsReceiptNumber(tx, businessId);

        const receipt = await tx.purchaseReceipt.create({
          data: {
            businessId,
            purchaseOrderId: poId,
            kind: 'po',
            number,
            supplierId: po.supplierId ?? null,
            supplierInvoiceNo: invoiceNo,
            supplierInvoiceDate: invoiceDate,
            freightAmount: charges.freight.toFixed(2),
            otherCharges: charges.other.toFixed(2),
            landedBasis: charges.basis,
            goodsValue: goodsValue.toFixed(2),
            landedValue: goodsValue.add(charges.total).toFixed(2),
            damagedValue: damagedValue.toFixed(2),
            costOverrideBy: overridden ? actor.userId : null,
            costOverrideNote: overridden ? overrideNote : null,
            idempotencyKey: dto.idempotencyKey ?? null,
            requestHash,
            receivedBy: actor.userId,
            receivedByName: actor.name,
            note: dto.note?.trim() || null,
          },
          select: { id: true },
        });

        // Pass 2: write the lines and post stock at the landed cost.
        const movements: Parameters<typeof postMovements>[2][number][] = [];
        for (const [i, p] of plans.entries()) {
          const { r, line, v, qty, qtyBase } = p;
          const landed = shares[i];
          const unitCostBase = postedUnitCostBase(
            p.value,
            landed,
            qtyBase,
            p.unitCost,
            p.factor,
          );
          const closes = v.closes;

          // Increment on the locked row; never set from a snapshot.
          await tx.purchaseOrderItem.updateMany({
            where: {
              id: line.id,
              purchaseOrderId: poId,
              businessId,
              closedAt: null,
            },
            data: {
              receivedQuantity: { increment: qty.toFixed(3) },
              receivedBase: { increment: qtyBase.toFixed(3) },
              ...(closes && { closedAt: new Date() }),
              ...(v.verdict === 'short_closed' && {
                closedShort: true,
                closeReason: r.reasonCode ?? null,
                closeNote: r.note?.trim() || null,
              }),
              ...(v.verdict === 'over' && {
                closeReason: r.reasonCode ?? null,
                closeNote: r.note?.trim() || null,
              }),
            },
          });
          const receiptLine = await tx.purchaseReceiptLine.create({
            select: { id: true },
            data: {
              businessId,
              receiptId: receipt.id,
              purchaseOrderItemId: line.id,
              inventoryItemId: line.inventoryItemId,
              qty: qty.toFixed(3),
              qtyBase: qtyBase.toFixed(3),
              unitCost: p.unitCost.toFixed(4),
              unitCostBase: unitCostBase.toFixed(6),
              value: p.value.toFixed(2),
              landedCost: landed.toFixed(2),
              damagedQty: p.damaged.toFixed(3),
              damagedValue: p.damagedValue.toFixed(2),
              varianceValue: p.varianceValue.toFixed(2),
              receivedTotalBase: v.receivedTotalBase.toFixed(3),
              variancePct: v.variancePct.toFixed(2),
              verdict: v.verdict,
              reasonCode: v.needsReason ? (r.reasonCode ?? null) : null,
              note: r.note?.trim() || null,
            },
          });
          if (!p.stocked) continue;
          movements.push({
            inventoryItemId: line.inventoryItemId,
            kind: 'receive',
            qtyBase,
            unitCostBase,
            sourceType: 'po_receipt_line',
            sourceId: receiptLine.id,
            reason: `Received on ${po.orderNumber} (${formatGoodsReceiptNumber(number)})`,
            reference: poId,
            withinTolerance: v.verdict === 'within',
            reasonCode: v.needsReason ? (r.reasonCode ?? null) : null,
            performedById: actor.userId,
            performedBy: actor.name,
          });
        }
        await postMovements(tx, businessId, movements);
        // RX-29: the GRN reaches the books (stock in against Goods received,
        // not invoiced), in the receive's own transaction.
        await enqueueAccounting(tx, {
          businessId,
          docType: 'goods_receipt',
          docId: receipt.id,
        });

        const after = await tx.purchaseOrderItem.findMany({
          where: { purchaseOrderId: poId, businessId },
          select: { closedAt: true },
        });
        const done = after.every((i) => i.closedAt !== null);
        const status = done
          ? PO_STATUSES.RECEIVED
          : PO_STATUSES.PARTIALLY_RECEIVED;
        const moved = await tx.purchaseOrder.updateMany({
          where: {
            id: poId,
            businessId,
            status: { in: OPEN_FOR_RECEIVE },
          },
          data: { status },
        });
        if (moved.count !== 1) {
          throw new ConflictException({
            code: 'PO_STATUS_CHANGED',
            message:
              'This purchase order changed while you were receiving it. Reload it.',
          });
        }
        await tx.auditLog.create({
          data: {
            businessId,
            userId: actor.userId,
            action: 'UPDATE',
            resource: 'purchase_order',
            resourceId: poId,
            details: {
              action: 'receive_items',
              orderNumber: po.orderNumber,
              receiptId: receipt.id,
              grnNumber: formatGoodsReceiptNumber(number),
              receivedCount: dto.items.length,
              newStatus: status,
              landedCharges: charges.total.toFixed(2),
              costOverride: overridden,
            } as object,
            ipAddress: actor.context?.ipAddress,
            userAgent: actor.context?.userAgent,
          },
        });
        const stockStates = await this.availability.recompute(
          tx,
          businessId,
          { inventoryItemIds: movements.map((m) => m.inventoryItemId) },
          flags.settings.lowPortionThreshold,
        );
        return {
          replayReceiptId: null as string | null,
          receiptId: receipt.id,
          stockStates,
        };
      })
      .catch((err: unknown) => {
        // The same key on another PO at the same moment: the unique index.
        // (Any other unique index, e.g. the GRN number, stays an error.)
        if (
          dto.idempotencyKey &&
          isUniqueViolation(err) &&
          !/\bnumber\b/.test(
            JSON.stringify((err as { meta?: unknown }).meta ?? {}),
          )
        ) {
          throw new ConflictException({
            code: 'IDEMPOTENCY_KEY_REUSED',
            message:
              'This receive key was already used for a different delivery. Start a new receive.',
          });
        }
        throw err;
      });

    if (flags.enabled)
      emitCatalogStockState(this.eventEmitter, businessId, result.stockStates);
    const purchaseOrder = await this.findById(businessId, poId, canSeeCost);
    const receipt =
      purchaseOrder.receipts.find((r) => r.id === result.receiptId) ?? null;
    this.logger.log(
      `Receipt on PO ${purchaseOrder.orderNumber}, status: ${purchaseOrder.status}`,
    );
    return {
      purchaseOrder,
      receipt,
      ...(result.replayReceiptId && { idempotentReplay: true }),
    };
  }

  /**
   * Cancel (INV-FR-28): draft, sent or partly received. Already-received
   * stock stays. Conditional on the status (BE-INV-16); a receive holding
   * the row lock finishes first, and a PO it completes can't be cancelled.
   */
  async cancel(
    businessId: string,
    poId: string,
    actor: PurchaseActor,
  ): Promise<PurchaseOrderDto> {
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "purchase_orders" WHERE "id" = ${poId} AND "business_id" = ${businessId} FOR UPDATE`;
      const po = await tx.purchaseOrder.findFirst({
        where: { id: poId, businessId },
        select: { status: true, orderNumber: true },
      });
      if (!po) throw new NotFoundException('Purchase order not found');
      const cancelled = await tx.purchaseOrder.updateMany({
        where: {
          id: poId,
          businessId,
          status: { in: CANCELLABLE },
        },
        data: {
          status: PO_STATUSES.CANCELLED,
          cancelledAt: new Date(),
          cancelledBy: actor.userId,
        },
      });
      if (cancelled.count !== 1) {
        throw new ConflictException({
          code: 'PO_STATUS_CHANGED',
          message:
            po.status === PO_STATUSES.RECEIVED
              ? 'This purchase order is already received in full.'
              : 'This purchase order changed while you were cancelling it. Reload it.',
          details: { status: po.status },
        });
      }
      await tx.auditLog.create({
        data: {
          businessId,
          userId: actor.userId,
          action: 'UPDATE',
          resource: 'purchase_order',
          resourceId: poId,
          details: {
            action: 'cancel',
            orderNumber: po.orderNumber,
            fromStatus: po.status,
          } as object,
          ipAddress: actor.context?.ipAddress,
          userAgent: actor.context?.userAgent,
        },
      });
    });
    return this.findById(businessId, poId, seesCost(actor));
  }

  // ── Approval (RX-03) ─────────────────────────────────────────────────

  /**
   * An owner approves a PO waiting for approval: it goes to the supplier
   * (`sent`). Conditional on the locked row's status (409 otherwise); the
   * supplier must still be usable. The totals stay as they were sent for
   * approval: what the owner saw is what is sent.
   */
  async approve(
    businessId: string,
    poId: string,
    actor: PurchaseActor,
  ): Promise<PurchaseOrderDto> {
    PurchaseOrderService.assertApprover(actor);
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "purchase_orders" WHERE "id" = ${poId} AND "business_id" = ${businessId} FOR UPDATE`;
      const po = await tx.purchaseOrder.findFirst({
        where: { id: poId, businessId },
        select: {
          status: true,
          supplierId: true,
          orderNumber: true,
          totalAmount: true,
        },
      });
      if (!po) throw new NotFoundException('Purchase order not found');
      if (po.status !== PO_STATUSES.PENDING_APPROVAL || !po.supplierId) {
        throw new ConflictException({
          code: 'PO_STATUS_CHANGED',
          message: 'This purchase order isn’t waiting for approval. Reload it.',
          details: { status: po.status },
        });
      }
      await this.suppliers.assertUsable(tx, businessId, po.supplierId);
      const now = new Date();
      const moved = await tx.purchaseOrder.updateMany({
        where: { id: poId, businessId, status: PO_STATUSES.PENDING_APPROVAL },
        data: {
          status: PO_STATUSES.SENT,
          sentAt: now,
          sentBy: actor.userId,
          approvedAt: now,
          approvedBy: actor.userId,
        },
      });
      if (moved.count !== 1) {
        throw new ConflictException({
          code: 'PO_STATUS_CHANGED',
          message:
            'This purchase order changed while you were approving it. Reload it.',
        });
      }
      await tx.auditLog.create({
        data: {
          businessId,
          userId: actor.userId,
          action: 'UPDATE',
          resource: 'purchase_order',
          resourceId: poId,
          details: {
            action: 'approve',
            orderNumber: po.orderNumber,
            totalAmount: dec(po.totalAmount).toFixed(2),
          } as object,
          ipAddress: actor.context?.ipAddress,
          userAgent: actor.context?.userAgent,
        },
      });
    });
    return this.findById(businessId, poId, seesCost(actor));
  }

  /** An owner sends a PO waiting for approval back to draft, saying why. */
  async reject(
    businessId: string,
    poId: string,
    reason: string,
    actor: PurchaseActor,
  ): Promise<PurchaseOrderDto> {
    PurchaseOrderService.assertApprover(actor);
    const note = reason.trim();
    if (!note) {
      throw new UnprocessableEntityException({
        code: 'REASON_REQUIRED',
        message: 'Say why it goes back, so the sender can fix it.',
        details: { field: 'reason' },
      });
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "purchase_orders" WHERE "id" = ${poId} AND "business_id" = ${businessId} FOR UPDATE`;
      const po = await tx.purchaseOrder.findFirst({
        where: { id: poId, businessId },
        select: { status: true, orderNumber: true },
      });
      if (!po) throw new NotFoundException('Purchase order not found');
      const moved = await tx.purchaseOrder.updateMany({
        where: { id: poId, businessId, status: PO_STATUSES.PENDING_APPROVAL },
        data: {
          status: PO_STATUSES.DRAFT,
          rejectedAt: new Date(),
          rejectedBy: actor.userId,
          rejectionNote: note.slice(0, 500),
          approvalRequestedAt: null,
          approvalRequestedBy: null,
        },
      });
      if (moved.count !== 1) {
        throw new ConflictException({
          code: 'PO_STATUS_CHANGED',
          message: 'This purchase order isn’t waiting for approval. Reload it.',
          details: { status: po.status },
        });
      }
      await tx.auditLog.create({
        data: {
          businessId,
          userId: actor.userId,
          action: 'UPDATE',
          resource: 'purchase_order',
          resourceId: poId,
          details: {
            action: 'reject',
            orderNumber: po.orderNumber,
          } as object,
          ipAddress: actor.context?.ipAddress,
          userAgent: actor.context?.userAgent,
        },
      });
    });
    return this.findById(businessId, poId, seesCost(actor));
  }

  /** Owners only (the controller's roles say the same). */
  private static assertApprover(actor: PurchaseActor) {
    if (!canApprovePurchaseOrder(actor.role)) {
      throw new ForbiddenException({
        code: 'ROLE_REQUIRED',
        message: 'Only an owner can approve or reject a purchase order.',
      });
    }
  }

  // ── Catalog entry (RX-03) ────────────────────────────────────────────

  /** Products to order by variant: live catalog items matching `q` (25). */
  async catalogItems(
    businessId: string,
    q: string | undefined,
  ): Promise<PoCatalogItemDto[]> {
    const text = q?.trim();
    const { items } = await readItemsPage(this.prisma, businessId, {
      ...(text && { pattern: `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%` }),
      limit: 25,
      offset: 0,
    });
    return items.map((i) => PurchaseOrderService.catalogItemView(i));
  }

  private static catalogItemView(i: {
    id: string;
    name: string;
    styleCode?: string;
    sku?: string;
    taxCode?: string;
    variants?: unknown[];
  }): PoCatalogItemDto {
    return {
      id: i.id,
      name: i.name,
      styleCode: i.styleCode ?? null,
      sku: i.sku ?? null,
      hsnCode: hsnOf(i.taxCode),
      variantCount: i.variants?.length ?? 0,
    };
  }

  /**
   * The size × colour grid of one product: each variant with the stock item
   * it is linked to here (null = can't be ordered until it is linked), its
   * default purchase unit and (for cost roles) average cost per that unit.
   */
  async catalogGrid(
    businessId: string,
    itemId: string,
    canSeeCost: boolean,
  ): Promise<PoCatalogGridResponseDto> {
    const menu = await readPricingMenu(this.prisma, businessId, [itemId], 0);
    const item = menu.items.find((i) => i.id === itemId) as
      (PoCatalogItem & { sku?: string; styleCode?: string }) | undefined;
    if (!item) throw new NotFoundException('Product not found');
    const variants = item.variants ?? [];
    const recipes = await this.prisma.recipe.findMany({
      where: {
        businessId,
        menuItemId: itemId,
        OR: [
          {
            ownerType: 'catalog_option',
            optionId: { in: variants.map((v) => v.id) },
          },
          { ownerType: 'catalog_item', optionId: null },
        ],
      },
      select: {
        ownerType: true,
        menuItemId: true,
        optionId: true,
        lines: { select: { inventoryItemId: true } },
      },
    });
    const rows: Array<{
      id: string | null;
      values: Record<string, string>;
      sku: string | null;
      stockId: string | null;
    }> = variants.length
      ? variants.map((v) => ({
          id: v.id,
          values: v.values ?? {},
          sku: v.sku ?? null,
          stockId: stockLinkOf(findStockRecipe(recipes, itemId, v.id)),
        }))
      : [
          {
            id: null,
            values: {},
            sku: item.sku ?? null,
            stockId: stockLinkOf(findStockRecipe(recipes, itemId, null)),
          },
        ];
    const stockIds = [
      ...new Set(rows.flatMap((r) => (r.stockId ? [r.stockId] : []))),
    ];
    const stock = stockIds.length
      ? await this.prisma.inventoryItem.findMany({
          where: { id: { in: stockIds }, businessId, isActive: true },
          select: {
            id: true,
            name: true,
            baseUnit: true,
            displayUnit: true,
            avgCostBase: true,
            units: {
              select: { name: true, factorBase: true, isPurchaseDefault: true },
            },
          },
        })
      : [];
    const byId = new Map(stock.map((s) => [s.id, s]));
    return {
      item: PurchaseOrderService.catalogItemView(item),
      axes: (item.variantAxes ?? []).map((a) => ({
        key: a.key,
        label: a.label,
      })),
      variants: rows.map((r) => {
        const s = r.stockId ? byId.get(r.stockId) : undefined;
        let stockView: PoGridStockDto | null = null;
        if (s) {
          const unit =
            s.units.find((u) => u.isPurchaseDefault)?.name ?? s.displayUnit;
          const factor = unitFactor(unit, s.baseUnit as BaseUnit, s.units);
          stockView = {
            inventoryItemId: s.id,
            name: s.name,
            unit,
            avgCost:
              canSeeCost && factor
                ? roundPrice(dec(s.avgCostBase).mul(factor)).toFixed(4)
                : null,
          };
        }
        return {
          id: r.id,
          values: r.values,
          label: r.id
            ? catalogLineDescription(item, { id: r.id, values: r.values })
            : item.name,
          sku: r.sku,
          stock: stockView,
        };
      }),
    };
  }

  // ─── Auto-Reorder Rules (INV-FR-31, BE-INV-17) ───────────────────────

  private static ruleView(
    r: Prisma.AutoReorderRuleGetPayload<{
      include: {
        inventoryItem: {
          select: { name: true; isActive: true; displayUnit: true };
        };
        supplier: { select: { id: true; name: true; status: true } };
      };
    }>,
  ): AutoReorderRuleDto {
    const warnings: AutoReorderRuleDto['warnings'] = [];
    if (!r.inventoryItem.isActive) warnings.push('item_inactive');
    if (r.supplier && r.supplier.status === 'inactive')
      warnings.push('supplier_inactive');
    return {
      id: r.id,
      inventoryItemId: r.inventoryItemId,
      itemName: r.inventoryItem.name,
      itemActive: r.inventoryItem.isActive,
      displayUnit: r.inventoryItem.displayUnit,
      reorderPoint: dec(r.reorderPoint).toFixed(3),
      reorderQuantity: dec(r.reorderQuantity).toFixed(3),
      enabled: r.enabled,
      supplier: r.supplier
        ? {
            id: r.supplier.id,
            name: r.supplier.name,
            status: r.supplier.status === 'inactive' ? 'inactive' : 'active',
          }
        : null,
      warnings,
    };
  }

  private static readonly RULE_INCLUDE = {
    inventoryItem: {
      select: { name: true, isActive: true, displayUnit: true },
    },
    supplier: { select: { id: true, name: true, status: true } },
  } as const;

  async findAutoReorderRules(
    businessId: string,
  ): Promise<AutoReorderRuleDto[]> {
    const rules = await this.prisma.autoReorderRule.findMany({
      where: { businessId },
      include: PurchaseOrderService.RULE_INCLUDE,
      orderBy: { inventoryItem: { name: 'asc' } },
    });
    return rules.map((r) => PurchaseOrderService.ruleView(r));
  }

  async upsertAutoReorderRule(
    businessId: string,
    dto: CreateAutoReorderRuleDto,
    actor: Pick<PurchaseActor, 'userId' | 'context'>,
  ): Promise<AutoReorderRuleDto> {
    // Pricing v3 §3.11: `inventory-automation` (PRO). The REST route's guard
    // checks it too; this covers the assistant / MCP tool path.
    assertStaffPlanFeature(
      await loadGuestFeatureState(null, this.prisma, businessId),
      'inventory-automation',
    );
    const item = await this.prisma.inventoryItem.findFirst({
      where: { id: dto.inventoryItemId, businessId },
      select: { id: true },
    });
    if (!item) {
      throw new NotFoundException('Inventory item not found');
    }
    if (dto.supplierId) {
      await this.suppliers.assertUsable(
        this.prisma,
        businessId,
        dto.supplierId,
      );
    }
    // RX-47: this older route knows only point / quantity / supplier. On a
    // rule set in Inventory › Reorder it must not break the max level or
    // give a warehouse rule a supplier it would never use.
    const existing = await this.prisma.autoReorderRule.findFirst({
      where: { businessId, inventoryItemId: dto.inventoryItemId },
      select: { maxLevel: true, source: true },
    });
    if (
      existing?.maxLevel != null &&
      roundQty(dec(dto.reorderPoint)).gt(dec(existing.maxLevel))
    ) {
      throw new UnprocessableEntityException({
        code: 'REPLENISH_RULE_INVALID',
        message: 'The reorder point can’t be above the rule’s max level.',
        details: { field: 'reorderPoint' },
      });
    }
    if (existing?.source === 'warehouse' && dto.supplierId) {
      throw new UnprocessableEntityException({
        code: 'REPLENISH_RULE_INVALID',
        message:
          'This item is restocked from a warehouse. Change it in Inventory › Reorder.',
        details: { field: 'supplierId' },
      });
    }
    const data = {
      reorderPoint: roundQty(dec(dto.reorderPoint)).toFixed(3),
      reorderQuantity: roundQty(dec(dto.reorderQuantity)).toFixed(3),
      enabled: dto.enabled ?? true,
      ...(dto.supplierId !== undefined && {
        supplierId: dto.supplierId || null,
      }),
    };
    const rule = await this.prisma.autoReorderRule.upsert({
      where: {
        businessId_inventoryItemId: {
          businessId,
          inventoryItemId: dto.inventoryItemId,
        },
      },
      create: {
        businessId,
        inventoryItemId: dto.inventoryItemId,
        ...data,
      },
      update: data,
      include: PurchaseOrderService.RULE_INCLUDE,
    });
    await this.prisma.auditLog.create({
      data: {
        businessId,
        userId: actor.userId,
        action: 'UPDATE',
        resource: 'auto_reorder_rule',
        resourceId: rule.id,
        details: {
          inventoryItemId: dto.inventoryItemId,
          reorderPoint: data.reorderPoint,
          reorderQuantity: data.reorderQuantity,
          supplierId: rule.supplierId,
          enabled: rule.enabled,
        } as object,
        ipAddress: actor.context?.ipAddress,
        userAgent: actor.context?.userAgent,
      },
    });
    return PurchaseOrderService.ruleView(rule);
  }

  // ─── Scheduled Auto-Reorder (BE-INV-17, CAT-22) ──────────────────────

  /**
   * Draft POs for items at or below their reorder point. Only enabled rules
   * on active items of active businesses with the `inventory` feature on;
   * an item already on an open PO (draft, sent or partly received) is
   * skipped. One draft per business and supplier (`source = auto_reorder`,
   * the rule's supplier or none). Quantities in the item's display unit;
   * prices at the average cost; Decimal throughout.
   */
  @Cron('0 */6 * * *')
  @CronLock('purchase-order:auto-reorder')
  async checkAutoReorder() {
    this.logger.log('Running auto-reorder check across all businesses...');

    const rules = await this.prisma.autoReorderRule.findMany({
      where: {
        enabled: true,
        // RX-47: warehouse-sourced and velocity rules only ever produce
        // suggestions a manager confirms (Inventory › Reorder).
        source: 'supplier',
        mode: 'fixed',
        inventoryItem: { isActive: true, trackStock: true },
        business: { status: 'active', enabledFeatures: { has: 'inventory' } },
      },
      include: {
        inventoryItem: {
          select: {
            id: true,
            businessId: true,
            stockBase: true,
            displayUnit: true,
            baseUnit: true,
            isActive: true,
            units: { select: { name: true, factorBase: true } },
          },
        },
        supplier: { select: { id: true, status: true } },
      },
    });

    let created = 0;
    let skipped = 0;
    const byBusiness = new Map<string, typeof rules>();
    for (const rule of rules) {
      // The rule and its item must be the same tenant's.
      if (rule.inventoryItem.businessId !== rule.businessId) continue;
      const list = byBusiness.get(rule.businessId) ?? [];
      list.push(rule);
      byBusiness.set(rule.businessId, list);
    }

    for (const [businessId, businessRules] of byBusiness) {
      // Pricing v3 §3.11: rules only run while the plan (or a grant) has
      // `inventory-automation`; they stay saved for an upgrade.
      if (
        !businessFeatureGranted(
          await loadGuestFeatureState(null, this.prisma, businessId),
          'inventory-automation',
        )
      ) {
        skipped += businessRules.length;
        continue;
      }
      const open = await this.prisma.purchaseOrderItem.findMany({
        where: {
          businessId,
          inventoryItemId: { in: businessRules.map((r) => r.inventoryItemId) },
          closedAt: null,
          purchaseOrder: {
            businessId,
            status: {
              in: [
                PO_STATUSES.DRAFT,
                PO_STATUSES.PENDING_APPROVAL,
                PO_STATUSES.SENT,
                PO_STATUSES.PARTIALLY_RECEIVED,
              ],
            },
          },
        },
        select: { inventoryItemId: true },
      });
      const onOrder = new Set(open.map((o) => o.inventoryItemId));
      const groups = new Map<string, PoLineInput[]>();
      for (const rule of businessRules) {
        const factor = unitFactor(
          rule.inventoryItem.displayUnit,
          rule.inventoryItem.baseUnit as BaseUnit,
          rule.inventoryItem.units,
        );
        if (!factor) {
          this.logger.warn(
            `Auto-reorder skipped item ${rule.inventoryItemId}: unknown display unit ${rule.inventoryItem.displayUnit}`,
          );
          continue;
        }
        const pointBase = dec(rule.reorderPoint).mul(factor);
        if (dec(rule.inventoryItem.stockBase).gt(pointBase)) continue;
        if (onOrder.has(rule.inventoryItemId)) {
          skipped++;
          continue;
        }
        const supplierKey =
          rule.supplier && rule.supplier.status === 'active'
            ? rule.supplier.id
            : '';
        const list = groups.get(supplierKey) ?? [];
        // RX-47: with a max level, order up to it (at least the reorder
        // quantity); without one, the reorder quantity as before.
        const quantity = PurchaseOrderService.autoReorderQty(
          dec(rule.inventoryItem.stockBase),
          factor,
          rule.reorderQuantity,
          rule.maxLevel,
          rule.inventoryItem.baseUnit === 'pc',
        );
        list.push({
          inventoryItemId: rule.inventoryItemId,
          quantity,
          unit: rule.inventoryItem.displayUnit,
        });
        groups.set(supplierKey, list);
      }
      for (const [supplierKey, items] of groups) {
        try {
          await this.createAutoReorderDraft(
            businessId,
            supplierKey || null,
            items,
          );
          created++;
        } catch (error) {
          this.logger.error(
            `Failed to create auto-reorder PO for business ${businessId}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    }

    this.logger.log(
      `Auto-reorder check complete: ${created} POs created, ${skipped} items skipped (already on an open PO)`,
    );
    return { created, skipped };
  }

  /**
   * RX-47: the auto-reorder quantity in the display unit: up to `maxLevel`
   * from today's stock (at least `reorderQuantity`), rounded up (whole
   * display units for pieces, else 3 dp), or `reorderQuantity` when the rule
   * has no max. The cron counts stock on hand only (an item already on an
   * open PO is skipped); Inventory › Reorder also counts inbound transfers
   * and stock promised to other branches.
   */
  static autoReorderQty(
    stockBase: Decimal,
    factor: Decimal,
    reorderQuantity: Prisma.Decimal | string | number,
    maxLevel: Prisma.Decimal | string | number | null,
    wholeUnits = false,
  ): Decimal {
    const minimum = dec(reorderQuantity);
    if (maxLevel == null) return minimum;
    const upTo = dec(maxLevel)
      .sub(stockBase.div(factor))
      .toDecimalPlaces(wholeUnits ? 0 : 3, Prisma.Decimal.ROUND_CEIL);
    return upTo.gt(minimum) ? upTo : minimum;
  }

  private async createAutoReorderDraft(
    businessId: string,
    supplierId: string | null,
    items: PoLineInput[],
  ) {
    const { timeZone, tax } = await this.contextOf(businessId);
    const orderDate = new Date(
      `${formatDateOnlyInTz(new Date(), timeZone)}T00:00:00.000Z`,
    );
    await this.prisma.$transaction(async (tx) => {
      const supplier = await this.supplierTaxOf(tx, businessId, supplierId);
      const supplierStateCode = supplier?.stateCode ?? null;
      const supply = purchaseSupplyType(tax, supplierStateCode);
      const headsSupply = purchaseHeadsSupply(supply, supplier);
      const { lines, amounts } = await this.resolveLines(
        tx,
        businessId,
        items,
        {
          tax,
          supply: headsSupply,
          orderDate,
        },
      );
      const totalAmount = amounts.totalAmount;
      const [{ next }] = await tx.$queryRaw<{ next: number }[]>`
        SELECT coalesce(max("number"), 0)::int + 1 AS next
        FROM "purchase_orders" WHERE "business_id" = ${businessId}`;
      const orderNumber = formatPurchaseOrderNumber(next);
      const po = await tx.purchaseOrder.create({
        data: {
          businessId,
          supplierId,
          source: 'auto_reorder',
          number: next,
          orderNumber,
          status: PO_STATUSES.DRAFT,
          orderDate,
          ...amounts,
          supplyType: supply,
          placeOfSupply: tax.placeOfSupply,
          supplierStateCode,
          notes: 'Auto-generated by reorder rules',
          createdBy: 'system',
          items: { create: lines.map(nested) },
        },
        select: { id: true },
      });
      await tx.auditLog.create({
        data: {
          businessId,
          userId: 'system',
          action: 'CREATE',
          resource: 'purchase_order',
          resourceId: po.id,
          details: {
            orderNumber,
            source: 'auto_reorder',
            supplierId,
            itemCount: lines.length,
            totalAmount,
          } as object,
        },
      });
      this.logger.log(
        `Auto-reorder PO ${orderNumber} created for business ${businessId} with ${lines.length} items`,
      );
    });
  }

  /** For barcode receive: open lines (sent / partly received) of an item. */
  async openLinesFor(
    db: Pick<Prisma.TransactionClient, 'purchaseOrderItem'>,
    businessId: string,
    inventoryItemIds: readonly string[],
  ) {
    return db.purchaseOrderItem.findMany({
      where: {
        businessId,
        inventoryItemId: { in: [...inventoryItemIds] },
        closedAt: null,
        purchaseOrder: {
          businessId,
          status: { in: OPEN_FOR_RECEIVE },
        },
      },
      select: {
        id: true,
        inventoryItemId: true,
        purchaseOrderId: true,
        purchaseOrder: { select: { orderNumber: true } },
      },
    });
  }
}
