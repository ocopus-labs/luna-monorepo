import type { MenuData, MenuItem } from 'src/modules/menu';
import { applyItemRows, checkItemRows } from './import-items';
import { readRecords, validGtin } from './import-records';

const MAP = {
  styleCode: 0,
  name: 1,
  category: 2,
  size: 3,
  colour: 4,
  sku: 5,
  barcode: 6,
  price: 7,
  mrp: 8,
  hsn: 9,
  gstRate: 10,
};

function recs(rows: string[][]) {
  const r = readRecords(
    'items',
    rows.map((cells, i) => ({ line: i + 2, cells })),
    MAP,
  );
  checkItemRows(r);
  return r;
}

let seq = 0;
const opts = () => ({
  newId: () => `id-${++seq}`,
  now: '2026-11-04T00:00:00.000Z',
  requiresKitchen: false,
});

const emptyMenu = (): MenuData => ({
  categories: [],
  items: [],
  modifierGroups: [],
});

const JACKET = [
  [
    'DJ-24',
    'Denim jacket',
    'Jackets',
    'M',
    'Indigo',
    'DJ24-M',
    '8901234567890',
    '2,499',
    '2,999',
    '6201',
    '12',
  ],
  [
    'DJ-24',
    'Denim jacket',
    'Jackets',
    'L',
    'Indigo',
    'DJ24-L',
    '',
    '2,599',
    '2,999',
    '6201',
    '12',
  ],
  [
    'BELT-1',
    'Leather belt',
    'Accessories',
    '',
    '',
    'BELT1',
    '',
    '799',
    '',
    '4203',
    '18',
  ],
];

