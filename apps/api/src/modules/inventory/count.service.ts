import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import {
  canEnterCount,
  canPostCount,
  canPostCountAboveThreshold,
  canSeeStockCost,
  canStartCount,
  MAX_COUNT_LINES,
  normalizeCountZone,
  resolveTolerance,
  USER_ROLES,
  variantLabel,
  type BaseUnit,
  type InventorySettings,
  type StockCountStatus,
  type StockCountType,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma';
import {
  dec,
  evaluateCountLine,
  roundCost,
  roundMoney,
  toBase,
  variancePctOfUsage,
  ZERO,
  type CountLineResult,
  type Decimal,
  type LedgerRowLite,
} from 'src/lib/inventory';
import { isUniqueViolation } from 'src/lib/common/utils/idempotency.util';
import { enqueueAccounting } from 'src/lib/accounting';
import { readByCode, readPricingMenu } from 'src/modules/catalog';
import {
  COUNT_VARIANCE_ALERT_EVENT,
  CountVarianceAlertEvent,
  emitCatalogStockState,
  type CatalogStockStateChange,
} from 'src/lib/events/inventory.events';
import type {
  CreateStockCountDto,
  PostStockCountDto,
  ScanStockCountDto,
  StockCountDetailDto,
  StockCountLineDto,
  StockCountLinesSavedDto,
  StockCountListResponseDto,
  StockCountScanResponseDto,
  StockCountScopeResponseDto,
  StockCountSummaryDto,
  StockCountTotalsDto,
  StockCountZoneTallyDto,
  UpdateCountLinesDto,
} from './dto';
import {
  countedFrom,
  grossVarianceValue,
  needsOwnerApproval,
  sameScan,
  scanFactorBase,
  typedPartOf,
  zoneAfter,
} from './count-scan';
import { findStockRecipe, stockLinkOf } from './transfer/transfer-lines';
import { ensureBrandVariantStock, refsWithoutLink } from './variant-stock-link';
import type { InventoryActor } from './inventory.service';
import { loadInventoryFlags } from './inventory-flags';
import { postMovements } from './stock-ledger';
import { StockAvailabilityService } from './stock-availability.service';

const MANAGER_ROLES: readonly string[] = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
];

const DAY_MS = 86_400_000;
/** Above this a counted total is a typo (Decimal(14,3) tops out at 1e11). */
const MAX_COUNTED_BASE = new Prisma.Decimal('1e10');
/** Ledger window for an item never counted: usage over the last year. */
const NEVER_COUNTED_WINDOW_DAYS = 365;

const LINE_INCLUDE = {
  inventoryItem: {
    include: { units: { orderBy: { createdAt: 'asc' as const } } },
  },
} satisfies Prisma.StockCountLineInclude;
type LineRow = Prisma.StockCountLineGetPayload<{
  include: typeof LINE_INCLUDE;
}>;
type CountRow = Prisma.StockCountGetPayload<object>;
type ZoneTallies = Map<string, StockCountZoneTallyDto[]>;
type ScanRow = Prisma.StockCountScanGetPayload<object>;

const RECIPE_LINK_SELECT = {
  ownerType: true,
  menuItemId: true,
  optionId: true,
  lines: { select: { inventoryItemId: true, qtyBase: true } },
} as const;

interface EntryPart {
  unit: string;
  qty: string;
}

interface Evaluated {
  line: LineRow;
  result: CountLineResult | null;
  tolerance: ReturnType<typeof resolveTolerance>;
  avgCostBase: Decimal;
  /** The item's ledger rows the evaluation read (counted lines only). */
  rows?: readonly LedgerRowLite[];
}

/**
 * Stock counts (inventory-brief §5.4, §6.5, §9, BE-INV-13, D13, D20, D22).
 *
 * A count is started by a manager with its scope frozen into lines, entered
 * line by line (STAFF blind by default), submitted, then posted by a manager.
 * Posting runs in one transaction under the count row lock and the item row
 * locks (in id order), and is idempotent: a retry with the same key returns
 * the posted count, and each line's ledger row carries a per-count key the
 * unique index refuses twice.
 */
