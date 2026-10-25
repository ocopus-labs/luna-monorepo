import {
  isPriceBookRevisionVerified,
  priceLinesForSync,
  taxInputsAtCapture,
  type SyncMenu,
} from './order-sync-pricing';
import { priceBookOf } from 'src/lib/sync/price-book';

const menu = (
  overrides: Partial<Record<string, number | boolean>> = {},
): SyncMenu => ({
  revision: 5,
  categories: [{ id: 'c-1' }],
  modifierGroups: [
    {
      id: 'g-size',
      name: 'Size',
      options: [
        { id: 'o-l', name: 'Large', price: Number(overrides.large ?? 30) },
      ],
    },
  ],
  items: [
    {
      id: 'm-1',
      name: 'Pizza',
      price: Number(overrides.pizza ?? 200),
      categoryId: 'c-1',
      isAvailable: overrides.pizzaAvailable === false ? false : true,
      modifierGroupIds: ['g-size'],
    },
    { id: 'm-2', name: 'Cola', price: 50, categoryId: 'c-1' },
  ],
});

const pizzaLarge = {
  menuItemId: 'm-1',
  name: 'Pizza',
  quantity: 2,
  basePrice: 1, // the device's figure is ignored
  modifiers: { size: { id: 'o-l', name: 'Large', price: 30 } },
};

const book = (m: SyncMenu, verified = true) => ({
  revision: 4,
  verified,
  pricing: priceBookOf(m),
});

describe('priceLinesForSync (offline-write-brief §4.1, §4.2)', () => {
  it('cited revision = current: priced from the menu, no flag when the capture matches', () => {
    const r = priceLinesForSync({
      current: menu(),
      citedRevision: 5,
      lines: [pizzaLarge],
      capturedUnitPrices: [230],
    });
    expect(r.lines[0]).toMatchObject({
      basePrice: 200,
      modifierUnitPrice: 30,
      totalPrice: 460,
    });
    expect([...r.flags]).toEqual([]);
  });

  it('cited = current but a different captured price: today’s price, flagged repriced with both figures', () => {
    const r = priceLinesForSync({
      current: menu(),
      citedRevision: 5,
      lines: [pizzaLarge],
      capturedUnitPrices: [99],
    });
    expect(r.lines[0].totalPrice).toBe(460);
    expect([...r.flags]).toEqual(['repriced']);
    expect(r.repriced).toEqual([
      { lineIndex: 0, menuItemId: 'm-1', captured: 99, charged: 230 },
    ]);
  });

  it('verified older revision with a matching capture: R’s price (options too), flagged priced_from_offline_menu', () => {
    const r = priceLinesForSync({
      current: menu({ pizza: 250, large: 40 }),
      book: book(menu()),
      citedRevision: 4,
      lines: [pizzaLarge],
      capturedUnitPrices: [230],
    });
    expect(r.lines[0].totalPrice).toBe(460);
    expect([...r.flags]).toEqual(['priced_from_offline_menu']);
  });

  it('verified R with the same price as today: no flag', () => {
    const r = priceLinesForSync({
      current: menu(),
      book: book(menu()),
      citedRevision: 4,
      lines: [pizzaLarge],
      capturedUnitPrices: [230],
    });
    expect([...r.flags]).toEqual([]);
  });

  it('an unverified revision: today’s prices, flagged when the capture differs', () => {
    const r = priceLinesForSync({
      current: menu({ pizza: 250 }),
      book: book(menu(), false),
      citedRevision: 4,
      lines: [pizzaLarge],
      capturedUnitPrices: [230],
    });
    expect(r.lines[0].totalPrice).toBe(560);
    expect([...r.flags]).toEqual(['repriced']);
  });

  it('an 86’d item or option is sold and flagged (allowUnavailable on the sync path only)', () => {
    const r = priceLinesForSync({
      current: menu({ pizzaAvailable: false }),
      citedRevision: 5,
      lines: [pizzaLarge],
      capturedUnitPrices: [230],
    });
    expect(r.lines).toHaveLength(1);
    expect([...r.flags]).toEqual(['sold_while_unavailable']);
  });

  it('an item deleted since but in R: priced and named from R, flagged item_deleted; R’s copy is in the menu for tax/kitchen', () => {
    const current = menu();
    current.items = current.items.filter((i) => i.id !== 'm-2');
    const r = priceLinesForSync({
      current,
      book: book(menu()),
      citedRevision: 4,
      lines: [{ menuItemId: 'm-2', name: 'Cola', quantity: 1 }],
      capturedUnitPrices: [50],
    });
    expect(r.lines[0]).toMatchObject({ name: 'Cola', totalPrice: 50 });
    expect([...r.flags]).toEqual(['item_deleted']);
    expect(r.menu.items.map((i) => i.id)).toContain('m-2');
  });

  it('an item in neither menu throws ORDER_ITEM_INVALID with the line index', () => {
    expect(() =>
      priceLinesForSync({
        current: menu(),
        citedRevision: 5,
        lines: [
          { menuItemId: 'm-2', name: 'Cola', quantity: 1 },
          { menuItemId: 'm-x', name: 'X', quantity: 1 },
        ],
      }),
    ).toThrow(
      expect.objectContaining({
        code: 'ORDER_ITEM_INVALID',
        details: expect.objectContaining({
          reason: 'item_not_found',
          lineIndex: 1,
        }),
      }),
    );
  });
});

