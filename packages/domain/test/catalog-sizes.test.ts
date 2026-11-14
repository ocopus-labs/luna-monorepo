import { describe, expect, it } from 'vitest';
import { sizesMissingBase } from '../src/catalog-sizes';

describe('sizesMissingBase (CQ-1)', () => {
  it('is fine with no sizes', () => {
    expect(sizesMissingBase(undefined)).toBe(false);
    expect(sizesMissingBase([])).toBe(false);
  });

  it('needs one size at the base price (extra 0)', () => {
    expect(sizesMissingBase([{ price: 0 }, { price: 150 }])).toBe(false);
    expect(sizesMissingBase([{ price: 150 }, { price: 80 }])).toBe(true);
    expect(sizesMissingBase([{ price: 0.5 }])).toBe(true);
  });

  it('allows several sizes at the base price', () => {
    expect(sizesMissingBase([{ price: 0 }, { price: 0 }, { price: 50 }])).toBe(false);
  });

  it('reads decimal strings, and a blank is not a zero', () => {
    expect(sizesMissingBase([{ price: '0.00' }, { price: '150' }])).toBe(false);
    expect(sizesMissingBase([{ price: '' }, { price: '150' }])).toBe(true);
  });
});