@Injectable()
export class CountService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly availability: StockAvailabilityService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  // ── Shapes ───────────────────────────────────────────────────────────

  private static scopeOf(scope: unknown): StockCountScopeResponseDto {
    const s = (scope && typeof scope === 'object' ? scope : {}) as Record<
      string,
      unknown
    >;
    return {
      ...(Array.isArray(s.categories) && {
        categories: s.categories as string[],
      }),
      ...(Array.isArray(s.itemIds) && { itemIds: s.itemIds as string[] }),
      ...(typeof s.notCountedDays === 'number' && {
        notCountedDays: s.notCountedDays,
      }),
      ...(Array.isArray(s.styleIds) && { styleIds: s.styleIds as string[] }),
    };
  }

  private static summaryOf(
    c: CountRow,
    counts: { lineCount: number; countedCount: number },
    canSeeCost: boolean,
  ): StockCountSummaryDto {
    return {
      id: c.id,
      number: c.number,
      type: c.type as StockCountType,
      status: c.status as StockCountStatus,
      blind: c.blind,
      scope: CountService.scopeOf(c.scope),
      notes: c.notes,
      startedBy: c.startedBy,
      startedAt: c.startedAt.toISOString(),
      submittedBy: c.submittedBy,
      submittedAt: c.submittedAt?.toISOString() ?? null,
      postedBy: c.postedBy,
      postedAt: c.postedAt?.toISOString() ?? null,
      cancelledAt: c.cancelledAt?.toISOString() ?? null,
      lineCount: counts.lineCount,
      countedCount: counts.countedCount,
      outsideCount: c.outsideCount,
      ...(canSeeCost && {
        varianceValue: c.varianceValue?.toFixed(2) ?? null,
      }),
    };
  }

  /** Blind for this caller: STAFF on a blind count while the setting is on. */
  private static blindFor(
    count: { blind: boolean },
    role: string | null | undefined,
    settings: InventorySettings,
  ): boolean {
    return (
      role === USER_ROLES.STAFF && count.blind && settings.blindCountsForStaff
    );
  }

  private static lineDto(
    e: Evaluated,
    opts: {
      canSeeExpected: boolean;
      canSeeCost: boolean;
      posted: boolean;
      zones?: ZoneTallies;
      firstScanAt?: Map<string, Date>;
    },
  ): StockCountLineDto {
    const { line } = e;
    const item = line.inventoryItem;
    const counted = line.countedBase != null;
    const dto: StockCountLineDto = {
      inventoryItemId: line.inventoryItemId,
      name: item.name,
      category: item.category,
      baseUnit: item.baseUnit as BaseUnit,
      displayUnit: item.displayUnit,
      units: item.units.map((u) => ({
        id: u.id,
        name: u.name,
        factorBase: u.factorBase.toFixed(6),
        isPurchaseDefault: u.isPurchaseDefault,
        isCountDefault: u.isCountDefault,
      })),
      countedBase: line.countedBase?.toFixed(3) ?? null,
      countedEntry:
        (line.countedEntry as unknown as EntryPart[] | null) ?? null,
      countedBy: line.countedBy,
      countedAt: line.countedAt?.toISOString() ?? null,
      scannedBase: dec(line.scannedBase ?? 0).toFixed(3),
      zones: opts.zones?.get(line.id) ?? [],
      reasonCode: line.reasonCode,
      note: line.note,
    };
    if (!opts.canSeeExpected) return dto;
    // RX-12: stock moved (a sale, a receipt, …) between this line's first
    // scan and its last touch, so a unit may have been scanned and then sold
    // (reads one over) or sold before its zone was scanned (correct).
    const firstScan = opts.firstScanAt?.get(line.id);
    if (!opts.posted && firstScan && line.countedAt) {
      dto.movedWhileCounting = (e.rows ?? []).some(
        (r) =>
          r.kind !== 'count_variance' &&
          r.performedAt > firstScan &&
          r.performedAt <= line.countedAt!,
      );
    }
    // Posted: the frozen figures; otherwise the live preview.
    const r = opts.posted
      ? line.expectedBase != null
        ? {
            expectedBase: line.expectedBase,
            usageBase: line.usageBase ?? ZERO,
            bandBase: line.bandBase ?? ZERO,
            varianceBase: line.varianceBase ?? ZERO,
            varianceValue: line.varianceValue ?? ZERO,
            withinTolerance: line.withinTolerance ?? true,
          }
        : null
      : e.result;
    dto.tolerancePct = opts.posted
      ? (line.tolerancePct?.toFixed(2) ?? dec(e.tolerance.pct).toFixed(2))
      : dec(e.tolerance.pct).toFixed(2);
    dto.toleranceAbsBase = dec(e.tolerance.absBase).toFixed(3);
    dto.toleranceGroup = e.tolerance.group;
    if (r) {
      dto.expectedBase = r.expectedBase.toFixed(3);
      dto.usageBase = r.usageBase.toFixed(3);
      dto.bandBase = r.bandBase.toFixed(3);
      dto.varianceBase = counted ? r.varianceBase.toFixed(3) : null;
      dto.withinTolerance = counted ? r.withinTolerance : null;
      dto.variancePctOfUsage = counted
        ? (variancePctOfUsage(r.varianceBase, r.usageBase)?.toFixed(1) ?? null)
        : null;
      if (opts.canSeeCost) {
        dto.unitCostBase = (
          opts.posted ? (line.unitCostBase ?? e.avgCostBase) : e.avgCostBase
        ).toFixed(6);
        dto.varianceValue = counted ? r.varianceValue.toFixed(2) : null;
      }
    } else {
      // Uncounted: what the shelf should hold right now.
      dto.expectedBase = dec(item.stockBase).toFixed(3);
      dto.varianceBase = null;
      dto.withinTolerance = null;
      dto.variancePctOfUsage = null;
      if (opts.canSeeCost) {
        dto.unitCostBase = e.avgCostBase.toFixed(6);
        dto.varianceValue = null;
      }
    }
    return dto;
  }

  private static totalsOf(
    lines: readonly StockCountLineDto[],
    canSeeCost: boolean,
  ): StockCountTotalsDto {
    let within = 0;
    let outside = 0;
    let withinValue = ZERO;
    let outsideValue = ZERO;
    let counted = 0;
    for (const l of lines) {
      if (l.countedBase == null) continue;
      counted++;
      const v = dec(l.varianceValue ?? 0);
      if (l.withinTolerance) {
        within++;
        withinValue = withinValue.add(v);
      } else {
        outside++;
        outsideValue = outsideValue.add(v);
      }
    }
    return {
      lineCount: lines.length,
      countedCount: counted,
      uncountedCount: lines.length - counted,
      withinCount: within,
      outsideCount: outside,
      ...(canSeeCost && {
        withinValue: withinValue.toFixed(2),
        outsideValue: outsideValue.toFixed(2),
        varianceValue: withinValue.add(outsideValue).toFixed(2),
      }),
    };
  }

  // ── Evaluation ───────────────────────────────────────────────────────

  /**
   * Live (or, inside the post transaction, locked) review of every line:
   * expected at its `countedAt`, usage since the item's previous count, band,
   * variance and value at the current average cost.
   */
  private static async evaluate(
    db: Pick<Prisma.TransactionClient, 'stockTransaction'>,
    businessId: string,
    lines: readonly LineRow[],
    settings: InventorySettings,
  ): Promise<Evaluated[]> {
    const counted = lines.filter((l) => l.countedBase != null && l.countedAt);
    let rows: Array<LedgerRowLite & { inventoryItemId: string }> = [];
    if (counted.length) {
      const floor = new Date(Date.now() - NEVER_COUNTED_WINDOW_DAYS * DAY_MS);
      const lower = counted.reduce((min, l) => {
        const prev = l.inventoryItem.lastCountedAt ?? floor;
        const t = Math.min(prev.getTime(), l.countedAt.getTime());
        return Math.min(min, t);
      }, Number.POSITIVE_INFINITY);
      const found = await db.stockTransaction.findMany({
        where: {
          businessId,
          inventoryItemId: { in: counted.map((l) => l.inventoryItemId) },
          performedAt: { gt: new Date(lower) },
        },
        select: {
          inventoryItemId: true,
          kind: true,
          qtyBase: true,
          performedAt: true,
        },
      });
      rows = found.map((r) => ({ ...r, qtyBase: dec(r.qtyBase) }));
    }
    const byItem = new Map<string, LedgerRowLite[]>();
    for (const r of rows) {
      const list = byItem.get(r.inventoryItemId) ?? [];
      list.push(r);
      byItem.set(r.inventoryItemId, list);
    }
    return lines.map((line) => {
      const item = line.inventoryItem;
      const tolerance = resolveTolerance(
        {
          category: item.category,
          baseUnit: item.baseUnit,
          kind: item.kind,
          tolerancePct: item.tolerancePct?.toFixed(2) ?? null,
          toleranceAbsBase: item.toleranceAbsBase?.toFixed(3) ?? null,
        },
        settings,
      );
      const avgCostBase = dec(item.avgCostBase);
      const result =
        line.countedBase != null && line.countedAt
          ? evaluateCountLine({
              stockNowBase: item.stockBase,
              rows: byItem.get(line.inventoryItemId) ?? [],
              countedAt: line.countedAt,
              lastCountedAt: item.lastCountedAt,
              countedBase: line.countedBase,
              tolerancePct: tolerance.pct,
              toleranceAbsBase: tolerance.absBase,
              avgCostBase,
            })
          : null;
      return {
        line,
        result,
        tolerance,
        avgCostBase,
        rows: byItem.get(line.inventoryItemId) ?? [],
      };
    });
  }

  /**
   * D13: with approval on, a manager may not post a count where they alone
   * entered every out-of-band line, unless no other MGR+ is on the team.
   *
   * RX-12: "who entered a line" is everyone who contributed to it: the
   * person who typed its entry, and everyone whose scans on it don't net to
   * zero (a +1/−1 pair by someone else lends no second pair of eyes).
   */
  private static async selfApprovalBlocked(
    db: Pick<Prisma.TransactionClient, 'businessUser' | 'stockCountScan'>,
    businessId: string,
    actorId: string,
    outside: readonly Evaluated[],
    settings: InventorySettings,
  ): Promise<boolean> {
    if (!settings.requireApprovalOutsideTolerance || !outside.length) {
      return false;
    }
    const scanned = outside.filter(
      (e) => !dec(e.line.scannedBase ?? 0).isZero(),
    );
    const byLine = new Map<string, Set<string>>();
    if (scanned.length) {
      const rows = await db.stockCountScan.groupBy({
        by: ['lineId', 'countedById'],
        where: {
          businessId,
          lineId: { in: scanned.map((e) => e.line.id) },
        },
        _sum: { qtyBase: true },
      });
      for (const r of rows) {
        if (!r.countedById || dec(r._sum.qtyBase ?? 0).isZero()) continue;
        const set = byLine.get(r.lineId) ?? new Set<string>();
        set.add(r.countedById);
        byLine.set(r.lineId, set);
      }
    }
    const alone = outside.every((e) => {
      const who = new Set(byLine.get(e.line.id) ?? []);
      if (typedPartOf(e.line) !== null || !who.size) {
        if (e.line.countedById) who.add(e.line.countedById);
      }
      return who.size > 0 && [...who].every((id) => id === actorId);
    });
    if (!alone) return false;
    const others = await db.businessUser.count({
      where: {
        businessId,
        status: 'active',
        role: { in: [...MANAGER_ROLES] },
        userId: { not: actorId },
      },
    });
    return others > 0;
  }

  // ── Reads ────────────────────────────────────────────────────────────

  async list(
    businessId: string,
    opts: { status?: string; limit: number; offset: number },
    role: string | null | undefined,
  ): Promise<StockCountListResponseDto> {
    const where: Prisma.StockCountWhereInput = {
      businessId,
      ...(opts.status && { status: opts.status }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.stockCount.findMany({
        where,
        orderBy: [{ startedAt: 'desc' }, { number: 'desc' }],
        take: opts.limit,
        skip: opts.offset,
      }),
      this.prisma.stockCount.count({ where }),
    ]);
    const tallies = rows.length
      ? await this.prisma.stockCountLine.groupBy({
          by: ['countId'],
          where: { businessId, countId: { in: rows.map((r) => r.id) } },
          _count: { _all: true, countedBase: true },
        })
      : [];
    const tally = new Map(
      tallies.map((t) => [
        t.countId,
        { lineCount: t._count._all, countedCount: t._count.countedBase },
      ]),
    );
    const canSeeCost = canSeeStockCost(role);
    return {
      counts: rows.map((r) =>
        CountService.summaryOf(
          r,
          tally.get(r.id) ?? { lineCount: 0, countedCount: 0 },
          canSeeCost,
        ),
      ),
      total,
    };
  }

  private async loadCount(
    db: Pick<Prisma.TransactionClient, 'stockCount' | 'stockCountLine'>,
    businessId: string,
    id: string,
  ): Promise<{ count: CountRow; lines: LineRow[] }> {
    const count = await db.stockCount.findFirst({
      where: { id, businessId },
    });
    if (!count) throw new NotFoundException('Stock count not found');
    const lines = await db.stockCountLine.findMany({
      where: { businessId, countId: id },
      include: LINE_INCLUDE,
    });
    lines.sort(
      (a, b) =>
        a.inventoryItem.category.localeCompare(b.inventoryItem.category) ||
        a.inventoryItem.name.localeCompare(b.inventoryItem.name),
    );
    return { count, lines };
  }

  async get(
    businessId: string,
    id: string,
    actor: Pick<InventoryActor, 'userId' | 'role'>,
  ): Promise<StockCountDetailDto> {
    const flags = await loadInventoryFlags(this.prisma, businessId);
    const { count, lines } = await this.loadCount(
      this.prisma,
      businessId,
      id,
    );
    return this.detail(count, lines, actor, flags.settings, this.prisma);
  }

  /**
   * RX-12: each line's scans by zone (only zones with scans), and when each
   * line's first scan was (to flag stock that moved while it was counted).
   */
  private static async zoneTallies(
    db: Pick<Prisma.TransactionClient, 'stockCountScan'>,
    businessId: string,
    countId: string,
    lines: readonly LineRow[],
  ): Promise<{ zones: ZoneTallies; firstScanAt: Map<string, Date> }> {
    const scanned = lines.filter((l) => !dec(l.scannedBase ?? 0).isZero());
    const out: ZoneTallies = new Map();
    const firstScanAt = new Map<string, Date>();
    if (!scanned.length) return { zones: out, firstScanAt };
    const rows = await db.stockCountScan.groupBy({
      by: ['lineId', 'zone'],
      where: {
        businessId,
        countId,
        lineId: { in: scanned.map((l) => l.id) },
      },
      _sum: { qtyBase: true },
      _count: { _all: true },
      _min: { createdAt: true },
      orderBy: [{ lineId: 'asc' }, { zone: 'asc' }],
    });
    for (const r of rows) {
      const at = r._min.createdAt;
      const prev = firstScanAt.get(r.lineId);
      if (at && (!prev || at < prev)) firstScanAt.set(r.lineId, at);
      const qty = dec(r._sum.qtyBase ?? 0);
      if (qty.isZero()) continue;
      const list = out.get(r.lineId) ?? [];
      list.push({
        zone: r.zone,
        qtyBase: qty.toFixed(3),
        scans: r._count._all,
      });
      out.set(r.lineId, list);
    }
    return { zones: out, firstScanAt };
  }

  private async detail(
    count: CountRow,
    lines: LineRow[],
    actor: Pick<InventoryActor, 'userId' | 'role'>,
    settings: InventorySettings,
    db: Pick<
      Prisma.TransactionClient,
      'stockTransaction' | 'businessUser' | 'stockCountScan'
    >,
  ): Promise<StockCountDetailDto> {
    const canSeeCost = canSeeStockCost(actor.role);
    const { zones, firstScanAt } = await CountService.zoneTallies(
      db,
      count.businessId,
      count.id,
      lines,
    );
    const canSeeExpected = !CountService.blindFor(count, actor.role, settings);
    const posted = count.status === 'posted';
    const evaluated: Evaluated[] =
      canSeeExpected && !posted
        ? await CountService.evaluate(db, count.businessId, lines, settings)
        : lines.map((line) => ({
            line,
            result: null,
            tolerance: resolveTolerance(
              {
                category: line.inventoryItem.category,
                baseUnit: line.inventoryItem.baseUnit,
                kind: line.inventoryItem.kind,
                tolerancePct:
                  line.inventoryItem.tolerancePct?.toFixed(2) ?? null,
                toleranceAbsBase:
                  line.inventoryItem.toleranceAbsBase?.toFixed(3) ?? null,
              },
              settings,
            ),
            avgCostBase: dec(line.inventoryItem.avgCostBase),
          }));
    const dtos = evaluated.map((e) =>
      CountService.lineDto(e, {
        canSeeExpected,
        canSeeCost,
        posted,
        zones,
        firstScanAt,
      }),
    );
    const open = count.status === 'counting' || count.status === 'submitted';
    // RX-12: the owner-approval threshold, on the live preview's values.
    const ownerApproval =
      open &&
      canSeeExpected &&
      needsOwnerApproval(
        grossVarianceValue(evaluated.map((e) => e.result?.varianceValue)),
        settings.countApprovalThreshold,
      );
    let postBlockedCode: string | null = null;
    if (!canPostCount(actor.role)) postBlockedCode = 'ROLE_REQUIRED';
    else if (!open) postBlockedCode = 'COUNT_STATUS_CHANGED';
    else if (!dtos.some((l) => l.countedBase != null)) {
      postBlockedCode = 'COUNT_NOTHING_COUNTED';
    } else if (
      await CountService.selfApprovalBlocked(
        db,
        count.businessId,
        actor.userId,
        evaluated.filter((e) => e.result && !e.result.withinTolerance),
        settings,
      )
    ) {
      postBlockedCode = 'COUNT_SELF_APPROVAL';
    } else if (ownerApproval && !canPostCountAboveThreshold(actor.role)) {
      postBlockedCode = 'STOCK_AUDIT_APPROVAL_REQUIRED';
    }
    return {
      ...CountService.summaryOf(
        count,
        {
          lineCount: lines.length,
          countedCount: lines.filter((l) => l.countedBase != null).length,
        },
        canSeeCost,
      ),
      lines: dtos,
      canSeeExpected,
      ...(canSeeExpected && {
        totals: CountService.totalsOf(dtos, canSeeCost),
      }),
      canPost: postBlockedCode === null,
      postBlockedCode,
      ...(canSeeCost && { needsOwnerApproval: ownerApproval }),
      ownerNotified: count.ownerNotified,
    };
  }

  // ── Writes ───────────────────────────────────────────────────────────

  /** Start a count: the scope is frozen into lines now (MANAGER+). */
  async start(
    businessId: string,
    dto: CreateStockCountDto,
    actor: InventoryActor,
  ): Promise<{ count: StockCountDetailDto; idempotentReplay?: boolean }> {
    if (!canStartCount(actor.role)) {
      throw new ForbiddenException({
        code: 'ROLE_REQUIRED',
        message: 'Only a manager can start a count.',
      });
    }
    const replay = await this.prisma.stockCount.findFirst({
      where: { businessId, idempotencyKey: dto.idempotencyKey },
      select: { id: true },
    });
    if (replay) {
      return {
        count: await this.get(businessId, replay.id, actor),
        idempotentReplay: true,
      };
    }

    const flags = await loadInventoryFlags(this.prisma, businessId);
    const scope = dto.scope ?? {};
    const where: Prisma.InventoryItemWhereInput = {
      businessId,
      isActive: true,
      trackStock: true,
    };
    if (dto.type === 'spot') {
      const ids = [...new Set(scope.itemIds ?? [])];
      if (!ids.length) {
        throw new UnprocessableEntityException({
          code: 'COUNT_SCOPE_INVALID',
          message: 'Pick the items to count.',
          details: { field: 'scope.itemIds' },
        });
      }
      where.id = { in: ids };
    } else if (dto.type === 'cycle') {
      const cats = scope.categories ?? [];
      const days = scope.notCountedDays;
      const styles = [...new Set(scope.styleIds ?? [])];
      if (!cats.length && !days && !styles.length) {
        throw new UnprocessableEntityException({
          code: 'COUNT_SCOPE_INVALID',
          message:
            'Pick categories or styles, or count items not counted lately.',
          details: { field: 'scope' },
        });
      }
      const or: Prisma.InventoryItemWhereInput[] = [];
      if (cats.length) or.push({ category: { in: cats } });
      if (styles.length) {
        await this.linkBrandVariants(businessId, styles, actor.userId);
        const ids = await this.styleStockItems(businessId, styles);
        if (ids.length) or.push({ id: { in: ids } });
        else if (!cats.length && !days) {
          throw new UnprocessableEntityException({
            code: 'COUNT_SCOPE_EMPTY',
            message:
              'None of those styles has a variant linked to a stock item. Link them first.',
            details: { field: 'scope.styleIds' },
          });
        }
      }
      if (days) {
        or.push({ lastCountedAt: null });
        or.push({
          lastCountedAt: { lt: new Date(Date.now() - days * DAY_MS) },
        });
      }
      where.OR = or;
    }
    const items = await this.prisma.inventoryItem.findMany({
      where,
      select: { id: true },
      orderBy: { name: 'asc' },
      take: MAX_COUNT_LINES + 1,
    });
    if (dto.type === 'spot' && items.length !== new Set(scope.itemIds).size) {
      throw new UnprocessableEntityException({
        code: 'COUNT_SCOPE_INVALID',
        message:
          'Some of those items are archived, untracked or not on this business.',
        details: { field: 'scope.itemIds' },
      });
    }
    if (!items.length) {
      throw new UnprocessableEntityException({
        code: 'COUNT_SCOPE_EMPTY',
        message: 'No stock items match. Pick other categories or items.',
      });
    }
    if (items.length > MAX_COUNT_LINES) {
      throw new UnprocessableEntityException({
        code: 'COUNT_SCOPE_INVALID',
        message: `A count can hold at most ${MAX_COUNT_LINES} items. Count by category.`,
        details: { field: 'scope' },
      });
    }

    const storedScope = {
      ...(scope.categories?.length && { categories: scope.categories }),
      ...(scope.itemIds?.length && { itemIds: [...new Set(scope.itemIds)] }),
      ...(scope.notCountedDays && { notCountedDays: scope.notCountedDays }),
      ...(dto.type === 'cycle' &&
        scope.styleIds?.length && { styleIds: [...new Set(scope.styleIds)] }),
    };
    let id: string;
    try {
      id = await this.prisma.$transaction(async (tx) => {
        const [{ next }] = await tx.$queryRaw<{ next: number }[]>`
          SELECT coalesce(max("number"), 0)::int + 1 AS next
          FROM "stock_counts" WHERE "business_id" = ${businessId}`;
        const created = await tx.stockCount.create({
          data: {
            businessId,
            number: next,
            type: dto.type,
            scope: storedScope as object,
            blind: dto.blind ?? flags.settings.blindCountsForStaff,
            notes: dto.notes?.trim() || null,
            startedById: actor.userId,
            startedBy: actor.name,
            idempotencyKey: dto.idempotencyKey,
          },
          select: { id: true, number: true },
        });
        await tx.stockCountLine.createMany({
          data: items.map((i) => ({
            businessId,
            countId: created.id,
            inventoryItemId: i.id,
          })),
        });
        await tx.auditLog.create({
          data: {
            businessId,
            userId: actor.userId,
            action: 'inventory.count_started',
            resource: 'stock_count',
            resourceId: created.id,
            details: {
              number: created.number,
              type: dto.type,
              scope: storedScope,
              lines: items.length,
            } as object,
            ipAddress: actor.context?.ipAddress,
            userAgent: actor.context?.userAgent,
          },
        });
        return created.id;
      });
    } catch (err) {
      // The same key sent twice at once, or two starts racing for a number.
      if (isUniqueViolation(err)) {
        const raced = await this.prisma.stockCount.findFirst({
          where: { businessId, idempotencyKey: dto.idempotencyKey },
          select: { id: true },
        });
        if (raced) {
          return {
            count: await this.get(businessId, raced.id, actor),
            idempotentReplay: true,
          };
        }
        return this.start(businessId, dto, actor);
      }
      throw err;
    }
    return { count: await this.get(businessId, id, actor) };
  }

  /**
   * RX-12: the stock items a set of catalog styles counts: each variant's
   * single-line stock link (CAT-9 option recipe), and the style's own base
   * link when it has no variants. Scoped to this business.
   */
  private async styleStockItems(
    businessId: string,
    styleIds: readonly string[],
  ): Promise<string[]> {
    const recipes = await this.prisma.recipe.findMany({
      where: {
        businessId,
        menuItemId: { in: [...styleIds] },
        ownerType: { in: ['catalog_option', 'catalog_item'] },
      },
      select: RECIPE_LINK_SELECT,
    });
    const ids = new Set<string>();
    for (const r of recipes) {
      const link = stockLinkOf(r);
      if (link) ids.add(link);
    }
    return [...ids].sort();
  }

  /**
   * RX-39 brand variants get their stock item at an outlet on the first
   * stock touch there; counting a style is one. So a style-scoped count
   * links its brand variants first (own short transaction, idempotent; a
   * new stock item starts at 0, so a found piece posts as found).
   */
  private async linkBrandVariants(
    businessId: string,
    styleIds: readonly string[],
    userId: string,
  ): Promise<void> {
    const menu = await readPricingMenu(this.prisma, businessId, styleIds, 0);
    const refs = (menu.items ?? []).flatMap((item) =>
      (item.variants ?? []).map((v) => ({
        catalogItemId: item.id,
        variantId: v.id,
      })),
    );
    if (!refs.length) return;
    const recipes = await this.prisma.recipe.findMany({
      where: {
        businessId,
        ownerType: 'catalog_option',
        menuItemId: { in: [...styleIds] },
      },
      select: { ownerType: true, menuItemId: true, optionId: true },
    });
    const unlinked = refsWithoutLink(refs, recipes);
    if (unlinked.length) {
      await ensureBrandVariantStock(this.prisma, businessId, unlinked, userId);
    }
  }

  private static async lockCount(
    tx: Prisma.TransactionClient,
    businessId: string,
    id: string,
  ): Promise<void> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "stock_counts"
      WHERE "id" = ${id} AND "business_id" = ${businessId} FOR UPDATE`;
    if (!rows.length) throw new NotFoundException('Stock count not found');
  }

  private static statusChanged(status: string): ConflictException {
    return new ConflictException({
      code: 'COUNT_STATUS_CHANGED',
      message:
        status === 'posted'
          ? 'This count was already posted.'
          : status === 'cancelled'
            ? 'This count was cancelled.'
            : 'This count changed. Reload it.',
      details: { status },
    });
  }

  /**
   * Save counted lines as you go (STAFF+). Each entry is converted to the
   * base unit with the item's units; resending the same entry keeps the
   * original `countedAt` (expected is taken then, D20).
   */
  async saveLines(
    businessId: string,
    id: string,
    dto: UpdateCountLinesDto,
    actor: InventoryActor,
  ): Promise<StockCountLinesSavedDto> {
    if (!canEnterCount(actor.role)) {
      throw new ForbiddenException({
        code: 'ROLE_REQUIRED',
        message: 'Your role can’t enter counts.',
      });
    }
    const flags = await loadInventoryFlags(this.prisma, businessId);
    const changedIds = await this.prisma.$transaction(async (tx) => {
      await CountService.lockCount(tx, businessId, id);
      const count = await tx.stockCount.findFirst({
        where: { id, businessId },
      });
      if (!count) throw new NotFoundException('Stock count not found');
      // Managers may correct a submitted count during review.
      const editable =
        count.status === 'counting' ||
        (count.status === 'submitted' && canPostCount(actor.role));
      if (!editable) throw CountService.statusChanged(count.status);

      const ids = [...new Set(dto.lines.map((l) => l.inventoryItemId))];
      if (ids.length !== dto.lines.length) {
        throw new UnprocessableEntityException({
          code: 'COUNT_LINE_INVALID',
          message: 'The same item is in the request twice.',
          details: { field: 'lines' },
        });
      }
      const existing = await tx.stockCountLine.findMany({
        where: { businessId, countId: id, inventoryItemId: { in: ids } },
        include: LINE_INCLUDE,
      });
      const byItem = new Map(existing.map((l) => [l.inventoryItemId, l]));
      const now = new Date();
      const changed: string[] = [];
      for (const input of dto.lines) {
        const line = byItem.get(input.inventoryItemId);
        if (!line) {
          throw new UnprocessableEntityException({
            code: 'COUNT_LINE_INVALID',
            message: 'That item isn’t on this count.',
            details: { inventoryItemId: input.inventoryItemId },
          });
        }
        const item = line.inventoryItem;
        const entry: EntryPart[] = input.entry.map((p) => ({
          unit: p.unit.trim(),
          qty: dec(p.qty).toFixed(),
        }));
        let total: Decimal | null = null;
        if (entry.length) {
          total = ZERO;
          for (const p of entry) {
            total = total.add(
              toBase(p.qty, p.unit, item.baseUnit as BaseUnit, item.units, {
                inventoryItemId: item.id,
                field: 'unit',
              }),
            );
          }
        }
        // Decimal(14,3) holds under 1e11 base units; a typo above 1e10 is refused.
        if (total && total.gte(MAX_COUNTED_BASE)) {
          throw new UnprocessableEntityException({
            code: 'COUNT_LINE_INVALID',
            message: `That's more ${item.name} than a store room holds. Check the number and the unit.`,
            details: { inventoryItemId: item.id, field: 'qty' },
          });
        }
        // RX-12: the typed entry adds to the line's scans (counted = typed
        // + scanned); clearing it leaves the scans.
        const scanned = dec(line.scannedBase ?? 0);
        const next = countedFrom(total, scanned);
        const priorTyped = typedPartOf(line);
        const same =
          (total === null && priorTyped === null) ||
          (total !== null &&
            priorTyped !== null &&
            total.eq(priorTyped) &&
            JSON.stringify(line.countedEntry) === JSON.stringify(entry));
        if (same) continue;
        await tx.stockCountLine.updateMany({
          where: { id: line.id, businessId },
          data: total
            ? {
                countedBase: next.toFixed(3),
                countedEntry: entry as unknown as Prisma.InputJsonValue,
                countedById: actor.userId,
                countedBy: actor.name,
                countedAt: now,
              }
            : next
              ? {
                  countedBase: next.toFixed(3),
                  countedEntry: Prisma.DbNull,
                  countedById: actor.userId,
                  countedBy: actor.name,
                  countedAt: now,
                }
              : {
                  countedBase: null,
                  countedEntry: Prisma.DbNull,
                  countedById: null,
                  countedBy: null,
                  countedAt: null,
                },
        });
        changed.push(input.inventoryItemId);
      }
      void changed;
      return ids;
    });

    const { count, lines } = await this.loadCount(
      this.prisma,
      businessId,
      id,
    );
    const detail = await this.detail(
      count,
      lines.filter((l) => changedIds.includes(l.inventoryItemId)),
      actor,
      flags.settings,
      this.prisma,
    );
    return {
      lines: detail.lines,
      lineCount: lines.length,
      countedCount: lines.filter((l) => l.countedBase != null).length,
    };
  }

  // ── Scan (RX-12) ─────────────────────────────────────────────────────

  /**
   * A scanned barcode or typed SKU → the stock item this count holds: a
   * catalog code resolves through its variant's single-line stock link (the
   * item's base link when it has no variants); otherwise the stock item's
   * own barcode or SKU.
   */
  private async resolveScanCode(
    businessId: string,
    code: string,
  ): Promise<{
    inventoryItemId: string;
    variantId: string | null;
    label: string | null;
    /** Base units one scan of this code is (the stock link's quantity). */
    linkQtyBase: Decimal | null;
  }> {
    const hit = await readByCode(this.prisma, businessId, code);
    if (hit) {
      const variant = hit.variantId
        ? (hit.item.variants ?? []).find((v) => v.id === hit.variantId)
        : undefined;
      const recipes = await this.prisma.recipe.findMany({
        where: {
          businessId,
          menuItemId: hit.item.id,
          ...(variant
            ? { ownerType: 'catalog_option', optionId: variant.id }
            : { ownerType: 'catalog_item', optionId: null }),
        },
        select: RECIPE_LINK_SELECT,
      });
      const label = variant
        ? `${hit.item.name} · ${variantLabel(hit.item, variant)}`
        : hit.item.name;
      const found = findStockRecipe(recipes, hit.item.id, variant?.id ?? null);
      const recipe = recipes.find((r) => r === found);
      const linked = stockLinkOf(recipe);
      // A pack-of-6 variant linked to a piece item counts 6 per scan.
      const linkQtyBase = recipe?.lines.reduce(
        (sum, l) => sum.add(dec(l.qtyBase)),
        ZERO,
      );
      if (linked && linkQtyBase?.gt(0)) {
        return {
          inventoryItemId: linked,
          variantId: variant?.id ?? null,
          label,
          linkQtyBase,
        };
      }
      // A product code that isn't linked: the stock item's own code may still
      // match; else say what's missing.
      const own = await this.ownCodeItem(businessId, code);
      if (own) {
        return {
          inventoryItemId: own,
          variantId: null,
          label: null,
          linkQtyBase: null,
        };
      }
      throw new UnprocessableEntityException({
        code: 'STOCK_AUDIT_NO_STOCK_LINK',
        message: `${label} isn't linked to one stock item, so it can't be counted. Link it on the product first.`,
        details: { code, item: label },
      });
    }
    const own = await this.ownCodeItem(businessId, code);
    if (!own) {
      throw new NotFoundException({
        code: 'STOCK_AUDIT_CODE_NOT_FOUND',
        message: `Nothing here has the code ${code}. Check the label, or count it by hand.`,
        details: { code },
      });
    }
    return {
      inventoryItemId: own,
      variantId: null,
      label: null,
      linkQtyBase: null,
    };
  }

  private async ownCodeItem(
    businessId: string,
    code: string,
  ): Promise<string | null> {
    const own = await this.prisma.inventoryItem.findFirst({
      where: {
        businessId,
        isActive: true,
        OR: [{ barcode: code }, { sku: code }],
      },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    return own?.id ?? null;
  }

  private async scanResponse(
    businessId: string,
    countId: string,
    scan: ScanRow,
    label: string | null,
    actor: InventoryActor,
    settings: InventorySettings,
    idempotentReplay: boolean,
  ): Promise<StockCountScanResponseDto> {
    const { count, lines } = await this.loadCount(
      this.prisma,
      businessId,
      countId,
    );
    const line = lines.find((l) => l.id === scan.lineId);
    if (!line) throw new NotFoundException('Stock count not found');
    const detail = await this.detail(
      count,
      [line],
      actor,
      settings,
      this.prisma,
    );
    return {
      scan: {
        id: scan.id,
        inventoryItemId: scan.inventoryItemId,
        zone: scan.zone,
        qty: scan.qty,
        qtyBase: dec(scan.qtyBase).toFixed(3),
        code: scan.code,
        variantId: scan.variantId,
        createdAt: scan.createdAt.toISOString(),
      },
      label: label ?? line.inventoryItem.name,
      line: detail.lines[0],
      lineCount: lines.length,
      countedCount: lines.filter((l) => l.countedBase != null).length,
      ...(idempotentReplay && { idempotentReplay: true }),
    };
  }

  /**
   * Count by scan (STAFF+, RX-12): one scan adds a piece (or `qty`) to the
   * line in the scanner's zone; a negative `qty` takes back what this zone
   * scanned. Many devices scan one count at once: each scan takes the count
   * row FOR SHARE (a post or cancel waits for it, and it for them) and its
   * line FOR UPDATE, so two scans of one item add up and never lose one.
   * Idempotent per attempt key. Blind for STAFF like the rest of the count.
   */
  async scan(
    businessId: string,
    id: string,
    dto: ScanStockCountDto,
    actor: InventoryActor,
  ): Promise<StockCountScanResponseDto> {
    if (!canEnterCount(actor.role)) {
      throw new ForbiddenException({
        code: 'ROLE_REQUIRED',
        message: 'Your role can’t enter counts.',
      });
    }
    const code = dto.code?.trim() || null;
    const byItem = dto.inventoryItemId?.trim() || null;
    if ((code === null) === (byItem === null)) {
      throw new UnprocessableEntityException({
        code: 'COUNT_LINE_INVALID',
        message: 'Scan a code, or pick the item to take back.',
        details: { field: code ? 'inventoryItemId' : 'code' },
      });
    }
    const qty = dto.qty ?? 1;
    if (qty === 0 || (byItem !== null && qty > 0)) {
      throw new UnprocessableEntityException({
        code: 'COUNT_LINE_INVALID',
        message: byItem
          ? 'Picking an item from the list takes back a scan: use a negative quantity.'
          : 'A scan adds at least one.',
        details: { field: 'qty' },
      });
    }
    const zone = normalizeCountZone(dto.zone);
    const flags = await loadInventoryFlags(this.prisma, businessId);
    const body = { code, byItem, qty, zone };

    const replay = await this.replayScan(
      businessId,
      id,
      dto.idempotencyKey,
      body,
    );
    if (replay) {
      return this.scanResponse(
        businessId,
        id,
        replay,
        null,
        actor,
        flags.settings,
        true,
      );
    }

    const resolved = code
      ? await this.resolveScanCode(businessId, code)
      : {
          inventoryItemId: byItem,
          variantId: null,
          label: null,
          linkQtyBase: null,
        };

    let created: ScanRow;
    try {
      created = await this.prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<{ status: string }[]>`
          SELECT "status" FROM "stock_counts"
          WHERE "id" = ${id} AND "business_id" = ${businessId} FOR SHARE`;
        if (!locked.length) {
          throw new NotFoundException('Stock count not found');
        }
        const status = locked[0].status;
        const editable =
          status === 'counting' ||
          (status === 'submitted' && canPostCount(actor.role));
        if (!editable) throw CountService.statusChanged(status);

        const rows = await tx.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "stock_count_lines"
          WHERE "business_id" = ${businessId} AND "count_id" = ${id}
            AND "inventory_item_id" = ${resolved.inventoryItemId}
          FOR UPDATE`;
        const line = rows.length
          ? await tx.stockCountLine.findFirst({
              where: { id: rows[0].id, businessId },
              include: LINE_INCLUDE,
            })
          : null;
        if (!line) {
          const other = await tx.inventoryItem.findFirst({
            where: { id: resolved.inventoryItemId, businessId },
            select: { name: true },
          });
          const name = resolved.label ?? other?.name ?? null;
          throw new UnprocessableEntityException({
            code: 'STOCK_AUDIT_NOT_ON_COUNT',
            message: `${name ?? 'That item'} isn't on this count. Count it on a count that covers it.`,
            details: {
              ...(code && { code }),
              inventoryItemId: resolved.inventoryItemId,
              item: name,
            },
          });
        }
        const item = line.inventoryItem;
        const factor = resolved.linkQtyBase ?? scanFactorBase(item);
        if (!factor) {
          throw new UnprocessableEntityException({
            code: 'STOCK_AUDIT_NOT_PIECES',
            message: `${item.name} is weighed or measured. Type its count instead.`,
            details: { inventoryItemId: item.id, item: item.name },
          });
        }
        const qtyBase = factor.mul(qty);
        if (qtyBase.isNegative()) {
          const sum = await tx.stockCountScan.aggregate({
            where: { businessId, countId: id, lineId: line.id, zone },
            _sum: { qtyBase: true },
          });
          const inZone = dec(sum._sum.qtyBase ?? 0);
          if (zoneAfter(inZone, qtyBase) === null) {
            throw new UnprocessableEntityException({
              code: 'STOCK_AUDIT_BELOW_ZERO',
              message: zone
                ? `Only ${inZone.toFixed()} of ${item.name} were scanned in ${zone}.`
                : `Only ${inZone.toFixed()} of ${item.name} were scanned without a zone.`,
              details: {
                inventoryItemId: item.id,
                zone,
                scannedBase: inZone.toFixed(3),
              },
            });
          }
        }
        const scanned = dec(line.scannedBase ?? 0).add(qtyBase);
        const counted = countedFrom(typedPartOf(line), scanned);
        if (counted && counted.gte(MAX_COUNTED_BASE)) {
          throw new UnprocessableEntityException({
            code: 'COUNT_LINE_INVALID',
            message: `That's more ${item.name} than a store room holds.`,
            details: { inventoryItemId: item.id, field: 'qty' },
          });
        }
        const scan = await tx.stockCountScan.create({
          data: {
            businessId,
            countId: id,
            lineId: line.id,
            inventoryItemId: item.id,
            zone,
            qty,
            qtyBase: qtyBase.toFixed(3),
            code,
            variantId: resolved.variantId,
            countedById: actor.userId,
            idempotencyKey: dto.idempotencyKey,
          },
        });
        await tx.stockCountLine.updateMany({
          where: { id: line.id, businessId },
          data: {
            scannedBase: scanned.toFixed(3),
            countedBase: counted ? counted.toFixed(3) : null,
            // While a typed entry stands, its author stays the line's
            // counter (D13 also asks the scans who else counted it).
            ...(!counted
              ? { countedById: null, countedBy: null, countedAt: null }
              : typedPartOf(line) !== null
                ? { countedAt: new Date() }
                : {
                    countedById: actor.userId,
                    countedBy: actor.name,
                    countedAt: new Date(),
                  }),
          },
        });
        return scan;
      });
    } catch (err) {
      // The same key twice at once: the first one committed; replay it.
      if (isUniqueViolation(err)) {
        const raced = await this.replayScan(
          businessId,
          id,
          dto.idempotencyKey,
          body,
        );
        if (raced) {
          return this.scanResponse(
            businessId,
            id,
            raced,
            null,
            actor,
            flags.settings,
            true,
          );
        }
      }
      throw err;
    }
    return this.scanResponse(
      businessId,
      id,
      created,
      resolved.label,
      actor,
      flags.settings,
      false,
    );
  }

  /**
   * The scan first recorded under this key when the body matches; 409
   * `IDEMPOTENCY_KEY_REUSED` when it doesn't. Compared as sent (code or item,
   * whole units, zone), so a changed count unit can't fail an honest retry.
   */
  private async replayScan(
    businessId: string,
    countId: string,
    key: string,
    body: {
      code: string | null;
      byItem: string | null;
      qty: number;
      zone: string;
    },
  ): Promise<ScanRow | null> {
    const prior = await this.prisma.stockCountScan.findFirst({
      where: { businessId, countId, idempotencyKey: key },
    });
    if (!prior) return null;
    if (
      !sameScan(prior, {
        code: body.code,
        inventoryItemId: body.byItem,
        qty: body.qty,
        zone: body.zone,
      })
    ) {
      throw new ConflictException({
        code: 'IDEMPOTENCY_KEY_REUSED',
        message:
          'That scan was already recorded with other details. Scan again.',
      });
    }
    return prior;
  }

  /** counting → submitted (STAFF+). Resubmitting a submitted count is a no-op. */
  async submit(
    businessId: string,
    id: string,
    actor: InventoryActor,
  ): Promise<{ count: StockCountDetailDto }> {
    if (!canEnterCount(actor.role)) {
      throw new ForbiddenException({
        code: 'ROLE_REQUIRED',
        message: 'Your role can’t submit counts.',
      });
    }
    await this.prisma.$transaction(async (tx) => {
      await CountService.lockCount(tx, businessId, id);
      const count = await tx.stockCount.findFirst({
        where: { id, businessId },
        select: { status: true, number: true },
      });
      if (!count) throw new NotFoundException('Stock count not found');
      if (count.status === 'submitted') return;
      if (count.status !== 'counting') {
        throw CountService.statusChanged(count.status);
      }
      const counted = await tx.stockCountLine.count({
        where: { businessId, countId: id, countedBase: { not: null } },
      });
      if (!counted) {
        throw new UnprocessableEntityException({
          code: 'COUNT_NOTHING_COUNTED',
          message: 'Count at least one item before submitting.',
        });
      }
      await tx.stockCount.updateMany({
        where: { id, businessId, status: 'counting' },
        data: {
          status: 'submitted',
          submittedById: actor.userId,
          submittedBy: actor.name,
          submittedAt: new Date(),
        },
      });
      await tx.auditLog.create({
        data: {
          businessId,
          userId: actor.userId,
          action: 'inventory.count_submitted',
          resource: 'stock_count',
          resourceId: id,
          details: { number: count.number, counted } as object,
          ipAddress: actor.context?.ipAddress,
          userAgent: actor.context?.userAgent,
        },
      });
    });
    return { count: await this.get(businessId, id, actor) };
  }

  /** counting/submitted → cancelled (MANAGER+). Nothing is posted. */
  async cancel(
    businessId: string,
    id: string,
    actor: InventoryActor,
  ): Promise<{ count: StockCountDetailDto }> {
    if (!canStartCount(actor.role)) {
      throw new ForbiddenException({
        code: 'ROLE_REQUIRED',
        message: 'Only a manager can cancel a count.',
      });
    }
    await this.prisma.$transaction(async (tx) => {
      await CountService.lockCount(tx, businessId, id);
      const res = await tx.stockCount.updateMany({
        where: {
          id,
          businessId,
          status: { in: ['counting', 'submitted'] },
        },
        data: {
          status: 'cancelled',
          cancelledById: actor.userId,
          cancelledAt: new Date(),
        },
      });
      if (res.count !== 1) {
        const c = await tx.stockCount.findFirst({
          where: { id, businessId },
          select: { status: true },
        });
        if (c?.status === 'cancelled') return;
        throw CountService.statusChanged(c?.status ?? 'unknown');
      }
      await tx.auditLog.create({
        data: {
          businessId,
          userId: actor.userId,
          action: 'inventory.count_cancelled',
          resource: 'stock_count',
          resourceId: id,
          ipAddress: actor.context?.ipAddress,
          userAgent: actor.context?.userAgent,
        },
      });
    });
    return { count: await this.get(businessId, id, actor) };
  }

  /**
   * Post a count (MANAGER+, D13): within-band lines post as absorbed,
   * out-of-band lines need a reason; stock moves by each line's variance
   * (counted − expected at its countedAt, D20), so sales since the count
   * still apply. Uncounted lines are left out (never zero).
   */
  async post(
    businessId: string,
    id: string,
    dto: PostStockCountDto,
    actor: InventoryActor,
  ): Promise<{ count: StockCountDetailDto; idempotentReplay?: boolean }> {
    if (!canPostCount(actor.role)) {
      throw new ForbiddenException({
        code: 'ROLE_REQUIRED',
        message: 'Only a manager can post a count.',
      });
    }
    const flags = await loadInventoryFlags(this.prisma, businessId);
    const reasons = new Map(
      (dto.reasons ?? []).map((r) => [r.inventoryItemId, r]),
    );

    let outcome:
      | { replay: true }
      | {
          replay: false;
          changes: CatalogStockStateChange[];
          alert: CountVarianceAlertEvent | null;
        };
    try {
      outcome = await this.prisma.$transaction(
        async (tx) => {
          await CountService.lockCount(tx, businessId, id);
          const count = await tx.stockCount.findFirst({
            where: { id, businessId },
          });
          if (!count) throw new NotFoundException('Stock count not found');
          if (count.status === 'posted' && count.postKey === dto.idempotencyKey)
            return { replay: true as const };
          if (count.status !== 'counting' && count.status !== 'submitted') {
            throw CountService.statusChanged(count.status);
          }

          const allLines = await tx.stockCountLine.findMany({
            where: { businessId, countId: id, countedBase: { not: null } },
            select: { inventoryItemId: true },
          });
          if (!allLines.length) {
            throw new UnprocessableEntityException({
              code: 'COUNT_NOTHING_COUNTED',
              message: 'Nothing on this count was counted.',
            });
          }
          // Item rows in id order (V-03): no movement on them until we commit.
          const itemIds = allLines.map((l) => l.inventoryItemId).sort();
          await tx.$queryRaw`
            SELECT "id" FROM "inventory_items"
            WHERE "business_id" = ${businessId}
              AND "id" IN (${Prisma.join(itemIds)})
            ORDER BY "id" FOR UPDATE`;
          const lines = await tx.stockCountLine.findMany({
            where: { businessId, countId: id, countedBase: { not: null } },
            include: LINE_INCLUDE,
          });
          const evaluated = await CountService.evaluate(
            tx,
            businessId,
            lines,
            flags.settings,
          );

          const outside = evaluated.filter(
            (e) => e.result && !e.result.withinTolerance,
          );
          const missing = outside.filter((e) => {
            const r = reasons.get(e.line.inventoryItemId);
            return !r || (r.reasonCode === 'other' && !r.note?.trim());
          });
          if (missing.length) {
            throw new UnprocessableEntityException({
              code: 'COUNT_LINE_REASON_REQUIRED',
              message:
                missing.length === 1
                  ? `Say why ${missing[0].line.inventoryItem.name} is outside tolerance.`
                  : `${missing.length} lines outside tolerance need a reason.`,
              details: {
                inventoryItemIds: missing.map((e) => e.line.inventoryItemId),
                ...(missing.length === 1 && {
                  item: missing[0].line.inventoryItem.name,
                }),
              },
            });
          }
          if (
            await CountService.selfApprovalBlocked(
              tx,
              businessId,
              actor.userId,
              outside,
              flags.settings,
            )
          ) {
            throw new ForbiddenException({
              code: 'COUNT_SELF_APPROVAL',
              message:
                'You entered every line outside tolerance yourself. Ask another manager or the owner to post it.',
            });
          }
          // RX-12: above the owner-approval threshold (gross value at WAC,
          // judged here on the locked figures), only an owner posts.
          const gross = grossVarianceValue(
            evaluated.map((e) => e.result?.varianceValue),
          );
          const threshold = flags.settings.countApprovalThreshold;
          if (
            needsOwnerApproval(gross, threshold) &&
            !canPostCountAboveThreshold(actor.role)
          ) {
            throw new ForbiddenException({
              code: 'STOCK_AUDIT_APPROVAL_REQUIRED',
              message: `This count's variance is above the ${threshold} approval limit. Ask the owner to post it.`,
              details: { threshold },
            });
          }

          const posted = await postMovements(
            tx,
            businessId,
            evaluated
              .filter((e) => e.result && !e.result.varianceBase.isZero())
              .map((e) => {
                const r = reasons.get(e.line.inventoryItemId);
                const within = e.result.withinTolerance;
                return {
                  inventoryItemId: e.line.inventoryItemId,
                  kind: 'count_variance' as const,
                  qtyBase: e.result.varianceBase,
                  sourceType: 'count_line' as const,
                  sourceId: e.line.id,
                  reasonCode: within ? null : (r?.reasonCode ?? null),
                  reason: within
                    ? `Count ${count.number} · within tolerance`
                    : r?.note?.trim() || `Count ${count.number}`,
                  reference: `count:${count.number}`,
                  withinTolerance: within,
                  approvedById: actor.userId,
                  performedById: actor.userId,
                  performedBy: actor.name,
                  idempotencyKey: `count:${count.id}:${e.line.inventoryItemId}`,
                };
              }),
          );
          const valueOf = new Map(
            posted.map((p) => [p.inventoryItemId, p.value]),
          );

          let total = ZERO;
          for (const e of evaluated) {
            const r = e.result;
            const value = valueOf.get(e.line.inventoryItemId) ?? ZERO;
            total = total.add(value);
            const reason = r.withinTolerance
              ? null
              : reasons.get(e.line.inventoryItemId);
            await tx.stockCountLine.updateMany({
              where: { id: e.line.id, businessId },
              data: {
                expectedBase: r.expectedBase.toFixed(3),
                usageBase: r.usageBase.toFixed(3),
                bandBase: r.bandBase.toFixed(3),
                tolerancePct: dec(e.tolerance.pct).toFixed(2),
                varianceBase: r.varianceBase.toFixed(3),
                unitCostBase: roundCost(e.avgCostBase).toFixed(6),
                varianceValue: roundMoney(value).toFixed(2),
                withinTolerance: r.withinTolerance,
                reasonCode: reason?.reasonCode ?? null,
                note: reason?.note?.trim() || null,
              },
            });
            // The shelf was seen at countedAt: the next band starts there.
            await tx.inventoryItem.updateMany({
              where: {
                id: e.line.inventoryItemId,
                businessId,
                OR: [
                  { lastCountedAt: null },
                  { lastCountedAt: { lt: e.line.countedAt } },
                ],
              },
              data: { lastCountedAt: e.line.countedAt },
            });
          }

          const notify =
            total.abs().gte(dec(flags.settings.ownerNotifyValue)) &&
            flags.settings.ownerNotifyValue > 0;
          const flipped = await tx.stockCount.updateMany({
            where: {
              id,
              businessId,
              status: { in: ['counting', 'submitted'] },
            },
            data: {
              status: 'posted',
              postedById: actor.userId,
              postedBy: actor.name,
              postedAt: new Date(),
              postKey: dto.idempotencyKey,
              varianceValue: total.toFixed(2),
              outsideCount: outside.length,
              ownerNotified: notify,
            },
          });
          if (flipped.count !== 1) throw CountService.statusChanged('unknown');
          // RX-01/RX-12: the books hear about the stock it moved, in this tx.
          if (posted.length) {
            await enqueueAccounting(tx, {
              businessId,
              docType: 'stock_adjustment',
              docId: id,
            });
          }

          await tx.auditLog.create({
            data: {
              businessId,
              userId: actor.userId,
              action: 'inventory.count_posted',
              resource: 'stock_count',
              resourceId: id,
              details: {
                number: count.number,
                lines: evaluated.length,
                outside: outside.length,
                varianceValue: total.toFixed(2),
                grossVarianceValue: roundMoney(gross).toFixed(2),
                ownerNotified: notify,
              } as object,
              ipAddress: actor.context?.ipAddress,
              userAgent: actor.context?.userAgent,
            },
          });

          const changes = flags.enabled
            ? await this.availability.recompute(
                tx,
                businessId,
                { inventoryItemIds: itemIds },
                flags.settings.lowPortionThreshold,
              )
            : [];
          return {
            replay: false as const,
            changes,
            alert: notify
              ? new CountVarianceAlertEvent(
                  businessId,
                  id,
                  count.number,
                  total.toFixed(2),
                  actor.name,
                )
              : null,
          };
        },
        { timeout: 30_000 },
      );
    } catch (err) {
      // A concurrent post of the same key committed first.
      if (isUniqueViolation(err)) {
        const c = await this.prisma.stockCount.findFirst({
          where: { id, businessId },
          select: { status: true, postKey: true },
        });
        if (c?.status === 'posted' && c.postKey === dto.idempotencyKey) {
          outcome = { replay: true };
        } else {
          throw CountService.statusChanged(c?.status ?? 'unknown');
        }
      } else {
        throw err;
      }
    }

    if ('changes' in outcome) {
      if (flags.enabled) {
        emitCatalogStockState(this.eventEmitter, businessId, outcome.changes);
      }
      if (outcome.alert) {
        this.eventEmitter.emit(COUNT_VARIANCE_ALERT_EVENT, outcome.alert);
      }
    }
    return {
      count: await this.get(businessId, id, actor),
      ...(outcome.replay && { idempotentReplay: true }),
    };
  }
}
