import { assembleMenu, explodeMenu, type RowSet } from './catalog-shape';
import { planRowWrite } from './catalog-writer';
import { canonicalMenu } from './catalog-normalise';

/**
 * CAT-3 (foundations plan §3.5): the pure row-diff planner. A write turns
 * the menu edited from the rows into row changes: versioned rows UPDATE at
 * their read version (+1), new rows INSERT at 1, unversioned rows upsert,
 * removed items are archived (never deleted), and the planned rows assemble
 * to exactly the edited menu.
 */

const NOW = '2026-10-24T10:00:00.000Z';
const T0 = '2026-01-01T00:00:00.000Z';
const ctx = {
  businessId: 'biz-1',
  catalogId: 'cat-1',
  head: { revision: 3, menuVersion: 1 },
  now: NOW,
};

const menu = () => ({
  categories: [
    {
      id: 'c1',
      name: 'Mains',
      sortOrder: 1,
      isActive: true,
      createdAt: T0,
      updatedAt: T0,
    },
  ],
  items: [
    {
      id: 'i1',
      name: 'Burger',
      price: 100,
      categoryId: 'c1',
      isAvailable: true,
      sortOrder: 1,
      barcode: '890001',
      modifiers: {
        sizes: [{ id: 'o-l', name: 'Large', price: 20, sortOrder: 1 }],
        removals: ['Onion'],
      },
      createdAt: T0,
      updatedAt: T0,
    },
    {
      id: 'i2',
      name: 'Fries',
      price: 50,
      categoryId: 'c1',
      isAvailable: true,
      sortOrder: 2,
      createdAt: T0,
      updatedAt: T0,
    },
    {
      id: 'i3',
      name: 'Meal',
      price: 140,
      categoryId: 'c1',
      isCombo: true,
      comboComponents: [{ menuItemId: 'i2', name: 'Fries', quantity: 1 }],
      sortOrder: 3,
      createdAt: T0,
      updatedAt: T0,
    },
  ],
  modifierGroups: [],
  groups: [],
});

/** Rows as the writer reads them: every versioned row at version `v`. */
function stored(m: unknown, v = 1): RowSet {
  const rows = explodeMenu(m, ctx).rows;
  for (const k of [
    'categories',
    'items',
    'optionGroups',
    'options',
    'groups',
  ] as const) {
    for (const r of rows[k] as { version?: number }[]) r.version = v;
  }
  return rows;
}

const edit = (before: RowSet, change: (m: ReturnType<typeof menu>) => void) => {
  const m = structuredClone(assembleMenu(before)) as unknown as ReturnType<
    typeof menu
  >;
  change(m);
  return { m, plan: planRowWrite(before, explodeMenu(m, ctx).rows, NOW) };
};

describe('planRowWrite (CAT-3)', () => {
  it('an unchanged menu plans nothing', () => {
    const before = stored(menu());
    const plan = planRowWrite(before, explodeMenu(menu(), ctx).rows, NOW);
    expect(plan.changes).toBe(0);
  });

  it('a price edit is one versioned item UPDATE at the read version', () => {
    const before = stored(menu(), 4);
    const { m, plan } = edit(before, (x) => {
      x.items[0].price = 120;
      x.items[0].updatedAt = NOW;
    });
    expect(plan.changes).toBe(1);
    expect(plan.diff.items.update).toEqual([
      { row: expect.objectContaining({ id: 'i1', price: '120' }), version: 4 },
    ]);
    // The inline option list is not rewritten because the item's
    // updatedAt moved (its timestamps are never on the wire).
    expect(plan.diff.optionGroups.update).toEqual([]);
    const after = assembleMenu(plan.rows);
    expect(after.items.find((i) => i.id === 'i1')?.version).toBe(5);
    expect(after.items.find((i) => i.id === 'i2')?.version).toBe(4);
    expect(canonicalMenu(after)).toEqual(
      canonicalMenu({ ...after, ...m, totalItems: 3 }),
    );
  });

  it('a new row is an INSERT at version 1; unversioned rows upsert', () => {
    const before = stored(menu());
    const { plan } = edit(before, (x) => {
      x.items[1].modifiers = { removals: ['Salt'] } as never;
      x.items.push({
        id: 'i4',
        name: 'Cola',
        price: 40,
        categoryId: 'c1',
        isAvailable: true,
        sortOrder: 4,
        createdAt: NOW,
        updatedAt: NOW,
      });
    });
    expect(plan.diff.items.insert.map((r) => r.id)).toEqual(['i4']);
    expect(plan.diff.food.insert.map((r) => r.itemId)).toEqual(['i2']);
    const after = assembleMenu(plan.rows);
    expect(after.items.find((i) => i.id === 'i4')?.version).toBe(1);
  });

  it('a removed item is archived, not deleted; its lists and codes go', () => {
    const before = stored(menu(), 2);
    const { plan } = edit(before, (x) => {
      x.items = x.items.filter((i) => i.id !== 'i1');
    });
    expect(plan.diff.items.delete).toEqual([]);
    expect(plan.diff.items.update).toEqual([
      {
        row: expect.objectContaining({
          id: 'i1',
          archivedAt: NOW,
          name: 'Burger',
        }),
        version: 2,
      },
    ]);
    expect(plan.diff.options.delete.map((o) => o.id)).toEqual(['o-l']);
    expect(plan.diff.codes.delete.map((c) => c.code)).toEqual(['890001']);
    expect(assembleMenu(plan.rows).items.map((i) => i.id)).toEqual([
      'i2',
      'i3',
    ]);
  });

  it('a combo naming a removed item keeps the archived row, not a placeholder', () => {
    const before = stored(menu());
    const { plan } = edit(before, (x) => {
      x.items = x.items.filter((i) => i.id !== 'i2');
    });
    const fries = plan.rows.items.find((i) => i.id === 'i2');
    expect(fries).toMatchObject({ name: 'Fries', archivedAt: NOW });
    expect(plan.diff.comboComponents.delete).toEqual([]);
    // Archived again later: untouched.
    const again = planRowWrite(
      plan.rows,
      explodeMenu(assembleMenu(plan.rows), ctx).rows,
      NOW,
    );
    expect(again.changes).toBe(0);
  });

  it('a deleted category still holding archived items becomes a hidden placeholder', () => {
    const base = menu();
    base.categories.push({
      id: 'c2',
      name: 'Old',
      sortOrder: 2,
      isActive: true,
      createdAt: T0,
      updatedAt: T0,
    });
    base.items[1].categoryId = 'c2';
    base.items[2].comboComponents = [];
    (base.items[2] as { isCombo?: boolean }).isCombo = false;
    const before = stored(base);
    const { plan: p1 } = edit(before, (x) => {
      x.items = x.items.filter((i) => i.id !== 'i2');
    });
    const { plan: p2 } = edit(p1.rows, (x) => {
      x.categories = x.categories.filter((c) => c.id !== 'c2');
    });
    expect(p2.diff.categories.delete).toEqual([]);
    expect(p2.diff.categories.update[0].row).toMatchObject({
      id: 'c2',
      name: '',
      isActive: false,
    });
    expect(assembleMenu(p2.rows).categories.map((c) => c.id)).toEqual(['c1']);
  });
});
