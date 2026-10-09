import { describe, expect, it } from 'vitest';
import {
  entryUnitsFor,
  formatQuantity,
  isNegative,
  previewOnHand,
  stockStateMap,
  stockStateOf,
  toMilli,
  qtyForWire,
  compareQty,
} from '../src/index';

describe('formatQuantity (inventory-brief §9.5)', () => {
  it('kg / L trim to 3 dp; under 1 kg reads in g', () => {
    expect(formatQuantity('4780.000', 'g', 'kg')).toBe('4.78 kg');
    expect(formatQuantity('9855', 'g', 'kg')).toBe('9.855 kg');
    expect(formatQuantity('750.000', 'g', 'kg')).toBe('750 g');
    expect(formatQuantity('0.000', 'ml', 'l')).toBe('0 L');
    expect(formatQuantity('1500', 'ml', 'l')).toBe('1.5 L');
    expect(formatQuantity('184320000', 'g', 'kg')).toBe('1,84,320 kg');
  });

  it('g / ml whole, one decimal under 10', () => {
    expect(formatQuantity('7.5', 'g', 'g')).toBe('7.5 g');
    expect(formatQuantity('120.000', 'g', 'g')).toBe('120 g');
    expect(formatQuantity('111.111', 'g', 'g')).toBe('111 g');
  });

  it('negatives use a true minus', () => {
    expect(formatQuantity('-120.000', 'g', 'kg')).toBe('−120 g');
    expect(formatQuantity('-2', 'pc', 'piece')).toBe('−2 pc');
  });

  it('count: whole pc, fractions at 2 dp, dozens when exact', () => {
    expect(formatQuantity('24', 'pc', 'piece')).toBe('24 pc');
    expect(formatQuantity('0.5', 'pc', 'piece')).toBe('0.50 pc');
    expect(formatQuantity('24', 'pc', 'dozen')).toBe('2 dozen');
    expect(formatQuantity('25', 'pc', 'dozen')).toBe('25 pc');
  });

  it('fixed unit and bare', () => {
    expect(formatQuantity('750', 'g', 'kg', { fixedUnit: true })).toBe('0.75 kg');
    expect(formatQuantity('750', 'g', 'kg', { bare: true })).toBe('750');
    expect(formatQuantity(null, 'g', 'kg')).toBe('—');
  });
});

describe('previewOnHand', () => {
  it('add / waste / adjust in any unit, bigint only', () => {
    expect(previewOnHand('4780.000', 'add', '5', 'kg', 'g')).toEqual({
      after: '9780.000',
      delta: '5000.000',
    });
    expect(previewOnHand('300', 'waste', '0.5', 'kg', 'g')).toEqual({
      after: '-200.000',
      delta: '-500.000',
    });
    expect(previewOnHand('20000', 'adjust', '12', 'kg', 'g')).toEqual({
      after: '12000.000',
      delta: '-8000.000',
    });
    expect(
      previewOnHand('0', 'add', '2', 'Bag', 'g', [{ name: 'Bag', factorBase: '25000.000000' }]),
    ).toEqual({
      after: '50000.000',
      delta: '50000.000',
    });
    expect(previewOnHand('0', 'add', 'x', 'kg', 'g')).toBeNull();
    expect(previewOnHand('0', 'add', '1', 'ml', 'g')).toBeNull();
  });

  it('thousandths parse half-up', () => {
    expect(toMilli('0.1235')).toBe(124n);
    expect(toMilli('-1.5')).toBe(-1500n);
    expect(isNegative('-0.001')).toBe(true);
  });
});

describe('entry units and stock states', () => {
  it('offers the family, then the item’s own units', () => {
    expect(entryUnitsFor('g', [{ name: 'Bag' }]).map((u) => u.label)).toEqual(['kg', 'g', 'Bag']);
    expect(entryUnitsFor('pc').map((u) => u.value)).toEqual(['piece', 'dozen']);
  });

  it('looks up a dish, an own option and a library option', () => {
    const map = stockStateMap([
      { menuItemId: 'm1', optionId: '', state: 'out', portions: 0 },
      { menuItemId: 'm1', optionId: 'o1', state: 'low', portions: 3 },
      { menuItemId: '', optionId: 'lib', state: 'out', portions: 0 },
    ]);
    expect(stockStateOf(map, 'm1')?.state).toBe('out');
    expect(stockStateOf(map, 'm1', 'o1')?.state).toBe('low');
    expect(stockStateOf(map, 'm2', 'lib')?.state).toBe('out');
    expect(stockStateOf(map, 'm2')).toBeUndefined();
  });
});

describe('qtyForWire', () => {
  it('turns a decimal entry into the exact JSON number', () => {
    expect(qtyForWire('9.855')).toBe(9.855);
    expect(qtyForWire(' 0.1 ')).toBe(0.1);
    expect(qtyForWire('120')).toBe(120);
    expect(qtyForWire('0.0005')).toBe(0.001);
  });
  it('refuses anything that is not a decimal', () => {
    expect(() => qtyForWire('1e3')).toThrow(RangeError);
    expect(() => qtyForWire('')).toThrow(RangeError);
  });
  it('compares entries without floats', () => {
    expect(compareQty('100.000', '100')).toBe(0);
    expect(compareQty('0.5', '1')).toBe(-1);
    expect(compareQty('x', '1')).toBeNull();
  });
});
