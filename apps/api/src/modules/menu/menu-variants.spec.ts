import { BadRequestException, NotFoundException } from '@nestjs/common';
import { optionIdsOf } from 'src/lib/inventory/consumption';
import { priceSubmittedLines } from 'src/modules/order/order-line-pricing';
import type { MenuItem } from './interfaces';
import {
  validEan13,
  withoutVariant,
  withVariantPatched,
  withVariantSet,
} from './menu-variants';

/** CAT-9: the variant-set rules the menu service applies under the write lock. */

const item = (extra: Partial<MenuItem> = {}): MenuItem => ({
  id: 'tee',
  name: 'Tee',
  price: 999,
  mrp: 1299,
  categoryId: 'c1',
  isAvailable: true,
  sortOrder: 1,
  createdAt: '',
  updatedAt: '',
  ...extra,
});

let n = 0;
const ids = () => `new-${++n}`;
const axes = [
  { key: 'size', label: 'Size' },
  { key: 'colour', label: 'Colour' },
];

describe('menu variants (CAT-9)', () => {
  beforeEach(() => (n = 0));

  it('builds a set: new ids, trimmed values and codes, sort order by position', () => {
    const out = withVariantSet(
      item(),
      {
        axes,
        variants: [
          { values: { size: ' M ', colour: 'Navy' }, sku: ' TEE-M ' },
          { values: { size: 'L', colour: 'Navy' }, price: 1099 },
        ],
      },
      ids,
    );
    expect(out.variantAxes).toEqual(axes);
    expect(out.variants).toEqual([
      {
        id: 'new-1',
        values: { size: 'M', colour: 'Navy' },
        sku: 'TEE-M',
        sortOrder: 0,
      },
      {
        id: 'new-2',
        values: { size: 'L', colour: 'Navy' },
        price: 1099,
        sortOrder: 1,
      },
    ]);
  });

  it('keeps existing ids and clears a price with null', () => {
    const base = item({
      variantAxes: [{ key: 'size', label: 'Size' }],
      variants: [
        {
          id: 'v1',
          values: { size: 'M' },
          price: 1100,
          sortOrder: 0,
          version: 4,
        },
      ],
    });
    const out = withVariantSet(
      base,
      {
        axes: [{ key: 'size', label: 'Size' }],
        variants: [{ id: 'v1', values: { size: 'M' }, price: null }],
      },
      ids,
    );
    expect(out.variants).toEqual([
      { id: 'v1', values: { size: 'M' }, sortOrder: 0 },
    ]);
  });

  it.each([
    [
      'a missing axis value',
      { axes, variants: [{ values: { size: 'M' } }] },
      BadRequestException,
    ],
    [
      'an unknown axis',
      { axes, variants: [{ values: { size: 'M', colour: 'Red', fit: 'x' } }] },
      BadRequestException,
    ],
    [
      'a repeated combination (case-insensitive)',
      {
        axes,
        variants: [
          { values: { size: 'M', colour: 'Red' } },
          { values: { size: 'm', colour: 'red' } },
        ],
      },
      BadRequestException,
    ],
    [
      'variants without axes',
      { axes: [], variants: [{ values: {} }] },
      BadRequestException,
    ],
    [
      'a repeated axis key',
      { axes: [axes[0], axes[0]], variants: [] },
      BadRequestException,
    ],
    [
      'an id the item does not have',
      { axes, variants: [{ id: 'zzz', values: { size: 'M', colour: 'Red' } }] },
      NotFoundException,
    ],
    [
      'a price above the MRP (inherited)',
      {
        axes,
        variants: [{ values: { size: 'M', colour: 'Red' }, price: 1300 }],
      },
      BadRequestException,
    ],
    [
      'a bad EAN-13 check digit',
      {
        axes,
        variants: [
          {
            values: { size: 'M', colour: 'Red' },
            barcode: '8901234567891',
            barcodeFormat: 'EAN13',
          },
        ],
      },
      BadRequestException,
    ],
  ])('refuses %s', (_label, dto, error) => {
    expect(() => withVariantSet(item(), dto as never, ids)).toThrow(error);
  });

  it('refuses variants on a combo and on an item a combo includes', () => {
    const dto = { axes, variants: [{ values: { size: 'M', colour: 'Red' } }] };
    expect(() =>
      withVariantSet(item({ isCombo: true }), dto as never, ids),
    ).toThrow(BadRequestException);
    const combo = item({
      id: 'meal',
      isCombo: true,
      comboComponents: [{ menuItemId: 'tee', name: 'Tee', quantity: 1 }],
    });
    expect(() => withVariantSet(item(), dto as never, ids, [combo])).toThrow(
      BadRequestException,
    );
    // Clearing variants is always allowed.
    expect(() =>
      withVariantSet(item({ isCombo: true }), { axes: [], variants: [] }, ids),
    ).not.toThrow();
  });

  it('RX-13: an MRP of 0 is the item’s (it never lifts the item’s ceiling)', () => {
    const out = withVariantSet(
      item(),
      { axes: [axes[0]], variants: [{ values: { size: 'M' }, mrp: 0 }] },
      ids,
    );
    expect(out.variants?.[0].mrp).toBeUndefined();
    expect(() =>
      withVariantSet(
        item(),
        {
          axes: [axes[0]],
          variants: [{ values: { size: 'M' }, price: 1500, mrp: 0 }],
        },
        ids,
      ),
    ).toThrow(BadRequestException);
  });

  it('an empty set makes the item plain again', () => {
    const base = item({
      variantAxes: axes,
      variants: [
        { id: 'v1', values: { size: 'M', colour: 'R' }, sortOrder: 0 },
      ],
    });
    const out = withVariantSet(base, { axes: [], variants: [] }, ids);
    expect(out).not.toHaveProperty('variants');
    expect(out).not.toHaveProperty('variantAxes');
  });

  it('patches one variant and removes one (the last makes the item plain)', () => {
    const base = item({
      variantAxes: [{ key: 'size', label: 'Size' }],
      variants: [
        { id: 'v1', values: { size: 'M' }, sortOrder: 0 },
        { id: 'v2', values: { size: 'L' }, sortOrder: 1 },
      ],
    });
    expect(
      withVariantPatched(base, 'v2', { isAvailable: false, mrp: 1500 })
        .variants[1],
    ).toEqual({
      id: 'v2',
      values: { size: 'L' },
      isAvailable: false,
      mrp: 1500,
      sortOrder: 1,
    });
    expect(() => withVariantPatched(base, 'nope', {})).toThrow(
      NotFoundException,
    );
    const one = withoutVariant(base, 'v1');
    expect(one.variants.map((v) => v.id)).toEqual(['v2']);
    expect(withoutVariant(one, 'v2')).not.toHaveProperty('variantAxes');
  });

  it('validates EAN-13 check digits', () => {
    expect(validEan13('4006381333931')).toBe(true);
    expect(validEan13('4006381333932')).toBe(false);
    expect(validEan13('400638133393')).toBe(false);
  });
});

