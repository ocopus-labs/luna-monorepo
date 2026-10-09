import {
  ForbiddenException,
  Injectable,
  UnprocessableEntityException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import type { BaseUnit } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  dec,
  roundCost,
  roundQty,
  ZERO,
  type Decimal,
  type StockSnapshot,
} from 'src/lib/inventory';
import {
  emitCatalogStockState,
  type CatalogStockStateChange,
} from 'src/lib/events/inventory.events';
import type { RestockableLineDto } from './dto';
import { loadInventoryFlags } from './inventory-flags';
import { postMovements } from './stock-ledger';
import { StockAvailabilityService } from './stock-availability.service';

/** One line of a refund's `restock[]`. */
export interface RestockRequest {
  orderLineId: string;
  qty: number;
}

interface OrderLineJson {
  id: string;
  name?: string;
  quantity?: number;
  status?: string;
  stock?: StockSnapshot | null;
}

type Db = Pick<
  Prisma.TransactionClient,
  'order' | 'stockTransaction' | 'inventoryItem' | 'restaurant'
>;

type CostOf = (lineId: string, itemId: string) => Decimal | null;

/** A restock line a completing gateway refund couldn't post in full. */
export interface SkippedRestock {
  orderLineId: string;
  asked: number;
  posted: number;
  why:
    'feature_off' | 'not_on_order' | 'no_stock_item' | 'duplicate' | 'over_max';
}

interface PlannedLine {
  line: OrderLineJson;
  qty: number;
  parts: Array<{ inventoryItemId: string; perUnit: Decimal }>;
}

/**
 * Refund restock (inventory-brief §8, BE-INV-19): a refund may put stock
 * items back on the shelf ("Return to stock"), e.g. a bottle of water or a
 * salon retail product. Never a cooked dish by default, but a manager can
 * tick any line. Posted as `return_restock` rows **inside the refund's own
 * transaction** (a local refund), or the transaction that completes a
 * gateway refund, at the cost the sale took; each row is keyed by refund,
 * line and item, so a retry never restocks twice.
 */
