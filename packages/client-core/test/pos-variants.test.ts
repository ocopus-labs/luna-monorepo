import { describe, expect, it } from 'vitest';
import {
  APP_VERSION_HEADER,
  APP_WIRE_VERSION,
} from '@ocopus/domain/browser';
import {
  addToCart,
  buildOrderItems,
  cartHash,
  choiceErrors,
  choiceLabels,
  createStaffClient,
  defaultChoices,
  emptyCart,
  findByCode,
  needsChoices,
  outReason,
  parseCatalogItem,
  parsePosMenu,
  resolveCart,
  stockStateMap,
  unitMenuPriceMinor,
} from '../src/index';

// CAT-9: variants on the till: parsed from GET menu, picked, priced from the
// variant, sent as `variantId`, found by their barcode or SKU.

const RAW_MENU = {
  menuVersion: 1,
  revision: 9,
  categories: [{ id: 'c', name: 'Wear', sortOrder: 0, isActive: true, createdAt: '', updatedAt: '' }],
  items: [
    {
      id: 'tee',
      name: 'Tee',
      price: 999,
      categoryId: 'c',
      isAvailable: true,
      sortOrder: 0,
      barcode: '8900000000017',
      variantAxes: [
        { key: 'size', label: 'Size' },
        { key: 'colour', label: 'Colour' },
      ],
      variants: [
        { id: 'v-xl', values: { size: 'XL', colour: 'Navy' }, price: 1099, sortOrder: 1 },
        { id: 'v-m', values: { colour: 'Navy', size: 'M' }, sku: 'TEE-M', barcode: '2000000000015', sortOrder: 0 },
        { id: 'v-s', values: { size: 'S', colour: 'Red' }, isAvailable: false, sortOrder: 2, version: 3 },
      ],
      createdAt: '',
      updatedAt: '',
    },
    { id: 'cap', name: 'Cap', price: 299, categoryId: 'c', isAvailable: true, sortOrder: 1, createdAt: '', updatedAt: '' },
  ],
  modifierGroups: [],
  groups: [],
};

const menu = parsePosMenu(RAW_MENU, 'INR');
const tee = menu.byId.get('tee')!;
let n = 0;
const ids = () => `l${++n}`;

describe('POS variants (CAT-9)', () => {
  it('parses variants in sort order, labelled in axis order, priced (absent = item price)', () => {
    expect(tee.variants!.map((v) => [v.id, v.label, v.priceMinor, v.isAvailable])).toEqual([
      ['v-m', 'M / Navy', 99900n, true],
      ['v-xl', 'XL / Navy', 109900n, true],
      ['v-s', 'S / Red', 99900n, false],
    ]);
    expect(tee.variantAxes!.map((a) => [a.key, a.values])).toEqual([
      ['size', ['M', 'XL', 'S']],
      ['colour', ['Navy', 'Red']],
    ]);
    expect(needsChoices(tee)).toBe(true);
    expect(menu.byId.get('cap')!.variants).toEqual([]);
  });

  it('a variant must be picked, and an off one refused', () => {
    expect(choiceErrors(tee, defaultChoices(tee)).variant).toBeTruthy();
    expect(choiceErrors(tee, defaultChoices(tee, 'v-s')).variant).toBeTruthy();
    expect(choiceErrors(tee, defaultChoices(tee, 'v-xl'))).toEqual({});
  });

  it('prices and labels from the variant and sends variantId with its price', () => {
    const picks = defaultChoices(tee, 'v-xl');
    expect(unitMenuPriceMinor(tee, picks)).toBe(109900n);
    expect(choiceLabels(tee, picks)).toEqual(['XL / Navy']);
    const added = addToCart(emptyCart('counter'), tee, picks, menu.version, ids);
    expect(added.ok).toBe(true);
    const cart = (added as { cart: ReturnType<typeof emptyCart> }).cart;
    expect(buildOrderItems(cart, menu)).toEqual([
      { menuItemId: 'tee', name: 'Tee', quantity: 1, basePrice: 1099, variantId: 'v-xl' },
    ]);
    // Same item, another variant: a second line, not a quantity bump.
    const again = addToCart(cart, tee, defaultChoices(tee, 'v-m'), menu.version, ids);
    expect((again as { cart: typeof cart }).cart.lines).toHaveLength(2);
    // The quote key changes with the variant.
    expect(cartHash(cart, 1)).not.toBe(cartHash((again as { cart: typeof cart }).cart, 1));
  });

  it('a line whose variant left the menu must be chosen again', () => {
    const added = addToCart(emptyCart('counter'), tee, defaultChoices(tee, 'v-xl'), 1, ids) as {
      cart: ReturnType<typeof emptyCart>;
    };
    const without = parsePosMenu(
      { ...RAW_MENU, items: [{ ...RAW_MENU.items[0], variants: RAW_MENU.items[0]!.variants!.slice(1) }] },
      'INR',
    );
    const { outcomes, cart } = resolveCart(added.cart, without, menu);
    expect(outcomes.map((o) => o.kind)).toEqual(['choose-again']);
    expect(cart.lines[0]!.issue).toBeTruthy();
  });

  it('finds an item and variant by variant barcode, SKU or the item barcode', () => {
    expect(findByCode(menu, '2000000000015')).toMatchObject({ item: { id: 'tee' }, variantId: 'v-m' });
    expect(findByCode(menu, 'TEE-M')).toMatchObject({ variantId: 'v-m' });
    expect(findByCode(menu, '8900000000017')).toMatchObject({ item: { id: 'tee' }, variantId: null });
    expect(findByCode(menu, 'nope')).toBeNull();
  });

  it("names an out variant in the stock confirm", () => {
    const states = stockStateMap([{ menuItemId: 'tee', optionId: 'v-xl', state: 'out', portions: 0 }] as never);
    expect(outReason(states, tee, defaultChoices(tee, 'v-xl'))).toContain('XL / Navy');
  });

  it('the catalog model parses variants for the editor', () => {
    const item = parseCatalogItem(RAW_MENU.items[0]);
    expect(item.variantAxes).toEqual([
      { key: 'size', label: 'Size' },
      { key: 'colour', label: 'Colour' },
    ]);
    expect(item.variants.find((v) => v.id === 'v-xl')).toMatchObject({ price: '1099.00', mrp: null });
    expect(item.variants.find((v) => v.id === 'v-s')).toMatchObject({ isAvailable: false, version: 3 });
  });

  it('every API client declares the CAT-9 wire level', async () => {
    let seen: string | null = null;
    const client = createStaffClient({
      baseUrl: 'https://api.example.test',
      fetch: (req: Request) => {
        seen = req.headers.get(APP_VERSION_HEADER);
        return Promise.resolve(new Response('{"items":[]}', { headers: { 'content-type': 'application/json' } }));
      },
    });
    await client.api.GET('/api/v1/business/{businessId}/menu', { params: { path: { businessId: 'b' } } });
    expect(seen).toBe(String(APP_WIRE_VERSION));
  });
});
