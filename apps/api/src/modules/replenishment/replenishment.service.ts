import {
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
  ConflictException,
} from '@nestjs/common';
import { createHash } from 'crypto';
import { Prisma } from '@prisma/client';
import {
  PURCHASE_ORDER_STATUSES as PO_STATUSES,
  REPLENISH_DEMAND_KINDS,
  REPLENISH_HQ_LINES_MAX,
  REPLENISH_RULES_READ_MAX,
  REPLENISH_VELOCITY_DEFAULT,
  REPLENISH_VELOCITY_WINDOWS,
  REPLENISH_LEAD_TIME_DEFAULT,
  REPLENISH_COVER_DEFAULT,
  isReplenishMode,
  type ReplenishMode,
  type ReplenishProblem,
  type ReplenishSource,
  type BaseUnit,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma';
import {
  placeAtDestination,
  stockLinkOf,
  TransferService,
  type InventoryActor,
} from 'src/modules/inventory';
import { PurchaseOrderService } from 'src/modules/purchase-order';
import { TenantContext } from 'src/lib/tenant';
import { hqScope } from 'src/lib/franchise';
import {
  businessFeatureGranted,
  loadGuestFeatureState,
  outletCoverage,
} from 'src/lib/billing';
import { dbFanoutLimit, limitConcurrency } from 'src/lib/db';
import {
  dec,
  roundQty,
  stockStatusOf,
  unitFactor,
  ZERO,
  type Decimal,
} from 'src/lib/inventory';
import {
  addDaysInTz,
  formatDateOnlyInTz,
  isValidTimeZone,
  startOfDayInTz,
} from 'src/lib/common/utils/date.util';
import {
  dailyDemand,
  inboundTransferQtyBase,
  openPoQtyBase,
  ruleLevels,
  stockPosition,
  suggestedBaseQty,
  toDisplayQtyUp,
} from './replenishment-math';
import type {
  CreateReplenishmentDraftsDto,
  HqReplenishmentDto,
  HqStockHealthDto,
  HqStockHealthLineDto,
  ReplenishmentDraftsResponseDto,
  ReplenishmentPartyDto,
  ReplenishmentRuleDto,
  ReplenishmentSuggestionDto,
  ReplenishmentSuggestionsDto,
  UpsertReplenishmentRulesDto,
} from './dto/replenishment.dto';

const RULE_INCLUDE = {
  inventoryItem: {
    select: {
      id: true,
      name: true,
      sku: true,
      isActive: true,
      trackStock: true,
      stockBase: true,
      displayUnit: true,
      baseUnit: true,
      units: { select: { name: true, factorBase: true } },
    },
  },
  supplier: { select: { id: true, name: true, status: true } },
} satisfies Prisma.AutoReorderRuleInclude;
type RuleRow = Prisma.AutoReorderRuleGetPayload<{
  include: typeof RULE_INCLUDE;
}>;

/** PO statuses whose open lines count as on order (RX-03: approval is open too). */
const OPEN_PO_STATUSES = [
  PO_STATUSES.DRAFT,
  PO_STATUSES.PENDING_APPROVAL,
  PO_STATUSES.SENT,
  PO_STATUSES.PARTIALLY_RECEIVED,
];
const INBOUND_TRANSFER_STATUSES = [
  'requested',
  'approved',
  'in_transit',
  'partially_received',
];
const COMMITTED_TRANSFER_STATUSES = ['requested', 'approved'];

const fixed3 = (v: Decimal) => roundQty(v).toFixed(3);

/** Where a warehouse-sourced item comes from at the warehouse. */
interface WarehouseSide {
  /** The warehouse's own stock item for it. */
  itemId: string;
  onHandBase: Decimal;
  /** Request by catalog variant when both outlets link it; else by item id. */
  catalogItemId: string | null;
  variantId: string | null;
}

/** This outlet's catalog link for a stock item (CAT-9 recipe). */
interface StockLink {
  catalogItemId: string;
  variantId: string | null;
}

/**
 * HQ reads (RX-34): the outlets the caller may see (covered, in its
 * hqScope) and the outlet's franchise join, before which nothing counts.
 */
interface HqReadScope {
  outlets: ReadonlySet<string>;
  since: Date;
}

/** Base units per display unit, or null when it can't be converted (or is ≤ 0). */
function factorOf(item: {
  displayUnit: string;
  baseUnit: string;
  units: Array<{ name: string; factorBase: Prisma.Decimal }>;
}): Decimal | null {
  const f = unitFactor(item.displayUnit, item.baseUnit as BaseUnit, item.units);
  return f && f.gt(ZERO) ? f : null;
}

/** A short, stable suffix for a derived idempotency key (keys stay ≤ 100 chars). */
function keyPart(id: string): string {
  return createHash('sha256').update(id).digest('hex').slice(0, 16);
}

interface Outlet {
  id: string;
  timeZone: string;
}

/**
 * RX-47 replenishment (retail-erp-plan §6 M2 lane S; rules in
 * `@ocopus/domain` `replenishment.ts`).
 *
 * Reads (`suggestions`, `rules`, `sources`) are this outlet's rows, plus,
 * for warehouse-sourced rules, the warehouse's on hand of the same product:
 * a cross-tenant read of only the warehouses the server picks (the transfer
 * partner rule, `TransferService.partnersOf`, kind `warehouse`, on
 * HQ coverage, Growth+ or Enterprise, or in grace), quantities only.
 *
 * `createDrafts` turns confirmed lines into documents through the owning
 * services, never directly: a transfer request per warehouse
 * (`TransferService.create`, the destination asks, the warehouse approves)
 * and a draft PO per supplier (`PurchaseOrderService.create`, status
 * `draft`; prices at the item's cost there). Every document is keyed from
 * the caller's idempotency key, so a retry returns the same drafts. Nothing
 * is sent or approved here.
 *
 * HQ (`hqSuggestions`) runs the same read per outlet of the caller's
 * `hqScope`, covered outlets only, each inside its own tenant scope.
 */
@Injectable()
export class ReplenishmentService {
  private readonly logger = new Logger(ReplenishmentService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly transfers: TransferService,
    private readonly purchaseOrders: PurchaseOrderService,
  ) {}

  // ── Outlet facts ──────────────────────────────────────────────────

  private async outlet(businessId: string): Promise<Outlet> {
    const b = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { id: true, timezone: true },
    });
    if (!b) throw new NotFoundException('Business not found');
    return {
      id: b.id,
      timeZone: b.timezone && isValidTimeZone(b.timezone) ? b.timezone : 'UTC',
    };
  }

  private async transfersEnabled(businessId: string): Promise<boolean> {
    return businessFeatureGranted(
      await loadGuestFeatureState(null, this.prisma, businessId),
      'stock-transfers',
    );
  }

  private async automationEnabled(businessId: string): Promise<boolean> {
    return businessFeatureGranted(
      await loadGuestFeatureState(null, this.prisma, businessId),
      'inventory-automation',
    );
  }

  /** The warehouses this outlet takes stock from by challan (server-picked). */
  async warehousesOf(businessId: string): Promise<ReplenishmentPartyDto[]> {
    if (!(await this.transfersEnabled(businessId))) return [];
    const { partners } = await this.transfers.partnersOf(businessId);
    return partners
      .filter((p) => p.kind === 'warehouse')
      .map((p) => ({ id: p.id, name: p.name }));
  }

  async sources(businessId: string) {
    const transfersEnabled = await this.transfersEnabled(businessId);
    return {
      transfersEnabled,
      warehouses: transfersEnabled ? await this.warehousesOf(businessId) : [],
    };
  }

  // ── Rules ─────────────────────────────────────────────────────────

  private static ruleView(
    r: RuleRow,
    warehouses: ReadonlyMap<string, string>,
  ): ReplenishmentRuleDto {
    const mode: ReplenishMode = isReplenishMode(r.mode) ? r.mode : 'fixed';
    return {
      id: r.id,
      inventoryItemId: r.inventoryItemId,
      itemName: r.inventoryItem.name,
      sku: r.inventoryItem.sku,
      itemActive: r.inventoryItem.isActive,
      displayUnit: r.inventoryItem.displayUnit,
      mode,
      reorderPoint: dec(r.reorderPoint).toFixed(3),
      reorderQuantity: dec(r.reorderQuantity).toFixed(3),
      maxLevel: r.maxLevel == null ? null : dec(r.maxLevel).toFixed(3),
      source: r.source === 'warehouse' ? 'warehouse' : 'supplier',
      supplier:
        r.source !== 'warehouse' && r.supplier
          ? { id: r.supplier.id, name: r.supplier.name }
          : null,
      warehouse:
        r.source === 'warehouse' && r.sourceBusinessId
          ? {
              id: r.sourceBusinessId,
              name: warehouses.get(r.sourceBusinessId) ?? '',
            }
          : null,
      velocityDays: mode === 'velocity' ? r.velocityDays : null,
      leadTimeDays: mode === 'velocity' ? r.leadTimeDays : null,
      coverDays: mode === 'velocity' ? r.coverDays : null,
      enabled: r.enabled,
    };
  }

  /** Names of the warehouses rules point at (only those still partners). */
  private async warehouseNames(
    businessId: string,
    rules: readonly { source: string; sourceBusinessId: string | null }[],
  ): Promise<Map<string, string>> {
    if (!rules.some((r) => r.source === 'warehouse')) return new Map();
    const list = await this.warehousesOf(businessId);
    return new Map(list.map((w) => [w.id, w.name]));
  }

  async listRules(businessId: string): Promise<ReplenishmentRuleDto[]> {
    const rules = await this.prisma.autoReorderRule.findMany({
      where: { businessId },
      include: RULE_INCLUDE,
      orderBy: [{ inventoryItem: { name: 'asc' } }, { id: 'asc' }],
      take: REPLENISH_RULES_READ_MAX,
    });
    const names = await this.warehouseNames(businessId, rules);
    return rules.map((r) => ReplenishmentService.ruleView(r, names));
  }

  /**
   * Set the same rule on each named stock item of this outlet (upsert per
   * item, one transaction, one audit row). The warehouse must be one the
   * server lists for this outlet; the supplier must be usable here.
   */
  async upsertRules(
    businessId: string,
    dto: UpsertReplenishmentRulesDto,
    actor: InventoryActor,
  ): Promise<ReplenishmentRuleDto[]> {
    const ids = [...new Set(dto.inventoryItemIds)];
    const invalid = (field: string, message: string) =>
      new UnprocessableEntityException({
        code: 'REPLENISH_RULE_INVALID',
        message,
        details: { field },
      });

    const point = roundQty(dec(dto.reorderPoint));
    const qty = roundQty(dec(dto.reorderQuantity));
    const max =
      dto.mode === 'fixed' && dto.maxLevel != null
        ? roundQty(dec(dto.maxLevel))
        : null;
    if (max && max.lt(point)) {
      throw invalid(
        'maxLevel',
        'The max level can’t be below the reorder point.',
      );
    }
    if (dto.mode === 'fixed' && !max && qty.lte(ZERO)) {
      throw invalid(
        'reorderQuantity',
        'Enter how much to order, or a max level to order up to.',
      );
    }
    const velocity =
      dto.mode === 'velocity'
        ? {
            velocityDays: dto.velocityDays ?? REPLENISH_VELOCITY_DEFAULT,
            leadTimeDays: dto.leadTimeDays ?? REPLENISH_LEAD_TIME_DEFAULT,
            coverDays: dto.coverDays ?? REPLENISH_COVER_DEFAULT,
          }
        : { velocityDays: null, leadTimeDays: null, coverDays: null };

    let supplierId: string | null = null;
    let sourceBusinessId: string | null = null;
    if (dto.source === 'warehouse') {
      const wanted = dto.sourceBusinessId ?? '';
      const warehouses = await this.warehousesOf(businessId);
      if (!wanted || !warehouses.some((w) => w.id === wanted)) {
        throw new ConflictException({
          code: 'REPLENISH_WAREHOUSE_UNAVAILABLE',
          message:
            'This outlet can’t take stock from that warehouse. Pick another source.',
        });
      }
      sourceBusinessId = wanted;
    } else if (dto.supplierId) {
      const supplier = await this.prisma.supplier.findFirst({
        where: { id: dto.supplierId, businessId, status: 'active' },
        select: { id: true },
      });
      if (!supplier) {
        throw invalid('supplierId', 'Pick an active supplier of this outlet.');
      }
      supplierId = supplier.id;
    }

    const items = await this.prisma.inventoryItem.findMany({
      where: { id: { in: ids }, businessId },
      select: { id: true, trackStock: true, isActive: true },
    });
    if (items.length !== ids.length) {
      throw new NotFoundException('Inventory item not found');
    }
    if (items.some((i) => !i.trackStock || !i.isActive)) {
      throw invalid(
        'inventoryItemIds',
        'Reorder rules need active items that track stock.',
      );
    }

    const data = {
      mode: dto.mode,
      reorderPoint: point.toFixed(3),
      reorderQuantity: qty.toFixed(3),
      maxLevel: max ? max.toFixed(3) : null,
      source: dto.source,
      supplierId,
      sourceBusinessId,
      ...velocity,
      enabled: dto.enabled ?? true,
    };
    await this.prisma.$transaction(async (tx) => {
      for (const id of ids) {
        await tx.autoReorderRule.upsert({
          where: {
            businessId_inventoryItemId: { businessId, inventoryItemId: id },
          },
          create: { businessId, inventoryItemId: id, ...data },
          update: data,
          select: { id: true },
        });
      }
      await tx.auditLog.create({
        data: {
          businessId,
          userId: actor.userId,
          action: 'UPDATE',
          resource: 'auto_reorder_rule',
          details: {
            inventoryItemIds: ids,
            mode: data.mode,
            reorderPoint: data.reorderPoint,
            reorderQuantity: data.reorderQuantity,
            maxLevel: data.maxLevel,
            source: data.source,
            supplierId,
            sourceBusinessId,
            velocityDays: data.velocityDays,
            leadTimeDays: data.leadTimeDays,
            coverDays: data.coverDays,
            enabled: data.enabled,
          } as object,
          ipAddress: actor.context?.ipAddress,
          userAgent: actor.context?.userAgent,
        },
      });
    });
    const rules = await this.prisma.autoReorderRule.findMany({
      where: { businessId, inventoryItemId: { in: ids } },
      include: RULE_INCLUDE,
      orderBy: [{ inventoryItem: { name: 'asc' } }, { id: 'asc' }],
    });
    const names = await this.warehouseNames(businessId, rules);
    return rules.map((r) => ReplenishmentService.ruleView(r, names));
  }

  async deleteRule(
    businessId: string,
    inventoryItemId: string,
    actor: InventoryActor,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const gone = await tx.autoReorderRule.deleteMany({
        where: { businessId, inventoryItemId },
      });
      if (!gone.count) throw new NotFoundException('Reorder rule not found');
      await tx.auditLog.create({
        data: {
          businessId,
          userId: actor.userId,
          action: 'DELETE',
          resource: 'auto_reorder_rule',
          details: { inventoryItemId } as object,
          ipAddress: actor.context?.ipAddress,
          userAgent: actor.context?.userAgent,
        },
      });
    });
  }

  // ── Suggestions ───────────────────────────────────────────────────

  async suggestions(
    businessId: string,
    opts: { all?: boolean; now?: Date } = {},
  ): Promise<ReplenishmentSuggestionsDto> {
    const now = opts.now ?? new Date();
    const outlet = await this.outlet(businessId);
    return this.compute(outlet, now, opts.all === true);
  }

  /**
   * One outlet's suggestions. Every read is scoped to `outlet.id` except the
   * warehouse on-hand read (`warehouseSides`), which is cross-tenant over the
   * server-picked warehouses only.
   */
  private async compute(
    outlet: Outlet,
    now: Date,
    all: boolean,
    hq?: HqReadScope,
  ): Promise<ReplenishmentSuggestionsDto> {
    const businessId = outlet.id;
    const end = startOfDayInTz(now, outlet.timeZone);
    const rows = await this.prisma.autoReorderRule.findMany({
      where: {
        businessId,
        enabled: true,
        inventoryItem: { businessId, isActive: true, trackStock: true },
      },
      include: RULE_INCLUDE,
      orderBy: [{ inventoryItem: { name: 'asc' } }, { id: 'asc' }],
      take: REPLENISH_RULES_READ_MAX + 1,
    });
    const truncated = rows.length > REPLENISH_RULES_READ_MAX;
    const rules = rows
      .slice(0, REPLENISH_RULES_READ_MAX)
      .filter((r) => r.inventoryItem && r.inventoryItem.id);
    const transfersEnabled = await this.transfersEnabled(businessId);
    const base = {
      asOf: now.toISOString(),
      timeZone: outlet.timeZone,
      demandThrough: formatDateOnlyInTz(
        addDaysInTz(end, -1, outlet.timeZone),
        outlet.timeZone,
      ),
      ruleCount: rules.length,
      truncated,
      transfersEnabled,
    };
    if (!rules.length) return { ...base, lines: [] };

    const ids = rules.map((r) => r.inventoryItemId);
    const links = await this.ownLinks(businessId, ids);
    const [demand, onOrder, committed, inbound] = await Promise.all([
      this.demandByWindow(businessId, ids, end, outlet.timeZone, hq?.since),
      this.onOrderBase(businessId, ids),
      this.committedBase(businessId, ids),
      this.inboundBase(businessId, rules, links, hq?.since),
    ]);
    const needsWarehouse = rules.some((r) => r.source === 'warehouse');
    // HQ reads only the warehouses in the caller's own scope (hqScope,
    // covered): a partner the caller may not see is reported unavailable.
    const warehouses = (
      needsWarehouse && transfersEnabled
        ? await this.warehousesOf(businessId)
        : []
    ).filter((w) => !hq || hq.outlets.has(w.id));
    const sides = needsWarehouse
      ? await this.warehouseSides(
          links,
          rules.filter(
            (r) =>
              r.source === 'warehouse' &&
              r.sourceBusinessId &&
              warehouses.some((w) => w.id === r.sourceBusinessId),
          ),
        )
      : new Map<string, WarehouseSide | null>();
    const warehouseName = new Map(warehouses.map((w) => [w.id, w.name]));

    const lines: ReplenishmentSuggestionDto[] = [];
    for (const r of rules) {
      const line = this.suggestionLine(r, {
        demand: demand.sums.get(r.inventoryItemId),
        windowDays: demand.days,
        onOrder: onOrder.get(r.inventoryItemId) ?? ZERO,
        committed: committed.get(r.inventoryItemId) ?? ZERO,
        inbound: inbound.get(r.inventoryItemId) ?? ZERO,
        warehouseName,
        side: sides.get(r.inventoryItemId),
      });
      if (all || dec(line.suggestedQty).gt(ZERO)) lines.push(line);
    }
    return { ...base, lines };
  }

  private suggestionLine(
    r: RuleRow,
    f: {
      demand: Map<number, Decimal> | undefined;
      /** Complete days each window covers (fewer when clipped at an HQ join). */
      windowDays: ReadonlyMap<number, number>;
      onOrder: Decimal;
      committed: Decimal;
      inbound: Decimal;
      warehouseName: ReadonlyMap<string, string>;
      side: WarehouseSide | null | undefined;
    },
  ): ReplenishmentSuggestionDto {
    const item = r.inventoryItem;
    const mode: ReplenishMode = isReplenishMode(r.mode) ? r.mode : 'fixed';
    const window =
      mode === 'velocity' && r.velocityDays
        ? r.velocityDays
        : REPLENISH_VELOCITY_DEFAULT;
    const factor = factorOf(item);
    const source: ReplenishSource =
      r.source === 'warehouse' ? 'warehouse' : 'supplier';
    const onHand = dec(item.stockBase);
    const daily = dailyDemand(
      f.demand?.get(window) ?? ZERO,
      f.windowDays.get(window) ?? window,
    );
    const position = stockPosition({
      onHand,
      onOrder: f.onOrder,
      inbound: f.inbound,
      committed: f.committed,
    });
    const show = (v: Decimal) => (factor ? fixed3(v.div(factor)) : fixed3(v));
    const shared = {
      inventoryItemId: r.inventoryItemId,
      name: item.name,
      sku: item.sku,
      displayUnit: item.displayUnit,
      mode,
      onHand: show(onHand),
      onOrder: show(f.onOrder),
      inbound: show(f.inbound),
      committed: show(f.committed),
      position: show(position),
      dailyDemand: show(daily),
      velocityDays: window,
      source,
      supplier:
        source === 'supplier' && r.supplier && r.supplier.status === 'active'
          ? { id: r.supplier.id, name: r.supplier.name }
          : null,
    };
    let problem: ReplenishProblem | null = null;
    let warehouse: ReplenishmentSuggestionDto['warehouse'] = null;
    if (source === 'warehouse') {
      const id = r.sourceBusinessId ?? '';
      const name = f.warehouseName.get(id);
      if (!name) problem = 'warehouse_unavailable';
      else if (!f.side) problem = 'warehouse_not_stocked';
      warehouse = {
        id,
        name: name ?? '',
        onHand: f.side ? show(f.side.onHandBase) : null,
      };
    } else if (!shared.supplier) {
      problem = 'no_supplier';
    }
    if (!factor) {
      return {
        ...shared,
        min: '0.000',
        max: null,
        suggestedQty: '0.000',
        warehouse,
        problem: 'unknown_unit',
      };
    }
    const levels = ruleLevels({
      mode,
      reorderPointBase: dec(r.reorderPoint).mul(factor),
      maxLevelBase: r.maxLevel == null ? null : dec(r.maxLevel).mul(factor),
      dailyDemandBase: daily,
      leadTimeDays: r.leadTimeDays ?? REPLENISH_LEAD_TIME_DEFAULT,
      coverDays: r.coverDays ?? REPLENISH_COVER_DEFAULT,
    });
    const qtyBase = suggestedBaseQty(
      position,
      levels,
      dec(r.reorderQuantity).mul(factor),
    );
    return {
      ...shared,
      min: show(levels.min),
      max: levels.max ? show(levels.max) : null,
      suggestedQty: toDisplayQtyUp(
        qtyBase,
        factor,
        item.baseUnit === 'pc',
      ).toFixed(3),
      warehouse,
      problem,
    };
  }

  /**
   * Net demand per item for each window in `REPLENISH_VELOCITY_WINDOWS`
   * (base units): sales and transfers out less reversals and returns to
   * stock, over complete local days ending at `end` (today's midnight).
   * `since` (HQ: the outlet's franchise join) clips every window to the
   * first complete day after it; `days` is what each window then covers.
   */
  private async demandByWindow(
    businessId: string,
    ids: readonly string[],
    end: Date,
    timeZone: string,
    since?: Date,
  ): Promise<{
    sums: Map<string, Map<number, Decimal>>;
    days: Map<number, number>;
  }> {
    const starts = demandWindows(end, timeZone, since);
    const days = new Map(starts.map((x) => [x.days, x.covered]));
    const sums = new Map<string, Map<number, Decimal>>();
    if (starts.every((x) => x.covered === 0)) return { sums, days };
    const earliest = starts.reduce(
      (acc, x) => (x.from < acc ? x.from : acc),
      starts[0].from,
    );
    const cols = starts.map(
      (x) =>
        Prisma.sql`coalesce(-sum("qty_base") FILTER (WHERE "performed_at" >= ${x.from}), 0)::text`,
    );
    const rows = await this.prisma.$queryRaw<
      Array<{ id: string; d: string[] }>
    >`
      SELECT "inventory_item_id" AS id, ARRAY[${Prisma.join(cols)}] AS d
      FROM "stock_transactions"
      WHERE "business_id" = ${businessId}
        AND "kind" IN (${Prisma.join([...REPLENISH_DEMAND_KINDS])})
        AND "performed_at" >= ${earliest}
        AND "performed_at" < ${end}
        AND "inventory_item_id" IN (${Prisma.join([...ids])})
      GROUP BY "inventory_item_id"`;
    for (const row of rows) {
      sums.set(
        row.id,
        new Map(
          starts.map((x, i) => [x.days, x.covered ? dec(row.d[i] ?? 0) : ZERO]),
        ),
      );
    }
    return { sums, days };
  }

  /** Open PO quantity per item (base units). */
  private async onOrderBase(
    businessId: string,
    ids: readonly string[],
  ): Promise<Map<string, Decimal>> {
    const lines = await this.prisma.purchaseOrderItem.findMany({
      where: {
        businessId,
        inventoryItemId: { in: [...ids] },
        closedAt: null,
        purchaseOrder: { businessId, status: { in: OPEN_PO_STATUSES } },
      },
      select: { inventoryItemId: true, qtyBase: true, receivedBase: true },
    });
    const out = new Map<string, Decimal>();
    for (const l of lines) {
      out.set(
        l.inventoryItemId,
        (out.get(l.inventoryItemId) ?? ZERO).add(
          openPoQtyBase(dec(l.qtyBase), dec(l.receivedBase)),
        ),
      );
    }
    return out;
  }

  /** Stock promised to other branches: requested / approved transfers out. */
  private async committedBase(
    businessId: string,
    ids: readonly string[],
  ): Promise<Map<string, Decimal>> {
    const rows = await this.prisma.stockTransferLine.groupBy({
      by: ['fromItemId'],
      where: {
        businessId,
        fromItemId: { in: [...ids] },
        transfer: { businessId, status: { in: COMMITTED_TRANSFER_STATUSES } },
      },
      _sum: { qtyRequestedBase: true },
    });
    return new Map(
      rows.map((r) => [r.fromItemId, dec(r._sum.qtyRequestedBase ?? 0)]),
    );
  }

  /**
   * What open transfers into this outlet still bring, per rule item: each
   * line placed here as a receive would place it (an earlier receive's item,
   * the variant's stock link here, else the same SKU). Only lines that can
   * land on a rule item are read (by item, SKU or catalog link), so no open
   * transfer is dropped by a cap. `since` (HQ) skips transfers from before
   * the outlet joined the franchise.
   */
  private async inboundBase(
    businessId: string,
    rules: readonly RuleRow[],
    links: ReadonlyMap<string, StockLink>,
    since?: Date,
  ): Promise<Map<string, Decimal>> {
    const ruleIds = rules.map((r) => r.inventoryItemId);
    const skus = [
      ...new Set(rules.map((r) => r.inventoryItem.sku.trim()).filter(Boolean)),
    ];
    const linkedCatalog = [
      ...new Set([...links.values()].map((l) => l.catalogItemId)),
    ];
    const lineRows = await this.prisma.stockTransferLine.findMany({
      where: {
        transfer: {
          toBusinessId: businessId,
          status: { in: INBOUND_TRANSFER_STATUSES },
          ...(since ? { createdAt: { gte: since } } : {}),
        },
        OR: [
          { toItemId: { in: ruleIds } },
          ...skus.map((sku) => ({
            sku: { equals: sku, mode: 'insensitive' as const },
          })),
          ...(linkedCatalog.length
            ? [{ catalogItemId: { in: linkedCatalog } }]
            : []),
        ],
      },
      select: {
        id: true,
        sku: true,
        name: true,
        catalogItemId: true,
        variantId: true,
        toItemId: true,
        qtyRequestedBase: true,
        qtySentBase: true,
        qtyReceivedBase: true,
        qtyDamagedBase: true,
        transfer: { select: { status: true } },
      },
    });
    const out = new Map<string, Decimal>();
    const lines = lineRows.map((l) => ({ ...l, status: l.transfer.status }));
    if (!lines.length) return out;
    const catalogIds = [
      ...new Set(
        lines.flatMap((l) => (l.catalogItemId ? [l.catalogItemId] : [])),
      ),
    ];
    const recipes = catalogIds.length
      ? await this.prisma.recipe.findMany({
          where: {
            businessId,
            menuItemId: { in: catalogIds },
            ownerType: { in: ['catalog_option', 'catalog_item'] },
          },
          select: {
            ownerType: true,
            menuItemId: true,
            optionId: true,
            lines: { select: { inventoryItemId: true } },
          },
        })
      : [];
    const items = rules.map((r) => ({
      id: r.inventoryItem.id,
      sku: r.inventoryItem.sku,
      baseUnit: r.inventoryItem.baseUnit,
      isActive: r.inventoryItem.isActive,
      trackStock: r.inventoryItem.trackStock,
    }));
    const placed = placeAtDestination(
      lines.map((l) => ({
        lineId: l.id,
        sku: l.sku,
        name: l.name,
        catalogItemId: l.catalogItemId,
        variantId: l.variantId,
        toItemId: l.toItemId,
      })),
      recipes,
      items,
    );
    const ruleItems = new Set(items.map((i) => i.id));
    for (const l of lines) {
      const id = placed.get(l.id);
      if (!id || !ruleItems.has(id)) continue;
      out.set(
        id,
        (out.get(id) ?? ZERO).add(
          inboundTransferQtyBase({
            status: l.status,
            qtyRequestedBase: dec(l.qtyRequestedBase),
            qtySentBase: l.qtySentBase == null ? null : dec(l.qtySentBase),
            qtyReceivedBase: dec(l.qtyReceivedBase),
            qtyDamagedBase: dec(l.qtyDamagedBase),
          }),
        ),
      );
    }
    return out;
  }

  /**
   * This outlet's catalog link for each of its stock items (the CAT-9
   * recipe that maps a product or variant to exactly that one item).
   */
  private async ownLinks(
    businessId: string,
    itemIds: readonly string[],
  ): Promise<Map<string, StockLink>> {
    const out = new Map<string, StockLink>();
    if (!itemIds.length) return out;
    const recipes = await this.prisma.recipe.findMany({
      where: {
        businessId,
        ownerType: { in: ['catalog_option', 'catalog_item'] },
        lines: { some: { inventoryItemId: { in: [...itemIds] } } },
      },
      select: {
        ownerType: true,
        menuItemId: true,
        optionId: true,
        lines: { select: { inventoryItemId: true } },
      },
    });
    for (const r of recipes) {
      const id = stockLinkOf(r);
      if (!id || !r.menuItemId || out.has(id)) continue;
      out.set(id, {
        catalogItemId: r.menuItemId,
        variantId: r.ownerType === 'catalog_option' ? r.optionId : null,
      });
    }
    return out;
  }

  /**
   * For warehouse-sourced rules: the warehouse's stock item for the same
   * product (its own link to our catalog variant, else the same SKU, same
   * base unit) and its on hand. `rules` name only warehouses the server
   * listed for this outlet; those not on coverage (or grace) are read as
   * not stocked. Quantities only.
   */
  private async warehouseSides(
    linkOf: ReadonlyMap<string, StockLink>,
    rules: readonly RuleRow[],
  ): Promise<Map<string, WarehouseSide | null>> {
    const out = new Map<string, WarehouseSide | null>();
    if (!rules.length) return out;
    const whIds = [
      ...new Set(rules.map((r) => r.sourceBusinessId ?? '')),
    ].filter(Boolean);
    const coverage = await TenantContext.runCrossTenant(() =>
      outletCoverage(this.prisma, whIds),
    );
    const readable = new Set(
      whIds.filter((id) => {
        const s = coverage.get(id)?.state;
        return s === 'covered' || s === 'grace';
      }),
    );
    for (const whId of readable) {
      const mine = rules.filter((r) => r.sourceBusinessId === whId);
      const catalogIds = [
        ...new Set(
          mine.flatMap((r) => {
            const l = linkOf.get(r.inventoryItemId);
            return l ? [l.catalogItemId] : [];
          }),
        ),
      ];
      const skus = [
        ...new Set(mine.map((r) => r.inventoryItem.sku.trim()).filter(Boolean)),
      ];
      const { recipes, items } = await TenantContext.runCrossTenant(
        async () => {
          const recipes = catalogIds.length
            ? await this.prisma.recipe.findMany({
                where: {
                  businessId: whId,
                  menuItemId: { in: catalogIds },
                  ownerType: { in: ['catalog_option', 'catalog_item'] },
                },
                select: {
                  ownerType: true,
                  menuItemId: true,
                  optionId: true,
                  lines: { select: { inventoryItemId: true } },
                },
              })
            : [];
          const linked = [
            ...new Set(
              recipes.flatMap((r) => r.lines.map((l) => l.inventoryItemId)),
            ),
          ];
          const or: Prisma.InventoryItemWhereInput[] = [
            ...(linked.length ? [{ id: { in: linked } }] : []),
            ...skus.map((sku) => ({
              sku: { equals: sku, mode: 'insensitive' as const },
            })),
          ];
          const items = or.length
            ? await this.prisma.inventoryItem.findMany({
                where: { businessId: whId, OR: or },
                select: {
                  id: true,
                  sku: true,
                  baseUnit: true,
                  isActive: true,
                  trackStock: true,
                  stockBase: true,
                },
                orderBy: { id: 'asc' },
                take: (linked.length + skus.length) * 2 + 10,
              })
            : [];
          return { recipes, items };
        },
      );
      const placed = placeAtDestination(
        mine.map((r) => {
          const l = linkOf.get(r.inventoryItemId);
          return {
            lineId: r.inventoryItemId,
            sku: r.inventoryItem.sku,
            name: r.inventoryItem.name,
            catalogItemId: l?.catalogItemId ?? null,
            variantId: l?.variantId ?? null,
            toItemId: null,
          };
        }),
        recipes,
        items,
      );
      for (const r of mine) {
        const whItem = items.find(
          (i) => i.id === placed.get(r.inventoryItemId),
        );
        if (
          !whItem ||
          !whItem.isActive ||
          !whItem.trackStock ||
          whItem.baseUnit !== r.inventoryItem.baseUnit
        ) {
          out.set(r.inventoryItemId, null);
          continue;
        }
        const l = linkOf.get(r.inventoryItemId);
        // Ask by catalog variant only when the warehouse links that variant
        // to this very item (the transfer resolves it the same way).
        const byCatalog =
          !!l &&
          recipes.some(
            (rc) =>
              stockLinkOf(rc) === whItem.id &&
              rc.menuItemId === l.catalogItemId &&
              (l.variantId
                ? rc.ownerType === 'catalog_option' &&
                  rc.optionId === l.variantId
                : rc.ownerType === 'catalog_item'),
          );
        out.set(r.inventoryItemId, {
          itemId: whItem.id,
          onHandBase: dec(whItem.stockBase),
          catalogItemId: byCatalog ? l.catalogItemId : null,
          variantId: byCatalog ? l.variantId : null,
        });
      }
    }
    for (const r of rules) {
      if (!out.has(r.inventoryItemId)) out.set(r.inventoryItemId, null);
    }
    return out;
  }

  // ── Drafts ────────────────────────────────────────────────────────

  /**
   * Confirmed lines → a transfer request per warehouse and a draft PO per
   * supplier (or one without a supplier). Quantities are the manager's (in
   * the display unit); prices are never taken from the client (the PO
   * prices at cost, the transfer at the warehouse's average on dispatch).
   * A group that fails is reported in `failed`; the others still go. Each
   * document's key is derived from `idempotencyKey`, so a retry of the same
   * body replays every draft already made and makes the rest.
   */
  async createDrafts(
    businessId: string,
    dto: CreateReplenishmentDraftsDto,
    actor: InventoryActor,
  ): Promise<ReplenishmentDraftsResponseDto> {
    const seen = new Set<string>();
    dto.lines.forEach((l, index) => {
      const qty = roundQty(dec(l.qty));
      if (seen.has(l.inventoryItemId) || qty.lte(ZERO)) {
        throw new UnprocessableEntityException({
          code: 'REPLENISH_LINE_INVALID',
          message: 'Each item needs a quantity above zero, once.',
          details: {
            index,
            reason: seen.has(l.inventoryItemId) ? 'duplicate' : 'qty',
          },
        });
      }
      seen.add(l.inventoryItemId);
    });
    const rules = await this.prisma.autoReorderRule.findMany({
      where: {
        businessId,
        inventoryItemId: { in: [...seen] },
        inventoryItem: { businessId },
      },
      include: RULE_INCLUDE,
    });
    // A paused rule drafts nothing, as it suggests nothing.
    const byItem = new Map(
      rules.filter((r) => r.enabled).map((r) => [r.inventoryItemId, r]),
    );
    dto.lines.forEach((l, index) => {
      const rule = byItem.get(l.inventoryItemId);
      if (!rule) {
        throw new UnprocessableEntityException({
          code: 'REPLENISH_RULE_MISSING',
          message:
            'One item has no reorder rule here. Set a rule for it first.',
          details: { index },
        });
      }
      // Pieces are whole: 0.333 of a dozen would be 3.996 pc on a document.
      const factor = factorOf(rule.inventoryItem);
      const base = factor ? roundQty(dec(l.qty)).mul(factor) : null;
      if (base && rule.inventoryItem.baseUnit === 'pc' && !base.isInteger()) {
        throw new UnprocessableEntityException({
          code: 'REPLENISH_LINE_INVALID',
          message: 'Each item needs a quantity above zero, once.',
          details: { index, reason: 'qty' },
        });
      }
    });

    const result: ReplenishmentDraftsResponseDto = {
      transfers: [],
      purchaseOrders: [],
      skipped: [],
      failed: [],
    };
    const lines = [...dto.lines].sort((a, b) =>
      a.inventoryItemId < b.inventoryItemId
        ? -1
        : a.inventoryItemId > b.inventoryItemId
          ? 1
          : 0,
    );
    const toWarehouse = new Map<
      string,
      Array<{ rule: RuleRow; qty: Decimal }>
    >();
    const toSupplier = new Map<
      string,
      Array<{ rule: RuleRow; qty: Decimal }>
    >();
    for (const l of lines) {
      const rule = byItem.get(l.inventoryItemId);
      const qty = roundQty(dec(l.qty));
      if (rule.source === 'warehouse' && rule.sourceBusinessId) {
        const list = toWarehouse.get(rule.sourceBusinessId) ?? [];
        list.push({ rule, qty });
        toWarehouse.set(rule.sourceBusinessId, list);
      } else {
        const key =
          rule.supplier && rule.supplier.status === 'active'
            ? rule.supplier.id
            : '';
        const list = toSupplier.get(key) ?? [];
        list.push({ rule, qty });
        toSupplier.set(key, list);
      }
    }

    if (toWarehouse.size) {
      await this.draftTransfers(
        businessId,
        dto.idempotencyKey,
        toWarehouse,
        actor,
        result,
      );
    }
    for (const [supplierKey, group] of toSupplier) {
      await this.draftPo(
        businessId,
        dto.idempotencyKey,
        supplierKey,
        group,
        actor,
        result,
      );
    }

    await this.prisma.auditLog.create({
      data: {
        businessId,
        userId: actor.userId,
        action: 'CREATE',
        resource: 'replenishment_drafts',
        details: {
          lines: dto.lines.length,
          transferIds: result.transfers.map((t) => t.id),
          purchaseOrderIds: result.purchaseOrders.map((p) => p.id),
          skipped: result.skipped.length,
          failed: result.failed.map((f) => f.code),
        } as object,
        ipAddress: actor.context?.ipAddress,
        userAgent: actor.context?.userAgent,
      },
    });
    return result;
  }

  private async draftTransfers(
    businessId: string,
    key: string,
    groups: Map<string, Array<{ rule: RuleRow; qty: Decimal }>>,
    actor: InventoryActor,
    result: ReplenishmentDraftsResponseDto,
  ): Promise<void> {
    const warehouses = await this.warehousesOf(businessId);
    const listed = new Map(warehouses.map((w) => [w.id, w.name]));
    const allRules = [...groups.entries()]
      .filter(([id]) => listed.has(id))
      .flatMap(([, g]) => g.map((x) => x.rule));
    const sides = await this.warehouseSides(
      await this.ownLinks(
        businessId,
        allRules.map((r) => r.inventoryItemId),
      ),
      allRules,
    );
    for (const [whId, group] of groups) {
      const name = listed.get(whId);
      if (!name) {
        result.failed.push({
          source: 'warehouse',
          sourceId: whId,
          code: 'REPLENISH_WAREHOUSE_UNAVAILABLE',
          message:
            'This outlet can’t take stock from that warehouse. Pick another source.',
          lineCount: group.length,
        });
        continue;
      }
      const transferLines: Array<{
        catalogItemId?: string;
        variantId?: string;
        inventoryItemId?: string;
        qty: number;
      }> = [];
      for (const { rule, qty } of group) {
        const side = sides.get(rule.inventoryItemId);
        const item = rule.inventoryItem;
        const factor = factorOf(item);
        if (!side || !factor) {
          result.skipped.push({
            inventoryItemId: rule.inventoryItemId,
            reason: factor ? 'warehouse_not_stocked' : 'unknown_unit',
          });
          continue;
        }
        const qtyBase = roundQty(qty.mul(factor)).toNumber();
        transferLines.push(
          side.catalogItemId
            ? {
                catalogItemId: side.catalogItemId,
                ...(side.variantId ? { variantId: side.variantId } : {}),
                qty: qtyBase,
              }
            : { inventoryItemId: side.itemId, qty: qtyBase },
        );
      }
      if (!transferLines.length) continue;
      try {
        const made = await this.transfers.create(
          businessId,
          {
            fromBusinessId: whId,
            toBusinessId: businessId,
            lines: transferLines,
            note: 'Replenishment request',
            idempotencyKey: `${key}:rt:${keyPart(whId)}`,
          },
          actor,
        );
        result.transfers.push({
          id: made.transfer.id,
          from: { id: whId, name },
          lineCount: made.transfer.lineCount,
          replay: made.idempotentReplay === true,
        });
      } catch (err) {
        result.failed.push(
          ReplenishmentService.failure(
            err,
            'warehouse',
            whId,
            transferLines.length,
          ),
        );
      }
    }
  }

  private async draftPo(
    businessId: string,
    key: string,
    supplierKey: string,
    group: Array<{ rule: RuleRow; qty: Decimal }>,
    actor: InventoryActor,
    result: ReplenishmentDraftsResponseDto,
  ): Promise<void> {
    const supplier = group[0]?.rule.supplier;
    try {
      const made = await this.purchaseOrders.create(
        businessId,
        {
          ...(supplierKey ? { supplierId: supplierKey } : {}),
          status: 'draft',
          notes: 'Replenishment',
          items: group.map(({ rule, qty }) => ({
            inventoryItemId: rule.inventoryItemId,
            quantity: qty.toNumber(),
            unit: rule.inventoryItem.displayUnit,
          })),
          idempotencyKey: `${key}:rp:${supplierKey ? keyPart(supplierKey) : 'none'}`,
        },
        actor,
      );
      result.purchaseOrders.push({
        id: made.purchaseOrder.id,
        orderNumber: made.purchaseOrder.orderNumber,
        supplier:
          supplierKey && supplier
            ? { id: supplier.id, name: supplier.name }
            : null,
        lineCount: group.length,
        replay: made.idempotentReplay === true,
      });
    } catch (err) {
      result.failed.push(
        ReplenishmentService.failure(
          err,
          'supplier',
          supplierKey || null,
          group.length,
        ),
      );
    }
  }

  /** A group's refusal as a result row; anything but a 4xx is rethrown. */
  private static failure(
    err: unknown,
    source: ReplenishSource,
    sourceId: string | null,
    lineCount: number,
  ): ReplenishmentDraftsResponseDto['failed'][number] {
    if (!(err instanceof HttpException) || err.getStatus() >= 500) throw err;
    const body = err.getResponse() as
      { code?: unknown; message?: unknown } | string;
    const code =
      typeof body === 'object' && typeof body.code === 'string'
        ? body.code
        : 'INVALID_REQUEST';
    const message =
      typeof body === 'object' && typeof body.message === 'string'
        ? body.message
        : err.message;
    return { source, sourceId, code, message, lineCount };
  }

  // ── HQ ────────────────────────────────────────────────────────────

  /**
   * The suggestions of every covered outlet in the caller's `hqScope`
   * (outlets in grace or not on Enterprise are listed, not read), each read
   * in its own tenant scope. Quantities only; at most
   * `REPLENISH_HQ_LINES_MAX` lines per outlet (the outlet's own screen has
   * all). An outlet without inventory automation is reported `off`.
   */
  async hqSuggestions(
    franchiseId: string,
    userId: string,
    query: { businessId?: string } = {},
    now: Date = new Date(),
  ): Promise<HqReplenishmentDto> {
    const scope = await hqScope(this.prisma, franchiseId, userId, {
      activeOnly: true,
      now,
      ...(query.businessId ? { businessIds: [query.businessId] } : {}),
    });
    const covered = scope.reportable.filter((o) => o.coverage === 'covered');
    const notCovered = scope.outlets.filter((o) => o.coverage !== 'covered');
    const coveredIds = new Set(covered.map((o) => o.businessId));
    const limit = limitConcurrency(dbFanoutLimit());
    const outlets = await Promise.all(
      covered.map((o) =>
        limit(() =>
          TenantContext.run({ businessId: o.businessId }, async () => {
            const head = {
              businessId: o.businessId,
              name: o.name,
              kind: o.kind === 'warehouse' ? 'warehouse' : 'store',
            };
            if (!(await this.automationEnabled(o.businessId))) {
              return {
                ...head,
                state: 'off',
                needCount: 0,
                fromWarehouse: 0,
                fromSupplier: 0,
                problemCount: 0,
                truncated: false,
                lines: [],
              };
            }
            const s = await this.compute(
              { id: o.businessId, timeZone: o.timeZone },
              now,
              false,
              { outlets: coveredIds, since: o.visibleFrom },
            );
            return {
              ...head,
              state: 'ok',
              needCount: s.lines.length,
              fromWarehouse: s.lines.filter((l) => l.source === 'warehouse')
                .length,
              fromSupplier: s.lines.filter((l) => l.source === 'supplier')
                .length,
              problemCount: s.lines.filter((l) => l.problem).length,
              truncated: s.truncated || s.lines.length > REPLENISH_HQ_LINES_MAX,
              lines: s.lines.slice(0, REPLENISH_HQ_LINES_MAX),
            };
          }),
        ),
      ),
    );
    return {
      asOf: now.toISOString(),
      outlets,
      notCovered: notCovered.map((o) => ({
        businessId: o.businessId,
        name: o.name,
      })),
    };
  }

  /**
   * RX-43 HQ stock health: per covered outlet in the caller's `hqScope`,
   * its items out of stock, the rule items low (on hand ≤ min) or over (on
   * hand > max) on the levels its own Reorder screen computes
   * (`healthLine` = `suggestionLine`'s levels, the same rule cap), with
   * one difference HQ keeps on purpose: velocity demand is clipped at the
   * outlet's franchise join, as for `hqSuggestions` (HQ never reads an
   * outlet's history from before it joined), so a velocity rule's levels can
   * differ from the outlet's own screen for its first weeks in the brand.
   * Fixed rules match exactly. Plus the transfers on their way in.
   * Quantities only; a fixed number of statements whatever the outlet count.
   */
  async hqStockHealth(
    franchiseId: string,
    userId: string,
    query: { businessId?: string } = {},
    now: Date = new Date(),
  ): Promise<HqStockHealthDto> {
    const scope = await hqScope(this.prisma, franchiseId, userId, {
      activeOnly: true,
      now,
      ...(query.businessId ? { businessIds: [query.businessId] } : {}),
    });
    const covered = scope.reportable.filter((o) => o.coverage === 'covered');
    const notCovered = scope.outlets
      .filter((o) => o.coverage !== 'covered')
      .map((o) => ({ businessId: o.businessId, name: o.name }));
    if (!covered.length) {
      return { asOf: now.toISOString(), outlets: [], notCovered };
    }
    const ids = covered.map((o) => o.businessId);
    const joined = Prisma.join(
      covered.map(
        (o) => Prisma.sql`(${o.businessId}::text, ${o.visibleFrom}::timestamp)`,
      ),
    );
    // Several outlets' counts, filtered to the scope's ids (hqScope above).
    const counts = await TenantContext.runCrossTenant(() =>
      this.prisma.$queryRaw<
        Array<{
          business_id: string;
          items: number;
          out: number;
          inbound: number;
        }>
      >(Prisma.sql`
        WITH s(id, joined_at) AS (VALUES ${joined}),
        i AS (
          SELECT business_id, COUNT(*)::int AS items,
                 COUNT(*) FILTER (WHERE stock_base <= 0)::int AS out
            FROM inventory_items
           WHERE business_id = ANY(${ids}::text[]) AND is_active AND track_stock
           GROUP BY business_id
        ),
        t AS (
          SELECT t.to_business_id AS business_id, COUNT(*)::int AS inbound
            FROM stock_transfers t
            JOIN s ON s.id = t.to_business_id AND t.dispatched_at >= s.joined_at
           WHERE t.to_business_id = ANY(${ids}::text[])
             AND t.status IN ('in_transit', 'partially_received')
           GROUP BY t.to_business_id
        )
        SELECT s.id AS business_id, COALESCE(i.items, 0)::int AS items,
               COALESCE(i.out, 0)::int AS out, COALESCE(t.inbound, 0)::int AS inbound
          FROM s LEFT JOIN i ON i.business_id = s.id
          LEFT JOIN t ON t.business_id = s.id`),
    );
    const byId = new Map(counts.map((c) => [c.business_id, c]));

    // Every enabled rule of the outlets (what `compute` reads), one read.
    const rules = await TenantContext.runCrossTenant(() =>
      this.prisma.autoReorderRule.findMany({
        where: {
          businessId: { in: ids },
          enabled: true,
          inventoryItem: { isActive: true, trackStock: true },
        },
        select: {
          id: true,
          businessId: true,
          inventoryItemId: true,
          reorderPoint: true,
          maxLevel: true,
          mode: true,
          velocityDays: true,
          leadTimeDays: true,
          coverDays: true,
          inventoryItem: RULE_INCLUDE.inventoryItem,
        },
        orderBy: [{ inventoryItem: { name: 'asc' } }, { id: 'asc' }],
      }),
    );
    // Demand of velocity rules over each rule's window, each outlet on its
    // clock and clipped at its join (`demandWindows`, as `compute`).
    const clocks = covered.map((o) => {
      const end = startOfDayInTz(now, o.timeZone);
      return {
        businessId: o.businessId,
        end,
        windows: demandWindows(end, o.timeZone, o.visibleFrom),
      };
    });
    const windows = new Map(clocks.map((c) => [c.businessId, c.windows]));
    // `performed_at` is a timestamp without time zone (UTC): bind as such.
    const winRows = clocks.flatMap((c) =>
      c.windows
        .filter((w) => w.covered > 0)
        .map(
          (w) =>
            Prisma.sql`(${c.businessId}::text, ${w.days}::int, ${w.from}::timestamp, ${c.end}::timestamp)`,
        ),
    );
    const demand =
      rules.some((r) => r.mode === 'velocity') && winRows.length
        ? await TenantContext.runCrossTenant(() =>
            this.prisma.$queryRaw<Array<{ id: string; d: string }>>(Prisma.sql`
              WITH w(business_id, days, from_at, end_at) AS (VALUES ${Prisma.join(winRows)})
              SELECT r.id, coalesce(-sum(st.qty_base), 0)::text AS d
                FROM auto_reorder_rules r
                JOIN w ON w.business_id = r.business_id
                      AND w.days = COALESCE(r.velocity_days, ${REPLENISH_VELOCITY_DEFAULT}::int)
                JOIN stock_transactions st
                  ON st.business_id = r.business_id
                 AND st.inventory_item_id = r.inventory_item_id
                 AND st.kind IN (${Prisma.join([...REPLENISH_DEMAND_KINDS])})
                 AND st.performed_at >= w.from_at AND st.performed_at < w.end_at
               WHERE r.business_id = ANY(${ids}::text[])
                 AND r.enabled AND r.mode = 'velocity'
               GROUP BY r.id`),
          )
        : [];
    const demandOf = new Map(demand.map((r) => [r.id, dec(r.d)]));

    // CQ-25: items with a par level and no enabled rule. The outlet calls
    // them low on its own stock list (`stockStatusOf`), so HQ does too.
    const parItems = await TenantContext.runCrossTenant(() =>
      this.prisma.inventoryItem.findMany({
        where: {
          businessId: { in: ids },
          isActive: true,
          trackStock: true,
          parBase: { gt: 0 },
          autoReorderRules: { none: { enabled: true } },
        },
        select: { businessId: true, ...PAR_ITEM_SELECT },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      }),
    );

    const outlets = covered.map((o) => {
      // The outlet's own read takes at most REPLENISH_RULES_READ_MAX rules
      // (by item name): the same cap here, flagged as truncated.
      const all = rules.filter((r) => r.businessId === o.businessId);
      const mine = all.slice(0, REPLENISH_RULES_READ_MAX);
      const covers = new Map(
        (windows.get(o.businessId) ?? []).map((w) => [w.days, w.covered]),
      );
      const pars = parItems.filter((i) => i.businessId === o.businessId);
      const health = stockHealthOf([
        ...mine.map((r) => healthLine(r, demandOf.get(r.id) ?? ZERO, covers)),
        ...pars.map(parHealthLine),
      ]);
      const c = byId.get(o.businessId);
      return {
        businessId: o.businessId,
        name: o.name,
        kind: o.kind === 'warehouse' ? 'warehouse' : 'store',
        items: Number(c?.items ?? 0),
        outOfStock: Number(c?.out ?? 0),
        inboundTransfers: Number(c?.inbound ?? 0),
        rules: all.length,
        levels: all.length + pars.length,
        low: health.low,
        over: health.over,
        truncated:
          all.length > mine.length ||
          health.lines.length > REPLENISH_HQ_LINES_MAX,
        lines: health.lines.slice(0, REPLENISH_HQ_LINES_MAX),
      };
    });
    return { asOf: now.toISOString(), outlets, notCovered };
  }
}

