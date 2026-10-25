// RX-03: catalog variant -> the outlet's stock item through its stock link.
import {
  resolveCatalogLines,
  type PoCatalogItem,
  type StockLinkRecipe,
} from './po-catalog-lines';

const KURTA: PoCatalogItem = {
  id: 'kurta',
  name: 'Linen kurta',
  taxCode: '6205',
  variantAxes: [
    { key: 'size', label: 'Size' },
    { key: 'colour', label: 'Colour' },
  ],
  variants: [
    { id: 'v-navy-m', values: { size: 'M', colour: 'Navy' } },
    { id: 'v-navy-l', values: { size: 'L', colour: 'Navy' } },
    { id: 'v-red-m', values: { size: 'M', colour: 'Red' } },
  ],
};
const MUG: PoCatalogItem = { id: 'mug', name: 'Mug', taxCode: '69' };
const items = new Map([
  [KURTA.id, KURTA],
  [MUG.id, MUG],
]);
const recipes: StockLinkRecipe[] = [
  {
    ownerType: 'catalog_option',
    menuItemId: 'kurta',
    optionId: 'v-navy-m',
    lines: [{ inventoryItemId: 'st-navy-m' }],
  },
  {
    ownerType: 'catalog_option',
    menuItemId: 'kurta',
    optionId: 'v-navy-l',
    lines: [{ inventoryItemId: 'st-navy-l' }],
  },
  // Two stock items: which one would the delivery go to? Not a link.
  {
    ownerType: 'catalog_option',
    menuItemId: 'kurta',
    optionId: 'v-red-m',
    lines: [{ inventoryItemId: 'a' }, { inventoryItemId: 'b' }],
  },
  {
    ownerType: 'catalog_item',
    menuItemId: 'mug',
    optionId: null,
    lines: [{ inventoryItemId: 'st-mug' }],
  },
];

describe('resolveCatalogLines', () => {
  it('grid cells -> one line each, on each variant’s own stock item, with the HSN and label', () => {
    const out = resolveCatalogLines(
      [
        { index: 0, catalogItemId: 'kurta', variantId: 'v-navy-m' },
        { index: 1, catalogItemId: 'kurta', variantId: 'v-navy-l' },
        { index: 2, catalogItemId: 'mug' },
      ],
      items,
      recipes,
    );
    expect(out.get(0)).toMatchObject({
      inventoryItemId: 'st-navy-m',
      variantId: 'v-navy-m',
      description: 'Linen kurta · M / Navy',
      hsn: '6205',
    });
    expect(out.get(1)?.inventoryItemId).toBe('st-navy-l');
    // An item without variants links through its base recipe; "69" isn't a valid HSN.
    expect(out.get(2)).toMatchObject({
      inventoryItemId: 'st-mug',
      variantId: null,
      hsn: null,
    });
  });

  it('a variant whose stock link isn’t exactly one stock item is 422 PO_VARIANT_NO_STOCK_LINK', () => {
    expect(() =>
      resolveCatalogLines(
        [{ index: 3, catalogItemId: 'kurta', variantId: 'v-red-m' }],
        items,
        recipes,
      ),
    ).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({
          code: 'PO_VARIANT_NO_STOCK_LINK',
          details: expect.objectContaining({ index: 3, variantId: 'v-red-m' }),
        }),
      }),
    );
    expect(() =>
      resolveCatalogLines(
        [{ index: 0, catalogItemId: 'kurta', variantId: 'v-navy-m' }],
        items,
        [],
      ),
    ).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({ code: 'PO_VARIANT_NO_STOCK_LINK' }),
      }),
    );
  });

  it('an item with variants needs one; unknown items and variants are PO_CATALOG_ITEM_INVALID', () => {
    const code = (fn: () => unknown) => {
      try {
        fn();
      } catch (e) {
        return (
          e as { response: { code: string; details: { reason: string } } }
        ).response;
      }
      return null;
    };
    expect(
      code(() =>
        resolveCatalogLines(
          [{ index: 0, catalogItemId: 'kurta' }],
          items,
          recipes,
        ),
      ),
    ).toMatchObject({
      code: 'PO_CATALOG_ITEM_INVALID',
      details: { reason: 'variant_required' },
    });
    expect(
      code(() =>
        resolveCatalogLines(
          [{ index: 0, catalogItemId: 'ghost' }],
          items,
          recipes,
        ),
      ),
    ).toMatchObject({
      details: { reason: 'unknown' },
    });
    expect(
      code(() =>
        resolveCatalogLines(
          [{ index: 0, catalogItemId: 'kurta', variantId: 'v-other' }],
          items,
          recipes,
        ),
      ),
    ).toMatchObject({ details: { reason: 'variant_unknown' } });
    expect(
      code(() =>
        resolveCatalogLines(
          [{ index: 0, catalogItemId: 'mug', variantId: 'v-navy-m' }],
          items,
          recipes,
        ),
      ),
    ).toMatchObject({ details: { reason: 'variant_unknown' } });
  });
});
