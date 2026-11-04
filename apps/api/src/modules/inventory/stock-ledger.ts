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
import { touchAccounting } from 'src/lib/accounting';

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
    | 'transfer_line'
    // RX-05: a purchase bill line's `revalue` row (postRevaluations).
    | 'purchase_bill_line'
    // RX-06: a purchase return line's `purchase_return` row (postPurchaseReturns).
    | 'purchase_return_line'
    // RX-16: opening stock from a spreadsheet import (source id = the batch).
    | 'import';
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
  /**
   * RX-16: when the movement happened, if not now (opening stock is dated
   * on the opening balances' go-live day so the books count it there).
   */
  performedAt?: Date;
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
  revalue: 'adjust',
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
  const movementDocs = new Set<string>();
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
        ...(m.performedAt && { performedAt: m.performedAt }),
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
    // RX-29: a movement with no document of its own reaches the books as a
    // `stock_movement` (a manual row by its id, a production batch or an
    // import batch by the batch id its rows share); documents (orders, GRNs, transfers, counts)
    // enqueue themselves.
    if (m.sourceType === 'manual') movementDocs.add(row.id);
    else if (m.sourceType === 'production' || m.sourceType === 'import') {
      movementDocs.add(m.sourceId || row.id);
    }
  }
  if (movementDocs.size) {
    await touchAccounting(tx, {
      businessId,
      docType: 'stock_movement',
      docIds: [...movementDocs],
    });
  }
  return posted;
}

/** One stock revaluation (RX-05): move an item's stock value by `amount`. */
export interface RevaluationInput {
  inventoryItemId: string;
  /** Signed ₹ (2 dp) added to the stock value; the quantity is unchanged. */
  amount: Decimal;
  sourceType: 'purchase_bill_line';
  sourceId: string;
  reason: string;
  reference?: string | null;
  performedById?: string | null;
  performedBy: string;
}

interface RevaluedRow {
  stock_base: Prisma.Decimal;
  avg_cost_base: Prisma.Decimal;
}

/**
 * Move stock value without moving stock (RX-05: a purchase bill priced
 * differently from the receipt while the goods are still on hand). For each
 * item, under the row lock the caller already holds (`lockItemsForRevaluation`):
 * `avg = round((on hand × avg + amount) ÷ on hand, 6)`, and one
 * `stock_transactions` row of kind `revalue` with quantity 0 and `value` =
 * the amount exactly. The average is the exact weighted average of the new
 * value, to its 6 dp scale; the stock value it implies can differ from the
 * old value + amount by at most on hand × ₹0.0000005 (sub-paisa for any
 * realistic quantity). The caller decides the amount (never more negative
 * than the value on hand, and only while on hand > 0); an item with nothing
 * on hand is refused here as a caller bug.
 */
