import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import {
  ADJUST_REASONS,
  allowedManualMovements,
  baseUnitOf,
  canSeeStockCost,
  STANDARD_UNITS,
  WASTE_REASONS,
  type BaseUnit,
  type InventoryKind,
  type ManualMovementKind,
  type StockMovementKind,
  type StockStatus,
  USER_ROLES,
  COVER_WINDOW_DAYS,
  daysOfCover,
  observedUsageDays,
} from '@ocopus/domain';
import { v4 as uuidv4 } from 'uuid';
import { PrismaService } from 'src/modules/prisma';
import { AuditLogService } from 'src/lib/common';
import {
  dec,
  EVER_STOCKED_SQL,
  EVER_STOCKED_WHERE,
  roundCost,
  roundMoney,
  roundQty,
  stockStatusOf,
  storedStatusOf,
  toBase,
  unitFactor,
  ZERO,
  type CustomUnit,
  type Decimal,
} from 'src/lib/inventory';
import {
  emitCatalogStockState,
  type CatalogStockStateChange,
} from 'src/lib/events/inventory.events';
import {
  isUniqueViolation,
  requestFingerprint,
} from 'src/lib/common/utils/idempotency.util';
import { businessFinanceContext } from 'src/lib/common/utils/finance-range.util';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import type {
  CreateInventoryItemDto,
  InventoryItemDto,
  InventoryStatsDto,
  InventoryUnitInputDto,
  ScanReceiveDto,
  StockMovementDto,
  StockMovementRowDto,
  StockTransactionDto,
  UpdateInventoryItemDto,
} from './dto';
import { INVENTORY_STATUSES, type InventoryItem } from './interfaces';
import { postMovements } from './stock-ledger';
import { StockAvailabilityService } from './stock-availability.service';
import { loadInventoryFlags } from './inventory-flags';

/** Who is acting, for the role rules (inventory-brief §3) and the audit row. */
export interface InventoryActor {
  userId: string;
  name: string;
  role?: string | null;
  context?: { ipAddress?: string; userAgent?: string };
}

const ITEM_INCLUDE = {
  units: { orderBy: { createdAt: 'asc' as const } },
} satisfies Prisma.InventoryItemInclude;
type ItemRow = Prisma.InventoryItemGetPayload<{ include: typeof ITEM_INCLUDE }>;

/** Status filters on the stock list (the tabs). */
export type StockListStatus = StockStatus | 'low';

export interface InventoryListOptions {
  category?: string;
  status?: string;
  kind?: InventoryKind;
  q?: string;
  isActive?: boolean;
  lowStock?: boolean;
  limit?: number;
  offset?: number;
}

const DAY_MS = 86_400_000;
/** Units a custom unit's name can't take: the measuring ones. */
const MEASURING_UNITS: ReadonlySet<string> = new Set([
  'kg',
  'g',
  'mg',
  'l',
  'ml',
  'pc',
  'piece',
  'dozen',
]);
/** "Not counted" on the Stock page: no count in this many days. */
const NOT_COUNTED_DAYS = 14;

/** Net recipe usage in the cover window, and when it was first seen. */
export interface ItemUsage {
  used: Decimal;
  firstAt: Date | null;
}

/** The reason list a manual movement kind accepts. */
const REASONS_FOR: Record<
  Exclude<ManualMovementKind, 'add'>,
  readonly string[]
> = {
  waste: WASTE_REASONS,
  remove: [...ADJUST_REASONS, ...WASTE_REASONS],
  adjust: ADJUST_REASONS,
};

/**
 * Stock items and their manual movements (inventory-brief §5.1, BE-INV-05,
 * -06, -10, -11, -12, -15, -21, -22). Every stock change goes through the
 * ledger writer (`stock-ledger.ts`); this service never writes `stock_base`
 * itself.
 */
