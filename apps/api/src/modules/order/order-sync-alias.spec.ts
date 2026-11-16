import { priceBookOf } from 'src/lib/sync/price-book';
import {
  aliasedLine,
  priceLinesForSync,
  type SyncMenu,
} from './order-sync-pricing';

/** A pricing row with the tax fields the price book also carries. */
type Taxed = { taxCode?: string; customTaxRate?: number };
const item = (
  o: SyncMenu['items'][number] & Taxed,
): SyncMenu['items'][number] => o;
const taxed = (o: unknown) => o as Taxed | undefined;

/**
 * ML-5 review H2: an offline (or hub) sale captured before its item was
 * shared with all locations cites the old local item X. At sync, X is gone
 * from today's menu: the sale must still be priced (never refused: it is
 * paid) and its lines must carry what deducts stock.
 */

const sizes = (id: string, large: string) => ({
  id,
  name: 'Size',
  options: [{ id: large, name: 'Large', price: 30 }],
});

/** Before the share: the outlet's own X (size Large). */
const before: SyncMenu = {
  revision: 4,
  categories: [{ id: 'c-1' }],
  modifierGroups: [sizes('g-x', 'x-large')],
  items: [
    item({
      id: 'x',
      name: 'Kurta',
      price: 200,
      categoryId: 'c-1',
      taxCode: '6211',
      modifierGroupIds: ['g-x'],
    }),
  ],
};

/** After: X archived, the brand item Y (its Large is `y-large`). */
const after: SyncMenu = {
  revision: 6,
  categories: [{ id: 'c-1' }],
  modifierGroups: [sizes('g-y', 'y-large')],
  items: [
    {
      id: 'y',
      name: 'Kurta',
      price: 200,
      categoryId: 'c-1',
      modifierGroupIds: ['g-y'],
    },
  ],
};

/** Today the brand item costs more: 250 + Large 30 = 280. */
const dearer: SyncMenu = {
  ...after,
  items: [{ ...after.items[0], price: 250 }],
};

const aliases = new Map([
  ['x', { itemId: 'y', optionMap: { 'x-large': 'y-large', 'g-x': 'g-y' } }],
]);

const line = {
  menuItemId: 'x',
  name: 'Kurta',
  quantity: 1,
  modifiers: { size: { id: 'x-large', name: 'Large', price: 30 } },
};

