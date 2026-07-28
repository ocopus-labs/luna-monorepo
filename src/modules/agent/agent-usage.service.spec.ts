import { Test } from '@nestjs/testing';
import { HttpException, HttpStatus } from '@nestjs/common';
import { AgentUsageService } from './agent-usage.service';
import { PrismaService } from '../prisma/prisma.service';

const makePrismaMock = () => ({
  agentUsageDaily: {
    findUnique: jest.fn(),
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
});
