import { describe, expect, it } from 'vitest';
import { parseBusinessContext, type BusinessContext } from '@ocopus/client-core';
import { FEATURE_REGISTRY, USER_ROLES } from '@ocopus/domain/browser';
import { capabilitySetFor } from '$lib/testing/capability-set';
import { ordersAccess } from './orders-access';
import { posAccess } from './pos-access';
import { offersAddProduct } from '$lib/pos/scan-to-add';

// RX-19: the till's layout per business type (the shop counter for retail,
// the food till for everyone else) and who gets Return, read from the same
// evaluated capability set the API sends.

const NOW = new Date('2026-10-25T00:00:00Z');
const ALL = FEATURE_REGISTRY.filter((f) => !f.planOnly).map((f) => f.slug);

function persona(
  type: string,
  role: string,
  settings: Record<string, unknown> = {},
  enabledFeatures: readonly string[] = ALL,
): BusinessContext {
  return parseBusinessContext(
    {
      business: {
        id: 'b1',
        slug: 'shop',
        name: 'Shop',
        type,
        status: 'active',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        enabledFeatures,
        featureGraceExpiresAt: null,
        settings: { tax: { enabled: true, regime: 'gst_india' }, ...settings },
      },
      userRole: role,
      billing: {
        planSlug: 'pro',
        planName: 'pro',
        tier: 'PRO',
        entitled: 'paid',
        status: 'active',
        source: 'free',
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
        trialEndsAt: null,
        compUntil: null,
        pastDueEndsAt: null,
        pendingPlanName: null,
        pendingPlanEffectiveAt: null,
        graceExpiresAt: null,
      },
    } as never,
    NOW,
  );
}
const pos = (c: BusinessContext) => posAccess(c, capabilitySetFor(c));

describe('till layout per business type (RX-19)', () => {
  it('retail: counter only (no picker), no KOT printing', () => {
    for (const role of [USER_ROLES.RESTAURANT_OWNER, USER_ROLES.MANAGER, USER_ROLES.STAFF]) {
      const a = pos(persona('retail', role));
      expect(a.orderTypes).toEqual(['counter']);
      expect(a.printKot).toBe(false);
    }
  });

  it('a restaurant keeps dine-in, takeaway and counter, and KOTs', () => {
    const a = pos(persona('restaurant', USER_ROLES.MANAGER));
    expect(a.orderTypes).toEqual(['dine_in', 'takeaway', 'counter']);
    expect(a.printKot).toBe(true);
    expect(a.returns).toBe(false);
  });

  it('a salon keeps its till unchanged too', () => {
    const a = pos(persona('salon', USER_ROLES.MANAGER));
    expect(a.orderTypes).not.toEqual(['counter']);
    expect(a.returns).toBe(false);
  });
});

describe('Return on the shop till (RX-19)', () => {
  it('MANAGER+ get it with no cap', () => {
    for (const role of [USER_ROLES.RESTAURANT_OWNER, USER_ROLES.MANAGER]) {
      expect(pos(persona('retail', role))).toMatchObject({ returns: true, returnLimit: null });
    }
  });

  it('STAFF only when the owner set a staff return limit, capped at it', () => {
    expect(pos(persona('retail', USER_ROLES.STAFF))).toMatchObject({
      returns: false,
      returnLimit: null,
    });
    expect(pos(persona('retail', USER_ROLES.STAFF, { staffReturnLimit: 2000 }))).toMatchObject({
      returns: true,
      returnLimit: 2000,
    });
  });

  it('ACCOUNTANT never', () => {
    expect(pos(persona('retail', USER_ROLES.ACCOUNTANT, { staffReturnLimit: 2000 })).returns).toBe(
      false,
    );
  });

  it('the orders area follows the same rule (a STAFF limit opens the return sheet there too)', () => {
    const staff = persona('retail', USER_ROLES.STAFF);
    expect(ordersAccess(staff, capabilitySetFor(staff)).returns).toBe(false);
    const allowed = persona('retail', USER_ROLES.STAFF, { staffReturnLimit: 500 });
    expect(ordersAccess(allowed, capabilitySetFor(allowed))).toMatchObject({
      returns: true,
      returnLimit: 500,
    });
  });
});

describe('scan to add: an unknown code on the till', () => {
  it('offers "Add a product" to owners and managers, online only', () => {
    for (const role of [USER_ROLES.RESTAURANT_OWNER, USER_ROLES.MANAGER]) {
      const a = pos(persona('retail', role));
      expect(a.addProducts).toBe(true);
      expect(offersAddProduct(a, true)).toBe(true);
      expect(offersAddProduct(a, false)).toBe(false);
    }
  });

  it('gives STAFF only the "not found" message', () => {
    const a = pos(persona('retail', USER_ROLES.STAFF));
    expect(a.addProducts).toBe(false);
    expect(offersAddProduct(a, true)).toBe(false);
  });

  it('reads an older saved access object (no flag) as no offer', () => {
    expect(offersAddProduct({}, true)).toBe(false);
  });
});

describe('CQ-23 (PD-15): a café without tables eats in ("Eat here")', () => {
  const noTables = ALL.filter((s) => s !== 'tables');
  it('offers dine-in with no table beside Counter', () => {
    const a = pos(persona('cafe', USER_ROLES.RESTAURANT_OWNER, {}, noTables));
    expect(a.eatHere).toBe(true);
    expect(a.tables).toBe(false);
    expect(a.orderTypes).toEqual(['takeaway', 'dine_in', 'counter']);
  });
  it('a café with tables keeps table dine-in; a restaurant never gets Eat here', () => {
    expect(pos(persona('cafe', USER_ROLES.RESTAURANT_OWNER)).eatHere).toBe(false);
    const r = pos(persona('restaurant', USER_ROLES.RESTAURANT_OWNER, {}, noTables));
    expect(r.eatHere).toBe(false);
    expect(r.orderTypes).not.toContain('dine_in');
  });
});
