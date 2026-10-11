import {
  fromUnix,
  isRzpPlanId,
  maskRzpMethod,
  rzpPlanAmountPaise,
  rzpPlanAmountPaiseFor,
  rzpPlanMatches,
  rzpStateRank,
  signRzpCheckout,
  signRzpWebhook,
  trialConversionStartAt,
  verifyRzpCheckoutSignature,
  verifyRzpWebhookSignature,
} from './rzp-billing';
import { rzpBillingBootProblems, billingConfig } from './billing-config';

/** Money path (billing-razorpay brief §5, §6, §10): pure helpers. */
describe('Razorpay webhook signatures (§10)', () => {
  const body = '{"event":"subscription.charged","payload":{}}';
  const current = 'whsec_current_0123456789';
  const previous = 'whsec_previous_9876543210';

  it('accepts the HMAC-SHA256 of the raw body with the current secret', () => {
    expect(
      verifyRzpWebhookSignature(body, signRzpWebhook(body, current), {
        current,
      }),
    ).toBe('current');
  });

  it('rejects a bad signature, a re-serialised body, and no signature', () => {
    const sig = signRzpWebhook(body, current);
    expect(
      verifyRzpWebhookSignature(
        body,
        sig.replace(/^./, sig[0] === 'a' ? 'b' : 'a'),
        { current },
      ),
    ).toBeNull();
    // A parsed-and-restringified body is a different body: never verified.
    const reformatted = JSON.stringify(JSON.parse(body), null, 1);
    expect(verifyRzpWebhookSignature(reformatted, sig, { current })).toBeNull();
    expect(verifyRzpWebhookSignature(body, undefined, { current })).toBeNull();
    expect(verifyRzpWebhookSignature(body, 'short', { current })).toBeNull();
    expect(verifyRzpWebhookSignature(undefined, sig, { current })).toBeNull();
  });

  it('accepts the previous secret during a rotation, and only then', () => {
    const old = signRzpWebhook(body, previous);
    expect(verifyRzpWebhookSignature(body, old, { current, previous })).toBe(
      'previous',
    );
    expect(verifyRzpWebhookSignature(body, old, { current })).toBeNull();
  });

  it('fails closed with no secret configured', () => {
    expect(
      verifyRzpWebhookSignature(body, signRzpWebhook(body, current), {
        current: null,
      }),
    ).toBeNull();
  });

  it('upper-case hex verifies (header case is not the secret)', () => {
    const sig = signRzpWebhook(body, current).toUpperCase();
    expect(verifyRzpWebhookSignature(body, sig, { current })).toBe('current');
  });
});

describe('Checkout.js handler signature (BE-RZP-06)', () => {
  it('is HMAC(payment_id|subscription_id) with the key secret', () => {
    const sig = signRzpCheckout('pay_1', 'sub_1', 'key_secret');
    expect(
      verifyRzpCheckoutSignature({
        paymentId: 'pay_1',
        subscriptionId: 'sub_1',
        signature: sig,
        keySecret: 'key_secret',
      }),
    ).toBe(true);
    // Swapped ids, another subscription, another secret: all fail.
    expect(
      verifyRzpCheckoutSignature({
        paymentId: 'sub_1',
        subscriptionId: 'pay_1',
        signature: sig,
        keySecret: 'key_secret',
      }),
    ).toBe(false);
    expect(
      verifyRzpCheckoutSignature({
        paymentId: 'pay_1',
        subscriptionId: 'sub_2',
        signature: sig,
        keySecret: 'key_secret',
      }),
    ).toBe(false);
    expect(
      verifyRzpCheckoutSignature({
        paymentId: 'pay_1',
        subscriptionId: 'sub_1',
        signature: sig,
        keySecret: 'other',
      }),
    ).toBe(false);
    expect(
      verifyRzpCheckoutSignature({
        paymentId: 'pay_1',
        subscriptionId: 'sub_1',
        signature: sig,
        keySecret: null,
      }),
    ).toBe(false);
  });
});

