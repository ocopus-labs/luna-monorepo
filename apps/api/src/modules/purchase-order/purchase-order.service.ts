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
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  canCloseLineShort,
  canSeeStockCost,
  formatPurchaseOrderNumber,
  PURCHASE_ORDER_STATUSES,
  RECEIVE_OVER_REASONS,
  RECEIVE_SHORT_REASONS,
  STANDARD_UNITS,
  type BaseUnit,
  type PurchaseOrderSource,
  type PurchaseOrderStatus,
  type ReceiveVerdict,
} from '@ocopus/domain';
import {
  dec,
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
import { loadInventoryFlags } from 'src/modules/inventory/inventory-flags';
import { postMovements } from 'src/modules/inventory/stock-ledger';
import { StockAvailabilityService } from 'src/modules/inventory/stock-availability.service';
import { SupplierService } from './supplier.service';
import {
  DATE_KEY,
  type AutoReorderRuleDto,
  type CreateAutoReorderRuleDto,
  type CreatePurchaseOrderDto,
  type CreatePurchaseOrderItemDto,
  type PurchaseOrderDto,
  type PurchaseOrderLineDto,
  type PurchaseReceiptDto,
  type ReceiveItemsDto,
  type UpdatePurchaseOrderDto,
} from './dto';

const PO_STATUSES = PURCHASE_ORDER_STATUSES;
const OPEN_FOR_RECEIVE = [PO_STATUSES.SENT, PO_STATUSES.PARTIALLY_RECEIVED];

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
  supplier: { select: { id: true, name: true, status: true } },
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
    include: {
      lines: {
        orderBy: { createdAt: 'asc' },
        include: {
          purchaseOrderItem: {
            select: {
              unit: true,
              inventoryItem: { select: { name: true } },
            },
          },
        },
      },
    },
  },
} satisfies Prisma.PurchaseOrderInclude;

type LoadedPo = Prisma.PurchaseOrderGetPayload<{ include: typeof PO_INCLUDE }>;
type LoadedReceipt = Prisma.PurchaseReceiptGetPayload<{
  include: (typeof RECEIPTS_INCLUDE)['receipts']['include'];
}>;

/** No role = the system or an owner-scoped agent: sees costs. */
const seesCost = (actor: Pick<PurchaseActor, 'role' | 'canSeeCost'>): boolean =>
  actor.canSeeCost ?? (actor.role == null ? true : canSeeStockCost(actor.role));

