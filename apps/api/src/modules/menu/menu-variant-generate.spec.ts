import { BadRequestException, ConflictException } from '@nestjs/common';
import type { MenuItem } from './interfaces';
import type { GenerateVariantsDto } from './dto';
import {
  defaultSkuPattern,
  internalEan13,
  lastInternalSequence,
  renderSku,
  skuToken,
  withGeneratedVariants,
} from './menu-variant-generate';
import { validEan13 } from './menu-variants';

/** RX-13: the variant matrix generator (pure; applied under the write lock). */

const item = (extra: Partial<MenuItem> = {}): MenuItem => ({
  id: 'dj',
  name: 'Denim jacket',
  price: 2499,
  mrp: 2999,
  categoryId: 'c1',
  isAvailable: true,
  sortOrder: 1,
  styleCode: 'DJ-24',
  createdAt: '',
  updatedAt: '',
  ...extra,
});

let n = 0;
const ids = () => `v-${++n}`;

const body = (
  extra: Partial<GenerateVariantsDto> = {},
): GenerateVariantsDto => ({
  axes: [
    { key: 'colour', label: 'Colour', values: ['Navy', 'Black'] },
    { key: 'size', label: 'Size', values: ['S', 'M', 'L'] },
  ],
  barcode: 'none',
  ...extra,
});

/** Error body of a thrown Nest exception. */
function caught(fn: () => unknown): {
  status: number;
  code?: string;
  details?: unknown;
} {
  try {
    fn();
  } catch (e) {
    const err = e as BadRequestException;
    const res = err.getResponse() as { code?: string; details?: unknown };
    return { status: err.getStatus(), code: res.code, details: res.details };
  }
  throw new Error('expected a throw');
}

describe('internal EAN-13 (RX-13)', () => {
  it('is 20 + a 10-digit sequence + the GS1 check digit', () => {
    expect(internalEan13(1)).toBe('2000000000015');
    expect(internalEan13(42)).toBe('2000000000428');
    expect(internalEan13(9_999_999_999)).toMatch(/^209999999999\d$/);
    for (const s of [1, 7, 10, 123, 98765, 4_000_000_001]) {
      const code = internalEan13(s);
      expect(code).toHaveLength(13);
      expect(validEan13(code)).toBe(true);
    }
  });

  it('refuses a sequence outside 1–9,999,999,999', () => {
    expect(caught(() => internalEan13(0)).code).toBe(
      'VARIANT_GEN_BARCODES_EXHAUSTED',
    );
    expect(caught(() => internalEan13(10_000_000_000)).code).toBe(
      'VARIANT_GEN_BARCODES_EXHAUSTED',
    );
  });

  it('continues after the highest valid 20… code; ignores GTINs, 29… and bad check digits', () => {
    expect(lastInternalSequence([])).toBe(0);
    expect(
      lastInternalSequence([
        internalEan13(7),
        internalEan13(3),
        '8901234567890',
        '2900000000011',
        '2000000000990', // wrong check digit: not ours
        'DJ-24-NAVY-S',
      ]),
    ).toBe(7);
  });
});

describe('SKU pattern (RX-13)', () => {
  it('upper-cases values and keeps only A–Z 0–9 per token; literals stay', () => {
    expect(skuToken('Navy Blue')).toBe('NAVYBLUE');
    expect(skuToken('32/34')).toBe('3234');
    expect(skuToken('Crème')).toBe('CREME');
    expect(
      renderSku('{style}-{colour}-{size}', 'dj-24', {
        colour: 'Navy Blue',
        size: 'xl',
      }),
    ).toBe('DJ24-NAVYBLUE-XL');
    expect(renderSku('TEE/{size}', undefined, { size: 'M' })).toBe('TEE/M');
    expect(defaultSkuPattern(['colour', 'size'])).toBe(
      '{style}-{colour}-{size}',
    );
  });

  it('refuses an unknown token, a stray brace, or {style} without a style', () => {
    expect(caught(() => renderSku('{fit}', 'X', { size: 'M' })).code).toBe(
      'VARIANT_GEN_SKU_PATTERN',
    );
    expect(caught(() => renderSku('{size', 'X', { size: 'M' })).code).toBe(
      'VARIANT_GEN_SKU_PATTERN',
    );
    expect(
      caught(() => renderSku('{style}-{size}', undefined, { size: 'M' })).code,
    ).toBe('VARIANT_GEN_STYLE_REQUIRED');
  });
});

