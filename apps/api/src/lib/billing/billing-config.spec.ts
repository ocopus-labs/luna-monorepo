import { billingConfig, liveBillingKeysConfigured } from './billing-config';

describe('billingConfig', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
  });

  it('defaults answer the open Dodo questions conservatively', () => {
    delete process.env.BILLING_PRICES_TAX_EXCLUSIVE;
    delete process.env.DODO_MERCHANT_OF_RECORD;
    const cfg = billingConfig();
    expect(cfg).toMatchObject({
      perSubscriptionTaxId: true,
      merchantOfRecord: true,
      // Plans v2 prices exclude GST: "+ 18% GST" by default.
      pricesTaxExclusive: true,
      pastDueGraceDays: 7,
      trialDays: 14,
      // Razorpay takes new checkouts by default (Dodo only when asked).
      gateway: 'razorpay',
      fakeRefused: false,
    });
  });

  it('the fake gateway is e2e only: refused (and flagged) under production', () => {
    process.env.BILLING_GATEWAY = 'fake';
    process.env.NODE_ENV = 'development';
    expect(billingConfig()).toMatchObject({
      gateway: 'fake',
      fakeRefused: false,
    });
    process.env.NODE_ENV = 'production';
    expect(billingConfig()).toMatchObject({
      gateway: 'razorpay',
      fakeRefused: true,
    });
  });

  it('BILLING_DODO_FAKE keeps Dodo rows on the fake next to real Razorpay, never in production', () => {
    process.env.BILLING_GATEWAY = 'razorpay';
    process.env.BILLING_DODO_FAKE = '1';
    process.env.NODE_ENV = 'development';
    expect(billingConfig()).toMatchObject({
      gateway: 'razorpay',
      razorpayCheckout: true,
      dodoFake: true,
      fakeRefused: false,
    });
    process.env.NODE_ENV = 'production';
    expect(billingConfig()).toMatchObject({
      gateway: 'razorpay',
      dodoFake: false,
      fakeRefused: true,
    });
  });

  it('BILLING_ALLOW_FAKE lets the fakes run under production (preview boxes), and only when set', () => {
    process.env.NODE_ENV = 'production';
    process.env.BILLING_GATEWAY = 'razorpay';
    process.env.BILLING_DODO_FAKE = '1';
    process.env.BILLING_ALLOW_FAKE = '0';
    expect(billingConfig()).toMatchObject({
      dodoFake: false,
      fakeRefused: true,
    });
    process.env.BILLING_ALLOW_FAKE = '1';
    expect(billingConfig()).toMatchObject({
      gateway: 'razorpay',
      dodoFake: true,
      fakeRefused: false,
    });
    process.env.BILLING_GATEWAY = 'fake';
    delete process.env.BILLING_DODO_FAKE;
    expect(billingConfig()).toMatchObject({
      gateway: 'fake',
      dodoFake: true,
      fakeRefused: false,
    });
    delete process.env.BILLING_ALLOW_FAKE;
    expect(billingConfig()).toMatchObject({
      gateway: 'razorpay',
      dodoFake: false,
      fakeRefused: true,
    });
  });

  it('BILLING_ALLOW_FAKE is ignored next to a key that moves real money', () => {
    process.env.NODE_ENV = 'production';
    process.env.BILLING_ALLOW_FAKE = '1';
    process.env.BILLING_GATEWAY = 'razorpay';
    process.env.BILLING_DODO_FAKE = '1';
    delete process.env.DODO_API_KEY;
    process.env.RZP_BILLING_KEY_ID = 'rzp_live_abc';
    expect(liveBillingKeysConfigured()).toBe(true);
    expect(billingConfig()).toMatchObject({
      dodoFake: false,
      fakeRefused: true,
    });
    // Razorpay test keys are fine (the preview's setup)...
    process.env.RZP_BILLING_KEY_ID = 'rzp_test_abc';
    expect(billingConfig()).toMatchObject({
      dodoFake: true,
      fakeRefused: false,
    });
    // ...a live-mode Dodo key is not.
    process.env.DODO_API_KEY = 'dodo-key';
    process.env.DODO_TEST_MODE = 'false';
    expect(billingConfig()).toMatchObject({
      dodoFake: false,
      fakeRefused: true,
    });
    process.env.DODO_TEST_MODE = 'true';
    expect(billingConfig()).toMatchObject({
      dodoFake: true,
      fakeRefused: false,
    });
  });

  it('Dodo rows use the real Dodo only when neither fake is asked for', () => {
    delete process.env.BILLING_DODO_FAKE;
    process.env.NODE_ENV = 'development';
    process.env.BILLING_GATEWAY = 'razorpay';
    expect(billingConfig().dodoFake).toBe(false);
    process.env.BILLING_GATEWAY = 'fake';
    expect(billingConfig().dodoFake).toBe(true);
  });
});