/** A resolved line for a nested `items.create` (the tenant comes from the PO). */
const nested = <T extends { restaurantId: string }>(
  l: T,
): Omit<T, 'restaurantId'> => {
  const { restaurantId, ...rest } = l;
  void restaurantId;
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

/**
 * Purchase orders and receiving (inventory-brief §5.7, PRD 09 §5.3,
 * BE-INV-01, -02, -14..18, -31). Every query is scoped by `restaurantId`;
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
    };
  }

  private static receiptView(
    r: LoadedReceipt,
    canSeeCost: boolean,
  ): PurchaseReceiptDto {
    return {
      id: r.id,
      receivedAt: r.receivedAt.toISOString(),
      receivedBy: r.receivedByName ?? 'Unknown',
      note: r.note,
      value: canSeeCost
        ? r.lines.reduce((s, l) => s.add(dec(l.value)), ZERO).toFixed(2)
        : null,
      lines: r.lines.map((l) => ({
        id: l.id,
        purchaseOrderItemId: l.purchaseOrderItemId,
        inventoryItemId: l.inventoryItemId,
        name: l.purchaseOrderItem.inventoryItem.name,
        unit: l.purchaseOrderItem.unit ?? '',
        qty: dec(l.qty).toFixed(3),
        qtyBase: dec(l.qtyBase).toFixed(3),
        receivedTotalBase: dec(l.receivedTotalBase).toFixed(3),
        variancePct: dec(l.variancePct).toFixed(2),
        verdict: l.verdict as ReceiveVerdict,
        reasonCode: l.reasonCode,
        note: l.note,
        unitCost: canSeeCost ? dec(l.unitCost).toFixed(4) : null,
        value: canSeeCost ? dec(l.value).toFixed(2) : null,
      })),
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
          }
        : null,
      orderDate: dateKey(po.orderDate)!,
      expectedDate: dateKey(po.expectedDate),
      notes: po.notes,
      totalAmount: canSeeCost ? dec(po.totalAmount).toFixed(2) : null,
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
      receipts: receipts.map((r) =>
        PurchaseOrderService.receiptView(r, canSeeCost),
      ),
    };
  }

  // ── Helpers ──────────────────────────────────────────────────────────

  private async timeZoneOf(restaurantId: string): Promise<string> {
    const row = await this.prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: { timezone: true },
    });
    return row?.timezone && isValidTimeZone(row.timezone)
      ? row.timezone
      : 'UTC';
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
    db: Pick<Prisma.TransactionClient, 'inventoryItem'>,
    restaurantId: string,
    items: readonly PoLineInput[],
  ) {
    const ids = [...new Set(items.map((i) => i.inventoryItemId))];
    const found = await db.inventoryItem.findMany({
      where: { id: { in: ids }, restaurantId, isActive: true },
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
    let total = ZERO;
    const lines = items.map((it, index) => {
      const item = byId.get(it.inventoryItemId);
      if (!item) {
        throw new UnprocessableEntityException({
          code: 'INVENTORY_ITEM_INVALID',
          message:
            'A line names an item that is not in your inventory. Pick it again.',
          details: { index },
        });
      }
      if (seen.has(it.inventoryItemId)) {
        throw new UnprocessableEntityException({
          code: 'INVENTORY_ITEM_INVALID',
          message: 'The same item is on this order twice. Combine the lines.',
          details: { index, reason: 'duplicate' },
        });
      }
      seen.add(it.inventoryItemId);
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
      total = total.add(roundMoney(qty.mul(price)));
      return {
        restaurantId,
        inventoryItemId: item.id,
        quantity: qty.toFixed(3),
        unitPrice: price.toFixed(4),
        receivedQuantity: '0',
        unit: custom
          ? custom.name
          : STANDARD_UNITS[unit.toLowerCase()]
            ? unit.toLowerCase()
            : unit,
        factorBase: factor.toFixed(6),
        qtyBase: roundQty(qty.mul(factor)).toFixed(3),
        sortOrder: index,
      };
    });
    if (total.gt(MAX_PO_TOTAL)) {
      throw new UnprocessableEntityException({
        code: 'INVENTORY_ITEM_INVALID',
        message: 'This order is too large for one purchase order. Split it.',
        details: { field: 'items' },
      });
    }
    return { lines, totalAmount: roundMoney(total).toFixed(2) };
  }

  private async load(
    db: Pick<Prisma.TransactionClient, 'purchaseOrder'>,
    restaurantId: string,
    id: string,
  ): Promise<LoadedPo> {
    const po = await db.purchaseOrder.findFirst({
      where: { id, restaurantId },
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
      restaurantId: businessId,
      ...(options.status === 'open'
        ? {
            status: {
              in: [
                PO_STATUSES.DRAFT,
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
            restaurantId: businessId,
            inventoryItemId: options.inventoryItemId,
          },
        },
      }),
      ...(q && {
        OR: [
          { orderNumber: { contains: q, mode: 'insensitive' } },
          {
            supplier: {
              restaurantId: businessId,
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
    restaurantId: string,
    poIds: readonly string[],
  ): Promise<Map<string, Decimal>> {
    if (!poIds.length) return new Map();
    const rows = await this.prisma.$queryRaw<
      { po_id: string; value: Prisma.Decimal | null }[]
    >(Prisma.sql`
      SELECT r."purchase_order_id" AS po_id, sum(l."value") AS value
      FROM "purchase_receipt_lines" l
      JOIN "purchase_receipts" r ON r."id" = l."receipt_id" AND r."restaurant_id" = l."restaurant_id"
      WHERE l."restaurant_id" = ${restaurantId}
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
      where: { id: poId, restaurantId: businessId },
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
    const timeZone = await this.timeZoneOf(businessId);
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
        const { lines, totalAmount } = await this.resolveLines(
          tx,
          businessId,
          dto.items,
        );
        const [{ next }] = await tx.$queryRaw<{ next: number }[]>`
          SELECT coalesce(max("number"), 0)::int + 1 AS next
          FROM "purchase_orders" WHERE "restaurant_id" = ${businessId}`;
        const orderNumber = formatPurchaseOrderNumber(next);
        const now = new Date();
        const po = await tx.purchaseOrder.create({
          data: {
            restaurantId: businessId,
            supplierId: dto.supplierId ?? null,
            source: 'manual',
            number: next,
            orderNumber,
            status: send ? PO_STATUSES.SENT : PO_STATUSES.DRAFT,
            orderDate,
            expectedDate,
            totalAmount,
            notes: dto.notes?.trim() || null,
            createdBy: actor.userId,
            idempotencyKey: dto.idempotencyKey ?? null,
            requestHash: dto.idempotencyKey ? requestHash : null,
            ...(send && { sentAt: now, sentBy: actor.userId }),
            items: { create: lines.map(nested) },
          },
          select: { id: true },
        });
        await tx.auditLog.create({
          data: {
            restaurantId: businessId,
            userId: actor.userId,
            action: 'CREATE',
            resource: 'purchase_order',
            resourceId: po.id,
            details: {
              orderNumber,
              totalAmount,
              itemCount: lines.length,
              supplierId: dto.supplierId ?? null,
              sent: send,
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
      where: { restaurantId: businessId, idempotencyKey: key },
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
    const timeZone = await this.timeZoneOf(businessId);
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "purchase_orders" WHERE "id" = ${poId} AND "restaurant_id" = ${businessId} FOR UPDATE`;
      const po = await tx.purchaseOrder.findFirst({
        where: { id: poId, restaurantId: businessId },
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
      let totalAmount: string | undefined;
      if (dto.items) {
        const resolved = await this.resolveLines(tx, businessId, dto.items);
        totalAmount = resolved.totalAmount;
        await tx.purchaseOrderItem.deleteMany({
          where: { purchaseOrderId: poId, restaurantId: businessId },
        });
        await tx.purchaseOrderItem.createMany({
          data: resolved.lines.map((l) => ({ ...l, purchaseOrderId: poId })),
        });
      }
      const moved = await tx.purchaseOrder.updateMany({
        where: {
          id: poId,
          restaurantId: businessId,
          status: PO_STATUSES.DRAFT,
        },
        data: {
          ...(dto.supplierId !== undefined && { supplierId: dto.supplierId }),
          orderDate,
          expectedDate,
          ...(dto.notes !== undefined && { notes: dto.notes?.trim() || null }),
          ...(totalAmount !== undefined && { totalAmount }),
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
          restaurantId: businessId,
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
    await this.prisma.$transaction(async (tx) => {
      const po = await tx.purchaseOrder.findFirst({
        where: { id: poId, restaurantId: businessId },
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
      const sent = await tx.purchaseOrder.updateMany({
        where: {
          id: poId,
          restaurantId: businessId,
          status: PO_STATUSES.DRAFT,
        },
        data: {
          status: PO_STATUSES.SENT,
          supplierId: target,
          sentAt: new Date(),
          sentBy: actor.userId,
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
          restaurantId: businessId,
          userId: actor.userId,
          action: 'UPDATE',
          resource: 'purchase_order',
          resourceId: poId,
          details: {
            action: 'mark_sent',
            orderNumber: po.orderNumber,
            supplierId: target,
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
    const requestHash = requestFingerprint({
      poId,
      items: dto.items,
      note: dto.note ?? null,
    });
    const flags = await loadInventoryFlags(this.prisma, businessId);
    const rules = {
      enforced: flags.settings.receivingToleranceEnforced,
      tolerancePct: flags.settings.receivingTolerancePct,
      overMaxPct: flags.settings.receivingOverMaxPct,
    };

    const result = await this.prisma
      .$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "purchase_orders" WHERE "id" = ${poId} AND "restaurant_id" = ${businessId} FOR UPDATE`;
        const po = await tx.purchaseOrder.findFirst({
          where: { id: poId, restaurantId: businessId },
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
              restaurantId: businessId,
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
                : `This purchase order is ${po.status.replace('_', ' ')}. Nothing more can be received.`,
            details: { status: po.status },
          });
        }

        const receipt = await tx.purchaseReceipt.create({
          data: {
            restaurantId: businessId,
            purchaseOrderId: poId,
            idempotencyKey: dto.idempotencyKey ?? null,
            requestHash,
            receivedBy: actor.userId,
            receivedByName: actor.name,
            note: dto.note?.trim() || null,
          },
          select: { id: true },
        });

        const movements: Parameters<typeof postMovements>[2][number][] = [];
        for (const r of dto.items) {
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
          if (qty.isZero() && !r.closeShort) {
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
          const unitCost = roundPrice(dec(r.unitCost ?? line.unitPrice));
          const unitCostBase = roundCost(unitCost.div(factor));
          const value = roundMoney(qty.mul(unitCost));
          const closes = v.closes;

          // Increment on the locked row; never set from a snapshot.
          await tx.purchaseOrderItem.updateMany({
            where: {
              id: line.id,
              purchaseOrderId: poId,
              restaurantId: businessId,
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
              restaurantId: businessId,
              receiptId: receipt.id,
              purchaseOrderItemId: line.id,
              inventoryItemId: line.inventoryItemId,
              qty: qty.toFixed(3),
              qtyBase: qtyBase.toFixed(3),
              unitCost: unitCost.toFixed(4),
              unitCostBase: unitCostBase.toFixed(6),
              value: value.toFixed(2),
              receivedTotalBase: v.receivedTotalBase.toFixed(3),
              variancePct: v.variancePct.toFixed(2),
              verdict: v.verdict,
              reasonCode: v.needsReason ? (r.reasonCode ?? null) : null,
              note: r.note?.trim() || null,
            },
          });
          if (!line.inventoryItem.trackStock || qtyBase.isZero()) continue;
          movements.push({
            inventoryItemId: line.inventoryItemId,
            kind: 'receive',
            qtyBase,
            unitCostBase,
            sourceType: 'po_receipt_line',
            sourceId: receiptLine.id,
            reason: `Received on ${po.orderNumber}`,
            reference: poId,
            withinTolerance: v.verdict === 'within',
            reasonCode: v.needsReason ? (r.reasonCode ?? null) : null,
            performedById: actor.userId,
            performedBy: actor.name,
          });
        }
        await postMovements(tx, businessId, movements);

        const after = await tx.purchaseOrderItem.findMany({
          where: { purchaseOrderId: poId, restaurantId: businessId },
          select: { closedAt: true },
        });
        const done = after.every((i) => i.closedAt !== null);
        const status = done
          ? PO_STATUSES.RECEIVED
          : PO_STATUSES.PARTIALLY_RECEIVED;
        const moved = await tx.purchaseOrder.updateMany({
          where: {
            id: poId,
            restaurantId: businessId,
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
            restaurantId: businessId,
            userId: actor.userId,
            action: 'UPDATE',
            resource: 'purchase_order',
            resourceId: poId,
            details: {
              action: 'receive_items',
              orderNumber: po.orderNumber,
              receiptId: receipt.id,
              receivedCount: dto.items.length,
              newStatus: status,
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
        if (dto.idempotencyKey && isUniqueViolation(err)) {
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
      await tx.$queryRaw`SELECT "id" FROM "purchase_orders" WHERE "id" = ${poId} AND "restaurant_id" = ${businessId} FOR UPDATE`;
      const po = await tx.purchaseOrder.findFirst({
        where: { id: poId, restaurantId: businessId },
        select: { status: true, orderNumber: true },
      });
      if (!po) throw new NotFoundException('Purchase order not found');
      const cancelled = await tx.purchaseOrder.updateMany({
        where: {
          id: poId,
          restaurantId: businessId,
          status: {
            in: [
              PO_STATUSES.DRAFT,
              PO_STATUSES.SENT,
              PO_STATUSES.PARTIALLY_RECEIVED,
            ],
          },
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
          restaurantId: businessId,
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
      where: { restaurantId: businessId },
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
      where: { id: dto.inventoryItemId, restaurantId: businessId },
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
        restaurantId_inventoryItemId: {
          restaurantId: businessId,
          inventoryItemId: dto.inventoryItemId,
        },
      },
      create: {
        restaurantId: businessId,
        inventoryItemId: dto.inventoryItemId,
        ...data,
      },
      update: data,
      include: PurchaseOrderService.RULE_INCLUDE,
    });
    await this.prisma.auditLog.create({
      data: {
        restaurantId: businessId,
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
        inventoryItem: { isActive: true, trackStock: true },
        restaurant: { status: 'active', enabledFeatures: { has: 'inventory' } },
      },
      include: {
        inventoryItem: {
          select: {
            id: true,
            restaurantId: true,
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
      if (rule.inventoryItem.restaurantId !== rule.restaurantId) continue;
      const list = byBusiness.get(rule.restaurantId) ?? [];
      list.push(rule);
      byBusiness.set(rule.restaurantId, list);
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
          restaurantId: businessId,
          inventoryItemId: { in: businessRules.map((r) => r.inventoryItemId) },
          closedAt: null,
          purchaseOrder: {
            restaurantId: businessId,
            status: {
              in: [
                PO_STATUSES.DRAFT,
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
        list.push({
          inventoryItemId: rule.inventoryItemId,
          quantity: dec(rule.reorderQuantity),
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

  private async createAutoReorderDraft(
    businessId: string,
    supplierId: string | null,
    items: PoLineInput[],
  ) {
    const timeZone = await this.timeZoneOf(businessId);
    await this.prisma.$transaction(async (tx) => {
      const { lines, totalAmount } = await this.resolveLines(
        tx,
        businessId,
        items,
      );
      const [{ next }] = await tx.$queryRaw<{ next: number }[]>`
        SELECT coalesce(max("number"), 0)::int + 1 AS next
        FROM "purchase_orders" WHERE "restaurant_id" = ${businessId}`;
      const orderNumber = formatPurchaseOrderNumber(next);
      const po = await tx.purchaseOrder.create({
        data: {
          restaurantId: businessId,
          supplierId,
          source: 'auto_reorder',
          number: next,
          orderNumber,
          status: PO_STATUSES.DRAFT,
          orderDate: new Date(
            `${formatDateOnlyInTz(new Date(), timeZone)}T00:00:00.000Z`,
          ),
          totalAmount,
          notes: 'Auto-generated by reorder rules',
          createdBy: 'system',
          items: { create: lines.map(nested) },
        },
        select: { id: true },
      });
      await tx.auditLog.create({
        data: {
          restaurantId: businessId,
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
        restaurantId: businessId,
        inventoryItemId: { in: [...inventoryItemIds] },
        closedAt: null,
        purchaseOrder: {
          restaurantId: businessId,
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