describe('applyItemRows (RX-16)', () => {
  beforeEach(() => (seq = 0));

  it('creates styles with variants, plain items and categories', () => {
    const menu = emptyMenu();
    const out = applyItemRows(menu, recs(JACKET), opts());
    expect(out.outcomes.map((o) => o.action)).toEqual([
      'create',
      'create',
      'create',
    ]);
    expect(out.categoriesCreated).toBe(2);
    expect(menu.items).toHaveLength(2);
    const jacket = menu.items.find((i) => i.styleCode === 'DJ-24');
    expect(jacket).toMatchObject({
      name: 'Denim jacket',
      price: 2499,
      mrp: 2999,
      taxCode: '6201',
      customTaxRate: 12,
    });
    expect(jacket.variantAxes).toEqual([
      { key: 'size', label: 'Size' },
      { key: 'colour', label: 'Colour' },
    ]);
    expect(jacket.variants).toEqual([
      expect.objectContaining({
        values: { size: 'M', colour: 'Indigo' },
        sku: 'DJ24-M',
        barcode: '8901234567890',
        barcodeFormat: 'EAN13',
      }),
      expect.objectContaining({
        values: { size: 'L', colour: 'Indigo' },
        sku: 'DJ24-L',
        price: 2599,
      }),
    ]);
    // Variant price equal to the item's is inherited, not copied.
    expect(jacket.variants[0].price).toBeUndefined();
    const belt = menu.items.find((i) => i.name === 'Leather belt');
    expect(belt).toMatchObject({ sku: 'BELT1', price: 799, customTaxRate: 18 });
    expect(belt.variants).toBeUndefined();
  });

  it('the same file again is all skips (idempotent on SKU/barcode)', () => {
    const menu = emptyMenu();
    applyItemRows(menu, recs(JACKET), opts());
    const before = JSON.stringify(menu);
    const again = applyItemRows(menu, recs(JACKET), opts());
    expect(again.outcomes.map((o) => o.action)).toEqual([
      'skip',
      'skip',
      'skip',
    ]);
    expect(again.touchedItemIds).toEqual([]);
    expect(JSON.stringify(menu)).toBe(before);
  });

  it('CQ-29: a style code the catalog has (any case or spacing) updates that item, never a second one', () => {
    const menu = emptyMenu();
    menu.categories.push({
      id: 'cat-j',
      name: 'Jackets',
      sortOrder: 1,
      isActive: true,
    } as MenuData['categories'][number]);
    menu.items.push({
      id: 'old',
      name: 'Denim jacket',
      price: 2499,
      categoryId: 'cat-j',
      isAvailable: true,
      sortOrder: 1,
      styleCode: ' dj-24',
      createdAt: '',
      updatedAt: '',
    } as MenuItem);
    // The jacket's two sizes, the second row spelled 'dj -24'.
    const rows = JACKET.slice(0, 2).map((r, i) =>
      i === 1 ? ['dj -24', ...r.slice(1)] : r,
    );
    const out = applyItemRows(menu, recs(rows), opts());
    expect(out.touchedItemIds).toEqual(['old']);
    expect(menu.items.map((i) => i.id)).toEqual(['old']);
    expect(menu.items[0].variants).toHaveLength(2);
  });

  it('updates a changed price and adds a new size to an existing style', () => {
    const menu = emptyMenu();
    applyItemRows(menu, recs(JACKET), opts());
    const next = applyItemRows(
      menu,
      recs([
        [
          'DJ-24',
          'Denim jacket',
          'Jackets',
          'L',
          'Indigo',
          'DJ24-L',
          '',
          '2,699',
          '2,999',
          '6201',
          '12',
        ],
        [
          'DJ-24',
          'Denim jacket',
          'Jackets',
          'XL',
          'Indigo',
          'DJ24-XL',
          '',
          '2,699',
          '2,999',
          '6201',
          '12',
        ],
      ]),
      opts(),
    );
    expect(next.outcomes).toEqual([
      expect.objectContaining({ action: 'update', changes: ['price'] }),
      expect.objectContaining({ action: 'create' }),
    ]);
    const jacket = menu.items.find((i) => i.styleCode === 'DJ-24');
    expect(jacket.variants).toHaveLength(3);
    expect(jacket.variants[1].price).toBe(2699);
  });

  it('a price list by SKU only (no size column) updates the variant', () => {
    const menu = emptyMenu();
    applyItemRows(menu, recs(JACKET), opts());
    const r = readRecords(
      'items',
      [{ line: 2, cells: ['Denim jacket', 'DJ24-M', '2,299'] }],
      { name: 0, sku: 1, price: 2 },
    );
    const out = applyItemRows(menu, r, opts());
    expect(out.outcomes[0]).toMatchObject({
      action: 'update',
      changes: ['price'],
    });
    expect(
      menu.items.find((i) => i.styleCode === 'DJ-24').variants[0].price,
    ).toBe(2299);
  });

  it('row errors: wrong check digit, price over MRP, duplicate SKU, missing size, code held elsewhere', () => {
    const menu = emptyMenu();
    menu.categories.push({
      id: 'c1',
      name: 'Shirts',
      sortOrder: 1,
      isActive: true,
      createdAt: '',
      updatedAt: '',
    });
    menu.items.push({
      id: 'other',
      name: 'Oxford shirt',
      price: 999,
      categoryId: 'c1',
      isAvailable: true,
      sortOrder: 1,
      sku: 'TAKEN',
      createdAt: '',
      updatedAt: '',
    } as MenuItem);
    const out = applyItemRows(
      menu,
      recs([
        [
          'A',
          'Tee',
          'Tees',
          'M',
          'Red',
          'A-M',
          '8901234567891',
          '499',
          '',
          '',
          '',
        ],
        ['B', 'Polo', 'Tees', 'M', 'Red', 'B-M', '', '999', '899', '', ''],
        ['C', 'Cap', 'Caps', 'S', 'Red', 'C-S', '', '199', '', '', ''],
        ['C', 'Cap', 'Caps', 'M', 'Red', 'C-S', '', '199', '', '', ''],
        ['D', 'Socks', 'Socks', 'M', 'Black', 'D-M', '', '99', '', '', ''],
        ['D', 'Socks', 'Socks', '', '', 'D-X', '', '99', '', '', ''],
        ['E', 'Scarf', 'Scarves', '', '', 'TAKEN', '', '299', '', '', ''],
        ['F', 'Shawl', 'Scarves', '', '', '', '', 'abc', '', '', ''],
      ]),
      opts(),
    );
    const by = Object.fromEntries(out.outcomes.map((o) => [o.line, o]));
    expect(by[2].issues[0].code).toBe('barcode_check_digit');
    expect(by[3].issues[0].code).toBe('price_above_mrp');
    expect(by[4].action).toBe('create');
    expect(by[5].issues[0]).toEqual({
      code: 'duplicate_in_file',
      field: 'sku',
      params: { line: 4 },
    });
    expect(by[6].action).toBe('create');
    expect(by[7].issues[0]).toEqual({ code: 'axis_missing', field: 'size' });
    expect(by[8].issues[0]).toEqual({
      code: 'code_taken',
      field: 'sku',
      params: { product: 'Oxford shirt' },
    });
    expect(by[9].issues[0]).toEqual({ code: 'number_invalid', field: 'price' });
    // No issue ever carries a cell's value.
    expect(JSON.stringify(out.outcomes.flatMap((o) => o.issues))).not.toMatch(
      /TAKEN|8901234567891/,
    );
  });

  it('refuses a new style without a price, and a combo', () => {
    const menu = emptyMenu();
    menu.categories.push({
      id: 'c1',
      name: 'Combos',
      sortOrder: 1,
      isActive: true,
      createdAt: '',
      updatedAt: '',
    });
    menu.items.push({
      id: 'combo',
      name: 'Gift box',
      price: 999,
      categoryId: 'c1',
      isAvailable: true,
      sortOrder: 1,
      isCombo: true,
      createdAt: '',
      updatedAt: '',
    } as MenuItem);
    const out = applyItemRows(
      menu,
      recs([
        ['', 'Gift box', '', '', '', '', '', '899', '', '', ''],
        ['N', 'New thing', '', 'M', 'Red', '', '', '', '', '', ''],
      ]),
      opts(),
    );
    expect(out.outcomes[0].issues[0].code).toBe('combo_item');
    expect(out.outcomes[1].issues[0]).toEqual({
      code: 'required',
      field: 'price',
    });
  });

  it('validGtin', () => {
    expect(validGtin('8901234567890')).toBe(true);
    expect(validGtin('8901234567891')).toBe(false);
    expect(validGtin('96385074')).toBe(true);
    expect(validGtin('036000291452')).toBe(true);
  });
});
