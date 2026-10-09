import {
  plannedYield,
  producedUnitCost,
  productionLines,
  yieldNeedsNote,
  yieldVariancePct,
} from './production';

describe('prep production (inventory-brief §5.8, §9.3 E)', () => {
  it('example E: 4,700 ml of a 5,000 ml batch is −6 %: needs a note', () => {
    expect(yieldVariancePct('5000', '4700').toFixed(2)).toBe('-6.00');
    expect(yieldNeedsNote('5000', '4700', '5')).toBe(true);
  });

  it('example E: ₹640.00 over 4,700 ml is ₹0.136170/ml (vs 0.128000 planned)', () => {
    expect(producedUnitCost('640.00', '4700').toFixed(6)).toBe('0.136170');
    expect(producedUnitCost('640.00', '5000').toFixed(6)).toBe('0.128000');
  });

  it('±5 % exactly needs no note', () => {
    expect(yieldNeedsNote('5000', '4750', '5')).toBe(false);
    expect(yieldNeedsNote('5000', '5250', '5')).toBe(false);
    expect(yieldNeedsNote('5000', '5251', '5')).toBe(true);
  });

  it('ingredients: gross by yield × batches, rounded per row', () => {
    const out = productionLines(
      [
        { inventoryItemId: 'onion', qtyBase: '1000', yieldPct: '90' },
        { inventoryItemId: 'tomato', qtyBase: '2000', yieldPct: '100' },
      ],
      '1.5',
    );
    expect(out.map((o) => o.grossBase.toFixed(3))).toEqual([
      '1666.667',
      '3000.000',
    ]);
  });

  it('planned yield scales with batches', () => {
    expect(plannedYield('5000', '2').toFixed(3)).toBe('10000.000');
    expect(plannedYield('5000', '0.5').toFixed(3)).toBe('2500.000');
  });

  it('degenerate inputs: no planned yield, zero actual', () => {
    expect(yieldVariancePct('0', '10').toFixed(2)).toBe('0.00');
    expect(yieldNeedsNote('0', '10', '5')).toBe(false);
    expect(producedUnitCost('10', '0').toFixed(6)).toBe('0.000000');
  });
});
