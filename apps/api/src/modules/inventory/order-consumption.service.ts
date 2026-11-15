import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  CONSUMING_ORDER_STATUSES,
  consumptionPerUnit,
  dec,
  roundCost,
  ZERO,
  type Decimal,
  planReconcile,
  snapshotOf,
  type ConsumptionMenuItem,
  type ReconcileLine,
  type StockSnapshot,
} from 'src/lib/inventory';
import type { CatalogStockStateChange } from 'src/lib/events/inventory.events';
import { PRICING_COMBO_DEPTH, readPricingMenu } from 'src/modules/catalog';
import { loadInventoryFlags, type InventoryFlags } from './inventory-flags';
import { loadStockRecipes, recipeBookOf } from './recipe-book';
import { postMovements } from './stock-ledger';
import { ensureBrandVariantStockInTx } from './variant-stock-link';
import {
  aliasesForMissing,
  consumptionTargetOf,
  type ConsumptionTarget,
} from './consumption-aliases';
import {
  StockAvailabilityService,
  type KnownRecipes,
  type SellableLine,
  type SellableMenuItem,
} from './stock-availability.service';
import { MAX_RECIPE_DEPTH, type AvailabilityChannel } from '@ocopus/domain';

/** The fields of an order line (OrderItem JSON) consumption reads/writes. */
export interface ConsumableLine {
  id: string;
  menuItemId?: string | null;
  quantity: number;
  status: string;
  modifiers?: unknown;
  /** CAT-9: the variant sold; its recipe is an option recipe (`optionIdsOf`). */
  variantId?: string | null;
  /** Pinned per-unit consumption (set on first commit). */
  stock?: StockSnapshot | null;
  /** Sold over an out-of-stock state on POS (audited). */
  stockOverride?: boolean;
  /** Cancelled once the kitchen had started it (D3). */
  cancelledAfterPrep?: boolean;
  /** CQ-8: the cancelled part of a partial void: the line it was split off. */
  splitFrom?: string;
}

export interface ReconcileResult {
  /** Order lines with a new snapshot (the caller already wrote them back). */
  snapshotted: number;
  /** Ledger rows posted. */
  posted: number;
  /** Availability changes to emit after commit. */
  stockStates: CatalogStockStateChange[];
}

/**
 * `map` holds every item the recipe walk below can visit from these lines:
 * the lines' items and their combo components down to the walk's depth
 * (`MAX_RECIPE_DEPTH`). A set read shallower (or missing a part, e.g. an
 * archived component) is not trusted; the caller reads the lines instead.
 */
function coversWalk(
  map: ReadonlyMap<string, ConsumptionMenuItem>,
  lineItemIds: readonly string[],
): boolean {
  const seen = new Set<string>();
  const covered = (id: string, depth: number): boolean => {
    if (seen.has(id) || depth > MAX_RECIPE_DEPTH) return true;
    seen.add(id);
    const mi = map.get(id);
    if (!mi) return false;
    return (mi.comboComponents ?? []).every((c) =>
      covered(c.menuItemId, depth + 1),
    );
  };
  return lineItemIds.every((id) => covered(id, 0));
}

/** Where one order line's stock should stand, as the ledger plans it. */
function reconcileLineOf(
  l: ConsumableLine,
  at: { removed: boolean; orderConsumes: boolean; orderCancelled: boolean },
): ReconcileLine {
  // A served line stays eaten even if the order is cancelled after.
  const consumes =
    !at.removed &&
    ((at.orderConsumes && l.status !== 'cancelled') ||
      (at.orderCancelled && l.status === 'served'));
  return {
    id: l.id,
    quantity: Number(l.quantity) || 0,
    consumes,
    // The caller stamps `cancelledAfterPrep` on a cancelled or removed
    // line the kitchen had started (D3).
    wastedAfterPrep: !consumes && !!l.cancelledAfterPrep,
    // CQ-8: a cancelled part books its waste from the line it came from.
    splitFrom: l.splitFrom,
    snapshot: l.stock,
    stockOverride: !!l.stockOverride,
  };
}

