/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await, @typescript-eslint/no-unused-vars -- hand-built prisma mocks are untyped */
jest.mock('src/modules/prisma', () => ({ PrismaService: class {} }));
jest.mock('./receivables.service', () => ({ ReceivablesService: class {} }));
jest.mock('./dues-reminder.service', () => ({ DuesReminderService: class {} }));

import { Prisma } from '@prisma/client';
import { DistributedLock, setCronLockForTests } from 'src/lib/locks';
import { DuesReminderScheduler } from './dues-reminder.scheduler';

/**
 * RX-69 scheduled dues reminders. Contracts:
 * - nothing unless the business turned the schedule on and is active;
 * - never inside the quiet hours on the BUSINESS clock (not the server's);
 * - only customers whose oldest due is at least `overdueDays` late, not
 *   reminded in the last 7 days and without a scheduled row this ISO week;
 * - at most 50 per business per tick; `tick` runs under `@CronLock`.
 */

const B = 'biz-A';
const TODAY = '2026-11-05';
const DAY = 86_400_000;
const D = (v: string) => new Prisma.Decimal(v);
/** 22:30 in Asia/Kolkata (UTC+5:30). */
const IST_2230 = new Date('2026-11-05T17:00:00.000Z');
/** 11:30 in Asia/Kolkata. */
const IST_1130 = new Date('2026-11-05T06:00:00.000Z');

const settingsRow = (o: Record<string, unknown> = {}) => ({
  businessId: B,
  enabled: true,
  overdueDays: 7,
  quietStart: '21:00',
  quietEnd: '09:00',
  channels: ['email'],
  linkDays: 14,
  version: 1,
  ...o,
});

/** A customer whose (only) unpaid bill fell due `late` days before TODAY. */
const lateBy = (late: number) => {
  const due = new Date(Date.parse(`${TODAY}T00:00:00Z`) - late * DAY)
    .toISOString()
    .slice(0, 10);
  return late > 0
    ? { balance: D('1000'), overdue: D('1000'), oldestDue: due }
    : { balance: D('1000'), overdue: D('0'), oldestDue: due };
};

interface Opts {
  business?: Record<string, unknown> | null;
  summaries?: Record<string, any>;
  last?: Record<string, Date>;
  thisWeek?: string[];
  settingsRows?: any[];
}

function setup(o: Opts = {}) {
  const prisma = {
    business: {
      findUnique: jest.fn(async (..._a: any[]) =>
        o.business === null
          ? null
          : { status: 'active', timezone: 'Asia/Kolkata', ...o.business },
      ),
    },
    receivableReminder: {
      groupBy: jest.fn(async (..._a: any[]) =>
        Object.entries(o.last ?? {}).map(([customerId, createdAt]) => ({
          customerId,
          _max: { createdAt },
        })),
      ),
      findMany: jest.fn(async (..._a: any[]) =>
        (o.thisWeek ?? []).map((customerId) => ({ customerId })),
      ),
    },
    receivableReminderSettings: {
      findMany: jest.fn(
        async (..._a: any[]) => o.settingsRows ?? [settingsRow()],
      ),
    },
  };
  const receivables = {
    summariesOf: jest.fn(async (..._a: any[]) => ({
      summaries: new Map(Object.entries(o.summaries ?? { 'c-1': lateBy(10) })),
      currency: 'INR',
      timeZone: 'Asia/Kolkata',
      today: TODAY,
    })),
  };
  const reminders = {
    remindOne: jest.fn(async (_run: any, t: any) => ({
      customerId: t.customerId,
      status: 'sent',
      channels: ['email'],
      skip: null,
    })),
  };
  const scheduler = new DuesReminderScheduler(
    prisma as any,
    receivables as any,
    reminders as any,
  );
  return { scheduler, prisma, receivables, reminders };
}

const remindedIds = (s: ReturnType<typeof setup>) =>
  s.reminders.remindOne.mock.calls.map((c: any[]) => c[1].customerId);