describe('variants on the money path (CAT-9)', () => {
  const menu = {
    items: [
      {
        id: 'tee',
        name: 'Tee',
        price: 999,
        variants: [{ id: 'v1', values: { size: 'M' } }],
        variantAxes: [{ key: 'size', label: 'Size' }],
      },
    ],
  };

  it('the API refuses a variant-less line with a 400 ORDER_ITEM_INVALID variant_required', () => {
    try {
      priceSubmittedLines(menu, [
        { menuItemId: 'tee', quantity: 1, basePrice: 999 },
      ]);
      throw new Error('expected a refusal');
    } catch (e) {
      const http = e as {
        getStatus: () => number;
        getResponse: () => { code: string; details: { reason: string } };
      };
      expect(http.getStatus()).toBe(400);
      expect(http.getResponse()).toMatchObject({
        code: 'ORDER_ITEM_INVALID',
        details: {
          reason: 'variant_required',
          lineIndex: 0,
          menuItemId: 'tee',
        },
      });
    }
  });

  it("a line's variant is its first option id, so its recipe (stock link) applies", () => {
    expect(optionIdsOf({ size: { id: 's1' } }, 'v1')).toEqual(['v1', 's1']);
    expect(optionIdsOf({ size: { id: 's1' } })).toEqual(['s1']);
    expect(optionIdsOf(undefined, null)).toEqual([]);
  });
});
