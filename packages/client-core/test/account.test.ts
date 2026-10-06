import { describe, expect, it } from 'vitest';
import {
  backupCodesFile,
  canStartCheckout,
  deletionBlockersFrom,
  describeUserAgent,
  exceededLimits,
  fitWithin,
  groupSecret,
  holdsPaidPlan,
  limitText,
  mayFollowChangePlanCheckout,
  meterView,
  orderDeviceSessions,
  parseAccountUsage,
  parseChangePlan,
  parseConsentHistory,
  parseDeletionBlockers,
  parseDeletionStatus,
  parseDeviceSessions,
  parsePlans,
  parsePreferences,
  parseProfile,
  parseSubscription,
  parseTotpUri,
  planAction,
  resultOutcome,
  resultPollDelay,
  subscriptionStatusView,
  toEffectiveConsent,
  toPlanLimit,
  validateImageFile,
  type Plan,
  type Subscription,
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
const [FREE, PRO, ENTERPRISE] = PLANS as [Plan, Plan, Plan];

const me = (over: Partial<Subscription> = {}): Subscription => ({
  id: 's1',
  status: 'active',
  plan: FREE,
  currentPeriodStart: '2026-10-01T00:00:00.000Z',
  currentPeriodEnd: '2026-11-01T00:00:00.000Z',
  cancelAtPeriodEnd: false,
  hasBillingAccount: false,
  ...over,
});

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

  it('compares the largest team with the per-business team limit', () => {
    const usage = parseAccountUsage({
      usage: {
        teamMembersCount: 14,
        largestTeamSize: 9,
        teamMemberLimit: 10,
        locationLimit: null,
        orderLimit: 0,
      },
    });
    expect(usage.meters.teamMembers).toEqual({ used: 9, limit: { kind: 'limited', max: 10 } });
    expect(usage.teamMembersTotal).toBe(14);
    expect(usage.meters.locations.limit).toEqual({ kind: 'unlimited' });
    expect(usage.meters.ordersThisMonth.limit).toEqual({ kind: 'not-included' });
  });

  it('reads `purchasable` from the typed plan rows', () => {
    const [plan] = parsePlans({
      plans: [planRow({ slug: 'pro', purchasable: false, dodoProductId: undefined })],
    });
    expect(plan?.purchasable).toBe(false);
  });

  it('parses usage with the API field names', () => {
    const usage = parseAccountUsage({
      usage: {
        ordersThisMonth: 40,
        orderLimit: 100,
        locationsCount: 3,
        locationLimit: 1,
        teamMembersCount: 12,
        teamMemberLimit: -1,
      },
    });
    expect(usage.meters.locations).toEqual({ used: 3, limit: { kind: 'limited', max: 1 } });
    expect(usage.meters.teamMembers.limit).toEqual({ kind: 'unlimited' });
  });
});

describe('plans (BIL-FR-17)', () => {
  it('sorts by sortOrder and keeps the price string as sent', () => {
    expect(PLANS.map((p) => p.slug)).toEqual(['free', 'pro', 'enterprise']);
    expect(PRO.priceMonthly).toBe('2499.00');
    expect(PRO.purchasable).toBe(true);
    expect(ENTERPRISE.purchasable).toBe(false);
  });

  it('lists each limit current usage would exceed', () => {
    const usage = parseAccountUsage({
      usage: {
        locationsCount: 3,
        teamMembersCount: 12,
        ordersThisMonth: 0,
        locationLimit: 5,
        teamMemberLimit: 15,
        orderLimit: -1,
      },
    });
    const starter = parsePlans({
      plans: [
        planRow({ slug: 'starter', maxLocations: 1, maxTeamMembers: 5, maxOrdersPerMonth: 0 }),
      ],
    })[0]!;
    expect(exceededLimits(starter, usage).map((e) => e.metric)).toEqual([
      'locations',
      'teamMembers',
    ]);
    expect(exceededLimits(ENTERPRISE, usage)).toEqual([]);
    expect(exceededLimits(starter, null)).toEqual([]);
  });
});