describe('DuesReminderScheduler.runOne: gates', () => {
  it('schedule off → nothing read, nothing sent', async () => {
    const s = setup();
    const r = await s.scheduler.runOne(
      B,
      settingsRow({ enabled: false }),
      IST_1130,
    );
    expect(r).toEqual({ looked: false, sent: 0, skipped: 0 });
    expect(s.prisma.business.findUnique).not.toHaveBeenCalled();
    expect(s.reminders.remindOne).not.toHaveBeenCalled();
  });

  it.each([['suspended'], ['deleted'], ['closing']])(
    'business %s → nothing',
    async (status) => {
      const s = setup({ business: { status } });
      expect(
        (await s.scheduler.runOne(B, settingsRow(), IST_1130)).looked,
      ).toBe(false);
      expect(s.receivables.summariesOf).not.toHaveBeenCalled();
      expect(s.reminders.remindOne).not.toHaveBeenCalled();
    },
  );

  it('missing business → nothing', async () => {
    const s = setup({ business: null });
    expect((await s.scheduler.runOne(B, settingsRow(), IST_1130)).looked).toBe(
      false,
    );
    expect(s.reminders.remindOne).not.toHaveBeenCalled();
  });

  it('22:30 Asia/Kolkata inside 21:00–09:00 → nothing; 11:30 → reminds', async () => {
    const quiet = setup();
    expect(
      (await quiet.scheduler.runOne(B, settingsRow(), IST_2230)).looked,
    ).toBe(false);
    expect(quiet.receivables.summariesOf).not.toHaveBeenCalled();
    expect(quiet.reminders.remindOne).not.toHaveBeenCalled();

    const open = setup();
    expect(await open.scheduler.runOne(B, settingsRow(), IST_1130)).toEqual({
      looked: true,
      sent: 1,
      skipped: 0,
    });
    expect(remindedIds(open)).toEqual(['c-1']);
  });

  it('quiet hours follow the business clock, not UTC or the server', async () => {
    // 17:00 UTC is 17:00 in London: outside 21:00–09:00 there.
    const london = setup({ business: { timezone: 'Europe/London' } });
    expect(
      (await london.scheduler.runOne(B, settingsRow(), IST_2230)).looked,
    ).toBe(true);
    // 06:00 UTC is 01:00 in New York: quiet there, though 11:30 in India.
    const ny = setup({ business: { timezone: 'America/New_York' } });
    expect((await ny.scheduler.runOne(B, settingsRow(), IST_1130)).looked).toBe(
      false,
    );
    // An invalid zone falls back to Asia/Kolkata.
    const bad = setup({ business: { timezone: 'Mars/Olympus' } });
    expect(
      (await bad.scheduler.runOne(B, settingsRow(), IST_2230)).looked,
    ).toBe(false);
  });
});

describe('DuesReminderScheduler.runOne: who is reminded', () => {
  it('only customers whose oldest due is >= overdueDays late', async () => {
    const s = setup({
      summaries: {
        exact: lateBy(7),
        short: lateBy(6),
        long: lateBy(40),
        notDue: lateBy(0),
      },
    });
    await s.scheduler.runOne(B, settingsRow({ overdueDays: 7 }), IST_1130);
    expect(remindedIds(s).sort()).toEqual(['exact', 'long']);
    // Reads every customer of this business only.
    expect(s.receivables.summariesOf).toHaveBeenCalledWith(B, null);
  });

  it('nobody late → no reminder reads at all', async () => {
    const s = setup({ summaries: { a: lateBy(1) } });
    expect(await s.scheduler.runOne(B, settingsRow(), IST_1130)).toEqual({
      looked: true,
      sent: 0,
      skipped: 0,
    });
    expect(s.prisma.receivableReminder.groupBy).not.toHaveBeenCalled();
  });

  it('skips a customer reminded in the last 7 days (by hand counts) or with a scheduled row this week', async () => {
    const s = setup({
      summaries: {
        fresh: lateBy(10),
        recent: lateBy(10),
        weekly: lateBy(10),
        old: lateBy(10),
      },
      last: {
        recent: new Date(IST_1130.getTime() - 6 * DAY),
        old: new Date(IST_1130.getTime() - 8 * DAY),
      },
      thisWeek: ['weekly'],
    });
    await s.scheduler.runOne(B, settingsRow(), IST_1130);
    expect(remindedIds(s).sort()).toEqual(['fresh', 'old']);
    const where = s.prisma.receivableReminder.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({
      businessId: B,
      trigger: 'scheduled',
      weekKey: '2026-W45',
    });
    expect(
      s.prisma.receivableReminder.groupBy.mock.calls[0][0].where.businessId,
    ).toBe(B);
  });

  it('at most 50 per business per tick, with the scheduled run shape', async () => {
    const many = Object.fromEntries(
      Array.from({ length: 75 }, (_, i) => [
        `c-${String(i).padStart(2, '0')}`,
        lateBy(9),
      ]),
    );
    const s = setup({ summaries: many });
    const r = await s.scheduler.runOne(B, settingsRow(), IST_1130);
    expect(s.reminders.remindOne).toHaveBeenCalledTimes(50);
    expect(r).toEqual({ looked: true, sent: 50, skipped: 0 });
    const run = s.reminders.remindOne.mock.calls[0][0];
    expect(run).toMatchObject({
      businessId: B,
      currency: 'INR',
      trigger: 'scheduled',
      actor: null,
      weekKey: '2026-W45',
      now: IST_1130,
    });
  });

  it('counts a skipped reminder as skipped', async () => {
    const s = setup({ summaries: { a: lateBy(10), b: lateBy(10) } });
    s.reminders.remindOne.mockImplementationOnce(async (_r: any, t: any) => ({
      customerId: t.customerId,
      status: 'skipped',
      channels: [],
      skip: 'no_contact',
    }));
    expect(await s.scheduler.runOne(B, settingsRow(), IST_1130)).toEqual({
      looked: true,
      sent: 1,
      skipped: 1,
    });
  });
});

