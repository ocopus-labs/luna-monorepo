jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/common', () => ({
  AuditLogService: class AuditLogService {},
}));

import { BadRequestException } from '@nestjs/common';
import {
  PaymentCredentialsService,
  assertCredentialKeyShapes,
  credentialKeyMode,
  evaluatePaymentsReadiness,
} from './payment-credentials.service';
import type { MaskedPaymentCredential } from './interfaces/payment-credentials.interface';

/**
 * Payments readiness (PRD 16 SET-FR-20/41, BE-SET-03): whether a business
 * can take online payment, and why not. Online ordering and QR prepayment
 * saves are gated on this, so a wrong "ready" would let a store take orders
 * whose payments are never confirmed (no webhook secret = no settlement).
 */

const NO_UPI = { platformCollect: false, upiEnabled: false, upiVpa: '' };

const cred = (
  provider: 'razorpay' | 'stripe',
  over: Partial<MaskedPaymentCredential> = {},
): MaskedPaymentCredential => ({
  provider,
  enabled: true,
  mode: 'live',
  hasSecretKey: true,
  hasWebhookSecret: true,
  lastVerifiedAt: '2026-10-01T00:00:00.000Z',
  source: 'business',
  ...over,
});

const gatewayOf = (
  r: ReturnType<typeof evaluatePaymentsReadiness>,
  p: 'razorpay' | 'stripe',
) => r.gateways.find((g) => g.provider === p);

describe('evaluatePaymentsReadiness', () => {
  it('is ready when a gateway is enabled with a secret and a webhook secret', () => {
    const r = evaluatePaymentsReadiness([cred('stripe')], NO_UPI);
    expect(r).toMatchObject({
      ready: true,
      status: 'ready',
      activeProvider: 'stripe',
    });
    expect(gatewayOf(r, 'stripe')).toMatchObject({ ready: true, issues: [] });
  });

  it('is not ready without the webhook secret: status webhook_secret_missing', () => {
    const r = evaluatePaymentsReadiness(
      [cred('razorpay', { hasWebhookSecret: false })],
      NO_UPI,
    );
    expect(r).toMatchObject({
      ready: false,
      status: 'webhook_secret_missing',
      activeProvider: null,
    });
    expect(gatewayOf(r, 'razorpay').issues).toContain('webhook_secret_missing');
  });

  it('reports secret_missing and disabled for the nearest gateway', () => {
    expect(
      evaluatePaymentsReadiness(
        [cred('stripe', { hasSecretKey: false })],
        NO_UPI,
      ).status,
    ).toBe('secret_missing');
    expect(
      evaluatePaymentsReadiness([cred('stripe', { enabled: false })], NO_UPI)
        .status,
    ).toBe('disabled');
    expect(evaluatePaymentsReadiness([], NO_UPI)).toMatchObject({
      ready: false,
      status: 'not_configured',
    });
  });

  it('treats test_mode and not_verified as warnings: ready stays true', () => {
    const r = evaluatePaymentsReadiness(
      [cred('stripe', { mode: 'test', lastVerifiedAt: undefined })],
      NO_UPI,
    );
    expect(r.ready).toBe(true);
    expect(r.status).toBe('ready');
    const g = gatewayOf(r, 'stripe');
    expect(g.ready).toBe(true);
    expect(g.issues).toEqual(['test_mode', 'not_verified']);
  });

  it('counts a platform credential as ready only when the masked view says it has both secrets', () => {
    const notReady = evaluatePaymentsReadiness(
      [
        cred('stripe', {
          source: 'platform',
          lastVerifiedAt: undefined,
          hasWebhookSecret: false,
        }),
      ],
      { ...NO_UPI, platformCollect: true },
    );
    expect(notReady.ready).toBe(false);
    expect(notReady.status).toBe('webhook_secret_missing');

    const ready = evaluatePaymentsReadiness(
      [cred('stripe', { source: 'platform', lastVerifiedAt: undefined })],
      { ...NO_UPI, platformCollect: true },
    );
    expect(ready.ready).toBe(true);
    expect(ready.platformCollect).toBe(true);
    // Platform keys are never "unverified" business keys.
    expect(gatewayOf(ready, 'stripe').issues).not.toContain('not_verified');
  });

  it('prefers Razorpay when both gateways are ready', () => {
    const r = evaluatePaymentsReadiness(
      [cred('stripe'), cred('razorpay')],
      NO_UPI,
    );
    expect(r.activeProvider).toBe('razorpay');
  });

  it('falls back to Stripe when Razorpay is not ready', () => {
    const r = evaluatePaymentsReadiness(
      [cred('razorpay', { hasWebhookSecret: false }), cred('stripe')],
      NO_UPI,
    );
    expect(r.activeProvider).toBe('stripe');
    expect(r.ready).toBe(true);
  });

  it('UPI is ready only when enabled with a VPA', () => {
    const on = (upiEnabled: boolean, upiVpa: string) =>
      evaluatePaymentsReadiness([], {
        platformCollect: false,
        upiEnabled,
        upiVpa,
      }).upi;
    expect(on(true, 'shop@okhdfc')).toEqual({
      enabled: true,
      hasVpa: true,
      ready: true,
    });
    expect(on(true, '   ').ready).toBe(false);
    expect(on(false, 'shop@okhdfc').ready).toBe(false);
  });

  it('qrPaymentPath is UPI ready OR the platform order checkout; a business gateway does not count', () => {
    const upiOnly = evaluatePaymentsReadiness([], {
      platformCollect: false,
      upiEnabled: true,
      upiVpa: 'shop@okhdfc',
    });
    expect(upiOnly.ready).toBe(false);
    expect(upiOnly.qrPaymentPath).toBe(true);

    const gatewayOnly = evaluatePaymentsReadiness([cred('razorpay')], NO_UPI);
    expect(gatewayOnly.ready).toBe(true);
    expect(gatewayOnly.qrPaymentPath).toBe(false);

    const checkout = evaluatePaymentsReadiness([], {
      ...NO_UPI,
      qrCheckout: true,
    });
    expect(checkout.qrCheckout).toBe(true);
    expect(checkout.qrPaymentPath).toBe(true);

    const neither = evaluatePaymentsReadiness(
      [cred('razorpay', { hasWebhookSecret: false })],
      { platformCollect: false, upiEnabled: true, upiVpa: '' },
    );
    expect(neither.qrPaymentPath).toBe(false);
  });

  it('test keys block readiness when the deployment says so (production), and only then', () => {
    const testKeys = [cred('razorpay', { mode: 'test' })];
    const dev = evaluatePaymentsReadiness(testKeys, NO_UPI);
    expect(dev.ready).toBe(true);
    expect(dev.gateways[0].issues).toContain('test_mode');

    const prod = evaluatePaymentsReadiness(testKeys, {
      ...NO_UPI,
      testModeBlocks: true,
    });
    expect(prod.ready).toBe(false);
    expect(prod.status).toBe('test_mode');
    expect(prod.testModeBlocks).toBe(true);
    expect(prod.activeProvider).toBeNull();

    const live = evaluatePaymentsReadiness(
      [cred('razorpay', { mode: 'live' })],
      { ...NO_UPI, testModeBlocks: true },
    );
    expect(live.ready).toBe(true);
  });
});

