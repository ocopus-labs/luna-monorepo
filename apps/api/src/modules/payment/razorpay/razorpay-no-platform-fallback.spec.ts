// The SDK is replaced by a recorder: every client remembers the keys it was
// built with, so a test can prove whose account a call went to.
const clients: FakeRazorpay[] = [];
interface FakeRazorpay {
  keyId: string;
  keySecret: string;
  orders: { create: jest.Mock; fetch: jest.Mock };
  payments: {
    fetch: jest.Mock;
    capture: jest.Mock;
    refund: jest.Mock;
    fetchMultipleRefund: jest.Mock;
  };
  qrCode: { create: jest.Mock };
}
jest.mock('razorpay', () => ({
  __esModule: true,
  default: jest
    .fn()
    .mockImplementation((opts: { key_id: string; key_secret: string }) => {
      const client: FakeRazorpay = {
        keyId: opts.key_id,
        keySecret: opts.key_secret,
        orders: {
          create: jest.fn().mockResolvedValue({ id: 'order_1', amount: 50000 }),
          fetch: jest.fn().mockResolvedValue({ id: 'order_1' }),
        },
        payments: {
          fetch: jest.fn().mockResolvedValue({ id: 'pay_1' }),
          capture: jest.fn().mockResolvedValue({ id: 'pay_1' }),
          refund: jest.fn().mockResolvedValue({
            id: `rfnd_${opts.key_id}`,
            status: 'processed',
          }),
          fetchMultipleRefund: jest.fn().mockResolvedValue({ items: [] }),
        },
        qrCode: { create: jest.fn().mockResolvedValue({ id: 'qr_1' }) },
      };
      clients.push(client);
      return client;
    }),
}));
jest.mock('src/modules/payment-credentials', () => ({
  PaymentCredentialsService: class PaymentCredentialsService {},
}));

import crypto from 'crypto';
import { RazorpayService } from './razorpay.service';

/**
 * BE-RZP-20 (D3): a restaurant's customer payments are taken on its OWN
 * Razorpay account or not at all. The platform's `RAZORPAY_*` keys are never
 * used to create, verify or settle a tenant payment; they are read only by the
 * refund-only legacy path behind `RAZORPAY_LEGACY_PLATFORM_REFUNDS=true`.
 */

const PLATFORM_ENV = {
  RAZORPAY_KEY_ID: 'rzp_test_platform',
  RAZORPAY_KEY_SECRET: 'platform_key_secret',
  RAZORPAY_WEBHOOK_SECRET: 'platform_webhook_secret',
};
const BUSINESS_CRED = {
  provider: 'razorpay',
  enabled: true,
  mode: 'test',
  keyId: 'rzp_test_business',
  secretKey: 'business_key_secret',
  webhookSecret: 'business_webhook_secret',
  source: 'business',
};

const hmac = (secret: string, body: string) =>
  crypto.createHmac('sha256', secret).update(body).digest('hex');

function serviceWith(
  env: Record<string, string>,
  credential: Record<string, unknown> | null,
) {
  const credentials = {
    getCredential: jest.fn().mockResolvedValue(credential),
  };
  const config = { get: (k: string) => env[k] };
  const service = new RazorpayService(config as never, credentials as never);
  return { service, credentials };
}

const clientFor = (keyId: string) => clients.find((c) => c.keyId === keyId);
const notConfigured = expect.objectContaining({
  response: expect.objectContaining({ code: 'GATEWAY_NOT_CONFIGURED' }),
});

beforeEach(() => {
  clients.length = 0;
});

