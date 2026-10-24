import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  assertOverrideAllowed,
  DEFAULT_LOCKED_FIELDS,
  mergePolicy,
  overridePriceOf,
  policyOf,
  priceBand,
  type BrandPolicy,
} from './catalog-policy';

/** CAT-8a: the brand override policy (foundations plan §3.2, §9 Q7). */

const free: BrandPolicy = {
  pricePolicy: 'free',
  priceBandPct: null,
  lockedFields: [...DEFAULT_LOCKED_FIELDS],
};
const band = (pct: string, lockedFields: string[] = []): BrandPolicy => ({
  pricePolicy: 'band',
  priceBandPct: pct,
  lockedFields,
});
const locked: BrandPolicy = {
  pricePolicy: 'locked',
  priceBandPct: null,
  lockedFields: [],
};

function codeOf(fn: () => void): { status: number; body: unknown } | null {
  try {
    fn();
    return null;
  } catch (e) {
    if (e instanceof ConflictException || e instanceof BadRequestException) {
      return { status: e.getStatus(), body: e.getResponse() };
    }
    throw e;
  }
}

describe('brand override policy (CAT-8a)', () => {
  it('free: any non-negative price, hidden and sort order', () => {
    expect(
      codeOf(() =>
        assertOverrideAllowed(free, '200', {
          price: '9999',
          hidden: true,
          sortOrder: 4,
        }),
      ),
    ).toBeNull();
  });

  it('band ±N%: edges inclusive, exact decimals, one paisa past either edge refused', () => {
    const p = band('10.00');
    for (const ok of ['180', '220', '200', '180.0000', '219.9999']) {
      expect(
        codeOf(() => assertOverrideAllowed(p, '200', { price: ok })),
      ).toBeNull();
    }
    for (const bad of ['179.99', '220.01', '0', '179.9999']) {
      expect(
        codeOf(() => assertOverrideAllowed(p, '200', { price: bad })),
      ).toEqual({
        status: 400,
        body: expect.objectContaining({
          code: 'CATALOG_PRICE_OUT_OF_BAND',
          details: {
            brandPrice: '200',
            bandPct: '10.00',
            min: '180',
            max: '220',
          },
        }) as unknown,
      });
    }
    // A fractional band on a fractional price: 12.5 % of 99.99.
    const { min, max } = priceBand('99.99', '12.50');
    expect(min.toString()).toBe('87.49125');
    expect(max.toString()).toBe('112.48875');
    expect(
      codeOf(() =>
        assertOverrideAllowed(band('12.50'), '99.99', { price: '87.4912' }),
      )?.status,
    ).toBe(400);
    expect(
      codeOf(() =>
        assertOverrideAllowed(band('12.50'), '99.99', { price: '87.4913' }),
      ),
    ).toBeNull();
    // A 0 % band allows exactly the brand price.
    expect(
      codeOf(() => assertOverrideAllowed(band('0.00'), '50', { price: '50' })),
    ).toBeNull();
    expect(
      codeOf(() =>
        assertOverrideAllowed(band('0.00'), '50', { price: '50.01' }),
      )?.status,
    ).toBe(400);
  });

  it('locked (or `price` in locked_fields): any price refused with CATALOG_OVERRIDE_LOCKED', () => {
    for (const p of [locked, { ...free, lockedFields: ['price'] }]) {
      expect(
        codeOf(() => assertOverrideAllowed(p, '200', { price: '200' })),
      ).toEqual({
        status: 409,
        body: expect.objectContaining({
          code: 'CATALOG_OVERRIDE_LOCKED',
          details: { field: 'price' },
        }) as unknown,
      });
    }
  });

  it('clearing is always allowed; availability is always the outlet’s', () => {
    const all = {
      pricePolicy: 'locked' as const,
      priceBandPct: null,
      lockedFields: ['price', 'hidden', 'sortOrder'],
    };
    expect(
      codeOf(() =>
        assertOverrideAllowed(all, '200', {
          price: null,
          hidden: false,
          sortOrder: null,
          isAvailable: false,
        }),
      ),
    ).toBeNull();
  });

  it('locked hidden / sortOrder refuse those fields only', () => {
    const p = band('5.00', ['hidden', 'sortOrder']);
    expect(
      (
        codeOf(() => assertOverrideAllowed(p, '100', { hidden: true }))
          ?.body as { details: unknown }
      ).details,
    ).toEqual({ field: 'hidden' });
    expect(
      (
        codeOf(() => assertOverrideAllowed(p, '100', { sortOrder: 2 }))
          ?.body as { details: unknown }
      ).details,
    ).toEqual({ field: 'sortOrder' });
    expect(
      codeOf(() => assertOverrideAllowed(p, '100', { price: '104' })),
    ).toBeNull();
  });
});

