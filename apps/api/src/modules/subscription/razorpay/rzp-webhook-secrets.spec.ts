import {
  FAKE_RZP_WEBHOOK_SECRET,
  rzpWebhookSecrets,
} from './rzp-webhook-secrets';

describe('rzpWebhookSecrets', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
  });
  beforeEach(() => {
    delete process.env.RZP_BILLING_WEBHOOK_SECRET;
    delete process.env.RZP_BILLING_KEY_ID;
    delete process.env.DODO_API_KEY;
    process.env.BILLING_GATEWAY = 'fake';
  });

  it('the fake gateway accepts its well-known secret outside production', () => {
    process.env.NODE_ENV = 'development';
    expect(rzpWebhookSecrets().current).toBe(FAKE_RZP_WEBHOOK_SECRET);
  });

  it('never in production, even with BILLING_ALLOW_FAKE: the box needs its own secret', () => {
    process.env.NODE_ENV = 'production';
    process.env.BILLING_ALLOW_FAKE = '1';
    expect(rzpWebhookSecrets().current).toBeNull();
    process.env.RZP_BILLING_WEBHOOK_SECRET = 'own-secret';
    expect(rzpWebhookSecrets().current).toBe('own-secret');
  });
});
