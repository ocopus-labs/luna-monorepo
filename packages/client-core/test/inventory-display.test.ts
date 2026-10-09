import { describe, expect, it } from 'vitest';
import {
  costPerUnit,
  daysLeftLabel,
  describeUnits,
  signedMoneyLabel,
  signedQuantity,
  unitCostLabel,
  valueOf,
} from '../src/index';

describe('inventory display helpers', () => {
  it('cost per display unit from the per-base cost', () => {
    expect(costPerUnit('0.380000', 'kg', 'g')).toBe('380.00');
    expect(costPerUnit('0.377413', 'kg', 'g')).toBe('377.41');
    expect(
      costPerUnit('28.000000', 'Case', 'pc', [{ name: 'Case', factorBase: '24.000000' }]),
    ).toBe('672.00');
    expect(costPerUnit('0.38', 'ml', 'g')).toBeNull();
    expect(unitCostLabel('0.380000', 'kg', 'g', 'INR')).toBe('₹380.00 / kg');
    expect(unitCostLabel(undefined, 'kg', 'g', 'INR')).toBe('—');
  });

  it('values a quantity half-up to the paisa, with a true minus', () => {
    expect(valueOf('-220.000', '0.372000')).toBe('-81.84');
    expect(signedMoneyLabel('-81.84', 'INR')).toBe('−₹81.84');
    expect(signedMoneyLabel('0.00', 'INR')).toBe('₹0.00');
  });

  it('units, signed quantities and days left', () => {
    expect(
      describeUnits(
        [
          { name: 'Bag', factorBase: '25000.000000' },
          { name: 'Cup', factorBase: '120.000000' },
        ],
        'g',
      ),
    ).toBe('Bag = 25 kg · Cup = 120 g');
    expect(signedQuantity('5000', 'g', 'kg')).toBe('+5 kg');
    expect(signedQuantity('-120', 'g', 'kg')).toBe('−120 g');
    expect(daysLeftLabel('4.7')).toBe('4.7 days');
    expect(daysLeftLabel('0.4')).toBe('Under a day');
    expect(daysLeftLabel('12.0')).toBe('12 days');
    expect(daysLeftLabel(null)).toBe('—');
  });
});

describe('inUnit', () => {
  it('base → a plain decimal in the unit', async () => {
    const { inUnit } = await import('../src/index');
    expect(inUnit('1500', 'kg', 'g')).toBe('1.5');
    expect(inUnit('1000.000', 'kg', 'g')).toBe('1');
    expect(inUnit('120', 'g', 'g')).toBe('120');
    expect(inUnit('48', 'Case', 'pc', [{ name: 'Case', factorBase: '24.000000' }])).toBe('2');
    expect(inUnit('0', 'kg', 'g')).toBe('0');
  });
});
