/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await, @typescript-eslint/no-unsafe-return -- hand-built Prisma mocks */
// `business.service.ts` imports `src/lib/common`, whose decorator barrel
// re-exports ESM-only Better Auth packages ts-jest cannot load (see
// business.service.spec.ts). The decorators are unreachable from these paths.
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
jest.mock('better-auth/node', () => ({
  fromNodeHeaders: () => new Headers(),
  toNodeHandler: () => () => undefined,
}));

import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { BusinessService } from './business.service';

/**
 * CH-3 characterisation: pins what `BusinessService` does today on the
 * branches the Code Health split moves (create defaults and its transaction
 * steps, slug collisions, the identity/address/contact update, the type
 * change's feature revalidation, the currency change's catalog bump, plan
 * enable rules, the type-change preview and the access lookups). Written
 * against the pre-refactor code; every test must pass before and after.
 */

const CORE = ['pos', 'orders', 'customers', 'analytics'];

/** A live paid subscription row for `resolveEntitlement`, or none (FREE). */
const subscriptionRows = (plan?: string) =>
  plan
    ? [
        {
          id: 's-1',
          status: 'active',
          source: 'dodo',
          dodoSubscriptionId: 'sub_1',
          cancelAtPeriodEnd: false,
          plan: {
            id: `p-${plan}`,
            slug: plan,
            displayName: plan,
            maxTeamMembers: -1,
            maxOrdersPerMonth: -1,
          },
          pendingPlan: null,
        },
      ]
    : [];

const cacheMock = () => ({
  get: jest.fn().mockResolvedValue(undefined),
  set: jest.fn().mockResolvedValue(undefined),
  del: jest.fn().mockResolvedValue(undefined),
});

const refusal = async (p: Promise<unknown>) => {
  const err = await p.then(
    () => {
      throw new Error('expected a refusal');
    },
    (e) => e,
  );
  return {
    err,
    body: (err as BadRequestException).getResponse() as Record<string, any>,
  };
};

// ── create ──────────────────────────────────────────────────────────────

const CREATE_DTO = {
  name: 'Acme Foods',
  type: 'restaurant',
  address: { street: '1 Main St', city: 'Pune', country: 'IN' },
  contact: { email: 'owner@acme.test', phone: '9999999999' },
  settings: { timezone: 'Asia/Kolkata', currency: 'INR', taxRate: '5' },
};

const makeCreate = (opts: { takenSlugs?: string[] } = {}) => {
  const order: string[] = [];
  const taken = new Set(opts.takenSlugs ?? []);
  const log =
    <T>(name: string, value: T) =>
    (...args: any[]): Promise<any> => {
      order.push(name);
      return Promise.resolve(
        typeof value === 'function' ? (value as any)(...args) : value,
      );
    };
  const tx = {
    business: {
      create: jest.fn(
        log('business.create', ({ data }: any) => ({ id: 'biz-1', ...data })),
      ),
    },
    user: { updateMany: jest.fn(log('user.updateMany', { count: 0 })) },
    businessUser: { create: jest.fn(log('businessUser.create', {})) },
    auditLog: { create: jest.fn(log('auditLog.create', {})) },
    expenseCategory: { createMany: jest.fn(log('expenseCategory', {})) },
  };
  const prisma = {
    business: {
      findUnique: jest.fn(({ where }: any) =>
        Promise.resolve(taken.has(where.slug) ? { id: 'other' } : null),
      ),
    },
    $transaction: jest.fn(async (cb: (t: typeof tx) => unknown) => {
      order.push('tx:start');
      const out = await cb(tx);
      order.push('tx:commit');
      return out;
    }),
  };
  const startBusinessPlan = jest.fn(
    log('startBusinessPlan', { kind: 'trial' }),
  );
  const cloudinary = {
    uploadImage: jest.fn().mockResolvedValue({ url: 'https://cdn/logo.png' }),
  };
  const cache = cacheMock();
  cache.del.mockImplementation(log('cache.del', undefined));
  const emitter = { emit: jest.fn(() => order.push('emit')) };
  const service = new BusinessService(
    prisma as any,
    cloudinary as any,
    { startBusinessPlan } as any,
    { create: jest.fn() } as any,
    cache as any,
    emitter as any,
  );
  return {
    service,
    prisma,
    tx,
    cloudinary,
    cache,
    emitter,
    order,
    startBusinessPlan,
  };
};

const createdData = (m: ReturnType<typeof makeCreate>) =>
  m.tx.business.create.mock.calls[0][0].data;

