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

  /** Units of each line already returned by earlier refunds. */
  private static async restockedUnits(
    db: Db,
    restaurantId: string,
    lines: readonly OrderLineJson[],
  ): Promise<Map<string, number>> {
    const ids = lines.map((l) => l.id);
    if (!ids.length) return new Map();
    const rows = await db.stockTransaction.findMany({
      where: { restaurantId, kind: 'return_restock', orderLineId: { in: ids } },
      select: { orderLineId: true, inventoryItemId: true, qtyBase: true },
    });
    const out = new Map<string, number>();
    for (const line of lines) {
      const parts = line.stock?.parts ?? [];
      let units = 0;
      for (const p of parts) {
        const per = dec(p.qtyBase);
        if (per.lte(0)) continue;
        const back = rows
          .filter(
            (r) =>
              r.orderLineId === line.id &&
              r.inventoryItemId === p.inventoryItemId,
          )
          .reduce((s, r) => s.add(dec(r.qtyBase)), ZERO);
        units = Math.max(
          units,
          back
            .div(per)
            .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
            .toNumber(),
        );
      }
      out.set(line.id, units);
    }
    return out;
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
    const done = await RefundRestockService.restockedUnits(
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
      const restocked = done.get(l.id) ?? 0;
      out.push({
        orderLineId: l.id,
        name: l.name ?? 'Item',
        quantity: qty,
        restockedQty: restocked,
        maxQty: Math.max(0, qty - restocked),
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
   * transaction, under its order lock). 403 FEATURE_DISABLED with inventory
   * off; 422 RESTOCK_LINE_INVALID for a line that isn't on the order, holds
   * no stock item, is named twice, or asks for more than is left.
   */
  async plan(
    db: Db,
    restaurantId: string,
    orderId: string,
    requests: readonly RestockRequest[],
  ): Promise<PlannedLine[]> {
    if (!requests.length) return [];
    const flags = await loadInventoryFlags(db, restaurantId);
    if (!flags.enabled) {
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
    const done = await RefundRestockService.restockedUnits(
      db,
      restaurantId,
      lines,
    );
    const planned: PlannedLine[] = [];
    for (const r of requests) {
      const line = lines.find((l) => l.id === r.orderLineId);
      const parts = (line?.stock?.parts ?? [])
        .filter((p) => tracked.has(p.inventoryItemId))
        .map((p) => ({
          inventoryItemId: p.inventoryItemId,
          perUnit: dec(p.qtyBase),
        }))
        .filter((p) => p.perUnit.gt(0));
      const max = line
        ? Math.max(
            0,
            Math.floor(Number(line.quantity) || 0) - (done.get(line.id) ?? 0),
          )
        : 0;
      if (
        !line ||
        line.status === 'cancelled' ||
        !parts.length ||
        seen.has(r.orderLineId) ||
        r.qty > max
      ) {
        throw new UnprocessableEntityException({
          code: 'RESTOCK_LINE_INVALID',
          message: !line
            ? 'That item isn’t on this order.'
            : !parts.length
              ? `${line.name ?? 'That item'} has nothing in stock to return.`
              : seen.has(r.orderLineId)
                ? 'The same item is in the request twice.'
                : `Only ${max} of ${line.name ?? 'that item'} can go back to stock.`,
          details: { orderLineId: r.orderLineId, maxQty: max },
        });
      }
      seen.add(r.orderLineId);
      planned.push({ line, qty: r.qty, parts });
    }
    return planned;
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
    },
  ): Promise<CatalogStockStateChange[]> {
    const planned = await this.plan(
      tx,
      restaurantId,
      input.orderId,
      input.requests,
    );
    if (!planned.length) return [];
    // The sale's own cost per (line, item): stock comes back at it.
    const sales = await tx.stockTransaction.findMany({
      where: {
        restaurantId,
        kind: 'sale',
        orderLineId: { in: planned.map((p) => p.line.id) },
      },
      select: {
        orderLineId: true,
        inventoryItemId: true,
        qtyBase: true,
        value: true,
      },
    });
    const costOf = (lineId: string, itemId: string): Decimal | null => {
      const rows = sales.filter(
        (s) => s.orderLineId === lineId && s.inventoryItemId === itemId,
      );
      const q = rows.reduce((a, r) => a.add(dec(r.qtyBase)), ZERO);
      const v = rows.reduce((a, r) => a.add(dec(r.value ?? 0)), ZERO);
      return q.isZero() ? null : roundCost(v.div(q));
    };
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
