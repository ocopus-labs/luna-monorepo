import { Prisma } from '@prisma/client';
import { dec, roundQty, ZERO, type Decimal, type DecimalLike } from './units';
import type { ConsumptionPart } from './consumption';

/**
 * The order-line stock ledger (inventory-brief §8, BE-INV-07). Pure.
 *
 * Each order line carries a **snapshot** of what one unit of it takes from
 * stock, pinned the first time the line is committed (recipe version
 * pinning: a recipe edited mid-service changes new lines only). On every
 * order write the desired consumption per (line, ingredient) is compared with
 * the ledger rows already posted for that line, and only the difference is
 * posted. Running it twice posts nothing the second time.
 *
 *  - committed line (order active or later, line not cancelled):
 *      sale net = −(per-unit × quantity)
 *  - cancelled / removed before the kitchen started: sale net = 0 (stock
 *    comes back as `sale_reversal`)
 *  - cancelled / removed after it was preparing or ready: sale net = 0 and
 *    the same quantity is `waste` (`void_after_prep`), so stock is unchanged
 *    and the wastage log shows it with the order
 *  - consumption switched off (feature or `deductFromSales`): nothing new is
 *    taken, but reversals of what was already taken still post, so turning
 *    the feature back on doesn't leave stock drifted
 */

/** The snapshot stored on an order line (`OrderItem.stock`). */
export interface StockSnapshot {
  /** Per-unit parts; empty = the line has no recipe (pinned as such). */
  parts: Array<{
    inventoryItemId: string;
    /** Gross base units per unit of the line, as a decimal string. */
    qtyBase: string;
    recipeId: string | null;
    recipeVersion: number | null;
  }>;
  /** Pinned at (ISO). */
  at: string;
}

export function snapshotOf(
  parts: readonly ConsumptionPart[],
  at: Date,
): StockSnapshot {
  return {
    parts: parts.map((p) => ({
      inventoryItemId: p.inventoryItemId,
      // Kept at 6 dp so the per-row rounding to 3 dp happens once, on the
      // line total (100 g at 90 % × 7 = 777.778 g, not 7 × 111.111).
      qtyBase: p.qtyBase.toDecimalPlaces(6).toFixed(),
      recipeId: p.recipeId,
      recipeVersion: p.recipeVersion,
    })),
    at: at.toISOString(),
  };
}

export interface ReconcileLine {
  id: string;
  quantity: number;
  /** Should this line be consuming right now? */
  consumes: boolean;
  /** Cancelled/removed after the kitchen started on it (D3). */
  wastedAfterPrep: boolean;
  /**
   * CQ-8: the cancelled part of a partial void, split off this line id. It
   * has no rows of its own: the line it came from posted the sale for every
   * unit and gives the part's units back when it reconciles at the rest, so
   * a part wasted after prep books its own units as waste (only when that
   * line had posted a sale for the ingredient, as a whole void does).
   */
  splitFrom?: string;
  snapshot: StockSnapshot | null | undefined;
  stockOverride?: boolean;
}

/** Sums of rows already posted for one (line, ingredient). */
export interface PostedRow {
  orderLineId: string;
  inventoryItemId: string;
  kind: string;
  reasonCode: string | null;
  qtyBase: DecimalLike;
}

export interface PlannedRow {
  orderLineId: string;
  inventoryItemId: string;
  kind: 'sale' | 'sale_reversal' | 'waste';
  /** Signed: out < 0. */
  qtyBase: Decimal;
  reasonCode: string | null;
  recipeId: string | null;
  recipeVersion: number | null;
  stockOverride: boolean;
}

export const VOID_AFTER_PREP = 'void_after_prep';

/**
 * Rows to post so the ledger matches the lines. `allowNewConsumption` false
 * (feature off / deductFromSales off): only reversals.
 */
/** What a (line, ingredient) has posted so far. */
interface PostedSums {
  postedSale: Decimal;
  postedWaste: Decimal;
  /** Already back on the shelf through a refund (BE-INV-19). */
  back: Decimal;
}

/**
 * Where the (line, ingredient) should stand: its sale and its waste.
 * `parentSold` (CQ-8): the line a cancelled part was split off posted a sale
 * for this ingredient.
 */