describe('trial conversion start (D5)', () => {
  const now = new Date('2026-10-20T10:00:00Z');
  it('starts at the trial end when at least 24 h are left', () => {
    const end = new Date('2026-10-21T10:00:00Z');
    expect(trialConversionStartAt(end, now, 24)).toEqual(end);
  });
  it('charges now with less than 24 h left, or no trial', () => {
    expect(
      trialConversionStartAt(new Date('2026-10-21T09:59:59Z'), now, 24),
    ).toBeNull();
    expect(
      trialConversionStartAt(new Date('2026-10-19T00:00:00Z'), now, 24),
    ).toBeNull();
    expect(trialConversionStartAt(null, now, 24)).toBeNull();
  });
});

describe('Razorpay plan amounts (D2: price x 1.18)', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
  });

  it('Starter, Growth and Pro debit 352.82, 824.82 and 1,414.82', () => {
    delete process.env.BILLING_PRICES_TAX_EXCLUSIVE;
    delete process.env.BILLING_GST_RATE_PERCENT;
    expect(rzpPlanAmountPaise(29900)).toBe(35282);
    expect(rzpPlanAmountPaise(69900)).toBe(82482);
    expect(rzpPlanAmountPaise(119900)).toBe(141482);
    expect(rzpPlanAmountPaiseFor({ priceMonthly: '699.00' }, 'month')).toBe(
      82482,
    );
    // Pro yearly stays under the ₹15,000 e-mandate limit.
    expect(
      rzpPlanAmountPaiseFor(
        { priceMonthly: '1199', priceYearly: '11990' },
        'year',
      ),
    ).toBe(1414820);
  });

  it('a GST-inclusive product debits the price as it is', () => {
    process.env.BILLING_PRICES_TAX_EXCLUSIVE = 'false';
    expect(rzpPlanAmountPaise(69900)).toBe(69900);
  });

  it('matches a Razorpay plan on period, interval, amount and currency', () => {
    const want = {
      interval: 'month' as const,
      amountPaise: 82482,
      currency: 'INR',
    };
    expect(
      rzpPlanMatches(
        { period: 'monthly', interval: 1, amountPaise: 82482, currency: 'inr' },
        want,
      ),
    ).toBe(true);
    expect(
      rzpPlanMatches(
        { period: 'monthly', interval: 1, amountPaise: 82483, currency: 'INR' },
        want,
      ),
    ).toBe(false);
    expect(
      rzpPlanMatches(
        { period: 'monthly', interval: 3, amountPaise: 82482, currency: 'INR' },
        want,
      ),
    ).toBe(false);
    expect(
      rzpPlanMatches(
        { period: 'yearly', interval: 1, amountPaise: 82482, currency: 'INR' },
        want,
      ),
    ).toBe(false);
    expect(isRzpPlanId('plan_00000000000001')).toBe(true);
    expect(isRzpPlanId('plan_short')).toBe(false);
  });
});

describe('state rank, unix time and the masked method', () => {
  it('ranks later states higher (same-second tie-break)', () => {
    expect(rzpStateRank('halted')).toBeGreaterThan(rzpStateRank('active'));
    expect(rzpStateRank('cancelled')).toBeGreaterThan(rzpStateRank('halted'));
    expect(rzpStateRank('active')).toBeGreaterThan(
      rzpStateRank('authenticated'),
    );
  });
  it('reads unix seconds', () => {
    expect(fromUnix(1_793_000_000)?.toISOString()).toBe(
      '2026-10-26T07:33:20.000Z',
    );
    expect(fromUnix(0)).toBeNull();
    expect(fromUnix(null)).toBeNull();
  });
  it('never shows a full VPA or card number', () => {
    expect(maskRzpMethod({ method: 'upi', vpa: 'rohit@okhdfc' }).masked).toBe(
      'UPI · r***@okhdfc',
    );
    expect(
      maskRzpMethod({
        method: 'card',
        card: { network: 'Visa', last4: '4242' },
      }).masked,
    ).toBe('Visa ·· 4242');
    expect(maskRzpMethod({ method: 'emandate', bank: 'HDFC' }).masked).toBe(
      'eMandate · HDFC',
    );
    expect(maskRzpMethod({}).method).toBeNull();
  });
});