export async function postRevaluations(
  tx: Prisma.TransactionClient,
  businessId: string,
  revaluations: readonly RevaluationInput[],
): Promise<PostedMovement[]> {
  const ordered = revaluations
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => !r.amount.isZero())
    .sort((a, b) =>
      a.r.inventoryItemId < b.r.inventoryItemId
        ? -1
        : a.r.inventoryItemId > b.r.inventoryItemId
          ? 1
          : a.i - b.i,
    );
  const posted: PostedMovement[] = [];
  for (const { r } of ordered) {
    const amount = r.amount.toFixed(2);
    const rows = await tx.$queryRaw<RevaluedRow[]>(Prisma.sql`
      WITH p AS (
        SELECT ${r.inventoryItemId}::text AS id, ${businessId}::text AS rid,
               ${amount}::numeric AS amount
      )
      UPDATE "inventory_items" i SET
        "avg_cost_base" = round((i."stock_base" * i."avg_cost_base" + p.amount)
                                / i."stock_base", 6),
        "total_value" = round(i."stock_base" * round((i."stock_base" * i."avg_cost_base"
                                + p.amount) / i."stock_base", 6), 2),
        "cost_per_unit" = round(round((i."stock_base" * i."avg_cost_base" + p.amount)
                                / i."stock_base", 6) * ${DISPLAY_FACTOR_SQL}, 2),
        "updated_at" = now()
      FROM p
      WHERE i."id" = p.id AND i."business_id" = p.rid AND i."stock_base" > 0
        AND i."stock_base" * i."avg_cost_base" + p.amount >= 0
      RETURNING i."stock_base", i."avg_cost_base"`);
    if (rows.length !== 1) {
      // The caller splits on locked numbers, so this is a guard, not a path.
      throw new UnprocessableEntityException({
        code: 'STOCK_WOULD_GO_NEGATIVE',
        message:
          'This would take the stock value below zero. Count the item, then try again.',
        details: { inventoryItemId: r.inventoryItemId, field: 'value' },
      });
    }
    const stock = dec(rows[0].stock_base);
    const avg = dec(rows[0].avg_cost_base);
    const row = await tx.stockTransaction.create({
      data: {
        businessId,
        inventoryItemId: r.inventoryItemId,
        type: LEGACY_TYPE.revalue,
        quantity: '0',
        previousStock: stock.toFixed(3),
        newStock: stock.toFixed(3),
        reason: r.reason,
        reference: r.reference ?? null,
        performedBy: r.performedBy,
        kind: 'revalue',
        qtyBase: '0',
        stockAfterBase: stock.toFixed(3),
        unitCostBase: avg.toFixed(6),
        value: amount,
        sourceType: r.sourceType,
        sourceId: r.sourceId,
        performedById: r.performedById ?? null,
      },
      select: { id: true },
    });
    posted.push({
      id: row.id,
      inventoryItemId: r.inventoryItemId,
      kind: 'revalue',
      qtyBase: dec(0),
      stockAfterBase: stock,
      unitCostBase: avg,
      value: dec(amount),
    });
  }
  return posted;
}

/** One item sent back to the supplier (RX-06): `qtyBase` out at `value`. */
export interface PurchaseReturnMovementInput {
  inventoryItemId: string;
  /** Base units leaving stock (> 0). */
  qtyBase: Decimal;
  /** ₹ (2 dp, ≥ 0) the goods leave stock at, decided by the caller. */
  value: Decimal;
  sourceId: string;
  reason: string;
  reference?: string | null;
  performedById?: string | null;
  performedBy: string;
}

/**
 * Send goods back to the supplier at a value the caller decided (RX-06: the
 * cost they entered stock at plus the bill's revaluation share, or the moving
 * average without a bill), under the row lock the caller already holds
 * (`lockItemsForRevaluation`). Unlike `postMovements`, whose outgoing rows
 * leave the average alone, the rest of the stock keeps the rest of the value:
 * `avg = round((on hand × avg − value) ÷ (on hand − qty), 6)` (unchanged when
 * nothing is left), as a return to the vendor is valued under a moving
 * average. One `stock_transactions` row of kind `purchase_return`, quantity
 * `−qty`, `value` = `−value` exactly. The caller never asks for more than is
 * on hand nor more value than the stock holds (it splits on the locked
 * numbers); this refuses both as a guard (422).
 */
