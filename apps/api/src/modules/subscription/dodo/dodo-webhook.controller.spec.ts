// The controller pulls in the ESM-only better-auth decorators and the Dodo/
// subscription services (which transitively load heavy deps). Stub them so the
// unit under test loads in isolation — the idempotency path only touches
// prisma.webhookEvent and the injected services.
jest.mock('@thallesp/nestjs-better-auth', () => ({
  AllowAnonymous: () => () => {},
  Session: () => () => {},
}));
jest.mock('./dodo.service', () => ({ DodoService: class DodoService {} }));
jest.mock('../subscription.service', () => ({
  SubscriptionService: class SubscriptionService {},
}));
jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { UnauthorizedException } from '@nestjs/common';
import { HttpStatus } from '@nestjs/common';
import { DodoWebhookController } from './dodo-webhook.controller';

/**
 * Webhook idempotency tests (Phase 4.1). A verified webhook must be processed
 * at most once: an event already marked `processed` is ACKed without re-running
 * any side effects, while a `pending`/`failed` event is (re)processed. Signature
 * verification gates every path, and recoverable failures return 500 to trigger
 * the provider's retry.
 */

const HDRS = { webhookId: 'evt-1', signature: 'sig', timestamp: 'ts' };

const makeRes = () => {
  const res: any = {};
  res.json = jest.fn().mockReturnValue(res);
  res.status = jest.fn().mockReturnValue(res);
  return res;
};

const makeCtl = (payload: any) => {
  const prisma = {
    webhookEvent: {
      findUnique: jest.fn().mockResolvedValue(null),
      upsert: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({}),
    },
  };
  const dodoService = {
    verifyAndUnwrapWebhook: jest.fn().mockReturnValue(payload),
  };
  const subscriptionService = {
    handleCancellation: jest.fn().mockResolvedValue({}),
    activateSubscription: jest.fn().mockResolvedValue({}),
    handlePaymentFailure: jest.fn().mockResolvedValue({}),
  };
  const controller = new DodoWebhookController(
    prisma as any,
    dodoService as any,
    subscriptionService as any,
  );
  return { controller, prisma, dodoService, subscriptionService };
};

const req = (rawBody: unknown) => ({ rawBody }) as any;

const cancelPayload = {
  type: 'subscription.cancelled',
  data: { subscription_id: 'sub-1', payload_type: 'Subscription' },
};

const call = (controller: DodoWebhookController, res: any, body: unknown) =>
  controller.handleWebhook(
    HDRS.webhookId,
    HDRS.signature,
    HDRS.timestamp,
    req(body),
    res,
  );

describe('DodoWebhookController.handleWebhook — signature gate', () => {
  it('rejects when the raw body was not preserved by the middleware', async () => {
    const { controller } = makeCtl(cancelPayload);
    await expect(call(controller, makeRes(), undefined)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('rejects when signature verification throws', async () => {
    const { controller, dodoService } = makeCtl(cancelPayload);
    dodoService.verifyAndUnwrapWebhook.mockImplementation(() => {
      throw new Error('bad signature');
    });
    await expect(call(controller, makeRes(), '{}')).rejects.toThrow(
      UnauthorizedException,
    );
  });
});

describe('DodoWebhookController.handleWebhook — idempotency', () => {
  it('skips an already-processed event without re-running side effects', async () => {
    const { controller, prisma, subscriptionService } = makeCtl(cancelPayload);
    prisma.webhookEvent.findUnique.mockResolvedValue({ status: 'processed' });

    const res = makeRes();
    await call(controller, res, '{}');

    expect(res.json).toHaveBeenCalledWith({
      received: true,
      status: 'already_processed',
    });
    // No upsert, no re-processing, no status flip.
    expect(prisma.webhookEvent.upsert).not.toHaveBeenCalled();
    expect(prisma.webhookEvent.update).not.toHaveBeenCalled();
    expect(subscriptionService.handleCancellation).not.toHaveBeenCalled();
  });

  it('processes a new event and marks it processed', async () => {
    const { controller, prisma, subscriptionService } = makeCtl(cancelPayload);

    const res = makeRes();
    await call(controller, res, '{}');

    // Persisted as pending, side effect run, then flipped to processed.
    expect(prisma.webhookEvent.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          eventId: 'evt-1',
          provider: 'dodo',
          status: 'pending',
        }),
      }),
    );
    expect(subscriptionService.handleCancellation).toHaveBeenCalledWith(
      'sub-1',
    );
    expect(prisma.webhookEvent.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { eventId: 'evt-1' },
        data: expect.objectContaining({ status: 'processed' }),
      }),
    );
    expect(res.json).toHaveBeenCalledWith({ received: true });
  });

  it('reprocesses a previously-failed event (status !== processed)', async () => {
    const { controller, prisma, subscriptionService } = makeCtl(cancelPayload);
    prisma.webhookEvent.findUnique.mockResolvedValue({ status: 'failed' });

    await call(controller, makeRes(), '{}');

    expect(prisma.webhookEvent.upsert).toHaveBeenCalled();
    expect(subscriptionService.handleCancellation).toHaveBeenCalledWith(
      'sub-1',
    );
  });
});

describe('DodoWebhookController.handleWebhook — failure handling', () => {
  it('marks failed and returns 500 for a recoverable error (provider retries)', async () => {
    const { controller, prisma, subscriptionService } = makeCtl(cancelPayload);
    subscriptionService.handleCancellation.mockRejectedValue(
      Object.assign(new Error('db unreachable'), { code: 'P1001' }),
    );

    const res = makeRes();
    await call(controller, res, '{}');

    expect(prisma.webhookEvent.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'failed' }),
      }),
    );
    expect(res.status).toHaveBeenCalledWith(HttpStatus.INTERNAL_SERVER_ERROR);
  });

  it('marks failed but ACKs (200) an unrecoverable error to stop retries', async () => {
    const { controller, prisma, subscriptionService } = makeCtl(cancelPayload);
    subscriptionService.handleCancellation.mockRejectedValue(
      new Error('malformed payload'),
    );

    const res = makeRes();
    await call(controller, res, '{}');

    expect(prisma.webhookEvent.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'failed' }),
      }),
    );
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ received: true });
  });
});