describe('CH-3 create: defaults per business type', () => {
  it.each([
    ['restaurant', undefined],
    ['cafe', undefined],
    ['bar', undefined],
    ['retail', { financialYearStart: 4, pricesIncludeTax: true }],
  ])('%s in India stores tax %j', async (type, retailTax) => {
    const m = makeCreate();
    await m.service.create({ ...CREATE_DTO, type } as any, 'owner-1');
    const tax = createdData(m).settings.tax;
    expect(tax).toEqual(retailTax ?? { financialYearStart: 4 });
  });

  it('a franchise outlet copies the brand’s pricesIncludeTax=false over the retail default', async () => {
    const m = makeCreate();
    await m.service.create(
      { ...CREATE_DTO, type: 'retail' } as any,
      'owner-1',
      {
        franchiseId: 'fr-1',
        pricesIncludeTax: false,
      },
    );
    expect(createdData(m).settings.tax).toEqual({ financialYearStart: 4 });
  });

  it('a franchise outlet copies the brand’s pricesIncludeTax=true onto a restaurant', async () => {
    const m = makeCreate();
    await m.service.create(CREATE_DTO as any, 'owner-1', {
      franchiseId: 'fr-1',
      pricesIncludeTax: true,
    });
    expect(createdData(m).settings.tax).toEqual({
      financialYearStart: 4,
      pricesIncludeTax: true,
    });
  });

  it('writes the full row: address, contact, info, settings, columns, status', async () => {
    const m = makeCreate();
    await m.service.create(
      {
        ...CREATE_DTO,
        description: 'Best dosa',
        subType: 'qsr',
        address: {
          street: '1 Main St',
          country: 'IN',
          postalCode: '411001',
          lat: 18.5,
          lng: 73.8,
        },
        contact: { email: 'o@a.test', phone: '1', website: 'https://a.test' },
        settings: {
          timezone: 'Asia/Kolkata',
          currency: 'INR',
          serviceCharge: 0,
          palette: 'ocean',
        },
      } as any,
      'owner-1',
    );
    const data = createdData(m);
    expect(data).toMatchObject({
      name: 'Acme Foods',
      slug: 'acme-foods',
      type: 'restaurant',
      businessKind: 'store',
      description: 'Best dosa',
      ownerId: 'owner-1',
      address: {
        street: '1 Main St',
        city: '',
        state: '',
        country: 'IN',
        postalCode: '411001',
        coordinates: { lat: 18.5, lng: 73.8 },
      },
      contact: { email: 'o@a.test', phone: '1', website: 'https://a.test' },
      currency: 'INR',
      timezone: 'Asia/Kolkata',
      status: 'active',
    });
    // subType comes from dto.subType.
    expect(data.businessInfo).toEqual({ type: 'restaurant', subType: 'qsr' });
    expect(data.settings).toEqual({
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      taxRate: '0',
      tax: { financialYearStart: 4 },
      serviceCharge: 0,
      palette: 'ocean',
    });
    expect(data).not.toHaveProperty('franchiseId');
    expect(data.enabledFeatures).toEqual(expect.arrayContaining(CORE));
  });

  it('a missing coordinate pair stores null coordinates and a null website', async () => {
    const m = makeCreate();
    await m.service.create(
      {
        ...CREATE_DTO,
        address: { street: 'x', country: 'IN', lat: 18.5 },
      } as any,
      'owner-1',
    );
    const data = createdData(m);
    expect(data.address.coordinates).toBeNull();
    expect(data.contact.website).toBeNull();
  });

  it('uploads a base64 logo and stores the URL; a plain URL is stored as is', async () => {
    const m = makeCreate();
    await m.service.create(
      { ...CREATE_DTO, logo: 'data:image/png;base64,AAAA' } as any,
      'owner-1',
    );
    expect(m.cloudinary.uploadImage).toHaveBeenCalledWith(
      'data:image/png;base64,AAAA',
      'business-logos',
    );
    expect(createdData(m).logo).toBe('https://cdn/logo.png');

    const m2 = makeCreate();
    await m2.service.create(
      { ...CREATE_DTO, logo: 'https://x/logo.png' } as any,
      'owner-1',
    );
    expect(m2.cloudinary.uploadImage).not.toHaveBeenCalled();
    expect(createdData(m2).logo).toBe('https://x/logo.png');
  });

  it('a franchise outlet is linked atomically as a company outlet with manager access', async () => {
    const m = makeCreate();
    const inTx = jest.fn().mockResolvedValue(undefined);
    await m.service.create(CREATE_DTO as any, 'owner-1', {
      franchiseId: 'fr-1',
      inTx,
    });
    const data = createdData(m);
    expect(data).toMatchObject({
      franchiseId: 'fr-1',
      configSource: 'hybrid',
      franchiseRelation: 'company',
      hqAccess: 'manager',
    });
    expect(data.franchiseJoinedAt).toBeInstanceOf(Date);
    expect(inTx).toHaveBeenCalledWith(
      m.tx,
      expect.objectContaining({ id: 'biz-1' }),
    );
    expect(m.tx.auditLog.create.mock.calls[0][0].data.details).toEqual({
      businessName: 'Acme Foods',
      businessType: 'restaurant',
      plan: 'trial',
      franchiseId: 'fr-1',
    });
  });

  it('keeps an explicit configSource', async () => {
    const m = makeCreate();
    await m.service.create(CREATE_DTO as any, 'owner-1', {
      franchiseId: 'fr-1',
      configSource: 'franchise',
    });
    expect(createdData(m).configSource).toBe('franchise');
  });
});

describe('CH-3 create: slug collisions', () => {
  it('takes the next free suffix', async () => {
    const m = makeCreate({ takenSlugs: ['acme-foods', 'acme-foods-1'] });
    await m.service.create(CREATE_DTO as any, 'owner-1');
    expect(createdData(m).slug).toBe('acme-foods-2');
    expect(m.prisma.business.findUnique).toHaveBeenCalledTimes(3);
  });

  it('resolves the slug before the transaction opens', async () => {
    const m = makeCreate();
    await m.service.create(CREATE_DTO as any, 'owner-1');
    expect(
      m.prisma.business.findUnique.mock.invocationCallOrder[0],
    ).toBeLessThan(m.prisma.$transaction.mock.invocationCallOrder[0]);
  });
});