export async function postPurchaseReturns(
  tx: Prisma.TransactionClient,
  businessId: string,
  returns: readonly PurchaseReturnMovementInput[],
): Promise<PostedMovement[]> {
  const ordered = returns
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => r.qtyBase.gt(0))
    .sort((a, b) =>
      a.r.inventoryItemId < b.r.inventoryItemId
        ? -1
        : a.r.inventoryItemId > b.r.inventoryItemId
          ? 1
          : a.i - b.i,
    );
  const posted: PostedMovement[] = [];
  for (const { r } of ordered) {
    const qty = roundQty(r.qtyBase).toFixed(3);
    const value = r.value.toFixed(2);
    // The average of what stays; a residue below a paisa (the 6 dp average)
    // is tolerated by the value guard.
    const rows = await tx.$queryRaw<UpdatedRow[]>(Prisma.sql`
      WITH p AS (
        SELECT ${r.inventoryItemId}::text AS id, ${businessId}::text AS rid,
               ${qty}::numeric AS qty, ${value}::numeric AS value
      ), n AS (
        SELECT i."id",
               (i."stock_base" - p.qty) AS stock,
               (CASE WHEN i."stock_base" - p.qty > 0
                     THEN round((i."stock_base" * i."avg_cost_base" - p.value)
                                / (i."stock_base" - p.qty), 6)
                     ELSE i."avg_cost_base" END) AS avg
          FROM "inventory_items" i, p
         WHERE i."id" = p.id AND i."business_id" = p.rid
      )
      UPDATE "inventory_items" i SET
        "stock_base" = n.stock,
        "avg_cost_base" = n.avg,
        "current_stock" = round(n.stock / ${DISPLAY_FACTOR_SQL}, 3),
        "total_value" = round(n.stock * n.avg, 2),
        "cost_per_unit" = round(n.avg * ${DISPLAY_FACTOR_SQL}, 2),
        "status" = CASE
          WHEN i."is_active" = false THEN 'discontinued'
          WHEN n.stock <= 0 THEN 'out_of_stock'
          WHEN n.stock <= i."par_base" THEN 'low_stock'
          ELSE 'in_stock' END,
        "updated_at" = now()
      FROM p, n
      WHERE i."id" = p.id AND i."business_id" = p.rid AND n."id" = i."id"
        AND i."stock_base" - p.qty >= 0
        AND i."stock_base" * i."avg_cost_base" - p.value > -0.01
      RETURNING i."stock_base", i."stock_base" + p.qty AS prev_stock, i."avg_cost_base"`);
    if (rows.length !== 1) {
      throw new UnprocessableEntityException({
        code: 'STOCK_WOULD_GO_NEGATIVE',
        message:
          'There is less on hand than that to send back. Count it first if the shelf has more.',
        details: { inventoryItemId: r.inventoryItemId },
      });
    }
    const after = dec(rows[0].stock_base);
    const prev = dec(rows[0].prev_stock);
    const out = dec(value);
    const unitCost = roundCost(out.div(dec(qty)));
    const row = await tx.stockTransaction.create({
      data: {
        businessId,
        inventoryItemId: r.inventoryItemId,
        type: LEGACY_TYPE.purchase_return,
        quantity: qty,
        previousStock: prev.toFixed(3),
        newStock: after.toFixed(3),
        reason: r.reason,
        reference: r.reference ?? null,
        performedBy: r.performedBy,
        kind: 'purchase_return',
        qtyBase: dec(qty).negated().toFixed(3),
        stockAfterBase: after.toFixed(3),
        unitCostBase: unitCost.toFixed(6),
        value: out.negated().toFixed(2),
        sourceType: 'purchase_return_line',
        sourceId: r.sourceId,
        performedById: r.performedById ?? null,
      },
      select: { id: true },
    });
    posted.push({
      id: row.id,
      inventoryItemId: r.inventoryItemId,
      kind: 'purchase_return',
      qtyBase: dec(qty).negated(),
      stockAfterBase: after,
      unitCostBase: unitCost,
      value: out.negated(),
    });
  }
  return posted;
}

/**
 * Lock the items a revaluation will touch (`FOR UPDATE`, in id order, the
 * order every stock writer takes) and read their on hand and average, so the
 * caller splits a bill's variance on numbers no one else can move first.
 */
export async function lockItemsForRevaluation(
  tx: Prisma.TransactionClient,
  businessId: string,
  inventoryItemIds: readonly string[],
): Promise<
  Map<string, { stockBase: Decimal; avgCostBase: Decimal; trackStock: boolean }>
> {
  const ids = [...new Set(inventoryItemIds)].sort();
  const out = new Map<
    string,
    { stockBase: Decimal; avgCostBase: Decimal; trackStock: boolean }
  >();
  if (ids.length === 0) return out;
  const rows = await tx.$queryRaw<
    Array<{
      id: string;
      stock_base: Prisma.Decimal;
      avg_cost_base: Prisma.Decimal;
      track_stock: boolean;
    }>
  >(Prisma.sql`
    SELECT "id", "stock_base", "avg_cost_base", "track_stock"
      FROM "inventory_items"
     WHERE "business_id" = ${businessId} AND "id" IN (${Prisma.join(ids)})
     ORDER BY "id"
       FOR UPDATE`);
  for (const r of rows) {
    out.set(r.id, {
      stockBase: dec(r.stock_base),
      avgCostBase: dec(r.avg_cost_base),
      trackStock: r.track_stock,
    });
  }
  return out;
}
