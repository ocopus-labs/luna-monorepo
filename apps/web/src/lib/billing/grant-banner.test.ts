import { describe, expect, it } from 'vitest';
import { grantBanner } from './grant-banner';
import { planBanner } from '$lib/tenant/shell-data';

const DAY = 86_400_000;
const NOW = new Date('2026-10-24T06:00:00Z');
const at = (days: number) => new Date(NOW.getTime() + days * DAY).toISOString();

type Ending = { slug: string; source: string; expiresAt: string; createdAt: string };

const billing = (endingGrants: Ending[], over: Record<string, unknown> = {}) =>
  ({
    planSlug: 'free',
    planName: 'Free',
    tier: 'FREE',
    entitled: 'free',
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
    grants: endingGrants.map((g) => g.slug),
    grantedTier: null,
    grantsValidUntil: endingGrants[0]?.expiresAt ?? null,
    endingGrants,
    ...over,
  }) as never;

const grandfather = (slug: string, created = -1, ends = 89): Ending => ({
  slug,
  source: 'grandfather',
  createdAt: at(created),
  expiresAt: at(ends),
});

describe('grantBanner (pricing v3 P3)', () => {
  it('right after the run: what is kept and until when', () => {
    const b = grantBanner(
      billing([grandfather('online-ordering'), grandfather('reviews')]),
      'restaurant',
      NOW,
    );
    expect(b).toMatchObject({ kind: 'grant-ending', tone: 'info', action: 'Choose a plan' });
    expect(b?.title).toBe('Online ordering and Reviews stay on until 21 Jan 2027');
    expect(b?.body).toContain('Our plans changed');
  });

  it('quiet in the middle of the grant', () => {
    expect(grantBanner(billing([grandfather('reviews', -20, 70)]), 'restaurant', NOW)).toBeNull();
  });

  it('from 30 days before the end: a warning to choose a plan', () => {
    const b = grantBanner(billing([grandfather('attendance', -65, 25)]), 'restaurant', NOW);
    expect(b?.tone).toBe('warning');
    expect(b?.title).toContain('Attendance');
    expect(b?.body).toBe('Choose a plan to keep them. Your data stays either way.');
  });

  it('the comp reads as the plan, free until the date', () => {
    const b = grantBanner(
      billing([{ slug: 'tier:PRO', source: 'comp', createdAt: at(-1), expiresAt: at(182) }]),
      'restaurant',
      NOW,
    );
    expect(b?.title).toBe('Pro is free until 24 Apr 2027');
  });

  it('a grandfather tier grant (devices) reads as the devices', () => {
    const b = grantBanner(billing([grandfather('tier:STARTER')]), 'restaurant', NOW);
    expect(b?.title).toContain('All your paired devices');
  });

  it('lists only the grants that end first', () => {
    const b = grantBanner(
      billing([
        grandfather('reviews', -65, 25),
        { slug: 'tier:PRO', source: 'comp', createdAt: at(-65), expiresAt: at(120) },
      ]),
      'restaurant',
      NOW,
    );
    expect(b?.title).toBe('Reviews stay on until 18 Nov 2026');
  });

  it('nothing without ending grants (or an older context without the field)', () => {
    expect(grantBanner(billing([]), 'restaurant', NOW)).toBeNull();
    expect(grantBanner(billing([], { endingGrants: undefined }), 'restaurant', NOW)).toBeNull();
  });
});

describe('planBanner with grants', () => {
  const ctx = (role: string, over: Record<string, unknown> = {}) =>
    ({
      role,
      business: { type: 'restaurant', slug: 'spice-route' },
      billing: billing([grandfather('reviews')], over),
    }) as never;

  it('owners see it, with the billing action', () => {
    expect(planBanner(ctx('restaurant_owner'), NOW)).toMatchObject({
      banner: { kind: 'grant-ending' },
      href: '/restaurant/spice-route/settings/billing',
    });
  });

  it('managers and staff never do', () => {
    expect(planBanner(ctx('manager'), NOW)).toBeNull();
    expect(planBanner(ctx('staff'), NOW)).toBeNull();
  });

  it('a billing state outranks it', () => {
    expect(planBanner(ctx('restaurant_owner', { status: 'on_hold' }), NOW)?.banner.kind).toBe(
      'on-hold',
    );
  });
});