@Injectable()
export class RefundRestockService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly availability: StockAvailabilityService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  private static linesOf(items: unknown): OrderLineJson[] {
    return Array.isArray(items) ? (items as OrderLineJson[]) : [];
  }

  /**
   * Per line, from the ledger: units already returned by earlier refunds,
   * and units that can still go back: what the line still has consumed
   * (−Σ sale + reversal − Σ restock), so a line cancelled before the refund
   * (or one that never took stock) can't be restocked into stock it never
   * left. Also the sale's own cost per (line, item), from the unit cost
   * stored on its sale rows.
   */
  private static async ledgerOf(
    db: Db,
    restaurantId: string,
    lines: readonly OrderLineJson[],
  ): Promise<{
    done: Map<string, number>;
    available: Map<string, number>;
    costOf: (lineId: string, itemId: string) => Decimal | null;
  }> {
    const ids = lines.map((l) => l.id);
    const rows = ids.length
      ? await db.stockTransaction.findMany({
          where: {
            restaurantId,
            orderLineId: { in: ids },
            kind: { in: ['sale', 'sale_reversal', 'return_restock'] },
          },
          select: {
            orderLineId: true,
            inventoryItemId: true,
            kind: true,
            qtyBase: true,
            unitCostBase: true,
          },
        })
      : [];
    const sum = (lineId: string, itemId: string, kinds: readonly string[]) =>
      rows
        .filter(
          (r) =>
            r.orderLineId === lineId &&
            r.inventoryItemId === itemId &&
            kinds.includes(r.kind),
        )
        .reduce((acc, r) => acc.add(dec(r.qtyBase)), ZERO);
    const done = new Map<string, number>();
    const available = new Map<string, number>();
    for (const line of lines) {
      let back = 0;
      let left = Number.POSITIVE_INFINITY;
      for (const part of line.stock?.parts ?? []) {
        const per = dec(part.qtyBase);
        if (per.lte(0)) continue;
        const restocked = sum(line.id, part.inventoryItemId, [
          'return_restock',
        ]);
        const consumed = sum(line.id, part.inventoryItemId, [
          'sale',
          'sale_reversal',
        ])
          .neg()
          .sub(restocked);
        back = Math.max(
          back,
          restocked
            .div(per)
            .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
            .toNumber(),
        );
        left = Math.min(
          left,
          Prisma.Decimal.max(consumed, ZERO)
            .div(per)
            .toDecimalPlaces(0, Prisma.Decimal.ROUND_DOWN)
            .toNumber(),
        );
      }
      done.set(line.id, back);
      available.set(line.id, Number.isFinite(left) ? left : 0);
    }
    const costOf = (lineId: string, itemId: string): Decimal | null => {
      const sales = rows.filter(
        (r) =>
          r.kind === 'sale' &&
          r.orderLineId === lineId &&
          r.inventoryItemId === itemId,
      );
      const q = sales.reduce((acc, r) => acc.add(dec(r.qtyBase)), ZERO);
      const c = sales.reduce(
        (acc, r) => acc.add(dec(r.qtyBase).mul(dec(r.unitCostBase ?? 0))),
        ZERO,
      );
      return q.isZero() ? null : roundCost(c.div(q));
    };
    return { done, available, costOf };
  }

  /** Units of a line that can still go back to stock. */
  private static maxFor(
    line: OrderLineJson,
    ledger: { done: Map<string, number>; available: Map<string, number> },
  ): number {
    const qty = Math.max(0, Math.floor(Number(line.quantity) || 0));
    return Math.max(
      0,
      Math.min(
        qty - (ledger.done.get(line.id) ?? 0),
        ledger.available.get(line.id) ?? 0,
      ),
    );
  }

  /** The lines of an order that hold stock items, for the refund dialog. */
  async restockable(
    restaurantId: string,
    orderId: string,
  ): Promise<{ lines: RestockableLineDto[] }> {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, restaurantId },
      select: { items: true },
    });
    if (!order) return { lines: [] };
    const lines = RefundRestockService.linesOf(order.items).filter(
      (l) => l.status !== 'cancelled' && (l.stock?.parts?.length ?? 0) > 0,
    );
    const itemIds = [
      ...new Set(
        lines.flatMap((l) => l.stock!.parts.map((p) => p.inventoryItemId)),
      ),
    ];
    const items = itemIds.length
      ? await this.prisma.inventoryItem.findMany({
          where: { restaurantId, id: { in: itemIds } },
          select: {
            id: true,
            name: true,
            baseUnit: true,
            displayUnit: true,
            trackStock: true,
            restockOnReturn: true,
          },
        })
      : [];
    const byId = new Map(items.map((i) => [i.id, i]));
    const ledger = await RefundRestockService.ledgerOf(
      this.prisma,
      restaurantId,
      lines,
    );
    const out: RestockableLineDto[] = [];
    for (const l of lines) {
      const parts = l.stock!.parts.filter(
        (p) => byId.get(p.inventoryItemId)?.trackStock,
      );
      if (!parts.length) continue;
      const qty = Math.max(0, Math.floor(Number(l.quantity) || 0));
      out.push({
        orderLineId: l.id,
        name: l.name ?? 'Item',
        quantity: qty,
        restockedQty: ledger.done.get(l.id) ?? 0,
        maxQty: RefundRestockService.maxFor(l, ledger),
        defaultOn: parts.every(
          (p) => byId.get(p.inventoryItemId)?.restockOnReturn,
        ),
        parts: parts.map((p) => {
          const i = byId.get(p.inventoryItemId)!;
          return {
            inventoryItemId: p.inventoryItemId,
            name: i.name,
            baseUnit: i.baseUnit as BaseUnit,
            displayUnit: i.displayUnit,
            qtyBase: roundQty(dec(p.qtyBase)).toFixed(3),
          };
        }),
      });
    }
    return { lines: out };
  }

  /**
   * Check a restock request against the order (inside the refund's
   * transaction, under its order lock). Strict (a local refund, a gateway
   * reservation): 403 FEATURE_DISABLED with inventory off; 422
   * RESTOCK_LINE_INVALID for a line that isn't on the order, holds no stock
   * item, is named twice, or asks for more than it still has consumed.
   * Lenient (a gateway refund completing: the money has already gone back,
   * so stock must never veto recording it): bad lines are skipped and
   * quantities clamped, and the caller audits what was skipped.
   */
  async plan(
    db: Db,
    restaurantId: string,
    orderId: string,
    requests: readonly RestockRequest[],
    opts: { lenient?: boolean } = {},
  ): Promise<{
    planned: PlannedLine[];
    skipped: SkippedRestock[];
    costOf: CostOf;
  }> {
    const none = { planned: [], skipped: [], costOf: () => null };
    if (!requests.length) return none;
    const flags = await loadInventoryFlags(db, restaurantId);
    if (!flags.enabled) {
      if (opts.lenient) {
        return {
          ...none,
          skipped: requests.map((r) => ({
            orderLineId: r.orderLineId,
            asked: r.qty,
            posted: 0,
            why: 'feature_off',
          })),
        };
      }
      throw new ForbiddenException({
        code: 'FEATURE_DISABLED',
        message:
          'Inventory is off for this business, so nothing can go back to stock.',
      });
    }
    const order = await db.order.findFirst({
      where: { id: orderId, restaurantId },
      select: { items: true },
    });
    const lines = RefundRestockService.linesOf(order?.items);
    const seen = new Set<string>();
    const tracked = new Set(
      (
        await db.inventoryItem.findMany({
          where: {
            restaurantId,
            trackStock: true,
            id: {
              in: [
                ...new Set(
                  lines.flatMap((l) =>
                    (l.stock?.parts ?? []).map((p) => p.inventoryItemId),
                  ),
                ),
              ],
            },
          },
          select: { id: true },
        })
      ).map((i) => i.id),
    );
    const ledger = await RefundRestockService.ledgerOf(db, restaurantId, lines);
    const planned: PlannedLine[] = [];
    const skipped: SkippedRestock[] = [];
    for (const r of requests) {
      const line = lines.find((l) => l.id === r.orderLineId);
      const parts = (line?.stock?.parts ?? [])
        .filter((p) => tracked.has(p.inventoryItemId))
        .map((p) => ({
          inventoryItemId: p.inventoryItemId,
          perUnit: dec(p.qtyBase),
        }))
        .filter((p) => p.perUnit.gt(0));
      const max = line ? RefundRestockService.maxFor(line, ledger) : 0;
      const bad =
        !line || !parts.length || seen.has(r.orderLineId) || r.qty > max;
      if (bad && !opts.lenient) {
        throw new UnprocessableEntityException({
          code: 'RESTOCK_LINE_INVALID',
          message: !line
            ? 'That item isn’t on this order.'
            : !parts.length
              ? `${line.name ?? 'That item'} has nothing in stock to return.`
              : seen.has(r.orderLineId)
                ? 'The same item is in the request twice.'
                : max === 0
                  ? `${line.name ?? 'That item'} has nothing left to return to stock.`
                  : `Only ${max} of ${line.name ?? 'that item'} can go back to stock.`,
          details: { orderLineId: r.orderLineId, maxQty: max },
        });
      }
      const qty =
        !line || !parts.length || seen.has(r.orderLineId)
          ? 0
          : Math.min(r.qty, max);
      if (qty < r.qty) {
        skipped.push({
          orderLineId: r.orderLineId,
          asked: r.qty,
          posted: qty,
          why: !line
            ? 'not_on_order'
            : !parts.length
              ? 'no_stock_item'
              : seen.has(r.orderLineId)
                ? 'duplicate'
                : 'over_max',
        });
      }
      seen.add(r.orderLineId);
      if (line && qty > 0) planned.push({ line, qty, parts });
    }
    return { planned, skipped, costOf: ledger.costOf };
  }

  /**
   * Post `return_restock` rows for a refund, in the caller's transaction.
   * Returns the availability changes to emit after commit.
   */
  async post(
    tx: Prisma.TransactionClient,
    restaurantId: string,
    input: {
      orderId: string;
      orderNumber?: string | null;
      refundId: string;
      requests: readonly RestockRequest[];
      performedById: string;
      /** A gateway refund completing: skip and audit, never throw. */
      lenient?: boolean;
    },
  ): Promise<CatalogStockStateChange[]> {
    const { planned, skipped, costOf } = await this.plan(
      tx,
      restaurantId,
      input.orderId,
      input.requests,
      { lenient: input.lenient },
    );
    if (skipped.length) {
      await tx.auditLog.create({
        data: {
          restaurantId,
          userId: input.performedById,
          action: 'inventory.restock_skipped',
          resource: 'refund',
          resourceId: input.refundId,
          details: { orderId: input.orderId, skipped } as object,
        },
      });
    }
    if (!planned.length) return [];
    const who = await tx.user.findUnique({
      where: { id: input.performedById },
      select: { name: true },
    });
    const movements = planned.flatMap((p) =>
      p.parts.map((part) => ({
        inventoryItemId: part.inventoryItemId,
        kind: 'return_restock' as const,
        qtyBase: roundQty(part.perUnit.mul(p.qty)),
        unitCostBase: costOf(p.line.id, part.inventoryItemId),
        sourceType: 'order_line' as const,
        sourceId: input.refundId,
        orderId: input.orderId,
        orderLineId: p.line.id,
        reasonCode: null,
        keepLastCost: true,
        reason: `Refund · order ${input.orderNumber ?? ''}`.trim(),
        performedById: input.performedById,
        performedBy: who?.name || 'Refund',
        idempotencyKey: `restock:${input.refundId}:${p.line.id}:${part.inventoryItemId}`,
      })),
    );
    await postMovements(tx, restaurantId, movements);
    const flags = await loadInventoryFlags(tx, restaurantId);
    return this.availability.recompute(
      tx,
      restaurantId,
      {
        inventoryItemIds: [...new Set(movements.map((m) => m.inventoryItemId))],
      },
      flags.settings.lowPortionThreshold,
    );
  }

  emit(restaurantId: string, changes: readonly CatalogStockStateChange[]) {
    emitCatalogStockState(this.eventEmitter, restaurantId, changes);
  }
}
