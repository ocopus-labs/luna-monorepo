import { Prisma } from '@prisma/client';
import type { BaseUnit } from '@ocopus/domain';
import {
  dec,
  movementValue,
  roundCost,
  roundMoney,
  unitFactor,
  type Decimal,
} from 'src/lib/inventory';
import type { MovementInput } from 'src/modules/inventory';
import {
  flagDuplicates,
  num,
  text,
  type ImportRecord,
  type RowIssue,
} from './import-records';
import type { RowOutcome } from './import-items';

/**
 * RX-16: opening stock per outlet at cost. Each row names a stock item of
 * this outlet by SKU (any case) or barcode and brings a quantity (in the
 * item's display unit) and a unit cost, or a line value the cost is
 * derived from. Posted as one `add` movement per item (`source_type =
 * 'import'`, one source id per batch, so the books get one "stock added
 * without a purchase" entry per batch, which the RX-45 opening wizard then
 * moves into equity). Idempotent: an item gets at most one imported
 * opening (`idempotency_key = import-opening:<item id>`); the same file
 * again is all skips.
 */

export interface StockItemRow {
  id: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  isActive: boolean;
  baseUnit: string;
  displayUnit: string;
}

/** What the planner needs from the database (read-only). */
export interface StockLookups {
  items: readonly StockItemRow[];
  /** Item ids that already have an imported opening. */
  opened: ReadonlySet<string>;
  /** Names this outlet answers to in an "Outlet" column (lower case). */
  outletNames: ReadonlySet<string>;
}

export interface PlannedMovement {
  line: number;
  inventoryItemId: string;
  qtyBase: Decimal;
  unitCostBase: Decimal;
  value: Decimal;
}

export interface StockPlan {
  outcomes: RowOutcome[];
  movements: PlannedMovement[];
  /** Σ value of the rows that will post (2 dp). */
  value: Decimal;
}

export const openingKey = (inventoryItemId: string) =>
  `import-opening:${inventoryItemId}`;

/**
 * Base units per display unit (a standard unit of the item's family; a
 * piece-counted or custom-unit item counts in base units).
 */
function factorOf(item: StockItemRow): Decimal {
  return unitFactor(item.displayUnit, item.baseUnit as BaseUnit) ?? dec(1);
}

/** The SKUs and barcodes of a batch, for the one lookup. */
export function stockCodes(records: readonly ImportRecord[]) {
  const skus = new Set<string>();
  const barcodes = new Set<string>();
  for (const r of records) {
    const sku = text(r, 'sku');
    const barcode = text(r, 'barcode');
    if (sku) skus.add(sku.toLowerCase());
    if (barcode) barcodes.add(barcode);
  }
  return { skus: [...skus], barcodes: [...barcodes] };
}

function rowIssues(r: ImportRecord): RowIssue[] {
  const issues = [...r.issues];
  if (!text(r, 'sku') && !text(r, 'barcode')) {
    issues.push({ code: 'required', field: 'sku' });
  }
  const qty = num(r, 'quantity');
  if (qty !== null && qty <= 0) {
    issues.push({ code: 'qty_not_positive', field: 'quantity' });
  }
  const cost = num(r, 'unitCost');
  const value = num(r, 'value');
  const costCellBad = r.issues.some(
    (i) => i.field === 'unitCost' || i.field === 'value',
  );
  if (cost === null && value === null && !costCellBad) {
    issues.push({ code: 'cost_missing', field: 'unitCost' });
  }
  for (const [field, v] of [
    ['unitCost', cost],
    ['value', value],
  ] as const) {
    if (v !== null && v < 0) issues.push({ code: 'negative', field });
  }
  // Both given: they must agree to the paisa (the cost is what posts).
  if (cost !== null && value !== null && qty !== null && qty > 0) {
    const diff = dec(cost).mul(qty).sub(value).abs();
    if (diff.gt('0.01')) {
      issues.push({ code: 'value_mismatch', field: 'value' });
    }
  }
  return issues;
}

/** Whole-file checks: an item named twice. */
export function prepareStockRows(records: readonly ImportRecord[]): void {
  flagDuplicates(records, (r) => text(r, 'sku') ?? text(r, 'barcode'), 'sku');
}

