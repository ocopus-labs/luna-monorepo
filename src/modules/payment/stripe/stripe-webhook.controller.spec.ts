// Stub the ESM-only better-auth decorators and the injected gateway/prisma so
// the controller loads in isolation for the idempotency + signature-gate tests.
jest.mock('@thallesp/nestjs-better-auth', () => ({
  AllowAnonymous: () => () => {},
  Session: () => () => {},
}));
jest.mock('../gateways/stripe.gateway', () => ({
  StripeGateway: class StripeGateway {},
}));
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('./stripe-settlement.service', () => ({
  StripeSettlementService: class StripeSettlementService {},
}));

import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { StripeWebhookController } from './stripe-webhook.controller';

/**
 * Webhook idempotency tests (Phase 4.1). A Stripe event carries a stable `id`;
 * once its WebhookEvent row is `processed`, a redelivery is ACKed without
 * re-running the handler. Signature verification gates both the platform and
 * per-business endpoints.
 */

const makeRes = () => {
  const res: any = {};
  res.json = jest.fn().mockReturnValue(res);
  return res;
};

const makeCtl = () => {
  const prisma = {
    webhookEvent: {
      findUnique: jest.fn().mockResolvedValue(null),
      upsert: jest.fn().mockResolvedValue({}),
    },
  };
  const stripeGateway = {
    verifyWebhookSignature: jest.fn().mockReturnValue(true),
    verifyWebhookSignatureForBusiness: jest.fn().mockResolvedValue(true),
  };
  const controller = new StripeWebhookController(
    stripeGateway as any,
    prisma as any,
    { settle: jest.fn().mockResolvedValue({ orderId: 'o-1' }) } as any,
  );
  return { controller, prisma, stripeGateway };
};

const event = {
  id: 'evt_stripe_1',
  type: 'payment_intent.succeeded',
  data: {},
};
const req = (rawBody: unknown) => ({ rawBody }) as any;

describe('StripeWebhookController.handleWebhook — signature gate', () => {
  it('rejects a missing raw body', async () => {
    const { controller } = makeCtl();
    await expect(
      controller.handleWebhook('sig', req(undefined), makeRes()),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('rejects an invalid signature', async () => {
    const { controller, stripeGateway } = makeCtl();
    stripeGateway.verifyWebhookSignature.mockReturnValue(false);
    await expect(
      controller.handleWebhook('sig', req(JSON.stringify(event)), makeRes()),
    ).rejects.toThrow(UnauthorizedException);
  });
});

describe('StripeWebhookController — idempotency', () => {
  it('skips an already-processed event without upserting again', async () => {
    const { controller, prisma } = makeCtl();
    prisma.webhookEvent.findUnique.mockResolvedValue({ status: 'processed' });

    const res = makeRes();
    await controller.handleWebhook('sig', req(JSON.stringify(event)), res);

    expect(res.json).toHaveBeenCalledWith({
      received: true,
      status: 'already_processed',
    });
    expect(prisma.webhookEvent.upsert).not.toHaveBeenCalled();
  });

  it('records a new event keyed by the Stripe event id and ACKs', async () => {
    const { controller, prisma } = makeCtl();

    const res = makeRes();
    await controller.handleWebhook('sig', req(JSON.stringify(event)), res);

    expect(prisma.webhookEvent.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { eventId: 'evt_stripe_1' },
        create: expect.objectContaining({
          provider: 'stripe',
          eventId: 'evt_stripe_1',
          status: 'processed',
        }),
      }),
    );
    expect(res.json).toHaveBeenCalledWith({ received: true });
  });
});

describe('StripeWebhookController.handleBusinessWebhook — per-business gate', () => {
  it('rejects when business-specific signature verification fails', async () => {
    const { controller, stripeGateway } = makeCtl();
    stripeGateway.verifyWebhookSignatureForBusiness.mockResolvedValue(false);

    await expect(
      controller.handleBusinessWebhook(
        'biz-1',
        'sig',
        req(JSON.stringify(event)),
        makeRes(),
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('verifies against the business credentials and records the event', async () => {
    const { controller, prisma, stripeGateway } = makeCtl();

    const res = makeRes();
    await controller.handleBusinessWebhook(
      'biz-1',
      'sig',
      req(JSON.stringify(event)),
      res,
    );

    expect(
      stripeGateway.verifyWebhookSignatureForBusiness,
    ).toHaveBeenCalledWith('biz-1', JSON.stringify(event), 'sig');
    expect(prisma.webhookEvent.upsert).toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ received: true });
  });
});
