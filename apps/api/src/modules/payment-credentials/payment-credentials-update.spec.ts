jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/common', () => ({
  AuditLogService: class AuditLogService {},
}));
// `invalidateGatewayCaches` dynamic-imports these; keep the SDKs out.
jest.mock('src/modules/payment/gateways/stripe.gateway', () => ({
  StripeGateway: class StripeGateway {},
}));
jest.mock('src/modules/payment/razorpay/razorpay.service', () => ({
  RazorpayService: class RazorpayService {},
}));

import { BadRequestException } from '@nestjs/common';
import { decryptField } from 'src/lib/crypto/field-encryption';
import { PaymentCredentialsService } from './payment-credentials.service';

/**
 * `PUT …/payment-credentials/:provider` (PRD 16 SET-FR-21, BE-SET-06).
 *
 * Contracts: a pasted key is trimmed once, so the value checked is the value
 * stored (and the lastFour shown is the real key's); the mode is what the
 * keys say, so a `rzp_test_` key can never be saved as "live" (a test
 * checkout would otherwise mark real orders paid); secrets are stored
 * encrypted only.
 */

const TEST_KEY = 'a'.repeat(64);
let savedKey: string | undefined;

beforeAll(() => {
  savedKey = process.env.FIELD_ENCRYPTION_KEY;
  process.env.FIELD_ENCRYPTION_KEY = TEST_KEY;
});
afterAll(() => {
  if (savedKey === undefined) delete process.env.FIELD_ENCRYPTION_KEY;
  else process.env.FIELD_ENCRYPTION_KEY = savedKey;
});

const makeMocks = (settings: Record<string, unknown> = {}) => {
  const tx = {
    $queryRawUnsafe: jest.fn().mockResolvedValue([]),
    restaurant: {
      findUnique: jest.fn().mockResolvedValue({ settings }),
      update: jest.fn().mockResolvedValue({}),
    },
  };
  const prisma = {
    restaurant: {
      // getMaskedCredentials after the write.
      findUnique: jest.fn().mockResolvedValue({
        settings,
        franchiseId: null,
        configSource: 'local',
      }),
      update: jest.fn(),
    },
    $transaction: jest.fn((cb: (t: typeof tx) => unknown) => cb(tx)),
  };
  const auditLog = { create: jest.fn().mockResolvedValue(undefined) };
  const moduleRef = { get: jest.fn().mockReturnValue(undefined) };
  const service = new PaymentCredentialsService(
    prisma as any,
    { get: () => undefined } as any,
    auditLog as any,
    moduleRef as any,
  );
  return { service, prisma, tx, auditLog };
};

type Mocks = ReturnType<typeof makeMocks>;

const stored = (m: Mocks, provider: string) => {
  expect(m.tx.restaurant.update).toHaveBeenCalledTimes(1);
  const call = m.tx.restaurant.update.mock.calls[0][0];
  expect(call.where).toEqual({ id: 'r-1' });
  return call.data.settings.paymentCredentials[provider];
};

describe('PaymentCredentialsService.updateCredential', () => {
  it('stores a Razorpay key id trimmed, under the row lock', async () => {
    const m = makeMocks();
    await m.service.updateCredential(
      'r-1',
      'razorpay',
      { keyId: ' rzp_test_abc ', enabled: true },
      'u-1',
    );
    expect(m.tx.$queryRawUnsafe).toHaveBeenCalledWith(
      'SELECT id FROM "restaurants" WHERE id = $1 FOR UPDATE',
      'r-1',
    );
    expect(stored(m, 'razorpay')).toMatchObject({
      keyId: 'rzp_test_abc',
      mode: 'test',
    });
    expect(m.prisma.restaurant.update).not.toHaveBeenCalled();
  });

  it('refuses rzp_test_ with mode "live": 400 CREDENTIAL_MODE_MISMATCH, nothing written or audited', async () => {
    const m = makeMocks();
    const err = await m.service
      .updateCredential(
        'r-1',
        'razorpay',
        { keyId: 'rzp_test_abc', mode: 'live' },
        'u-1',
      )
      .catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toMatchObject({
      code: 'CREDENTIAL_MODE_MISMATCH',
      details: { provider: 'razorpay', keyMode: 'test', mode: 'live' },
    });
    expect(m.tx.restaurant.update).not.toHaveBeenCalled();
    expect(m.prisma.restaurant.update).not.toHaveBeenCalled();
    expect(m.auditLog.create).not.toHaveBeenCalled();
  });

  it('refuses switching the mode to "live" over a stored test key id', async () => {
    const m = makeMocks({
      paymentCredentials: {
        razorpay: { enabled: true, mode: 'test', keyId: 'rzp_test_old' },
      },
    });
    const err = await m.service
      .updateCredential('r-1', 'razorpay', { mode: 'live' }, 'u-1')
      .catch((e) => e);
    expect(err.getResponse()).toMatchObject({
      code: 'CREDENTIAL_MODE_MISMATCH',
    });
    expect(m.tx.restaurant.update).not.toHaveBeenCalled();
  });

  it('takes the mode from an rzp_live_ key when no mode is sent', async () => {
    const m = makeMocks({
      paymentCredentials: { razorpay: { enabled: true, mode: 'test' } },
    });
    await m.service.updateCredential(
      'r-1',
      'razorpay',
      { keyId: 'rzp_live_abc' },
      'u-1',
    );
    expect(stored(m, 'razorpay').mode).toBe('live');
    expect(m.auditLog.create.mock.calls[0][5]).toMatchObject({ mode: 'live' });
  });

  it('encrypts a Stripe secret from the trimmed value, with lastFour from the trimmed value', async () => {
    const m = makeMocks();
    const masked = await m.service.updateCredential(
      'r-1',
      'stripe',
      { secretKey: ' sk_live_x\n', enabled: true },
      'u-1',
    );
    const s = stored(m, 'stripe');
    expect(s.encryptedSecretKey).toEqual(expect.any(String));
    // Ciphertext, not the key itself.
    expect(s.encryptedSecretKey).not.toContain('sk_live_x');
    expect(decryptField(s.encryptedSecretKey)).toBe('sk_live_x');
    expect(s.lastFour).toBe('ve_x');
    expect(s.mode).toBe('live');
    // The secret never reaches the audit log or the response.
    expect(JSON.stringify(m.auditLog.create.mock.calls)).not.toContain(
      'sk_live_x',
    );
    expect(JSON.stringify(masked ?? {})).not.toContain('sk_live_x');
  });

  it('checks the key shape on the trimmed value (a padded valid key passes, a padded wrong one fails)', async () => {
    const ok = makeMocks();
    await expect(
      ok.service.updateCredential(
        'r-1',
        'stripe',
        { publishableKey: '  pk_test_abc  ' },
        'u-1',
      ),
    ).resolves.toBeDefined();
    expect(stored(ok, 'stripe').publishableKey).toBe('pk_test_abc');

    const bad = makeMocks();
    const err = await bad.service
      .updateCredential('r-1', 'stripe', { secretKey: ' pk_live_x ' }, 'u-1')
      .catch((e) => e);
    expect(err.getResponse()).toMatchObject({
      code: 'CREDENTIAL_KEY_INVALID',
      details: { field: 'secretKey' },
    });
    expect(bad.tx.restaurant.update).not.toHaveBeenCalled();
  });
});
