import { BadRequestException } from '@nestjs/common';
import {
  assertModifiersMatchMenu,
  groupOptionPrices,
} from './order-modifier-validation';

const burger = {
  name: 'Burger',
  modifiers: {
    sizes: [{ id: 'sz-lg', price: 20 }],
    spiceLevels: [{ id: 'sp-hot', price: 5 }],
    addOns: [{ id: 'ao-cheese', price: 10 }],
  },
};
const fries = {
  name: 'Fries',
  modifiers: { sizes: [{ id: 'fr-lg', price: 30 }] },
};
const groups = groupOptionPrices([
  { options: [{ id: 'grp-sauce', price: 3 }] },
]);

const reject = (fn: () => void, msg: string) => {
  expect(fn).toThrow(BadRequestException);
  expect(fn).toThrow(msg);
};

describe('assertModifiersMatchMenu: the order-item contract (BE-04, CUS-17)', () => {
  it('accepts the item own options and any modifier-group option at current prices', () => {
    expect(() =>
      assertModifiersMatchMenu(burger, groups, {
        size: { id: 'sz-lg', name: 'Large', price: 20 },
        spiceLevel: { id: 'sp-hot', name: 'Hot', price: 5 },
        addOns: [
          { id: 'ao-cheese', name: 'Cheese', price: 10 },
          { id: 'grp-sauce', name: 'Extra sauce', price: 3 },
        ],
      }),
    ).not.toThrow();
  });

  it('rejects an option id that belongs to another item', () => {
    reject(
      () =>
        assertModifiersMatchMenu(burger, groups, {
          size: { id: 'fr-lg', name: 'Large', price: 30 },
        }),
      'Unknown size modifier "Large" for "Burger"',
    );
    reject(
      () =>
        assertModifiersMatchMenu(fries, groups, {
          addOns: [{ id: 'ao-cheese', name: 'Cheese', price: 10 }],
        }),
      'Unknown add-on "Cheese" for "Fries"',
    );
  });

  it('rejects a name-only option and a generated id', () => {
    reject(
      () =>
        assertModifiersMatchMenu(burger, groups, {
          spiceLevel: { name: 'Hot', price: 5 },
        }),
      'Unknown spice modifier "Hot" for "Burger"',
    );
    reject(
      () =>
        assertModifiersMatchMenu(burger, groups, {
          addOns: [{ id: 'f4c1-uuid', name: 'Cheese', price: 10 }],
        }),
      'Unknown add-on "Cheese"',
    );
  });

  it('rejects a stale or tampered price with the readable message', () => {
    reject(
      () =>
        assertModifiersMatchMenu(burger, groups, {
          size: { id: 'sz-lg', name: 'Large', price: 0 },
        }),
      'Price mismatch for size "Large": submitted 0, actual 20',
    );
  });

  it('rejects modifiers on an item that has none', () => {
    reject(
      () =>
        assertModifiersMatchMenu({ name: 'Water' }, new Map(), {
          addOns: [{ id: 'ao-cheese', name: 'Cheese', price: 10 }],
        }),
      'Unknown add-on',
    );
  });
});
