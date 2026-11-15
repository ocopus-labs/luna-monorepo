import {
  priceSubmittedLines,
  type PricingMenu,
  type SubmittedLine,
} from '@ocopus/domain';
import type { MenuItem, ModifierGroup } from 'src/modules/menu';
import { keepPlan, siblingIdMap, type KeepPlan } from './catalog-share-keep';

/**
 * ML-5 review C1, C2, H1, M3: linking an outlet's own item to a brand item
 * keeps what the outlet charges and shows. Proved through the till's own
 * pricing (`priceSubmittedLines`) over the brand item with the planned
 * overrides applied as `assembleMenu` applies them.
 */

const NOW = '2026-11-15T10:00:00.000Z';

const item = (over: Partial<MenuItem>): MenuItem => ({
  id: 'x',
  name: 'Cotton kurta',
  categoryId: 'c1',
  price: 100,
  isAvailable: true,
  sortOrder: 1,
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});

const group = (
  id: string,
  options: Array<[string, string, number]>,
): ModifierGroup => ({
  id,
  name: 'Extras',
  required: false,
  multiSelect: true,
  options: options.map(([oid, name, price], i) => ({
    id: oid,
    name,
    price,
    sortOrder: i,
  })),
  sortOrder: 1,
  createdAt: NOW,
  updatedAt: NOW,
});

/** A planned override's price for `kind:id`, if it sets one. */
function overridePrice(plan: KeepPlan, kind: string, id: string) {
  const o = plan.overrides.find(
    (x) => x.targetKind === kind && x.targetId === id,
  );
  return o?.price != null ? Number(o.price) : undefined;
}

/** Options with their planned option overrides applied. */
const withOptionOverrides =
  (plan: KeepPlan) =>
  <T extends { id: string; price: number }>(o: T): T => ({
    ...o,
    price: overridePrice(plan, 'option', o.id) ?? o.price,
  });

/** Sizes with their planned variant overrides (none = the item's price). */
function withVariantOverrides(target: MenuItem, plan: KeepPlan) {
  return target.variants?.map((v) => {
    const price = overridePrice(plan, 'variant', v.id) ?? v.price;
    return price === undefined ? v : { ...v, price };
  });
}

/** The brand item as the outlet's till reads it: overrides applied (as `assembleMenu`). */
function effective(
  target: MenuItem,
  groups: readonly ModifierGroup[],
  plan: KeepPlan,
): PricingMenu {
  const opt = withOptionOverrides(plan);
  const it: MenuItem = {
    ...target,
    price: overridePrice(plan, 'item', target.id) ?? target.price,
    variants: withVariantOverrides(target, plan),
    modifiers: target.modifiers && {
      ...target.modifiers,
      sizes: target.modifiers.sizes?.map(opt),
      addOns: target.modifiers.addOns?.map(opt),
    },
  };
  const menu: unknown = {
    items: [it],
    modifierGroups: groups.map((g) => ({ ...g, options: g.options.map(opt) })),
  };
  return menu as PricingMenu;
}

const unitPrice = (menu: PricingMenu, line: SubmittedLine) => {
  const [priced] = priceSubmittedLines(menu, [line], {
    allowUnavailable: true,
  });
  return priced.totalPrice / priced.quantity;
};

