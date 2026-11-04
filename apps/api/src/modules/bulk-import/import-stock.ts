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

type RowCheck = (r: ImportRecord) => RowIssue | RowIssue[] | null;

const isPositive = (n: number | null) => n !== null && n > 0;

const noCode: RowCheck = (r) =>
  text(r, 'sku') || text(r, 'barcode')
    ? null
    : { code: 'required', field: 'sku' };

const qtyNotPositive: RowCheck = (r) => {
  const qty = num(r, 'quantity');
  return qty === null || qty > 0
    ? null
    : { code: 'qty_not_positive', field: 'quantity' };
};

/** No cost and no value (unless the cell was there but unreadable: reported already). */
const costMissing: RowCheck = (r) => {
  const given = num(r, 'unitCost') !== null || num(r, 'value') !== null;
  const reported = r.issues.some(
    (i) => i.field === 'unitCost' || i.field === 'value',
  );
  return given || reported ? null : { code: 'cost_missing', field: 'unitCost' };
};

const negatives: RowCheck = (r) =>
  (['unitCost', 'value'] as const)
    .filter((field) => (num(r, field) ?? 0) < 0)
    .map((field): RowIssue => ({ code: 'negative', field }));

/** Both given: they must agree to the paisa (the cost is what posts). */
const valueMismatch: RowCheck = (r) => {
  const cost = num(r, 'unitCost');
  const value = num(r, 'value');
  const qty = num(r, 'quantity');
  const both = [cost, value].every((v) => v !== null);
  if (!both || !isPositive(qty)) return null;
  const diff = dec(cost).mul(qty).sub(value).abs();
  return diff.gt('0.01') ? { code: 'value_mismatch', field: 'value' } : null;
};

const ROW_CHECKS: readonly RowCheck[] = [
  noCode,
  qtyNotPositive,
  costMissing,
  negatives,
  valueMismatch,
];

function rowIssues(r: ImportRecord): RowIssue[] {
  return [...r.issues, ...ROW_CHECKS.flatMap((check) => check(r) ?? [])];
}

/** Whole-file checks: an item named twice. */
export function prepareStockRows(records: readonly ImportRecord[]): void {
  flagDuplicates(records, (r) => text(r, 'sku') ?? text(r, 'barcode'), 'sku');
}

/** The posting of one row that names a usable item. */
function movementOf(r: ImportRecord, item: StockItemRow): PlannedMovement {
  const factor = factorOf(item);
  const qtyBase = dec(num(r, 'quantity')).mul(factor);
  const cost = num(r, 'unitCost');
  const unitCostBase = roundCost(
    cost !== null ? dec(cost).div(factor) : dec(num(r, 'value')).div(qtyBase),
  );
  return {
    line: r.line,
    inventoryItemId: item.id,
    qtyBase,
    unitCostBase,
    value: movementValue(qtyBase, unitCostBase),
  };
}

class StockPlanner {
  readonly outcomes: RowOutcome[] = [];
  readonly movements: PlannedMovement[] = [];
  private total = dec(0);
  private readonly bySku = new Map<string, StockItemRow>();
  private readonly byBarcode = new Map<string, StockItemRow>();
  private readonly seen = new Map<string, number>();

  constructor(private readonly lookups: StockLookups) {
    for (const i of lookups.items) {
      if (i.sku) this.bySku.set(i.sku.toLowerCase(), i);
      if (i.barcode) this.byBarcode.set(i.barcode, i);
    }
  }

  get value() {
    return roundMoney(this.total);
  }

  private itemOf(r: ImportRecord): StockItemRow | undefined {
    const sku = text(r, 'sku');
    const barcode = text(r, 'barcode');
    return (
      (sku ? this.bySku.get(sku.toLowerCase()) : undefined) ??
      (barcode ? this.byBarcode.get(barcode) : undefined)
    );
  }

  /** Why a row that passed its own checks still can't post. */
  private itemIssue(
    r: ImportRecord,
    item: StockItemRow | undefined,
  ): RowIssue | null {
    if (!item) {
      return {
        code: 'stock_item_missing',
        field: text(r, 'sku') ? 'sku' : 'barcode',
      };
    }
    if (!item.isActive) return { code: 'stock_item_unusable', field: 'sku' };
    const first = this.seen.get(item.id);
    return first === undefined
      ? null
      : { code: 'duplicate_in_file', field: 'sku', params: { line: first } };
  }

  private otherOutlet(r: ImportRecord): string | null {
    const outlet = text(r, 'outlet');
    return outlet && !this.lookups.outletNames.has(outlet.toLowerCase())
      ? outlet
      : null;
  }

  plan(r: ImportRecord): void {
    const label = text(r, 'sku') ?? text(r, 'barcode') ?? '';
    const outlet = this.otherOutlet(r);
    if (outlet) {
      this.push(r, label, 'skip', [
        { code: 'other_outlet', field: 'outlet', params: { outlet } },
      ]);
      return;
    }
    const issues = rowIssues(r);
    const item = this.itemOf(r);
    const itemIssue = issues.length ? null : this.itemIssue(r, item);
    if (itemIssue) issues.push(itemIssue);
    if (issues.length || !item) {
      this.push(r, label, 'error', issues);
      return;
    }
    this.seen.set(item.id, r.line);
    if (this.lookups.opened.has(item.id)) {
      this.push(r, item.name, 'skip', [{ code: 'opening_exists' }]);
      return;
    }
    const m = movementOf(r, item);
    this.total = this.total.add(m.value);
    this.movements.push(m);
    this.push(r, item.name, 'create', []);
  }

  private push(
    r: ImportRecord,
    label: string,
    action: RowOutcome['action'],
    issues: RowIssue[],
  ) {
    this.outcomes.push({ line: r.line, label, action, issues });
  }
}

/** Plan opening stock rows against the outlet's stock items. Pure. */
export function planStockRows(
  records: readonly ImportRecord[],
  lookups: StockLookups,
): StockPlan {
  const planner = new StockPlanner(lookups);
  for (const r of records) planner.plan(r);
  return {
    outcomes: planner.outcomes,
    movements: planner.movements,
    value: planner.value,
  };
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
