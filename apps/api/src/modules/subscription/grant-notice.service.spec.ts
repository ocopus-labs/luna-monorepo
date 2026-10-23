import {
  coveredByPlan,
  grantNoticeKey,
  grantNoticeStage,
  type NoticeGrant,
} from 'src/lib/billing';
import { EMAIL_COPY } from 'src/lib/i18n/email-copy';
import {
  GrantNoticeService,
  formatUntil,
  grantLabel,
} from './grant-notice.service';
import type { BillingNoticeService } from './billing-notice.service';
import type { PrismaService } from '../prisma/prisma.service';

const DAY = 86_400_000;
const NOW = new Date('2026-10-24T06:00:00.000Z');
const at = (days: number) => new Date(NOW.getTime() + days * DAY);

const grant = (over: Partial<NoticeGrant> = {}): NoticeGrant => ({
  slug: 'reviews',
  source: 'grandfather',
  createdAt: at(-1),
  expiresAt: at(89),
  endedAt: null,
  endReason: null,
  ...over,
});

describe('grantNoticeStage (day 0, -30, -7, ended)', () => {
  it('start: just created with more than 30 days left', () => {
    expect(grantNoticeStage(grant(), NOW)).toBe('start');
    expect(grantNoticeStage(grant({ createdAt: at(-13) }), NOW)).toBe('start');
  });

  it('nothing in the quiet middle', () => {
    expect(
      grantNoticeStage(grant({ createdAt: at(-20), expiresAt: at(70) }), NOW),
    ).toBeNull();
  });

  it('t30 from 30 days before, t7 from 7 days before', () => {
    expect(
      grantNoticeStage(grant({ createdAt: at(-60), expiresAt: at(30) }), NOW),
    ).toBe('t30');
    expect(
      grantNoticeStage(grant({ createdAt: at(-60), expiresAt: at(8) }), NOW),
    ).toBe('t30');
    expect(
      grantNoticeStage(grant({ createdAt: at(-80), expiresAt: at(7) }), NOW),
    ).toBe('t7');
    expect(
      grantNoticeStage(grant({ createdAt: at(-80), expiresAt: at(0.1) }), NOW),
    ).toBe('t7');
  });

  it('a short grant starts at t30 / t7 (no start notice)', () => {
    expect(
      grantNoticeStage(grant({ createdAt: NOW, expiresAt: at(20) }), NOW),
    ).toBe('t30');
  });

  it('t0 for 3 days after an expiry; never for a revoked grant', () => {
    const ended = { endedAt: at(-1), endReason: 'expired' };
    expect(grantNoticeStage(grant({ ...ended, expiresAt: at(-1) }), NOW)).toBe(
      't0',
    );
    expect(grantNoticeStage(grant({ expiresAt: at(-1) }), NOW)).toBe('t0'); // before the cron marks it
    expect(
      grantNoticeStage(grant({ ...ended, expiresAt: at(-4) }), NOW),
    ).toBeNull();
    expect(
      grantNoticeStage(
        grant({ endedAt: at(-1), endReason: 'revoked', expiresAt: at(-0.5) }),
        NOW,
      ),
    ).toBeNull();
    expect(
      grantNoticeStage(
        grant({ endedAt: at(-1), endReason: 'revoked', expiresAt: at(20) }),
        NOW,
      ),
    ).toBeNull();
  });

  it('only grandfather and comp grants with an end', () => {
    expect(grantNoticeStage(grant({ source: 'addon' }), NOW)).toBeNull();
    expect(grantNoticeStage(grant({ expiresAt: null }), NOW)).toBeNull();
  });
});

describe('grantNoticeKey', () => {
  it('is per stage, source, business and end', () => {
    const k = grantNoticeKey('t7', 'comp', 'biz-1', at(7));
    expect(k).toBe(`grant_t7:comp:biz-1:${at(7).toISOString()}`);
    expect(grantNoticeKey('t30', 'comp', 'biz-1', at(7))).not.toBe(k);
  });
});