describe('CH-3 create: transaction steps and post-commit hooks', () => {
  it('runs the steps in order inside one transaction, then the cache bust and usage event', async () => {
    const m = makeCreate();
    const inTx = jest.fn(async () => {
      m.order.push('inTx');
    });
    const result = await m.service.create(CREATE_DTO as any, 'owner-1', {
      franchiseId: 'fr-1',
      inTx,
    });
    expect(m.order).toEqual([
      'tx:start',
      'business.create',
      'user.updateMany',
      'businessUser.create',
      'startBusinessPlan',
      'auditLog.create',
      'expenseCategory',
      'inTx',
      'tx:commit',
      'cache.del',
      'emit',
    ]);
    expect(result).toMatchObject({ id: 'biz-1', slug: 'acme-foods' });
  });

  it('writes the owner membership, the plan, the audit row and the ten expense categories', async () => {
    const m = makeCreate();
    await m.service.create(CREATE_DTO as any, 'owner-1');
    expect(m.tx.user.updateMany).toHaveBeenCalledWith({
      where: { id: 'owner-1', deletionRequestedAt: { not: null } },
      data: { deletionRequestedAt: null },
    });
    const membership = m.tx.businessUser.create.mock.calls[0][0].data;
    expect(membership).toMatchObject({
      businessId: 'biz-1',
      userId: 'owner-1',
      status: 'active',
    });
    expect(Array.isArray(membership.permissions)).toBe(true);
    expect(m.startBusinessPlan).toHaveBeenCalledWith(m.tx, {
      businessId: 'biz-1',
      ownerId: 'owner-1',
    });
    expect(m.tx.auditLog.create.mock.calls[0][0].data).toEqual({
      businessId: 'biz-1',
      userId: 'owner-1',
      action: 'business.create',
      resource: 'business',
      resourceId: 'biz-1',
      details: {
        businessName: 'Acme Foods',
        businessType: 'restaurant',
        plan: 'trial',
      },
    });
    const cats = m.tx.expenseCategory.createMany.mock.calls[0][0].data;
    expect(cats).toHaveLength(10);
    expect(cats[0]).toEqual({
      businessId: 'biz-1',
      name: 'Rent & Lease',
      color: '#ef4444',
      description: 'Rent, lease payments, and property costs',
    });
    expect(cats.map((c: any) => c.name)).toEqual([
      'Rent & Lease',
      'Utilities',
      'Supplies',
      'Salaries & Wages',
      'Food & Ingredients',
      'Maintenance',
      'Marketing',
      'Transport',
      'Taxes & Licenses',
      'Miscellaneous',
    ]);
  });

  it('busts the owner’s switcher list and emits business.created after commit', async () => {
    const m = makeCreate();
    await m.service.create(CREATE_DTO as any, 'owner-1');
    expect(m.cache.del).toHaveBeenCalledTimes(1);
    expect(String(m.cache.del.mock.calls[0][0])).toContain('owner-1');
    expect(m.emitter.emit).toHaveBeenCalledWith(
      'business.created',
      expect.objectContaining({ businessId: 'biz-1' }),
    );
  });

  it('a failing step inside the transaction runs no post-commit hook', async () => {
    const m = makeCreate();
    m.tx.expenseCategory.createMany.mockRejectedValueOnce(new Error('boom'));
    await expect(
      m.service.create(CREATE_DTO as any, 'owner-1'),
    ).rejects.toThrow('boom');
    expect(m.cache.del).not.toHaveBeenCalled();
    expect(m.emitter.emit).not.toHaveBeenCalled();
  });
});

// ── update ──────────────────────────────────────────────────────────────

const ROW = {
  id: 'biz-1',
  slug: 'acme',
  type: 'restaurant',
  franchiseId: null as string | null,
  currency: 'INR',
};

