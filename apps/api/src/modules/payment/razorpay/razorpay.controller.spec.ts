// Stub the ESM-only better-auth decorators, lib/common barrel, and the injected
// service/prisma so the webhook controller loads in isolation.
jest.mock('@thallesp/nestjs-better-auth', () => ({
  AllowAnonymous: () => () => {},
  Session: () => () => {},
}));
jest.mock('../gateways/stripe.gateway', () => ({
  StripeGateway: class StripeGateway {},
}));
jest.mock('./razorpay.service', () => ({
  RazorpayService: class RazorpayService {},
}));
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/common', () => ({
  BusinessRoles: () => () => undefined,
}));
jest.mock('src/modules/tax/tax.service', () => ({
  TaxService: class TaxService {},
}));
// The settlement services import TaxService through the tax barrel.
jest.mock('src/modules/tax', () => ({
  TaxService: class TaxService {},
}));

import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { RazorpayWebhookController } from './razorpay.controller';

/**
 * Webhook idempotency tests (Phase 4.1). Razorpay derives a stable event id from
 * the event name + entity id; once its WebhookEvent row is `processed`, a
 * redelivery is ACKed without re-recording. Signature verification gates both
 * the platform and per-business endpoints.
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
  const razorpayService = {
    verifyLegacyPlatformWebhookSignature: jest.fn().mockReturnValue(true),
    verifyWebhookSignatureForBusiness: jest.fn().mockResolvedValue(true),
  };
  const controller = new RazorpayWebhookController(
    razorpayService as any,
    prisma as any,
    { settle: jest.fn() } as any,
  );
  return { controller, prisma, razorpayService };
};

// entity.id is always supplied so the derived event id is deterministic
// (the fallback would use Date.now()).
const event = {
  event: 'payment.captured',
  payload: { payment: { entity: { id: 'pay_123' } } },
};
// The legacy platform endpoint has no business: its key says so.
const eventId = 'razorpay:platform:payment.captured:pay_123';
const req = (rawBody: unknown) => ({ rawBody }) as any;

describe('RazorpayWebhookController.handleWebhook (legacy platform endpoint) — signature gate', () => {
  it('rejects a missing raw body', async () => {
    const { controller } = makeCtl();
    await expect(
      controller.handleWebhook('sig', req(undefined), makeRes()),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('rejects an invalid signature', async () => {
    const { controller, razorpayService } = makeCtl();
    razorpayService.verifyLegacyPlatformWebhookSignature.mockReturnValue(false);
    await expect(
      controller.handleWebhook('sig', req(JSON.stringify(event)), makeRes()),
    ).rejects.toThrow(UnauthorizedException);
  });
});

describe('RazorpayWebhookController — idempotency', () => {
  it('skips an already-processed event without upserting again', async () => {
    const { controller, prisma } = makeCtl();
    prisma.webhookEvent.findUnique.mockResolvedValue({ status: 'processed' });

    const res = makeRes();
    await controller.handleWebhook('sig', req(JSON.stringify(event)), res);

    expect(prisma.webhookEvent.findUnique).toHaveBeenCalledWith({
      where: { provider_eventId: { provider: 'razorpay', eventId } },
    });
    expect(res.json).toHaveBeenCalledWith({
      received: true,
      status: 'already_processed',
    });
    expect(prisma.webhookEvent.upsert).not.toHaveBeenCalled();
  });

  it('records a new event keyed by event+entity id and ACKs', async () => {
    const { controller, prisma } = makeCtl();

    const res = makeRes();
    await controller.handleWebhook('sig', req(JSON.stringify(event)), res);

    expect(prisma.webhookEvent.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { provider_eventId: { provider: 'razorpay', eventId } },
        create: expect.objectContaining({
          provider: 'razorpay',
          eventId,
          status: 'processed',
        }),
      }),
    );
    expect(res.json).toHaveBeenCalledWith({ received: true });
  });
});

describe('RazorpayWebhookController.handleBusinessWebhook — per-business gate', () => {
  it('rejects when business-specific signature verification fails', async () => {
    const { controller, razorpayService } = makeCtl();
    razorpayService.verifyWebhookSignatureForBusiness.mockResolvedValue(false);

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
    const { controller, prisma, razorpayService } = makeCtl();

    const res = makeRes();
    await controller.handleBusinessWebhook(
      'biz-1',
      'sig',
      req(JSON.stringify(event)),
      res,
    );

    expect(
      razorpayService.verifyWebhookSignatureForBusiness,
    ).toHaveBeenCalledWith('biz-1', JSON.stringify(event), 'sig');
    expect(prisma.webhookEvent.upsert).toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ received: true });
  });
});
