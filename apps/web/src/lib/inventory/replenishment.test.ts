import { describe, expect, it } from 'vitest';
import type { ReplenishmentSuggestion } from '@ocopus/client-core';
import {
  draftLines,
  draftable,
  groupSuggestions,
  parseQty,
  qtyText,
  salesRateText,
} from './replenishment';

const line = (over: Partial<ReplenishmentSuggestion>): ReplenishmentSuggestion => ({
  inventoryItemId: 'i1',
  name: 'Shirt M',
  sku: 'SH-M',
  displayUnit: 'pc',
  mode: 'fixed',
  onHand: '1.000',
  onOrder: '0.000',
  inbound: '0.000',
  committed: '0.000',
  position: '1.000',
  dailyDemand: '0.000',
  velocityDays: 28,
  min: '5.000',
  max: '10.000',
  suggestedQty: '9.000',
  source: 'supplier',
  supplier: { id: 's1', name: 'Mill Co' },
  warehouse: null,
  problem: null,
  ...over,
});

describe('reorder helpers', () => {
  it('qtyText drops trailing zeros and adds the unit', () => {
    expect(qtyText('12.000', 'pc')).toBe('12 pc');
    expect(qtyText('1.250', 'kg')).toBe('1.25 kg');
  });

  it('salesRateText reads as a day, week or month rate (QA INV-7)', () => {
    expect(salesRateText('2.456')).toBe('2.5 a day');
    expect(salesRateText('0.214')).toBe('1.5 a week');
    expect(salesRateText('0.107')).toBe('3.2 a month');
  });

  it('parseQty accepts positive numbers with up to 3 decimals', () => {
    expect(parseQty('4')).toBe(4);
    expect(parseQty('1,200.5')).toBe(1200.5);
    expect(parseQty('0')).toBeNull();
    expect(parseQty('1.2345')).toBeNull();
    expect(parseQty('-2')).toBeNull();
    expect(parseQty('abc')).toBeNull();
  });

  it('a line without a usable warehouse is not draftable; no supplier still is', () => {
    expect(draftable(line({ problem: 'no_supplier', supplier: null }))).toBe(true);
    expect(draftable(line({ problem: 'warehouse_unavailable' }))).toBe(false);
    expect(draftable(line({ suggestedQty: '0.000' }))).toBe(false);
  });

  it('groups warehouses first, then suppliers, then no supplier', () => {
    const groups = groupSuggestions([
      line({ inventoryItemId: 'a', supplier: null, problem: 'no_supplier' }),
      line({ inventoryItemId: 'b' }),
      line({
        inventoryItemId: 'c',
        source: 'warehouse',
        supplier: null,
        warehouse: { id: 'w1', name: 'Central', onHand: '40.000' },
      }),
      line({ inventoryItemId: 'd' }),
    ]);
    expect(groups.map((g) => g.key)).toEqual(['warehouse:w1', 'supplier:s1', 'supplier:']);
    expect(groups[1]!.lines.map((l) => l.inventoryItemId)).toEqual(['b', 'd']);
  });

  it('draftLines sends ticked draftable lines with edits, and reports bad quantities', () => {
    const lines = [
      line({ inventoryItemId: 'a' }),
      line({ inventoryItemId: 'b' }),
      line({ inventoryItemId: 'c', problem: 'warehouse_not_stocked', source: 'warehouse' }),
      line({ inventoryItemId: 'd' }),
    ];
    const out = draftLines(lines, new Set(['a', 'b', 'c']), { b: '3.5', d: '7' });
    expect(out.lines).toEqual([
      { inventoryItemId: 'a', qty: 9 },
      { inventoryItemId: 'b', qty: 3.5 },
    ]);
    expect(out.invalid).toEqual([]);
    expect(draftLines(lines, new Set(['a']), { a: '0' }).invalid).toEqual(['a']);
  });
});
