import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { fetchPlans, parseTrial, plansForBuild } from '../src/lib/plans';
import { availability, featureGroups, freePicksNote, limitLabel, priceLabel, priceView } from '../src/lib/pricing';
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
  const plan = (o: Record<string, unknown>) => ({ slug: 'starter', tier: 'STARTER', priceMonthly: '299.00', currency: 'INR', contactSales: false, listPriceYearly: '2990.00', ...o }) as never;

  it('formats amounts with en-IN grouping and shows Free for zero', () => {
    expect(priceLabel({ slug: 'pro', priceMonthly: '2499.00', currency: 'INR' })).toBe('₹2,499');
    expect(priceLabel({ slug: 'pro', priceMonthly: '149999.50', currency: 'INR' })).toBe('₹1,49,999.50');
    expect(priceLabel({ slug: 'free', priceMonthly: '0.00', currency: 'INR' })).toBe('Free');
  });

  it('never shows Enterprise (no self-serve price, stored as 0) as Free', () => {
    const ent = plan({ slug: 'enterprise', tier: 'ENTERPRISE', priceMonthly: '0.00', contactSales: true, listPriceYearly: null });
    expect(priceLabel(ent)).toBe('Contact us');
    expect(priceView(ent, 'yearly').amount).toBe('Contact us');
    expect(priceView(ent, 'monthly').perMonth).toBe(false);
  });

  it('shows the published Enterprise anchor: from ₹2,499 a month per outlet, yearly 10×, custom from 5 outlets (RX-52)', async () => {
    const { parsePlans } = await import('@ocopus/client-core');
    const [ent] = parsePlans({ plans: [{ id: 'e', slug: 'enterprise', tier: 'ENTERPRISE', displayName: 'Enterprise', priceMonthly: '0.00', contactSales: true, currency: 'INR' }] });
    expect(priceLabel(ent!)).toBe('From ₹2,499');
    for (const interval of ['yearly', 'monthly'] as const) {
      expect(priceView(ent!, interval)).toEqual({
        amount: 'From ₹2,499',
        perMonth: true,
        detail: 'Yearly ₹24,990 per outlet (10 × monthly). Custom pricing from 5 outlets.',
      });
    }
  });

  it('shows yearly as whole rupees a month with the yearly total, monthly as the list price', () => {
    expect(priceView(plan({}), 'yearly')).toEqual({ amount: '₹249', perMonth: true, detail: 'Billed yearly, ₹2,990 a year.' });
    expect(priceView(plan({}), 'monthly')).toEqual({ amount: '₹299', perMonth: true, detail: 'Billed monthly.' });
    expect(priceView(plan({ priceMonthly: '1199.00', listPriceYearly: '11990.00' }), 'yearly').amount).toBe('₹999');
    // No yearly list price: the monthly price on both.
    expect(priceView(plan({ listPriceYearly: null }), 'yearly').amount).toBe('₹299');
    expect(priceView(plan({ slug: 'free', tier: 'FREE', priceMonthly: '0.00', listPriceYearly: null }), 'yearly').amount).toBe('Free');
  });

  it('reads limits as kinds, never sentinels', () => {
    expect(limitLabel({ kind: 'unlimited' })).toBe('Unlimited');
    expect(limitLabel({ kind: 'limited', max: 1000 })).toBe('1,000');
    expect(limitLabel({ kind: 'not-included' })).toBe('Not included');
  });

  it('generates rows from the registry tiers ∩ allowlist', () => {
    const rows = featureGroups().flatMap((g) => g.rows);
    const row = (slug: string) => rows.find((r) => r.slug === slug)!;
    expect(rows.some((r) => r.slug === 'franchise' || r.slug === 'custom-domain' || r.slug === 'lan-hub')).toBe(false);
    expect(availability('growth', row('delivery'))).toBe('included');
    expect(availability('growth', row('white-label'))).toBe('no');
    expect(availability('pro', row('white-label'))).toBe('included');
    expect(availability('free', row('online-ordering'))).toBe('no');
    expect(availability('starter', row('online-ordering'))).toBe('included');
    expect(availability('free', row('pos'))).toBe('included');
    expect(availability('free', row('tables'))).toBe('included');
    expect(availability('free', row('coupons'))).toBe('pick');
    expect(availability('free', row('qr-ordering'))).toBe('no');
    expect(availability('starter', row('qr-ordering'))).toBe('included');
    // Pricing v4: one kitchen screen on Starter.
    expect(availability('free', row('kds'))).toBe('no');
    expect(availability('starter', row('kds'))).toBe('included');
    expect(availability('growth', row('inventory'))).toBe('included');
    // Pricing v3: the assistant taster is on Growth.
    expect(availability('starter', row('ai-assistant'))).toBe('no');
    expect(availability('growth', row('ai-assistant'))).toBe('included');
    expect(availability('pro', row('ai-assistant'))).toBe('included');
    expect(availability('pro-v3', row('campaigns'))).toBe('included');
    expect(availability('mystery', row('kds'))).toBe('no'); // unknown slugs fail closed to FREE
  });

  it('states the Free picks from the registry', () => {
    expect(freePicksNote()).toBe('On Free, switch on any 2 of coupons, reservations and expenses. Starter and above include all of them.');
  });
});

describe('plan summaries (registry tiers)', () => {
  it('gives each tier its theme, and lists what a paid tier adds from the registry', async () => {
    const { planAdds, planSummary } = await import('../src/lib/pricing');
    expect(planSummary('free')).toMatch(/^For one counter/);
    expect(planSummary('enterprise', true)).toMatch(/^For groups and chains/);
    expect(planAdds('free').items).toEqual([]);
    expect(planAdds('starter').items).toEqual(expect.arrayContaining(['QR ordering at the table', 'Online ordering, no commission', 'Coupons']));
    expect(planAdds('growth')).toMatchObject({ below: 'Starter' });
    expect(planAdds('starter').items).toContain('Kitchen display');
    expect(planAdds('growth').items).toEqual(expect.arrayContaining(['The assistant', 'Attendance', 'Your own delivery']));
    expect(planAdds('pro').items).toEqual(expect.arrayContaining(['Email campaigns', 'Priority support']));
    expect(planAdds('pro').items).not.toContain('The assistant');
  });
});

describe('pricing v3 limits on the cards', () => {
  it('reads maxDevices from the raw body, leaving out a plan that has none', async () => {
    const { planDevices, limitCell, assistantCell } = await import('../src/lib/price-format');
    const d = planDevices({ plans: [{ slug: 'free', maxDevices: 1 }, { slug: 'growth', maxDevices: null }, { slug: 'old' }] });
    expect(d).toEqual({ free: { kind: 'limited', max: 1 }, growth: { kind: 'unlimited' } });
    expect(limitCell(d.old)).toBe('—');
    expect(assistantCell({ kind: 'limited', max: 1000 })).toBe('1,000 a month');
    expect(assistantCell({ kind: 'not-included' })).toBe('None');
  });
});
