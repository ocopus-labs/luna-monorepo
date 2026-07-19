/**
 * `business.service.ts` imports `src/lib/common`, whose decorator barrel
 * re-exports `@thallesp/nestjs-better-auth` — an ESM-only package using
 * `import.meta`, which ts-jest cannot downlevel to CJS. Jest ESM mode would
 * fix it globally; until then this stub keeps the import chain loadable.
 * The decorators are metadata-only and unreachable from the paths under test.
 */
jest.mock('@thallesp/nestjs-better-auth', () => {
  const noopDecorator = () => () => undefined;
  return {
    AllowAnonymous: noopDecorator,
    OptionalAuth: noopDecorator,
    Session: noopDecorator,
    AuthGuard: class {},
    AuthService: class {},
    AuthModule: class {},
  };
});

// Same reason — the guards barrel pulls in `better-auth/node`, also ESM-only.
jest.mock('better-auth/node', () => ({
  fromNodeHeaders: () => new Headers(),
  toNodeHandler: () => () => undefined,
}));

import { BusinessService } from './business.service';

/**
 * Regression tests for the `settings` JSON blob.
 *
 * `Restaurant.settings` is shared by several features — payment credentials,
 * loyalty config, GST/VAT config and legal identifiers all live in the same
 * column as timezone/currency/taxRate. `update()` used to assign a fresh
 * object containing only the three fields it knew about, which erased
 * everything else every time the general settings form was saved.
 */
describe('BusinessService — settings merge', () => {
  const EXISTING_SETTINGS = {
    timezone: 'Asia/Kolkata',
    currency: 'INR',
    taxRate: '5',
    // Written by other surfaces, absent from UpdateBusinessDto:
    paymentCredentials: { upiId: 'shop@okhdfcbank', verified: true },
    tiers: [{ name: 'Silver', minPoints: 0 }],
    pointsPerUnit: 1,
    gstConfig: { regime: 'regular', registrationNumber: '29ABCDE1234F1Z5' },
    legalName: 'Acme Foods Pvt Ltd',
  };

  let service: BusinessService;
  let prisma: {
    restaurant: { findUnique: jest.Mock; update: jest.Mock };
  };
  let auditLogService: { create: jest.Mock };

  beforeEach(() => {
    prisma = {
      restaurant: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'biz-1',
          slug: 'acme',
          type: 'restaurant',
          settings: EXISTING_SETTINGS,
        }),
        update: jest
          .fn()
          .mockImplementation(({ data }) =>
            Promise.resolve({ id: 'biz-1', slug: 'acme', ...data }),
          ),
      },
    };
    auditLogService = { create: jest.fn().mockResolvedValue(undefined) };

    service = new BusinessService(
      prisma as never,
      {} as never, // cloudinaryService — not reached by these paths
      {} as never, // usageTrackingService — only used by create()
      auditLogService as never,
      { get: jest.fn(), set: jest.fn(), del: jest.fn() } as never,
    );
  });

  function settingsWrittenToDb(): Record<string, unknown> {
    expect(prisma.restaurant.update).toHaveBeenCalledTimes(1);
    return prisma.restaurant.update.mock.calls[0][0].data.settings as Record<
      string,
      unknown
    >;
  }

  it('preserves payment credentials when saving general settings', async () => {
    await service.update(
      'biz-1',
      { settings: { timezone: 'Asia/Kolkata', currency: 'INR' } },
      'user-1',
    );

    expect(settingsWrittenToDb().paymentCredentials).toEqual(
      EXISTING_SETTINGS.paymentCredentials,
    );
  });

  it('preserves loyalty and tax configuration written by other surfaces', async () => {
    await service.update(
      'biz-1',
      { settings: { currency: 'USD' } } as never,
      'user-1',
    );

    const written = settingsWrittenToDb();
    expect(written.tiers).toEqual(EXISTING_SETTINGS.tiers);
    expect(written.pointsPerUnit).toBe(1);
    expect(written.gstConfig).toEqual(EXISTING_SETTINGS.gstConfig);
    expect(written.legalName).toBe('Acme Foods Pvt Ltd');
  });

  it('still applies the incoming values on top of the existing blob', async () => {
    await service.update(
      'biz-1',
      { settings: { currency: 'USD', taxRate: '12' } } as never,
      'user-1',
    );

    const written = settingsWrittenToDb();
    expect(written.currency).toBe('USD');
    expect(written.taxRate).toBe('12');
    // Untouched incoming field keeps its stored value rather than becoming undefined.
    expect(written.timezone).toBe('Asia/Kolkata');
  });

  it('persists business hours and payment methods', async () => {
    const businessHours = { Monday: { open: '09:00', close: '22:00' } };

    await service.update(
      'biz-1',
      {
        settings: { businessHours, paymentMethods: ['cash', 'card'] },
      } as never,
      'user-1',
    );

    const written = settingsWrittenToDb();
    expect(written.businessHours).toEqual(businessHours);
    expect(written.paymentMethods).toEqual(['cash', 'card']);
  });

  it('does not fall back to "0" and wipe a stored tax rate', async () => {
    await service.update(
      'biz-1',
      { settings: { currency: 'INR' } } as never,
      'user-1',
    );

    expect(settingsWrittenToDb().taxRate).toBe('5');
  });

  it('leaves settings untouched when the payload has none', async () => {
    await service.update('biz-1', { name: 'Renamed' }, 'user-1');

    expect(
      prisma.restaurant.update.mock.calls[0][0].data.settings,
    ).toBeUndefined();
  });
});
