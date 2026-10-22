/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- hand-built Prisma mock */
import { ConflictException } from '@nestjs/common';
import { LoyaltyService } from './loyalty.service';

/**
 * `PUT …/loyalty/settings` (PRD 16 BE-SET-02, D7). Earn and redeem rates are
 * money: two editors must not silently overwrite each other, the concurrency
 * fields must never be stored inside `settings.loyalty`, and only the known
 * fields are stored: tiers live in `loyalty_tiers` now, so an old client's
 * `tiers` / `tierMultipliers` never reach settings. Turning the programme on
 * seeds the default tiers (inside the same transaction) when there are none.
 */

const makeMocks = (settings: Record<string, unknown> = {}, tierCount = 0) => {
  const tx = {
    $queryRawUnsafe: jest.fn().mockResolvedValue([]),
    restaurant: {
      findUnique: jest.fn().mockResolvedValue({ settings }),
      update: jest.fn().mockResolvedValue({}),
    },
    loyaltyTier: {
      count: jest.fn().mockResolvedValue(tierCount),
      createMany: jest.fn().mockResolvedValue({ count: 3 }),
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    restaurant: { findUnique: jest.fn(), update: jest.fn() },
    loyaltyTier: { count: jest.fn(), createMany: jest.fn() },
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

const KNOWN_KEYS = [
  'enabled',
  'minimumRedemption',
  'pointsExpiryDays',
  'pointsPerUnit',
  'redemption',
  'redemptionRate',
  'showOnGuestPages',
];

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
    expect(m.tx.loyaltyTier.createMany).not.toHaveBeenCalled();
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

  it('stores only the known fields: tiers / tierMultipliers (sent or already stored) are dropped', async () => {
    const m = makeMocks({
      loyalty: {
        enabled: true,
        pointsPerUnit: 2,
        tiers: [{ name: 'gold', minPoints: 500 }],
        tierMultipliers: { gold: 1.5 },
        legacyFlag: true,
      },
    });
    await m.service.updateSettings(
      'r-1',
      {
        redemptionRate: 0.25,
        tiers: [{ name: 'platinum', minPoints: 0 }],
        tierMultipliers: { platinum: 9 },
        somethingElse: 'x',
      } as any,
      'u-1',
    );
    const s = written(m);
    expect(Object.keys(s.loyalty).sort()).toEqual(KNOWN_KEYS);
    expect(s.loyalty).toMatchObject({
      enabled: true,
      pointsPerUnit: 2, // kept from what was stored
      redemptionRate: 0.25,
    });
    const changes = m.tx.auditLog.create.mock.calls[0][0].data.details.changes;
    expect(changes).not.toHaveProperty('tiers');
    expect(changes).not.toHaveProperty('tierMultipliers');
  });

  it('merges redemption {enabled, maxPctOfBill, oncePerDay} field by field', async () => {
    const m = makeMocks({
      loyalty: {
        enabled: true,
        redemption: { enabled: false, maxPctOfBill: 30, oncePerDay: true },
      },
    });
    const res = await m.service.updateSettings(
      'r-1',
      { redemption: { maxPctOfBill: 40 } },
      'u-1',
    );
    const s = written(m);
    expect(s.loyalty.redemption).toEqual({
      enabled: false,
      maxPctOfBill: 40,
      oncePerDay: true,
    });
    expect(res.redemption).toEqual(s.loyalty.redemption);
  });

  it('"show points on guest pages" (CX13): stored, versioned and audited; kept when omitted', async () => {
    const m = makeMocks({
      loyalty: { enabled: true },
      versions: { loyalty: 4 },
    });
    const res = await m.service.updateSettings(
      'r-1',
      { showOnGuestPages: false, expectedVersion: 4 },
      'u-1',
    );
    const s = written(m);
    expect(s.loyalty.showOnGuestPages).toBe(false);
    expect(s.versions.loyalty).toBe(5);
    expect(res.showOnGuestPages).toBe(false);
    expect(
      m.tx.auditLog.create.mock.calls[0][0].data.details.changes,
    ).toMatchObject({ showOnGuestPages: false });

    const kept = makeMocks({
      loyalty: { enabled: true, showOnGuestPages: false },
    });
    await kept.service.updateSettings('r-1', { pointsPerUnit: 2 }, 'u-1');
    expect(written(kept).loyalty.showOnGuestPages).toBe(false);

    const fresh = makeMocks({ loyalty: { enabled: true } });
    await fresh.service.updateSettings('r-1', { pointsPerUnit: 2 }, 'u-1');
    expect(written(fresh).loyalty.showOnGuestPages).toBe(true);
  });

  it('fills redemption from the defaults when none was stored', async () => {
    const m = makeMocks({ loyalty: { enabled: true } });
    await m.service.updateSettings(
      'r-1',
      { redemption: { oncePerDay: true } },
      'u-1',
    );
    expect(written(m).loyalty.redemption).toEqual({
      enabled: true,
      maxPctOfBill: 50,
      oncePerDay: true,
    });
  });

  it('pointsExpiryDays: null switches expiry off; omitted keeps it', async () => {
    const off = makeMocks({
      loyalty: { enabled: true, pointsExpiryDays: 365 },
    });
    await off.service.updateSettings('r-1', { pointsExpiryDays: null }, 'u-1');
    expect(written(off).loyalty.pointsExpiryDays).toBeNull();

    const kept = makeMocks({
      loyalty: { enabled: true, pointsExpiryDays: 365 },
    });
    await kept.service.updateSettings('r-1', { pointsPerUnit: 2 }, 'u-1');
    expect(written(kept).loyalty.pointsExpiryDays).toBe(365);
  });

  it('enabling a programme with no tiers seeds Silver 0 / Gold 2,000 / Platinum 5,000 through tx', async () => {
    const m = makeMocks({ loyalty: { enabled: false } }, 0);
    await m.service.updateSettings('r-1', { enabled: true }, 'u-1');

    expect(m.tx.loyaltyTier.count).toHaveBeenCalledWith({
      where: { restaurantId: 'r-1' },
    });
    expect(m.tx.loyaltyTier.createMany).toHaveBeenCalledTimes(1);
    const { data } = m.tx.loyaltyTier.createMany.mock.calls[0][0];
    expect(data.map((t: any) => [t.name, t.minPoints, t.restaurantId])).toEqual(
      [
        ['Silver', 0, 'r-1'],
        ['Gold', 2000, 'r-1'],
        ['Platinum', 5000, 'r-1'],
      ],
    );
    expect(m.prisma.loyaltyTier.createMany).not.toHaveBeenCalled();
  });

  it('does not reseed when tiers exist, nor when the programme stays off', async () => {
    const existing = makeMocks({ loyalty: { enabled: false } }, 3);
    await existing.service.updateSettings('r-1', { enabled: true }, 'u-1');
    expect(existing.tx.loyaltyTier.createMany).not.toHaveBeenCalled();

    const off = makeMocks({ loyalty: { enabled: false } }, 0);
    await off.service.updateSettings('r-1', { pointsPerUnit: 2 }, 'u-1');
    expect(off.tx.loyaltyTier.count).not.toHaveBeenCalled();
    expect(off.tx.loyaltyTier.createMany).not.toHaveBeenCalled();
  });
});
