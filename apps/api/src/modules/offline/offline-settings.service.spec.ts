import { OfflineSettingsService } from './offline-settings.service';

const BIZ = 'biz-1';

function setup(settings: Record<string, unknown> = {}) {
  let stored: Record<string, unknown> = { ...settings };
  const prisma: any = {
    restaurant: {
      findUnique: jest.fn(async ({ where }) =>
        where.id === BIZ ? { settings: stored, currency: 'INR' } : null,
      ),
      update: jest.fn(async ({ data }) => {
        stored = data.settings;
        return {};
      }),
    },
    $queryRawUnsafe: jest.fn(async () => []),
    auditLog: { create: jest.fn(async () => ({})) },
  };
  prisma.$transaction = jest.fn(async (cb: (tx: unknown) => unknown) =>
    cb(prisma),
  );
  const emitter = { emit: jest.fn() };
  const service = new OfflineSettingsService(prisma, emitter as any);
  return { service, prisma, emitter, stored: () => stored };
}

describe('OfflineSettingsService', () => {
  it('reads the defaults with the version and currency', async () => {
    const { service } = setup();
    expect(await service.get(BIZ)).toEqual({
      enabled: true,
      windowHours: 72,
      cashPerPeriod: 50_000,
      upiPerTxn: 10_000,
      tenders: ['cash', 'card_terminal', 'upi_unverified'],
      approveMaxPct: 50,
      approveMaxPerOrder: 2_000,
      approvePerPeriod: 10_000,
      currency: 'INR',
      version: 0,
    });
    await expect(service.get('other')).rejects.toMatchObject({
      response: { code: 'BUSINESS_NOT_FOUND' },
    });
  });

  it('saves a partial change under the row lock, bumps the version, audits the diff and announces it', async () => {
    const { service, prisma, emitter, stored } = setup({
      versions: { tax: 4 },
      tax: { regime: 'gst_india' },
    });
    const res = await service.update(
      BIZ,
      {
        windowHours: 120,
        tenders: ['upi_unverified', 'cash'],
        expectedVersion: 0,
      },
      'u-owner',
    );
    expect(res).toMatchObject({
      windowHours: 120,
      tenders: ['cash', 'upi_unverified'],
      cashPerPeriod: 50_000,
      version: 1,
    });
    expect(prisma.$queryRawUnsafe).toHaveBeenCalledWith(
      expect.stringContaining('FOR UPDATE'),
      BIZ,
    );
    // Other sections untouched.
    expect(stored()).toMatchObject({
      tax: { regime: 'gst_india' },
      versions: { tax: 4, offline: 1 },
      offline: { windowHours: 120 },
    });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        restaurantId: BIZ,
        userId: 'u-owner',
        action: 'offline.settings_updated',
        details: {
          changes: {
            windowHours: { from: 72, to: 120 },
            tenders: {
              from: ['cash', 'card_terminal', 'upi_unverified'],
              to: ['cash', 'upi_unverified'],
            },
          },
        },
      }),
    });
    expect(emitter.emit).toHaveBeenCalledTimes(1);
  });

  it('refuses a stale version with 409 SETTINGS_CONFLICT', async () => {
    const { service, prisma } = setup({
      versions: { offline: 3 },
      offline: { windowHours: 48 },
    });
    await expect(
      service.update(BIZ, { windowHours: 24, expectedVersion: 2 }, 'u-owner'),
    ).rejects.toMatchObject({ response: { code: 'SETTINGS_CONFLICT' } });
    expect(prisma.restaurant.update).not.toHaveBeenCalled();
  });
});
