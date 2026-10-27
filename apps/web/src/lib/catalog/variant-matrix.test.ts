import { describe, expect, it } from 'vitest';
import type { CatalogItem } from '@ocopus/client-core';
import {
  applyRow,
  axisKey,
  cellAt,
  cellsOf,
  comboCount,
  firstAboveMrp,
  layoutOf,
  previewSku,
  styleFromName,
  rowKeyOf,
  splitValues,
} from './variant-matrix';

const axes = [
  { key: 'colour', label: 'Colour' },
  { key: 'size', label: 'Size' },
];

const variant = (id: string, colour: string, size: string, sortOrder: number, extra = {}) => ({
  id,
  values: { colour, size },
  sku: null,
  barcode: null,
  barcodeFormat: null,
  price: null,
  mrp: null,
  isAvailable: true,
  sortOrder,
  ...extra,
});

const item = {
  price: '999.00',
  mrp: '1299.00',
  variantAxes: axes,
  variants: [
    variant('a', 'Navy', 'S', 0),
    variant('b', 'Navy', 'M', 1, { price: '1099.00' }),
    variant('c', 'Black', 'M', 3),
    variant('d', 'Black', 'S', 2),
  ],
} as unknown as CatalogItem;

describe('variant matrix (RX-13)', () => {
  it('axis keys and values follow the API rules', () => {
    expect(axisKey(' Fit type ')).toBe('fit_type');
    expect(axisKey('2nd')).toBe('a_2nd');
    expect(splitValues(' S, m ,M,, L ')).toEqual(['S', 'm', 'L']);
  });

  it('counts only combinations the item lacks', () => {
    const ready = [
      { key: 'colour', values: ['navy', 'Black', 'Olive'] },
      { key: 'size', values: ['S', 'M', 'L'] },
    ];
    expect(comboCount(ready, item)).toBe(9 - 4);
    expect(comboCount([], item)).toBe(0);
  });

  it('previews the first SKU like the server', () => {
    const ready = [
      { key: 'colour', values: ['Navy Blue'] },
      { key: 'size', values: ['XL'] },
    ];
    expect(previewSku('{style}-{colour}-{size}', 'dj-24', ready)).toBe('DJ24-NAVYBLUE-XL');
    expect(previewSku('{style}-{size}', '', ready)).toBeNull();
    expect(previewSku('{fit}', 'X', ready)).toBeNull();
  });

  it('lays out sizes across and colours down, in sort order', () => {
    const cells = cellsOf(item);
    const layout = layoutOf(axes, cells);
    expect(layout.columns).toEqual(['S', 'M']);
    expect(layout.rows.map((r) => r.label)).toEqual(['Navy', 'Black']);
    const blackM = layout.at.get(cellAt(rowKeyOf(layout.rowAxes, { colour: 'Black' }), 'm'));
    expect(cells[blackM!]!.id).toBe('c');
  });

  it('a row apply sets price/MRP on that row only; a blank field leaves cells alone', () => {
    const cells = cellsOf(item);
    const layout = layoutOf(axes, cells);
    const navy = layout.rows[0]!.key;
    const out = applyRow(cells, layout.rowAxes, navy, { price: '1199', mrp: '' });
    expect(out.filter((c) => c.values.colour === 'Navy').map((c) => [c.price, c.mrp])).toEqual([
      ['1199', ''],
      ['1199', ''],
    ]);
    expect(out.filter((c) => c.values.colour === 'Black').every((c) => c.price === '')).toBe(true);
  });

  it('flags a price above the MRP, inheriting the item’s on either side', () => {
    const cells = cellsOf(item);
    expect(firstAboveMrp(item, cells)).toBeNull();
    const high = cells.map((c) => (c.id === 'd' ? { ...c, price: '1500' } : c));
    expect(firstAboveMrp(item, high)?.id).toBe('d');
    const lowMrp = cells.map((c) => (c.id === 'b' ? { ...c, mrp: '1000' } : c));
    expect(firstAboveMrp(item, lowMrp)?.id).toBe('b');
  });
});

describe('styleFromName (QA CAT-1 / ONB-2)', () => {
  it('makes a SKU-safe style code from the name for the default pattern', () => {
    expect(styleFromName('Linen Shirt')).toBe('LINENSHIRT');
    expect(styleFromName('Cotton Socks (3 pairs)')).toBe('COTTONSOCKS3');
    expect(
      previewSku('{style}-{size}', styleFromName('Kurta'), [{ key: 'size', values: ['M'] }]),
    ).toBe('KURTA-M');
  });

  it('is empty for a name with no Latin letters or digits', () => {
    expect(styleFromName('मसाला')).toBe('');
  });
});
