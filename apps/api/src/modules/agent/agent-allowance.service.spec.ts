import { HttpException } from '@nestjs/common';
import {
  fakeAllowanceDb,
  flushAsync,
} from '../../../test/helpers/fake-allowance-db';
import {
  AgentAllowanceService,
  quotaAudienceOf,
} from './agent-allowance.service';

/**
 * BE-AI-05 / BE-AI-06 metering (money-adjacent: mandatory tests).
 *
 * Against an in-memory database that models Postgres row locks and rollback
 * (`test/helpers/fake-allowance-db.ts`), with every statement yielding to the
 * event loop so concurrent reservations really interleave.
 */

jest.mock('src/lib/billing/entitlement', () => ({
  resolveEntitlement: jest.fn(),
}));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { resolveEntitlement } = require('src/lib/billing/entitlement') as {
  resolveEntitlement: jest.Mock;
};

const RID = 'r-1';

function entitlement(
  over: Partial<{
    entitled: string;
    aiMessages: number;
    subscriptionId: string;
    trialEndsAt: Date | null;
    displayName: string;
  }> = {},
) {
  return {
    entitled: over.entitled ?? 'paid',
    subscriptionId: over.subscriptionId ?? 'sub-1',
    trialEndsAt: over.trialEndsAt ?? null,
    plan: { displayName: over.displayName ?? 'Pro' },
    limits: { aiMessages: over.aiMessages ?? 1000 },
  };
}

function setup(
  init: Parameters<typeof fakeAllowanceDb>[0] & { aiMessages?: number } = {},
) {
  const db = fakeAllowanceDb(init);
  const mail = {
    sendBillingNotice: jest.fn(() =>
      Promise.resolve({ success: true, suppressed: true }),
    ),
  };
  resolveEntitlement.mockResolvedValue(
    entitlement({ aiMessages: init.aiMessages ?? 1000 }),
  );
  const service = new AgentAllowanceService(db.prisma as never, mail as never);
  const reserve = (userId = 'u-1', sessionId = 's-1') =>
    service.reserve({ restaurantId: RID, userId, sessionId });
  return { db, mail, service, reserve };
}

/** Seed the current period as if `used` messages had already gone. */
async function seedUsed(t: ReturnType<typeof setup>, used: number) {
  // One real reservation creates the row with the right key; then set it.
  await t.reserve('seed', 's-seed');
  const row = t.db.periods[0];
  row.used = used;
  t.db.daily.splice(0, t.db.daily.length);
  t.db.ledger.splice(0, t.db.ledger.length);
  t.mail.sendBillingNotice.mockClear();
}

function codeOf(err: unknown): { code?: string; scope?: string } {
  const body = (err as HttpException).getResponse() as {
    code?: string;
    details?: { scope?: string };
  };
  return { code: body.code, scope: body.details?.scope };
}

