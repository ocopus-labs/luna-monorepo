import { BadRequestException } from '@nestjs/common';
import {
  groupSelectionBounds,
  resolveLineModifiers,
  type ModifierMenuGroup,
} from './order-modifier-validation';

const burger = {
  id: 'm-burger',
  name: 'Burger',
  modifiers: {
    sizes: [{ id: 'sz-lg', name: 'Large', price: 20 }],
    spiceLevels: [{ id: 'sp-hot', name: 'Hot', price: 5 }],
    addOns: [
      { id: 'ao-cheese', name: 'Cheese', price: 10 },
      { id: 'ao-bacon', name: 'Bacon', price: 30, isAvailable: false },
    ],
  },
  modifierGroupIds: ['g-sauce'],
};
const fries = {
  id: 'm-fries',
  name: 'Fries',
  modifiers: { sizes: [{ id: 'fr-lg', name: 'Large', price: 30 }] },
};
const groups: ModifierMenuGroup[] = [
  {
    id: 'g-sauce',
    name: 'Sauce',
    required: false,
    multiSelect: true,
    maxSelections: 2,
    options: [
      { id: 'grp-bbq', name: 'BBQ', price: 3 },
      { id: 'grp-mayo', name: 'Mayo', price: 2 },
      { id: 'grp-chilli', name: 'Chilli', price: 4 },
      { id: 'grp-truffle', name: 'Truffle', price: 50, isAvailable: false },
    ],
  },
  {
    id: 'g-drink',
    name: 'Drink',
    required: true,
    multiSelect: false,
    options: [{ id: 'grp-cola', name: 'Cola', price: 40 }],
  },
];

