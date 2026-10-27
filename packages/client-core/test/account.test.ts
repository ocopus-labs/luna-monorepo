import { describe, expect, it } from 'vitest';
import {
  parseAssistantConsents,
  parseNoticeStatus,
  backupCodesFile,
  deletionBlockersFrom,
  describeUserAgent,
  exceededLimits,
  fitWithin,
  groupSecret,
  isFreePlan,
  limitText,
  meterView,
  orderDeviceSessions,
  parseConsentHistory,
  parseDeletionBlockers,
  parseDeletionStatus,
  parseDeviceSessions,
  parseBusinessUsage,
  parsePlanCatalog,
  parsePlans,
  parsePreferences,
  parseProfile,
  parseTotpUri,
  resultPollDelay,
  toEffectiveConsent,
  toPlanLimit,
  validateImageFile,
  yearlyPerMonth,
  yearlySavingMonths,
  type Plan,
} from '../src';

const planRow = (over: Record<string, unknown> = {}) => ({
  id: 'p-free',
  name: 'FREE',
  slug: 'free',
  displayName: 'Free',
  priceMonthly: '0',
  currency: 'INR',
  dodoProductId: null,
  maxLocations: 1,
  maxTeamMembers: 2,
  maxOrdersPerMonth: 100,
  features: { kitchenDisplay: false, analytics: 'basic' },
  sortOrder: 0,
  ...over,
});

const PLANS: Plan[] = parsePlans({
  plans: [
    planRow({
      id: 'p-ent',
      slug: 'enterprise',
      displayName: 'Enterprise',
      priceMonthly: '8499',
      dodoProductId: null,
      maxLocations: -1,
      maxTeamMembers: -1,
      maxOrdersPerMonth: -1,
      sortOrder: 2,
    }),
    planRow(),
    planRow({
      id: 'p-pro',
      slug: 'pro',
      displayName: 'Pro',
      priceMonthly: '2499.00',
      dodoProductId: 'prod_pro',
      maxLocations: 5,
      maxTeamMembers: 15,
      maxOrdersPerMonth: -1,
      sortOrder: 1,
    }),
  ],
});
const [, PRO, ENTERPRISE] = PLANS as [Plan, Plan, Plan];

describe('plan limits (Q39: null = unlimited, 0 = not included)', () => {
  it('reads null and -1 as unlimited, 0 as not included', () => {
    expect(toPlanLimit(null)).toEqual({ kind: 'unlimited' });
    expect(toPlanLimit(-1)).toEqual({ kind: 'unlimited' });
    expect(toPlanLimit(0)).toEqual({ kind: 'not-included' });
    expect(toPlanLimit(10)).toEqual({ kind: 'limited', max: 10 });
  });

  it('never draws a bar for unlimited or not-included, and has no NaN', () => {
    expect(meterView(0, { kind: 'not-included' })).toMatchObject({
      text: 'Not included',
      bar: null,
    });
    expect(meterView(3, { kind: 'unlimited' })).toMatchObject({ bar: null });
    const half = meterView(5, { kind: 'limited', max: 10 });
    expect(half).toMatchObject({ text: '5 of 10', state: 'ok' });
    expect(half.bar?.percent).toBe(50);
    expect(meterView(12, { kind: 'limited', max: 10 })).toMatchObject({ state: 'over' });
    expect(meterView(10, { kind: 'limited', max: 10 }).state).toBe('at');
    expect(meterView(8, { kind: 'limited', max: 10 }).state).toBe('near');
    expect(
      JSON.stringify([0, 1, 7].map((n) => meterView(n, { kind: 'limited', max: 1 }))),
    ).not.toMatch(/NaN|Infinity/);
    expect(limitText({ kind: 'not-included' })).toBe('Not included');
  });

  it('reads one business’s meters by metric name', () => {
    const usage = parseBusinessUsage({
      periodStart: '2026-10-01T00:00:00.000Z',
      periodEnd: '2026-10-31T18:29:59.000Z',
      usage: [
        { metric: 'teamMembers', used: 9, limit: 10 },
        { metric: 'ordersPerMonth', used: 40, limit: 0 },
      ],
    });
    expect(usage.meters.teamMembers).toEqual({ used: 9, limit: { kind: 'limited', max: 10 } });
    expect(usage.meters.ordersPerMonth.limit).toEqual({ kind: 'not-included' });
    expect(usage.periodStart).toBe('2026-10-01T00:00:00.000Z');
    // A metric the API leaves out never draws a bar.
    expect(parseBusinessUsage({ usage: [] }).meters.teamMembers).toEqual({
      used: 0,
      limit: { kind: 'unlimited' },
    });
  });

  it('reads `purchasable` from the typed plan rows', () => {
    const [plan] = parsePlans({
      plans: [planRow({ slug: 'pro', purchasable: false, dodoProductId: undefined })],
    });
    expect(plan?.purchasable).toBe(false);
  });
});

