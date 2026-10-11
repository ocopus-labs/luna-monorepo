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

import { BadRequestException } from '@nestjs/common';
import { StripeWebhookController } from './stripe-webhook.controller';

/**
 * Webhook idempotency tests (Phase 4.1). A Stripe event carries a stable `id`;
 * once its WebhookEvent row is `processed`, a redelivery is ACKed without
 * re-running the handler. Signature verification with the business's own
 * secret gates the (only, per-business) endpoint.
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

describe('StripeWebhookController.handleBusinessWebhook — signature gate', () => {
  it('has no platform endpoint: businesses collect on their own accounts (BE-RZP-20)', () => {
    const { controller } = makeCtl();
    expect((controller as any).handleWebhook).toBeUndefined();
  });

  it('rejects a missing raw body', async () => {
    const { controller } = makeCtl();
    await expect(
      controller.handleBusinessWebhook('b-1', 'sig', req(undefined), makeRes()),
    ).rejects.toThrow(BadRequestException);
  });

  it("rejects a signature the business's own secret doesn't verify", async () => {
    const { controller, stripeGateway } = makeCtl();
    stripeGateway.verifyWebhookSignatureForBusiness.mockResolvedValue(false);
    await expect(
      controller.handleBusinessWebhook(
        'b-1',
        'sig',
        req(JSON.stringify(event)),
        makeRes(),
      ),
    ).rejects.toThrow(BadRequestException);
    expect(
      stripeGateway.verifyWebhookSignatureForBusiness,
    ).toHaveBeenCalledWith('b-1', JSON.stringify(event), 'sig');
  });
});

describe('StripeWebhookController — idempotency', () => {
  it('skips an already-processed event without upserting again', async () => {
    const { controller, prisma } = makeCtl();
    prisma.webhookEvent.findUnique.mockResolvedValue({ status: 'processed' });

    const res = makeRes();
    await controller.handleBusinessWebhook(
      'b-1',
      'sig',
      req(JSON.stringify(event)),
      res,
    );

    expect(res.json).toHaveBeenCalledWith({
      received: true,
      status: 'already_processed',
    });
    expect(prisma.webhookEvent.upsert).not.toHaveBeenCalled();
  });

  it('records a new event keyed by the Stripe event id and ACKs', async () => {
    const { controller, prisma } = makeCtl();

    const res = makeRes();
    await controller.handleBusinessWebhook(
      'b-1',
      'sig',
      req(JSON.stringify(event)),
      res,
    );

    expect(prisma.webhookEvent.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          provider_eventId: {
            provider: 'stripe',
            eventId: 'stripe:b-1:evt_stripe_1',
          },
        },
        create: expect.objectContaining({
          provider: 'stripe',
          eventId: 'stripe:b-1:evt_stripe_1',
          restaurantId: 'b-1',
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