const makeUpdate = (
  opts: {
    settings?: Record<string, unknown>;
    enabledFeatures?: string[];
    plan?: string;
    before?: {
      currency: string;
      franchiseId: string | null;
      businessKind?: string;
    };
    withCatalog?: boolean;
  } = {},
) => {
  const order: string[] = [];
  const settings = opts.settings ?? {};
  const tx = {
    $queryRawUnsafe: jest.fn().mockResolvedValue([]),
    subscription: {
      findMany: jest.fn().mockResolvedValue(subscriptionRows(opts.plan)),
    },
    subscriptionPlan: { findUnique: jest.fn().mockResolvedValue(null) },
    business: {
      findUnique: jest.fn(({ select }: any) =>
        Promise.resolve(
          select?.settings
            ? { settings }
            : {
                // CH-3b: the locked before-row also carries the type and
                // features a type change revalidates from.
                type: 'restaurant',
                enabledFeatures: opts.enabledFeatures ?? CORE,
                ...(opts.before ?? {
                  currency: 'INR',
                  franchiseId: null,
                  businessKind: 'store',
                }),
              },
        ),
      ),
      update: jest.fn(({ data }: any) => {
        order.push('tx.update');
        return Promise.resolve({
          ...ROW,
          ...data,
          settings: data.settings ?? settings,
        });
      }),
    },
  };
  const prisma = {
    business: {
      findUnique: jest.fn().mockResolvedValue({ ...ROW, settings }),
      findFirst: jest.fn(({ select }: any) => {
        order.push('findFirst');
        return Promise.resolve({
          enabledFeatures: opts.enabledFeatures ?? CORE,
          type: 'restaurant',
          businessKind: 'store',
          ...(select?.featureGraceExpiresAt
            ? { featureGraceExpiresAt: null }
            : {}),
        });
      }),
      update: jest.fn((args: any) => {
        void args;
        order.push('revalidate.update');
        return Promise.resolve({});
      }),
    },
    subscription: {
      findMany: jest.fn().mockResolvedValue(subscriptionRows(opts.plan)),
    },
    subscriptionPlan: { findUnique: jest.fn().mockResolvedValue(null) },
    businessUser: { findMany: jest.fn().mockResolvedValue([]) },
    franchiseUser: { findMany: jest.fn().mockResolvedValue([]) },
    franchise: { findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn((cb: (t: typeof tx) => unknown) => cb(tx)),
  };
  const auditLog = {
    create: jest.fn(() => {
      order.push('audit');
      return Promise.resolve(undefined);
    }),
  };
  const cloudinary = {
    uploadImage: jest.fn(() => {
      order.push('upload');
      return Promise.resolve({
        url: 'https://cdn/new.png',
        publicId: 'business-logos/new',
      });
    }),
    deleteImage: jest.fn().mockResolvedValue(undefined),
  };
  const cache = cacheMock();
  cache.del.mockImplementation((key: string) => {
    order.push(`del:${key}`);
    return Promise.resolve(undefined);
  });
  const emitter = { emit: jest.fn() };
  const catalog = { bumpRevisionInTx: jest.fn().mockResolvedValue(7) };
  const service = new BusinessService(
    prisma as any,
    cloudinary as any,
    {} as any,
    auditLog as any,
    cache as any,
    emitter as any,
    opts.withCatalog ? (catalog as any) : undefined,
  );
  return {
    service,
    prisma,
    tx,
    auditLog,
    cloudinary,
    cache,
    emitter,
    catalog,
    order,
  };
};

const updateData = (m: ReturnType<typeof makeUpdate>) =>
  m.tx.business.update.mock.calls[0][0].data;

describe('CH-3 update: identity, address, contact, logo', () => {
  it('maps the address with defaults and coordinates, and the contact with a null website', async () => {
    const m = makeUpdate();
    await m.service.update(
      'biz-1',
      {
        address: {
          street: '2 Road',
          country: 'IN',
          postalCode: '400001',
          lat: 19,
          lng: 72.8,
        },
        contact: { email: 'a@b.test', phone: '2' },
      },
      'u-1',
    );
    const data = updateData(m);
    expect(data.address).toEqual({
      street: '2 Road',
      city: '',
      state: '',
      country: 'IN',
      postalCode: '400001',
      coordinates: { lat: 19, lng: 72.8 },
    });
    expect(data.contact).toEqual({
      email: 'a@b.test',
      phone: '2',
      website: null,
    });
    expect(data.settings.versions).toEqual({ identity: 1 });
  });

  it.each([
    ['IN', '4000'],
    ['in', 'ABCDEF'],
  ])(
    'refuses a bad Indian pincode (%s %s) before any write',
    async (country, postalCode) => {
      const m = makeUpdate();
      await expect(
        m.service.update(
          'biz-1',
          { address: { street: 'x', country, postalCode } } as any,
          'u-1',
        ),
      ).rejects.toThrow('Enter a 6-digit pincode (for example 400001).');
      expect(m.prisma.$transaction).not.toHaveBeenCalled();
    },
  );

  it('accepts any postcode abroad and an empty Indian one', async () => {
    const m = makeUpdate();
    await m.service.update(
      'biz-1',
      {
        address: { street: 'x', country: 'GB', postalCode: 'SW1A 1AA' },
      },
      'u-1',
    );
    expect(updateData(m).address.postalCode).toBe('SW1A 1AA');
    const m2 = makeUpdate();
    await m2.service.update(
      'biz-1',
      { address: { street: 'x', country: 'IN' } },
      'u-1',
    );
    expect(updateData(m2).address).toMatchObject({
      postalCode: '',
      coordinates: null,
    });
  });

  it('keeps a plain logo URL and uploads a base64 one', async () => {
    const m = makeUpdate();
    await m.service.update('biz-1', { logo: 'https://x/l.png' }, 'u-1');
    expect(updateData(m).logo).toBe('https://x/l.png');
    expect(m.cloudinary.uploadImage).not.toHaveBeenCalled();
    const m2 = makeUpdate();
    await m2.service.update(
      'biz-1',
      { logo: 'data:image/png;base64,A' },
      'u-1',
    );
    expect(updateData(m2).logo).toBe('https://cdn/new.png');
  });

  it('a logo-only or type-only update is not identity: no settings write', async () => {
    const m = makeUpdate();
    await m.service.update('biz-1', { logo: 'https://x/l.png' }, 'u-1');
    expect(updateData(m)).toEqual({ logo: 'https://x/l.png' });
  });

  it('expectedVersion without an identity field is a 400 before any write', async () => {
    const m = makeUpdate();
    await expect(
      m.service.update(
        'biz-1',
        { logo: 'https://x', expectedVersion: 1 } as any,
        'u-1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(m.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('audits the dto keys and emits settings:changed with identity first', async () => {
    const m = makeUpdate();
    await m.service.update(
      'biz-1',
      { name: 'New', settings: { currency: 'INR' } } as any,
      'u-1',
    );
    expect(m.auditLog.create).toHaveBeenCalledWith(
      'biz-1',
      'u-1',
      'business.update',
      'business',
      'biz-1',
      { updatedFields: ['name', 'settings'] },
    );
    const evt = m.emitter.emit.mock.calls.find(
      ([n]) => n === 'settings.changed',
    );
    expect(evt?.[1]).toMatchObject({ sections: ['identity', 'defaults'] });
  });
});

describe('CH-3 update: business type change revalidates features', () => {
  // CH-3b: the revalidated features are written by the update's own
  // statement, inside its transaction under the row lock (was: a second,
  // unlocked write after commit).
  it('CH-3b: drops what the new type lacks, keeps core first, in the same locked write, before the audit', async () => {
    const m = makeUpdate({
      enabledFeatures: [...CORE, 'tables', 'coupons', 'team', 'reservations'],
      plan: 'growth',
    });
    await m.service.update('biz-1', { type: 'salon' } as any, 'u-1');
    expect(m.tx.business.update).toHaveBeenCalledTimes(1);
    expect(updateData(m)).toEqual({
      type: 'salon',
      enabledFeatures: [...CORE, 'coupons', 'team'],
    });
    expect(m.tx.$queryRawUnsafe).toHaveBeenCalledWith(
      expect.stringContaining('FOR UPDATE'),
      'biz-1',
    );
    expect(m.prisma.business.update).not.toHaveBeenCalled();
    expect(m.prisma.business.findFirst).not.toHaveBeenCalled();
    // The guard's feature cache is busted after the write, before the audit.
    const firstAudit = m.order.indexOf('audit');
    const featureBust = m.order.findIndex(
      (e, i) => e.startsWith('del:') && e.includes('feature') && i < firstAudit,
    );
    expect(featureBust).toBeGreaterThan(m.order.indexOf('tx.update'));
  });

  it('on FREE keeps only the first freeExtraSlots picks, oldest first', async () => {
    const m = makeUpdate({
      enabledFeatures: [
        'pos',
        'orders',
        'tables',
        'reservations',
        'expenses',
        'coupons',
        'kds',
      ],
    });
    await m.service.update('biz-1', { type: 'cafe' } as any, 'u-1');
    expect(updateData(m).enabledFeatures).toEqual([
      ...CORE,
      'tables',
      'reservations',
      'expenses',
      'kds',
    ]);
  });

  it('on a paid plan keeps every pick', async () => {
    const m = makeUpdate({
      enabledFeatures: ['pos', 'reservations', 'expenses', 'coupons'],
      plan: 'growth',
    });
    await m.service.update('biz-1', { type: 'cafe' } as any, 'u-1');
    expect(updateData(m).enabledFeatures).toEqual([
      ...CORE,
      'reservations',
      'expenses',
      'coupons',
    ]);
  });

  it('the same type sent again does not revalidate', async () => {
    const m = makeUpdate();
    await m.service.update('biz-1', { type: 'restaurant' } as any, 'u-1');
    expect(m.prisma.subscription.findMany).not.toHaveBeenCalled();
    expect(m.prisma.business.update).not.toHaveBeenCalled();
    expect(updateData(m)).toEqual({ type: 'restaurant' });
  });

  // CH-3b (replaces "a business gone before revalidation writes nothing
  // more"): the type is compared with the row read under the lock, not the
  // pre-transaction read, so a type that moved in between is still revalidated.
  it('CH-3b: compares the type with the locked row, reading the plan then if it was not read before', async () => {
    const m = makeUpdate({
      enabledFeatures: [...CORE, 'tables', 'reservations'],
    });
    // Pre-read says cafe (no change, no plan read), the locked row says
    // restaurant: the cafe set still applies.
    m.prisma.business.findUnique.mockResolvedValueOnce({
      ...ROW,
      type: 'cafe',
      settings: {},
    });
    await m.service.update('biz-1', { type: 'cafe' } as any, 'u-1');
    // Read on the transaction client, never a second pool connection.
    expect(m.tx.subscription.findMany).toHaveBeenCalled();
    expect(m.prisma.subscription.findMany).not.toHaveBeenCalled();
    expect(updateData(m).enabledFeatures).toEqual(
      expect.arrayContaining([...CORE, 'tables', 'reservations']),
    );
  });

  it('CH-3b: a failing transaction keeps the old type and features, writes no audit and busts no cache', async () => {
    const m = makeUpdate({ enabledFeatures: [...CORE, 'tables'] });
    m.tx.business.update.mockRejectedValueOnce(new Error('db down'));
    await expect(
      m.service.update('biz-1', { type: 'salon' } as any, 'u-1'),
    ).rejects.toThrow('db down');
    expect(m.prisma.business.update).not.toHaveBeenCalled();
    expect(m.auditLog.create).not.toHaveBeenCalled();
    expect(m.cache.del).not.toHaveBeenCalled();
    expect(m.emitter.emit).not.toHaveBeenCalled();
  });
});

describe('CH-3b update: the logo is uploaded last and dropped on failure', () => {
  const LOGO = 'data:image/png;base64,A';

  it.each([
    [
      'a bad Indian pincode',
      { address: { street: 'x', country: 'IN', postalCode: '12' } },
    ],
    ['expectedVersion without an identity field', { expectedVersion: 1 }],
    ['a malformed nested week', { settings: { businessHours: 'junk' } }],
  ])('%s is refused before any upload', async (_label, extra) => {
    const m = makeUpdate();
    await expect(
      m.service.update('biz-1', { logo: LOGO, ...extra } as any, 'u-1'),
    ).rejects.toBeDefined();
    expect(m.cloudinary.uploadImage).not.toHaveBeenCalled();
    expect(m.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('uploads after the plan read and before the transaction', async () => {
    const m = makeUpdate();
    await m.service.update('biz-1', { logo: LOGO, type: 'cafe' } as any, 'u-1');
    expect(m.order.indexOf('upload')).toBeLessThan(
      m.order.indexOf('tx.update'),
    );
    expect(m.cloudinary.deleteImage).not.toHaveBeenCalled();
  });

  it('a version conflict inside the transaction deletes the uploaded logo and rethrows', async () => {
    const m = makeUpdate(); // identity is at version 0
    const err = await m.service
      .update(
        'biz-1',
        { name: 'New', logo: LOGO, expectedVersion: 5 } as any,
        'u-1',
      )
      .catch((e) => e);
    expect(err.getResponse?.()).toMatchObject({ code: 'SETTINGS_CONFLICT' });
    expect(m.cloudinary.deleteImage).toHaveBeenCalledWith('business-logos/new');
    expect(m.auditLog.create).not.toHaveBeenCalled();
  });

  it('a failed write deletes the uploaded logo; a plain URL deletes nothing', async () => {
    const m = makeUpdate();
    m.tx.business.update.mockRejectedValueOnce(new Error('db down'));
    await expect(
      m.service.update('biz-1', { logo: LOGO }, 'u-1'),
    ).rejects.toThrow('db down');
    expect(m.cloudinary.deleteImage).toHaveBeenCalledWith('business-logos/new');

    const m2 = makeUpdate();
    m2.tx.business.update.mockRejectedValueOnce(new Error('db down'));
    await expect(
      m2.service.update('biz-1', { logo: 'https://x/l.png' }, 'u-1'),
    ).rejects.toThrow('db down');
    expect(m2.cloudinary.deleteImage).not.toHaveBeenCalled();
  });
});

describe('CH-3b address coordinates', () => {
  it.each([
    [
      { lat: 0, lng: 72.8 },
      { lat: 0, lng: 72.8 },
    ],
    [
      { lat: 19, lng: 0 },
      { lat: 19, lng: 0 },
    ],
    [
      { lat: 0, lng: 0 },
      { lat: 0, lng: 0 },
    ],
    [{ lat: 19 }, null],
    [{}, null],
  ])('stores %p as %p', async (coords, expected) => {
    const m = makeUpdate();
    await m.service.update(
      'biz-1',
      { address: { street: 'x', country: 'GB', ...coords } },
      'u-1',
    );
    expect(updateData(m).address.coordinates).toEqual(expected);
  });
});

describe('MAP-3 location source and accuracy', () => {
  const at = { lat: 18.55912, lng: 73.78644 };
  it.each([
    [{ ...at, source: 'gps', accuracyM: 12.4 }, 'gps', 12],
    [{ ...at, source: 'search', accuracyM: 12 }, 'search', null],
    [{ ...at, source: 'pin' }, 'pin', null],
    [{ ...at }, null, null],
    [{ source: 'gps', accuracyM: 9 }, null, null],
    [{ ...at, source: 'geocoded' }, 'geocoded', null],
    [{ ...at, source: 'nope' }, null, null],
  ])(
    'update stores %p as source %p, accuracy %p',
    async (location, source, accuracy) => {
      const m = makeUpdate();
      await m.service.update(
        'biz-1',
        { address: { street: 'x', country: 'IN', ...location } as any },
        'u-1',
      );
      const data = updateData(m);
      expect(data.locationSource).toBe(source);
      expect(data.locationAccuracyM).toBe(accuracy);
      // The address JSON keeps only the pin, never the source or a place id.
      expect(data.address).not.toHaveProperty('source');
      expect(data.address).not.toHaveProperty('accuracyM');
    },
  );

  it('an update without an address leaves the columns alone', async () => {
    const m = makeUpdate();
    await m.service.update('biz-1', { name: 'New name' }, 'u-1');
    const data = updateData(m);
    expect(data).not.toHaveProperty('locationSource');
    expect(data).not.toHaveProperty('locationAccuracyM');
  });

  it('create stores how the pin was set', async () => {
    const m = makeCreate();
    await m.service.create(
      {
        ...CREATE_DTO,
        address: {
          street: 'x',
          country: 'IN',
          postalCode: '411045',
          ...at,
          source: 'gps',
          accuracyM: 30,
        },
      } as any,
      'owner-1',
    );
    expect(createdData(m)).toMatchObject({
      locationSource: 'gps',
      locationAccuracyM: 30,
      address: { coordinates: at },
    });
  });
});

describe('CH-3 update/updateSettings: currency change bumps a franchise member’s catalog', () => {
  it('update: a member changing currency bumps the catalog revision in tx and emits it', async () => {
    const m = makeUpdate({
      withCatalog: true,
      before: { currency: 'INR', franchiseId: 'fr-1', businessKind: 'store' },
    });
    m.tx.business.update.mockImplementationOnce(({ data }: any) =>
      Promise.resolve({ ...ROW, franchiseId: 'fr-1', ...data }),
    );
    await m.service.update(
      'biz-1',
      { settings: { currency: 'USD' } } as any,
      'u-1',
    );
    expect(m.catalog.bumpRevisionInTx).toHaveBeenCalledWith(m.tx, 'biz-1');
    expect(m.emitter.emit).toHaveBeenCalledWith(
      'catalog.changed',
      expect.objectContaining({ businessId: 'biz-1', revision: 7 }),
    );
  });

  it('update: same currency, or not a member, bumps nothing', async () => {
    const same = makeUpdate({
      withCatalog: true,
      before: { currency: 'INR', franchiseId: 'fr-1' },
    });
    same.tx.business.update.mockImplementationOnce(({ data }: any) =>
      Promise.resolve({ ...ROW, franchiseId: 'fr-1', ...data }),
    );
    await same.service.update(
      'biz-1',
      { settings: { currency: 'INR' } } as any,
      'u-1',
    );
    expect(same.catalog.bumpRevisionInTx).not.toHaveBeenCalled();

    const solo = makeUpdate({ withCatalog: true });
    await solo.service.update(
      'biz-1',
      { settings: { currency: 'USD' } } as any,
      'u-1',
    );
    expect(solo.catalog.bumpRevisionInTx).not.toHaveBeenCalled();
    expect(solo.emitter.emit).not.toHaveBeenCalledWith(
      'catalog.changed',
      expect.anything(),
    );
  });

  it('update without nested settings never reads the before row', async () => {
    const m = makeUpdate({ withCatalog: true });
    await m.service.update('biz-1', { name: 'X' }, 'u-1');
    const selects = m.tx.business.findUnique.mock.calls.map(
      (c: any) => c[0].select,
    );
    expect(selects).toEqual([{ settings: true }]);
  });

  it('updateSettings: a member changing currency bumps the catalog revision', async () => {
    const m = makeUpdate({
      withCatalog: true,
      before: { currency: 'INR', franchiseId: 'fr-1', businessKind: 'store' },
    });
    m.tx.business.update.mockImplementationOnce(({ data }: any) =>
      Promise.resolve({ ...ROW, franchiseId: 'fr-1', ...data }),
    );
    await m.service.updateSettings('biz-1', { currency: 'USD' }, 'u-1');
    expect(m.catalog.bumpRevisionInTx).toHaveBeenCalledWith(m.tx, 'biz-1');
    expect(updateData(m)).toMatchObject({ currency: 'USD' });
  });
});

describe('CH-3 updateSettings: nested merges', () => {
  it('merges display, labels and privacy key by key, dropping undefined', async () => {
    const m = makeUpdate({
      settings: {
        display: { publicBoard: true, readyMinutes: 10 },
        labels: { showMrp: true },
        privacy: { email: 'p@a.test', phone: '1' },
      },
    });
    await m.service.updateSettings(
      'biz-1',
      {
        display: { publicBoard: false, readyMinutes: undefined },
        labels: { showMrp: false },
        privacy: { phone: undefined, email: 'q@a.test' },
      } as any,
      'u-1',
    );
    const s = updateData(m).settings;
    expect(s.display).toEqual({ publicBoard: false, readyMinutes: 10 });
    expect(s.labels).toEqual({ showMrp: false });
    expect(s.privacy).toEqual({ email: 'q@a.test', phone: '1' });
  });

  it('a non-object stored section is replaced by the incoming keys', async () => {
    const m = makeUpdate({ settings: { display: 'junk' } });
    await m.service.updateSettings(
      'biz-1',
      { display: { publicBoard: true } },
      'u-1',
    );
    expect(updateData(m).settings.display).toEqual({ publicBoard: true });
  });
});

// ── features ────────────────────────────────────────────────────────────

const makeFeatures = (
  enabledFeatures: string[],
  opts: { plan?: string; type?: string; grants?: boolean } = {},
) => {
  const tx = {
    $queryRawUnsafe: jest.fn().mockResolvedValue([]),
    business: {
      findUnique: jest.fn().mockResolvedValue({
        enabledFeatures,
        type: opts.type ?? 'restaurant',
        businessKind: 'store',
        slug: 'acme',
      }),
      update: jest.fn().mockResolvedValue({}),
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
    campaign: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
  };
  const prisma = {
    business: {
      findFirst: jest.fn().mockResolvedValue({
        enabledFeatures,
        type: opts.type ?? 'restaurant',
        businessKind: 'store',
      }),
    },
    subscription: {
      findMany: jest.fn().mockResolvedValue(subscriptionRows(opts.plan)),
    },
    subscriptionPlan: { findUnique: jest.fn().mockResolvedValue(null) },
    $transaction: jest.fn((cb: (t: typeof tx) => unknown) => cb(tx)),
  };
  const service = new BusinessService(
    prisma as any,
    {} as any,
    {} as any,
    { create: jest.fn() } as any,
    cacheMock() as any,
  );
  return { service, prisma, tx };
};

describe('CH-3 planEnable rules', () => {
  it('a dependency above the plan is refused with the dependency named', async () => {
    // qr-ordering (STARTER) needs tables (FREE): fine on Starter.
    const ok = makeFeatures(CORE, { plan: 'starter' });
    const res = await ok.service.enableFeature('biz-1', 'u-1', 'qr-ordering');
    expect(res.enabled).toEqual(['qr-ordering', 'tables']);
    // online-bookings needs reservations (a pick): on FREE the bookings
    // feature itself is STARTER and not a pick, so it is the one refused.
    const free = makeFeatures(CORE);
    const { err, body } = await refusal(
      free.service.enableFeature('biz-1', 'u-1', 'online-bookings'),
    );
    expect(err).toBeInstanceOf(ForbiddenException);
    expect(body.code).toBe('PLAN_FEATURE_REQUIRED');
    expect(body.details).toEqual({
      feature: 'online-bookings',
      minimumTier: 'STARTER',
    });
  });

  it('a pick on FREE is allowed by tier, and the enabled list keeps order', async () => {
    const m = makeFeatures([...CORE, 'tables']);
    const res = await m.service.enableFeature('biz-1', 'u-1', 'reservations');
    expect(res).toEqual({
      message: 'Feature "Reservations" enabled',
      enabledFeatures: [...CORE, 'tables', 'reservations'],
      enabled: ['reservations'],
      disabled: [],
    });
  });

  it('a pick pulling its dependency on FREE enables both', async () => {
    const m = makeFeatures(CORE);
    const res = await m.service.enableFeature('biz-1', 'u-1', 'reservations');
    expect(res.enabled).toEqual(['reservations', 'tables']);
  });

  it('slots count picks already on plus the new ones', async () => {
    const m = makeFeatures([...CORE, 'expenses', 'coupons']);
    const { body } = await refusal(
      m.service.enableFeature('biz-1', 'u-1', 'reservations'),
    );
    expect(body.code).toBe('FEATURE_SLOTS_EXHAUSTED');
    expect(body.details).toEqual({ needed: 3, available: 2 });
  });

  it('a paid tier below the minimum is refused (kds needs GROWTH on Starter)', async () => {
    const m = makeFeatures(CORE, { plan: 'starter' });
    const { body } = await refusal(
      m.service.enableFeature('biz-1', 'u-1', 'kds'),
    );
    expect(body.code).toBe('PLAN_FEATURE_REQUIRED');
    expect(body.message).toBe('Feature "Kitchen Display" requires GROWTH plan');
  });

  it('the type refusal names the type', async () => {
    const m = makeFeatures(CORE, { type: 'salon' });
    const { body } = await refusal(
      m.service.enableFeature('biz-1', 'u-1', 'tables'),
    );
    expect(body).toMatchObject({
      code: 'FEATURE_UNAVAILABLE_FOR_TYPE',
      message: 'Feature "tables" is not available for salon businesses',
      details: { feature: 'tables', businessType: 'salon' },
    });
  });

  it('enable reads the tier before the transaction; disable never reads it', async () => {
    const on = makeFeatures(CORE, { plan: 'growth' });
    await on.service.enableFeature('biz-1', 'u-1', 'kds');
    expect(
      on.prisma.subscription.findMany.mock.invocationCallOrder[0],
    ).toBeLessThan(on.prisma.$transaction.mock.invocationCallOrder[0]);
    const off = makeFeatures([...CORE, 'kds']);
    await off.service.disableFeature('biz-1', 'u-1', 'kds');
    expect(off.prisma.subscription.findMany).not.toHaveBeenCalled();
  });

  it('disable answers with the label and what went off', async () => {
    const m = makeFeatures([...CORE, 'tables', 'reservations', 'qr-ordering']);
    const res = await m.service.disableFeature('biz-1', 'u-1', 'tables');
    expect(res).toEqual({
      message: 'Feature "Tables" disabled',
      enabledFeatures: CORE,
      enabled: [],
      disabled: ['tables', 'reservations', 'qr-ordering'],
    });
  });
});

describe('CH-3 swapFeatures', () => {
  it('a swap that turns campaigns off pauses them in the same transaction', async () => {
    const m = makeFeatures([...CORE, 'campaigns'], { plan: 'pro' });
    const res = await m.service.swapFeatures(
      'biz-1',
      'u-1',
      'campaigns',
      'kds',
    );
    expect(m.tx.campaign.updateMany).toHaveBeenCalled();
    expect(res).toEqual({
      message: 'Swapped "Campaigns" for "Kitchen Display"',
      enabledFeatures: [...CORE, 'kds'],
      enabled: ['kds'],
      disabled: ['campaigns'],
    });
    expect(m.tx.auditLog.create.mock.calls[0][0].data).toMatchObject({
      action: 'business.feature_swapped',
      details: { disabled: ['campaigns'], enabled: ['kds'] },
    });
  });

  it('refuses a core feature on either side', async () => {
    const m = makeFeatures([...CORE, 'kds'], { plan: 'growth' });
    const { body } = await refusal(
      m.service.swapFeatures('biz-1', 'u-1', 'kds', 'pos'),
    );
    expect(body).toMatchObject({
      code: 'FEATURE_SWAP_INVALID',
      details: { reason: 'core_feature' },
    });
  });
});

describe('CH-3 getFeatures', () => {
  it('on a paid plan counts every non-core extra and leaves 999 slots', async () => {
    const m = makeFeatures([...CORE, 'tables', 'kds'], { plan: 'growth' });
    const res = await m.service.getFeatures('biz-1');
    expect(res).toMatchObject({
      enabledFeatures: [...CORE, 'tables', 'kds'],
      coreFeatures: CORE,
      graceExpiresAt: null,
      graceActive: false,
      extraSlots: 999,
      extraSlotsUsed: 2,
      extraSlotsRemaining: 997,
      tier: 'GROWTH',
      grants: [],
      businessType: 'restaurant',
    });
    const kds = res.availableFeatures.find((f) => f.slug === 'kds');
    expect(kds).toMatchObject({
      isEnabled: true,
      isCore: false,
      freePick: false,
    });
  });

  it('reports an active grace window', async () => {
    const m = makeFeatures(CORE);
    const until = new Date(Date.now() + 60_000);
    m.prisma.business.findFirst.mockResolvedValueOnce({
      enabledFeatures: CORE,
      type: 'restaurant',
      businessKind: 'store',
      featureGraceExpiresAt: until,
    });
    const res = await m.service.getFeatures('biz-1');
    expect(res.graceActive).toBe(true);
    expect(res.graceExpiresAt).toBe(until.toISOString());
  });
});

describe('CH-3 previewTypeChange', () => {
  it('lists what the new type drops and the core it adds', async () => {
    const m = makeFeatures(['pos', 'orders', 'tables', 'coupons']);
    const res = await m.service.previewTypeChange('biz-1', 'salon');
    expect(res).toEqual({
      currentType: 'restaurant',
      newType: 'salon',
      willBeDisabled: [{ slug: 'tables', label: 'Tables' }],
      willBeAdded: [
        { slug: 'customers', label: 'Customers' },
        { slug: 'analytics', label: 'Analytics' },
      ],
      newSlotLimit: 2,
    });
  });

  it('404s an unknown business', async () => {
    const m = makeFeatures(CORE);
    m.prisma.business.findFirst.mockResolvedValueOnce(null);
    await expect(m.service.previewTypeChange('biz-1', 'cafe')).rejects.toThrow(
      'Business not found',
    );
  });
});

// ── access lookups ──────────────────────────────────────────────────────

describe('CH-3 access lookups', () => {
  const makeAccess = (business: unknown) => {
    const prisma = {
      business: { findUnique: jest.fn().mockResolvedValue(business) },
      businessUser: { findUnique: jest.fn(), findFirst: jest.fn() },
    };
    const service = new BusinessService(
      prisma as any,
      {} as any,
      {} as any,
      { create: jest.fn() } as any,
      cacheMock() as any,
    );
    return { service, prisma };
  };

  it('findBySlugWithAccess / findByIdWithAccess return null for an unknown business without a role lookup', async () => {
    const m = makeAccess(null);
    await expect(
      m.service.findBySlugWithAccess('u-1', 'nope'),
    ).resolves.toBeNull();
    await expect(
      m.service.findByIdWithAccess('u-1', 'nope'),
    ).resolves.toBeNull();
    expect(
      m.prisma.business.findUnique.mock.calls.map((c: any) => c[0]),
    ).toEqual([{ where: { slug: 'nope' } }, { where: { id: 'nope' } }]);
  });
});