describe('plans (BIL-FR-17)', () => {
  it('sorts by sortOrder and keeps the price string as sent', () => {
    expect(PLANS.map((p) => p.slug)).toEqual(['free', 'pro', 'enterprise']);
    expect(PRO.priceMonthly).toBe('2499.00');
    expect(PRO.purchasable).toBe(true);
    expect(ENTERPRISE.purchasable).toBe(false);
  });

  it('gives a contact-sales Enterprise plan the published "from" anchor, nobody else (RX-52)', () => {
    const [sales, priced] = parsePlans({
      plans: [
        planRow({
          id: 'e',
          slug: 'enterprise',
          tier: 'ENTERPRISE',
          priceMonthly: '0.00',
          contactSales: true,
        }),
        planRow({
          id: 'e2',
          slug: 'enterprise-x',
          tier: 'ENTERPRISE',
          priceMonthly: '9999.00',
          contactSales: false,
          sortOrder: 1,
        }),
      ],
    }) as [Plan, Plan];
    expect(sales.fromPrice).toEqual({
      currency: 'INR',
      monthly: '2499.00',
      yearly: '24990.00',
      yearlyMonths: 10,
      customFromOutlets: 5,
    });
    expect(priced.fromPrice).toBeNull();
    expect(PRO.fromPrice).toBeNull();
  });

  it('lists each limit this business’s usage would exceed', () => {
    const usage = parseBusinessUsage({
      usage: [
        { metric: 'teamMembers', used: 12, limit: 15 },
        { metric: 'ordersPerMonth', used: 3, limit: null },
      ],
    });
    const starter = parsePlans({
      plans: [planRow({ slug: 'starter', maxTeamMembers: 5, maxOrdersPerMonth: 0 })],
    })[0]!;
    expect(exceededLimits(starter, usage).map((e) => e.metric)).toEqual([
      'teamMembers',
      'ordersPerMonth',
    ]);
    expect(exceededLimits(ENTERPRISE, usage)).toEqual([]);
    expect(exceededLimits(starter, null)).toEqual([]);
  });

  it('keeps the GST flags of the plan list', () => {
    const catalog = parsePlanCatalog({
      plans: [planRow()],
      pricesTaxExclusive: true,
      gstRatePercent: 18,
    });
    expect(catalog).toMatchObject({ pricesTaxExclusive: true, gstRatePercent: 18 });
    expect(catalog.plans).toHaveLength(1);
    expect(parsePlanCatalog({ plans: [] }).pricesTaxExclusive).toBe(false);
  });

  it('keeps the trial line, null when missing or malformed (MKT-BE-2)', () => {
    expect(parsePlanCatalog({ plans: [], trial: { days: 14, planSlug: 'pro' } }).trial).toEqual({
      days: 14,
      planSlug: 'pro',
    });
    expect(parsePlanCatalog({ plans: [] }).trial).toBeNull();
    expect(parsePlanCatalog({ plans: [], trial: null }).trial).toBeNull();
    expect(
      parsePlanCatalog({ plans: [], trial: { days: '14', planSlug: 'pro' } }).trial,
    ).toBeNull();
    expect(parsePlanCatalog({ plans: [], trial: { days: 0, planSlug: 'pro' } }).trial).toBeNull();
    expect(parsePlanCatalog({ plans: [], trial: { days: 14, planSlug: '' } }).trial).toBeNull();
  });

  it('has no location limit (D6)', () => {
    expect(Object.keys(PRO.limits)).toEqual(['maxTeamMembers', 'maxOrdersPerMonth']);
  });
});

