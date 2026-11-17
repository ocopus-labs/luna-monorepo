/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unnecessary-type-assertion -- jest mocks of the fake stock db are read loosely */
// Auto-86 restate scope (perf: variant stock queries). A stock movement
// restates only the catalog rows it can change: a variant's stock link (an
// item-own option recipe, CAT-9) restates that variant's row, never its
// siblings'; a base-recipe ingredient restates the whole item (its scale
// options are the base × their factor). With the recipes the order
// consumption already pinned in the transaction, the restate reuses them
// and reads only the ingredients' current stock, unless a recipe changed.
import { inventorySettingsOf } from '@ocopus/domain';
import { stockStateKey } from 'src/lib/inventory';
import { StockAvailabilityService } from './stock-availability.service';
import { loadStockRecipes } from './recipe-book';
import {
  createFakeStockDb,
  type FakeRecipe,
} from '../../../test/helpers/fake-stock-db';
import { OrderConsumptionService } from './order-consumption.service';

const B = 'r-1';
const LOW = 2;

const variant = (code: string): FakeRecipe => ({
  id: `rec-${code}`,
  businessId: B,
  ownerType: 'catalog_option',
  menuItemId: 'm-jacket',
  optionId: `v-${code}`,
  mode: 'replace',
  lines: [{ inventoryItemId: `s-${code}`, qtyBase: '1' }],
});

const RECIPES = (): FakeRecipe[] => [
  variant('a'),
  variant('b'),
  variant('c'),
  // A dish with a base recipe, a scale option and an add-on.
  {
    id: 'rec-pizza',
    businessId: B,
    ownerType: 'catalog_item',
    menuItemId: 'm-pizza',
    optionId: null,
    mode: 'base',
    lines: [{ inventoryItemId: 'dough', qtyBase: '100' }],
  },
  {
    id: 'rec-large',
    businessId: B,
    ownerType: 'catalog_option',
    menuItemId: 'm-pizza',
    optionId: 'o-large',
    mode: 'scale',
    scaleFactor: '2',
    lines: [],
  },
  {
    id: 'rec-cheese',
    businessId: B,
    ownerType: 'catalog_option',
    menuItemId: 'm-pizza',
    optionId: 'o-cheese',
    mode: 'add',
    lines: [{ inventoryItemId: 'mozzarella', qtyBase: '20' }],
  },
];

function setup(stock: Record<string, string> = {}) {
  const db = createFakeStockDb({
    items: [
      { id: 's-a', businessId: B, baseUnit: 'pc', stockBase: stock.a ?? '5' },
      { id: 's-b', businessId: B, baseUnit: 'pc', stockBase: stock.b ?? '5' },
      { id: 's-c', businessId: B, baseUnit: 'pc', stockBase: stock.c ?? '5' },
      { id: 'dough', businessId: B, stockBase: stock.dough ?? '1000' },
      { id: 'mozzarella', businessId: B, stockBase: stock.mozz ?? '1000' },
    ],
    recipes: RECIPES(),
  });
  const service = new StockAvailabilityService(db.client);
  const recipeFind = (db.client as any).recipe.findMany as jest.Mock;
  const inventoryFind = (db.client as any).inventoryItem.findMany as jest.Mock;
  const upsert = (db.client as any).catalogStockState.upsert as jest.Mock;
  const row = (menuItemId: string, optionId = '') =>
    db.states.find(
      (s) =>
        stockStateKey(s.menuItemId, s.optionId) ===
        stockStateKey(menuItemId, optionId),
    );
  const restate = (
    scope: Parameters<StockAvailabilityService['recompute']>[2],
    known?: Parameters<StockAvailabilityService['recompute']>[4],
  ) => service.recompute(db.client, B, scope, LOW, known);
  /** Recipe loads with lines (not the scope probes). */
  const fullLoads = () =>
    recipeFind.mock.calls.filter(([a]) => a.include).length;
  return {
    db,
    service,
    restate,
    row,
    recipeFind,
    inventoryFind,
    upsert,
    fullLoads,
  };
}

/** Restate everything once, so every row exists, then forget the calls. */
async function seeded(stock: Record<string, string> = {}) {
  const t = setup(stock);
  await t.restate({ all: true });
  jest.clearAllMocks();
  return t;
}

