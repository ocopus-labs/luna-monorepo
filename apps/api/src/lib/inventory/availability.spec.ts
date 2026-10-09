import {
  portionsFor,
  stockStateFor,
  verdictFor,
  type GatingLine,
} from './availability';

const g = (over: Partial<GatingLine>): GatingLine => ({
  inventoryItemId: 'paneer',
  qtyBase: '120',
  yieldPct: '100',
  stockBase: '1000',
  trackStock: true,
  gatesAvailability: true,
  ...over,
});

describe('availability (BE-INV-08, D5)', () => {
  it('Paneer 100 g, Tikka needs 120 g → out', () => {
    const r = portionsFor([g({ stockBase: '100' })]);
    expect(r.portions?.toFixed()).toBe('0');
    expect(r.limitingItemId).toBe('paneer');
    expect(stockStateFor(r, 5)).toBe('out');
  });

  it('negative stock is out', () => {
    expect(stockStateFor(portionsFor([g({ stockBase: '-20' })]), 5)).toBe(
      'out',
    );
  });

  it('the lowest line limits; low at or under the threshold', () => {
    const r = portionsFor([
      g({ stockBase: '1200' }),
      g({ inventoryItemId: 'bun', qtyBase: '1', stockBase: '5' }),
    ]);
    expect(r.portions?.toFixed()).toBe('5');
    expect(r.limitingItemId).toBe('bun');
    expect(stockStateFor(r, 5)).toBe('low');
    expect(stockStateFor(r, 4)).toBe('ok');
  });

  it('applies yield and scale', () => {
    // 1000 g of onion at 90 % yield, 100 g net per portion → 9 portions; Large ×1.5 (166.7 g) → 5.
    const onion = g({
      inventoryItemId: 'onion',
      qtyBase: '100',
      yieldPct: '90',
    });
    expect(portionsFor([onion]).portions?.toFixed()).toBe('9');
    expect(portionsFor([onion], '1.5').portions?.toFixed()).toBe('5');
  });

  it('supply and untracked items never gate', () => {
    const r = portionsFor([
      g({ stockBase: '0', gatesAvailability: false }),
      g({ inventoryItemId: 'salt', stockBase: '0', trackStock: false }),
    ]);
    expect(r.portions).toBeNull();
    expect(stockStateFor(r, 5)).toBe('ok');
  });

  it('Stop selling when out = off: never out, still low', () => {
    expect(stockStateFor(portionsFor([g({ stockBase: '0' })]), 5, false)).toBe(
      'low',
    );
  });

  it('channel verdicts', () => {
    expect(verdictFor('out', 'block')).toBe('block');
    expect(verdictFor('out', 'warn')).toBe('warn');
    expect(verdictFor('out', 'off')).toBe('allow');
    expect(verdictFor('low', 'block')).toBe('allow');
    expect(verdictFor(undefined, 'block')).toBe('allow');
  });
});
