import { describe, expect, it } from 'vitest';
import { parseBusinessContext } from '@ocopus/client-core';
import { validateEnv } from './env-schema';
import { NAV_ICON_NAMES } from './nav/icons';
import { activeNavHref, buildShellNav } from './nav/tenant-nav';
import { NAV_ITEMS } from '@ocopus/domain';
import { activeHref, canonicalTenantUrl, tenantBase } from './tenant/paths';
import { planBadge, planNotice } from './tenant/shell-data';

/** The per-business plan summary, from the legacy fixture shape. */
const billing = (s?: { status?: string; cancelAtPeriodEnd?: boolean; currentPeriodEnd?: string; plan?: { slug: string; name: string } }) => ({
  planSlug: s?.plan?.slug ?? 'free',
  planName: s?.plan?.name ?? 'Free',
  tier: s?.plan?.slug === 'pro' ? 'PRO' : 'FREE',
  entitled: s?.plan ? 'paid' : 'free',
  status: s?.status ?? 'active',
  source: s?.plan ? 'dodo' : 'free',
  currentPeriodEnd: s?.currentPeriodEnd ?? null,
  cancelAtPeriodEnd: !!s?.cancelAtPeriodEnd,
  trialEndsAt: null,
  compUntil: null,
  pastDueEndsAt: null,
  pendingPlanName: null,
  pendingPlanEffectiveAt: null,
  graceExpiresAt: null,
});

const context = (
  overrides: { role?: string; enabledFeatures?: string[]; subscription?: unknown } = {},
) =>
  parseBusinessContext(
    {
      business: {
        id: 'b1',
        slug: 'spice-route',
        name: 'Spice Route',
        type: 'restaurant',
        status: 'active',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        enabledFeatures: overrides.enabledFeatures ?? [
          'pos',
          'orders',
          'customers',
          'tables',
          'menu',
        ],
        featureGraceExpiresAt: null,
        gst: false,
        fyStartMonth: 1,
      },
      userRole: overrides.role ?? 'staff',
      billing: billing(overrides.subscription as Parameters<typeof billing>[0]),
    } as never,
    new Date('2026-10-06T00:00:00Z'),
  );

describe('tenant URLs (§3.1)', () => {
  it('canonicalises the type segment and keeps path and query (FND-FR-06)', () => {
    expect(
      canonicalTenantUrl(new URL('https://a.test/cafe/spice-route/orders?x=1'), 'restaurant'),
    ).toBe('/restaurant/spice-route/orders?x=1');
    expect(
      canonicalTenantUrl(new URL('https://a.test/salon/spice-route/orders?x=1'), 'restaurant'),
    ).toBe('/restaurant/spice-route/orders?x=1');
    expect(
      canonicalTenantUrl(new URL('https://a.test/restaurant/spice-route'), 'restaurant'),
    ).toBeNull();
  });

  it('marks the most specific nav entry active', () => {
    const hrefs = ['/r/x/dashboard', '/r/x/dashboard/analytics', '/r/x/orders'];
    expect(activeHref('/r/x/dashboard/analytics/', hrefs)).toBe('/r/x/dashboard/analytics');
    expect(activeHref('/r/x/orders/123', hrefs)).toBe('/r/x/orders');
    expect(activeHref('/r/x/ordersx', hrefs)).toBeNull();
    expect(tenantBase('restaurant', 'spice route')).toBe('/restaurant/spice%20route');
  });
});

describe('shell nav from the capability map (FND-FR-14, -118)', () => {
  it('builds hrefs and the STAFF bottom slots', () => {
    const nav = buildShellNav(context());
    expect(nav.bottom.map((i) => i.href)).toEqual([
      '/restaurant/spice-route/pos',
      '/restaurant/spice-route/orders',
      '/restaurant/spice-route/tables',
    ]);
    const sidebar = nav.groups.flatMap((g) => g.items.map((i) => i.id));
    for (const slot of nav.bottom) expect(sidebar).toContain(slot.id);
    expect(sidebar).not.toContain('coupons'); // manager+ route
    expect(activeNavHref(nav, '/restaurant/spice-route/orders/9')).toBe(
      '/restaurant/spice-route/orders',
    );
  });

  it('never shows deferred features (FND-FR-114)', () => {
    const nav = buildShellNav(
      context({ role: 'restaurant_owner', enabledFeatures: ['pos', 'appointments'] }),
    );
    expect(nav.groups.flatMap((g) => g.items.map((i) => i.id))).not.toContain('appointments');
  });

  it('has an icon for every nav item', () => {
    for (const item of NAV_ITEMS) expect(NAV_ICON_NAMES).toContain(item.icon);
  });
});

describe('plan state in the shell (FND-FR-116)', () => {
  it('shows the badge to owners only', () => {
    const pro = { status: 'active', plan: { slug: 'pro', name: 'Pro', features: {} } };
    expect(planBadge(context({ role: 'restaurant_owner', subscription: pro }))).toBe('Pro');
    expect(planBadge(context({ role: 'restaurant_owner' }))).toBe('Free');
    expect(planBadge(context({ role: 'manager', subscription: pro }))).toBeNull();
  });

  it('shows a card only when the plan needs attention, dated in the business zone', () => {
    expect(planNotice(context({ role: 'restaurant_owner' }))).toBeNull();
    const cancelling = {
      status: 'active',
      cancelAtPeriodEnd: true,
      currentPeriodEnd: '2026-10-31T20:00:00Z', // 1 Nov 01:30 IST
      plan: { slug: 'pro', name: 'Pro' },
    };
    expect(planNotice(context({ role: 'restaurant_owner', subscription: cancelling }))?.title).toBe(
      'Cancels on 1 Nov 2026',
    );
    expect(
      planNotice(context({ role: 'restaurant_owner', subscription: { status: 'past_due' } })),
    ).toMatchObject({
      tone: 'destructive',
    });
    expect(
      planNotice(context({ role: 'manager', subscription: { status: 'past_due' } })),
    ).toBeNull();
  });
});

describe('env schema (FND-FR-101)', () => {
  it('defaults to same-origin in dev and resolves the SSR origin', () => {
    const env = validateEnv({}, { production: false, dev: true });
    expect(env.publicEnv.PUBLIC_API_BASE).toBe('');
    expect(env.apiOrigin).toBe('http://localhost:3000');
  });

  it('normalises and validates origins', () => {
    expect(
      validateEnv({ PUBLIC_API_BASE: 'https://api.test/' }, { production: true, dev: false })
        .apiOrigin,
    ).toBe('https://api.test');
    expect(() =>
      validateEnv({ PUBLIC_API_BASE: 'https://api.test/v1' }, { production: true, dev: false }),
    ).toThrow();
    expect(() =>
      validateEnv({ PUBLIC_SUPPORT_EMAIL: 'nope' }, { production: false, dev: true }),
    ).toThrow();
  });

  it('requires an SSR origin in production and rejects mock flags', () => {
    expect(() => validateEnv({}, { production: true, dev: false })).toThrow(/API_ORIGIN/);
    expect(() =>
      validateEnv(
        { API_ORIGIN: 'http://api:3000', PUBLIC_AGENT_MOCK: '1' },
        { production: true, dev: false },
      ),
    ).toThrow(/PUBLIC_AGENT_MOCK/);
  });
});