/**
 * The demand windows (`REPLENISH_VELOCITY_WINDOWS`) ending at `end` (today's
 * local midnight): each window's start and the complete days it covers,
 * clipped to the first complete day after `since` (HQ: the franchise join).
 */
export function demandWindows(
  end: Date,
  timeZone: string,
  since?: Date,
): Array<{ days: number; from: Date; covered: number }> {
  const floor = since
    ? startOfDayInTz(addDaysInTz(since, 1, timeZone), timeZone)
    : null;
  return REPLENISH_VELOCITY_WINDOWS.map((d) => {
    const from = addDaysInTz(end, -d, timeZone);
    if (!floor || floor <= from) return { days: d, from, covered: d };
    let covered = 0;
    for (let c = floor; c < end && covered < d; covered++) {
      c = addDaysInTz(c, 1, timeZone);
    }
    return { days: d, from: floor, covered };
  });
}

/**
 * RX-43: one rule's on hand and levels as its outlet's Reorder screen shows
 * them (`suggestionLine`: display unit, 3 dp; velocity levels from the
 * demand over the rule's window and the days that window covers).
 */
function healthLine(
  r: {
    inventoryItemId: string;
    reorderPoint: Prisma.Decimal;
    maxLevel: Prisma.Decimal | null;
    mode: string;
    velocityDays: number | null;
    leadTimeDays: number | null;
    coverDays: number | null;
    inventoryItem: RuleRow['inventoryItem'];
  },
  demandBase: Decimal,
  covers: ReadonlyMap<number, number>,
): HealthInput {
  const item = r.inventoryItem;
  const factor = factorOf(item);
  const base = {
    inventoryItemId: r.inventoryItemId,
    name: item.name,
    sku: item.sku,
    displayUnit: item.displayUnit,
  };
  if (!factor) {
    return {
      ...base,
      onHand: '0.000',
      min: '0.000',
      max: null,
      problem: 'unknown_unit',
    };
  }
  const mode: ReplenishMode = isReplenishMode(r.mode) ? r.mode : 'fixed';
  const window =
    mode === 'velocity' && r.velocityDays
      ? r.velocityDays
      : REPLENISH_VELOCITY_DEFAULT;
  const daily = dailyDemand(demandBase, covers.get(window) ?? window);
  const levels = ruleLevels({
    mode,
    reorderPointBase: dec(r.reorderPoint).mul(factor),
    maxLevelBase: r.maxLevel == null ? null : dec(r.maxLevel).mul(factor),
    dailyDemandBase: daily,
    leadTimeDays: r.leadTimeDays ?? REPLENISH_LEAD_TIME_DEFAULT,
    coverDays: r.coverDays ?? REPLENISH_COVER_DEFAULT,
  });
  const show = (v: Decimal) => fixed3(v.div(factor));
  return {
    ...base,
    onHand: show(dec(item.stockBase)),
    min: show(levels.min),
    max: levels.max ? show(levels.max) : null,
    problem: null,
  };
}

