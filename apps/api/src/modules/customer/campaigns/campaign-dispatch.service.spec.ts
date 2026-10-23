/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/require-await, @typescript-eslint/no-explicit-any -- hand-built Prisma mocks are untyped */
import { MailQuotaPausedError } from 'src/modules/mail/mail.service';
import {
  encryptField,
  isCiphertextEnvelope,
} from 'src/lib/crypto/field-encryption';
import { verifyUnsubscribeToken } from 'src/lib/customers';
import { CampaignDispatchService } from './campaign-dispatch.service';

/**
 * Campaign dispatch (BE-CUS-06 at send, -07, -08, -42) against an in-memory
 * Prisma and a mocked MailService. Nothing is ever delivered.
 *
 * Proves: consent is checked per recipient at send time; a recipient is
 * claimed before the provider call so a job that runs twice emails nobody
 * twice; the daily cap pauses the campaign; the provider's quota pause defers
 * recipients (not sent, not counted); the window pauses; ciphertext never
 * reaches the provider.
 */

const BIZ = '00000000-0000-4000-8000-0000000000b1';
const CAMPAIGN = '00000000-0000-4000-8000-0000000000c1';
const TEST_ENC_KEY = '0123456789abcdef'.repeat(4);
/** 11:30 IST on Mon 12 Oct 2026: inside the 10:00-21:00 window. */
const INSIDE = new Date('2026-10-12T06:00:00Z');
/** 21:30 IST. */
const AFTER_WINDOW = new Date('2026-10-12T16:00:00Z');

interface Cust {
  id: string;
  status: string;
  email: string | null;
  erasedAt: Date | null;
  mergedIntoId: string | null;
}
interface Rcpt {
  id: string;
  restaurantId: string;
  campaignId: string;
  customerId: string;
  channel: string;
  status: string;
  sentAt: Date | null;
  claimedAt: Date | null;
  attempts: number;
  errorCode: string | null;
  excludedReason: string | null;
  providerMessageId: string | null;
  updatedAt: Date;
}

function sqlText(q: unknown): string {
  const s = q as { sql?: string; strings?: string[] };
  return s.sql ?? (s.strings ?? []).join('?');
}
function sqlValues(q: unknown): unknown[] {
  return (q as { values?: unknown[] }).values ?? [];
}

function matches(
  row: Record<string, unknown>,
  where: Record<string, unknown>,
): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (k === 'OR')
      return (v as Record<string, unknown>[]).some((w) => matches(row, w));
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      const o = v as Record<string, unknown>;
      if ('in' in o) return (o.in as unknown[]).includes(row[k]);
      if ('not' in o) return row[k] !== o.not;
      if ('gte' in o)
        return row[k] instanceof Date && row[k] >= (o.gte as Date);
      if ('lt' in o) return row[k] instanceof Date && row[k] < (o.lt as Date);
    }
    return row[k] === v;
  });
}