describe('billing safety (BIL-FR-02, -03, -04, -05)', () => {
  it('never allows checkout while a paid plan is held', () => {
    for (const status of ['active', 'past_due', 'trialing']) {
      expect(canStartCheckout(me({ plan: PRO, status }))).toBe(false);
      expect(holdsPaidPlan(me({ plan: PRO, status }))).toBe(true);
    }
    expect(canStartCheckout(me())).toBe(true);
    expect(canStartCheckout(me({ plan: PRO, status: 'canceled' }))).toBe(true);
  });

  it('picks the right action per plan', () => {
    expect(planAction(me(), FREE)).toEqual({ kind: 'current' });
    expect(planAction(me(), PRO)).toEqual({ kind: 'checkout' });
    expect(planAction(me(), ENTERPRISE)).toEqual({ kind: 'contact' });
    expect(planAction(me({ plan: PRO }), FREE)).toEqual({ kind: 'cancel' });
    expect(planAction(me({ plan: PRO, cancelAtPeriodEnd: true }), FREE)).toEqual({
      kind: 'scheduled',
    });
    expect(planAction(me({ plan: PRO, status: 'past_due' }), ENTERPRISE).kind).toBe('blocked');
    expect(planAction(me(), PRO, 'pro').kind).toBe('blocked');
    const business = parsePlans({
      plans: [planRow({ slug: 'business', priceMonthly: '4999', dodoProductId: 'prod_b' })],
    })[0]!;
    expect(planAction(me({ plan: PRO }), business)).toEqual({ kind: 'change' });
  });

  it('follows a change-plan checkout only from free or canceled', () => {
    expect(mayFollowChangePlanCheckout(me())).toBe(true);
    expect(mayFollowChangePlanCheckout(me({ plan: PRO, status: 'canceled' }))).toBe(true);
    expect(mayFollowChangePlanCheckout(me({ plan: PRO, status: 'past_due' }))).toBe(false);
    expect(parseChangePlan({ message: 'Plan changed successfully' }).kind).toBe('changed');
    expect(parseChangePlan({ checkoutUrl: 'https://x', message: 'm' })).toMatchObject({
      kind: 'checkout',
    });
  });

  it('labels every status', () => {
    expect(subscriptionStatusView(me({ plan: PRO, status: 'past_due' })).label).toBe(
      'Payment failed',
    );
    expect(subscriptionStatusView(me({ plan: PRO, cancelAtPeriodEnd: true })).tone).toBe('warning');
    expect(subscriptionStatusView(me({ status: 'canceled' })).label).toBe('Canceled');
    expect(subscriptionStatusView(me({ plan: PRO })).label).toBe('Active');
    expect(subscriptionStatusView(me({ status: 'mystery_state' })).label).toBe('mystery state');
  });

  it('parses /subscription/me', () => {
    const s = parseSubscription({
      subscription: {
        id: 's',
        status: 'past_due',
        plan: planRow({ slug: 'pro' }),
        currentPeriodEnd: '2026-11-01T00:00:00Z',
        cancelAtPeriodEnd: false,
        hasBillingAccount: true,
      },
    });
    expect(s).toMatchObject({ status: 'past_due', hasBillingAccount: true });
    expect(s.plan.slug).toBe('pro');
  });
});

describe('result page (BIL-FR-08)', () => {
  it('backs off 1, 2, 4, 8, 15 s', () => {
    expect([0, 1, 2, 3, 4, 5].map(resultPollDelay)).toEqual([1000, 2000, 4000, 8000, 15000, 15000]);
  });

  it('succeeds only on the target plan, never on the old one', () => {
    expect(
      resultOutcome({ me: me({ plan: PRO }), target: 'enterprise', dodoStatus: null, elapsedMs: 0 })
        .kind,
    ).toBe('pending');
    expect(
      resultOutcome({ me: me({ plan: PRO }), target: 'pro', dodoStatus: null, elapsedMs: 0 }).kind,
    ).toBe('confirmed');
    expect(resultOutcome({ me: me(), target: null, dodoStatus: null, elapsedMs: 0 }).kind).toBe(
      'pending',
    );
  });

  it('times out as still processing, and short-circuits on Dodo params', () => {
    expect(
      resultOutcome({ me: me(), target: 'pro', dodoStatus: null, elapsedMs: 120_000 }).kind,
    ).toBe('timeout');
    expect(
      resultOutcome({ me: null, target: 'pro', dodoStatus: 'failed', elapsedMs: 0 }).kind,
    ).toBe('payment-failed');
    expect(
      resultOutcome({ me: null, target: 'pro', dodoStatus: 'cancelled', elapsedMs: 0 }).kind,
    ).toBe('cancelled');
    expect(
      resultOutcome({
        me: me({ plan: PRO, status: 'past_due' }),
        target: 'pro',
        dodoStatus: null,
        elapsedMs: 0,
      }).kind,
    ).toBe('payment-failed');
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
      parseTotpUri('otpauth://totp/Ocopus:asha%40example.in?secret=jbswy3dpehpk3pxp&issuer=Ocopus'),
    ).toEqual({
      secret: 'JBSWY3DPEHPK3PXP',
      issuer: 'Ocopus',
      account: 'asha@example.in',
    });
    expect(parseTotpUri('https://example.com')).toBeNull();
    expect(groupSecret('JBSWY3DPEHPK3PXP')).toBe('JBSW Y3DP EHPK 3PXP');
  });

  it('writes a backup-code file with every code', () => {
    const file = backupCodesFile({
      appName: 'Ocopus',
      email: 'a@b.c',
      codes: ['AAAAA-BBBBB', 'CCCCC-DDDDD'],
      generatedOn: '6 Oct 2026',
    });
    expect(file).toContain('AAAAA-BBBBB\nCCCCC-DDDDD');
    expect(file).toContain('Account: a@b.c');
  });
});