describe('plans v2 (tiers, yearly list price, contact sales)', () => {
  const V2 = parsePlans({
    plans: [
      planRow({ tier: 'FREE', maxOrdersPerMonth: 300, aiMessagesPerPeriod: 0 }),
      planRow({
        id: 'p-starter',
        slug: 'starter',
        tier: 'STARTER',
        displayName: 'Starter',
        priceMonthly: '299.00',
        priceYearly: null,
        listPriceYearly: '2990.00',
        purchasable: false,
        maxTeamMembers: null,
        maxOrdersPerMonth: null,
        sortOrder: 1,
      }),
      planRow({
        id: 'p-pro',
        slug: 'pro-v3',
        displayName: 'Pro',
        priceMonthly: '1199.00',
        listPriceYearly: '11990.00',
        aiMessagesPerPeriod: 1000,
        aiTrialMessages: 150,
        sortOrder: 3,
      }),
      planRow({
        id: 'p-ent',
        slug: 'enterprise',
        tier: 'ENTERPRISE',
        displayName: 'Enterprise',
        priceMonthly: '0.00',
        contactSales: true,
        sortOrder: 4,
      }),
    ],
  });
  const [free, starter, pro, ent] = V2 as [Plan, Plan, Plan, Plan];

  it('reads the tier, or derives it from a versioned slug', () => {
    expect(V2.map((p) => p.tier)).toEqual(['FREE', 'STARTER', 'PRO', 'ENTERPRISE']);
  });

  it('keeps the yearly list price apart from the (closed) yearly checkout price', () => {
    expect(starter.listPriceYearly).toBe('2990.00');
    expect(starter.priceYearly).toBeNull();
    expect(free.listPriceYearly).toBeNull();
  });

  it('reads the assistant allowance; a missing one is not included', () => {
    expect(pro.assistantMessages).toEqual({ kind: 'limited', max: 1000 });
    expect(pro.aiTrialMessages).toEqual({ kind: 'limited', max: 150 });
    expect(free.assistantMessages).toEqual({ kind: 'not-included' });
    expect(starter.assistantMessages).toEqual({ kind: 'not-included' });
  });

  it('a contact-sales plan priced 0.00 is not the Free plan', () => {
    expect(ent.contactSales).toBe(true);
    expect(isFreePlan(ent)).toBe(false);
    expect(isFreePlan(free)).toBe(true);
    expect(isFreePlan(starter)).toBe(false);
  });

  it('shows a yearly price as whole rupees a month, rounded down', () => {
    expect(yearlyPerMonth('2990.00')).toBe('249.00');
    expect(yearlyPerMonth('6990.00')).toBe('582.00');
    expect(yearlyPerMonth('11990.00')).toBe('999.00');
    expect(yearlyPerMonth('12')).toBe('1.00');
    expect(yearlyPerMonth(null)).toBeNull();
    expect(yearlyPerMonth('abc')).toBeNull();
  });

  it('claims a yearly saving only in whole months', () => {
    expect(yearlySavingMonths('299.00', '2990.00')).toBe(2);
    expect(yearlySavingMonths('1199.00', '11990.00')).toBe(2);
    expect(yearlySavingMonths('299.00', '3000.00')).toBeNull();
    expect(yearlySavingMonths('299.00', '3588.00')).toBeNull();
    expect(yearlySavingMonths('0.00', '0.00')).toBeNull();
    expect(yearlySavingMonths('299.00', null)).toBeNull();
  });
});

describe('result page (BIL-FR-08)', () => {
  it('backs off 1, 2, 4, 8, 15 s', () => {
    expect([0, 1, 2, 3, 4, 5].map(resultPollDelay)).toEqual([1000, 2000, 4000, 8000, 15000, 15000]);
  });
});

