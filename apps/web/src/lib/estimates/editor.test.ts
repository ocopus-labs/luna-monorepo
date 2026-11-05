import { describe, expect, it } from 'vitest';
import type { CatalogItem } from '@ocopus/client-core';
import {
  billDiscount,
  catalogLine,
  itemOptions,
  lineInput,
  linesInput,
  manualLine,
} from './editor';

/** RX-70: the editor never sends a price for a catalog line; typed lines carry their own. */
describe('estimate editor lines', () => {
  it('a catalog line carries the item, variant, quantity and discount, never a price', () => {
    const l = {
      ...catalogLine({ id: 'it-1', name: 'Shirt' }, { id: 'v-1', label: 'M / Blue' }),
      quantity: 2,
    };
    l.discountValue = '10';
    expect(l.name).toBe('Shirt · M / Blue');
    const input = lineInput(l)!;
    expect(input).toEqual({
      kind: 'catalog',
      menuItemId: 'it-1',
      variantId: 'v-1',
      quantity: 2,
      discount: { type: 'percentage', value: 10 },
    });
    expect('unitPrice' in input).toBe(false);
    expect('taxRate' in input).toBe(false);
  });

  it('a typed line needs a description and a price; HSN only when it looks like one', () => {
    const l = manualLine(18);
    expect(lineInput(l)).toBeNull();
    l.name = ' Installation ';
    l.unitPrice = '1,500.50';
    l.taxCode = '9987';
    expect(lineInput(l)).toEqual({
      kind: 'manual',
      name: 'Installation',
      quantity: 1,
      unitPrice: 1500.5,
      taxRate: 18,
      taxCode: '9987',
    });
    l.taxCode = 'abc';
    expect(lineInput(l)).not.toHaveProperty('taxCode');
  });

  it('every line must be ready before pricing; a zero discount is no discount', () => {
    const a = catalogLine({ id: 'a', name: 'A' });
    const b = manualLine(0);
    expect(linesInput([a, b])).toBeNull();
    expect(linesInput([a])).toHaveLength(1);
    expect(billDiscount('fixed', '0')).toBeUndefined();
    expect(billDiscount('fixed', '250')).toEqual({ type: 'fixed', value: 250 });
  });

  it('lists each sellable variant as its own pick, skips what is unavailable', () => {
    const item = (over: Partial<CatalogItem>): CatalogItem =>
      ({
        id: 'i',
        name: 'Jeans',
        sku: null,
        isAvailable: true,
        variants: [],
        variantAxes: [],
        ...over,
      }) as CatalogItem;
    const opts = itemOptions([
      item({ id: 'plain', name: 'Belt', sku: 'BLT' }),
      item({
        id: 'j',
        variantAxes: [{ key: 'size', label: 'Size' }],
        variants: [
          { id: 'v30', values: { size: '30' }, isAvailable: true, sku: 'J30' },
          { id: 'v32', values: { size: '32' }, isAvailable: false, sku: null },
        ] as unknown as CatalogItem['variants'],
      }),
      item({ id: 'off', isAvailable: false }),
    ]);
    expect(opts).toEqual([
      { value: 'plain|', label: 'Belt', hint: 'BLT' },
      { value: 'j|v30', label: 'Jeans · 30', hint: 'J30' },
    ]);
  });
});