describe('coveredByPlan', () => {
  it('features and tiers the own plan already has', () => {
    expect(coveredByPlan('STARTER', [], ['reviews', 'online-ordering'])).toBe(
      true,
    );
    expect(coveredByPlan('STARTER', [], ['reviews', 'attendance'])).toBe(false);
    expect(coveredByPlan('PRO', [], ['tier:PRO'])).toBe(true);
    expect(coveredByPlan('GROWTH', [], ['tier:PRO'])).toBe(false);
  });
});

describe('grant notice words', () => {
  it('tier names for a comp, "your devices" for a grandfather tier grant, features per language', () => {
    expect(grantLabel('tier:PRO', true, 'en', 'restaurant')).toBe('Pro');
    expect(grantLabel('tier:STARTER', false, 'en', 'restaurant')).toBe(
      'all your paired devices',
    );
    expect(grantLabel('online-ordering', false, 'hi', 'restaurant')).toBe(
      'ऑनलाइन ऑर्डरिंग',
    );
    expect(grantLabel('lan-hub', false, 'mr', 'restaurant')).toBe('आउटलेट हब');
  });

  it('every locale has every feature word and list joiner', () => {
    const keys = Object.keys(EMAIL_COPY.en.grantFeatures).sort();
    for (const l of ['hi', 'mr'] as const) {
      expect(Object.keys(EMAIL_COPY[l].grantFeatures).sort()).toEqual(keys);
    }
    expect(EMAIL_COPY.en.list(['a', 'b', 'c'])).toBe('a, b and c');
    expect(EMAIL_COPY.hi.list(['a', 'b'])).toBe('a और b');
  });

  it('dates: local month names, Western digits', () => {
    expect(formatUntil(new Date('2027-01-22T06:00:00Z'), 'en')).toBe(
      '22 January 2027',
    );
    expect(formatUntil(new Date('2027-01-22T06:00:00Z'), 'hi')).toMatch(/22/);
  });

  it.each(['start', 't30', 't7', 't0'] as const)(
    '%s copy names the business, what and when',
    (stage) => {
      for (const l of ['en', 'hi', 'mr'] as const) {
        const c = EMAIL_COPY[l].grantNotice({
          app: 'Luna',
          business: 'Apla Adda',
          stage,
          what: 'X-FEATURE',
          tier: false,
          until: 'D-DATE',
          url: 'https://app.example.in/b',
        });
        const all = [c.subject, c.heading, ...c.paragraphs].join(' ');
        expect(all).toContain('Apla Adda');
        expect(all).toContain('X-FEATURE');
        expect(all).toContain('D-DATE');
        expect(c.actions[0].url).toBe('https://app.example.in/b');
      }
    },
  );
});

// ── the service ─────────────────────────────────────────────────────

