import {
  dec,
  fromBase,
  grossForYield,
  roundMoney,
  roundQty,
  stockStatusOf,
  toBase,
  unitFactor,
} from './units';

describe('inventory units (BE-INV-03, BE-INV-05)', () => {
  it('converts within a family exactly', () => {
    expect(toBase('120', 'g', 'g').toFixed(3)).toBe('120.000');
    expect(toBase('9.855', 'kg', 'g').toFixed(3)).toBe('9855.000');
    expect(toBase('1.5', 'L', 'ml').toFixed(3)).toBe('1500.000');
    expect(toBase('2', 'dozen', 'pc').toFixed(3)).toBe('24.000');
    expect(toBase('250', 'mg', 'g').toFixed(3)).toBe('0.250');
  });

  it('refuses a unit from another family with UNIT_INCOMPATIBLE', () => {
    expect(() => toBase('50', 'ml', 'g')).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({ code: 'UNIT_INCOMPATIBLE' }),
      }),
    );
    expect(unitFactor('kg', 'pc')).toBeNull();
    expect(unitFactor('tbsp', 'g')).toBeNull();
  });

  it('uses an item’s own units by name, case-insensitively', () => {
    const units = [
      { name: 'Bag', factorBase: '25000' },
      { name: 'Cup', factorBase: '120' },
    ];
    expect(toBase('2', 'bag', 'g', units).toFixed(3)).toBe('50000.000');
    expect(toBase('0.5', 'CUP', 'g', units).toFixed(3)).toBe('60.000');
    expect(fromBase('50000', 'Bag', 'g', units).toFixed()).toBe('2');
  });

  it('adds three 0.1 kg exactly (no float drift)', () => {
    let stock = dec(0);
    for (let i = 0; i < 3; i++) stock = stock.add(toBase('0.1', 'kg', 'g'));
    expect(stock.toFixed(3)).toBe('300.000');
    // The float path this replaces would give 0.30000000000000004 kg.
    expect(0.1 + 0.2).not.toBe(0.3);
  });

  it('rounds quantities and money half-up', () => {
    expect(roundQty('111.1115').toFixed(3)).toBe('111.112');
    expect(roundMoney('3743.005').toFixed(2)).toBe('3743.01');
    expect(roundMoney(dec('9.85').mul('380')).toFixed(2)).toBe('3743.00');
  });

  it('grosses a net quantity up by the yield', () => {
    expect(roundQty(grossForYield('100', '90')).toFixed(3)).toBe('111.111');
    expect(grossForYield('100', '100').toFixed()).toBe('100');
    expect(grossForYield('100', null).toFixed()).toBe('100');
  });

  it('derives the status from on hand vs par, with Count needed below zero', () => {
    expect(stockStatusOf('-120', '1000')).toBe('count_needed');
    expect(stockStatusOf('0', '1000')).toBe('out_of_stock');
    expect(stockStatusOf('1000', '1000')).toBe('low_stock');
    expect(stockStatusOf('4780', '1000')).toBe('in_stock');
  });
});
