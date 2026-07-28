import { Test } from '@nestjs/testing';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import {
  AgentSessionService,
  normalizeTitle,
  toMessageDto,
  toSessionDto,
} from './agent-session.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  decodeMessageCursor,
  decodeSessionCursor,
  encodeMessageCursor,
  encodeSessionCursor,
} from './agent-cursor';

const makePrismaMock = () => ({
  agentSession: {
    create: jest.fn(),
    findMany: jest.fn(),
    findFirst: jest.fn(),
    findUnique: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn(),
  },
  agentMessage: {
    findMany: jest.fn(),
    findFirst: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
  },
  $queryRaw: jest.fn(),
  $transaction: jest.fn(),
});

/**
 * Typed view of what a Prisma mock was called with. `jest.Mock` types its
 * recorded calls as `any[]`, which the lint rules reject on every access — this
 * narrows once, at the boundary, instead of scattering assertions through the
 * assertions themselves.
 */
function callArg<T>(fn: jest.Mock, call = 0, arg = 0): T {
  const args = fn.mock.calls[call] as unknown[];
  return args[arg] as T;
}

/** All arguments of a call — used for `$queryRaw`'s tagged-template values. */
function callArgs(fn: jest.Mock, call = 0): unknown[] {
  return fn.mock.calls[call] as unknown[];
}

interface FindManyArgs {
  where: Record<string, unknown> & {
    archived?: boolean;
    id?: unknown;
    AND?: unknown;
  };
  orderBy?: unknown;
  cursor?: unknown;
  skip?: number;
  include?: { feedback: { where: unknown } };
}

interface WriteArgs {
  where?: Record<string, unknown>;
  data: Record<string, unknown>;
}

const AT = new Date('2026-07-28T09:00:00.000Z');

function session(overrides: Record<string, unknown> = {}) {
  return {
    id: 's-1',
    restaurantId: 'r-1',
    userId: 'u-1',
    title: 'Yesterday’s sales',
    pinned: false,
    archived: false,
    deletedAt: null,
    messageCount: 4,
    lastMessageAt: AT,
    providerSlug: 'groq',
    modelId: 'llama-3.3-70b',
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  };
}

function message(overrides: Record<string, unknown> = {}) {
  return {
    id: 'm-1',
    sessionId: 's-1',
    role: 'assistant',
    parts: [{ type: 'text', text: 'Hello' }],
    seq: 2,
    promptTokens: null,
    completionTokens: null,
    latencyMs: null,
    modelId: null,
    createdAt: AT,
    ...overrides,
  };
}

