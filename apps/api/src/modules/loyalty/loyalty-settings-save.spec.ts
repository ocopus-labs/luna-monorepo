import { ConflictException } from '@nestjs/common';
import { LoyaltyService } from './loyalty.service';

/**
 * `PUT …/loyalty/settings` (PRD 16 BE-SET-02). Earn and redeem rates are
 * money: two editors must not silently overwrite each other, and the
 * concurrency fields must never be stored inside `settings.loyalty`.
 */

const makeMocks = (settings: Record<string, unknown> = {}) => {
  const tx = {
    $queryRawUnsafe: jest.fn().mockResolvedValue([]),
    restaurant: {
      findUnique: jest.fn().mockResolvedValue({ settings }),
      update: jest.fn().mockResolvedValue({}),
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    restaurant: { findUnique: jest.fn(), update: jest.fn() },
    $transaction: jest.fn((cb: (t: typeof tx) => unknown) => cb(tx)),
  };
  const service = new LoyaltyService(prisma as any);
  return { service, prisma, tx };
};

type Mocks = ReturnType<typeof makeMocks>;

const written = (m: Mocks) => {
  expect(m.tx.restaurant.update).toHaveBeenCalledTimes(1);
  const call = m.tx.restaurant.update.mock.calls[0][0];
  expect(call.where).toEqual({ id: 'r-1' });
  return call.data.settings;
};

describe('LoyaltyService.updateSettings', () => {
  it('writes under the row lock, bumps versions.loyalty only and returns the version', async () => {
    const m = makeMocks({
      currency: 'INR',
      loyalty: { enabled: false },
      versions: { loyalty: 1, upi: 9 },
    });
    const res = await m.service.updateSettings('r-1', { enabled: true }, 'u-1');
    expect(m.tx.$queryRawUnsafe).toHaveBeenCalledWith(
      'SELECT id FROM "restaurants" WHERE id = $1 FOR UPDATE',
      'r-1',
    );
    const s = written(m);
    expect(s.versions).toEqual({ loyalty: 2, upi: 9 });
    expect(s.currency).toBe('INR');
    expect(s.loyalty.enabled).toBe(true);
    expect(m.tx.auditLog.create).toHaveBeenCalledTimes(1);
    expect(m.prisma.restaurant.update).not.toHaveBeenCalled();
    expect(res.version).toBe(2);
  });

  it('refuses a stale expectedVersion with 409 SETTINGS_CONFLICT, nothing written', async () => {
    const m = makeMocks({ versions: { loyalty: 6 } });
    const err = await m.service
      .updateSettings('r-1', { enabled: true, expectedVersion: 5 }, 'u-1')
      .catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(err.getResponse()).toMatchObject({
      code: 'SETTINGS_CONFLICT',
      details: { section: 'loyalty', currentVersion: 6 },
    });
    expect(m.tx.restaurant.update).not.toHaveBeenCalled();
    expect(m.tx.auditLog.create).not.toHaveBeenCalled();
  });

  it('never stores version or expectedVersion inside loyalty, even when a client round-trips `version`', async () => {
    const m = makeMocks({ versions: { loyalty: 6 } });
    const res = await m.service.updateSettings(
      'r-1',
      { enabled: true, expectedVersion: 6, version: 6 } as any,
      'u-1',
    );
    const s = written(m);
    expect(s.loyalty).not.toHaveProperty('expectedVersion');
    expect(s.loyalty).not.toHaveProperty('version');
    expect(s.versions.loyalty).toBe(7);
    expect(
      m.tx.auditLog.create.mock.calls[0][0].data.details.changes,
    ).not.toHaveProperty('expectedVersion');
    expect(res.version).toBe(7);
    expect(res).not.toHaveProperty('expectedVersion');
  });
});
