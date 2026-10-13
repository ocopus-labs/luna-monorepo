import { describe, expect, it } from 'vitest';
import { FEATURE_REGISTRY, USER_ROLES } from '@ocopus/domain/browser';
import type { BusinessContext } from '@ocopus/client-core';
import { drawerAccess, expensesAccess } from '$lib/access/finance-access';
import { customersAccess } from '$lib/access/customers-access';
import { capabilitySetFor } from '$lib/testing/capability-set';

/**
 * STAFF see no money figures (the staff-money rule): the web gates come from
 * the capability map, so STAFF get no expense totals, no customer spend and
 * no drawer history, while MANAGER and ACCOUNTANT keep what they had.
 */
function context(role: string): BusinessContext {
  return {
    role,
    graceActive: false,
    business: {
      id: 'b1',
      slug: 'masala',
      type: 'restaurant',
      name: 'Masala',
      status: 'active',
      enabledFeatures: FEATURE_REGISTRY.map((f) => f.slug),
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      gst: false,
    },
    // A plan that grants every feature (plans v2: routes check the plan too).
    subscription: { planFeatures: Object.fromEntries(FEATURE_REGISTRY.map((f) => [f.slug, true])) },
  } as unknown as BusinessContext;
}

describe('expenses: totals only for the money roles', () => {
  it('STAFF read and add their own expenses, with no summary', () => {
    const a = expensesAccess(capabilitySetFor(context(USER_ROLES.STAFF)));
    expect(a.read).toBe(true);
    expect(a.create).toBe(true);
    expect(a.summary).toBe(false);
  });
  it.each([USER_ROLES.MANAGER, USER_ROLES.RESTAURANT_OWNER, USER_ROLES.ACCOUNTANT])(
    '%s keep the summary',
    (role) => {
      expect(expensesAccess(capabilitySetFor(context(role))).summary).toBe(true);
    },
  );
});

describe('customers: spend only for MANAGER+', () => {
  it('STAFF read customers without money', () => {
    const a = customersAccess(capabilitySetFor(context(USER_ROLES.STAFF)));
    expect(a.read).toBe(true);
    expect(a.money).toBe(false);
  });
  it('MANAGER keeps spend and order totals', () => {
    expect(customersAccess(capabilitySetFor(context(USER_ROLES.MANAGER))).money).toBe(true);
  });
});

describe('cash drawer: STAFF open and close, no history', () => {
  it('STAFF', () => {
    const a = drawerAccess(capabilitySetFor(context(USER_ROLES.STAFF)));
    expect(a).toMatchObject({ read: true, open: true, close: true, history: false });
  });
  it('MANAGER', () => {
    expect(drawerAccess(capabilitySetFor(context(USER_ROLES.MANAGER))).history).toBe(true);
  });
});