describe('RazorpayService: a business without its own credentials', () => {
  // Platform keys present, and even the legacy refund flag on: none of it may
  // create or verify a payment for the business.
  const env = { ...PLATFORM_ENV, RAZORPAY_LEGACY_PLATFORM_REFUNDS: 'true' };

  it('is refused with GATEWAY_NOT_CONFIGURED for every payment-taking call', async () => {
    const { service } = serviceWith(env, null);
    await expect(
      service.createOrderForBusiness('b-1', { amount: 500 }),
    ).rejects.toEqual(notConfigured);
    await expect(
      service.createQrCodeForBusiness('b-1', { amount: 500 }),
    ).rejects.toEqual(notConfigured);
    await expect(
      service.fetchPaymentForBusiness('b-1', 'pay_1'),
    ).rejects.toEqual(notConfigured);
    await expect(
      service.fetchOrderForBusiness('b-1', 'order_1'),
    ).rejects.toEqual(notConfigured);
    await expect(
      service.capturePaymentForBusiness('b-1', 'pay_1', 50000, 'INR'),
    ).rejects.toEqual(notConfigured);
    // The platform client exists (legacy refunds) but was never called.
    const platform = clientFor('rzp_test_platform');
    expect(platform.orders.create).not.toHaveBeenCalled();
    expect(platform.qrCode.create).not.toHaveBeenCalled();
    expect(platform.payments.fetch).not.toHaveBeenCalled();
    expect(platform.payments.capture).not.toHaveBeenCalled();
  });

  it('fails checkout and webhook verification even when signed with the platform secrets', async () => {
    const { service } = serviceWith(env, null);
    const body = 'order_1|pay_1';
    await expect(
      service.verifyPaymentSignatureForBusiness('b-1', {
        razorpay_order_id: 'order_1',
        razorpay_payment_id: 'pay_1',
        razorpay_signature: hmac(PLATFORM_ENV.RAZORPAY_KEY_SECRET, body),
      }),
    ).resolves.toBe(false);
    const event = '{"event":"payment.captured"}';
    await expect(
      service.verifyWebhookSignatureForBusiness(
        'b-1',
        event,
        hmac(PLATFORM_ENV.RAZORPAY_WEBHOOK_SECRET, event),
      ),
    ).resolves.toBe(false);
  });

  it('refuses a credential that did not come from the business itself', async () => {
    const { service } = serviceWith(PLATFORM_ENV, {
      ...BUSINESS_CRED,
      keyId: PLATFORM_ENV.RAZORPAY_KEY_ID,
      secretKey: PLATFORM_ENV.RAZORPAY_KEY_SECRET,
      source: 'platform',
    });
    await expect(
      service.createOrderForBusiness('b-1', { amount: 500 }),
    ).rejects.toEqual(notConfigured);
    expect(clients).toHaveLength(0);
  });
});

