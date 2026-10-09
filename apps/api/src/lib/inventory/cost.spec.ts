import {
  foodCostPct,
  movementValue,
  recipeCost,
  weightedAverageCost,
} from './cost';

describe('inventory cost (D10, BE-INV-09, BE-INV-15)', () => {
  it('weighted average: brief §9.4 example to 6 dp', () => {
    // 4,780 g at ₹0.372/g + 10,000 g at ₹0.380/g → ₹0.377413/g
    expect(
      weightedAverageCost('4780', '0.372', '10000', '0.38').toFixed(6),
    ).toBe('0.377413');
  });

  it('ignores oversold stock: the new average is the receipt cost', () => {
    expect(
      weightedAverageCost('-120', '0.372', '1000', '0.40').toFixed(6),
    ).toBe('0.400000');
  });

  it('leaves the average alone for a zero quantity', () => {
    expect(weightedAverageCost('500', '0.372', '0', '9').toFixed(6)).toBe(
      '0.372000',
    );
  });

  it('values a signed movement half-up to the paisa', () => {
    expect(movementValue('-220', '0.372').toFixed(2)).toBe('-81.84');
    expect(movementValue('9850', '0.38').toFixed(2)).toBe('3743.00');
    expect(movementValue('-350', '0.04').toFixed(2)).toBe('-14.00');
  });

  it('food cost: 120 g at ₹380/kg is ₹45.60; moves with the average', () => {
    const line = { inventoryItemId: 'paneer', qtyBase: '120', yieldPct: '100' };
    expect(recipeCost([{ ...line, avgCostBase: '0.38' }]).toFixed(2)).toBe(
      '45.60',
    );
    expect(recipeCost([{ ...line, avgCostBase: '0.40' }]).toFixed(2)).toBe(
      '48.00',
    );
  });

  it('food cost grosses by yield and scales', () => {
    const onion = {
      inventoryItemId: 'onion',
      qtyBase: '90',
      yieldPct: '90',
      avgCostBase: '0.04',
    };
    expect(recipeCost([onion]).toFixed(2)).toBe('4.00');
    expect(recipeCost([onion], '1.5').toFixed(2)).toBe('6.00');
  });

  it('food cost % of price', () => {
    expect(foodCostPct('86.40', '299')?.toFixed(1)).toBe('28.9');
    expect(foodCostPct('10', '0')).toBeNull();
  });
});