describe('withGeneratedVariants (RX-13)', () => {
  beforeEach(() => (n = 0));

  it('makes the colour × size matrix: rows by the first axis, SKUs from the default pattern', () => {
    const out = withGeneratedVariants(item(), body(), ids, []);
    expect(out.item.variantAxes).toEqual([
      { key: 'colour', label: 'Colour' },
      { key: 'size', label: 'Size' },
    ]);
    expect(
      out.item.variants?.map((v) => [
        v.values.colour,
        v.values.size,
        v.sku,
        v.sortOrder,
      ]),
    ).toEqual([
      ['Navy', 'S', 'DJ24-NAVY-S', 0],
      ['Navy', 'M', 'DJ24-NAVY-M', 1],
      ['Navy', 'L', 'DJ24-NAVY-L', 2],
      ['Black', 'S', 'DJ24-BLACK-S', 3],
      ['Black', 'M', 'DJ24-BLACK-M', 4],
      ['Black', 'L', 'DJ24-BLACK-L', 5],
    ]);
    expect(out.addedIds).toHaveLength(6);
    // No price/MRP given: each variant inherits the item's.
    expect(
      out.item.variants?.every(
        (v) => v.price === undefined && v.mrp === undefined,
      ),
    ).toBe(true);
    expect(out.item.variants?.every((v) => v.barcode === undefined)).toBe(true);
  });

  it('trims and de-duplicates values case-insensitively', () => {
    const out = withGeneratedVariants(
      item(),
      body({
        axes: [{ key: 'size', label: 'Size', values: [' M ', 'm', 'L'] }],
      }),
      ids,
      [],
    );
    expect(out.item.variants?.map((v) => v.values.size)).toEqual(['M', 'L']);
  });

  it('allocates internal EAN-13s after the highest one in the catalog', () => {
    const other = item({
      id: 'tee',
      name: 'Tee',
      styleCode: 'T',
      barcode: internalEan13(41),
      variants: [
        {
          id: 'x',
          values: { size: 'M' },
          barcode: internalEan13(40),
          sortOrder: 0,
        },
      ],
      variantAxes: [{ key: 'size', label: 'Size' }],
    });
    const out = withGeneratedVariants(
      item(),
      body({
        barcode: 'internal',
        axes: [{ key: 'size', label: 'Size', values: ['S', 'M'] }],
      }),
      ids,
      [other],
    );
    expect(out.item.variants?.map((v) => [v.barcode, v.barcodeFormat])).toEqual(
      [
        [internalEan13(42), 'EAN13'],
        [internalEan13(43), 'EAN13'],
      ],
    );
  });

  it('sets price and MRP on new variants; saves a given style code on the item', () => {
    const out = withGeneratedVariants(
      item({ styleCode: undefined }),
      body({
        styleCode: ' ss-1 ',
        price: 1999,
        mrp: 2499,
        axes: [{ key: 'size', label: 'Size', values: ['M'] }],
      }),
      ids,
      [],
    );
    expect(out.item.styleCode).toBe('ss-1');
    expect(out.item.variants?.[0]).toMatchObject({
      sku: 'SS1-M',
      price: 1999,
      mrp: 2499,
    });
  });

  it('price ≤ MRP: refused on the body, and against the item when one side inherits', () => {
    expect(
      caught(() =>
        withGeneratedVariants(
          item(),
          body({ price: 3000, mrp: 2999 }),
          ids,
          [],
        ),
      ).code,
    ).toBe('VARIANT_GEN_PRICE_ABOVE_MRP');
    // MRP 2,000 below the item's own price 2,499 (price inherited).
    expect(() =>
      withGeneratedVariants(item(), body({ mrp: 2000 }), ids, []),
    ).toThrow(BadRequestException);
    // Price 3,500 above the item's MRP 2,999 (MRP inherited).
    expect(() =>
      withGeneratedVariants(item(), body({ price: 3500 }), ids, []),
    ).toThrow(BadRequestException);
  });

  it('RX-13 review: inherited sides give the coded 400; MRP 0 never lifts the item’s ceiling', () => {
    expect(
      caught(() => withGeneratedVariants(item(), body({ mrp: 2000 }), ids, []))
        .code,
    ).toBe('VARIANT_GEN_PRICE_ABOVE_MRP');
    expect(
      caught(() =>
        withGeneratedVariants(item(), body({ price: 3500 }), ids, []),
      ).code,
    ).toBe('VARIANT_GEN_PRICE_ABOVE_MRP');
    // MRP 0 = the item's 2,999, so 3,000 is still above it.
    expect(
      caught(() =>
        withGeneratedVariants(item(), body({ price: 3000, mrp: 0 }), ids, []),
      ).code,
    ).toBe('VARIANT_GEN_PRICE_ABOVE_MRP');
    const out = withGeneratedVariants(
      item(),
      body({ price: 1999, mrp: 0 }),
      ids,
      [],
    );
    expect(
      out.item.variants?.every((v) => v.mrp === undefined && v.price === 1999),
    ).toBe(true);
  });

  it('continues after a sequence used outside the catalog (a removed variant’s stock item)', () => {
    const out = withGeneratedVariants(
      item(),
      body({
        barcode: 'internal',
        axes: [{ key: 'size', label: 'Size', values: ['S'] }],
      }),
      ids,
      [],
      { usedSequence: 500 },
    );
    expect(out.item.variants?.[0].barcode).toBe(internalEan13(501));
  });

  it('a blank style code clears it; null keeps the item’s', () => {
    expect(
      caught(() =>
        withGeneratedVariants(item(), body({ styleCode: '' }), ids, []),
      ).code,
    ).toBe('VARIANT_GEN_STYLE_REQUIRED');
    const kept = withGeneratedVariants(
      item(),
      body({ styleCode: null, skuPattern: null }),
      ids,
      [],
    );
    expect(kept.item.styleCode).toBe('DJ-24');
    const cleared = withGeneratedVariants(
      item(),
      body({ styleCode: '', skuPattern: null }),
      ids,
      [],
    );
    expect(cleared.item.styleCode).toBeUndefined();
  });

  it('is additive: an existing combination keeps its id, codes, price and MRP', () => {
    const existing = item({
      variantAxes: [
        { key: 'colour', label: 'Shade' },
        { key: 'size', label: 'Size' },
      ],
      variants: [
        {
          id: 'keep',
          values: { colour: 'Navy', size: 'M' },
          sku: 'OLD-SKU',
          barcode: '8901234567890',
          price: 2199,
          mrp: 2599,
          sortOrder: 9,
          version: 3,
        },
      ],
    });
    const out = withGeneratedVariants(
      existing,
      body({ price: 1, mrp: 1 }),
      ids,
      [],
    );
    const kept = out.item.variants?.find((v) => v.id === 'keep');
    expect(kept).toMatchObject({
      sku: 'OLD-SKU',
      barcode: '8901234567890',
      price: 2199,
      mrp: 2599,
      sortOrder: 9,
    });
    expect(out.item.variants).toHaveLength(6);
    expect(out.addedIds).toHaveLength(5);
    expect(out.addedIds).not.toContain('keep');
    // The item's axis labels stay.
    expect(out.item.variantAxes?.[0].label).toBe('Shade');
  });

  it('refuses other axes on an item with variants', () => {
    const existing = item({
      variantAxes: [{ key: 'size', label: 'Size' }],
      variants: [{ id: 'a', values: { size: 'M' }, sortOrder: 0 }],
    });
    expect(
      caught(() => withGeneratedVariants(existing, body(), ids, [])).code,
    ).toBe('VARIANT_GEN_AXES_CHANGED');
  });

  it('a pattern that leaves an axis out is refused (two variants, one SKU)', () => {
    const r = caught(() =>
      withGeneratedVariants(
        item(),
        body({ skuPattern: '{style}-{size}' }),
        ids,
        [],
      ),
    );
    expect(r).toMatchObject({
      status: 400,
      code: 'VARIANT_GEN_SKU_NOT_UNIQUE',
    });
  });

  it('skuPattern null makes no SKUs', () => {
    const out = withGeneratedVariants(
      item(),
      body({ skuPattern: null }),
      ids,
      [],
    );
    expect(out.item.variants?.every((v) => v.sku === undefined)).toBe(true);
  });

  it('409 VARIANT_GEN_CODE_CLASH when a SKU is another item’s or variant’s code', () => {
    const other = item({
      id: 'o',
      name: 'Old jacket',
      sku: 'DJ24-NAVY-S',
      variantAxes: [{ key: 'size', label: 'Size' }],
      variants: [
        {
          id: 'ov',
          values: { size: 'M' },
          barcode: 'DJ24-BLACK-L',
          sortOrder: 0,
        },
      ],
    });
    const r = caught(() => withGeneratedVariants(item(), body(), ids, [other]));
    expect(r.status).toBe(409);
    expect(r.code).toBe('VARIANT_GEN_CODE_CLASH');
    expect(r.details).toEqual({ codes: ['DJ24-NAVY-S', 'DJ24-BLACK-L'] });
  });

  it('409 when a new SKU equals one of the item’s own kept codes', () => {
    const existing = item({
      variantAxes: [
        { key: 'colour', label: 'Colour' },
        { key: 'size', label: 'Size' },
      ],
      variants: [
        {
          id: 'k',
          values: { colour: 'Navy', size: 'S' },
          sku: 'DJ24-NAVY-M',
          sortOrder: 0,
        },
      ],
    });
    expect(() => withGeneratedVariants(existing, body(), ids, [])).toThrow(
      ConflictException,
    );
  });

  it('limits: 1–3 axes with values, 200 variants, no combos', () => {
    expect(
      caught(() => withGeneratedVariants(item(), body({ axes: [] }), ids, []))
        .code,
    ).toBe('VARIANT_GEN_AXES_INVALID');
    expect(
      caught(() =>
        withGeneratedVariants(
          item(),
          body({ axes: [{ key: 'size', label: 'Size', values: ['  '] }] }),
          ids,
          [],
        ),
      ).code,
    ).toBe('VARIANT_GEN_AXES_INVALID');
    const many = (k: string, count: number) => ({
      key: k,
      label: k,
      values: Array.from({ length: count }, (_, i) => `${k}${i}`),
    });
    expect(
      caught(() =>
        withGeneratedVariants(
          item(),
          body({ axes: [many('a', 15), many('b', 14)] }),
          ids,
          [],
        ),
      ).code,
    ).toBe('VARIANT_GEN_TOO_MANY');
    expect(() =>
      withGeneratedVariants(item({ isCombo: true }), body(), ids, []),
    ).toThrow(BadRequestException);
  });

  it('3k variants (15 styles × 200) generate quickly', () => {
    const items: MenuItem[] = [];
    const sizes = Array.from({ length: 10 }, (_, i) => `S${i}`);
    const colours = Array.from({ length: 20 }, (_, i) => `C${i}`);
    const t0 = performance.now();
    for (let s = 0; s < 15; s++) {
      const base = item({ id: `st${s}`, styleCode: `ST${s}` });
      const out = withGeneratedVariants(
        base,
        body({
          barcode: 'internal',
          axes: [
            { key: 'colour', label: 'Colour', values: colours },
            { key: 'size', label: 'Size', values: sizes },
          ],
        }),
        ids,
        items,
      );
      items.push(out.item);
    }
    const ms = performance.now() - t0;
    const all = items.flatMap((i) => i.variants ?? []);
    expect(all).toHaveLength(3000);
    expect(new Set(all.map((v) => v.barcode)).size).toBe(3000);
    expect(new Set(all.map((v) => v.sku)).size).toBe(3000);
    expect(ms).toBeLessThan(5000);
  });
});

