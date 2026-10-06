import { Test } from '@nestjs/testing';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { AgentFeedbackService } from './agent-feedback.service';
import { AgentSessionService } from './agent-session.service';
import { PrismaService } from '../prisma/prisma.service';

const makePrismaMock = () => ({
  agentFeedback: { upsert: jest.fn() },
});

function callArg<T>(fn: jest.Mock, call = 0, arg = 0): T {
  const args = fn.mock.calls[call] as unknown[];
  return args[arg] as T;
}

interface UpsertArgs {
  where: { messageId_userId: { messageId: string; userId: string } };
  create: Record<string, unknown>;
  update: Record<string, unknown>;
}

describe('AgentFeedbackService', () => {
  let service: AgentFeedbackService;
  let prisma: ReturnType<typeof makePrismaMock>;
  let sessions: { requireMessage: jest.Mock };
  const ctx = { restaurantId: 'r-1', userId: 'u-1' };

  beforeEach(async () => {
    prisma = makePrismaMock();
    sessions = {
      requireMessage: jest
        .fn()
        .mockResolvedValue({ id: 'm-1', role: 'assistant' }),
    };

    const module = await Test.createTestingModule({
      providers: [
        AgentFeedbackService,
        { provide: PrismaService, useValue: prisma },
        { provide: AgentSessionService, useValue: sessions },
      ],
    }).compile();
    service = module.get(AgentFeedbackService);
  });

  it('proves the message is in a thread this operator owns', async () => {
    await service.rate(ctx, 'm-1', { rating: 'up' });

    // The ownership check is the whole security story here: without it a
    // message id would be enough to rate somebody else's conversation.
    expect(sessions.requireMessage).toHaveBeenCalledWith(ctx, 'm-1');
  });

  it('refuses a message this operator cannot reach', async () => {
    sessions.requireMessage.mockRejectedValue(new NotFoundException());

    await expect(service.rate(ctx, 'm-x', { rating: 'up' })).rejects.toThrow(
      NotFoundException,
    );
    expect(prisma.agentFeedback.upsert).not.toHaveBeenCalled();
  });

  it('replaces rather than accumulates, keyed on message and operator', async () => {
    await service.rate(ctx, 'm-1', { rating: 'down', note: 'wrong total' });

    const args = callArg<UpsertArgs>(prisma.agentFeedback.upsert);
    // Idempotent: the thumb is a toggle in the UI, and a double-click must not
    // leave two rows behind.
    expect(args.where).toEqual({
      messageId_userId: { messageId: 'm-1', userId: 'u-1' },
    });
    expect(args.create).toEqual({
      messageId: 'm-1',
      userId: 'u-1',
      rating: 'down',
      note: 'wrong total',
    });
    expect(args.update).toEqual({ rating: 'down', note: 'wrong total' });
  });

  it('clears a previous note when the rating is re-sent without one', async () => {
    await service.rate(ctx, 'm-1', { rating: 'up' });

    // `undefined` would leave the old note attached to the new rating, which
    // reads as an explanation the operator never gave for it.
    expect(callArg<UpsertArgs>(prisma.agentFeedback.upsert).update).toEqual({
      rating: 'up',
      note: null,
    });
  });

  it('refuses to rate the operator’s own question', async () => {
    sessions.requireMessage.mockResolvedValue({ id: 'm-9', role: 'user' });

    await expect(service.rate(ctx, 'm-9', { rating: 'up' })).rejects.toThrow(
      BadRequestException,
    );
    // Silently accepting it would put rows in the table that no reviewer can
    // interpret.
    expect(prisma.agentFeedback.upsert).not.toHaveBeenCalled();
  });

  it('carries a machine-readable code on the refusal', async () => {
    sessions.requireMessage.mockResolvedValue({ id: 'm-9', role: 'user' });

    await expect(
      service.rate(ctx, 'm-9', { rating: 'up' }),
    ).rejects.toMatchObject({
      response: { code: 'INVALID_FEEDBACK_TARGET' },
    });
  });
});
