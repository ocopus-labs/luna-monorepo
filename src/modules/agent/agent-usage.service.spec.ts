import { Test } from '@nestjs/testing';
import { HttpException, HttpStatus } from '@nestjs/common';
import { AgentUsageService } from './agent-usage.service';
import { PrismaService } from '../prisma/prisma.service';

const makePrismaMock = () => ({
  agentUsageDaily: {
    findUnique: jest.fn(),
    findMany: jest.fn(),
    upsert: jest.fn(),
  },
  restaurant: {
    findUnique: jest.fn(),
  },
});

function callArg<T>(fn: jest.Mock, call = 0, arg = 0): T {
  const args = fn.mock.calls[call] as unknown[];
  return args[arg] as T;
}

interface UpsertArgs {
  where: { restaurantId_userId_date: { date: Date } };
  create: Record<string, unknown>;
  update: Record<string, unknown>;
}

const BUSINESS = 'biz-1';
const USER = 'user-1';

describe('AgentUsageService', () => {
  let prisma: ReturnType<typeof makePrismaMock>;
  let service: AgentUsageService;
  const originalLimit = process.env.AGENT_DAILY_MESSAGE_LIMIT;

  beforeEach(async () => {
    prisma = makePrismaMock();
    prisma.restaurant.findUnique.mockResolvedValue({
      timezone: 'Asia/Kolkata',
    });

    const moduleRef = await Test.createTestingModule({
      providers: [
        AgentUsageService,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();

    service = moduleRef.get(AgentUsageService);
    delete process.env.AGENT_DAILY_MESSAGE_LIMIT;
  });

  afterEach(() => {
    if (originalLimit === undefined)
      delete process.env.AGENT_DAILY_MESSAGE_LIMIT;
    else process.env.AGENT_DAILY_MESSAGE_LIMIT = originalLimit;
    jest.restoreAllMocks();
  });

  describe('limit', () => {
    it('is unlimited when unset', () => {
      expect(service.limit()).toBeNull();
    });

    it('reads a positive integer', () => {
      process.env.AGENT_DAILY_MESSAGE_LIMIT = '250';
      expect(service.limit()).toBe(250);
    });

    // A typo'd env var must not silently become a cap of NaN or 0, either of
    // which would lock every operator out of the assistant.
    it('treats a malformed value as unlimited', () => {
      for (const raw of ['0', '-5', 'abc', ' ']) {
        process.env.AGENT_DAILY_MESSAGE_LIMIT = raw;
        expect(service.limit()).toBeNull();
      }
    });
  });

  describe('assertWithinQuota', () => {
    it('does not touch the database when quotas are off', async () => {
      await service.assertWithinQuota(BUSINESS, USER);
      expect(prisma.agentUsageDaily.findUnique).not.toHaveBeenCalled();
    });

    it('allows a turn below the cap', async () => {
      process.env.AGENT_DAILY_MESSAGE_LIMIT = '10';
      prisma.agentUsageDaily.findUnique.mockResolvedValue({ messages: 9 });
      await expect(
        service.assertWithinQuota(BUSINESS, USER),
      ).resolves.toBeUndefined();
    });

    it('allows the first turn of the day, with no row yet', async () => {
      process.env.AGENT_DAILY_MESSAGE_LIMIT = '10';
      prisma.agentUsageDaily.findUnique.mockResolvedValue(null);
      await expect(
        service.assertWithinQuota(BUSINESS, USER),
      ).resolves.toBeUndefined();
    });

    it('refuses at the cap with 429 QUOTA_EXCEEDED', async () => {
      process.env.AGENT_DAILY_MESSAGE_LIMIT = '10';
      prisma.agentUsageDaily.findUnique.mockResolvedValue({ messages: 10 });

      await expect(service.assertWithinQuota(BUSINESS, USER)).rejects.toThrow(
        HttpException,
      );

      try {
        await service.assertWithinQuota(BUSINESS, USER);
      } catch (err) {
        const e = err as HttpException;
        expect(e.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
        expect(e.getResponse()).toMatchObject({ code: 'QUOTA_EXCEEDED' });
      }
    });

    it('scopes the lookup to this business and user', async () => {
      process.env.AGENT_DAILY_MESSAGE_LIMIT = '10';
      prisma.agentUsageDaily.findUnique.mockResolvedValue({ messages: 0 });
      await service.assertWithinQuota(BUSINESS, USER);

      const args = callArg<UpsertArgs>(prisma.agentUsageDaily.findUnique);
      expect(args.where.restaurantId_userId_date).toMatchObject({
        restaurantId: BUSINESS,
        userId: USER,
      });
    });
  });

  describe('summary', () => {
    it('is absent when quotas are off, so /status omits the field', async () => {
      await expect(service.summary(BUSINESS, USER)).resolves.toBeUndefined();
    });

    it('reports usage against the cap', async () => {
      process.env.AGENT_DAILY_MESSAGE_LIMIT = '40';
      prisma.agentUsageDaily.findUnique.mockResolvedValue({ messages: 7 });
      await expect(service.summary(BUSINESS, USER)).resolves.toEqual({
        messagesUsed: 7,
        messagesLimit: 40,
      });
    });

    it('reports zero before the first turn of the day', async () => {
      process.env.AGENT_DAILY_MESSAGE_LIMIT = '40';
      prisma.agentUsageDaily.findUnique.mockResolvedValue(null);
      await expect(service.summary(BUSINESS, USER)).resolves.toEqual({
        messagesUsed: 0,
        messagesLimit: 40,
      });
    });
  });

  describe('record', () => {
    it('increments the day rather than overwriting it', async () => {
      await service.record({
        restaurantId: BUSINESS,
        userId: USER,
        promptTokens: 120,
        completionTokens: 45,
      });

      const args = callArg<UpsertArgs>(prisma.agentUsageDaily.upsert);
      expect(args.create).toMatchObject({
        messages: 1,
        promptTokens: 120,
        completionTokens: 45,
      });
      expect(args.update).toEqual({
        messages: { increment: 1 },
        promptTokens: { increment: 120 },
        completionTokens: { increment: 45 },
      });
    });

    /**
     * The `@db.Date` key must be the business's calendar day. Prisma truncates
     * in UTC, so filing a server-local midnight puts a 00:30 IST message on
     * yesterday — and because the row is uniquely keyed, the wrong row is
     * updated idempotently and nothing ever errors.
     */
    it('keys the row on the business timezone, not UTC', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-07-28T20:00:00.000Z'));
      try {
        await service.record({
          restaurantId: BUSINESS,
          userId: USER,
          promptTokens: 1,
          completionTokens: 1,
        });
      } finally {
        jest.useRealTimers();
      }

      // 20:00 UTC is 01:30 on the 29th in Asia/Kolkata.
      const args = callArg<UpsertArgs>(prisma.agentUsageDaily.upsert);
      expect(args.where.restaurantId_userId_date.date.toISOString()).toBe(
        '2026-07-29T00:00:00.000Z',
      );
    });

    it('falls back to UTC for a business with no timezone set', async () => {
      prisma.restaurant.findUnique.mockResolvedValue(null);
      jest.useFakeTimers().setSystemTime(new Date('2026-07-28T20:00:00.000Z'));
      try {
        await service.record({
          restaurantId: BUSINESS,
          userId: USER,
          promptTokens: 1,
          completionTokens: 1,
        });
      } finally {
        jest.useRealTimers();
      }

      const args = callArg<UpsertArgs>(prisma.agentUsageDaily.upsert);
      expect(args.where.restaurantId_userId_date.date.toISOString()).toBe(
        '2026-07-28T00:00:00.000Z',
      );
    });

    // Runs from the stream's onFinish, after the operator already has their
    // answer. A failed accounting write has nowhere to surface and must not
    // become an unhandled rejection.
    it('swallows a write failure', async () => {
      prisma.agentUsageDaily.upsert.mockRejectedValue(new Error('db down'));
      await expect(
        service.record({
          restaurantId: BUSINESS,
          userId: USER,
          promptTokens: 0,
          completionTokens: 0,
        }),
      ).resolves.toBeUndefined();
    });
  });

  // ==================== GET /usage ====================

  describe('range', () => {
    const TZ = 'Asia/Kolkata';

    /** A stored rollup row. `date` is UTC midnight of a business-local day. */
    function row(date: string, overrides: Record<string, unknown> = {}) {
      return {
        date: new Date(`${date}T00:00:00.000Z`),
        messages: 3,
        promptTokens: 100,
        completionTokens: 50,
        costMinor: 0,
        currency: 'INR',
        ...overrides,
      };
    }

    interface FindManyArgs {
      where: {
        restaurantId: string;
        userId?: string;
        date: { gte: Date; lte: Date };
      };
      orderBy: unknown;
    }

    beforeEach(() => {
      jest.useFakeTimers().setSystemTime(new Date('2026-07-28T09:00:00.000Z'));
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('defaults to the last 30 business-local days', async () => {
      prisma.agentUsageDaily.findMany.mockResolvedValue([]);

      const result = await service.range(BUSINESS, USER, {}, TZ);

      // 09:00 UTC is 14:30 in Kolkata, so "today" is the 28th there too.
      expect(result.to).toBe('2026-07-28');
      expect(result.from).toBe('2026-06-29');
    });

    it('scopes to the caller unless the business scope is asked for', async () => {
      prisma.agentUsageDaily.findMany.mockResolvedValue([]);

      await service.range(BUSINESS, USER, {}, TZ);
      expect(
        callArg<FindManyArgs>(prisma.agentUsageDaily.findMany).where.userId,
      ).toBe(USER);

      prisma.agentUsageDaily.findMany.mockClear();
      await service.range(BUSINESS, USER, { scope: 'business' }, TZ);
      const where = callArg<FindManyArgs>(
        prisma.agentUsageDaily.findMany,
      ).where;
      // The controller has already refused the roles that may not see this;
      // dropping the predicate here keeps the decision and the query together.
      expect(where.userId).toBeUndefined();
      expect(where.restaurantId).toBe(BUSINESS);
    });

    it('bounds the query with UTC-midnight date keys, not instants', async () => {
      prisma.agentUsageDaily.findMany.mockResolvedValue([]);

      await service.range(
        BUSINESS,
        USER,
        { from: '2026-07-01', to: '2026-07-07' },
        TZ,
      );

      // The column is a DATE, and Prisma truncates in UTC. An instant carrying
      // the outlet's offset would shift the window by a day at each end.
      const { date } = callArg<FindManyArgs>(
        prisma.agentUsageDaily.findMany,
      ).where;
      expect(date.gte.toISOString()).toBe('2026-07-01T00:00:00.000Z');
      expect(date.lte.toISOString()).toBe('2026-07-07T00:00:00.000Z');
    });

    it('accepts a full timestamp and reads only its calendar day', async () => {
      prisma.agentUsageDaily.findMany.mockResolvedValue([]);

      const result = await service.range(
        BUSINESS,
        USER,
        { from: '2026-07-01T18:30:00.000Z', to: '2026-07-07T05:00:00.000Z' },
        TZ,
      );

      // Keeping the time would compare a timestamp against a DATE column and
      // quietly exclude the day it names.
      expect(result.from).toBe('2026-07-01');
      expect(result.to).toBe('2026-07-07');
    });

    it('folds one row per operator per day into a single day', async () => {
      // What `scope: 'business'` returns: two operators, same two days.
      prisma.agentUsageDaily.findMany.mockResolvedValue([
        row('2026-07-27', {
          messages: 2,
          promptTokens: 10,
          completionTokens: 5,
        }),
        row('2026-07-27', {
          messages: 1,
          promptTokens: 20,
          completionTokens: 7,
        }),
        row('2026-07-28', {
          messages: 4,
          promptTokens: 30,
          completionTokens: 9,
        }),
      ]);

      const result = await service.range(
        BUSINESS,
        USER,
        { scope: 'business' },
        TZ,
      );

      expect(result.daily).toEqual([
        { date: '2026-07-27', messages: 3, tokens: 42, costMinor: 0 },
        { date: '2026-07-28', messages: 4, tokens: 39, costMinor: 0 },
      ]);
      expect(result.totals).toEqual({
        messages: 7,
        tokens: 81,
        costMinor: 0,
        currency: 'INR',
      });
    });

    it('omits days with no activity rather than zero-filling', async () => {
      prisma.agentUsageDaily.findMany.mockResolvedValue([
        row('2026-07-20'),
        row('2026-07-28'),
      ]);

      const result = await service.range(BUSINESS, USER, {}, TZ);

      // The client owns its axis. Guessing the granularity here would be wrong
      // for a sparkline and wrong again for a table.
      expect(result.daily.map((d) => d.date)).toEqual([
        '2026-07-20',
        '2026-07-28',
      ]);
    });

    it('reads the stored day back as the day it was filed under', async () => {
      prisma.agentUsageDaily.findMany.mockResolvedValue([row('2026-07-28')]);

      const result = await service.range(BUSINESS, USER, {}, TZ);

      // Re-resolving the stored UTC-midnight key in the business timezone
      // would report it as the 27th for any positive-offset outlet.
      expect(result.daily[0].date).toBe('2026-07-28');
    });

    it('echoes the scope so a client cannot mislabel the chart', async () => {
      prisma.agentUsageDaily.findMany.mockResolvedValue([]);

      expect((await service.range(BUSINESS, USER, {}, TZ)).scope).toBe('me');
      expect(
        (await service.range(BUSINESS, USER, { scope: 'business' }, TZ)).scope,
      ).toBe('business');
    });

    it('reports costMinor as stored, which is zero everywhere today', async () => {
      // No code path writes a non-zero value: AiModel persists `isFree` and no
      // prices. The field is wired end to end and reports what is stored
      // rather than an invented number — see the contract's §5 note.
      prisma.agentUsageDaily.findMany.mockResolvedValue([
        row('2026-07-28', { costMinor: 0 }),
      ]);

      const result = await service.range(BUSINESS, USER, {}, TZ);
      expect(result.totals.costMinor).toBe(0);
    });

    it('falls back to INR when the range is empty', async () => {
      prisma.agentUsageDaily.findMany.mockResolvedValue([]);

      const result = await service.range(BUSINESS, USER, {}, TZ);
      expect(result.totals.currency).toBe('INR');
      expect(result.daily).toEqual([]);
    });

    it('omits quota when no cap is configured', async () => {
      prisma.agentUsageDaily.findMany.mockResolvedValue([]);

      expect(
        (await service.range(BUSINESS, USER, {}, TZ)).quota,
      ).toBeUndefined();
    });

    it('resets the quota at the next business-local midnight', async () => {
      process.env.AGENT_DAILY_MESSAGE_LIMIT = '50';
      prisma.agentUsageDaily.findMany.mockResolvedValue([]);

      const result = await service.range(BUSINESS, USER, {}, TZ);

      expect(result.quota?.messagesLimit).toBe(50);
      // Midnight of the 29th in Kolkata is 18:30 UTC on the 28th. A UTC day
      // would tell an Indian outlet its allowance resets at 05:30 local.
      expect(result.quota?.resetsAt).toBe('2026-07-28T18:30:00.000Z');
    });

    it('reports the caller’s own quota even on the business scope', async () => {
      process.env.AGENT_DAILY_MESSAGE_LIMIT = '50';
      prisma.agentUsageDaily.findMany.mockResolvedValue([]);

      const result = await service.range(
        BUSINESS,
        USER,
        { scope: 'business' },
        TZ,
      );

      // A business-wide chart carrying somebody else's allowance would be read
      // as the business's own.
      expect(result.quota?.messagesLimit).toBe(50);
    });

    it('refuses a backwards range', async () => {
      await expect(
        service.range(
          BUSINESS,
          USER,
          { from: '2026-07-10', to: '2026-07-01' },
          TZ,
        ),
      ).rejects.toMatchObject({ response: { code: 'INVALID_RANGE' } });
      expect(prisma.agentUsageDaily.findMany).not.toHaveBeenCalled();
    });

    it('refuses a range wider than a year', async () => {
      await expect(
        service.range(
          BUSINESS,
          USER,
          { from: '2024-01-01', to: '2026-07-01' },
          TZ,
        ),
      ).rejects.toMatchObject({ response: { code: 'INVALID_RANGE' } });
      expect(prisma.agentUsageDaily.findMany).not.toHaveBeenCalled();
    });
  });
});