/** Assert a 400 ORDER_ITEM_INVALID with this message and reason. */
const reject = (fn: () => unknown, msg: string, reason?: string) => {
  let caught: unknown;
  try {
    fn();
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(BadRequestException);
  const err = caught as BadRequestException;
  expect(err.message).toContain(msg);
  const body = err.getResponse() as {
    code: string;
    details: { reason: string };
  };
  expect(body.code).toBe('ORDER_ITEM_INVALID');
  if (reason) expect(body.details.reason).toBe(reason);
  return body;
};

describe('resolveLineModifiers: the order-item contract (BE-04, BE-43, CUS-17)', () => {
  it('accepts own options and attached-group options, priced from the menu', () => {
    const out = resolveLineModifiers(burger, groups, {
      size: { id: 'sz-lg', name: 'L', price: 20 },
      spiceLevel: { id: 'sp-hot', name: 'Hot', price: 5 },
      addOns: [
        { id: 'ao-cheese', name: 'Cheese', price: 10 },
        { id: 'grp-bbq', name: 'Extra BBQ', price: 3 },
      ],
      removals: ['Onion'],
      specialInstructions: 'Well done',
    });
    expect(out.unitPrice).toBe(38);
    // Names and prices come from the menu, not the request.
    expect(out.modifiers).toEqual({
      size: { id: 'sz-lg', name: 'Large', price: 20 },
      spiceLevel: { id: 'sp-hot', name: 'Hot', price: 5 },
      addOns: [
        { id: 'ao-cheese', name: 'Cheese', price: 10 },
        { id: 'grp-bbq', name: 'BBQ', price: 3 },
      ],
      removals: ['Onion'],
      specialInstructions: 'Well done',
    });
  });

  it('prices from the menu when the client omits a price', () => {
    const out = resolveLineModifiers(burger, groups, {
      addOns: [{ id: 'grp-mayo' }],
    });
    expect(out.unitPrice).toBe(2);
    expect(out.modifiers?.addOns).toEqual([
      { id: 'grp-mayo', name: 'Mayo', price: 2 },
    ]);
  });

  it('returns no modifiers and 0 for a plain line', () => {
    expect(resolveLineModifiers(fries, groups, undefined)).toEqual({
      unitPrice: 0,
    });
  });

  it('rejects an option of a group that is not attached to the item', () => {
    reject(
      () =>
        resolveLineModifiers(fries, groups, {
          addOns: [{ id: 'grp-bbq', name: 'BBQ', price: 3 }],
        }),
      'Unknown add-on "BBQ" for "Fries"',
      'option_unknown',
    );
  });

  it('rejects an option id that belongs to another item', () => {
    reject(
      () =>
        resolveLineModifiers(burger, groups, {
          size: { id: 'fr-lg', name: 'Large', price: 30 },
        }),
      'Unknown size modifier "Large" for "Burger"',
      'option_unknown',
    );
    reject(
      () =>
        resolveLineModifiers(fries, groups, {
          addOns: [{ id: 'ao-cheese', name: 'Cheese', price: 10 }],
        }),
      'Unknown add-on "Cheese" for "Fries"',
    );
  });

  it('rejects a name-only option and a generated id', () => {
    reject(
      () =>
        resolveLineModifiers(burger, groups, {
          spiceLevel: { name: 'Hot', price: 5 },
        }),
      'Unknown spice modifier "Hot" for "Burger"',
    );
    reject(
      () =>
        resolveLineModifiers(burger, groups, {
          addOns: [{ id: 'f4c1-uuid', name: 'Cheese', price: 10 }],
        }),
      'Unknown add-on "Cheese"',
    );
  });

  it('rejects a stale or tampered price with the readable message', () => {
    const body = reject(
      () =>
        resolveLineModifiers(
          burger,
          groups,
          { size: { id: 'sz-lg', name: 'Large', price: 0 } },
          3,
        ),
      'Price mismatch for size "Large": submitted 0, actual 20',
      'option_price_changed',
    );
    expect(body.details).toMatchObject({
      lineIndex: 3,
      menuItemId: 'm-burger',
      optionId: 'sz-lg',
    });
    reject(
      () =>
        resolveLineModifiers(burger, groups, {
          addOns: [{ id: 'grp-bbq', name: 'BBQ', price: 0.01 }],
        }),
      'Price mismatch for add-on "BBQ"',
    );
  });

  it('rejects an unavailable own option and an unavailable group option', () => {
    reject(
      () =>
        resolveLineModifiers(burger, groups, {
          addOns: [{ id: 'ao-bacon', name: 'Bacon', price: 30 }],
        }),
      '"Bacon" is currently unavailable for "Burger"',
      'option_unavailable',
    );
    reject(
      () =>
        resolveLineModifiers(burger, groups, {
          addOns: [{ id: 'grp-truffle', name: 'Truffle', price: 50 }],
        }),
      '"Truffle" is currently unavailable',
      'option_unavailable',
    );
  });

  it('rejects the same option twice on one line', () => {
    reject(
      () =>
        resolveLineModifiers(burger, groups, {
          addOns: [
            { id: 'ao-cheese', name: 'Cheese', price: 10 },
            { id: 'ao-cheese', name: 'Cheese', price: 10 },
          ],
        }),
      '"Cheese" is selected more than once',
      'option_duplicate',
    );
  });

  it('enforces a group maximum', () => {
    const body = reject(
      () =>
        resolveLineModifiers(burger, groups, {
          addOns: [
            { id: 'grp-bbq', name: 'BBQ', price: 3 },
            { id: 'grp-mayo', name: 'Mayo', price: 2 },
            { id: 'grp-chilli', name: 'Chilli', price: 4 },
          ],
        }),
      '"Burger" allows at most 2 choices from "Sauce"',
      'group_max_selections',
    );
    expect(body.details).toMatchObject({ groupId: 'g-sauce' });
  });

  it('enforces a required group, including when nothing is picked', () => {
    const meal = {
      ...burger,
      id: 'm-meal',
      name: 'Meal',
      modifierGroupIds: ['g-drink'],
    };
    reject(
      () => resolveLineModifiers(meal, groups, undefined),
      '"Meal" needs at least 1 choice from "Drink"',
      'group_min_selections',
    );
    reject(
      () => resolveLineModifiers(meal, groups, { removals: ['Ice'] }),
      'needs at least 1 choice from "Drink"',
    );
    expect(
      resolveLineModifiers(meal, groups, {
        addOns: [{ id: 'grp-cola', name: 'Cola', price: 40 }],
      }).unitPrice,
    ).toBe(40);
  });

  it('enforces an explicit minSelections and a single-select group', () => {
    const pickTwo: ModifierMenuGroup = {
      id: 'g-sides',
      name: 'Sides',
      required: true,
      multiSelect: true,
      minSelections: 2,
      options: [
        { id: 's-1', name: 'Slaw', price: 0 },
        { id: 's-2', name: 'Salad', price: 0 },
      ],
    };
    const single: ModifierMenuGroup = {
      id: 'g-bread',
      name: 'Bread',
      multiSelect: false,
      options: [
        { id: 'b-1', name: 'White', price: 0 },
        { id: 'b-2', name: 'Brown', price: 0 },
      ],
    };
    const item = {
      id: 'm-plate',
      name: 'Plate',
      modifierGroupIds: ['g-sides', 'g-bread'],
    };
    reject(
      () =>
        resolveLineModifiers(item, [pickTwo, single], {
          addOns: [{ id: 's-1' }],
        }),
      'needs at least 2 choices from "Sides"',
    );
    reject(
      () =>
        resolveLineModifiers(item, [pickTwo, single], {
          addOns: [{ id: 's-1' }, { id: 's-2' }, { id: 'b-1' }, { id: 'b-2' }],
        }),
      'allows at most 1 choice from "Bread"',
    );
  });

  it('counts a group option in the size slot toward its group', () => {
    const sizes: ModifierMenuGroup = {
      id: 'g-size',
      name: 'Size',
      required: true,
      options: [
        { id: 'gs-s', name: 'Small', price: 0 },
        { id: 'gs-l', name: 'Large', price: 15 },
      ],
    };
    const coffee = {
      id: 'm-coffee',
      name: 'Coffee',
      modifierGroupIds: ['g-size'],
    };
    const out = resolveLineModifiers(coffee, [sizes], {
      size: { id: 'gs-l', name: 'Large', price: 15 },
    });
    expect(out.unitPrice).toBe(15);
  });

  it('ignores an attached id whose group was deleted', () => {
    const item = { id: 'm-x', name: 'X', modifierGroupIds: ['gone'] };
    expect(resolveLineModifiers(item, groups, {}).unitPrice).toBe(0);
  });
});

describe('groupSelectionBounds', () => {
  it('defaults: optional single-select 0..1, required 1.., multi unbounded', () => {
    expect(groupSelectionBounds({ id: 'a' })).toEqual({ min: 0, max: 1 });
    expect(groupSelectionBounds({ id: 'a', required: true })).toEqual({
      min: 1,
      max: 1,
    });
    expect(groupSelectionBounds({ id: 'a', multiSelect: true }).max).toBe(
      Number.POSITIVE_INFINITY,
    );
    expect(
      groupSelectionBounds({ id: 'a', minSelections: 2, maxSelections: 3 }),
    ).toEqual({ min: 2, max: 3 });
  });
});
