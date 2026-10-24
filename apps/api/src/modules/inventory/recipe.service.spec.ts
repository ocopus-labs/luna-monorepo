// Recipes convert units on write (BE-INV-03), name only this tenant's
// ingredients (V-01 + composite FK), and cost on read from the current
// weighted average (BE-INV-09).
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { Prisma } from '@prisma/client';
import { withStaleCatalogReads } from '../../../test/helpers/fake-catalog-raw';
import { RecipeService } from './recipe.service';

const D = (v: string | number) => new Prisma.Decimal(v);
const MGR = { userId: 'u-m', canSeeCost: true };

const menuBlob = {
  items: [
    {
      id: 'm-tikka',
      name: 'Paneer Tikka',
      price: 299,
      modifiers: {
        sizes: [{ id: 'sz-l', name: 'Large' }],
        addOns: [{ id: 'ao-x', name: 'Extra paneer' }],
      },
    },
  ],
  modifierGroups: [
    { id: 'g-1', name: 'Sauces', options: [{ id: 'o-mint', name: 'Mint' }] },
  ],
};

function setup(avg = '0.38') {
  const written: { lines: any[]; recipes: any[] } = { lines: [], recipes: [] };
  const ingredients = [
    {
      id: 'paneer',
      businessId: 'r-1',
      name: 'Paneer',
      baseUnit: 'g',
      isActive: true,
      units: [{ name: 'Cup', factorBase: D(120) }],
    },
  ];
  const tx: any = {
    inventoryItem: {
      findMany: jest.fn(async ({ where }: any) =>
        ingredients.filter(
          (i) =>
            where.id.in.includes(i.id) &&
            i.businessId === where.businessId &&
            i.isActive,
        ),
      ),
    },
    recipe: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn(async ({ data }: any) => {
        const r = { id: `r-${written.recipes.length + 1}`, ...data };
        written.recipes.push(r);
        return r;
      }),
      update: jest.fn(),
      deleteMany: jest.fn(),
      findMany: jest.fn(async () =>
        written.recipes.map((r) => ({
          ...r,
          version: 1,
          needsReview: false,
          stopWhenOut: true,
          scaleFactor: r.scaleFactor ? D(r.scaleFactor) : null,
          updatedAt: new Date(),
          lines: written.lines
            .filter((l) => l.recipeId === r.id)
            .map((l) => ({
              ...l,
              id: 'l',
              qty: D(l.qty),
              qtyBase: D(l.qtyBase),
              yieldPctOverride: null,
              inventoryItem: {
                id: 'paneer',
                name: 'Paneer',
                kind: 'raw',
                baseUnit: 'g',
                displayUnit: 'kg',
                yieldPct: D(100),
                trackStock: true,
                gatesAvailability: true,
                stockBase: D(5000),
                avgCostBase: D(avg),
                isActive: true,
                units: [],
              },
            })),
        })),
      ),
    },
    recipeLine: {
      deleteMany: jest.fn(),
      createMany: jest.fn(async ({ data }: any) => written.lines.push(...data)),
    },
    auditLog: { create: jest.fn() },
    catalogHead: {
      findFirst: jest.fn().mockResolvedValue({ categories: menuBlob }),
    },
    business: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ enabledFeatures: ['inventory'], settings: {} }),
    },
  };
  const prisma: any = {
    ...tx,
    $transaction: jest.fn(async (cb: any) => cb(tx)),
  };
  // CAT-6: the catalog reads are one statement; answered from `menuBlob`
  // as the reader answers stale rows (the rows path: the
  // catalog-analytics-reads e2e on pos_test).
  withStaleCatalogReads(prisma);
  const availability = {
    recompute: jest.fn().mockResolvedValue([]),
    statesFor: jest.fn().mockResolvedValue(new Map()),
  };
  const service = new RecipeService(
    prisma,
    availability as never,
    { emit: jest.fn() } as never,
  );
  return { service, written, tx, availability };
}