describe('StockAvailabilityService.recompute: scope', () => {
  it('a sold variant that runs out flips to out (with its event); unsold variants are not rewritten', async () => {
    const t = await seeded({ a: '1' });
    expect(t.row('m-jacket', 'v-a')).toMatchObject({ state: 'low' });
    // The sibling's stock changed behind the restate's back: its stale row
    // shows the restate did not touch it.
    t.db.setStock('s-b', '0');
    t.db.setStock('s-a', '0'); // the sale

    const changes = await t.restate({ inventoryItemIds: ['s-a'] });

    expect(changes).toEqual([
      { menuItemId: 'm-jacket', optionId: 'v-a', state: 'out', portions: 0 },
    ]);
    expect(t.row('m-jacket', 'v-a')).toMatchObject({
      state: 'out',
      portions: '0.000',
    });
    expect(t.row('m-jacket', 'v-b')).toMatchObject({
      state: 'ok',
      portions: '5.000',
    });
    expect(t.row('m-jacket', 'v-c')).toMatchObject({
      state: 'ok',
      portions: '5.000',
    });
    expect(t.upsert).toHaveBeenCalledTimes(1);
    // The pizza (another item) is untouched too.
    expect(t.row('m-pizza')).toMatchObject({ state: 'ok' });
  });

  it('a sale that leaves the variant in stock changes its portions only: no event, siblings untouched', async () => {
    const t = await seeded();
    t.db.setStock('s-c', '4');
    const changes = await t.restate({ inventoryItemIds: ['s-c'] });
    expect(changes).toEqual([]);
    expect(t.row('m-jacket', 'v-c')).toMatchObject({
      state: 'ok',
      portions: '4.000',
    });
    expect(t.upsert).toHaveBeenCalledTimes(1);
  });

  it('the last variant out: every variant of the item is out, one flip per sale', async () => {
    const t = await seeded({ a: '0', b: '0', c: '1' });
    expect(t.row('m-jacket', 'v-a')).toMatchObject({ state: 'out' });
    expect(t.row('m-jacket', 'v-b')).toMatchObject({ state: 'out' });
    t.db.setStock('s-c', '0');

    const changes = await t.restate({ inventoryItemIds: ['s-c'] });

    expect(changes).toEqual([
      { menuItemId: 'm-jacket', optionId: 'v-c', state: 'out', portions: 0 },
    ]);
    const jacket = t.db.states.filter((s) => s.menuItemId === 'm-jacket');
    expect(jacket.map((s) => [s.optionId, s.state]).sort()).toEqual([
      ['v-a', 'out'],
      ['v-b', 'out'],
      ['v-c', 'out'],
    ]);
  });

  it('two variants sold at once: both rows restated, the third not', async () => {
    const t = await seeded();
    t.db.setStock('s-a', '4');
    t.db.setStock('s-b', '0');
    const changes = await t.restate({ inventoryItemIds: ['s-a', 's-b'] });
    expect(changes).toEqual([
      { menuItemId: 'm-jacket', optionId: 'v-b', state: 'out', portions: 0 },
    ]);
    expect(t.upsert).toHaveBeenCalledTimes(2);
    expect(t.row('m-jacket', 'v-a')).toMatchObject({ portions: '4.000' });
  });

  it('a base-recipe ingredient restates the whole item: the base and its scale option flip together', async () => {
    const t = await seeded();
    // 150 g: one Regular (100 g), no Large (200 g).
    t.db.setStock('dough', '150');
    const changes = await t.restate({ inventoryItemIds: ['dough'] });
    expect(changes).toEqual([
      { menuItemId: 'm-pizza', optionId: '', state: 'low', portions: 1 },
      { menuItemId: 'm-pizza', optionId: 'o-large', state: 'out', portions: 0 },
    ]);
  });

  it("an add-on's own ingredient restates that add-on only", async () => {
    const t = await seeded();
    t.db.setStock('mozzarella', '10');
    t.db.setStock('dough', '0'); // stale for the base: not this restate's
    const changes = await t.restate({ inventoryItemIds: ['mozzarella'] });
    expect(changes).toEqual([
      {
        menuItemId: 'm-pizza',
        optionId: 'o-cheese',
        state: 'out',
        portions: 0,
      },
    ]);
    expect(t.row('m-pizza')).toMatchObject({ state: 'ok' });
    expect(t.row('m-pizza', 'o-large')).toMatchObject({ state: 'ok' });
  });

  it('an option row still reads the base recipe\'s "Stop selling when out"', async () => {
    const t = setup({ a: '0' });
    t.db.recipes.push({
      id: 'rec-jacket-base',
      businessId: B,
      ownerType: 'catalog_item',
      menuItemId: 'm-jacket',
      optionId: null,
      mode: 'base',
      stopWhenOut: false,
      lines: [],
    });
    await t.restate({ inventoryItemIds: ['s-a'] });
    // Out of stock but "keep selling": low, as before the scoping.
    expect(t.row('m-jacket', 'v-a')).toMatchObject({ state: 'low' });
    // The base itself (no gating line) is not in scope: no row written.
    expect(t.row('m-jacket')).toBeUndefined();
  });

  it('the same rows as a full restate', async () => {
    const scoped = await seeded();
    const full = await seeded();
    for (const t of [scoped, full]) {
      t.db.setStock('s-a', '0');
      t.db.setStock('dough', '150');
    }
    const a = await scoped.restate({ inventoryItemIds: ['s-a', 'dough'] });
    const b = await full.restate({ all: true });
    expect(a).toEqual(b);
    expect(scoped.db.states).toEqual(full.db.states);
  });
});

