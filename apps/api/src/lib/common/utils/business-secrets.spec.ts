import { withoutSecrets } from './business-settings.util';

/**
 * BE-SET-05: business responses never carry `settings.paymentCredentials`
 * (encrypted gateway secrets). The masked `GET …/payment-credentials` is the
 * only way to read them.
 */
describe('withoutSecrets', () => {
  const row = {
    id: 'b-1',
    name: 'Acme',
    settings: {
      timezone: 'Asia/Kolkata',
      versions: { identity: 2 },
      paymentCredentials: {
        razorpay: { encryptedSecretKey: 'v1:abc', lastFour: '4242' },
      },
    },
  };

  it('drops paymentCredentials and keeps every other settings key', () => {
    const out = withoutSecrets(row);
    expect(out.settings).toEqual({
      timezone: 'Asia/Kolkata',
      versions: { identity: 2 },
    });
    expect(JSON.stringify(out)).not.toContain('encryptedSecretKey');
    expect(out.name).toBe('Acme');
  });

  it('does not mutate the row it was given', () => {
    withoutSecrets(row);
    expect(row.settings.paymentCredentials).toBeDefined();
  });

  it('passes rows without credentials and non-objects through unchanged', () => {
    const plain = { id: 'b-2', settings: { timezone: 'UTC' } };
    expect(withoutSecrets(plain)).toBe(plain);
    expect(withoutSecrets(null)).toBeNull();
    expect(withoutSecrets({ id: 'b-3' })).toEqual({ id: 'b-3' });
  });
});