const NOTHING: ReconcileResult = { snapshotted: 0, posted: 0, stockStates: [] };

/**
 * `reconcileOrderConsumption` (inventory-brief §8, BE-INV-07, BE-INV-32):
 * called inside the order's locked transaction after every write that
 * changes its lines or status. Idempotent by construction.
 */
@Injectable()
export class OrderConsumptionService {
  constructor(private readonly availability: StockAvailabilityService) {}

  /** The channel gate before an order write (auto-86, D5); see StockAvailabilityService. */
  checkLines(
    businessId: string,
    channel: AvailabilityChannel,
    lines: readonly SellableLine[],
    menuItems: ReadonlyMap<string, SellableMenuItem>,
    knownFlags?: InventoryFlags,
  ): Promise<{ overridden: number[] }> {
    return this.availability.checkLines(
      businessId,
      channel,
      lines,
      menuItems,
      knownFlags,
    );
  }

  /**
   * The catalog items lines to pin need: `known` when it covers every line
   * (CAT-6, no statement), else the lines' pricing menu from the catalog
   * rows (their items and combo components, `PRICING_COMBO_DEPTH` deep:
   * deeper than the walk below; one statement). Deleted (archived) and hidden items are
   * absent either way, as they were from the copy.
   */
  private static async menuItemsFor(
    tx: Prisma.TransactionClient,
    businessId: string,
    lineItemIds: readonly string[],
    known?: readonly ConsumptionMenuItem[],
  ): Promise<Map<string, ConsumptionMenuItem>> {
    if (known) {
      const map = new Map(known.map((mi) => [mi.id, mi]));
      if (coversWalk(map, lineItemIds)) return map;
    }
    const menu = await readPricingMenu(
      tx,
      businessId,
      lineItemIds,
      PRICING_COMBO_DEPTH,
    );
    return new Map(
      (menu.items as unknown as ConsumptionMenuItem[]).map((mi) => [mi.id, mi]),
    );
  }

  /**
   * ML-5: each line whose item today's menu no longer has but an alias
   * names, mapped to its brand item and options; the brand items are added
   * to `menuItems` (one read, only when there is such a line).
   */
  private async targetsFor(
    tx: Prisma.TransactionClient,
    businessId: string,
    lines: readonly ConsumableLine[],
    menuItems: Map<string, ConsumptionMenuItem>,
  ): Promise<Map<ConsumableLine, ConsumptionTarget>> {
    const aliases = await aliasesForMissing(
      tx,
      businessId,
      lines.map((l) => l.menuItemId ?? ''),
      menuItems,
    );
    const out = new Map<ConsumableLine, ConsumptionTarget>();
    if (!aliases.size) return out;
    const brandIds = [...new Set([...aliases.values()].map((a) => a.itemId))];
    const more = await OrderConsumptionService.menuItemsFor(
      tx,
      businessId,
      brandIds,
    );
    for (const [id, mi] of more) if (!menuItems.has(id)) menuItems.set(id, mi);
    for (const l of lines) {
      if (l.menuItemId && aliases.has(l.menuItemId)) {
        out.set(l, consumptionTargetOf(l, aliases));
      }
    }
    return out;
  }