describe('ML-5 offline sync of a sale citing a shared item', () => {
  it('verified revision: booked as the old item exactly as captured, flagged item_shared', () => {
    const r = priceLinesForSync({
      current: dearer,
      book: { revision: 4, verified: true, pricing: priceBookOf(before) },
      citedRevision: 4,
      lines: [line],
      capturedUnitPrices: [230],
      aliases,
    });
    expect(r.lines[0].menuItem.id).toBe('x');
    expect(taxed(r.lines[0].menuItem)?.taxCode).toBe('6211');
    expect(r.lines[0].modifiers?.size?.id).toBe('x-large');
    expect(r.lines[0].totalPrice).toBe(230);
    expect([...r.flags]).toEqual(['item_shared']);
    expect(r.underCharged.size).toBe(0);
    // The order's menu carries R's copy of X (its tax), for this line only.
    expect(taxed(r.menu.items.find((i) => i.id === 'x'))?.taxCode).toBe('6211');
  });

  it('R3-1: unverified revision: priced as the brand item today, repriced + item_shared, write-off bound to the book price', () => {
    const r = priceLinesForSync({
      current: dearer,
      book: { revision: 4, verified: false, pricing: priceBookOf(before) },
      citedRevision: 4,
      lines: [line],
      // The device charged exactly the (unverified) book's 230.
      capturedUnitPrices: [230],
      aliases,
    });
    expect(r.lines[0].menuItem.id).toBe('y');
    expect(r.lines[0].modifiers?.size?.id).toBe('y-large');
    expect(r.lines[0].totalPrice).toBe(280);
    expect([...r.flags].sort()).toEqual(['item_shared', 'repriced']);
    expect(r.repriced).toEqual([
      { lineIndex: 0, menuItemId: 'x', captured: 230, charged: 280 },
    ]);
    // §4.1: the book holds the captured 230, so the write-off is bound to it.
    expect([...r.underCharged]).toEqual([[0, 230]]);
    // X's unverified copy never reaches the order's menu.
    expect(r.menu.items.some((i) => i.id === 'x')).toBe(false);
  });

  it('R3-1: no write-off bound when the captured price is not the book price', () => {
    const r = priceLinesForSync({
      current: dearer,
      book: { revision: 4, verified: false, pricing: priceBookOf(before) },
      citedRevision: 4,
      lines: [line],
      capturedUnitPrices: [150],
      aliases,
    });
    expect(r.lines[0].totalPrice).toBe(280);
    expect([...r.flags].sort()).toEqual(['item_shared', 'repriced']);
    expect(r.underCharged.size).toBe(0);
  });

  it('without any book of R: priced as the brand item today, still flagged', () => {
    const r = priceLinesForSync({
      current: after,
      book: null,
      citedRevision: 4,
      lines: [line],
      capturedUnitPrices: [230],
      aliases,
    });
    expect(r.lines[0].menuItem.id).toBe('y');
    expect([...r.flags]).toEqual(['item_shared']);
  });

  it('Match case (verified): an old local line and a brand line in one order each keep their own tax', () => {
    // R: the outlet's own L (HSN 6204, 12%) beside the brand item Y (6211, 5%).
    const r4: SyncMenu = {
      ...before,
      items: [
        item({
          id: 'l',
          name: 'House kurta',
          price: 200,
          categoryId: 'c-1',
          taxCode: '6204',
          customTaxRate: 12,
        }),
        item({
          id: 'y',
          name: 'Kurta',
          price: 200,
          categoryId: 'c-1',
          taxCode: '6211',
          customTaxRate: 5,
        }),
      ],
      modifierGroups: [],
    };
    const now: SyncMenu = {
      ...after,
      items: [r4.items[1]],
      modifierGroups: [],
    };
    const priced = (verified: boolean) =>
      priceLinesForSync({
        current: now,
        book: { revision: 4, verified, pricing: priceBookOf(r4) },
        citedRevision: 4,
        lines: [
          { menuItemId: 'l', name: 'House kurta', quantity: 1 },
          { menuItemId: 'y', name: 'Kurta', quantity: 1 },
        ],
        capturedUnitPrices: [200, 200],
        aliases: new Map([['l', { itemId: 'y', optionMap: {} }]]),
      });
    const taxes = (r: ReturnType<typeof priceLinesForSync>) =>
      r.lines.map((l) => [
        l.menuItem.id,
        taxed(l.menuItem)?.taxCode,
        taxed(l.menuItem)?.customTaxRate,
      ]);
    const r = priced(true);
    expect(taxes(r)).toEqual([
      ['l', '6204', 12],
      ['y', '6211', 5],
    ]);
    const taxOf = (id: string) => r.menu.items.find((i) => i.id === id);
    expect([taxed(taxOf('l'))?.taxCode, taxed(taxOf('y'))?.taxCode]).toEqual([
      '6204',
      '6211',
    ]);
    // R3-1: unverified, R's copy of L isn't trusted: L is the brand item today.
    expect(taxes(priced(false))).toEqual([
      ['y', '6211', 5],
      ['y', '6211', 5],
    ]);
  });

  it('without the alias the same unverified sale is refused (the bug)', () => {
    expect(() =>
      priceLinesForSync({
        current: after,
        book: { revision: 4, verified: false, pricing: priceBookOf(before) },
        citedRevision: 4,
        lines: [line],
        capturedUnitPrices: [230],
      }),
    ).toThrow();
  });

  describe('F-17: the brand item 86’d at the outlet today', () => {
    /** Y switched off (86'd) at this outlet since the capture. */
    const off: SyncMenu = {
      ...after,
      items: [{ ...after.items[0], isAvailable: false }],
    };
    /** Y on, but its Large switched off. */
    const optionOff: SyncMenu = {
      ...after,
      modifierGroups: [
        {
          ...after.modifierGroups[0],
          options: [
            { id: 'y-large', name: 'Large', price: 30, isAvailable: false },
          ],
        },
      ],
    };

    it('unverified: still sold as the brand item, flagged sold_while_unavailable', () => {
      const r = priceLinesForSync({
        current: off,
        book: { revision: 4, verified: false, pricing: priceBookOf(before) },
        citedRevision: 4,
        lines: [line],
        capturedUnitPrices: [230],
        aliases,
      });
      expect(r.lines[0].menuItem.id).toBe('y');
      expect(r.lines[0].totalPrice).toBe(230);
      expect([...r.flags].sort()).toEqual([
        'item_shared',
        'sold_while_unavailable',
      ]);
    });

    it('unverified: an option switched off is flagged too', () => {
      const r = priceLinesForSync({
        current: optionOff,
        book: null,
        citedRevision: 4,
        lines: [line],
        capturedUnitPrices: [230],
        aliases,
      });
      expect(r.lines[0].modifiers?.size?.id).toBe('y-large');
      expect([...r.flags].sort()).toEqual([
        'item_shared',
        'sold_while_unavailable',
      ]);
    });

    it('verified: booked from R as captured and, like any verified line, flagged on today’s availability', () => {
      const r = priceLinesForSync({
        current: off,
        book: { revision: 4, verified: true, pricing: priceBookOf(before) },
        citedRevision: 4,
        lines: [line],
        capturedUnitPrices: [230],
        aliases,
      });
      expect(r.lines[0].menuItem.id).toBe('x');
      expect(r.lines[0].totalPrice).toBe(230);
      expect([...r.flags].sort()).toEqual([
        'item_shared',
        'sold_while_unavailable',
      ]);
    });

    it('a non-shared verified line follows the same rule (the reference behaviour)', () => {
      const r = priceLinesForSync({
        current: { ...off, revision: 6 },
        book: { revision: 4, verified: true, pricing: priceBookOf(after) },
        citedRevision: 4,
        lines: [
          {
            ...line,
            menuItemId: 'y',
            modifiers: { size: { id: 'y-large', name: 'Large', price: 30 } },
          },
        ],
        capturedUnitPrices: [230],
      });
      expect([...r.flags]).toEqual(['sold_while_unavailable']);
    });

    it('available brand item: no sold_while_unavailable flag', () => {
      const r = priceLinesForSync({
        current: after,
        book: { revision: 4, verified: false, pricing: priceBookOf(before) },
        citedRevision: 4,
        lines: [line],
        capturedUnitPrices: [230],
        aliases,
      });
      expect(r.flags.has('sold_while_unavailable')).toBe(false);
    });
  });

  it('maps the variant and every option id through the option map', () => {
    expect(
      aliasedLine(
        {
          menuItemId: 'x',
          quantity: 1,
          variantId: 'x-m',
          modifiers: {
            spiceLevel: { id: 'x-hot', name: 'Hot' },
            addOns: [{ id: 'x-gift', name: 'Gift' }],
          },
        },
        {
          itemId: 'y',
          optionMap: { 'x-m': 'y-m', 'x-hot': 'y-hot', 'x-gift': 'y-gift' },
        },
      ),
    ).toMatchObject({
      menuItemId: 'y',
      variantId: 'y-m',
      modifiers: {
        spiceLevel: { id: 'y-hot' },
        addOns: [{ id: 'y-gift' }],
      },
    });
  });
});
