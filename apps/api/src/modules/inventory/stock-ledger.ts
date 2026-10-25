import {
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { STANDARD_UNITS, type StockMovementKind } from '@ocopus/domain';
import {
  dec,
  movementValue,
  roundCost,
  roundQty,
  type Decimal,
} from 'src/lib/inventory';

/**
 * The one writer of stock (inventory-brief §6.4, BE-INV-05, BE-INV-12).
 *
 * Every movement is an atomic SQL delta on `inventory_items.stock_base`
 * (`stock_base = stock_base + $delta … RETURNING`), so two writers never read
 * a number and write back a stale one; the weighted average is recomputed in
 * the same statement from the row's pre-update values (D10). Rows are
 * updated in inventory-id order so two transactions touching the same items
 * can't deadlock (V-03). The legacy columns (`current_stock`, `unit`,
 * `cost_per_unit`, `total_value`, `status`) are written in step for one
 * release. Then one `stock_transactions` row records the movement with the
 * cost it used, its value and the on-hand after it.
 *
 * The JSON `transactions`/`alerts` arrays are no longer written.
 *
 * Callers run this inside their own transaction (the order lock, a PO
 * receive, a manual movement).
 */

export interface MovementInput {
  inventoryItemId: string;
  kind: StockMovementKind;
  /** Signed base units: out < 0. */
  qtyBase: Decimal;
  /**
   * ₹ per base unit of an incoming movement (add, receive): updates the
   * weighted average and the last cost. Ignored for outgoing movements, which
   * are valued at the average at the moment of the movement.
   */
  unitCostBase?: Decimal | null;
  /**
   * Value an outgoing row at this cost instead of the current average (it
   * leaves the average alone): a void-after-prep waste is valued at the cost
   * its sale took, so the reversal and the waste net to zero.
   */
  valueCostBase?: Decimal | null;
  /**
   * A return at the cost it left with (sale reversal, refund restock): it
   * blends into the average but is not a purchase, so `last_cost_base` stays.
   */
  keepLastCost?: boolean;
  sourceType:
    | 'order_line'
    | 'po_receipt_line'
    | 'count_line'
    | 'production'
    | 'manual'
    // RX-09: `transfer_out` / `transfer_in` rows (source id = the line).
    | 'transfer_line';
  sourceId?: string | null;
  orderId?: string | null;
  orderLineId?: string | null;
  recipeId?: string | null;
  recipeVersion?: number | null;
  reasonCode?: string | null;
  /** Free text (note); also the legacy `reason`. */
  reason?: string | null;
  reference?: string | null;
  stockOverride?: boolean;
  /** Count lines: inside or outside the band (D13). */
  withinTolerance?: boolean | null;
  /** Count lines: the manager who posted the count. */
  approvedById?: string | null;
  performedById?: string | null;
  performedBy: string;
  idempotencyKey?: string | null;
  /** Refuse (422 STOCK_WOULD_GO_NEGATIVE) instead of going below zero. */
  floorAtZero?: boolean;
}

export interface PostedMovement {
  id: string;
  inventoryItemId: string;
  kind: StockMovementKind;
  qtyBase: Decimal;
  stockAfterBase: Decimal;
  unitCostBase: Decimal;
  value: Decimal;
}

/** Legacy `stock_transactions.type` for a ledger kind. */
const LEGACY_TYPE: Record<StockMovementKind, string> = {
  sale: 'remove',
  sale_reversal: 'add',
  waste: 'waste',
  receive: 'add',
  add: 'add',
  remove: 'remove',
  adjust: 'adjust',
  count_variance: 'adjust',
  production_in: 'add',
  production_out: 'remove',
  return_restock: 'add',
  transfer_out: 'remove',
  transfer_in: 'add',
  purchase_return: 'remove',
};

/** `display_unit` → base-per-display factor, as a SQL CASE (standard units only). */
const DISPLAY_FACTOR_SQL = Prisma.raw(
  `(CASE lower(i."display_unit") ${Object.entries(STANDARD_UNITS)
    .map(([u, s]) => `WHEN '${u}' THEN ${s.factor}::numeric`)
    .join(' ')} ELSE 1::numeric END)`,
);

/** On hand after the delta, from the row itself. */
const NEW_STOCK = Prisma.sql`(i."stock_base" + p.qty)`;
/** Weighted average after an incoming movement with a cost (D10). */
const NEW_AVG = Prisma.sql`(CASE WHEN p.cost IS NULL THEN i."avg_cost_base"
  ELSE round((greatest(i."stock_base", 0) * i."avg_cost_base" + p.qty * p.cost)
             / (greatest(i."stock_base", 0) + p.qty), 6) END)`;

interface UpdatedRow {
  stock_base: Prisma.Decimal;
  prev_stock: Prisma.Decimal;
  avg_cost_base: Prisma.Decimal;
}

export async function postMovements(
  tx: Prisma.TransactionClient,
  businessId: string,
  movements: readonly MovementInput[],
): Promise<PostedMovement[]> {
  const ordered = movements
    .map((m, i) => ({ m, i }))
    .filter(({ m }) => !m.qtyBase.isZero())
    .sort((a, b) =>
      a.m.inventoryItemId < b.m.inventoryItemId
        ? -1
        : a.m.inventoryItemId > b.m.inventoryItemId
          ? 1
          : a.i - b.i,
    );

  const posted: PostedMovement[] = [];
  for (const { m } of ordered) {
    const qty = roundQty(m.qtyBase).toFixed(3);
    const incoming = m.qtyBase.gt(0) && m.unitCostBase != null;
    const cost = incoming ? roundCost(m.unitCostBase!).toFixed(6) : null;

    // One statement, an atomic delta on the locked row. The parameters sit
    // in a constant CTE (`p`) so the fake db in the specs can read them; every
    // expression reads `i` itself, which Postgres re-evaluates against the
    // latest row version if a concurrent writer committed first (never a
    // value read before the lock). SET expressions see the pre-update row:
    // the average uses the old on hand and old average (§9.4).
    const rows = await tx.$queryRaw<UpdatedRow[]>(Prisma.sql`
      WITH p AS (
        SELECT ${m.inventoryItemId}::text AS id, ${businessId}::text AS rid,
               ${qty}::numeric AS qty, ${cost}::numeric AS cost,
               ${!!m.floorAtZero}::boolean AS floor,
               ${!!m.keepLastCost}::boolean AS keep_last
      )
      UPDATE "inventory_items" i SET
        "stock_base" = ${NEW_STOCK},
        "avg_cost_base" = ${NEW_AVG},
        "last_cost_base" = CASE WHEN p.keep_last THEN i."last_cost_base"
                                ELSE coalesce(p.cost, i."last_cost_base") END,
        "current_stock" = round(${NEW_STOCK} / ${DISPLAY_FACTOR_SQL}, 3),
        "total_value" = round(${NEW_STOCK} * ${NEW_AVG}, 2),
        "cost_per_unit" = round(${NEW_AVG} * ${DISPLAY_FACTOR_SQL}, 2),
        "status" = CASE
          WHEN i."is_active" = false THEN 'discontinued'
          WHEN ${NEW_STOCK} <= 0 THEN 'out_of_stock'
          WHEN ${NEW_STOCK} <= i."par_base" THEN 'low_stock'
          ELSE 'in_stock' END,
        "updated_at" = now()
      FROM p
      WHERE i."id" = p.id AND i."business_id" = p.rid
        AND (NOT p.floor OR ${NEW_STOCK} >= 0)
      RETURNING i."stock_base", i."stock_base" - p.qty AS prev_stock, i."avg_cost_base"`);

    if (rows.length !== 1) {
      if (m.floorAtZero) {
        const current = await tx.inventoryItem.findFirst({
          where: { id: m.inventoryItemId, businessId },
          select: { stockBase: true },
        });
        if (current) {
          throw new UnprocessableEntityException({
            code: 'STOCK_WOULD_GO_NEGATIVE',
            message:
              'There is less on hand than that. Count it first if the shelf has more.',
            details: {
              inventoryItemId: m.inventoryItemId,
              onHandBase: current.stockBase.toFixed(3),
            },
          });
        }
      }
      throw new NotFoundException('Inventory item not found');
    }

    const after = dec(rows[0].stock_base);
    const prev = dec(rows[0].prev_stock);
    // Outgoing rows are valued at the average at the moment (unchanged by
    // them); incoming rows at their own cost when given.
    const unitCost = incoming
      ? dec(cost!)
      : m.valueCostBase != null && m.qtyBase.lt(0)
        ? roundCost(m.valueCostBase)
        : dec(rows[0].avg_cost_base);
    const value = movementValue(qty, unitCost);

    const row = await tx.stockTransaction.create({
      data: {
        businessId,
        inventoryItemId: m.inventoryItemId,
        type: LEGACY_TYPE[m.kind],
        quantity: roundQty(m.qtyBase.abs()).toFixed(3),
        previousStock: prev.toFixed(3),
        newStock: after.toFixed(3),
        reason: m.reason ?? null,
        reference: m.reference ?? m.orderId ?? null,
        performedBy: m.performedBy,
        kind: m.kind,
        qtyBase: qty,
        stockAfterBase: after.toFixed(3),
        unitCostBase: unitCost.toFixed(6),
        value: value.toFixed(2),
        sourceType: m.sourceType,
        sourceId: m.sourceId ?? null,
        orderId: m.orderId ?? null,
        orderLineId: m.orderLineId ?? null,
        recipeId: m.recipeId ?? null,
        recipeVersion: m.recipeVersion ?? null,
        reasonCode: m.reasonCode ?? null,
        stockOverride: m.stockOverride ?? false,
        withinTolerance: m.withinTolerance ?? null,
        approvedById: m.approvedById ?? null,
        performedById: m.performedById ?? null,
        idempotencyKey: m.idempotencyKey ?? null,
      },
      select: { id: true },
    });

    posted.push({
      id: row.id,
      inventoryItemId: m.inventoryItemId,
      kind: m.kind,
      qtyBase: roundQty(m.qtyBase),
      stockAfterBase: after,
      unitCostBase: unitCost,
      value,
    });
  }
  return posted;
}