  /**
   * `removed`: lines deleted from the order by this write (their consumption
   * is reversed, or turned into waste when they had been started).
   */
  async reconcile(
    tx: Prisma.TransactionClient,
    businessId: string,
    orderId: string,
    actor: { userId: string | null; name: string | null },
    removed: readonly ConsumableLine[] = [],
    /**
     * The business's flags when the caller read its row earlier in the same
     * request (perf PR 2: the order create reads the restaurant once).
     */
    knownFlags?: InventoryFlags,
    /**
     * CAT-6: the catalog items the caller already read for these lines in
     * the same request (the order create's pricing menu: the lines' items
     * and their combo components), so pinning needs no catalog read inside
     * the transaction. Used only when it holds every line to pin; else the
     * lines' pricing menu is read here (one statement, as before).
     */
    knownMenuItems?: readonly ConsumptionMenuItem[],
  ): Promise<ReconcileResult> {
    const flags = knownFlags ?? (await loadInventoryFlags(tx, businessId));
    const order = await tx.order.findFirst({
      where: { id: orderId, businessId },
      select: {
        status: true,
        items: true,
        timestamps: true,
        orderNumber: true,
        staffName: true,
        orderSource: true,
      },
    });
    if (!order) return NOTHING;
    const items = (order.items ?? []) as unknown as ConsumableLine[];
    const all = [...items, ...removed];
    const orderConsumes = CONSUMING_ORDER_STATUSES.includes(order.status);

    // Feature off / deduct off and nothing was ever taken: no reads, no writes.
    if (!flags.consumes && !all.some((l) => l.stock)) return NOTHING;

    // Pin a snapshot on every newly committed line (recipe version pinning).
    let snapshotted = 0;
    // The recipes pinned below, reused by the restate after the movements.
    let pinned: KnownRecipes | undefined;
    // An order completed (or recalled) before inventory pinned its lines was
    // deducted by the old completion path, or not at all while consumption
    // was off: never take its stock now.
    const legacyDone =
      order.status === 'completed' ||
      !!(order.timestamps as { recalledAt?: unknown } | null)?.recalledAt;
    if (flags.consumes && orderConsumes && !legacyDone) {
      const toPin = items.filter(
        (l) => !l.stock && l.status !== 'cancelled' && l.menuItemId,
      );
      if (toPin.length) {
        const menuItems = await OrderConsumptionService.menuItemsFor(
          tx,
          businessId,
          toPin.map((l) => l.menuItemId),
          knownMenuItems,
        );
        // ML-5 / CAT-8b: a line citing an item shared with all locations
        // (or adopted) since it was taken consumes as the brand item.
        const targets = await this.targetsFor(tx, businessId, toPin, menuItems);
        const targetOf = (l: ConsumableLine) =>
          targets.get(l) ?? consumptionTargetOf(l, new Map());
        // Combo components are recipe owners too.
        const ids = new Set<string>();
        const collect = (id: string, depth: number) => {
          if (ids.has(id) || depth > 3) return;
          ids.add(id);
          for (const c of menuItems.get(id)?.comboComponents ?? [])
            collect(c.menuItemId, depth + 1);
        };
        const optionIds = new Set<string>();
        for (const l of toPin) {
          const t = targetOf(l);
          collect(t.menuItemId, 0);
          for (const o of t.optionIds) optionIds.add(o);
        }
        const scope = { menuItemIds: [...ids], optionIds: [...optionIds] };
        pinned = {
          ...scope,
          recipes: await loadStockRecipes(tx, businessId, scope),
        };
        // RX-39: a brand variant sold here before it has a stock link gets
        // its stock item + recipe now, in this transaction, so the sale
        // deducts. Only variant lines without a recipe are looked at (one
        // statement; none when every sold variant is linked).
        const loaded = pinned.recipes;
        const unlinked = toPin
          .map(targetOf)
          .flatMap((t) =>
            t.variantId &&
            !loaded.some(
              (r) =>
                r.ownerType === 'catalog_option' &&
                r.menuItemId === t.menuItemId &&
                r.optionId === t.variantId,
            )
              ? [{ itemId: t.menuItemId, variantId: t.variantId }]
              : [],
          );
        if (unlinked.length) {
          const made = await ensureBrandVariantStockInTx(
            tx,
            businessId,
            unlinked,
            actor.userId,
          );
          if (made.linked) {
            pinned.recipes = await loadStockRecipes(tx, businessId, scope);
          }
        }
        const book = recipeBookOf(pinned.recipes);
        const now = new Date();
        for (const l of toPin) {
          l.stock = snapshotOf(
            consumptionPerUnit(
              {
                menuItemId: targetOf(l).menuItemId,
                optionIds: targetOf(l).optionIds,
              },
              menuItems,
              book,
            ),
            now,
          );
          snapshotted++;
        }
      }
    }

    const lines = all
      .filter((l) => l.stock)
      .map((l) =>
        reconcileLineOf(l, {
          removed: removed.includes(l),
          orderConsumes,
          orderCancelled: order.status === 'cancelled',
        }),
      );

    if (snapshotted) {
      await tx.order.updateMany({
        where: { id: orderId, businessId },
        data: { items: items as unknown as Prisma.InputJsonValue[] },
      });
    }
    if (!lines.length) return { ...NOTHING, snapshotted };

    const posted = await tx.stockTransaction.findMany({
      where: {
        businessId,
        orderLineId: { in: lines.map((l) => l.id) },
        // Refund restocks too: what went back on a refund is never
        // reversed a second time (BE-INV-19).
        kind: { in: ['sale', 'sale_reversal', 'waste', 'return_restock'] },
      },
      select: {
        orderLineId: true,
        inventoryItemId: true,
        kind: true,
        reasonCode: true,
        qtyBase: true,
        unitCostBase: true,
      },
    });
    // What each (line, ingredient) cost when it was sold, from the unit cost
    // stored on its sale rows (not re-derived from paisa-rounded values): a
    // cancelled sale comes back at that cost, not at today's average.
    const saleCost = new Map<string, { qty: Decimal; cost: Decimal }>();
    for (const p of posted) {
      if (p.kind !== 'sale') continue;
      const k = `${p.orderLineId}\u0000${p.inventoryItemId}`;
      const acc = saleCost.get(k) ?? { qty: ZERO, cost: ZERO };
      const q = dec(p.qtyBase);
      saleCost.set(k, {
        qty: acc.qty.add(q),
        cost: acc.cost.add(q.mul(dec(p.unitCostBase ?? 0))),
      });
    }
    const costOf = (lineId: string, itemId: string): Decimal | null => {
      const c = saleCost.get(`${lineId}\u0000${itemId}`);
      return c && !c.qty.isZero() ? roundCost(c.cost.div(c.qty)) : null;
    };
    const plan = planReconcile(
      lines,
      posted.map((p) => ({
        ...p,
        orderLineId: p.orderLineId!,
        qtyBase: dec(p.qtyBase),
      })),
      { allowNewConsumption: flags.consumes },
    );
    if (!plan.length) return { ...NOTHING, snapshotted };
    // A void-after-prep is a reversal and a waste of the same quantity: both
    // at the current average, so the pair nets to zero in value and leaves
    // the average where it was. Only a real return blends in at sale cost.
    const voided = new Set(
      plan
        .filter((r) => r.kind === 'waste')
        .map((r) => `${r.orderLineId}\u0000${r.inventoryItemId}`),
    );
    const isReturn = (r: { orderLineId: string; inventoryItemId: string }) =>
      !voided.has(`${r.orderLineId}\u0000${r.inventoryItemId}`);

    await postMovements(
      tx,
      businessId,
      plan.map((r) => ({
        inventoryItemId: r.inventoryItemId,
        kind: r.kind,
        qtyBase: r.qtyBase,
        unitCostBase:
          r.kind === 'sale_reversal' && isReturn(r)
            ? costOf(r.orderLineId, r.inventoryItemId)
            : null,
        keepLastCost: true,
        sourceType: 'order_line' as const,
        sourceId: r.orderLineId,
        orderId,
        orderLineId: r.orderLineId,
        recipeId: r.recipeId,
        recipeVersion: r.recipeVersion,
        reasonCode: r.reasonCode,
        reason:
          r.kind === 'sale'
            ? `Order ${order.orderNumber}`
            : r.kind === 'waste'
              ? `Void after prep · order ${order.orderNumber}`
              : `Returned · order ${order.orderNumber}`,
        stockOverride: r.stockOverride,
        performedById: actor.userId,
        performedBy:
          actor.name ??
          order.staffName ??
          (order.orderSource === 'customer_qr' || order.orderSource === 'online'
            ? 'Customer order'
            : 'System'),
      })),
    );

    const stockStates = flags.enabled
      ? await this.availability.recompute(
          tx,
          businessId,
          {
            inventoryItemIds: [...new Set(plan.map((r) => r.inventoryItemId))],
          },
          flags.settings.lowPortionThreshold,
          pinned,
        )
      : [];
    return { snapshotted, posted: plan.length, stockStates };
  }
}