describe('AgentSessionService', () => {
  let service: AgentSessionService;
  let prisma: ReturnType<typeof makePrismaMock>;
  const ctx = { restaurantId: 'r-1', userId: 'u-1' };

  beforeEach(async () => {
    prisma = makePrismaMock();
    const module = await Test.createTestingModule({
      providers: [
        AgentSessionService,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();
    service = module.get(AgentSessionService);
  });

  // ==================== tenant + owner isolation ====================

  describe('scoping', () => {
    it('scopes the list to both the business and the operator', async () => {
      prisma.agentSession.findMany.mockResolvedValue([]);

      await service.list(ctx, {});

      const { where } = callArg<FindManyArgs>(prisma.agentSession.findMany);
      expect(where).toMatchObject({
        restaurantId: 'r-1',
        userId: 'u-1',
        deletedAt: null,
      });
    });

    it('reports another operator’s session as missing, not forbidden', async () => {
      // A 403 would confirm the id exists, which is enough to enumerate other
      // people's conversations one guess at a time.
      prisma.agentSession.findFirst.mockResolvedValue(null);

      await expect(service.requireSession(ctx, 's-other')).rejects.toThrow(
        NotFoundException,
      );

      expect(
        callArg<FindManyArgs>(prisma.agentSession.findFirst).where,
      ).toEqual({
        id: 's-other',
        restaurantId: 'r-1',
        userId: 'u-1',
        deletedAt: null,
      });
    });

    it('carries a machine-readable code on the 404', async () => {
      prisma.agentSession.findFirst.mockResolvedValue(null);

      await expect(service.requireSession(ctx, 's-x')).rejects.toMatchObject({
        response: { code: 'SESSION_NOT_FOUND' },
      });
    });

    it('proves ownership before updating', async () => {
      prisma.agentSession.findFirst.mockResolvedValue(null);

      await expect(
        service.update(ctx, 's-other', { pinned: true }),
      ).rejects.toThrow(NotFoundException);
      expect(prisma.agentSession.update).not.toHaveBeenCalled();
    });

    it('proves ownership before deleting', async () => {
      prisma.agentSession.findFirst.mockResolvedValue(null);

      await expect(service.remove(ctx, 's-other')).rejects.toThrow(
        NotFoundException,
      );
      expect(prisma.agentSession.update).not.toHaveBeenCalled();
    });

    it('repeats the tenant predicate in the raw search query', async () => {
      // The search path bypasses the Prisma `where` clause every other method
      // relies on, so its isolation has to be asserted separately.
      prisma.$queryRaw.mockResolvedValue([]);

      await service.list(ctx, { q: 'refund' });

      const params = callArgs(prisma.$queryRaw).slice(1);
      expect(params).toContain('r-1');
      expect(params).toContain('u-1');
    });
  });

  // ==================== listing ====================

  describe('list', () => {
    it('defaults to unarchived sessions', async () => {
      prisma.agentSession.findMany.mockResolvedValue([]);
      await service.list(ctx, {});
      expect(
        callArg<FindManyArgs>(prisma.agentSession.findMany).where.archived,
      ).toBe(false);
    });

    it('orders pinned first, then newest, then by id', async () => {
      prisma.agentSession.findMany.mockResolvedValue([]);
      await service.list(ctx, {});
      // The id tiebreak is what stops cursor pagination skipping or repeating
      // rows when two sessions share a lastMessageAt.
      expect(
        callArg<FindManyArgs>(prisma.agentSession.findMany).orderBy,
      ).toEqual([
        { pinned: 'desc' },
        { lastMessageAt: 'desc' },
        { id: 'desc' },
      ]);
    });

    it('returns a cursor only when a further page exists', async () => {
      prisma.agentSession.findMany.mockResolvedValue([
        session({ id: 'a' }),
        session({ id: 'b' }),
      ]);

      const result = await service.list(ctx, { limit: 2 });

      expect(result.sessions).toHaveLength(2);
      expect(result.nextCursor).toBeUndefined();
    });

    it('trims the over-fetched row and hands back its predecessor as cursor', async () => {
      prisma.agentSession.findMany.mockResolvedValue([
        session({ id: 'a' }),
        session({ id: 'b' }),
        session({ id: 'c' }),
      ]);

      const result = await service.list(ctx, { limit: 2 });

      expect(result.sessions.map((s) => s.id)).toEqual(['a', 'b']);
      // Opaque on the wire, so it is asserted by what it decodes to rather
      // than by its text.
      expect(decodeSessionCursor(result.nextCursor)).toMatchObject({
        id: 'b',
        pinned: false,
        lastMessageAt: AT,
      });
    });

    /**
     * Prisma's `cursor: { id }` resolves the cursor row's ordering values
     * *outside* the `where`, which made a foreign session id usable as an
     * oracle for its `lastMessageAt`. A keyset predicate carries those values
     * itself, so the query never reaches past the tenant filter.
     */
    it('pages with a keyset predicate, never Prisma cursor/skip', async () => {
      prisma.agentSession.findMany.mockResolvedValue([]);

      await service.list(ctx, {
        cursor: encodeSessionCursor({
          pinned: false,
          lastMessageAt: AT,
          id: 'b',
        }),
      });

      const args = callArg<FindManyArgs>(prisma.agentSession.findMany);
      expect(args.cursor).toBeUndefined();
      expect(args.skip).toBeUndefined();
      expect(args.where.AND).toEqual([
        {
          pinned: false,
          OR: [
            { lastMessageAt: { lt: AT } },
            { lastMessageAt: AT, id: { lt: 'b' } },
          ],
        },
      ]);
      // The tenant predicate survives alongside it.
      expect(args.where).toMatchObject({ restaurantId: 'r-1', userId: 'u-1' });
    });

    it('keeps pinned sessions ahead of unpinned ones across a page boundary', async () => {
      prisma.agentSession.findMany.mockResolvedValue([]);

      await service.list(ctx, {
        cursor: encodeSessionCursor({
          pinned: true,
          lastMessageAt: AT,
          id: 'b',
        }),
      });

      // From inside the pinned group: the rest of that group, then everything
      // unpinned. Written out because Prisma booleans have no `lt`.
      expect(
        callArg<FindManyArgs>(prisma.agentSession.findMany).where.AND,
      ).toEqual([
        {
          OR: [
            {
              pinned: true,
              OR: [
                { lastMessageAt: { lt: AT } },
                { lastMessageAt: AT, id: { lt: 'b' } },
              ],
            },
            { pinned: false },
          ],
        },
      ]);
    });

    it('rejects a malformed cursor instead of silently restarting', async () => {
      await expect(
        service.list(ctx, { cursor: 'not-a-cursor' }),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.agentSession.findMany).not.toHaveBeenCalled();
    });

    it('short-circuits when a search matches nothing', async () => {
      prisma.$queryRaw.mockResolvedValue([]);

      const result = await service.list(ctx, { q: 'nothing' });

      expect(result.sessions).toEqual([]);
      // Without the early return, `id: { in: [] }` would still hit the DB.
      expect(prisma.agentSession.findMany).not.toHaveBeenCalled();
    });

    it('narrows the listing to search hits', async () => {
      prisma.$queryRaw.mockResolvedValue([{ id: 's-7' }, { id: 's-9' }]);
      prisma.agentSession.findMany.mockResolvedValue([]);

      await service.list(ctx, { q: 'refund' });

      expect(
        callArg<FindManyArgs>(prisma.agentSession.findMany).where.id,
      ).toEqual({ in: ['s-7', 's-9'] });
    });

    it('escapes LIKE metacharacters so a literal % is searched for', async () => {
      prisma.$queryRaw.mockResolvedValue([]);

      await service.list(ctx, { q: '50%' });

      const params = callArgs(prisma.$queryRaw).slice(1);
      expect(params).toContain('%50\\%%');
    });
  });

  // ==================== messages ====================

  describe('get', () => {
    it('returns messages oldest-first despite reading newest-first', async () => {
      prisma.agentSession.findFirst.mockResolvedValue(session());
      prisma.agentMessage.findMany.mockResolvedValue([
        message({ id: 'm-3', seq: 3 }),
        message({ id: 'm-2', seq: 2 }),
        message({ id: 'm-1', seq: 1 }),
      ]);

      const result = await service.get(ctx, 's-1', {});

      expect(
        callArg<FindManyArgs>(prisma.agentMessage.findMany).orderBy,
      ).toEqual({ seq: 'desc' });
      expect(result.messages.map((m) => m.id)).toEqual(['m-1', 'm-2', 'm-3']);
    });

    it('only includes the asking operator’s own feedback', async () => {
      prisma.agentSession.findFirst.mockResolvedValue(session());
      prisma.agentMessage.findMany.mockResolvedValue([]);

      await service.get(ctx, 's-1', {});

      expect(
        callArg<FindManyArgs>(prisma.agentMessage.findMany).include?.feedback
          .where,
      ).toEqual({ userId: 'u-1' });
    });

    it('offers a prevCursor when older messages remain', async () => {
      prisma.agentSession.findFirst.mockResolvedValue(session());
      prisma.agentMessage.findMany.mockResolvedValue([
        message({ id: 'm-3', seq: 3 }),
        message({ id: 'm-2', seq: 2 }),
        message({ id: 'm-1', seq: 1 }),
      ]);

      const result = await service.get(ctx, 's-1', { limit: 2 });

      expect(result.messages.map((m) => m.id)).toEqual(['m-2', 'm-3']);
      // The cursor carries the oldest returned message's `seq` — where the
      // next backwards page starts.
      expect(decodeMessageCursor(result.prevCursor)).toBe(2);
    });

    it('pages older messages by seq within the session, not by row id', async () => {
      prisma.agentSession.findFirst.mockResolvedValue(session());
      prisma.agentMessage.findMany.mockResolvedValue([]);

      await service.get(ctx, 's-1', { before: encodeMessageCursor(7) });

      const args = callArg<FindManyArgs>(prisma.agentMessage.findMany);
      expect(args.cursor).toBeUndefined();
      expect(args.skip).toBeUndefined();
      expect(args.where).toEqual({ sessionId: 's-1', seq: { lt: 7 } });
    });

    it('rejects a malformed message cursor', async () => {
      prisma.agentSession.findFirst.mockResolvedValue(session());
      await expect(service.get(ctx, 's-1', { before: 'nope' })).rejects.toThrow(
        BadRequestException,
      );
      expect(prisma.agentMessage.findMany).not.toHaveBeenCalled();
    });
  });

  describe('appendMessage', () => {
    it('allocates seq from the session counter inside one transaction', async () => {
      const tx = {
        agentSession: {
          update: jest.fn().mockResolvedValue({ messageCount: 5 }),
        },
        agentMessage: { create: jest.fn().mockResolvedValue(message()) },
      };
      prisma.$transaction.mockImplementation((fn: (t: unknown) => unknown) =>
        fn(tx),
      );

      await service.appendMessage('s-1', {
        role: 'user',
        parts: [{ type: 'text', text: 'hi' }],
      });

      // Increment-then-read: two concurrent sends cannot both claim slot 5.
      expect(
        callArg<WriteArgs>(tx.agentSession.update).data.messageCount,
      ).toEqual({ increment: 1 });
      expect(callArg<WriteArgs>(tx.agentMessage.create).data.seq).toBe(5);
    });

    it('records the model on the session when one is supplied', async () => {
      const tx = {
        agentSession: {
          update: jest.fn().mockResolvedValue({ messageCount: 1 }),
        },
        agentMessage: { create: jest.fn().mockResolvedValue(message()) },
      };
      prisma.$transaction.mockImplementation((fn: (t: unknown) => unknown) =>
        fn(tx),
      );

      await service.appendMessage('s-1', {
        role: 'assistant',
        parts: [],
        providerSlug: 'groq',
        modelId: 'llama-3.3-70b',
      });

      expect(callArg<WriteArgs>(tx.agentSession.update).data).toMatchObject({
        providerSlug: 'groq',
        modelId: 'llama-3.3-70b',
      });
    });

    it('leaves the session model alone when the turn does not name one', async () => {
      const tx = {
        agentSession: {
          update: jest.fn().mockResolvedValue({ messageCount: 1 }),
        },
        agentMessage: { create: jest.fn().mockResolvedValue(message()) },
      };
      prisma.$transaction.mockImplementation((fn: (t: unknown) => unknown) =>
        fn(tx),
      );

      await service.appendMessage('s-1', { role: 'user', parts: [] });

      const { data } = callArg<WriteArgs>(tx.agentSession.update);
      expect(data).not.toHaveProperty('providerSlug');
      expect(data).not.toHaveProperty('modelId');
    });
  });

  describe('findTrailingAssistantMessage', () => {
    it('returns the last turn when it is the assistant’s', async () => {
      prisma.agentMessage.findFirst.mockResolvedValue(
        message({ role: 'assistant' }),
      );
      await expect(
        service.findTrailingAssistantMessage('s-1'),
      ).resolves.toMatchObject({ role: 'assistant' });
    });

    it('returns null when the last turn is the user’s', async () => {
      prisma.agentMessage.findFirst.mockResolvedValue(
        message({ role: 'user' }),
      );
      await expect(
        service.findTrailingAssistantMessage('s-1'),
      ).resolves.toBeNull();
    });
  });

  // ==================== soft delete ====================

  it('soft-deletes so the tool-call audit trail survives', async () => {
    prisma.agentSession.findFirst.mockResolvedValue(session());
    prisma.agentSession.update.mockResolvedValue(session());

    await service.remove(ctx, 's-1');

    const { data } = callArg<WriteArgs>(prisma.agentSession.update);
    expect(data.deletedAt).toBeInstanceOf(Date);
  });

  // ==================== titling ====================

  describe('applyAutoTitle', () => {
    it('only titles a session that is still untitled', async () => {
      prisma.agentSession.updateMany.mockResolvedValue({ count: 1 });

      await service.applyAutoTitle('s-1', 'Yesterday’s sales');

      // Conditional on title: null, so a rename that landed while the model was
      // thinking is not overwritten.
      expect(callArg<WriteArgs>(prisma.agentSession.updateMany).where).toEqual({
        id: 's-1',
        title: null,
      });
    });

    it('skips a title that normalises to nothing', async () => {
      await service.applyAutoTitle('s-1', '  "" ');
      expect(prisma.agentSession.updateMany).not.toHaveBeenCalled();
    });

    it('swallows a write failure — a missing title is cosmetic', async () => {
      prisma.agentSession.updateMany.mockRejectedValue(new Error('db down'));
      await expect(
        service.applyAutoTitle('s-1', 'Sales'),
      ).resolves.toBeUndefined();
    });
  });
});

describe('normalizeTitle', () => {
  it.each([
    ['"Yesterday\'s sales"', "Yesterday's sales"],
    ['Yesterday’s sales.', 'Yesterday’s sales'],
    ['  Low stock items  ', 'Low stock items'],
    ['Sales report\nand more', 'Sales report'],
    ['“Staff roster”', 'Staff roster'],
  ])('strips decoration from %j', (raw, expected) => {
    expect(normalizeTitle(raw)).toBe(expected);
  });

  it('returns null for an empty answer', () => {
    expect(normalizeTitle('   ')).toBeNull();
    expect(normalizeTitle('""')).toBeNull();
  });

  it('truncates an over-long title with an ellipsis', () => {
    const result = normalizeTitle('x'.repeat(200));
    expect(result).toHaveLength(120);
    expect(result?.endsWith('…')).toBe(true);
  });
});

describe('serialisation', () => {
  it('renders timestamps as ISO strings', () => {
    expect(toSessionDto(session() as never).lastMessageAt).toBe(
      '2026-07-28T09:00:00.000Z',
    );
  });

  it('omits usage until every field is present', () => {
    // A half-populated usage block would render as "0 tokens" in the UI, which
    // reads as a fact rather than as missing data.
    expect(
      toMessageDto(message({ promptTokens: 10 }) as never).usage,
    ).toBeUndefined();

    expect(
      toMessageDto(
        message({
          promptTokens: 10,
          completionTokens: 20,
          latencyMs: 300,
          modelId: 'llama',
        }) as never,
      ).usage,
    ).toEqual({
      promptTokens: 10,
      completionTokens: 20,
      latencyMs: 300,
      modelId: 'llama',
    });
  });

  it('surfaces the operator’s own rating', () => {
    expect(
      toMessageDto(message({ feedback: [{ rating: 'up' }] }) as never).feedback,
    ).toBe('up');
  });

  it('ignores a rating value outside the contract', () => {
    expect(
      toMessageDto(message({ feedback: [{ rating: 'sideways' }] }) as never)
        .feedback,
    ).toBeUndefined();
  });

  it('degrades a non-array parts column to empty rather than throwing', () => {
    expect(toMessageDto(message({ parts: null }) as never).parts).toEqual([]);
  });
});