/** Plan opening stock rows against the outlet's stock items. Pure. */
export function planStockRows(
  records: readonly ImportRecord[],
  lookups: StockLookups,
): StockPlan {
  const bySku = new Map<string, StockItemRow>();
  const byBarcode = new Map<string, StockItemRow>();
  for (const i of lookups.items) {
    if (i.sku) bySku.set(i.sku.toLowerCase(), i);
    if (i.barcode) byBarcode.set(i.barcode, i);
  }
  const outcomes: RowOutcome[] = [];
  const movements: PlannedMovement[] = [];
  const seenItems = new Map<string, number>();
  let total = dec(0);
  for (const r of records) {
    const label = text(r, 'sku') ?? text(r, 'barcode') ?? '';
    const outlet = text(r, 'outlet');
    if (outlet && !lookups.outletNames.has(outlet.toLowerCase())) {
      outcomes.push({
        line: r.line,
        label,
        action: 'skip',
        issues: [{ code: 'other_outlet', field: 'outlet', params: { outlet } }],
      });
      continue;
    }
    const issues = rowIssues(r);
    const sku = text(r, 'sku');
    const barcode = text(r, 'barcode');
    const item =
      (sku ? bySku.get(sku.toLowerCase()) : undefined) ??
      (barcode ? byBarcode.get(barcode) : undefined);
    if (!issues.length && !item) {
      issues.push({
        code: 'stock_item_missing',
        field: sku ? 'sku' : 'barcode',
      });
    }
    if (!issues.length && item && !item.isActive) {
      issues.push({ code: 'stock_item_unusable', field: 'sku' });
    }
    if (!issues.length && item && seenItems.has(item.id)) {
      issues.push({
        code: 'duplicate_in_file',
        field: 'sku',
        params: { line: seenItems.get(item.id) },
      });
    }
    if (issues.length || !item) {
      outcomes.push({ line: r.line, label, action: 'error', issues });
      continue;
    }
    seenItems.set(item.id, r.line);
    const rowLabel = item.name;
    if (lookups.opened.has(item.id)) {
      outcomes.push({
        line: r.line,
        label: rowLabel,
        action: 'skip',
        issues: [{ code: 'opening_exists' }],
      });
      continue;
    }
    const qty = num(r, 'quantity');
    const factor = factorOf(item);
    const qtyBase = dec(qty).mul(factor);
    const cost = num(r, 'unitCost');
    const unitCostBase = roundCost(
      cost !== null ? dec(cost).div(factor) : dec(num(r, 'value')).div(qtyBase),
    );
    const value = movementValue(qtyBase, unitCostBase);
    total = total.add(value);
    movements.push({
      line: r.line,
      inventoryItemId: item.id,
      qtyBase,
      unitCostBase,
      value,
    });
    outcomes.push({
      line: r.line,
      label: rowLabel,
      action: 'create',
      issues: [],
    });
  }
  return { outcomes, movements, value: roundMoney(total) };
}

/** The movements of a plan for `postMovements` (one source id for the batch). */
export function openingMovements(
  plan: StockPlan,
  batchId: string,
  actor: { userId: string; name: string },
  /** As on the opening balances' go-live day (absent: now). */
  performedAt?: Date,
): MovementInput[] {
  return plan.movements.map((m) => ({
    ...(performedAt && { performedAt }),
    inventoryItemId: m.inventoryItemId,
    kind: 'add',
    qtyBase: m.qtyBase,
    unitCostBase: m.unitCostBase,
    sourceType: 'import',
    sourceId: batchId,
    reason: 'Opening stock (import)',
    performedById: actor.userId,
    performedBy: actor.name,
    idempotencyKey: openingKey(m.inventoryItemId),
  }));
}

/** The stock items a batch names (SKU any case, or barcode), in one statement. */
export function stockItemsSql(
  businessId: string,
  codes: { skus: string[]; barcodes: string[] },
): Prisma.Sql {
  return Prisma.sql`
    SELECT "id", "name", "sku", "barcode", "is_active" AS "isActive",
           "base_unit" AS "baseUnit", "display_unit" AS "displayUnit"
      FROM "inventory_items"
     WHERE "business_id" = ${businessId}
       AND (lower("sku") = ANY(${codes.skus}::text[])
            OR "barcode" = ANY(${codes.barcodes}::text[]))`;
}
