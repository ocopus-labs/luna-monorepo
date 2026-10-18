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
  canSeeStockCost,
  canStartCount,
  MAX_COUNT_LINES,
  resolveTolerance,
  USER_ROLES,
  type BaseUnit,
  type InventorySettings,
  type StockCountStatus,
  type StockCountType,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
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
import {
  COUNT_VARIANCE_ALERT_EVENT,
  CountVarianceAlertEvent,
  emitCatalogStockState,
  type CatalogStockStateChange,
} from 'src/lib/events/inventory.events';
import type {
  CreateStockCountDto,
  PostStockCountDto,
  StockCountDetailDto,
  StockCountLineDto,
  StockCountLinesSavedDto,
  StockCountListResponseDto,
  StockCountScopeResponseDto,
  StockCountSummaryDto,
  StockCountTotalsDto,
  UpdateCountLinesDto,
} from './dto';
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

interface EntryPart {
  unit: string;
  qty: string;
}

interface Evaluated {
  line: LineRow;
  result: CountLineResult | null;
  tolerance: ReturnType<typeof resolveTolerance>;
  avgCostBase: Decimal;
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
    opts: { canSeeExpected: boolean; canSeeCost: boolean; posted: boolean },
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
      reasonCode: line.reasonCode,
      note: line.note,
    };
    if (!opts.canSeeExpected) return dto;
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
    restaurantId: string,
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
          restaurantId,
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
      return { line, result, tolerance, avgCostBase };
    });
  }

  /**
   * D13: with approval on, a manager may not post a count where they alone
   * entered every out-of-band line, unless no other MGR+ is on the team.
   */
  private static async selfApprovalBlocked(
    db: Pick<Prisma.TransactionClient, 'businessUser'>,
    restaurantId: string,
    actorId: string,
    outside: readonly Evaluated[],
    settings: InventorySettings,
  ): Promise<boolean> {
    if (!settings.requireApprovalOutsideTolerance || !outside.length) {
      return false;
    }
    if (!outside.every((e) => e.line.countedById === actorId)) return false;
    const others = await db.businessUser.count({
      where: {
        restaurantId,
        status: 'active',
        role: { in: [...MANAGER_ROLES] },
        userId: { not: actorId },
      },
    });
    return others > 0;
  }

  // ── Reads ────────────────────────────────────────────────────────────

  async list(
    restaurantId: string,
    opts: { status?: string; limit: number; offset: number },
    role: string | null | undefined,
  ): Promise<StockCountListResponseDto> {
    const where: Prisma.StockCountWhereInput = {
      restaurantId,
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
          where: { restaurantId, countId: { in: rows.map((r) => r.id) } },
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
    restaurantId: string,
    id: string,
  ): Promise<{ count: CountRow; lines: LineRow[] }> {
    const count = await db.stockCount.findFirst({
      where: { id, restaurantId },
    });
    if (!count) throw new NotFoundException('Stock count not found');
    const lines = await db.stockCountLine.findMany({
      where: { restaurantId, countId: id },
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
    restaurantId: string,
    id: string,
    actor: Pick<InventoryActor, 'userId' | 'role'>,
  ): Promise<StockCountDetailDto> {
    const flags = await loadInventoryFlags(this.prisma, restaurantId);
    const { count, lines } = await this.loadCount(
      this.prisma,
      restaurantId,
      id,
    );
    return this.detail(count, lines, actor, flags.settings, this.prisma);
  }

  private async detail(
    count: CountRow,
    lines: LineRow[],
    actor: Pick<InventoryActor, 'userId' | 'role'>,
    settings: InventorySettings,
    db: Pick<Prisma.TransactionClient, 'stockTransaction' | 'businessUser'>,
  ): Promise<StockCountDetailDto> {
    const canSeeCost = canSeeStockCost(actor.role);
    const canSeeExpected = !CountService.blindFor(count, actor.role, settings);
    const posted = count.status === 'posted';
    const evaluated: Evaluated[] =
      canSeeExpected && !posted
        ? await CountService.evaluate(db, count.restaurantId, lines, settings)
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
      CountService.lineDto(e, { canSeeExpected, canSeeCost, posted }),
    );
    const open = count.status === 'counting' || count.status === 'submitted';
    let postBlockedCode: string | null = null;
    if (!canPostCount(actor.role)) postBlockedCode = 'ROLE_REQUIRED';
    else if (!open) postBlockedCode = 'COUNT_STATUS_CHANGED';
    else if (!dtos.some((l) => l.countedBase != null)) {
      postBlockedCode = 'COUNT_NOTHING_COUNTED';
    } else if (
      await CountService.selfApprovalBlocked(
        db,
        count.restaurantId,
        actor.userId,
        evaluated.filter((e) => e.result && !e.result.withinTolerance),
        settings,
      )
    ) {
      postBlockedCode = 'COUNT_SELF_APPROVAL';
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
      ownerNotified: count.ownerNotified,
    };
  }

  // ── Writes ───────────────────────────────────────────────────────────

  /** Start a count: the scope is frozen into lines now (MANAGER+). */
  async start(
    restaurantId: string,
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
      where: { restaurantId, idempotencyKey: dto.idempotencyKey },
      select: { id: true },
    });
    if (replay) {
      return {
        count: await this.get(restaurantId, replay.id, actor),
        idempotentReplay: true,
      };
    }

    const flags = await loadInventoryFlags(this.prisma, restaurantId);
    const scope = dto.scope ?? {};
    const where: Prisma.InventoryItemWhereInput = {
      restaurantId,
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
      if (!cats.length && !days) {
        throw new UnprocessableEntityException({
          code: 'COUNT_SCOPE_INVALID',
          message: 'Pick categories, or count items not counted lately.',
          details: { field: 'scope' },
        });
      }
      const or: Prisma.InventoryItemWhereInput[] = [];
      if (cats.length) or.push({ category: { in: cats } });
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
    };
    let id: string;
    try {
      id = await this.prisma.$transaction(async (tx) => {
        const [{ next }] = await tx.$queryRaw<{ next: number }[]>`
          SELECT coalesce(max("number"), 0)::int + 1 AS next
          FROM "stock_counts" WHERE "restaurant_id" = ${restaurantId}`;
        const created = await tx.stockCount.create({
          data: {
            restaurantId,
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
            restaurantId,
            countId: created.id,
            inventoryItemId: i.id,
          })),
        });
        await tx.auditLog.create({
          data: {
            restaurantId,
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
          where: { restaurantId, idempotencyKey: dto.idempotencyKey },
          select: { id: true },
        });
        if (raced) {
          return {
            count: await this.get(restaurantId, raced.id, actor),
            idempotentReplay: true,
          };
        }
        return this.start(restaurantId, dto, actor);
      }
      throw err;
    }
    return { count: await this.get(restaurantId, id, actor) };
  }

  private static async lockCount(
    tx: Prisma.TransactionClient,
    restaurantId: string,
    id: string,
  ): Promise<void> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "stock_counts"
      WHERE "id" = ${id} AND "restaurant_id" = ${restaurantId} FOR UPDATE`;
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
    restaurantId: string,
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
    const flags = await loadInventoryFlags(this.prisma, restaurantId);
    const changedIds = await this.prisma.$transaction(async (tx) => {
      await CountService.lockCount(tx, restaurantId, id);
      const count = await tx.stockCount.findFirst({
        where: { id, restaurantId },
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
        where: { restaurantId, countId: id, inventoryItemId: { in: ids } },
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
        const same =
          (total === null && line.countedBase === null) ||
          (total !== null &&
            line.countedBase !== null &&
            total.eq(line.countedBase) &&
            JSON.stringify(line.countedEntry) === JSON.stringify(entry));
        if (same) continue;
        await tx.stockCountLine.updateMany({
          where: { id: line.id, restaurantId },
          data: total
            ? {
                countedBase: total.toFixed(3),
                countedEntry: entry as unknown as Prisma.InputJsonValue,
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
      restaurantId,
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

  /** counting → submitted (STAFF+). Resubmitting a submitted count is a no-op. */
  async submit(
    restaurantId: string,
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
      await CountService.lockCount(tx, restaurantId, id);
      const count = await tx.stockCount.findFirst({
        where: { id, restaurantId },
        select: { status: true, number: true },
      });
      if (!count) throw new NotFoundException('Stock count not found');
      if (count.status === 'submitted') return;
      if (count.status !== 'counting') {
        throw CountService.statusChanged(count.status);
      }
      const counted = await tx.stockCountLine.count({
        where: { restaurantId, countId: id, countedBase: { not: null } },
      });
      if (!counted) {
        throw new UnprocessableEntityException({
          code: 'COUNT_NOTHING_COUNTED',
          message: 'Count at least one item before submitting.',
        });
      }
      await tx.stockCount.updateMany({
        where: { id, restaurantId, status: 'counting' },
        data: {
          status: 'submitted',
          submittedById: actor.userId,
          submittedBy: actor.name,
          submittedAt: new Date(),
        },
      });
      await tx.auditLog.create({
        data: {
          restaurantId,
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
    return { count: await this.get(restaurantId, id, actor) };
  }

  /** counting/submitted → cancelled (MANAGER+). Nothing is posted. */
  async cancel(
    restaurantId: string,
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
      await CountService.lockCount(tx, restaurantId, id);
      const res = await tx.stockCount.updateMany({
        where: {
          id,
          restaurantId,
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
          where: { id, restaurantId },
          select: { status: true },
        });
        if (c?.status === 'cancelled') return;
        throw CountService.statusChanged(c?.status ?? 'unknown');
      }
      await tx.auditLog.create({
        data: {
          restaurantId,
          userId: actor.userId,
          action: 'inventory.count_cancelled',
          resource: 'stock_count',
          resourceId: id,
          ipAddress: actor.context?.ipAddress,
          userAgent: actor.context?.userAgent,
        },
      });
    });
    return { count: await this.get(restaurantId, id, actor) };
  }

  /**
   * Post a count (MANAGER+, D13): within-band lines post as absorbed,
   * out-of-band lines need a reason; stock moves by each line's variance
   * (counted − expected at its countedAt, D20), so sales since the count
   * still apply. Uncounted lines are left out (never zero).
   */
  async post(
    restaurantId: string,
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
    const flags = await loadInventoryFlags(this.prisma, restaurantId);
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
          await CountService.lockCount(tx, restaurantId, id);
          const count = await tx.stockCount.findFirst({
            where: { id, restaurantId },
          });
          if (!count) throw new NotFoundException('Stock count not found');
          if (count.status === 'posted' && count.postKey === dto.idempotencyKey)
            return { replay: true as const };
          if (count.status !== 'counting' && count.status !== 'submitted') {
            throw CountService.statusChanged(count.status);
          }

          const allLines = await tx.stockCountLine.findMany({
            where: { restaurantId, countId: id, countedBase: { not: null } },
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
            WHERE "restaurant_id" = ${restaurantId}
              AND "id" IN (${Prisma.join(itemIds)})
            ORDER BY "id" FOR UPDATE`;
          const lines = await tx.stockCountLine.findMany({
            where: { restaurantId, countId: id, countedBase: { not: null } },
            include: LINE_INCLUDE,
          });
          const evaluated = await CountService.evaluate(
            tx,
            restaurantId,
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
              restaurantId,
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

          const posted = await postMovements(
            tx,
            restaurantId,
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
              where: { id: e.line.id, restaurantId },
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
                restaurantId,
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
              restaurantId,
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

          await tx.auditLog.create({
            data: {
              restaurantId,
              userId: actor.userId,
              action: 'inventory.count_posted',
              resource: 'stock_count',
              resourceId: id,
              details: {
                number: count.number,
                lines: evaluated.length,
                outside: outside.length,
                varianceValue: total.toFixed(2),
                ownerNotified: notify,
              } as object,
              ipAddress: actor.context?.ipAddress,
              userAgent: actor.context?.userAgent,
            },
          });

          const changes = flags.enabled
            ? await this.availability.recompute(
                tx,
                restaurantId,
                { inventoryItemIds: itemIds },
                flags.settings.lowPortionThreshold,
              )
            : [];
          return {
            replay: false as const,
            changes,
            alert: notify
              ? new CountVarianceAlertEvent(
                  restaurantId,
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
          where: { id, restaurantId },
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
        emitCatalogStockState(this.eventEmitter, restaurantId, outcome.changes);
      }
      if (outcome.alert) {
        this.eventEmitter.emit(COUNT_VARIANCE_ALERT_EVENT, outcome.alert);
      }
    }
    return {
      count: await this.get(restaurantId, id, actor),
      ...(outcome.replay && { idempotentReplay: true }),
    };
  }
}
