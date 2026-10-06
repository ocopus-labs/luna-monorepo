jest.mock('./dodo', () => ({ DodoService: class DodoService {} }));
jest.mock('src/lib/locks', () => ({
  CronLock: () => () => undefined,
}));

import { BadRequestException, HttpException } from '@nestjs/common';
import { SubscriptionService } from './subscription.service';

/** The rejection of `p`, typed for assertions; fails if `p` resolves. */
const rejectionOf = (p: Promise<unknown>): Promise<HttpException> =>
  p.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e: unknown) => e as HttpException,
  );

/**
 * BE-39: subscription checkout accepted any `returnUrl`, so the API could be
 * used as an open redirect through the payment provider. Only the configured
 * frontend origins are accepted now, and `from=checkout` is added without
 * breaking a query string the caller already has.
 */
const ORIGINAL = process.env.FRONTEND_URL;

function makeService() {
  const prisma = {
    subscription: {
      findFirst: jest.fn().mockResolvedValue({
        id: 's-1',
        userId: 'u-1',
        dodoCustomerId: 'cus_1',
        plan: { slug: 'free' },
      }),
    },
  };
  const dodo = {
    createCheckoutSession: jest
      .fn()
      .mockResolvedValue({ checkoutUrl: 'https://checkout.dodo.test/x' }),
  };
  const planService = {
    getPlanBySlug: jest
      .fn()
      .mockResolvedValue({ id: 'p-pro', slug: 'pro', dodoProductId: 'pdt_1' }),
  };
  const service = new SubscriptionService(
    prisma as never,
    dodo as never,
    planService as never,
    {} as never,
    { get: jest.fn() } as never,
    undefined,
  );
  return { service, dodo, planService };
}

const USER = { id: 'u-1', email: 'a@example.test', name: 'Asha' } as never;

describe('createCheckoutSession returnUrl (BE-39)', () => {
  beforeAll(() => {
    process.env.FRONTEND_URL = 'https://app.example.com,http://localhost:5173';
  });
  afterAll(() => {
    if (ORIGINAL === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = ORIGINAL;
  });

  it('refuses a foreign returnUrl with RETURN_URL_NOT_ALLOWED before calling Dodo', async () => {
    const { service, dodo, planService } = makeService();

    const err = await rejectionOf(
      service.createCheckoutSession(USER, 'pro', 'https://evil.test/phish'),
    );

    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toEqual(
      expect.objectContaining({ code: 'RETURN_URL_NOT_ALLOWED' }),
    );
    expect(planService.getPlanBySlug).not.toHaveBeenCalled();
    expect(dodo.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('accepts a returnUrl on a configured origin and keeps its query', async () => {
    const { service, dodo } = makeService();

    await service.createCheckoutSession(
      USER,
      'pro',
      'http://localhost:5173/dashboard/billing?tab=plans',
    );

    expect(dodo.createCheckoutSession).toHaveBeenCalledWith(
      expect.objectContaining({
        returnUrl:
          'http://localhost:5173/dashboard/billing?tab=plans&from=checkout',
      }),
    );
  });

  it('defaults to the result page on the primary origin', async () => {
    const { service, dodo } = makeService();

    await service.createCheckoutSession(USER, 'pro');

    expect(dodo.createCheckoutSession).toHaveBeenCalledWith(
      expect.objectContaining({
        returnUrl:
          'https://app.example.com/dashboard/subscriptions/result?from=checkout',
      }),
    );
  });
});
