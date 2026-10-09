import { describe, expect, it } from 'vitest';
import {
  buildOrderItems,
  outReason,
  overrideLines,
  patchStockStates,
  stockOutFrom,
  stockStateMap,
  tileStock,
  type PosCart,
  type PosItem,
} from '../src/index';

const item = {
  id: 'm1',
  name: 'Margherita',
  priceMinor: 39900n,
  isAvailable: true,
  sizes: [{ id: 'lg', name: 'Large', priceMinor: 0n, isDefault: false, isAvailable: true }],
  spiceLevels: [],
  addOns: [{ id: 'xc', name: 'Extra cheese', priceMinor: 0n, isDefault: false, isAvailable: true }],
  groups: [
    {
      id: 'g',
      options: [{ id: 'mint', name: 'Mint', priceMinor: 0n, isDefault: false, isAvailable: true }],
    },
  ],
} as unknown as PosItem;
const choices = {
  sizeId: 'lg',
  spiceLevelId: null,
  addOnIds: ['xc'],
  groups: { g: ['mint'] },
  removals: [],
  notes: '',
} as never;

describe('POS stock (inventory D5)', () => {
  it('names what makes a line out: the dish, an own option or a library option', () => {
    expect(outReason(stockStateMap([]), item, choices)).toBeNull();
    expect(
      outReason(
        stockStateMap([{ menuItemId: 'm1', optionId: '', state: 'out', portions: 0 }]),
        item,
        choices,
      ),
    ).toBe('Margherita');
    expect(
      outReason(
        stockStateMap([{ menuItemId: 'm1', optionId: 'lg', state: 'out', portions: 0 }]),
        item,
        choices,
      ),
    ).toBe('Large on Margherita');
    expect(
      outReason(
        stockStateMap([{ menuItemId: '', optionId: 'mint', state: 'out', portions: 0 }]),
        item,
        choices,
      ),
    ).toBe('Mint on Margherita');
  });

  it('tile words', () => {
    const m = stockStateMap([
      { menuItemId: 'a', optionId: '', state: 'out', portions: 0 },
      { menuItemId: 'b', optionId: '', state: 'low', portions: 5 },
    ]);
    expect(tileStock(m, 'a')).toEqual({ tone: 'out', text: 'Out · stock' });
    expect(tileStock(m, 'b')).toEqual({ tone: 'low', text: '5 left' });
    expect(tileStock(m, 'c')).toBeNull();
  });

  it('an overridden line sends stockOverride', () => {
    const cart = {
      lines: [
        {
          lineId: 'l1',
          menuItemId: 'm1',
          name: 'Margherita',
          quantity: 1,
          resolvedAt: 0,
          issue: null,
          sizeId: null,
          spiceLevelId: null,
          addOnIds: [],
          groups: {},
          removals: [],
          notes: '',
        },
      ],
      orderType: 'takeaway',
      tableId: null,
      customerId: null,
      discount: null,
    } as unknown as PosCart;
    const menu = {
      byId: new Map([['m1', { ...item, sizes: [], addOns: [], groups: [] }]]),
      currency: 'INR',
    } as never;
    expect(buildOrderItems(cart, menu)[0]).not.toHaveProperty('stockOverride');
    expect(buildOrderItems(overrideLines(cart, ['l1']), menu)[0]).toMatchObject({
      stockOverride: true,
    });
  });

  it('parses the 409 and patches states from the socket', () => {
    expect(
      stockOutFrom('ITEM_OUT_OF_STOCK', {
        lineIndex: 1,
        menuItemId: 'm1',
        optionId: null,
        overridable: true,
      }),
    ).toEqual({
      lineIndex: 1,
      menuItemId: 'm1',
      optionId: null,
      overridable: true,
    });
    expect(stockOutFrom('ORDER_ITEM_INVALID', {})).toBeNull();
    const rows = [{ menuItemId: 'm1', optionId: '', state: 'out' as const, portions: 0 }];
    expect(
      patchStockStates(rows, [{ menuItemId: 'm1', optionId: '', state: 'ok', portions: 9 }]),
    ).toEqual([{ menuItemId: 'm1', optionId: '', state: 'ok', portions: 9 }]);
    expect(
      patchStockStates(rows, [{ menuItemId: 'm1', optionId: '', state: 'ok', portions: null }]),
    ).toEqual([]);
  });
});