describe('withGeneratedVariants: a scanned first barcode', () => {
  beforeEach(() => (n = 0));

  it('puts the scanned code on the first new variant; the rest get internal codes', () => {
    const out = withGeneratedVariants(
      item(),
      body({ barcode: 'internal', firstBarcode: ' 4006381333931 ' }),
      ids,
      [],
    );
    const [first, ...rest] = out.item.variants ?? [];
    expect(first?.values).toEqual({ colour: 'Navy', size: 'S' });
    expect(first?.barcode).toBe('4006381333931');
    expect(first?.barcodeFormat).toBe('EAN13');
    expect(rest.every((v) => v.barcode?.startsWith('20'))).toBe(true);
  });

  it('keeps an internal code without a format when it is not an EAN-13', () => {
    const out = withGeneratedVariants(
      item(),
      body({ firstBarcode: 'TAG-0042' }),
      ids,
      [],
    );
    expect(out.item.variants?.[0]?.barcode).toBe('TAG-0042');
    expect(out.item.variants?.[0]?.barcodeFormat).toBeUndefined();
    expect(out.item.variants?.[1]?.barcode).toBeUndefined();
  });

  it('CQ-29: a new style code another item has is refused; the item’s own passes', () => {
    const other = item({
      id: 'kurti',
      name: 'Festive kurti',
      styleCode: 'MFFK01',
    });
    expect(
      caught(() =>
        withGeneratedVariants(item(), body({ styleCode: 'mffk 01' }), ids, [
          item(),
          other,
        ]),
      ),
    ).toMatchObject({ status: 409, code: 'CATALOG_STYLE_CODE_TAKEN' });
    expect(() =>
      withGeneratedVariants(item(), body({ styleCode: 'dj 24' }), ids, [
        item(),
        other,
      ]),
    ).not.toThrow();
  });

  it('refuses a code another item carries: 409 CATALOG_CODE_TAKEN naming it', () => {
    const other = item({ id: 'tee', name: 'Plain tee', barcode: 'TAG-0042' });
    const err = caught(() =>
      withGeneratedVariants(item(), body({ firstBarcode: 'TAG-0042' }), ids, [
        other,
      ]),
    );
    expect(err).toEqual({
      status: 409,
      code: 'CATALOG_CODE_TAKEN',
      details: {
        field: 'barcode',
        codes: ['TAG-0042'],
        code: 'TAG-0042',
        item: 'Plain tee',
      },
    });
  });
});