describe('profile and deletion (AUTH-FR-23, -25, -26)', () => {
  it('derives the scheduled date when only the request date is sent', () => {
    const p = parseProfile({
      user: { id: 'u', email: 'a@b.c', name: 'A', deletionRequestedAt: '2026-10-01T00:00:00.000Z' },
    });
    expect(p.deletionScheduledFor).toBe('2026-10-31T00:00:00.000Z');
    expect(parseProfile({ user: { id: 'u' } })).toMatchObject({
      deletionRequestedAt: null,
      twoFactorEnabled: null,
    });
  });

  it('reads the saved UI language, null when the API sends none (i18n)', () => {
    expect(parseProfile({ user: { id: 'u', language: 'mr-IN' } }).language).toBe('mr-IN');
    expect(parseProfile({ user: { id: 'u' } }).language).toBeNull();
    expect(parseProfile({ user: { id: 'u', language: 42 } }).language).toBeNull();
  });

  it('dates a 202 without BE-12 fields from now, and clears on cancel', () => {
    const now = new Date('2026-10-06T10:00:00.000Z');
    expect(parseDeletionStatus({ message: 'ok' }, true, now)).toMatchObject({
      deletionRequestedAt: '2026-10-06T10:00:00.000Z',
      deletionScheduledFor: '2026-11-05T10:00:00.000Z',
    });
    expect(parseDeletionStatus({ message: 'x', deletionRequestedAt: null }, false)).toMatchObject({
      deletionRequestedAt: null,
    });
  });

  it('blocks on owned, undeleted businesses and founded active franchises', () => {
    const blockers = deletionBlockersFrom(
      'u1',
      [
        {
          id: 'b1',
          name: 'Cafe',
          slug: 'cafe',
          type: 'cafe',
          status: 'active',
          role: 'restaurant_owner',
        },
        {
          id: 'b2',
          name: 'Gone',
          slug: 'gone',
          type: 'cafe',
          status: 'deleted',
          role: 'restaurant_owner',
        },
        { id: 'b3', name: 'Job', slug: 'job', type: 'restaurant', status: 'active', role: 'staff' },
      ],
      [
        { id: 'f1', name: 'Chain', slug: 'chain', status: 'active', ownerId: 'u1' },
        { id: 'f2', name: 'Other', slug: 'other', status: 'active', ownerId: 'u2' },
      ],
    );
    expect(blockers.businesses.map((b) => b.id)).toEqual(['b1']);
    expect(blockers.franchises.map((f) => f.id)).toEqual(['f1']);
  });

  it('reads the 409 details and ignores anything else', () => {
    expect(parseDeletionBlockers({ businesses: [{ id: 'b', name: 'B', slug: 'b' }] })).toEqual({
      businesses: [{ id: 'b', name: 'B', slug: 'b' }],
      franchises: [],
    });
    expect(parseDeletionBlockers({ foo: 1 })).toBeNull();
    expect(parseDeletionBlockers(null)).toBeNull();
  });

  it('checks the photo before upload and only scales down', () => {
    expect(validateImageFile({ type: 'image/jpeg', size: 6 * 1024 * 1024 })).toMatch(/5 MB/);
    expect(validateImageFile({ type: 'image/gif', size: 10 })).toMatch(/JPEG/);
    expect(validateImageFile({ type: 'image/webp', size: 10 })).toBeNull();
    expect(fitWithin(4000, 3000)).toEqual({ width: 1600, height: 1200 });
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 });
  });
});

describe('preferences and consent (AUTH-FR-29, -33)', () => {
  it('keeps every notification boolean, including paymentAlerts, and no push', () => {
    const p = parsePreferences({ preferences: { paymentAlerts: false, pushNotifications: true } });
    expect(p.notifications.paymentAlerts).toBe(false);
    expect('pushNotifications' in p.notifications).toBe(false);
    expect(p.display).toBeNull();
    expect(
      parsePreferences({ preferences: { language: 'en-IN', timezone: 'Asia/Kolkata' } }).display,
    ).not.toBeNull();
  });

  it('fills unrecorded consent types as off and drops unknown history rows', () => {
    expect(toEffectiveConsent({ essential: true })).toEqual({
      essential: true,
      analytics: false,
      marketing: false,
      data_processing: false,
      notice_ack: false,
    });
    const history = parseConsentHistory({
      consents: [
        {
          id: '1',
          consentType: 'marketing',
          granted: true,
          version: '1.0',
          createdAt: '2026-01-01T00:00:00Z',
        },
        { id: '2', consentType: 'bogus', granted: true, createdAt: '2026-02-01T00:00:00Z' },
        {
          id: '3',
          consentType: 'marketing',
          granted: false,
          version: '1.0',
          createdAt: '2026-03-01T00:00:00Z',
        },
      ],
    });
    expect(history.map((h) => h.id)).toEqual(['3', '1']);
  });
});

