import { describe, expect, it } from 'vitest';
import { parseBusinessContext } from '@ocopus/client-core';
import { validateEnv } from './env-schema';
import { NAV_ICON_NAMES } from './nav/icons';
import { activeNavHref, buildShellNav as buildNav } from './nav/tenant-nav';
import { capabilitySetFor } from '$lib/testing/capability-set';
import { NAV_ITEMS } from '@ocopus/domain/browser';
import { activeHref, canonicalTenantUrl, tenantBase } from './tenant/paths';
import { planBadge, planBanner } from './tenant/shell-data';

/** The per-business plan summary, from the legacy fixture shape. */
type BillingFixture = {
  status?: string;
  cancelAtPeriodEnd?: boolean;
  currentPeriodEnd?: string;
  plan?: { slug: string; name: string };
  entitled?: string;
  trialEndsAt?: string;
  compUntil?: string;
  pastDueEndsAt?: string;
  graceExpiresAt?: string;
};
const billing = (s?: BillingFixture) => ({
  planSlug: s?.plan?.slug ?? 'free',
  planName: s?.plan?.name ?? 'Free',
  tier: s?.plan?.slug === 'pro' ? 'PRO' : 'FREE',
  entitled: s?.entitled ?? (s?.plan ? 'paid' : 'free'),
  status: s?.status ?? 'active',
  source: s?.plan ? 'dodo' : 'free',
  currentPeriodEnd: s?.currentPeriodEnd ?? null,
  cancelAtPeriodEnd: !!s?.cancelAtPeriodEnd,
  trialEndsAt: s?.trialEndsAt ?? null,
  compUntil: s?.compUntil ?? null,
  pastDueEndsAt: s?.pastDueEndsAt ?? null,
  pendingPlanName: null,
  pendingPlanEffectiveAt: null,
  graceExpiresAt: s?.graceExpiresAt ?? null,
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

const buildShellNav = (c: ReturnType<typeof context>) => buildNav(c, capabilitySetFor(c));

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

  const NOW = new Date('2026-10-20T10:00:00Z');
  const pro = { slug: 'pro', name: 'Pro' };

  it('shows no banner for a quiet plan', () => {
    expect(planBanner(context({ role: 'restaurant_owner' }), NOW)).toBeNull();
    expect(
      planBanner(context({ role: 'restaurant_owner', subscription: { plan: pro } }), NOW),
    ).toBeNull();
  });

  it('owners get the action into this business’s billing; others the text only', () => {
    const pastDue = { status: 'past_due', plan: pro, pastDueEndsAt: '2026-10-27T00:00:00Z' };
    const owner = planBanner(context({ role: 'restaurant_owner', subscription: pastDue }), NOW);
    expect(owner).toMatchObject({
      banner: { kind: 'past-due', tone: 'destructive', action: 'Update payment method' },
      href: '/restaurant/spice-route/settings/billing',
    });
    expect(owner?.banner.body).toContain('27 Oct 2026');
    const manager = planBanner(context({ role: 'manager', subscription: pastDue }), NOW);
    expect(manager?.banner.kind).toBe('past-due');
    expect(manager?.href).toBeNull();
    expect(planBanner(context({ role: 'staff', subscription: pastDue }), NOW)?.href).toBeNull();
  });

  it.each([
    [{ status: 'on_hold', plan: pro, entitled: 'free' }, 'on-hold'],
    [
      { plan: pro, entitled: 'trial', status: 'trialing', trialEndsAt: '2026-10-22T00:00:00Z' },
      'trial-ending',
    ],
    [{ plan: pro, entitled: 'comp', compUntil: '2026-11-01T00:00:00Z' }, 'comp-ending'],
    [
      { plan: pro, cancelAtPeriodEnd: true, currentPeriodEnd: '2026-11-12T00:00:00Z' },
      'cancel-scheduled',
    ],
    [{ graceExpiresAt: '2026-10-25T00:00:00Z' }, 'grace'],
  ])('%#: one banner per business: %o → %s', (subscription, kind) => {
    expect(planBanner(context({ role: 'restaurant_owner', subscription }), NOW)?.banner.kind).toBe(
      kind,
    );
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

  it('takes an optional Cloudinary cloud name for image presets (READ-01)', () => {
    expect(validateEnv({}, { production: false, dev: true }).publicEnv.PUBLIC_CLOUDINARY_CLOUD_NAME).toBe(
      '',
    );
    expect(
      validateEnv({ PUBLIC_CLOUDINARY_CLOUD_NAME: ' luna-prod ' }, { production: false, dev: true })
        .publicEnv.PUBLIC_CLOUDINARY_CLOUD_NAME,
    ).toBe('luna-prod');
    expect(() =>
      validateEnv(
        { PUBLIC_CLOUDINARY_CLOUD_NAME: 'https://res.cloudinary.com/x' },
        { production: false, dev: true },
      ),
    ).toThrow();
  });

  it('resolves the marketing origin for the legal redirects (MKT-WEB-1)', () => {
    expect(validateEnv({}, { production: false, dev: true }).marketingUrl).toBe(
      'http://localhost:4321',
    );
    const prod = { API_ORIGIN: 'http://api:3000' };
    expect(validateEnv(prod, { production: true, dev: false }).marketingUrl).toBe(
      'https://example.in',
    );
    expect(
      validateEnv(
        { ...prod, PUBLIC_MARKETING_URL: 'https://site.test/' },
        { production: true, dev: false },
      ).marketingUrl,
    ).toBe('https://site.test');
    expect(() =>
      validateEnv({ PUBLIC_MARKETING_URL: 'example.in/terms' }, { production: false, dev: true }),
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
