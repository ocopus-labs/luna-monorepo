import { describe, expect, it } from 'vitest';
import type { CatalogVariant } from '@ocopus/client-core';
import { variantGrid } from './variant-grid';

const v = (
  id: string,
  size: string,
  colour: string | null,
  extra: { price?: string; sortOrder?: number } = {},
): CatalogVariant => ({
  id,
  values: colour ? { size, colour } : { size },
  sku: null,
  barcode: null,
  barcodeFormat: null,
  price: extra.price ?? null,
  mrp: null,
  isAvailable: true,
  sortOrder: extra.sortOrder ?? 0,
});

const AXES = [
  { key: 'size', label: 'Size' },
  { key: 'colour', label: 'Colour' },
] as const;

describe('variantGrid (UI-4b product page)', () => {
  it('sizes down, colours across, a missing combination is null', () => {
    const g = variantGrid({
      price: '2499',
      variantAxes: [...AXES],
      variants: [
        v('a', 'S', 'Teal', { sortOrder: 0 }),
        v('b', 'S', 'Maroon', { sortOrder: 1 }),
        v('c', 'M', 'Teal', { sortOrder: 2 }),
        v('d', 'XL', 'Teal', { price: '2699', sortOrder: 3 }),
      ],
    });
    expect(g.columns).toEqual(['Teal', 'Maroon']);
    expect(g.rows.map((r) => r.label)).toEqual(['S', 'M', 'XL']);
    expect(g.rows[1]!.cells[1]).toBeNull();
    expect(g.rows[0]!.cells[0]?.label).toBe('Teal, S');
    expect(g.rows[2]!.cells[0]?.priceDiffers).toBe(true);
    expect(g.highestExtra).toBe(2699);
    expect(g.axisSummary).toBe('Size 3 × Colour 2');
    expect(g.rowHeader).toBe('Size');
  });

  it('a one-axis product goes down in one column', () => {
    const g = variantGrid({
      price: '399',
      variantAxes: [{ key: 'size', label: 'Size' }],
      variants: [v('a', 'S', null), v('b', 'M', null)],
    });
    expect(g.columns).toEqual(['']);
    expect(g.rows.map((r) => r.cells.length)).toEqual([1, 1]);
    expect(g.highestExtra).toBeNull();
  });
});
