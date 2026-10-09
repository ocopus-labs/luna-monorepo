import {
  consumptionPerUnit,
  optionIdsOf,
  type ConsumptionMenuItem,
  type RecipeBook,
  type RecipeInput,
} from './consumption';
import { roundQty } from './units';

const line = (
  inventoryItemId: string,
  qtyBase: string,
  yieldPct = '100',
  trackStock = true,
) => ({
  inventoryItemId,
  qtyBase,
  yieldPct,
  trackStock,
});

function bookOf(
  base: Record<string, RecipeInput>,
  options: Record<string, RecipeInput> = {},
): RecipeBook {
  return {
    base: (id) => base[id],
    option: (itemId, optionId) =>
      options[`${itemId}:${optionId}`] ?? options[`:${optionId}`],
  };
}

const total = (parts: ReturnType<typeof consumptionPerUnit>, qty: number) =>
  Object.fromEntries(
    parts.map((p) => [
      p.inventoryItemId,
      roundQty(p.qtyBase.mul(qty)).toFixed(3),
    ]),
  );

describe('consumptionPerUnit (BE-INV-04)', () => {
  const margherita: RecipeInput = {
    id: 'r-marg',
    version: 3,
    mode: 'base',
    lines: [
      line('dough', '250'),
      line('mozzarella', '80'),
      line('salt', '2', '100', false),
    ],
  };
  const large: RecipeInput = {
    id: 'r-large',
    version: 1,
    mode: 'scale',
    scaleFactor: '1.5',
    lines: [],
  };
  const extraCheese: RecipeInput = {
    id: 'r-xc',
    version: 1,
    mode: 'add',
    lines: [line('mozzarella', '20')],
  };
  const half: RecipeInput = {
    id: 'r-half',
    version: 1,
    mode: 'replace',
    lines: [line('dough', '140'), line('mozzarella', '45')],
  };
  const items = new Map<string, ConsumptionMenuItem>([
    ['marg', { id: 'marg' }],
  ]);
  const book = bookOf(
    { marg: margherita },
    { 'marg:large': large, 'marg:half': half, ':xcheese': extraCheese },
  );

  it('Large (×1.5) with Extra cheese ×2: dough 750 g, mozzarella 280 g', () => {
    const parts = consumptionPerUnit(
      { menuItemId: 'marg', optionIds: ['large', 'xcheese'] },
      items,
      book,
    );
    expect(total(parts, 2)).toEqual({
      dough: '750.000',
      mozzarella: '280.000',
    });
    // Attributed to the base recipe, pinned at its version.
    expect(
      parts.every((p) => p.recipeId === 'r-marg' && p.recipeVersion === 3),
    ).toBe(true);
  });

  it('a replace size ignores the base recipe', () => {
    const parts = consumptionPerUnit(
      { menuItemId: 'marg', optionIds: ['half'] },
      items,
      book,
    );
    expect(total(parts, 1)).toEqual({ dough: '140.000', mozzarella: '45.000' });
  });

  it('leaves out ingredients that do not track stock', () => {
    const parts = consumptionPerUnit({ menuItemId: 'marg' }, items, book);
    expect(parts.map((p) => p.inventoryItemId).sort()).toEqual([
      'dough',
      'mozzarella',
    ]);
  });

  it('onion at 90 % yield: 100 g net → 111.111 g', () => {
    const b = bookOf({
      salad: {
        id: 'r',
        version: 1,
        mode: 'base',
        lines: [line('onion', '100', '90')],
      },
    });
    const parts = consumptionPerUnit({ menuItemId: 'salad' }, new Map(), b);
    expect(total(parts, 1)).toEqual({ onion: '111.111' });
    // Rounded once on the line total, not per unit.
    expect(total(parts, 7)).toEqual({ onion: '777.778' });
  });

  it('a combo without its own recipe uses its components × quantity (nested ≤ 3)', () => {
    const menu = new Map<string, ConsumptionMenuItem>([
      [
        'meal',
        {
          id: 'meal',
          isCombo: true,
          comboComponents: [
            { menuItemId: 'burger', quantity: 2 },
            { menuItemId: 'box', quantity: 1 },
          ],
        },
      ],
      [
        'box',
        {
          id: 'box',
          isCombo: true,
          comboComponents: [{ menuItemId: 'fries', quantity: 1 }],
        },
      ],
      [
        'l1',
        {
          id: 'l1',
          isCombo: true,
          comboComponents: [{ menuItemId: 'l2', quantity: 1 }],
        },
      ],
      [
        'l2',
        {
          id: 'l2',
          isCombo: true,
          comboComponents: [{ menuItemId: 'l3', quantity: 1 }],
        },
      ],
      [
        'l3',
        {
          id: 'l3',
          isCombo: true,
          comboComponents: [{ menuItemId: 'l4', quantity: 1 }],
        },
      ],
      [
        'l4',
        {
          id: 'l4',
          isCombo: true,
          comboComponents: [{ menuItemId: 'burger', quantity: 1 }],
        },
      ],
    ]);
    const b = bookOf({
      burger: {
        id: 'rb',
        version: 1,
        mode: 'base',
        lines: [line('bun', '1'), line('patty', '120')],
      },
      fries: {
        id: 'rf',
        version: 1,
        mode: 'base',
        lines: [line('potato', '150')],
      },
    });
    expect(
      total(consumptionPerUnit({ menuItemId: 'meal' }, menu, b), 1),
    ).toEqual({
      bun: '2.000',
      patty: '240.000',
      potato: '150.000',
    });
    // Four levels down is past the limit: nothing.
    expect(consumptionPerUnit({ menuItemId: 'l1' }, menu, b)).toEqual([]);
  });

  it('a combo with its own recipe uses it, not its components', () => {
    const menu = new Map<string, ConsumptionMenuItem>([
      [
        'meal',
        {
          id: 'meal',
          isCombo: true,
          comboComponents: [{ menuItemId: 'burger', quantity: 1 }],
        },
      ],
    ]);
    const b = bookOf({
      meal: { id: 'rm', version: 1, mode: 'base', lines: [line('box', '1')] },
      burger: { id: 'rb', version: 1, mode: 'base', lines: [line('bun', '1')] },
    });
    expect(
      total(consumptionPerUnit({ menuItemId: 'meal' }, menu, b), 1),
    ).toEqual({ box: '1.000' });
  });

  it('no recipe → nothing', () => {
    expect(
      consumptionPerUnit({ menuItemId: 'water' }, new Map(), bookOf({})),
    ).toEqual([]);
    expect(
      consumptionPerUnit({ menuItemId: null }, new Map(), bookOf({})),
    ).toEqual([]);
  });

  it('reads option ids off resolved modifiers', () => {
    expect(
      optionIdsOf({
        size: { id: 'large', name: 'Large', price: 50 },
        spiceLevel: { id: 'hot' },
        addOns: [{ id: 'xcheese' }, { id: 'olives' }],
        removals: ['onion'],
      }),
    ).toEqual(['large', 'hot', 'xcheese', 'olives']);
    expect(optionIdsOf(undefined)).toEqual([]);
  });
});