describe('Razorpay keys and mode (§10, BE-RZP-22)', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
  });
  const keys = (id: string, extra: Record<string, string> = {}) => {
    delete process.env.RZP_BILLING_ALLOW_TEST_KEYS;
    delete process.env.BILLING_GATEWAY;
    process.env.RZP_BILLING_KEY_ID = id;
    process.env.RZP_BILLING_KEY_SECRET = 'secret-value';
    Object.assign(process.env, extra);
  };

  it('refuses live keys outside production, always', () => {
    keys('rzp_live_ABCDEF123456', { RZP_BILLING_ALLOW_TEST_KEYS: 'true' });
    const problems = rzpBillingBootProblems({ production: false });
    expect(problems.join(' ')).toMatch(/LIVE key/);
    // The message never carries the key.
    expect(problems.join(' ')).not.toContain('ABCDEF123456');
    expect(rzpBillingBootProblems({ production: true })).toEqual([]);
  });

  it('test keys need RZP_BILLING_ALLOW_TEST_KEYS=true, in production too', () => {
    keys('rzp_test_ABCDEF123456');
    expect(rzpBillingBootProblems({ production: false }).join(' ')).toMatch(
      /ALLOW_TEST_KEYS/,
    );
    expect(rzpBillingBootProblems({ production: true }).join(' ')).toMatch(
      /ALLOW_TEST_KEYS/,
    );
    process.env.RZP_BILLING_ALLOW_TEST_KEYS = 'true';
    expect(rzpBillingBootProblems({ production: false })).toEqual([]);
    expect(rzpBillingBootProblems({ production: true })).toEqual([]);
  });

  it('refuses an unknown key id and a key without its secret', () => {
    keys('key_123');
    expect(rzpBillingBootProblems({ production: false }).join(' ')).toMatch(
      /not a Razorpay key id/,
    );
    keys('rzp_test_ABCDEF123456', { RZP_BILLING_ALLOW_TEST_KEYS: 'true' });
    delete process.env.RZP_BILLING_KEY_SECRET;
    expect(rzpBillingBootProblems({ production: false }).join(' ')).toMatch(
      /KEY_SECRET/,
    );
  });

  it('BILLING_GATEWAY=razorpay needs the keys and the webhook secret', () => {
    delete process.env.RZP_BILLING_KEY_ID;
    delete process.env.RZP_BILLING_KEY_SECRET;
    delete process.env.RZP_BILLING_WEBHOOK_SECRET;
    process.env.BILLING_GATEWAY = 'razorpay';
    const p = rzpBillingBootProblems({ production: false }).join(' ');
    expect(p).toMatch(/RZP_BILLING_KEY_ID/);
    expect(p).toMatch(/RZP_BILLING_WEBHOOK_SECRET/);
  });

  it('gateway selection: razorpay and the fake both take new checkouts; fake never in production', () => {
    process.env.BILLING_GATEWAY = 'razorpay';
    expect(billingConfig()).toMatchObject({
      gateway: 'razorpay',
      razorpayCheckout: true,
    });
    process.env.BILLING_GATEWAY = 'fake';
    process.env.NODE_ENV = 'test';
    expect(billingConfig()).toMatchObject({
      gateway: 'fake',
      razorpayCheckout: true,
    });
    process.env.NODE_ENV = 'production';
    expect(billingConfig()).toMatchObject({
      gateway: 'razorpay',
      razorpayCheckout: true,
      fakeRefused: true,
    });
    delete process.env.BILLING_GATEWAY;
    process.env.NODE_ENV = 'test';
    expect(billingConfig()).toMatchObject({
      gateway: 'razorpay',
      razorpayCheckout: true,
    });
  });
});