describe('AgentAllowanceService', () => {
  const env = process.env.AGENT_DAILY_MESSAGE_LIMIT;
  beforeEach(() => {
    delete process.env.AGENT_DAILY_MESSAGE_LIMIT;
    jest.useRealTimers();
  });
  afterAll(() => {
    if (env === undefined) delete process.env.AGENT_DAILY_MESSAGE_LIMIT;
    else process.env.AGENT_DAILY_MESSAGE_LIMIT = env;
  });

  describe('reserve', () => {
    it('counts one message against the business and the person, with a ledger row', async () => {
      const t = setup();
      await t.reserve();
      expect(t.db.periods).toHaveLength(1);
      expect(t.db.periods[0]).toMatchObject({ used: 1, planLimit: 1000 });
      expect(t.db.daily).toEqual([
        expect.objectContaining({ userId: 'u-1', messages: 1 }),
      ]);
      expect(
        t.db.ledger.map((l) => `${l.kind}:${l.source}:${l.messages}`),
      ).toEqual(['grant:plan:1000', 'consume:turn:1']);
    });

    it('20 parallel sends at 999/1,000 accept exactly one', async () => {
      const t = setup({
        settings: { assistant: { dailyLimitPerPerson: null } },
      });
      await seedUsed(t, 999);

      const results = await Promise.allSettled(
        Array.from({ length: 20 }, (_, i) => t.reserve(`u-${i}`, `s-${i}`)),
      );

      const accepted = results.filter((r) => r.status === 'fulfilled');
      const refused = results.filter(
        (r): r is PromiseRejectedResult => r.status === 'rejected',
      );
      expect(accepted).toHaveLength(1);
      expect(refused).toHaveLength(19);
      for (const r of refused) {
        expect(codeOf(r.reason)).toEqual({
          code: 'QUOTA_EXCEEDED',
          scope: 'business',
        });
      }
      // No overshoot, and the refused turns left nothing behind.
      expect(t.db.periods[0].used).toBe(1000);
      expect(t.db.ledger.filter((l) => l.kind === 'consume')).toHaveLength(1);
      expect(t.db.daily.reduce((n, d) => n + d.messages, 0)).toBe(1);
    });

    it('100 parallel sends with 50 left accept exactly 50', async () => {
      const t = setup({
        settings: { assistant: { dailyLimitPerPerson: null } },
      });
      await seedUsed(t, 950);
      const results = await Promise.allSettled(
        Array.from({ length: 100 }, (_, i) =>
          t.reserve(`u-${i % 7}`, `s-${i}`),
        ),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(50);
      expect(t.db.periods[0].used).toBe(1000);
    });

    it('the per-person daily limit holds under parallel sends, and a refusal rolls the business back', async () => {
      const t = setup({ settings: { assistant: { dailyLimitPerPerson: 3 } } });
      const results = await Promise.allSettled(
        Array.from({ length: 10 }, (_, i) => t.reserve('u-1', `s-${i}`)),
      );
      const refused = results.filter(
        (r): r is PromiseRejectedResult => r.status === 'rejected',
      );
      expect(results.length - refused.length).toBe(3);
      for (const r of refused) {
        expect(codeOf(r.reason)).toEqual({
          code: 'QUOTA_EXCEEDED',
          scope: 'person',
        });
      }
      // The business counter only moved for the three accepted turns.
      expect(t.db.periods[0].used).toBe(3);
      expect(t.db.daily[0].messages).toBe(3);
      // Another person is unaffected.
      await expect(t.reserve('u-2')).resolves.toBeDefined();
    });

    it('the platform ceiling applies when tighter than the owner limit', async () => {
      process.env.AGENT_DAILY_MESSAGE_LIMIT = '2';
      const t = setup({
        settings: { assistant: { dailyLimitPerPerson: 100 } },
      });
      await t.reserve();
      await t.reserve();
      await expect(t.reserve()).rejects.toMatchObject({
        response: { code: 'QUOTA_EXCEEDED', details: { scope: 'person' } },
      });
    });

    it('defaults the person limit to 100 when the owner never set one', async () => {
      const t = setup();
      const q = await t.service.quota(RID, 'u-1', 'owner');
      expect(q.person?.limit).toBe(100);
    });

    it('a plan with no allowance refuses at once', async () => {
      const t = setup({ aiMessages: 0 });
      await expect(t.reserve()).rejects.toMatchObject({
        response: { code: 'QUOTA_EXCEEDED', details: { scope: 'business' } },
      });
      expect(t.db.ledger.filter((l) => l.kind === 'consume')).toHaveLength(0);
    });

    it('an unlimited plan never refuses and still counts', async () => {
      const t = setup({
        aiMessages: -1,
        settings: { assistant: { dailyLimitPerPerson: null } },
      });
      await seedUsed(t, 50_000);
      await expect(t.reserve()).resolves.toBeDefined();
      expect(t.db.periods[0].used).toBe(50_001);
      const q = await t.service.quota(RID, 'u-1', 'owner');
      expect(q.business).toMatchObject({
        state: 'ok',
        limit: null,
        percent: null,
      });
    });

    it('an upgrade mid-period applies at once and is in the ledger', async () => {
      const t = setup();
      await seedUsed(t, 1000);
      await expect(t.reserve()).rejects.toBeInstanceOf(HttpException);

      resolveEntitlement.mockResolvedValue(entitlement({ aiMessages: 5000 }));
      await expect(t.reserve()).resolves.toBeDefined();
      expect(t.db.periods[0]).toMatchObject({ planLimit: 5000, used: 1001 });
      expect(t.db.ledger).toContainEqual(
        expect.objectContaining({
          kind: 'grant',
          source: 'plan',
          messages: 4000,
        }),
      );
    });

    it('a grant (comp or pack) raises the allowance', async () => {
      const t = setup();
      await seedUsed(t, 1000);
      await t.service.grant({
        restaurantId: RID,
        source: 'comp',
        messages: 200,
        createdById: 'admin-1',
      });
      await expect(t.reserve()).resolves.toBeDefined();
      expect(t.db.periods[0]).toMatchObject({ bonus: 200, used: 1001 });
      expect(t.db.ledger).toContainEqual(
        expect.objectContaining({
          kind: 'grant',
          source: 'comp',
          messages: 200,
        }),
      );
    });

    it('a grant on a period nobody used yet still records the plan grant', async () => {
      const t = setup();
      await t.service.grant({
        restaurantId: RID,
        source: 'comp',
        messages: 50,
      });
      expect(
        t.db.ledger.map((l) => `${l.kind}:${l.source}:${l.messages}`),
      ).toEqual(['grant:plan:1000', 'grant:comp:50']);
      expect(t.db.periods[0]).toMatchObject({ planLimit: 1000, bonus: 50 });
    });

    it('a grant re-arms the 80 % and 100 % notices', async () => {
      const t = setup();
      await seedUsed(t, 1000);
      t.db.periods[0].warned80At = new Date();
      t.db.periods[0].warned100At = new Date();
      await t.service.grant({
        restaurantId: RID,
        source: 'comp',
        messages: 10,
      });
      expect(t.db.periods[0]).toMatchObject({
        warned80At: null,
        warned100At: null,
      });
    });

    it('refuses a grant that is not a positive whole number', async () => {
      const t = setup();
      await expect(
        t.service.grant({ restaurantId: RID, source: 'comp', messages: 0 }),
      ).rejects.toBeInstanceOf(HttpException);
    });

    it('a new month starts a fresh allowance at the business-local boundary', async () => {
      jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
      // 31 Oct 23:59 IST.
      jest.setSystemTime(new Date('2026-10-31T18:29:00.000Z'));
      const t = setup();
      await t.reserve();
      // 1 Nov 00:01 IST.
      jest.setSystemTime(new Date('2026-10-31T18:31:00.000Z'));
      await t.reserve();
      jest.useRealTimers();
      expect(t.db.periods.map((p) => [p.periodKey, p.used])).toEqual([
        ['2026-10', 1],
        ['2026-11', 1],
      ]);
    });

    it('a trial is one period for the whole trial, with the trial allowance', async () => {
      const t = setup();
      resolveEntitlement.mockResolvedValue(
        entitlement({
          entitled: 'trial',
          aiMessages: 150,
          subscriptionId: 'sub-trial',
          trialEndsAt: new Date(Date.now() + 10 * 86_400_000),
        }),
      );
      await t.reserve();
      expect(t.db.periods[0]).toMatchObject({
        periodKey: 'trial:sub-trial',
        planLimit: 150,
      });
      const q = await t.service.quota(RID, 'u-1', 'staff');
      expect(q.business.trial).toBe(true);
    });
  });

  describe('release', () => {
    it('gives the message back to both counters and records it', async () => {
      const t = setup();
      const r = await t.reserve();
      await t.service.release(r);
      expect(t.db.periods[0].used).toBe(0);
      expect(t.db.daily[0].messages).toBe(0);
      expect(t.db.ledger.at(-1)).toMatchObject({
        kind: 'release',
        messages: 1,
      });
    });

    it('a second release of the same turn is a no-op', async () => {
      const t = setup();
      await t.reserve('u-1', 's-a');
      const r = await t.reserve('u-1', 's-b');
      await t.service.release(r);
      await t.service.release(r);
      expect(t.db.periods[0].used).toBe(1);
      expect(t.db.ledger.filter((l) => l.kind === 'release')).toHaveLength(1);
    });

    it('never throws', async () => {
      const t = setup();
      const r = await t.reserve();
      t.db.prisma.$transaction = () => Promise.reject(new Error('db down'));
      await expect(t.service.release(r)).resolves.toBeUndefined();
    });
  });

  describe('owner emails at 80 % and 100 %', () => {
    it('sends the 80 % notice once, even when two turns cross together', async () => {
      const t = setup({
        settings: { assistant: { dailyLimitPerPerson: null } },
      });
      await seedUsed(t, 798);
      await Promise.all([t.reserve('a'), t.reserve('b'), t.reserve('c')]);
      await flushAsync();
      expect(t.mail.sendBillingNotice).toHaveBeenCalledTimes(1);
      const [, notice] = t.mail.sendBillingNotice.mock.calls[0] as unknown as [
        string,
        { subject: string; paragraphs: string[] },
      ];
      expect(notice.subject).toContain('80%');
      // Messages, never money (D12).
      expect(JSON.stringify(notice)).not.toMatch(/₹|INR|Rs\.?/);
    });

    it('sends the 100 % notice once at the last message', async () => {
      const t = setup({
        settings: { assistant: { dailyLimitPerPerson: null } },
      });
      await seedUsed(t, 999);
      t.db.periods[0].warned80At = new Date();
      await t.reserve();
      await expect(t.reserve()).rejects.toBeInstanceOf(HttpException);
      await flushAsync();
      expect(t.mail.sendBillingNotice).toHaveBeenCalledTimes(1);
      const [email, notice, key] = t.mail.sendBillingNotice.mock
        .calls[0] as unknown as [string, { subject: string }, string];
      expect(email).toBe('owner@spice.in');
      expect(notice.subject).toContain('used up');
      expect(key).toContain(':100:');
      // The idempotency key names the owner by id, never by address.
      expect(key).not.toContain('@');
    });

    it('sends nothing below 80 %', async () => {
      const t = setup();
      await t.reserve();
      await flushAsync();
      expect(t.mail.sendBillingNotice).not.toHaveBeenCalled();
    });
  });

  describe('quota (what each role may see, D6)', () => {
    it('owners get the numbers, managers a percentage, staff only the state', async () => {
      const t = setup({
        settings: { assistant: { dailyLimitPerPerson: null } },
      });
      await seedUsed(t, 850);

      const owner = await t.service.quota(RID, 'u-1', 'owner');
      expect(owner.business).toMatchObject({
        state: 'warning',
        used: 850,
        limit: 1000,
        bonus: 0,
        percent: 85,
        warnAt: 0.8,
      });

      const manager = await t.service.quota(RID, 'u-1', 'manager');
      expect(manager.business).toMatchObject({ state: 'warning', percent: 85 });
      expect(manager.business).not.toHaveProperty('used');
      expect(manager.business).not.toHaveProperty('limit');

      const staff = await t.service.quota(RID, 'u-1', 'staff');
      expect(staff.business.state).toBe('warning');
      expect(staff.business).not.toHaveProperty('percent');
      expect(staff.business).not.toHaveProperty('used');
      expect(typeof staff.business.periodEnd).toBe('string');
    });

    it('reports the person limit with its reset at local midnight', async () => {
      jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
      jest.setSystemTime(new Date('2026-10-11T06:00:00.000Z'));
      const t = setup({ settings: { assistant: { dailyLimitPerPerson: 5 } } });
      await t.reserve();
      const q = await t.service.quota(RID, 'u-1', 'staff');
      jest.useRealTimers();
      expect(q.person).toEqual({
        used: 1,
        limit: 5,
        resetsAt: '2026-10-11T18:30:00.000Z',
      });
    });

    it('marks exhaustion at 100 %', async () => {
      const t = setup();
      await seedUsed(t, 1000);
      const q = await t.service.quota(RID, 'u-1', 'manager');
      expect(q.business).toMatchObject({ state: 'exhausted', percent: 100 });
    });
  });

  it('quotaAudienceOf maps roles to what they may see', () => {
    expect(quotaAudienceOf('restaurant_owner', true)).toBe('owner');
    expect(quotaAudienceOf('manager', false)).toBe('manager');
    expect(quotaAudienceOf('staff', false)).toBe('staff');
  });
});
