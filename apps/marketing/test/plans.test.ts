import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { fetchPlans, parseTrial, plansForBuild } from '../src/lib/plans';
import { availability, featureGroups, freeExtrasNote, limitLabel, priceLabel } from '../src/lib/pricing';
import { trialLine } from '../src/lib/trial';

const BODY = {
  plans: [
    { slug: 'pro', displayName: 'Pro', priceMonthly: '2499.00', currency: 'INR', maxTeamMembers: null, maxOrdersPerMonth: null, sortOrder: 1 },
    { slug: 'free', displayName: 'Free', priceMonthly: '0.00', currency: 'INR', maxTeamMembers: 2, maxOrdersPerMonth: 100, sortOrder: 0 },
  ],
  pricesTaxExclusive: true,
  gstRatePercent: 18,
  trial: { days: 14, planSlug: 'pro' },
};
const ok = (body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));
const noSleep = async () => {};

describe('plans fetch (build time)', () => {
  it('parses the live shape with client-core, in sortOrder', async () => {
    const snap = await fetchPlans('http://api.test', { fetchImpl: ok(BODY) as unknown as typeof fetch });
    expect(snap.status).toBe('ok');
    if (snap.status !== 'ok') return;
    expect(snap.catalog.plans.map((p) => p.slug)).toEqual(['free', 'pro']);
    expect(snap.catalog.pricesTaxExclusive).toBe(true);
    expect(snap.trial).toEqual({ days: 14, planSlug: 'pro' });
  });

  it('retries, then reports unavailable instead of inventing prices', async () => {
    const f = vi.fn(async () => new Response('nope', { status: 503 }));
    const snap = await fetchPlans('http://api.test', { fetchImpl: f as unknown as typeof fetch, retries: 2, sleep: noSleep });
    expect(f).toHaveBeenCalledTimes(3);
    expect(snap).toEqual({ status: 'unavailable', reason: 'HTTP 503' });
  });

  it('treats an empty plan list and a network error as unavailable', async () => {
    expect((await fetchPlans('http://api.test', { fetchImpl: ok({ plans: [] }) as unknown as typeof fetch, retries: 0 })).status).toBe('unavailable');
    const boom = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    expect(await fetchPlans('http://api.test', { fetchImpl: boom as unknown as typeof fetch, retries: 0 })).toEqual({
      status: 'unavailable',
      reason: 'fetch failed',
    });
    expect((await fetchPlans(null)).status).toBe('unavailable');
  });

  it('fails a production build without prices unless overridden', async () => {
    const cfg = { apiOrigin: null, trialDaysFallback: 14, production: true };
    await expect(plansForBuild({ ...cfg, allowPricelessBuild: false })).rejects.toThrow(/refuses to ship without prices/);
  });
});

describe('trial (MKT-BE-2)', () => {
  it('reads the API trial, null when off, and the env fallback for an older API', () => {
    expect(parseTrial(BODY, 7)).toEqual({ days: 14, planSlug: 'pro' });
    expect(parseTrial({ ...BODY, trial: null }, 7)).toBeNull();
    expect(parseTrial({ plans: [] }, 7)).toEqual({ days: 7, planSlug: 'pro' });
    expect(parseTrial({ trial: { days: 0, planSlug: 'pro' } }, 7)).toEqual({ days: 7, planSlug: 'pro' });
  });

  it('says "on your first outlet", or Free when trials are off', () => {
    expect(trialLine({ days: 14, planSlug: 'pro' })).toBe('Pro free for 14 days on your first outlet. No card.');
    expect(trialLine(null)).toBe('Start on the Free plan. No card.');
  });

  it('keeps the PUBLIC_TRIAL_DAYS default equal to the API default', () => {
    const cfg = readFileSync(join(__dirname, '..', '..', 'api', 'src', 'lib', 'billing', 'billing-config.ts'), 'utf8');
    const api = /int\('BILLING_TRIAL_DAYS',\s*(\d+)/.exec(cfg)?.[1];
    const ours = /PUBLIC_TRIAL_DAYS:[^\n]*\.default\((\d+)\)/.exec(readFileSync(join(__dirname, '..', 'src', 'lib', 'config.ts'), 'utf8'))?.[1];
    expect(ours).toBeDefined();
    expect(ours).toBe(api);
  });
});

describe('pricing view', () => {
  it('formats amounts with en-IN grouping and shows Free for zero', () => {
    expect(priceLabel({ priceMonthly: '2499.00', currency: 'INR' })).toBe('₹2,499');
    expect(priceLabel({ priceMonthly: '149999.50', currency: 'INR' })).toBe('₹1,49,999.50');
    expect(priceLabel({ priceMonthly: '0.00', currency: 'INR' })).toBe('Free');
  });

  it('reads limits as kinds, never sentinels', () => {
    expect(limitLabel({ kind: 'unlimited' })).toBe('Unlimited');
    expect(limitLabel({ kind: 'limited', max: 1000 })).toBe('1,000');
    expect(limitLabel({ kind: 'not-included' })).toBe('Not included');
  });

  it('generates rows from the registry ∩ allowlist, with the tier rule', () => {
    const rows = featureGroups().flatMap((g) => g.rows);
    const kds = rows.find((r) => r.slug === 'kds')!;
    const pos = rows.find((r) => r.slug === 'pos')!;
    const inventory = rows.find((r) => r.slug === 'inventory')!;
    expect(rows.some((r) => r.slug === 'delivery' || r.slug === 'ai-assistant')).toBe(false);
    expect(availability('free', kds)).toBe('no');
    expect(availability('pro', kds)).toBe('included');
    expect(availability('free', pos)).toBe('included');
    expect(availability('free', inventory)).toBe('extra');
    expect(availability('mystery', kds)).toBe('no'); // unknown slugs fail closed to FREE
  });

  it('states the free extra slots from the type configs', () => {
    expect(freeExtrasNote()).toBe('Free includes 3 extras of your choice for a restaurant or a bar (2 for a café or a food truck).');
  });
});