describe('ML-5 keepPlan', () => {
  it('C1: a size without its own price keeps the outlet price after the item override', () => {
    const local = item({
      price: 100,
      variantAxes: [{ key: 'size', label: 'Size' }],
      variants: [
        { id: 'l-m', values: { size: 'M' }, sku: 'K-M', sortOrder: 0 },
      ],
    });
    const target = item({
      id: 'y',
      price: 110,
      variantAxes: [{ key: 'size', label: 'Size' }],
      variants: [
        { id: 'y-m', values: { size: 'M' }, sku: 'K-M', sortOrder: 0 },
      ],
    });
    const idMap = siblingIdMap(local, [], target, []);
    const plan = keepPlan({
      local,
      localGroups: [],
      target,
      targetGroups: [],
      idMap,
      existing: new Map(),
      allowed: () => true,
    });
    const menu = effective(target, [], plan);
    expect(
      unitPrice(menu, { menuItemId: 'y', variantId: 'y-m', quantity: 1 }),
    ).toBe(100);
    // A size with its own brand price but none locally: kept at the outlet's item price.
    const own = item({
      ...target,
      variants: [
        {
          id: 'y-m',
          values: { size: 'M' },
          sku: 'K-M',
          price: 120,
          sortOrder: 0,
        },
      ],
    });
    const plan2 = keepPlan({
      local,
      localGroups: [],
      target: own,
      targetGroups: [],
      idMap,
      existing: new Map(),
      allowed: () => true,
    });
    expect(
      unitPrice(effective(own, [], plan2), {
        menuItemId: 'y',
        variantId: 'y-m',
        quantity: 1,
      }),
    ).toBe(100);
  });

  it('C2: keeps size and add-on prices through option overrides; reports dropped options and groups', () => {
    const local = item({
      modifiers: {
        sizes: [
          { id: 'l-r', name: 'Regular', price: 0, sortOrder: 0 },
          { id: 'l-l', name: 'Large', price: 30, sortOrder: 1 },
        ],
        addOns: [
          { id: 'l-gift', name: 'Gift wrap', price: 20, sortOrder: 0 },
          { id: 'l-tag', name: 'Name tag', price: 10, sortOrder: 1 },
        ],
      },
      modifierGroupIds: ['lg'],
    });
    const target = item({
      id: 'y',
      modifiers: {
        sizes: [
          { id: 'y-r', name: 'Regular', price: 0, sortOrder: 0 },
          { id: 'y-l', name: 'Large', price: 50, sortOrder: 1 },
        ],
        addOns: [{ id: 'y-gift', name: 'Gift wrap', price: 25, sortOrder: 0 }],
      },
      modifierGroupIds: ['bg'],
    });
    const lg = group('lg', [['lg-shot', 'Extra shot', 30]]);
    const bg = {
      ...group('bg', [['bg-shot', 'Extra shot', 50]]),
      name: 'Extras',
    };
    const idMap = siblingIdMap(local, [lg], target, [bg]);
    const plan = keepPlan({
      local,
      localGroups: [lg],
      target,
      targetGroups: [bg],
      idMap,
      existing: new Map(),
      allowed: () => true,
    });
    const menu = effective(target, [bg], plan);
    const line: SubmittedLine = {
      menuItemId: 'y',
      quantity: 1,
      modifiers: {
        size: { id: 'y-l', name: 'Large' },
        addOns: [{ id: 'y-gift', name: 'Gift wrap' }],
      },
    };
    expect(unitPrice(menu, line)).toBe(150);
    expect(plan.optionsKept).toBe(2);
    // N1: the shared group's add-on is never overridden (it would reprice
    // every brand item on the group at the outlet); the change is reported.
    expect(plan.overrides.some((o) => o.targetId === 'bg-shot')).toBe(false);
    expect(plan.libraryChanges).toEqual([
      {
        optionId: 'bg-shot',
        name: 'Extra shot',
        before: '30',
        after: '50',
        availabilityChanges: false,
      },
    ]);
    expect(plan.optionsDropped).toEqual(['Name tag']);
    expect(plan.groupsDropped).toEqual([]);
  });

  it('N1: compares a shared add-on with what the outlet charges for it today, and writes nothing', () => {
    const local = item({ modifierGroupIds: ['lg'] });
    const target = item({ id: 'y', modifierGroupIds: ['bg'] });
    const lg = group('lg', [['lg-shot', 'Extra shot', 40]]);
    const bg = group('bg', [['bg-shot', 'Extra shot', 50]]);
    const keepAt = (
      existing: Map<
        string,
        { price: string | null; isAvailable: boolean | null; hidden: boolean }
      >,
    ) =>
      keepPlan({
        local,
        localGroups: [lg],
        target,
        targetGroups: [bg],
        idMap: siblingIdMap(local, [lg], target, [bg]),
        existing,
        allowed: () => true,
      });
    // Another brand item on the group already sells the shot at 40 here.
    const same = keepAt(
      new Map([
        ['option:bg-shot', { price: '40', isAvailable: null, hidden: false }],
      ]),
    );
    expect(same.overrides).toEqual([]);
    expect(same.libraryChanges).toEqual([]);
    const other = keepAt(new Map());
    expect(other.overrides).toEqual([]);
    expect(other.libraryChanges).toMatchObject([{ before: '40', after: '50' }]);
  });

  it('H1: replaces an old price / hidden override on the brand item with the outlet’s state', () => {
    const local = item({ price: 100 });
    const target = item({ id: 'y', price: 100 });
    const plan = keepPlan({
      local,
      localGroups: [],
      target,
      targetGroups: [],
      idMap: { x: 'y' },
      existing: new Map([
        ['item:y', { price: '150', isAvailable: false, hidden: true }],
      ]),
      allowed: () => true,
    });
    expect(plan.overrides).toEqual([
      {
        targetKind: 'item',
        targetId: 'y',
        price: null,
        isAvailable: null,
        hidden: false,
      },
    ]);
    // Nothing to write when the outlet already sells it as the brand does.
    const none = keepPlan({
      local,
      localGroups: [],
      target,
      targetGroups: [],
      idMap: { x: 'y' },
      existing: new Map(),
      allowed: () => true,
    });
    expect(none.overrides).toEqual([]);
  });

  it('refuses to keep a price the policy locks, and reports GST and MRP differences', () => {
    const plan = keepPlan({
      local: item({ price: 90, taxCode: '6204', mrp: 120 }),
      localGroups: [],
      target: item({ id: 'y', price: 100, taxCode: '6211', mrp: 150 }),
      targetGroups: [],
      idMap: { x: 'y' },
      existing: new Map(),
      allowed: () => false,
    });
    expect(plan).toMatchObject({
      refused: true,
      after: '100',
      taxChanges: true,
      mrpChanges: true,
    });
    expect(plan.overrides).toEqual([]);
  });

  it('L1: names and prices the sizes the brand item lacks', () => {
    const plan = keepPlan({
      local: item({
        variantAxes: [{ key: 'size', label: 'Size' }],
        variants: [
          { id: 'l-xl', values: { size: 'XL' }, price: 130, sortOrder: 0 },
        ],
      }),
      localGroups: [],
      target: item({ id: 'y', variants: [] }),
      targetGroups: [],
      idMap: { x: 'y' },
      existing: new Map(),
      allowed: () => true,
    });
    expect(plan.variantsDropped).toEqual([{ label: 'XL', price: '130' }]);
  });
});