@Injectable()
export class InventoryService {
  private readonly logger = new Logger(InventoryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogService: AuditLogService,
    private readonly availability: StockAvailabilityService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  // ── Shapes ───────────────────────────────────────────────────────────

  static factorOf(displayUnit: string): Decimal {
    return dec(STANDARD_UNITS[displayUnit.toLowerCase()]?.factor ?? '1');
  }

  /** The legacy columns, written in step from the base columns (one release). */
  static legacyColumns(v: {
    stockBase: Decimal;
    parBase: Decimal;
    avgCostBase: Decimal;
    displayUnit: string;
    isActive: boolean;
  }) {
    const f = InventoryService.factorOf(v.displayUnit);
    return {
      unit: v.displayUnit,
      currentStock: roundQty(v.stockBase.div(f)).toFixed(3),
      minimumStock: roundQty(v.parBase.div(f)).toFixed(3),
      costPerUnit: roundMoney(v.avgCostBase.mul(f)).toFixed(2),
      totalValue: roundMoney(v.stockBase.mul(v.avgCostBase)).toFixed(2),
      status: v.isActive
        ? storedStatusOf(stockStatusOf(v.stockBase, v.parBase))
        : INVENTORY_STATUSES.DISCONTINUED,
    };
  }

  toDto(
    item: ItemRow,
    opts: { canSeeCost: boolean; usage?: ItemUsage | null; now?: Date },
  ): InventoryItemDto {
    const stock = dec(item.stockBase);
    const cover = InventoryService.coverOf(stock, opts.usage, opts.now);
    return {
      id: item.id,
      name: item.name,
      sku: item.sku,
      barcode: item.barcode,
      barcodeFormat: item.barcodeFormat,
      category: item.category,
      kind: item.kind as InventoryKind,
      baseUnit: item.baseUnit as BaseUnit,
      displayUnit: item.displayUnit,
      units: item.units.map((u) => ({
        id: u.id,
        name: u.name,
        factorBase: u.factorBase.toFixed(6),
        isPurchaseDefault: u.isPurchaseDefault,
        isCountDefault: u.isCountDefault,
      })),
      stockBase: stock.toFixed(3),
      parBase: item.parBase.toFixed(3),
      status: stockStatusOf(stock, item.parBase),
      yieldPct: item.yieldPct.toFixed(2),
      tolerancePct: item.tolerancePct?.toFixed(2) ?? null,
      toleranceAbsBase: item.toleranceAbsBase?.toFixed(3) ?? null,
      trackStock: item.trackStock,
      gatesAvailability: item.gatesAvailability,
      restockOnReturn: item.restockOnReturn,
      trackExpiry: item.trackExpiry,
      // A @db.Date: UTC midnight of the business-tz calendar date.
      expiryDate: item.expiryDate?.toISOString().slice(0, 10) ?? null,
      isActive: item.isActive,
      lastCountedAt: item.lastCountedAt?.toISOString() ?? null,
      coverState: cover.state,
      dailyUsageBase:
        cover.state === 'days' ? cover.dailyUsage.toFixed(3) : null,
      daysLeft: cover.state === 'days' ? cover.days.toFixed(1) : null,
      ...(opts.canSeeCost && {
        avgCostBase: item.avgCostBase.toFixed(6),
        lastCostBase: item.lastCostBase?.toFixed(6) ?? null,
        value: roundMoney(
          stock.gt(0) ? stock.mul(item.avgCostBase) : ZERO,
        ).toFixed(2),
      }),
      createdAt: item.createdAt.toISOString(),
      updatedAt: item.updatedAt.toISOString(),
    };
  }

  /**
   * Days of cover from the usage actually observed (CE-8): the window's
   * net usage over the days since the first sale in it, not over a fixed
   * 14 days. Too little history is `short_history`, shown as words.
   */
  static coverOf(stock: Decimal, usage?: ItemUsage | null, now = new Date()) {
    if (!usage) return daysOfCover({ stock: 0, used: 0, observedDays: 0 });
    return daysOfCover({
      stock: stock.toNumber(),
      used: usage.used.toNumber(),
      observedDays: observedUsageDays(usage.firstAt, now),
    });
  }

  /** Recipe usage per item over the cover window (−Σ sale rows). */
  private async usageFor(
    businessId: string,
    ids: readonly string[],
  ): Promise<Map<string, ItemUsage>> {
    if (!ids.length) return new Map();
    const since = new Date(Date.now() - COVER_WINDOW_DAYS * DAY_MS);
    const rows = await this.prisma.$queryRaw<
      { id: string; used: Prisma.Decimal; first_at: Date | null }[]
    >`
      SELECT "inventory_item_id" AS id, -SUM("qty_base") AS used,
        MIN("performed_at") AS first_at
      FROM "stock_transactions"
      WHERE "business_id" = ${businessId}
        AND "inventory_item_id" IN (${Prisma.join([...ids])})
        AND "kind" IN ('sale', 'sale_reversal')
        AND "performed_at" >= ${since}
      GROUP BY "inventory_item_id"`;
    return new Map(
      rows.map((r) => [r.id, { used: dec(r.used), firstAt: r.first_at }]),
    );
  }

  // ── Reads ────────────────────────────────────────────────────────────

  private static listWhere(
    businessId: string,
    o: InventoryListOptions | undefined,
    fields: Prisma.InventoryItemFieldRefs,
  ): Prisma.InventoryItemWhereInput {
    const where: Prisma.InventoryItemWhereInput = { businessId };
    const and: Prisma.InventoryItemWhereInput[] = [];
    if (o?.category) where.category = o.category;
    if (o?.kind) where.kind = o.kind;
    if (o?.isActive !== undefined) where.isActive = o.isActive;
    const q = o?.q?.trim();
    if (q) {
      and.push({
        OR: [
          { name: { contains: q, mode: 'insensitive' } },
          { sku: { startsWith: q, mode: 'insensitive' } },
          { barcode: q },
        ],
      });
    }
    const status = o?.lowStock ? 'low' : o?.status;
    if (status) {
      const tracked = { trackStock: true, isActive: true };
      switch (status) {
        case 'in_stock':
          and.push({ ...tracked, stockBase: { gt: fields.parBase } });
          break;
        case 'low_stock':
          and.push({ ...tracked, stockBase: { gt: 0, lte: fields.parBase } });
          break;
        case 'out_of_stock':
          and.push({ ...tracked, stockBase: 0 });
          break;
        case 'count_needed':
          and.push({ ...tracked, stockBase: { lt: 0 } });
          break;
        case 'low':
          // Legacy `lowStock=true`: low or out.
          and.push({ ...tracked, stockBase: { lte: fields.parBase } });
          break;
        case 'discontinued':
          where.isActive = false;
          break;
        default:
          break;
      }
    }
    if (and.length) where.AND = and;
    return where;
  }

  async findAll(
    businessId: string,
    options: InventoryListOptions | undefined,
    canSeeCost: boolean,
  ): Promise<{ items: InventoryItemDto[]; total: number }> {
    const where = InventoryService.listWhere(
      businessId,
      options,
      this.prisma.inventoryItem.fields,
    );
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.inventoryItem.findMany({
        where,
        include: ITEM_INCLUDE,
        orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
        ...(options?.limit !== undefined && { take: options.limit }),
        ...(options?.offset !== undefined && { skip: options.offset }),
      }),
      this.prisma.inventoryItem.count({ where }),
    ]);
    const usage = await this.usageFor(
      businessId,
      rows.map((r) => r.id),
    );
    return {
      items: rows.map((r) =>
        this.toDto(r, { canSeeCost, usage: usage.get(r.id) }),
      ),
      total,
    };
  }

  async findById(businessId: string, id: string): Promise<ItemRow | null> {
    return this.prisma.inventoryItem.findFirst({
      where: { id, businessId },
      include: ITEM_INCLUDE,
    });
  }

  async findByIdOrFail(businessId: string, id: string): Promise<ItemRow> {
    const item = await this.findById(businessId, id);
    if (!item)
      throw new NotFoundException(`Inventory item with ID ${id} not found`);
    return item;
  }

  async getItem(businessId: string, id: string, canSeeCost: boolean) {
    const item = await this.findByIdOrFail(businessId, id);
    const usage = await this.usageFor(businessId, [id]);
    return this.toDto(item, { canSeeCost, usage: usage.get(id) });
  }

  async findBySku(businessId: string, sku: string) {
    return this.prisma.inventoryItem.findFirst({
      where: { businessId, sku },
      include: ITEM_INCLUDE,
    });
  }

  async findByBarcode(businessId: string, barcode: string) {
    return this.prisma.inventoryItem.findFirst({
      where: { businessId, barcode, isActive: true },
      include: ITEM_INCLUDE,
    });
  }

  async getLowStockItems(businessId: string, canSeeCost = false) {
    const { items } = await this.findAll(
      businessId,
      { status: 'low', isActive: true, limit: 200, offset: 0 },
      canSeeCost,
    );
    return items;
  }

  /**
   * QA-F3 DSH-2: the home's reorder line, on the Stock page's own buckets
   * (`getInventoryStats`): `low` = tracked, active, 0 < stock ≤ par (the
   * Low tab, `status=low_stock`), `out` = stock exactly 0 (the Out tab,
   * `out_of_stock`) but only items that were ever stocked (CQ-21 V-35:
   * a size never received isn't "out", `EVER_STOCKED_*`). Negative stock is
   * the separate "Count needed" bucket and
   * isn't here. Counts are uncapped (one aggregate); `items` are the
   * `take` lowest of those, names and stock only (no cost for any role).
   */
  async getReorderSummary(
    businessId: string,
    take = 5,
  ): Promise<{
    low: number;
    out: number;
    items: Array<{
      id: string;
      name: string;
      stockBase: Prisma.Decimal;
      displayUnit: string;
    }>;
  }> {
    const [[agg], items] = await Promise.all([
      this.prisma.$queryRaw<{ low: number; out: number }[]>`
        SELECT
          count(*) FILTER (WHERE "stock_base" > 0 AND "stock_base" <= "par_base")::int AS low,
          count(*) FILTER (WHERE "stock_base" = 0 AND ${EVER_STOCKED_SQL})::int AS out
        FROM "inventory_items"
        WHERE "business_id" = ${businessId} AND "is_active" AND "track_stock"`,
      this.prisma.inventoryItem.findMany({
        where: {
          businessId,
          isActive: true,
          trackStock: true,
          stockBase: { gte: 0, lte: this.prisma.inventoryItem.fields.parBase },
          ...EVER_STOCKED_WHERE,
        },
        select: { id: true, name: true, stockBase: true, displayUnit: true },
        orderBy: [{ stockBase: 'asc' }, { name: 'asc' }],
        take,
      }),
    ]);
    return { low: agg?.low ?? 0, out: agg?.out ?? 0, items };
  }

  async getExpiringItems(
    businessId: string,
    daysAhead = 7,
    canSeeCost = false,
  ) {
    // Business-tz calendar dates (BE-INV-23): today's key + N days.
    const { timeZone } = await businessFinanceContext(this.prisma, businessId);
    const futureDate = new Date(
      Date.parse(`${formatDateOnlyInTz(new Date(), timeZone)}T00:00:00Z`) +
        daysAhead * DAY_MS,
    );
    const rows = await this.prisma.inventoryItem.findMany({
      where: {
        businessId,
        isActive: true,
        trackExpiry: true,
        expiryDate: { lte: futureDate },
      },
      include: ITEM_INCLUDE,
      orderBy: { expiryDate: 'asc' },
      take: 200,
    });
    return rows.map((r) => this.toDto(r, { canSeeCost }));
  }

  /**
   * One SQL aggregate (BE-INV-21): no row loading, no float sums, plus one
   * statement grouped by category (it replaced the old `groupBy`). UI-4b: the Stock page's health bar
   * (`trackedItems` = in stock + low + out + count needed, `inStockCount`
   * above its reorder level), whether any reorder level is set
   * (`reorderLevelsSet`), and, for cost roles only, the stock value per
   * category (`valueByCategory`, the business currency, decimal strings).
   */
  async getInventoryStats(
    businessId: string,
    canSeeCost: boolean,
  ): Promise<InventoryStatsDto> {
    const since = new Date(Date.now() - NOT_COUNTED_DAYS * DAY_MS);
    const { timeZone } = await businessFinanceContext(this.prisma, businessId);
    const expiryCutoff = new Date(
      Date.parse(`${formatDateOnlyInTz(new Date(), timeZone)}T00:00:00Z`) +
        7 * DAY_MS,
    );
    const [agg] = await this.prisma.$queryRaw<StatsAggregateRow[]>`
      SELECT
        count(*)::int AS total,
        count(*) FILTER (WHERE "is_active")::int AS active,
        count(*) FILTER (WHERE "is_active" AND "track_stock")::int AS tracked,
        count(*) FILTER (WHERE "is_active" AND "track_stock" AND "stock_base" > 0 AND "stock_base" > "par_base")::int AS in_stock,
        count(*) FILTER (WHERE "is_active" AND "track_stock" AND "stock_base" > 0 AND "stock_base" <= "par_base")::int AS low,
        count(*) FILTER (WHERE "is_active" AND "track_stock" AND "stock_base" = 0)::int AS out,
        count(*) FILTER (WHERE "is_active" AND "track_stock" AND "stock_base" < 0)::int AS count_needed,
        count(*) FILTER (WHERE "is_active" AND "track_stock" AND ("last_counted_at" IS NULL OR "last_counted_at" < ${since}))::int AS not_counted,
        count(*) FILTER (WHERE "is_active" AND "track_expiry" AND "expiry_date" <= ${expiryCutoff})::int AS expiring,
        count(*) FILTER (WHERE "is_active" AND "track_stock" AND "par_base" > 0)::int AS with_par,
        SUM(round(greatest("stock_base", 0) * "avg_cost_base", 2)) FILTER (WHERE "is_active") AS stock_value
      FROM "inventory_items"
      WHERE "business_id" = ${businessId}`;
    const categories = await this.prisma.$queryRaw<StatsCategoryRow[]>`
      SELECT "category" AS category,
             count(*)::int AS items,
             SUM(round(greatest("stock_base", 0) * "avg_cost_base", 2)) AS value
      FROM "inventory_items"
      WHERE "business_id" = ${businessId} AND "is_active"
      GROUP BY "category"`;
    return statsDto(agg, categories, canSeeCost);
  }

  /** Paged ledger rows of one item, newest first; sale rows of one order collapse. */
  async getMovements(
    businessId: string,
    itemId: string,
    options: { limit?: number; offset?: number; kind?: string },
    canSeeCost: boolean,
  ): Promise<{ movements: StockMovementRowDto[]; total: number }> {
    await this.findByIdOrFail(businessId, itemId);
    const where: Prisma.StockTransactionWhereInput = {
      businessId,
      inventoryItemId: itemId,
      ...(options.kind && { kind: options.kind }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.stockTransaction.findMany({
        where,
        orderBy: [{ performedAt: 'desc' }, { createdAt: 'desc' }],
        take: options.limit ?? 50,
        skip: options.offset ?? 0,
      }),
      this.prisma.stockTransaction.count({ where }),
    ]);
    const orderIds = [
      ...new Set(rows.map((r) => r.orderId).filter((v): v is string => !!v)),
    ];
    const orders = orderIds.length
      ? await this.prisma.order.findMany({
          where: { businessId, id: { in: orderIds } },
          select: { id: true, orderNumber: true, dailyNumber: true },
        })
      : [];
    const numberOf = new Map(
      orders.map((o) => [
        o.id,
        o.dailyNumber != null ? String(o.dailyNumber) : o.orderNumber,
      ]),
    );

    const out: StockMovementRowDto[] = [];
    for (const r of rows) {
      const prev = out[out.length - 1];
      const collapsible =
        (r.kind === 'sale' || r.kind === 'sale_reversal') && r.orderId;
      if (
        prev &&
        collapsible &&
        prev.kind === r.kind &&
        prev.orderId === r.orderId
      ) {
        prev.qtyBase = dec(prev.qtyBase).add(dec(r.qtyBase)).toFixed(3);
        prev.lineCount += 1;
        if (canSeeCost)
          prev.value = dec(prev.value ?? 0)
            .add(dec(r.value ?? 0))
            .toFixed(2);
        continue;
      }
      out.push({
        id: r.id,
        kind: r.kind as StockMovementKind,
        qtyBase: dec(r.qtyBase).toFixed(3),
        stockAfterBase: r.stockAfterBase?.toFixed(3) ?? null,
        reasonCode: r.reasonCode,
        // Manual notes, and the PO / prep reference on receive and production
        // rows ("Received on PO-0001"); never an order's internal text.
        note:
          r.sourceType === 'manual' ||
          r.sourceType === 'po_receipt_line' ||
          r.sourceType === 'production'
            ? r.reason
            : null,
        sourceType: r.sourceType,
        orderId: r.orderId,
        orderNumber: r.orderId ? (numberOf.get(r.orderId) ?? null) : null,
        lineCount: 1,
        stockOverride: r.stockOverride,
        performedBy: r.performedBy,
        performedAt: r.performedAt.toISOString(),
        ...(canSeeCost && {
          unitCostBase: r.unitCostBase?.toFixed(6) ?? null,
          value: r.value?.toFixed(2) ?? null,
        }),
      });
    }
    return { movements: out, total };
  }

  // ── Writes ───────────────────────────────────────────────────────────

  private static customUnitsOf(
    base: BaseUnit,
    units: readonly InventoryUnitInputDto[] | undefined,
  ): (CustomUnit & { isPurchaseDefault: boolean; isCountDefault: boolean })[] {
    const seen = new Set<string>();
    return (units ?? []).map((u, i) => {
      const key = u.name.trim().toLowerCase();
      // A custom unit may take a pack name ("Bag" = 25 kg, "Box" = 12 pc);
      // it can't shadow a measuring unit (kg, g, L, ml, pc, dozen).
      if (seen.has(key) || MEASURING_UNITS.has(key)) {
        throw new UnprocessableEntityException({
          code: 'UNIT_INCOMPATIBLE',
          message: `"${u.name}" is already a unit. Give each pack or measure its own name.`,
          details: { path: `units.${i}`, unit: u.name, reason: 'duplicate' },
        });
      }
      seen.add(key);
      return {
        name: u.name.trim(),
        factorBase: toBase(u.qty, u.unit, base, [], { path: `units.${i}` }),
        isPurchaseDefault: !!u.isPurchaseDefault,
        isCountDefault: !!u.isCountDefault,
      };
    });
  }

  private static async generateSku(
    tx: Prisma.TransactionClient,
    businessId: string,
  ) {
    for (let i = 0; i < 5; i++) {
      const sku = `INV-${uuidv4().slice(0, 6).toUpperCase()}`;
      const clash = await tx.inventoryItem.findFirst({
        where: { businessId, sku },
        select: { id: true },
      });
      if (!clash) return sku;
    }
    return `INV-${uuidv4().slice(0, 12).toUpperCase()}`;
  }

  async create(
    businessId: string,
    dto: CreateInventoryItemDto,
    actor: InventoryActor,
  ): Promise<InventoryItemDto> {
    const displayUnit = (dto.displayUnit ?? dto.unit ?? 'piece').toLowerCase();
    const base = baseUnitOf(displayUnit);
    if (!base) {
      throw new UnprocessableEntityException({
        code: 'UNIT_INCOMPATIBLE',
        message: `"${displayUnit}" is not a unit we know.`,
        details: { unit: displayUnit, reason: 'unknown' },
      });
    }
    const kind = dto.kind ?? 'raw';
    const units = InventoryService.customUnitsOf(base, dto.units);
    const f = InventoryService.factorOf(displayUnit);
    const unitCost = dto.unitCost ?? dto.costPerUnit;
    const avgCostBase =
      unitCost != null ? roundCost(dec(unitCost).div(f)) : ZERO;
    const parBase = roundQty(dec(dto.parLevel ?? dto.minimumStock ?? 0).mul(f));
    const opening = dto.openingStock
      ? toBase(dto.openingStock.qty, dto.openingStock.unit, base, units, {
          path: 'openingStock',
        })
      : dto.currentStock
        ? roundQty(dec(dto.currentStock).mul(f))
        : ZERO;
    const canSeeCost = canSeeStockCost(actor.role);

    if (dto.sku) {
      const existing = await this.prisma.inventoryItem.findFirst({
        where: { businessId, sku: dto.sku },
        select: { id: true },
      });
      if (existing)
        throw new ConflictException(`Item with SKU ${dto.sku} already exists`);
    }

    const created = await this.prisma.$transaction(async (tx) => {
      const sku =
        dto.sku ?? (await InventoryService.generateSku(tx, businessId));
      const item = await tx.inventoryItem.create({
        data: {
          businessId,
          name: dto.name.trim(),
          sku,
          barcode: dto.barcode || null,
          barcodeFormat: dto.barcodeFormat || null,
          category: dto.category,
          kind,
          baseUnit: base,
          displayUnit,
          stockBase: '0',
          parBase: parBase.toFixed(3),
          avgCostBase: avgCostBase.toFixed(6),
          lastCostBase: unitCost != null ? avgCostBase.toFixed(6) : null,
          yieldPct: dec(dto.yieldPct ?? 100).toFixed(2),
          tolerancePct:
            dto.tolerancePct != null ? dec(dto.tolerancePct).toFixed(2) : null,
          toleranceAbsBase:
            dto.toleranceAbs != null
              ? roundQty(dec(dto.toleranceAbs).mul(f)).toFixed(3)
              : null,
          trackStock: dto.trackStock ?? true,
          gatesAvailability: dto.gatesAvailability ?? kind !== 'supply',
          restockOnReturn: dto.restockOnReturn ?? kind === 'retail',
          trackExpiry: dto.trackExpiry || false,
          expiryDate: dto.expiryDate
            ? new Date(`${dto.expiryDate}T00:00:00Z`)
            : null,
          isActive: true,
          ...InventoryService.legacyColumns({
            stockBase: ZERO,
            parBase,
            avgCostBase,
            displayUnit,
            isActive: true,
          }),
          transactions: [],
          linkedMenuItems: [],
          alerts: [],
        },
      });
      if (units.length) {
        await tx.inventoryItemUnit.createMany({
          data: units.map((u) => ({
            businessId,
            inventoryItemId: item.id,
            name: u.name,
            factorBase: dec(u.factorBase).toFixed(6),
            isPurchaseDefault: u.isPurchaseDefault,
            isCountDefault: u.isCountDefault,
          })),
        });
      }
      if (opening.gt(0) && item.trackStock) {
        await postMovements(tx, businessId, [
          {
            inventoryItemId: item.id,
            kind: 'add',
            qtyBase: opening,
            // The opening stock is valued at the entered cost (already the average).
            unitCostBase: unitCost != null ? avgCostBase : null,
            sourceType: 'manual',
            reason: 'Opening stock',
            performedById: actor.userId,
            performedBy: actor.name,
          },
        ]);
        await tx.inventoryItem.updateMany({
          where: { id: item.id, businessId },
          data: { lastCountedAt: new Date() },
        });
      }
      await tx.auditLog.create({
        data: {
          businessId,
          userId: actor.userId,
          action: 'CREATE',
          resource: 'inventory',
          resourceId: item.id,
          details: {
            name: item.name,
            sku,
            kind,
            displayUnit,
            openingBase: opening.toFixed(3),
          } as object,
          ipAddress: actor.context?.ipAddress,
          userAgent: actor.context?.userAgent,
        },
      });
      return item;
    });

    this.logger.log(
      `Inventory item ${created.name} created for business ${businessId}`,
    );
    return this.getItem(businessId, created.id, canSeeCost);
  }

  async update(
    businessId: string,
    id: string,
    dto: UpdateInventoryItemDto,
    actor: InventoryActor,
  ): Promise<InventoryItemDto> {
    const flags = await loadInventoryFlags(this.prisma, businessId);
    const { changes } = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "inventory_items" WHERE "id" = ${id} AND "business_id" = ${businessId} FOR UPDATE`;
      const existing = await tx.inventoryItem.findFirst({
        where: { id, businessId },
        include: ITEM_INCLUDE,
      });
      if (!existing)
        throw new NotFoundException(`Inventory item with ID ${id} not found`);

      if (dto.sku && dto.sku !== existing.sku) {
        const dup = await tx.inventoryItem.findFirst({
          where: { businessId, sku: dto.sku },
          select: { id: true },
        });
        if (dup)
          throw new ConflictException(
            `Item with SKU ${dto.sku} already exists`,
          );
      }

      let base = existing.baseUnit as BaseUnit;
      let displayUnit = existing.displayUnit;
      const nextDisplay = (dto.displayUnit ?? dto.unit)?.toLowerCase();
      if (nextDisplay && nextDisplay !== displayUnit) {
        const nextBase = baseUnitOf(nextDisplay);
        if (!nextBase)
          throw new UnprocessableEntityException({
            code: 'UNIT_INCOMPATIBLE',
            message: `"${nextDisplay}" is not a unit we know.`,
            details: { unit: nextDisplay, reason: 'unknown' },
          });
        if (nextBase !== base) {
          const [lines, moves] = await Promise.all([
            tx.recipeLine.count({
              where: { businessId, inventoryItemId: id },
            }),
            tx.stockTransaction.count({
              where: { businessId, inventoryItemId: id },
            }),
          ]);
          if (!existing.stockBase.isZero() || lines > 0 || moves > 0) {
            throw new UnprocessableEntityException({
              code: 'UNIT_FAMILY_LOCKED',
              message: `${existing.name} is stocked by ${base === 'g' ? 'weight' : base === 'ml' ? 'volume' : 'count'} and already has stock, movements or recipes, so it can't switch to ${nextBase === 'g' ? 'weight' : nextBase === 'ml' ? 'volume' : 'count'}. Create a new item instead.`,
              details: {
                baseUnit: base,
                requested: nextDisplay,
                item: existing.name,
              },
            });
          }
          base = nextBase;
        }
        displayUnit = nextDisplay;
      }
      const f = InventoryService.factorOf(displayUnit);

      const data: Prisma.InventoryItemUncheckedUpdateManyInput = {};
      if (dto.name) data.name = dto.name.trim();
      if (dto.sku) data.sku = dto.sku;
      if (dto.category) data.category = dto.category;
      if (dto.kind) data.kind = dto.kind;
      data.baseUnit = base;
      data.displayUnit = displayUnit;
      let parBase = dec(existing.parBase);
      const par = dto.parLevel ?? dto.minimumStock;
      if (par !== undefined) parBase = roundQty(dec(par).mul(f));
      data.parBase = parBase.toFixed(3);
      let avg = dec(existing.avgCostBase);
      const cost = dto.unitCost ?? dto.costPerUnit;
      if (cost !== undefined) {
        avg = roundCost(dec(cost).div(f));
        data.avgCostBase = avg.toFixed(6);
      }
      if (dto.yieldPct !== undefined)
        data.yieldPct = dec(dto.yieldPct).toFixed(2);
      if (dto.tolerancePct !== undefined)
        data.tolerancePct =
          dto.tolerancePct === null ? null : dec(dto.tolerancePct).toFixed(2);
      if (dto.toleranceAbs !== undefined)
        data.toleranceAbsBase =
          dto.toleranceAbs === null
            ? null
            : roundQty(dec(dto.toleranceAbs).mul(f)).toFixed(3);
      if (dto.trackStock !== undefined) data.trackStock = dto.trackStock;
      if (dto.gatesAvailability !== undefined)
        data.gatesAvailability = dto.gatesAvailability;
      if (dto.restockOnReturn !== undefined)
        data.restockOnReturn = dto.restockOnReturn;
      if (dto.trackExpiry !== undefined) data.trackExpiry = dto.trackExpiry;
      if (dto.expiryDate !== undefined)
        data.expiryDate = dto.expiryDate
          ? new Date(`${dto.expiryDate}T00:00:00Z`)
          : null;
      if (dto.barcode !== undefined) data.barcode = dto.barcode || null;
      if (dto.barcodeFormat !== undefined)
        data.barcodeFormat = dto.barcodeFormat || null;
      Object.assign(
        data,
        InventoryService.legacyColumns({
          stockBase: dec(existing.stockBase),
          parBase,
          avgCostBase: avg,
          displayUnit,
          isActive: existing.isActive,
        }),
      );

      await tx.inventoryItem.updateMany({ where: { id, businessId }, data });
      if (dto.units) {
        const units = InventoryService.customUnitsOf(base, dto.units);
        await tx.inventoryItemUnit.deleteMany({
          where: { businessId, inventoryItemId: id },
        });
        if (units.length) {
          await tx.inventoryItemUnit.createMany({
            data: units.map((u) => ({
              businessId,
              inventoryItemId: id,
              name: u.name,
              factorBase: dec(u.factorBase).toFixed(6),
              isPurchaseDefault: u.isPurchaseDefault,
              isCountDefault: u.isCountDefault,
            })),
          });
        }
      }
      await tx.auditLog.create({
        data: {
          businessId,
          userId: actor.userId,
          action: 'UPDATE',
          resource: 'inventory',
          resourceId: id,
          details: {
            updatedFields: Object.keys(dto),
            ...(dto.trackStock !== undefined &&
              dto.trackStock !== existing.trackStock && {
                trackStock: dto.trackStock,
              }),
            ...(cost !== undefined && {
              avgCostBaseFrom: existing.avgCostBase.toFixed(6),
              avgCostBaseTo: avg.toFixed(6),
            }),
          } as object,
          ipAddress: actor.context?.ipAddress,
          userAgent: actor.context?.userAgent,
        },
      });
      // Gating fields changed: dishes using this item may change state.
      const gating =
        dto.trackStock !== undefined ||
        dto.gatesAvailability !== undefined ||
        dto.yieldPct !== undefined;
      const changes = gating
        ? await this.availability.recompute(
            tx,
            businessId,
            { inventoryItemIds: [id] },
            flags.settings.lowPortionThreshold,
          )
        : [];
      return { changes };
    });
    if (flags.enabled)
      emitCatalogStockState(this.eventEmitter, businessId, changes);
    return this.getItem(businessId, id, canSeeStockCost(actor.role));
  }

  /**
   * A manual movement (BE-INV-06, BE-INV-15 add). See {@link StockMovementDto}
   * for the role and reason rules.
   */
  async postMovement(
    businessId: string,
    id: string,
    dto: StockMovementDto,
    actor: InventoryActor,
  ): Promise<{
    item: InventoryItemDto;
    movement: StockMovementRowDto | null;
    idempotentReplay?: boolean;
  }> {
    const canSeeCost = canSeeStockCost(actor.role);
    if (!allowedManualMovements(actor.role).includes(dto.kind)) {
      throw new ForbiddenException({
        code: 'STOCK_ACTION_NOT_ALLOWED',
        message:
          dto.kind === 'remove' || dto.kind === 'adjust'
            ? 'Only a manager can remove stock or set it. Log waste with a reason, or ask a manager.'
            : 'Your role can’t change stock.',
        details: { kind: dto.kind },
      });
    }
    if (dto.unitCost != null && (dto.kind !== 'add' || !canSeeCost)) {
      throw new ForbiddenException({
        code: 'STOCK_ACTION_NOT_ALLOWED',
        message:
          dto.kind !== 'add'
            ? 'Only added stock carries a cost.'
            : 'Only a manager can enter a cost.',
        details: { kind: dto.kind, field: 'unitCost' },
      });
    }
    if (dto.kind !== 'add') {
      const allowed = REASONS_FOR[dto.kind];
      if (!dto.reasonCode || !allowed.includes(dto.reasonCode)) {
        throw new UnprocessableEntityException({
          code: 'REASON_REQUIRED',
          message:
            dto.kind === 'waste'
              ? 'Pick why it was thrown away.'
              : 'Pick a reason for the change.',
          details: { kind: dto.kind, allowed },
        });
      }
    }
    if (dto.reasonCode === 'other' && !dto.note?.trim()) {
      throw new UnprocessableEntityException({
        code: 'REASON_REQUIRED',
        message: 'Add a note saying what happened.',
        details: { field: 'note' },
      });
    }
    if (dto.kind !== 'adjust' && !(dto.qty > 0)) {
      throw new UnprocessableEntityException({
        code: 'REASON_REQUIRED',
        message: 'Enter a quantity above zero.',
        details: { field: 'qty' },
      });
    }
    const key = dto.idempotencyKey
      ? `manual:${id}:${dto.idempotencyKey}`
      : null;
    if (key) {
      const replay = await this.prisma.stockTransaction.findFirst({
        where: { businessId, idempotencyKey: key },
      });
      if (replay) {
        return {
          item: await this.getItem(businessId, id, canSeeCost),
          movement:
            (
              await this.getMovements(
                businessId,
                id,
                { limit: 1, offset: 0 },
                canSeeCost,
              )
            ).movements.find((m) => m.id === replay.id) ?? null,
          idempotentReplay: true,
        };
      }
    }

    const flags = await loadInventoryFlags(this.prisma, businessId);
    let outcome: {
      postedId: string | null;
      changes: CatalogStockStateChange[];
    };
    try {
      outcome = await this.postMovementTx(
        businessId,
        id,
        dto,
        actor,
        key,
        flags.settings.lowPortionThreshold,
      );
    } catch (err) {
      // Two sends of one key at once: the loser hits the unique index.
      if (key && isUniqueViolation(err)) {
        return this.postMovement(businessId, id, dto, actor);
      }
      throw err;
    }
    const { postedId, changes } = outcome;
    if (flags.enabled)
      emitCatalogStockState(this.eventEmitter, businessId, changes);

    const [item, history] = await Promise.all([
      this.getItem(businessId, id, canSeeCost),
      this.getMovements(businessId, id, { limit: 1, offset: 0 }, canSeeCost),
    ]);
    return {
      item,
      movement: postedId
        ? (history.movements.find((m) => m.id === postedId) ?? null)
        : null,
    };
  }

  private async postMovementTx(
    businessId: string,
    id: string,
    dto: StockMovementDto,
    actor: InventoryActor,
    key: string | null,
    lowThreshold: number,
  ): Promise<{ postedId: string | null; changes: CatalogStockStateChange[] }> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "inventory_items" WHERE "id" = ${id} AND "business_id" = ${businessId} FOR UPDATE`;
      const item = await tx.inventoryItem.findFirst({
        where: { id, businessId },
        include: ITEM_INCLUDE,
      });
      if (!item || !item.isActive)
        throw new NotFoundException('Inventory item not found');
      if (!item.trackStock) {
        throw new UnprocessableEntityException({
          code: 'STOCK_UNTRACKED',
          message: `${item.name} doesn't track stock. Turn on stock tracking first.`,
          details: { item: item.name },
        });
      }
      const unit = dto.unit ?? item.displayUnit;
      const qtyBase = toBase(
        dto.qty,
        unit,
        item.baseUnit as BaseUnit,
        item.units,
        { field: 'unit' },
      );
      let delta: Decimal;
      switch (dto.kind) {
        case 'add':
          delta = qtyBase;
          break;
        case 'waste':
        case 'remove':
          delta = qtyBase.neg();
          break;
        case 'adjust':
          delta = qtyBase.sub(dec(item.stockBase));
          break;
      }
      if (delta.isZero()) return { postedId: null, changes: [] };
      const factor = unitFactor(unit, item.baseUnit as BaseUnit, item.units)!;
      const [posted] = await postMovements(tx, businessId, [
        {
          inventoryItemId: id,
          kind: dto.kind,
          qtyBase: delta,
          unitCostBase:
            dto.kind === 'add' && dto.unitCost != null
              ? roundCost(dec(dto.unitCost).div(factor))
              : null,
          sourceType: 'manual',
          reasonCode: dto.reasonCode ?? null,
          reason: dto.note?.trim() || null,
          performedById: actor.userId,
          performedBy: actor.name,
          idempotencyKey: key,
          floorAtZero: dto.kind === 'waste' || dto.kind === 'remove',
        },
      ]);
      if (dto.kind === 'adjust') {
        // Setting the number is a (spot) count of this item.
        await tx.inventoryItem.updateMany({
          where: { id, businessId },
          data: { lastCountedAt: new Date() },
        });
      }
      await tx.auditLog.create({
        data: {
          businessId,
          userId: actor.userId,
          action: 'STOCK_MOVEMENT',
          resource: 'inventory',
          resourceId: id,
          details: {
            kind: dto.kind,
            qtyBase: delta.toFixed(3),
            unit,
            reasonCode: dto.reasonCode ?? null,
            ...(dto.unitCost != null && { unitCost: dto.unitCost }),
          } as object,
          ipAddress: actor.context?.ipAddress,
          userAgent: actor.context?.userAgent,
        },
      });
      const changes = await this.availability.recompute(
        tx,
        businessId,
        { inventoryItemIds: [id] },
        lowThreshold,
      );
      return { postedId: posted.id, changes };
    });
  }

  /**
   * Legacy `POST …/:id/transaction` (one release): mapped onto a movement in
   * the display unit, under the same rules.
   */
  async processStockTransaction(
    businessId: string,
    id: string,
    dto: StockTransactionDto,
    actor: InventoryActor,
  ) {
    if (
      dto.type !== 'add' &&
      dto.type !== 'waste' &&
      dto.type !== 'remove' &&
      dto.type !== 'adjust'
    ) {
      // `transfer` never existed as a movement (no destination model).
      throw new BadRequestException(`Invalid transaction type: ${dto.type}`);
    }
    const kind: ManualMovementKind = dto.type;
    return this.postMovement(
      businessId,
      id,
      {
        kind,
        qty: dto.quantity,
        reasonCode:
          dto.reasonCode ??
          (kind === 'add' ? undefined : dto.reason ? 'other' : undefined),
        note: dto.reason ?? dto.reference,
      },
      actor,
    );
  }

  /**
   * Archive (soft delete). Recipe lines keep pointing at the archived row and
   * keep consuming it (V-04, BE-INV-25); the catalog flags them.
   */
  async delete(
    businessId: string,
    id: string,
    actor: InventoryActor,
  ): Promise<void> {
    const item = await this.findByIdOrFail(businessId, id);
    const flags = await loadInventoryFlags(this.prisma, businessId);
    const changes = await this.prisma.$transaction(async (tx) => {
      await tx.inventoryItem.updateMany({
        where: { id, businessId },
        data: { isActive: false, status: INVENTORY_STATUSES.DISCONTINUED },
      });
      const usedIn = await tx.recipeLine.count({
        where: { businessId, inventoryItemId: id },
      });
      await tx.auditLog.create({
        data: {
          businessId,
          userId: actor.userId,
          action: 'DELETE',
          resource: 'inventory',
          resourceId: id,
          details: {
            name: item.name,
            sku: item.sku,
            recipeLinesKept: usedIn,
          } as object,
          ipAddress: actor.context?.ipAddress,
          userAgent: actor.context?.userAgent,
        },
      });
      return this.availability.recompute(
        tx,
        businessId,
        { inventoryItemIds: [id] },
        flags.settings.lowPortionThreshold,
      );
    });
    if (flags.enabled)
      emitCatalogStockState(this.eventEmitter, businessId, changes);
  }

  /**
   * Barcode receive without a PO (BE-INV-24): every scan of one request in
   * one transaction (each item row locked by the ledger's atomic delta), an
   * `add` per item at the summed quantity, keyed `scan:<key>:<item>` so a
   * retry posts nothing twice. Unknown barcodes are reported and skipped.
   * STAFF need a note, add no cost (D19), and an item on an open PO line is
   * refused (409 `RECEIVE_USE_PO`): it is received against the PO, where the
   * tolerance and the receipt apply.
   */
  async scanReceive(
    businessId: string,
    dto: ScanReceiveDto,
    actor: InventoryActor,
  ): Promise<{
    received: number;
    errors: string[];
    idempotentReplay?: boolean;
  }> {
    if (!allowedManualMovements(actor.role).includes('add')) {
      throw new ForbiddenException({
        code: 'STOCK_ACTION_NOT_ALLOWED',
        message: 'Your role can’t change stock.',
        details: { kind: 'add' },
      });
    }
    const isStaff = actor.role === USER_ROLES.STAFF;
    const note = dto.note?.trim() || null;
    if (isStaff && !note) {
      throw new UnprocessableEntityException({
        code: 'REASON_REQUIRED',
        message: 'Add a note saying where this stock came from.',
        details: { field: 'note' },
      });
    }
    const barcodes = [...new Set(dto.items.map((i) => i.barcode.trim()))];
    const found = await this.prisma.inventoryItem.findMany({
      where: { businessId, barcode: { in: barcodes }, isActive: true },
      include: ITEM_INCLUDE,
    });
    const byBarcode = new Map(found.map((f) => [f.barcode!, f]));
    const errors: string[] = [];
    const qtyOf = new Map<string, Decimal>();
    for (const scan of dto.items) {
      const item = byBarcode.get(scan.barcode.trim());
      if (!item) {
        errors.push(`No item found for barcode: ${scan.barcode}`);
        continue;
      }
      if (!item.trackStock) {
        errors.push(
          `${item.name} doesn't track stock (barcode ${scan.barcode})`,
        );
        continue;
      }
      const base = toBase(
        scan.quantity,
        item.displayUnit,
        item.baseUnit as BaseUnit,
        item.units,
        {
          field: 'quantity',
        },
      );
      qtyOf.set(item.id, (qtyOf.get(item.id) ?? ZERO).add(base));
    }
    const ids = [...qtyOf.keys()].sort();
    if (!ids.length) return { received: 0, errors };

    if (isStaff) {
      const open = await this.prisma.purchaseOrderItem.findFirst({
        where: {
          businessId,
          inventoryItemId: { in: ids },
          closedAt: null,
          purchaseOrder: {
            businessId,
            status: { in: ['sent', 'partially_received'] },
          },
        },
        select: {
          inventoryItemId: true,
          purchaseOrderId: true,
          purchaseOrder: { select: { orderNumber: true } },
        },
      });
      if (open) {
        const name =
          found.find((f) => f.id === open.inventoryItemId)?.name ?? 'This item';
        throw new ConflictException({
          code: 'RECEIVE_USE_PO',
          message: `${name} is on ${open.purchaseOrder.orderNumber}. Receive it against that order.`,
          details: {
            purchaseOrderId: open.purchaseOrderId,
            orderNumber: open.purchaseOrder.orderNumber,
            inventoryItemId: open.inventoryItemId,
            item: name,
          },
        });
      }
    }

    const keyOf = (id: string) =>
      dto.idempotencyKey ? `scan:${dto.idempotencyKey}:${id}` : null;
    // The body's fingerprint rides on every row of the receive (source_id),
    // so a retry is told apart from a different request under the same key.
    const requestHash = requestFingerprint({
      items: dto.items,
      note: dto.note ?? null,
    });
    const replayOf = async () => {
      if (!dto.idempotencyKey) return null;
      const prior = await this.prisma.stockTransaction.findMany({
        where: {
          businessId,
          idempotencyKey: { startsWith: `scan:${dto.idempotencyKey}:` },
        },
        select: { sourceId: true },
      });
      if (!prior.length) return null;
      if (prior.some((r) => r.sourceId !== requestHash)) {
        throw new ConflictException({
          code: 'IDEMPOTENCY_KEY_REUSED',
          message:
            'This scan key was already used for different scans. Start a new receive.',
        });
      }
      return { received: prior.length, errors, idempotentReplay: true };
    };
    const prior = await replayOf();
    if (prior) return prior;
    const flags = await loadInventoryFlags(this.prisma, businessId);
    let changes: CatalogStockStateChange[];
    try {
      changes = await this.prisma.$transaction(async (tx) => {
        await postMovements(
          tx,
          businessId,
          ids.map((id) => ({
            inventoryItemId: id,
            kind: 'add' as const,
            qtyBase: roundQty(qtyOf.get(id)!),
            sourceType: 'manual' as const,
            reasonCode: null,
            reason: note ?? 'Barcode scan',
            performedById: actor.userId,
            performedBy: actor.name,
            sourceId: requestHash,
            idempotencyKey: keyOf(id),
          })),
        );
        await tx.auditLog.create({
          data: {
            businessId,
            userId: actor.userId,
            action: 'inventory.scan_received',
            resource: 'inventory',
            details: {
              items: ids.length,
              scans: dto.items.length,
              note,
            } as object,
            ipAddress: actor.context?.ipAddress,
            userAgent: actor.context?.userAgent,
          },
        });
        return this.availability.recompute(
          tx,
          businessId,
          { inventoryItemIds: ids },
          flags.settings.lowPortionThreshold,
        );
      });
    } catch (err) {
      // Two sends of one key at once: the loser hits the unique index.
      if (dto.idempotencyKey && isUniqueViolation(err)) {
        const raced = await replayOf();
        if (raced) return raced;
      }
      throw err;
    }
    if (flags.enabled)
      emitCatalogStockState(this.eventEmitter, businessId, changes);
    return { received: ids.length, errors };
  }

  /** Raw row for callers that need the Prisma model (MCP, PO). */
  async rawById(businessId: string, id: string): Promise<InventoryItem | null> {
    return this.prisma.inventoryItem.findFirst({ where: { id, businessId } });
  }
}