describe('DuesReminderScheduler.tick (@CronLock)', () => {
  afterEach(() => setCronLockForTests(null));

  it('runs every enabled business under the lock; one failing business does not stop the rest', async () => {
    setCronLockForTests(new DistributedLock(null));
    const s = setup({
      settingsRows: [
        settingsRow({ businessId: 'b-1' }),
        settingsRow({ businessId: 'b-2' }),
      ],
    });
    s.prisma.business.findUnique.mockImplementationOnce(async () => {
      throw new Error('boom');
    });
    const r = await s.scheduler.tick(IST_1130);
    expect(r).toEqual({ businesses: 1, sent: 1, skipped: 0 });
    expect(
      s.prisma.receivableReminderSettings.findMany.mock.calls[0][0],
    ).toMatchObject({
      where: { enabled: true },
      take: 200,
    });
  });

  it('another instance holding the lock → tick is a no-op', async () => {
    const redis = {
      set: jest.fn(async () => null), // NX fails: someone else holds it
      eval: jest.fn(async () => 0),
      get: jest.fn(async () => 'other'),
      del: jest.fn(async () => 0),
      pexpire: jest.fn(async () => 0),
    };
    setCronLockForTests(new DistributedLock(redis));
    const s = setup();
    await expect(s.scheduler.tick(IST_1130)).resolves.toBeUndefined();
    expect(s.prisma.receivableReminderSettings.findMany).not.toHaveBeenCalled();
    expect(s.reminders.remindOne).not.toHaveBeenCalled();
  });
});

describe('DuesReminderScheduler.tick: every enabled business, page by page', () => {
  afterEach(() => setCronLockForTests(null));

  it('reaches the 201st business in the same tick (cursor on business id)', async () => {
    setCronLockForTests(new DistributedLock(null));
    const page1 = Array.from({ length: 200 }, (_, i) => ({
      businessId: `b-${String(i).padStart(3, '0')}`,
      enabled: true,
    }));
    const findMany = jest
      .fn()
      .mockResolvedValueOnce(page1)
      .mockResolvedValueOnce([{ businessId: 'b-200', enabled: true }]);
    const prisma = { receivableReminderSettings: { findMany } };
    const scheduler = new DuesReminderScheduler(
      prisma as never,
      {} as never,
      {} as never,
    );
    const seen: string[] = [];
    jest.spyOn(scheduler, 'runOne').mockImplementation((id: string) => {
      seen.push(id);
      return Promise.resolve({ looked: true, sent: 0, skipped: 0 });
    });
    const r = await scheduler.tick(new Date());
    expect(seen).toHaveLength(201);
    expect(seen[200]).toBe('b-200');
    expect(findMany.mock.calls[1][0].where).toEqual({
      enabled: true,
      businessId: { gt: 'b-199' },
    });
    expect(r?.businesses).toBe(201);
  });
});
