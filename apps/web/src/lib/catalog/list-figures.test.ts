import { describe, expect, it } from 'vitest';
import type { CatalogVariant } from '@ocopus/client-core';
import { priceRangeText, stockText } from './list-figures';

const variant = (price: string | null): CatalogVariant => ({
  id: price ?? 'x',
  values: {},
  sku: null,
  barcode: null,
  barcodeFormat: null,
  price,
  mrp: null,
  isAvailable: true,
  sortOrder: 0,
});

describe('list figures (UI-4b)', () => {
  it('one price, or a whole-rupee range across sizes', () => {
    expect(priceRangeText({ price: '2499', variants: [] }, 'INR')).toBe('₹2,499');
    expect(
      priceRangeText({ price: '1799', variants: [variant(null), variant('1999')] }, 'INR'),
    ).toBe('₹1,799–1,999');
  });

  it('stock: pieces with the sold-out count, or Sold out', () => {
    expect(
      stockText({
        menuItemId: 'a',
        variants: 20,
        linked: 20,
        onHand: '81.000',
        unit: 'piece',
        soldOut: 3,
      }),
    ).toEqual({ value: '81 pcs', sub: '3 of 20 sold out', out: false });
    expect(
      stockText({
        menuItemId: 'b',
        variants: 0,
        linked: 1,
        onHand: '0.000',
        unit: 'piece',
        soldOut: 1,
      }),
    ).toEqual({ value: 'Sold out', sub: null, out: true });
    expect(
      stockText({
        menuItemId: 'c',
        variants: 3,
        linked: 3,
        onHand: '14.000',
        unit: 'piece',
        soldOut: 0,
      }).sub,
    ).toBeNull();
  });
});