describe('StockAvailabilityService.recompute: reusing the pinned recipes', () => {
  const knownFor = async (t: ReturnType<typeof setup>) => ({
    menuItemIds: ['m-jacket'],
    optionIds: [] as string[],
    recipes: await loadStockRecipes(t.db.client as never, B, {
      menuItemIds: ['m-jacket'],
      optionIds: [],
    }),
  });

  it('covered and unchanged: no recipe load, fresh stock read, same result as a fresh load', async () => {
    const t = await seeded({ a: '1' });
    const known = await knownFor(t); // read before the sale, like the pin
    jest.clearAllMocks();
    t.db.setStock('s-a', '0');

    const changes = await t.restate({ inventoryItemIds: ['s-a'] }, known);

    expect(changes).toEqual([
      { menuItemId: 'm-jacket', optionId: 'v-a', state: 'out', portions: 0 },
    ]);
    expect(t.fullLoads()).toBe(0);
    expect(t.inventoryFind).toHaveBeenCalledTimes(1);
    expect(t.inventoryFind.mock.calls[0][0].where).toEqual({
      businessId: B,
      id: { in: ['s-a'] },
    });
    // The caller's recipes keep the stock they were read with.
    const a = known.recipes.find((r) => r.optionId === 'v-a')!;
    expect(a.lines[0].inventoryItem.stockBase.toString()).toBe('1');
  });

  it('a recipe saved since the pin: loads afresh and uses the new lines', async () => {
    const t = await seeded();
    const known = await knownFor(t);
    // Someone re-links variant A to 2 pc of its stock meanwhile.
    const a = t.db.recipes.find((r) => r.id === 'rec-a')!;
    a.lines = [{ inventoryItemId: 's-a', qtyBase: '2' }];
    a.updatedAt = new Date('2026-10-02T00:00:00Z');
    jest.clearAllMocks();
    t.db.setStock('s-a', '1');

    const changes = await t.restate({ inventoryItemIds: ['s-a'] }, known);

    expect(t.fullLoads()).toBe(1);
    expect(changes).toEqual([
      { menuItemId: 'm-jacket', optionId: 'v-a', state: 'out', portions: 0 },
    ]);
  });

  it('a recipe added since the pin: loads afresh', async () => {
    const t = await seeded();
    const known = await knownFor(t);
    t.db.recipes.push({
      id: 'rec-jacket-base',
      businessId: B,
      ownerType: 'catalog_item',
      menuItemId: 'm-jacket',
      optionId: null,
      mode: 'base',
      stopWhenOut: false,
      lines: [],
    });
    jest.clearAllMocks();
    t.db.setStock('s-a', '0');
    await t.restate({ inventoryItemIds: ['s-a'] }, known);
    expect(t.fullLoads()).toBe(1);
    // The new base's "keep selling" applies.
    expect(t.row('m-jacket', 'v-a')).toMatchObject({ state: 'low' });
  });

  it('not covered (another dish shares the ingredient): loads afresh', async () => {
    const t = await seeded();
    const known = await knownFor(t);
    jest.clearAllMocks();
    t.db.setStock('dough', '0');
    const changes = await t.restate({ inventoryItemIds: ['dough'] }, known);
    expect(t.fullLoads()).toBe(1);
    expect(changes.map((c) => [c.menuItemId, c.optionId, c.state])).toEqual([
      ['m-pizza', '', 'out'],
      ['m-pizza', 'o-large', 'out'],
    ]);
  });

  it('a recipe deleted since the pin: loads afresh and drops its row', async () => {
    const t = await seeded({ mozz: '0' });
    expect(t.row('m-pizza', 'o-cheese')).toMatchObject({ state: 'out' });
    const known = {
      menuItemIds: ['m-pizza'],
      optionIds: [] as string[],
      recipes: await loadStockRecipes(t.db.client as never, B, {
        menuItemIds: ['m-pizza'],
        optionIds: [],
      }),
    };
    // The add-on's recipe is removed meanwhile; then the base's dough moves
    // (the whole pizza is in scope).
    t.db.recipes.splice(
      t.db.recipes.findIndex((r) => r.id === 'rec-cheese'),
      1,
    );
    jest.clearAllMocks();
    t.db.setStock('dough', '900');
    const changes = await t.restate({ inventoryItemIds: ['dough'] }, known);
    expect(t.fullLoads()).toBe(1);
    expect(changes).toEqual([
      {
        menuItemId: 'm-pizza',
        optionId: 'o-cheese',
        state: 'ok',
        portions: null,
      },
    ]);
    expect(t.row('m-pizza', 'o-cheese')).toBeUndefined();
  });

  it('a version bump with the same updated_at still loads afresh', async () => {
    const t = await seeded();
    const known = await knownFor(t);
    t.db.recipes.find((r) => r.id === 'rec-a')!.version = 2;
    jest.clearAllMocks();
    await t.restate({ inventoryItemIds: ['s-a'] }, known);
    expect(t.fullLoads()).toBe(1);
  });

  it("an ingredient's flags changed since the pin come from the fresh read", async () => {
    const t = await seeded({ a: '0' });
    const known = await knownFor(t);
    // A no longer gates availability: never out.
    t.db.setItem('s-a', { gatesAvailability: false });
    jest.clearAllMocks();
    const changes = await t.restate({ inventoryItemIds: ['s-a'] }, known);
    expect(t.fullLoads()).toBe(0);
    expect(changes).toEqual([
      { menuItemId: 'm-jacket', optionId: 'v-a', state: 'ok', portions: null },
    ]);
    expect(t.row('m-jacket', 'v-a')).toBeUndefined();
  });
});

