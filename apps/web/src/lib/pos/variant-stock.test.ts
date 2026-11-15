import { describe, expect, it } from 'vitest';
import { variantPickDetail } from './variant-stock';

const on = { isAvailable: true };

describe('variantPickDetail (CQ-20, V-29)', () => {
  it('shows what is left with the price', () => {
    expect(variantPickDetail(on, '₹1,299', { out: false, left: 2 })).toEqual({
      detail: '2 left · ₹1,299',
      out: false,
    });
  });

  it('nothing left, or the stock feed says out, is Out (still sellable)', () => {
    expect(variantPickDetail(on, '₹999', { out: false, left: 0 })).toEqual({
      detail: 'Out · ₹999',
      out: true,
    });
    expect(variantPickDetail(on, '₹999', { out: true, left: null }).out).toBe(true);
  });

  it('an unknown count shows just the price; a hidden variant says so', () => {
    expect(variantPickDetail(on, '₹999', { out: false, left: null }).detail).toBe('₹999');
    expect(variantPickDetail({ isAvailable: false }, '₹999', { out: false, left: 5 }).detail).toBe(
      'Not today',
    );
  });
});