describe('sessions (AUTH-FR-21)', () => {
  const rows = parseDeviceSessions([
    {
      id: 'a',
      token: 'ta',
      updatedAt: '2026-10-01T00:00:00Z',
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
    },
    {
      id: 'b',
      token: 'tb',
      updatedAt: '2026-10-05T00:00:00Z',
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36',
    },
    { id: 'c', token: 'tc', updatedAt: '2026-10-03T00:00:00Z', userAgent: null },
    { nope: true },
  ]);

  it('marks the current session by id, not by position', () => {
    const ordered = orderDeviceSessions(rows, { id: 'c' });
    expect(ordered[0]).toMatchObject({ current: true, session: { id: 'c' } });
    expect(ordered.map((o) => o.session.id)).toEqual(['c', 'b', 'a']);
    expect(orderDeviceSessions(rows, { token: 'ta' })[0]?.session.id).toBe('a');
    expect(orderDeviceSessions(rows, null).some((o) => o.current)).toBe(false);
  });

  it('names devices from the user agent', () => {
    expect(describeUserAgent(rows[0]!.userAgent).label).toBe('Safari on iPhone');
    expect(describeUserAgent(rows[1]!.userAgent)).toMatchObject({
      label: 'Chrome on macOS',
      kind: 'desktop',
    });
    expect(describeUserAgent(null).label).toBe('Unknown device');
    expect(describeUserAgent('Mozilla/5.0 (Windows NT 10.0) Edg/140.0').label).toBe(
      'Edge on Windows',
    );
  });
});

describe('two-step verification (AUTH-FR-17, -19)', () => {
  it('reads the secret from the otpauth URI', () => {
    expect(
      parseTotpUri('otpauth://totp/Luna:asha%40example.in?secret=jbswy3dpehpk3pxp&issuer=Luna'),
    ).toEqual({
      secret: 'JBSWY3DPEHPK3PXP',
      issuer: 'Luna',
      account: 'asha@example.in',
    });
    expect(parseTotpUri('https://example.com')).toBeNull();
    expect(groupSecret('JBSWY3DPEHPK3PXP')).toBe('JBSW Y3DP EHPK 3PXP');
  });

  it('writes a backup-code file with every code', () => {
    const file = backupCodesFile({
      appName: 'Luna',
      email: 'a@b.c',
      codes: ['AAAAA-BBBBB', 'CCCCC-DDDDD'],
      generatedOn: '6 Oct 2026',
    });
    expect(file).toContain('AAAAA-BBBBB\nCCCCC-DDDDD');
    expect(file).toContain('Account: a@b.c');
  });
});

describe('privacy notice (compliance PR-5)', () => {
  it('holds on /consent unless the API says the notice is acknowledged', () => {
    expect(parseNoticeStatus({}).required).toBe(true);
    expect(
      parseNoticeStatus({
        currentVersion: '2.0',
        acknowledgedVersion: '2.0',
        acknowledgedAt: '2026-10-17T00:00:00.000Z',
        required: false,
        optional: { marketing: true },
      }),
    ).toEqual({
      currentVersion: '2.0',
      acknowledgedVersion: '2.0',
      acknowledgedAt: '2026-10-17T00:00:00.000Z',
      required: false,
      optional: { marketing: true, analytics: false },
    });
  });

  it('reads the assistant consents list defensively', () => {
    expect(parseAssistantConsents({ consents: [{ businessId: 'b', businessName: 'Spice', version: '1', acknowledgedAt: '2026-10-01T00:00:00Z' }, 'junk'] })).toEqual([
      { businessId: 'b', businessName: 'Spice', version: '1', acknowledgedAt: '2026-10-01T00:00:00.000Z' },
    ]);
    expect(parseAssistantConsents(null)).toEqual([]);
  });
});
