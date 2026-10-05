jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/common', () => ({
  AuditLogService: class AuditLogService {},
}));

import { PaymentCredentialsService } from './payment-credentials.service';

/**
 * ORD-15: a business without its own Stripe/Razorpay keys must not take
 * customer payments on the platform's merchant account. Only an explicit
 * platform-collect deployment (PAYMENTS_ALLOW_PLATFORM_COLLECT=true) opts back
 * in. Dodo (platform billing) keeps its env fallback.
 */

const ENV: Record<string, string> = {
  STRIPE_SECRET_KEY: 'sk_test_platform',
  RAZORPAY_KEY_ID: 'rzp_test_platform',
  RAZORPAY_KEY_SECRET: 'platform_secret',
  DODO_API_KEY: 'dodo_platform',
};

function serviceWith(env: Record<string, string>) {
  const prisma = {
    restaurant: {
      findUnique: jest.fn().mockResolvedValue({
        settings: {},
        franchiseId: null,
        configSource: 'local',
      }),
    },
  };
  const config = { get: (k: string) => env[k] };
  return new PaymentCredentialsService(
    prisma as never,
    config as never,
    {} as never,
    {} as never,
  );
}

describe('PaymentCredentialsService platform fallback (ORD-15)', () => {
  it('returns no Stripe / Razorpay credentials for a business without its own keys', async () => {
    const service = serviceWith(ENV);
    await expect(service.getCredential('r-1', 'stripe')).resolves.toBeNull();
    await expect(service.getCredential('r-1', 'razorpay')).resolves.toBeNull();
    const masked = await service.getMaskedCredentials('r-1');
    expect(masked.find((c) => c.provider === 'stripe')).toMatchObject({
      enabled: false,
      source: 'none',
    });
  });

  it('keeps the platform fallback for Dodo (platform billing)', async () => {
    const service = serviceWith(ENV);
    await expect(service.getCredential('r-1', 'dodo')).resolves.toMatchObject({
      source: 'platform',
    });
  });

  it('an explicit platform-collect deployment opts back in', async () => {
    const service = serviceWith({
      ...ENV,
      PAYMENTS_ALLOW_PLATFORM_COLLECT: 'true',
    });
    await expect(service.getCredential('r-1', 'stripe')).resolves.toMatchObject(
      {
        source: 'platform',
        secretKey: 'sk_test_platform',
      },
    );
  });
});
