import { billingConfig } from './billing-config';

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
});