describe('isPriceBookRevisionVerified (§4.1 rule 1)', () => {
  const t = (m: number) => new Date(Date.UTC(2026, 9, 15, 10, m));
  const base = {
    currentRevision: 6,
    capturedAt: t(30),
    windowStart: t(0),
    toleranceMs: 10 * 60_000,
  };
  it('R published before the capture and replaced after the grant was issued: verified', () => {
    expect(
      isPriceBookRevisionVerified({
        ...base,
        book: { revision: 5, publishedAt: t(-60) },
        next: { publishedAt: t(20) },
      }),
    ).toBe(true);
  });
  it('R replaced before the device could have had it: not verified', () => {
    expect(
      isPriceBookRevisionVerified({
        ...base,
        book: { revision: 5, publishedAt: t(-60) },
        next: { publishedAt: t(-5) },
      }),
    ).toBe(false);
  });
  it('R published after the capture (beyond the tolerance), or missing: not verified', () => {
    expect(
      isPriceBookRevisionVerified({
        ...base,
        book: { revision: 5, publishedAt: t(50) },
        next: null,
      }),
    ).toBe(false);
    expect(
      isPriceBookRevisionVerified({ ...base, book: null, next: null }),
    ).toBe(false);
  });
  it('a revision with no successor must be the current one', () => {
    expect(
      isPriceBookRevisionVerified({
        ...base,
        book: { revision: 6, publishedAt: t(-60) },
        next: null,
      }),
    ).toBe(true);
    expect(
      isPriceBookRevisionVerified({
        ...base,
        book: { revision: 5, publishedAt: t(-60) },
        next: null,
      }),
    ).toBe(false);
  });
});

describe('taxInputsAtCapture (§4.1 tax at supply time)', () => {
  it('uses the row in force at capture only when the settings changed since', () => {
    const row = { settings: { taxRate: 12, tax: { enabled: true } } };
    expect(taxInputsAtCapture({ inForce: row, changedSince: true })).toEqual(
      row.settings,
    );
    expect(
      taxInputsAtCapture({ inForce: row, changedSince: false }),
    ).toBeNull();
  });
  it('no history row covering the capture = the current settings', () => {
    expect(
      taxInputsAtCapture({ inForce: null, changedSince: true }),
    ).toBeNull();
  });
});

describe('priceLinesForSync with variants (CAT-9)', () => {
  const shop = (
    variants: Array<Record<string, unknown>> | undefined,
    revision = 5,
  ): SyncMenu => ({
    revision,
    categories: [{ id: 'c-1' }],
    modifierGroups: [],
    items: [
      {
        id: 'tee',
        name: 'Tee',
        price: 999,
        categoryId: 'c-1',
        ...(variants && {
          variantAxes: [{ key: 'size', label: 'Size' }],
          variants,
        }),
      } as unknown as SyncMenu['items'][number],
    ],
  });
  const xl = (price?: number, extra: Record<string, unknown> = {}) => ({
    id: 'v-xl',
    values: { size: 'XL' },
    ...(price !== undefined && { price }),
    ...extra,
  });
  const line = (variantId?: string) => ({
    menuItemId: 'tee',
    name: 'Tee',
    quantity: 1,
    basePrice: 1, // ignored on the sync path
    ...(variantId && { variantId }),
  });

  it("prices a variant line from today's menu, keeping the variant", () => {
    const r = priceLinesForSync({
      current: shop([xl(1099)]),
      citedRevision: 5,
      lines: [line('v-xl')],
      capturedUnitPrices: [1099],
    });
    expect(r.lines[0]).toMatchObject({
      basePrice: 1099,
      name: 'Tee · XL',
      variant: { id: 'v-xl', label: 'XL' },
    });
    expect([...r.flags]).toEqual([]);
  });

  it("honours a verified v2 book at R's variant price", () => {
    const r = priceLinesForSync({
      current: shop([xl(1199)]),
      book: book(shop([xl(1099)], 4)),
      citedRevision: 4,
      lines: [line('v-xl')],
      capturedUnitPrices: [1099],
    });
    expect(book(shop([xl(1099)], 4)).pricing.v).toBe(2);
    expect(r.lines[0].basePrice).toBe(1099);
    expect([...r.flags]).toEqual(['priced_from_offline_menu']);
  });

  it('a variant switched off since the capture is sold and flagged', () => {
    const r = priceLinesForSync({
      current: shop([xl(1099, { isAvailable: false })]),
      citedRevision: 5,
      lines: [line('v-xl')],
      capturedUnitPrices: [1099],
    });
    expect(r.lines[0].basePrice).toBe(1099);
    expect([...r.flags]).toContain('sold_while_unavailable');
  });

  it("a variant-less line from a v1 book, when today's item has variants: R's price, not flagged deleted", () => {
    const r = priceLinesForSync({
      current: shop([xl(1099)]),
      book: book(shop(undefined, 4)),
      citedRevision: 4,
      lines: [line()],
      capturedUnitPrices: [999],
    });
    expect(r.lines[0].basePrice).toBe(999);
    expect([...r.flags]).toEqual(['priced_from_offline_menu']);
  });

  it("a variant R had but today's item lost: R's variant price, not flagged deleted", () => {
    const r = priceLinesForSync({
      current: shop([{ id: 'v-m', values: { size: 'M' } }]),
      book: book(shop([xl(1099)], 4)),
      citedRevision: 4,
      lines: [line('v-xl')],
      capturedUnitPrices: [1099],
    });
    expect(r.lines[0].basePrice).toBe(1099);
    expect([...r.flags]).toEqual(['priced_from_offline_menu']);
  });

  it('a variant-less line no menu can price is refused (variant_required)', () => {
    expect(() =>
      priceLinesForSync({
        current: shop([xl(1099)]),
        citedRevision: 5,
        lines: [line()],
        capturedUnitPrices: [999],
      }),
    ).toThrow(/variant/i);
  });
});
