import { describe, expect, it } from 'vitest';
import {
  createOrderRequestSchema,
  orderItemsAgainstMenu,
  updateMemberPermissionsSchema,
  zCreateOrderDto,
} from '../src';

// The example from docs/frontend/prd/_inputs/order-item-contract.md.
const order = {
  orderType: 'takeaway',
  items: [
    {
      menuItemId: 'm-1',
      name: 'Burger',
      quantity: 2,
      basePrice: 100,
      modifiers: {
        size: { id: 'sz-lg', name: 'Large', price: 20 },
        spiceLevel: { id: 'sp-hot', name: 'Hot', price: 5 },
        addOns: [
          { id: 'ao-cheese', name: 'Cheese', price: 10 },
          { id: 'grp-extra-sauce', name: 'Extra sauce', price: 3 },
        ],
        removals: ['Onion'],
        specialInstructions: 'Well done',
      },
    },
  ],
  discount: { type: 'percentage', value: 10 },
};

const menu = {
  items: [
    {
      id: 'm-1',
      name: 'Burger',
      price: 100,
      modifiers: {
        sizes: [{ id: 'sz-lg', price: 20 }],
        spiceLevels: [{ id: 'sp-hot', price: 5 }],
        addOns: [{ id: 'ao-cheese', price: 10 }],
      },
    },
  ],
  modifierGroups: [{ options: [{ id: 'grp-extra-sauce', price: 3 }] }],
};

describe('order-item contract', () => {
  it('accepts the documented example (generated and refined schemas)', () => {
    expect(zCreateOrderDto.safeParse(order).success).toBe(true);
    expect(createOrderRequestSchema.safeParse(order).success).toBe(true);
    expect(orderItemsAgainstMenu(menu).safeParse(order.items).success).toBe(true);
  });

  it('drops the ignored money fields and needs at least one item', () => {
    const parsed = createOrderRequestSchema.parse({ ...order, taxRate: 18, serviceCharge: 5 });
    expect(parsed).not.toHaveProperty('taxRate');
    expect(createOrderRequestSchema.safeParse({ ...order, items: [] }).success).toBe(false);
  });

  it('reports the server messages for stale or invented options', () => {
    const stale = JSON.parse(JSON.stringify(order.items)) as typeof order.items;
    stale[0].basePrice = 90;
    stale[0].modifiers.size = { id: 'random-uuid', name: 'Large', price: 0 };
    stale[0].modifiers.addOns[0].price = 12;
    const result = orderItemsAgainstMenu(menu).safeParse(stale);
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((i) => i.message)).toEqual([
      'Price mismatch for "Burger": submitted 90, actual 100',
      'Unknown size modifier "Large" for "Burger"',
      'Price mismatch for add-on "Cheese": submitted 12, actual 10',
    ]);
  });
});

describe('team permission payload', () => {
  it('accepts a non-empty list or a reset', () => {
    expect(updateMemberPermissionsSchema.safeParse({ permissions: ['catalog:read'] }).success).toBe(true);
    expect(updateMemberPermissionsSchema.safeParse({ resetToRoleDefaults: true }).success).toBe(true);
  });

  it('rejects [], an empty body, false resets and unknown permissions', () => {
    for (const body of [
      { permissions: [] },
      {},
      { resetToRoleDefaults: false },
      { permissions: ['catalog:everything'] },
    ]) {
      expect(updateMemberPermissionsSchema.safeParse(body).success).toBe(false);
    }
  });
});
