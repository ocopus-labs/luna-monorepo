import { describe, expect, it } from 'vitest';
import { previewReceive, previewYield, scaleBase } from '../src/inventory/purchasing';

const ON = { enforced: true, tolerancePct: 2, overMaxPct: 10 };
const kg = {
  orderedBase: '10000.000',
  receivedBase: '0.000',
  factorBase: '1000.000000',
  baseUnit: 'g',
};

describe('previewReceive (inventory-brief §9.3 C)', () => {
  it('9.85 kg of 10 kg: −1.5 %, within, closes', () => {
    expect(previewReceive({ ...kg, qty: '9.85', closeShort: false, rules: ON })).toEqual({
      verdict: 'within',
      closes: true,
      pct: '−1.5',
      needsReason: false,
      refused: false,
    });
  });
  it('9.70 kg: short, open unless closed short', () => {
    expect(previewReceive({ ...kg, qty: '9.7', closeShort: false, rules: ON })?.verdict).toBe(
      'short_open',
    );
    const c = previewReceive({ ...kg, qty: '9.7', closeShort: true, rules: ON });
    expect(c?.verdict).toBe('short_closed');
    expect(c?.needsReason).toBe(true);
    expect(c?.pct).toBe('−3.0');
  });
  it('10.40 kg: over with a reason; 11.20 kg refused; +10 % exactly allowed', () => {
    const o = previewReceive({ ...kg, qty: '10.4', closeShort: false, rules: ON });
    expect(o).toMatchObject({ verdict: 'over', pct: '4.0', needsReason: true, refused: false });
    expect(previewReceive({ ...kg, qty: '11.2', closeShort: false, rules: ON })?.refused).toBe(
      true,
    );
    expect(previewReceive({ ...kg, qty: '11', closeShort: false, rules: ON })?.refused).toBe(false);
  });
  it('±2 % exactly is within; cumulative with what came before', () => {
    expect(previewReceive({ ...kg, qty: '9.8', closeShort: false, rules: ON })?.verdict).toBe(
      'within',
    );
    expect(
      previewReceive({ ...kg, receivedBase: '5000.000', qty: '4.9', closeShort: false, rules: ON })
        ?.verdict,
    ).toBe('within');
  });
  it('count items are exact; enforcement off has no band and no cap', () => {
    const cans = { orderedBase: '24.000', receivedBase: '0', factorBase: '1', baseUnit: 'pc' };
    expect(previewReceive({ ...cans, qty: '23', closeShort: false, rules: ON })?.verdict).toBe(
      'short_open',
    );
    const off = { ...ON, enforced: false };
    expect(previewReceive({ ...kg, qty: '9.85', closeShort: false, rules: off })?.verdict).toBe(
      'short_open',
    );
    expect(previewReceive({ ...kg, qty: '15', closeShort: false, rules: off })?.refused).toBe(
      false,
    );
  });
  it('rejects non-numbers', () => {
    expect(previewReceive({ ...kg, qty: 'abc', closeShort: false, rules: ON })).toBeNull();
  });
});

describe('previewYield and scaleBase (§9.3 E)', () => {
  it('4,700 of 5,000 ml is −6.0 % and outside ±5 %', () => {
    expect(previewYield('5000.000', '4700.000', 5)).toEqual({ pct: '−6.0', outside: true });
    expect(previewYield('5000.000', '4750.000', 5)).toEqual({ pct: '−5.0', outside: false });
    expect(previewYield('5000.000', '5000.000', 5)).toEqual({ pct: '0.0', outside: false });
  });
  it('scales a base quantity by batches', () => {
    expect(scaleBase('1111.111', '2')).toBe('2222.222');
    expect(scaleBase('5000.000', '1.5')).toBe('7500.000');
  });
});

describe('previewReceive with an odd pack factor', () => {
  it('uses the 6 dp factor, half-up, like the server', () => {
    // 3 packs of 333.333333 g = 999.999999 g → 1000.000 g on the server.
    const pack = {
      orderedBase: '1000.000',
      receivedBase: '0',
      factorBase: '333.333333',
      baseUnit: 'g',
    };
    const off = { enforced: false, tolerancePct: 2, overMaxPct: 10 };
    expect(previewReceive({ ...pack, qty: '3', closeShort: false, rules: off })?.verdict).toBe(
      'within',
    );
  });
});

describe('priceForWire', () => {
  it('sends a 4 dp price exactly and refuses a 5th place', async () => {
    const { priceForWire, isPrice } = await import('../src/inventory/quantity');
    expect(priceForWire('0.0425')).toBe(0.0425);
    expect(priceForWire('380')).toBe(380);
    expect(isPrice('0.04257')).toBe(false);
    expect(() => priceForWire('1e3')).toThrow();
  });
});