describe('mergePolicy (CAT-8a)', () => {
  it('band needs a percentage; other policies drop it', () => {
    expect(() => mergePolicy(free, { pricePolicy: 'band' })).toThrow(
      BadRequestException,
    );
    expect(
      mergePolicy(free, { pricePolicy: 'band', priceBandPct: 7.5 }),
    ).toEqual({
      ...free,
      pricePolicy: 'band',
      priceBandPct: '7.50',
      lockedFields: [...DEFAULT_LOCKED_FIELDS].sort(),
    });
    expect(
      mergePolicy(band('7.50'), { pricePolicy: 'locked' }).priceBandPct,
    ).toBeNull();
    // Absent keys keep the stored value.
    expect(mergePolicy(band('7.50'), {}).priceBandPct).toBe('7.50');
  });

  it('refuses unknown policies, out-of-range bands, unknown fields and an availability lock', () => {
    expect(() => mergePolicy(free, { pricePolicy: 'cheap' })).toThrow(
      BadRequestException,
    );
    expect(() =>
      mergePolicy(free, { pricePolicy: 'band', priceBandPct: 101 }),
    ).toThrow(BadRequestException);
    expect(() =>
      mergePolicy(free, { pricePolicy: 'band', priceBandPct: -1 }),
    ).toThrow(BadRequestException);
    expect(() => mergePolicy(free, { lockedFields: ['isAvailable'] })).toThrow(
      /availability is always the outlet/,
    );
    expect(() => mergePolicy(free, { lockedFields: ['colour'] })).toThrow(
      BadRequestException,
    );
  });

  it('dedupes and sorts locked fields', () => {
    expect(
      mergePolicy(free, { lockedFields: ['price', 'name', 'price'] })
        .lockedFields,
    ).toEqual(['name', 'price']);
  });

  it('reads database rows', () => {
    expect(
      policyOf({
        pricePolicy: 'band',
        priceBandPct: '10',
        lockedFields: ['sku', 'name'],
      }),
    ).toEqual({
      pricePolicy: 'band',
      priceBandPct: '10.00',
      lockedFields: ['name', 'sku'],
    });
  });
});

describe('overridePriceOf (CAT-8a)', () => {
  it('canonical 4-decimal strings; float noise is the value it stands for', () => {
    expect(overridePriceOf(180)).toBe('180');
    expect(overridePriceOf(0.1 + 0.2)).toBe('0.3');
    expect(overridePriceOf(12.3456)).toBe('12.3456');
    expect(overridePriceOf(null)).toBeNull();
    expect(overridePriceOf(undefined)).toBeUndefined();
  });

  it('noise at any magnitude is absorbed; a real 5th decimal is refused at any magnitude', () => {
    expect(overridePriceOf(199.99 * 1.1)).toBe('219.989');
    expect(overridePriceOf(1234567.8912)).toBe('1234567.8912');
    expect(() => overridePriceOf(123456.12345)).toThrow(BadRequestException);
    expect(() => overridePriceOf(12.34567)).toThrow(BadRequestException);
  });

  it('the out-of-band message shows whole paise inside the exact band', () => {
    try {
      assertOverrideAllowed(band('10.00'), '199.99', { price: '250' });
    } catch (e) {
      expect((e as BadRequestException).message).toContain(
        'between 180.00 and 219.98',
      );
      expect(
        ((e as BadRequestException).getResponse() as { details: unknown })
          .details,
      ).toMatchObject({ min: '179.991', max: '219.989' });
    }
    expect.assertions(2);
  });

  it('refuses negatives, non-finite values and more than 4 decimals', () => {
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, 1.23456]) {
      expect(() => overridePriceOf(bad)).toThrow(BadRequestException);
    }
  });
});