function desiredFor(
  line: ReconcileLine,
  perUnit: Decimal,
  posted: PostedSums,
  opts: { allowNewConsumption: boolean; parentSold: boolean },
): { desiredSale: Decimal; desiredWaste: Decimal } {
  const { postedSale, postedWaste, back } = posted;
  const used = roundQty(perUnit.mul(line.quantity)).neg();
  if (line.consumes) {
    const sale = Prisma.Decimal.min(used, back.neg());
    // Never take more than was already taken.
    return {
      desiredSale: opts.allowNewConsumption
        ? sale
        : Prisma.Decimal.max(sale, postedSale),
      desiredWaste: ZERO,
    };
  }
  if (line.wastedAfterPrep && line.splitFrom) {
    // CQ-8: the part's own units, as waste; its line gave them back.
    return { desiredSale: ZERO, desiredWaste: opts.parentSold ? used : ZERO };
  }
  if (line.wastedAfterPrep) {
    // What the line used (less what a refund returned) stays used, now
    // booked as waste.
    return {
      desiredSale: back.neg(),
      desiredWaste: Prisma.Decimal.min(
        ZERO,
        postedSale.add(back).add(postedWaste),
      ),
    };
  }
  return { desiredSale: back.neg(), desiredWaste: ZERO };
}

export function planReconcile(
  lines: readonly ReconcileLine[],
  posted: readonly PostedRow[],
  opts: { allowNewConsumption: boolean },
): PlannedRow[] {
  const key = (l: string, i: string) => `${l}\u0000${i}`;
  const sale = new Map<string, Decimal>();
  // CQ-8: (line, ingredient) pairs that ever posted a sale.
  const sold = new Set<string>();
  const waste = new Map<string, Decimal>();
  const restocked = new Map<string, Decimal>();
  for (const row of posted) {
    const k = key(row.orderLineId, row.inventoryItemId);
    if (row.kind === 'sale' || row.kind === 'sale_reversal') {
      sale.set(k, (sale.get(k) ?? ZERO).add(dec(row.qtyBase)));
      if (row.kind === 'sale') sold.add(k);
    } else if (row.kind === 'waste' && row.reasonCode === VOID_AFTER_PREP) {
      waste.set(k, (waste.get(k) ?? ZERO).add(dec(row.qtyBase)));
    } else if (row.kind === 'return_restock') {
      restocked.set(k, (restocked.get(k) ?? ZERO).add(dec(row.qtyBase)));
    }
  }

  const out: PlannedRow[] = [];
  for (const line of lines) {
    const parts = line.snapshot?.parts ?? [];
    const ingredients = new Map<
      string,
      {
        perUnit: Decimal;
        recipeId: string | null;
        recipeVersion: number | null;
      }
    >();
    for (const p of parts) {
      ingredients.set(p.inventoryItemId, {
        perUnit: dec(p.qtyBase),
        recipeId: p.recipeId,
        recipeVersion: p.recipeVersion,
      });
    }
    // Rows posted against an ingredient the snapshot no longer lists (it
    // can't change after pinning, but a hand-edited line could) are reversed.
    for (const row of posted) {
      if (
        row.orderLineId === line.id &&
        !ingredients.has(row.inventoryItemId)
      ) {
        ingredients.set(row.inventoryItemId, {
          perUnit: ZERO,
          recipeId: null,
          recipeVersion: null,
        });
      }
    }

    for (const [inventoryItemId, ing] of ingredients) {
      const k = key(line.id, inventoryItemId);
      const postedSale = sale.get(k) ?? ZERO;
      const postedWaste = waste.get(k) ?? ZERO;
      // Already back on the shelf through a refund (BE-INV-19): those units
      // stay sold-then-returned, so a later cancel or a lower quantity never
      // returns them a second time.
      const back = restocked.get(k) ?? ZERO;

      const { desiredSale, desiredWaste } = desiredFor(
        line,
        ing.perUnit,
        { postedSale, postedWaste, back },
        {
          allowNewConsumption: opts.allowNewConsumption,
          parentSold:
            !!line.splitFrom && sold.has(key(line.splitFrom, inventoryItemId)),
        },
      );

      const base = {
        orderLineId: line.id,
        inventoryItemId,
        recipeId: ing.recipeId,
        recipeVersion: ing.recipeVersion,
        stockOverride: !!line.stockOverride,
      };
      const saleDelta = desiredSale.sub(postedSale);
      if (!saleDelta.isZero()) {
        out.push({
          ...base,
          kind: saleDelta.lt(0) ? 'sale' : 'sale_reversal',
          qtyBase: saleDelta,
          reasonCode: null,
        });
      }
      const wasteDelta = desiredWaste.sub(postedWaste);
      if (!wasteDelta.isZero()) {
        out.push({
          ...base,
          kind: 'waste',
          qtyBase: wasteDelta,
          reasonCode: VOID_AFTER_PREP,
        });
      }
    }
  }
  return out;
}

/** Statuses at which a line has been started by the kitchen (D3). */
export const PREPARED_LINE_STATUSES: readonly string[] = [
  'preparing',
  'ready',
  'served',
];

/** Order statuses whose lines are committed (D2): consumed. */
export const CONSUMING_ORDER_STATUSES: readonly string[] = [
  'active',
  'preparing',
  'ready',
  'serving',
  'completed',
];