describe('RazorpayService: a business with its own credentials', () => {
  it("creates orders and QR codes on the business's account, never the platform's", async () => {
    const { service, credentials } = serviceWith(PLATFORM_ENV, BUSINESS_CRED);
    await service.createOrderForBusiness('b-1', {
      amount: 500,
      receipt: 'R-1',
    });
    await service.createQrCodeForBusiness('b-1', { amount: 500 });

    expect(credentials.getCredential).toHaveBeenCalledWith('b-1', 'razorpay');
    expect(clients.map((c) => c.keyId)).toEqual(['rzp_test_business']);
    const business = clientFor('rzp_test_business');
    expect(business.keySecret).toBe('business_key_secret');
    expect(business.orders.create).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 50000, currency: 'INR' }),
    );
    expect(business.qrCode.create).toHaveBeenCalled();
  });

  it("verifies the checkout signature with the business's key secret only", async () => {
    const { service } = serviceWith(PLATFORM_ENV, BUSINESS_CRED);
    const body = 'order_1|pay_1';
    const verify = (signature: string) =>
      service.verifyPaymentSignatureForBusiness('b-1', {
        razorpay_order_id: 'order_1',
        razorpay_payment_id: 'pay_1',
        razorpay_signature: signature,
      });
    await expect(verify(hmac('business_key_secret', body))).resolves.toBe(true);
    await expect(
      verify(hmac(PLATFORM_ENV.RAZORPAY_KEY_SECRET, body)),
    ).resolves.toBe(false);
  });

  it("verifies webhooks with the business's webhook secret only", async () => {
    const { service } = serviceWith(PLATFORM_ENV, BUSINESS_CRED);
    const event = '{"event":"payment.captured"}';
    await expect(
      service.verifyWebhookSignatureForBusiness(
        'b-1',
        event,
        hmac('business_webhook_secret', event),
      ),
    ).resolves.toBe(true);
    await expect(
      service.verifyWebhookSignatureForBusiness(
        'b-1',
        event,
        hmac(PLATFORM_ENV.RAZORPAY_WEBHOOK_SECRET, event),
      ),
    ).resolves.toBe(false);
  });

  it('a business with keys but no webhook secret verifies no webhook (the platform secret is no stand-in)', async () => {
    const { service } = serviceWith(PLATFORM_ENV, {
      ...BUSINESS_CRED,
      webhookSecret: undefined,
    });
    const event = '{"event":"payment.captured"}';
    await expect(
      service.verifyWebhookSignatureForBusiness(
        'b-1',
        event,
        hmac(PLATFORM_ENV.RAZORPAY_WEBHOOK_SECRET, event),
      ),
    ).resolves.toBe(false);
  });

  it("refunds on the business's account", async () => {
    const { service } = serviceWith(PLATFORM_ENV, BUSINESS_CRED);
    const refund = await service.createRefundForBusiness(
      'b-1',
      'pay_1',
      { amount: 120, currency: 'INR' },
      {
        refund_key: 'k',
      },
    );
    expect(refund.id).toBe('rfnd_rzp_test_business');
    expect(clientFor('rzp_test_business').payments.refund).toHaveBeenCalledWith(
      'pay_1',
      {
        notes: { refund_key: 'k' },
        amount: 12000,
      },
    );
  });
});

describe('RazorpayService: CH-1c amounts in the currency’s smallest unit', () => {
  it.each([
    ['INR', 123.45, 12345],
    ['JPY', 1200, 1200],
    ['KWD', 3.25, 3250],
  ])('%s: order %s → %s, refund the same', async (currency, major, minor) => {
    const { service } = serviceWith(PLATFORM_ENV, BUSINESS_CRED);
    await service.createOrderForBusiness('b-1', {
      amount: major,
      currency,
      receipt: 'R-1',
    });
    await service.createRefundForBusiness('b-1', 'pay_1', {
      amount: major,
      currency,
    });
    const business = clientFor('rzp_test_business')!;
    expect(business.orders.create).toHaveBeenCalledWith(
      expect.objectContaining({ amount: minor, currency }),
    );
    expect(business.payments.refund).toHaveBeenCalledWith('pay_1', {
      notes: {},
      amount: minor,
    });
  });

  it('INR stays exactly ×100 (byte-identical), INR when no currency is given', async () => {
    const { service } = serviceWith(PLATFORM_ENV, BUSINESS_CRED);
    await service.createOrderForBusiness('b-1', { amount: 250.5 });
    await service.createQrCodeForBusiness('b-1', { amount: 99.99 });
    const business = clientFor('rzp_test_business')!;
    expect(business.orders.create).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 25050, currency: 'INR' }),
    );
    expect(business.qrCode.create).toHaveBeenCalledWith(
      expect.objectContaining({ payment_amount: 9999 }),
    );
  });

  it('a full refund (no money) sends no amount', async () => {
    const { service } = serviceWith(PLATFORM_ENV, BUSINESS_CRED);
    await service.createRefundForBusiness('b-1', 'pay_1');
    expect(
      clientFor('rzp_test_business')!.payments.refund,
    ).toHaveBeenCalledWith('pay_1', { notes: {} });
  });

  it('refuses a currency Razorpay cannot charge before calling it', async () => {
    const { service } = serviceWith(PLATFORM_ENV, BUSINESS_CRED);
    await expect(
      service.createOrderForBusiness('b-1', { amount: 10, currency: 'LYD' }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'PAYMENTS_UNAVAILABLE' }),
    });
    expect(
      clientFor('rzp_test_business')!.orders.create,
    ).not.toHaveBeenCalled();
  });
});