interface StatsAggregateRow {
  total: number;
  active: number;
  tracked: number;
  in_stock: number;
  low: number;
  out: number;
  count_needed: number;
  not_counted: number;
  expiring: number;
  with_par: number;
  stock_value: Prisma.Decimal | null;
}

interface StatsCategoryRow {
  category: string;
  items: number;
  value: Prisma.Decimal | null;
}

/**
 * The stats rows as the DTO (BE-INV-21, UI-4b). Money (`stockValue`,
 * `valueByCategory`) only for cost roles; categories by value, largest
 * first, then by name.
 */
export function statsDto(
  agg: StatsAggregateRow | undefined,
  categories: readonly StatsCategoryRow[],
  canSeeCost: boolean,
): InventoryStatsDto {
  const n = (key: StatsCountKey): number => agg?.[key] ?? 0;
  return {
    totalItems: n('total'),
    activeItems: n('active'),
    trackedItems: n('tracked'),
    inStockCount: n('in_stock'),
    lowStockCount: n('low'),
    outOfStockCount: n('out'),
    countNeededCount: n('count_needed'),
    notCountedCount: n('not_counted'),
    expiringCount: n('expiring'),
    reorderLevelsSet: n('with_par'),
    categoryBreakdown: Object.fromEntries(
      categories.map((c) => [c.category, c.items]),
    ),
    ...(canSeeCost && statsMoney(agg, categories)),
  };
}

type StatsCountKey =
  | 'total'
  | 'active'
  | 'tracked'
  | 'in_stock'
  | 'low'
  | 'out'
  | 'count_needed'
  | 'not_counted'
  | 'expiring'
  | 'with_par';

/** Cost roles only: the stock value and its split by category, largest first. */
function statsMoney(
  agg: StatsAggregateRow | undefined,
  categories: readonly StatsCategoryRow[],
): Pick<InventoryStatsDto, 'stockValue' | 'valueByCategory'> {
  return {
    stockValue: dec(agg?.stock_value ?? 0).toFixed(2),
    valueByCategory: categories
      .map((c) => ({
        category: c.category,
        items: c.items,
        value: dec(c.value ?? 0),
      }))
      .sort(
        (x, y) => y.value.cmp(x.value) || x.category.localeCompare(y.category),
      )
      .map((c) => ({ ...c, value: c.value.toFixed(2) })),
  };
}