function setup(
  grants: Array<Partial<NoticeGrant> & { restaurantId?: string }>,
  over: {
    tier?: 'FREE' | 'STARTER' | 'PRO';
    preferences?: unknown;
    status?: string;
  } = {},
) {
  const deliver = jest.fn(
    async (
      _key: string,
      _user: string,
      _biz: string | null,
      build: () => Promise<unknown>,
    ) => {
      const built = await build();
      return built ? 'sent' : 'suppressed';
    },
  );
  const notices = { deliver } as unknown as BillingNoticeService;
  const planSlug = (over.tier ?? 'FREE').toLowerCase();
  const prisma = {
    businessFeatureGrant: {
      findMany: jest
        .fn()
        .mockResolvedValue(
          grants.map((g) => ({ restaurantId: 'biz-1', ...grant(g), ...g })),
        ),
    },
    restaurant: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'biz-1',
        name: 'Apla Adda',
        type: 'restaurant',
        slug: 'apla-adda',
        status: over.status ?? 'active',
        ownerId: 'owner-1',
        enabledFeatures: ['menu'],
        settings: {},
      }),
    },
    subscription: {
      findMany: jest.fn().mockResolvedValue(
        planSlug === 'free'
          ? []
          : [
              {
                id: 's',
                status: 'active',
                source: 'razorpay',
                razorpaySubscriptionId: 'sub_x',
                currentPeriodEnd: at(20),
                plan: {
                  id: 'p',
                  slug: planSlug,
                  displayName: planSlug,
                  maxTeamMembers: -1,
                  maxOrdersPerMonth: -1,
                  aiMessagesPerPeriod: 0,
                  aiTrialMessages: 0,
                },
                pendingPlan: null,
              },
            ],
      ),
    },
    subscriptionPlan: { findUnique: jest.fn().mockResolvedValue(null) },
    user: {
      findUnique: jest.fn().mockResolvedValue({ email: 'owner@example.test' }),
      findMany: jest
        .fn()
        .mockResolvedValue([
          { id: 'owner-1', preferences: over.preferences ?? null },
        ]),
    },
  } as unknown as PrismaService;
  return { service: new GrantNoticeService(prisma, notices), deliver, prisma };
}

describe('GrantNoticeService', () => {
  it('one email per business, source, end and stage, to the owner, grants grouped', async () => {
    const { service, deliver } = setup([
      { slug: 'online-ordering' },
      { slug: 'reviews' },
    ]);
    expect(await service.runGrantNotices(NOW)).toBe(1);
    expect(deliver).toHaveBeenCalledTimes(1);
    const [key, user, biz] = deliver.mock.calls[0];
    expect(key).toBe(grantNoticeKey('start', 'grandfather', 'biz-1', at(89)));
    expect(user).toBe('owner-1');
    expect(biz).toBe('biz-1');
  });

  it('builds the email in the owner language', async () => {
    const { service, deliver } = setup(
      [{ slug: 'reviews', createdAt: at(-60), expiresAt: at(6) }],
      {
        preferences: { language: 'hi' },
      },
    );
    await service.runGrantNotices(NOW);
    const built = (await deliver.mock.calls[0][3]()) as {
      email: string;
      data: { lang: string; subject: string; actions: Array<{ url: string }> };
    };
    expect(built.email).toBe('owner@example.test');
    expect(built.data.lang).toBe('hi');
    expect(built.data.subject).toContain('रिव्यू');
    expect(built.data.actions[0].url).toMatch(
      /\/restaurant\/apla-adda\/settings\/billing$/,
    );
  });

  it('separate emails for the comp and the grandfather grants (different ends)', async () => {
    const { service, deliver } = setup([
      { slug: 'tier:PRO', source: 'comp', expiresAt: at(182) },
      { slug: 'reviews' },
    ]);
    await service.runGrantNotices(NOW);
    expect(deliver).toHaveBeenCalledTimes(2);
  });

  it('no email when the own plan already covers what the grant gave', async () => {
    const { service, deliver } = setup(
      [{ slug: 'reviews', createdAt: at(-60), expiresAt: at(6) }],
      {
        tier: 'STARTER',
      },
    );
    expect(await service.runGrantNotices(NOW)).toBe(0);
    expect(deliver).not.toHaveBeenCalled();
  });

  it('no email for a deleted business', async () => {
    const { service, deliver } = setup([{ slug: 'reviews' }], {
      status: 'deleted',
    });
    await service.runGrantNotices(NOW);
    expect(deliver).not.toHaveBeenCalled();
  });

  it('a second run hands deliver the same key (deliver refuses duplicates)', async () => {
    const { service, deliver } = setup([{ slug: 'reviews' }]);
    await service.runGrantNotices(NOW);
    await service.runGrantNotices(new Date(NOW.getTime() + 3_600_000));
    expect(deliver.mock.calls[0][0]).toBe(deliver.mock.calls[1][0]);
  });
});