describe('credentialKeyMode', () => {
  it.each([
    ['razorpay', { keyId: 'rzp_live_abc' }, 'live'],
    ['razorpay', { keyId: 'rzp_test_abc' }, 'test'],
    ['stripe', { secretKey: 'sk_live_1', publishableKey: 'pk_test_1' }, 'live'],
    ['stripe', { publishableKey: 'pk_test_1' }, 'test'],
    ['stripe', { secretKey: 'rk_live_1' }, 'live'],
    ['stripe', {}, null],
  ])('%s %j → %s', (provider, keys, mode) => {
    expect(credentialKeyMode(provider as any, keys)).toBe(mode);
  });
});

describe('PaymentCredentialsService.getMaskedCredentials', () => {
  const PLATFORM_ENV: Record<string, string> = {
    PAYMENTS_ALLOW_PLATFORM_COLLECT: 'true',
    STRIPE_SECRET_KEY: 'sk_test_platformSECRET9876',
    STRIPE_PUBLISHABLE_KEY: 'pk_test_platform',
    STRIPE_WEBHOOK_SECRET: 'whsec_platform',
    RAZORPAY_KEY_ID: 'rzp_test_platform',
    RAZORPAY_KEY_SECRET: 'platformRZPsecret1234',
    RAZORPAY_WEBHOOK_SECRET: 'rzp_whsec',
    DODO_API_KEY: 'dodo_platform_key_long_enough',
  };

  const serviceWith = (
    env: Record<string, string>,
    settings: Record<string, unknown> = {},
  ) => {
    const prisma = {
      restaurant: {
        findUnique: jest.fn().mockResolvedValue({
          settings,
          franchiseId: null,
          configSource: 'local',
        }),
      },
    };
    const config = { get: (k: string) => env[k] };
    return new PaymentCredentialsService(
      prisma as any,
      config as any,
      {} as any,
      {} as any,
    );
  };

  it('never lists dodo (platform billing), even with a stored dodo credential', async () => {
    const masked = await serviceWith(PLATFORM_ENV, {
      paymentCredentials: {
        dodo: { enabled: true, mode: 'live', encryptedSecretKey: 'x' },
      },
    }).getMaskedCredentials('r-1');
    expect(masked.map((m) => m.provider).sort()).toEqual([
      'razorpay',
      'stripe',
    ]);
  });

  it('never returns secretKeyLastFour for a platform-sourced credential', async () => {
    const masked = await serviceWith(PLATFORM_ENV).getMaskedCredentials('r-1');
    for (const m of masked) {
      expect(m.source).toBe('platform');
      expect(m.hasSecretKey).toBe(true);
      expect(m.secretKeyLastFour).toBeUndefined();
    }
    // And no part of the platform secret leaks anywhere in the payload.
    const json = JSON.stringify(masked);
    expect(json).not.toContain('9876');
    expect(json).not.toContain('1234');
    expect(json).not.toContain('platformSECRET');
  });

  it("returns the business's own lastFour for a business credential", async () => {
    const masked = await serviceWith(PLATFORM_ENV, {
      paymentCredentials: {
        stripe: {
          enabled: true,
          mode: 'live',
          encryptedSecretKey: 'enc',
          encryptedWebhookSecret: 'enc',
          lastFour: '4242',
        },
      },
    }).getMaskedCredentials('r-1');
    expect(masked.find((m) => m.provider === 'stripe')).toMatchObject({
      source: 'business',
      secretKeyLastFour: '4242',
    });
  });
});