describe('StockAvailabilityService.recompute: library options and shared ingredients', () => {
  it("a library option's ingredient restates only that option", async () => {
    const t = setup();
    t.db.recipes.push({
      id: 'rec-extra',
      businessId: B,
      ownerType: 'catalog_option',
      menuItemId: null,
      optionId: 'g-extra-cheese',
      mode: 'add',
      lines: [{ inventoryItemId: 'mozzarella', qtyBase: '30' }],
    });
    await t.restate({ all: true });
    jest.clearAllMocks();
    t.db.setStock('mozzarella', '25');
    const changes = await t.restate({ inventoryItemIds: ['mozzarella'] });
    // The item-own add-on (20 g) and the library one (30 g): only rows with
    // the cheese, never the pizza base or its size.
    expect(changes).toEqual([
      { menuItemId: '', optionId: 'g-extra-cheese', state: 'out', portions: 0 },
      {
        menuItemId: 'm-pizza',
        optionId: 'o-cheese',
        state: 'low',
        portions: 1,
      },
    ]);
    expect(t.upsert).toHaveBeenCalledTimes(2);
  });

  it('one ingredient on the base and an own option restates the whole item once', async () => {
    const t = setup();
    t.db.recipes.find((r) => r.id === 'rec-cheese')!.lines = [
      { inventoryItemId: 'dough', qtyBase: '50' },
    ];
    await t.restate({ all: true });
    jest.clearAllMocks();
    t.db.setStock('dough', '120');
    const changes = await t.restate({ inventoryItemIds: ['dough'] });
    expect(changes.map((c) => [c.optionId, c.state])).toEqual([
      ['', 'low'],
      ['o-cheese', 'low'],
      ['o-large', 'out'],
    ]);
    // One state read for the item.
    expect(
      (t.db.client as any).catalogStockState.findMany,
    ).toHaveBeenCalledTimes(1);
  });

  it('every query carries the business', async () => {
    const t = await seeded();
    const known = {
      menuItemIds: ['m-jacket'],
      optionIds: [] as string[],
      recipes: await loadStockRecipes(t.db.client as never, B, {
        menuItemIds: ['m-jacket'],
        optionIds: [],
      }),
    };
    jest.clearAllMocks();
    t.db.setStock('s-a', '0');
    t.db.setStock('dough', '0');
    await t.restate({ inventoryItemIds: ['s-a'] }, known);
    await t.restate({ inventoryItemIds: ['dough'] });
    const c = t.db.client as any;
    const calls = [
      ...c.recipe.findMany.mock.calls,
      ...c.inventoryItem.findMany.mock.calls,
      ...c.catalogStockState.findMany.mock.calls,
    ];
    expect(calls.length).toBeGreaterThan(4);
    for (const [args] of calls) expect(args.where.businessId).toBe(B);
    for (const [args] of c.catalogStockState.upsert.mock.calls)
      expect(args.where.businessId_menuItemId_optionId.businessId).toBe(B);
  });
});

