import { readRecords } from './import-records';
import {
  openingKey,
  openingMovements,
  planStockRows,
  prepareStockRows,
  type StockItemRow,
  type StockLookups,
} from './import-stock';

/** RX-16 opening stock planning (pure): lookups, checks, value at cost. */
const MAP = {
  sku: 0,
  barcode: 1,
  quantity: 2,
  unitCost: 3,
  value: 4,
  outlet: 5,
};

function recs(rows: string[][]) {
  const r = readRecords(
    'stock',
    rows.map((cells, i) => ({ line: i + 2, cells })),
    MAP,
  );
  prepareStockRows(r);
  return r;
}

const item = (over: Partial<StockItemRow>): StockItemRow => ({
  id: 'i-1',
  name: 'Denim jacket · M',
  sku: 'DJ-M',
  barcode: '8901234567890',
  isActive: true,
  baseUnit: 'pc',
  displayUnit: 'piece',
  ...over,
});

const lookups = (over: Partial<StockLookups> = {}): StockLookups => ({
  items: [
    item({}),
    item({
      id: 'i-2',
      name: 'Rice',
      sku: 'RICE',
      barcode: null,
      baseUnit: 'g',
      displayUnit: 'kg',
    }),
    item({
      id: 'i-3',
      name: 'Old',
      sku: 'OLD',
      barcode: null,
      isActive: false,
    }),
    item({ id: 'i-4', name: 'Button', sku: 'BTN', barcode: null }),
  ],
  opened: new Set(),
  outletNames: new Set(['trendz andheri']),
  ...over,
});

describe('planStockRows (RX-16)', () => {
  it('finds items by SKU in any case or by barcode; values at cost', () => {
    const plan = planStockRows(
      recs([
        ['dj-m', '', '12', '1,150.50', '', ''],
        ['', '', '2.5', '64', '', 'Trendz Andheri'],
      ]).slice(0, 1),
      lookups(),
    );
    expect(plan.outcomes).toEqual([
      { line: 2, label: 'Denim jacket · M', action: 'create', issues: [] },
    ]);
    expect(plan.movements[0]).toMatchObject({ inventoryItemId: 'i-1' });
    expect(plan.movements[0].qtyBase.toFixed(3)).toBe('12.000');
    expect(plan.movements[0].unitCostBase.toFixed(6)).toBe('1150.500000');
    expect(plan.value.toFixed(2)).toBe('13806.00');
    const byBarcode = planStockRows(
      recs([['', '8901234567890', '1', '10', '', '']]),
      lookups(),
    );
    expect(byBarcode.movements[0].inventoryItemId).toBe('i-1');
  });

  it('converts the display unit to base units (kg → g) and keeps the cost per base unit', () => {
    const plan = planStockRows(
      recs([['RICE', '', '2.5', '64', '', '']]),
      lookups(),
    );
    expect(plan.movements[0].qtyBase.toFixed(3)).toBe('2500.000');
    expect(plan.movements[0].unitCostBase.toFixed(6)).toBe('0.064000');
    expect(plan.value.toFixed(2)).toBe('160.00');
  });

  it('keeps a sub-paisa unit cost (6 dp), so the value matches the file', () => {
    const plan = planStockRows(
      recs([['BTN', '', '20000', '0.375', '', '']]),
      lookups(),
    );
    expect(plan.movements[0].unitCostBase.toFixed(6)).toBe('0.375000');
    expect(plan.value.toFixed(2)).toBe('7500.00');
  });

  it('derives the cost from a line value', () => {
    const plan = planStockRows(
      recs([['DJ-M', '', '4', '', '4,602.00', '']]),
      lookups(),
    );
    expect(plan.movements[0].unitCostBase.toFixed(6)).toBe('1150.500000');
    expect(plan.value.toFixed(2)).toBe('4602.00');
  });

  it('row errors and skips, never a value', () => {
    const plan = planStockRows(
      recs([
        ['NOPE', '', '1', '10', '', ''],
        ['OLD', '', '1', '10', '', ''],
        ['A3', '', '0', '10', '', ''],
        ['A4', '', '1', '', '', ''],
        ['A5', '', '2', '10', '25', ''],
        ['A6', '', '1', '-3', '', ''],
        ['A7', '', '1', '99999999', '', ''],
        ['', '', '1', '10', '', ''],
        ['A9', '', '1', '10', '', 'Borivali'],
      ]),
      lookups(),
    );
    const codes = plan.outcomes.map((o) => [
      o.line,
      o.action,
      o.issues.map((i) => i.code),
    ]);
    expect(codes).toEqual([
      [2, 'error', ['stock_item_missing']],
      [3, 'error', ['stock_item_unusable']],
      [4, 'error', ['qty_not_positive']],
      [5, 'error', ['cost_missing']],
      [6, 'error', ['value_mismatch']],
      [7, 'error', ['negative']],
      [8, 'error', ['number_too_large']],
      [9, 'error', ['required']],
      [10, 'skip', ['other_outlet']],
    ]);
    expect(plan.movements).toEqual([]);
    expect(plan.value.toFixed(2)).toBe('0.00');
  });

  it('one item named twice (by SKU, or by SKU and barcode) is an error the second time', () => {
    const plan = planStockRows(
      recs([
        ['DJ-M', '', '1', '10', '', ''],
        ['dj-m', '', '1', '10', '', ''],
        ['', '8901234567890', '1', '10', '', ''],
      ]),
      lookups(),
    );
    expect(plan.outcomes.map((o) => o.action)).toEqual([
      'create',
      'error',
      'error',
    ]);
    expect(plan.outcomes[1].issues[0]).toEqual({
      code: 'duplicate_in_file',
      field: 'sku',
      params: { line: 2 },
    });
    expect(plan.outcomes[2].issues[0]).toEqual({
      code: 'duplicate_in_file',
      field: 'sku',
      params: { line: 2 },
    });
  });

  it('an item that already has imported opening stock is a skip (idempotent)', () => {
    const plan = planStockRows(
      recs([['DJ-M', '', '1', '10', '', '']]),
      lookups({ opened: new Set(['i-1']) }),
    );
    expect(plan.outcomes[0]).toMatchObject({
      action: 'skip',
      issues: [{ code: 'opening_exists' }],
    });
    expect(plan.movements).toEqual([]);
  });

  it('movements: add, source import, one batch id, the opening key, dated when asked', () => {
    const plan = planStockRows(
      recs([['DJ-M', '', '2', '10', '', '']]),
      lookups(),
    );
    const at = new Date('2026-10-31T18:29:59.000Z');
    const [m] = openingMovements(
      plan,
      'batch-1',
      { userId: 'u1', name: 'Owner' },
      at,
    );
    expect(m).toMatchObject({
      kind: 'add',
      sourceType: 'import',
      sourceId: 'batch-1',
      idempotencyKey: openingKey('i-1'),
      performedAt: at,
      performedBy: 'Owner',
    });
    expect(
      openingMovements(plan, 'b', { userId: 'u1', name: 'O' })[0].performedAt,
    ).toBeUndefined();
  });
});