describe('assertCredentialKeyShapes', () => {
  const refusal = (fn: () => void) => {
    try {
      fn();
    } catch (e) {
      expect(e).toBeInstanceOf(BadRequestException);
      return (e as BadRequestException).getResponse() as Record<string, any>;
    }
    throw new Error('expected a BadRequestException');
  };

  it('refuses a Stripe publishable key pasted as the secret key', () => {
    expect(
      refusal(() =>
        assertCredentialKeyShapes('stripe', { secretKey: 'pk_live_x' }),
      ),
    ).toMatchObject({
      code: 'CREDENTIAL_KEY_INVALID',
      details: { field: 'secretKey', provider: 'stripe' },
    });
  });

  it('refuses a Stripe key as a Razorpay key id', () => {
    expect(
      refusal(() =>
        assertCredentialKeyShapes('razorpay', { keyId: 'pk_test' }),
      ),
    ).toMatchObject({
      code: 'CREDENTIAL_KEY_INVALID',
      details: { field: 'keyId', provider: 'razorpay' },
    });
  });

  it('refuses a non-whsec Stripe webhook secret', () => {
    expect(
      refusal(() =>
        assertCredentialKeyShapes('stripe', { webhookSecret: 'sk_live_abc' }),
      ),
    ).toMatchObject({ details: { field: 'webhookSecret' } });
  });

  it('accepts a restricted key (rk_live_) as the Stripe secret key', () => {
    expect(() =>
      assertCredentialKeyShapes('stripe', { secretKey: 'rk_live_abc' }),
    ).not.toThrow();
  });

  it('skips blank values (blank means keep / clear)', () => {
    expect(() =>
      assertCredentialKeyShapes('stripe', {
        secretKey: '',
        publishableKey: '',
        webhookSecret: '',
      }),
    ).not.toThrow();
    expect(() =>
      assertCredentialKeyShapes('razorpay', { keyId: '' }),
    ).not.toThrow();
  });

  it('accepts a key whose mode disagrees with the selected mode (warned in the UI)', () => {
    expect(() =>
      assertCredentialKeyShapes('stripe', {
        mode: 'test',
        secretKey: 'sk_live_abc',
        publishableKey: 'pk_live_abc',
      }),
    ).not.toThrow();
    expect(() =>
      assertCredentialKeyShapes('razorpay', {
        mode: 'live',
        keyId: 'rzp_test_abc',
      }),
    ).not.toThrow();
  });

  it('accepts well-formed keys for both providers', () => {
    expect(() =>
      assertCredentialKeyShapes('stripe', {
        publishableKey: 'pk_test_1',
        secretKey: 'sk_test_1',
        webhookSecret: 'whsec_1',
      }),
    ).not.toThrow();
    expect(() =>
      assertCredentialKeyShapes('razorpay', {
        keyId: 'rzp_live_1',
        secretKey: 'anything',
      }),
    ).not.toThrow();
  });
});