describe('OrderConsumptionService.reconcile: a variant sale', () => {
  it('deducts the sold variant, flips it out, leaves its siblings, and loads the recipes once', async () => {
    const db = createFakeStockDb({
      items: [
        { id: 's-a', businessId: B, baseUnit: 'pc', stockBase: '1' },
        { id: 's-b', businessId: B, baseUnit: 'pc', stockBase: '5' },
        { id: 's-c', businessId: B, baseUnit: 'pc', stockBase: '5' },
      ],
      recipes: RECIPES().slice(0, 3),
      orders: [
        {
          id: 'o-1',
          businessId: B,
          status: 'completed',
          orderNumber: 'ORD-1',
          staffName: 'Asha',
          orderSource: 'pos',
          timestamps: {},
          items: [
            {
              id: 'l-1',
              menuItemId: 'm-jacket',
              variantId: 'v-a',
              name: 'Jacket',
              quantity: 1,
              status: 'pending',
            },
          ],
        },
      ],
      restaurants: [{ id: B, enabledFeatures: ['inventory'] }],
    });
    const availability = new StockAvailabilityService(db.client);
    const service = new OrderConsumptionService(availability);
    const recipeFind = (db.client as any).recipe.findMany as jest.Mock;
    // A completed order before inventory pinned it is legacy: start active.
    db.order('o-1').status = 'active';

    const r = await service.reconcile(
      db.client,
      B,
      'o-1',
      { userId: 'u-1', name: 'Asha' },
      [],
      {
        enabled: true,
        full: true,
        settings: inventorySettingsOf({
          inventory: { deductFromSales: true, lowPortionThreshold: LOW },
        }),
        consumes: true,
      },
      [{ id: 'm-jacket' }],
    );

    expect(db.stockOf('s-a')).toBe('0.000');
    expect(db.stockOf('s-b')).toBe('5.000');
    expect(r.stockStates).toEqual([
      { menuItemId: 'm-jacket', optionId: 'v-a', state: 'out', portions: 0 },
    ]);
    expect(db.states.map((s) => s.optionId)).toEqual(['v-a']);
    // One recipe load (the pin); the restate reused it.
    expect(recipeFind.mock.calls.filter(([a]) => a.include)).toHaveLength(1);
  });
});
