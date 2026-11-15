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
  it.each([
    ['unverified', false],
    ['verified', true],
  ])(
    '%s revision: booked as the old item exactly as captured, flagged item_shared',
    (_label, verified) => {
      const r = priceLinesForSync({
        current: after,
        book: { revision: 4, verified, pricing: priceBookOf(before) },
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
      // The order's menu carries R's copy of X (its tax), for this line only.
      expect(taxed(r.menu.items.find((i) => i.id === 'x'))?.taxCode).toBe(
        '6211',
      );
    },
  );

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

  it('Match case: an old local line and a brand line in one order each keep their own tax', () => {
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
    for (const verified of [true, false]) {
      const r = priceLinesForSync({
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
      expect(
        r.lines.map((l) => [
          l.menuItem.id,
          taxed(l.menuItem)?.taxCode,
          taxed(l.menuItem)?.customTaxRate,
        ]),
      ).toEqual([
        ['l', '6204', 12],
        ['y', '6211', 5],
      ]);
      const taxOf = (id: string) => r.menu.items.find((i) => i.id === id);
      expect([taxed(taxOf('l'))?.taxCode, taxed(taxOf('y'))?.taxCode]).toEqual([
        '6204',
        '6211',
      ]);
    }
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