type HealthInput = Pick<
  ReplenishmentSuggestionDto,
  | 'inventoryItemId'
  | 'name'
  | 'sku'
  | 'displayUnit'
  | 'onHand'
  | 'min'
  | 'max'
  | 'problem'
> & {
  /** CQ-25 par lines: already decided on base units by `stockStatusOf`. */
  low?: boolean;
};

/** What a par-level line reads of its stock item. */
export const PAR_ITEM_SELECT = {
  id: true,
  name: true,
  sku: true,
  stockBase: true,
  parBase: true,
  displayUnit: true,
  baseUnit: true,
  units: { select: { name: true, factorBase: true } },
} satisfies Prisma.InventoryItemSelect;

/**
 * CQ-25: an item with a par level and no enabled reorder rule, judged by the
 * outlet's own rule (`stockStatusOf`: on hand at or below par is low, out of
 * stock and count needed included). The level is the par, no max. Shown in
 * the display unit, or the base unit when the display unit is unknown.
 */
export function parHealthLine(item: {
  id: string;
  name: string;
  sku: string;
  stockBase: Prisma.Decimal;
  parBase: Prisma.Decimal;
  displayUnit: string;
  baseUnit: string;
  units: Array<{ name: string; factorBase: Prisma.Decimal }>;
}): HealthInput {
  const factor = factorOf(item);
  const show = (v: Prisma.Decimal) =>
    fixed3(factor ? dec(v).div(factor) : dec(v));
  return {
    inventoryItemId: item.id,
    name: item.name,
    sku: item.sku,
    displayUnit: factor ? item.displayUnit : item.baseUnit,
    onHand: show(item.stockBase),
    min: show(item.parBase),
    max: null,
    problem: null,
    low: stockStatusOf(item.stockBase, item.parBase) !== 'in_stock',
  };
}

/**
 * RX-43: low (on hand ≤ min) and over (on hand > max) among an outlet's
 * rule lines, low first; a line of unknown unit (no levels) is neither.
 */
export function stockHealthOf(lines: readonly HealthInput[]): {
  low: number;
  over: number;
  lines: HqStockHealthLineDto[];
} {
  const low: HqStockHealthLineDto[] = [];
  const over: HqStockHealthLineDto[] = [];
  for (const l of lines) {
    if (l.problem === 'unknown_unit') continue;
    const onHand = dec(l.onHand);
    const row = {
      inventoryItemId: l.inventoryItemId,
      name: l.name,
      sku: l.sku,
      displayUnit: l.displayUnit,
      onHand: l.onHand,
      min: l.min,
      max: l.max,
    };
    if (l.low ?? onHand.lte(dec(l.min))) low.push({ ...row, state: 'low' });
    else if (l.max !== null && onHand.gt(dec(l.max))) {
      over.push({ ...row, state: 'over' });
    }
  }
  return { low: low.length, over: over.length, lines: [...low, ...over] };
}
