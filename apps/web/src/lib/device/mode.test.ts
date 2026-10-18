import { describe, expect, it } from 'vitest';
import { parseBusinessContext, type BusinessContext } from '@ocopus/client-core';
import { APP_MODES, FEATURE_REGISTRY, USER_ROLES } from '@ocopus/domain/browser';
import { buildShellNav } from '$lib/nav/tenant-nav';
import { capabilitySetFor } from '$lib/testing/capability-set';
import {
  canUseOwnerHome,
  landingPath,
  modeAvailability,
  modeNav,
  personalModes,
  promptOnNavigation,
  suggestedMode,
} from './mode';

const ALL = FEATURE_REGISTRY.filter((f) => !f.planOnly).map((f) => f.slug);
const BASE = '/restaurant/spice-route';

function persona(role: string, features: readonly string[] = ALL): BusinessContext {
  return parseBusinessContext(
    {
      business: {
        id: 'b1',
        slug: 'spice-route',
        name: 'Spice Route',
        type: 'restaurant',
        status: 'active',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        enabledFeatures: [...features],
        settings: {},
      },
      userRole: role,
      billing: {
        planSlug: 'pro',
        planName: 'Pro',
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
    new Date('2026-10-13T00:00:00Z'),
  );
}

function setup(role: string, features?: readonly string[]) {
  const context = persona(role, features);
  const set = capabilitySetFor(context);
  return { context, set, nav: buildShellNav(context, set), available: modeAvailability(role, set) };
}

describe('device modes (NAT-04)', () => {
  it('STAFF can use Counter, Captain and the kitchen, never Owner home', () => {
    const { available } = setup(USER_ROLES.STAFF);
    expect(available).toEqual({ counter: true, captain: true, kitchen: true, owner: false });
  });

  it('owners and managers get Owner home; ACCOUNTANT gets neither the till nor Owner home', () => {
    expect(setup(USER_ROLES.RESTAURANT_OWNER).available.owner).toBe(true);
    expect(setup(USER_ROLES.MANAGER).available.owner).toBe(true);
    const accountant = setup(USER_ROLES.ACCOUNTANT).available;
    expect(accountant.owner).toBe(false);
    expect(accountant.counter).toBe(false);
    expect(accountant.captain).toBe(false);
    expect(canUseOwnerHome(USER_ROLES.STAFF)).toBe(false);
    expect(canUseOwnerHome(null)).toBe(false);
  });

  it('Captain needs the floor: without Tables it is off and the app opens the business home', () => {
    const { available } = setup(
      USER_ROLES.STAFF,
      ALL.filter((f) => f !== 'tables'),
    );
    expect(available.captain).toBe(false);
    expect(landingPath(BASE, 'captain', available)).toBe(`${BASE}/dashboard`);
  });

  it('opens each mode on its screen when the role can use it', () => {
    const { available } = setup(USER_ROLES.RESTAURANT_OWNER);
    expect(landingPath(BASE, 'counter', available)).toBe(`${BASE}/pos`);
    expect(landingPath(BASE, 'captain', available)).toBe(`${BASE}/captain`);
    expect(landingPath(BASE, 'kitchen', available)).toBe(`${BASE}/kitchen-display/orders`);
    expect(landingPath(BASE, 'owner', available)).toBe(`${BASE}/owner`);
    expect(landingPath(BASE, null, available)).toBe(`${BASE}/dashboard`);
    // A STAFF member on a phone set to Owner home lands on the business home.
    expect(landingPath(BASE, 'owner', setup(USER_ROLES.STAFF).available)).toBe(`${BASE}/dashboard`);
  });

  it('puts the mode first in the bottom nav without hiding anything the role allows', () => {
    const { nav, available } = setup(USER_ROLES.STAFF);
    const captain = modeNav(nav, 'captain', BASE, available);
    expect(captain.bottom.map((i) => i.href)).toEqual([
      `${BASE}/captain`,
      `${BASE}/orders`,
      `${BASE}/kitchen-display/orders`,
    ]);
    expect(captain.bottom[0]?.label).toBe('Floor');
    // The sidebar and More sheet are the role's, untouched.
    expect(captain.groups).toBe(nav.groups);
    const kitchen = modeNav(nav, 'kitchen', BASE, available);
    expect(kitchen.bottom[0]?.href).toBe(`${BASE}/kitchen-display/orders`);
    expect(modeNav(nav, null, BASE, available)).toBe(nav);
  });

  it('never invents a destination the role lacks (STAFF set to Owner home gets no Home slot)', () => {
    const { nav, available } = setup(USER_ROLES.STAFF);
    const owner = modeNav(nav, 'owner', BASE, available);
    expect(owner.bottom.some((i) => i.href.endsWith('/owner'))).toBe(false);
    const allowed = new Set(nav.groups.flatMap((g) => g.items.map((i) => i.href)));
    for (const mode of APP_MODES) {
      for (const item of modeNav(nav, mode, BASE, available).bottom) {
        if (item.href.endsWith('/captain')) continue;
        expect(allowed.has(item.href), `${mode}: ${item.href}`).toBe(true);
      }
    }
  });

  it('offers Owner home on a personal phone only to owners and managers', () => {
    expect(personalModes(['staff'])).toEqual(['counter', 'captain', 'kitchen']);
    expect(personalModes(['staff', 'manager'])).toContain('owner');
    expect(suggestedMode(['staff'])).toBe('captain');
    expect(suggestedMode(['restaurant_owner'])).toBe('owner');
  });

  it('asks for alerts at the mode’s moment, never on a kitchen screen', () => {
    const path = (area: string) => `${BASE}/${area}`;
    expect(promptOnNavigation('counter', path('pos'))).toBe(true);
    expect(promptOnNavigation('counter', path('dashboard'))).toBe(false);
    expect(promptOnNavigation('captain', path('pos'))).toBe(false);
    expect(promptOnNavigation('captain', path('captain'))).toBe(false);
    expect(promptOnNavigation('kitchen', path('orders'))).toBe(false);
    expect(promptOnNavigation('owner', path('owner'))).toBe(false);
    // No mode (the web app): the NAT-02 stand-in.
    expect(promptOnNavigation(null, path('orders'))).toBe(true);
    expect(promptOnNavigation(null, path('settings'))).toBe(false);
  });
});