function world(opts: {
  customers: Cust[];
  consents: Record<string, string>;
  dailyCap?: number;
  sentToday?: number;
  status?: string;
  /** Pricing v3 §3.14: the plan's campaign emails a month (-1 unlimited). */
  allowance?: number;
  /** Campaign emails sent earlier this month, before today's counter. */
  monthSentBefore?: number;
}) {
  const campaign: Record<string, unknown> = {
    id: CAMPAIGN,
    restaurantId: BIZ,
    status: opts.status ?? 'sending',
    subject: 'Diwali thali',
    body: 'Hello **friends**',
    replyTo: null,
    fromName: 'Cafe Uno',
    segmentId: null,
    audience: 'all',
    scheduledAt: null,
    pausedReason: null,
    resumeAt: null,
    sendStartedAt: INSIDE,
  };
  const recipients: Rcpt[] = opts.customers.map((c, i) => ({
    id: `r${i + 1}`,
    restaurantId: BIZ,
    campaignId: CAMPAIGN,
    customerId: c.id,
    channel: 'email',
    status: 'pending',
    sentAt: null,
    claimedAt: null,
    attempts: 0,
    errorCode: null,
    excludedReason: null,
    providerMessageId: null,
    updatedAt: new Date(),
  }));
  const counter = { sent: opts.sentToday ?? 0 };
  const monthSentBefore = opts.monthSentBefore ?? 0;
  // The business's live subscription row (a paid plan with the allowance).
  const subscriptionRow = {
    id: 'sub-1',
    restaurantId: BIZ,
    status: 'active',
    source: 'razorpay',
    trialEnd: null,
    compUntil: null,
    pastDueEndsAt: null,
    cancelAtPeriodEnd: false,
    currentPeriodStart: null,
    currentPeriodEnd: null,
    dodoSubscriptionId: null,
    razorpaySubscriptionId: 'rzp_sub',
    pendingPlan: null,
    plan: {
      id: 'plan-pro',
      slug: 'pro',
      displayName: 'Pro',
      maxTeamMembers: -1,
      maxOrdersPerMonth: -1,
      aiMessagesPerPeriod: 1000,
      aiTrialMessages: 0,
      maxDevices: -1,
      campaignEmailsPerPeriod: opts.allowance ?? -1,
    },
  };
  const settings = {
    campaigns: {
      dailyCap: opts.dailyCap ?? 2000,
      postalAddress: '12 MG Road, Bengaluru',
    },
  };
  const prisma: any = {
    restaurant: {
      findUnique: jest.fn(async () => ({
        name: 'Cafe Uno',
        timezone: 'Asia/Kolkata',
        settings,
        enabledFeatures: ['campaigns'],
        address: null,
        logo: null,
      })),
    },
    campaign: {
      findFirst: jest.fn(async ({ where }: any) =>
        matches(campaign, where) ? { ...campaign } : null,
      ),
      updateMany: jest.fn(async ({ where, data }: any) => {
        if (!matches(campaign, where)) return { count: 0 };
        Object.assign(campaign, data);
        return { count: 1 };
      }),
    },
    campaignRecipient: {
      findMany: jest.fn(async ({ where, take }: any) =>
        recipients
          .filter((r) => matches(r as any, where))
          .slice(0, take)
          .map((r) => ({ id: r.id, customerId: r.customerId })),
      ),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const hit = recipients.filter((r) => matches(r as any, where));
        for (const r of hit) {
          for (const [k, v] of Object.entries(data)) {
            if (v && typeof v === 'object' && 'increment' in (v as any))
              (r as any)[k] += (v as any).increment;
            else (r as any)[k] = v;
          }
          r.updatedAt = new Date();
        }
        return { count: hit.length };
      }),
      count: jest.fn(
        async ({ where }: any) =>
          recipients.filter((r) => matches(r as any, where)).length,
      ),
      groupBy: jest.fn(async ({ where }: any) => {
        const by = new Map<string, number>();
        for (const r of recipients.filter((x) => matches(x as any, where)))
          by.set(r.status, (by.get(r.status) ?? 0) + 1);
        return [...by].map(([status, n]) => ({ status, _count: { _all: n } }));
      }),
    },
    customer: {
      findFirst: jest.fn(async ({ where }: any) => {
        const c = opts.customers.find(
          (x) => x.id === where.id && where.restaurantId === BIZ,
        );
        return c ? { ...c } : null;
      }),
    },
    customerConsent: {
      findFirst: jest.fn(async ({ where }: any) =>
        opts.consents[where.customerId]
          ? { state: opts.consents[where.customerId] }
          : null,
      ),
    },
    subscription: { findMany: jest.fn(async () => [subscriptionRow]) },
    subscriptionPlan: {
      findUnique: jest.fn(async () => null),
      findFirst: jest.fn(async () => null),
    },
    businessFeatureGrant: { findMany: jest.fn(async () => []) },
    $executeRaw: jest.fn(async (q: unknown) => {
      if (sqlText(q).includes('GREATEST(0, sent - 1)'))
        counter.sent = Math.max(0, counter.sent - 1);
      return 1;
    }),
    $queryRaw: jest.fn(async (q: unknown) => {
      const text = sqlText(q);
      if (text.includes('SUM(sent)')) {
        // This month's campaign emails: earlier days + today's counter.
        return [{ sent: monthSentBefore + counter.sent }];
      }
      if (text.includes('INSERT INTO marketing_send_counters')) {
        const cap = sqlValues(q).at(-1) as number;
        if (counter.sent >= cap) return [];
        counter.sent += 1;
        return [{ sent: counter.sent }];
      }
      return [];
    }),
    // A throw inside the callback rolls back, as Postgres does.
    $transaction: jest.fn(async (cb: (tx: unknown) => unknown) => {
      const before = recipients.map((r) => ({ ...r }));
      const sent = counter.sent;
      try {
        return await cb(prisma);
      } catch (e) {
        before.forEach((r, i) => Object.assign(recipients[i], r));
        counter.sent = sent;
        throw e;
      }
    }),
  };
  const mail = {
    send: jest.fn(async () => ({ success: true, id: 'em_1', message: 'ok' })),
  };
  const queue = {
    add: jest.fn(async () => undefined),
    getJob: jest.fn(async () => null),
  };
  const segments = { rulesFor: jest.fn(), membersSql: jest.fn() };
  const service = new CampaignDispatchService(
    prisma,
    mail as never,
    segments as never,
    queue as never,
  );
  return {
    service,
    prisma,
    mail,
    queue,
    campaign,
    recipients,
    counter,
    consents: opts.consents,
  };
}