describe('RecipeService.saveItemRecipe (BE-INV-03, BE-INV-04)', () => {
  it('120 g against a kg-stocked item stores qty_base 120 and costs ₹45.60', async () => {
    const t = setup();
    const res = await t.service.saveItemRecipe(
      'r-1',
      'm-tikka',
      { base: { lines: [{ inventoryItemId: 'paneer', qty: 120, unit: 'g' }] } },
      MGR,
    );
    expect(t.written.lines[0]).toMatchObject({
      businessId: 'r-1',
      qty: '120.000',
      unit: 'g',
      qtyBase: '120.000',
    });
    expect(res.costing).toMatchObject({
      foodCost: '45.60',
      foodCostPct: '15.3',
      margin: '253.40',
      high: false,
    });
  });

  it('a custom unit converts too ("0.5 Cup" = 60 g)', async () => {
    const t = setup();
    await t.service.saveItemRecipe(
      'r-1',
      'm-tikka',
      {
        base: { lines: [{ inventoryItemId: 'paneer', qty: 0.5, unit: 'cup' }] },
      },
      MGR,
    );
    expect(t.written.lines[0].qtyBase).toBe('60.000');
  });

  it('ml on a g item → 422 UNIT_INCOMPATIBLE naming the line', async () => {
    const t = setup();
    await expect(
      t.service.saveItemRecipe(
        'r-1',
        'm-tikka',
        {
          base: { lines: [{ inventoryItemId: 'paneer', qty: 50, unit: 'ml' }] },
        },
        MGR,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'UNIT_INCOMPATIBLE',
        details: { path: 'base', lineIndex: 0 },
      },
    });
    expect(t.written.lines).toHaveLength(0);
  });

  it("another tenant's (or an archived) ingredient → 422 RECIPE_INGREDIENT_INVALID", async () => {
    const t = setup();
    await expect(
      t.service.saveItemRecipe(
        'r-1',
        'm-tikka',
        {
          base: { lines: [{ inventoryItemId: 'foreign', qty: 1, unit: 'g' }] },
        },
        MGR,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'RECIPE_INGREDIENT_INVALID',
        details: { lineIndex: 0 },
      },
    });
  });

  it('an option the item does not have → 422 RECIPE_OPTION_INVALID; a scale size needs a factor', async () => {
    const t = setup();
    await expect(
      t.service.saveItemRecipe(
        'r-1',
        'm-tikka',
        { options: [{ optionId: 'nope', mode: 'add', lines: [] }] },
        MGR,
      ),
    ).rejects.toMatchObject({ response: { code: 'RECIPE_OPTION_INVALID' } });
    await expect(
      t.service.saveItemRecipe(
        'r-1',
        'm-tikka',
        { options: [{ optionId: 'sz-l', mode: 'scale' }] },
        MGR,
      ),
    ).rejects.toMatchObject({ response: { code: 'RECIPE_OPTION_INVALID' } });
  });

  it('saves sizes (scale) and add-ons (add), and restates availability in the transaction', async () => {
    const t = setup();
    await t.service.saveItemRecipe(
      'r-1',
      'm-tikka',
      {
        base: { lines: [{ inventoryItemId: 'paneer', qty: 120, unit: 'g' }] },
        options: [
          { optionId: 'sz-l', mode: 'scale', scaleFactor: 1.5 },
          {
            optionId: 'ao-x',
            mode: 'add',
            lines: [{ inventoryItemId: 'paneer', qty: 30, unit: 'g' }],
          },
        ],
      },
      MGR,
    );
    expect(
      t.written.recipes.map((r) => [
        r.ownerType,
        r.optionId,
        r.mode,
        r.scaleFactor,
      ]),
    ).toEqual([
      ['catalog_item', null, 'base', null],
      ['catalog_option', 'sz-l', 'scale', '1.500'],
      ['catalog_option', 'ao-x', 'add', null],
    ]);
    expect(t.availability.recompute).toHaveBeenCalledWith(
      t.tx,
      'r-1',
      { menuItemIds: ['m-tikka'] },
      5,
    );
  });

  it('STAFF read the recipe without any cost', async () => {
    const t = setup();
    await t.service.saveItemRecipe(
      'r-1',
      'm-tikka',
      { base: { lines: [{ inventoryItemId: 'paneer', qty: 120, unit: 'g' }] } },
      MGR,
    );
    const view = await t.service.getItemRecipe('r-1', 'm-tikka', {
      canSeeCost: false,
    });
    expect(view).not.toHaveProperty('costing');
    expect(view.base?.lines[0]).not.toHaveProperty('lineCost');
  });
});

describe('RecipeService.getCosting (BE-INV-09)', () => {
  it('food cost moves with the average cost without a menu save (₹45.60 → ₹48.00)', async () => {
    const a = setup('0.38');
    await a.service.saveItemRecipe(
      'r-1',
      'm-tikka',
      { base: { lines: [{ inventoryItemId: 'paneer', qty: 120, unit: 'g' }] } },
      MGR,
    );
    expect((await a.service.getCosting('r-1', 'm-tikka')).foodCost).toBe(
      '45.60',
    );
    const b = setup('0.40');
    await b.service.saveItemRecipe(
      'r-1',
      'm-tikka',
      { base: { lines: [{ inventoryItemId: 'paneer', qty: 120, unit: 'g' }] } },
      MGR,
    );
    expect((await b.service.getCosting('r-1', 'm-tikka')).foodCost).toBe(
      '48.00',
    );
  });
});
