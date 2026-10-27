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
    Roles: noopDecorator,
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

import { ServiceUnavailableException } from '@nestjs/common';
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
    business: { findUnique: jest.Mock; update: jest.Mock };
    $queryRawUnsafe: jest.Mock;
    $transaction: jest.Mock;
  };
  let auditLogService: { create: jest.Mock };

  beforeEach(() => {
    prisma = {
      business: {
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
      // Settings writes lock the row inside a transaction.
      $queryRawUnsafe: jest.fn().mockResolvedValue([]),
      $transaction: jest.fn((cb: (tx: unknown) => unknown) => cb(prisma)),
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
    expect(prisma.business.update).toHaveBeenCalledTimes(1);
    return prisma.business.update.mock.calls[0][0].data.settings as Record<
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
    // Stored normalised by prepareSettingsChanges (BE-SET-06).
    expect(written.businessHours).toEqual({
      Monday: { open: '09:00', close: '22:00', isClosed: false },
    });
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

  it('an identity save keeps every settings key and only bumps the identity version (BE-SET-02)', async () => {
    await service.update('biz-1', { name: 'Renamed' }, 'user-1');

    const written = settingsWrittenToDb();
    const { versions, ...rest } = written as typeof written & {
      versions: Record<string, number>;
    };
    expect(rest).toEqual(EXISTING_SETTINGS);
    expect(versions).toEqual({ identity: 1 });
  });

  it('a stale identity version is 409 SETTINGS_CONFLICT and nothing is written', async () => {
    await expect(
      service.update(
        'biz-1',
        { name: 'Renamed', expectedVersion: 3 } as never,
        'user-1',
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'SETTINGS_CONFLICT',
        details: { section: 'identity', currentVersion: 0 },
      },
    });
    expect(prisma.business.update).not.toHaveBeenCalled();
  });
});

/**
 * Regression tests for the onboarding create path.
 *
 * `CreateBusinessDto.settings` accepts `businessHours` and `paymentMethods`
 * (they were added to the DTO precisely because `whitelist: true` had been
 * dropping them), but `create()` wrote only timezone/currency/taxRate. So the
 * fields passed validation and were then discarded one layer later, and the
 * onboarding wizard reported success either way.
 */
describe('BusinessService — create persists onboarding settings', () => {
  let service: BusinessService;
  let restaurantCreate: jest.Mock;
  let userUpdateMany: jest.Mock;

  const BASE_DTO = {
    name: 'Acme Foods',
    type: 'restaurant',
    address: { street: '1 Main St', city: 'Pune', country: 'IN' },
    contact: { email: 'owner@acme.test', phone: '9999999999' },
    settings: { timezone: 'Asia/Kolkata', currency: 'INR', taxRate: '5' },
  };

  beforeEach(() => {
    restaurantCreate = jest
      .fn()
      .mockImplementation(({ data }) =>
        Promise.resolve({ id: 'biz-1', slug: 'acme-foods', ...data }),
      );
    userUpdateMany = jest.fn().mockResolvedValue({ count: 1 });

    const prisma = {
      // generateSlug() probes for collisions
      business: { findUnique: jest.fn().mockResolvedValue(null) },
      $transaction: jest
        .fn()
        .mockImplementation((cb: (tx: unknown) => unknown) =>
          cb({
            business: { create: restaurantCreate },
            user: { updateMany: userUpdateMany },
            businessUser: { create: jest.fn().mockResolvedValue({}) },
            auditLog: { create: jest.fn().mockResolvedValue({}) },
            expenseCategory: { createMany: jest.fn().mockResolvedValue({}) },
          }),
        ),
    };

    service = new BusinessService(
      prisma as never,
      {} as never, // cloudinaryService — only reached for base64 logos
      {
        startBusinessPlan: jest.fn().mockResolvedValue({ kind: 'free' }),
      } as never,
      { create: jest.fn().mockResolvedValue(undefined) } as never,
      { get: jest.fn(), set: jest.fn(), del: jest.fn() } as never,
    );
  });

  function settingsWritten(): Record<string, unknown> {
    expect(restaurantCreate).toHaveBeenCalledTimes(1);
    return restaurantCreate.mock.calls[0][0].data.settings as Record<
      string,
      unknown
    >;
  }

  it('persists businessHours and paymentMethods supplied at creation', async () => {
    const businessHours = {
      monday: { open: '09:00', close: '22:00' },
      sunday: { open: '00:00', close: '00:00', isClosed: true },
    };

    await service.create(
      {
        ...BASE_DTO,
        settings: {
          ...BASE_DTO.settings,
          businessHours,
          paymentMethods: ['cash', 'upi'],
        },
      } as never,
      'user-1',
    );

    const written = settingsWritten();
    expect(written.businessHours).toEqual(businessHours);
    expect(written.paymentMethods).toEqual(['cash', 'upi']);
  });

  it('still writes the core three fields', async () => {
    await service.create(BASE_DTO as never, 'user-1');

    expect(settingsWritten()).toMatchObject({
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      taxRate: '5',
    });
  });

  it('an Indian business sent the UTC default is stored on Asia/Kolkata (FY at midnight IST)', async () => {
    await service.create(
      {
        ...BASE_DTO,
        settings: { ...BASE_DTO.settings, timezone: 'UTC' },
      } as never,
      'user-1',
    );
    const data = restaurantCreate.mock.calls[0][0].data;
    expect(data.timezone).toBe('Asia/Kolkata');
    expect(data.settings.timezone).toBe('Asia/Kolkata');
  });

  it('another country keeps the zone it sent, UTC included', async () => {
    await service.create(
      {
        ...BASE_DTO,
        address: { ...BASE_DTO.address, country: 'uk' },
        settings: { ...BASE_DTO.settings, timezone: 'UTC', currency: 'GBP' },
      } as never,
      'user-1',
    );
    expect(restaurantCreate.mock.calls[0][0].data.timezone).toBe('UTC');
  });

  it('an Indian business starts its financial year in April (invoices 2026-27)', async () => {
    await service.create(BASE_DTO as never, 'user-1');
    expect(settingsWritten().tax).toEqual({ financialYearStart: 4 });
  });

  it('another country keeps the calendar-year default and stores no tax block', async () => {
    await service.create(
      {
        ...BASE_DTO,
        address: { ...BASE_DTO.address, country: 'uk' },
        settings: { ...BASE_DTO.settings, currency: 'GBP' },
      } as never,
      'user-1',
    );
    expect(settingsWritten()).not.toHaveProperty('tax');
  });

  it('a new retail business starts with MRP (GST-inclusive) prices (QA ONB-4)', async () => {
    await service.create({ ...BASE_DTO, type: 'retail' } as never, 'user-1');
    expect(settingsWritten().tax).toEqual({
      financialYearStart: 4,
      pricesIncludeTax: true,
    });
  });

  it('a retail business abroad still stores the tax-inclusive choice alone', async () => {
    await service.create(
      {
        ...BASE_DTO,
        type: 'retail',
        address: { ...BASE_DTO.address, country: 'uk' },
        settings: { ...BASE_DTO.settings, currency: 'GBP' },
      } as never,
      'user-1',
    );
    expect(settingsWritten().tax).toEqual({ pricesIncludeTax: true });
  });

  it('a brand outlet follows the brand’s choice over the type default', async () => {
    await service.create({ ...BASE_DTO, type: 'retail' } as never, 'user-1', {
      franchiseId: 'f-1',
      pricesIncludeTax: false,
    });
    expect(settingsWritten().tax).toEqual({ financialYearStart: 4 });
  });

  it('food service never stores pricesIncludeTax (prices stay before GST)', async () => {
    for (const type of ['restaurant', 'cafe', 'bar', 'food_truck']) {
      restaurantCreate.mockClear();
      await service.create({ ...BASE_DTO, type } as never, 'user-1');
      expect(settingsWritten().tax).not.toHaveProperty('pricesIncludeTax');
    }
  });

  it('omits the optional keys entirely when not supplied', async () => {
    await service.create(BASE_DTO as never, 'user-1');

    const written = settingsWritten();
    expect(written).not.toHaveProperty('businessHours');
    expect(written).not.toHaveProperty('paymentMethods');
  });
  it('initialises onboarding state server-side: essentials done, resume at features', async () => {
    await service.create(BASE_DTO as never, 'user-1');

    const data = restaurantCreate.mock.calls[0][0].data;
    expect(data.onboardingState).toEqual({
      currentStepId: 'features',
      furthestStepId: 'features',
      skippedStepIds: [],
      completed: { essentials: true },
      summaries: {},
      selectedFeatures: data.enabledFeatures,
    });
    expect(data.enabledFeatures.length).toBeGreaterThan(0);
    expect(data).not.toHaveProperty('onboardingCompletedAt');
  });

  // BE-12 / AUTH-FR-36: an owner can't be anonymised, so creating a business
  // cancels the creator's pending account deletion in the same transaction.
  it('cancels a pending account deletion for the owner', async () => {
    await service.create(BASE_DTO as never, 'user-1');

    expect(userUpdateMany).toHaveBeenCalledWith({
      where: { id: 'user-1', deletionRequestedAt: { not: null } },
      data: { deletionRequestedAt: null },
    });
  });
});

describe('BusinessService.create: no location limit, first plan row (D6, §3.5)', () => {
  it('creates a further business and opens its plan row inside the transaction', async () => {
    const startBusinessPlan = jest
      .fn()
      .mockResolvedValue({ kind: 'free', reason: 'trial_used' });
    const restaurantCreate = jest
      .fn()
      .mockResolvedValue({ id: 'b-2', name: 'Second', type: 'restaurant' });
    const tx = {
      business: { create: restaurantCreate },
      user: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      businessUser: { create: jest.fn().mockResolvedValue({}) },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      expenseCategory: { createMany: jest.fn().mockResolvedValue({}) },
    };
    const service = new BusinessService(
      {
        business: { findUnique: jest.fn().mockResolvedValue(null) },
        $transaction: jest.fn((cb: (t: unknown) => unknown) => cb(tx)),
      } as never,
      {} as never,
      { startBusinessPlan } as never,
      { create: jest.fn() } as never,
      { get: jest.fn(), set: jest.fn(), del: jest.fn() } as never,
    );
    await service.create(
      {
        name: 'Second',
        type: 'restaurant',
        address: { street: 'x', country: 'IN' },
        contact: { email: 'a@b.test', phone: '1' },
        settings: { timezone: 'Asia/Kolkata', currency: 'INR' },
      } as never,
      'user-1',
    );
    expect(startBusinessPlan).toHaveBeenCalledWith(tx, {
      businessId: 'b-2',
      ownerId: 'user-1',
    });
    expect(tx.auditLog.create.mock.calls[0][0].data.details).toMatchObject({
      plan: 'free',
    });
  });
});

describe('BusinessService — logo upload failures surface', () => {
  const PNG = 'data:image/png;base64,iVBORw0KGgo=';

  function makeService(cloudinary: { uploadImage: jest.Mock }) {
    const prisma = {
      business: {
        // findById() looks up by `id`; generateSlug() probes by `slug` and must
        // see null or it loops forever appending a counter.
        findUnique: jest
          .fn()
          .mockImplementation(({ where }: { where: { id?: string } }) =>
            Promise.resolve(
              where.id
                ? { id: 'biz-1', slug: 'acme', type: 'restaurant' }
                : null,
            ),
          ),
        findFirst: jest.fn().mockResolvedValue({ id: 'biz-1', slug: 'acme' }),
        update: jest
          .fn()
          .mockImplementation(({ data }) =>
            Promise.resolve({ id: 'biz-1', slug: 'acme', ...data }),
          ),
      },
      $transaction: jest
        .fn()
        .mockImplementation((cb: (tx: unknown) => unknown) =>
          cb({
            business: {
              create: jest
                .fn()
                .mockImplementation(({ data }) =>
                  Promise.resolve({ id: 'biz-1', slug: 'acme', ...data }),
                ),
            },
            user: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
            businessUser: { create: jest.fn().mockResolvedValue({}) },
            auditLog: { create: jest.fn().mockResolvedValue({}) },
            expenseCategory: { createMany: jest.fn().mockResolvedValue({}) },
          }),
        ),
    };

    return new BusinessService(
      prisma as never,
      cloudinary as never,
      {
        startBusinessPlan: jest.fn().mockResolvedValue({ kind: 'free' }),
      } as never,
      { create: jest.fn().mockResolvedValue(undefined) } as never,
      { get: jest.fn(), set: jest.fn(), del: jest.fn() } as never,
    );
  }

  const failing = () => ({
    uploadImage: jest
      .fn()
      .mockRejectedValue(new ServiceUnavailableException('upload down')),
  });

  // The regression this guards: both paths used to swallow the error and return
  // 200, so the logo silently vanished and looked like a rendering bug.
  it('propagates the failure on create instead of dropping the logo', async () => {
    const cloudinary = failing();
    const service = makeService(cloudinary);

    await expect(
      service.create(
        {
          name: 'Acme Foods',
          type: 'restaurant',
          logo: PNG,
          address: { street: '1 Main St', city: 'Pune', country: 'IN' },
        } as never,
        'user-1',
      ),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(cloudinary.uploadImage).toHaveBeenCalled();
  });

  it('propagates the failure on update instead of keeping the stale logo', async () => {
    const service = makeService(failing());

    await expect(
      service.update('biz-1', { logo: PNG } as never, 'user-1'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('clears the logo when updateLogo is given an empty string', async () => {
    const cloudinary = { uploadImage: jest.fn() };
    const service = makeService(cloudinary);

    const result = await service.updateLogo('biz-1', '', 'user-1');

    expect(cloudinary.uploadImage).not.toHaveBeenCalled();
    expect(result.logo).toBeNull();
  });
});

/**
 * Regression tests for the business-context cache.
 *
 * `getBusinessContext` caches per user for five minutes, and its payload
 * carries `enabledFeatures` — which the frontend `[slug]` layout uses to decide
 * whether a route is reachable. Nothing invalidated that cache on a feature
 * toggle: `invalidateBusinessCaches` was a no-op that only logged, and neither
 * `enableFeature` nor `disableFeature` called it. So enabling a feature and
 * navigating to it bounced back to the dashboard with `?feature_disabled=...`
 * for up to five minutes, and a hard reload did not help because the staleness
 * was server-side.
 *
 * The cache key is per-user and most stores cannot pattern-delete, so the fix
 * is a generation counter embedded in the key. These tests pin that behaviour.
 */
describe('BusinessService — business-context cache invalidation', () => {
  let service: BusinessService;
  let cache: Map<string, unknown>;
  let cacheManager: { get: jest.Mock; set: jest.Mock; del: jest.Mock };
  let prisma: {
    business: {
      findFirst: jest.Mock;
      findUnique: jest.Mock;
      update: jest.Mock;
    };
    businessUser: { findFirst: jest.Mock };
    subscription: { findMany: jest.Mock };
    subscriptionPlan: { findUnique: jest.Mock };
    user: { findUnique: jest.Mock };
    franchise: { findUnique: jest.Mock };
    franchiseUser: { findFirst: jest.Mock };
  };

  const BUSINESS = {
    id: 'biz-1',
    slug: 'acme',
    type: 'restaurant',
    enabledFeatures: ['pos', 'orders', 'customers'],
  };

  beforeEach(() => {
    // A real store, so a key change is observable rather than asserted on a
    // spy's arguments — the whole point is that the old key stops being read.
    cache = new Map();
    cacheManager = {
      get: jest.fn((k: string) => Promise.resolve(cache.get(k))),
      set: jest.fn((k: string, v: unknown) => {
        cache.set(k, v);
        return Promise.resolve();
      }),
      del: jest.fn((k: string) => {
        cache.delete(k);
        return Promise.resolve();
      }),
    };

    prisma = {
      business: {
        findFirst: jest.fn().mockResolvedValue({ ...BUSINESS }),
        findUnique: jest.fn().mockResolvedValue({
          ...BUSINESS,
          businessUsers: [{ role: 'restaurant_owner' }],
        }),
        update: jest
          .fn()
          .mockImplementation((args: { data: { enabledFeatures: string[] } }) =>
            Promise.resolve({ enabledFeatures: args.data.enabledFeatures }),
          ),
      },
      // The caller's own (active) membership resolves; the owner lookup used
      // for the subscription finds nothing.
      businessUser: {
        findFirst: jest.fn(({ where }: { where: { userId?: string } }) =>
          Promise.resolve(
            where.userId
              ? { id: 'bu-1', role: 'restaurant_owner', permissions: [] }
              : null,
          ),
        ),
      },
      user: { findUnique: jest.fn().mockResolvedValue({ banned: false }) },
      franchise: { findUnique: jest.fn().mockResolvedValue(null) },
      franchiseUser: { findFirst: jest.fn().mockResolvedValue(null) },
      subscription: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 's-1',
            status: 'active',
            source: 'dodo',
            dodoSubscriptionId: 'sub_1',
            cancelAtPeriodEnd: false,
            plan: {
              id: 'p-ent',
              slug: 'enterprise',
              displayName: 'Enterprise',
              maxTeamMembers: -1,
              maxOrdersPerMonth: -1,
            },
            pendingPlan: null,
          },
        ]),
      },
      subscriptionPlan: { findUnique: jest.fn().mockResolvedValue(null) },
      // Feature toggles run in one transaction on the locked row (BE-SET-07).
      $queryRawUnsafe: jest.fn().mockResolvedValue([]),
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      $transaction: jest.fn((cb: (tx: unknown) => unknown) => cb(prisma)),
    } as typeof prisma;

    service = new BusinessService(
      prisma as never,
      {} as never,
      {} as never,
      { create: jest.fn().mockResolvedValue(undefined) } as never,
      cacheManager as never,
    );
  });

  /** Context cache keys currently held, ignoring the generation marker. */
  function contextKeys(): string[] {
    return [...cache.keys()].filter((k) => k.startsWith('biz-ctx:'));
  }

  it('caches a context under a versioned key', async () => {
    await service.getBusinessContext('user-1', 'acme');

    // v0 is the cold-store generation; the suffix is what makes the whole set
    // strandable in one write later.
    expect(contextKeys()).toEqual(['biz-ctx:b4:user-1:acme:v0']);
  });

  it('serves the second call from cache without re-querying', async () => {
    await service.getBusinessContext('user-1', 'acme');
    const afterFirst = prisma.business.findUnique.mock.calls.length;
    await service.getBusinessContext('user-1', 'acme');

    expect(prisma.business.findUnique).toHaveBeenCalledTimes(afterFirst);
  });

  it('strands every cached context when a feature is enabled', async () => {
    await service.getBusinessContext('user-1', 'acme');
    await service.getBusinessContext('user-2', 'acme');
    expect(contextKeys()).toHaveLength(2);

    await service.enableFeature('biz-1', 'user-1', 'inventory');

    // The old entries are still in the store — they expire on their own TTL —
    // but nothing can reach them any more, which is the guarantee that matters
    // when the store cannot pattern-delete a per-user key.
    const beforeRefetch = prisma.business.findUnique.mock.calls.length;
    await service.getBusinessContext('user-1', 'acme');
    expect(contextKeys()).toContain('biz-ctx:b4:user-1:acme:v1');
    expect(prisma.business.findUnique.mock.calls.length).toBeGreaterThan(
      beforeRefetch,
    );
  });

  it('strands them on disable too', async () => {
    const withInventory = {
      ...BUSINESS,
      enabledFeatures: [...BUSINESS.enabledFeatures, 'inventory'],
    };
    prisma.business.findFirst.mockResolvedValue(withInventory);
    // The toggle reads the locked row with findUnique (BE-SET-07).
    prisma.business.findUnique.mockResolvedValue({
      ...withInventory,
      businessUsers: [{ role: 'restaurant_owner' }],
    });

    await service.getBusinessContext('user-1', 'acme');
    await service.disableFeature('biz-1', 'user-1', 'inventory');
    await service.getBusinessContext('user-1', 'acme');

    // A stale cache here would keep the route reachable after the backend had
    // already started refusing its endpoints.
    expect(contextKeys()).toContain('biz-ctx:b4:user-1:acme:v1');
  });

  it('busts the guard cache as well as the context cache', async () => {
    await service.enableFeature('biz-1', 'user-1', 'inventory');

    // `biz-features` is read by BusinessAccessGuard, `biz-ctx` by the frontend
    // route guard. Fixing only one is what produced the original split, where
    // the API accepted the feature and the page still redirected away from it.
    expect(cacheManager.del).toHaveBeenCalledWith('biz-features:v4:biz-1');
    expect(cache.get('biz-ctx-ver:acme')).toBe(1);
  });

  it('leaves other businesses alone', async () => {
    await service.getBusinessContext('user-1', 'other-shop');
    await service.enableFeature('biz-1', 'user-1', 'inventory');

    // The generation is per slug, so one business's toggle must not force every
    // other tenant to re-query.
    expect(cache.get('biz-ctx-ver:other-shop')).toBeUndefined();
    expect(contextKeys()).toContain('biz-ctx:b4:user-1:other-shop:v0');
  });
});

describe('BusinessService.create: warehouse kind (RX-08)', () => {
  const DTO = {
    name: 'Trendz DC',
    type: 'retail',
    address: { street: 'x', country: 'IN' },
    contact: { email: 'a@b.test', phone: '1' },
    settings: { timezone: 'Asia/Kolkata', currency: 'INR' },
  };
  const build = () => {
    const restaurantCreate = jest
      .fn()
      .mockImplementation(({ data }) =>
        Promise.resolve({ id: 'b-9', slug: 'trendz-dc', ...data }),
      );
    const tx = {
      business: { create: restaurantCreate },
      user: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      businessUser: { create: jest.fn().mockResolvedValue({}) },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      expenseCategory: { createMany: jest.fn().mockResolvedValue({}) },
    };
    const prisma = {
      business: { findUnique: jest.fn().mockResolvedValue(null) },
      $transaction: jest.fn((cb: (t: unknown) => unknown) => cb(tx)),
    };
    const service = new BusinessService(
      prisma as never,
      {} as never,
      {
        startBusinessPlan: jest.fn().mockResolvedValue({ kind: 'free' }),
      } as never,
      { create: jest.fn() } as never,
      { get: jest.fn(), set: jest.fn(), del: jest.fn() } as never,
    );
    return { service, prisma, tx, restaurantCreate };
  };

  it('refuses a warehouse outside a franchise, before any write', async () => {
    const m = build();
    await expect(
      m.service.create(
        { ...DTO, businessKind: 'warehouse' } as never,
        'user-1',
      ),
    ).rejects.toMatchObject({
      response: { code: 'WAREHOUSE_NEEDS_FRANCHISE' },
    });
    expect(m.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('creates a warehouse in a franchise with only warehouse features', async () => {
    const m = build();
    await m.service.create(
      { ...DTO, businessKind: 'warehouse' } as never,
      'user-1',
      { franchiseId: 'fr-1' },
    );
    const data = m.restaurantCreate.mock.calls[0][0].data;
    expect(data.businessKind).toBe('warehouse');
    expect(data.franchiseId).toBe('fr-1');
    expect([...data.enabledFeatures].sort()).toEqual(
      ['analytics', 'inventory', 'menu'].sort(),
    );
    expect(data.enabledFeatures).not.toContain('pos');
    expect(m.tx.auditLog.create.mock.calls[0][0].data.details).toMatchObject({
      businessKind: 'warehouse',
    });
  });

  it('a store is the default and keeps the type defaults', async () => {
    const m = build();
    await m.service.create(DTO as never, 'user-1');
    const data = m.restaurantCreate.mock.calls[0][0].data;
    expect(data.businessKind).toBe('store');
    expect(data.enabledFeatures).toEqual(
      expect.arrayContaining(['pos', 'orders', 'customers']),
    );
  });
});