describe('RazorpayService: legacy platform refunds', () => {
  const LEGACY_ENV = {
    ...PLATFORM_ENV,
    RAZORPAY_LEGACY_PLATFORM_REFUNDS: 'true',
  };

  it('are off by default: no platform client, refunds without keys are refused', async () => {
    const { service } = serviceWith(PLATFORM_ENV, null);
    expect(service.legacyPlatformRefundsEnabled).toBe(false);
    expect(clients).toHaveLength(0);
    await expect(
      service.createRefundForBusiness('b-1', 'pay_old', {
        amount: 100,
        currency: 'INR',
      }),
    ).rejects.toEqual(notConfigured);
    await expect(
      service.findRefundByKeyForBusiness('b-1', 'pay_old', 'k'),
    ).rejects.toEqual(notConfigured);
  });

  it('stay off when the flag is set but the platform keys are gone', async () => {
    const { service } = serviceWith(
      { RAZORPAY_LEGACY_PLATFORM_REFUNDS: 'true' },
      null,
    );
    expect(service.legacyPlatformRefundsEnabled).toBe(false);
    await expect(
      service.createRefundForBusiness('b-1', 'pay_old', {
        amount: 100,
        currency: 'INR',
      }),
    ).rejects.toEqual(notConfigured);
  });

  it('with the flag on, refund a business without keys on the platform account', async () => {
    const { service } = serviceWith(LEGACY_ENV, null);
    expect(service.legacyPlatformRefundsEnabled).toBe(true);
    await expect(
      service.findRefundByKeyForBusiness('b-1', 'pay_old', 'k'),
    ).resolves.toBeNull();
    const refund = await service.createRefundForBusiness('b-1', 'pay_old', {
      amount: 100,
      currency: 'INR',
    });
    expect(refund.id).toBe('rfnd_rzp_test_platform');
    const platform = clientFor('rzp_test_platform');
    expect(platform.payments.fetchMultipleRefund).toHaveBeenCalledWith(
      'pay_old',
      { count: 100 },
    );
    expect(platform.payments.refund).toHaveBeenCalledWith('pay_old', {
      notes: {},
      amount: 10000,
    });
  });

  it("with the flag on, retry on the platform account only when the business's account doesn't know the payment", async () => {
    const { service } = serviceWith(LEGACY_ENV, BUSINESS_CRED);
    await service.createOrderForBusiness('b-1', { amount: 1 }); // builds the client
    const business = clientFor('rzp_test_business');
    business.payments.refund.mockRejectedValueOnce({
      statusCode: 400,
      error: { description: 'The id provided does not exist' },
    });
    const refund = await service.createRefundForBusiness('b-1', 'pay_old', {
      amount: 100,
      currency: 'INR',
    });
    expect(refund.id).toBe('rfnd_rzp_test_platform');
  });

  it('never retries a transient failure on the platform account', async () => {
    const { service } = serviceWith(LEGACY_ENV, BUSINESS_CRED);
    await service.createOrderForBusiness('b-1', { amount: 1 });
    const business = clientFor('rzp_test_business');
    business.payments.refund.mockRejectedValueOnce({ statusCode: 502 });
    await expect(
      service.createRefundForBusiness('b-1', 'pay_1', {
        amount: 100,
        currency: 'INR',
      }),
    ).rejects.toEqual({ statusCode: 502 });
    expect(
      clientFor('rzp_test_platform').payments.refund,
    ).not.toHaveBeenCalled();
  });

  const NOT_HERE = {
    statusCode: 400,
    error: {
      code: 'BAD_REQUEST_ERROR',
      description: 'The id provided does not exist',
    },
  };
  const withBusinessClient = async () => {
    const ctx = serviceWith(LEGACY_ENV, BUSINESS_CRED);
    await ctx.service.createOrderForBusiness('b-1', { amount: 1 });
    return {
      ...ctx,
      business: clientFor('rzp_test_business'),
      platform: clientFor('rzp_test_platform'),
    };
  };

  it("a real refusal on the business's account is final: the platform is never asked", async () => {
    const { service, business, platform } = await withBusinessClient();
    const refusal = {
      statusCode: 400,
      error: { description: 'The refund amount exceeds the payment' },
    };
    business.payments.refund.mockRejectedValueOnce(refusal);
    await expect(
      service.createRefundForBusiness('b-1', 'pay_1', {
        amount: 100,
        currency: 'INR',
      }),
    ).rejects.toBe(refusal);
    expect(platform.payments.refund).not.toHaveBeenCalled();
  });

  it("the business's error wins when the platform doesn't know the payment either", async () => {
    const { service, business, platform } = await withBusinessClient();
    const businessError = { ...NOT_HERE };
    business.payments.refund.mockRejectedValueOnce(businessError);
    platform.payments.refund.mockRejectedValueOnce({ ...NOT_HERE });
    await expect(
      service.createRefundForBusiness('b-1', 'pay_1', {
        amount: 100,
        currency: 'INR',
      }),
    ).rejects.toBe(businessError);
  });

  it('an unknown platform outcome (5xx) surfaces as itself, never as the earlier definitive 400', async () => {
    const { service, business, platform } = await withBusinessClient();
    business.payments.refund.mockRejectedValueOnce({ ...NOT_HERE });
    const lost = { statusCode: 502 };
    platform.payments.refund.mockRejectedValueOnce(lost);
    await expect(
      service.createRefundForBusiness('b-1', 'pay_old', {
        amount: 100,
        currency: 'INR',
      }),
    ).rejects.toBe(lost);
  });

  it("a platform refusal of a legacy payment surfaces as the platform's refusal", async () => {
    const { service, business, platform } = await withBusinessClient();
    business.payments.refund.mockRejectedValueOnce({ ...NOT_HERE });
    const refusal = {
      statusCode: 400,
      error: { description: 'The payment has been fully refunded already' },
    };
    platform.payments.refund.mockRejectedValueOnce(refusal);
    await expect(
      service.createRefundForBusiness('b-1', 'pay_old', {
        amount: 100,
        currency: 'INR',
      }),
    ).rejects.toBe(refusal);
  });

  it('no keys and the platform does not know the payment: still GATEWAY_NOT_CONFIGURED (keys removed mid-refund stays outcome-unknown)', async () => {
    const { service } = serviceWith(LEGACY_ENV, null);
    clientFor(
      'rzp_test_platform',
    ).payments.fetchMultipleRefund.mockRejectedValueOnce({ ...NOT_HERE });
    await expect(
      service.findRefundByKeyForBusiness('b-1', 'pay_biz', 'k'),
    ).rejects.toEqual(notConfigured);
  });

  it('no keys and a transient platform failure surfaces as the transient failure', async () => {
    const { service } = serviceWith(LEGACY_ENV, null);
    const lost = { statusCode: 503 };
    clientFor('rzp_test_platform').payments.refund.mockRejectedValueOnce(lost);
    await expect(
      service.createRefundForBusiness('b-1', 'pay_old', {
        amount: 100,
        currency: 'INR',
      }),
    ).rejects.toBe(lost);
  });

  it('verify the platform webhook only with the flag on, and only with the platform secret', () => {
    const event = '{"event":"refund.processed"}';
    const off = serviceWith(PLATFORM_ENV, null).service;
    expect(
      off.verifyLegacyPlatformWebhookSignature(
        event,
        hmac(PLATFORM_ENV.RAZORPAY_WEBHOOK_SECRET, event),
      ),
    ).toBe(false);

    const on = serviceWith(LEGACY_ENV, null).service;
    expect(
      on.verifyLegacyPlatformWebhookSignature(
        event,
        hmac(PLATFORM_ENV.RAZORPAY_WEBHOOK_SECRET, event),
      ),
    ).toBe(true);
    expect(
      on.verifyLegacyPlatformWebhookSignature(event, hmac('other', event)),
    ).toBe(false);
    expect(on.verifyLegacyPlatformWebhookSignature(event, '')).toBe(false);
  });
});