const cust = (id: string, email: string | null): Cust => ({
  id,
  status: 'active',
  email,
  erasedAt: null,
  mergedIntoId: null,
});

describe('CampaignDispatchService', () => {
  const savedKey = process.env.FIELD_ENCRYPTION_KEY;
  beforeAll(() => {
    process.env.FIELD_ENCRYPTION_KEY = TEST_ENC_KEY;
    process.env.UNSUBSCRIBE_TOKEN_KEY = 'test-unsubscribe-key-0123456789';
  });
  afterAll(() => {
    if (savedKey === undefined) delete process.env.FIELD_ENCRYPTION_KEY;
    else process.env.FIELD_ENCRYPTION_KEY = savedKey;
  });
  beforeEach(() => {
    jest
      .useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] })
      .setSystemTime(INSIDE);
  });
  afterEach(() => jest.useRealTimers());

  it('3 customers, 2 consented → exactly 2 emails, decrypted, with footer and one-click headers', async () => {
    const w = world({
      customers: [
        cust('c1', encryptField('asha@example.in')),
        cust('c2', encryptField('meera@example.in')),
        cust('c3', encryptField('ravi@example.in')),
      ],
      consents: { c1: 'granted', c2: 'granted' },
    });
    await expect(w.service.run(CAMPAIGN, BIZ)).resolves.toBe('finished');
    expect(w.mail.send).toHaveBeenCalledTimes(2);
    const calls = w.mail.send.mock.calls.map((c: any[]) => c[0]);
    expect(calls.map((c: any) => c.to).sort()).toEqual([
      'asha@example.in',
      'meera@example.in',
    ]);
    for (const c of calls) {
      expect(isCiphertextEnvelope(c.to)).toBe(false);
      expect(c.text).toContain('agreed to hear from Cafe Uno');
      expect(c.headers['List-Unsubscribe-Post']).toBe(
        'List-Unsubscribe=One-Click',
      );
      expect(c.idempotencyKey).toMatch(/^campaign-recipient-r\d$/);
      const token =
        /unsubscribe\/(v1\.[^>\s]+)/.exec(c.headers['List-Unsubscribe'])?.[1] ??
        '';
      expect(verifyUnsubscribeToken(token)).toMatchObject({
        restaurantId: BIZ,
        campaignId: CAMPAIGN,
        channel: 'email',
      });
    }
    expect(w.recipients.map((r) => r.status)).toEqual([
      'sent',
      'sent',
      'excluded',
    ]);
    expect(w.recipients[2].excludedReason).toBe('no_consent');
    expect(w.campaign.status).toBe('sent');
    expect(w.counter.sent).toBe(2);
  });

  it('an unsubscribe mid-send is honoured before the next recipient is claimed', async () => {
    const w = world({
      customers: [
        cust('c1', 'asha@example.in'),
        cust('c2', 'meera@example.in'),
      ],
      consents: { c1: 'granted', c2: 'granted' },
    });
    w.mail.send.mockImplementationOnce(async () => {
      w.consents.c2 = 'unsubscribed';
      return { success: true, id: 'em_1', message: 'ok' };
    });
    await w.service.run(CAMPAIGN, BIZ);
    expect(w.mail.send).toHaveBeenCalledTimes(1);
    expect(w.recipients[1]).toMatchObject({
      status: 'excluded',
      excludedReason: 'unsubscribed',
    });
  });

  it('a job that runs twice emails each recipient once (claimed before the provider call)', async () => {
    const w = world({
      customers: [
        cust('c1', 'asha@example.in'),
        cust('c2', 'meera@example.in'),
      ],
      consents: { c1: 'granted', c2: 'granted' },
    });
    await Promise.all([
      w.service.run(CAMPAIGN, BIZ),
      w.service.run(CAMPAIGN, BIZ),
    ]);
    await w.service.run(CAMPAIGN, BIZ);
    expect(w.mail.send).toHaveBeenCalledTimes(2);
    expect(
      w.recipients.every((r) => r.status === 'sent' && r.attempts === 1),
    ).toBe(true);
  });

  it('a recipient already claimed by another worker is skipped, not re-sent', async () => {
    const w = world({
      customers: [cust('c1', 'asha@example.in')],
      consents: { c1: 'granted' },
    });
    w.recipients[0].status = 'sending';
    const ctx = {
      restaurantId: BIZ,
      businessName: 'Cafe Uno',
      timezone: 'Asia/Kolkata',
      settings: {
        sendWindow: { start: '10:00', end: '21:00' },
        frequencyCap: { count: 2, days: 7 },
        dailyCap: 2000,
        fromName: null,
        replyTo: null,
        postalAddress: 'x',
      },
      campaignsOn: true,
      loyaltyOn: false,
      postalAddress: 'x',
      fromName: 'Cafe Uno',
      accent: null,
      logoUrl: null,
      palette: 'luna',
    };
    await expect(
      w.service.dispatchOne(
        w.campaign as never,
        { id: 'r1', customerId: 'c1' },
        ctx,
        -1,
      ),
    ).resolves.toBe('skipped');
    expect(w.mail.send).not.toHaveBeenCalled();
  });

  it('daily cap 2 with 3 eligible → 2 sent, campaign paused until the next window start', async () => {
    const w = world({
      customers: [
        cust('c1', 'a@x.in'),
        cust('c2', 'b@x.in'),
        cust('c3', 'c@x.in'),
      ],
      consents: { c1: 'granted', c2: 'granted', c3: 'granted' },
      dailyCap: 2,
    });
    await expect(w.service.run(CAMPAIGN, BIZ)).resolves.toBe(
      'paused_daily_cap',
    );
    expect(w.mail.send).toHaveBeenCalledTimes(2);
    expect(w.recipients.map((r) => r.status)).toEqual([
      'sent',
      'sent',
      'pending',
    ]);
    expect(w.campaign).toMatchObject({
      status: 'paused',
      pausedReason: 'CAMPAIGN_DAILY_CAP_REACHED',
    });
    // 10:00 IST tomorrow.
    expect((w.campaign.resumeAt as Date).toISOString()).toBe(
      '2026-10-13T04:30:00.000Z',
    );
    expect(w.queue.add).toHaveBeenCalledWith(
      'run-campaign',
      { campaignId: CAMPAIGN, businessId: BIZ },
      expect.objectContaining({ delay: expect.any(Number) }),
    );
  });

  describe('pricing v3 §3.14: the monthly campaign email allowance', () => {
    const three = () => ({
      customers: [
        cust('c1', 'a@x.in'),
        cust('c2', 'b@x.in'),
        cust('c3', 'c@x.in'),
      ],
      consents: { c1: 'granted', c2: 'granted', c3: 'granted' },
    });

    it('allowance 2 with 3 eligible → 2 sent, paused until next month, the third waits', async () => {
      const w = world({ ...three(), allowance: 2 });
      await expect(w.service.run(CAMPAIGN, BIZ)).resolves.toBe(
        'paused_allowance',
      );
      expect(w.mail.send).toHaveBeenCalledTimes(2);
      expect(w.recipients.map((r) => r.status)).toEqual([
        'sent',
        'sent',
        'pending',
      ]);
      expect(w.campaign).toMatchObject({
        status: 'paused',
        pausedReason: 'CAMPAIGN_ALLOWANCE_EXHAUSTED',
      });
      // 1 Nov 2026 10:00 IST: the next business-local month, in the window.
      expect((w.campaign.resumeAt as Date).toISOString()).toBe(
        '2026-11-01T04:30:00.000Z',
      );
      // The refused claim rolled back: today's counter holds the two sends.
      expect(w.counter.sent).toBe(2);
    });

    it('counts what earlier days of the month already sent', async () => {
      const w = world({ ...three(), allowance: 10, monthSentBefore: 10 });
      await expect(w.service.run(CAMPAIGN, BIZ)).resolves.toBe(
        'paused_allowance',
      );
      expect(w.mail.send).not.toHaveBeenCalled();
      expect(w.recipients.every((r) => r.status === 'pending')).toBe(true);
    });

    it('a plan without campaign emails (0) sends nothing', async () => {
      const w = world({ ...three(), allowance: 0 });
      await expect(w.service.run(CAMPAIGN, BIZ)).resolves.toBe(
        'paused_allowance',
      );
      expect(w.mail.send).not.toHaveBeenCalled();
    });

    it('unlimited (-1) never reads the month or takes the allowance lock', async () => {
      const w = world({ ...three(), allowance: -1 });
      await expect(w.service.run(CAMPAIGN, BIZ)).resolves.toBe('finished');
      expect(w.mail.send).toHaveBeenCalledTimes(3);
      const texts = w.prisma.$queryRaw.mock.calls.map((c: unknown[]) =>
        sqlText(c[0]),
      );
      expect(texts.some((t: string) => t.includes('SUM(sent)'))).toBe(false);
      const locks = w.prisma.$executeRaw.mock.calls
        .map((c: unknown[]) => JSON.stringify(sqlValues(c[0])))
        .filter((t: string) => t.includes('campaign-allowance'));
      expect(locks).toEqual([]);
    });

    it('the month is read and locked per business, before the daily counter', async () => {
      const w = world({ ...three(), allowance: 5 });
      await w.service.run(CAMPAIGN, BIZ);
      const sum = w.prisma.$queryRaw.mock.calls.find((c: unknown[]) =>
        sqlText(c[0]).includes('SUM(sent)'),
      );
      expect(sqlValues(sum[0])).toContain(BIZ);
      const lock = w.prisma.$executeRaw.mock.calls.find((c: unknown[]) =>
        JSON.stringify(sqlValues(c[0])).includes('campaign-allowance'),
      );
      expect(JSON.stringify(sqlValues(lock[0]))).toContain(
        `campaign-allowance:${BIZ}`,
      );
    });
  });

  it('the cap counts what was already sent today by other campaigns', async () => {
    const w = world({
      customers: [cust('c1', 'a@x.in')],
      consents: { c1: 'granted' },
      dailyCap: 5,
      sentToday: 5,
    });
    await expect(w.service.run(CAMPAIGN, BIZ)).resolves.toBe(
      'paused_daily_cap',
    );
    expect(w.mail.send).not.toHaveBeenCalled();
    expect(w.recipients[0].status).toBe('pending');
  });

  it('a mail quota pause defers the recipient (not sent, not counted) and pauses the campaign', async () => {
    const w = world({
      customers: [cust('c1', 'a@x.in'), cust('c2', 'b@x.in')],
      consents: { c1: 'granted', c2: 'granted' },
    });
    const until = new Date('2026-10-13T00:00:00Z');
    w.mail.send.mockRejectedValueOnce(new MailQuotaPausedError(until));
    await expect(w.service.run(CAMPAIGN, BIZ)).resolves.toBe('paused_quota');
    expect(w.recipients[0]).toMatchObject({
      status: 'deferred',
      errorCode: 'MAIL_QUOTA_PAUSED',
      sentAt: null,
    });
    expect(w.recipients[1].status).toBe('pending');
    expect(w.counter.sent).toBe(0);
    expect(w.campaign).toMatchObject({
      status: 'paused',
      pausedReason: 'MAIL_QUOTA_PAUSED',
    });
    // The quota resets at 00:00 UTC (05:30 IST), before the window: resume at 10:00 IST.
    expect((w.campaign.resumeAt as Date).toISOString()).toBe(
      '2026-10-13T04:30:00.000Z',
    );

    // When it resumes, the deferred recipient is sent (once).
    jest.setSystemTime(new Date('2026-10-13T04:31:00Z'));
    await expect(w.service.run(CAMPAIGN, BIZ)).resolves.toBe('finished');
    expect(w.recipients.map((r) => r.status)).toEqual(['sent', 'sent']);
    expect(w.mail.send).toHaveBeenCalledTimes(3);
  });

  it('any other provider error fails the recipient and the campaign closes partially_failed', async () => {
    const w = world({
      customers: [cust('c1', 'a@x.in'), cust('c2', 'b@x.in')],
      consents: { c1: 'granted', c2: 'granted' },
    });
    w.mail.send.mockRejectedValueOnce(new Error('bounced'));
    await expect(w.service.run(CAMPAIGN, BIZ)).resolves.toBe('finished');
    expect(w.recipients[0]).toMatchObject({
      status: 'failed',
      errorCode: 'PROVIDER_ERROR',
    });
    expect(w.campaign.status).toBe('partially_failed');
  });

  it('outside the window nothing is sent; the campaign pauses until the next window start', async () => {
    jest.setSystemTime(AFTER_WINDOW);
    const w = world({
      customers: [cust('c1', 'a@x.in')],
      consents: { c1: 'granted' },
    });
    await expect(w.service.run(CAMPAIGN, BIZ)).resolves.toBe('paused_window');
    expect(w.mail.send).not.toHaveBeenCalled();
    expect(w.campaign).toMatchObject({
      status: 'paused',
      pausedReason: 'CAMPAIGN_OUTSIDE_SEND_WINDOW',
    });
    expect((w.campaign.resumeAt as Date).toISOString()).toBe(
      '2026-10-13T04:30:00.000Z',
    );
  });

  it('a value that is still ciphertext after decrypt is never sent (PII_UNAVAILABLE)', async () => {
    const otherKeyCipher = (() => {
      process.env.FIELD_ENCRYPTION_KEY = 'f'.repeat(64);
      const c = encryptField('asha@example.in');
      process.env.FIELD_ENCRYPTION_KEY = TEST_ENC_KEY;
      return c;
    })();
    const w = world({
      customers: [cust('c1', otherKeyCipher)],
      consents: { c1: 'granted' },
    });
    await w.service.run(CAMPAIGN, BIZ);
    expect(w.mail.send).not.toHaveBeenCalled();
    expect(w.recipients[0]).toMatchObject({
      status: 'failed',
      errorCode: 'PII_UNAVAILABLE',
    });
    expect(w.counter.sent).toBe(0);
  });

  it('feature off → the campaign is paused (FEATURE_DISABLED) and nothing is sent', async () => {
    const w = world({
      customers: [cust('c1', 'a@x.in')],
      consents: { c1: 'granted' },
    });
    w.prisma.restaurant.findUnique.mockResolvedValueOnce({
      name: 'Cafe Uno',
      timezone: 'Asia/Kolkata',
      settings: {},
      enabledFeatures: [],
      address: null,
      logo: null,
    });
    await expect(w.service.run(CAMPAIGN, BIZ)).resolves.toBe('feature_off');
    expect(w.mail.send).not.toHaveBeenCalled();
    expect(w.campaign).toMatchObject({
      status: 'paused',
      pausedReason: 'FEATURE_DISABLED',
      resumeAt: null,
    });
  });

  it('a scheduled campaign that is not due yet does nothing; when due it starts once', async () => {
    const w = world({ customers: [], consents: {}, status: 'scheduled' });
    w.campaign.scheduledAt = new Date(INSIDE.getTime() + 3_600_000);
    await expect(w.service.run(CAMPAIGN, BIZ)).resolves.toBe('not_due');
    expect(w.campaign.status).toBe('scheduled');

    const build = jest.spyOn(w.service, 'buildRecipients').mockResolvedValue({
      counts: {
        total: 0,
        willReceive: 0,
        excluded: {
          noEmail: 0,
          unsubscribed: 0,
          noConsent: 0,
          frequencyCap: 0,
        },
      },
      segmentName: null,
    });
    jest.setSystemTime(w.campaign.scheduledAt as Date);
    await Promise.all([
      w.service.run(CAMPAIGN, BIZ),
      w.service.run(CAMPAIGN, BIZ),
    ]);
    expect(build).toHaveBeenCalledTimes(1);
    expect(w.campaign.status).toBe('sent');
  });
});
